// Command-line interface: argument parsing, output formatting, and exit codes.
//
// Exit codes: 0 success, 1 the command ran but found a problem (broken links,
// lint errors, no search results, missing document), 2 usage error.
import fs from 'node:fs';
import path from 'node:path';
import { CliError, slugify } from './core.mjs';
import { findVaultRoot, listDocs, loadVault, resolveDoc } from './vault.mjs';
import { searchDocs } from './search.mjs';
import { addDecision, addNote, appendLog, initVault, setDecisionStatus } from './writes.mjs';
import { buildContext, setupSnippet, vaultStats } from './context.mjs';
import { backlinks, checkLinks } from './links.mjs';
import { lintVault } from './lint.mjs';
import { serveMcp } from './mcp.mjs';
import { exportPage, openViewer } from './viewer.mjs';
import { agentStates, connectAgent, disconnectAgent } from './connect.mjs';
import { recent, remember, rest, wake } from './home.mjs';
import { VERSION } from './files.mjs';

export { VERSION };

const BOOL = new Set(['json', 'help', 'version', 'force', 'full', 'strict', 'orphans', 'stdin', 'browser', 'window', 'all', 'keep']);
const ALIAS = { h: 'help', v: 'version', t: 'tags', n: 'limit', q: 'query', s: 'source' };

export function parseArgs(argv) {
  const opts = {};
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') { positional.push(...argv.slice(i + 1)); break; }
    if (a.startsWith('--') && a.length > 2) {
      let key = a.slice(2);
      let value;
      const eq = key.indexOf('=');
      if (eq !== -1) { value = key.slice(eq + 1); key = key.slice(0, eq); }
      let neg = false;
      if (key.startsWith('no-') && BOOL.has(key.slice(3))) { neg = true; key = key.slice(3); }
      if (BOOL.has(key)) { opts[key] = value === undefined ? !neg : value !== 'false'; continue; }
      if (value === undefined) {
        value = argv[i + 1];
        if (value === undefined || (value.startsWith('--') && value.length > 2)) throw new CliError('option --' + key + ' needs a value', 2);
        i++;
      }
      if (key === 'tag' || key === 'tags') opts.tags = [].concat(opts.tags || [], value);
      else opts[key] = value;
      continue;
    }
    if (/^-[A-Za-z]$/.test(a)) {
      const key = ALIAS[a[1]];
      if (!key) throw new CliError('unknown option ' + a, 2);
      if (BOOL.has(key)) { opts[key] = true; continue; }
      const value = argv[++i];
      if (value === undefined) throw new CliError('option ' + a + ' needs a value', 2);
      if (key === 'tags') opts.tags = [].concat(opts.tags || [], value);
      else opts[key] = value;
      continue;
    }
    positional.push(a);
  }
  return { opts, positional };
}

