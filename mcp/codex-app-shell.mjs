// Zero-dependency OpenAI MCP Extensions / MCP Apps shell & entrypoint metadata for PaperPane.

export const MCP_APP_MIME = 'text/html;profile=mcp-app';
export const MCP_UI_EXTENSION_ID = 'io.modelcontextprotocol/ui';

export const UI_SURFACES = Object.freeze({
  file: 'ui://paper-pane/file-v1',
  thread: 'ui://paper-pane/thread-v1',
  global: 'ui://paper-pane/global-v1',
});

export const PAPER_FILE_EXTENSIONS = Object.freeze(['.docx', '.md', '.tex']);
export const CODEX_LOOPBACK_PORTS = Object.freeze([3789, 3790, 3791, 3792, 3793]);

function makePaperIconUri(strokeColor) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="${strokeColor}" stroke-width="1.33" stroke-linecap="round" stroke-linejoin="round"><path d="M5.5 2.75h6.25L15.5 6.5v10.75a.75.75 0 0 1-.75.75h-9.25a.75.75 0 0 1-.75-.75V3.5a.75.75 0 0 1 .75-.75Z"/><path d="M11.5 2.75v4h4"/><path d="M7.25 10h5.5M7.25 13h5.5M7.25 15.75h3.5"/></svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`;
}

export const PAPER_ICONS = Object.freeze([
  { src: makePaperIconUri('#18181B'), mimeType: 'image/svg+xml', theme: 'light' },
  { src: makePaperIconUri('#F4F4F5'), mimeType: 'image/svg+xml', theme: 'dark' },
]);

export function getCodexPreferredPorts() {
  const envPort = Number.parseInt(String(process.env.MD_WORD_PREVIEW_PORT || ''), 10);
  if (Number.isInteger(envPort) && envPort >= 1024 && envPort <= 65535 && !CODEX_LOOPBACK_PORTS.includes(envPort)) {
    return [envPort, ...CODEX_LOOPBACK_PORTS];
  }
  return [...CODEX_LOOPBACK_PORTS];
}

export function isCodexLoopbackUrl(baseUrl) {
  try {
    const u = new URL(String(baseUrl || '').trim());
    const port = Number.parseInt(u.port || '0', 10);
    const host = u.hostname.toLowerCase();
    const isLoop = host === '127.0.0.1' || host === 'localhost';
    return u.protocol === 'http:' && isLoop && getCodexPreferredPorts().includes(port);
  } catch {
    return false;
  }
}

export function buildLoopbackDomains(extraOrigin = '') {
  const list = [];
  for (const p of getCodexPreferredPorts()) {
    list.push(`http://127.0.0.1:${p}`, `http://localhost:${p}`);
  }
  const raw = String(extraOrigin || '').trim();
  if (raw) {
    try {
      const u = new URL(raw);
      const portPart = u.port ? `:${u.port}` : '';
      list.push(u.origin, `${u.protocol}//127.0.0.1${portPart}`, `${u.protocol}//localhost${portPart}`);
    } catch {}
  }
  return [...new Set(list)];
}

export function buildUiResourceMeta(extraOrigin = '', surface = 'file') {
  const domains = buildLoopbackDomains(extraOrigin);
  const availableDisplayModes = ['fullscreen', 'inline'];
  const preferredDisplayMode = 'fullscreen';
  return {
    ui: {
      prefersBorder: false,
      availableDisplayModes,
      preferredDisplayMode,
      permissions: { clipboardWrite: {} },
      csp: { connectDomains: domains, frameDomains: domains, resourceDomains: domains },
    },
    'openai/ui': {
      availableDisplayModes,
      preferredDisplayMode,
      permissions: { loopbackNetwork: {} },
    },
    'openai/widgetCSP': {
      connect_domains: domains,
      frame_domains: domains,
      resource_domains: domains,
    },
  };
}

export function listUiResources() {
  return [
    { uri: UI_SURFACES.file, name: 'paperpane-file-viewer', title: 'PaperPane 论文编辑器', mimeType: MCP_APP_MIME, _meta: buildUiResourceMeta('', 'file') },
    { uri: UI_SURFACES.thread, name: 'paperpane-thread-pane', title: 'PaperPane 论文侧栏', mimeType: MCP_APP_MIME, _meta: buildUiResourceMeta('', 'thread') },
    { uri: UI_SURFACES.global, name: 'paperpane-workspace', title: 'PaperPane 论文工作台', mimeType: MCP_APP_MIME, _meta: buildUiResourceMeta('', 'global') },
  ];
}

