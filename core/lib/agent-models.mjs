import { execFile } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { atomicWriteFileSync } from './env.mjs';
import { readFileRetrySync, withFileLock } from './figure-tags.mjs';

export const AGENT_MODEL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9 ._()/:+-]{0,119}$/;

const MAX_CUSTOM_MODELS = 20;
const MAX_CODEX_CONFIG_BYTES = 128 * 1024;
const MAX_CODEX_CATALOG_BYTES = 4 * 1024 * 1024;
const MAX_CODEX_MODELS = 24;
const MAX_CODEX_PROJECTS = 12;
const PROBE_TIMEOUT_MS = 3000;
const PROBE_CACHE_TTL_MS = 5 * 60 * 1000;
const PLACEHOLDER_RE = /^(?:model[_-]?id|model|id|name|tier|custom|\.\.\.)$/i;
const CODEX_MODEL_LINE_RE = /^\s*model\s*=\s*["']([^"'\r\n]+)["']/;
const CODEX_CATALOG_LINE_RE = /^\s*model_catalog_json\s*=\s*(?:'([^'\r\n]+)'|"([^"\r\n]+)")/;

const INHERIT_ITEM = Object.freeze({
  id: 'inherit',
  label: '跟随主对话',
  shortLabel: '模型',
  group: 'tier',
  desc: '不强制覆盖，沿用当前对话模型',
  removable: false,
});

const BUILTIN_TIER_ORDER = ['flash_lite', 'flash', 'pro'];
const BUILTIN_TIER_META = {
  flash_lite: {
    id: 'flash_lite',
    label: 'Flash Lite（轻量极速）',
    shortLabel: 'Flash Lite',
    group: 'tier',
    desc: '最轻量快速的模型档位，适合简单校对与批量检查',
    removable: false,
  },
  flash: {
    id: 'flash',
    label: 'Flash（均衡高效）',
    shortLabel: 'Flash',
    group: 'tier',
    desc: '速度与质量均衡的默认子代理档位',
    removable: false,
  },
  pro: {
    id: 'pro',
    label: 'Pro（深度推理）',
    shortLabel: 'Pro',
    group: 'tier',
    desc: '适合复杂修改、深度论证与精细润色',
    removable: false,
  },
};

export function normalizeModelId(raw) {
  if (typeof raw !== 'string') return '';
  if (/[\x00-\x1f\x7f]/.test(raw)) return '';
  const s = raw.trim();
  if (!s || !AGENT_MODEL_ID_RE.test(s)) return '';
  return s;
}

function sanitizeLabel(raw) {
  if (raw === undefined || raw === null) return '';
  return String(raw).replace(/[\x00-\x1f\x7f]+/g, ' ').trim().slice(0, 64);
}

export function normalizeCustomModels(rawList) {
  if (!Array.isArray(rawList)) return [];
  const out = [];
  const seen = new Set();
  for (const item of rawList) {
    let rawId = '';
    let rawLabel = '';
    if (typeof item === 'string') {
      rawId = item;
      rawLabel = item;
    } else if (item && typeof item === 'object' && !Array.isArray(item)) {
      rawId = item.id ?? item.modelId ?? '';
      rawLabel = item.label ?? '';
    }
    const id = normalizeModelId(typeof rawId === 'string' ? rawId : '');
    if (!id) continue;
    const key = id.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ id, label: sanitizeLabel(rawLabel) || id });
    if (out.length >= MAX_CUSTOM_MODELS) break;
  }
  return out;
}

export function normalizeAgentModelConfig(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const customModels = normalizeCustomModels(src.customModels);
  const sel = normalizeModelId(typeof src.selectedModel === 'string' ? src.selectedModel : '');
  return { selectedModel: sel || 'inherit', customModels };
}

function readStateRaw(statePath, loadCurrentState) {
  if (typeof loadCurrentState === 'function') {
    const loaded = loadCurrentState();
    if (loaded && typeof loaded === 'object' && !Array.isArray(loaded)) return loaded;
  }
  if (statePath && existsSync(statePath)) {
    try {
      const parsed = JSON.parse(readFileRetrySync(statePath, 'utf8'));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    } catch {}
  }
  return {};
}

