'use strict';

const vscode = require('vscode');
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const os = require('node:os');
const { spawn, spawnSync } = require('node:child_process');

let coreProc = null;
let coreInfo = null;
let coreStartPromise = null;

function resolveCoreServerPath(extensionPath) {
  const candidates = [
    path.join(extensionPath, 'core', 'server.mjs'),
    path.resolve(extensionPath, '..', '..', 'core', 'server.mjs'),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  throw new Error('找不到内置 core/server.mjs，请重新构建或安装 md-word-preview 扩展');
}

function resolveNodeRuntime() {
  try {
    const chk = spawnSync('node', ['-v'], { encoding: 'utf8', timeout: 2500, windowsHide: true });
    if (chk.status === 0 && /^v(\d+)/.test((chk.stdout || '').trim())) {
      const major = Number.parseInt(RegExp.$1, 10);
      if (major >= 18) return { cmd: 'node', extraEnv: {} };
    }
  } catch {}
  return { cmd: process.execPath, extraEnv: { ELECTRON_RUN_AS_NODE: '1' } };
}

function getConfig() {
  const cfg = vscode.workspace.getConfiguration('mdWordPreview');
  return {
    followActiveMarkdown: cfg.get('followActiveMarkdown', true),
    dataDir: String(cfg.get('dataDir', '') || '').trim(),
    pythonPath: String(cfg.get('pythonPath', '') || '').trim(),
    renderBackend: String(cfg.get('renderBackend', 'auto') || 'auto').trim(),
  };
}

async function ensureCoreRunning(extensionPath) {
  if (coreInfo && coreProc && !coreProc.killed) return coreInfo;
  if (coreStartPromise) return coreStartPromise;

  const promise = new Promise((resolveP, rejectP) => {
    const serverScript = resolveCoreServerPath(extensionPath);
    const cfg = getConfig();
    const token = crypto.randomBytes(12).toString('hex');
    const rt = resolveNodeRuntime();
    const args = [serverScript, '--host', '127.0.0.1', '--port', '0', '--mode', 'vscode', '--token', token];
    if (cfg.dataDir) args.push('--data-dir', cfg.dataDir);
    if (cfg.pythonPath) args.push('--python', cfg.pythonPath);
    if (cfg.renderBackend) args.push('--backend', cfg.renderBackend);

    const env = { ...process.env, ...rt.extraEnv };
    delete env.ANTIGRAVITY_SIDECAR_WEB_PORT;
    delete env.ANTIGRAVITY_SIDECAR_UI_TOKEN;
    delete env.ANTIGRAVITY_LS_ADDRESS;
    delete env.ANTIGRAVITY_CSRF_TOKEN;
    delete env.ANTIGRAVITY_AGENTAPI_EXE;
    delete env.ANTIGRAVITY_CONVERSATION_ID;
    if (!env.MD_WORD_PREVIEW_SCAN_ROOTS && Array.isArray(vscode.workspace.workspaceFolders) && vscode.workspace.workspaceFolders.length) {
      env.MD_WORD_PREVIEW_SCAN_ROOTS = vscode.workspace.workspaceFolders
        .map((f) => f && f.uri && f.uri.fsPath)
        .filter(Boolean)
        .join(process.platform === 'win32' ? ';' : ':');
    }

    const child = spawn(rt.cmd, args, {
      cwd: path.dirname(serverScript),
      env,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    coreProc = child;

    let settled = false;
    let stdoutBuf = '';
    let stderrBuf = '';
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        try { child.kill(); } catch {}
        rejectP(new Error(`启动 md-word-preview 核心超时: ${stderrBuf.slice(-300)}`));
      }
    }, 15000);

    child.on('error', (err) => {
      if (coreProc === child) {
        coreProc = null;
        coreInfo = null;
      }
      if (coreStartPromise === promise) coreStartPromise = null;
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        rejectP(new Error(`启动 md-word-preview 核心失败: ${err && err.message ? err.message : err}`));
      }
    });
    child.stdout.on('data', (chunk) => {
      if (settled) return;
      stdoutBuf = (stdoutBuf + chunk.toString('utf8')).slice(-4096);
      const m = stdoutBuf.match(/listening on (http:\/\/127\.0\.0\.1:(\d+))/);
      if (m) {
        settled = true;
        clearTimeout(timer);
        const info = { baseUrl: m[1], port: Number.parseInt(m[2], 10), token, dataDir: cfg.dataDir };
        if (coreProc === child) coreInfo = info;
        resolveP(info);
      }
    });
    child.stderr.on('data', (chunk) => {
      stderrBuf = (stderrBuf + chunk.toString('utf8')).slice(-4096);
    });
    child.on('exit', () => {
      if (coreProc === child) {
        coreProc = null;
        coreInfo = null;
      }
      if (coreStartPromise === promise) coreStartPromise = null;
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        rejectP(new Error(`md-word-preview 核心异常退出: ${stderrBuf.slice(-300)}`));
      }
    });
  });
  coreStartPromise = promise;

  try {
    return await promise;
  } finally {
    if (coreStartPromise === promise) coreStartPromise = null;
  }
}

