// Not a TOML reader. It only finds damage that is clear, and where the real header lines are:
// a header without its closing bracket, a text in quotes that never ends, a key without "=",
// and an array that never closes. When in doubt the file is fine.

/** Returns { headers: Set of line numbers, damaged: the line number of the first damage, or 0 }. */
export function scanToml(text) {
  const s = text.replace(/^\uFEFF+/, '');
  const headers = new Set();
  let i = 0;
  let line = 1;
  const skipLine = () => { while (i < s.length && s[i] !== '\n') i++; };
  const atQuote = () => s[i] === '"' || s[i] === "'";

  /** Moves past the text in quotes that starts here. False when it never ends. */
  function quoted() {
    const q = s[i];
    const long = s.startsWith(q + q + q, i);
    const end = long ? q + q + q : q;
    for (i += end.length; i < s.length; i++) {
      if (s[i] === '\n') {
        if (!long) return false;
        line++;
      } else if (s[i] === '\\' && q === '"' && (long || (s[i + 1] !== '\n' && s[i + 1] !== '\r'))) {
        if (s[++i] === '\n') line++;
      } else if (s.startsWith(end, i)) {
        i += end.length;
        if (long) for (let n = 0; n < 2 && s[i] === q; n++) i++; // up to two quotes may belong to the text
        return true;
      }
    }
    return false;
  }

  // Both return the line of the damage, or 0.
  function header() {
    const from = line;
    const double = s[i + 1] === '[';
    for (i += double ? 2 : 1; i < s.length && s[i] !== '\n' && s[i] !== '#';) {
      if (atQuote()) { if (!quoted()) return from; continue; }
      if (s[i] === ']') {
        if (double && s[i + 1] !== ']') return from;
        headers.add(from);
        skipLine();
        return 0;
      }
      i++;
    }
    return from;
  }

  function entry() {
    const from = line;
    while (s[i] !== '=') {
      if (i >= s.length || s[i] === '\n' || s[i] === '#') return from;
      if (atQuote()) { if (!quoted()) return from; } else i++;
    }
    const open = []; // brackets of the value that are not closed yet, a value ends with its line otherwise
    for (i++; i < s.length;) {
      const c = s[i];
      const at = line;
      if (atQuote()) { if (!quoted()) return at; continue; }
      if (c === '#') { skipLine(); continue; }
      if (c === '\n') {
        if (!open.length) break;
        line++;
      } else if (c === '[' || c === '{') open.push({ c, at });
      else if ((c === ']' && open.at(-1)?.c === '[') || (c === '}' && open.at(-1)?.c === '{')) open.pop();
      i++;
    }
    return open.find((b) => b.c === '[')?.at ?? 0;
  }

  while (i < s.length) {
    if (s[i] === '\n') { line++; i++; }
    else if (s[i] === ' ' || s[i] === '\t' || s[i] === '\r') i++;
    else if (s[i] === '#') skipLine();
    else {
      const damaged = s[i] === '[' ? header() : entry();
      if (damaged) return { headers, damaged };
    }
  }
  return { headers, damaged: 0 };
}