export function loadAgentModelConfig(statePath, loadCurrentState) {
  const cur = readStateRaw(statePath, loadCurrentState);
  return normalizeAgentModelConfig(cur.agentModelConfig);
}

function writeAgentModelConfigLocked(statePath, loadCurrentState, mutator) {
  return withFileLock(statePath, () => {
    const cur = readStateRaw(statePath, loadCurrentState);
    const prev = normalizeAgentModelConfig(cur.agentModelConfig);
    const next = normalizeAgentModelConfig(mutator(prev));
    atomicWriteFileSync(statePath, JSON.stringify({ ...cur, agentModelConfig: next }, null, 2), 'utf8');
    return next;
  });
}

let agyProbeCache = null;

function parseModelTiersFromHelp(helpText) {
  const txt = String(helpText || '');
  const m = txt.match(/--model(?:=|\s+)[<\[]([^>\]]+)[>\]]/i);
  if (!m) return [];
  const out = [];
  const seen = new Set();
  for (const rawTok of m[1].split('|')) {
    const tok = normalizeModelId(rawTok);
    if (!tok || tok.toLowerCase() === 'inherit' || PLACEHOLDER_RE.test(tok)) continue;
    const key = tok.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(tok);
  }
  return out;
}

function mergeTierList(detectedTiers) {
  const out = [];
  const seen = new Set();
  for (const t of [...BUILTIN_TIER_ORDER, ...(detectedTiers || [])]) {
    const id = normalizeModelId(t);
    if (!id || id.toLowerCase() === 'inherit') continue;
    const key = id.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(id);
  }
  return out;
}

function probeAgyCliTiers(forceRefresh = false) {
  const exe = String(process.env.ANTIGRAVITY_AGENTAPI_EXE || '').trim();
  if (exe && (exe.includes('\0') || /\.(?:cmd|bat)$/i.test(exe))) {
    return Promise.resolve({ live: false, tiers: [...BUILTIN_TIER_ORDER] });
  }
  const now = Date.now();
  if (!forceRefresh && agyProbeCache && agyProbeCache.exe === exe) {
    const ttl = agyProbeCache.live ? PROBE_CACHE_TTL_MS : 15000;
    if (now - agyProbeCache.ts < ttl) {
      return Promise.resolve({ live: agyProbeCache.live, tiers: [...agyProbeCache.tiers] });
    }
  }
  const file = exe || 'agentapi';
  const execArgs = exe ? ['agentapi', 'new-conversation', '--help'] : ['new-conversation', '--help'];
  return new Promise((resolveP) => {
    execFile(file, execArgs, {
      encoding: 'utf8',
      timeout: PROBE_TIMEOUT_MS,
      maxBuffer: 512 * 1024,
      windowsHide: true,
    }, (err, stdout, stderr) => {
      const combined = `${stdout || ''}\n${stderr || ''}`;
      const parsed = parseModelTiersFromHelp(combined);
      const live = !err && (parsed.length > 0 || /new-conversation/i.test(combined));
      const tiers = mergeTierList(parsed);
      agyProbeCache = { ts: Date.now(), exe, live, tiers };
      resolveP({ live, tiers: [...tiers] });
    });
  });
}

function resolveCodexConfigPath(codexConfigPath = '') {
  if (codexConfigPath) return codexConfigPath;
  const codexHome = process.env.CODEX_HOME ? resolve(process.env.CODEX_HOME) : join(homedir(), '.codex');
  return join(codexHome, 'config.toml');
}

