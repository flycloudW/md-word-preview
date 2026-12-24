---
name: md-word-preview
description: Open or work with the local Word Thesis Preview side-pane plugin for editing Markdown files, managing figure and paragraph modification tags, and rendering authentic Word/LibreOffice pagination previews.
---

# Word 论文预览 (md-word-preview)

This plugin provides an Antigravity side-pane UI (`sidecar://md-word-preview/word-preview/`) backed by the shared cross-platform `md-word-preview` core.

## Opening the side pane
Emit the one-click pill to open or toggle the side pane:

`[Word 论文预览](sidecar://md-word-preview/word-preview/)`

## Shared cross-ADE state & MCP
- State, custom presets, `figure-tags.json`, and `block-tags.json` are shared under `~/.md-word-preview` (configurable via `MD_WORD_PREVIEW_DATA_DIR`), so Antigravity, OpenAI Codex, VS Code, and Cursor stay automatically in sync without modifying `.md` files.
- Agents can call all 5 MCP tools (`open_in_preview`, `list_figure_tags`, `update_figure_tag`, `list_block_tags`, `update_block_tag`) to switch chapters or read/update figure and paragraph revision tags in real time.
