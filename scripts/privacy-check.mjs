#!/usr/bin/env node
// Privacy and secret scan. Fails (exit 1) if the repository contains
// personal data, private paths, or anything shaped like a credential.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SKIP_DIRS = new Set(['.git', 'node_modules', 'coverage']);

// Terms are supplied as a comma-separated list in AGENTLORE_PRIVATE_TERMS so the
// private words themselves are never committed. Built-in checks cover generic patterns.
const extraTerms = (process.env.AGENTLORE_PRIVATE_TERMS || '').split(',').map((s) => s.trim()).filter(Boolean);

const PATTERNS = [
  ['private key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['openai-style key', /\bsk-[A-Za-z0-9_-]{16,}/],
  ['github token', /\b(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/],
  ['slack token', /\bxox[abprs]-[A-Za-z0-9-]{10,}/],
  ['aws access key id', /\bAKIA[0-9A-Z]{16}\b/],
  ['google api key', /\bAIza[0-9A-Za-z_-]{30,}/],
  ['jwt', /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}/],
  ['absolute home or workspace path', /(\/workspace\/|\/home\/[a-z0-9_-]+\/|\/Users\/[A-Za-z0-9_-]+\/|[A-Z]:\\Users\\)/],
  ['email address', /\b[A-Za-z0-9._%+-]+@(?!2x\.png\b|users\.noreply\.github\.com)[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/],
];

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) walk(path.join(dir, e.name), out); }
    else if (e.isFile()) out.push(path.join(dir, e.name));
  }
  return out;
}

const findings = [];
const files = walk(ROOT);
for (const file of files) {
  const rel = path.relative(ROOT, file).split(path.sep).join('/');
  if (rel === 'scripts/privacy-check.mjs') continue; // contains the patterns themselves
  const text = fs.readFileSync(file, 'utf8');
  const lines = text.split('\n');
  lines.forEach((line, i) => {
    for (const [name, re] of PATTERNS) if (re.test(line)) findings.push(rel + ':' + (i + 1) + '  ' + name);
    for (const t of extraTerms) if (line.toLowerCase().includes(t.toLowerCase())) findings.push(rel + ':' + (i + 1) + '  private term');
  });
}

if (findings.length) {
  console.error('Privacy check FAILED (' + findings.length + '):');
  for (const f of findings) console.error('  ' + f);
  process.exit(1);
}
console.log('Privacy check passed: ' + files.length + ' files scanned, 0 findings' + (extraTerms.length ? ' (including ' + extraTerms.length + ' private terms)' : '') + '.');
