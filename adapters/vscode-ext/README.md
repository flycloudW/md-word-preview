# Word 论文预览 (MD Word Preview)

面向 **VS Code / Cursor / Windsurf / Trae** 的跨平台 Markdown 仿 Word 纸面实时编辑与真文档排版侧栏插件。

## 核心特性
- **离线 Temml + Cambria Math**：毫秒级渲染大括号方程组与积分（macOS/Linux 自动回退 STIX Two Math / KaTeX）。
- **纯视觉 A4 分页 + 无损行级块编辑**：实时预览蓝线光标、4 层自动保存防丢字、三方合并防覆盖、安全两步删除。
- **外挂插图与段落修改标签**：独立存 `~/.md-word-preview/figure-tags.json` 与 `block-tags.json`，不污染 `.md` 源码，与 MCP 互通。
- **跨平台真文档渲染**：Windows 优先 Microsoft Word COM，macOS/Linux 自动回退 LibreOffice + PyMuPDF。

## 推荐布局（挂入右侧辅助侧栏）
安装后在左侧活动栏打开 **Word 论文预览** 视图，右键视图标题或直接拖入右侧 **Secondary Side Bar（辅助侧栏）** 即可常驻；或点击 `.md` 编辑器右上角图标一键打开 / 右侧分屏打开。
