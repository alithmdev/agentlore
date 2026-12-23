// Vault discovery, configuration, document loading, and secret redaction.
import fs from 'node:fs';
import path from 'node:path';
import { CliError, asList, parseFrontmatter, readJson, toPosix } from './core.mjs';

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

function walk(dir, ignore, out) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    if (ignore.has(e.name)) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walk(full, ignore, out);
    else if (e.isFile() && /\.(md|markdown)$/i.test(e.name)) out.push(full);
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

export function loadDoc(vault, abs) {
  const text = fs.readFileSync(abs, 'utf8');
  const { data, body, hasFrontmatter } = parseFrontmatter(text);
  const rel = relPath(vault, abs);
  const stat = fs.statSync(abs);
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

export function listDocs(vault) {
  const ignore = new Set(vault.config.ignore);
  return walk(vault.root, ignore, [])
    .map((abs) => loadDoc(vault, abs))
    .sort((a, b) => a.path.localeCompare(b.path));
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
