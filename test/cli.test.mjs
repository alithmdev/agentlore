
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { BIN, ROOT, freshVault, run, tmpDir } from '../support/helpers.mjs';

const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;

test('init creates a vault and refuses to overwrite it', () => {
  const dir = freshVault();
  for (const f of ['.agentlore/config.json', 'RULES.md', 'INDEX.md', 'AGENTS.md', 'notes', 'decisions', 'journal']) {
    assert.ok(fs.existsSync(path.join(dir, f)), f + ' should exist');
  }
  const again = run(['init', dir]);
  assert.equal(again.code, 1);
  assert.match(again.stderr, /already exists/);
});

test('help and version work, unknown commands exit 2', () => {
  const help = run(['--help']);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /Usage: agentlore <command>/);
  assert.ok(help.stdout.startsWith('agentlore ' + VERSION + ' '));
  assert.equal(run(['-v']).stdout.trim(), VERSION);
  const bad = run(['frobnicate']);
  assert.equal(bad.code, 2);
  assert.match(bad.stderr, /unknown command/);
  const missing = run(['search']);
  assert.equal(missing.code, 2);
});

test('commands outside a vault fail with exit code 2 and a helpful message', () => {
  const dir = tmpDir();
  const r = run(['status'], { cwd: dir });
  assert.equal(r.code, 2);
  assert.match(r.stderr, /no vault found/);
  const j = run(['status', '--json'], { cwd: dir });
  assert.equal(j.code, 2);
  assert.match(j.json.error, /no vault found/);
});

