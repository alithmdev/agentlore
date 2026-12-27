// The screen for a vault: a small local web app (agentlore open) and a single
// HTML file (agentlore export). Both use the same page and need no packages.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CliError, stripMarkdown } from './core.mjs';
import { listDocs, redactSecrets } from './vault.mjs';
import { extractLinks, linkResolver } from './links.mjs';
import { lintVault } from './lint.mjs';
import { renderMarkdown } from './markdown.mjs';
import { searchDocs } from './search.mjs';
import { addDecision, addNote, appendLog, setDecisionStatus } from './writes.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const read = (name) => fs.readFileSync(path.join(HERE, 'page', name), 'utf8');

/** Journal files hold one "## 14:20 source" block per entry, with "- **Done:** text" lines. */
export function journalEntries(doc) {
  const day = String(doc.data.date || (/(\d{4}-\d{2}-\d{2})/.exec(doc.path) || [])[1] || '');
  const entries = [];
  let cur = null;
  for (const line of doc.body.split(/\r?\n/)) {
    const h = /^##\s+(\d{1,2}:\d{2})\s*(.*)$/.exec(line);
    if (h) { cur = { path: doc.path, day, time: h[1], source: h[2].trim(), fields: [] }; entries.push(cur); continue; }
    const f = cur && /^\s*-\s+\*\*([^*:]+):\*\*\s*(.*)$/.exec(line);
    if (f) cur.fields.push([f[1].trim(), f[2].trim()]);
  }
  return entries;
}

