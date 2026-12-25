---
name: md-word-preview
description: Open or work with the local PaperPane side-pane plugin (md-word-preview) for editing Markdown (.md), LaTeX (.tex), and Word (.docx) papers, managing figure/paragraph revision tags, staging non-destructive in-place revision proposals from both the main agent and 1-to-1 subagents, and rendering authentic Word/LibreOffice/XeLaTeX pagination previews.
---

# PaperPane 论文侧栏 (`md-word-preview`)

This plugin provides the Antigravity side-pane UI (`sidecar://md-word-preview/word-preview/`) for **PaperPane**, backed by the shared cross-platform core.

## Opening the side pane
Emit the one-click pill to open or toggle the side pane:

`[PaperPane 论文侧栏](sidecar://md-word-preview/word-preview/)`

## 主对话默认段内提案审阅（避免直接覆写刷新整篇）
当用户在 PaperPane 侧栏查看或编辑 `.md` / `.tex` / `.docx` 文档，并让**主对话**修改、润色、精简或调整某些段落/插图时：
1. **默认走非破坏性段内提案（与子代理一致）**：优先调用 MCP `submit_revision_proposal`（传 `worker_label="主对话"` 与清晰的 `rationale` 修改说明），或在无 MCP 环境下调用 `proposal-cli.mjs submit --worker "主对话" ...`。
2. **无需预先打标签即可挂接**：修改 `.md` / `.tex` 段落时原样传入 `base_text` 与 `proposed_text` 即可自动计算 `anchor`；修改 `.docx` 段落时配合 `read_docx_blocks` 传入 `body_index`、`base_text` 与 `proposed_text`；修改插图时传入 `rel_src` 与临时路径 `proposed_image_path`（勿覆盖原图）。
3. **原地审阅零打断**：提交后 PaperPane 直接在目标段落下方挂出「修改说明 + 词级红绿 Diff」（或新旧图对比）卡片，不会触发整篇刷新打断阅读或编辑，由用户点击 `✓ 采纳修改` / `✕ 不修改` / `↩ 打回重改` 决定是否原子落盘。
4. **例外（直接写原文件）**：仅在用户明确要求直接覆写、大段起草或全篇重编时才直接改原文件，且改前先调用 `create_snapshot(file_path, source="pre_ai", note="...")` 备份（`.docx` 优先使用 `patch_docx_block`）。

## Shared cross-ADE state & MCP
- State, custom presets (Word/LaTeX/text specs), `figure-tags.json`, `block-tags.json`, `proposals.json` (staged main-agent & 1-to-1 subagent proposals), and the `history/` pre-AI snapshot vault (text + binary `.docx`) are shared under `~/.md-word-preview` (configurable via `MD_WORD_PREVIEW_DATA_DIR`), so Antigravity, OpenAI Codex, VS Code, and Cursor stay automatically in sync without mutating `.md`, `.tex`, or `.docx` files.
- Agents can call all 14 MCP tools (`open_in_preview`, `list_figure_tags`, `update_figure_tag`, `list_block_tags`, `update_block_tag`, `create_snapshot`, `list_history`, `read_docx_blocks`, `patch_docx_block`, `apply_format_spec_to_docx`, `list_revision_queue`, `submit_revision_proposal`, `list_proposals`, `reply_proposal_feedback`) to switch chapters, back up files before AI edits (`source="pre_ai"`), stage in-place main-agent or parallel 1-to-1 subagent proposals, or surgically edit/format `.docx` paragraphs.