test('note, decide and log write structured Markdown', () => {
  const dir = freshVault();
  const n = run(['note', 'Database choice', '--body', 'Postgres for joins.', '--tags', 'db,architecture', '--source', 'tester'], { cwd: dir });
  assert.equal(n.code, 0);
  const notePath = n.stdout.trim().replace('Saved note ', '');
  assert.match(notePath, /^notes\/\d{4}-\d{2}-\d{2}-database-choice\.md$/);
  const noteText = fs.readFileSync(path.join(dir, notePath), 'utf8');
  assert.match(noteText, /^---\ntitle: Database choice\ntype: note\ntags: \[db, architecture\]\nsource: tester\n/);
  assert.match(noteText, /# Database choice\n\nPostgres for joins\./);

  const dup = run(['note', 'Database choice', '--body', 'second'], { cwd: dir });
  assert.match(dup.stdout, /database-choice-2\.md/);

  const d1 = run(['decide', 'Use Postgres', '--why', 'Needs joins', '--tags', 'db'], { cwd: dir });
  assert.equal(d1.stdout.trim(), 'Saved decision decisions/0001-use-postgres.md (accepted)');
  const d2 = run(['decide', 'Drop Redis', '--status', 'proposed'], { cwd: dir, });
  assert.match(d2.stdout, /decisions\/0002-drop-redis\.md \(proposed\)/);
  assert.equal(run(['decide', 'Bad', '--status', 'maybe'], { cwd: dir }).code, 2);
  assert.equal(run(['decide'], { cwd: dir }).code, 2);

  const l = run(['log', '--source', 'tester', '--done', 'Wrote tests', '--next', 'Run CI', '--json'], { cwd: dir });
  assert.equal(l.code, 0);
  assert.match(l.json.path, /^journal\/\d{4}-\d{2}-\d{2}\.md$/);
  const journal = fs.readFileSync(path.join(dir, l.json.path), 'utf8');
  assert.match(journal, /type: journal/);
  assert.match(journal, /- \*\*Done:\*\* Wrote tests\n- \*\*Next:\*\* Run CI/);
  run(['log', '--done', 'Second entry'], { cwd: dir });
  const journal2 = fs.readFileSync(path.join(dir, l.json.path), 'utf8');
  assert.equal((journal2.match(/^## /gm) || []).length, 2);
  assert.equal(run(['log'], { cwd: dir }).code, 2);
});

test('note reads the body from stdin', () => {
  const dir = freshVault();
  const r = run(['note', 'From stdin'], { cwd: dir, input: 'Body from a pipe.\n' });
  assert.equal(r.code, 0);
  const p = r.stdout.trim().replace('Saved note ', '');
  assert.match(fs.readFileSync(path.join(dir, p), 'utf8'), /Body from a pipe\./);
});

test('secrets are redacted before they are written', () => {
  const dir = freshVault();
  const fake = 'sk-' + 'Z'.repeat(30);
  const r = run(['note', 'Leaky', '--body', 'key ' + fake, '--json'], { cwd: dir });
  assert.equal(r.json.redacted, 1);
  const text = fs.readFileSync(path.join(dir, r.json.path), 'utf8');
  assert.ok(!text.includes(fake));
  assert.match(text, /\[REDACTED\]/);
  const lint = run(['lint', '--json'], { cwd: dir });
  assert.equal(lint.json.counts.error, 0);
});

/** Every file in the vault, as one string. */
function vaultText(dir) {
  return fs.readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => fs.readFileSync(path.join(e.parentPath || e.path, e.name), 'utf8'))
    .join('\n');
}

// One case per place a value can be saved from. Tags are
// lowercased before they are stored, so the checks ignore case.
const FAKE_KEY = 'AKIA' + 'Q'.repeat(16);
const SAVED_FIELDS = [
  ['note title', ['note', 'Key ' + FAKE_KEY, '--body', 'x']],
  ['note body', ['note', 'T', '--body', FAKE_KEY]],
  ['note source', ['note', 'T', '--body', 'x', '--source', FAKE_KEY]],
  ['note tags', ['note', 'T', '--body', 'x', '--tags', 'ok,' + FAKE_KEY]],
  ['note project', ['note', 'T', '--body', 'x', '--project', FAKE_KEY]],
  ['decision title', ['decide', 'Key ' + FAKE_KEY]],
  ['decision text', ['decide', 'T', '--decision', FAKE_KEY]],
  ['decision why', ['decide', 'T', '--why', FAKE_KEY]],
  ['decision alternatives', ['decide', 'T', '--alternatives', FAKE_KEY]],
  ['decision source', ['decide', 'T', '--source', FAKE_KEY]],
  ['decision tags', ['decide', 'T', '--tags', FAKE_KEY]],
  ['decision supersedes', ['decide', 'T', '--supersedes', FAKE_KEY]],
  ['log done', ['log', '--done', FAKE_KEY]],
  ['log why', ['log', '--done', 'x', '--why', FAKE_KEY]],
  ['log evidence', ['log', '--done', 'x', '--evidence', FAKE_KEY]],
  ['log next', ['log', '--done', 'x', '--next', FAKE_KEY]],
  ['log project', ['log', '--done', 'x', '--project', FAKE_KEY]],
  ['log source', ['log', '--done', 'x', '--source', FAKE_KEY]],
];

for (const [name, args] of SAVED_FIELDS) {
  test('secrets are redacted in the ' + name, () => {
    const dir = freshVault();
    const r = run([...args, '--json'], { cwd: dir });
    assert.equal(r.code, 0, r.stderr);
    assert.ok(r.json.redacted >= 1, 'reports the redaction');
    assert.ok(!r.stdout.toLowerCase().includes(FAKE_KEY.toLowerCase()), 'not echoed back');
    const text = vaultText(dir);
    assert.ok(!text.toLowerCase().includes(FAKE_KEY.toLowerCase()), 'not saved');
    assert.match(text, /\[redacted\]/i);
  });
}

test('secrets are redacted in the vault name', () => {
  const dir = tmpDir();
  const r = run(['init', dir, '--name', FAKE_KEY]);
  assert.equal(r.code, 0, r.stderr);
  assert.ok(!r.stdout.includes(FAKE_KEY));
  assert.ok(!vaultText(dir).includes(FAKE_KEY));
});

test('ordinary source, tags, project and supersedes values are kept', () => {
  const dir = freshVault();
  run(['note', 'Plain', '--body', 'x', '--source', 'codex', '--tags', 'DB,#ops,db', '--project', 'demo'], { cwd: dir });
  run(['decide', 'Second', '--source', 'codex', '--tags', 'db', '--supersedes', '0001-first'], { cwd: dir });
  const text = vaultText(dir);
  assert.match(text, /source: codex\nproject: demo/);
  assert.match(text, /tags: \[db, ops\]/);
  assert.match(text, /Supersedes: \[\[0001-first\]\]/);
  assert.doesNotMatch(text, /\[REDACTED\]/);
});

test('search supports ranking, filters, JSON output and exit code 1 on no results', () => {
  const dir = freshVault();
  run(['note', 'Database migrations', '--body', 'How we run schema changes', '--tags', 'db'], { cwd: dir });
  run(['note', 'Deploy checklist', '--body', 'Run database migrations first', '--tags', 'ops'], { cwd: dir });
  run(['decide', 'Use SQLite for the cache', '--why', 'No server needed', '--tags', 'db'], { cwd: dir });

  const s = run(['search', 'database migrations', '--json'], { cwd: dir });
  assert.equal(s.code, 0);
  assert.equal(s.json.results[0].title, 'Database migrations');
  assert.equal(s.json.count, 2);

  const f = run(['search', 'tag:db', '--type', 'decision', '--json'], { cwd: dir });
  assert.deepEqual(f.json.results.map((x) => x.title), ['Use SQLite for the cache']);

  const t = run(['search', 'migrations', '--tag', 'ops', '--json'], { cwd: dir });
  assert.deepEqual(t.json.results.map((x) => x.title), ['Deploy checklist']);

  const none = run(['search', 'qqqqzzzz'], { cwd: dir });
  assert.equal(none.code, 1);
  assert.match(none.stdout, /No results/);
});

test('list and show work by path, file name and title, with backlinks', () => {
  const dir = freshVault();
  run(['decide', 'Use Postgres', '--why', 'joins'], { cwd: dir });
  run(['note', 'Storage', '--body', 'See [[0001-use-postgres]] and [rules](../RULES.md).'], { cwd: dir });

  const list = run(['list', '--type', 'note', '--json'], { cwd: dir });
  assert.equal(list.json.count, 1);
  assert.equal(list.json.documents[0].title, 'Storage');

  const byTitle = run(['show', 'Use Postgres', '--json'], { cwd: dir });
  assert.equal(byTitle.code, 0);
  assert.equal(byTitle.json.path, 'decisions/0001-use-postgres.md');
  assert.equal(byTitle.json.backlinks.length, 1);
  assert.match(byTitle.json.backlinks[0].from, /^notes\//);

  const byStem = run(['show', '0001-use-postgres'], { cwd: dir });
  assert.match(byStem.stdout, /Backlinks: notes\//);

  const missing = run(['show', 'nope'], { cwd: dir });
  assert.equal(missing.code, 1);
});

test('vault is found from a subfolder and via --vault / AGENTLORE_VAULT', () => {
  const dir = freshVault();
  run(['note', 'Nested', '--body', 'x'], { cwd: dir });
  const sub = path.join(dir, 'notes');
  assert.equal(run(['list', '--type', 'note', '--json'], { cwd: sub }).json.count, 1);
  const outside = tmpDir();
  assert.equal(run(['status', '--vault', dir, '--json'], { cwd: outside }).json.documents, 4);
  assert.equal(run(['status', '--json'], { cwd: outside, env: { AGENTLORE_VAULT: dir } }).json.name, 'test-vault');
});

test('links and lint report broken links with exit code 1', () => {
  const dir = freshVault();
  const ok = run(['links'], { cwd: dir });
  assert.equal(ok.code, 0);
  assert.match(ok.stdout, /resolve/);
  fs.writeFileSync(path.join(dir, 'notes', 'broken.md'), '---\ntitle: Broken\ntype: note\n---\n# Broken\n\nSee [[does-not-exist]] and [gone](missing.md).\n');
  const bad = run(['links', '--json'], { cwd: dir });
  assert.equal(bad.code, 1);
  assert.deepEqual(bad.json.broken.map((b) => b.target).sort(), ['does-not-exist', 'missing.md']);
  const lint = run(['lint', '--json'], { cwd: dir });
  assert.equal(lint.code, 1);
  assert.equal(lint.json.counts.error, 2);

  fs.writeFileSync(path.join(dir, 'notes', 'nofm.md'), '# No frontmatter\n');
  const strict = run(['lint', '--strict', '--json'], { cwd: dir });
  assert.ok(strict.json.counts.warn >= 1);
  assert.equal(strict.code, 1);
});

test('lint flags possible secrets already stored in the vault', () => {
  const dir = freshVault();
  fs.writeFileSync(path.join(dir, 'notes', 'leak.md'), '---\ntitle: Leak\n---\naws ' + 'AKIA' + 'Q'.repeat(16) + '\n');
  const lint = run(['lint', '--json'], { cwd: dir });
  assert.equal(lint.code, 1);
  assert.ok(lint.json.issues.some((i) => i.rule === 'secret'));
});

test('context builds a pack, respects the budget, focuses on a query, and writes --out', () => {
  const dir = freshVault();
  run(['decide', 'Use Postgres', '--why', 'joins'], { cwd: dir });
  run(['decide', 'Old cache plan', '--status', 'superseded'], { cwd: dir });
  run(['note', 'Auth flow', '--body', 'Tokens are rotated daily.'], { cwd: dir });
  run(['log', '--source', 'tester', '--done', 'Scaffolded'], { cwd: dir });

  const c = run(['context'], { cwd: dir });
  assert.equal(c.code, 0);
  assert.match(c.stdout, /^# Context pack: test-vault/);
  assert.match(c.stdout, /## Rules/);
  assert.match(c.stdout, /### Use Postgres/);
  assert.doesNotMatch(c.stdout, /Old cache plan/);
  assert.match(c.stdout, /## Recent journal/);
  assert.match(c.stdout, /### Auth flow/);

  const focused = run(['context', '--query', 'auth', '--json'], { cwd: dir });
  assert.match(focused.json.markdown, /### Auth flow/);
  assert.doesNotMatch(focused.json.markdown, /### Use Postgres/);

  const small = run(['context', '--budget', '60', '--json'], { cwd: dir });
  assert.ok(small.json.skipped.length > 0, 'small budget should skip documents');
  assert.match(small.json.markdown, /Left out to stay within the budget/);

  const outFile = path.join(dir, 'pack.md');
  const o = run(['context', '--out', outFile], { cwd: dir });
  assert.equal(o.code, 0);
  assert.match(fs.readFileSync(outFile, 'utf8'), /^# Context pack/);
});

test('setup prints agent configuration', () => {
  const dir = freshVault();
  const codex = run(['setup', 'codex'], { cwd: dir });
  assert.equal(codex.code, 0);
  assert.match(codex.stdout, /\[mcp_servers\.agentlore\]/);
  assert.ok(codex.stdout.includes(JSON.stringify(dir)));
  const claude = run(['setup', 'claude', '--json'], { cwd: dir });
  assert.equal(claude.json.file, '.mcp.json');
  assert.equal(JSON.parse(claude.json.content).mcpServers.agentlore.command, 'agentlore');
  assert.equal(run(['setup', 'nope'], { cwd: dir }).code, 2);
});

test('status reports counts by type and tags', () => {
  const dir = freshVault();
  run(['note', 'A', '--tags', 'x'], { cwd: dir });
  const s = run(['status', '--json'], { cwd: dir });
  assert.equal(s.json.documents, 4);
  assert.equal(s.json.byKind.note, 1);
  assert.equal(s.json.tags.x, 1);
});

function mcpSession(vault, messages) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [BIN, 'mcp', '--vault', vault], { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.on('error', reject);
    child.on('close', () => resolve(out.trim().split('\n').filter(Boolean).map((l) => JSON.parse(l))));
    for (const m of messages) child.stdin.write(JSON.stringify(m) + '\n');
    child.stdin.write('this is not json\n');
    child.stdin.end();
  });
}

test('mcp server handles initialize, tools, resources and errors', async () => {
  const dir = freshVault();
  run(['decide', 'Use Postgres', '--why', 'joins'], { cwd: dir });
  const replies = await mcpSession(dir, [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'lore_note', arguments: { title: 'Via MCP', body: 'hello', tags: ['mcp'] } } },
    { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'lore_search', arguments: { query: 'postgres' } } },
    { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'lore_read', arguments: { ref: 'Via MCP' } } },
    { jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'lore_context', arguments: {} } },
    { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'lore_read', arguments: { ref: 'missing' } } },
    { jsonrpc: '2.0', id: 8, method: 'resources/list' },
    { jsonrpc: '2.0', id: 9, method: 'resources/read', params: { uri: 'agentlore:///decisions/0001-use-postgres.md' } },
    { jsonrpc: '2.0', id: 10, method: 'resources/read', params: { uri: 'agentlore:///../../etc/hostname' } },
    { jsonrpc: '2.0', id: 11, method: 'does/not/exist' },
    { jsonrpc: '2.0', id: 12, method: 'ping' },
  ]);
  const byId = Object.fromEntries(replies.map((r) => [r.id, r]));
  assert.equal(byId[1].result.protocolVersion, '2025-06-18');
  assert.equal(byId[1].result.serverInfo.name, 'agentlore');
  assert.deepEqual(byId[2].result.tools.map((t) => t.name), ['lore_context', 'lore_search', 'lore_read', 'lore_list', 'lore_note', 'lore_decide', 'lore_log', 'lore_check']);
  assert.match(byId[3].result.content[0].text, /notes\/\d{4}-\d{2}-\d{2}-via-mcp\.md/);
  assert.match(byId[4].result.content[0].text, /Use Postgres/);
  assert.match(byId[5].result.content[0].text, /hello/);
  assert.match(byId[6].result.content[0].text, /# Context pack/);
  assert.equal(byId[7].result.isError, true);
  assert.ok(byId[8].result.resources.length >= 5);
  assert.match(byId[9].result.contents[0].text, /Use Postgres/);
  assert.equal(byId[10].error.code, -32002);
  assert.equal(byId[11].error.code, -32601);
  assert.deepEqual(byId[12].result, {});
  assert.ok(replies.some((r) => r.error && r.error.code === -32700), 'parse error reply');
  assert.equal(replies.length, 13, 'notification gets no reply');
});

test('bundled example vault is healthy', () => {
  const dir = path.join(ROOT, 'examples', 'sample-vault');
  const links = run(['links', '--vault', dir, '--json']);
  assert.equal(links.code, 0, JSON.stringify(links.json));
  const lint = run(['lint', '--vault', dir, '--strict', '--json']);
  assert.equal(lint.code, 0, JSON.stringify(lint.json && lint.json.issues));
});
