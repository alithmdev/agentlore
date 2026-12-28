import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from '../support/helpers.mjs';
import { QUERIES, searchVault } from '../support/search-vault.mjs';
import { listDocs, loadVault } from '../src/vault.mjs';
import { searchDocs } from '../src/search.mjs';

const results = (docs, q) => searchDocs(docs, q, { limit: 12 }).map((h) => [h.doc.path, h.score, h.snippet]);

test('search: same order, scores and snippets as before, also the second time', () => {
  const before = JSON.parse(fs.readFileSync(path.join(ROOT, 'test', 'fixtures', 'search.json'), 'utf8'));
  const vault = loadVault(searchVault());
  assert.ok(QUERIES.length >= 30);
  for (const round of [1, 2]) {
    const docs = listDocs(vault);
    for (const q of QUERIES) assert.deepEqual(results(docs, q), before[q], 'round ' + round + ': ' + JSON.stringify(q));
  }
  // Notes a caller made or changed itself are searched as they are now.
  const copy = listDocs(vault).map((d) => ({ ...d }));
  for (const q of QUERIES) assert.deepEqual(results(copy, q), before[q], 'copies: ' + JSON.stringify(q));
  const first = copy.find((d) => d.path === 'RULES.md');
  first.body = 'Only zebrafish here.';
  assert.deepEqual(searchDocs(copy, 'zebrafish').map((h) => h.doc.path), ['RULES.md']);
  first.body = 'Only quokkas here.';
  assert.deepEqual(searchDocs(copy, 'zebrafish'), []);
});
