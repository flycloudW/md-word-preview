import { existsSync, readFileSync, rmSync } from 'node:fs';
import { atomicWriteFileSync, normalizeConnectHost } from './env.mjs';
import { withFileLock } from './figure-tags.mjs';

function isPidAlive(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return false;
  try { process.kill(n, 0); return true; } catch (e) { return Boolean(e && e.code === 'EPERM'); }
}

function readRegistryMap(runtimePath) {
  try {
    if (!existsSync(runtimePath)) return {};
    const parsed = JSON.parse(readFileSync(runtimePath, 'utf8'));
    if (!parsed || typeof parsed !== 'object') return {};
    if (parsed.instances && typeof parsed.instances === 'object') return { ...parsed.instances };
    if (parsed.port) {
      const k = parsed.bootId || `pid_${parsed.pid || 0}`;
      return { [k]: parsed };
    }
    return {};
  } catch {
    return {};
  }
}

function writeRegistryMap(runtimePath, instances) {
  const live = {};
  for (const [k, v] of Object.entries(instances || {})) {
    if (v && v.port && (!v.pid || isPidAlive(v.pid))) live[k] = v;
  }
  if (Object.keys(live).length === 0) {
    try { rmSync(runtimePath, { force: true }); } catch {}
    return;
  }
  const opts = process.platform === 'win32' ? {} : { mode: 0o600 };
  atomicWriteFileSync(runtimePath, JSON.stringify({ version: 2, instances: live }, null, 2), 'utf8', opts);
}

export function writeRuntimeInfo(runtimePath, info) {
  withFileLock(runtimePath, () => {
    const map = readRegistryMap(runtimePath);
    const key = info.bootId || `pid_${info.pid || process.pid}`;
    map[key] = info;
    writeRegistryMap(runtimePath, map);
  });
}

export function clearRuntimeInfo(runtimePath, pid = process.pid, bootId = '') {
  try {
    withFileLock(runtimePath, () => {
      const map = readRegistryMap(runtimePath);
      let changed = false;
      for (const [k, v] of Object.entries(map)) {
        const match = bootId ? (k === bootId) : (v && Number(v.pid) === Number(pid));
        if (match) {
          delete map[k];
          changed = true;
        }
      }
      if (changed) writeRegistryMap(runtimePath, map);
    });
  } catch {}
}

function pruneDeadKeys(runtimePath, deadKeys) {
  if (!deadKeys.length) return;
  try {
    withFileLock(runtimePath, () => {
      const fresh = readRegistryMap(runtimePath);
      let changed = false;
      for (const k of deadKeys) {
        if (Object.prototype.hasOwnProperty.call(fresh, k)) {
          delete fresh[k];
          changed = true;
        }
      }
      if (changed) writeRegistryMap(runtimePath, fresh);
    });
  } catch {}
}

async function probeInstance(info, timeoutMs) {
  if (!info || !info.port) return { status: 'dead', instance: null };
  if (info.pid && !isPidAlive(info.pid)) return { status: 'dead', instance: null };
  const host = normalizeConnectHost(info.host || '127.0.0.1');
  const baseUrl = `http://${host}:${info.port}`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const resp = await fetch(`${baseUrl}/health`, { signal: ctrl.signal });
    if (!resp.ok) return { status: 'dead', instance: null };
    const data = await resp.json().catch(() => null);
    if (!data || data.ok !== true) return { status: 'dead', instance: null };
    if (info.bootId && data.bootId && info.bootId !== data.bootId) return { status: 'dead', instance: null };
    return { status: 'alive', instance: { ...info, baseUrl, health: data } };
  } catch (err) {
    const isAbort = Boolean(err && err.name === 'AbortError');
    if (isAbort && info.pid && isPidAlive(info.pid)) {
      return { status: 'busy', instance: null };
    }
    return { status: 'dead', instance: null };
  } finally {
    clearTimeout(timer);
  }
}

export async function findActiveInstance(runtimePath, timeoutMs = 2500, predicate = null) {
  const map = readRegistryMap(runtimePath);
  const entries = Object.entries(map).sort((a, b) =>
    String(b[1]?.startedAt || '').localeCompare(String(a[1]?.startedAt || '')));
  const deadKeys = [];
  for (const [k, info] of entries) {
    if (typeof predicate === 'function' && !predicate(info)) continue;
    const res = await probeInstance(info, timeoutMs);
    if (res.status === 'alive') {
      pruneDeadKeys(runtimePath, deadKeys);
      return res.instance;
    }
    if (res.status === 'dead') deadKeys.push(k);
  }
  pruneDeadKeys(runtimePath, deadKeys);
  return null;
}

export async function callInstanceApi(instance, apiPath, { method = 'GET', body, timeoutMs = 5000 } = {}) {
  const headers = {};
  if (instance.token) headers['X-Sidecar-Token'] = instance.token;
  let payload;
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const resp = await fetch(`${instance.baseUrl}${apiPath}`, {
      method, headers, body: payload, signal: ctrl.signal,
    });
    const data = await resp.json().catch(() => ({ ok: false, error: `HTTP ${resp.status}` }));
    if (!resp.ok || data.ok === false) {
      const err = new Error(data.error || `HTTP ${resp.status}`);
      err.status = resp.status;
      err.isHttpError = true;
      err.data = data;
      throw err;
    }
    return data;
  } finally {
    clearTimeout(timer);
  }
}
