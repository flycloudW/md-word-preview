---
name: md-word-preview
description: Open or work with the local Word Thesis Preview side-pane plugin for editing Markdown files, managing figure modification tags, and rendering authentic Word/LibreOffice pagination previews.
---

# Word 论文预览 (md-word-preview)

This plugin provides an Antigravity side-pane UI (`sidecar://md-word-preview/word-preview/`) backed by the shared cross-platform `md-word-preview` core.

## Opening the side pane
Emit the one-click pill to open or toggle the side pane:

`[Word 论文预览](sidecar://md-word-preview/word-preview/)`

## Shared cross-ADE state & MCP
- State, custom presets, and `figure-tags.json` are shared under `~/.md-word-preview` (configurable via `MD_WORD_PREVIEW_DATA_DIR`), so Antigravity, OpenAI Codex, VS Code, and Cursor stay automatically in sync.
- Agents can call MCP tools `open_in_preview`, `list_figure_tags`, and `update_figure_tag` to switch chapters or update figure status in real time.
