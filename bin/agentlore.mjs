#!/usr/bin/env node
import { main } from '../src/cli.mjs';

main(process.argv.slice(2)).then(
  (code) => { process.exitCode = code; },
  (err) => {
    process.stderr.write(`agentlore: ${err && err.message ? err.message : String(err)}\n`);
    process.exitCode = 1;
  },
);
