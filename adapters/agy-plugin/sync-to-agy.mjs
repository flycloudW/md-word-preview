#!/usr/bin/env node
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveDataDir } from '../../core/lib/env.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..', '..');
const CORE_SRC = join(REPO_ROOT, 'core');
const TARGET_PLUGIN = join(homedir(), '.gemini', 'config', 'plugins', 'md-word-preview');
const DATA_DIR = resolveDataDir();
const APPLY = process.argv.includes('--apply');
const SKIP = new Set(['__pycache__', 'cache', 'node_modules', '.git', 'state.json', 'figure-tags.json', 'block-tags.json', 'runtime.json']);

function makeFilter(baseDir) {
  return (src) => {
    const rel = relative(baseDir, src);
    if (!rel) return true;
    const parts = rel.split(/[\\/]/);
    return !parts.some((p) => SKIP.has(p)) && !src.endsWith('.pyc');
  };
}

function migrateLegacyData() {
  const oldSidecar = join(TARGET_PLUGIN, 'sidecars', 'word-preview');
  if (!existsSync(oldSidecar)) return;
  mkdirSync(join(DATA_DIR, 'presets'), { recursive: true });
  for (const fname of ['state.json', 'figure-tags.json', 'block-tags.json']) {
    const src = join(oldSidecar, fname);
    const dst = join(DATA_DIR, fname);
    if (existsSync(src) && !existsSync(dst)) {
      copyFileSync(src, dst);
      console.log(`[sync-to-agy] migrated ${fname} -> ${dst}`);
    }
  }
  const oldPresets = join(oldSidecar, 'presets');
  if (existsSync(oldPresets)) {
    for (const f of readdirSync(oldPresets)) {
      const dst = join(DATA_DIR, 'presets', f);
      if (!existsSync(dst)) copyFileSync(join(oldPresets, f), dst);
    }
  }
}

if (!APPLY) {
  console.log('[sync-to-agy] DRY RUN (pass --apply to actually switch live Antigravity plugin):');
  console.log(`  source adapter : ${__dirname}`);
  console.log(`  source core    : ${CORE_SRC}`);
  console.log(`  target plugin  : ${TARGET_PLUGIN}`);
  console.log(`  shared dataDir : ${DATA_DIR}`);
  process.exit(0);
}

const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
if (existsSync(TARGET_PLUGIN)) {
  const backupDir = `${TARGET_PLUGIN}.bak-${stamp}`;
  cpSync(TARGET_PLUGIN, backupDir, { recursive: true, filter: (p) => !p.includes(`${join('word-preview', 'cache')}`) });
  console.log(`[sync-to-agy] backup created at: ${backupDir}`);
  migrateLegacyData();
}

mkdirSync(TARGET_PLUGIN, { recursive: true });
const targetSidecar = join(TARGET_PLUGIN, 'sidecars', 'word-preview');
rmSync(targetSidecar, { recursive: true, force: true });
for (const rel of ['plugin.json', 'assets', 'skills', 'sidecars']) {
  cpSync(join(__dirname, rel), join(TARGET_PLUGIN, rel), { recursive: true, filter: makeFilter(__dirname) });
}
cpSync(CORE_SRC, join(targetSidecar, 'core'), { recursive: true, filter: makeFilter(CORE_SRC) });
console.log('[sync-to-agy] Synced thin AGY adapter + shared core successfully.');
