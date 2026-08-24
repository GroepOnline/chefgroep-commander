import { OccurrenceError } from './errors.js';

export function countOccurrences(content, search) {
  if (typeof search !== 'string' || search.length === 0) {
    throw new OccurrenceError(0, 1);
  }
  return String(content).split(search).length - 1;
}

export function applyExactReplace(content, search, replace, expectedCount = 1) {
  const count = countOccurrences(content, search);
  if (count !== expectedCount) {
    throw new OccurrenceError(count, expectedCount);
  }
  return { next: String(content).split(search).join(replace), count };
}
