import { createHash, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { delimiter, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { listBlockTags, upsertBlockTag } from './lib/block-tags.mjs';
import { createBridge, extractMarkdownImageRefs, resolveResourceCandidate } from './lib/bridge.mjs';
import { PUBLIC_DIR, atomicWriteFileSync, isEntrypoint, normalizeConnectHost } from './lib/env.mjs';
import { assertTextPath, cleanAssetRelPath, listFigureTags, upsertFigureTag } from './lib/figure-tags.mjs';
import { createHistoryStore } from './lib/history.mjs';
import { clearRuntimeInfo, writeRuntimeInfo } from './lib/runtime-registry.mjs';

const STATIC_FILES = {
  '/': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/index.html': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/styles.css': { file: 'styles.css', type: 'text/css; charset=utf-8' },
  '/tex-parser.js': { file: 'tex-parser.js', type: 'application/javascript; charset=utf-8' },
  '/paper-editor.js': { file: 'paper-editor.js', type: 'application/javascript; charset=utf-8' },
  '/history-panel.js': { file: 'history-panel.js', type: 'application/javascript; charset=utf-8' },
  '/app.js': { file: 'app.js', type: 'application/javascript; charset=utf-8' },
};

const ASSET_MIME = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml; charset=utf-8',
  '.bmp': 'image/bmp', '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf',
};
const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.bmp']);
const WATCHED_UI_FILES = ['index.html', 'styles.css', 'tex-parser.js', 'paper-editor.js', 'history-panel.js', 'app.js'].map((f) => join(PUBLIC_DIR, f));

function sha1Hex(data) {
  return createHash('sha1').update(data).digest('hex');
}

function computeUiAssetVersion() {
  const s = WATCHED_UI_FILES.map((p) => {
    try { const st = statSync(p); return `${Math.round(st.mtimeMs)}:${st.size}`; } catch { return '0:0'; }
  }).join('|');
  return sha1Hex(s).slice(0, 12);
}

function computeTagsStamp(figFile, blkFile) {
  const one = (f) => {
    try { const st = statSync(f); return `${Math.round(st.mtimeMs)}:${st.size}`; } catch { return '0:0'; }
  };
  return `${one(figFile)}|${one(blkFile)}`;
}

function computeAssetsStamp(mdPath, mdText) {
  const baseDir = dirname(resolve(String(mdPath)));
  const parts = [];
  for (const rel of extractMarkdownImageRefs(mdText)) {
    const abs = resolveResourceCandidate(baseDir, rel);
    try { const st = statSync(abs); parts.push(`${rel}:${Math.round(st.mtimeMs)}:${st.size}`); }
    catch { parts.push(`${rel}:0:0`); }
  }
  return parts.length ? sha1Hex(parts.join('\n')).slice(0, 12) : 'none';
}

const UNIVERSAL_PRELOAD = `(function(){
  var q = new URLSearchParams(window.location.search || '');
  var inj = window.__ANTIGRAVITY_SIDECAR_CONFIG__ || null;
  var tok = (inj && typeof inj.token === 'string' ? inj.token : null) || q.get('token') || '';
  window.__WORD_PREVIEW_TOKEN__ = tok;
  window.__WORD_PREVIEW_HOST__ = q.get('host') || (inj ? 'agy' : 'standalone');
  window.sidecar = {
    fetch: function(url, opts) {
      var o = Object.assign({}, opts || {});
      var h = new Headers(o.headers || {});
      if (!h.has('Content-Type') && o.body) h.set('Content-Type', 'application/json');
      if (tok) h.set('X-Sidecar-Token', tok);
      o.headers = h;
      return fetch(url, o);
    },
    ui: { setTabTitle: function(t){ if (t) document.title = String(t); } }
  };
})();\n`;

const AGY_TOKEN_SHIM = `\n;(function(){
  if (!window.__WORD_PREVIEW_TOKEN__) {
    var inj = window.__ANTIGRAVITY_SIDECAR_CONFIG__ || null;
    var q = new URLSearchParams(window.__ANTIGRAVITY_SIDECAR_SEARCH__ || window.location.search || '');
    window.__WORD_PREVIEW_TOKEN__ = (inj && typeof inj.token === 'string' ? inj.token : '') || q.get('token') || '';
  }
})();\n`;

function loadPreloadJs(useAgySdk) {
  if (!useAgySdk) return UNIVERSAL_PRELOAD;
  const candidates = [join(homedir(), '.gemini', 'antigravity', 'lib', 'node_modules', 'sidecar_sdk', 'preload.js')];
  if (process.env.NODE_PATH) {
    for (const d of process.env.NODE_PATH.split(delimiter)) {
      if (d.trim()) candidates.push(join(d.trim(), 'sidecar_sdk', 'preload.js'));
    }
  }
  for (const c of candidates) {
    try { if (existsSync(c)) return readFileSync(c, 'utf8') + AGY_TOKEN_SHIM; } catch {}
  }
  return UNIVERSAL_PRELOAD;
}

function isLoopbackHostName(h) {
  const s = String(h || '').trim().toLowerCase();
  return s === '127.0.0.1' || s === 'localhost' || s === '::1' || s === '[::1]';
}

function isAllowedHost(req, hasToken) {
  const rawHost = String(req.headers.host || '').trim();
  if (!rawHost) return false;
  try {
    const parsed = new URL(`http://${rawHost}`);
    if (isLoopbackHostName(parsed.hostname)) return true;
    return Boolean(hasToken);
  } catch {
    return false;
  }
}

function isAllowedOrigin(req, hasToken) {
  const origin = String(req.headers.origin || '').trim();
  if (!origin) return true;
  if (origin === 'null') return false;
  if (/^vscode-webview:\/\//i.test(origin) || /^sidecar:\/\//i.test(origin)) return true;
  try {
    const u = new URL(origin);
    if (isLoopbackHostName(u.hostname)) return true;
    if (hasToken) {
      const fwd = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim().toLowerCase();
      if (fwd && u.host.toLowerCase() === fwd) return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function parseCliArgs(argv = process.argv.slice(2)) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => (i + 1 < argv.length ? argv[++i] : '');
    if (a === '--port' || a === '-p') opts.port = Number.parseInt(next(), 10);
    else if (a === '--host') opts.host = next();
    else if (a === '--file' || a === '-f') opts.file = next();
    else if (a === '--data-dir') opts.dataDir = next();
    else if (a === '--token') opts.token = next();
    else if (a === '--mode') opts.mode = next();
    else if (a === '--python') opts.python = next();
    else if (a === '--backend') opts.renderBackend = next();
    else if (a === '--no-registry') opts.registerRuntime = false;
    else if (!a.startsWith('-') && !opts.file && /\.(md|markdown|tex|txt)$/i.test(a)) opts.file = a;
  }
  return opts;
}

function sendJson(res, status, data) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(JSON.stringify(data));
}

function readJson(req, maxBytes = 2 * 1024 * 1024) {
  return new Promise((resolveP, rejectP) => {
    const ct = String(req.headers['content-type'] || '').toLowerCase();
    let total = 0;
    let tooLarge = false;
    const chunks = [];
    req.on('data', (c) => {
      if (tooLarge) return;
      total += c.length;
      if (total > maxBytes) { tooLarge = true; chunks.length = 0; return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (tooLarge) return rejectP(Object.assign(new Error('请求体过大'), { statusCode: 413 }));
      const s = Buffer.concat(chunks).toString('utf8').trim();
      if (!s) return resolveP({});
      if (ct && !ct.includes('application/json') && !ct.includes('+json')) {
        return rejectP(Object.assign(new Error('POST JSON 接口要求 Content-Type: application/json'), { statusCode: 415 }));
      }
      if (!ct && req.headers.origin) {
        return rejectP(Object.assign(new Error('缺少 Content-Type: application/json'), { statusCode: 415 }));
      }
      try { resolveP(JSON.parse(s)); } catch { rejectP(Object.assign(new Error('JSON 格式错误'), { statusCode: 400 })); }
    });
    req.on('error', rejectP);
  });
}

function verifyToken(req, url, expectedToken) {
  if (!expectedToken) return true;
  const h = req.headers['x-sidecar-token'];
  const provided = typeof h === 'string' && h ? h : (url.searchParams.get('token') || '');
  if (!provided) return false;
  const a = createHash('sha256').update(provided).digest();
  const b = createHash('sha256').update(expectedToken).digest();
  return timingSafeEqual(a, b) && provided.length === expectedToken.length;
}

export async function startServer(options = {}) {
  const isAgyEnv = Boolean(process.env.ANTIGRAVITY_SIDECAR_WEB_PORT);
  const mode = options.mode || (isAgyEnv ? 'agy' : 'standalone');
  const host = options.host || process.env.MD_WORD_PREVIEW_HOST || '127.0.0.1';
  const rawPort = options.port !== undefined
    ? options.port
    : (process.env.ANTIGRAVITY_SIDECAR_WEB_PORT || process.env.PORT || '3789');
  const requestedPort = Number.parseInt(String(rawPort), 10);
  if (!Number.isInteger(requestedPort) || requestedPort < 0 || requestedPort > 65535) {
    throw new Error(`非法端口参数: ${rawPort}`);
  }
  const uiToken = options.token !== undefined
    ? String(options.token || '')
    : String(process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN || process.env.MD_WORD_PREVIEW_TOKEN || '');
  if (!isLoopbackHostName(host) && !uiToken) {
    throw new Error(`禁止在非回环地址 (${host}) 无 --token 监听，请传入 --token`);
  }
  const initialFile = options.file ? resolve(String(options.file)) : '';
  const registerRuntime = options.registerRuntime !== false;
  const bootId = sha1Hex(`${process.pid}:${Date.now()}:${Math.random()}`).slice(0, 12);
  let inFlightSaves = 0;

  const bridge = createBridge({
    dataDir: options.dataDir,
    pythonOverride: options.python,
    renderBackend: options.renderBackend,
  });
  await bridge.ensureInit();
  const history = createHistoryStore(bridge.paths.historyDir);
  const dataDirReal = (() => { try { return realpathSync(bridge.paths.dataDir); } catch { return resolve(bridge.paths.dataDir); } })();
  function assertUserTextPath(p) {
    const abs = assertTextPath(p);
    const cmp = (() => { try { return existsSync(abs) ? realpathSync(abs) : abs; } catch { return abs; } })();
    const rel = relative(dataDirReal, cmp);
    const isOutside = rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel);
    if (!rel || !isOutside) {
      throw Object.assign(new Error('禁止通过文档接口访问插件内部数据目录'), { statusCode: 403 });
    }
    return abs;
  }
  if (initialFile && existsSync(initialFile)) {
    bridge.saveState({ lastFile: initialFile });
  }

  const preloadJs = loadPreloadJs(mode === 'agy' || isAgyEnv);
  const sseClients = new Set();
  function broadcast(eventName, payload) {
    const msg = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const res of sseClients) {
      try { res.write(msg); } catch { sseClients.delete(res); }
    }
  }
  const keepalive = setInterval(() => {
    for (const res of sseClients) {
      try { res.write(': ping\n\n'); } catch { sseClients.delete(res); }
    }
  }, 25000);
  keepalive.unref();

  async function handleApi(req, res, url, method) {
    const p = url.pathname;

    if (method === 'GET' && p === '/api/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
      });
      res.write(`event: hello\ndata: ${JSON.stringify({ bootId, mode })}\n\n`);
      sseClients.add(res);
      req.on('close', () => sseClients.delete(res));
      return;
    }

    if (method === 'GET' && p === '/api/bootstrap') {
      const state = bridge.loadState();
      const presets = bridge.listPresets();
      return sendJson(res, 200, {
        ok: true, state, presets,
        capabilities: bridge.getCapabilities(),
        initialFile, mode, bootId,
        assetVersion: computeUiAssetVersion(),
        dataDir: bridge.paths.dataDir,
      });
    }

    if (method === 'GET' && p === '/api/capabilities') {
      return sendJson(res, 200, { ok: true, capabilities: bridge.getCapabilities(true) });
    }

    if (method === 'POST' && p === '/api/open-file') {
      const body = await readJson(req);
      const abs = assertUserTextPath(body.path);
      if (!existsSync(abs)) return sendJson(res, 404, { ok: false, error: `文件不存在: ${abs}` });
      bridge.saveState({ lastFile: abs });
      broadcast('open-file', { path: abs, source: body.source || 'api', ts: Date.now() });
      return sendJson(res, 200, { ok: true, path: abs, listeners: sseClients.size });
    }

    if (method === 'GET' && p === '/api/files') {
      const state = bridge.loadState();
      const rootParam = (url.searchParams.get('root') || '').trim();
      const q = url.searchParams.get('q') || '';
      const roots = rootParam
        ? [rootParam]
        : [...new Set([state.lastFile ? dirname(state.lastFile) : '', ...(state.scanRoots || [])].filter(Boolean))];
      if (rootParam && existsSync(rootParam)) {
        bridge.saveState({ scanRoots: [...new Set([rootParam, ...(state.scanRoots || [])])].slice(0, 8) });
      }
      return sendJson(res, 200, { ok: true, roots, files: bridge.scanMarkdownFiles(roots, q) });
    }

    if (method === 'GET' && p === '/api/file') {
      const abs = assertUserTextPath(url.searchParams.get('path'));
      if (!existsSync(abs)) return sendJson(res, 404, { ok: false, error: `文件不存在: ${abs}` });
      const content = readFileSync(abs, 'utf8');
      const st = statSync(abs);
      const contentHash = sha1Hex(content);
      history.onFileObserved(abs, content, contentHash, { inFlightSaves });
      bridge.saveState({ lastFile: abs });
      return sendJson(res, 200, {
        ok: true, path: abs, content, mtimeMs: st.mtimeMs, size: st.size,
        contentHash,
        historyCount: history.getHistoryCount(abs),
        assetsStamp: computeAssetsStamp(abs, content),
        tagsStamp: computeTagsStamp(bridge.paths.figureTagsPath, bridge.paths.blockTagsPath),
        assetVersion: computeUiAssetVersion(),
        bootId,
      });
    }

    if (method === 'GET' && p === '/api/file/stat') {
      const abs = assertUserTextPath(url.searchParams.get('path'));
      if (!existsSync(abs)) {
        return sendJson(res, 404, { ok: false, exists: false, bootId, assetVersion: computeUiAssetVersion() });
      }
      const content = readFileSync(abs, 'utf8');
      const st = statSync(abs);
      const contentHash = sha1Hex(content);
      history.onFileObserved(abs, content, contentHash, { inFlightSaves });
      return sendJson(res, 200, {
        ok: true, exists: true, mtimeMs: st.mtimeMs, size: st.size,
        contentHash,
        historyCount: history.getHistoryCount(abs),
        assetsStamp: computeAssetsStamp(abs, content),
        tagsStamp: computeTagsStamp(bridge.paths.figureTagsPath, bridge.paths.blockTagsPath),
        assetVersion: computeUiAssetVersion(),
        bootId,
      });
    }

    if (method === 'POST' && p === '/api/file/resolve') {
      const out = bridge.resolveDroppedTarget((await readJson(req)) || {});
      return sendJson(res, out.ok ? 200 : 404, out);
    }

    if (method === 'POST' && p === '/api/file/save') {
      const body = await readJson(req, 10 * 1024 * 1024);
      const abs = assertUserTextPath(body.path);
      if (typeof body.content !== 'string') {
        return sendJson(res, 400, { ok: false, error: '缺少字符串类型的 content 字段' });
      }
      const nextContent = body.content;
      inFlightSaves++;
      try {
        const prevDiskContent = existsSync(abs) ? readFileSync(abs, 'utf8') : null;
        if (body.baseHash && !body.force) {
          if (prevDiskContent === null) {
            return sendJson(res, 409, { ok: false, conflict: true, error: '目标文件已在磁盘上被删除', path: abs, diskContent: '', diskHash: '' });
          }
          const diskHash = sha1Hex(prevDiskContent);
          if (diskHash !== body.baseHash && prevDiskContent !== nextContent) {
            history.onFileObserved(abs, prevDiskContent, diskHash, { inFlightSaves: 0 });
            const dst = statSync(abs);
            return sendJson(res, 409, {
              ok: false, conflict: true, error: '磁盘文件已被外部或 AI 更新',
              path: abs, diskContent: prevDiskContent, diskHash, mtimeMs: dst.mtimeMs, size: dst.size,
              historyCount: history.getHistoryCount(abs),
            });
          }
        }
        atomicWriteFileSync(abs, nextContent, 'utf8');
        const nextHash = sha1Hex(nextContent);
        history.onUserSave(abs, prevDiskContent, nextContent, nextHash);
        const st = statSync(abs);
        bridge.saveState({ lastFile: abs });
        return sendJson(res, 200, {
          ok: true, path: abs, mtimeMs: st.mtimeMs, size: st.size,
          contentHash: nextHash,
          historyCount: history.getHistoryCount(abs),
          assetsStamp: computeAssetsStamp(abs, nextContent),
        });
      } finally {
        inFlightSaves = Math.max(0, inFlightSaves - 1);
      }
    }

    if (method === 'POST' && p === '/api/render') {
      const body = await readJson(req, 10 * 1024 * 1024);
      const abs = assertUserTextPath(body.path);
      if (typeof body.content === 'string' && body.saveBeforeRender) {
        const prevDisk = existsSync(abs) ? readFileSync(abs, 'utf8') : null;
        if (body.baseHash && prevDisk !== null) {
          const diskHash = sha1Hex(prevDisk);
          if (diskHash !== body.baseHash && prevDisk !== body.content) {
            history.onFileObserved(abs, prevDisk, diskHash, { inFlightSaves: 0 });
            const dst = statSync(abs);
            return sendJson(res, 409, {
              ok: false, conflict: true, error: '渲染前检测到磁盘文件已被外部更新',
              path: abs, diskContent: prevDisk, diskHash, mtimeMs: dst.mtimeMs, size: dst.size,
            });
          }
        }
        atomicWriteFileSync(abs, body.content, 'utf8');
        history.onUserSave(abs, prevDisk, body.content, sha1Hex(body.content));
      }
      const presetId = body.presetId || bridge.loadState().lastPresetId || 'cn-thesis';
      const dpi = Math.max(72, Math.min(600, Math.round(Number(body.dpi) || 150)));
      bridge.saveState({ lastFile: abs, lastPresetId: presetId, dpi });
      const result = await bridge.renderWithCache({ mdPath: abs, presetId, dpi, force: Boolean(body.force), backend: body.backend || '' });
      return sendJson(res, 200, result);
    }

    if (method === 'GET' && p === '/api/asset') {
      const baseAbs = assertUserTextPath(url.searchParams.get('base'));
      if (!existsSync(baseAbs)) return sendJson(res, 404, { ok: false, error: '基准文档不存在' });
      const rel = cleanAssetRelPath(url.searchParams.get('rel'), { alreadyDecoded: true });
      if (!rel || isAbsolute(rel) || /^[A-Za-z]:/.test(rel)) return sendJson(res, 400, { ok: false, error: '非法图片路径' });
      const imgAbs = resolveResourceCandidate(dirname(baseAbs), rel);
      if (!existsSync(imgAbs) || !statSync(imgAbs).isFile()) return sendJson(res, 404, { ok: false, error: `图片不存在: ${imgAbs}` });
      const imgReal = realpathSync(imgAbs);
      const ext = extname(imgReal).toLowerCase();
      if (!IMAGE_EXTS.has(ext)) return sendJson(res, 403, { ok: false, error: `禁止读取非图片目标: ${ext || '(无扩展名)'}` });
      const headers = {
        'Content-Type': ASSET_MIME[ext] || 'application/octet-stream',
        'Cache-Control': 'no-cache',
        'X-Content-Type-Options': 'nosniff',
      };
      if (ext === '.svg') headers['Content-Security-Policy'] = 'sandbox';
      res.writeHead(200, headers);
      return res.end(readFileSync(imgReal));
    }

    if (method === 'GET' && p === '/api/page') {
      const cacheKey = url.searchParams.get('cacheKey') || '';
      const file = url.searchParams.get('file') || '';
      if (!/^[a-f0-9]{8,32}$/.test(cacheKey) || !/^page_\d{3}\.png$/.test(file)) {
        return sendJson(res, 400, { ok: false, error: '非法分页参数' });
      }
      const imgPath = join(bridge.paths.cacheDir, cacheKey, file);
      if (!existsSync(imgPath)) return sendJson(res, 404, { ok: false, error: '页面图片不存在' });
      res.writeHead(200, {
        'Content-Type': 'image/png',
        'Cache-Control': 'no-cache',
        'X-Content-Type-Options': 'nosniff',
      });
      return res.end(readFileSync(imgPath));
    }

    if (method === 'POST' && p === '/api/export') {
      const body = await readJson(req, 10 * 1024 * 1024);
      const abs = assertUserTextPath(body.path);
      if (typeof body.content === 'string' && body.saveBeforeExport) {
        const prevDisk = existsSync(abs) ? readFileSync(abs, 'utf8') : null;
        if (body.baseHash && prevDisk !== null) {
          const diskHash = sha1Hex(prevDisk);
          if (diskHash !== body.baseHash && prevDisk !== body.content) {
            history.onFileObserved(abs, prevDisk, diskHash, { inFlightSaves: 0 });
            const dst = statSync(abs);
            return sendJson(res, 409, {
              ok: false, conflict: true, error: '导出前检测到磁盘文件已被外部更新',
              path: abs, diskContent: prevDisk, diskHash, mtimeMs: dst.mtimeMs, size: dst.size,
            });
          }
        }
        atomicWriteFileSync(abs, body.content, 'utf8');
        history.onUserSave(abs, prevDisk, body.content, sha1Hex(body.content));
      }
      const result = await bridge.exportDocxFile({
        mdPath: abs,
        presetId: body.presetId || bridge.loadState().lastPresetId,
        exportPath: body.exportPath || '',
        openInWord: Boolean(body.openInWord),
      });
      return sendJson(res, 200, result);
    }

    if (method === 'POST' && p === '/api/presets/parse') {
      const body = await readJson(req, 2 * 1024 * 1024);
      const parsed = await bridge.runPython('format_builder.py', ['parse-text'], String(body.text || ''));
      return sendJson(res, 200, { ok: true, ...parsed });
    }

    if (method === 'POST' && p === '/api/presets/save-spec') {
      const body = await readJson(req);
      const saved = await bridge.saveSpecPreset(body.spec || body);
      bridge.saveState({ lastPresetId: saved.id });
      return sendJson(res, 200, { ok: true, preset: saved, presets: bridge.listPresets() });
    }

    if (method === 'POST' && p === '/api/presets/import-docx') {
      const body = await readJson(req, 25 * 1024 * 1024);
      const saved = bridge.importDocxPreset(body);
      bridge.saveState({ lastPresetId: saved.id });
      return sendJson(res, 200, { ok: true, preset: saved, presets: bridge.listPresets() });
    }

    if (method === 'POST' && p === '/api/presets/delete') {
      const body = await readJson(req);
      const out = bridge.deletePreset(body.id);
      return sendJson(res, 200, { ...out, presets: bridge.listPresets() });
    }

    if (method === 'GET' && p === '/api/figure-tags') {
      const fileParam = (url.searchParams.get('file') || '').trim();
      const statusParam = (url.searchParams.get('status') || '').trim();
      const out = listFigureTags(bridge.paths.figureTagsPath, { filePath: fileParam, status: statusParam });
      return sendJson(res, 200, { ok: true, ...out });
    }

    if (method === 'POST' && p === '/api/figure-tags') {
      const body = await readJson(req);
      const out = upsertFigureTag(bridge.paths.figureTagsPath, body || {});
      const tagsStamp = computeTagsStamp(bridge.paths.figureTagsPath, bridge.paths.blockTagsPath);
      broadcast('figure-tags-updated', { mdPath: body.mdPath || '', key: out.key, tag: out.tag, tagsStamp, ts: Date.now() });
      return sendJson(res, 200, { ok: true, tagsStamp, ...out });
    }

    if (method === 'GET' && p === '/api/block-tags') {
      const fileParam = (url.searchParams.get('file') || '').trim();
      const statusParam = (url.searchParams.get('status') || '').trim();
      const out = listBlockTags(bridge.paths.blockTagsPath, { filePath: fileParam, status: statusParam });
      return sendJson(res, 200, { ok: true, ...out });
    }

    if (method === 'POST' && p === '/api/block-tags') {
      const body = await readJson(req);
      const out = upsertBlockTag(bridge.paths.blockTagsPath, body || {});
      const tagsStamp = computeTagsStamp(bridge.paths.figureTagsPath, bridge.paths.blockTagsPath);
      broadcast('block-tags-updated', { mdPath: body.mdPath || '', key: out.key, anchor: out.tag ? out.tag.anchor : (body.anchor || ''), tag: out.tag, tagsStamp, ts: Date.now() });
      return sendJson(res, 200, { ok: true, tagsStamp, ...out });
    }

    if (method === 'GET' && p === '/api/history') {
      const abs = assertUserTextPath(url.searchParams.get('path'));
      return sendJson(res, 200, { ok: true, ...history.listHistory(abs) });
    }

    if (method === 'GET' && p === '/api/history/diff') {
      const abs = assertUserTextPath(url.searchParams.get('path'));
      const id = String(url.searchParams.get('id') || '').trim();
      const compare = String(url.searchParams.get('compare') || 'prev').trim();
      return sendJson(res, 200, { ok: true, ...history.getSnapshotDiff(abs, id, compare) });
    }

    if (method === 'POST' && p === '/api/history/snapshot') {
      const body = await readJson(req);
      const abs = assertUserTextPath(body.path);
      const out = history.createSnapshot(abs, {
        source: String(body.source || 'manual'),
        label: String(body.label || ''),
        note: String(body.note || ''),
      });
      const hist = history.listHistory(abs);
      broadcast('history-updated', { path: abs, count: hist.count, source: out.entry?.source || 'manual', ts: Date.now() });
      return sendJson(res, 200, { ok: true, ...out, history: hist });
    }

    if (method === 'POST' && p === '/api/history/restore') {
      const body = await readJson(req);
      const abs = assertUserTextPath(body.path);
      const id = String(body.id || '').trim();
      inFlightSaves++;
      try {
        const out = history.restoreSnapshot(abs, id);
        const st = statSync(abs);
        broadcast('history-updated', { path: abs, count: out.count, source: 'restore', ts: Date.now() });
        return sendJson(res, 200, {
          ok: true, path: abs, content: out.content, contentHash: out.contentHash,
          mtimeMs: st.mtimeMs, size: st.size, historyCount: out.count,
          assetsStamp: computeAssetsStamp(abs, out.content),
        });
      } finally {
        inFlightSaves = Math.max(0, inFlightSaves - 1);
      }
    }

    if (method === 'POST' && p === '/api/state') {
      return sendJson(res, 200, { ok: true, state: bridge.saveState(await readJson(req)) });
    }

    return sendJson(res, 404, { ok: false, error: `Unknown API: ${p}` });
  }

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const method = (req.method || 'GET').toUpperCase();
      if (!isAllowedHost(req, Boolean(uiToken))) return sendJson(res, 403, { ok: false, error: 'Forbidden Host' });

      if (method === 'GET' && (url.pathname === '/health' || url.pathname === '/healthz')) {
        return sendJson(res, 200, { ok: true, bootId, mode, assetVersion: computeUiAssetVersion() });
      }
      if (method === 'GET' && url.pathname === '/favicon.ico') {
        res.writeHead(204);
        return res.end();
      }
      if (method === 'GET' && url.pathname === '/preload.js') {
        res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'no-store' });
        return res.end(preloadJs);
      }
      if (method === 'GET' && Object.prototype.hasOwnProperty.call(STATIC_FILES, url.pathname)) {
        const entry = STATIC_FILES[url.pathname];
        res.writeHead(200, { 'Content-Type': entry.type, 'Cache-Control': 'no-store' });
        return res.end(readFileSync(join(PUBLIC_DIR, entry.file), 'utf8'));
      }
      if (method === 'GET' && url.pathname.startsWith('/vendor/')) {
        const vendorRoot = realpathSync(resolve(PUBLIC_DIR, 'vendor'));
        let rel = url.pathname.slice('/vendor/'.length);
        try { rel = decodeURIComponent(rel); } catch { return sendJson(res, 400, { ok: false, error: 'Invalid vendor path' }); }
        if (isAbsolute(rel)) return sendJson(res, 403, { ok: false, error: 'Forbidden' });
        const target = resolve(vendorRoot, rel);
        const lexRel = relative(vendorRoot, target);
        if (lexRel.startsWith('..') || isAbsolute(lexRel)) {
          return sendJson(res, 403, { ok: false, error: 'Forbidden' });
        }
        if (!existsSync(target) || statSync(target).isDirectory()) {
          return sendJson(res, 404, { ok: false, error: 'Vendor asset not found' });
        }
        const targetReal = realpathSync(target);
        const relCheck = relative(vendorRoot, targetReal);
        if (relCheck.startsWith('..') || isAbsolute(relCheck)) {
          return sendJson(res, 403, { ok: false, error: 'Forbidden' });
        }
        const ext = extname(targetReal).toLowerCase();
        res.writeHead(200, {
          'Content-Type': ASSET_MIME[ext] || 'application/octet-stream',
          'Cache-Control': 'public, max-age=86400',
          'X-Content-Type-Options': 'nosniff',
        });
        return res.end(readFileSync(targetReal));
      }
      if (url.pathname.startsWith('/api/')) {
        if (!isAllowedOrigin(req, Boolean(uiToken))) return sendJson(res, 403, { ok: false, error: 'Forbidden Origin' });
        if (!verifyToken(req, url, uiToken)) return sendJson(res, 401, { ok: false, error: 'Unauthorized' });
        return await handleApi(req, res, url, method);
      }
      return sendJson(res, 404, { ok: false, error: 'Not Found' });
    } catch (err) {
      return sendJson(res, err.statusCode || 500, { ok: false, error: err.message || String(err) });
    }
  });

  await new Promise((resolveP, rejectP) => {
    server.once('error', rejectP);
    server.listen(requestedPort, host, resolveP);
  });
  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : requestedPort;
  const connectHost = normalizeConnectHost(host);
  const baseUrl = `http://${connectHost}:${actualPort}`;

  if (registerRuntime) {
    writeRuntimeInfo(bridge.paths.runtimePath, {
      pid: process.pid, host: connectHost, port: actualPort, token: uiToken,
      mode, url: baseUrl, dataDir: bridge.paths.dataDir,
      bootId, startedAt: new Date().toISOString(),
    });
  }

  let closed = false;
  async function close() {
    if (closed) return;
    closed = true;
    clearInterval(keepalive);
    for (const r of sseClients) { try { r.end(); } catch {} }
    sseClients.clear();
    if (registerRuntime) clearRuntimeInfo(bridge.paths.runtimePath, process.pid, bootId);
    if (typeof server.closeIdleConnections === 'function') server.closeIdleConnections();
    await new Promise((r) => server.close(r));
  }

  return { server, host: connectHost, port: actualPort, url: baseUrl, token: uiToken, bootId, mode, bridge, broadcast, getInFlightSaves: () => inFlightSaves, close };
}

if (isEntrypoint(import.meta.url)) {
  const cli = parseCliArgs();
  startServer(cli)
    .then((inst) => {
      console.log(`[md-word-preview] listening on ${inst.url} (mode=${inst.mode}, dataDir=${inst.bridge.paths.dataDir})`);
      for (const sig of ['SIGINT', 'SIGTERM']) {
        process.on(sig, () => inst.close().finally(() => process.exit(0)));
      }
    })
    .catch((err) => {
      console.error('[md-word-preview] start failed:', err);
      process.exit(1);
    });
}
