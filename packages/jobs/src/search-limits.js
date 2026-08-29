export const DEFAULT_MAX_RESULTS = 500;

// Rust's usize is wider than an exact JSON number on common platforms. Keep
// the request in the safe integer range and leave room for the +1 truncation
// probe used by both search implementations.
const MAX_SAFE_SEARCH_RESULTS = Number.MAX_SAFE_INTEGER - 1;

export function normalizeMaxResults(value) {
  if (value === undefined || value === null) return DEFAULT_MAX_RESULTS;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error('invalid input: maxResults must be finite');
  }
  return Math.min(MAX_SAFE_SEARCH_RESULTS, Math.max(1, Math.trunc(value)));
}
