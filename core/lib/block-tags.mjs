import { existsSync, readFileSync } from 'node:fs';
import { atomicWriteFileSync } from './env.mjs';
import { assertTextPath, normPathKey, VALID_TAG_STATUSES, withFileLock } from './figure-tags.mjs';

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

export function loadBlockTags(storePath) {
  try {
    if (!existsSync(storePath)) return {};
    const parsed = JSON.parse(readFileSync(storePath, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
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
  mdPath, anchor, rawText, occurrence = 0,
  status = 'todo', note, blockType, startLine, endLine, snippet,
}) {
  const cleanStatus = String(status || 'none').trim().toLowerCase();
  if (!VALID_TAG_STATUSES.has(cleanStatus)) {
    throw Object.assign(new Error(`非法段落标签状态: ${status}（允许 todo / doing / done / none）`), { statusCode: 400 });
  }
  const baseAbs = assertTextPath(mdPath);
  let cleanAnchor = String(anchor || '').trim();
  if (!cleanAnchor && rawText) cleanAnchor = computeBlockAnchor(rawText, occurrence);
  if (!cleanAnchor) {
    throw Object.assign(new Error('缺少段落锚点 anchor（或 rawText）'), { statusCode: 400 });
  }
  const key = `${normPathKey(baseAbs)}::${cleanAnchor}`;
  return withFileLock(storePath, () => {
    const allTags = loadBlockTags(storePath);
    if (cleanStatus === 'none') {
      delete allTags[key];
    } else {
      const prev = allTags[key] && typeof allTags[key] === 'object' ? allTags[key] : {};
      const nextSnippet = snippet !== undefined
        ? String(snippet).trim()
        : (rawText ? makeBlockSnippet(rawText) : String(prev.snippet || ''));
      allTags[key] = {
        status: cleanStatus,
        note: note !== undefined ? String(note).trim() : String(prev.note || ''),
        mdPath: baseAbs,
        anchor: cleanAnchor,
        blockType: blockType !== undefined ? String(blockType).trim() : String(prev.blockType || 'paragraph'),
        startLine: Number.isInteger(startLine) ? startLine : (Number.isInteger(prev.startLine) ? prev.startLine : 0),
        endLine: Number.isInteger(endLine) ? endLine : (Number.isInteger(prev.endLine) ? prev.endLine : 0),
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
