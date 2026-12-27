# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

## [0.2.0] - 2026-12-27

### Added
- `open`: the vault as an app in your browser. It starts with the next step from the log, the decisions that are still open and the ones that are settled. It follows the files while an agent writes, and you can write, settle and turn down decisions there. It answers only this computer, and only with the key in its address.
- `export`: the whole vault as one HTML file for reading, without a server. Common password and key shapes are taken out.
- `mark`: change where a decision stands, by its number, file name or title. Only the status line of the file changes.

### Fixed
- A decision saved with `--supersedes` now marks the older one as superseded. Before, both stayed accepted, so a context pack could hand an agent two answers to the same question. A proposal does not retire anything.
- Tests pass on macOS, where the temp folder is a link.
- A link to a file in a folder next to the vault with a similar name is no longer counted as inside the vault.

### Changed
- Link checks build their lookup table once, not once per link, which is faster in large vaults.

## [0.1.0] - 2026-12-25

### Added
- `init`: create a vault with `notes/`, `decisions/`, `journal/`, `RULES.md`, `INDEX.md` and `AGENTS.md`.
- `note`, `decide` and `log`: write notes, numbered decisions with status, and append-only daily journal entries.
- `search`: BM25 ranked full-text search with `tag:`, `type:`, `path:` and frontmatter filters, exact phrases and exclusions.
- `list`, `show` (with backlinks) and `status`.
- `context`: context packs for AI agents with a token budget and optional topic focus.
- `links` and `lint`: broken-link detection, orphan notes, frontmatter, date and secret checks.
- `mcp`: zero-dependency Model Context Protocol server with 8 tools and vault resources.
- `setup`: config snippets for Claude Code, Codex, Cursor and generic MCP clients.
- Secret redaction in every saved field for common API key, token and password shapes.
- `--json` output on every command and documented exit codes.
- Sample vault, test suite and GitHub Actions CI on Node.js 20, 22 and 24.
