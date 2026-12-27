import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { BIN, ROOT, freshVault, run } from '../support/helpers.mjs';
import { renderMarkdown } from '../src/markdown.mjs';
import { loadVault } from '../src/vault.mjs';
import { createViewer, exportPage, viewData } from '../src/viewer.mjs';

const SAMPLE = path.join(ROOT, 'examples', 'sample-vault');

test('markdown: what people write in notes comes out right', () => {
  const r = (md) => renderMarkdown(md, (t) => (t === 'Storage layout' ? 'notes/s.md' : null));
  assert.equal(r('# One\n\ntwo **three** *four* `five`'), '<h1>One</h1>\n<p>two <strong>three</strong> <em>four</em> <code>five</code></p>');
  assert.equal(r('- a\n- b\n  - c\n- [x] d'), '<ul><li>a</li><li>b<ul><li>c</li></ul></li><li class="task"><input type="checkbox" disabled checked> d</li></ul>');
  assert.equal(r('3. a\n4. b'), '<ol start="3"><li>a</li><li>b</li></ol>');
  assert.match(r('| a | b |\n|---|---|\n| 1 | 2 |'), /<th>a<\/th><th>b<\/th>.*<td>1<\/td><td>2<\/td>/s);
  assert.equal(r('```js\nif (a < b) {}\n```'), '<pre><code>if (a &lt; b) {}</code></pre>');
  assert.match(r('[[Storage layout|the layout]]'), /<a href="#\/doc\/notes%2Fs.md">the layout<\/a>/);
  assert.match(r('[[Nowhere]]'), /class="broken"/);
  assert.equal(r('snake_case_name and 2 * 3 * 4'), '<p>snake_case_name and 2 * 3 * 4</p>');
  assert.match(r('see https://example.com/a_b.'), /href="https:\/\/example.com\/a_b"/);
});

