const NON_PORTABLE_REGEX = [
  /\(\?[=!]/, // look-ahead (unsupported by Rust regex)
  /\(\?<(?!=|!)/, // named capture/look-behind (unsupported by Rust regex/contract)
  /\\(?:[1-9][0-9]*|k<[^>]+>|k'[^']+'|g<[^>]+>)/, // backreferences
];

export function assertSearchPattern(pattern, { searchType = 'content', literalSearch = false } = {}) {
  if (typeof pattern !== 'string' || pattern.length === 0) {
    throw new Error('invalid input: empty search pattern');
  }
  if (searchType !== 'content' || literalSearch) return;
  if (NON_PORTABLE_REGEX.some((construct) => construct.test(pattern))) {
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
