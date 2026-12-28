// Connects a coding agent to a vault by adding one entry to the agent's own settings file.
// Nothing else in that file changes, and the first time a copy of the old file stays next to it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CliError } from './core.mjs';
import { INSTALLED } from './files.mjs';
import { scanToml } from './toml.mjs';

const NAME = 'agentlore';
export const COPY_END = '.before-agentlore';

/** Where each agent keeps its settings. "home" and "env" can be given, so tests never touch the real ones. */
export function agents({ home = os.homedir(), env = process.env, platform = process.platform } = {}) {
  const at = (...p) => path.join(...p);
  const roaming = env.APPDATA || at(home, 'AppData', 'Roaming');
  const desktop = platform === 'win32' ? at(roaming, 'Claude') : platform === 'darwin' ? at(home, 'Library', 'Application Support', 'Claude') : at(env.XDG_CONFIG_HOME || at(home, '.config'), 'Claude');
  const claude = env.CLAUDE_CONFIG_DIR;
  const codex = env.CODEX_HOME || at(home, '.codex');
  return [
    { id: 'claude', name: 'Claude Code', kind: 'json', file: claude ? at(claude, '.claude.json') : at(home, '.claude.json'), signs: claude ? [claude] : [at(home, '.claude.json'), at(home, '.claude')], again: 'Start a new Claude Code session to use it.' },
    { id: 'claude-app', name: 'Claude app', kind: 'json', file: at(desktop, 'claude_desktop_config.json'), signs: [desktop], again: 'Quit the Claude app and open it again to use it.' },
    { id: 'codex', name: 'Codex', kind: 'toml', file: at(codex, 'config.toml'), signs: [codex], again: 'Start a new Codex session to use it.' },
    { id: 'cursor', name: 'Cursor', kind: 'json', file: at(home, '.cursor', 'mcp.json'), signs: [at(home, '.cursor')], again: 'Restart Cursor to use it.' },
  ];
}

/** How an agent starts AgentLore: the installed program itself, or Node with this copy. */
export function starter() {
  if (!INSTALLED) return { command: process.execPath, args: [fileURLToPath(new URL('../bin/agentlore.mjs', import.meta.url))] };
  if (process.platform === 'darwin' && /^\/Volumes\/|\/AppTranslocation\//.test(process.execPath)) {
    throw new CliError('AgentLore is still running from the download. Drag it into Applications, open it there, and connect again.', 1);
  }
  return { command: process.execPath, args: [] };
}

