// Vault discovery, configuration, document loading, and secret redaction.
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { CliError, asList, parseFrontmatter, readJson, stripMarkdown, toPosix } from './core.mjs';

export const META_DIR = '.agentlore';
export const CONFIG_FILE = 'config.json';

export const DEFAULT_CONFIG = {
  name: 'vault',
  version: 1,
  folders: { notes: 'notes', decisions: 'decisions', journal: 'journal' },
  ignore: ['.git', 'node_modules', META_DIR, '.obsidian', '.trash'],
  context: { rules: 'RULES.md', recentJournalDays: 3, maxTokens: 4000 },
};

export function findVaultRoot(start = process.cwd(), env = process.env) {
  if (env.AGENTLORE_VAULT) {
    const root = path.resolve(env.AGENTLORE_VAULT);
    if (!fs.existsSync(path.join(root, META_DIR, CONFIG_FILE))) {
      throw new CliError('AGENTLORE_VAULT is set to ' + root + ' but it has no ' + META_DIR + '/' + CONFIG_FILE, 2);
    }
    return root;
  }
  let dir = path.resolve(start);
  for (;;) {
    if (fs.existsSync(path.join(dir, META_DIR, CONFIG_FILE))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

export function loadVault(explicitRoot) {
  const root = explicitRoot ? path.resolve(explicitRoot) : findVaultRoot();
  if (!root || !fs.existsSync(path.join(root, META_DIR, CONFIG_FILE))) {
    throw new CliError('no vault found here (looked for ' + META_DIR + '/' + CONFIG_FILE + ' in this folder and its parents). Run "agentlore init" first, or set AGENTLORE_VAULT.', 2);
  }
  const user = readJson(path.join(root, META_DIR, CONFIG_FILE), {});
  const config = {
    ...DEFAULT_CONFIG,
    ...user,
    folders: { ...DEFAULT_CONFIG.folders, ...(user.folders || {}) },
    context: { ...DEFAULT_CONFIG.context, ...(user.context || {}) },
    ignore: Array.isArray(user.ignore) ? user.ignore : DEFAULT_CONFIG.ignore,
  };
  return { root, config, metaDir: path.join(root, META_DIR) };
}

export function relPath(vault, abs) {
  return toPosix(path.relative(vault.root, abs));
}

/** Resolve a vault-relative path and refuse anything that escapes the vault. */
export function safeJoin(vault, rel) {
  const abs = path.resolve(vault.root, rel);
  const r = path.relative(vault.root, abs);
  if (r.startsWith('..') || path.isAbsolute(r)) throw new CliError('path escapes the vault: ' + rel, 2);
  return abs;
}

/** Collects [file, path in the vault] of every note below dir. */
function walk(dir, under, ignore, out) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  const before = dir.endsWith(path.sep) ? dir : dir + path.sep; // path.join is slow for thousands of names
  for (const e of entries) {
    if (ignore.has(e.name)) continue;
    if (e.isDirectory()) walk(before + e.name, under + e.name + '/', ignore, out);
    else if (e.isFile() && /\.(md|markdown)$/i.test(e.name)) out.push([before + e.name, under + e.name]);
  }
  return out;
}

export function kindOf(vault, rel, data) {
  if (data && typeof data.type === 'string' && data.type.trim()) return data.type.trim().toLowerCase();
  const f = vault.config.folders;
  if (rel.startsWith(f.decisions + '/')) return 'decision';
  if (rel.startsWith(f.journal + '/')) return 'journal';
  if (rel.startsWith(f.notes + '/')) return 'note';
  return 'doc';
}

function parseDoc(vault, abs, rel, stat, text) {
  const { data, body, hasFrontmatter } = parseFrontmatter(text);
  const h1 = /^#\s+(.+)$/m.exec(body);
  const title = (data.title && String(data.title)) || (h1 && h1[1].trim()) || path.basename(rel).replace(/\.(md|markdown)$/i, '');
  return {
    path: rel,
    abs,
    title,
    kind: kindOf(vault, rel, data),
    tags: asList(data.tags).map((t) => t.toLowerCase()),
    data,
    body,
    text,
    hasFrontmatter,
    mtime: stat.mtimeMs,
    size: stat.size,
  };
}

/** Reads the file itself, now. */
export function loadDoc(vault, abs) {
  const stat = fs.statSync(abs);
  return parseDoc(vault, abs, relPath(vault, abs), stat, fs.readFileSync(abs, 'utf8'));
}

// ---------- notes kept in memory ----------
// A note is used again while its file is the very same: size, time of change (mtime), time of any
// change to the file record (ctime, which no program can set back) and file number.

/**
 * chars: how much text the kept notes may hold together, with what was made from them. About 200 MB.
 * settle: a file changed this short a time before it was read is read again at the next look, because
 *   a second write in the same tick of the clock could leave size and times as they were.
 */
export const KEEP = { chars: 200e6, settle: 3000 };
const stores = new Map(); // vault folder -> Map(file -> { doc, ctime, ino, settled }), the last one looked at comes last
const made = new WeakMap(); // note -> Map(name -> work done from it)

/** Do work that depends only on one note once. Only kept notes are frozen, so only they can't change. */
export function once(doc, name, make) {
  if (!Object.isFrozen(doc)) return make(doc);
  let work = made.get(doc);
  if (!work) made.set(doc, (work = new Map()));
  if (!work.has(name)) work.set(name, make(doc));
  return work.get(name);
}

/** The body of a note without Markdown marks, on one line. */
export const plainText = (doc) => once(doc, 'plain', (d) => stripMarkdown(d.body));

function weight(doc) {
  let n = doc.text.length;
  for (const v of made.get(doc)?.values() ?? []) {
    if (typeof v === 'string') n += v.length;
    else for (const x of Object.values(v ?? {})) if (typeof x === 'string') n += x.length;
  }
  return n;
}

function freeze(doc) {
  for (const v of Object.values(doc.data)) Object.freeze(v);
  Object.freeze(doc.data);
  Object.freeze(doc.tags);
  return Object.freeze(doc);
}

/** The note as it is now, or null when the file is gone. "had" is what was kept for this file. */
function look(vault, abs, rel, had) {
  try {
    const s = fs.statSync(abs);
    const same = had && had.doc.size === s.size && had.doc.mtime === s.mtimeMs && had.ctime === s.ctimeMs && had.ino === s.ino;
    if (!same || !had.settled) {
      const settled = Date.now() - Math.max(s.mtimeMs, s.ctimeMs) > KEEP.settle;
      const text = fs.readFileSync(abs, 'utf8');
      if (!same || text !== had.doc.text) return { doc: freeze(parseDoc(vault, abs, rel, s, text)), ctime: s.ctimeMs, ino: s.ino, settled };
      had.settled = settled;
    }
    // The kind also depends on the settings of the vault.
    const kind = kindOf(vault, rel, had.doc.data);
    if (kind !== had.doc.kind) had.doc = Object.freeze({ ...had.doc, kind });
    return had;
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

/**
 * Reads the notes of a vault that is not kept yet, many files at a time, so that the listDocs right
 * after it takes a fraction of the time. It only fills the memory: listDocs looks at every file as always.
 */
export function readAhead(vault) {
  if (stores.has(vault.root)) return;
  if (!reading.has(vault.root)) reading.set(vault.root, readAll(vault).finally(() => reading.delete(vault.root)));
  return reading.get(vault.root);
}
const reading = new Map(); // vault folder -> the reading that is under way

/**
 * Waits until no note is open any more because of readAhead. Ask this before a note is changed: Windows
 * doesn't replace an open file, and while replaceFile tries again nothing else runs that could close it.
 */
export const readingDone = async (vault) => { try { await reading.get(vault.root); } catch { /* listDocs meets it again */ } };

async function readAll(vault) {
  const left = walk(vault.root, '', new Set(vault.config.ignore), []);
  const stat = promisify(fs.stat), read = promisify(fs.readFile);
  const found = new Map();
  let room = KEEP.chars;
  await Promise.all(Array.from({ length: 32 }, async () => {
    while (left.length && room > 0) {
      const [abs, rel] = left.pop();
      try {
        const s = await stat(abs);
        const settled = Date.now() - Math.max(s.mtimeMs, s.ctimeMs) > KEEP.settle;
        const text = await read(abs, 'utf8');
        room -= text.length;
        found.set(abs, { doc: freeze(parseDoc(vault, abs, rel, s, text)), ctime: s.ctimeMs, ino: s.ino, settled });
      } catch { /* listDocs meets it again and says what is wrong */ }
    }
  }));
  if (!stores.has(vault.root)) stores.set(vault.root, found);
}

/** Every note of the vault, as it is on the disk now. The notes are frozen: copy one to change it. */
export function listDocs(vault) {
  const before = stores.get(vault.root);
  stores.delete(vault.root);
  const now = new Map();
  const docs = [];
  let room = KEEP.chars;
  for (const [abs, rel] of walk(vault.root, '', new Set(vault.config.ignore), [])) {
    const found = look(vault, abs, rel, before?.get(abs));
    if (!found) continue;
    docs.push(found.doc);
    const size = weight(found.doc);
    if (size <= room) { now.set(abs, found); room -= size; }
  }
  // Other vaults stay as long as there is room, the one looked at longest ago goes first.
  for (const [root, store] of [...stores].reverse()) {
    for (const { doc } of store.values()) room -= weight(doc);
    if (room < 0) stores.delete(root);
  }
  stores.set(vault.root, now);
  return docs.sort((a, b) => a.path.localeCompare(b.path));
}

/** Find a doc by vault path, path without .md, file stem, or exact title (case-insensitive). */
export function resolveDoc(vault, ref, docs = listDocs(vault)) {
  const want = String(ref).replace(/^\.\//, '').replace(/\\/g, '/');
  const lower = want.toLowerCase();
  const noExt = (p) => p.replace(/\.(md|markdown)$/i, '');
  return (
    docs.find((d) => d.path === want) ||
    docs.find((d) => noExt(d.path) === noExt(want)) ||
    docs.find((d) => path.basename(noExt(d.path)).toLowerCase() === path.basename(noExt(lower))) ||
    docs.find((d) => d.title.toLowerCase() === lower) ||
    null
  );
}

// ---------- secret redaction ----------
// Patterns for common credential shapes. Matches are replaced with [REDACTED]
// before anything is written to the vault.

const SECRET_PATTERNS = [
  /\bsk-[A-Za-z0-9_-]{16,}/g,                         // OpenAI-style keys
  /\bsk-ant-[A-Za-z0-9_-]{16,}/g,                     // Anthropic-style keys
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g,                    // GitHub tokens
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,                  // Slack tokens
  /\bAKIA[0-9A-Z]{16}\b/g,                            // AWS access key ids
  /\bAIza[0-9A-Za-z_-]{30,}/g,                        // Google API keys
  /\b\d{6,12}:[A-Za-z0-9_-]{30,}\b/g,                 // Telegram bot tokens
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}/g, // JWTs
];

const KEY_VALUE = /\b(password|passwd|pwd|api[_-]?key|secret|token|passphrase|authorization)(\s*[=:]\s*)(["']?)([^\s"']{6,})\3/gi;
const SAFE_VALUE = /^(\[REDACTED|\$|<|\{\{|process\.env|os\.environ|getenv)/i;

export function redactSecrets(text) {
  let out = String(text);
  let count = 0;
  for (const re of SECRET_PATTERNS) {
    out = out.replace(re, () => { count++; return '[REDACTED]'; });
  }
  out = out.replace(KEY_VALUE, (m, key, sep, q, val) => {
    if (SAFE_VALUE.test(val) || val === '[REDACTED]') return m;
    count++;
    return key + sep + q + '[REDACTED]' + q;
  });
  out = out.replace(/\b(Bearer)\s+[A-Za-z0-9._~+/=-]{16,}/g, (m, b) => { count++; return b + ' [REDACTED]'; });
  return { text: out, count };
}

export function findSecrets(text) {
  return redactSecrets(text).count;
}
