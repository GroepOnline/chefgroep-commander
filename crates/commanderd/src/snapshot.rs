//! Device-local content-addressed pre-image snapshots and revert.
//!
//! Callers pass already-authorized target roots when opening the store. Target
//! access is then performed relative to opened directory handles with symlink
//! traversal disabled, so persisted metadata, selective path input, and pathname
//! replacement cannot redirect capture or revert outside the caller's scope.

use getrandom::fill as fill_random;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
#[cfg(unix)]
use std::ffi::{CString, OsStr, OsString};
use std::fmt;
#[cfg(not(unix))]
use std::fs::OpenOptions;
use std::fs::{self, File};
use std::io::{self, Read, Write};
#[cfg(unix)]
use std::os::fd::{AsRawFd, FromRawFd};
#[cfg(unix)]
use std::os::unix::ffi::OsStrExt;
#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;
use std::path::{Component, Path, PathBuf};
#[cfg(test)]
use std::sync::atomic::{AtomicUsize, Ordering};
#[cfg(any(unix, test))]
use std::sync::Arc;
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

#[derive(Debug)]
pub struct RevertFailure {
    recovery: RevertResult,
    source: io::Error,
}

impl RevertFailure {
    /// Durable recovery receipt for the subset applied before failure.
    pub fn recovery(&self) -> &RevertResult {
        &self.recovery
    }
}

impl fmt::Display for RevertFailure {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            formatter,
            "{}; recover applied paths with snapshot {}",
            self.source, self.recovery.snapshot_id
        )
    }
}

impl std::error::Error for RevertFailure {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        Some(&self.source)
    }
}

/// Extract the durable receipt from a failed, partially applied revert.
pub fn revert_recovery(error: &io::Error) -> Option<&RevertResult> {
    error
        .get_ref()
        .and_then(|source| source.downcast_ref::<RevertFailure>())
        .map(RevertFailure::recovery)
}

/// Extract the underlying I/O failure while preserving the recovery receipt.
pub fn revert_failure(error: &io::Error) -> Option<&io::Error> {
    error
        .get_ref()
        .and_then(|source| source.downcast_ref::<RevertFailure>())
        .map(|failure| &failure.source)
}

#[derive(Clone, Debug)]
pub struct NativeSnapshotStore {
    root: PathBuf,
    meta_dir: PathBuf,
    blob_dir: PathBuf,
    #[cfg(unix)]
    meta_handle: Arc<File>,
    #[cfg(unix)]
    blob_handle: Arc<File>,
    allowed_directories: Vec<AllowedDirectory>,
    #[cfg(test)]
    fail_revert_after: Arc<AtomicUsize>,
}

#[derive(Clone, Debug)]
struct AllowedDirectory {
    path: PathBuf,
    #[cfg(unix)]
    handle: Arc<File>,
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
    target: BoundTarget,
    current: Option<Vec<u8>>,
    desired: Option<Vec<u8>>,
    op: String,
}

#[derive(Debug)]
struct BoundTarget {
    path: PathBuf,
    #[cfg(unix)]
    parent: File,
    #[cfg(unix)]
    name: OsString,
}

#[cfg(unix)]
fn acquire_target_locks(plans: &[RevertPlan]) -> io::Result<Vec<File>> {
    use std::os::unix::fs::MetadataExt;

    let mut parents = Vec::with_capacity(plans.len());
    for plan in plans {
        let handle = openat_file(
            &plan.target.parent,
            OsStr::new("."),
            libc::O_RDONLY | libc::O_DIRECTORY | nofollow_flag(),
        )?;
        let metadata = handle.metadata()?;
        parents.push((metadata.dev(), metadata.ino(), handle));
    }
    parents.sort_by_key(|(device, inode, _)| (*device, *inode));
    parents.dedup_by(|left, right| left.0 == right.0 && left.1 == right.1);
    for (_, _, parent) in &parents {
        syscall_result(unsafe { libc::flock(parent.as_raw_fd(), libc::LOCK_EX) })?;
    }
    Ok(parents.into_iter().map(|(_, _, parent)| parent).collect())
}

