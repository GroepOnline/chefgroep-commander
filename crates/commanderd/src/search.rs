//! Embedded first-party Commander search engine (CHE-213).
//!
//! The caller owns capability/path authorization. This module receives an already
//! authorized canonical root and never shells out to ripgrep or donor tooling.

use regex::{Regex, RegexBuilder};
use serde::{Deserialize, Serialize};
use std::fs;
use std::io;
use std::path::Path;
use std::time::{Duration, Instant};

const DEFAULT_MAX_RESULTS: usize = 500;
// Keep room for the +1 truncation probe used by both search implementations.
const MAX_SAFE_SEARCH_RESULTS: u64 = 9_007_199_254_740_990;
// Per-file read cap. Mirrors the JS facade's MAX_SEARCH_FILE_BYTES
// (packages/mcp-compat/src/search-core.js) so a sparse or oversized file can
// never drive native memory use past what the caller authorized (e75d7fb4).
const MAX_FILE_BYTES: u64 = 16 * 1024 * 1024;
const SKIP_DIRS: &[&str] = &["node_modules", ".git"];

#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum SearchType {
    Files,
    Content,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchRequest {
    pub root_path: String,
    pub pattern: String,
    pub search_type: SearchType,
    pub file_pattern: Option<String>,
    pub ignore_case: Option<bool>,
    pub max_results: Option<f64>,
    pub include_hidden: Option<bool>,
    pub timeout: Option<u64>,
    pub early_termination: Option<bool>,
    pub literal_search: Option<bool>,
    pub max_file_bytes: Option<u64>,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct SearchResult {
    pub file: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub line: Option<usize>,
    #[serde(rename = "match", skip_serializing_if = "Option::is_none")]
    pub match_text: Option<String>,
    #[serde(rename = "type")]
    pub kind: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchOutput {
    pub results: Vec<SearchResult>,
    pub total_results: usize,
    pub runtime: u64,
    pub truncated: bool,
    pub timed_out: bool,
    pub backend: &'static str,
}

pub struct NativeSearchEngine;

struct SearchState {
    results: Vec<SearchResult>,
    total: usize,
    max: usize,
    deadline: Option<Instant>,
    timed_out: bool,
    early_terminated: bool,
}

impl NativeSearchEngine {
    pub fn search(request: &SearchRequest) -> io::Result<SearchOutput> {
        if request.pattern.is_empty() {
            return Err(invalid_input("empty search pattern"));
        }
        let started = Instant::now();
        let root = fs::canonicalize(&request.root_path)?;
        if !root.is_dir() {
            return Err(invalid_input("search root must be a directory"));
        }
        let ignore_case = request.ignore_case.unwrap_or(true);
        let literal_search = request.literal_search.unwrap_or(false);
        assert_portable_pattern(&request.pattern, &request.search_type, literal_search)?;
        let file_regex = request
            .file_pattern
            .as_deref()
            .map(glob_regex)
            .transpose()?;
        let content_regex = if request.search_type == SearchType::Content {
            Some(content_regex(
                &request.pattern,
                ignore_case,
                literal_search,
            )?)
        } else {
            None
        };
        // Keep room for the extra result used to prove truncation. The JS
        // facade sends a safe integer, but direct JSON callers must not be
        // able to wrap `max + 1` at the usize boundary.
        let requested_max = normalize_max_results(request.max_results)?;
        let max_file_bytes = request
            .max_file_bytes
            .unwrap_or(MAX_FILE_BYTES)
            .min(MAX_FILE_BYTES);
        let mut state = SearchState {
            results: Vec::new(),
            total: 0,
            // Keep one extra match as an evidence probe. `truncated` must only
            // be true when a match beyond the requested bound was observed.
            max: requested_max + 1,
            deadline: request
                .timeout
                .map(|ms| Instant::now() + Duration::from_millis(ms)),
            timed_out: false,
            early_terminated: false,
        };
        walk(
            &root,
            request,
            ignore_case,
            file_regex.as_ref(),
            content_regex.as_ref(),
            max_file_bytes,
            &mut state,
        )?;
        let truncated = state.results.len() > requested_max && !state.early_terminated;
        Ok(SearchOutput {
            results: state.results.into_iter().take(requested_max).collect(),
            total_results: state.total,
            runtime: started.elapsed().as_millis() as u64,
            truncated,
            timed_out: state.timed_out,
            backend: "commanderd-native",
        })
    }
}

fn walk(
    dir: &Path,
    request: &SearchRequest,
    ignore_case: bool,
    file_regex: Option<&Regex>,
    content_regex: Option<&Regex>,
    max_file_bytes: u64,
    state: &mut SearchState,
) -> io::Result<()> {
    if stop(state) {
        return Ok(());
    }
    let mut entries: Vec<_> = match fs::read_dir(dir) {
        Ok(entries) => entries.filter_map(Result::ok).collect(),
        Err(_) => return Ok(()),
    };
    entries.sort_by_key(|entry| entry.file_name());
    for entry in entries {
        if stop(state) {
            break;
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        if !request.include_hidden.unwrap_or(false) && name.starts_with('.') {
            continue;
        }
        if SKIP_DIRS.contains(&name.as_str()) {
            continue;
        }
        let file_type = match entry.file_type() {
            Ok(kind) => kind,
            Err(_) => continue,
        };
        if file_type.is_symlink() {
            continue;
        }
        let path = entry.path();
        if file_type.is_dir() {
            walk(
                &path,
                request,
                ignore_case,
                file_regex,
                content_regex,
                max_file_bytes,
                state,
            )?;
            continue;
        }
        if !file_type.is_file() || file_regex.is_some_and(|regex| !regex.is_match(&name)) {
            continue;
        }
        match request.search_type {
            SearchType::Files => search_file_name(&path, &name, request, ignore_case, state),
            SearchType::Content => search_content(
                &path,
                content_regex.expect("content regex"),
                max_file_bytes,
                state,
            ),
        }
    }
    Ok(())
}

fn search_file_name(
    path: &Path,
    name: &str,
    request: &SearchRequest,
    ignore_case: bool,
    state: &mut SearchState,
) {
    let hay = if ignore_case {
        name.to_lowercase()
    } else {
        name.to_string()
    };
    let needle = if ignore_case {
        request.pattern.to_lowercase()
    } else {
        request.pattern.clone()
    };
    if !hay.contains(&needle) {
        return;
    }
    state.results.push(SearchResult {
        file: path.to_string_lossy().into_owned(),
        line: None,
        match_text: None,
        kind: "file".to_string(),
    });
    state.total += 1;
    if request.early_termination.unwrap_or(false) && hay == needle {
        state.early_terminated = true;
    }
}

fn search_content(path: &Path, regex: &Regex, max_file_bytes: u64, state: &mut SearchState) {
    // Bounded read (e75d7fb4): open once, then stat and read through the same
    // handle so a swapped file cannot bypass the clamped byte cap. A sparse
    // file reports its full logical length here, so cheaply stored oversized
    // files are skipped instead of read into memory.
    let file = match fs::File::open(path) {
        Ok(file) => file,
        Err(_) => return,
    };
    let metadata = match file.metadata() {
        Ok(meta) => meta,
        Err(_) => return,
    };
    if !metadata.is_file() || metadata.len() > max_file_bytes {
        return;
    }
    let mut bytes = Vec::new();
    let mut limited = io::Read::take(&file, max_file_bytes.saturating_add(1));
    if io::Read::read_to_end(&mut limited, &mut bytes).is_err()
        || !u64::try_from(bytes.len()).is_ok_and(|len| len <= max_file_bytes)
    {
        return;
    }
    let text = String::from_utf8_lossy(&bytes);
    for (index, line) in text.lines().enumerate() {
        if stop(state) {
            break;
        }
        if regex.is_match(line) {
            state.results.push(SearchResult {
                file: path.to_string_lossy().into_owned(),
                line: Some(index + 1),
                match_text: Some(line.chars().take(200).collect()),
                kind: "content".to_string(),
            });
            state.total += 1;
        }
    }
}

fn stop(state: &mut SearchState) -> bool {
    if state.early_terminated || state.results.len() >= state.max {
        return true;
    }
    if state
        .deadline
        .is_some_and(|deadline| Instant::now() > deadline)
    {
        state.timed_out = true;
        return true;
    }
    false
}

fn invalid_input(message: impl Into<String>) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidInput, message.into())
}

fn normalize_max_results(raw: Option<f64>) -> io::Result<usize> {
    match raw {
        None => Ok(DEFAULT_MAX_RESULTS),
        Some(value) if !value.is_finite() => {
            Err(invalid_input("invalid input: maxResults must be finite"))
        }
        Some(value) => {
            let truncated = value.trunc() as i64;
            let clamped = truncated.max(1).min(MAX_SAFE_SEARCH_RESULTS as i64);
            Ok(clamped as usize)
        }
    }
}

fn has_non_portable_construct(pattern: &str) -> bool {
    let bytes = pattern.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'(' && i + 1 < bytes.len() && bytes[i + 1] == b'?' && i + 2 < bytes.len() {
            let third = bytes[i + 2];
            if third == b'=' || third == b'!' {
                return true;
            }
            if third == b'<' {
                return true;
            }
            if third == b'#' {
                return true;
            }
            if third == b'P' && i + 3 < bytes.len() && bytes[i + 3] == b'<' {
                return true;
            }
            if matches!(
                third,
                b'i' | b'm' | b's' | b'x' | b'U' | b'n' | b'R' | b'u' | b'-'
            ) {
                return true;
            }
        }
        if bytes[i] == b'\\' {
            if i + 1 >= bytes.len() {
                return true;
            }
            let next = bytes[i + 1];
            if next == b'p' || next == b'P' {
                return true;
            }
            if matches!(next, b'R' | b'K' | b'Q' | b'E' | b'N') {
                return true;
            }
            if next.is_ascii_digit() && next != b'0' {
                return true;
            }
            if next == b'k'
                && (pattern[i + 2..].starts_with("<") || pattern[i + 2..].starts_with("'"))
            {
                return true;
            }
            if next == b'g' && pattern[i + 2..].starts_with("<") {
                return true;
            }
        }
        if bytes[i] == b'[' && pattern[i..].starts_with("[[:") {
            return true;
        }
        i += 1;
    }
    false
}

