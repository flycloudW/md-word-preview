---
name: md-word-preview
description: Open Markdown documents inside Codex Desktop App's built-in In-App Browser side pane as a Word-style paper editor, read out-of-band figure & paragraph modification notes (todo/doing/done), and update review statuses via the md-word-preview MCP server.
---

# Word 论文侧栏预览与改稿/改图清单联动 (`md-word-preview`)

通过 `md-word-preview` MCP 服务，将本地 Word 风格 Markdown 论文编辑器直接嵌入 Codex 内置浏览器侧栏，并与 VS Code / Cursor / Antigravity 共享 `~/.md-word-preview` 数据目录（绝不污染 `.md` 源码）。

## 在 Codex 侧栏中打开预览
1. 调用 `open_in_preview(file_path)`，获取带鉴权的本地 `url` 与已连接客户端数 `listeners`。
2. 若 `action == "server_ready_for_in_app_browser"` 或 `listeners == 0`：优先使用 Codex 内置浏览器（`@browser` / in-app browser）打开返回的 `url`，直接显示在侧栏中。
3. 若侧栏已连接（`listeners >= 1`），前端已通过 SSE 自动切换，无需重开新标签页。

## 读取与推进插图 & 段落修改清单
- **插图标签（`figure-tags.json`）**：读取 `list_figure_tags(file_path?, status?)`；推进状态 `update_figure_tag(md_path, rel_src, status="doing"|"done"|"none", note?)`（省略 `note` 自动保留原备注）。
- **段落/块级标签（`block-tags.json`）**：读取 `list_block_tags(file_path?, status?)`（含 `anchor`、起止行号与原文摘录）；推进状态 `update_block_tag(md_path, anchor, status="doing"|"done"|"none", note?)`（也支持传入 `raw_text` 自动计算锚点）。
- 直接编辑 `.md` 或原位更新图片文件，侧栏 1.2s 内自动同步并执行三方合并自动保存。
