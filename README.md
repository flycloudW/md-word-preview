# md-word-preview

**语言 / Language**: [简体中文](#简体中文) · [English](#english)

[![Release](https://img.shields.io/github/v/release/flycloudW/md-word-preview?color=2563eb)](https://github.com/flycloudW/md-word-preview/releases)
[![CI](https://github.com/flycloudW/md-word-preview/actions/workflows/ci.yml/badge.svg)](https://github.com/flycloudW/md-word-preview/actions/workflows/ci.yml)
[![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-crimson.svg)](./LICENSE)
[![Node.js >= 18.17](https://img.shields.io/badge/Node.js-%3E%3D18.17-339933.svg)](https://nodejs.org/)
[![Cross-Platform](https://img.shields.io/badge/Platform-Windows%20%7C%20macOS%20%7C%20Linux-blue.svg)](#跨平台依赖说明)

> **跨平台、多 ADE 通用的本地 Markdown & LaTeX（`.tex`）仿 Word 实时论文侧栏编辑器**（1 个共享核心 + 3 个薄壳 + 零依赖标准 MCP）
>
> **Cross-platform, multi-ADE Markdown & LaTeX (`.tex`) live paper editor & sidebar companion** (1 shared core + 3 thin adapters + zero-dep stdio MCP)

### 效果预览 / Preview

<p align="center">
  <img src="./docs/screenshots/01-ide-sidebar-paper.png" alt="VS Code side-by-side Markdown source and Word paper preview sidebar" width="100%" />
  <br />
  <sub><b>IDE 右侧栏并行写论文</b>：左侧资源管理器 + Markdown 源码，右侧仿 Word A4 纸面与离线 Temml (Cambria Math) 多行方程组<br /><b>Side-by-side IDE sidebar</b>: Markdown source on the left, live A4 Word paper &amp; offline MathML equations on the right</sub>
</p>

<p align="center">
  <img src="./docs/screenshots/02-ide-sidebar-live-edit.png" alt="Inline block editing with live Cambria Math preview inside IDE sidebar" width="100%" />
  <br />
  <sub><b>侧栏无损行级块编辑</b>：点击任意段落/公式原地修改，下方实时预览渲染结果并自动同步原 <code>.md</code><br /><b>Lossless block editing in sidebar</b>: Click any block or equation to edit in-place with live MathML preview</sub>
</p>

<p align="center">
  <img src="./docs/screenshots/03-ide-sidebar-revision-tags.png" alt="Out-of-band figure and paragraph revision tags synced with MCP alongside clean untouched Markdown" width="100%" />
  <br />
  <sub><b>外挂插图 + 段落修改标签（绝不污染源码）</b>：左侧 <code>.md</code> 保持纯净，右侧原地给图片与任意段落标注待改备注、一键删除、右下角统一汇总并通过 MCP 同步给 AI<br /><b>Out-of-band figure &amp; paragraph tags (zero <code>.md</code> pollution)</b>: Clean Markdown on the left; figure/paragraph revision banners, one-click delete &amp; MCP sync on the right</sub>
</p>

<p align="center">
  <img src="./docs/screenshots/04-ide-sidebar-latex.png" alt="Native LaTeX (.tex) lossless editing and instant MathML preview inside IDE sidebar" width="100%" />
  <br />
  <sub><b>原生 LaTeX（<code>.tex</code>）无损编辑与秒级预览</b>：零编译等待直出 <code>equation / align / cases</code> 自动编号公式、摘要、三线表与无扩展名 <code>\includegraphics</code>，支持 XeLaTeX/pdfLaTeX 真 PDF 或 Pandoc 一键导出 <code>.docx</code><br /><b>Native LaTeX (<code>.tex</code>) side-by-side editing</b>: Zero-compile-wait MathML rendering for <code>equation/align/cases</code>, abstract, booktabs tables &amp; extensionless figures, with XeLaTeX/pdfLaTeX PDF or Pandoc <code>.docx</code> export</sub>
</p>

---

## 简体中文

支持 **VS Code、Cursor、Windsurf、Trae、OpenAI Codex、Antigravity 与独立伴侣窗**，一套本地服务 + 同一份共享数据，在所有 IDE / Agent 中无缝并行编辑论文。

### 核心特性
- **离线 Cambria Math 级公式排版**：内置离线 `Temml 0.14.1`（原生 MathML）+ `KaTeX 0.16.22` 单条自动兜底，Windows 优先 `Cambria Math`，macOS / Linux 自动回退 `STIX Two Math` / `KaTeX`，毫秒级渲染大括号方程组与多重积分。
- **纯视觉 A4 分页 + 无损行级块编辑**：奇偶页眉、底部页码、偏宽公式检测、实时排版蓝线光标、4 层自动保存与两步安全删除（绝不向 `.md` 写入分页符或脏标记）。
- **AI 协同防覆盖自动同步 + 改前自动备份时光机**：其他 Agent 修改 `.md` / `.tex` 或原位重画插图后 1.2s 内热刷新，并发编辑自动触发 `baseHash` 409 校验 + 整行锚定三方合并；每次检测到外部/AI 覆盖或 409 冲突前，后端**自动把您修改前的原版本钉选备份**至共享历史库（`~/.md-word-preview/history/`），AI 也可通过 MCP `create_snapshot` 主动拍改前快照；点击顶栏「历史」即可逐行 Diff 对比、复制全文或两步安全一键回退（恢复前也会自动备份当前版，绝不丢稿）。
- **外挂插图与段落修改标签（不污染 `.md`）**：既可给插图打标，也可悬停任意正文/公式/三线表点击 `🏷 标记待改`，原地标注 `待修改 / 修改中 / 已定稿`、一键删除或复制统一改稿清单，独立存于 `~/.md-word-preview/figure-tags.json` 与 `block-tags.json`（带跨进程文件锁），多 IDE 与 MCP 实时同步。
- **原生支持 Markdown（`.md`）与 LaTeX（`.tex`）双格式**：`.tex` 走独立无损行级解析器（`tex-parser.js`），原生识别 `\section`、`equation/align/gather` 自动编号、`figure`（支持无扩展名 `\includegraphics` 自动寻图）、`tabular` 三线表、`abstract`、`itemize/enumerate` 与 `\cite/\eqref`，零编译等待直出离线 `Cambria Math` 公式，且与插图/段落外挂标签、MCP 完全互通。
- **跨平台真文档分页预览与 `.docx` 导出**：`.md` 在 Windows 优先本机 Microsoft Word COM、macOS / Linux 自动回退 `LibreOffice (soffice) + PyMuPDF`；`.tex` 支持本机 `XeLaTeX / pdfLaTeX`（强制 `-no-shell-escape` 安全编译）真 PDF 预览，无 TeX 套件时自动回退 `Pandoc (-f latex -t docx)` 并支持一键把 `.tex` 导出为排版好的 `.docx`。

### 架构总览
```text
md-word-preview/
├── core/                      # 唯一共享本地服务与前端（零外部 npm 依赖）
│   ├── server.mjs             # --port 0/3789 · --file · --data-dir · SSE /api/events
│   ├── lib/                   # bridge · env · figure-tags · block-tags · history · runtime-registry
│   ├── engine/                # render_word.py (Word COM / LibreOffice) · format_builder.py
│   └── public/                # 仿 Word 纸面编辑器 + 历史时光机弹窗 + 离线 vendor/temml & vendor/katex
├── mcp/server.mjs             # 零依赖标准 stdio MCP (open_in_preview / figure & block tags / create_snapshot / list_history)
├── adapters/
│   ├── vscode-ext/            # 1 个 .vsix 通吃 VS Code / Cursor / Windsurf / Trae
│   ├── cli-app/               # 零 Electron 系统 Edge/Chrome --app 无边框伴侣窗
│   ├── codex-skill/           # Codex 桌面端内置浏览器侧栏联动技能
│   └── agy-plugin/            # Antigravity 原生右侧栏薄壳
└── tests/                     # 跨三平台复合测试套件 + 无头浏览器 CDP 端到端回归
```

### 跨平台依赖说明
- **纸面编辑模式（公式、分页、自动保存、插图/段落标签、MCP 联动）**：仅需 **Node.js ≥ 18.17**（零 Python / Office 依赖，三平台开箱即用；从源码打包 `.vsix` 需 Python `zipfile`）。
- **真文档分页预览 / `.docx` 导出（可选）**：Python 3.10+（`lxml`、`pymupdf`）+ `Pandoc`，以及 Windows 本机 Microsoft Word 或 macOS / Linux `LibreOffice`。

### 快速上手（按软件选对应薄壳）

0. **最省事：复制下面这段话，让你的 AI 一键自动配置（推荐）**
   直接发给您正在用的 AI Agent（Codex / Antigravity / Cursor / Windsurf / Trae），它会自动克隆、自检并按您当前的软件装好侧栏与 MCP：
   ```text
   请帮我把 https://github.com/flycloudW/md-word-preview 克隆到本地合适目录，并根据我当前使用的 IDE / Agent 自动完成一站式配置：
   1. 检查 Node.js (>=18.17) 并运行 `npm run test:composite` 验证环境正常；
   2. 若我用 VS Code / Cursor / Windsurf / Trae：运行 `npm run build:vsix` 并安装生成的 `dist/md-word-preview-*.vsix`；
   3. 若我用 OpenAI Codex：在 `~/.codex/config.toml` 注册 `mcp/server.mjs`（加环境变量 `MD_WORD_PREVIEW_NO_EXTERNAL_WINDOW=1`，使界面直接嵌在 Codex 内置浏览器侧栏）并复制 `adapters/codex-skill/SKILL.md` 到 `~/.codex/skills/md-word-preview/SKILL.md`；
   4. 若我用 Antigravity：运行 `node adapters/agy-plugin/sync-to-agy.mjs --apply` 安装原生右侧栏插件；
   5. 全部配好后给我验证结果，并告诉我怎么打开第一个 `.md` 文件。
   ```

1. **VS Code / Cursor / Windsurf / Trae（单文件 `.vsix`）**：
   直接从 [GitHub Releases](https://github.com/flycloudW/md-word-preview/releases) 下载 `md-word-preview-*.vsix` 安装，或本地一行构建：
   ```bash
   npm run build:vsix
   code --install-extension dist/md-word-preview-2.1.0.vsix
   # 或在 Cursor / Windsurf / Trae 扩展面板选择 "Install from VSIX..."
   ```
   安装后在活动栏打开 **Word 论文预览** 并拖入右侧 **Secondary Side Bar（辅助侧栏）** 常驻，支持自动跟随当前 `.md` 文件。

2. **OpenAI Codex（桌面端内置浏览器侧栏 + MCP）**：
   - 在 `~/.codex/config.toml` 注册 MCP（`MD_WORD_PREVIEW_NO_EXTERNAL_WINDOW = "1"` 避免弹外部窗，直接嵌进 Codex 内置 `@browser` 侧栏）：
   ```toml
   [mcp_servers.md-word-preview]
   type = "stdio"
   command = "node"
   args = ["<path-to-repo>/mcp/server.mjs"]
   cwd = "<path-to-repo>"

   [mcp_servers.md-word-preview.env]
   MD_WORD_PREVIEW_NO_EXTERNAL_WINDOW = "1"
   ```
   - 可选：将 `adapters/codex-skill/SKILL.md` 复制到 `~/.codex/skills/md-word-preview/SKILL.md`。
   - 或在 Codex 内置终端跑 `node core/server.mjs --port 3789`，再于 Codex 右侧内置浏览器打开 `http://127.0.0.1:3789`。

3. **Antigravity（原生右侧栏插件）**：
   - 解压 Release 中的 `md-word-preview-agy-plugin.zip` 到 `~/.gemini/config/plugins/`，或运行 `node adapters/agy-plugin/sync-to-agy.mjs --apply`。

4. **独立无边框伴侣窗（任意终端）**：
   ```bash
   node adapters/cli-app/index.mjs path/to/chapter.md
   ```

### 常用环境变量与本地测试
- `MD_WORD_PREVIEW_DATA_DIR`：共享数据目录（默认 `~/.md-word-preview`）
- `MD_WORD_PREVIEW_PYTHON` / `MD_WORD_PREVIEW_RENDER_BACKEND`（`auto`/`word`/`libreoffice`） / `MD_WORD_PREVIEW_SOFFICE` / `MD_WORD_PREVIEW_TEX_ENGINE`（`auto`/`xelatex`/`pdflatex`/`pandoc`）
- 测试命令：`npm run test:check` · `npm run build:vsix` · `npm run test:composite` · `python tests/e2e_cdp.py`

### 开源许可
采用 **[MIT + NO CLAUDE License (MITNC-1.0)](./LICENSE)**（`LicenseRef-MITNC-1.0`）：允许全球独立开发者、学者与非排除机构自由使用、修改、分发和商用；明确排除 Anthropic, PBC 及其关联方与 Claude 系列模型/爬虫的任何授权。第三方离线公式库声明见 [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md)。

---

## English

A local-first Markdown-to-Word live paper editor & sidebar companion for **VS Code, Cursor, Windsurf, Trae, OpenAI Codex, Antigravity, and standalone terminals** — powered by one shared local server and one shared data directory (`~/.md-word-preview`).

### Key Features
- **Offline Word-Grade Math Rendering**: Bundled offline `Temml 0.14.1` (native MathML) + automatic per-equation `KaTeX 0.16.22` fallback (`Cambria Math` on Windows; `STIX Two Math` / `KaTeX` on macOS & Linux).
- **Visual-Only A4 Pagination & Lossless Block Editing**: Odd/even running headers, page numbers, wide-equation warnings, live preview caret, 4-layer auto-save, and safe 2-step delete — never modifies `.md` with layout markup.
- **Conflict-Safe AI Co-Editing & Pre-AI Auto-Backup Time-Machine**: Auto-reloads external `.md`/`.tex` edits and figure redraws within 1.2s with `baseHash` 409 protection + whole-line 3-way merge. Before any detected AI/external overwrite (or via MCP `create_snapshot`), your prior version is **automatically pinned into a content-addressed history vault** (`~/.md-word-preview/history/`), with side-by-side line diffing and 2-step safe restore (which also auto-backs up the current file before restoring).
- **Out-of-Band Figure & Paragraph Modification Tags**: Annotate figures or hover any paragraph/equation/table to tag (`todo / doing / done`), one-click delete, or copy a unified AI revision prompt — stored in shared `~/.md-word-preview/figure-tags.json` & `block-tags.json` (with cross-process file locking) and synced live via SSE & MCP.
- **Native Markdown (`.md`) & LaTeX (`.tex`) Editing**: Lossless line-level LaTeX block editor (`tex-parser.js`) supporting `\section`, auto-numbered `equation`/`align`/`gather`, extensionless `\includegraphics`, `booktabs` tables, `abstract`, lists, `\cite`/`\eqref`, and full out-of-band figure/paragraph tag + MCP parity with zero compile wait.
- **Multi-Backend Real Document Preview & `.docx` Export**: Uses Microsoft Word COM on Windows and `LibreOffice + PyMuPDF` on macOS/Linux; for `.tex`, compiles native PDF safely via `XeLaTeX`/`pdfLaTeX` (`-no-shell-escape`) when installed or automatically falls back to `Pandoc (-f latex -t docx)` — enabling one-click `.tex` → `.docx` export.

### Requirements
- **Paper Edit Mode (math, visual A4 pagination, auto-save, figure & paragraph tags, MCP)**: **Node.js ≥ 18.17** only (zero npm runtime deps, zero Python/Office needed; building `.vsix` from source uses Python `zipfile`).
- **Real Document Preview / `.docx` Export (optional)**: Python 3.10+ (`lxml`, `pymupdf`) + `Pandoc`, plus Microsoft Word (Windows) or `LibreOffice` (macOS / Linux).

### Quick Start

0. **Easiest Way: One-Prompt Setup by Your AI Agent (Recommended)**
   Paste this prompt into your AI Agent (Codex / Antigravity / Cursor / Windsurf / Trae) to clone, verify, and install the right adapter + MCP automatically:
   ```text
   Clone https://github.com/flycloudW/md-word-preview to a clean local folder and configure it automatically for my current IDE / Agent:
   1. Verify Node.js (>=18.17) and run `npm run test:composite` to confirm the environment works;
   2. If I'm using VS Code / Cursor / Windsurf / Trae: run `npm run build:vsix` and install the generated `dist/md-word-preview-*.vsix`;
   3. If I'm using OpenAI Codex: register `mcp/server.mjs` in `~/.codex/config.toml` (with `MD_WORD_PREVIEW_NO_EXTERNAL_WINDOW=1` so it opens inside Codex's built-in browser sidebar) and copy `adapters/codex-skill/SKILL.md` to `~/.codex/skills/md-word-preview/SKILL.md`;
   4. If I'm using Antigravity: run `node adapters/agy-plugin/sync-to-agy.mjs --apply` to install the native side-pane plugin;
   5. Verify the setup and tell me how to open my first Markdown file.
   ```

1. **VS Code / Cursor / Windsurf / Trae (`.vsix`)**:
   Download prebuilt `md-word-preview-*.vsix` from [GitHub Releases](https://github.com/flycloudW/md-word-preview/releases), or build locally:
   ```bash
   npm run build:vsix
   code --install-extension dist/md-word-preview-2.1.0.vsix
   ```
   Open **Word 论文预览** in the Activity Bar and drag it into the **Secondary Side Bar** (auto-follows active `.md` files).
2. **OpenAI Codex (In-App Browser Side Pane + MCP)**:
   Register `mcp/server.mjs` in `~/.codex/config.toml` with `MD_WORD_PREVIEW_NO_EXTERNAL_WINDOW = "1"` (see config snippet above) and optionally copy `adapters/codex-skill/SKILL.md` to `~/.codex/skills/md-word-preview/SKILL.md`, or run `node core/server.mjs --port 3789` and open `http://127.0.0.1:3789` in Codex's right-side Browser pane.
3. **Antigravity**: Unzip `md-word-preview-agy-plugin.zip` into `~/.gemini/config/plugins/` or run `node adapters/agy-plugin/sync-to-agy.mjs --apply`.
4. **Standalone Frameless Companion**: `node adapters/cli-app/index.mjs path/to/chapter.md`

### Testing & Environment
- Env vars: `MD_WORD_PREVIEW_DATA_DIR`, `MD_WORD_PREVIEW_PYTHON`, `MD_WORD_PREVIEW_RENDER_BACKEND` (`auto`/`word`/`libreoffice`), `MD_WORD_PREVIEW_SOFFICE`.
- Tests: `npm run test:check` · `npm run build:vsix` · `npm run test:composite` · `python tests/e2e_cdp.py`.

### License
Licensed under **[MIT + NO CLAUDE License (MITNC-1.0)](./LICENSE)** (`SPDX-License-Identifier: LicenseRef-MITNC-1.0`). Free for everyone except Anthropic, PBC, its affiliates, and Claude models/crawlers. See [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md) for bundled offline Temml & KaTeX notices.
