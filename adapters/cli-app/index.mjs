#!/usr/bin/env node
import { randomBytes } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { isEntrypoint, openTargetWithSystem, resolveDataDir, resolveDataPaths } from '../../core/lib/env.mjs';
import { callInstanceApi, findActiveInstance } from '../../core/lib/runtime-registry.mjs';
import { startServer } from '../../core/server.mjs';

export function parseAppArgs(argv = process.argv.slice(2)) {
  const opts = { port: 0, width: 880, height: 980, openBrowser: true, forceNew: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => (i + 1 < argv.length ? argv[++i] : '');
    if (a === '--port' || a === '-p') opts.port = Number.parseInt(next(), 10);
    else if (a === '--file' || a === '-f') opts.file = next();
    else if (a === '--data-dir') opts.dataDir = next();
    else if (a === '--width') opts.width = Number.parseInt(next(), 10) || 880;
    else if (a === '--height') opts.height = Number.parseInt(next(), 10) || 980;
    else if (a === '--no-browser') opts.openBrowser = false;
    else if (a === '--new') opts.forceNew = true;
    else if (a === '--detach') opts.detach = true;
    else if (!a.startsWith('-') && !opts.file) opts.file = a;
  }
  return opts;
}

export function findChromiumBrowser() {
  const envBrowser = String(process.env.MD_WORD_PREVIEW_BROWSER || '').trim();
  if (envBrowser && existsSync(envBrowser)) return envBrowser;

  if (process.platform === 'win32') {
    const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const pf = process.env.ProgramFiles || 'C:\\Program Files';
    const local = process.env.LOCALAPPDATA || '';
    const candidates = [
      join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      local ? join(local, 'Google', 'Chrome', 'Application', 'chrome.exe') : '',
      local ? join(local, 'Chromium', 'Application', 'chrome.exe') : '',
    ].filter(Boolean);
    for (const c of candidates) if (existsSync(c)) return c;
    return '';
  }

  if (process.platform === 'darwin') {
    const candidates = [
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
    ];
    for (const c of candidates) if (existsSync(c)) return c;
    return '';
  }

  for (const bin of ['microsoft-edge', 'google-chrome', 'chromium', 'chromium-browser']) {
    const r = spawnSync('which', [bin], { encoding: 'utf8' });
    if (r.status === 0 && r.stdout.trim()) return r.stdout.trim();
  }
  return '';
}

export function launchFramelessWindow(url, { dataDir, width = 880, height = 980 } = {}) {
  const browser = findChromiumBrowser();
  if (browser) {
    const profileDir = join(resolveDataDir(dataDir), 'app-browser-profile');
    mkdirSync(profileDir, { recursive: true });
    const args = [
      `--app=${url}`,
      `--user-data-dir=${profileDir}`,
      `--window-size=${width},${height}`,
      '--no-first-run',
      '--no-default-browser-check',
    ];
    const child = spawn(browser, args, { detached: true, stdio: 'ignore', windowsHide: false });
    child.unref();
    return { launched: true, mode: 'app-window', browser, pid: child.pid };
  }
  openTargetWithSystem(url);
  return { launched: true, mode: 'default-browser', browser: '' };
}

export function buildAppUrl(baseUrl, { token = '', file = '', hostTag = 'cli-app' } = {}) {
  const u = new URL('/', baseUrl);
  if (token) u.searchParams.set('token', token);
  if (file) u.searchParams.set('file', resolve(file));
  if (hostTag) u.searchParams.set('host', hostTag);
  return u.toString();
}

export async function runCliApp(opts = {}) {
  const dataDir = resolveDataDir(opts.dataDir);
  const paths = resolveDataPaths(dataDir);
  const absFile = opts.file ? resolve(String(opts.file)) : '';

  if (!opts.forceNew) {
    const existing = await findActiveInstance(paths.runtimePath);
    if (existing) {
      if (absFile && existsSync(absFile)) {
        await callInstanceApi(existing, '/api/open-file', {
          method: 'POST',
          body: { path: absFile, source: 'cli-app' },
        }).catch(() => {});
      }
      const targetUrl = buildAppUrl(existing.baseUrl, { token: existing.token, file: absFile });
      const win = opts.openBrowser !== false
        ? launchFramelessWindow(targetUrl, { dataDir, width: opts.width, height: opts.height })
        : { launched: false };
      console.log(`[md-word-preview] attached to running server: ${targetUrl}`);
      return { reused: true, url: targetUrl, instance: existing, window: win };
    }
  }

  const inst = await startServer({
    port: Number.isInteger(opts.port) ? opts.port : 0,
    file: absFile,
    dataDir,
    token: opts.token !== undefined ? opts.token : randomBytes(12).toString('hex'),
    mode: 'cli-app',
  });
  const targetUrl = buildAppUrl(inst.url, { token: inst.token, file: absFile });
  const win = opts.openBrowser !== false
    ? launchFramelessWindow(targetUrl, { dataDir, width: opts.width, height: opts.height })
    : { launched: false };
  console.log(`[md-word-preview] companion ready: ${targetUrl} (window=${win.mode || 'none'})`);
  return { reused: false, url: targetUrl, server: inst, window: win };
}

if (isEntrypoint(import.meta.url)) {
  const opts = parseAppArgs();
  runCliApp(opts)
    .then((res) => {
      if (res.reused) return;
      for (const sig of ['SIGINT', 'SIGTERM']) {
        process.on(sig, () => res.server.close().finally(() => process.exit(0)));
      }
    })
    .catch((err) => {
      console.error('[md-word-preview] CLI launch failed:', err.message || err);
      process.exit(1);
    });
}
