# md-word-preview

**Language / 语言**: **English** | [简体中文](./README.zh-CN.md)

[![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-crimson.svg)](./LICENSE)
[![Node.js >= 18.17](https://img.shields.io/badge/Node.js-%3E%3D18.17-339933.svg)](https://nodejs.org/)
[![Cross-Platform](https://img.shields.io/badge/Platform-Windows%20%7C%20macOS%20%7C%20Linux-blue.svg)](#cross-platform-requirements)

> **Cross-platform, multi-ADE Markdown-to-Word live paper editor & sidebar companion** (**1 shared core + 3 thin adapters + zero-dependency stdio MCP**) for **VS Code, Cursor, Windsurf, Trae, OpenAI Codex, Antigravity, and standalone terminals**.

## Key Features
- **Offline Word-Grade Math Rendering**: Bundled offline `Temml 0.14.1` (native MathML) + automatic per-equation `KaTeX 0.16.22` fallback. Uses `Cambria Math` on Windows and gracefully falls back to `STIX Two Math` / `KaTeX` on macOS & Linux for crisp curly-brace systems and integrals.
- **Visual-Only A4 Pagination & Lossless Block Editing**: Odd/even running headers, page numbers, wide-equation detector, live preview caret, 4-layer auto-save, and safe 2-step delete — never pollutes `.md` source files.
- **Conflict-Safe AI Co-Editing**: Automatically hot-reloads external `.md` edits and in-place figure redraws within 1.2s; when you are actively editing another block, `baseHash` 409 concurrency protection triggers whole-line 3-way merge & auto-save while preserving original CRLF/LF endings.
- **Out-of-Band Figure Modification Tags**: Mark figures inline as `todo / doing / done`, add revision notes, one-click delete tags, or copy revision prompts — stored in shared `~/.md-word-preview/figure-tags.json` (with cross-process file locking), synced live across IDEs & MCP without touching `.md`.
- **Dual-Backend Real Document Preview & `.docx` Export**: Uses local Microsoft Word COM on Windows and automatically falls back to `LibreOffice (soffice) + PyMuPDF` on macOS & Linux, with image-aware render cache invalidation.

## Architecture
```text
md-word-preview/
├── core/                      # Shared local server & offline web UI (zero npm runtime deps)
│   ├── server.mjs             # --port 0/3789 · --file · --data-dir · SSE /api/events
│   ├── lib/                   # bridge · env · figure-tags · runtime-registry
│   ├── engine/                # render_word.py (Word COM / LibreOffice) · format_builder.py
│   └── public/                # Paper block editor + offline vendor/temml & vendor/katex
├── mcp/server.mjs             # Zero-dep stdio MCP (open_in_preview / list_figure_tags / update_figure_tag)
├── adapters/
│   ├── vscode-ext/            # Single .vsix for VS Code / Cursor / Windsurf / Trae
│   ├── cli-app/               # Zero-Electron Edge/Chrome --app frameless companion window
│   ├── codex-skill/           # Codex Desktop App in-app browser sidebar skill
│   └── agy-plugin/            # Antigravity native aux-pane thin wrapper
└── tests/                     # 3-OS composite stress suite + headless Chromium CDP E2E suite
```

## Cross-Platform Requirements
- **Paper Edit Mode (math, visual A4 pagination, auto-save, figure tags, MCP)**: **Node.js ≥ 18.17** only (zero Python/Office requirements).
- **Real Document Preview / `.docx` Export (optional)**: Python 3.10+ (`lxml`, `pymupdf`) + `Pandoc`, plus Microsoft Word (Windows) or `LibreOffice` (macOS / Linux).

## Quick Start

### 1. VS Code / Cursor / Windsurf / Trae (Standalone `.vsix`)
```bash
npm run build:vsix
code --install-extension dist/md-word-preview-2.0.0.vsix
# Or choose "Install from VSIX..." in Cursor / Windsurf / Trae
```
Open **Word 论文预览** in the Activity Bar and drag the view into the **Secondary Side Bar** (or click the Markdown editor title icon) with automatic active-file following.

### 2. OpenAI Codex (In-App Browser Side Pane + MCP)
1. Register the MCP server in `~/.codex/config.toml` (setting `MD_WORD_PREVIEW_NO_EXTERNAL_WINDOW = "1"` keeps the UI inside Codex's built-in `@browser` side pane instead of spawning an external browser window):
```toml
[mcp_servers.md-word-preview]
type = "stdio"
command = "node"
args = ["<path-to-repo>/mcp/server.mjs"]
cwd = "<path-to-repo>"

[mcp_servers.md-word-preview.env]
MD_WORD_PREVIEW_NO_EXTERNAL_WINDOW = "1"
```
2. Optional: copy `adapters/codex-skill/SKILL.md` to `~/.codex/skills/md-word-preview/SKILL.md`.
3. Or start `node core/server.mjs --port 3789` in Codex's built-in terminal and open `http://127.0.0.1:3789` in Codex's right-side Browser pane.

### 3. Antigravity (Native Aux-Pane Plugin)
Unzip `md-word-preview-agy-plugin.zip` from Releases into `~/.gemini/config/plugins/`, or sync from the repo:
```bash
node adapters/agy-plugin/sync-to-agy.mjs          # dry-run preview
node adapters/agy-plugin/sync-to-agy.mjs --apply  # backup & sync
```

### 4. Standalone Frameless Companion Window (Any Terminal)
```bash
node adapters/cli-app/index.mjs path/to/chapter.md
```

## Environment Variables
- `MD_WORD_PREVIEW_DATA_DIR`: Shared state, presets, and `figure-tags.json` directory (default: `~/.md-word-preview`).
- `MD_WORD_PREVIEW_PYTHON`: Explicit Python executable path (auto-detected if omitted).
- `MD_WORD_PREVIEW_RENDER_BACKEND`: `auto` (default: Word COM on Windows, LibreOffice on macOS/Linux) | `word` | `libreoffice`.
- `MD_WORD_PREVIEW_SOFFICE`: Custom LibreOffice `soffice` executable path.

## Testing
```bash
npm run test:check        # syntax check
npm run build:vsix        # build standalone .vsix
npm run test:composite    # cross-platform composite & adversarial suite
python tests/e2e_cdp.py   # headless Edge/Chrome CDP + real document render E2E (public fixture)
```

## License
Licensed under **[MIT + NO CLAUDE License (MITNC-1.0)](./LICENSE)** (`SPDX-License-Identifier: LicenseRef-MITNC-1.0`). Free to use, modify, distribute, and commercialize for everyone except Anthropic, PBC, its affiliates, and Claude models/crawlers. See [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md) for bundled offline Temml & KaTeX notices.