const HELP = [
  'agentlore ' + VERSION + ' - local-first Markdown knowledge base and memory for AI agents',
  '',
  'Usage: agentlore <command> [options]',
  '',
  'Vault',
  '  init [dir] [--name N]            Create a new vault (default: current folder)',
  '  status                           Show where the vault is and what it contains',
  '',
  'Write',
  '  note <title> [--body T] [--tags a,b] [--source S]',
  '                                   Save a note in notes/',
  '  decide <title> [--decision T] [--why T] [--alternatives T]',
  '                 [--status proposed|accepted|rejected|superseded] [--supersedes REF]',
  '                                   Record a decision in decisions/',
  '  mark <decision> --status S       Change a decision to proposed, accepted, rejected',
  '                                   or superseded (by number, file name or title)',
  '  log --done T [--source S] [--why T] [--evidence T] [--next T]',
  '                                   Append to today\'s journal',
  '',
  'See',
  '  app                              Open AgentLore: choose or make a project, connect agents',
  '  open [--port N] [--no-browser]   Open the vault as an app in your browser. It updates',
  '                                   while an agent writes and stays on this computer',
  '  export [--out FILE]              Save the vault as one HTML file you can hand to someone',
  '',
  'Read',
  '  search <query> [--tag T] [--type T] [--limit N]',
  '                                   Ranked full-text search. Query syntax:',
  '                                   tag:db  type:decision  "exact phrase"  -excluded',
  '  list [--type T] [--tag T] [--limit N]',
  '                                   List documents',
  '  show <path|title>                Print a document with its backlinks',
  '  context [--query Q] [--budget N] [--days N] [--full] [--out FILE]',
  '                                   Build a context pack for an AI agent',
  '',
  'Check',
  '  links [--orphans]                Find broken links (and optionally orphan notes)',
  '  lint [--strict]                  Check frontmatter, links, secrets and more',
  '',
  'Agents',
  '  connect <claude|claude-app|codex|cursor>',
  '                                   Add this vault to the settings of an agent',
  '  disconnect <agent> | --all       Take it out again',
  '  mcp [--fallback DIR]             Run a Model Context Protocol server on stdio. It uses the',
  '                                   vault of the current folder, or DIR if there is none',
  '  setup <claude|codex|cursor|mcp|agents-md>',
  '                                   Print config that connects an agent to this vault',
  '',
  'Global options',
  '  --vault DIR     Use this vault instead of searching parent folders',
  '  --json          Print machine-readable JSON',
  '  -h, --help      Show help (use "agentlore <command> --help" for one command)',
  '  -v, --version   Show the version',
  '',
  'Environment',
  '  AGENTLORE_VAULT Path to the vault to use',
  '',
  'Docs: https://github.com/alithmdev/agentlore',
].join('\n');

const COMMAND_HELP = {
  search: ['agentlore search <query> [--tag T] [--type T] [--limit N] [--json]', '', 'Examples:', '  agentlore search "database migration"', '  agentlore search "tag:auth type:decision"', '  agentlore search \'cache -redis "write through"\''].join('\n'),
  context: ['agentlore context [--query Q] [--budget N] [--days N] [--full] [--out FILE] [--json]', '', '  --budget N   approximate token budget (default from config, 4000)', '  --days N     journal days to include (default 3)', '  --full       include full documents instead of trimmed ones', '  --out FILE   write the pack to a file'].join('\n'),
  log: 'agentlore log --done "what was done" [--source agent] [--why ...] [--evidence ...] [--next ...] [--json]',
  mcp: ['agentlore mcp [--vault DIR]', '', 'Speaks MCP (JSON-RPC 2.0, newline-delimited) on stdin/stdout.', 'Tools: lore_context, lore_search, lore_read, lore_list, lore_note, lore_decide, lore_log, lore_check.'].join('\n'),
};

function readStdin() {
  try {
    if (process.stdin.isTTY) return '';
    return fs.readFileSync(0, 'utf8');
  } catch { return ''; }
}

function out(opts, data, text) {
  if (opts.json) process.stdout.write(JSON.stringify(data, null, 2) + '\n');
  else process.stdout.write(text.endsWith('\n') || text === '' ? text : text + '\n');
}

function getVault(opts) {
  if (opts.vault) return loadVault(opts.vault);
  return loadVault();
}

function plural(n, word) { return n + ' ' + word + (n === 1 ? '' : 's'); }

