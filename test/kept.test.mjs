// Notes are kept in memory between two looks. Nothing kept may ever be old, mixed up or changed by a caller.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmpDir } from '../support/helpers.mjs';
import { KEEP, listDocs, loadVault } from '../src/vault.mjs';
import { searchDocs } from '../src/search.mjs';
import { initVault, setDecisionStatus } from '../src/writes.mjs';
import { signature, viewData } from '../src/viewer.mjs';

function vaultAt(dir = tmpDir()) {
  initVault(dir, { name: 'kept' });
  return loadVault(dir);
}
const put = (vault, rel, text) => {
  const file = path.join(vault.root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
};
const get = (vault, rel) => listDocs(vault).find((d) => d.path === rel);
const hits = (vault, q) => searchDocs(listDocs(vault), q).map((h) => h.doc.path);
const wait = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 40);
const OLD = new Date(Date.UTC(2026, 0, 1));

/** With settle at -1 a note that was read once is trusted by its size and times alone. */
function keeping(values, fn) {
  const before = { ...KEEP };
  Object.assign(KEEP, values);
  try { fn(); } finally { Object.assign(KEEP, before); }
}

test('kept: a note that did not change is the same note at the next look', () => {
  const vault = vaultAt();
  put(vault, 'notes/a.md', '# A\n\nalpha\n');
  for (const settle of [-1, 60000]) keeping({ settle }, () => assert.equal(get(vault, 'notes/a.md'), get(vault, 'notes/a.md')));
});

test('kept: added, changed, renamed and deleted notes show at the very next look', () => {
  for (const settle of [-1, 60000]) keeping({ settle }, () => {
    const vault = vaultAt();
    const file = put(vault, 'notes/a.md', '# A\n\nalpha\n');
    fs.utimesSync(file, OLD, OLD);
    assert.deepEqual(hits(vault, 'alpha'), ['notes/a.md']);
    wait();
    fs.writeFileSync(file, '# A\n\nbravo\n'); // same size, and another program puts the old time back
    fs.utimesSync(file, OLD, OLD);
    assert.deepEqual([hits(vault, 'alpha'), hits(vault, 'bravo')], [[], ['notes/a.md']]);
    wait();
    put(vault, 'notes/other.tmp', '# A\n\ndelta\n');
    fs.utimesSync(path.join(vault.root, 'notes/other.tmp'), OLD, OLD);
    fs.renameSync(path.join(vault.root, 'notes/other.tmp'), file);
    assert.deepEqual(hits(vault, 'delta'), ['notes/a.md']);
    put(vault, 'notes/b.md', '# B\n\necho\n');
    assert.deepEqual(hits(vault, 'echo'), ['notes/b.md']);
    fs.renameSync(path.join(vault.root, 'notes/b.md'), path.join(vault.root, 'notes/c.md'));
    assert.deepEqual(hits(vault, 'echo'), ['notes/c.md']);
    fs.rmSync(path.join(vault.root, 'notes/c.md'));
    assert.deepEqual(hits(vault, 'echo'), []);
    assert.equal(get(vault, 'notes/c.md'), undefined);
  });
});

test('kept: a note written again at once, with the same size, is not missed', () => {
  const vault = vaultAt();
  const file = put(vault, 'notes/a.md', 'alpha\n');
  for (let i = 0; i < 50; i++) {
    const text = 'n' + String(i).padStart(4, '0') + '\n';
    fs.writeFileSync(file, text);
    assert.equal(get(vault, 'notes/a.md').text, text);
  }
});

test('kept: a caller cannot damage a kept note', () => {
  const vault = vaultAt();
  put(vault, 'notes/a.md', '---\ntitle: A\ntags: [one]\nmore: [x]\n---\nalpha\n');
  const doc = get(vault, 'notes/a.md');
  assert.throws(() => { doc.title = 'B'; }, TypeError);
  assert.throws(() => { doc.tags.push('two'); }, TypeError);
  assert.throws(() => { doc.data.title = 'B'; }, TypeError);
  assert.throws(() => { doc.data.more.push('y'); }, TypeError);
  const list = listDocs(vault);
  list.length = 0;
  assert.deepEqual([get(vault, 'notes/a.md').title, get(vault, 'notes/a.md').tags], ['A', ['one']]);
});

test('kept: two vaults do not mix, and a change of the settings counts', () => {
  const outer = vaultAt();
  const inner = vaultAt(path.join(outer.root, 'decisions', 'inner'));
  put(inner, 'notes/a.md', 'alpha\n');
  assert.deepEqual([get(inner, 'notes/a.md').kind, get(outer, 'decisions/inner/notes/a.md').kind], ['note', 'decision']);
  assert.deepEqual([get(inner, 'notes/a.md').kind, get(inner, 'notes/a.md').path], ['note', 'notes/a.md']);
  put(inner, '.agentlore/config.json', '{ "folders": { "notes": "elsewhere", "journal": "notes" } }\n');
  assert.equal(get(loadVault(inner.root), 'notes/a.md').kind, 'journal');
  assert.equal(get(inner, 'notes/a.md').kind, 'note');
});

test('kept: no more than the limit stays in memory, the vault looked at last first', () => {
  const one = vaultAt();
  const two = vaultAt();
  for (const vault of [one, two]) for (let i = 0; i < 5; i++) put(vault, 'notes/' + i + '.md', 'alpha ' + 'x'.repeat(1000));
  keeping({ chars: 9000 }, () => {
    const first = get(one, 'notes/0.md');
    assert.equal(get(one, 'notes/0.md'), first);
    const second = get(two, 'notes/0.md');
    assert.equal(get(two, 'notes/0.md'), second);
    assert.notEqual(get(one, 'notes/0.md'), first, 'the other vault made room');
  });
  keeping({ chars: 2500 }, () => {
    const docs = listDocs(one);
    const again = listDocs(one);
    const same = docs.filter((d, i) => d === again[i]).length;
    assert.ok(same > 0 && same < docs.length, same + ' of ' + docs.length + ' were kept');
    assert.equal(searchDocs(again, 'alpha').length, 5);
  });
});

test('kept: a change of status reads the file itself', () => {
  const vault = vaultAt();
  const file = put(vault, 'decisions/0001-a.md', '---\nstatus: proposed\n---\n# A\n');
  const old = listDocs(vault);
  fs.appendFileSync(file, '\nadded by another program\n');
  setDecisionStatus(vault, '1', 'accepted', old);
  assert.equal(fs.readFileSync(file, 'utf8'), '---\nstatus: accepted\n---\n# A\n\nadded by another program\n');
});

test('kept: links, problems and pages follow the notes', () => {
  const vault = vaultAt();
  put(vault, 'notes/a.md', '# A\n\nsee [[b]]\n');
  const view = () => viewData(vault).docs.find((d) => d.path === 'notes/a.md');
  assert.match(view().html, /class="broken"/);
  const before = signature(vault);
  put(vault, 'notes/b.md', '# B\n');
  assert.notEqual(signature(vault), before);
  assert.match(view().html, /href="#\/doc\/notes%2Fb.md"/);
  assert.ok(viewData(vault).docs.find((d) => d.path === 'notes/b.md').from.includes('notes/a.md'));
  fs.rmSync(path.join(vault.root, 'notes/b.md'));
  assert.match(view().html, /class="broken"/);
});
