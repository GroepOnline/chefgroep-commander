import { createHash } from 'node:crypto';

export function hashBuffer(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

export function hashContent(text) {
  return hashBuffer(Buffer.from(text ?? '', 'utf8'));
}
