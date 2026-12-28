// A made-up vault for the search results test, and the queries asked of it.
// test/fixtures/search.json holds what the search of AgentLore 0.3.1 answered. It is not made again.
import fs from 'node:fs';
import path from 'node:path';
import { tmpDir } from './helpers.mjs';

export const QUERIES = [
  'storage', 'storage worker', 'Speicher', 'größe', 'ÜBER die Brücke', 'müller straße', 'ünï', 'export cache queue',
  '"background worker"', '"Zoë fragt"', '"one file" storage', '"spans two\nlines"', 'storage -redis', 'worker -"background worker"', '-storage export', 'cache -größe',
  'tag:db', 'tag:area storage', 'type:decision', 'type:decision status:accepted worker', 'path:notes/ export', 'in:journal', 'owner:müller', 'tags:ops',
  'stor', 'orag work', 'ab', 'foobar barbaz', 'https example', 'zzzz', 'the and of', 'type:note -export',
  'heading', 'status:proposed', 'kind:journal -zoë', '"über die brücke" tag:db',
];

export function searchVault() {
  const root = tmpDir();
  let n = 0;
  const put = (rel, text) => {
    const file = path.join(root, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    const at = new Date(Date.UTC(2026, 0, 1) + ((n++ * 37) % 101) * 3600000);
    fs.utimesSync(file, at, at);
  };
  put('.agentlore/config.json', '{ "name": "search" }\n');
  const words = ['storage', 'worker', 'export', 'cache', 'queue', 'Speicher', 'Größe', 'Brücke', 'über', 'Müller', 'Straße', 'redis', 'sqlite', 'file', 'background', 'ünï', 'Zoë'];
  const word = (i) => words[(i * i + 3 * i) % words.length];
  const folders = ['notes', 'decisions', 'journal'];
  for (let i = 0; i < 48; i++) {
    const folder = folders[i % 3];
    const front = ['---', 'title: ' + (i % 5 === 0 ? 'Storage ' : '') + word(i) + ' ' + word(i + 1) + ' ' + i];
    if (i % 2) front.push('tags: [' + (i % 4 === 1 ? 'db' : 'ops') + ', area/' + word(i + 2).toLowerCase() + ']');
    if (folder === 'decisions') front.push('status: ' + (i % 4 === 0 ? 'proposed' : 'accepted'));
    if (i % 7 === 0) front.push('owner: müller');
    if (i % 3) front.push('created: 2026-0' + (1 + (i % 9)) + '-10T10:00:00+00:00');
    let body = '\n# Heading ' + word(i + 3) + '\n\n';
    for (let j = 0; j < 4 + (i % 6); j++) body += Array.from({ length: 9 }, (_, k) => word(i + j * 5 + k * 7)).join(' ') + '.\n';
    if (i % 6 === 0) body += '\n## ' + word(i + 4) + '\n\nA background worker writes one file. Zoë fragt: wie groß ist die Größe über die Brücke?\n';
    if (i % 8 === 0) body += '\n```js\nconst foo = 1; // storage\n```\n\nfoo```bar and [foo](x.md)bar [[' + word(i) + '|barbaz]] [web](https://example.com/storage)\n';
    if (i % 9 === 0) body += '\nThis spans two\nlines, **bold** _and_ | a | table | Der Speicher läuft über die Brücke.\n';
    put(folder + '/' + String(i).padStart(4, '0') + '-doc.md', front.join('\n') + '\n---\n' + body);
  }
  put('RULES.md', '# Rules\n\nStorage is one file. Cache nothing.\n');
  put('notes/empty.md', '');
  put('notes/twin-a.md', '# Twin\n\nqueue export\n');
  put('notes/twin-b.md', '# Twin\n\nqueue export\n');
  put('docs/long.md', '# Long\n\n' + 'filler text here '.repeat(400) + 'storage worker at the very end ' + 'and more filler '.repeat(50) + '\n');
  return root;
}
