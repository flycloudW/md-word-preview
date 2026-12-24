import { createHash } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));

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

const inst = await startServer({
  port,
  mode: 'agy',
  token: process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN || '',
});
console.log(`[md-word-preview-agy] listening on ${inst.url} (dataDir=${inst.bridge.paths.dataDir})`);

const watched = [serverPath, join(coreDir, 'lib', 'bridge.mjs'), join(coreDir, 'lib', 'figure-tags.mjs')];
const stamp = () => createHash('sha1').update(watched.map((f) => {
  try { const st = statSync(f); return `${Math.round(st.mtimeMs)}:${st.size}`; } catch { return '0:0'; }
}).join('|')).digest('hex');

const bootStamp = stamp();
if (process.env.WORD_PREVIEW_NO_SELF_RESTART !== '1') {
  let pending = '';
  let stable = 0;
  const t = setInterval(() => {
    const cur = stamp();
    if (cur === bootStamp) { pending = ''; stable = 0; return; }
    if (cur !== pending) { pending = cur; stable = 1; return; }
    if (++stable >= 2) {
      clearInterval(t);
      inst.close().finally(() => process.exit(0));
    }
  }, 1500);
  t.unref();
}

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => inst.close().finally(() => process.exit(0)));
}
