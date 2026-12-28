// Wiki-link and Markdown-link extraction, resolution, backlinks, and validation.
import fs from 'node:fs';
import path from 'node:path';
import { toPosix } from './core.mjs';
import { once, relPath } from './vault.mjs';

const FENCE = String.fromCharCode(96).repeat(3);
const TICK = String.fromCharCode(96);
const WIKI = /(!?)\[\[([^\]\n]+?)\]\]/g;
const MD = /(!?)\[[^\]\n]*\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g;
const EXTERNAL = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i;
const INLINE_CODE = new RegExp(TICK + '[^' + TICK + ']*' + TICK + '?', 'g');

function stripCode(text) {
  // Blank out fenced and inline code so examples are not treated as links.
  const out = [];
  let fence = null;
  for (const line of text.split('\n')) {
    const t = line.trimStart();
    if (fence) {
      out.push(' '.repeat(line.length));
      if (t.startsWith(fence)) fence = null;
      continue;
    }
    if (t.startsWith(FENCE) || t.startsWith('~~~')) {
      fence = t.slice(0, 3);
      out.push(' '.repeat(line.length));
      continue;
    }
    out.push(line.includes(TICK) ? line.replace(INLINE_CODE, (code) => ' '.repeat(code.length)) : line);
  }
  return out.join('\n');
}

export const extractLinks = (doc) => once(doc, 'links', (d) => Object.freeze(findLinks(d).map(Object.freeze)));

function findLinks(doc) {
  const out = [];
  if (!doc.text.includes('[')) return out;
  const lines = stripCode(doc.text).split(/\r?\n/);
  lines.forEach((line, i) => {
    let m;
    if (!line.includes('[')) return;
    WIKI.lastIndex = 0;
    while ((m = WIKI.exec(line))) {
      const [targetPart, alias] = m[2].split('|');
      const [target, heading] = targetPart.split('#');
      out.push({ from: doc.path, line: i + 1, style: 'wiki', target: target.trim(), heading: heading ? heading.trim() : null, alias: alias ? alias.trim() : null, embed: m[1] === '!' });
    }
    MD.lastIndex = 0;
    while ((m = MD.exec(line))) {
      const raw = m[2];
      if (EXTERNAL.test(raw)) continue;
      let decoded = raw;
      try { decoded = decodeURIComponent(raw); } catch { /* keep raw */ }
      const [target, heading] = decoded.split('#');
      out.push({ from: doc.path, line: i + 1, style: 'markdown', target: target.trim(), heading: heading || null, alias: null, embed: m[1] === '!' });
    }
  });
  return out;
}

const noExt = (p) => p.replace(/\.(md|markdown)$/i, '');

// Most targets are tidy already, and path.normalize is slow when there are thousands of links.
const UNTIDY = /(?:^|\/)\.{0,2}(?:\/|$)|[\\:]/;
const tidy = (p) => (UNTIDY.test(p) ? toPosix(path.normalize(p)) : p);

/** True for the folder's own content. A sibling such as "vault-old" does not count. */
const inside = (root, abs) => abs === root || abs.startsWith(root.endsWith(path.sep) ? root : root + path.sep);

/** Resolve a link target to a vault-relative path, or null when broken. */
export function resolveLink(vault, link, docs) {
  return linkResolver(vault, docs)(link);
}

/** Build the lookup tables once and resolve many links with them. */
export function linkResolver(vault, docs) {
  const byPath = new Map();
  const byName = new Map();
  for (const d of docs) {
    byPath.set(d.path.toLowerCase(), d.path);
    byPath.set(noExt(d.path).toLowerCase(), d.path);
    for (const name of [path.basename(noExt(d.path)).toLowerCase(), 'title:' + d.title.toLowerCase()]) {
      if (!byName.has(name)) byName.set(name, d);
    }
  }
  const order = new Map(docs.map((d, i) => [d, i]));
  return (link) => resolveWith(vault, link, byPath, byName, order);
}

function resolveWith(vault, link, byPath, byName, order) {
  const t = link.target;
  if (!t) return link.from; // [[#heading]] inside the same file

  const folder = link.from.slice(0, link.from.lastIndexOf('/') + 1);
  const fromRoot = tidy(t.replace(/^\//, ''));
  const fromHere = UNTIDY.test(t) ? toPosix(path.normalize(path.join(path.dirname(link.from), t))) : tidy(folder + t);
  const candidates = link.style === 'markdown' ? [fromHere, fromRoot] : [fromRoot, fromHere];
  for (const c of candidates) {
    const key = c.toLowerCase();
    if (byPath.has(key)) return byPath.get(key);
  }
  // Non-Markdown attachments (images, files): check the filesystem.
  for (const c of candidates) {
    if (/\.[a-z0-9]{1,6}$/i.test(c) && !/\.(md|markdown)$/i.test(c)) {
      const abs = path.resolve(vault.root, c);
      if (inside(vault.root, abs) && fs.existsSync(abs)) return relPath(vault, abs);
    }
  }
  if (link.style === 'wiki' && !t.includes('/')) {
    const stem = noExt(t).toLowerCase();
    const hits = [byName.get(stem), byName.get('title:' + t.toLowerCase())].filter(Boolean);
    if (hits.length) return hits.sort((x, y) => order.get(x) - order.get(y))[0].path;
  }
  return null;
}

export function buildLinkGraph(vault, docs) {
  const links = [];
  const resolve = linkResolver(vault, docs);
  for (const d of docs) {
    for (const l of extractLinks(d)) links.push({ ...l, resolved: resolve(l) });
  }
  return links;
}

export function checkLinks(vault, docs) {
  const graph = buildLinkGraph(vault, docs);
  const broken = graph.filter((l) => !l.resolved).map((l) => ({ from: l.from, line: l.line, target: l.target + (l.heading ? '#' + l.heading : ''), style: l.style }));
  const linked = new Set();
  for (const l of graph) { if (l.resolved) { linked.add(l.resolved); linked.add(l.from); } }
  const orphans = docs
    .filter((d) => !linked.has(d.path))
    .filter((d) => !/^(README|INDEX|RULES|CHANGELOG)\.md$/i.test(d.path))
    .map((d) => d.path);
  return { total: graph.length, broken, orphans };
}

export function backlinks(vault, docs, targetPath) {
  const graph = buildLinkGraph(vault, docs);
  const seen = new Set();
  const out = [];
  for (const l of graph) {
    if (l.resolved === targetPath && l.from !== targetPath && !seen.has(l.from)) { seen.add(l.from); out.push({ from: l.from, line: l.line }); }
  }
  const outgoing = [...new Set(graph.filter((l) => l.from === targetPath && l.resolved).map((l) => l.resolved))];
  return { backlinks: out, outgoing };
}
