import { blobRefFor, boundWindow, DEFAULT_WINDOW_BYTES } from '../../protocol/src/index.js';

export const DEFAULT_RING_BYTES = 1024 * 1024;

function toBuffer(chunk) {
  if (Buffer.isBuffer(chunk)) return chunk;
  return Buffer.from(String(chunk ?? ''), 'utf8');
}

function detachSlice(buf, start) {
  const slice = start === 0 ? buf : buf.subarray(start);
  if (slice.length > 0 && slice.buffer.byteLength > slice.length * 2) {
    const copy = Buffer.allocUnsafeSlow(slice.length);
    slice.copy(copy);
    return copy;
  }
  return slice;
}

class ChunkQueue {
  constructor() {
    this.chunks = [];
    this.head = 0;
    this.totalBytes = 0;
  }

  clear() {
    this.chunks = [];
    this.head = 0;
    this.totalBytes = 0;
  }

  append(buf, maxBytes) {
    if (maxBytes <= 0) {
      this.clear();
      return;
    }
    if (buf.length >= maxBytes) {
      const tail = detachSlice(buf, buf.length - maxBytes);
      this.chunks = [tail];
      this.head = 0;
      this.totalBytes = tail.length;
      return;
    }

    this.chunks.push(buf);
    this.totalBytes += buf.length;

    let excess = this.totalBytes - maxBytes;
    while (excess > 0 && this.head < this.chunks.length) {
      const front = this.chunks[this.head];
      if (front.length <= excess) {
        this.chunks[this.head] = undefined;
        this.head += 1;
        this.totalBytes -= front.length;
        excess -= front.length;
      } else {
        this.chunks[this.head] = detachSlice(front, excess);
        this.totalBytes -= excess;
        excess = 0;
      }
    }

    if (this.head >= this.chunks.length) {
      this.chunks = [];
      this.head = 0;
    } else if (this.head >= 64 && this.head * 2 >= this.chunks.length) {
      this.chunks = this.chunks.slice(this.head);
      this.head = 0;
    }
  }

  toBuffer() {
    if (this.totalBytes === 0) return Buffer.alloc(0);
    const activeLen = this.chunks.length - this.head;
    if (activeLen === 1) return this.chunks[this.head];
    const active = this.head === 0 ? this.chunks : this.chunks.slice(this.head);
    const merged = Buffer.concat(active, this.totalBytes);
    this.chunks = [merged];
    this.head = 0;
    return merged;
  }
}

/**
 * Byte ring with absolute cursors. Evicts from the front when over cap.
 * Cursors never decrease. MCP windows use protocol boundWindow / blob refs.
 */
export class OutputRing {
  constructor({ maxBytes = DEFAULT_RING_BYTES } = {}) {
    this.maxBytes = maxBytes;
    this._stdout = new ChunkQueue();
    this._stderr = new ChunkQueue();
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
      this._stderr.append(buf, this.maxBytes);
    } else {
      this.stdoutCursor += buf.length;
      this._stdout.append(buf, this.maxBytes);
    }
  }

  stdoutString() {
    return this._stdout.toBuffer().toString('utf8');
  }

  stderrString() {
    return this._stderr.toBuffer().toString('utf8');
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
