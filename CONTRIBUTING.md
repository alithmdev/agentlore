# Contributing

Thanks for helping improve agentlore.

## Setup

```bash
git clone https://github.com/AiBuildsAi/agentlore.git
cd agentlore
npm test
```

There are no dependencies to install. You only need Node.js 20 or newer.

## Guidelines

- Keep it dependency-free. Use the Node.js standard library.
- Add or update tests for every behavior change. Tests live in `test/` and use `node:test`. Shared helpers live in `support/`, because the runner counts every file in `test/` as a test.
- Keep command output stable and keep `--json` output machine-readable.
- Never commit real secrets, personal data or private vault contents. Use made-up examples.
- Update `README.md` and `CHANGELOG.md` when behavior changes.

## Pull requests

1. Create a branch from `main`.
2. Make your change and run `npm test` and `npm run check`.
3. Open a pull request that explains the problem and the fix.

## Reporting bugs

Open an issue with the command you ran, what you expected, what happened, and your Node.js version (`node --version`).