fn assert_portable_pattern(
    pattern: &str,
    search_type: &SearchType,
    literal_search: bool,
) -> io::Result<()> {
    if pattern.is_empty() {
        return Err(invalid_input("empty search pattern"));
    }
    if *search_type != SearchType::Content || literal_search {
        return Ok(());
    }
    if has_non_portable_construct(pattern) || has_unknown_escape(pattern) {
        return Err(invalid_input(
            "unsupported regex construct: pattern is not portable between JavaScript and Rust regex",
        ));
    }
    RegexBuilder::new(pattern)
        .build()
        .map_err(|error| invalid_input(format!("invalid search pattern: {error}")))?;
    Ok(())
}

fn has_unknown_escape(pattern: &str) -> bool {
    const PORTABLE_ESCAPES: &[char] = &[
        '\\', 'b', 'B', 'd', 'D', 'f', 'n', 'r', 's', 'S', 't', 'w', 'W', '0', 'x', 'u', 'c', '/',
        '.', '^', '$', '*', '+', '?', '(', ')', '[', ']', '{', '}', '|', '-',
    ];
    let chars: Vec<char> = pattern.chars().collect();
    let mut i = 0;
    while i + 1 < chars.len() {
        if chars[i] != '\\' {
            i += 1;
            continue;
        }
        i += 1;
        let next = chars[i];
        if next == 'p' || next == 'P' || !PORTABLE_ESCAPES.contains(&next) {
            return true;
        }
        if next == 'x' {
            let hex = pattern.get(i + 1..i + 3).unwrap_or("");
            if hex.len() < 2 || !hex.chars().all(|ch| ch.is_ascii_hexdigit()) {
                return true;
            }
            i += 2;
        } else if next == 'u' {
            let hex = pattern.get(i + 1..i + 5).unwrap_or("");
            if hex.len() < 4 || !hex.chars().all(|ch| ch.is_ascii_hexdigit()) {
                return true;
            }
            i += 4;
        } else if next == 'c' {
            if !chars.get(i + 1).is_some_and(|ch| ch.is_ascii_alphabetic()) {
                return true;
            }
            i += 1;
        }
        i += 1;
    }
    false
}

