//! Device-local content-addressed pre-image snapshots and revert.
//!
//! Callers pass already-authorized target roots when opening the store. Every
//! captured and reverted path is resolved against those roots again so that
//! persisted metadata, selective path input, and symlink changes cannot escape
//! the caller's filesystem scope.

use getrandom::fill as fill_random;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::fmt;
use std::fs::{self, File, OpenOptions};
use std::io::{self, Write};
#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;
use std::path::{Component, Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

const SNAPSHOT_PREFIX: &str = "snap_";
const SNAPSHOT_HEX_LEN: usize = 32;
const SHA256_HEX_LEN: usize = 64;
const BANNED_STATE_COMPONENTS: &[&str] = &[".claude-server-commander", ".desktop-commander-device"];

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[serde(transparent)]
pub struct SnapshotId(String);

impl SnapshotId {
    pub fn parse(value: impl Into<String>) -> io::Result<Self> {
        let value = value.into();
        if !is_snapshot_id(&value) {
            return Err(snapshot_not_found(&value));
        }
        Ok(Self(value))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl fmt::Display for SnapshotId {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.0)
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SnapshotTarget {
    pub path: PathBuf,
    pub op: String,
    pub post_hash: Option<String>,
}

impl SnapshotTarget {
    pub fn new(path: impl Into<PathBuf>, op: impl Into<String>, post_hash: Option<String>) -> Self {
        Self {
            path: path.into(),
            op: op.into(),
            post_hash,
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct SnapshotFile {
    pub path: String,
    pub op: String,
    pub existed: bool,
    pub pre_hash: Option<String>,
    pub post_hash: Option<String>,
    pub blob_id: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct SnapshotRecord {
    pub snapshot_id: SnapshotId,
    pub created_at_ms: u64,
    pub files: Vec<SnapshotFile>,
}

impl SnapshotRecord {
    pub fn files_changed(&self) -> Vec<FileChanged> {
        self.files
            .iter()
            .map(|file| FileChanged {
                path: file.path.clone(),
                op: file.op.clone(),
                hash: file.post_hash.clone(),
            })
            .collect()
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct FileChanged {
    pub path: String,
    pub op: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hash: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct RevertResult {
    /// Snapshot of the state immediately before this revert, making the revert
    /// itself reversible.
    pub snapshot_id: SnapshotId,
    pub reverted_snapshot_id: SnapshotId,
    pub files_changed: Vec<FileChanged>,
}

#[derive(Clone, Debug)]
pub struct NativeSnapshotStore {
    root: PathBuf,
    meta_dir: PathBuf,
    blob_dir: PathBuf,
    allowed_directories: Vec<PathBuf>,
}

#[derive(Debug)]
struct CapturedFile {
    path: PathBuf,
    op: String,
    pre_image: Option<Vec<u8>>,
    post_hash: Option<String>,
}

#[derive(Debug)]
struct RevertPlan {
    target: PathBuf,
    current: Option<Vec<u8>>,
    desired: Option<Vec<u8>>,
    op: String,
}

impl NativeSnapshotStore {
    /// Open a snapshot store scoped to explicit target roots.
    ///
    /// An empty target-root list is denied. Roots must already exist so that
    /// they can be canonicalized before any snapshot metadata is trusted.
    pub fn new<I, P>(root: impl Into<PathBuf>, allowed_directories: I) -> io::Result<Self>
    where
        I: IntoIterator<Item = P>,
        P: Into<PathBuf>,
    {
        let root = absolute_path(root.into())?;
        assert_safe_state_path(&root)?;
        if root
            .components()
            .any(|component| component == Component::ParentDir)
        {
            return Err(permission_denied(format!(
                "snapshot state path must be traversal-free: {}",
                root.display()
            )));
        }
        // Resolve symlinked ancestors before creating or chmodding anything.
        // This prevents a seemingly isolated path from redirecting state writes
        // into a banned donor installation.
        assert_safe_state_path(&canonicalize_allow_missing(&root)?)?;

        let mut allowed = Vec::new();
        for directory in allowed_directories {
            let directory = absolute_path(directory.into())?;
            let canonical = fs::canonicalize(&directory)?;
            if !canonical.is_dir() {
                return Err(invalid_input(format!(
                    "snapshot allowed path is not a directory: {}",
                    directory.display()
                )));
            }
            if !allowed.contains(&canonical) {
                allowed.push(canonical);
            }
        }
        if allowed.is_empty() {
            return Err(permission_denied(
                "snapshot target roots are empty; explicit filesystem scope is required",
            ));
        }

        create_private_dir(&root)?;
        let root = fs::canonicalize(root)?;
        assert_safe_state_path(&root)?;
        let meta_dir = root.join("meta");
        let blob_dir = root.join("blobs");
        create_private_dir(&meta_dir)?;
        create_private_dir(&blob_dir)?;

        Ok(Self {
            root,
            meta_dir,
            blob_dir,
            allowed_directories: allowed,
        })
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    /// Capture current file contents as pre-images before a caller mutates
    /// those files. A missing target is recorded so reverting its creation
    /// removes it.
    pub fn create(&self, targets: &[SnapshotTarget]) -> io::Result<SnapshotRecord> {
        if targets.is_empty() {
            return Err(invalid_input("a snapshot must contain at least one target"));
        }

        let mut captured = Vec::with_capacity(targets.len());
        let mut unique_paths = HashSet::new();
        for target in targets {
            if target.op.trim().is_empty() {
                return Err(invalid_input("snapshot target op must not be empty"));
            }
            validate_optional_hash(target.post_hash.as_deref(), "post_hash")?;
            let path = self.resolve_confined(&target.path)?;
            if !unique_paths.insert(path.clone()) {
                return Err(invalid_input(format!(
                    "snapshot contains duplicate path: {}",
                    path.display()
                )));
            }
            captured.push(CapturedFile {
                pre_image: read_regular_file_if_exists(&path)?,
                path,
                op: target.op.clone(),
                post_hash: target.post_hash.clone(),
            });
        }
        self.persist_captured(&captured)
    }

    pub fn load(&self, snapshot_id: &str) -> io::Result<SnapshotRecord> {
        let snapshot_id = SnapshotId::parse(snapshot_id)?;
        let path = self.meta_path(&snapshot_id);
        let bytes = fs::read(&path).map_err(|error| {
            if error.kind() == io::ErrorKind::NotFound {
                snapshot_not_found(snapshot_id.as_str())
            } else {
                error
            }
        })?;
        let record: SnapshotRecord = serde_json::from_slice(&bytes)
            .map_err(|error| invalid_data(format!("invalid snapshot metadata: {error}")))?;
        if record.snapshot_id != snapshot_id {
            return Err(invalid_data(format!(
                "snapshot metadata id mismatch for {}",
                snapshot_id
            )));
        }
        self.validate_record(&record)?;
        Ok(record)
    }

    pub fn list_files_changed(&self, snapshot_id: &str) -> io::Result<Vec<FileChanged>> {
        Ok(self.load(snapshot_id)?.files_changed())
    }

    pub fn revert_all(&self, snapshot_id: &str) -> io::Result<RevertResult> {
        self.revert(snapshot_id, None)
    }

    pub fn revert_paths(&self, snapshot_id: &str, paths: &[PathBuf]) -> io::Result<RevertResult> {
        if paths.is_empty() {
            return Err(invalid_input("selective revert requires at least one path"));
        }
        self.revert(snapshot_id, Some(paths))
    }

    /// Restore all pre-images, or exactly the requested subset.
    ///
    /// Selection and blob integrity are fully validated before the recovery
    /// snapshot is persisted or any target is changed.
    fn revert(
        &self,
        snapshot_id: &str,
        selected_paths: Option<&[PathBuf]>,
    ) -> io::Result<RevertResult> {
        let record = self.load(snapshot_id)?;
        let selected = self.select_files(&record, selected_paths)?;
        let mut plans = Vec::with_capacity(selected.len());

        for file in selected {
            let target = PathBuf::from(&file.path);
            let resolved = self.resolve_confined(&target)?;
            if resolved != target {
                return Err(permission_denied(format!(
                    "snapshot target changed identity: {}",
                    target.display()
                )));
            }
            let desired = if file.existed {
                Some(self.read_blob(file)?)
            } else {
                None
            };
            plans.push(RevertPlan {
                current: read_regular_file_if_exists(&target)?,
                target,
                desired,
                op: if file.existed {
                    "restore".to_string()
                } else {
                    "delete".to_string()
                },
            });
        }

        let recovery_files: Vec<_> = plans
            .iter()
            .map(|plan| CapturedFile {
                path: plan.target.clone(),
                op: plan.op.clone(),
                pre_image: plan.current.clone(),
                post_hash: plan.desired.as_deref().map(sha256),
            })
            .collect();
        let recovery = self.persist_captured(&recovery_files)?;

        // Catch changes that occurred while the recovery snapshot was being
        // persisted before beginning a multi-file revert.
        for plan in &plans {
            self.assert_current_unchanged(plan)?;
        }

        let mut files_changed = Vec::with_capacity(plans.len());
        for plan in &plans {
            // Optimistic concurrency check immediately before each mutation.
            self.assert_current_unchanged(plan)?;
            let resolved = self.resolve_confined(&plan.target)?;
            if resolved != plan.target {
                return Err(permission_denied(format!(
                    "snapshot target changed identity: {}",
                    plan.target.display()
                )));
            }
            match &plan.desired {
                Some(bytes) => atomic_write_file(&plan.target, bytes, false)?,
                None => {
                    if plan.current.is_some() {
                        fs::remove_file(&plan.target)?;
                        sync_parent(&plan.target)?;
                    }
                }
            }
            files_changed.push(FileChanged {
                path: path_string(&plan.target)?,
                op: plan.op.clone(),
                hash: plan.desired.as_deref().map(sha256),
            });
        }

        Ok(RevertResult {
            snapshot_id: recovery.snapshot_id,
            reverted_snapshot_id: record.snapshot_id,
            files_changed,
        })
    }

    fn select_files<'a>(
        &self,
        record: &'a SnapshotRecord,
        selected_paths: Option<&[PathBuf]>,
    ) -> io::Result<Vec<&'a SnapshotFile>> {
        let Some(paths) = selected_paths else {
            return Ok(record.files.iter().collect());
        };

        let by_path: HashMap<_, _> = record
            .files
            .iter()
            .map(|file| (PathBuf::from(&file.path), file))
            .collect();
        let mut requested = HashSet::new();
        for path in paths {
            let resolved = self.resolve_confined(path)?;
            if !requested.insert(resolved.clone()) {
                return Err(invalid_input(format!(
                    "selective revert contains duplicate path: {}",
                    resolved.display()
                )));
            }
            if !by_path.contains_key(&resolved) {
                return Err(io::Error::new(
                    io::ErrorKind::NotFound,
                    format!(
                        "path is not present in snapshot {}: {}",
                        record.snapshot_id,
                        resolved.display()
                    ),
                ));
            }
        }
        Ok(record
            .files
            .iter()
            .filter(|file| requested.contains(Path::new(&file.path)))
            .collect())
    }

    fn persist_captured(&self, captured: &[CapturedFile]) -> io::Result<SnapshotRecord> {
        if captured.is_empty() {
            return Err(invalid_input("a snapshot must contain at least one target"));
        }

        let mut files = Vec::with_capacity(captured.len());
        let mut unique_paths = HashSet::new();
        for captured_file in captured {
            if !unique_paths.insert(captured_file.path.clone()) {
                return Err(invalid_input(format!(
                    "snapshot contains duplicate path: {}",
                    captured_file.path.display()
                )));
            }
            validate_optional_hash(captured_file.post_hash.as_deref(), "post_hash")?;
            let (pre_hash, blob_id) = match &captured_file.pre_image {
                Some(bytes) => {
                    let digest = self.put_blob(bytes)?;
                    (Some(digest.clone()), Some(digest))
                }
                None => (None, None),
            };
            files.push(SnapshotFile {
                path: path_string(&captured_file.path)?,
                op: captured_file.op.clone(),
                existed: captured_file.pre_image.is_some(),
                pre_hash,
                post_hash: captured_file.post_hash.clone(),
                blob_id,
            });
        }

        let snapshot_id = self.allocate_snapshot_id()?;
        let record = SnapshotRecord {
            snapshot_id,
            created_at_ms: now_ms(),
            files,
        };
        let mut payload = serde_json::to_vec_pretty(&record)
            .map_err(|error| invalid_data(format!("serialize snapshot metadata: {error}")))?;
        payload.push(b'\n');
        atomic_write_file(&self.meta_path(&record.snapshot_id), &payload, true)?;
        Ok(record)
    }

    fn put_blob(&self, bytes: &[u8]) -> io::Result<String> {
        let digest = sha256(bytes);
        let path = self.blob_path(&digest);
        if path.exists() {
            let existing = fs::read(&path)?;
            if existing != bytes || sha256(&existing) != digest {
                return Err(invalid_data(format!(
                    "content-addressed blob is corrupt: {digest}"
                )));
            }
            return Ok(digest);
        }
        if let Some(parent) = path.parent() {
            create_private_dir(parent)?;
        }
        atomic_write_file(&path, bytes, true)?;
        let persisted = fs::read(&path)?;
        if persisted != bytes || sha256(&persisted) != digest {
            return Err(invalid_data(format!(
                "content-addressed blob verification failed: {digest}"
            )));
        }
        Ok(digest)
    }

    fn read_blob(&self, file: &SnapshotFile) -> io::Result<Vec<u8>> {
        let blob_id = file
            .blob_id
            .as_deref()
            .ok_or_else(|| invalid_data("existing snapshot file has no blob_id"))?;
        let bytes = fs::read(self.blob_path(blob_id)).map_err(|error| {
            if error.kind() == io::ErrorKind::NotFound {
                io::Error::new(
                    io::ErrorKind::NotFound,
                    format!(
                        "pre-image blob {blob_id} is missing for snapshot path {}",
                        file.path
                    ),
                )
            } else {
                error
            }
        })?;
        let digest = sha256(&bytes);
        if digest != blob_id || file.pre_hash.as_deref() != Some(digest.as_str()) {
            return Err(invalid_data(format!(
                "pre-image blob failed integrity check for {}",
                file.path
            )));
        }
        Ok(bytes)
    }

    fn validate_record(&self, record: &SnapshotRecord) -> io::Result<()> {
        if record.files.is_empty() {
            return Err(invalid_data("snapshot metadata contains no files"));
        }
        let mut unique_paths = HashSet::new();
        for file in &record.files {
            if file.op.trim().is_empty() {
                return Err(invalid_data("snapshot file op is empty"));
            }
            validate_optional_hash(file.post_hash.as_deref(), "post_hash")
                .map_err(|error| invalid_data(error.to_string()))?;
            match (
                file.existed,
                file.pre_hash.as_deref(),
                file.blob_id.as_deref(),
            ) {
                (true, Some(pre_hash), Some(blob_id))
                    if is_sha256(pre_hash) && pre_hash == blob_id => {}
                (false, None, None) => {}
                _ => {
                    return Err(invalid_data(format!(
                        "invalid pre-image metadata for {}",
                        file.path
                    )))
                }
            }
            let stored = PathBuf::from(&file.path);
            let resolved = self.resolve_confined(&stored)?;
            if resolved != stored {
                return Err(permission_denied(format!(
                    "snapshot path changed identity: {}",
                    stored.display()
                )));
            }
            if !unique_paths.insert(stored) {
                return Err(invalid_data("snapshot metadata contains duplicate paths"));
            }
        }
        Ok(())
    }

    fn assert_current_unchanged(&self, plan: &RevertPlan) -> io::Result<()> {
        let current = read_regular_file_if_exists(&plan.target)?;
        if current != plan.current {
            return Err(io::Error::new(
                io::ErrorKind::WouldBlock,
                format!(
                    "snapshot revert conflict: target changed during revert: {}",
                    plan.target.display()
                ),
            ));
        }
        Ok(())
    }

    fn resolve_confined(&self, path: &Path) -> io::Result<PathBuf> {
        if !path.is_absolute() || path.components().any(|part| part == Component::ParentDir) {
            return Err(permission_denied(format!(
                "snapshot path must be absolute and traversal-free: {}",
                path.display()
            )));
        }
        let resolved = canonicalize_allow_missing(path)?;
        if !self
            .allowed_directories
            .iter()
            .any(|allowed| resolved == *allowed || resolved.starts_with(allowed))
        {
            return Err(permission_denied(format!(
                "snapshot path escapes allowed roots: {}",
                path.display()
            )));
        }
        Ok(resolved)
    }

    fn allocate_snapshot_id(&self) -> io::Result<SnapshotId> {
        for _ in 0..16 {
            let mut random = [0_u8; 16];
            fill_random(&mut random).map_err(random_error)?;
            let id = SnapshotId(format!("{SNAPSHOT_PREFIX}{}", hex(&random)));
            if !self.meta_path(&id).exists() {
                return Ok(id);
            }
        }
        Err(io::Error::new(
            io::ErrorKind::AlreadyExists,
            "unable to allocate a unique snapshot id",
        ))
    }

    fn meta_path(&self, snapshot_id: &SnapshotId) -> PathBuf {
        self.meta_dir.join(format!("{}.json", snapshot_id.as_str()))
    }

    fn blob_path(&self, digest: &str) -> PathBuf {
        self.blob_dir.join(&digest[..2]).join(digest)
    }
}

fn read_regular_file_if_exists(path: &Path) -> io::Result<Option<Vec<u8>>> {
    match fs::metadata(path) {
        Ok(metadata) if metadata.is_file() => fs::read(path).map(Some),
        Ok(_) => Err(invalid_input(format!(
            "snapshot target is not a regular file: {}",
            path.display()
        ))),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

fn canonicalize_allow_missing(path: &Path) -> io::Result<PathBuf> {
    let mut cursor = path;
    let mut missing = Vec::new();
    loop {
        match fs::symlink_metadata(cursor) {
            Ok(_) => {
                let mut resolved = fs::canonicalize(cursor)?;
                for component in missing.iter().rev() {
                    resolved.push(component);
                }
                return Ok(resolved);
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                let name = cursor.file_name().ok_or_else(|| {
                    permission_denied(format!(
                        "snapshot path has no existing ancestor: {}",
                        path.display()
                    ))
                })?;
                missing.push(name.to_os_string());
                cursor = cursor.parent().ok_or_else(|| {
                    permission_denied(format!(
                        "snapshot path has no existing ancestor: {}",
                        path.display()
                    ))
                })?;
            }
            Err(error) => return Err(error),
        }
    }
}

fn atomic_write_file(target: &Path, bytes: &[u8], private: bool) -> io::Result<()> {
    let parent = target.parent().ok_or_else(|| {
        invalid_input(format!(
            "snapshot target has no parent: {}",
            target.display()
        ))
    })?;
    fs::create_dir_all(parent)?;
    let existing_permissions = fs::metadata(target)
        .ok()
        .map(|metadata| metadata.permissions());
    let temporary = allocate_temp_path(target)?;
    let result = (|| {
        let mut file = OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&temporary)?;
        if private {
            restrict_file_permissions(&file)?;
        } else if let Some(permissions) = existing_permissions {
            file.set_permissions(permissions)?;
        }
        file.write_all(bytes)?;
        file.sync_all()?;
        drop(file);
        fs::rename(&temporary, target)?;
        sync_parent(target)
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    result
}

fn allocate_temp_path(target: &Path) -> io::Result<PathBuf> {
    let parent = target.parent().ok_or_else(|| {
        invalid_input(format!(
            "snapshot target has no parent: {}",
            target.display()
        ))
    })?;
    let name = target
        .file_name()
        .ok_or_else(|| invalid_input("snapshot target has no file name"))?
        .to_string_lossy();
    for _ in 0..16 {
        let mut random = [0_u8; 8];
        fill_random(&mut random).map_err(random_error)?;
        let candidate = parent.join(format!(
            ".{name}.{}.{}.tmp",
            std::process::id(),
            hex(&random)
        ));
        if !candidate.exists() {
            return Ok(candidate);
        }
    }
    Err(io::Error::new(
        io::ErrorKind::AlreadyExists,
        "unable to allocate a temporary snapshot file",
    ))
}

fn create_private_dir(path: &Path) -> io::Result<()> {
    fs::create_dir_all(path)?;
    restrict_directory_permissions(path)
}

#[cfg(unix)]
fn restrict_directory_permissions(path: &Path) -> io::Result<()> {
    fs::set_permissions(path, fs::Permissions::from_mode(0o700))
}

#[cfg(not(unix))]
fn restrict_directory_permissions(_path: &Path) -> io::Result<()> {
    Ok(())
}

#[cfg(unix)]
fn restrict_file_permissions(file: &File) -> io::Result<()> {
    file.set_permissions(fs::Permissions::from_mode(0o600))
}

#[cfg(not(unix))]
fn restrict_file_permissions(_file: &File) -> io::Result<()> {
    Ok(())
}

fn sync_parent(path: &Path) -> io::Result<()> {
    let Some(parent) = path.parent() else {
        return Ok(());
    };
    match File::open(parent).and_then(|directory| directory.sync_all()) {
        Ok(()) => Ok(()),
        Err(error) if directory_sync_unsupported(&error) => Ok(()),
        Err(error) => Err(error),
    }
}

#[cfg(unix)]
fn directory_sync_unsupported(error: &io::Error) -> bool {
    matches!(
        error.raw_os_error(),
        Some(libc::EINVAL)
            | Some(libc::ENOTSUP)
            | Some(libc::EPERM)
            | Some(libc::EBADF)
            | Some(libc::EACCES)
            | Some(libc::EISDIR)
    )
}

#[cfg(not(unix))]
fn directory_sync_unsupported(_error: &io::Error) -> bool {
    true
}

fn absolute_path(path: PathBuf) -> io::Result<PathBuf> {
    if path.as_os_str().is_empty() {
        return Err(invalid_input("snapshot state path is required"));
    }
    if path.is_absolute() {
        Ok(path)
    } else {
        Ok(std::env::current_dir()?.join(path))
    }
}

fn assert_safe_state_path(path: &Path) -> io::Result<()> {
    if path.components().any(|component| {
        let value = component.as_os_str().to_string_lossy();
        BANNED_STATE_COMPONENTS
            .iter()
            .any(|banned| value == *banned)
    }) {
        return Err(permission_denied(format!(
            "refusing vendor Desktop Commander state path: {}",
            path.display()
        )));
    }
    Ok(())
}

fn validate_optional_hash(value: Option<&str>, field: &str) -> io::Result<()> {
    if value.is_some_and(|digest| !is_sha256(digest)) {
        return Err(invalid_input(format!(
            "{field} must be a lowercase SHA-256 digest"
        )));
    }
    Ok(())
}

fn is_snapshot_id(value: &str) -> bool {
    value.len() == SNAPSHOT_PREFIX.len() + SNAPSHOT_HEX_LEN
        && value.starts_with(SNAPSHOT_PREFIX)
        && value[SNAPSHOT_PREFIX.len()..]
            .bytes()
            .all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase())
}

fn is_sha256(value: &str) -> bool {
    value.len() == SHA256_HEX_LEN
        && value
            .bytes()
            .all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase())
}

fn sha256(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

fn hex(bytes: &[u8]) -> String {
    const DIGITS: &[u8; 16] = b"0123456789abcdef";
    let mut encoded = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        encoded.push(DIGITS[(byte >> 4) as usize] as char);
        encoded.push(DIGITS[(byte & 0x0f) as usize] as char);
    }
    encoded
}

fn path_string(path: &Path) -> io::Result<String> {
    path.to_str()
        .map(str::to_owned)
        .ok_or_else(|| invalid_input(format!("snapshot path is not UTF-8: {}", path.display())))
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn random_error(error: getrandom::Error) -> io::Error {
    io::Error::new(
        io::ErrorKind::Other,
        format!("secure random generation failed: {error}"),
    )
}

fn snapshot_not_found(snapshot_id: &str) -> io::Error {
    io::Error::new(
        io::ErrorKind::NotFound,
        format!("snapshot not found: {snapshot_id}"),
    )
}

fn invalid_input(message: impl Into<String>) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidInput, message.into())
}

fn invalid_data(message: impl Into<String>) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, message.into())
}

fn permission_denied(message: impl Into<String>) -> io::Error {
    io::Error::new(io::ErrorKind::PermissionDenied, message.into())
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Fixture {
        root: PathBuf,
        work: PathBuf,
        outside: PathBuf,
        store: NativeSnapshotStore,
    }

    impl Fixture {
        fn new(name: &str) -> Self {
            let root = std::env::temp_dir().join(format!(
                "commanderd-snapshot-{name}-{}-{}",
                std::process::id(),
                now_ms()
            ));
            let work = root.join("work");
            let outside = root.join("outside");
            fs::create_dir_all(&work).unwrap();
            fs::create_dir_all(&outside).unwrap();
            let store = NativeSnapshotStore::new(root.join("store"), [work.clone()]).unwrap();
            Self {
                root,
                work,
                outside,
                store,
            }
        }

        fn target(&self, path: &Path, op: &str, post: Option<&[u8]>) -> SnapshotTarget {
            SnapshotTarget::new(path, op, post.map(sha256))
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.root);
        }
    }

    #[test]
    fn content_addressed_full_revert_restores_preimage() {
        let fixture = Fixture::new("full");
        let file = fixture.work.join("note.txt");
        fs::write(&file, b"before\n").unwrap();
        let snapshot = fixture
            .store
            .create(&[fixture.target(&file, "write", Some(b"after\n"))])
            .unwrap();

        assert!(is_snapshot_id(snapshot.snapshot_id.as_str()));
        assert_eq!(
            snapshot.files_changed(),
            vec![FileChanged {
                path: path_string(&file).unwrap(),
                op: "write".to_string(),
                hash: Some(sha256(b"after\n")),
            }]
        );
        let blob_id = snapshot.files[0].blob_id.as_deref().unwrap();
        assert_eq!(
            fs::read(fixture.store.blob_path(blob_id)).unwrap(),
            b"before\n"
        );

        fs::write(&file, b"after\n").unwrap();
        let reverted = fixture
            .store
            .revert_all(snapshot.snapshot_id.as_str())
            .unwrap();

        assert_eq!(fs::read(&file).unwrap(), b"before\n");
        assert_ne!(reverted.snapshot_id, snapshot.snapshot_id);
        assert_eq!(reverted.reverted_snapshot_id, snapshot.snapshot_id);
        let recovery = fixture.store.load(reverted.snapshot_id.as_str()).unwrap();
        assert_eq!(recovery.files[0].pre_hash, Some(sha256(b"after\n")));
    }

    #[test]
    fn equal_preimages_share_one_content_addressed_blob() {
        let fixture = Fixture::new("deduplicated");
        let first = fixture.work.join("first.txt");
        let second = fixture.work.join("second.txt");
        fs::write(&first, b"same bytes").unwrap();
        fs::write(&second, b"same bytes").unwrap();

        let snapshot = fixture
            .store
            .create(&[
                fixture.target(&first, "write", Some(b"first next")),
                fixture.target(&second, "write", Some(b"second next")),
            ])
            .unwrap();

        assert_eq!(snapshot.files[0].blob_id, snapshot.files[1].blob_id);
        let digest = snapshot.files[0].blob_id.as_deref().unwrap();
        let shard = fixture.store.blob_dir.join(&digest[..2]);
        assert_eq!(fs::read_dir(shard).unwrap().count(), 1);
    }

    #[test]
    fn selective_revert_does_not_touch_unnamed_paths() {
        let fixture = Fixture::new("selective");
        let first = fixture.work.join("first.txt");
        let second = fixture.work.join("second.txt");
        fs::write(&first, b"A0").unwrap();
        fs::write(&second, b"B0").unwrap();
        let snapshot = fixture
            .store
            .create(&[
                fixture.target(&first, "write", Some(b"A1")),
                fixture.target(&second, "write", Some(b"B1")),
            ])
            .unwrap();
        fs::write(&first, b"A1").unwrap();
        fs::write(&second, b"B1").unwrap();

        let reverted = fixture
            .store
            .revert_paths(snapshot.snapshot_id.as_str(), std::slice::from_ref(&first))
            .unwrap();

        assert_eq!(fs::read(&first).unwrap(), b"A0");
        assert_eq!(fs::read(&second).unwrap(), b"B1");
        assert_eq!(reverted.files_changed.len(), 1);
        assert_eq!(reverted.files_changed[0].path, path_string(&first).unwrap());
        let recovery = fixture.store.load(reverted.snapshot_id.as_str()).unwrap();
        assert_eq!(recovery.files.len(), 1);
        assert_eq!(recovery.files[0].path, path_string(&first).unwrap());
    }

    #[test]
    fn reverting_creation_deletes_file_and_captures_recovery_preimage() {
        let fixture = Fixture::new("creation");
        let file = fixture.work.join("created.txt");
        let snapshot = fixture
            .store
            .create(&[fixture.target(&file, "create", Some(b"fresh\n"))])
            .unwrap();
        assert!(!snapshot.files[0].existed);
        fs::write(&file, b"fresh\n").unwrap();

        let reverted = fixture
            .store
            .revert_all(snapshot.snapshot_id.as_str())
            .unwrap();

        assert!(!file.exists());
        assert_eq!(reverted.files_changed[0].op, "delete");
        let recovery = fixture.store.load(reverted.snapshot_id.as_str()).unwrap();
        assert_eq!(recovery.files[0].pre_hash, Some(sha256(b"fresh\n")));
    }

    #[test]
    fn unknown_snapshot_ids_fail_closed() {
        let fixture = Fixture::new("unknown");
        for id in [
            "../../etc/passwd",
            "snap_not-hex",
            "snap_00000000000000000000000000000000",
        ] {
            let error = fixture.store.revert_all(id).unwrap_err();
            assert_eq!(error.kind(), io::ErrorKind::NotFound);
        }
    }

    #[test]
    fn unsafe_or_unscoped_store_configuration_is_rejected_without_writes() {
        let root = std::env::temp_dir().join(format!(
            "commanderd-snapshot-config-{}-{}",
            std::process::id(),
            now_ms()
        ));
        let work = root.join("work");
        fs::create_dir_all(&work).unwrap();

        let banned = root.join(".desktop-commander-device").join("snapshots");
        let error = NativeSnapshotStore::new(&banned, [work.clone()]).unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::PermissionDenied);
        assert!(!banned.exists());

        let unscoped = root.join("unscoped");
        let error = NativeSnapshotStore::new(&unscoped, std::iter::empty::<PathBuf>()).unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::PermissionDenied);
        assert!(!unscoped.exists());
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn selective_unknown_or_escaping_path_fails_before_mutation() {
        let fixture = Fixture::new("escape");
        let file = fixture.work.join("safe.txt");
        fs::write(&file, b"before").unwrap();
        let snapshot = fixture
            .store
            .create(&[fixture.target(&file, "write", Some(b"after"))])
            .unwrap();
        fs::write(&file, b"after").unwrap();

        let unnamed = fixture.work.join("unnamed.txt");
        let error = fixture
            .store
            .revert_paths(snapshot.snapshot_id.as_str(), &[unnamed])
            .unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::NotFound);
        assert_eq!(fs::read(&file).unwrap(), b"after");

        let traversal = fixture.work.join("../outside/escaped.txt");
        let error = fixture
            .store
            .revert_paths(snapshot.snapshot_id.as_str(), &[traversal])
            .unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::PermissionDenied);
        assert_eq!(fs::read(&file).unwrap(), b"after");

        let outside = fixture.outside.join("escaped.txt");
        let error = fixture
            .store
            .create(&[fixture.target(&outside, "write", Some(b"bad"))])
            .unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::PermissionDenied);
    }

    #[test]
    fn missing_blob_fails_before_any_file_is_reverted() {
        let fixture = Fixture::new("missing-blob");
        let first = fixture.work.join("first.txt");
        let second = fixture.work.join("second.txt");
        fs::write(&first, b"A0").unwrap();
        fs::write(&second, b"B0").unwrap();
        let snapshot = fixture
            .store
            .create(&[
                fixture.target(&first, "write", Some(b"A1")),
                fixture.target(&second, "write", Some(b"B1")),
            ])
            .unwrap();
        fs::write(&first, b"A1").unwrap();
        fs::write(&second, b"B1").unwrap();
        let missing = snapshot.files[1].blob_id.as_deref().unwrap();
        fs::remove_file(fixture.store.blob_path(missing)).unwrap();

        let error = fixture
            .store
            .revert_all(snapshot.snapshot_id.as_str())
            .unwrap_err();

        assert_eq!(error.kind(), io::ErrorKind::NotFound);
        assert_eq!(fs::read(&first).unwrap(), b"A1");
        assert_eq!(fs::read(&second).unwrap(), b"B1");
    }

    #[test]
    fn tampered_metadata_cannot_redirect_revert_outside_scope() {
        let fixture = Fixture::new("tampered");
        let file = fixture.work.join("safe.txt");
        fs::write(&file, b"before").unwrap();
        let snapshot = fixture
            .store
            .create(&[fixture.target(&file, "write", Some(b"after"))])
            .unwrap();
        fs::write(&file, b"after").unwrap();

        let metadata_path = fixture.store.meta_path(&snapshot.snapshot_id);
        let mut record: SnapshotRecord =
            serde_json::from_slice(&fs::read(&metadata_path).unwrap()).unwrap();
        record.files[0].path = path_string(&fixture.outside.join("escaped.txt")).unwrap();
        fs::write(&metadata_path, serde_json::to_vec(&record).unwrap()).unwrap();

        let error = fixture
            .store
            .revert_all(snapshot.snapshot_id.as_str())
            .unwrap_err();

        assert_eq!(error.kind(), io::ErrorKind::PermissionDenied);
        assert_eq!(fs::read(&file).unwrap(), b"after");
        assert!(!fixture.outside.join("escaped.txt").exists());
    }
}