/** Everything the page shows, as plain data. */
export function viewData(vault, docs = listDocs(vault)) {
  const resolve = linkResolver(vault, docs);
  const from = new Map(docs.map((d) => [d.path, new Set()]));
  for (const d of docs) {
    for (const l of extractLinks(d)) {
      const hit = resolve(l);
      if (hit && hit !== d.path && from.has(hit)) from.get(hit).add(d.path);
    }
  }
  const lint = lintVault(vault, docs);
  return {
    name: vault.config.name,
    docs: docs.map((d) => ({
      path: d.path,
      title: d.title,
      kind: d.kind,
      tags: d.tags,
      status: d.kind === 'decision' ? String(d.data.status || 'accepted').toLowerCase() : undefined,
      source: d.data.source ? String(d.data.source) : undefined,
      date: String(d.data.created || d.data.date || (/(\d{4}-\d{2}-\d{2})/.exec(d.path) || [])[1] || '').slice(0, 10),
      why: d.kind === 'decision' ? part(d.body, 'Why') || part(d.body, 'Decision') : undefined,
      html: renderMarkdown(d.body.replace(/^\s*#\s+.*(?:\r?\n|$)/, ''), (target, style) => resolve({ from: d.path, target, style })),
      text: stripMarkdown(d.body).slice(0, 20000),
      from: [...from.get(d.path)],
    })),
    entries: docs.filter((d) => d.kind === 'journal').flatMap(journalEntries).reverse() // newest first, also within one minute
      .sort((a, b) => (b.day + b.time.padStart(5, '0')).localeCompare(a.day + a.time.padStart(5, '0'))),
    problems: lint.issues.filter((i) => i.level !== 'info').map((i) => ({ level: i.level, file: i.file, line: i.line || null, message: i.message })),
  };
}

function part(body, name) {
  const m = new RegExp('^##\\s+' + name + '\\s*\\r?\\n+([\\s\\S]*?)(?=\\r?\\n##\\s|$(?![\\s\\S]))', 'm').exec(body);
  return m ? stripMarkdown(m[1]).slice(0, 400) : '';
}

function page(boot, nonce) {
  // "<" is written as an escape, so nothing in a document can end the script tag.
  const json = JSON.stringify(boot).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  const policy = "default-src 'none'; style-src 'nonce-" + nonce + "'; script-src 'nonce-" + nonce + "'; connect-src " + (boot.live ? "'self'" : "'none'") + "; base-uri 'none'; form-action 'none'";
  const fill = { POLICY: policy, NONCE: nonce, STYLE: read('style.css'), SCRIPT: read('app.js'), BOOT: json };
  return read('page.html').replace(/%%(POLICY|NONCE|STYLE|SCRIPT|BOOT)%%/g, (_, k) => fill[k]);
}

const newNonce = () => crypto.randomBytes(16).toString('base64');

export function exportPage(vault, version) {
  let redacted = 0;
  const clean = (d) => {
    const text = redactSecrets(d.text);
    const body = redactSecrets(d.body);
    const title = redactSecrets(d.title);
    redacted += Math.max(text.count, body.count + title.count);
    return { ...d, text: text.text, body: body.text, title: title.text };
  };
  const docs = listDocs(vault).map(clean);
  const data = viewData(vault, docs);
  return { html: page({ live: false, version, data: { ...data, problems: [] } }, newNonce()), documents: docs.length, redacted };
}

/** Changes when any document is added, removed or edited. Reads no file contents. */
export function signature(vault) {
  const ignore = new Set(vault.config.ignore);
  const hash = crypto.createHash('sha1');
  const walk = (dir) => {
    let list;
    try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of list.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (ignore.has(e.name)) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else if (e.isFile() && /\.(md|markdown)$/i.test(e.name)) {
        try { const s = fs.statSync(full); hash.update(full + '|' + s.mtimeMs + '|' + s.size + '\n'); } catch { /* gone since the listing */ }
      }
    }
  };
  walk(vault.root);
  return hash.digest('hex');
}

const WRITES = {
  '/api/note': (vault, b) => addNote(vault, { title: b.title, body: b.body, tags: b.tags, source: 'screen' }),
  '/api/decide': (vault, b) => addDecision(vault, { title: b.title, decision: b.decision, why: b.why, status: b.status, supersedes: b.supersedes, tags: b.tags, source: 'screen' }),
  '/api/log': (vault, b) => appendLog(vault, { done: b.done, next: b.next, why: b.why, source: 'screen' }),
  '/api/mark': (vault, b) => setDecisionStatus(vault, b.path, b.status),
};

/**
 * Serve the vault on this computer only. Each start gets its own random key: the address
 * carries it, and every request without it is refused, also from other pages in the browser.
 */
export function createViewer(vault, version) {
  const key = crypto.randomBytes(18).toString('base64url');
  const same = (given) => {
    const a = Buffer.from(String(given || ''));
    const b = Buffer.from(key);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  };
  const server = http.createServer((req, res) => {
    const send = (code, type, body, extra = {}) => {
      res.writeHead(code, {
        'content-type': type + '; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
        'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY', 'cross-origin-resource-policy': 'same-origin', ...extra,
      });
      res.end(body);
    };
    const json = (code, data) => send(code, 'application/json', JSON.stringify(data));
    try {
      const { port } = server.address();
      // A name that points to this computer is not enough: only these two hosts are answered.
      if (![`127.0.0.1:${port}`, `localhost:${port}`].includes(req.headers.host)) return json(403, { error: 'wrong host' });
      const url = new URL(req.url, 'http://127.0.0.1');
      if (req.method === 'GET' && url.pathname === '/') {
        if (!same(url.searchParams.get('key'))) return send(403, 'text/plain', 'This address needs its key. Use the full link that "agentlore open" printed.');
        return send(200, 'text/html', page({ live: true, version, key, mark: signature(vault), data: viewData(vault) }, newNonce()));
      }
      if (!same(req.headers['x-agentlore-key'])) return json(403, { error: 'wrong key' });
      if (req.method === 'GET' && url.pathname === '/api/mark') return json(200, { mark: signature(vault) });
      if (req.method === 'GET' && url.pathname === '/api/data') return json(200, { mark: signature(vault), data: viewData(vault) });
      if (req.method === 'GET' && url.pathname === '/api/search') {
        return json(200, { hits: searchDocs(listDocs(vault), url.searchParams.get('q') || '', { limit: 40 }).map((h) => ({ path: h.doc.path, snippet: h.snippet })) });
      }
      const write = req.method === 'POST' && Object.hasOwn(WRITES, url.pathname) && WRITES[url.pathname];
      if (!write) return json(404, { error: 'not found' });
      if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) return json(415, { error: 'send JSON' });
      const chunks = [];
      let size = 0;
      req.on('data', (c) => {
        size += c.length;
        if (size > 1024 * 1024) { if (!res.headersSent) json(413, { error: 'too long, the limit is 1 MB' }); req.destroy(); return; }
        chunks.push(c);
      });
      req.on('end', () => {
        if (res.headersSent) return;
        try {
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          if (!body || typeof body !== 'object' || Array.isArray(body)) throw new CliError('send an object', 2);
          json(200, { saved: write(vault, body), mark: signature(vault), data: viewData(vault) });
        } catch (err) { json(400, { error: err.message }); }
      });
    } catch (err) {
      if (!res.headersSent) json(500, { error: err.message });
    }
  });
  return { server, key };
}

function showInBrowser(url) {
  const [cmd, args] = process.platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]]
    : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  const child = spawn(cmd, args, { stdio: 'ignore', detached: true });
  child.on('error', () => { /* no browser here: the printed address still works */ });
  child.unref();
}

export async function openViewer(vault, version, { port = 0, browser = true } = {}) {
  const wanted = Number(port);
  if (!Number.isInteger(wanted) || wanted < 0 || wanted > 65535) throw new CliError('--port needs a number from 0 to 65535', 2);
  const { server, key } = createViewer(vault, version);
  await new Promise((done, fail) => {
    server.once('error', (err) => fail(err.code === 'EADDRINUSE' ? new CliError('port ' + wanted + ' is in use, leave --port out to get a free one', 1) : err));
    server.listen(wanted, '127.0.0.1', done);
  });
  const url = 'http://127.0.0.1:' + server.address().port + '/?key=' + key;
  if (browser) showInBrowser(url);
  const closed = new Promise((done) => {
    server.once('close', done);
    for (const sig of ['SIGINT', 'SIGTERM']) process.once(sig, () => { server.close(); server.closeAllConnections(); });
  });
  return { url, closed, server };
}
