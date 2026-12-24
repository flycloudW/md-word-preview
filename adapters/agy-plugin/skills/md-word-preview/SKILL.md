---
name: md-word-preview
description: Open or work with the local PaperPane side-pane plugin (md-word-preview) for editing Markdown (.md), LaTeX (.tex), and Word (.docx) papers, managing figure/paragraph revision tags, dispatching 1-to-1 subagent revision proposals, and rendering authentic Word/LibreOffice/XeLaTeX pagination previews.
---

# PaperPane 论文侧栏 (`md-word-preview`)

This plugin provides the Antigravity side-pane UI (`sidecar://md-word-preview/word-preview/`) for **PaperPane**, backed by the shared cross-platform core.

## Opening the side pane
Emit the one-click pill to open or toggle the side pane:

`[PaperPane 论文侧栏](sidecar://md-word-preview/word-preview/)`

## Shared cross-ADE state & MCP
- State, custom presets (Word/LaTeX/text specs), `figure-tags.json`, `block-tags.json`, `proposals.json` (staged 1-to-1 subagent proposals), and the `history/` pre-AI snapshot vault (text + binary `.docx`) are shared under `~/.md-word-preview` (configurable via `MD_WORD_PREVIEW_DATA_DIR`), so Antigravity, OpenAI Codex, VS Code, and Cursor stay automatically in sync without modifying `.md`, `.tex`, or `.docx` files.
- Agents can call all 14 MCP tools (`open_in_preview`, `list_figure_tags`, `update_figure_tag`, `list_block_tags`, `update_block_tag`, `create_snapshot`, `list_history`, `read_docx_blocks`, `patch_docx_block`, `apply_format_spec_to_docx`, `list_revision_queue`, `submit_revision_proposal`, `list_proposals`, `reply_proposal_feedback`) to switch chapters, back up files before AI edits (`source="pre_ai"`), surgically edit/format `.docx` paragraphs, or dispatch parallel 1-to-1 subagents that stage non-destructive proposals for in-place human review.
