// The files AgentLore brings along: its page, its version and the example. In the installed
// program everything is one file, and the build puts them in as __PACKED__ (desktop/engine.mjs).
import fs from 'node:fs';
import path from 'node:path';

/* global __PACKED__ */
const packed = typeof __PACKED__ === 'undefined' ? null : __PACKED__;
const here = (name) => new URL(name, import.meta.url);

/** True in the installed program, where process.execPath is AgentLore itself. */
export const INSTALLED = !!packed;
export const VERSION = packed ? packed.version : JSON.parse(fs.readFileSync(here('../package.json'), 'utf8')).version;
export const pageFile = (name) => (packed ? packed.page[name] : fs.readFileSync(here('./page/' + name), 'utf8'));

/** The example vault as { path: text }. */
export function exampleFiles() {
  if (packed) return packed.example;
  const root = here('../examples/sample-vault/');
  const list = fs.readdirSync(root, { recursive: true, withFileTypes: true }).filter((e) => e.isFile());
  const base = path.resolve(decodeURIComponent(root.pathname).replace(/^\/([A-Za-z]:)/, '$1'));
  return Object.fromEntries(list.map((e) => {
    const full = path.join(e.parentPath ?? e.path, e.name);
    return [path.relative(base, full).split(path.sep).join('/'), fs.readFileSync(full, 'utf8')];
  }));
}
