// Does an update keep a project and its agents? Installs an old version for real, writes in it, connects three agents, puts the new version over it both ways a person can, and looks again.
// node checks/update.mjs <old setup.exe> <new setup.exe>. Windows only, made for GitHub's machines (.github/workflows/update.yml).
import fs from 'node:fs'; import path from 'node:path'; import { spawn, spawnSync } from 'node:child_process'
const say = (ok, t, more = '') => { console.log((ok ? 'ok   ' : 'FAIL ') + t, more); if (!ok) process.exitCode = 1 }, sleep = (ms) => new Promise((r) => setTimeout(r, ms))
if (!process.env.GITHUB_ACTIONS) { console.log('This installs the app. It only runs on GitHub.'); process.exit(1) }
const [was, now] = process.argv.slice(2).map((f) => path.resolve(f)), home = path.join(process.env.LOCALAPPDATA, 'AgentLore'), tool = path.join(home, 'agentlore.exe'), exe = path.join(home, 'agentlore-app.exe'), user = process.env.USERPROFILE
const run = (...a) => { const r = spawnSync(tool, a, { encoding: 'utf8' }); if (r.status) throw Error(`${a[0]}: ${r.stderr || r.error}`); return r.stdout }, shell = (c) => spawnSync('powershell', ['-NoProfile', '-Command', c], { encoding: 'utf8' }).stdout.trim()
const install = (f) => { const r = spawnSync(f, ['/S']); say(r.status === 0 && fs.existsSync(tool), 'installed ' + path.basename(f), run('--version').trim()) }
// The door into the window. GitHub's machine runs everything as administrator, and there WebView takes this setting only from the machine's own registry.
const port = 9302
shell(`New-Item -Force 'HKLM:\\Software\\Policies\\Microsoft\\Edge\\WebView2\\AdditionalBrowserArguments' | New-ItemProperty -Force -Name 'agentlore-app.exe' -Value '--remote-debugging-port=${port} --remote-allow-origins=*' | Out-Null`)

/** Opens the installed app, waits until the page has the text, and gives back the page. */
async function look(name, text, hash = '') {
  const app = spawn(exe); let page, ended = false, seen = ''; app.on('exit', () => { ended = true })
  for (let i = 0; i < 120 && !page; i++) { await sleep(500); page = await fetch(`http://127.0.0.1:${port}/json`).then((r) => r.json()).then((l) => l.find((t) => t.type === 'page' && t.url.startsWith('http://127.0.0.1'))).catch(() => null) }
  if (!page) throw Error('the window never answered')
  const ws = new WebSocket(page.webSocketDebuggerUrl); await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no }); let id = 0; const wait = new Map()
  ws.onmessage = (e) => { const m = JSON.parse(e.data); wait.get(m.id)?.(m); wait.delete(m.id) }
  const send = (method, params = {}) => new Promise((r) => { wait.set(++id, r); ws.send(JSON.stringify({ id, method, params })) }), js = async (expression) => (await send('Runtime.evaluate', { expression, returnByValue: true })).result.result?.value
  if (hash) { await sleep(1500); await js(`location.hash=${JSON.stringify(hash)};0`) }
  for (let i = 0; i < 100 && !seen.includes(text); i++) { await sleep(200); seen = await js('document.body.innerText') ?? '' }
  const shot = await send('Page.captureScreenshot', { format: 'png' }); fs.mkdirSync('out', { recursive: true }); fs.writeFileSync(`out/${name}.png`, Buffer.from(shot.result.data, 'base64'))
  say(seen.includes(text), `${name}: the window shows "${text}"`, seen.includes(text) ? '' : seen.slice(0, 300))
  spawnSync('taskkill', ['/PID', String(app.pid)]); for (let i = 0; i < 100 && !ended; i++) await sleep(100); say(ended, 'the window closes'); if (!ended) app.kill(); await sleep(2000)
}

