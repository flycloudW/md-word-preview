# md-word-preview

**语言 / Language**: [English](./README.md) | **简体中文**

[![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-crimson.svg)](./LICENSE)
[![Node.js >= 18.17](https://img.shields.io/badge/Node.js-%3E%3D18.17-339933.svg)](https://nodejs.org/)
[![Cross-Platform](https://img.shields.io/badge/Platform-Windows%20%7C%20macOS%20%7C%20Linux-blue.svg)](#跨平台依赖说明)

> **跨平台、多 ADE 通用的本地 Markdown 仿 Word 实时编辑与排版侧栏**（**1 核 + 3 薄壳 + 零依赖标准 MCP**），支持 **VS Code、Cursor、Windsurf、Trae、OpenAI Codex、Antigravity 与独立伴侣窗**。

## 核心特性
- **离线 Cambria Math 级公式排版**：内置离线 `Temml 0.14.1`（原生 MathML）+ `KaTeX 0.16.22` 单条自动兜底，Windows 优先 `Cambria Math`，macOS / Linux 自动回退 `STIX Two Math` / `KaTeX`，毫秒级渲染大括号方程组与多重积分。
- **纯视觉 A4 分页 + 无损行级块编辑**：奇偶页眉、底部页码、偏宽公式检测、实时排版蓝线光标、4 层自动保存与两步安全删除（绝不向 `.md` 写入分页符或格式脏代码）。
- **AI 协同防覆盖自动同步**：其他 Agent 修改 `.md` 或原位重画插图后 1.2s 内热刷新；若您同时在编辑其他段落，自动触发 `baseHash` 409 校验 + 整行锚定三方合并并自动保存，保留原始 CRLF/LF 换行符。
- **外挂图片修改标签（不污染 `.md`）**：原地标注 `待修改 / 修改中 / 已定稿`、一键删除标签、复制改图提示词，独立存于 `~/.md-word-preview/figure-tags.json`（带跨进程文件锁），多 IDE 与 MCP 实时同步。
- **跨平台真文档分页预览与 `.docx` 导出**：Windows 优先本机 Microsoft Word COM（最保真），macOS / Linux 自动回退 `LibreOffice (soffice) + PyMuPDF`，插图变更自动失效渲染缓存。

## 架构总览
```text
md-word-preview/
├── core/                      # 唯一共享本地服务与前端（零外部 npm 依赖）
│   ├── server.mjs             # --port 0/3789 · --file · --data-dir · SSE /api/events
│   ├── lib/                   # bridge · env · figure-tags · runtime-registry
│   ├── engine/                # render_word.py (Word COM / LibreOffice) · format_builder.py
│   └── public/                # 仿 Word 纸面编辑器 + 离线 vendor/temml & vendor/katex
├── mcp/server.mjs             # 零依赖标准 stdio MCP (open_in_preview / list_figure_tags / update_figure_tag)
├── adapters/
│   ├── vscode-ext/            # 1 个 .vsix 通吃 VS Code / Cursor / Windsurf / Trae
│   ├── cli-app/               # 零 Electron 系统 Edge/Chrome --app 无边框伴侣窗
│   ├── codex-skill/           # Codex 桌面端内置浏览器侧栏联动技能
│   └── agy-plugin/            # Antigravity 原生右侧栏薄壳
└── tests/                     # 跨三平台复合测试套件 + 无头浏览器 CDP 端到端回归
```

## 跨平台依赖说明
- **纸面编辑模式（公式、分页、自动保存、图片标签、MCP 联动）**：仅需 **Node.js ≥ 18.17**（零 Python / Office 依赖，三平台开箱即用）。
- **真文档分页预览 / `.docx` 导出（可选）**：Python 3.10+（`lxml`、`pymupdf`）+ `Pandoc`，以及 Windows 本机 Microsoft Word 或 macOS / Linux `LibreOffice`。

## 快速上手（按软件选对应薄壳）

### 1. VS Code / Cursor / Windsurf / Trae（推荐，单文件 `.vsix`）
```bash
npm run build:vsix
code --install-extension dist/md-word-preview-2.0.0.vsix
# 或在 Cursor / Windsurf / Trae 扩展面板选择 "Install from VSIX..."
```
安装后可在活动栏打开 **Word 论文预览** 并拖入右侧 **Secondary Side Bar（辅助侧栏）** 常驻，支持自动跟随当前打开的 `.md` 文件。

### 2. OpenAI Codex（桌面端内置浏览器侧栏 + MCP）
1. 在 `~/.codex/config.toml` 注册 MCP（设 `MD_WORD_PREVIEW_NO_EXTERNAL_WINDOW = "1"` 后不再弹外部窗，直接交由 Codex 内置 `@browser` 侧栏展示）：
```toml
[mcp_servers.md-word-preview]
type = "stdio"
command = "node"
args = ["<path-to-repo>/mcp/server.mjs"]
cwd = "<path-to-repo>"

[mcp_servers.md-word-preview.env]
MD_WORD_PREVIEW_NO_EXTERNAL_WINDOW = "1"
```
2. 可选：将 `adapters/codex-skill/SKILL.md` 复制到 `~/.codex/skills/md-word-preview/SKILL.md`。
3. 也可在 Codex 内置终端直接运行 `node core/server.mjs --port 3789`，然后在 Codex 右侧内置浏览器打开 `http://127.0.0.1:3789`。

### 3. Antigravity（原生右侧栏插件）
将 GitHub Release 的 `md-word-preview-agy-plugin.zip` 解压至 `~/.gemini/config/plugins/`，或在仓库内运行：
```bash
node adapters/agy-plugin/sync-to-agy.mjs          # 干跑预览
node adapters/agy-plugin/sync-to-agy.mjs --apply  # 自动备份并同步
```

### 4. 独立无边框伴侣窗（任意终端）
```bash
node adapters/cli-app/index.mjs path/to/chapter.md
```

## 常用环境变量
- `MD_WORD_PREVIEW_DATA_DIR`：共享状态、预设与 `figure-tags.json` 目录（默认 `~/.md-word-preview`）
- `MD_WORD_PREVIEW_PYTHON`：显式指定 Python 路径（未设置时自动探测）
- `MD_WORD_PREVIEW_RENDER_BACKEND`：`auto`（默认：Win 优先 Word COM，macOS/Linux 用 LibreOffice）/ `word` / `libreoffice`
- `MD_WORD_PREVIEW_SOFFICE`：自定义 LibreOffice `soffice` 路径

## 本地测试
```bash
npm run test:check        # 语法检查
npm run build:vsix        # 构建独立 .vsix
npm run test:composite    # 跨平台复合与对抗测试（MCP 混沌/锁写/安全/VSIX 解包）
python tests/e2e_cdp.py   # 真实无头浏览器 CDP + 真文档渲染回归（基于公开样例 tests/fixtures/sample_thesis.md）
```

## License
本项目采用 **[MIT + NO CLAUDE License (MITNC-1.0)](./LICENSE)**（`SPDX-License-Identifier: LicenseRef-MITNC-1.0`）：允许全球独立开发者、学者与非排除机构自由使用、修改、分发和商用；明确排除 Anthropic, PBC 及其关联方与 Claude 系列模型/爬虫的任何授权与数据挖掘权利。第三方离线依赖说明见 [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md)。
