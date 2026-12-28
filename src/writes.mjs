// Commands that create content: init, note, decide, log, and journal.
import fs from 'node:fs';
import path from 'node:path';
import { CliError, isoLocal, ymd, hhmm, slugify, stringifyFrontmatter, writeFileAtomic, writeNewFile } from './core.mjs';
import { DEFAULT_CONFIG, META_DIR, CONFIG_FILE, listDocs, loadDoc, redactSecrets, relPath, resolveDoc, safeJoin } from './vault.mjs';

const INSTRUCTIONS = `# Agent instructions

This folder is a local Markdown knowledge base managed by **agentlore**.

At the start of a session:
1. Run \`agentlore context\` and read the output. It contains the rules, recent decisions and recent journal entries.
2. Before asking a question that may already be answered, run \`agentlore search "<topic>"\`.

While working:
- Save what you learn with \`agentlore note "<title>" --body "<text>" --tags a,b\`.
- Record choices with \`agentlore decide "<title>" --why "<reason>"\`.
- Record finished work with \`agentlore log --source <agent> --done "<what>" --next "<next>"\`.

Before finishing:
- Run \`agentlore lint\` and fix any errors it reports.
`;

const RULES = `---
title: Rules
type: rule
---
# Rules

- Write notes in plain Markdown. Link related notes with wiki-style links: two square brackets around the note name.
- One decision per file in the decisions folder. Say why, not just what.
- Never store passwords, API keys or tokens here.
`;

const INDEX = `---
title: Index
type: index
---
# Index

- [[RULES]]
- Notes live in \`notes/\`
- Decisions live in \`decisions/\`
- Daily journal entries live in \`journal/\`
`;

export function initVault(dir, { name, force = false } = {}) {
  const root = path.resolve(dir || '.');
  const cfgPath = path.join(root, META_DIR, CONFIG_FILE);
  if (fs.existsSync(cfgPath) && !force) throw new CliError('a vault already exists at ' + root, 1);
  const config = { ...DEFAULT_CONFIG, name: clean(name || path.basename(root)).text || 'vault' };
  for (const f of Object.values(config.folders)) fs.mkdirSync(path.join(root, f), { recursive: true });
  fs.mkdirSync(path.join(root, META_DIR), { recursive: true });
  fs.writeFileSync(cfgPath, JSON.stringify(config, null, 2) + '\n');
  const gi = path.join(root, META_DIR, '.gitignore');
  if (!fs.existsSync(gi)) fs.writeFileSync(gi, 'index.json\n*.tmp\n');
  const created = [META_DIR + '/' + CONFIG_FILE];
  for (const [file, text] of [['RULES.md', RULES], ['INDEX.md', INDEX], ['AGENTS.md', INSTRUCTIONS]]) {
    const p = path.join(root, file);
    if (!fs.existsSync(p)) { fs.writeFileSync(p, text); created.push(file); }
  }
  return { root, name: config.name, created, folders: Object.values(config.folders) };
}

function clean(text) {
  const r = redactSecrets(String(text ?? '').replace(/\r\n/g, '\n').trim());
  return r;
}

