import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

function findCoreServer() {
  const envDir = String(process.env.MD_WORD_PREVIEW_CORE_DIR || '').trim();
  const candidates = [
    envDir ? join(resolve(envDir), 'server.mjs') : '',
    join(__dirname, 'core', 'server.mjs'),
    resolve(__dirname, '..', '..', '..', '..', 'core', 'server.mjs'),
  ].filter(Boolean);
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  throw new Error('找不到 md-word-preview core/server.mjs，请设置 MD_WORD_PREVIEW_CORE_DIR 或重新同步插件');
}

const serverPath = findCoreServer();
const coreDir = dirname(serverPath);
const { startServer } = await import(pathToFileURL(serverPath).href);

const port = Number.parseInt(process.env.ANTIGRAVITY_SIDECAR_WEB_PORT || process.env.PORT || '0', 10);
if (!Number.isInteger(port) || port <= 0 || port > 65535) {
  console.error('[md-word-preview-agy] Missing or invalid ANTIGRAVITY_SIDECAR_WEB_PORT');
  process.exit(1);
}

const uiToken = String(process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN || '').trim();
const mode = uiToken ? 'agy' : 'standalone';

const inst = await startServer({
  port,
  mode,
  token: uiToken,
});
console.log(`[md-word-preview-agy] listening on ${inst.url} (mode=${inst.mode}, dataDir=${inst.bridge.paths.dataDir})`);

const watched = [
  __filename,
  serverPath,
  join(coreDir, 'lib', 'bridge.mjs'),
  join(coreDir, 'lib', 'figure-tags.mjs'),
  join(coreDir, 'lib', 'block-tags.mjs'),
  join(coreDir, 'lib', 'bookmarks.mjs'),
  join(coreDir, 'lib', 'proposals.mjs'),
  join(coreDir, 'lib', 'proposal-cli.mjs'),
  join(coreDir, 'lib', 'history.mjs'),
  join(coreDir, 'lib', 'env.mjs'),
  join(coreDir, 'lib', 'runtime-registry.mjs'),
  join(coreDir, 'lib', 'agent-models.mjs'),
];
const stamp = () => createHash('sha1').update(watched.map((f) => {
  try { const st = statSync(f); return `${Math.round(st.mtimeMs)}:${st.size}`; } catch { return '0:0'; }
}).join('|')).digest('hex');

function syntaxOk() {
  for (const f of watched) {
    if (!existsSync(f)) continue;
    const r = spawnSync(process.execPath, ['--check', f], { windowsHide: true, timeout: 4000 });
    if (r.status !== 0) return false;
  }
  return true;
}

function gracefulExit() {
  const force = setTimeout(() => process.exit(0), 2500);
  force.unref();
  inst.close().finally(() => process.exit(0));
}

const bootStamp = stamp();
if (process.env.WORD_PREVIEW_NO_SELF_RESTART !== '1') {
  let pending = '';
  let stable = 0;
  const t = setInterval(() => {
    const cur = stamp();
    if (cur === bootStamp) { pending = ''; stable = 0; return; }
    if (cur !== pending) { pending = cur; stable = 1; return; }
    if (++stable >= 2) {
      if (inst.getInFlightSaves && inst.getInFlightSaves() > 0) return;
      if (!syntaxOk()) { pending = ''; stable = 0; return; }
      clearInterval(t);
      gracefulExit();
    }
  }, 1500);
  t.unref();
}

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, gracefulExit);
}