const commands = {
  init(positional, opts) {
    const res = initVault(positional[0] || '.', { name: opts.name, force: !!opts.force });
    out(opts, res, 'Created vault "' + res.name + '" at ' + res.root + '\n' +
      res.created.map((f) => '  + ' + f).join('\n') + '\n\nNext:\n  agentlore note "My first note" --body "Hello"\n  agentlore context');
    return 0;
  },

  status(_p, opts) {
    const vault = getVault(opts);
    const s = vaultStats(vault);
    const kinds = Object.entries(s.byKind).map(([k, n]) => k + ' ' + n).join(', ') || 'none';
    const tags = Object.entries(s.tags).slice(0, 8).map(([t, n]) => t + ' (' + n + ')').join(', ') || 'none';
    out(opts, s, 'Vault:     ' + s.name + '\nRoot:      ' + s.root + '\nDocuments: ' + s.documents + ' (' + kinds + ')\nWords:     ' + s.words + '\nTop tags:  ' + tags);
    return 0;
  },

  note(positional, opts) {
    const vault = getVault(opts);
    const title = positional.join(' ') || opts.title;
    let body = opts.body;
    if (body === undefined && (opts.stdin || !process.stdin.isTTY)) body = readStdin();
    const res = addNote(vault, { title, body, tags: opts.tags, source: opts.source, project: opts.project });
    const warn = res.redacted ? '\n  note: redacted ' + plural(res.redacted, 'possible secret') : '';
    out(opts, res, 'Saved note ' + res.path + warn);
    return 0;
  },

  decide(positional, opts) {
    const vault = getVault(opts);
    const res = addDecision(vault, {
      title: positional.join(' ') || opts.title, decision: opts.decision, why: opts.why, alternatives: opts.alternatives,
      status: opts.status || 'accepted', tags: opts.tags, source: opts.source, supersedes: opts.supersedes,
    });
    const warn = res.redacted ? '\n  note: redacted ' + plural(res.redacted, 'possible secret') : '';
    out(opts, res, 'Saved decision ' + res.path + ' (' + res.status + ')' + (res.replaced ? '\n  ' + res.replaced + ' is now superseded' : '') + warn);
    return 0;
  },

  mark(positional, opts) {
    const vault = getVault(opts);
    const ref = positional.join(' ');
    if (!ref || !opts.status) throw new CliError('mark needs a decision and a status: agentlore mark 3 --status accepted', 2);
    const res = setDecisionStatus(vault, ref, opts.status);
    out(opts, res, res.changed ? res.path + ': ' + res.before + ' -> ' + res.status : res.path + ' is already ' + res.status);
    return 0;
  },

  async open(_p, opts) {
    const vault = getVault(opts);
    const view = await openViewer(vault, VERSION, { port: opts.port, browser: opts.browser !== false });
    out(opts, { url: view.url, root: vault.root }, 'AgentLore is open at ' + view.url + '\nOnly this computer can reach it. Press Ctrl+C to close it.');
    await view.closed;
    return 0;
  },

  async app(_p, opts) {
    const last = opts.vault ? loadVault(opts.vault) : (() => { const r = recent()[0]; try { return r && r.here ? loadVault(r.root) : null; } catch { return null; } })();
    if (last) remember(last);
    wake((id, root) => connectAgent(id, root));
    const view = await openViewer(last, VERSION, { port: opts.port, browser: opts.browser !== false && !opts.window, app: true, inWindow: !!opts.window });
    if (opts.window) { // the window of the installed app holds the other end: when it is gone, so are we
      process.stdin.resume();
      const stop = () => process.exit(0);
      process.stdin.on('end', stop).on('close', stop).on('error', stop);
    }
    out(opts.window ? { json: false } : opts, { url: view.url }, opts.window ? view.url : 'AgentLore is open at ' + view.url + '\nOnly this computer can reach it. Press Ctrl+C to close it.');
    await view.closed;
    return 0;
  },

  connect(positional, opts) {
    const vault = getVault(opts);
    if (!positional[0]) {
      const list = agentStates();
      out(opts, list, list.map((a) => a.id.padEnd(11) + (a.connected ? 'connected to ' + (a.vault || 'another start command') : a.found ? 'not connected' : 'not found on this computer')).join('\n') + '\n\nConnect one with: agentlore connect <name>');
      return 0;
    }
    const res = connectAgent(positional[0].toLowerCase(), vault.root);
    out(opts, res, res.name + ' now uses ' + res.vault + '\n  changed: ' + res.file + '\n  ' + res.again);
    return 0;
  },

  disconnect(positional, opts) {
    const ids = opts.all ? agentStates().filter((a) => a.connected).map((a) => a.id) : positional.slice(0, 1);
    if (!ids.length && !opts.all) throw new CliError('disconnect needs a name: claude, claude-app, codex, cursor, or --all', 2);
    if (opts.keep) rest(agentStates());
    const done = ids.map((id) => disconnectAgent(id.toLowerCase()));
    out(opts, done, done.length ? done.map((d) => d.name + (d.changed ? ' no longer uses AgentLore' : ' was not connected')).join('\n') : 'No agent was connected.');
    return 0;
  },

  export(_p, opts) {
    const vault = getVault(opts);
    const file = path.resolve(opts.out || slugify(vault.config.name) + '.html');
    const page = exportPage(vault, VERSION);
    fs.writeFileSync(file, page.html);
    const warn = page.redacted ? '\n  note: redacted ' + plural(page.redacted, 'possible secret') : '';
    out(opts, { path: file, documents: page.documents, redacted: page.redacted }, 'Saved ' + plural(page.documents, 'document') + ' to ' + file + warn + '\n  Everything in the vault is in this file. Read it before you share it.');
    return 0;
  },

  log(_p, opts) {
    const vault = getVault(opts);
    const res = appendLog(vault, { source: opts.source, done: opts.done, why: opts.why, evidence: opts.evidence, next: opts.next, project: opts.project });
    const warn = res.redacted ? '\n  note: redacted ' + plural(res.redacted, 'possible secret') : '';
    out(opts, res, 'Logged to ' + res.path + ' at ' + res.time + warn);
    return 0;
  },

  search(positional, opts) {
    const vault = getVault(opts);
    let query = positional.join(' ') || opts.query || '';
    for (const t of opts.tags || []) query += ' tag:' + t;
    if (opts.type) query += ' type:' + opts.type;
    if (!query.trim()) throw new CliError('search needs a query: agentlore search <words>', 2);
    const limit = Number(opts.limit) > 0 ? Number(opts.limit) : 10;
    const hits = searchDocs(listDocs(vault), query, { limit });
    const data = { query, count: hits.length, results: hits.map((h) => ({ path: h.doc.path, title: h.doc.title, type: h.doc.kind, tags: h.doc.tags, score: h.score, snippet: h.snippet })) };
    const text = hits.length
      ? hits.map((h, i) => (i + 1) + '. ' + h.doc.title + '  [' + h.doc.kind + ']\n   ' + h.doc.path + (h.score ? '  score ' + h.score : '') + '\n   ' + h.snippet).join('\n')
      : 'No results for: ' + query;
    out(opts, data, text);
    return hits.length ? 0 : 1;
  },

  list(_p, opts) {
    const vault = getVault(opts);
    let docs = listDocs(vault);
    if (opts.type) docs = docs.filter((d) => d.kind === String(opts.type).toLowerCase());
    const tagList = (opts.tags || []).flatMap((t) => String(t).split(',')).map((t) => t.trim().toLowerCase()).filter(Boolean);
    if (tagList.length) docs = docs.filter((d) => tagList.every((t) => d.tags.includes(t)));
    if (Number(opts.limit) > 0) docs = docs.slice(0, Number(opts.limit));
    const data = docs.map((d) => ({ path: d.path, title: d.title, type: d.kind, tags: d.tags, status: d.data.status || undefined }));
    const width = Math.max(0, ...docs.map((d) => d.path.length));
    const text = docs.length ? docs.map((d) => d.path.padEnd(width) + '  ' + d.kind.padEnd(8) + '  ' + d.title + (d.tags.length ? '  #' + d.tags.join(' #') : '')).join('\n') : 'No documents.';
    out(opts, { count: data.length, documents: data }, text);
    return 0;
  },

  show(positional, opts) {
    const vault = getVault(opts);
    const ref = positional.join(' ');
    if (!ref) throw new CliError('show needs a path or title: agentlore show <path|title>', 2);
    const docs = listDocs(vault);
    const d = resolveDoc(vault, ref, docs);
    if (!d) {
      if (opts.json) process.stdout.write(JSON.stringify({ error: 'not found', ref }, null, 2) + '\n');
      else process.stderr.write('agentlore: no document matches "' + ref + '"\n');
      return 1;
    }
    const links = backlinks(vault, docs, d.path);
    const data = { path: d.path, title: d.title, type: d.kind, frontmatter: d.data, content: d.text, ...links };
    let text = d.text.trimEnd() + '\n';
    if (links.backlinks.length) text += '\n---\nBacklinks: ' + links.backlinks.map((b) => b.from).join(', ') + '\n';
    if (links.outgoing.length) text += (links.backlinks.length ? '' : '\n---\n') + 'Links to: ' + links.outgoing.join(', ') + '\n';
    out(opts, data, text);
    return 0;
  },

  context(_p, opts) {
    const vault = getVault(opts);
    const res = buildContext(vault, { query: opts.query, budget: opts.budget, days: opts.days, full: !!opts.full });
    if (opts.out) {
      fs.writeFileSync(path.resolve(opts.out), opts.json ? JSON.stringify(res, null, 2) + '\n' : res.markdown);
      if (!opts.json) process.stdout.write('Wrote context pack to ' + opts.out + ' (about ' + res.estimatedTokens + ' tokens, ' + plural(res.included.length, 'document') + ')\n');
      else process.stdout.write(JSON.stringify({ ...res, out: opts.out }, null, 2) + '\n');
      return 0;
    }
    out(opts, res, res.markdown);
    return 0;
  },

  links(_p, opts) {
    const vault = getVault(opts);
    const res = checkLinks(vault, listDocs(vault));
    let text = res.broken.length
      ? res.broken.map((b) => 'BROKEN  ' + b.from + ':' + b.line + '  -> ' + b.target).join('\n') + '\n\n' + plural(res.broken.length, 'broken link') + ' out of ' + res.total
      : 'All ' + plural(res.total, 'link') + ' resolve.';
    if (opts.orphans) text += '\n' + (res.orphans.length ? 'Orphans:\n' + res.orphans.map((o) => '  ' + o).join('\n') : 'No orphan documents.');
    out(opts, res, text);
    return res.broken.length ? 1 : 0;
  },

  lint(_p, opts) {
    const vault = getVault(opts);
    const res = lintVault(vault, listDocs(vault));
    const lines = res.issues.map((i) => i.level.toUpperCase().padEnd(5) + '  ' + i.file + (i.line ? ':' + i.line : '') + '  [' + i.rule + '] ' + i.message);
    const summary = plural(res.documents, 'document') + ' checked: ' + res.counts.error + ' error(s), ' + res.counts.warn + ' warning(s), ' + res.counts.info + ' info';
    out(opts, res, (lines.length ? lines.join('\n') + '\n\n' : '') + summary);
    if (res.counts.error) return 1;
    if (opts.strict && res.counts.warn) return 1;
    return 0;
  },

  async mcp(_p, opts) {
    const own = !opts.vault && opts.fallback ? findVaultRoot() : null;
    const vault = opts.vault || !opts.fallback ? getVault(opts) : loadVault(own || opts.fallback);
    await serveMcp(vault, VERSION);
    return 0;
  },

  setup(positional, opts) {
    const vault = getVault(opts);
    const tool = (positional[0] || '').toLowerCase();
    const snip = setupSnippet(vault, tool);
    if (!snip) throw new CliError('setup needs a target: claude, codex, cursor, mcp or agents-md', 2);
    out(opts, snip, '# Add to ' + snip.file + '\n' + snip.content.trimEnd());
    return 0;
  },
};

