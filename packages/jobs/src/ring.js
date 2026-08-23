import { blobRefFor, boundWindow, DEFAULT_WINDOW_BYTES } from '../../protocol/src/index.js';

export const DEFAULT_RING_BYTES = 1024 * 1024;

function toBuffer(chunk) {
  if (Buffer.isBuffer(chunk)) return chunk;
  return Buffer.from(String(chunk ?? ''), 'utf8');
}

/**
 * Byte ring with absolute cursors. Evicts from the front when over cap.
 * Cursors never decrease. MCP windows use protocol boundWindow / blob refs.
 */
export class OutputRing {
  constructor({ maxBytes = DEFAULT_RING_BYTES } = {}) {
    this.maxBytes = maxBytes;
    this.stdoutBuf = Buffer.alloc(0);
    this.stderrBuf = Buffer.alloc(0);
    this.stdoutCursor = 0;
    this.stderrCursor = 0;
    this.lastOutputAt = Date.now();
  }

  append(stream, chunk) {
    const buf = toBuffer(chunk);
    if (buf.length === 0) return;
    this.lastOutputAt = Date.now();
    if (stream === 'stderr') {
      this.stderrCursor += buf.length;
      this.stderrBuf = trimFront(Buffer.concat([this.stderrBuf, buf]), this.maxBytes);
    } else {
      this.stdoutCursor += buf.length;
      this.stdoutBuf = trimFront(Buffer.concat([this.stdoutBuf, buf]), this.maxBytes);
    }
  }

  stdoutString() {
    return this.stdoutBuf.toString('utf8');
  }

  stderrString() {
    return this.stderrBuf.toString('utf8');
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

function trimFront(buf, maxBytes) {
  if (buf.length <= maxBytes) return buf;
  return buf.subarray(buf.length - maxBytes);
}
