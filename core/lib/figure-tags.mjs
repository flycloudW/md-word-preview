import { randomBytes } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeSync } from 'node:fs';
import { basename, dirname, extname, relative, resolve } from 'node:path';
import { atomicWriteFileSync } from './env.mjs';

export const ALLOWED_TEXT_EXTS = new Set(['.md', '.markdown', '.txt', '.tex']);
export const ALLOWED_DOC_EXTS = new Set(['.md', '.markdown', '.txt', '.tex', '.docx']);
export const VALID_TAG_STATUSES = new Set(['todo', 'doing', 'review', 'done', 'none']);

export function isDocxPath(p) {
  return extname(String(p || '')).toLowerCase() === '.docx';
}

export function assertTextPath(p) {
  const abs = resolve(String(p || ''));
  const ext = extname(abs).toLowerCase();
  if (!ALLOWED_TEXT_EXTS.has(ext)) {
    throw Object.assign(new Error('仅允许读写 .md / .markdown / .tex / .txt 文本文件'), { statusCode: 400 });
  }
  return abs;
}

export function assertDocPath(p) {
  const abs = resolve(String(p || ''));
  const ext = extname(abs).toLowerCase();
  if (!ALLOWED_DOC_EXTS.has(ext)) {
    throw Object.assign(new Error('仅允许操作 .md / .markdown / .tex / .txt / .docx 文档文件'), { statusCode: 400 });
  }
  return abs;
}

export function normPathKey(absPath) {
  const norm = resolve(String(absPath || '')).replace(/\\/g, '/');
  return process.platform === 'linux' ? norm : norm.toLowerCase();
}

