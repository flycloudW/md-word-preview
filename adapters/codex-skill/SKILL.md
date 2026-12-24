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

## 读取与推进插图 & 段落修改清单 + AI 安全改 Word / 改前自动备份
- **改写前主动备份（推荐）**：大幅修改 `.md` / `.tex` / `.docx` 前先调用 `create_snapshot(file_path, source="pre_ai", note="...")` 留档（即使侧栏未打开也可防误覆盖），随时可通过 `list_history(file_path)` 查看版本时间线。
- **安全直改 Word（`.docx`）**：先调用 `read_docx_blocks(file_path)` 读取结构化段落/标题/表格/受保护对象，再调用 `patch_docx_block(file_path, body_index, op="update"|"insert_after"|"delete", text?, role?, preset_id?, enforce_spec?)` 手术刀级写入（自动先拍二进制 `pre_ai` 快照，零破坏学校模板/页眉/目录/公式）；必要时可用 `apply_format_spec_to_docx(file_path, preset_id?)` 一键全篇套用学校格式规范。
- **插图标签（`figure-tags.json`）**：读取 `list_figure_tags(file_path?, status?)`；推进状态 `update_figure_tag(md_path, rel_src, status="doing"|"done"|"none", note?)`（省略 `note` 自动保留原备注）。
- **段落/块级标签（`block-tags.json`）**：读取 `list_block_tags(file_path?, status?)`（含 `anchor`、起止行号与原文摘录）；推进状态 `update_block_tag(md_path, anchor, status="doing"|"done"|"none", note?)`（也支持传入 `raw_text` 自动计算锚点）。
- 直接编辑 `.md` / `.tex` / `.docx` 或原位更新图片文件，侧栏 1.2s 内自动备份原版本并热同步刷新。
