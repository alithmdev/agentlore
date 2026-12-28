// Vault health checks: frontmatter, links, secrets, size, duplicates.
import { checkLinks } from './links.mjs';
import { once, redactSecrets } from './vault.mjs';

const KNOWN_TYPES = new Set(['note', 'decision', 'journal', 'doc', 'rule', 'index']);
const ISO_DATE = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;

export function lintVault(vault, docs, { maxBytes = 512 * 1024 } = {}) {
  const issues = [];
  const add = (level, file, rule, message, line) => issues.push({ level, file, rule, message, ...(line ? { line } : {}) });

  for (const d of docs) {
    const isTop = !d.path.includes('/');
    if (!d.hasFrontmatter && !isTop) add('warn', d.path, 'frontmatter', 'missing YAML frontmatter');
    if (d.hasFrontmatter && !d.data.title && !/^#\s+/m.test(d.body)) add('warn', d.path, 'title', 'no title in frontmatter or first heading');
    if (d.data.type && !KNOWN_TYPES.has(String(d.data.type).toLowerCase())) add('info', d.path, 'type', 'custom type "' + d.data.type + '"');
    for (const k of ['created', 'updated', 'date']) {
      const v = d.data[k];
      if (v && typeof v === 'string' && !ISO_DATE.test(v)) add('warn', d.path, 'date', k + ' is not an ISO date: ' + v);
    }
    if (d.size > maxBytes) add('warn', d.path, 'size', 'file is ' + Math.round(d.size / 1024) + ' KB; consider splitting it');
    if (!d.body.trim()) add('warn', d.path, 'empty', 'document has no content');
    const secrets = once(d, 'secrets', (x) => redactSecrets(x.text).count);
    if (secrets) add('error', d.path, 'secret', secrets + ' possible secret(s) found; remove or rotate them');
  }

  const titles = new Map();
  for (const d of docs) {
    const k = d.title.toLowerCase();
    titles.set(k, [...(titles.get(k) || []), d.path]);
  }
  for (const [t, files] of titles) {
    if (files.length > 1) for (const f of files) add('info', f, 'duplicate-title', 'title "' + t + '" is used by ' + files.length + ' documents');
  }

  const links = checkLinks(vault, docs);
  for (const b of links.broken) add('error', b.from, 'broken-link', 'broken ' + b.style + ' link to "' + b.target + '"', b.line);
  for (const o of links.orphans) add('info', o, 'orphan', 'no links to or from this document');

  const order = { error: 0, warn: 1, info: 2 };
  issues.sort((a, b) => order[a.level] - order[b.level] || a.file.localeCompare(b.file));
  const counts = { error: 0, warn: 0, info: 0 };
  for (const i of issues) counts[i.level]++;
  return { documents: docs.length, links: links.total, counts, issues };
}