export function readFileRetrySync(filePath, encoding = 'utf8', attempts = 4) {
  let lastErr = null;
  for (let i = 0; i < attempts; i++) {
    try {
      return readFileSync(filePath, encoding);
    } catch (err) {
      lastErr = err;
      if (err && (err.code === 'EBUSY' || err.code === 'EPERM' || err.code === 'EACCES') && i < attempts - 1) {
        sleepSync(15 * (i + 1));
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

export function loadFigureTags(storePath, { strict = false } = {}) {
  try {
    if (!existsSync(storePath)) return {};
    const parsed = JSON.parse(readFileRetrySync(storePath, 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    if (strict) throw new Error('figure-tags.json 格式损坏');
    return {};
  } catch (err) {
    if (strict) throw Object.assign(new Error(`读取 ${basename(storePath)} 失败，已中止写入以防覆盖: ${err.message}`), { statusCode: 500 });
    return {};
  }
}

export function saveFigureTags(storePath, tags) {
  atomicWriteFileSync(storePath, JSON.stringify(tags, null, 2), 'utf8');
}

export function cleanAssetRelPath(rawRel, { alreadyDecoded = false } = {}) {
  let s = String(rawRel || '').trim();
  if (!s) return '';
  if (s.startsWith('<') && s.includes('>')) s = s.slice(1, s.indexOf('>')).trim();
  else s = s.replace(/\s+(?:"[^"]*"|'[^']*')\s*$/, '').trim();
  const m = s.match(/^(.*?\.(?:png|jpe?g|gif|webp|svg|bmp))(?:[?#].*)?$/i);
  if (m) s = m[1];
  else if (!alreadyDecoded) s = s.split(/[?#]/)[0];
  if (!alreadyDecoded) {
    try { s = decodeURIComponent(s); } catch {}
  }
  return s.trim();
}

function isLockPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; }
  catch (err) { return Boolean(err && err.code === 'EPERM'); }
}

function sleepSync(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.max(1, ms));
  } catch {
    const end = Date.now() + ms;
    while (Date.now() < end) {}
  }
}

export function withFileLock(storePath, fn, timeoutMs = 10000) {
  mkdirSync(dirname(storePath), { recursive: true });
  const lockPath = `${storePath}.lock`;
  const token = `${process.pid}:${randomBytes(6).toString('hex')}`;
  const deadline = Date.now() + timeoutMs;
  let acquired = false;
  while (!acquired) {
    let fd = -1;
    try {
      fd = openSync(lockPath, 'wx');
      writeSync(fd, JSON.stringify({ pid: process.pid, token, ts: Date.now() }));
      closeSync(fd);
      fd = -1;
      acquired = true;
    } catch (err) {
      if (fd >= 0) { try { closeSync(fd); } catch {} }
      const retryable = err && (err.code === 'EEXIST' || err.code === 'EPERM' || err.code === 'EACCES');
      if (!retryable) throw err;
      try {
        const st = statSync(lockPath);
        const ageMs = Date.now() - st.mtimeMs;
        let stale = ageMs > 15000;
        if (!stale && ageMs > 300) {
          try {
            const info = JSON.parse(readFileSync(lockPath, 'utf8'));
            if (info && info.pid && !isLockPidAlive(Number(info.pid))) stale = true;
          } catch {}
        }
        if (stale) {
          const stalePath = `${lockPath}.stale.${process.pid}.${randomBytes(3).toString('hex')}`;
          try { renameSync(lockPath, stalePath); } catch {}
          try { unlinkSync(stalePath); } catch {}
          continue;
        }
      } catch {}
      if (Date.now() >= deadline) {
        throw Object.assign(new Error(`等待 ${basename(storePath)} 文件锁超时`), { statusCode: 503 });
      }
      sleepSync(12 + Math.floor(Math.random() * 18));
    }
  }
  try {
    return fn();
  } finally {
    try {
      const cur = JSON.parse(readFileSync(lockPath, 'utf8'));
      if (cur && cur.token === token) unlinkSync(lockPath);
    } catch {}
  }
}

const PROBE_FIG_EXTS = ['', '.png', '.svg', '.jpg', '.jpeg', '.webp', '.gif', '.bmp'];

export function resolveFigureAbs(mdPath, relSrc, { alreadyDecoded = false } = {}) {
  const baseAbs = assertDocPath(mdPath);
  const rel = cleanAssetRelPath(relSrc, { alreadyDecoded });
  if (!rel) throw Object.assign(new Error('缺少图片路径'), { statusCode: 400 });
  if (isDocxPath(baseAbs)) {
    const cleanRel = rel.replace(/\\/g, '/').replace(/^\.\//, '');
    return { baseAbs, rel: cleanRel, absPath: `${baseAbs}#${cleanRel}` };
  }
  const baseDir = dirname(baseAbs);
  const hasExt = /\.(?:png|jpe?g|gif|webp|svg|bmp)$/i.test(rel);
  let absPath = resolve(baseDir, rel);
  if (!hasExt && !existsSync(absPath)) {
    const searchDirs = [baseDir, resolve(baseDir, 'images'), resolve(baseDir, 'assets'), resolve(baseDir, 'figs'), resolve(baseDir, 'figures')];
    outer: for (const d of searchDirs) {
      for (const ext of PROBE_FIG_EXTS) {
        const cand = resolve(d, `${rel}${ext}`);
        if (existsSync(cand)) { absPath = cand; break outer; }
      }
    }
  }
  return { baseAbs, rel: rel.replace(/\\/g, '/'), absPath };
}

export function buildRelMapForFile(mdPath, allTags) {
  const byRel = {};
  if (!mdPath) return byRel;
  const baseDir = dirname(resolve(String(mdPath)));
  const mdKey = normPathKey(mdPath);
  for (const [key, item] of Object.entries(allTags || {})) {
    if (!item || !item.absPath) continue;
    if (item.mdPath && normPathKey(item.mdPath) === mdKey && item.relSrc) {
      const storedRel = String(item.relSrc).replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();
      byRel[storedRel] = { ...item, key };
    }
    if (String(item.absPath).includes('#')) continue;
    const relPosix = relative(baseDir, item.absPath).replace(/\\/g, '/');
    const relLow = relPosix.toLowerCase();
    byRel[relLow] = { ...item, key };
    const noExt = relLow.replace(/\.(?:png|jpe?g|gif|webp|svg|bmp)$/i, '');
    if (noExt && noExt !== relLow && !byRel[noExt]) byRel[noExt] = { ...item, key };
  }
  return byRel;
}

export function upsertFigureTag(storePath, { mdPath, relSrc, status, note, alt }) {
  const rawStatus = status === undefined ? 'todo' : status;
  const cleanStatus = typeof rawStatus === 'string' ? rawStatus.trim().toLowerCase() : '';
  if (!VALID_TAG_STATUSES.has(cleanStatus)) {
    throw Object.assign(new Error(`非法图片标签状态: ${status}（允许 todo / doing / review / done / none）`), { statusCode: 400 });
  }
  const { baseAbs, rel, absPath } = resolveFigureAbs(mdPath, relSrc);
  const key = normPathKey(absPath);
  return withFileLock(storePath, () => {
    const allTags = loadFigureTags(storePath, { strict: true });
    if (cleanStatus === 'none') {
      delete allTags[key];
    } else {
      const prev = allTags[key] && typeof allTags[key] === 'object' ? allTags[key] : {};
      allTags[key] = {
        status: cleanStatus,
        note: (note !== undefined && note !== null) ? String(note).trim() : String(prev.note || ''),
        relSrc: rel,
        absPath,
        mdPath: baseAbs,
        alt: (alt !== undefined && alt !== null) ? String(alt).trim() : String(prev.alt || ''),
        updatedAt: new Date().toISOString(),
      };
    }
    saveFigureTags(storePath, allTags);
    const byRel = buildRelMapForFile(baseAbs, allTags);
    return { key, tag: allTags[key] || null, byRel, allTags, storePath };
  });
}

export function listFigureTags(storePath, { filePath = '', status = '' } = {}) {
  const allTags = loadFigureTags(storePath);
  const filterFileKey = filePath ? normPathKey(filePath) : '';
  const filterStatus = String(status || '').trim().toLowerCase();
  const items = [];
  for (const [key, item] of Object.entries(allTags)) {
    if (!item || typeof item !== 'object') continue;
    if (filterFileKey && (!item.mdPath || normPathKey(item.mdPath) !== filterFileKey)) continue;
    if (filterStatus && item.status !== filterStatus) continue;
    items.push({ key, ...item });
  }
  items.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
  const byRel = filePath ? buildRelMapForFile(filePath, allTags) : {};
  return { items, byRel, allTags, storePath };
}
