export function assertSearchPattern(pattern) {
  if (typeof pattern !== 'string' || pattern.length === 0) {
    throw new Error('invalid input: empty search pattern');
  }
}