function getActiveMarkdownPath() {
  const ed = vscode.window.activeTextEditor;
  if (!ed || !ed.document || ed.document.isUntitled) return '';
  const fsPath = ed.document.uri.fsPath || '';
  return /\.(md|markdown|tex|docx)$/i.test(fsPath) ? fsPath : '';
}

async function notifyCoreOpenFile(filePath) {
  if (!coreInfo || !filePath) return;
  try {
    await fetch(`${coreInfo.baseUrl}/api/open-file`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Sidecar-Token': coreInfo.token,
      },
      body: JSON.stringify({ path: filePath, source: 'vscode-ext' }),
    });
  } catch {}
}

function escHtmlAttr(s) {
  return String(s || '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

async function buildWebviewHtml(info, initialFile = '') {
  const extOriginUri = await vscode.env.asExternalUri(vscode.Uri.parse(info.baseUrl));
  const target = new URL(extOriginUri.toString(true));
  target.searchParams.set('token', info.token);
  target.searchParams.set('host', 'vscode');
  if (initialFile) target.searchParams.set('file', initialFile);
  const frameSrc = target.toString();
  const frameOrigin = target.origin;
  const nonce = crypto.randomBytes(12).toString('hex');

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; frame-src ${frameOrigin} http://127.0.0.1:* http://localhost:*; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';" />
  <style>
    html, body, iframe { margin: 0; padding: 0; width: 100%; height: 100%; border: 0; overflow: hidden; background: transparent; }
  </style>
</head>
<body>
  <iframe id="mdwpFrame" src="${escHtmlAttr(frameSrc)}" allow="clipboard-read; clipboard-write"></iframe>
  <script nonce="${nonce}">
    const vscodeApi = typeof acquireVsCodeApi === 'function' ? acquireVsCodeApi() : null;
    const frame = document.getElementById('mdwpFrame');
    const targetOrigin = ${JSON.stringify(frameOrigin)};
    window.addEventListener('message', (ev) => {
      if (ev.origin === targetOrigin && frame && ev.source === frame.contentWindow && ev.data && ev.data.type === 'mdwp:dispatch-agent' && vscodeApi) {
        vscodeApi.postMessage({
          type: 'mdwp:dispatch-agent',
          prompt: String(ev.data.prompt || '').slice(0, 65536),
        });
        return;
      }
      if (ev.data && ev.data.type === 'mdwp:open-file' && frame && frame.contentWindow) {
        frame.contentWindow.postMessage({ type: 'mdwp:open-file', path: String(ev.data.path || '') }, targetOrigin);
      }
    });
  </script>
</body>
</html>`;
}

async function handleWebviewDispatchMessage(msg) {
  if (!msg || msg.type !== 'mdwp:dispatch-agent' || typeof msg.prompt !== 'string') return;
  const prompt = msg.prompt.trim().slice(0, 65536);
  if (!prompt) return;
  try { await vscode.env.clipboard.writeText(prompt); } catch {}
  try {
    await vscode.commands.executeCommand('workbench.action.chat.open', { query: prompt });
    return;
  } catch {}
  vscode.window.showInformationMessage('PaperPane：已将子代理修改指令复制到剪贴板，可直接粘贴到对话窗口执行。');
}

class MdWordPreviewViewProvider {
  constructor(extensionPath) {
    this.extensionPath = extensionPath;
    this.view = null;
    this.attachedToken = '';
    this.msgSubscription = null;
  }

  async resolveWebviewView(webviewView) {
    if (this.msgSubscription) { try { this.msgSubscription.dispose(); } catch {} this.msgSubscription = null; }
    this.view = webviewView;
    webviewView.webview.options = { enableScripts: true };
    const msgSub = webviewView.webview.onDidReceiveMessage((msg) => { handleWebviewDispatchMessage(msg).catch(() => {}); });
    this.msgSubscription = msgSub;
    webviewView.onDidDispose(() => {
      try { msgSub.dispose(); } catch {}
      if (this.msgSubscription === msgSub) this.msgSubscription = null;
      if (this.view === webviewView) {
        this.view = null;
        this.attachedToken = '';
      }
    });
    await this.renderCurrent();
  }

  async renderCurrent(explicitFile = '') {
    if (!this.view) return;
    try {
      const info = await ensureCoreRunning(this.extensionPath);
      const activeMd = explicitFile || getActiveMarkdownPath();
      this.attachedToken = info.token;
      this.view.webview.html = await buildWebviewHtml(info, activeMd);
    } catch (err) {
      const msg = escHtmlAttr(err && err.message ? err.message : String(err));
      this.view.webview.html = `<!DOCTYPE html><html><head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline';" /></head><body style="padding:16px;font-family:sans-serif;color:#ef4444;"><h3>PaperPane 论文侧栏启动失败</h3><p>${msg}</p></body></html>`;
    }
  }

  async openFile(filePath) {
    if (!filePath) return;
    const info = await ensureCoreRunning(this.extensionPath);
    if (this.view && this.attachedToken !== info.token) {
      await this.renderCurrent(filePath);
      return;
    }
    await notifyCoreOpenFile(filePath);
    if (this.view) {
      this.view.webview.postMessage({ type: 'mdwp:open-file', path: filePath });
    }
  }
}

