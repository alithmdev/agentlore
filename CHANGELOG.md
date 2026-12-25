# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

## [0.1.0] - 2026-12-23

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
