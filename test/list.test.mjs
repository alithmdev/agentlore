// The list comes first, the full text of a note when it is opened. These tests ask the running app
// for single notes, the way the page does, and also the way somebody with bad plans would.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { freshVault, tmpDir } from '../support/helpers.mjs';
import { loadVault } from '../src/vault.mjs';
import { createViewer, exportPage, viewData } from '../src/viewer.mjs';

const put = (dir, rel, text) => {
  const file = path.join(dir, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
};

async function serving(dir, fn, opts) {
  const { server, key } = createViewer(dir && loadVault(dir), 'test', opts);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  const ask = (url, { method = 'GET', headers = {}, body } = {}) => new Promise((done, fail) => {
    const req = http.request({ host: '127.0.0.1', port, path: url, method, headers: { host: '127.0.0.1:' + port, 'x-agentlore-key': key, ...headers } }, (res) => {
      let text = '';
      res.on('data', (c) => { text += c; });
      res.on('end', () => { let json; try { json = JSON.parse(text); } catch { /* not JSON */ } done({ code: res.statusCode, text, json, headers: res.headers }); });
    });
    req.on('error', fail);
    req.end(body);
  });
  const post = (url, body) => ask(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const list = async () => (await ask('/api/data')).json.data;
  const note = (rel, project) => ask('/api/doc?path=' + encodeURIComponent(rel) + '&project=' + encodeURIComponent(project));
  try { await fn({ ask, post, list, note, key, port }); } finally { server.close(); server.closeAllConnections(); }
}

function sample() {
  const dir = freshVault();
  put(dir, 'notes/a.md', '---\ntitle: Alpha\nsource: me\ntags: [one]\n---\n# Alpha\n\nzebrafish **swims** to [[b]]\n');
  put(dir, 'notes/b.md', '# Beta\n\nquokka sleeps\n');
  put(dir, 'decisions/0001-wait.md', '---\nstatus: proposed\n---\n# Wait a week\n\n## Why\n\nNot sure yet.\n\n## More\n\nnarwhal\n');
  return dir;
}

test('list: the page and its data carry no note texts', async () => {
  const dir = sample();
  await serving(dir, async ({ ask, list, key }) => {
    const page = (await ask('/?key=' + key)).text;
    const data = (await ask('/api/data')).text;
    for (const word of ['zebrafish', 'quokka', 'narwhal']) assert.ok(!page.includes(word) && !data.includes(word), word);
    const d = (await list()).docs.find((x) => x.path === 'notes/a.md');
    assert.deepEqual(d, { path: 'notes/a.md', title: 'Alpha', kind: 'note', tags: ['one'], date: '' });
    assert.equal((await list()).docs.find((x) => x.kind === 'decision').why, 'Not sure yet.');
    assert.match((await list()).project, /^[0-9a-f]{12}$/);
  });
});

test('list: a note that is opened comes with what it shows today', async () => {
  const dir = sample();
  const whole = viewData(loadVault(dir)).docs;
  await serving(dir, async ({ list, note }) => {
    const { project } = await list();
    for (const d of whole) {
      const got = await note(d.path, project);
      assert.equal(got.code, 200, d.path);
      assert.deepEqual(got.json, JSON.parse(JSON.stringify({ source: d.source, html: d.html, from: d.from })), d.path);
    }
    assert.match((await note('notes/a.md', project)).json.html, /<strong>swims<\/strong> to <a href="#\/doc\/notes%2Fb.md">/);
    assert.deepEqual((await note('notes/b.md', project)).json.from, ['notes/a.md']);
  });
});

test('list: the text of a note is asked for with the same key and only from this computer', async () => {
  const dir = sample();
  await serving(dir, async ({ ask, list, port }) => {
    const url = '/api/doc?path=notes%2Fa.md&project=' + (await list()).project;
    assert.equal((await ask(url)).code, 200);
    for (const headers of [{ 'x-agentlore-key': '' }, { 'x-agentlore-key': 'wrong' }, { host: 'evil.example' }, { host: '127.0.0.1.evil.example:' + port },
      { origin: 'http://evil.example' }, { origin: 'null' }, { origin: 'http://127.0.0.1:1' }]) {
      const got = await ask(url, { headers });
      assert.equal(got.code, 403, JSON.stringify(headers));
      assert.ok(!got.text.includes('zebrafish'));
    }
    assert.equal((await ask(url, { headers: { origin: 'http://127.0.0.1:' + port } })).code, 200);
    // Another page in the browser has to ask first whether it may send the key, and is told nothing.
    const before = await ask(url, { method: 'OPTIONS', headers: { origin: 'http://evil.example', 'x-agentlore-key': '' } });
    assert.equal(before.code, 403);
    assert.equal(before.headers['access-control-allow-origin'], undefined);
    const got = await ask(url);
    assert.equal(got.headers['access-control-allow-origin'], undefined);
    assert.equal(got.headers['cross-origin-resource-policy'], 'same-origin');
    assert.equal(got.headers['cache-control'], 'no-store');
  });
});

test('list: a path from the browser only picks a note of the list', async () => {
  const dir = sample();
  const outside = tmpDir();
  const secret = put(outside, 'secret.md', 'pangolin\n');
  put(dir, '.trash/old.md', 'pangolin\n');
  put(dir, 'notes/not-a-note.txt', 'pangolin\n');
  const up = path.relative(dir, secret).split(path.sep).join('/');
  await serving(dir, async ({ ask, list, note }) => {
    const { project } = await list();
    for (const rel of [up, 'notes/../../' + up, secret, '../notes/a.md', 'notes/../notes/a.md', './notes/a.md', '/notes/a.md', 'notes\\a.md', 'NOTES/A.MD', 'notes/a',
      '.trash/old.md', '.agentlore/config.json', 'notes/not-a-note.txt', '__proto__', 'constructor', '']) {
      const got = await note(rel, project);
      assert.equal(got.code, 404, rel);
      assert.ok(!got.text.includes('pangolin'), rel);
    }
    assert.equal((await ask('/api/doc?project=' + project)).code, 404);
    assert.equal((await ask('/api/doc?project=' + project + '&path=..%2F..%2Fsecret.md')).code, 404);
  });
});

test('list: a link that takes the place of a folder or a note is not followed', async () => {
  const dir = sample();
  const outside = tmpDir();
  put(outside, 'c.md', 'pangolin\n');
  put(dir, 'notes/sub/c.md', 'mine\n');
  await serving(dir, async ({ list, note }) => {
    const { project } = await list();
    assert.equal((await note('notes/sub/c.md', project)).code, 200);
    fs.rmSync(path.join(dir, 'notes/sub'), { recursive: true });
    fs.symlinkSync(outside, path.join(dir, 'notes/sub'), 'junction'); // needs no rights on Windows
    const got = await note('notes/sub/c.md', project);
    assert.equal(got.code, 404);
    assert.ok(!got.text.includes('pangolin'));
  });
});

test('list: a vault that is reached through a link still opens its notes', async () => {
  const link = path.join(tmpDir(), 'link');
  fs.symlinkSync(sample(), link, 'junction');
  await serving(link, async ({ list, note }) => {
    assert.equal((await note('notes/a.md', (await list()).project)).code, 200);
  });
});

test('list: changed, moved and deleted notes show as they are now', async () => {
  const dir = sample();
  await serving(dir, async ({ list, note }) => {
    const { project } = await list();
    fs.appendFileSync(path.join(dir, 'notes/a.md'), '\nwombat\n');
    assert.match((await note('notes/a.md', project)).json.html, /wombat/);
    fs.renameSync(path.join(dir, 'notes/a.md'), path.join(dir, 'notes/moved.md'));
    assert.equal((await note('notes/a.md', project)).code, 404);
    assert.equal((await note('notes/moved.md', project)).code, 404, 'not in the list yet');
    await list();
    assert.match((await note('notes/moved.md', project)).json.html, /wombat/);
    fs.rmSync(path.join(dir, 'notes/moved.md'));
    assert.equal((await note('notes/moved.md', project)).code, 404);
  });
});

test('list: a proposal that waits for a yes can be read with the key, and only with it', async () => {
  const dir = sample();
  await serving(dir, async ({ ask, post, list, note }) => {
    const { project, docs } = await list();
    assert.equal(docs.find((d) => d.path === 'decisions/0001-wait.md').status, 'proposed');
    assert.match((await note('decisions/0001-wait.md', project)).json.html, /narwhal/);
    assert.equal((await ask('/api/doc?path=decisions%2F0001-wait.md&project=' + project, { headers: { 'x-agentlore-key': 'no' } })).code, 403);
    const marked = await post('/api/mark', { path: 'decisions/0001-wait.md', status: 'rejected' });
    assert.equal(marked.code, 200, marked.text);
    assert.equal(marked.json.data.docs.find((d) => d.kind === 'decision').status, 'rejected');
  });
});

test('list: a note of another project is never handed out', async () => {
  const one = sample();
  const two = freshVault();
  put(two, 'notes/a.md', 'axolotl\n');
  put(two, 'notes/only-two.md', 'axolotl\n');
  const home = tmpDir();
  await serving(one, async ({ post, list, note }) => {
    const first = (await list()).project;
    assert.equal((await note('notes/only-two.md', first)).code, 404);
    assert.equal((await note('notes/a.md', 'ffffffffffff')).code, 409);
    await post('/api/open', { folder: two }); // as a second window does
    const late = await note('notes/a.md', first);
    assert.equal(late.code, 409, 'the first window still has the old list');
    assert.ok(!late.text.includes('axolotl'));
    const second = (await list()).project;
    assert.notEqual(second, first);
    assert.match((await note('notes/a.md', second)).json.html, /axolotl/);
    assert.equal((await note('notes/b.md', second)).code, 404);
    await post('/api/close', {});
    assert.equal((await note('notes/a.md', second)).code, 409);
  }, { app: true, where: { home, platform: 'linux', env: {} } });
});

test('list: a saved copy still has every text in it', () => {
  const page = exportPage(loadVault(sample()), 'x').html;
  for (const word of ['zebrafish', 'quokka', 'narwhal', '"html"', '"from"']) assert.ok(page.includes(word), word);
});

test('list: a save waits until the app itself has finished reading the notes', async () => {
  const dir = sample();
  const file = path.join(dir, 'decisions', '0001-wait.md');
  const { readFile, renameSync } = fs;
  const open = new Set();
  // A slow disk: every note stays open for a while. Windows doesn't let an open file be replaced.
  fs.readFile = (abs, how, done) => { open.add(abs); setTimeout(() => readFile(abs, how, (...got) => { open.delete(abs); done(...got); }), 400); };
  fs.renameSync = (from, to) => { if (open.has(to)) throw Object.assign(new Error('EPERM'), { code: 'EPERM' }); return renameSync(from, to); };
  try {
    await serving(dir, async ({ post, list }) => {
      await list(); // the list is there before the reading ahead is over
      assert.ok(open.has(file), 'the note is still being read');
      const marked = await post('/api/mark', { path: 'decisions/0001-wait.md', status: 'rejected' });
      assert.equal(marked.code, 200, marked.text);
      assert.match(fs.readFileSync(file, 'utf8'), /status: rejected/);
      assert.deepEqual(fs.readdirSync(path.dirname(file)).filter((f) => f.endsWith('.tmp')), []);
    });
  } finally { Object.assign(fs, { readFile, renameSync }); }
});