function activate(context) {
  const provider = new MdWordPreviewViewProvider(context.extensionPath);
  let splitPanel = null;
  let splitPanelToken = '';

  async function restartCoreAndReloadViews() {
    deactivate();
    const activeMd = getActiveMarkdownPath();
    if (provider.view) await provider.renderCurrent(activeMd);
    if (splitPanel) {
      const info = await ensureCoreRunning(context.extensionPath);
      splitPanelToken = info.token;
      splitPanel.webview.html = await buildWebviewHtml(info, activeMd);
    }
  }

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider('mdWordPreview.sidebar', provider, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('mdWordPreview.openCurrentFile', async (resourceUri) => {
      const targetPath = (resourceUri && resourceUri.fsPath) ? resourceUri.fsPath : getActiveMarkdownPath();
      await vscode.commands.executeCommand('mdWordPreview.sidebar.focus');
      await ensureCoreRunning(context.extensionPath);
      if (targetPath) await provider.openFile(targetPath);
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('mdWordPreview.openInColumn', async (resourceUri) => {
      const info = await ensureCoreRunning(context.extensionPath);
      const mdPath = (resourceUri && resourceUri.fsPath) ? resourceUri.fsPath : getActiveMarkdownPath();
      if (splitPanel) {
        splitPanel.reveal(vscode.ViewColumn.Beside, true);
        if (splitPanelToken !== info.token) {
          splitPanelToken = info.token;
          splitPanel.webview.html = await buildWebviewHtml(info, mdPath);
          return;
        }
        if (mdPath) {
          await notifyCoreOpenFile(mdPath);
          splitPanel.webview.postMessage({ type: 'mdwp:open-file', path: mdPath });
        }
        return;
      }
      const panel = vscode.window.createWebviewPanel(
        'mdWordPreviewPanel',
        'PaperPane 论文侧栏',
        { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true },
        { enableScripts: true, retainContextWhenHidden: true },
      );
      splitPanel = panel;
      splitPanelToken = info.token;
      const panelMsgSub = panel.webview.onDidReceiveMessage((msg) => { handleWebviewDispatchMessage(msg).catch(() => {}); });
      panel.onDidDispose(() => {
        try { panelMsgSub.dispose(); } catch {}
        if (splitPanel === panel) {
          splitPanel = null;
          splitPanelToken = '';
        }
      });
      const html = await buildWebviewHtml(info, mdPath);
      if (splitPanel === panel) panel.webview.html = html;
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('mdWordPreview.toggleFollow', async () => {
      const cfg = vscode.workspace.getConfiguration('mdWordPreview');
      const next = !cfg.get('followActiveMarkdown', true);
      await cfg.update('followActiveMarkdown', next, vscode.ConfigurationTarget.Global);
      vscode.window.showInformationMessage(`PaperPane 论文侧栏：${next ? '已开启' : '已关闭'}自动跟随当前文档`);
    }),
  );

  context.subscriptions.push(
    vscode.window.onDidChangeActiveTextEditor(async () => {
      if (!getConfig().followActiveMarkdown) return;
      const mdPath = getActiveMarkdownPath();
      if (!mdPath || (!provider.view && !splitPanel)) return;
      const info = await ensureCoreRunning(context.extensionPath).catch(() => null);
      if (!info) return;
      if (provider.view) await provider.openFile(mdPath);
      if (splitPanel) {
        if (splitPanelToken !== info.token) {
          splitPanelToken = info.token;
          splitPanel.webview.html = await buildWebviewHtml(info, mdPath);
        } else {
          await notifyCoreOpenFile(mdPath);
          splitPanel.webview.postMessage({ type: 'mdwp:open-file', path: mdPath });
        }
      }
    }),
  );

  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (
        e.affectsConfiguration('mdWordPreview.dataDir') ||
        e.affectsConfiguration('mdWordPreview.pythonPath') ||
        e.affectsConfiguration('mdWordPreview.renderBackend')
      ) {
        restartCoreAndReloadViews().catch(() => {});
      }
    }),
  );
}

function cleanupStaleRuntime(pid, customDataDir) {
  if (!pid) return;
  try {
    const dir = customDataDir || process.env.MD_WORD_PREVIEW_DATA_DIR || path.join(os.homedir(), '.md-word-preview');
    const rtPath = path.join(dir, 'runtime.json');
    if (!fs.existsSync(rtPath)) return;
    const obj = JSON.parse(fs.readFileSync(rtPath, 'utf8'));
    if (obj && obj.instances && typeof obj.instances === 'object') {
      let changed = false;
      for (const [k, v] of Object.entries(obj.instances)) {
        if (v && Number(v.pid) === Number(pid)) { delete obj.instances[k]; changed = true; }
      }
      if (changed) {
        if (Object.keys(obj.instances).length === 0) fs.rmSync(rtPath, { force: true });
        else {
          const tmp = `${rtPath}.${process.pid}.tmp`;
          try {
            const writeOpts = process.platform === 'win32' ? 'utf8' : { encoding: 'utf8', mode: 0o600 };
            fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), writeOpts);
            fs.renameSync(tmp, rtPath);
          } finally {
            try { if (fs.existsSync(tmp)) fs.rmSync(tmp, { force: true }); } catch {}
          }
        }
      }
    }
  } catch {}
}

function deactivate() {
  const pid = coreProc && coreProc.pid;
  const customDir = coreInfo && coreInfo.dataDir;
  const procToKill = coreProc;
  coreProc = null;
  coreInfo = null;
  coreStartPromise = null;
  if (procToKill && !procToKill.killed) {
    try { procToKill.kill(); } catch {}
  }
  cleanupStaleRuntime(pid, customDir);
}

module.exports = { activate, deactivate };