export function resolveSurfaceByUri(uri) {
  const s = String(uri || '').trim();
  for (const [surface, target] of Object.entries(UI_SURFACES)) {
    if (s === target) return surface;
  }
  return '';
}

export function buildCodexAppTools() {
  const icons = [...PAPER_ICONS];
  const readonlyAnn = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
  return [
    {
      name: 'paperpane_open_file',
      title: 'PaperPane 论文编辑器',
      description: 'Open and edit a local Word (.docx), Markdown (.md), or LaTeX (.tex) paper inside Codex Desktop with format-locking, inline-diff proposals, and 1-to-1 subagent dispatch.',
      icons,
      annotations: readonlyAnn,
      inputSchema: {
        type: 'object',
        properties: {
          file: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              resourceUri: { type: 'string' },
            },
            required: ['name', 'resourceUri'],
          },
        },
        required: ['file'],
      },
      _meta: {
        ui: {
          resourceUri: UI_SURFACES.file,
          visibility: ['app'],
          entrypoints: [{ type: 'file', extensions: [...PAPER_FILE_EXTENSIONS] }],
        },
        'openai/ui': {
          entrypoints: [{ type: 'file', extensions: [...PAPER_FILE_EXTENSIONS] }],
        },
        'openai/iconStyle': 'monochrome',
      },
    },
    {
      name: 'paperpane_thread_editor',
      title: 'PaperPane 论文侧栏',
      description: 'Open the PaperPane live paper editor and AI proposal review workbench beside this Codex thread.',
      icons,
      annotations: readonlyAnn,
      inputSchema: {
        type: 'object',
        properties: {
          file_path: { type: 'string', description: 'Optional absolute path to a local .docx, .md, or .tex file to open immediately.' },
        },
      },
      _meta: {
        ui: {
          resourceUri: UI_SURFACES.thread,
          entrypoints: [{ type: 'thread' }],
        },
        'openai/ui': { entrypoints: [{ type: 'thread' }] },
        'openai/iconStyle': 'monochrome',
      },
    },
    {
      name: 'paperpane_workspace',
      title: 'PaperPane 论文工作台',
      description: 'Open the full PaperPane paper editing workspace from Codex primary navigation.',
      icons,
      annotations: readonlyAnn,
      inputSchema: { type: 'object', properties: {} },
      _meta: {
        ui: {
          resourceUri: UI_SURFACES.global,
          visibility: ['app'],
          entrypoints: [{ type: 'global' }],
        },
        'openai/ui': { entrypoints: [{ type: 'global' }] },
        'openai/iconStyle': 'monochrome',
      },
    },
    {
      name: 'paperpane_bootstrap_session',
      title: 'Bootstrap PaperPane local session',
      description: 'App-only helper called by the PaperPane Codex MCP App to start/reuse the local loopback editor server and resolve the active file path.',
      annotations: readonlyAnn,
      inputSchema: {
        type: 'object',
        properties: {
          file_name: { type: 'string' },
          file_path: { type: 'string' },
          surface: { type: 'string' },
        },
      },
      _meta: { ui: { visibility: ['app'] } },
    },
  ];
}

