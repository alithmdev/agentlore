// Codex keeps its settings in TOML. Clear damage is found, a file that is valid TOML is never refused.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmpDir } from '../support/helpers.mjs';
import { agentStates, agents, connectAgent, disconnectAgent } from '../src/connect.mjs';

const start = { command: '/apps/agentlore', args: [] };

/** A made-up home folder with these Codex settings in it. */
function codex(text) {
  const home = tmpDir();
  const where = { home, platform: 'linux', env: {} };
  const file = agents(where).find((a) => a.id === 'codex').file;
  fs.mkdirSync(path.dirname(file));
  fs.writeFileSync(file, text);
  const state = () => agentStates(where).find((a) => a.id === 'codex');
  return { where, file, state };
}

const VALID = [
  '',
  '\uFEFF',
  '\uFEFFmodel = "x"\n',
  '# only a comment with "quotes\n',
  'model = "x"\r\nnote = """\r\n[not a header\r\n"""\r\n\r\n[tui]\r\nx = 1\r\n',
  'note = """\n[still text\nkey without\n\'\n"""\n',
  "re = '''\n[a-z]\"+ '' \n'''\n",
  'a = """say "hi""""\nb = """""two"""""\nc = \'\'\'it\'s\'\'\'\'\n',
  'a = """one \\\n   two \\\n"""\nb = """ \\""" still here """\n',
  'a = "say \\"[\\" \\\\"\nb = ""\nc = \'\'\n',
  "p = 'C:\\Apps\\new\\'\nq = 'ends with a backslash \\'\n",
  '# it\'s "open [ and """\na = 1 # don\'t [ { \'\'\'\n[t] # "x\n',
  'a = "# not [ a comment"\nb = \'#"\'\nc = \'"""\'\nd = "\'\'\'"\n[t]\n',
  'a.b . c = 1\n"key with = and #" = 2\n\'lit ] [\' = 3\nsite."google.com".x = true\n"" = 4\n1234 = "number as key"\n',
  '[a."b]c".\'d[\']\n[[ arr ]]\n[[arr]] # again\n  [ x . y ]\n[projects."/srv/work [old] = 1"]\ntrust_level = "trusted"\n',
  'p = { x = 1, y = "}", z = [1, { a = \'{\' }] }\nempty = {}\nnone = []\n',
  'a = [\n  "one", # ] here "\n  [\n    2,\n  ],\n\n  # ["\n]\n[t]\nb = [ # [\n]\n',
  'd = 1979-05-27T07:32:00Z\ne = 1979-05-27 07:32:00.999-07:00\nf = 07:32:00\ng = 1979-05-27\n',
  'n = +1_000\nh = 0xDEAD_beef\nf = -inf\ne = 5e+22\nb = false\n',
  'a = ["""\n]""", \'\'\'\n[\'\'\']\n',
  '[a]\nx = "no line end after this"',
  '\t[a]\n\tx\t=\t"tabs"\n',
  // TOML 1.1 allows an inline table over several lines. When in doubt the file is fine.
  'a = {\n  b = 1, # }\n  c = [2],\n}\n',
];

const DAMAGED = [
  [1, '[tui\nx = 1\n'],
  [2, 'a = 1\n[mcp_servers.other\ncommand = "x"\n'],
  [1, '[[arr]\nx = 1\n'],
  [1, '["a]\n'],
  [1, 'model = "x\n'],
  [2, "a = 1\nmodel = 'x\ny = 1\n"],
  [1, 'a = "ends with a backslash \\\nb = 1\n'],
  [2, 'a = 1\nb = """\nnever ends\n[tui]\n'],
  [3, "a = 1\n\nc = '''\n\n"],
  [2, 'a = 1\njust some words\n'],
  [1, 'model "x"\n[tui]\n'],
  [3, '[t]\nx = 1\nkey # = 1\n'],
  [1, '"a quoted key"'],
  [1, 'a = [1, 2\n[tui]\nx = 1\n'],
  [2, 'x = 1\r\nargs = [\r\n  "mcp", ["]"],\r\n'],
  [1, '\uFEFFa = [\n  { b = "]" }, # ]\n'],
];

test('codex settings: a valid file is never refused, however it is written', () => {
  assert.ok(VALID.length >= 15);
  for (const text of VALID) {
    const { where, state } = codex(text);
    assert.equal(state().problem, undefined, JSON.stringify(text));
    connectAgent('codex', '/v', { start, ...where });
    assert.deepEqual([state().problem, state().vault], [undefined, '/v'], JSON.stringify(text));
    assert.equal(connectAgent('codex', '/v', { start, ...where }).changed, false, 'one block only: ' + JSON.stringify(text));
    disconnectAgent('codex', where);
    assert.deepEqual([state().problem, state().connected], [undefined, false], JSON.stringify(text));
  }
});

test('codex settings: a damaged file is left alone, and the line is named', () => {
  assert.ok(DAMAGED.length >= 8);
  for (const [line, text] of DAMAGED) {
    const { where, file, state } = codex(text);
    const said = file + " has something in it that AgentLore can't read (line " + line + '), so it was left alone.';
    assert.deepEqual([state().problem, state().connected], [said, false], JSON.stringify(text));
    for (const act of [() => connectAgent('codex', '/v', { start, ...where }), () => disconnectAgent('codex', where)]) assert.throws(act, { message: said }, JSON.stringify(text));
    assert.equal(fs.readFileSync(file, 'utf8'), text);
    assert.deepEqual(fs.readdirSync(path.dirname(file)), ['config.toml'], 'no files left behind');
  }
});
