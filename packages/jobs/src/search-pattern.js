const NON_PORTABLE_REGEX = [
  /\(\?[=!]/, // look-ahead (unsupported by Rust regex)
  /\(\?<(?!=|!)/, // named capture/look-behind (unsupported by Rust regex/contract)
  /\(\?(?:[imsxUnRu-]|P<|#)/, // Rust-only flags, named groups and comments
  /\(\?<(?=[=!])/, // look-behind (unsupported by Rust regex)
  /\\(?:[1-9][0-9]*|k<[^>]+>|k'[^']+'|g<[^>]+>)/, // backreferences
  /\\[pP]\{[^}]*\}/, // Unicode properties require JS /u, not used here
  /\[\[:(?:\^)?[A-Za-z]+:\]\]/, // Rust POSIX classes have no JS equivalent
  /\\(?:R|K|Q|E|N)/, // Rust/PCRE escapes accepted differently by JS
];

const PORTABLE_ESCAPES = new Set([
  '\\', 'b', 'B', 'd', 'D', 'f', 'n', 'r', 's', 'S', 't', 'v', 'w', 'W', '0',
  'x', 'u', 'c', '/', '.', '^', '$', '*', '+', '?', '(', ')', '[', ']', '{',
  '}', '|', '-',
]);

function hasUnknownEscape(pattern) {
  for (let i = 0; i < pattern.length - 1; i++) {
    if (pattern[i] !== '\\') continue;
    const next = pattern[++i];
    if (next === 'p' || next === 'P' || !PORTABLE_ESCAPES.has(next)) return true;
    if (next === 'x') {
      if (!/^[0-9a-fA-F]{2}$/.test(pattern.slice(i + 1, i + 3))) return true;
      i += 2;
    } else if (next === 'u') {
      // JS only supports \u{...} with /u, while this contract deliberately
      // compiles both engines without Unicode mode.
      if (!/^[0-9a-fA-F]{4}$/.test(pattern.slice(i + 1, i + 5))) return true;
      i += 4;
    } else if (next === 'c') {
      if (!/^[A-Za-z]$/.test(pattern[i + 1] ?? '')) return true;
      i += 1;
    }
  }
  return false;
}

export function assertSearchPattern(pattern, { searchType = 'content', literalSearch = false } = {}) {
  if (typeof pattern !== 'string' || pattern.length === 0) {
    throw new Error('invalid input: empty search pattern');
  }
  if (searchType !== 'content' || literalSearch) return;
  if (NON_PORTABLE_REGEX.some((construct) => construct.test(pattern)) || hasUnknownEscape(pattern)) {
    throw new Error('unsupported regex construct: pattern is not portable between JavaScript and Rust regex');
  }
  try {
    // JS compilation is the first half of the portable-regex contract. Rust's
    // engine applies the same contract and rejects unsupported dialect syntax.
    new RegExp(pattern);
  } catch (error) {
    throw new Error(`invalid search pattern: ${error instanceof Error ? error.message : String(error)}`);
  }
}
