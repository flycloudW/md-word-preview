#!/usr/bin/env node
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveDataDir } from '../../core/lib/env.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..', '..');
const CORE_SRC = join(REPO_ROOT, 'core');
const MCP_SRC = join(REPO_ROOT, 'mcp');
const TARGET_PLUGIN = join(homedir(), '.gemini', 'config', 'plugins', 'md-word-preview');
const DATA_DIR = resolveDataDir();
const APPLY = process.argv.includes('--apply');
const SKIP = new Set(['__pycache__', 'cache', 'history', 'staged_assets', 'node_modules', '.git', 'state.json', 'figure-tags.json', 'block-tags.json', 'bookmarks.json', 'proposals.json', 'runtime.json']);

function makeFilter(baseDir) {
  return (src) => {
    const rel = relative(baseDir, src);
    if (!rel) return true;
    const parts = rel.split(/[\\/]/);
    return !parts.some((p) => SKIP.has(p)) && !src.endsWith('.pyc') && !src.endsWith('.lock') && !src.endsWith('.tmp');
  };
}

function mergeTagJsonFiles(src, dst) {
  if (!existsSync(dst)) { copyFileSync(src, dst); return true; }
  try {
    const a = JSON.parse(readFileSync(src, 'utf8'));
    const b = JSON.parse(readFileSync(dst, 'utf8'));
    if (!a || typeof a !== 'object' || Array.isArray(a)) return false;
    const merged = { ...(b && typeof b === 'object' && !Array.isArray(b) ? b : {}) };
    let changed = false;
    for (const [k, v] of Object.entries(a)) {
      const prev = merged[k];
      if (!prev || String(v && v.updatedAt || '') > String(prev && prev.updatedAt || '')) {
        merged[k] = v;
        changed = true;
      }
    }
    if (changed) writeFileSync(dst, JSON.stringify(merged, null, 2), 'utf8');
    return changed;
  } catch {
    return false;
  }
}

function migrateLegacyData() {
  const oldSidecar = join(TARGET_PLUGIN, 'sidecars', 'word-preview');
  if (!existsSync(oldSidecar)) return;
  mkdirSync(join(DATA_DIR, 'presets'), { recursive: true });
  const stateSrc = join(oldSidecar, 'state.json');
  const stateDst = join(DATA_DIR, 'state.json');
  if (existsSync(stateSrc) && !existsSync(stateDst)) {
    copyFileSync(stateSrc, stateDst);
    console.log(`[sync-to-agy] migrated state.json -> ${stateDst}`);
  }
  for (const fname of ['figure-tags.json', 'block-tags.json']) {
    const src = join(oldSidecar, fname);
    const dst = join(DATA_DIR, fname);
    if (existsSync(src) && mergeTagJsonFiles(src, dst)) {
      console.log(`[sync-to-agy] migrated/merged ${fname} -> ${dst}`);
    }
  }
  const oldHistory = join(oldSidecar, 'history');
  if (existsSync(oldHistory)) {
    const dstHistory = join(DATA_DIR, 'history');
    cpSync(oldHistory, dstHistory, { recursive: true, force: false, errorOnExist: false });
    console.log(`[sync-to-agy] migrated history vault -> ${dstHistory}`);
  }
  const oldPresets = join(oldSidecar, 'presets');
  if (existsSync(oldPresets)) {
    for (const ent of readdirSync(oldPresets, { withFileTypes: true })) {
      if (!ent.isFile()) continue;
      const dst = join(DATA_DIR, 'presets', ent.name);
      if (!existsSync(dst)) copyFileSync(join(oldPresets, ent.name), dst);
    }
  }
}

if (!APPLY) {
  console.log('[sync-to-agy] DRY RUN (pass --apply to actually switch live Antigravity plugin):');
  console.log(`  source adapter : ${__dirname}`);
  console.log(`  source core    : ${CORE_SRC}`);
  console.log(`  source mcp     : ${MCP_SRC}`);
  console.log(`  target plugin  : ${TARGET_PLUGIN}`);
  console.log(`  shared dataDir : ${DATA_DIR}`);
  process.exit(0);
}

const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
if (existsSync(TARGET_PLUGIN)) {
  const backupDir = join(DATA_DIR, 'backups', `agy-plugin-${stamp}`);
  mkdirSync(dirname(backupDir), { recursive: true });
  cpSync(TARGET_PLUGIN, backupDir, { recursive: true, filter: (p) => !p.includes(`${join('word-preview', 'cache')}`) });
  console.log(`[sync-to-agy] backup created outside plugins dir: ${backupDir}`);
  migrateLegacyData();
}

mkdirSync(TARGET_PLUGIN, { recursive: true });
const targetSidecar = join(TARGET_PLUGIN, 'sidecars', 'word-preview');
mkdirSync(targetSidecar, { recursive: true });
cpSync(CORE_SRC, join(targetSidecar, 'core'), { recursive: true, force: true, filter: makeFilter(CORE_SRC) });
cpSync(MCP_SRC, join(targetSidecar, 'mcp'), { recursive: true, force: true, filter: makeFilter(MCP_SRC) });
for (const rel of ['plugin.json', 'assets', 'skills', 'sidecars']) {
  cpSync(join(__dirname, rel), join(TARGET_PLUGIN, rel), { recursive: true, force: true, filter: makeFilter(__dirname) });
}
for (const rel of ['mcp_config.json', 'rules']) {
  if (existsSync(join(__dirname, rel))) {
    cpSync(join(__dirname, rel), join(TARGET_PLUGIN, rel), { recursive: true, force: true, filter: makeFilter(__dirname) });
  }
}
for (const doc of ['LICENSE', 'THIRD_PARTY_NOTICES.md']) {
  const src = join(REPO_ROOT, doc);
  if (existsSync(src)) copyFileSync(src, join(TARGET_PLUGIN, doc));
}
for (const legacy of ['engine', 'lib', 'public', 'presets']) {
  const p = join(targetSidecar, legacy);
  if (existsSync(p)) { try { rmSync(p, { recursive: true, force: true }); } catch {} }
}
console.log('[sync-to-agy] Synced thin AGY adapter + shared core + MCP server successfully.');
