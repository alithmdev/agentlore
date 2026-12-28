#!/usr/bin/env node
// How fast is AgentLore with a big vault? Makes 4000 made-up notes of about 6 KB in a temp folder,
// times the slow things and deletes the folder again. node scripts/speed.mjs [notes]
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { listDocs, loadVault } from '../src/vault.mjs';
import { searchDocs } from '../src/search.mjs';
import { initVault } from '../src/writes.mjs';
import { createViewer } from '../src/viewer.mjs';

const QUERY = 'storage worker decision';

async function time(label, fn) {
  const at = performance.now();
  const out = await fn();
  console.log(label.padEnd(36) + String(Math.round(performance.now() - at)).padStart(6) + ' ms');
  return out;
}
const memory = (label) => console.log(label.padEnd(36) + String(Math.round(process.memoryUsage().rss / 1e6)).padStart(6) + ' MB');

// The same notes every time: a small random number generator with a fixed start.
function make(root, count) {
  let seed = 7;
  const random = () => ((seed = (seed * 48271) % 2147483647) / 2147483647);
  const sounds = ['ka', 'lo', 'mi', 'ren', 'tu', 'sa', 'vo', 'pel', 'nor', 'di', 'fa', 'gü', 'zen', 'bro', 'ix'];
  const words = ['storage', 'worker', 'decision', 'export', 'cache', 'the', 'a', 'of', 'and', 'to'];
  while (words.length < 4000) words.push(Array.from({ length: 1 + Math.floor(random() * 3) }, () => sounds[Math.floor(random() * sounds.length)]).join('') + (words.length % 7));
  const word = () => words[Math.floor(random() ** 3 * words.length)];
  const line = (n) => Array.from({ length: n }, word).join(' ');
  initVault(root, { name: 'speed' });
  for (let i = 0; i < count; i++) {
    let text = '---\ntitle: Note ' + i + ' ' + line(3) + '\ntype: note\ntags: [' + word() + ', area/' + word() + ']\ncreated: 2026-01-02T03:04:05+00:00\n---\n\n# Note ' + i + '\n';
    while (text.length < 6000) {
      text += '\n## ' + line(3) + '\n\n' + line(30) + ' **' + word() + '** see [[note-' + Math.floor(random() * count) + '|' + word() + ']].\n\n- ' + line(8) + '\n- [ ] ' + line(8) + ' [' + word() + '](https://example.com/' + i + ')\n';
    }
    fs.writeFileSync(path.join(root, 'notes', 'note-' + i + '.md'), text);
  }
}

/** The running app, in a process of its own, so that nothing has been read yet. */
async function app(root) {
  const { server, key } = createViewer(loadVault(root), 'speed');
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const base = 'http://127.0.0.1:' + server.address().port;
  const get = async (url) => (await fetch(base + url, { headers: { 'x-agentlore-key': key } })).text();
  const first = await time('app: first page', () => get('/?key=' + key));
  console.log('app: size of the page'.padEnd(36) + String(Math.round(Buffer.byteLength(first) / 1e3)).padStart(6) + ' KB');
  // What the page asks for by itself, once the list is on the screen. Older AgentLore had it all in the page.
  const { project } = JSON.parse(/const BOOT = (.*);\n/.exec(first)[1]).data;
  if (project) await time('app: problems, after the list', () => get('/api/problems?project=' + project));
  await time('app: first search', () => get('/api/search?q=' + encodeURIComponent(QUERY)));
  await time('app: second search', () => get('/api/search?q=export+cache'));
  await time('app: look for changes', () => get('/api/mark'));
  fs.appendFileSync(path.join(root, 'notes', 'note-1.md'), '\nchanged\n');
  await time('app: data after one note changed', () => get('/api/data'));
  if (project) await time('app: open one note', () => get('/api/doc?path=notes%2Fnote-2.md&project=' + project));
  memory('app: memory');
  server.close();
  server.closeAllConnections();
}

async function main(count) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agentlore-speed-')));
  try {
    make(root, count);
    // A file changed in the last few seconds is read again on every look. Notes in real use are older.
    await new Promise((done) => setTimeout(done, 3500));
    console.log(count + ' notes\n');
    const vault = loadVault(root);
    const docs = () => listDocs(vault);
    await time('first list', docs);
    await time('second list', docs);
    await time('first search', () => searchDocs(docs(), QUERY));
    await time('second search', () => searchDocs(docs(), 'export cache'));
    fs.appendFileSync(path.join(root, 'notes', 'note-0.md'), '\nzebrafish\n');
    const hits = await time('search after one note changed', () => searchDocs(docs(), 'zebrafish'));
    if (hits.length !== 1) throw new Error('the change did not show');
    memory('memory');
    console.log();
    if (spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--app', root], { stdio: 'inherit' }).status !== 0) process.exitCode = 1;
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

if (process.argv[2] === '--app') await app(process.argv[3]);
else await main(Number(process.argv[2]) || 4000);
