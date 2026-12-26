#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { accessSync, constants as fsConstants, copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { atomicWriteFileSync, isEntrypoint, resolveDataDir } from '../../core/lib/env.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..', '..');
const CORE_SRC = join(REPO_ROOT, 'core');
const MCP_SRC = join(REPO_ROOT, 'mcp');
const CLI_APP_SRC = join(REPO_ROOT, 'adapters', 'cli-app');
const DATA_DIR = resolveDataDir();
const CODEX_HOME = process.env.CODEX_HOME ? resolve(process.env.CODEX_HOME) : join(homedir(), '.codex');
const MARKETPLACE_NAME = 'paper-pane-local';
const PLUGIN_NAME = 'paper-pane';
const SKIP = new Set([
  '__pycache__', 'cache', 'history', 'staged_assets', 'node_modules', '.git',
  'state.json', 'figure-tags.json', 'block-tags.json', 'bookmarks.json', 'proposals.json', 'runtime.json',
]);

function parseArgs(argv = process.argv.slice(2)) {
  const opts = {
    apply: false,
    noCli: false,
    keepLegacyMcp: false,
    marketplaceDir: '',
    pythonPath: '',
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => (i + 1 < argv.length ? argv[++i] : '');
    if (a === '--apply') opts.apply = true;
    else if (a === '--no-cli') opts.noCli = true;
    else if (a === '--keep-legacy-mcp') opts.keepLegacyMcp = true;
    else if (a === '--marketplace-dir') opts.marketplaceDir = next();
    else if (a === '--python') opts.pythonPath = next();
  }
  return opts;
}

function defaultMarketplaceDir() {
  if (process.platform === 'win32' && existsSync('D:\\')) {
    const probe = existsSync('D:\\Cache') ? 'D:\\Cache' : 'D:\\';
    try {
      accessSync(probe, fsConstants.W_OK);
      return join('D:\\Cache', 'paper-pane-codex-marketplace');
    } catch {}
  }
  return join(DATA_DIR, 'codex-marketplace');
}

function detectPythonPath(explicitPath, marketplaceDir = '') {
  if (explicitPath && existsSync(explicitPath)) return resolve(explicitPath);
  if (process.env.MD_WORD_PREVIEW_PYTHON && existsSync(process.env.MD_WORD_PREVIEW_PYTHON)) {
    return resolve(process.env.MD_WORD_PREVIEW_PYTHON);
  }
  const stagedMcp = marketplaceDir ? join(marketplaceDir, 'plugins', PLUGIN_NAME, '.mcp.json') : '';
  const agyMcp = join(homedir(), '.gemini', 'config', 'plugins', 'md-word-preview', 'mcp_config.json');
  for (const jsonPath of [stagedMcp, agyMcp].filter(Boolean)) {
    if (!existsSync(jsonPath)) continue;
    try {
      const parsed = JSON.parse(readFileSync(jsonPath, 'utf8'));
      const srv = parsed && parsed.mcpServers && (parsed.mcpServers['paper-pane'] || parsed.mcpServers['md-word-preview']);
      const py = srv && srv.env && srv.env.MD_WORD_PREVIEW_PYTHON;
      if (py && existsSync(py)) return resolve(py);
    } catch {}
  }
  const cfgPath = join(CODEX_HOME, 'config.toml');
  if (existsSync(cfgPath)) {
    try {
      const txt = readFileSync(cfgPath, 'utf8');
      for (const line of txt.split(/\r?\n/)) {
        if (/^\s*#/.test(line)) continue;
        const m = line.match(/^\s*MD_WORD_PREVIEW_PYTHON\s*=\s*(?:'([^']+)'|"([^"]+)")/);
        if (!m) continue;
        const raw = m[1] !== undefined ? m[1] : m[2].replace(/\\\\/g, '\\');
        if (raw && existsSync(raw)) return resolve(raw);
      }
    } catch {}
  }
  return '';
}

function makeFilter(baseDir) {
  return (src) => {
    const rel = relative(baseDir, src);
    if (!rel) return true;
    const parts = rel.split(/[\\/]/);
    return !parts.some((p) => SKIP.has(p)) && !src.endsWith('.pyc') && !src.endsWith('.lock') && !src.endsWith('.tmp');
  };
}

function resolveCodexBin() {
  if (process.platform === 'win32') {
    const npmCmd = join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'npm', 'codex.cmd');
    if (existsSync(npmCmd)) return npmCmd;
    return 'codex.cmd';
  }
  return 'codex';
}