commands.decision = commands.decide;

export async function main(argv) {
  let parsed;
  try {
    parsed = parseArgs(argv);
  } catch (err) {
    process.stderr.write('agentlore: ' + err.message + '\n');
    return err.exitCode || 2;
  }
  const { opts, positional } = parsed;
  const cmd = positional.shift();

  if (opts.version || cmd === 'version') { process.stdout.write(VERSION + '\n'); return 0; }
  if (!cmd || cmd === 'help') {
    const topic = positional[0];
    process.stdout.write((topic && COMMAND_HELP[topic] ? COMMAND_HELP[topic] : HELP) + '\n');
    return 0;
  }
  if (opts.help) {
    process.stdout.write((COMMAND_HELP[cmd] || HELP) + '\n');
    return 0;
  }
  const fn = commands[cmd];
  if (!fn) {
    process.stderr.write('agentlore: unknown command "' + cmd + '". Run "agentlore --help" to see commands.\n');
    return 2;
  }
  try {
    return await fn(positional, opts);
  } catch (err) {
    if (err instanceof CliError) {
      if (opts.json) process.stdout.write(JSON.stringify({ error: err.message }, null, 2) + '\n');
      else process.stderr.write('agentlore: ' + err.message + '\n');
      return err.exitCode;
    }
    process.stderr.write('agentlore: ' + (err && err.message ? err.message : String(err)) + '\n');
    return 1;
  }
}