function readCodexConfigTopMeta(codexConfigPath = '') {
  const cfgPath = resolveCodexConfigPath(codexConfigPath);
  const out = { cfgPath, codexDir: dirname(cfgPath), defaultModel: '', catalogFile: '', text: '' };
  try {
    if (!existsSync(cfgPath)) return out;
    const st = statSync(cfgPath);
    if (!st.isFile() || st.size <= 0 || st.size >= MAX_CODEX_CONFIG_BYTES) return out;
    const text = readFileRetrySync(cfgPath, 'utf8').replace(/^\uFEFF/, '');
    out.text = text;
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      if (trimmed.startsWith('[')) break;
      const mm = line.match(CODEX_MODEL_LINE_RE);
      if (mm && !out.defaultModel) out.defaultModel = normalizeModelId(mm[1]);
      const mc = line.match(CODEX_CATALOG_LINE_RE);
      if (mc && !out.catalogFile) {
        const raw = mc[1] !== undefined ? mc[1] : mc[2].replace(/\\\\/g, '\\');
        out.catalogFile = String(raw || '').trim();
      }
    }
  } catch {}
  return out;
}

function detectCodexModel(codexConfigPath = '') {
  const meta = readCodexConfigTopMeta(codexConfigPath);
  if (!meta.defaultModel) return null;
  const id = normalizeModelId(`codex:${meta.defaultModel}`);
  if (!id) return null;
  return {
    id,
    label: `Codex: ${meta.defaultModel}`,
    shortLabel: meta.defaultModel.slice(0, 14),
    group: 'detected',
    desc: '从本机 ~/.codex/config.toml 检测到（派发给主对话委派）',
    removable: false,
  };
}

function discoverCodexCatalogModels(codexConfigPath = '') {
  const meta = readCodexConfigTopMeta(codexConfigPath);
  const candidates = [];
  if (meta.catalogFile) {
    candidates.push(isAbsolute(meta.catalogFile) ? meta.catalogFile : join(meta.codexDir, meta.catalogFile));
  }
  candidates.push(join(meta.codexDir, 'models_cache.json'));

  let rawModels = [];
  for (const fp of candidates) {
    try {
      if (!existsSync(fp)) continue;
      const st = statSync(fp);
      if (!st.isFile() || st.size <= 0 || st.size > MAX_CODEX_CATALOG_BYTES) continue;
      const parsed = JSON.parse(readFileRetrySync(fp, 'utf8'));
      const arr = Array.isArray(parsed) ? parsed : (parsed && Array.isArray(parsed.models) ? parsed.models : []);
      if (arr.length) { rawModels = arr; break; }
    } catch {}
  }

  const out = [];
  const seen = new Set();
  const pushItem = (slug, name, isDefault) => {
    const id = normalizeModelId(slug);
    if (!id || id.toLowerCase() === 'inherit') return;
    const key = id.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    const label = sanitizeLabel(name) || id;
    out.push({
      id,
      label: isDefault ? `${label}（当前默认）` : label,
      shortLabel: label.slice(0, 14),
      group: 'codex',
      desc: isDefault ? 'Codex 当前默认模型（派单将附带模型提示）' : 'Codex 本地模型目录（派单将附带模型提示）',
      removable: false,
    });
  };

  const numPrio = (v) => (v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v)) ? Number(v) : 999);
  const visible = rawModels
    .filter((m) => m && typeof m === 'object' && (!m.visibility || m.visibility === 'list'))
    .sort((a, b) => numPrio(a.priority) - numPrio(b.priority));

  if (meta.defaultModel) {
    const hit = visible.find((m) => String(m.slug || '').toLowerCase() === meta.defaultModel.toLowerCase());
    pushItem(meta.defaultModel, (hit && (hit.display_name || hit.name)) || meta.defaultModel, true);
  }
  for (const m of visible) {
    if (out.length >= MAX_CODEX_MODELS) break;
    pushItem(String(m.slug || m.id || ''), m.display_name || m.name || m.slug || '', false);
  }
  return out;
}

