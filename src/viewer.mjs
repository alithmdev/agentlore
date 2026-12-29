// The screen for a vault: a small local web app (agentlore open) and a single
// HTML file (agentlore export). Both use the same page and need no packages.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { CliError, stripMarkdown } from './core.mjs';
import { listDocs, loadDoc, once, plainText, readAhead, readingDone, redactSecrets } from './vault.mjs';
import { extractLinks, linkResolver } from './links.mjs';
import { lintVault } from './lint.mjs';
import { renderMarkdown } from './markdown.mjs';
import { searchDocs } from './search.mjs';
import { pageFile } from './files.mjs';
import { agentStates, connectAgent, disconnectAgent, starter } from './connect.mjs';
import { exampleFolder, forget, newFolder, openFolder, recent, remember, suggested } from './home.mjs';
import { addDecision, addNote, appendLog, setDecisionStatus } from './writes.mjs';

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

/** The page of one note. It is made again only when one of its links now leads somewhere else. */
function html(d, resolve) {
  const to = (target, style) => resolve({ from: d.path, target, style });
  const kept = once(d, 'page', () => ({}));
  if (kept.html === undefined || !kept.links.every(([target, style, hit]) => to(target, style) === hit)) {
    kept.links = [];
    kept.html = renderMarkdown(d.body.replace(/^\s*#\s+.*(?:\r?\n|$)/, ''), (target, style) => {
      const hit = to(target, style);
      kept.links.push([target, style, hit]);
      return hit;
    });
  }
  return kept.html;
}

/** Where every link leads, and who links to whom. It keeps only paths and titles, no texts. */
function linksOf(vault, docs) {
  const resolve = linkResolver(vault, docs.map(({ path, title }) => ({ path, title })));
  const from = new Map(docs.map((d) => [d.path, new Set()]));
  for (const d of docs) {
    for (const l of extractLinks(d)) {
      const hit = resolve(l);
      if (hit && hit !== d.path && from.has(hit)) from.get(hit).add(d.path);
    }
  }
  return { resolve, from };
}

/** What only the page of one note shows. The running app gives it when the note is opened. */
const opened = (d, { resolve, from }) => ({ source: d.data.source ? String(d.data.source) : undefined, html: html(d, resolve), from: [...from.get(d.path)] });

/**
 * Everything the page shows, as plain data. "whole" puts every text in, for the saved copy that has
 * nobody to ask. Without it there is only what the lists show.
 */
export function viewData(vault, docs = listDocs(vault), { whole = true, problems = true } = {}) {
  const links = whole ? linksOf(vault, docs) : null;
  return {
    name: vault.config.name,
    docs: docs.map((d) => ({
      path: d.path,
      title: d.title,
      kind: d.kind,
      tags: d.tags,
      status: d.kind === 'decision' ? String(d.data.status || 'accepted').toLowerCase() : undefined,
      date: String(d.data.created || d.data.date || (/(\d{4}-\d{2}-\d{2})/.exec(d.path) || [])[1] || '').slice(0, 10),
      why: d.kind === 'decision' ? part(d.body, 'Why') || part(d.body, 'Decision') : undefined,
      ...(whole ? { ...opened(d, links), text: plainText(d).slice(0, 20000) } : {}),
    })),
    entries: docs.filter((d) => d.kind === 'journal').flatMap(journalEntries).reverse() // newest first, also within one minute
      .sort((a, b) => (b.day + b.time.padStart(5, '0')).localeCompare(a.day + a.time.padStart(5, '0'))),
    problems: problems ? problemsOf(vault, docs) : null, // null: not looked for yet, the page asks
  };
}

const problemsOf = (vault, docs) => lintVault(vault, docs).issues.filter((i) => i.level !== 'info').map((i) => ({ level: i.level, file: i.file, line: i.line || null, message: i.message }));

/** The first search needs every note without its marks. Made while nothing else waits, a few at a time. */
function prepare(docs, at = 0) {
  for (const d of docs.slice(at, at + 100)) plainText(d);
  if (at + 100 < docs.length) setImmediate(() => { try { prepare(docs, at + 100); } catch { /* the search does it itself */ } });
}

