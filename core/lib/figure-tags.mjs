import { closeSync, existsSync, mkdirSync, openSync, readFileSync, statSync, unlinkSync } from 'node:fs';
import { dirname, extname, relative, resolve } from 'node:path';
import { atomicWriteFileSync } from './env.mjs';

export const ALLOWED_TEXT_EXTS = new Set(['.md', '.markdown', '.txt', '.json']);
export const VALID_TAG_STATUSES = new Set(['todo', 'doing', 'done', 'none']);

export function assertTextPath(p) {
  const abs = resolve(String(p || ''));
  const ext = extname(abs).toLowerCase();
  if (!ALLOWED_TEXT_EXTS.has(ext)) {
    throw Object.assign(new Error('仅允许读写 .md / .markdown / .txt / .json 文本文件'), { statusCode: 400 });
  }
  return abs;
}

export function normPathKey(absPath) {
  const norm = resolve(String(absPath || '')).replace(/\\/g, '/');
  return process.platform === 'linux' ? norm : norm.toLowerCase();
}

export function loadFigureTags(storePath) {
  try {
    if (!existsSync(storePath)) return {};
    const parsed = JSON.parse(readFileSync(storePath, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export function saveFigureTags(storePath, tags) {
  atomicWriteFileSync(storePath, JSON.stringify(tags, null, 2), 'utf8');
}

export function cleanAssetRelPath(rawRel, { alreadyDecoded = false } = {}) {
  let s = String(rawRel || '').trim();
  if (!s) return '';
  const m = s.match(/^(.*?\.(?:png|jpe?g|gif|webp|svg|bmp))(?:[?#].*)?$/i);
  if (m) s = m[1];
  else if (!alreadyDecoded) s = s.split(/[?#]/)[0];
  if (!alreadyDecoded) {
    try { s = decodeURIComponent(s); } catch {}
  }
  return s.trim();
}

export function withFileLock(storePath, fn, timeoutMs = 4000) {
  mkdirSync(dirname(storePath), { recursive: true });
  const lockPath = `${storePath}.lock`;
  const deadline = Date.now() + timeoutMs;
  let fd = -1;
  while (fd < 0) {
    try {
      fd = openSync(lockPath, 'wx');
    } catch (err) {
      if (!err || err.code !== 'EEXIST') throw err;
      try {
        const st = statSync(lockPath);
        if (Date.now() - st.mtimeMs > 10000) {
          try { unlinkSync(lockPath); } catch {}
          continue;
        }
      } catch {}
      if (Date.now() >= deadline) {
        throw Object.assign(new Error('等待 figure-tags.json 文件锁超时'), { statusCode: 503 });
      }
      const until = Date.now() + 12 + Math.floor(Math.random() * 18);
      while (Date.now() < until) {}
    }
  }
  try {
    return fn();
  } finally {
    try { closeSync(fd); } catch {}
    try { unlinkSync(lockPath); } catch {}
  }
}

export function resolveFigureAbs(mdPath, relSrc, { alreadyDecoded = false } = {}) {
  const baseAbs = assertTextPath(mdPath);
  const rel = cleanAssetRelPath(relSrc, { alreadyDecoded });
  if (!rel) throw Object.assign(new Error('缺少图片路径'), { statusCode: 400 });
  return { baseAbs, rel: rel.replace(/\\/g, '/'), absPath: resolve(dirname(baseAbs), rel) };
}

export function buildRelMapForFile(mdPath, allTags) {
  const byRel = {};
  if (!mdPath) return byRel;
  const baseDir = dirname(resolve(String(mdPath)));
  const mdKey = normPathKey(mdPath);
  for (const [key, item] of Object.entries(allTags || {})) {
    if (!item || !item.absPath) continue;
    const relPosix = relative(baseDir, item.absPath).replace(/\\/g, '/');
    byRel[relPosix.toLowerCase()] = { ...item, key };
    if (item.relSrc && item.mdPath && normPathKey(item.mdPath) === mdKey) {
      const storedRel = String(item.relSrc).replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();
      byRel[storedRel] = { ...item, key };
    }
  }
  return byRel;
}

export function upsertFigureTag(storePath, { mdPath, relSrc, status = 'todo', note, alt }) {
  const cleanStatus = String(status || 'none').trim().toLowerCase();
  if (!VALID_TAG_STATUSES.has(cleanStatus)) {
    throw Object.assign(new Error(`非法图片标签状态: ${status}（允许 todo / doing / done / none）`), { statusCode: 400 });
  }
  const { baseAbs, rel, absPath } = resolveFigureAbs(mdPath, relSrc);
  const key = normPathKey(absPath);
  return withFileLock(storePath, () => {
    const allTags = loadFigureTags(storePath);
    if (cleanStatus === 'none') {
      delete allTags[key];
    } else {
      const prev = allTags[key] && typeof allTags[key] === 'object' ? allTags[key] : {};
      allTags[key] = {
        status: cleanStatus,
        note: note !== undefined ? String(note).trim() : String(prev.note || ''),
        relSrc: rel,
        absPath,
        mdPath: baseAbs,
        alt: alt !== undefined ? String(alt).trim() : String(prev.alt || ''),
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
