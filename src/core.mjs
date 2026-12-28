// Shared helpers: dates, slugs, text, and a tiny YAML frontmatter parser/serializer.
import fs from 'node:fs';
import path from 'node:path';

export class CliError extends Error {
  constructor(message, exitCode = 1) {
    super(message);
    this.exitCode = exitCode;
  }
}

const pad = (n, w = 2) => String(n).padStart(w, '0');

export function isoLocal(d = new Date()) {
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? '+' : '-';
  const tz = sign + pad(Math.floor(Math.abs(off) / 60)) + ':' + pad(Math.abs(off) % 60);
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + 'T' +
    pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds()) + tz;
}

export function ymd(d = new Date()) {
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
}

export function hhmm(d = new Date()) {
  return pad(d.getHours()) + ':' + pad(d.getMinutes());
}

export function slugify(s, max = 60) {
  const out = String(s || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max)
    .replace(/-+$/g, '');
  return out || 'untitled';
}

export const toPosix = (p) => p.split(path.sep).join('/');

export function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

/**
 * Puts a finished file in the place of another one. Windows refuses that while a virus scanner or a sync
 * program has the old one open, mostly for a few milliseconds, so it tries again for about two seconds.
 * If it never works, or the old file was changed while we waited, it stays as it is and the new one is taken away.
 */
export function replaceFile(tmp, file) {
  const stamp = () => { try { const s = fs.statSync(file); return s.mtimeMs + ' ' + s.size; } catch { return ''; } };
  const before = stamp();
  for (let wait = 10, waited = 0; ; waited += wait, wait = Math.min(wait * 2, 250)) {
    try { return fs.renameSync(tmp, file); } catch (err) {
      if (!['EPERM', 'EACCES', 'EBUSY'].includes(err.code) || waited > 2000 || stamp() !== before) { fs.rmSync(tmp, { force: true }); throw err; }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, wait);
    }
  }
}

export function writeFileAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, text);
  replaceFile(tmp, file);
}

/** Write a new file, never overwriting. Adds -2, -3 ... to the name on collision. */
export function writeNewFile(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const ext = path.extname(file);
  const base = file.slice(0, file.length - ext.length);
  for (let i = 1; i < 10000; i++) {
    const candidate = i === 1 ? file : base + '-' + i + ext;
    try {
      fs.writeFileSync(candidate, text, { flag: 'wx' });
      return candidate;
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
    }
  }
  throw new CliError('could not find a free file name for ' + file);
}

// ---------- frontmatter ----------

function unquote(v) {
  const s = v.trim();
  if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) {
    try { return JSON.parse(s); } catch { return s.slice(1, -1); }
  }
  if (s.length >= 2 && s.startsWith("'") && s.endsWith("'")) return s.slice(1, -1).replace(/''/g, "'");
  return s;
}

function splitInlineList(inner) {
  const out = [];
  let cur = '';
  let q = null;
  for (const ch of inner) {
    if (q) { cur += ch; if (ch === q) q = null; continue; }
    if (ch === '"' || ch === "'") { q = ch; cur += ch; continue; }
    if (ch === ',') { out.push(cur); cur = ''; continue; }
    cur += ch;
  }
  if (cur.trim()) out.push(cur);
  return out.map(unquote).filter((x) => x !== '');
}

function scalar(v) {
  const s = v.trim();
  if (s === '') return '';
  if (s.startsWith('[') && s.endsWith(']')) return splitInlineList(s.slice(1, -1));
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) return unquote(s);
  if (s === 'true') return true;
  if (s === 'false') return false;
  if (s === 'null' || s === '~') return null;
  return s;
}

/**
 * Parse a leading YAML frontmatter block (a practical subset: scalars, quoted
 * strings, inline lists, block lists). Returns { data, body, hasFrontmatter }.
 */
export function parseFrontmatter(text) {
  const src = String(text).replace(/^\uFEFF/, '');
  const m = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(src);
  if (!m) return { data: {}, body: src, hasFrontmatter: false };
  const data = {};
  const lines = m[1].split(/\r?\n/);
  let listKey = null;
  for (const line of lines) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const item = /^\s*-\s+(.*)$/.exec(line);
    if (item && listKey) {
      if (!Array.isArray(data[listKey])) data[listKey] = [];
      data[listKey].push(unquote(item[1]));
      continue;
    }
    const kv = /^([A-Za-z0-9_.-]+)\s*:\s*(.*)$/.exec(line);
    if (!kv) { listKey = null; continue; }
    const key = kv[1];
    const raw = kv[2];
    if (raw.trim() === '') { data[key] = ''; listKey = key; continue; }
    data[key] = scalar(raw);
    listKey = null;
  }
  return { data, body: src.slice(m[0].length), hasFrontmatter: true };
}

const PLAIN = /^[A-Za-z0-9_][A-Za-z0-9_ .\/-]*$/;

function yamlValue(v) {
  if (Array.isArray(v)) return '[' + v.map(yamlValue).join(', ') + ']';
  if (typeof v === 'boolean' || v === null) return String(v);
  const s = String(v);
  if (PLAIN.test(s) && !/^(true|false|null|yes|no|on|off)$/i.test(s) && !/^\d/.test(s) && s === s.trim()) return s;
  return JSON.stringify(s);
}

export function stringifyFrontmatter(data) {
  const lines = Object.entries(data)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => k + ': ' + yamlValue(v));
  return '---\n' + lines.join('\n') + '\n---\n';
}

export function asList(v) {
  if (v == null || v === '') return [];
  if (Array.isArray(v)) return v.map(String);
  return String(v).split(',').map((s) => s.trim()).filter(Boolean);
}

// ---------- text ----------

const STOP = new Set(('a an and are as at be but by for from has have i if in into is it its of on or that the ' +
  'this to was were will with you your we our they their not can do does').split(' '));

export function tokenize(text) {
  return String(text)
    .toLowerCase()
    .split(/[^\p{L}\p{N}_]+/u)
    .filter((t) => t.length > 1 && !STOP.has(t));
}

export function stripMarkdown(md) {
  return String(md)
    .replace(/```[\s\S]*?```/g, (b) => b.replace(/```\w*/g, ''))
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]*))?\]\]/g, (_, t, label) => label || t)
    .replace(/[#>*_~|\s]+/g, ' ')
    .trim();
}

export function estimateTokens(text) {
  return Math.ceil(String(text).length / 4);
}
