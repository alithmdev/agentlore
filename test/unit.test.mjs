
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseFrontmatter, stringifyFrontmatter, slugify, tokenize, asList } from '../src/core.mjs';
import { parseQuery, searchDocs } from '../src/search.mjs';
import { redactSecrets } from '../src/vault.mjs';
import { parseArgs } from '../src/cli.mjs';
import { extractLinks } from '../src/links.mjs';

test('frontmatter: parses scalars, quoted strings, inline and block lists', () => {
  const { data, body, hasFrontmatter } = parseFrontmatter('---\ntitle: "Hello: world"\ntype: note\ntags: [a, "b c"]\nlist:\n  - one\n  - two\ndraft: true\n---\nBody here\n');
  assert.equal(hasFrontmatter, true);
  assert.equal(data.title, 'Hello: world');
  assert.equal(data.type, 'note');
  assert.deepEqual(data.tags, ['a', 'b c']);
  assert.deepEqual(data.list, ['one', 'two']);
  assert.equal(data.draft, true);
  assert.equal(body, 'Body here\n');
});

test('frontmatter: documents without frontmatter are returned as-is', () => {
  const r = parseFrontmatter('# Title\n\ntext');
  assert.equal(r.hasFrontmatter, false);
  assert.deepEqual(r.data, {});
  assert.equal(r.body, '# Title\n\ntext');
});

test('frontmatter: stringify round-trips tricky values', () => {
  const data = { title: 'Hi: there', type: 'note', tags: ['a', 'b c'], created: '2026-01-02T03:04:05+00:00', flag: 'true' };
  const again = parseFrontmatter(stringifyFrontmatter(data) + 'x').data;
  assert.deepEqual(again, data);
});

test('slugify and tokenize', () => {
  assert.equal(slugify('Hello, World!  Crème brûlée'), 'hello-world-creme-brulee');
  assert.equal(slugify('!!!'), 'untitled');
  assert.deepEqual(tokenize('The Quick brown fox, and the lazy dog'), ['quick', 'brown', 'fox', 'lazy', 'dog']);
  assert.deepEqual(asList('a, b ,c'), ['a', 'b', 'c']);
});

test('query parser: terms, phrases, exclusions and filters', () => {
  const q = parseQuery('cache "write through" -redis tag:db type:decision status:accepted');
  assert.deepEqual(q.terms, ['cache', 'write', 'through']);
  assert.deepEqual(q.phrases, ['write through']);
  assert.deepEqual(q.exclude, ['redis']);
  assert.deepEqual(q.filters, [{ key: 'tag', value: 'db' }, { key: 'type', value: 'decision' }, { key: 'status', value: 'accepted' }]);
});

const doc = (p, title, body, extra = {}) => ({
  path: p, title, body, text: body, tags: extra.tags || [], kind: extra.kind || 'note',
  data: extra.data || {}, mtime: 0,
});

test('search: ranks title matches above body matches and applies filters', () => {
  const docs = [
    doc('a.md', 'Database migrations', 'How we run schema changes.', { tags: ['db'] }),
    doc('b.md', 'Deploy checklist', 'Run database migrations before deploy.', { tags: ['ops'] }),
    doc('c.md', 'Unrelated', 'Nothing to see.', { kind: 'decision' }),
  ];
  const hits = searchDocs(docs, 'database migrations');
  assert.equal(hits[0].doc.path, 'a.md');
  assert.equal(hits.length, 2);
  const tagged = searchDocs(docs, 'migrations tag:ops');
  assert.deepEqual(tagged.map((h) => h.doc.path), ['b.md']);
  const excluded = searchDocs(docs, 'migrations -deploy');
  assert.deepEqual(excluded.map((h) => h.doc.path), ['a.md']);
  const phrase = searchDocs(docs, '"schema changes"');
  assert.deepEqual(phrase.map((h) => h.doc.path), ['a.md']);
  const byType = searchDocs(docs, 'type:decision');
  assert.deepEqual(byType.map((h) => h.doc.path), ['c.md']);
  assert.equal(searchDocs(docs, 'zzzz').length, 0);
});

test('redactSecrets: removes common credential shapes but leaves normal text', () => {
  const fake = {
    openai: 'sk-' + 'A'.repeat(24),
    github: 'ghp_' + 'b'.repeat(36),
    aws: 'AKIA' + 'C'.repeat(16),
    jwt: 'eyJ' + 'a'.repeat(12) + '.' + 'b'.repeat(12) + '.' + 'c'.repeat(8),
  };
  for (const [name, value] of Object.entries(fake)) {
    const r = redactSecrets('key is ' + value + ' end');
    assert.ok(!r.text.includes(value), name + ' should be redacted');
    assert.ok(r.count >= 1);
  }
  const kv = redactSecrets('password = hunter2secret');
  assert.equal(kv.text, 'password = [REDACTED]');
  const envRef = redactSecrets('token = process.env.API_TOKEN');
  assert.equal(envRef.count, 0);
  const plain = redactSecrets('We chose Postgres because of joins.');
  assert.equal(plain.count, 0);
  assert.equal(plain.text, 'We chose Postgres because of joins.');
});

test('parseArgs: flags, values, repeats, and errors', () => {
  const { opts, positional } = parseArgs(['note', 'Hello', '--tags', 'a,b', '--tag=c', '--json', '--body=Hi there']);
  assert.deepEqual(positional, ['note', 'Hello']);
  assert.deepEqual(opts.tags, ['a,b', 'c']);
  assert.equal(opts.json, true);
  assert.equal(opts.body, 'Hi there');
  assert.throws(() => parseArgs(['--body']), /needs a value/);
  assert.throws(() => parseArgs(['-z']), /unknown option/);
  assert.deepEqual(parseArgs(['--', '--not-a-flag']).positional, ['--not-a-flag']);
});

test('extractLinks: wiki and markdown links, ignoring code and external URLs', () => {
  const BT = String.fromCharCode(96);
  const text = [
    'See [[notes/a|Alias]] and [[b#Section]].',
    'Also [rel](../c.md) and [web](https://example.com/x.md).',
    BT + '[[not-a-link]]' + BT,
    BT + BT + BT,
    '[[also-not]]',
    BT + BT + BT,
  ].join('\n');
  const links = extractLinks({ path: 'notes/x.md', text });
  assert.deepEqual(links.map((l) => l.target), ['notes/a', 'b', '../c.md']);
  assert.equal(links[0].alias, 'Alias');
  assert.equal(links[1].heading, 'Section');
  assert.equal(links[2].style, 'markdown');
});
