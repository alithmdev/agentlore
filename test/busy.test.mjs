// Windows does not let a file be replaced while a virus scanner or a sync program has it open for a moment.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeFileAtomic } from '../src/core.mjs';

const real = fs.renameSync;
function busy(times, code, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentlore-busy-'));
  const file = path.join(dir, 'note.md');
  fs.writeFileSync(file, 'one');
  let tries = 0;
  fs.renameSync = (a, b) => { if (tries++ < times) throw Object.assign(new Error(code), { code }); return real(a, b); };
  try { fn(file, () => tries, () => fs.readdirSync(dir)); } finally { fs.renameSync = real; fs.rmSync(dir, { recursive: true, force: true }); }
}

test('busy: a file that is open elsewhere for a moment is still written', () => {
  for (const code of ['EPERM', 'EACCES', 'EBUSY']) busy(3, code, (file, tries, files) => {
    writeFileAtomic(file, 'two');
    assert.equal(fs.readFileSync(file, 'utf8'), 'two');
    assert.equal(tries(), 4);
    assert.deepEqual(files(), ['note.md']);
  });
});

test('busy: a file that stays locked keeps its text, and nothing is left next to it', () => {
  busy(Infinity, 'EPERM', (file, tries, files) => {
    const start = Date.now();
    assert.throws(() => writeFileAtomic(file, 'two'), { code: 'EPERM' });
    assert.ok(Date.now() - start < 5000);
    assert.equal(fs.readFileSync(file, 'utf8'), 'one');
    assert.deepEqual(files(), ['note.md']);
  });
});

test('busy: another fault is told at once', () => {
  busy(Infinity, 'ENOSPC', (file, tries) => {
    assert.throws(() => writeFileAtomic(file, 'two'), { code: 'ENOSPC' });
    assert.equal(tries(), 1);
  });
});

test('busy: what another program wrote while we waited is not written over', () => {
  busy(3, 'EPERM', (file, tries, files) => {
    const first = fs.renameSync;
    fs.renameSync = (a, b) => { if (tries() === 1) fs.writeFileSync(file, 'theirs, newer'); return first(a, b); };
    assert.throws(() => writeFileAtomic(file, 'two'), { code: 'EPERM' });
    assert.equal(fs.readFileSync(file, 'utf8'), 'theirs, newer');
    assert.deepEqual(files(), ['note.md']);
  });
});
