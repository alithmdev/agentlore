import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { BIN, freshVault, run, tmpDir } from '../support/helpers.mjs';
import { agentStates, agents, connectAgent, COPY_END, disconnectAgent } from '../src/connect.mjs';
import { exampleFolder, forget, newFolder, openFolder, recent, remember, rest, wake } from '../src/home.mjs';
import { createViewer } from '../src/viewer.mjs';

// A made-up home folder, so no test ever sees or changes the real settings on this computer.
function madeUp(platform = 'linux') {
  const home = tmpDir();
  return { home, platform, env: { APPDATA: path.join(home, 'AppData', 'Roaming') } };
}
const start = { command: path.join(path.sep, 'Some place', 'agentlore'), args: [] };
const at = (where, id) => agents(where).find((a) => a.id === id).file;
const put = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const get = (file) => fs.readFileSync(file, 'utf8');
const wanted = (root) => ['mcp', '--fallback', root];

test('connect: a JSON file keeps everything else, and goes back to what it was', () => {
  for (const id of ['claude', 'claude-app', 'cursor']) {
    const where = madeUp();
    const old = '{\n    "theme": "dark",\n    "mcpServers": {\n        "other": {\n            "command": "x"\n        }\n    },\n    "n": 1.5\n}\n';
    put(at(where, id), old);
    assert.equal(agentStates(where).find((a) => a.id === id).connected, false);
    const res = connectAgent(id, '/v/Zoë "1"', { start, ...where });
    assert.equal(res.changed, true);
    const now = JSON.parse(get(at(where, id)));
    assert.equal(now.theme, 'dark');
    assert.deepEqual(now.mcpServers.other, { command: 'x' });
    assert.deepEqual(now.mcpServers.agentlore.args, wanted('/v/Zoë "1"'));
    assert.equal(now.mcpServers.agentlore.command, start.command);
    assert.match(get(at(where, id)), /^\{\n {4}"theme"/, 'keeps the way it is written');
    assert.equal(get(at(where, id) + COPY_END), old);
    const seen = agentStates(where).find((a) => a.id === id);
    assert.deepEqual([seen.connected, seen.vault, seen.missing], [true, '/v/Zoë "1"', true]);
    assert.equal(connectAgent(id, '/v/Zoë "1"', { start, ...where }).changed, false, 'twice changes nothing');
    connectAgent(id, '/v/two', { start, ...where });
    assert.equal(get(at(where, id) + COPY_END), old, 'the first copy stays');
    assert.equal(disconnectAgent(id, where).changed, true);
    assert.equal(get(at(where, id)), old);
    assert.equal(disconnectAgent(id, where).changed, false);
  }
});

test('connect: Codex settings keep their comments, order and line ends', () => {
  for (const eol of ['\n', '\r\n']) {
    const where = madeUp();
    const old = ['# mine', 'model = "x"', 'note = """', '[mcp_servers.agentlore]', 'not a header', '"""', '', '[mcp_servers.other]', 'command = "y"', '', '[tui]', 'a = [1, 2]', ''].join(eol);
    put(at(where, 'codex'), old);
    const root = 'C:\\Users\\Zoë\\my "project"';
    connectAgent('codex', root, { start: { command: 'C:\\Apps\\agentlore.exe', args: [] }, ...where });
    const text = get(at(where, 'codex'));
    assert.ok(text.startsWith(old), 'nothing before it changed');
    assert.ok(text.endsWith(['', '[mcp_servers.agentlore]', 'command = "C:\\\\Apps\\\\agentlore.exe"', 'args = ["mcp", "--fallback", "C:\\\\Users\\\\Zoë\\\\my \\"project\\""]', ''].join(eol)));
    assert.equal(agentStates(where).find((a) => a.id === 'codex').vault, root);
    connectAgent('codex', '/two', { start, ...where });
    assert.equal(get(at(where, 'codex')).split('[mcp_servers.agentlore]').length, 3, 'one in the text, one of ours');
    disconnectAgent('codex', where);
    assert.equal(get(at(where, 'codex')), old);
  }
});

test('connect: an older block of ours in the middle is replaced, with its own parts', () => {
  const where = madeUp();
  put(at(where, 'codex'), "[mcp_servers.agentlore]\ncommand = 'agentlore'\nargs = ['mcp', '--vault', '/old']\n[mcp_servers.agentlore.env]\nA = \"1\"\n\n[tui]\nx = 1\n");
  assert.equal(agentStates(where).find((a) => a.id === 'codex').vault, '/old');
  connectAgent('codex', '/new', { start, ...where });
  assert.equal(get(at(where, 'codex')), '[tui]\nx = 1\n\n[mcp_servers.agentlore]\ncommand = ' + JSON.stringify(start.command) + '\nargs = ["mcp", "--fallback", "/new"]\n');
});

test('connect: settings it cannot read are left alone', () => {
  for (const [id, text] of [['cursor', '{ // a comment\n "mcpServers": {} }'], ['claude', '[]'], ['claude', '{"mcpServers": []}'], ['claude-app', '{"mcpServers": "x"}'], ['codex', 'mcp_servers = { a = { command = "x" } }\n']]) {
    const where = madeUp();
    put(at(where, id), text);
    assert.throws(() => connectAgent(id, '/v', { start, ...where }), /left alone/, text);
    assert.equal(get(at(where, id)), text);
    assert.deepEqual(fs.readdirSync(path.dirname(at(where, id))), [path.basename(at(where, id))], 'no files left behind');
  }
  assert.throws(() => connectAgent('nobody', '/v', { start, ...madeUp() }), /unknown agent/);
});

test('connect: a missing or empty file is made', () => {
  const where = madeUp('darwin');
  assert.ok(agentStates(where).every((a) => !a.found && !a.connected && !a.problem));
  put(at(where, 'cursor'), '');
  for (const { id } of agents(where)) { connectAgent(id, '/v', { start, ...where }); assert.equal(agentStates(where).find((a) => a.id === id).vault, '/v', id); }
  if (process.platform !== 'win32') assert.equal(fs.statSync(at(where, 'claude')).mode & 0o777, 0o600);
  assert.match(at(where, 'claude-app'), /Library.Application Support.Claude/);
});

test('connect: a settings file that is a link stays a link', { skip: process.platform === 'win32' && 'links need rights on Windows' }, () => {
  const where = madeUp();
  const real = path.join(where.home, 'dotfiles', 'claude.json');
  put(real, '{}\n');
  fs.symlinkSync(real, at(where, 'claude'));
  connectAgent('claude', '/v', { start, ...where });
  assert.ok(fs.lstatSync(at(where, 'claude')).isSymbolicLink());
  assert.ok(JSON.parse(get(real)).mcpServers.agentlore);
});

test('home: projects are remembered, newest first, and can be taken off', () => {
  const where = madeUp();
  const a = newFolder(path.join(where.home, 'A'), 'First');
  const b = newFolder(path.join(where.home, 'B'), '');
  remember(a, where); remember(b, where); remember(a, where);
  assert.deepEqual(recent(where).map((r) => r.name), ['First', 'B']);
  fs.renameSync(b.root, b.root + 'moved');
  assert.deepEqual(recent(where).map((r) => r.here), [true, false]);
  forget(b.root, where);
  assert.equal(recent(where).length, 1);
  assert.equal(openFolder(a.root).config.name, 'First');
  assert.equal(newFolder(a.root, 'Other name').config.name, 'First', 'an existing one is opened, not replaced');
  for (const bad of ['', 'relative', where.home + '/nothing']) assert.throws(() => openFolder(bad), bad);
  assert.throws(() => newFolder(path.parse(where.home).root, 'x'), /inside this one/);
  fs.writeFileSync(path.join(where.home, 'file'), 'x');
  assert.throws(() => newFolder(path.join(where.home, 'file'), 'x'), /a file/);
});

test('home: connections taken out by an update come back once', () => {
  const where = madeUp();
  const vault = newFolder(path.join(where.home, 'A'), 'First');
  remember(vault, where);
  connectAgent('codex', vault.root, { start, ...where });
  connectAgent('cursor', path.join(where.home, 'gone'), { start, ...where });
  rest(agentStates(where), where);
  disconnectAgent('codex', where); disconnectAgent('cursor', where);
  const back = [];
  wake((id, root) => back.push([id, root]), where);
  wake((id) => back.push(id), where);
  assert.deepEqual(back, [['codex', vault.root]]);
  assert.equal(recent(where).length, 1);
});

test('home: the example is a real project, and nothing of yours is written over', () => {
  const where = madeUp();
  const vault = exampleFolder(where);
  assert.equal(JSON.parse(run(['status', '--json', '--vault', vault.root]).stdout).byKind.decision, 3);
  fs.appendFileSync(path.join(vault.root, 'RULES.md'), 'mine');
  assert.match(get(path.join(exampleFolder(where).root, 'RULES.md')), /mine$/);
  const other = madeUp();
  put(path.join(other.home, 'AgentLore example', 'mine.txt'), 'x');
  assert.throws(() => exampleFolder(other), /already used/);
});

async function serve(vault, opts) {
  const { server, key } = createViewer(vault, '1', opts);
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const base = 'http://127.0.0.1:' + server.address().port;
  const call = async (url, body, headers = {}) => {
    const r = await fetch(base + url, { method: body ? 'POST' : 'GET', headers: { 'x-agentlore-key': key, 'content-type': 'application/json', ...headers }, body: body && JSON.stringify(body) });
    return { code: r.status, ...(await r.json()) };
  };
  return { call, base, key, close: () => { server.close(); server.closeAllConnections(); } };
}

test('app: from nothing to a project with a connected agent', async () => {
  const where = madeUp();
  put(at(where, 'cursor'), '{}');
  const app = await serve(null, { app: true, where });
  try {
    const page = await (await fetch(app.base + '/?key=' + app.key)).text();
    assert.match(page, /"data":null/);
    assert.equal((await app.call('/api/mark')).mark, '');
    assert.deepEqual((await app.call('/api/search?q=x')).hits, []);
    assert.match((await app.call('/api/note', { title: 'x' })).error, /Open a project first/);
    assert.match((await app.call('/api/connect', { agent: 'cursor' })).error, /Open a project first/);
    const folder = path.join(where.home, 'Docs', 'Shop');
    const made = await app.call('/api/new', { name: 'Shop', folder });
    assert.deepEqual([made.code, made.data.name, made.root, made.home.recent.length], [200, 'Shop', folder, 1]);
    const plugged = await app.call('/api/connect', { agent: 'cursor' });
    assert.equal(plugged.agents.find((a) => a.id === 'cursor').vault, folder);
    assert.equal(plugged.saved.again, 'Restart Cursor to use it.');
    assert.equal((await app.call('/api/decide', { title: 'Take cards' })).data.docs.filter((d) => d.kind === 'decision').length, 1);
    const closed = await app.call('/api/close', {});
    assert.deepEqual([closed.data, closed.root, closed.home.recent[0].name], [null, null, 'Shop']);
    assert.equal((await app.call('/api/open', { folder })).data.name, 'Shop');
    assert.equal((await app.call('/api/open', { folder: where.home })).code, 400);
    fs.renameSync(folder, folder + ' moved');
    const late = await app.call('/api/note', { title: 'Too late' });
    assert.match(late.error, /not there any more/);
    assert.equal(fs.existsSync(folder), false, 'the old place stays empty');
    assert.equal((await app.call('/api/mark')).mark, 'gone');
    const after = await app.call('/api/data');
    assert.deepEqual([after.data, after.root, after.lost, after.home.recent[0].here], [null, null, folder, false]);
    assert.equal((await app.call('/api/open', { folder: folder + ' moved' })).data.docs.filter((d) => d.kind === 'decision').length, 1);
    assert.equal((await app.call('/api/new', { name: 'x', folder }, { 'x-agentlore-key': 'no' })).code, 403);
  } finally { app.close(); }
});

test('app: the plain screen of one vault can do none of that', async () => {
  const where = madeUp();
  const view = await serve(openFolder(freshVault()), { where });
  try {
    for (const url of ['/api/open', '/api/new', '/api/close', '/api/connect', '/api/disconnect', '/api/forget', '/api/example']) assert.equal((await view.call(url, { folder: where.home, agent: 'cursor' })).code, 404, url);
    assert.doesNotMatch(await (await fetch(view.base + '/?key=' + view.key)).text(), /"recent"/);
  } finally { view.close(); }
});

test('command line: connect, see, disconnect, and mcp takes the folder it works in first', () => {
  const home = tmpDir();
  const env = { HOME: home, USERPROFILE: home, APPDATA: path.join(home, 'r'), XDG_CONFIG_HOME: path.join(home, 'c'), CLAUDE_CONFIG_DIR: '', CODEX_HOME: '' };
  const one = freshVault();
  const two = freshVault();
  run(['note', 'Only in two', '--vault', two]);
  assert.match(run(['connect', '--vault', one], { env }).stdout, /not found on this computer/);
  assert.equal(run(['connect', 'codex', '--vault', one], { env }).code, 0);
  assert.match(run(['connect', '--vault', one], { env }).stdout, /codex +connected to /);
  const entry = /args = (\[.*\])/.exec(get(path.join(home, '.codex', 'config.toml')))[1];
  assert.equal(JSON.parse(entry)[0], BIN);
  const ask = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'lore_search', arguments: { query: 'Only' } } }) + '\n';
  assert.match(run(['mcp', '--fallback', one], { cwd: two, input: ask }).stdout, /Only in two/);
  assert.doesNotMatch(run(['mcp', '--fallback', one], { cwd: home, input: ask }).stdout, /Only in two/);
  assert.match(run(['disconnect', '--all'], { env }).stdout, /Codex no longer uses/);
  assert.match(run(['disconnect', '--all'], { env }).stdout, /No agent was connected/);
});

test('command line: the app ends when its window is gone', async () => {
  const home = tmpDir();
  const child = spawn(process.execPath, [BIN, 'app', '--window'], { env: { ...process.env, AGENTLORE_HOME: home }, stdio: ['pipe', 'pipe', 'inherit'] });
  const line = await new Promise((done) => child.stdout.once('data', (d) => done(String(d))));
  assert.match(line, /^http:\/\/127\.0\.0\.1:\d+\/\?key=[\w-]+\n$/);
  assert.match(await (await fetch(line.trim())).text(), /"inWindow":true/);
  const ended = new Promise((done) => child.once('exit', done));
  child.stdin.end();
  assert.equal(await ended, 0);
});