function runCodexCli(args) {
  const bin = resolveCodexBin();
  const isCmd = process.platform === 'win32' && /\.(cmd|bat)$/i.test(bin);
  if (isCmd) {
    const jsEntry = join(dirname(bin), 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
    if (existsSync(jsEntry)) {
      const rNode = spawnSync(process.execPath, [jsEntry, ...args], { encoding: 'utf8' });
      return { ok: rNode.status === 0, status: rNode.status, stdout: String(rNode.stdout || '').trim(), stderr: String(rNode.stderr || '').trim() };
    }
    for (const a of args) {
      if (/[&|<>^%!\r\n"]/.test(String(a))) {
        throw new Error(`参数包含不安全的 Windows Shell 字符: ${a}`);
      }
    }
  }
  const res = isCmd
    ? spawnSync('cmd.exe', ['/d', '/s', '/c', bin, ...args], { encoding: 'utf8' })
    : spawnSync(bin, args, { encoding: 'utf8' });
  return {
    ok: res.status === 0,
    status: res.status,
    stdout: String(res.stdout || '').trim(),
    stderr: String(res.stderr || '').trim(),
  };
}

function stageLocalMarketplace(marketplaceDir, pythonPath) {
  const agentsDir = join(marketplaceDir, '.agents', 'plugins');
  const pluginDir = join(marketplaceDir, 'plugins', PLUGIN_NAME);
  mkdirSync(agentsDir, { recursive: true });
  try {
    rmSync(pluginDir, { recursive: true, force: true });
  } catch (err) {
    if (!err || (err.code !== 'EPERM' && err.code !== 'EBUSY')) throw err;
  }
  mkdirSync(pluginDir, { recursive: true });

  const marketplaceJson = {
    name: MARKETPLACE_NAME,
    plugins: [
      {
        name: PLUGIN_NAME,
        source: { source: 'local', path: `./plugins/${PLUGIN_NAME}` },
        policy: { installation: 'AVAILABLE', authentication: 'ON_USE' },
        category: 'Productivity',
      },
    ],
  };
  writeFileSync(join(agentsDir, 'marketplace.json'), JSON.stringify(marketplaceJson, null, 2) + '\n', 'utf8');

  for (const rel of ['.codex-plugin', 'assets', 'skills']) {
    cpSync(join(__dirname, rel), join(pluginDir, rel), { recursive: true, force: true, filter: makeFilter(__dirname) });
  }
  cpSync(CORE_SRC, join(pluginDir, 'core'), { recursive: true, force: true, filter: makeFilter(CORE_SRC) });
  cpSync(MCP_SRC, join(pluginDir, 'mcp'), { recursive: true, force: true, filter: makeFilter(MCP_SRC) });
  if (existsSync(CLI_APP_SRC)) {
    cpSync(CLI_APP_SRC, join(pluginDir, 'adapters', 'cli-app'), { recursive: true, force: true, filter: makeFilter(CLI_APP_SRC) });
  }
  for (const doc of ['LICENSE', 'THIRD_PARTY_NOTICES.md']) {
    const src = join(REPO_ROOT, doc);
    if (existsSync(src)) copyFileSync(src, join(pluginDir, doc));
  }

  const serverEntry = join(pluginDir, 'mcp', 'server.mjs');
  const mcpConfig = {
    mcpServers: {
      'paper-pane': {
        command: 'node',
        args: [serverEntry],
        cwd: pluginDir,
        enabled: true,
        env: {
          MD_WORD_PREVIEW_MCP_APPS: '1',
          MD_WORD_PREVIEW_NO_EXTERNAL_WINDOW: '1',
          NODE_USE_ENV_PROXY: '0',
          ...(pythonPath ? { MD_WORD_PREVIEW_PYTHON: pythonPath } : {}),
        },
      },
    },
  };
  writeFileSync(join(pluginDir, '.mcp.json'), JSON.stringify(mcpConfig, null, 2) + '\n', 'utf8');
  return { marketplaceDir, pluginDir, serverEntry };
}

function isLegacyMdWordPreviewTable(rawHeader) {
  const segs = rawHeader
    .trim()
    .split('.')
    .map((s) => s.trim().replace(/^["']|["']$/g, ''));
  return segs[0] === 'mcp_servers' && segs[1] === 'md-word-preview';
}

export function stripLegacyMcpTomlSections(orig) {
  const lines = String(orig || '').split(/\r?\n/);
  const eol = String(orig || '').includes('\r\n') ? '\r\n' : '\n';
  const kept = [];
  let skipping = false;
  let removedMcp = false;
  let inMultiQuote = '';
  for (const ln of lines) {
    if (!inMultiQuote) {
      const mArr = ln.match(/^\s*\[\[([^\]]+)\]\]\s*(?:#.*)?$/);
      const mTbl = !mArr && ln.match(/^\s*\[([^\]]+)\]\s*(?:#.*)?$/);
      if (mArr) {
        skipping = false;
      } else if (mTbl) {
        skipping = isLegacyMdWordPreviewTable(mTbl[1]);
        if (skipping) { removedMcp = true; continue; }
      }
    }
    if (!skipping) kept.push(ln);
    const trimmed = ln.replace(/\\./g, '');
    for (const q of ['"""', "'''"]) {
      const cnt = trimmed.split(q).length - 1;
      if (cnt % 2 === 1) {
        if (!inMultiQuote) inMultiQuote = q;
        else if (inMultiQuote === q) inMultiQuote = '';
      }
    }
  }
  const text = kept.join(eol).replace(/(\r?\n){3,}/g, `${eol}${eol}`);
  return { text, removedMcp };
}

function dedupeLegacyCodexConfig() {
  const cfgPath = join(CODEX_HOME, 'config.toml');
  if (!existsSync(cfgPath)) return { removedMcp: false, archivedSkill: false };
  const orig = readFileSync(cfgPath, 'utf8');
  const { text, removedMcp } = stripLegacyMcpTomlSections(orig);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  if (removedMcp) {
    const backupDir = join(DATA_DIR, 'backups');
    mkdirSync(backupDir, { recursive: true });
    copyFileSync(cfgPath, join(backupDir, `codex-config-${stamp}.toml`));
    atomicWriteFileSync(cfgPath, text);
  }
  let archivedSkill = false;
  const legacySkillDir = join(CODEX_HOME, 'skills', 'md-word-preview');
  if (existsSync(legacySkillDir)) {
    const skillDst = join(DATA_DIR, 'backups', `codex-legacy-skill-${stamp}`);
    mkdirSync(dirname(skillDst), { recursive: true });
    cpSync(legacySkillDir, skillDst, { recursive: true, force: true });
    rmSync(legacySkillDir, { recursive: true, force: true });
    archivedSkill = true;
  }
  return { removedMcp, archivedSkill };
}

function main() {
  const opts = parseArgs();
  const marketplaceDir = resolve(opts.marketplaceDir || defaultMarketplaceDir());
  const pythonPath = detectPythonPath(opts.pythonPath, marketplaceDir);
  if (!opts.apply) {
    console.log('[sync-to-codex] DRY RUN (pass --apply to stage & install into Codex Desktop):');
    console.log(`  source adapter   : ${__dirname}`);
    console.log(`  staged market    : ${marketplaceDir}`);
    console.log(`  codex home       : ${CODEX_HOME}`);
    console.log(`  detected python  : ${pythonPath || '(auto / PATH)'}`);
    console.log(`  plugin selector  : ${PLUGIN_NAME}@${MARKETPLACE_NAME}`);
    return;
  }
  const staged = stageLocalMarketplace(marketplaceDir, pythonPath);
  console.log(`[sync-to-codex] staged plugin at ${staged.pluginDir}`);
  if (opts.noCli) return;

  const mkAdd = runCodexCli(['plugin', 'marketplace', 'add', staged.marketplaceDir]);
  if (!mkAdd.ok && !/already|exist/i.test(`${mkAdd.stdout}\n${mkAdd.stderr}`)) {
    throw new Error(`codex plugin marketplace add 失败: ${mkAdd.stderr || mkAdd.stdout}`);
  }
  console.log(`[sync-to-codex] marketplace ready: ${MARKETPLACE_NAME}`);

  runCodexCli(['plugin', 'remove', `${PLUGIN_NAME}@${MARKETPLACE_NAME}`]);
  const plAdd = runCodexCli(['plugin', 'add', `${PLUGIN_NAME}@${MARKETPLACE_NAME}`]);
  if (!plAdd.ok) {
    throw new Error(`codex plugin add 失败: ${plAdd.stderr || plAdd.stdout}`);
  }
  console.log(`[sync-to-codex] installed plugin: ${PLUGIN_NAME}@${MARKETPLACE_NAME}`);

  if (!opts.keepLegacyMcp) {
    const clean = dedupeLegacyCodexConfig();
    if (clean.removedMcp) console.log('[sync-to-codex] removed legacy duplicate [mcp_servers.md-word-preview] (backed up)');
    if (clean.archivedSkill) console.log('[sync-to-codex] archived legacy @browser skill md-word-preview (replaced by plugin skill paper-pane)');
  }
}

if (isEntrypoint(import.meta.url)) main();
