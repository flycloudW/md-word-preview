import { existsSync } from 'node:fs';
import { basename } from 'node:path';
import { atomicWriteFileSync } from './env.mjs';
import { assertTextPath, normPathKey, readFileRetrySync, VALID_TAG_STATUSES, withFileLock } from './figure-tags.mjs';

export function normalizeBlockRaw(raw) {
  return String(raw || '').replace(/\r\n/g, '\n').trim().replace(/[ \t]+/g, ' ');
}

export function computeBlockAnchor(raw, occurrence = 0) {
  const norm = normalizeBlockRaw(raw);
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < norm.length; i++) {
    const c = norm.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ ((c + i) & 0xffff), 0x85ebca6b) >>> 0;
  }
  const hex = h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
  const occ = Number.isInteger(occurrence) && occurrence > 0 ? occurrence : 0;
  return occ > 0 ? `${hex}#${occ}` : hex;
}

export function makeBlockSnippet(raw, maxLen = 96) {
  const oneLine = normalizeBlockRaw(raw).replace(/\n+/g, ' ');
  return oneLine.length > maxLen ? `${oneLine.slice(0, maxLen)}…` : oneLine;
}

export function loadBlockTags(storePath, { strict = false } = {}) {
  try {
    if (!existsSync(storePath)) return {};
    const parsed = JSON.parse(readFileRetrySync(storePath, 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    if (strict) throw new Error('block-tags.json 格式损坏');
    return {};
  } catch (err) {
    if (strict) throw Object.assign(new Error(`读取 ${basename(storePath)} 失败，已中止写入以防覆盖: ${err.message}`), { statusCode: 500 });
    return {};
  }
}

export function saveBlockTags(storePath, tags) {
  atomicWriteFileSync(storePath, JSON.stringify(tags, null, 2), 'utf8');
}

export function buildAnchorMapForFile(mdPath, allTags) {
  const byAnchor = {};
  if (!mdPath) return byAnchor;
  const mdKey = normPathKey(mdPath);
  for (const [key, item] of Object.entries(allTags || {})) {
    if (!item || !item.anchor || !item.mdPath) continue;
    if (normPathKey(item.mdPath) !== mdKey) continue;
    byAnchor[String(item.anchor)] = { ...item, key };
  }
  return byAnchor;
}

export function upsertBlockTag(storePath, {
  mdPath, anchor, prevAnchor, rawText, occurrence = 0,
  status, note, blockType, startLine, endLine, snippet,
}) {
  const rawStatus = status === undefined ? 'todo' : status;
  const cleanStatus = typeof rawStatus === 'string' ? rawStatus.trim().toLowerCase() : '';
  if (!VALID_TAG_STATUSES.has(cleanStatus)) {
    throw Object.assign(new Error(`非法段落标签状态: ${status}（允许 todo / doing / done / none）`), { statusCode: 400 });
  }
  const baseAbs = assertTextPath(mdPath);
  const cleanPrevAnchor = String(prevAnchor || '').trim();
  let cleanAnchor = String(anchor || '').trim();
  if (!cleanAnchor && rawText) cleanAnchor = computeBlockAnchor(rawText, occurrence);
  if (!cleanAnchor) {
    throw Object.assign(new Error('缺少段落锚点 anchor（或 rawText）'), { statusCode: 400 });
  }
  const mdKey = normPathKey(baseAbs);
  const key = `${mdKey}::${cleanAnchor}`;
  const prevKey = cleanPrevAnchor && cleanPrevAnchor !== cleanAnchor ? `${mdKey}::${cleanPrevAnchor}` : '';
  return withFileLock(storePath, () => {
    const allTags = loadBlockTags(storePath, { strict: true });
    if (cleanStatus === 'none') {
      delete allTags[key];
      if (prevKey) delete allTags[prevKey];
    } else {
      const existingCur = allTags[key] && typeof allTags[key] === 'object' ? allTags[key] : null;
      const existingPrev = prevKey && allTags[prevKey] && typeof allTags[prevKey] === 'object' ? allTags[prevKey] : null;
      const prev = existingCur || existingPrev || {};
      if (prevKey) delete allTags[prevKey];
      const nextSnippet = (snippet !== undefined && snippet !== null)
        ? String(snippet).trim()
        : (String(prev.snippet || '') || (rawText ? makeBlockSnippet(rawText) : ''));
      allTags[key] = {
        status: cleanStatus,
        note: (note !== undefined && note !== null) ? String(note).trim() : String(prev.note || ''),
        mdPath: baseAbs,
        anchor: cleanAnchor,
        blockType: (blockType !== undefined && blockType !== null) ? String(blockType).trim() : String(prev.blockType || 'paragraph'),
        startLine: (Number.isInteger(startLine) && startLine > 0) ? startLine : (Number.isInteger(prev.startLine) && prev.startLine > 0 ? prev.startLine : 0),
        endLine: (Number.isInteger(endLine) && endLine > 0) ? endLine : (Number.isInteger(prev.endLine) && prev.endLine > 0 ? prev.endLine : 0),
        snippet: nextSnippet,
        updatedAt: new Date().toISOString(),
      };
    }
    saveBlockTags(storePath, allTags);
    const byAnchor = buildAnchorMapForFile(baseAbs, allTags);
    return { key, tag: allTags[key] || null, byAnchor, allTags, storePath };
  });
}

export function listBlockTags(storePath, { filePath = '', status = '' } = {}) {
  const allTags = loadBlockTags(storePath);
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
  const byAnchor = filePath ? buildAnchorMapForFile(filePath, allTags) : {};
  return { items, byAnchor, allTags, storePath };
}
