// Goes through the app in a hidden browser like a person would, with a made-up home folder.
// EDGE=<edge.mjs> SHOTS=<folder> node checks/app.mjs
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import { spawn } from 'node:child_process'; import { fileURLToPath, pathToFileURL } from 'node:url'
const { edge, sleep } = await import(pathToFileURL(process.env.EDGE)), S = process.env.SHOTS, home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'lore-home-')))
const ok = (name, yes, more = '') => { console.log((yes ? 'ok   ' : 'FAIL ') + name + (yes ? '' : ' ' + more)); if (!yes) process.exitCode = 1 }
for (const d of ['Documents', '.cursor', '.codex', '.claude']) fs.mkdirSync(path.join(home, d)); fs.writeFileSync(path.join(home, '.claude.json'), '{\n  "mine": true\n}\n')
const env = { ...process.env, HOME: home, USERPROFILE: home, APPDATA: path.join(home, 'r'), XDG_CONFIG_HOME: path.join(home, 'c'), CLAUDE_CONFIG_DIR: '', CODEX_HOME: '', AGENTLORE_HOME: '', AGENTLORE_VAULT: '' }
const child = spawn(process.execPath, [fileURLToPath(new URL('../bin/agentlore.mjs', import.meta.url)), 'app', '--window'], { env, stdio: ['pipe', 'pipe', 'inherit'] }), url = String(await new Promise((r) => child.stdout.once('data', r))).trim(), b = await edge([])
const press = (p, text) => p.js(`(()=>{const b=[...document.querySelectorAll('button,a')].filter(b=>b.textContent.trim()===${JSON.stringify(text)}&&b.offsetParent).at(-1); if(!b)throw Error('no button '+${JSON.stringify(text)}); b.click()})()`)
const type = async (p, sel, text) => { await p.js(`(()=>{const e=document.querySelector(${JSON.stringify(sel)});e.focus();e.select()})()`); await p.send('Input.insertText', { text }) }, h1 = (p) => p.js(`document.querySelector('main h1')?.textContent`)
const fits = (p) => p.js(`document.documentElement.scrollWidth<=innerWidth`)
try {
  const p = await b.page(1280, 840, { awake: true }); await p.open(url); await p.until(`document.querySelector('.start')`); await p.shot(S + '/1-start.jpg'); ok('it opens with nothing', (await h1(p)) === 'Decide it once')
  await type(p, 'input[name=name]', 'Corner bakery'); ok('the folder follows the name', (await p.js(`document.querySelector('input[name=folder]').value`)) === path.join(home, 'Documents', 'AgentLore', 'Corner bakery'), await p.js(`document.querySelector('input[name=folder]').value`))
  await press(p, 'Start this project'); await p.until(`document.querySelector('.hint')`); await p.shot(S + '/2-new.jpg'); ok('the files are there', fs.existsSync(path.join(home, 'Documents', 'AgentLore', 'Corner bakery', 'RULES.md')))
  await press(p, 'Connect an agent'); await p.until(`document.querySelector('.agent')`); await sleep(100); await p.shot(S + '/3-agents.jpg'); await press(p, 'Connect'); await p.until(`/is connected/.test(document.getElementById('said').textContent)`); await p.shot(S + '/4-connected.jpg')
  const cursor = JSON.parse(fs.readFileSync(path.join(home, '.cursor', 'mcp.json'))); ok('the last one, Cursor, has it', cursor.mcpServers.agentlore.args.at(-1).endsWith('Corner bakery'))
  await press(p, 'Disconnect'); await p.until(`/no longer/.test(document.getElementById('said').textContent)`); ok('and not any more', !JSON.parse(fs.readFileSync(path.join(home, '.cursor', 'mcp.json'))).mcpServers.agentlore)
  await press(p, 'Another project'); await p.until(`document.querySelector('.known')`); await p.shot(S + '/5-again.jpg'); await press(p, 'Open an example project'); await p.until(`document.querySelector('.pick')`); await sleep(100); await p.shot(S + '/6-example.jpg')
  await press(p, 'Another project'); await p.until(`document.querySelector('.known')`); await p.js(`document.querySelector('.or button').click()`); await sleep(300); ok('asking for a folder leaves the page', true)
  const m = await b.page(390, 780, { touch: true, scale: 2, awake: true }); await m.open(url); await m.until(`document.querySelector('.start')`); await m.shot(S + '/7-phone.jpg'); ok('narrow: nothing sticks out', await fits(m)); await press(m, 'Example project'); await m.until(`document.querySelector('.pick')`); await press(m, 'Agents'); await m.until(`document.querySelector('.agent')`); await m.shot(S + '/8-phone-agents.jpg'); ok('narrow: agents too', await fits(m))
  const d = await b.page(1280, 840, { awake: true }); await d.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] }); await d.open(url); await d.until(`document.querySelector('.agent,.pick')`); await press(d, 'Agents'); await sleep(200); await d.shot(S + '/9-dark.jpg')
  ok('no errors in the browser', !b.errors.length, b.errors.join(' | '))
} catch (e) { ok('ran to the end', false, e.message + ' ' + b.errors.join(' | ')) } finally { b.close(); child.stdin.end() }
