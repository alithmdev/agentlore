// Minimal Model Context Protocol server over stdio (newline-delimited JSON-RPC 2.0).
// Zero dependencies. Lets Claude Code, Codex, Cursor and other MCP clients use a vault.
import fs from 'node:fs';
import readline from 'node:readline';
import { listDocs, loadDoc, resolveDoc, safeJoin } from './vault.mjs';
import { searchDocs } from './search.mjs';
import { addNote, addDecision, appendLog } from './writes.mjs';
import { buildContext, vaultStats } from './context.mjs';
import { backlinks, checkLinks } from './links.mjs';
import { lintVault } from './lint.mjs';

export const PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];

const str = (description) => ({ type: 'string', description });

export const TOOLS = [
  {
    name: 'lore_context',
    description: 'Get a Markdown context pack: rules, decisions, recent journal and notes. Optionally focused on a query.',
    inputSchema: { type: 'object', properties: { query: str('Focus the pack on this topic'), budget: { type: 'number', description: 'Max approximate tokens' } } },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'lore_search',
    description: 'Ranked full-text search. Supports tag:x, type:decision, "exact phrase" and -excluded.',
    inputSchema: { type: 'object', properties: { query: str('Search query'), limit: { type: 'number', description: 'Max results (default 10)' } }, required: ['query'] },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'lore_read',
    description: 'Read one document by path, file name or title, with its backlinks and outgoing links.',
    inputSchema: { type: 'object', properties: { ref: str('Path, file name or title') }, required: ['ref'] },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'lore_list',
    description: 'List documents, optionally filtered by type (note, decision, journal) or tag.',
    inputSchema: { type: 'object', properties: { type: str('Filter by type'), tag: str('Filter by tag'), limit: { type: 'number' } } },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'lore_note',
    description: 'Save a note. Secrets that look like API keys or passwords are redacted.',
    inputSchema: { type: 'object', properties: { title: str('Note title'), body: str('Markdown body'), tags: { type: 'array', items: { type: 'string' } }, source: str('Who wrote it') }, required: ['title'] },
  },
  {
    name: 'lore_decide',
    description: 'Record a decision with the reason behind it.',
    inputSchema: { type: 'object', properties: { title: str('Decision title'), decision: str('What was decided'), why: str('Why'), status: str('proposed, accepted, rejected or superseded'), tags: { type: 'array', items: { type: 'string' } } }, required: ['title'] },
  },
  {
    name: 'lore_log',
    description: 'Append an entry to today\'s journal: what was done, why, evidence, and what is next.',
    inputSchema: { type: 'object', properties: { done: str('What was done'), source: str('Who did it'), why: str('Why'), evidence: str('Evidence'), next: str('Next step') }, required: ['done'] },
  },
  {
    name: 'lore_check',
    description: 'Check vault health: broken links, missing frontmatter, possible secrets, orphan notes.',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true },
  },
];

function summarize(docs) {
  return docs.map((d) => ({ path: d.path, title: d.title, type: d.kind, tags: d.tags, status: d.data.status || undefined }));
}

export function callTool(vault, name, a = {}) {
  switch (name) {
    case 'lore_context':
      return buildContext(vault, { query: a.query, budget: a.budget }).markdown;
    case 'lore_search': {
      if (!a.query) throw new Error('query is required');
      const hits = searchDocs(listDocs(vault), String(a.query), { limit: Number(a.limit) || 10 });
      return hits.map((h) => ({ path: h.doc.path, title: h.doc.title, type: h.doc.kind, tags: h.doc.tags, score: h.score, snippet: h.snippet }));
    }
    case 'lore_read': {
      const docs = listDocs(vault);
      const d = resolveDoc(vault, String(a.ref || ''), docs);
      if (!d) throw new Error('no document matches: ' + a.ref);
      return { path: d.path, frontmatter: d.data, content: d.text, ...backlinks(vault, docs, d.path) };
    }
    case 'lore_list': {
      let docs = listDocs(vault);
      if (a.type) docs = docs.filter((d) => d.kind === String(a.type).toLowerCase());
      if (a.tag) docs = docs.filter((d) => d.tags.includes(String(a.tag).toLowerCase()));
      return summarize(docs.slice(0, Number(a.limit) || 100));
    }
    case 'lore_note':
      return addNote(vault, a);
    case 'lore_decide':
      return addDecision(vault, a);
    case 'lore_log':
      return appendLog(vault, a);
    case 'lore_check': {
      const docs = listDocs(vault);
      return { ...lintVault(vault, docs), stats: vaultStats(vault, docs), linkCheck: checkLinks(vault, docs).broken.length };
    }
    default:
      throw Object.assign(new Error('unknown tool: ' + name), { code: -32602 });
  }
}

export function handleMessage(vault, msg, version) {
  const reply = (result) => ({ jsonrpc: '2.0', id: msg.id, result });
  const fail = (code, message) => ({ jsonrpc: '2.0', id: msg.id ?? null, error: { code, message } });
  switch (msg.method) {
    case 'initialize': {
      const want = msg.params && msg.params.protocolVersion;
      return reply({
        protocolVersion: PROTOCOL_VERSIONS.includes(want) ? want : PROTOCOL_VERSIONS[0],
        capabilities: { tools: { listChanged: false }, resources: { listChanged: false } },
        serverInfo: { name: 'agentlore', version },
        instructions: 'Call lore_context at the start of a session. Use lore_search before asking something that may already be recorded. Save new knowledge with lore_note, lore_decide and lore_log.',
      });
    }
    case 'ping':
      return reply({});
    case 'tools/list':
      return reply({ tools: TOOLS });
    case 'tools/call': {
      const { name, arguments: args } = msg.params || {};
      if (!TOOLS.some((t) => t.name === name)) return fail(-32602, 'unknown tool: ' + name);
      try {
        const out = callTool(vault, name, args || {});
        const text = typeof out === 'string' ? out : JSON.stringify(out, null, 2);
        return reply({ content: [{ type: 'text', text }] });
      } catch (err) {
        return reply({ content: [{ type: 'text', text: 'Error: ' + err.message }], isError: true });
      }
    }
    case 'resources/list': {
      const resources = listDocs(vault).map((d) => ({ uri: 'agentlore:///' + d.path, name: d.path, title: d.title, mimeType: 'text/markdown' }));
      return reply({ resources });
    }
    case 'resources/read': {
      const uri = (msg.params && msg.params.uri) || '';
      const rel = decodeURIComponent(uri.replace(/^agentlore:\/\/\/?/, ''));
      try {
        const abs = safeJoin(vault, rel);
        if (!fs.existsSync(abs)) return fail(-32002, 'resource not found: ' + uri);
        return reply({ contents: [{ uri, mimeType: 'text/markdown', text: loadDoc(vault, abs).text }] });
      } catch {
        return fail(-32002, 'resource not found: ' + uri);
      }
    }
    default:
      if (msg.id === undefined) return null; // notification
      return fail(-32601, 'method not found: ' + msg.method);
  }
}

export function serveMcp(vault, version, { input = process.stdin, output = process.stdout } = {}) {
  const rl = readline.createInterface({ input, crlfDelay: Infinity });
  rl.on('line', (line) => {
    if (!line.trim()) return;
    let msg;
    try { msg = JSON.parse(line); } catch {
      output.write(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } }) + '\n');
      return;
    }
    const messages = Array.isArray(msg) ? msg : [msg];
    for (const m of messages) {
      const res = handleMessage(vault, m, version);
      if (res && m.id !== undefined) output.write(JSON.stringify(res) + '\n');
    }
  });
  return new Promise((resolve) => rl.on('close', resolve));
}
