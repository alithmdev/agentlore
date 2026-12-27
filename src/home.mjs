// What the app remembers between two starts: which vaults were open. A small file in the
// settings folder of the computer, with paths and names, never the content of a vault.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CliError, readJson, writeFileAtomic } from './core.mjs';
import { exampleFiles } from './files.mjs';
import { CONFIG_FILE, loadVault, META_DIR } from './vault.mjs';
import { initVault } from './writes.mjs';

export function homeFile({ home = os.homedir(), env = process.env, platform = process.platform } = {}) {
  if (env.AGENTLORE_HOME) return path.join(env.AGENTLORE_HOME, 'app.json');
  if (platform === 'win32') return path.join(env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'AgentLore', 'app.json');
  if (platform === 'darwin') return path.join(home, 'Library', 'Application Support', 'AgentLore', 'app.json');
  return path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'agentlore', 'app.json');
}

const isVault = (dir) => fs.existsSync(path.join(dir, META_DIR, CONFIG_FILE));
const same = (a, b) => (process.platform === 'linux' ? a === b : a.toLowerCase() === b.toLowerCase());

export function recent(where) {
  const list = readJson(homeFile(where), {}).recent;
  return (Array.isArray(list) ? list : []).filter((r) => r && typeof r.root === 'string').slice(0, 12)
    .map((r) => ({ root: r.root, name: String(r.name || path.basename(r.root)), here: isVault(r.root) }));
}
function keep(list, where) {
  writeFileAtomic(homeFile(where), JSON.stringify({ ...readJson(homeFile(where), {}), recent: list.map(({ root, name }) => ({ root, name })) }, null, 2) + '\n');
}
export function remember(vault, where) {
  keep([{ root: vault.root, name: vault.config.name }, ...recent(where).filter((r) => !same(r.root, vault.root))].slice(0, 12), where);
}
export function forget(root, where) { keep(recent(where).filter((r) => !same(r.root, String(root))), where); }

/**
 * Taking AgentLore off a computer takes it out of the agents too. An update does the same for a
 * moment, so the connections are kept here and put back the next time the app opens.
 */
export function rest(states, where) {
  const paused = states.filter((a) => a.connected && a.vault).map(({ id, vault }) => ({ id, vault }));
  if (paused.length) writeFileAtomic(homeFile(where), JSON.stringify({ ...readJson(homeFile(where), {}), paused }, null, 2) + '\n');
}
export function wake(connect, where) {
  const { paused, ...others } = readJson(homeFile(where), {});
  if (!Array.isArray(paused)) return;
  for (const p of paused) { try { if (isVault(p.vault)) connect(p.id, p.vault); } catch { /* that agent can be connected by hand */ } }
  writeFileAtomic(homeFile(where), JSON.stringify(others, null, 2) + '\n');
}

/** Where a new vault goes when nobody says otherwise. */
export function suggested({ home = os.homedir() } = {}) {
  const docs = path.join(home, 'Documents');
  return path.join(fs.existsSync(docs) ? docs : home, 'AgentLore');
}

function whole(folder) {
  const dir = String(folder ?? '').trim();
  if (!dir) throw new CliError('Choose a folder first.', 2);
  if (!path.isAbsolute(dir)) throw new CliError('Write the whole path of the folder, for example ' + suggested(), 2);
  return path.resolve(dir);
}

export function openFolder(folder) {
  const dir = whole(folder);
  if (!fs.existsSync(dir)) throw new CliError('This folder is not there: ' + dir, 1);
  if (!isVault(dir)) throw new CliError('There is no project memory in ' + dir + ' yet. Make a new one there instead.', 1);
  return loadVault(dir);
}

/** A new vault. A folder that is already one is opened as it is, nothing in it is replaced. */
export function newFolder(folder, name) {
  const dir = whole(folder);
  if (path.dirname(dir) === dir || same(dir, os.homedir())) throw new CliError('Choose a folder inside this one, so the files stay together.', 2);
  if (fs.existsSync(dir) && !fs.statSync(dir).isDirectory()) throw new CliError('This is a file, not a folder: ' + dir, 2);
  if (!isVault(dir)) initVault(dir, { name: String(name ?? '').trim() || undefined });
  return loadVault(dir);
}

/** The example, as a real vault next to where a new one would go. Opened again if it is already there. */
export function exampleFolder(where) {
  const dir = suggested(where) + ' example';
  if (!isVault(dir)) {
    if (fs.existsSync(dir) && fs.readdirSync(dir).length) throw new CliError(dir + ' is already used for something else.', 1);
    for (const [file, text] of Object.entries(exampleFiles())) {
      const to = path.join(dir, file);
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.writeFileSync(to, text);
    }
  }
  return loadVault(dir);
}