/** Redact before splitting and lowercasing, or key shapes would no longer match. */
function cleanTags(tags) {
  if (!tags) return { tags: [], count: 0 };
  const parts = (Array.isArray(tags) ? tags : [tags]).map(clean);
  const list = parts.flatMap((p) => p.text.split(',')).map((t) => t.trim().replace(/^#/, '').toLowerCase()).filter(Boolean);
  return { tags: [...new Set(list)], count: parts.reduce((s, p) => s + p.count, 0) };
}

/** A project whose folder was moved or deleted is not quietly started again, empty, in the old place. */
export function stillThere(vault) {
  if (!fs.existsSync(vault.root)) throw new CliError('The folder of this project is not there any more: ' + vault.root + '. If it was moved, open it at its new place.', 1);
}

export function addNote(vault, { title, body = '', tags, source, project } = {}) {
  stillThere(vault);
  if (!title || !String(title).trim()) throw new CliError('note needs a title: agentlore note "<title>" --body "<text>"', 2);
  const t = clean(title);
  const b = clean(body);
  const g = cleanTags(tags);
  const src = clean(source);
  const proj = clean(project);
  const now = new Date();
  const fm = stringifyFrontmatter({
    title: t.text, type: 'note', tags: g.tags, source: src.text || undefined,
    project: proj.text || undefined, created: isoLocal(now),
  });
  const content = fm + '\n# ' + t.text + '\n' + (b.text ? '\n' + b.text + '\n' : '');
  const file = path.join(safeJoin(vault, vault.config.folders.notes), ymd(now) + '-' + slugify(t.text) + '.md');
  const written = writeNewFile(file, content);
  return { path: relPath(vault, written), title: t.text, redacted: t.count + b.count + g.count + src.count + proj.count };
}

function nextDecisionNumber(vault) {
  const dir = safeJoin(vault, vault.config.folders.decisions);
  if (!fs.existsSync(dir)) return 1;
  let max = 0;
  for (const f of fs.readdirSync(dir)) {
    const m = /^(\d{1,6})-/.exec(f);
    if (m) max = Math.max(max, parseInt(m[1], 10));
  }
  return max + 1;
}

export const DECISION_STATUSES = ['proposed', 'accepted', 'rejected', 'superseded'];

/** Find a decision by path, number, file name or title. */
export function findDecision(vault, ref, docs = listDocs(vault)) {
  const decisions = docs.filter((d) => d.kind === 'decision');
  const want = String(ref ?? '').trim().replace(/^\[\[|\]\]$/g, '');
  if (!want) return null;
  if (/^\d{1,6}$/.test(want)) {
    return decisions.find((d) => parseInt((/^(\d{1,6})-/.exec(path.basename(d.path)) || [])[1], 10) === parseInt(want, 10)) || null;
  }
  return resolveDoc(vault, want, decisions);
}

/** Change only the status line of a decision. The rest of the file stays byte for byte. */
export function setDecisionStatus(vault, ref, status, docs = listDocs(vault)) {
  stillThere(vault);
  status = String(status ?? '').toLowerCase();
  if (!DECISION_STATUSES.includes(status)) throw new CliError('status must be one of: ' + DECISION_STATUSES.join(', '), 2);
  const found = findDecision(vault, ref, docs);
  if (!found) throw new CliError('no decision matches "' + ref + '"', 1);
  const doc = loadDoc(vault, found.abs); // what is written is made from the file itself
  const before = String(doc.data.status || 'accepted').toLowerCase();
  if (before === status && doc.data.status) return { path: doc.path, title: doc.title, before, status, changed: false };
  const eol = doc.text.includes('\r\n') ? '\r\n' : '\n';
  const block = /^(\uFEFF?---[ \t]*\r?\n)([\s\S]*?\r?\n)?(---[ \t]*(?:\r?\n|$))/.exec(doc.text);
  let text;
  if (!block) text = '---' + eol + 'type: decision' + eol + 'status: ' + status + eol + '---' + eol + doc.text;
  else {
    const inner = block[2] || '';
    const next = /^status[ \t]*:.*$/m.test(inner) ? inner.replace(/^status[ \t]*:[^\r\n]*/m, 'status: ' + status) : inner + 'status: ' + status + eol;
    text = block[1] + next + block[3] + doc.text.slice(block[0].length);
  }
  writeFileAtomic(doc.abs, text);
  return { path: doc.path, title: doc.title, before, status, changed: true };
}

export function addDecision(vault, { title, decision = '', why = '', alternatives = '', status = 'accepted', tags, source, supersedes } = {}) {
  stillThere(vault);
  if (!title || !String(title).trim()) throw new CliError('decision needs a title: agentlore decide "<title>" --why "<reason>"', 2);
  status = String(status).toLowerCase();
  if (!DECISION_STATUSES.includes(status)) throw new CliError('status must be one of: ' + DECISION_STATUSES.join(', '), 2);
  const t = clean(title);
  const parts = [decision, why, alternatives].map(clean);
  const g = cleanTags(tags);
  const src = clean(source);
  const sup = clean(supersedes);
  const now = new Date();
  // Only a decision that holds replaces the old one. A proposal leaves it in force.
  const old = sup.text && status === 'accepted' ? findDecision(vault, sup.text) : null;
  const n = nextDecisionNumber(vault);
  const id = String(n).padStart(4, '0');
  const fm = stringifyFrontmatter({
    title: t.text, type: 'decision', status, tags: g.tags, source: src.text || undefined,
    supersedes: sup.text || undefined, created: isoLocal(now),
  });
  let body = '\n# ' + id + ' ' + t.text + '\n';
  body += '\n## Decision\n\n' + (parts[0].text || t.text) + '\n';
  if (parts[1].text) body += '\n## Why\n\n' + parts[1].text + '\n';
  if (parts[2].text) body += '\n## Alternatives considered\n\n' + parts[2].text + '\n';
  if (sup.text) body += '\nSupersedes: [[' + sup.text + ']]\n';
  const file = path.join(safeJoin(vault, vault.config.folders.decisions), id + '-' + slugify(t.text) + '.md');
  const written = writeNewFile(file, fm + body);
  const replaced = old ? setDecisionStatus(vault, old.path, 'superseded').path : undefined;
  return { path: relPath(vault, written), id, title: t.text, status, replaced, redacted: [t, ...parts, g, src, sup].reduce((s, p) => s + p.count, 0) };
}

export function appendLog(vault, { source = 'unknown', done, why, evidence, next, project } = {}) {
  stillThere(vault);
  if (!done || !String(done).trim()) throw new CliError('log needs --done "<what was done>"', 2);
  const now = new Date();
  const fields = { done, why, evidence, next, project };
  let redacted = 0;
  const cleanFields = {};
  for (const [k, v] of Object.entries(fields)) {
    if (v == null || v === '') continue;
    const c = clean(v);
    redacted += c.count;
    cleanFields[k] = c.text.replace(/\n+/g, ' ');
  }
  const src = clean(source);
  redacted += src.count;
  const dir = safeJoin(vault, vault.config.folders.journal);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, ymd(now) + '.md');
  if (!fs.existsSync(file)) {
    fs.writeFileSync(file, stringifyFrontmatter({ title: 'Journal ' + ymd(now), type: 'journal', date: ymd(now) }) + '\n# Journal ' + ymd(now) + '\n');
  }
  let entry = '\n## ' + hhmm(now) + ' ' + src.text + '\n\n';
  for (const [k, v] of Object.entries(cleanFields)) entry += '- **' + k[0].toUpperCase() + k.slice(1) + ':** ' + v + '\n';
  fs.appendFileSync(file, entry);
  return { path: relPath(vault, file), time: hhmm(now), source: src.text, ...cleanFields, redacted };
}

export function recentJournal(vault, days = 3, docs = listDocs(vault)) {
  const prefix = vault.config.folders.journal + '/';
  return docs
    .filter((d) => d.path.startsWith(prefix))
    .sort((a, b) => b.path.localeCompare(a.path))
    .slice(0, Math.max(0, days));
}
