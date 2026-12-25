import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

export const AUTH_HEADER = 'X-Sidecar-Token';
export const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
export const HEALTH_TIMEOUT_MS = 2_000;
export const STARTUP_WAIT_MS = 6_000;
const STARTUP_POLL_MS = 120;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

export class LoopbackSecurityError extends Error {
  constructor(message) {
    super(message);
    this.name = 'LoopbackSecurityError';
    this.code = 'INVALID_SERVER_URL';
  }
}

export class SetupRequiredError extends Error {
  constructor(message, setupInstructions) {
    super(message);
    this.name = 'SetupRequiredError';
    this.code = 'PAPER_PANE_NOT_RUNNING';
    this.setupInstructions = setupInstructions;
  }
}

export function buildSetupInstructions(repoPath = '', dataDir = '') {
  return {
    summary: 'PaperPane local server is not running and no valid local PaperPane repository was found to auto-start.',
    steps: [
      '1. Clone PaperPane locally: git clone https://github.com/flycloudW/paper-pane',
      '2. In Alma Settings -> Plugins -> PaperPane, set "paperPane.repoPath" to that cloned folder for automatic on-demand startup.',
      '3. Or start the local server manually inside the cloned repo: npm start',
    ],
    configured_repo_path: repoPath || null,
    data_dir: dataDir || join(homedir(), '.md-word-preview'),
    repository: 'https://github.com/flycloudW/paper-pane',
  };
}

export function assertLoopbackUrl(rawUrl) {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) {
    throw new LoopbackSecurityError('Server URL must not be empty.');
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new LoopbackSecurityError('Invalid paperPane.serverUrl. Expected a local loopback URL like http://127.0.0.1:3789.');
  }
  if (parsed.protocol !== 'http:') {
    throw new LoopbackSecurityError('Only local http:// loopback URLs are allowed for paperPane.serverUrl.');
  }
  if (parsed.username || parsed.password) {
    throw new LoopbackSecurityError('Credentials in paperPane.serverUrl are not allowed.');
  }
  const host = parsed.hostname.toLowerCase();
  if (!LOOPBACK_HOSTS.has(host)) {
    throw new LoopbackSecurityError(
      `Refused non-loopback host "${parsed.hostname}". Only 127.0.0.1, localhost, or [::1] are permitted.`,
    );
  }
  if ((parsed.pathname && parsed.pathname !== '/') || parsed.search || parsed.hash) {
    throw new LoopbackSecurityError('paperPane.serverUrl must be an origin only (no path, query, or hash).');
  }
  if (parsed.port) {
    const portNum = Number(parsed.port);
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
      throw new LoopbackSecurityError('Invalid port number in paperPane.serverUrl.');
    }
  }
  return parsed.origin;
}