test('markdown: nothing in a document can run', () => {
  const bad = ['<script>alert(1)</script>', '<img src=x onerror=alert(1)>', '[x](javascript:alert(1))', '[x](JaVaScRiPt:alert(1))', '[x](data:text/html,<script>1</script>)',
    '![x](x" onerror="alert(1))', '[a](https://e.com/"onmouseover="alert(1))', '`<img src=x>`', '[[<img src=x onerror=alert(1)>]]', '| <script>1</script> |\n|---|\n| <img src=x> |', '\u00000\u0000 [[<b>]]', '# <iframe>'];
  for (const md of bad) {
    const html = renderMarkdown(md, () => null);
    assert.doesNotMatch(html, /<(script|img|iframe|b)\b/i, md);
    assert.doesNotMatch(html, /href="(?!https?:|mailto:|#\/doc\/)/i, md);
    assert.doesNotMatch(html.replace(/&quot;/g, ''), /<[^>]+\son\w+=/i, md);
  }
});

test('markdown: a very long or strange document does not hang', () => {
  const t = Date.now();
  for (const s of ['*'.repeat(20000), '['.repeat(20000), '`'.repeat(20001), '_a'.repeat(10000), '- '.repeat(5000), '|'.repeat(20000) + '\n|-|', '> '.repeat(400) + 'x']) renderMarkdown(s);
  assert.ok(Date.now() - t < 3000, 'took ' + (Date.now() - t) + ' ms');
});

test('view data: decisions, log entries and links the other way', () => {
  const d = viewData(loadVault(SAMPLE));
  assert.equal(d.docs.filter((x) => x.kind === 'decision' && x.status === 'accepted').length, 2);
  assert.equal(d.docs.filter((x) => x.status === 'proposed').length, 1);
  assert.deepEqual(d.entries.map((e) => e.source), ['contributor', 'maintainer']);
  assert.ok(d.entries[1].fields.some(([k, v]) => k === 'Next' && v === 'Add export command'));
  assert.ok(d.docs.some((x) => x.from.length));
});

test('a decision that replaces another one retires it, a proposal does not', () => {
  const dir = freshVault();
  const at = { cwd: dir };
  run(['decide', 'Use Redis', '--why', 'Fast'], at);
  run(['decide', 'Try Postgres', '--status', 'proposed', '--supersedes', 'Use Redis'], at);
  assert.match(fs.readFileSync(path.join(dir, 'decisions/0001-use-redis.md'), 'utf8'), /^status: accepted$/m);
  const r = run(['decide', 'Use SQLite', '--why', 'One file', '--supersedes', '0001-use-redis', '--json'], at);
  assert.equal(r.json.replaced, 'decisions/0001-use-redis.md');
  assert.match(fs.readFileSync(path.join(dir, 'decisions/0001-use-redis.md'), 'utf8'), /^status: superseded$/m);
  const pack = run(['context'], at).stdout;
  assert.match(pack, /### Use SQLite/);
  assert.doesNotMatch(pack, /### Use Redis/);
  assert.equal(run(['lint'], at).code, 0);
});

test('mark changes only the status line', () => {
  const dir = freshVault();
  const file = path.join(dir, 'decisions/0007-old.md');
  const text = '---\r\ntitle: Old one\r\nstatus: proposed\r\ntags: [a, b]\r\n---\r\n\r\n# 0007 Old one\r\n\r\nstatus: this line is text\r\n';
  fs.writeFileSync(file, text);
  assert.equal(run(['mark', '7', '--status', 'accepted'], { cwd: dir }).code, 0);
  assert.equal(fs.readFileSync(file, 'utf8'), text.replace('status: proposed', 'status: accepted'));
  assert.match(run(['mark', 'Old one', '--status', 'accepted'], { cwd: dir }).stdout, /already accepted/);
  assert.equal(run(['mark', '99', '--status', 'accepted'], { cwd: dir }).code, 1);
  assert.equal(run(['mark', '7', '--status', 'maybe'], { cwd: dir }).code, 2);
  fs.writeFileSync(path.join(dir, 'decisions/0008-bare.md'), '# Bare\n\ntext\n');
  run(['mark', '8', '--status', 'rejected'], { cwd: dir });
  assert.equal(fs.readFileSync(path.join(dir, 'decisions/0008-bare.md'), 'utf8'), '---\ntype: decision\nstatus: rejected\n---\n# Bare\n\ntext\n');
});

test('export is one file with no way out and no secrets', () => {
  const dir = freshVault();
  const at = { cwd: dir };
  const secret = 'sk-' + 'a1B2c3D4'.repeat(4);
  run(['note', 'Ends here </script><script>alert(1)</script>', '--body', 'x'], at);
  fs.writeFileSync(path.join(dir, 'notes/by-hand.md'), '# By hand\n\nThe key is ' + secret + '\n');
  const page = exportPage(loadVault(dir), 'x');
  assert.equal(page.redacted, 1);
  assert.ok(!page.html.includes(secret));
  assert.ok(!/%%[A-Z]+%%/.test(page.html));
  assert.equal(page.html.match(/<script/g).length, 1);
  assert.match(page.html, /connect-src 'none'/);
  const r = run(['export', '--out', 'out.html'], at);
  assert.equal(r.code, 0);
  assert.match(r.stdout, /redacted 1 possible secret/);
  assert.ok(fs.statSync(path.join(dir, 'out.html')).size > 10000);
});

test('text in a document cannot fill in the page itself', () => {
  const dir = freshVault();
  run(['note', 'Odd %%BOOT%% $& $1', '--body', '%%SCRIPT%%'], { cwd: dir });
  const html = exportPage(loadVault(dir), 'x').html;
  assert.ok(html.includes('Odd %%BOOT%% $& $1'));
});

async function serving(dir, fn) {
  const { server, key } = createViewer(loadVault(dir), 'test');
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  const ask = (url, { method = 'GET', headers = {}, body } = {}) => new Promise((done, fail) => {
    const req = http.request({ host: '127.0.0.1', port, path: url, method, headers: { host: '127.0.0.1:' + port, ...headers } }, (res) => {
      let text = '';
      res.on('data', (c) => { text += c; });
      res.on('end', () => { let json; try { json = JSON.parse(text); } catch { /* not JSON */ } done({ code: res.statusCode, text, json, headers: res.headers }); });
    });
    req.on('error', fail);
    req.end(body);
  });
  try { await fn(ask, key); } finally { server.close(); server.closeAllConnections(); }
}
const JSON_TYPE = { 'content-type': 'application/json' };

test('the screen answers only with its key and only to this computer', async () => {
  await serving(freshVault(), async (ask, key) => {
    const k = { 'x-agentlore-key': key };
    assert.equal((await ask('/')).code, 403);
    assert.equal((await ask('/?key=wrong')).code, 403);
    const ok = await ask('/?key=' + key);
    assert.equal(ok.code, 200);
    assert.equal(ok.headers['x-frame-options'], 'DENY');
    assert.equal((await ask('/api/data')).code, 403);
    assert.equal((await ask('/api/data', { headers: k })).code, 200);
    assert.equal((await ask('/api/data', { headers: { ...k, host: 'evil.example' } })).code, 403);
    const post = { method: 'POST', body: '{"title":"x"}' };
    assert.equal((await ask('/api/note', { ...post, headers: JSON_TYPE })).code, 403);
    assert.equal((await ask('/api/note', { ...post, headers: { ...k, 'content-type': 'text/plain' } })).code, 415);
    assert.equal((await ask('/api/constructor', { ...post, headers: { ...k, ...JSON_TYPE } })).code, 404);
    assert.equal((await ask('/api/note', { method: 'POST', body: 'no', headers: { ...k, ...JSON_TYPE } })).code, 400);
  });
});

test('the screen writes, marks and searches', async () => {
  const dir = freshVault();
  await serving(dir, async (ask, key) => {
    const headers = { 'x-agentlore-key': key, ...JSON_TYPE };
    const post = (url, body) => ask(url, { method: 'POST', headers, body: JSON.stringify(body) });
    const before = (await ask('/api/mark', { headers })).json.mark;
    const made = await post('/api/decide', { title: 'Ship on Friday', why: 'Quiet day', status: 'proposed' });
    assert.equal(made.code, 200);
    assert.notEqual(made.json.mark, before);
    const file = made.json.saved.path;
    assert.equal((await post('/api/mark', { path: file, status: 'accepted' })).json.data.docs.find((d) => d.path === file).status, 'accepted');
    assert.equal((await post('/api/mark', { path: '../../outside.md', status: 'accepted' })).code, 400);
    assert.equal((await post('/api/log', { done: 'Shipped', next: 'Rest' })).json.data.entries[0].fields[0][1], 'Shipped');
    assert.equal((await ask('/api/search?q=friday', { headers })).json.hits[0].path, file);
    assert.equal((await post('/api/note', {})).code, 400);
  });
});

test('open prints its address and stops when asked', { skip: process.platform === 'win32' && 'signals work differently on Windows' }, async () => {
  const child = spawn(process.execPath, [BIN, 'open', '--no-browser', '--vault', freshVault()], { stdio: ['ignore', 'pipe', 'inherit'] });
  const line = await new Promise((r) => child.stdout.once('data', (d) => r(String(d))));
  assert.match(line, /http:\/\/127\.0\.0\.1:\d+\/\?key=[\w-]{24}/);
  child.kill('SIGINT');
  assert.equal(await new Promise((r) => child.once('exit', r)), 0);
});
