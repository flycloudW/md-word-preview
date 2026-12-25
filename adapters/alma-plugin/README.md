# PaperPane for Alma

Turn Alma's built-in **Browser side pane** (`Artifacts -> Browser`) into a format-locked live paper editor and inline-diff review workbench for **Markdown (`.md`)**, **LaTeX (`.tex`)**, and **native Word (`.docx`)**.

## Why PaperPane in Alma?

- **Beyond read-only `.docx` previews**: Inspect and surgically edit native `.docx` paragraphs, headings, and tables while preserving headers, footers, TOC fields, bookmarks, and native OMML equations 100% intact.
- **Non-destructive inline-diff proposals**: Stage red-green paragraph diffs (or side-by-side figure comparisons) directly beneath target blocks for 1-click accept, dismiss, or reject — never silently overwriting your manuscript mid-read.
- **Pre-AI safety snapshots & progress bookmarks**: Pin text or byte-exact binary `.docx` snapshots into `~/.md-word-preview/history/` and track exact reading/editing checkpoints across sessions.
- **Zero external npm dependencies**: Pure Node ESM plugin (`node >= 18.17`), strictly loopback-only (`127.0.0.1` / `localhost` / `[::1]`) with per-session token authentication.

## Quick Setup (2 Steps)

1. **Install the plugin** from **Alma -> Settings -> Plugins -> Marketplace** (search `PaperPane`), or copy this folder to your local Alma plugins directory.
2. **Connect to a local PaperPane server** (pick one):
   - **Auto-start on demand (recommended)**: Clone [flycloudW/paper-pane](https://github.com/flycloudW/paper-pane) locally (`git clone https://github.com/flycloudW/paper-pane`) and set `paperPane.repoPath` in Alma plugin settings.
   - **Connect to an already running server**: Run `npm start` inside your local `paper-pane` clone (or launch PaperPane in VS Code / Cursor / CLI). This plugin automatically discovers active instances via `~/.md-word-preview/runtime.json`.

## Tools (10)

| Tool ID | Purpose |
| :--- | :--- |
| `paperpane_status` | Check server health, loopback URL, and local rendering capabilities (`Word`, `LibreOffice`, `XeLaTeX`, `Pandoc`, `Python`). |
| `paperpane_open` | Open a `.md`, `.tex`, or `.docx` paper and return the exact `alma iab goto "<url>"` command for Alma's built-in sidebar browser. |
| `paperpane_list_queue` | Aggregate open paragraph tags, figure tags, and rejected proposal feedback into a single revision queue. |
| `paperpane_submit_proposal` | Stage a non-destructive inline red-green diff (block) or side-by-side figure proposal without modifying the file on disk. |
| `paperpane_list_proposals` | List proposals and feedback threads for a paper (optionally filtered by status). |
| `paperpane_reply_feedback` | Append an agent note or clarifying question directly onto an active proposal card. |
| `paperpane_read_docx` | Read structured `.docx` blocks (`bodyIndex`, roles, editable/locked flags, compact inline math) without bloating model context. |
| `paperpane_patch_docx` | Auto-snapshot (`pre_ai`) and surgically update, insert, or delete a `.docx` block in-place while preserving OMML & layout. |
| `paperpane_create_snapshot` | Create a manual or `pre_ai` safety snapshot (text or binary `.docx`) in `~/.md-word-preview/history/`. |
| `paperpane_bookmark` | Get, set, or clear the per-document progress bookmark. |

## Command

- **Check PaperPane Server Status** (`paper-pane.openStatus`): Probes the local PaperPane server and shows a status notification with detected rendering engines.

## Configuration

| Setting | Type | Default | Description |
| :--- | :--- | :--- | :--- |
| `paperPane.serverUrl` | `string` | `""` | Optional fixed local loopback URL (`127.0.0.1`, `localhost`, or `[::1]` only). Leave empty for automatic `runtime.json` discovery. |
| `paperPane.token` | `string` | `""` | Optional auth token when `paperPane.serverUrl` is set manually (auto-discovery reads the token from `runtime.json`). |
| `paperPane.repoPath` | `string` | `""` | Local clone directory of `flycloudW/paper-pane` for on-demand auto-start (`core/server.mjs`). |
| `paperPane.dataDir` | `string` | `""` | Shared PaperPane data directory (defaults to `~/.md-word-preview`). |
| `paperPane.autoStart` | `boolean` | `true` | Automatically start `core/server.mjs` on demand when no active instance is running. |

## Security Notes

- Strictly rejects any non-loopback `paperPane.serverUrl` before issuing network requests, and disables HTTP redirects (`redirect: 'error'`) on all loopback probes and API calls.
- Never terminates externally launched PaperPane servers on unload; only cleans up a child process spawned by this plugin.
- Auth tokens are sent via `X-Sidecar-Token` and redacted (raw, URL-encoded, and `?token=` query forms) from error messages.
- **`paperpane_open` loopback URL boundary**: On the first `paperpane_open` call in an Alma session (or when `listeners === 0` / `open_new_tab: true`), `paperpane_open` returns a loopback URL containing `?file=...&token=...` alongside the exact `alma iab goto "<url>"` command so Alma's built-in sidebar browser (`Artifacts -> Browser`) can authenticate immediately on `127.0.0.1` even when another IDE already has PaperPane open. Subsequent switches in the same Alma session with connected listeners update over SSE and return the clean `baseUrl` without any `?token=` query parameter.

## 简明中文说明

本插件将 Alma 右侧内置浏览器（`Artifacts -> Browser`）扩展为 **PaperPane 论文格式锁定实时工作台**，补齐通用文件预览对原生 `.docx` 只读、丢失 OMML 公式与缺少段内红绿 Diff 审阅的短板：

1. 在 Alma 插件市场安装 **PaperPane**。
2. 本地克隆 `git clone https://github.com/flycloudW/paper-pane` 后，在插件设置中填写 `paperPane.repoPath` 即可按需自动拉起；或手动在该目录执行 `npm start`，插件将自动通过 `~/.md-word-preview/runtime.json` 发现并复用共享数据目录。
3. 改稿默认调用 `paperpane_submit_proposal` 发起段内红绿 Diff 提案，确认后再落盘；对原生 `.docx` 的直接修改（`paperpane_patch_docx`）会自动先拍 `pre_ai` 二进制快照。

## License

MIT — see [LICENSE](https://github.com/flycloudW/paper-pane/blob/main/LICENSE).