const vault = path.join(user, 'Documents', 'Corner bakery Żółć'), codex = path.join(user, '.codex/config.toml'), claude = path.join(user, '.claude.json'), cursor = path.join(user, '.cursor/mcp.json'), files = [codex, claude, cursor], settings = () => files.map((f) => fs.readFileSync(f, 'utf8')).join('\n----\n')
/** Every file of the project with what is in it. */
const inside = () => JSON.stringify(fs.readdirSync(vault, { recursive: true }).map(String).filter((f) => fs.statSync(path.join(vault, f)).isFile()).sort().map((f) => [f, fs.readFileSync(path.join(vault, f), 'utf8')]))
/** Does what Codex does: reads its own settings, starts what is written there, and asks. */
const agent = (t) => {
  const text = fs.readFileSync(codex, 'utf8'), command = JSON.parse(/^command = (.*)$/m.exec(text)?.[1] ?? 'null'), args = JSON.parse(/^args = (.*)$/m.exec(text)?.[1] ?? '[]'); if (!command) return say(false, t, 'not connected')
  const r = spawnSync(command, args, { cwd: user, encoding: 'utf8', timeout: 30000, input: [{ method: 'initialize', params: { protocolVersion: '2025-06-18' } }, { method: 'tools/call', params: { name: 'lore_search', arguments: { query: 'cards' } } }].map((m, id) => JSON.stringify({ jsonrpc: '2.0', id, ...m }) + '\n').join('') })
  say(/Take cards at the counter/.test(r.stdout), t, /"version":"([^"]+)"/.exec(r.stdout)?.[1] ?? r.stderr)
}
try {
  fs.mkdirSync(path.dirname(codex), { recursive: true }); fs.mkdirSync(path.dirname(cursor), { recursive: true }); fs.writeFileSync(codex, '# mine\nmodel = "x"\n'); fs.writeFileSync(claude, '{\n  "mine": 1\n}\n'); fs.writeFileSync(cursor, '{\n  "mcpServers": {\n    "other": { "command": "other" }\n  }\n}\n')
  install(was); run('init', vault, '--name', 'Corner bakery'); run('decide', 'Take cards at the counter', '--why', 'Half the customers asked.', '--vault', vault); run('note', 'Flour', '--body', 'The mill in Willow Bay.', '--vault', vault); run('log', '--done', 'Asked the bank', '--vault', vault)
  for (const a of ['codex', 'claude', 'cursor']) run('connect', a, '--vault', vault)
  await look('before', 'Take cards at the counter', '#/decisions'); agent('an agent finds the decision with the old version'); const mine = inside(), linked = settings()

  // An agent is still at work while the update runs.
  const busy = spawn(tool, ['mcp', '--fallback', vault]); await sleep(1500); install(now); busy.kill()
  say(inside() === mine, 'straight over it: every file of the project is as it was'); say(settings() === linked, 'the three agents are still connected, their settings untouched'); agent('an agent finds the decision with the new version'); await look('after', 'Take cards at the counter', '#/decisions'); say(inside() === mine, 'looking at it changes no file')

  // The other way: the setup window offers to take the old version off first.
  spawnSync(path.join(home, 'uninstall.exe'), ['/S']); for (let i = 0; i < 200 && fs.existsSync(exe); i++) await sleep(100); await sleep(1500)
  say(!fs.existsSync(tool), 'taken off'); say(!settings().includes('agentlore'), 'no agent points at a program that is gone'); say(/# mine/.test(settings()) && /"other"/.test(settings()) && /"mine": 1/.test(settings()), 'what else is in their settings stays'); say(inside() === mine, 'the project is still there')
  install(now); await look('again', 'Take cards at the counter', '#/decisions'); say(files.every((f) => fs.readFileSync(f, 'utf8').includes('agentlore')), 'opened once, all three agents are connected again'); agent('and an agent finds the decision'); say(inside() === mine, 'every file of the project is as it was')
} catch (e) { say(false, e.message) }
process.exit()
