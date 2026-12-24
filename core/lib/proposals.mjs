import { randomBytes } from 'node:crypto';
import { copyFileSync, existsSync, lstatSync, mkdirSync, realpathSync, statSync, unlinkSync } from 'node:fs';
import { basename, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { computeBlockAnchor, makeBlockSnippet, normalizeBlockRaw } from './block-tags.mjs';
import { atomicWriteFileSync } from './env.mjs';
import { assertDocPath, isDocxPath, normPathKey, readFileRetrySync, resolveFigureAbs, withFileLock } from './figure-tags.mjs';

const MAX_PROPOSALS = 400;
const MAX_STAGED_IMAGE_BYTES = 25 * 1024 * 1024;
const ALLOWED_IMG_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.bmp']);
const IMG_MIME = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml; charset=utf-8', '.bmp': 'image/bmp',
};
const PROPOSAL_ID_RE = /^p_[a-z0-9]+_[a-f0-9]{6}$/;

function makeProposalId() {
  return `p_${Date.now().toString(36)}_${randomBytes(3).toString('hex')}`;
}

export function loadProposals(storePath, { strict = false } = {}) {
  try {
    if (!existsSync(storePath)) return {};
    const parsed = JSON.parse(readFileRetrySync(storePath, 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    if (strict) throw new Error('proposals.json 格式损坏');
    return {};
  } catch (err) {
    if (strict) throw Object.assign(new Error(`读取 ${basename(storePath)} 失败: ${err.message}`), { statusCode: 500 });
    return {};
  }
}

function saveProposalsUnlocked(storePath, stagedDir, allMap) {
  const entries = Object.entries(allMap);
  if (entries.length > MAX_PROPOSALS) {
    entries.sort((a, b) => String(b[1]?.updatedAt || '').localeCompare(String(a[1]?.updatedAt || '')));
    const dropped = entries.slice(MAX_PROPOSALS);
    for (const [id, item] of dropped) {
      if (item && item.status === 'pending_review') continue;
      delete allMap[id];
      if (item && item.stagedImageName && stagedDir) {
        try { unlinkSync(join(stagedDir, basename(item.stagedImageName))); } catch {}
      }
    }
  }
  atomicWriteFileSync(storePath, JSON.stringify(allMap, null, 2), 'utf8');
}

function stageCandidateImage(stagedDir, id, sourceImagePath) {
  const abs = resolve(String(sourceImagePath || '').trim());
  if (!existsSync(abs)) throw Object.assign(new Error(`找不到候选图片: ${abs}`), { statusCode: 404 });
  const real = realpathSync(abs);
  const st = statSync(real);
  if (!st.isFile()) throw Object.assign(new Error('候选图片路径不是文件'), { statusCode: 400 });
  if (st.size > MAX_STAGED_IMAGE_BYTES) throw Object.assign(new Error('候选图片体积超过 25MB 上限'), { statusCode: 413 });
  const ext = extname(real).toLowerCase();
  if (!ALLOWED_IMG_EXTS.has(ext)) throw Object.assign(new Error(`不支持的候选图片格式: ${ext}`), { statusCode: 400 });
  mkdirSync(stagedDir, { recursive: true });
  const stagedName = `${id}${ext}`;
  copyFileSync(real, join(stagedDir, stagedName));
  return stagedName;
}

export function submitProposal(storePath, stagedDir, payload = {}) {
  const mdAbs = assertDocPath(payload.mdPath);
  const targetKind = String(payload.targetKind || 'block').trim().toLowerCase();
  if (targetKind !== 'block' && targetKind !== 'figure') {
    throw Object.assign(new Error('targetKind 必须为 block 或 figure'), { statusCode: 400 });
  }
  const mdKey = normPathKey(mdAbs);
  let anchor = String(payload.anchor || '').trim();
  const baseText = String(payload.baseText ?? payload.rawText ?? '');
  const proposedText = typeof payload.proposedText === 'string' ? payload.proposedText : '';
  const bodyIndex = Number.isInteger(Number(payload.bodyIndex)) && payload.bodyIndex !== '' && payload.bodyIndex !== null && payload.bodyIndex !== undefined
    ? Number(payload.bodyIndex) : -1;
  let relSrc = '';
  let targetAbsPath = '';

  if (targetKind === 'block') {
    if (!anchor && baseText) anchor = computeBlockAnchor(baseText, Number.isInteger(payload.occurrence) ? payload.occurrence : 0);
    if (!anchor && bodyIndex < 0) throw Object.assign(new Error('段落提案缺少 anchor / baseText / bodyIndex'), { statusCode: 400 });
    if (!proposedText.trim()) throw Object.assign(new Error('段落提案缺少 proposedText'), { statusCode: 400 });
  } else {
    if (isDocxPath(mdAbs)) {
      throw Object.assign(new Error('Word 内嵌图暂不支持直接替换提案，请先导出或单独替换后在 Word 中更新'), { statusCode: 400 });
    }
    const rawRel = String(payload.relSrc || '').trim();
    if (!rawRel || isAbsolute(rawRel) || /^[A-Za-z]:/.test(rawRel)) {
      throw Object.assign(new Error('插图提案的 relSrc 必须为相对路径'), { statusCode: 400 });
    }
    const resolved = resolveFigureAbs(mdAbs, rawRel);
    relSrc = resolved.rel;
    targetAbsPath = resolved.absPath;
    const tgtExt = extname(targetAbsPath).toLowerCase();
    if (!ALLOWED_IMG_EXTS.has(tgtExt)) {
      throw Object.assign(new Error(`插图提案目标必须为图片文件（收到: ${tgtExt || '无扩展名'}）`), { statusCode: 400 });
    }
    if (!payload.proposedImagePath) throw Object.assign(new Error('插图提案缺少 proposedImagePath'), { statusCode: 400 });
  }

  const id = makeProposalId();
  const stagedImageName = targetKind === 'figure' ? stageCandidateImage(stagedDir, id, payload.proposedImagePath) : '';
  if (targetKind === 'figure' && extname(stagedImageName).toLowerCase() !== extname(targetAbsPath).toLowerCase()) {
    try { unlinkSync(join(stagedDir, basename(stagedImageName))); } catch {}
    throw Object.assign(new Error(`候选新图格式 (${extname(stagedImageName)}) 与原图 (${extname(targetAbsPath)}) 不一致`), { statusCode: 400 });
  }
  const now = new Date().toISOString();

  try {
    return withFileLock(storePath, () => {
      const all = loadProposals(storePath, { strict: true });
      let prevFeedback = [];
      let nextRound = 1;
      for (const item of Object.values(all)) {
        if (!item || normPathKey(item.mdPath) !== mdKey || item.targetKind !== targetKind) continue;
        const sameTarget = targetKind === 'block'
          ? ((anchor && item.anchor === anchor) || (bodyIndex >= 0 && item.bodyIndex === bodyIndex))
          : (normPathKey(item.targetAbsPath || '') === normPathKey(targetAbsPath));
        if (!sameTarget) continue;
        if (Array.isArray(item.feedbackHistory) && item.feedbackHistory.length >= prevFeedback.length) {
          prevFeedback = [...item.feedbackHistory];
        }
        if (Number(item.round) >= nextRound) nextRound = Number(item.round) + 1;
        if (item.status === 'pending_review') {
          item.status = 'superseded';
          item.updatedAt = now;
          if (item.stagedImageName && stagedDir) {
            try { unlinkSync(join(stagedDir, basename(item.stagedImageName))); } catch {}
            item.stagedImageName = '';
          }
        }
      }
      const rationale = String(payload.rationale || '').trim().slice(0, 800);
      const entry = {
        id,
        mdPath: mdAbs,
        targetKind,
        anchor: anchor || (bodyIndex >= 0 ? `docx_b${bodyIndex}` : ''),
        bodyIndex,
        relSrc,
        targetAbsPath,
        status: 'pending_review',
        ticketId: String(payload.ticketId || '').trim().slice(0, 32),
        workerLabel: String(payload.workerLabel || '子代理').trim().slice(0, 64),
        rationale,
        baseText,
        proposedText,
        stagedImageName,
        role: String(payload.role || '').trim(),
        feedbackHistory: prevFeedback.slice(-20),
        round: nextRound,
        createdAt: now,
        updatedAt: now,
      };
      all[id] = entry;
      saveProposalsUnlocked(storePath, stagedDir, all);
      const pendingCount = Object.values(all).filter((x) => x && normPathKey(x.mdPath) === mdKey && x.status === 'pending_review').length;
      return { proposal: entry, pendingCount, storePath };
    });
  } catch (err) {
    if (stagedImageName && stagedDir) {
      try { unlinkSync(join(stagedDir, basename(stagedImageName))); } catch {}
    }
    throw err;
  }
}

export function listProposals(storePath, { filePath = '', status = '' } = {}) {
  const all = loadProposals(storePath);
  const fKey = filePath ? normPathKey(filePath) : '';
  const stFilter = String(status || '').trim().toLowerCase();
  const items = [];
  for (const item of Object.values(all)) {
    if (!item || typeof item !== 'object') continue;
    if (fKey && (!item.mdPath || normPathKey(item.mdPath) !== fKey)) continue;
    if (stFilter && item.status !== stFilter) continue;
    items.push(item);
  }
  items.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
  const pendingCount = items.filter((x) => x.status === 'pending_review').length;
  return { items, pendingCount, storePath };
}

export function getProposalById(storePath, id) {
  const cleanId = String(id || '').trim();
  if (!PROPOSAL_ID_RE.test(cleanId)) throw Object.assign(new Error('非法提案 ID'), { statusCode: 400 });
  const all = loadProposals(storePath);
  const item = all[cleanId];
  if (!item) throw Object.assign(new Error(`未找到提案: ${cleanId}`), { statusCode: 404 });
  return item;
}

export function markProposalStatus(storePath, stagedDir, id, nextStatus, extra = {}) {
  const cleanId = String(id || '').trim();
  if (!PROPOSAL_ID_RE.test(cleanId)) throw Object.assign(new Error('非法提案 ID'), { statusCode: 400 });
  return withFileLock(storePath, () => {
    const all = loadProposals(storePath, { strict: true });
    const item = all[cleanId];
    if (!item) throw Object.assign(new Error(`未找到提案: ${cleanId}`), { statusCode: 404 });
    if (nextStatus === 'dismissed' && item.status !== 'pending_review') {
      throw Object.assign(new Error(`仅待验收提案可忽略（当前状态: ${item.status}）`), { statusCode: 400 });
    }
    item.status = nextStatus;
    item.updatedAt = new Date().toISOString();
    Object.assign(item, extra);
    saveProposalsUnlocked(storePath, stagedDir, all);
    return { proposal: item };
  });
}

export function rejectProposal(storePath, stagedDir, id, feedback = '') {
  const cleanId = String(id || '').trim();
  if (!PROPOSAL_ID_RE.test(cleanId)) throw Object.assign(new Error('非法提案 ID'), { statusCode: 400 });
  const fb = String(feedback || '').trim().slice(0, 800);
  return withFileLock(storePath, () => {
    const all = loadProposals(storePath, { strict: true });
    const item = all[cleanId];
    if (!item) throw Object.assign(new Error(`未找到提案: ${cleanId}`), { statusCode: 404 });
    if (item.status !== 'pending_review') {
      throw Object.assign(new Error(`仅待验收提案可打回（当前状态: ${item.status}）`), { statusCode: 400 });
    }
    item.status = 'rejected';
    item.updatedAt = new Date().toISOString();
    if (!Array.isArray(item.feedbackHistory)) item.feedbackHistory = [];
    if (fb) item.feedbackHistory.push({ role: 'user', text: fb, round: item.round || 1, ts: item.updatedAt });
    saveProposalsUnlocked(storePath, stagedDir, all);
    return { proposal: item };
  });
}

export function appendProposalFeedback(storePath, stagedDir, id, role, text) {
  const cleanId = String(id || '').trim();
  if (!PROPOSAL_ID_RE.test(cleanId)) throw Object.assign(new Error('非法提案 ID'), { statusCode: 400 });
  const msg = String(text || '').trim().slice(0, 800);
  if (!msg) throw Object.assign(new Error('反馈内容不能为空'), { statusCode: 400 });
  return withFileLock(storePath, () => {
    const all = loadProposals(storePath, { strict: true });
    const item = all[cleanId];
    if (!item) throw Object.assign(new Error(`未找到提案: ${cleanId}`), { statusCode: 404 });
    if (!Array.isArray(item.feedbackHistory)) item.feedbackHistory = [];
    item.feedbackHistory.push({
      role: role === 'user' ? 'user' : 'agent',
      text: msg,
      round: item.round || 1,
      ts: new Date().toISOString(),
    });
    item.feedbackHistory = item.feedbackHistory.slice(-20);
    item.updatedAt = new Date().toISOString();
    saveProposalsUnlocked(storePath, stagedDir, all);
    return { proposal: item };
  });
}

export function readStagedImage(storePath, stagedDir, id) {
  const item = getProposalById(storePath, id);
  if (!item.stagedImageName) throw Object.assign(new Error('该提案无暂存候选图片'), { statusCode: 404 });
  const safeName = basename(item.stagedImageName);
  const full = resolve(stagedDir, safeName);
  if (!existsSync(full)) throw Object.assign(new Error('暂存候选图片已不存在'), { statusCode: 404 });
  const rootReal = realpathSync(stagedDir);
  const fullReal = realpathSync(full);
  const rel = relative(rootReal, fullReal);
  if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw Object.assign(new Error('非法暂存图片路径'), { statusCode: 403 });
  }
  const st = lstatSync(fullReal);
  if (!st.isFile() || st.size > MAX_STAGED_IMAGE_BYTES) throw Object.assign(new Error('暂存候选图片异常或超限'), { statusCode: 400 });
  const ext = extname(safeName).toLowerCase();
  if (!ALLOWED_IMG_EXTS.has(ext)) throw Object.assign(new Error('非法图片类型'), { statusCode: 400 });
  return { path: fullReal, ext, mime: IMG_MIME[ext] || 'application/octet-stream', buffer: readFileRetrySync(fullReal, null) };
}

const IMG_LINE_RE = /^!\[[^\]]*\]\((<[^>]+>|(?:[^()]|\([^)]*\))+?)(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)\s*$/;
const TABLE_SEP_RE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/;
const LIST_LINE_RE = /^\s*(?:[-*+]\s+|\d+\.\s+)/;