export function discoverCodexWorkspaceRoots(codexConfigPath = '') {
  const meta = readCodexConfigTopMeta(codexConfigPath);
  if (!meta.text) return [];
  const out = [];
  const seen = new Set();
  for (const line of meta.text.split(/\r?\n/)) {
    const m = line.match(/^\s*\[\s*projects\s*\.\s*(?:'([^'\r\n]+)'|"([^"\r\n]+)")\s*\]\s*(?:#.*)?$/);
    if (!m) continue;
    const raw = m[1] !== undefined ? m[1] : m[2].replace(/\\\\/g, '\\');
    const clean = String(raw || '').trim().replace(/^\\\\\?\\([A-Za-z]:[\\/])/, '$1');
    if (!clean || clean.includes('\0') || /^[\\/]{2}[?.][\\/]/.test(clean)) continue;
    try {
      const abs = resolve(clean);
      const key = process.platform === 'win32' ? abs.toLowerCase() : abs;
      if (seen.has(key)) continue;
      if (existsSync(abs) && statSync(abs).isDirectory()) {
        seen.add(key);
        out.push(abs);
        if (out.length >= MAX_CODEX_PROJECTS) break;
      }
    } catch {}
  }
  return out;
}

function buildTierItem(tierId) {
  const builtin = BUILTIN_TIER_META[tierId.toLowerCase()];
  if (builtin) return { ...builtin };
  const pretty = tierId.replace(/[_-]+/g, ' ').replace(/\b[a-z]/g, (c) => c.toUpperCase());
  return {
    id: tierId,
    label: pretty,
    shortLabel: pretty.slice(0, 14),
    group: 'tier',
    desc: '从 Antigravity 宿主 CLI 动态探测到的可用档位',
    removable: false,
  };
}

export async function discoverAgentModels({
  mode = 'standalone',
  clientHost = '',
  agyAgentReady = false,
  statePath = '',
  forceRefresh = false,
  loadCurrentState = null,
  codexConfigPath = '',
} = {}) {
  const isCodexClient = clientHost === 'codex-app';
  let host = isCodexClient ? 'codex-app' : (mode === 'vscode' ? 'vscode' : 'standalone');
  let sourceLabel = isCodexClient ? 'Codex 本机目录' : (mode === 'vscode' ? 'VS Code 宿主' : '本机环境');
  let live = false;
  let tierIds = [...BUILTIN_TIER_ORDER];

  if (!isCodexClient && agyAgentReady) {
    host = 'agy';
    sourceLabel = 'Antigravity 宿主';
    const probe = await probeAgyCliTiers(Boolean(forceRefresh));
    live = probe.live;
    tierIds = probe.tiers;
  }

  const models = [{ ...INHERIT_ITEM }];
  const seen = new Set(['inherit']);

  if (isCodexClient) {
    const codexItems = discoverCodexCatalogModels(codexConfigPath);
    live = codexItems.length > 0;
    for (const item of codexItems) {
      const key = item.id.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      models.push(item);
    }
  } else {
    for (const tid of tierIds) {
      const key = tid.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      models.push(buildTierItem(tid));
    }

    const codex = detectCodexModel(codexConfigPath);
    if (codex && !seen.has(codex.id.toLowerCase())) {
      seen.add(codex.id.toLowerCase());
      models.push(codex);
    }
  }

  const config = loadAgentModelConfig(statePath, loadCurrentState);
  for (const cm of config.customModels) {
    const key = cm.id.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    models.push({
      id: cm.id,
      label: cm.label,
      shortLabel: cm.label.slice(0, 14),
      group: 'custom',
      desc: '用户自定义模型 ID',
      removable: true,
    });
  }

  const keepHostModel = host === 'vscode' && Boolean(normalizeModelId(config.selectedModel));
  const selectedModel = (keepHostModel || models.some((m) => m.id === config.selectedModel))
    ? config.selectedModel
    : 'inherit';
  return {
    ok: true,
    host,
    live,
    sourceLabel,
    selectedModel,
    models,
    customModels: config.customModels,
    fetchedAt: new Date().toISOString(),
  };
}

export async function selectAgentModel(statePath, modelId, opts = {}) {
  const id = normalizeModelId(typeof modelId === 'string' ? modelId : '');
  if (!id) {
    throw Object.assign(new Error('非法模型 ID（须以字母或数字开头，长度 ≤ 120，禁止前导 -、控制字符与引号）'), { statusCode: 400 });
  }
  const catalog = await discoverAgentModels({ ...opts, statePath, forceRefresh: false });
  const hit = catalog.models.find((m) => m.id === id)
    || catalog.models.find((m) => m.id.toLowerCase() === id.toLowerCase());
  const allowHostDynamic = opts.mode === 'vscode' || opts.hostProvided === true;
  if (!hit && !allowHostDynamic) {
    throw Object.assign(new Error('该模型不在当前可用列表中，请先添加为自定义模型'), { statusCode: 400 });
  }
  const targetId = hit ? hit.id : id;
  writeAgentModelConfigLocked(statePath, opts.loadCurrentState, (prev) => ({
    ...prev,
    selectedModel: targetId,
  }));
  const refreshed = await discoverAgentModels({ ...opts, statePath, forceRefresh: false });
  if (allowHostDynamic && refreshed.selectedModel !== targetId) {
    return { ...refreshed, selectedModel: targetId };
  }
  return refreshed;
}

export async function mutateCustomAgentModel(statePath, payload = {}, opts = {}) {
  const src = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
  const action = String(src.action || '').trim().toLowerCase();
  if (action !== 'add' && action !== 'remove') {
    throw Object.assign(new Error('无效操作：action 仅支持 add 或 remove'), { statusCode: 400 });
  }
  const id = normalizeModelId(typeof src.modelId === 'string' ? src.modelId : '');
  if (!id) {
    throw Object.assign(new Error('非法模型 ID（须以字母或数字开头，长度 ≤ 120，禁止前导 -、控制字符与引号）'), { statusCode: 400 });
  }
  const catalog = await discoverAgentModels({ ...opts, statePath, forceRefresh: false });
  const tierIdSet = opts.clientHost === 'codex-app'
    ? new Set(['inherit'])
    : new Set(['inherit', ...BUILTIN_TIER_ORDER]);
  for (const m of catalog.models) {
    if (m.group === 'tier') tierIdSet.add(m.id.toLowerCase());
  }

  if (action === 'add') {
    if (tierIdSet.has(id.toLowerCase())) {
      throw Object.assign(new Error('该模型 ID 与内置档位冲突，请直接选择对应档位'), { statusCode: 400 });
    }
    const cleanLabel = sanitizeLabel(src.label);
    writeAgentModelConfigLocked(statePath, opts.loadCurrentState, (prev) => {
      const nextList = [...prev.customModels];
      const idx = nextList.findIndex((x) => x.id.toLowerCase() === id.toLowerCase());
      let targetId = id;
      if (idx >= 0) {
        targetId = nextList[idx].id;
        nextList[idx] = { id: targetId, label: cleanLabel || nextList[idx].label };
      } else {
        if (nextList.length >= MAX_CUSTOM_MODELS) {
          throw Object.assign(new Error(`自定义模型最多保留 ${MAX_CUSTOM_MODELS} 条，请先移除不常用条目`), { statusCode: 400 });
        }
        nextList.push({ id, label: cleanLabel || id });
      }
      const selectedModel = src.select !== false ? targetId : prev.selectedModel;
      return { selectedModel, customModels: nextList };
    });
  } else {
    if (tierIdSet.has(id.toLowerCase())) {
      throw Object.assign(new Error('内置档位不可移除'), { statusCode: 400 });
    }
    writeAgentModelConfigLocked(statePath, opts.loadCurrentState, (prev) => {
      const nextList = prev.customModels.filter((x) => x.id.toLowerCase() !== id.toLowerCase());
      if (nextList.length === prev.customModels.length) {
        throw Object.assign(new Error('未找到要移除的自定义模型'), { statusCode: 404 });
      }
      const selectedModel = prev.selectedModel.toLowerCase() === id.toLowerCase() ? 'inherit' : prev.selectedModel;
      return { selectedModel, customModels: nextList };
    });
  }

  return await discoverAgentModels({ ...opts, statePath, forceRefresh: false });
}