#[cfg(not(unix))]
fn acquire_target_locks(_plans: &[RevertPlan]) -> io::Result<Vec<File>> {
    Err(io::Error::new(
        io::ErrorKind::Unsupported,
        "snapshot revert locks require unix descriptor support",
    ))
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
            if !allowed
                .iter()
                .any(|allowed: &AllowedDirectory| allowed.path == canonical)
            {
                allowed.push(AllowedDirectory::open(canonical)?);
            }
        }
        if allowed.is_empty() {
            return Err(permission_denied(
                "snapshot target roots are empty; explicit filesystem scope is required",
            ));
        }

        #[cfg(unix)]
        let root_handle = open_or_create_private_path(&root)?;
        #[cfg(not(unix))]
        create_private_dir(&root)?;
        let root = fs::canonicalize(root)?;
        assert_safe_state_path(&root)?;
        let meta_dir = root.join("meta");
        let blob_dir = root.join("blobs");
        #[cfg(unix)]
        let meta_handle = Arc::new(open_or_create_private_directory(
            &root_handle,
            OsStr::new("meta"),
        )?);
        #[cfg(unix)]
        let blob_handle = Arc::new(open_or_create_private_directory(
            &root_handle,
            OsStr::new("blobs"),
        )?);
        #[cfg(not(unix))]
        create_private_dir(&meta_dir)?;
        #[cfg(not(unix))]
        create_private_dir(&blob_dir)?;

        Ok(Self {
            root,
            meta_dir,
            blob_dir,
            #[cfg(unix)]
            meta_handle,
            #[cfg(unix)]
            blob_handle,
            allowed_directories: allowed,
            #[cfg(test)]
            fail_revert_after: Arc::new(AtomicUsize::new(usize::MAX)),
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
                pre_image: self.read_confined_target(&path)?,
                path,
                op: target.op.clone(),
                post_hash: target.post_hash.clone(),
            });
        }
        self.persist_captured(&captured)
    }

    pub fn load(&self, snapshot_id: &str) -> io::Result<SnapshotRecord> {
        let snapshot_id = SnapshotId::parse(snapshot_id)?;
        let bytes = self.read_metadata(&snapshot_id)?;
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

        for file in &selected {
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
            let target = self.bind_target(&target)?;
            plans.push(RevertPlan {
                target,
                current: None,
                desired,
                op: if file.existed {
                    "restore".to_string()
                } else {
                    "delete".to_string()
                },
            });
        }

        // `flock` is advisory: native Commander revert participants cooperate
        // across cloned stores and processes. External writers do not participate;
        // the checks below detect observed drift, not an OS-level compare-and-swap.
        let _target_locks = acquire_target_locks(&plans)?;
        for (plan, file) in plans.iter_mut().zip(selected.iter()) {
            let current = plan.target.read()?;
            assert_post_hash(file, current.as_deref())?;
            plan.current = current;
        }

        let recovery_files: Vec<_> = plans
            .iter()
            .map(|plan| CapturedFile {
                path: plan.target.path.clone(),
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
            let result = (|| {
                // Optimistic concurrency check immediately before each mutation.
                self.assert_current_unchanged(plan)?;
                #[cfg(test)]
                self.maybe_fail_revert()?;
                match &plan.desired {
                    Some(bytes) => plan.target.write_atomic(bytes, false),
                    None => {
                        if plan.current.is_some() {
                            plan.target.remove()?;
                        }
                        Ok(())
                    }
                }
            })();
            let changed = FileChanged {
                path: path_string(&plan.target.path)?,
                op: plan.op.clone(),
                hash: plan.desired.as_deref().map(sha256),
            };
            if let Err(source) = result {
                // A rename/unlink may have committed before parent fsync failed.
                // Include that path when its observed state is already desired.
                if plan.target.read().ok().flatten().as_deref() == plan.desired.as_deref() {
                    files_changed.push(changed);
                }
                let recovery = RevertResult {
                    snapshot_id: recovery.snapshot_id.clone(),
                    reverted_snapshot_id: record.snapshot_id.clone(),
                    files_changed: files_changed.clone(),
                };
                return Err(io::Error::new(
                    source.kind(),
                    RevertFailure { recovery, source },
                ));
            }
            files_changed.push(changed);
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
        self.persist_record(&record)?;
        Ok(record)
    }

    fn put_blob(&self, bytes: &[u8]) -> io::Result<String> {
        let digest = sha256(bytes);
        #[cfg(unix)]
        let target = self.bind_blob(&digest, true)?;
        #[cfg(unix)]
        if let Some(existing) = target.read()? {
            if existing != bytes || sha256(&existing) != digest {
                return Err(invalid_data(format!(
                    "content-addressed blob is corrupt: {digest}"
                )));
            }
            return Ok(digest);
        }
        #[cfg(unix)]
        target.write_atomic(bytes, true)?;
        #[cfg(unix)]
        let persisted = target
            .read()?
            .ok_or_else(|| invalid_data("persisted blob disappeared"))?;
        #[cfg(not(unix))]
        let persisted = {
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
            fs::read(&path)?
        };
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
        #[cfg(unix)]
        let bytes = self.bind_blob(blob_id, false)?.read()?.ok_or_else(|| {
            io::Error::new(
                io::ErrorKind::NotFound,
                format!(
                    "pre-image blob {blob_id} is missing for snapshot path {}",
                    file.path
                ),
            )
        })?;
        #[cfg(not(unix))]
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
            self.bind_target(&stored)?;
            if !unique_paths.insert(stored) {
                return Err(invalid_data("snapshot metadata contains duplicate paths"));
            }
        }
        Ok(())
    }

    fn assert_current_unchanged(&self, plan: &RevertPlan) -> io::Result<()> {
        let current = plan.target.read()?;
        if current != plan.current {
            return Err(io::Error::new(
                io::ErrorKind::WouldBlock,
                format!(
                    "snapshot revert conflict: target changed during revert: {}",
                    plan.target.path.display()
                ),
            ));
        }
        Ok(())
    }

    fn persist_record(&self, record: &SnapshotRecord) -> io::Result<()> {
        let mut payload = serde_json::to_vec_pretty(record)
            .map_err(|error| invalid_data(format!("serialize snapshot metadata: {error}")))?;
        payload.push(b'\n');
        #[cfg(unix)]
        {
            self.bind_metadata(&record.snapshot_id)?
                .write_atomic(&payload, true)
        }
        #[cfg(not(unix))]
        {
            atomic_write_file(&self.meta_path(&record.snapshot_id), &payload, true)
        }
    }

    #[cfg(test)]
    fn fail_revert_after(&self, applied: usize) {
        self.fail_revert_after.store(applied, Ordering::SeqCst);
    }

    #[cfg(test)]
    fn maybe_fail_revert(&self) -> io::Result<()> {
        match self
            .fail_revert_after
            .fetch_update(Ordering::SeqCst, Ordering::SeqCst, |remaining| {
                Some(if remaining == 0 {
                    usize::MAX
                } else {
                    remaining - 1
                })
            }) {
            Ok(0) => Err(io::Error::other("injected revert failure")),
            _ => Ok(()),
        }
    }

    fn resolve_confined(&self, path: &Path) -> io::Result<PathBuf> {
        if !path.is_absolute() || path.components().any(|part| part == Component::ParentDir) {
            return Err(permission_denied(format!(
                "snapshot path must be absolute and traversal-free: {}",
                path.display()
            )));
        }
        let resolved = canonicalize_allow_missing(path)?;
        let allowed = self
            .allowed_directories
            .iter()
            .filter(|allowed| resolved == allowed.path || resolved.starts_with(&allowed.path))
            .try_fold(false, |matched, allowed| {
                Ok::<_, io::Error>(matched || root_identity_matches(allowed)?)
            })?;
        if !allowed {
            return Err(permission_denied(format!(
                "snapshot path escapes or no longer matches an allowed root: {}",
                path.display()
            )));
        }
        Ok(resolved)
    }

    fn read_confined_target(&self, path: &Path) -> io::Result<Option<Vec<u8>>> {
        self.bind_target(path)?.read()
    }

    fn bind_target(&self, path: &Path) -> io::Result<BoundTarget> {
        let resolved = self.resolve_confined(path)?;
        // A valid ancestor must not authorize access through a displaced nested root's handle.
        let allowed = self
            .allowed_directories
            .iter()
            .filter(|allowed| resolved == allowed.path || resolved.starts_with(&allowed.path))
            .filter(|allowed| root_identity_matches(allowed).unwrap_or(false))
            .max_by_key(|allowed| allowed.path.components().count())
            .ok_or_else(|| permission_denied("snapshot path has no allowed root"))?;
        BoundTarget::open(allowed, resolved)
    }

    fn allocate_snapshot_id(&self) -> io::Result<SnapshotId> {
        for _ in 0..16 {
            let mut random = [0_u8; 16];
            fill_random(&mut random).map_err(random_error)?;
            let id = SnapshotId(format!("{SNAPSHOT_PREFIX}{}", hex(&random)));
            #[cfg(unix)]
            let exists = self.bind_metadata(&id)?.read()?.is_some();
            #[cfg(not(unix))]
            let exists = self.meta_path(&id).exists();
            if !exists {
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

    #[cfg(unix)]
    fn bind_metadata(&self, snapshot_id: &SnapshotId) -> io::Result<BoundTarget> {
        Ok(BoundTarget {
            path: self.meta_path(snapshot_id),
            parent: self.meta_handle.try_clone()?,
            name: OsString::from(format!("{}.json", snapshot_id.as_str())),
        })
    }

    #[cfg(unix)]
    fn read_metadata(&self, snapshot_id: &SnapshotId) -> io::Result<Vec<u8>> {
        self.bind_metadata(snapshot_id)?
            .read()?
            .ok_or_else(|| snapshot_not_found(snapshot_id.as_str()))
    }

    #[cfg(not(unix))]
    fn read_metadata(&self, snapshot_id: &SnapshotId) -> io::Result<Vec<u8>> {
        fs::read(self.meta_path(snapshot_id)).map_err(|error| {
            if error.kind() == io::ErrorKind::NotFound {
                snapshot_not_found(snapshot_id.as_str())
            } else {
                error
            }
        })
    }

    #[cfg(unix)]
    fn bind_blob(&self, digest: &str, create_shard: bool) -> io::Result<BoundTarget> {
        let shard = OsStr::new(&digest[..2]);
        let parent = if create_shard {
            open_or_create_private_directory(&self.blob_handle, shard)?
        } else {
            open_relative_directory(&self.blob_handle, Path::new(shard), &self.blob_dir)?
        };
        Ok(BoundTarget {
            path: self.blob_path(digest),
            parent,
            name: OsString::from(digest),
        })
    }
}

impl AllowedDirectory {
    fn open(path: PathBuf) -> io::Result<Self> {
        #[cfg(unix)]
        let handle = Arc::new(open_directory(&path)?);
        Ok(Self {
            path,
            #[cfg(unix)]
            handle,
        })
    }
}

#[cfg(unix)]
fn root_identity_matches(allowed: &AllowedDirectory) -> io::Result<bool> {
    use std::os::unix::fs::MetadataExt;

    let current = fs::symlink_metadata(&allowed.path)?;
    if current.file_type().is_symlink() {
        return Ok(false);
    }
    let opened = allowed.handle.metadata()?;
    Ok(current.dev() == opened.dev() && current.ino() == opened.ino())
}

#[cfg(not(unix))]
fn root_identity_matches(_allowed: &AllowedDirectory) -> io::Result<bool> {
    Ok(true)
}

impl BoundTarget {
    #[cfg(unix)]
    fn open(allowed: &AllowedDirectory, path: PathBuf) -> io::Result<Self> {
        let relative = path.strip_prefix(&allowed.path).map_err(|_| {
            permission_denied(format!(
                "snapshot path escapes allowed root: {}",
                path.display()
            ))
        })?;
        let name = relative.file_name().ok_or_else(|| {
            invalid_input(format!(
                "snapshot target is not a file path: {}",
                path.display()
            ))
        })?;
        let name = name.to_os_string();
        let parent = relative.parent().unwrap_or_else(|| Path::new(""));
        let parent = open_relative_directory(&allowed.handle, parent, &path)?;
        Ok(Self { path, parent, name })
    }

    #[cfg(not(unix))]
    fn open(_allowed: &AllowedDirectory, path: PathBuf) -> io::Result<Self> {
        Err(io::Error::new(
            io::ErrorKind::Unsupported,
            format!(
                "secure snapshot target handles are unavailable on this platform: {}",
                path.display()
            ),
        ))
    }

    #[cfg(unix)]
    fn read(&self) -> io::Result<Option<Vec<u8>>> {
        match openat_file(
            &self.parent,
            &self.name,
            libc::O_RDONLY | libc::O_NONBLOCK | nofollow_flag(),
        ) {
            Ok(mut file) => {
                let metadata = file.metadata()?;
                if !metadata.is_file() {
                    return Err(invalid_input(format!(
                        "snapshot target is not a regular file: {}",
                        self.path.display()
                    )));
                }
                let mut bytes = Vec::new();
                file.read_to_end(&mut bytes)?;
                Ok(Some(bytes))
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error),
        }
    }

    #[cfg(not(unix))]
    fn read(&self) -> io::Result<Option<Vec<u8>>> {
        Err(io::Error::new(
            io::ErrorKind::Unsupported,
            "secure snapshot target handles are unavailable on this platform",
        ))
    }

    #[cfg(unix)]
    fn write_atomic(&self, bytes: &[u8], private: bool) -> io::Result<()> {
        let existing_permissions = match openat_file(
            &self.parent,
            &self.name,
            libc::O_RDONLY | libc::O_NONBLOCK | nofollow_flag(),
        ) {
            Ok(file) => {
                if !file.metadata()?.is_file() {
                    return Err(invalid_input(format!(
                        "snapshot target is not a regular file: {}",
                        self.path.display()
                    )));
                }
                Some(file.metadata()?.permissions())
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => None,
            Err(error) => return Err(error),
        };
        let (temporary_name, mut temporary) = self.create_temporary()?;
        let result = (|| {
            if private {
                restrict_file_permissions(&temporary)?;
            } else if let Some(permissions) = existing_permissions {
                temporary.set_permissions(permissions)?;
            }
            temporary.write_all(bytes)?;
            temporary.sync_all()?;
            drop(temporary);
            renameat(&self.parent, &temporary_name, &self.name)?;
            self.parent.sync_all()
        })();
        if result.is_err() {
            let _ = unlinkat(&self.parent, &temporary_name);
        }
        result
    }

    #[cfg(not(unix))]
    fn write_atomic(&self, _bytes: &[u8], _private: bool) -> io::Result<()> {
        Err(io::Error::new(
            io::ErrorKind::Unsupported,
            "secure snapshot target handles are unavailable on this platform",
        ))
    }

    #[cfg(unix)]
    fn remove(&self) -> io::Result<()> {
        unlinkat(&self.parent, &self.name)?;
        self.parent.sync_all()
    }

    #[cfg(not(unix))]
    fn remove(&self) -> io::Result<()> {
        Err(io::Error::new(
            io::ErrorKind::Unsupported,
            "secure snapshot target handles are unavailable on this platform",
        ))
    }

    #[cfg(unix)]
    fn create_temporary(&self) -> io::Result<(OsString, File)> {
        let name = self.name.to_string_lossy();
        for _ in 0..16 {
            let mut random = [0_u8; 8];
            fill_random(&mut random).map_err(random_error)?;
            let candidate = OsString::from(format!(
                ".{name}.{}.{}.tmp",
                std::process::id(),
                hex(&random)
            ));
            match openat_file(
                &self.parent,
                &candidate,
                libc::O_WRONLY | libc::O_CREAT | libc::O_EXCL | nofollow_flag(),
            ) {
                Ok(file) => return Ok((candidate, file)),
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => continue,
                Err(error) => return Err(error),
            }
        }
        Err(io::Error::new(
            io::ErrorKind::AlreadyExists,
            "unable to allocate a temporary snapshot file",
        ))
    }
}

fn assert_post_hash(file: &SnapshotFile, current: Option<&[u8]>) -> io::Result<()> {
    let matches = match (file.post_hash.as_deref(), current) {
        (Some(expected), Some(bytes)) => sha256(bytes) == expected,
        (None, None) => true,
        _ => false,
    };
    if !matches {
        return Err(io::Error::new(
            io::ErrorKind::WouldBlock,
            format!(
                "snapshot revert conflict: current state does not match post_hash: {}",
                file.path
            ),
        ));
    }
    Ok(())
}

#[cfg(unix)]
const fn nofollow_flag() -> i32 {
    libc::O_NOFOLLOW
}

#[cfg(unix)]
fn open_directory(path: &Path) -> io::Result<File> {
    let path = c_string(path.as_os_str())?;
    let fd = unsafe {
        libc::open(
            path.as_ptr(),
            libc::O_RDONLY | libc::O_DIRECTORY | libc::O_CLOEXEC | nofollow_flag(),
        )
    };
    file_from_fd(fd)
}

#[cfg(unix)]
fn open_or_create_private_directory(parent: &File, name: &OsStr) -> io::Result<File> {
    let name_c = c_string(name)?;
    let result = unsafe { libc::mkdirat(parent.as_raw_fd(), name_c.as_ptr(), 0o700) };
    let created = result == 0;
    if result != 0 && io::Error::last_os_error().kind() != io::ErrorKind::AlreadyExists {
        return Err(io::Error::last_os_error());
    }
    let directory = openat_file(
        parent,
        name,
        libc::O_RDONLY | libc::O_DIRECTORY | nofollow_flag(),
    )?;
    let result = unsafe { libc::fchmod(directory.as_raw_fd(), 0o700) };
    syscall_result(result)?;
    if created {
        parent.sync_all()?;
    }
    Ok(directory)
}

#[cfg(unix)]
fn open_or_create_private_path(path: &Path) -> io::Result<File> {
    let mut current = open_directory(Path::new("/"))?;
    let components: Vec<_> = path.components().collect();
    for (index, component) in components.iter().enumerate() {
        let Component::Normal(name) = component else {
            continue;
        };
        let name_c = c_string(name)?;
        let created = unsafe { libc::mkdirat(current.as_raw_fd(), name_c.as_ptr(), 0o700) } == 0;
        if !created && io::Error::last_os_error().kind() != io::ErrorKind::AlreadyExists {
            return Err(io::Error::last_os_error());
        }
        let next = openat_file(
            &current,
            name,
            libc::O_RDONLY | libc::O_DIRECTORY | nofollow_flag(),
        )?;
        if index + 1 == components.len() {
            syscall_result(unsafe { libc::fchmod(next.as_raw_fd(), 0o700) })?;
        }
        if created {
            current.sync_all()?;
        }
        current = next;
    }
    Ok(current)
}

#[cfg(unix)]
fn open_relative_directory(root: &File, relative: &Path, display: &Path) -> io::Result<File> {
    let mut current = root.try_clone()?;
    for component in relative.components() {
        let Component::Normal(name) = component else {
            return Err(permission_denied(format!(
                "snapshot path has invalid component: {}",
                display.display()
            )));
        };
        current = openat_file(
            &current,
            name,
            libc::O_RDONLY | libc::O_DIRECTORY | nofollow_flag(),
        )
        .map_err(|error| {
            if error.raw_os_error() == Some(libc::ELOOP) {
                permission_denied(format!(
                    "snapshot path contains a symlinked ancestor: {}",
                    display.display()
                ))
            } else {
                error
            }
        })?;
    }
    Ok(current)
}

#[cfg(unix)]
fn openat_file(directory: &File, name: &OsStr, flags: i32) -> io::Result<File> {
    let name = c_string(name)?;
    let fd = unsafe {
        libc::openat(
            directory.as_raw_fd(),
            name.as_ptr(),
            flags | libc::O_CLOEXEC,
            0o600,
        )
    };
    file_from_fd(fd)
}

#[cfg(unix)]
fn renameat(directory: &File, source: &OsStr, destination: &OsStr) -> io::Result<()> {
    let source = c_string(source)?;
    let destination = c_string(destination)?;
    let result = unsafe {
        libc::renameat(
            directory.as_raw_fd(),
            source.as_ptr(),
            directory.as_raw_fd(),
            destination.as_ptr(),
        )
    };
    syscall_result(result)
}

#[cfg(unix)]
fn unlinkat(directory: &File, name: &OsStr) -> io::Result<()> {
    let name = c_string(name)?;
    let result = unsafe { libc::unlinkat(directory.as_raw_fd(), name.as_ptr(), 0) };
    syscall_result(result)
}

#[cfg(unix)]
fn c_string(value: &OsStr) -> io::Result<CString> {
    CString::new(value.as_bytes()).map_err(|_| invalid_input("snapshot path contains a NUL byte"))
}

#[cfg(unix)]
fn file_from_fd(fd: i32) -> io::Result<File> {
    if fd < 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(unsafe { File::from_raw_fd(fd) })
    }
}

#[cfg(unix)]
fn syscall_result(result: i32) -> io::Result<()> {
    if result < 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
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

#[cfg(not(unix))]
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

#[cfg(not(unix))]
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

#[cfg(not(unix))]
fn create_private_dir(path: &Path) -> io::Result<()> {
    fs::create_dir_all(path)?;
    restrict_directory_permissions(path)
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

#[cfg(not(unix))]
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
    hex(&Sha256::digest(bytes))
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
    io::Error::other(format!("secure random generation failed: {error}"))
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

    #[test]
    fn sha256_persisted_digest_format_is_stable() {
        assert_eq!(
            sha256(b""),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
        assert_eq!(
            sha256(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }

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
    fn stale_snapshot_post_hash_conflicts_without_overwriting_drift() {
        let fixture = Fixture::new("post-hash-conflict");
        let file = fixture.work.join("note.txt");
        fs::write(&file, b"A").unwrap();
        let snapshot = fixture
            .store
            .create(&[fixture.target(&file, "write", Some(b"B"))])
            .unwrap();
        fs::write(&file, b"C").unwrap();

        let error = fixture
            .store
            .revert_all(snapshot.snapshot_id.as_str())
            .unwrap_err();

        assert_eq!(error.kind(), io::ErrorKind::WouldBlock);
        assert_eq!(fs::read(&file).unwrap(), b"C");
    }

    #[test]
    fn expected_deletion_conflicts_when_a_file_now_exists() {
        let fixture = Fixture::new("post-hash-delete-conflict");
        let file = fixture.work.join("removed.txt");
        fs::write(&file, b"before").unwrap();
        let snapshot = fixture
            .store
            .create(&[fixture.target(&file, "delete", None)])
            .unwrap();
        fs::remove_file(&file).unwrap();
        fs::write(&file, b"replacement").unwrap();

        let error = fixture
            .store
            .revert_all(snapshot.snapshot_id.as_str())
            .unwrap_err();

        assert_eq!(error.kind(), io::ErrorKind::WouldBlock);
        assert_eq!(fs::read(&file).unwrap(), b"replacement");
    }

    // A regression in flock or FIFO handling must fail this test, not hang CI.
    #[cfg(unix)]
    fn bounded_test_child(name: &str) -> bool {
        use std::process::{Command, Stdio};
        use std::time::{Duration, Instant};

        const CHILD_TEST: &str = "COMMANDER_SNAPSHOT_CHILD_TEST";
        if std::env::var(CHILD_TEST).as_deref() == Ok(name) {
            return true;
        }
        let mut child = Command::new(std::env::current_exe().unwrap())
            .args(["--exact", name, "--nocapture"])
            .env(CHILD_TEST, name)
            .stdin(Stdio::null())
            .spawn()
            .unwrap();
        let deadline = Instant::now() + Duration::from_secs(10);
        loop {
            if let Some(status) = child.try_wait().unwrap() {
                assert!(status.success(), "snapshot child failed: {status}");
                return false;
            }
            if Instant::now() >= deadline {
                let _ = child.kill();
                let _ = child.wait();
                panic!("snapshot child exceeded deadline: {name}");
            }
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    #[cfg(unix)]
    #[test]
    fn revert_locks_exclude_other_handles_and_release_with_live_store() {
        if !bounded_test_child(
            "snapshot::tests::revert_locks_exclude_other_handles_and_release_with_live_store",
        ) {
            return;
        }
        let fixture = Fixture::new("lock-lifetime");
        let file = fixture.work.join("note.txt");
        fs::write(&file, b"before").unwrap();
        let plans = [RevertPlan {
            target: fixture.store.bind_target(&file).unwrap(),
            current: None,
            desired: None,
            op: "restore".to_string(),
        }];
        let locks = acquire_target_locks(&plans).unwrap();
        let probe = openat_file(
            &plans[0].target.parent,
            OsStr::new("."),
            libc::O_RDONLY | libc::O_DIRECTORY | nofollow_flag(),
        )
        .unwrap();
        assert_eq!(
            unsafe { libc::flock(probe.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) },
            -1
        );
        assert_eq!(io::Error::last_os_error().kind(), io::ErrorKind::WouldBlock);
        drop(locks);
        // Store and BoundTarget stay alive: no duplicated OFD may retain the lock.
        assert_eq!(
            unsafe { libc::flock(probe.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) },
            0
        );
    }

    #[cfg(unix)]
    #[test]
    fn clones_and_separate_stores_serialize_same_target_revert() {
        use std::sync::Barrier;
        use std::thread;

        if !bounded_test_child(
            "snapshot::tests::clones_and_separate_stores_serialize_same_target_revert",
        ) {
            return;
        }
        let fixture = Fixture::new("concurrent-revert");
        let file = fixture.work.join("note.txt");
        let other =
            NativeSnapshotStore::new(fixture.root.join("store"), [fixture.work.clone()]).unwrap();
        for competitor in [fixture.store.clone(), other] {
            fs::write(&file, b"first pre-image").unwrap();
            let first_snapshot = fixture
                .store
                .create(&[fixture.target(&file, "write", Some(b"after"))])
                .unwrap();
            fs::write(&file, b"second pre-image").unwrap();
            let second_snapshot = competitor
                .create(&[fixture.target(&file, "write", Some(b"after"))])
                .unwrap();
            fs::write(&file, b"after").unwrap();
            let barrier = Barrier::new(2);
            let (first, second) = thread::scope(|scope| {
                let first = scope.spawn(|| {
                    barrier.wait();
                    fixture
                        .store
                        .revert_all(first_snapshot.snapshot_id.as_str())
                });
                let second = scope.spawn(|| {
                    barrier.wait();
                    competitor.revert_all(second_snapshot.snapshot_id.as_str())
                });
                (first.join().unwrap(), second.join().unwrap())
            });
            assert_eq!(usize::from(first.is_ok()) + usize::from(second.is_ok()), 1);
            let expected = if first.is_ok() {
                b"first pre-image".as_slice()
            } else {
                b"second pre-image".as_slice()
            };
            assert_eq!(fs::read(&file).unwrap(), expected);
            let error = first.err().or_else(|| second.err()).unwrap();
            assert_eq!(error.kind(), io::ErrorKind::WouldBlock);
        }
    }

    #[test]
    fn partial_revert_error_returns_a_durable_recovery_receipt() {
        let fixture = Fixture::new("partial-recovery");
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
        fixture.store.fail_revert_after(1);

        let error = fixture
            .store
            .revert_all(snapshot.snapshot_id.as_str())
            .unwrap_err();
        let receipt = revert_recovery(&error).expect("partial revert must return recovery receipt");

        assert_eq!(receipt.files_changed.len(), 1);
        assert_eq!(receipt.files_changed[0].path, path_string(&first).unwrap());
        assert_eq!(fs::read(&first).unwrap(), b"A0");
        assert_eq!(fs::read(&second).unwrap(), b"B1");
        let recovery = fixture.store.load(receipt.snapshot_id.as_str()).unwrap();
        assert_eq!(recovery.files.len(), 2);
        let recovered = fixture
            .store
            .revert_paths(receipt.snapshot_id.as_str(), std::slice::from_ref(&first))
            .unwrap();
        assert_eq!(recovered.files_changed.len(), 1);
        assert_eq!(fs::read(&first).unwrap(), b"A1");
        assert_eq!(fs::read(&second).unwrap(), b"B1");
    }

    #[cfg(unix)]
    #[test]
    fn opened_allowed_root_prevents_ancestor_replacement_escape() {
        use std::os::unix::fs::symlink;

        let fixture = Fixture::new("root-replacement");
        let file = fixture.work.join("note.txt");
        fs::write(&file, b"inside").unwrap();
        let displaced = fixture.root.join("displaced-work");
        fs::rename(&fixture.work, &displaced).unwrap();
        symlink(&fixture.outside, &fixture.work).unwrap();
        fs::write(fixture.outside.join("note.txt"), b"outside").unwrap();

        let error = fixture
            .store
            .create(&[fixture.target(&file, "write", Some(b"after"))])
            .unwrap_err();

        assert_eq!(error.kind(), io::ErrorKind::PermissionDenied);
        assert_eq!(
            fs::read(fixture.outside.join("note.txt")).unwrap(),
            b"outside"
        );
        assert_eq!(fs::read(displaced.join("note.txt")).unwrap(), b"inside");
    }

    #[cfg(unix)]
    #[test]
    fn replaced_nested_root_capture_uses_valid_ancestor() {
        let fixture = Fixture::new("nested-root-capture");
        let nested = fixture.work.join("nested");
        fs::create_dir(&nested).unwrap();
        let file = nested.join("note.txt");
        fs::write(&file, b"displaced contents").unwrap();
        let store = NativeSnapshotStore::new(
            fixture.root.join("nested-store"),
            [fixture.work.clone(), nested.clone()],
        )
        .unwrap();

        let displaced = fixture.outside.join("displaced-nested");
        fs::rename(&nested, &displaced).unwrap();
        fs::create_dir(&nested).unwrap();
        fs::write(&file, b"replacement contents").unwrap();

        let snapshot = store
            .create(&[fixture.target(&file, "write", Some(b"after"))])
            .unwrap();

        assert_eq!(snapshot.files[0].path, path_string(&file).unwrap());
        assert_eq!(
            snapshot.files[0].pre_hash,
            Some(sha256(b"replacement contents"))
        );
        assert_eq!(
            store.read_blob(&snapshot.files[0]).unwrap(),
            b"replacement contents"
        );
        assert_eq!(
            fs::read(displaced.join("note.txt")).unwrap(),
            b"displaced contents"
        );
    }

    #[cfg(unix)]
    #[test]
    fn replaced_nested_root_revert_uses_valid_ancestor() {
        let fixture = Fixture::new("nested-root-revert");
        let nested = fixture.work.join("nested");
        fs::create_dir(&nested).unwrap();
        let file = nested.join("note.txt");
        fs::write(&file, b"before").unwrap();
        let store = NativeSnapshotStore::new(
            fixture.root.join("nested-store"),
            [fixture.work.clone(), nested.clone()],
        )
        .unwrap();
        let snapshot = store
            .create(&[fixture.target(&file, "write", Some(b"after"))])
            .unwrap();
        fs::write(&file, b"after").unwrap();

        let displaced = fixture.outside.join("displaced-nested");
        fs::rename(&nested, &displaced).unwrap();
        fs::create_dir(&nested).unwrap();
        fs::write(&file, b"after").unwrap();

        let reverted = store.revert_all(snapshot.snapshot_id.as_str()).unwrap();

        assert_eq!(fs::read(&file).unwrap(), b"before");
        assert_eq!(fs::read(displaced.join("note.txt")).unwrap(), b"after");
        assert_eq!(reverted.files_changed.len(), 1);
        assert_eq!(reverted.files_changed[0].path, path_string(&file).unwrap());
        let recovery = store.load(reverted.snapshot_id.as_str()).unwrap();
        assert_eq!(recovery.files[0].pre_hash, Some(sha256(b"after")));
    }

    #[cfg(unix)]
    #[test]
    fn replaced_allowed_root_cannot_redirect_revert() {
        use std::os::unix::fs::symlink;

        let fixture = Fixture::new("revert-root-replacement");
        let file = fixture.work.join("note.txt");
        fs::write(&file, b"before").unwrap();
        let snapshot = fixture
            .store
            .create(&[fixture.target(&file, "write", Some(b"after"))])
            .unwrap();
        fs::write(&file, b"after").unwrap();
        let displaced = fixture.root.join("displaced-work");
        fs::rename(&fixture.work, &displaced).unwrap();
        symlink(&fixture.outside, &fixture.work).unwrap();
        fs::write(fixture.outside.join("note.txt"), b"after").unwrap();

        let error = fixture
            .store
            .revert_all(snapshot.snapshot_id.as_str())
            .unwrap_err();

        assert_eq!(error.kind(), io::ErrorKind::PermissionDenied);
        assert_eq!(
            fs::read(fixture.outside.join("note.txt")).unwrap(),
            b"after"
        );
        assert_eq!(fs::read(displaced.join("note.txt")).unwrap(), b"after");
    }

    #[cfg(unix)]
    #[test]
    fn symlinked_target_is_never_followed() {
        use std::os::unix::fs::symlink;

        let fixture = Fixture::new("target-symlink");
        let outside = fixture.outside.join("outside.txt");
        let file = fixture.work.join("note.txt");
        fs::write(&outside, b"outside").unwrap();
        symlink(&outside, &file).unwrap();

        let error = fixture
            .store
            .create(&[fixture.target(&file, "write", Some(b"after"))])
            .unwrap_err();

        assert_ne!(error.kind(), io::ErrorKind::NotFound);
        assert_eq!(fs::read(&outside).unwrap(), b"outside");
    }

    #[cfg(unix)]
    #[test]
    fn fifo_target_is_rejected_without_blocking() {
        if !bounded_test_child("snapshot::tests::fifo_target_is_rejected_without_blocking") {
            return;
        }
        let fixture = Fixture::new("fifo-target");
        let fifo = fixture.work.join("events");
        let name = c_string(fifo.as_os_str()).unwrap();
        assert_eq!(unsafe { libc::mkfifo(name.as_ptr(), 0o600) }, 0);

        let error = fixture
            .store
            .create(&[fixture.target(&fifo, "write", Some(b"after"))])
            .unwrap_err();

        assert_eq!(error.kind(), io::ErrorKind::InvalidInput);
    }

    #[cfg(unix)]
    #[test]
    fn state_directory_symlink_swaps_do_not_redirect_writes() {
        use std::os::unix::fs::symlink;

        let fixture = Fixture::new("state-symlink");
        let file = fixture.work.join("note.txt");
        fs::write(&file, b"before").unwrap();
        let outside = fixture.outside.join("state");
        fs::create_dir(&outside).unwrap();

        for name in ["meta", "blobs"] {
            let live = fixture.store.root.join(name);
            let displaced = fixture.store.root.join(format!("{name}-displaced"));
            fs::rename(&live, &displaced).unwrap();
            symlink(&outside, &live).unwrap();
            let result = fixture
                .store
                .create(&[fixture.target(&file, "write", Some(b"after"))]);
            assert!(result.is_ok());
            assert_eq!(fs::read_dir(&outside).unwrap().count(), 0);
        }
    }

    #[cfg(unix)]
    #[test]
    fn preexisting_state_directory_symlinks_preserve_vendor_state() {
        use std::os::unix::fs::symlink;

        let fixture = Fixture::new("preexisting-state-links");
        let vendor = fixture.outside.join(".desktop-commander-device");
        fs::create_dir(&vendor).unwrap();
        fs::set_permissions(&vendor, fs::Permissions::from_mode(0o755)).unwrap();
        for name in ["meta", "blobs"] {
            let state = fixture.root.join(format!("store-with-{name}-link"));
            fs::create_dir(&state).unwrap();
            symlink(&vendor, state.join(name)).unwrap();
            let error = NativeSnapshotStore::new(&state, [fixture.work.clone()]).unwrap_err();
            assert_ne!(error.kind(), io::ErrorKind::NotFound);
            assert_eq!(fs::read_dir(&vendor).unwrap().count(), 0);
            assert_eq!(
                fs::metadata(&vendor).unwrap().permissions().mode() & 0o777,
                0o755
            );
        }
    }

    #[cfg(unix)]
    #[test]
    fn blob_shard_symlink_swap_is_rejected_without_external_write() {
        use std::os::unix::fs::symlink;

        let fixture = Fixture::new("shard-symlink");
        let first = fixture.work.join("first.txt");
        fs::write(&first, b"before").unwrap();
        let snapshot = fixture
            .store
            .create(&[fixture.target(&first, "write", Some(b"after"))])
            .unwrap();
        let digest = snapshot.files[0].blob_id.as_ref().unwrap();
        let shard = fixture.store.blob_dir.join(&digest[..2]);
        let displaced = fixture.store.blob_dir.join("shard-displaced");
        let outside = fixture.outside.join("shard");
        fs::create_dir(&outside).unwrap();
        fs::rename(&shard, &displaced).unwrap();
        symlink(&outside, &shard).unwrap();

        let second = fixture.work.join("second.txt");
        fs::write(&second, b"before").unwrap();
        let error = fixture
            .store
            .create(&[fixture.target(&second, "write", Some(b"after"))])
            .unwrap_err();

        assert_ne!(error.kind(), io::ErrorKind::NotFound);
        assert_eq!(fs::read_dir(&outside).unwrap().count(), 0);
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