function escapeHtmlAttr(str) {
  return String(str || '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function buildCodexAppShellHtml({ surface = 'file', loopbackOrigin = '', title = 'PaperPane 论文编辑器' } = {}) {
  const safeSurface = escapeHtmlAttr(surface);
  const safeOrigin = escapeHtmlAttr(loopbackOrigin);
  const safeTitle = escapeHtmlAttr(title);
  const clientCode = `(${codexAppShellClientMain.toString()})();`;
  return `<!doctype html>
<html lang="zh-CN" data-surface="${safeSurface}" data-loopback="${safeOrigin}">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${safeTitle}</title>
<style>
  :root { color-scheme: light dark; --sa-top: 0px; --sa-right: 0px; --sa-bottom: 0px; --sa-left: 0px; --occ-bottom: 0px; }
  html, body { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", sans-serif; background: var(--color-background-primary, light-dark(#f7f8fa, #14161a)); color: var(--color-text-primary, light-dark(#1f2328, #e6edf3)); }
  #stage { position: fixed; inset: var(--sa-top) var(--sa-right) calc(var(--sa-bottom) + var(--occ-bottom)) var(--sa-left); }
  #ppFrame { position: absolute; inset: 0; width: 100%; height: 100%; border: 0; display: none; background: transparent; }
  #statusPane { position: absolute; inset: 0; z-index: 10; display: flex; align-items: center; justify-content: center; padding: 24px; box-sizing: border-box; background: var(--color-background-primary, light-dark(#f7f8fa, #14161a)); }
  .card { max-width: 520px; width: 100%; border: 1px solid rgba(128,128,128,.24); border-radius: 14px; padding: 20px 22px; background: var(--color-background-secondary, light-dark(#ffffff, #1d2128)); box-shadow: 0 8px 28px rgba(0,0,0,.12); }
  .card h2 { margin: 0 0 8px; font-size: 16px; font-weight: 600; }
  .card p { margin: 6px 0; font-size: 13px; line-height: 1.55; opacity: .88; }
  .meta { margin-top: 10px; padding: 10px 12px; border-radius: 8px; background: rgba(128,128,128,.1); font-family: ui-monospace, Consolas, monospace; font-size: 11.5px; white-space: pre-wrap; word-break: break-all; }
  .actions { margin-top: 14px; display: flex; gap: 8px; flex-wrap: wrap; }
  button { appearance: none; border: 1px solid rgba(37,99,235,.4); background: #2563eb; color: #fff; border-radius: 8px; padding: 7px 14px; font-size: 13px; cursor: pointer; }
  button.sec { background: transparent; color: inherit; border-color: rgba(128,128,128,.35); }
</style>
</head>
<body>
<div id="stage">
  <div id="statusPane"><div class="card">
    <h2 id="stTitle">PaperPane 正在连接 Codex 原生工作台…</h2>
    <p id="stDesc">正在握手 MCP Apps 并同步本机论文编辑服务（支持 Word .docx / Markdown / LaTeX 无损编辑与 1-to-1 子代理审阅）。</p>
    <div id="stMeta" class="meta">surface=${safeSurface}</div>
    <div id="stActions" class="actions" style="display:none">
      <button id="btnRetry" type="button">重新连接</button>
      <button id="btnCopyUrl" type="button" class="sec">复制本地地址</button>
    </div>
  </div></div>
  <iframe id="ppFrame" title="PaperPane" allow="clipboard-read; clipboard-write"></iframe>
</div>
<script>${clientCode}</script>
</body>
</html>`;
}

function codexAppShellClientMain() {
  const SURFACE = document.documentElement.dataset.surface || 'file';
  const frameEl = document.getElementById('ppFrame');
  const statusPane = document.getElementById('statusPane');
  const stTitle = document.getElementById('stTitle');
  const stDesc = document.getElementById('stDesc');
  const stMeta = document.getElementById('stMeta');
  const stActions = document.getElementById('stActions');
  const btnRetry = document.getElementById('btnRetry');
  const btnCopyUrl = document.getElementById('btnCopyUrl');
  const shellNonce = (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function')
    ? crypto.randomUUID()
    : `pp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;

  let rpcId = 1;
  const pending = new Map();
  let hostCaps = {};
  let hostCtx = {};
  let activeFileInput = null;
  let activeSession = null;
  let frameOrigin = '';
  let frameReady = false;
  let initializedDone = false;
  let bootStarted = false;
  let bootSeq = 0;
  let fallbackBootTimer = null;
  let loadWatchTimer = null;
  const queuedNotifications = [];

  function fileBaseName(p) {
    const s = String(p || '').trim();
    return s ? (s.split(/[\\/]/).pop() || '') : '';
  }
  function postToHost(msg) {
    if (window.parent && window.parent !== window) window.parent.postMessage(msg, '*');
  }
  function requestHost(method, params) {
    const id = rpcId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (pending.delete(id)) reject(new Error('Host RPC timeout: ' + method));
      }, 20000);
      pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      postToHost({ jsonrpc: '2.0', id, method, params });
    });
  }
  function notifyHost(method, params) {
    postToHost({ jsonrpc: '2.0', method, params });
  }
  function setStatus(title, desc, metaText, showActions) {
    stTitle.textContent = title;
    stDesc.textContent = desc;
    if (metaText !== undefined) stMeta.textContent = metaText;
    stActions.style.display = showActions ? 'flex' : 'none';
    statusPane.style.display = 'flex';
  }
  function computeOccludingBottom() {
    const rects = Array.isArray(hostCtx['openai/occludingRects']) ? hostCtx['openai/occludingRects'] : [];
    let occBottom = 0;
    const vh = window.innerHeight || 0;
    for (const r of rects) {
      if (r && typeof r.y === 'number' && typeof r.width === 'number' && typeof r.height === 'number' && r.width > 0 && r.height > 0 && vh > 0 && r.y > vh * 0.55) {
        occBottom = Math.max(occBottom, Math.max(0, vh - r.y) + 8);
      }
    }
    return occBottom;
  }
  function applyHostContext(ctx) {
    if (ctx && typeof ctx === 'object') Object.assign(hostCtx, ctx);
    if (hostCtx.theme) document.documentElement.style.colorScheme = hostCtx.theme;
    const vars = hostCtx.styles && hostCtx.styles.variables;
    const forwardedVars = {};
    if (vars && typeof vars === 'object') {
      for (const [k, v] of Object.entries(vars)) {
        if (k.startsWith('--') && typeof v === 'string') {
          document.documentElement.style.setProperty(k, v);
          forwardedVars[k] = v;
        }
      }
    }
    if (hostCtx.safeAreaInsets) {
      for (const side of ['top', 'right', 'bottom', 'left']) {
        const px = Math.max(0, Number(hostCtx.safeAreaInsets[side]) || 0);
        document.documentElement.style.setProperty('--sa-' + side, px + 'px');
      }
    }
    const occBottom = computeOccludingBottom();
    document.documentElement.style.setProperty('--occ-bottom', occBottom + 'px');
    if (frameReady && frameEl.contentWindow && frameOrigin) {
      try {
        frameEl.contentWindow.postMessage({
          type: 'mdwp:codex-host-context',
          nonce: shellNonce,
          theme: hostCtx.theme || '',
          capabilities: hostCaps,
          occludingBottom: occBottom,
          cssVariables: forwardedVars,
        }, frameOrigin);
      } catch {}
    }
  }

  function parseToolPayload(res) {
    if (!res || typeof res !== 'object') return null;
    if (res.structuredContent && typeof res.structuredContent === 'object') return res.structuredContent;
    const text = Array.isArray(res.content)
      ? res.content.filter((c) => c && c.type === 'text').map((c) => c.text).join('\n')
      : '';
    try { return JSON.parse(text); } catch { return { ok: false, error: text || 'Empty tool response' }; }
  }

  function mountEditorFrame(sess) {
    activeSession = sess;
    if (!sess || !sess.url || !sess.baseUrl) {
      setStatus('本地服务启动失败', (sess && sess.error) || '未返回有效本地服务地址', JSON.stringify(sess || {}, null, 2), true);
      return;
    }
    let u;
    let nextOrigin = '';
    try {
      u = new URL(sess.url);
      nextOrigin = new URL(sess.baseUrl).origin;
    } catch (err) {
      setStatus('本地服务地址无效', err && err.message ? err.message : String(err), String(sess.url || ''), true);
      return;
    }
    const targetFile = String(sess.filePath || '').trim();
    if (targetFile) {
      const bn = fileBaseName(targetFile);
      if (bn) document.title = bn;
    } else if (activeFileInput && activeFileInput.name) {
      document.title = String(activeFileInput.name);
    }
    if (frameReady && frameEl.contentWindow && frameOrigin && frameOrigin === nextOrigin) {
      if (targetFile) {
        try { frameEl.contentWindow.postMessage({ type: 'mdwp:open-file', nonce: shellNonce, path: targetFile }, frameOrigin); } catch {}
      }
      statusPane.style.display = 'none';
      frameEl.style.display = 'block';
      return;
    }
    frameOrigin = nextOrigin;
    u.searchParams.set('host', 'codex-app');
    u.searchParams.set('surface', SURFACE);
    if (targetFile) u.searchParams.set('file', targetFile);
    else if (SURFACE === 'file') u.searchParams.set('noRestoreLast', '1');
    u.hash = 'codexNonce=' + encodeURIComponent(shellNonce);
    frameReady = false;
    frameEl.src = u.toString();
    frameEl.style.display = 'block';
    clearTimeout(loadWatchTimer);
    loadWatchTimer = setTimeout(() => {
      if (!frameReady) {
        setStatus(
          '等待本地 PaperPane 界面加载（请检查回环网络权限）',
          '若 Codex 弹出 Device access / Loopback network 权限提示请点击允许；或点击“重新连接”。也可复制本地地址验证服务是否可达。',
          'surface=' + SURFACE + '\nbaseUrl=' + sess.baseUrl + '\nfile=' + (targetFile || '(未指定)'),
          true
        );
      }
    }, 4500);
  }

  async function bootstrapSession(explicitPath) {
    clearTimeout(fallbackBootTimer);
    bootStarted = true;
    const mySeq = ++bootSeq;
    const args = { surface: SURFACE };
    if (explicitPath) args.file_path = explicitPath;
    if (activeFileInput && activeFileInput.name) args.file_name = activeFileInput.name;
    if (!frameReady) {
      setStatus('正在拉起本机 PaperPane 编辑核心…', '正在通过 MCP 工具解析文档路径并复用共享本地服务。', 'surface=' + SURFACE + (args.file_name ? '\nfile=' + args.file_name : ''), false);
    }
    try {
      const raw = await requestHost('tools/call', { name: 'paperpane_bootstrap_session', arguments: args });
      if (mySeq !== bootSeq) return;
      const data = parseToolPayload(raw);
      if (!data || data.ok === false) {
        setStatus('无法初始化 PaperPane 会话', (data && data.error) || 'paperpane_bootstrap_session 返回错误', JSON.stringify(data || raw, null, 2), true);
        return;
      }
      mountEditorFrame(data);
    } catch (err) {
      if (mySeq !== bootSeq) return;
      setStatus('连接本机 MCP 服务失败', err && err.message ? err.message : String(err), 'surface=' + SURFACE, true);
    }
  }

  async function handleChildMessage(msg) {
    if (!msg || typeof msg !== 'object' || msg.nonce !== shellNonce) return;
    if (msg.type === 'mdwp:codex-app-ready') {
      frameReady = true;
      clearTimeout(loadWatchTimer);
      statusPane.style.display = 'none';
      frameEl.style.display = 'block';
      applyHostContext({});
      return;
    }
    if (msg.type === 'mdwp:file-opened' && msg.path) {
      if (activeSession) activeSession.filePath = String(msg.path);
      const bn = fileBaseName(msg.path);
      if (bn) document.title = bn;
      syncModelContext({ filePath: msg.path, fileName: bn });
      return;
    }
    if (msg.type === 'mdwp:context-update') {
      syncModelContext(msg);
      return;
    }
    if (msg.type === 'mdwp:dispatch-agent') {
      const reqId = msg.requestId || '';
      const mode = msg.mode || 'main';
      const prompt = String(msg.prompt || '').trim();
      const target = mode === 'new_conv' ? 'new' : 'active';
      const send = mode !== 'comment';
      const reply = (payload) => {
        if (frameEl.contentWindow && frameOrigin) {
          try { frameEl.contentWindow.postMessage({ type: 'mdwp:dispatch-result', nonce: shellNonce, requestId: reqId, ...payload }, frameOrigin); } catch {}
        }
      };
      if (!prompt) return reply({ ok: false, error: '派发内容为空' });
      const supportsOaiMsg = Boolean(hostCaps && hostCaps.experimental && hostCaps.experimental['openai/message']);
      if (hostCaps && Object.keys(hostCaps).length > 0 && !hostCaps.message && !supportsOaiMsg) {
        return reply({ ok: false, error: '当前宿主未启用 ui/message 能力' });
      }
      if (!supportsOaiMsg && (target !== 'active' || !send)) {
        return reply({ ok: false, error: '当前宿主不支持草稿填入或新开对话（openai/message）' });
      }
      try {
        const params = { role: 'user', content: [{ type: 'text', text: prompt }] };
        if (supportsOaiMsg) params._meta = { 'openai/message': { target, send } };
        await requestHost('ui/message', params);
        reply({ ok: true, channel: 'codex_ui_message', target, send });
      } catch (err) {
        reply({ ok: false, error: err && err.message ? err.message : String(err) });
      }
    }
  }

  let lastCtxTimer = null;
  function syncModelContext(info) {
    clearTimeout(lastCtxTimer);
    lastCtxTimer = setTimeout(() => {
      const hasCtxCap = Boolean(hostCaps && (hostCaps.updateModelContext || (hostCaps.experimental && hostCaps.experimental['openai/modelContext'])));
      if (!hasCtxCap) return;
      const hasExplicitPath = info && Object.prototype.hasOwnProperty.call(info, 'filePath');
      if (hasExplicitPath && activeSession) activeSession.filePath = String(info.filePath || '').trim();
      const filePath = String(hasExplicitPath ? (info.filePath || '') : ((activeSession && activeSession.filePath) || '')).trim();
      const fileName = String((info && info.fileName) || fileBaseName(filePath)).trim();
      const structured = {
        app: 'paper-pane',
        surface: SURFACE,
        filePath: filePath || null,
        fileName: fileName || null,
        openBlocks: Number(info.openBlockCount) || 0,
        openFigures: Number(info.openFigureCount) || 0,
        pendingProposals: Number(info.pendingProposalCount) || 0,
      };
      const payload = { structuredContent: structured };
      const sel = info.selection && String(info.selection).trim();
      if (sel) {
        payload.content = [{ type: 'text', text: '当前 PaperPane 选区（' + (fileName || '当前文档') + '）：\n' + sel.slice(0, 1200), _meta: { 'openai/group': { title: 'PaperPane 论文上下文' } } }];
      } else if (hostCaps.updateModelContext && !hostCaps.updateModelContext.structuredContent && filePath) {
        payload.content = [{ type: 'text', text: 'PaperPane 当前文档：' + filePath + '（待改段落 ' + structured.openBlocks + '，待改插图 ' + structured.openFigures + '，待验收提案 ' + structured.pendingProposals + '）', annotations: { audience: ['assistant'] } }];
      }
      requestHost('ui/update-model-context', payload).catch(() => {});
    }, 220);
  }

  function handleHostNotification(msg) {
    if (msg.method === 'ui/notifications/host-context-changed') {
      applyHostContext(msg.params || {});
    } else if (msg.method === 'ui/notifications/tool-input') {
      const args = (msg.params && msg.params.arguments) || {};
      if (args.file && typeof args.file === 'object') {
        activeFileInput = args.file;
        if (args.file.name) document.title = String(args.file.name);
      }
      bootstrapSession(typeof args.file_path === 'string' ? args.file_path : '');
    } else if (msg.method === 'ui/notifications/tool-result') {
      if (SURFACE === 'file') {
        if (!bootStarted) bootstrapSession('');
      } else if (!bootStarted) {
        const data = parseToolPayload(msg.params);
        bootstrapSession((data && data.filePath) || '');
      }
    }
  }

  window.addEventListener('resize', () => applyHostContext(null));
  window.addEventListener('message', (e) => {
    if (frameEl.contentWindow && e.source === frameEl.contentWindow) {
      if (!frameOrigin || e.origin !== frameOrigin) return;
      handleChildMessage(e.data);
      return;
    }
    if (e.source !== window.parent) return;
    const msg = e.data;
    if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0') return;
    if (msg.id !== undefined && msg.method === undefined) {
      const slot = pending.get(msg.id);
      if (!slot) return;
      pending.delete(msg.id);
      if (msg.error) slot.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
      else slot.resolve(msg.result);
      return;
    }
    if (msg.id !== undefined && msg.method) {
      if (msg.method === 'ping' || msg.method === 'ui/resource-teardown') {
        postToHost({ jsonrpc: '2.0', id: msg.id, result: {} });
      } else {
        postToHost({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Method not found: ' + msg.method } });
      }
      return;
    }
    if (!initializedDone) { queuedNotifications.push(msg); return; }
    handleHostNotification(msg);
  });

  btnRetry.onclick = () => bootstrapSession((activeSession && activeSession.filePath) || '');
  btnCopyUrl.onclick = () => {
    const u = (activeSession && activeSession.url) || '';
    if (u && navigator.clipboard) navigator.clipboard.writeText(u).catch(() => {});
  };

  (async () => {
    try {
      const initRes = await requestHost('ui/initialize', {
        protocolVersion: '2026-01-26',
        appInfo: { name: 'paper-pane', version: '2.4.0' },
        appCapabilities: { availableDisplayModes: ['fullscreen', 'inline'] },
      });
      hostCaps = (initRes && initRes.hostCapabilities) || {};
      applyHostContext((initRes && initRes.hostContext) || {});
      notifyHost('ui/notifications/initialized', {});
      initializedDone = true;
      while (queuedNotifications.length) handleHostNotification(queuedNotifications.shift());
      if (SURFACE !== 'file' && !bootStarted) {
        fallbackBootTimer = setTimeout(() => { if (!bootStarted) bootstrapSession(''); }, 900);
      }
    } catch (err) {
      setStatus('未检测到 MCP Apps 宿主环境', err && err.message ? err.message : String(err), '请在 Codex Desktop 插件中打开本页面。', false);
    }
  })();
}
