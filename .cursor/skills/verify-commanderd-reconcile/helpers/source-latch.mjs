// A conservative structural latch, not a Rust semantic proof. Strip nested
// comments and literals before finding the top-level startup call and ready.
export function rustCode(source) {
  const out = source.split('');
  const blank = (start, end) => {
    for (let k = start; k < end; k += 1) if (out[k] !== '\n') out[k] = ' ';
  };
  for (let i = 0; i < source.length;) {
    const start = i;
    if (source.startsWith('//', i)) {
      i = source.indexOf('\n', i);
      if (i < 0) i = source.length;
    } else if (source.startsWith('/*', i)) {
      i += 2;
      let depth = 1;
      while (i < source.length && depth) {
        if (source.startsWith('/*', i)) {
          depth += 1;
          i += 2;
        } else if (source.startsWith('*/', i)) {
          depth -= 1;
          i += 2;
        } else i += 1;
      }
      if (depth) throw new Error('unterminated Rust comment');
    } else {
      const raw = /^(?:b|c)?r(#{0,255})"/.exec(source.slice(i));
      if (raw) {
        const close = source.indexOf(`"${raw[1]}`, i + raw[0].length);
        if (close < 0) throw new Error('unterminated Rust raw string');
        i = close + 1 + raw[1].length;
      } else if (source[i] === '"') {
        i += 1;
        while (i < source.length && source[i] !== '"') {
          if (source[i] === '\\') i += 1;
          i += 1;
        }
        if (i >= source.length) throw new Error('unterminated Rust string');
        i += 1;
      } else {
        const char = /^'(?:\\u\{[a-fA-F0-9_]+\}|\\x[a-fA-F0-9]{2}|\\.|[^'\\])'/u.exec(
          source.slice(i)
        );
        if (!char) {
          i += 1;
          continue;
        }
        i += char[0].length;
      }
    }
    blank(start, i);
  }
  return out.join('');
}

export function hasStartupReconcile(source) {
  const code = rustCode(source);
  const header = /\bpub\s+fn\s+run_stdio\s*\(/.exec(code);
  if (!header) return false;
  const start = code.indexOf('{', header.index);
  if (start < 0) return false;
  let depth = 1,
    end = start + 1;
  for (; end < code.length && depth; end += 1) {
    if (code[end] === '{') depth += 1;
    else if (code[end] === '}') depth -= 1;
  }
  if (depth) return false;
  const body = code.slice(start + 1, end - 1);
  const ready = /\bReadyEvent\s*\{/.exec(body);
  if (!ready) return false;
  // Accept only directly evaluated top-level statements. Merely counting braces
  // also accepts `drop(|| ledger.reconcile_native_orphans())`, which never runs.
  const statements = [];
  let begin = 0,
    braces = 0,
    parens = 0,
    brackets = 0;
  for (let i = 0; i < ready.index; i += 1) {
    const char = body[i];
    if (char === '{') braces += 1;
    else if (char === '}') braces -= 1;
    else if (char === '(') parens += 1;
    else if (char === ')') parens -= 1;
    else if (char === '[') brackets += 1;
    else if (char === ']') brackets -= 1;
    else if (char === ';' && !braces && !parens && !brackets) {
      statements.push(body.slice(begin, i).trim());
      begin = i + 1;
    }
  }
  const receiver = '([A-Za-z_]\\w*(?:\\s*\\.\\s*[A-Za-z_]\\w*)*)';
  const call = new RegExp(
    `^(?:let\\s+(?:mut\\s+)?[A-Za-z_]\\w*\\s*=\\s*)?${receiver}\\s*\\.\\s*reconcile_native_orphans\\s*\\(\\s*\\)$`
  );
  const persist = new RegExp(
    `^${receiver}\\s*\\.\\s*persist(?:_if_dirty)?\\s*\\(\\s*\\)\\s*\\?$`
  );
  let ledger;
  for (const statement of statements) {
    const invoked = call.exec(statement);
    if (invoked) ledger = invoked[1].replace(/\s/g, '');
    const saved = persist.exec(statement);
    if (ledger && saved?.[1].replace(/\s/g, '') === ledger) return true;
  }
  return false;
}