// ---- JSON settings
function readObject(text, file) {
  if (!text.trim()) return {};
  let data;
  try { data = JSON.parse(text.replace(/^\uFEFF/, '')); } catch { throw new CliError(file + ' has something in it that AgentLore can\'t read, so it was left alone.', 1); }
  if (!data || typeof data !== 'object' || Array.isArray(data) || (data.mcpServers !== undefined && (typeof data.mcpServers !== 'object' || !data.mcpServers || Array.isArray(data.mcpServers)))) {
    throw new CliError(file + ' doesn\'t look like the settings AgentLore expects, so it was left alone.', 1);
  }
  return data;
}
const indentOf = (text) => (/^\{\r?\n([ \t]+)/.exec(text.replace(/^\uFEFF/, '')) || [])[1] || 2;

// ---- TOML settings: only our own block is ever touched
const HEAD = /^\s*\[\s*mcp_servers\s*\.\s*(?:agentlore|"agentlore"|'agentlore')\s*(?:\.[^\]]*)?\]\s*(?:#.*)?$/;
function tomlParts(text, file) {
  const { headers, damaged } = scanToml(text);
  if (damaged) throw new CliError(file + ' has something in it that AgentLore can\'t read (line ' + damaged + '), so it was left alone.', 1);
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const keep = [];
  const ours = [];
  let inside = false;
  text.split(/\r?\n/).forEach((line, i) => {
    if (headers.has(i + 1)) inside = HEAD.test(line); // a "[" inside a text or an array is no header
    (inside ? ours : keep).push(line);
  });
  return { eol, keep, ours };
}
const tomlText = (s) => JSON.stringify(s).replace(/\u007f/g, '\\u007f');
function tomlArgs(lines) {
  const m = /^\s*args\s*=\s*(\[[\s\S]*?\])\s*(?:#.*)?$/m.exec(lines.join('\n'));
  if (!m) return null;
  try { return JSON.parse(m[1].replace(/'([^']*)'/g, (_, s) => JSON.stringify(s)).replace(/,\s*\]$/, ']')); } catch { return null; }
}

const vaultIn = (args) => {
  if (!Array.isArray(args)) return null;
  const i = args.findIndex((a) => a === '--fallback' || a === '--vault');
  return i >= 0 && typeof args[i + 1] === 'string' ? args[i + 1] : null;
};

/** What is on this computer, and which vault each agent uses. Never throws. */
export function agentStates(where) {
  return agents(where).map((a) => {
    const state = { id: a.id, name: a.name, file: a.file, found: a.signs.some((s) => fs.existsSync(s)), connected: false, vault: null };
    try {
      const text = fs.readFileSync(a.file, 'utf8');
      if (a.kind === 'json') {
        const entry = readObject(text, a.file).mcpServers?.[NAME];
        if (entry) Object.assign(state, { connected: true, vault: vaultIn(entry.args), missing: typeof entry.command === 'string' && path.isAbsolute(entry.command) && !fs.existsSync(entry.command) });
      } else {
        const { ours } = tomlParts(text, a.file);
        if (ours.length) Object.assign(state, { connected: true, vault: vaultIn(tomlArgs(ours)) });
      }
    } catch (err) { if (err instanceof CliError) state.problem = err.message; }
    return state;
  });
}

function save(file, before, text) {
  let real = file;
  try { real = fs.realpathSync(file); } catch { /* a new file */ }
  fs.mkdirSync(path.dirname(real), { recursive: true });
  let mode = 0o600;
  if (before !== null) {
    mode = fs.statSync(real).mode & 0o777;
    if (!fs.existsSync(real + COPY_END)) fs.copyFileSync(real, real + COPY_END, fs.constants.COPYFILE_EXCL);
    // The agent may have written to it in the meantime.
    if (fs.readFileSync(real, 'utf8') !== before) throw new CliError(file + ' changed just now. Try again.', 1);
  }
  const tmp = real + '.' + process.pid + '.agentlore.tmp';
  fs.writeFileSync(tmp, text, { mode });
  try { fs.renameSync(tmp, real); } catch (err) { fs.rmSync(tmp, { force: true }); throw new CliError(file + ' can\'t be changed right now (' + err.code + ').', 1); }
}

function change(id, entry, where) {
  const agent = agents(where).find((a) => a.id === id);
  if (!agent) throw new CliError('unknown agent "' + id + '". Use claude, claude-app, codex or cursor.', 2);
  let before = null;
  try { before = fs.readFileSync(agent.file, 'utf8'); } catch (err) { if (err.code !== 'ENOENT') throw new CliError(agent.file + ' can\'t be read (' + err.code + ').', 1); }
  const text = before ?? '';
  let after;
  if (agent.kind === 'json') {
    const data = readObject(text, agent.file);
    if (!entry && !data.mcpServers?.[NAME]) return { agent, changed: false };
    data.mcpServers = { ...data.mcpServers };
    if (entry) data.mcpServers[NAME] = id === 'claude' ? { type: 'stdio', ...entry } : entry;
    else delete data.mcpServers[NAME];
    after = JSON.stringify(data, null, indentOf(text)) + (before === null || text.endsWith('\n') ? '\n' : '');
  } else {
    const { eol, keep, ours } = tomlParts(text.replace(/^\uFEFF/, ''), agent.file);
    if (!entry && !ours.length) return { agent, changed: false };
    if (keep.some((l) => /^\s*mcp_servers\s*(?:=|\.\s*agentlore)/.test(l))) throw new CliError(agent.file + ' lists its servers in a way AgentLore can\'t change safely, so it was left alone.', 1);
    while (keep.length && !keep.at(-1).trim()) keep.pop();
    if (entry) keep.push(...(keep.length ? [''] : []), '[mcp_servers.' + NAME + ']', 'command = ' + tomlText(entry.command), 'args = [' + entry.args.map(tomlText).join(', ') + ']');
    after = keep.length ? keep.join(eol) + eol : '';
  }
  if (after !== text) save(agent.file, before, after);
  return { agent, changed: after !== text };
}

/** The agent uses the vault of the folder it works in, if that has one, and this one everywhere else. */
export function connectAgent(id, root, { start = starter(), ...where } = {}) {
  const { agent, changed } = change(id, { command: start.command, args: [...start.args, 'mcp', '--fallback', root] }, where);
  return { id, name: agent.name, file: agent.file, vault: root, changed, again: agent.again };
}

export function disconnectAgent(id, where = {}) {
  const { agent, changed } = change(id, null, where);
  return { id, name: agent.name, file: agent.file, changed };
}