export function redactSecret(message, secret) {
  let out = String(message || 'Unexpected error');
  out = out.replace(/([?&]token=)[^&\s#]+/gi, '$1[REDACTED]');
  if (secret && secret.length >= 4) {
    out = out.split(secret).join('[REDACTED]');
    const encoded = encodeURIComponent(secret);
    if (encoded !== secret) {
      out = out.split(encoded).join('[REDACTED]');
    }
  }
  return out;
}

export function isPidAlive(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return false;
  try {
    process.kill(n, 0);
    return true;
  } catch (err) {
    return Boolean(err && err.code === 'EPERM');
  }
}

export function resolveDataDir(override = '') {
  const raw = String(override || process.env.MD_WORD_PREVIEW_DATA_DIR || '');
  if (raw.includes('\0')) {
    throw new Error('Invalid paperPane.dataDir: NUL byte is not allowed.');
  }
  const trimmed = raw.trim();
  return trimmed ? resolve(trimmed) : join(homedir(), '.md-word-preview');
}

function normalizeLoopbackHost(rawHost) {
  const h = String(rawHost || '').trim().toLowerCase();
  if (!h || h === '0.0.0.0' || h === '::' || h === '[::]') return '127.0.0.1';
  if (h === '::1') return '[::1]';
  return h;
}

function readRuntimeEntries(runtimePath) {
  try {
    if (!existsSync(runtimePath)) return [];
    const parsed = JSON.parse(readFileSync(runtimePath, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return [];
    let entries;
    if (parsed.instances && typeof parsed.instances === 'object' && !Array.isArray(parsed.instances)) {
      entries = Object.values(parsed.instances);
    } else if (parsed.port) {
      entries = [parsed];
    } else {
      return [];
    }
    return entries
      .filter((item) => item && typeof item === 'object' && item.port)
      .sort((a, b) => String(b.startedAt || '').localeCompare(String(a.startedAt || '')));
  } catch {
    return [];
  }
}

export async function probeHealth(rawBaseUrl, { expectedBootId = '', timeoutMs = HEALTH_TIMEOUT_MS } = {}) {
  const origin = assertLoopbackUrl(rawBaseUrl);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const resp = await fetch(`${origin}/health`, {
      method: 'GET',
      redirect: 'error',
      signal: ctrl.signal,
    });
    if (!resp.ok) return null;
    const data = await resp.json().catch(() => null);
    if (!data || data.ok !== true) return null;
    if (expectedBootId && data.bootId && expectedBootId !== data.bootId) return null;
    return { origin, health: data };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function discoverActiveInstance(dataDir, { timeoutMs = HEALTH_TIMEOUT_MS, preferredPid = 0 } = {}) {
  const runtimePath = join(resolveDataDir(dataDir), 'runtime.json');
  const entries = readRuntimeEntries(runtimePath);
  if (preferredPid > 0) {
    entries.sort((a, b) => {
      const aMatch = Number(a.pid) === Number(preferredPid) ? 1 : 0;
      const bMatch = Number(b.pid) === Number(preferredPid) ? 1 : 0;
      if (aMatch !== bMatch) return bMatch - aMatch;
      return String(b.startedAt || '').localeCompare(String(a.startedAt || ''));
    });
  }
  for (const info of entries) {
    if (info.pid && !isPidAlive(info.pid)) continue;
    const port = Number(info.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) continue;
    const host = normalizeLoopbackHost(info.host);
    let origin;
    try {
      origin = assertLoopbackUrl(`http://${host}:${port}`);
    } catch {
      continue;
    }
    const probed = await probeHealth(origin, { expectedBootId: info.bootId || '', timeoutMs });
    if (probed) {
      return {
        baseUrl: probed.origin,
        token: String(info.token || ''),
        pid: Number(info.pid) || 0,
        bootId: String(probed.health.bootId || info.bootId || ''),
        mode: String(probed.health.mode || info.mode || 'standalone'),
        dataDir: resolveDataDir(info.dataDir || dataDir),
        health: probed.health,
      };
    }
  }
  return null;
}

function resolveServerScript(repoPath) {
  const raw = String(repoPath || process.env.PAPER_PANE_REPO_PATH || '');
  if (raw.includes('\0')) {
    throw new Error('Invalid paperPane.repoPath: NUL byte is not allowed.');
  }
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const script = join(resolve(trimmed), 'core', 'server.mjs');
  try {
    return existsSync(script) && statSync(script).isFile() ? script : '';
  } catch {
    return '';
  }
}

function probeSystemNode() {
  try {
    const res = spawnSync('node', ['-v'], {
      shell: false,
      windowsHide: true,
      stdio: 'ignore',
      timeout: 2000,
    });
    return res.status === 0;
  } catch {
    return false;
  }
}

export function buildManagedSpawnSpec({
  serverScript,
  dataDir,
  sessionToken,
  baseEnv = process.env,
  versions = process.versions,
  execPath = process.execPath,
  hasSystemNode,
}) {
  const env = { ...baseEnv };
  for (const key of Object.keys(env)) {
    const upper = key.toUpperCase();
    if (upper === 'NODE_OPTIONS' || upper.startsWith('ANTIGRAVITY_')) {
      delete env[key];
    }
  }
  env.MD_WORD_PREVIEW_HOST = '127.0.0.1';
  env.MD_WORD_PREVIEW_NO_EXTERNAL_WINDOW = '1';
  env.MD_WORD_PREVIEW_TOKEN = sessionToken;

  const isElectron = Boolean(versions && versions.electron);
  let command = execPath;
  let usedElectronFallback = false;
  if (isElectron) {
    const nodeAvailable = typeof hasSystemNode === 'boolean' ? hasSystemNode : probeSystemNode();
    if (nodeAvailable) {
      command = 'node';
    } else {
      // Fallback to Electron binary in Node mode when standalone `node` is not on PATH
      env.ELECTRON_RUN_AS_NODE = '1';
      usedElectronFallback = true;
    }
  }

  return {
    command,
    args: [
      serverScript,
      '--host', '127.0.0.1',
      '--port', '0',
      '--data-dir', dataDir,
      '--mode', 'standalone',
    ],
    cwd: dirname(dirname(serverScript)),
    env,
    usedElectronFallback,
  };
}

function normalizeConfig(raw = {}) {
  return {
    serverUrl: String(raw.serverUrl || '').trim(),
    token: String(raw.token || '').trim(),
    repoPath: String(raw.repoPath || '').trim(),
    dataDir: String(raw.dataDir || '').trim(),
    autoStart: raw.autoStart !== false,
  };
}

function waitMs(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

export class PaperPaneClient {
  constructor(config = {}, { logger = null } = {}) {
    this._config = normalizeConfig(config);
    this._logger = logger;
    this._cached = null;
    this._ownedChild = null;
    this._startPromise = null;
    this._disposed = false;
  }

  get config() {
    return { ...this._config };
  }

  _log(level, message) {
    const fn = this._logger && typeof this._logger[level] === 'function' ? this._logger[level] : null;
    if (fn) {
      try { fn.call(this._logger, `[paper-pane] ${message}`); } catch {}
    }
  }

  updateConfig(nextConfig = {}) {
    this._config = normalizeConfig({ ...this._config, ...nextConfig });
    this._cached = null;
    this._log('info', 'Configuration updated.');
  }

  async _startManagedServer() {
    if (this._startPromise) return this._startPromise;
    const promise = this._spawnAndWait();
    this._startPromise = promise;
    try {
      return await promise;
    } finally {
      if (this._startPromise === promise) this._startPromise = null;
    }
  }

  async _spawnAndWait() {
    if (this._disposed) {
      throw new Error('PaperPane client has been disposed.');
    }
    const dataDir = resolveDataDir(this._config.dataDir);
    const serverScript = resolveServerScript(this._config.repoPath);
    if (!serverScript) {
      throw new SetupRequiredError(
        'PaperPane server is not running and no valid local PaperPane repository (core/server.mjs) is configured.',
        buildSetupInstructions(this._config.repoPath, dataDir),
      );
    }
    const sessionToken = randomBytes(24).toString('hex');
    const spec = buildManagedSpawnSpec({ serverScript, dataDir, sessionToken });
    if (spec.usedElectronFallback) {
      this._log('warn', 'Standalone `node` not found on PATH under Electron; falling back to ELECTRON_RUN_AS_NODE=1.');
    }
    const child = spawn(spec.command, spec.args, {
      cwd: spec.cwd,
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'pipe'],
      env: spec.env,
    });
    this._ownedChild = child;
    this._log('info', `Starting managed PaperPane server (pid=${child.pid || 'unknown'}).`);

    let stderrBuf = '';
    let exited = false;
    let exitCode = null;
    child.stderr?.on('data', (chunk) => {
      if (stderrBuf.length < 4096) stderrBuf += String(chunk);
    });
    child.once('exit', (code) => {
      exited = true;
      exitCode = code;
      if (this._ownedChild === child) this._ownedChild = null;
    });
    child.once('error', (err) => {
      exited = true;
      stderrBuf += `\n${err.message}`;
      if (this._ownedChild === child) this._ownedChild = null;
    });

    const deadline = Date.now() + STARTUP_WAIT_MS;
    while (Date.now() < deadline) {
      if (this._disposed) {
        await this._terminateChild(child);
        throw new Error('PaperPane plugin was disposed during server startup.');
      }
      if (exited) {
        const detail = redactSecret(stderrBuf.trim(), sessionToken).slice(0, 300);
        throw new Error(`PaperPane server exited early (code=${exitCode})${detail ? `: ${detail}` : ''}`);
      }
      const found = await discoverActiveInstance(dataDir, { timeoutMs: 1000, preferredPid: child.pid });
      if (found && (!child.pid || found.pid === child.pid)) {
        return { ...found, token: found.token || sessionToken, managedByPlugin: true };
      }
      await waitMs(STARTUP_POLL_MS);
    }

    await this._terminateChild(child);
    const detail = redactSecret(stderrBuf.trim(), sessionToken).slice(0, 300);
    throw new Error(`PaperPane server did not become healthy within ${STARTUP_WAIT_MS}ms${detail ? `: ${detail}` : ''}`);
  }

  async _terminateChild(child) {
    if (!child || child.exitCode !== null || child.killed) return;
    await new Promise((resolveDone) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(killTimer);
        clearTimeout(giveUpTimer);
        resolveDone();
      };
      child.once('exit', finish);
      const killTimer = setTimeout(() => {
        try { child.kill('SIGKILL'); } catch {}
      }, 1500);
      const giveUpTimer = setTimeout(finish, 2500);
      try {
        child.kill('SIGTERM');
      } catch {
        finish();
      }
    });
    if (this._ownedChild === child) this._ownedChild = null;
  }

  async ensureConnected({ allowAutoStart = true } = {}) {
    if (this._disposed) {
      throw new Error('PaperPane client has been disposed.');
    }
    if (this._config.serverUrl) {
      const origin = assertLoopbackUrl(this._config.serverUrl);
      const probed = await probeHealth(origin, { timeoutMs: HEALTH_TIMEOUT_MS });
      if (!probed) {
        throw new Error(`PaperPane server at ${origin} is not reachable.`);
      }
      return {
        baseUrl: probed.origin,
        token: this._config.token,
        pid: 0,
        bootId: String(probed.health.bootId || ''),
        mode: String(probed.health.mode || 'standalone'),
        dataDir: resolveDataDir(this._config.dataDir),
        health: probed.health,
        managedByPlugin: false,
      };
    }

    if (this._cached) {
      const probed = await probeHealth(this._cached.baseUrl, {
        expectedBootId: this._cached.bootId,
        timeoutMs: HEALTH_TIMEOUT_MS,
      });
      if (probed) return { ...this._cached, health: probed.health };
      this._cached = null;
    }

    const discovered = await discoverActiveInstance(this._config.dataDir, { timeoutMs: HEALTH_TIMEOUT_MS });
    if (discovered) {
      const inst = {
        ...discovered,
        managedByPlugin: Boolean(this._ownedChild && discovered.pid === this._ownedChild.pid),
      };
      this._cached = inst;
      return inst;
    }

    if (allowAutoStart && this._config.autoStart) {
      const started = await this._startManagedServer();
      this._cached = started;
      return started;
    }

    throw new SetupRequiredError(
      'No running PaperPane server was found and auto-start is disabled.',
      buildSetupInstructions(this._config.repoPath, resolveDataDir(this._config.dataDir)),
    );
  }

  async request(apiPath, { method = 'GET', query, body, timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS } = {}) {
    const inst = await this.ensureConnected();
    const url = new URL(apiPath, inst.baseUrl);
    assertLoopbackUrl(url.origin);
    if (query && typeof query === 'object') {
      for (const [k, v] of Object.entries(query)) {
        if (v !== undefined && v !== null && String(v) !== '') {
          url.searchParams.set(k, String(v));
        }
      }
    }

    const headers = { Accept: 'application/json' };
    if (inst.token) headers[AUTH_HEADER] = inst.token;
    let payload;
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const resp = await fetch(url.toString(), {
        method,
        headers,
        body: payload,
        redirect: 'error',
        signal: ctrl.signal,
      });
      const data = await resp.json().catch(() => ({ ok: false, error: `HTTP ${resp.status}` }));
      if (!resp.ok || data?.ok === false) {
        const msg = redactSecret(data?.error || `HTTP ${resp.status}`, inst.token);
        const err = new Error(msg);
        err.status = resp.status;
        err.data = data;
        throw err;
      }
      return { data, instance: inst };
    } catch (err) {
      if (err && err.name === 'AbortError') {
        throw new Error(`PaperPane request timed out after ${timeoutMs}ms (${method} ${apiPath}).`);
      }
      if (err && err.status) throw err;
      this._cached = null;
      throw new Error(redactSecret(err?.message || String(err), inst.token));
    } finally {
      clearTimeout(timer);
    }
  }

  async dispose() {
    this._disposed = true;
    this._cached = null;
    const child = this._ownedChild;
    this._ownedChild = null;
    if (child) {
      this._log('info', `Stopping managed PaperPane server (pid=${child.pid || 'unknown'}).`);
      await this._terminateChild(child);
    }
  }
}
