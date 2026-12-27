// Makes AgentLore one program that needs no Node on the computer: all source files in one, put into Node itself
// (https://nodejs.org/api/single-executable-applications.html). node desktop/engine.mjs [universal]
import crypto from 'node:crypto'; import fs from 'node:fs'; import path from 'node:path'; import { execFileSync } from 'node:child_process'; import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'; import { inject } from 'postject'
import { exampleFiles, pageFile, VERSION } from '../src/files.mjs'
const here = path.dirname(fileURLToPath(import.meta.url)), at = (...p) => path.join(here, ...p), run = (cmd, ...args) => execFileSync(cmd, args, { stdio: ['ignore', 'pipe', 'inherit'] }).toString(), mac = process.platform === 'darwin', win = process.platform === 'win32'
fs.mkdirSync(at('bin'), { recursive: true })
await build({ entryPoints: [at('../bin/agentlore.mjs')], outfile: at('bin/agentlore.cjs'), bundle: true, platform: 'node', target: 'node24', format: 'cjs', logLevel: 'warning',
  define: { 'import.meta.url': '"file:///agentlore"', __PACKED__: JSON.stringify({ version: VERSION, page: Object.fromEntries(['page.html', 'style.css', 'app.js'].map((f) => [f, pageFile(f)])), example: exampleFiles() }) } })
fs.writeFileSync(at('bin/sea.json'), JSON.stringify({ main: at('bin/agentlore.cjs'), output: at('bin/agentlore.blob'), disableExperimentalSEAWarning: true, useSnapshot: false, useCodeCache: false }))
run(process.execPath, '--experimental-sea-config', at('bin/sea.json'))

async function make(node, triple) {
  const out = at('bin', `agentlore-${triple}${win ? '.exe' : ''}`); fs.rmSync(out, { force: true }); fs.copyFileSync(node, out); fs.chmodSync(out, 0o755)
  if (mac) run('codesign', '--remove-signature', out)
  if (win) { const kits = 'C:/Program Files (x86)/Windows Kits/10/bin', tool = fs.existsSync(kits) && fs.readdirSync(kits).sort().reverse().map((v) => path.join(kits, v, 'x64/signtool.exe')).find((f) => fs.existsSync(f)); if (tool) run(tool, 'remove', '/s', out); else console.log('no signtool here: the old signature of Node stays in, broken') } // changed, so its signature would no longer be true
  await inject(out, 'NODE_SEA_BLOB', fs.readFileSync(at('bin/agentlore.blob')), { sentinelFuse: 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2', ...(mac ? { machoSegmentName: 'NODE_SEA' } : {}) })
  if (mac) run('codesign', '--sign', '-', out)
  return out
}
const triple = { 'win32-x64': 'x86_64-pc-windows-msvc', 'linux-x64': 'x86_64-unknown-linux-gnu', 'darwin-arm64': 'aarch64-apple-darwin', 'darwin-x64': 'x86_64-apple-darwin' }[process.platform + '-' + process.arch]
const own = await make(process.execPath, triple), said = run(own, '--version').trim(); if (said !== VERSION) throw Error('it says ' + said)
fs.copyFileSync([path.join(path.dirname(process.execPath), 'LICENSE'), path.join(path.dirname(process.execPath), '..', 'LICENSE')].find((f) => fs.existsSync(f)), at('bin/NODE-LICENSE.txt'))
if (mac && process.argv[2] === 'universal') { // the other kind of Mac: the same Node version from nodejs.org, checked against its list of sums
  const arch = process.arch === 'arm64' ? 'x64' : 'arm64', name = `node-${process.version}-darwin-${arch}`, base = `https://nodejs.org/dist/${process.version}/`, get = async (f) => { const r = await fetch(base + f); if (!r.ok) throw Error(f + ' ' + r.status); return Buffer.from(await r.arrayBuffer()) }
  const pack = await get(name + '.tar.gz'), sum = new RegExp(`^([0-9a-f]{64})  ${name.replaceAll('.', '\\.')}\\.tar\\.gz$`, 'm').exec((await get('SHASUMS256.txt')).toString())?.[1]; if (crypto.createHash('sha256').update(pack).digest('hex') !== sum) throw Error('the download of Node is not what nodejs.org lists')
  fs.writeFileSync(at('bin/node.tar.gz'), pack); run('tar', '-xzf', at('bin/node.tar.gz'), '-C', at('bin'))
  const other = await make(at('bin', name, 'bin/node'), arch === 'x64' ? 'x86_64-apple-darwin' : 'aarch64-apple-darwin'), both = at('bin/agentlore-universal-apple-darwin'); run('lipo', '-create', '-output', both, own, other); run('codesign', '--force', '--sign', '-', both); console.log(run('lipo', '-archs', both).trim())
}
console.log('AgentLore', said, 'as one program,', Math.round(fs.statSync(own).size / 1e6), 'MB')
