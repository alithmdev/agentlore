import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const BIN = path.join(ROOT, 'bin', 'agentlore.mjs');

/** Resolved, because the macOS temp folder is a symlink and process.cwd() reports the real path. */
export function tmpDir(prefix = 'agentlore-') {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

/** Run the CLI. Returns { code, stdout, stderr, json }. */
export function run(args, { cwd, input, env = {} } = {}) {
  const res = spawnSync(process.execPath, [BIN, ...args], {
    cwd,
    input,
    encoding: 'utf8',
    env: { ...process.env, AGENTLORE_VAULT: '', ...env },
  });
  let json;
  try { json = JSON.parse(res.stdout); } catch { json = undefined; }
  return { code: res.status, stdout: res.stdout, stderr: res.stderr, json };
}

export function freshVault() {
  const dir = tmpDir();
  const r = run(['init', dir, '--name', 'test-vault']);
  if (r.code !== 0) throw new Error('init failed: ' + r.stderr);
  return dir;
}
