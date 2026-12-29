# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

## [0.4.1] - 2026-12-29

- Changing a decision (accepting it, for example) right after opening a project could fail on Windows with "operation not permitted", after the app had stood still for two seconds. It was AgentLore itself that still had the note open for reading. Now it waits until that is done. It was rare, and the decision stayed as it was.

## [0.4.0] - 2026-12-28

- A big project opens much faster and takes less memory. The app now sends the list first, and the full text of a note when you open it.
- If a text takes a moment, the page says it is loading. If it does not arrive, it says so and has a button to try again.
- A note that a virus scanner or a sync program has open for a moment is now saved. Before, Windows refused about one save in 750 on our laptop, and a stray file stayed behind.
- On opening a project, the number next to "Problems" shows a moment after the list.
- A saved copy from `agentlore export` still has every text in it. What your agent reads is the same as before.

## [0.3.2] - 2026-12-28

- Much faster with thousands of notes. AgentLore keeps each note in memory and reads it again only when its file changed, so a change from another program still shows at the next look. It keeps about 200 MB of text at most.
- A first search, a first look and long link lists take less time too. Search results are the same as before.
- A damaged Codex settings file is now noticed: a header or an array that is not closed, a text in quotes that never ends, or a key without "=". The file is left alone and the line is named.
- A comment with three quotes in the Codex settings no longer makes AgentLore lose track of its own entry there.

## [0.3.1] - 2026-12-28

- AgentLore is an app you download and install (0.3.0 was never released), for Windows, Mac and Linux. It needs nothing else, no Node and no terminal.
- A first page: start a project, open one you have, or look around in an example. It remembers your projects.
- Connect Claude Code, the Claude app, Codex or Cursor with one click, and take them out again. Everything else in their settings stays as it is, and a copy of the old file is kept.
- `agentlore app`, `connect` and `disconnect` do the same from the terminal.
- `agentlore mcp --fallback DIR` uses the project of the folder an agent works in, and DIR if there is none.
- A document with thousands of open brackets no longer takes seconds to show.
- When the folder of a project is moved or deleted while AgentLore has it open, it says so. Before, a new note started a second, empty project in the old place.

## [0.2.0] - 2026-12-28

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
