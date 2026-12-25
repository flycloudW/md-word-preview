import { existsSync } from 'node:fs';
import { basename } from 'node:path';
import { atomicWriteFileSync } from './env.mjs';
import { assertDocPath, normPathKey, readFileRetrySync, withFileLock } from './figure-tags.mjs';

const MAX_BOOKMARKS = 200;

function loadBookmarks(storePath, { strict = false } = {}) {
  try {
    if (!existsSync(storePath)) return {};
    const parsed = JSON.parse(readFileRetrySync(storePath, 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    if (strict) throw new Error('bookmarks.json 格式损坏');
    return {};
  } catch (err) {
    if (strict) {
      throw Object.assign(new Error(`读取 ${basename(storePath)} 失败，已中止写入以防覆盖: ${err.message}`), { statusCode: 500 });
    }
    return {};
  }
}

function saveBookmarksUnlocked(storePath, allMap, keepKey = '') {
  const entries = Object.entries(allMap);
  if (entries.length > MAX_BOOKMARKS) {
    entries.sort((a, b) => {
      if (keepKey) {
        if (a[0] === keepKey && b[0] !== keepKey) return -1;
        if (b[0] === keepKey && a[0] !== keepKey) return 1;
      }
      return String(b[1]?.updatedAt || '').localeCompare(String(a[1]?.updatedAt || ''));
    });
    for (const [k] of entries.slice(MAX_BOOKMARKS)) {
      delete allMap[k];
    }
  }
  atomicWriteFileSync(storePath, JSON.stringify(allMap, null, 2), 'utf8');
}

function cleanSingleLine(val, maxLen) {
  return String(val ?? '').replace(/\r\n/g, '\n').replace(/\0/g, '').replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

function cleanNote(val, maxLen) {
  return String(val ?? '').replace(/\r\n/g, '\n').replace(/\0/g, '').trim().slice(0, maxLen);
}

function normalizeInt(val, { min = 0, fallback = 0 } = {}) {
  if (val === undefined || val === null || val === '' || typeof val === 'boolean' || Array.isArray(val) || typeof val === 'object') {
    return fallback;
  }
  const n = Number(val);
  return Number.isInteger(n) && n >= min ? n : fallback;
}

export function getBookmark(storePath, filePath) {
  if (!filePath) return { bookmark: null };
  const key = normPathKey(filePath);
  const all = loadBookmarks(storePath);
  const entry = Object.prototype.hasOwnProperty.call(all, key) ? all[key] : null;
  return { bookmark: (entry && typeof entry === 'object' && !Array.isArray(entry)) ? entry : null };
}

export function setBookmark(storePath, payload = {}) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw Object.assign(new Error('书签参数必须为对象'), { statusCode: 400 });
  }
  const mdAbs = assertDocPath(payload.mdPath);
  const key = normPathKey(mdAbs);
  const entry = {
    mdPath: mdAbs,
    anchor: String(payload.anchor ?? '').replace(/[\r\n\0]+/g, '').trim().slice(0, 80),
    bodyIndex: normalizeInt(payload.bodyIndex, { min: 0, fallback: -1 }),
    blockType: cleanSingleLine(payload.blockType, 32),
    startLine: normalizeInt(payload.startLine, { min: 0, fallback: 0 }),
    snippet: cleanSingleLine(payload.snippet, 160),
    heading: cleanSingleLine(payload.heading, 120),
    note: cleanNote(payload.note, 240),
    updatedAt: new Date().toISOString(),
  };
  return withFileLock(storePath, () => {
    const all = loadBookmarks(storePath, { strict: true });
    all[key] = entry;
    saveBookmarksUnlocked(storePath, all, key);
    return { ok: true, bookmark: entry };
  });
}

export function clearBookmark(storePath, filePath) {
  const mdAbs = assertDocPath(filePath);
  const key = normPathKey(mdAbs);
  return withFileLock(storePath, () => {
    const all = loadBookmarks(storePath, { strict: true });
    const cleared = Object.prototype.hasOwnProperty.call(all, key);
    if (cleared) {
      delete all[key];
      saveBookmarksUnlocked(storePath, all);
    }
    return { ok: true, cleared, bookmark: null };
  });
}