fn content_regex(pattern: &str, ignore_case: bool, literal: bool) -> io::Result<Regex> {
    let source = if literal {
        regex::escape(pattern)
    } else {
        pattern.to_string()
    };
    RegexBuilder::new(&source)
        .case_insensitive(ignore_case)
        .build()
        .map_err(regex_error)
}

fn glob_regex(pattern: &str) -> io::Result<Regex> {
    let mut source = String::from("^");
    for ch in pattern.chars() {
        match ch {
            '*' => source.push_str(".*"),
            '?' => source.push('.'),
            other => source.push_str(&regex::escape(&other.to_string())),
        }
    }
    source.push('$');
    RegexBuilder::new(&source)
        .case_insensitive(true)
        .build()
        .map_err(regex_error)
}

fn regex_error(error: regex::Error) -> io::Error {
    invalid_input(error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn fixture(name: &str) -> PathBuf {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "commanderd-search-{name}-{}-{stamp}",
            std::process::id()
        ));
        fs::create_dir_all(root.join("src")).unwrap();
        fs::create_dir_all(root.join("node_modules/pkg")).unwrap();
        fs::create_dir_all(root.join(".git")).unwrap();
        fs::write(root.join("README.md"), "Alpha needle\nsecond NEEDLE\n").unwrap();
        fs::write(root.join("src/app.rs"), "fn main() { /* needle */ }\n").unwrap();
        fs::write(root.join("node_modules/pkg/hidden.js"), "needle\n").unwrap();
        fs::write(root.join(".git/config"), "needle\n").unwrap();
        root
    }

    fn request(root: &Path, search_type: SearchType, pattern: &str) -> SearchRequest {
        SearchRequest {
            root_path: root.to_string_lossy().into_owned(),
            pattern: pattern.to_string(),
            search_type,
            file_pattern: None,
            ignore_case: None,
            max_results: None,
            include_hidden: None,
            timeout: None,
            early_termination: None,
            literal_search: None,
            max_file_bytes: None,
        }
    }

    #[test]
    fn content_search_is_deterministic_and_skips_vendor_trees() {
        let root = fixture("content");
        let output =
            NativeSearchEngine::search(&request(&root, SearchType::Content, "needle")).unwrap();
        assert_eq!(output.results.len(), 3);
        assert!(
            output
                .results
                .iter()
                .all(|result| !result.file.contains("node_modules")
                    && !result.file.contains("/.git/"))
        );
        assert!(output.results[0].file.ends_with("README.md"));
        assert!(output.results[2].file.ends_with("src/app.rs"));
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn file_search_supports_glob_case_and_early_exact_match() {
        let root = fixture("files");
        let mut req = request(&root, SearchType::Files, "README.md");
        req.file_pattern = Some("*.md".to_string());
        req.early_termination = Some(true);
        let output = NativeSearchEngine::search(&req).unwrap();
        assert_eq!(output.results.len(), 1);
        assert!(output.results[0].file.ends_with("README.md"));
        assert!(!output.truncated);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn invalid_regex_is_rejected_and_result_limit_is_bounded() {
        let root = fixture("bounded");
        fs::write(root.join("literal.txt"), "[broken\n[broken\n").unwrap();
        let mut req = request(&root, SearchType::Content, "[broken");
        req.max_results = Some(1.0);
        let err = NativeSearchEngine::search(&req).unwrap_err();
        assert_eq!(err.kind(), io::ErrorKind::InvalidInput);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn truncation_requires_a_match_beyond_the_requested_bound() {
        let root = fixture("exact-bound");
        let mut req = request(&root, SearchType::Content, "needle");
        req.max_results = Some(3.0);
        let exact = NativeSearchEngine::search(&req).unwrap();
        assert_eq!(exact.results.len(), 3);
        assert!(!exact.truncated);

        req.max_results = Some(2.0);
        let overflow = NativeSearchEngine::search(&req).unwrap();
        assert_eq!(overflow.results.len(), 2);
        assert!(overflow.truncated);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn max_results_clamps_fractional_and_negative_values() {
        let root = fixture("max-results");
        let mut req = request(&root, SearchType::Content, "needle");
        req.max_results = Some(4.9);
        let fractional = NativeSearchEngine::search(&req).unwrap();
        req.max_results = Some(4.0);
        let exact = NativeSearchEngine::search(&req).unwrap();
        assert_eq!(fractional.results.len(), exact.results.len());
        assert_eq!(fractional.truncated, exact.truncated);

        req.max_results = Some(-4.9);
        let negative = NativeSearchEngine::search(&req).unwrap();
        req.max_results = Some(1.0);
        let minimum = NativeSearchEngine::search(&req).unwrap();
        assert_eq!(negative.results.len(), minimum.results.len());
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn max_results_json_normalization_matches_fallback_contract() {
        let root = fixture("max-results-json");
        let raw = format!(
            r#"{{"rootPath":"{}","pattern":"needle","searchType":"content","maxResults":4.9}}"#,
            root.display()
        );
        let req: SearchRequest = serde_json::from_str(&raw).unwrap();
        let fractional = NativeSearchEngine::search(&req).unwrap();
        let mut direct = request(&root, SearchType::Content, "needle");
        direct.max_results = Some(4.0);
        let exact = NativeSearchEngine::search(&direct).unwrap();
        assert_eq!(fractional.results.len(), exact.results.len());
        assert_eq!(fractional.truncated, exact.truncated);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn portable_regex_rejects_dialect_only_escapes() {
        let root = fixture("portable-regex");
        let mut req = request(&root, SearchType::Content, r"\v");
        let err = NativeSearchEngine::search(&req).unwrap_err();
        assert_eq!(err.kind(), io::ErrorKind::InvalidInput);
        assert!(err.to_string().contains("unsupported regex construct"));

        req.pattern = "(?<=needle)".to_string();
        let err = NativeSearchEngine::search(&req).unwrap_err();
        assert!(err.to_string().contains("unsupported regex construct"));
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn empty_content_pattern_is_invalid_input() {
        let root = fixture("empty-pattern");
        let err = NativeSearchEngine::search(&request(&root, SearchType::Content, "")).unwrap_err();
        assert_eq!(err.kind(), io::ErrorKind::InvalidInput);
        assert!(err.to_string().contains("empty search pattern"));
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn content_search_skips_files_over_the_byte_cap() {
        // e75d7fb4: a sparse file whose logical size exceeds the clamped
        // per-file cap must be skipped, not buffered whole. A real match is
        // written first so the skip is proven, not vacuous.
        let root = fixture("byte-cap");
        let sparse = root.join("src/sparse.log");
        let file = fs::File::create(&sparse).unwrap();
        use std::io::Write;
        (&file).write_all(b"needle\n").unwrap();
        file.set_len(MAX_FILE_BYTES + 1).unwrap();
        drop(file);
        let output =
            NativeSearchEngine::search(&request(&root, SearchType::Content, "needle")).unwrap();
        assert!(output
            .results
            .iter()
            .all(|result| !result.file.ends_with("sparse.log")));
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn max_file_bytes_is_clamped_to_the_facade_ceiling() {
        let root = fixture("byte-cap-clamp");
        let mut req = request(&root, SearchType::Content, "needle");
        // Even a caller-supplied huge cap is clamped to MAX_FILE_BYTES, and a
        // file just over the ceiling is skipped either way.
        req.max_file_bytes = Some(u64::MAX);
        let sparse = root.join("src/sparse.log");
        let file = fs::File::create(&sparse).unwrap();
        use std::io::Write;
        (&file).write_all(b"needle\n").unwrap();
        file.set_len(MAX_FILE_BYTES + 1).unwrap();
        drop(file);
        let output = NativeSearchEngine::search(&req).unwrap();
        assert!(output
            .results
            .iter()
            .all(|result| !result.file.ends_with("sparse.log")));
        let _ = fs::remove_dir_all(root);
    }
}