function isMdBoundary(lines, i) {
  const t = (lines[i] || '').trim();
  if (!t) return true;
  if (/^#{1,6}\s+/.test(t) || /^```/.test(t) || t.startsWith('$$') || IMG_LINE_RE.test(t)) return true;
  if (/^(?:---|\*\*\*|___)\s*$/.test(t) || t.startsWith('>') || LIST_LINE_RE.test(lines[i])) return true;
  if (t.includes('|') && TABLE_SEP_RE.test(lines[i + 1] || '')) return true;
  return false;
}

function parseMdBlocksLite(text) {
  const lines = String(text || '').split(/\r?\n/);
  const blocks = [];
  let i = 0;
  while (i < lines.length) {
    const t = lines[i].trim();
    if (!t) { i++; continue; }
    const start = i;
    if (/^```/.test(t)) {
      if (t.length >= 6 && t.slice(3).includes('```')) i++;
      else { i++; while (i < lines.length && !/^```/.test(lines[i].trim())) i++; if (i < lines.length) i++; }
    } else if (t.startsWith('$$')) {
      if (t.length >= 4 && t.endsWith('$$')) i++;
      else { i++; while (i < lines.length && !lines[i].trim().endsWith('$$')) i++; if (i < lines.length) i++; }
    } else if (/^#{1,6}\s+/.test(t) || /^(?:---|\*\*\*|___)\s*$/.test(t) || IMG_LINE_RE.test(t)) {
      i++;
    } else if (t.includes('|') && TABLE_SEP_RE.test(lines[i + 1] || '')) {
      i += 2;
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) i++;
    } else if (t.startsWith('>')) {
      i++;
      while (i < lines.length && lines[i].trim().startsWith('>')) i++;
    } else if (LIST_LINE_RE.test(lines[i])) {
      i++;
      while (i < lines.length && lines[i].trim() && (LIST_LINE_RE.test(lines[i]) || /^\s{2,}\S/.test(lines[i]))) i++;
    } else {
      i++;
      while (i < lines.length && !isMdBoundary(lines, i)) i++;
    }
    blocks.push({ startLine: start, endLine: i - 1, raw: lines.slice(start, i).join('\n') });
  }
  const counts = new Map();
  for (const b of blocks) {
    const base = computeBlockAnchor(b.raw, 0);
    const occ = counts.get(base) || 0;
    counts.set(base, occ + 1);
    b.anchor = occ > 0 ? `${base}#${occ}` : base;
  }
  return { blocks, lines };
}

export function locateAndSpliceTextBlock(fullText, { anchor = '', baseText = '', proposedText = '' }) {
  const src = String(fullText ?? '');
  const eol = src.includes('\r\n') ? '\r\n' : '\n';
  const nextRaw = String(proposedText ?? '').replace(/\r\n/g, '\n');
  const { blocks, lines } = parseMdBlocksLite(src);

  const computePostAnchor = (nextText, targetStartLine) => {
    const post = parseMdBlocksLite(nextText).blocks;
    const exact = post.find((b) => b.startLine === targetStartLine);
    return exact ? exact.anchor : computeBlockAnchor(nextRaw, 0);
  };

  const hit = anchor ? blocks.find((b) => b.anchor === anchor) : null;
  if (hit) {
    if (baseText && normalizeBlockRaw(hit.raw) !== normalizeBlockRaw(baseText)) {
      return { ok: false, error: '原段落内容与提案基准文本不一致，已中止采纳以防误覆盖' };
    }
    const rep = nextRaw.split('\n');
    const outLines = [...lines];
    outLines.splice(hit.startLine, hit.endLine - hit.startLine + 1, ...rep);
    const nextText = outLines.join(eol);
    return {
      ok: true, nextText, newAnchor: computePostAnchor(nextText, hit.startLine), newSnippet: makeBlockSnippet(nextRaw),
      startLine: hit.startLine + 1, endLine: hit.startLine + rep.length,
    };
  }

  const baseNorm = normalizeBlockRaw(baseText);
  if (baseNorm.length >= 4 && !anchor.includes('#')) {
    const blkHits = blocks.filter((b) => normalizeBlockRaw(b.raw) === baseNorm);
    if (blkHits.length === 1) {
      const b = blkHits[0];
      const rep = nextRaw.split('\n');
      const outLines = [...lines];
      outLines.splice(b.startLine, b.endLine - b.startLine + 1, ...rep);
      const nextText = outLines.join(eol);
      return {
        ok: true, nextText, newAnchor: computePostAnchor(nextText, b.startLine), newSnippet: makeBlockSnippet(nextRaw),
        startLine: b.startLine + 1, endLine: b.startLine + rep.length,
      };
    }
    const needleLines = String(baseText || '').replace(/\r\n/g, '\n').split('\n');
    while (needleLines.length && !needleLines[0].trim()) needleLines.shift();
    while (needleLines.length && !needleLines[needleLines.length - 1].trim()) needleLines.pop();
    if (needleLines.length > 0) {
      const matches = [];
      for (let i = 0; i <= lines.length - needleLines.length; i++) {
        let same = true;
        for (let j = 0; j < needleLines.length; j++) {
          if (lines[i + j].trim() !== needleLines[j].trim()) { same = false; break; }
        }
        if (same) matches.push(i);
      }
      if (matches.length === 1) {
        const idx = matches[0];
        const rep = nextRaw.split('\n');
        const outLines = [...lines];
        outLines.splice(idx, needleLines.length, ...rep);
        const nextText = outLines.join(eol);
        return {
          ok: true, nextText, newAnchor: computePostAnchor(nextText, idx), newSnippet: makeBlockSnippet(nextRaw),
          startLine: idx + 1, endLine: idx + rep.length,
        };
      }
    }
  }
  return { ok: false, conflict: true, error: '原段落已被手动改动或无法唯一定位，已中止自动落盘以防误覆盖' };
}
