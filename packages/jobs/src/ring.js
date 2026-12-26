import { blobRefFor, boundWindow, DEFAULT_WINDOW_BYTES } from '../../protocol/src/index.js';

export const DEFAULT_RING_BYTES = 1024 * 1024;

function toBuffer(chunk) {
  if (Buffer.isBuffer(chunk)) return chunk;
  return Buffer.from(String(chunk ?? ''), 'utf8');
}

const INITIAL_RING_CAPACITY = 4096;

/**
 * Lazily-grown circular byte buffer bounded at `maxBytes`.
 * Grows geometrically up to `maxBytes` and overwrites oldest bytes in place.
 */
class ByteRing {
  constructor(maxBytes) {
    this.maxBytes = Math.max(0, Math.floor(maxBytes));
    this.buf = Buffer.alloc(0);
    this.head = 0;
    this.len = 0;
  }

  append(chunk) {
    const chunkLen = chunk.length;
    if (chunkLen === 0 || this.maxBytes === 0) return;

    if (chunkLen >= this.maxBytes) {
      if (this.buf.length < this.maxBytes) {
        this.buf = Buffer.allocUnsafe(this.maxBytes);
      }
      chunk.copy(this.buf, 0, chunkLen - this.maxBytes, chunkLen);
      this.head = 0;
      this.len = this.maxBytes;
      return;
    }

    const needed = Math.min(this.maxBytes, this.len + chunkLen);
    if (this.buf.length < needed) {
      let nextCap =
        this.buf.length === 0 ? Math.min(this.maxBytes, INITIAL_RING_CAPACITY) : this.buf.length;
      while (nextCap < needed) {
        nextCap = Math.min(this.maxBytes, nextCap * 2);
      }
      const next = Buffer.allocUnsafe(nextCap);
      this._copyLinearTo(next);
      this.buf = next;
      this.head = 0;
    }

    const cap = this.buf.length;
    const writePos = (this.head + this.len) % cap;
    const firstPart = Math.min(chunkLen, cap - writePos);
    chunk.copy(this.buf, writePos, 0, firstPart);
    if (firstPart < chunkLen) {
      chunk.copy(this.buf, 0, firstPart, chunkLen);
    }

    if (this.len + chunkLen > this.maxBytes) {
      const overflow = this.len + chunkLen - this.maxBytes;
      this.head = (this.head + overflow) % cap;
      this.len = this.maxBytes;
    } else {
      this.len += chunkLen;
    }
  }

  _copyLinearTo(target) {
    if (this.len === 0) return;
    const firstLen = Math.min(this.len, this.buf.length - this.head);
    this.buf.copy(target, 0, this.head, this.head + firstLen);
    if (firstLen < this.len) {
      this.buf.copy(target, firstLen, 0, this.len - firstLen);
    }
  }

  toString() {
    if (this.len === 0) return '';
    if (this.head + this.len <= this.buf.length) {
      return this.buf.toString('utf8', this.head, this.head + this.len);
    }
    const linear = Buffer.allocUnsafe(this.len);
    this._copyLinearTo(linear);
    return linear.toString('utf8');
  }
}

/**
 * Byte ring with absolute cursors. Evicts from the front when over cap.
 * Cursors never decrease. MCP windows use protocol boundWindow / blob refs.
 */
export class OutputRing {
  constructor({ maxBytes = DEFAULT_RING_BYTES } = {}) {
    this.maxBytes = maxBytes;
    this._stdout = new ByteRing(maxBytes);
    this._stderr = new ByteRing(maxBytes);
    this.stdoutCursor = 0;
    this.stderrCursor = 0;
    this.lastOutputAt = null;
  }

  append(stream, chunk) {
    const buf = toBuffer(chunk);
    if (buf.length === 0) return;
    this.lastOutputAt = Date.now();
    if (stream === 'stderr') {
      this.stderrCursor += buf.length;
      this._stderr.append(buf);
    } else {
      this.stdoutCursor += buf.length;
      this._stdout.append(buf);
    }
  }

  stdoutString() {
    return this._stdout.toString();
  }

  stderrString() {
    return this._stderr.toString();
  }

  combinedString() {
    return this.stdoutString() + this.stderrString();
  }

  /**
   * Bounded MCP window for one stream. Cursor is the absolute end offset.
   */
  window(stream = 'stdout', { maxBytes = DEFAULT_WINDOW_BYTES } = {}) {
    const text = stream === 'stderr' ? this.stderrString() : this.stdoutString();
    const absolute = stream === 'stderr' ? this.stderrCursor : this.stdoutCursor;
    const bounded = boundWindow(text, { maxBytes, prefer: 'tail' });
    return {
      window: bounded.window,
      cursor: absolute,
      truncated: bounded.truncated || text.length < absolute,
      overflow_bytes: bounded.overflow_bytes,
      blob_ref: bounded.truncated ? blobRefFor(text) : null,
    };
  }
}
