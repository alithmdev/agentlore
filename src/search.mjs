// Ranked full-text search (BM25) with field boosts, filters, phrases and exclusions.
import { asList, stripMarkdown, tokenize } from './core.mjs';

const K1 = 1.2;
const B = 0.75;
const FIELD_WEIGHTS = { title: 3, tags: 2.5, headings: 1.5, body: 1 };

/**
 * Parse a query string.
 *   words            ranked full-text terms
 *   "exact phrase"   must appear verbatim (case-insensitive)
 *   -word            exclude documents containing the word
 *   tag:x  type:x  path:x  status:x  key:value   frontmatter / metadata filters
 */
export function parseQuery(q) {
  const out = { terms: [], phrases: [], exclude: [], filters: [] };
  const re = /(-?)(?:([A-Za-z_][\w.-]*):)?(?:"([^"]*)"|(\S+))/g;
  let m;
  while ((m = re.exec(String(q || '')))) {
    const neg = m[1] === '-';
    const key = m[2] ? m[2].toLowerCase() : null;
    const isPhrase = m[3] !== undefined;
    const value = isPhrase ? m[3] : m[4];
    if (!value) continue;
    if (key && !neg) { out.filters.push({ key, value: value.toLowerCase() }); continue; }
    if (neg) { out.exclude.push(value.toLowerCase()); continue; }
    if (isPhrase) { out.phrases.push(value.toLowerCase()); out.terms.push(...tokenize(value)); continue; }
    out.terms.push(...tokenize(value));
  }
  out.terms = [...new Set(out.terms)];
  return out;
}

function headingsOf(body) {
  return (body.match(/^#{1,6}\s+.+$/gm) || []).join(' ');
}

function fieldTokens(doc) {
  return {
    title: tokenize(doc.title),
    tags: doc.tags.flatMap((t) => [t, ...tokenize(t)]),
    headings: tokenize(headingsOf(doc.body)),
    body: tokenize(stripMarkdown(doc.body)),
  };
}

function matchesFilter(doc, { key, value }) {
  if (key === 'tag' || key === 'tags') return doc.tags.some((t) => t === value || t.startsWith(value + '/'));
  if (key === 'type' || key === 'kind') return doc.kind === value;
  if (key === 'path' || key === 'in') return doc.path.toLowerCase().includes(value);
  const v = doc.data[key];
  if (v === undefined || v === null) return false;
  return asList(v).some((x) => String(x).toLowerCase() === value) || String(v).toLowerCase() === value;
}

export function snippet(doc, terms, width = 160) {
  const text = stripMarkdown(doc.body).replace(/\s+/g, ' ');
  const lower = text.toLowerCase();
  let at = -1;
  for (const t of terms) { const i = lower.indexOf(t); if (i !== -1 && (at === -1 || i < at)) at = i; }
  if (at === -1) at = 0;
  const start = Math.max(0, at - Math.floor(width / 4));
  let s = text.slice(start, start + width).trim();
  if (start > 0) s = '...' + s;
  if (start + width < text.length) s = s + '...';
  return s;
}

/**
 * Search documents. Returns [{ doc, score, snippet }] sorted by score desc.
 * With no free-text terms (filters only) every matching doc is returned, newest first.
 */
export function searchDocs(docs, query, { limit = 10 } = {}) {
  const q = typeof query === 'string' ? parseQuery(query) : query;
  const pool = docs.filter((d) =>
    q.filters.every((f) => matchesFilter(d, f)) &&
    !q.exclude.some((x) => (d.title + '\n' + d.body + '\n' + d.tags.join(' ')).toLowerCase().includes(x)) &&
    q.phrases.every((p) => (d.title + '\n' + d.body).toLowerCase().includes(p)),
  );

  if (q.terms.length === 0) {
    return pool
      .map((d) => ({ doc: d, score: 0, snippet: snippet(d, []) }))
      .sort((a, b) => String(b.doc.data.updated || b.doc.data.created || '').localeCompare(String(a.doc.data.updated || a.doc.data.created || '')) || b.doc.mtime - a.doc.mtime)
      .slice(0, limit);
  }

  const indexed = pool.map((doc) => {
    const f = fieldTokens(doc);
    const tf = new Map();
    let len = 0;
    for (const [field, toks] of Object.entries(f)) {
      const w = FIELD_WEIGHTS[field];
      len += toks.length * w;
      for (const t of toks) tf.set(t, (tf.get(t) || 0) + w);
    }
    return { doc, tf, len, plain: (doc.title + ' ' + doc.body).toLowerCase() };
  });
  const N = indexed.length || 1;
  const avgLen = indexed.reduce((s, x) => s + x.len, 0) / N || 1;
  const df = new Map();
  for (const term of q.terms) {
    df.set(term, indexed.filter((x) => x.tf.has(term) || x.plain.includes(term)).length);
  }

  const results = [];
  for (const x of indexed) {
    let score = 0;
    let matched = 0;
    for (const term of q.terms) {
      let tf = x.tf.get(term) || 0;
      if (!tf && term.length >= 4 && x.plain.includes(term)) tf = 0.5; // substring fallback
      if (!tf) continue;
      matched++;
      const n = df.get(term) || 0;
      const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5));
      score += idf * ((tf * (K1 + 1)) / (tf + K1 * (1 - B + B * (x.len / avgLen))));
    }
    if (!matched) continue;
    score *= 1 + 0.25 * (matched - 1); // reward docs matching more query terms
    if (q.phrases.length) score *= 1.5;
    results.push({ doc: x.doc, score: Math.round(score * 1000) / 1000, snippet: snippet(x.doc, q.terms) });
  }
  return results.sort((a, b) => b.score - a.score || a.doc.path.localeCompare(b.doc.path)).slice(0, limit);
}