/** Which project a list belongs to, so that a window with an old list never gets a note of another one. */
const projectId = (vault) => crypto.createHash('sha1').update(vault.root).digest('hex').slice(0, 12);

/**
 * One note of the list, read from its file now, or null. The path from the browser never names a file,
 * it only picks a note of the list. And the file must still be where the list found it, not behind a
 * link that has taken its place since.
 */
function openNote(vault, listed, rel) {
  const abs = listed.files.get(rel);
  if (!abs) return null;
  try {
    if (fs.realpathSync(abs) !== path.join(fs.realpathSync(vault.root), rel)) return null;
    listed.links ||= linksOf(vault, listed.docs);
    return opened(loadDoc(vault, abs), listed.links);
  } catch { return null; } // gone or unreadable
}

function part(body, name) {
  const m = new RegExp('^##\\s+' + name + '\\s*\\r?\\n+([\\s\\S]*?)(?=\\r?\\n##\\s|$(?![\\s\\S]))', 'm').exec(body);
  return m ? stripMarkdown(m[1]).slice(0, 400) : '';
}

function page(boot, nonce) {
  // "<" is written as an escape, so nothing in a document can end the script tag.
  const json = JSON.stringify(boot).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  const policy = "default-src 'none'; style-src 'nonce-" + nonce + "'; script-src 'nonce-" + nonce + "'; connect-src " + (boot.live ? "'self'" : "'none'") + "; base-uri 'none'; form-action 'none'";
  const fill = { POLICY: policy, NONCE: nonce, STYLE: pageFile('style.css'), SCRIPT: pageFile('app.js'), BOOT: json };
  return pageFile('page.html').replace(/%%(POLICY|NONCE|STYLE|SCRIPT|BOOT)%%/g, (_, k) => fill[k]);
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
        try { const s = fs.statSync(full); hash.update(full + '|' + s.mtimeMs + '|' + s.ctimeMs + '|' + s.size + '\n'); } catch { /* gone since the listing */ }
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

/** What the app shows when no vault is open, and what its "Agents" page needs. */
const homeData = (where) => {
  let start = null;
  try { start = starter(); } catch { /* it still runs from the download: connecting says what to do */ }
  return { recent: recent(where), suggested: suggested(where), start };
};

// Only the app has these: they open and make vaults and change the settings of agents.
const APP = {
  '/api/open': (b, where) => ({ vault: openFolder(b.folder) }),
  '/api/new': (b, where) => ({ vault: newFolder(b.folder, b.name) }),
  '/api/example': (b, where) => ({ vault: exampleFolder(where) }),
  '/api/close': () => ({ vault: null }),
  '/api/forget': (b, where) => { forget(b.folder, where); return {}; },
  '/api/connect': (b, where, vault) => ({ saved: connectAgent(b.agent, vault.root, where) }),
  '/api/disconnect': (b, where) => ({ saved: disconnectAgent(b.agent, where) }),
};

/**
 * Serve the vault on this computer only. Each start gets its own random key: the address
 * carries it, and every request without it is refused, also from other pages in the browser.
 */
export function createViewer(vault, version, { app = false, inWindow = false, where = {} } = {}) {
  const key = crypto.randomBytes(18).toString('base64url');
  const same = (given) => {
    const a = Buffer.from(String(given || ''));
    const b = Buffer.from(key);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  };
  if (vault) readAhead(vault); // already while the window or the browser is still on its way
  // The notes of the last list and where they are, so that opening one note reads only that one.
  // On opening, "quick" leaves the problems for later: looking for them takes longer than the list.
  let listed = null;
  const list = (quick) => {
    const docs = listDocs(vault);
    listed = { root: vault.root, docs, files: new Map(docs.map((d) => [d.path, d.abs])), links: null };
    return { ...viewData(vault, docs, { whole: false, problems: !quick }), project: projectId(vault) };
  };
  // Everything the page needs to draw itself, with or without an open vault.
  const gone = () => Boolean(vault) && !fs.existsSync(vault.root);
  const all = (quick) => {
    const lost = app && gone() ? vault.root : undefined;
    if (lost) vault = null;
    return { lost, ...now(quick) };
  };
  const now = (quick) => ({
    mark: vault ? signature(vault) : '', data: vault ? list(quick) : null,
    ...(app ? { home: homeData(where), agents: agentStates(where), root: vault ? vault.root : null } : {}),
  });
  const server = http.createServer(async (req, res) => {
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
        if (vault) await readAhead(vault);
        return send(200, 'text/html', page({ live: true, app, inWindow, version, key, ...all(true) }, newNonce()));
      }
      if (!same(req.headers['x-agentlore-key'])) return json(403, { error: 'wrong key' });
      if (req.method === 'GET' && url.pathname === '/api/mark') return json(200, { mark: gone() ? 'gone' : vault ? signature(vault) : '' });
      if (req.method === 'GET' && url.pathname === '/api/data') return json(200, all());
      // What the list leaves out: the text of one note, and on opening the problems.
      if (req.method === 'GET' && (url.pathname === '/api/doc' || url.pathname === '/api/problems')) {
        // A browser names the page that asks when it is another one.
        if (req.headers.origin && req.headers.origin !== 'http://' + req.headers.host) return json(403, { error: 'wrong origin' });
        if (!vault || url.searchParams.get('project') !== projectId(vault)) return json(409, { error: 'another project is open now' });
        if (listed?.root !== vault.root) list(true);
        if (url.pathname === '/api/problems') {
          const of = listed, at = vault;
          json(200, { problems: problemsOf(at, of.docs) });
          // And while nothing else waits, what the first opened note and the first search need.
          // It only saves time later, so a fault here must not stop the program.
          return setImmediate(() => { try { of.links ||= linksOf(at, of.docs); prepare(of.docs); } catch { /* asked for again when it is needed */ } });
        }
        const note = openNote(vault, listed, url.searchParams.get('path'));
        return note ? json(200, note) : json(404, { error: 'not found' });
      }
      if (req.method === 'GET' && url.pathname === '/api/search') {
        if (!vault) return json(200, { hits: [] });
        return json(200, { hits: searchDocs(listDocs(vault), url.searchParams.get('q') || '', { limit: 40 }).map((h) => ({ path: h.doc.path, snippet: h.snippet })) });
      }
      const write = req.method === 'POST' && Object.hasOwn(WRITES, url.pathname) && WRITES[url.pathname];
      const act = app && req.method === 'POST' && Object.hasOwn(APP, url.pathname) && APP[url.pathname];
      if (!write && !act) return json(404, { error: 'not found' });
      if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) return json(415, { error: 'send JSON' });
      const chunks = [];
      let size = 0;
      req.on('data', (c) => {
        size += c.length;
        if (size > 1024 * 1024) { if (!res.headersSent) json(413, { error: 'too long, the limit is 1 MB' }); req.destroy(); return; }
        chunks.push(c);
      });
      req.on('end', async () => {
        if (res.headersSent) return;
        try {
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          if (!body || typeof body !== 'object' || Array.isArray(body)) throw new CliError('send an object', 2);
          if (!vault && (write || url.pathname === '/api/connect')) throw new CliError('Open a project first.', 2);
          const at = vault;
          if (at) await readingDone(at);
          if (vault !== at) throw new CliError('This project is not open any more.', 1);
          if (write) return json(200, { saved: write(vault, body), ...all() });
          const done = act(body, where, vault);
          const opening = 'vault' in done;
          if (opening) { vault = done.vault; if (vault) { remember(vault, where); await readAhead(vault); } }
          json(200, { saved: done.saved, ...all(opening) });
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

export async function openViewer(vault, version, { port = 0, browser = true, ...rest } = {}) {
  const wanted = Number(port);
  if (!Number.isInteger(wanted) || wanted < 0 || wanted > 65535) throw new CliError('--port needs a number from 0 to 65535', 2);
  const { server, key } = createViewer(vault, version, rest);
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
