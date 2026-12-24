import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, unlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { atomicWriteFileSync } from './env.mjs';
import { isDocxPath, normPathKey, readFileRetrySync, withFileLock } from './figure-tags.mjs';

const MAX_ENTRIES_PER_FILE = 60;
const USER_COALESCE_MS = 3 * 60 * 1000;
const SHA1_RE = /^[a-f0-9]{40}$/;

export const SOURCE_LABELS = {
  baseline: '打开基线',
  user_save: '你的手改',
  user_before_ai: '你的版本（AI 修改前）',
  pre_ai: 'AI 修改前快照',
  ai_edit: 'AI / 外部修改',
  manual: '手动快照',
  format_backup: '套用格式前自动备份',
  restore_backup: '恢复前自动备份',
  restore: '已恢复历史版本',
};

function sha1(text) {
  return createHash('sha1').update(String(text ?? ''), 'utf8').digest('hex');
}

function sha1Buf(buf) {
  return createHash('sha1').update(buf).digest('hex');
}

export function fileHistoryKey(absPath) {
  return sha1(normPathKey(absPath)).slice(0, 16);
}

function splitLines(text) {
  const s = String(text ?? '').replace(/\r\n/g, '\n');
  return s === '' ? [] : s.split('\n');
}

function getFilePaths(historyRoot, absPath) {
  const key = fileHistoryKey(absPath);
  const dir = join(resolve(String(historyRoot)), key);
  return { key, dir, blobsDir: join(dir, 'blobs'), indexPath: join(dir, 'index.json') };
}

function getFileDirs(historyRoot, absPath) {
  const paths = getFilePaths(historyRoot, absPath);
  mkdirSync(paths.blobsDir, { recursive: true });
  return paths;
}

function loadIndexUnlocked(indexPath, absPath) {
  if (!existsSync(indexPath)) return { path: resolve(absPath), updatedAt: '', entries: [] };
  try {
    const data = JSON.parse(readFileRetrySync(indexPath, 'utf8'));
    if (data && Array.isArray(data.entries)) return data;
  } catch {}
  return { path: resolve(absPath), updatedAt: '', entries: [] };
}

function saveIndexUnlocked(indexPath, blobsDir, absPath, index) {
  index.path = resolve(absPath);
  index.updatedAt = new Date().toISOString();
  const dropped = [];
  while (index.entries.length > MAX_ENTRIES_PER_FILE) {
    const unpinnedIdx = index.entries.findIndex((e) => e && !e.pinned);
    const dropIdx = unpinnedIdx >= 0 ? unpinnedIdx : 0;
    const [removed] = index.entries.splice(dropIdx, 1);
    if (removed) dropped.push(removed);
  }
  if (dropped.length) {
    const keepHashes = new Set(index.entries.map((e) => e && e.hash).filter(Boolean));
    for (const d of dropped) {
      if (d.hash && SHA1_RE.test(d.hash) && !keepHashes.has(d.hash)) {
        for (const ext of ['.blob', '.md', '.docx']) {
          try { unlinkSync(join(blobsDir, `${d.hash}${ext}`)); } catch {}
        }
      }
    }
  }
  atomicWriteFileSync(indexPath, JSON.stringify(index, null, 2), 'utf8');
}

function writeBlob(blobsDir, content, hash, rawBuffer = null) {
  if (!SHA1_RE.test(hash)) return;
  if (rawBuffer && Buffer.isBuffer(rawBuffer)) {
    const actual = sha1Buf(rawBuffer);
    if (actual !== hash) {
      throw new Error(`二进制快照哈希校验不匹配，已中止写入以防污染历史库 (${actual.slice(0, 8)} != ${hash.slice(0, 8)})`);
    }
    const binPath = join(blobsDir, `${hash}.docx`);
    if (!existsSync(binPath)) atomicWriteFileSync(binPath, rawBuffer, null);
  }
  const blobPath = join(blobsDir, `${hash}.blob`);
  if (!existsSync(blobPath)) atomicWriteFileSync(blobPath, String(content ?? ''), 'utf8');
}

function readBinaryBlobFromDir(blobsDir, hash) {
  if (!SHA1_RE.test(String(hash || ''))) return null;
  const p = join(blobsDir, `${hash}.docx`);
  if (!existsSync(p)) return null;
  try { return readFileRetrySync(p, null); } catch { return null; }
}

function readBlobFromDir(blobsDir, hash) {
  if (!SHA1_RE.test(String(hash || ''))) return null;
  for (const ext of ['.blob', '.md']) {
    const p = join(blobsDir, `${hash}${ext}`);
    if (existsSync(p)) {
      try { return readFileRetrySync(p, 'utf8'); } catch { return null; }
    }
  }
  return null;
}

function buildHunks(ops, contextLines) {
  let added = 0;
  let removed = 0;
  const changedIdx = [];
  for (let i = 0; i < ops.length; i++) {
    if (ops[i].type === 'add') { added++; changedIdx.push(i); }
    else if (ops[i].type === 'del') { removed++; changedIdx.push(i); }
  }
  if (!changedIdx.length) return { added: 0, removed: 0, hunks: [] };
  const ranges = [];
  for (const idx of changedIdx) {
    const s = Math.max(0, idx - contextLines);
    const e = Math.min(ops.length - 1, idx + contextLines);
    if (ranges.length && s <= ranges[ranges.length - 1][1] + 1) {
      ranges[ranges.length - 1][1] = Math.max(ranges[ranges.length - 1][1], e);
    } else {
      ranges.push([s, e]);
    }
  }
  const hunks = ranges.map(([s, e]) => {
    const lines = ops.slice(s, e + 1);
    const firstOld = lines.find((l) => l.oldLine !== null)?.oldLine ?? 1;
    const firstNew = lines.find((l) => l.newLine !== null)?.newLine ?? 1;
    return { oldStart: firstOld, newStart: firstNew, lines };
  });
  return { added, removed, hunks };
}

export function computeLineDiff(oldText, newText, contextLines = 2) {
  const a = splitLines(oldText);
  const b = splitLines(newText);
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
  const ma = a.slice(pre, a.length - suf);
  const mb = b.slice(pre, b.length - suf);
  const ops = [];
  for (let i = 0; i < pre; i++) ops.push({ type: 'eq', oldLine: i + 1, newLine: i + 1, text: a[i] });

  if (ma.length * mb.length <= 250000) {
    const m = ma.length;
    const n = mb.length;
    const dp = new Int32Array((m + 1) * (n + 1));
    const stride = n + 1;
    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        dp[i * stride + j] = ma[i] === mb[j]
          ? dp[(i + 1) * stride + (j + 1)] + 1
          : Math.max(dp[(i + 1) * stride + j], dp[i * stride + (j + 1)]);
      }
    }
    let i = 0; let j = 0;
    while (i < m && j < n) {
      if (ma[i] === mb[j]) {
        ops.push({ type: 'eq', oldLine: pre + i + 1, newLine: pre + j + 1, text: ma[i] });
        i++; j++;
      } else if (dp[(i + 1) * stride + j] >= dp[i * stride + (j + 1)]) {
        ops.push({ type: 'del', oldLine: pre + i + 1, newLine: null, text: ma[i] });
        i++;
      } else {
        ops.push({ type: 'add', oldLine: null, newLine: pre + j + 1, text: mb[j] });
        j++;
      }
    }
    while (i < m) { ops.push({ type: 'del', oldLine: pre + i + 1, newLine: null, text: ma[i] }); i++; }
    while (j < n) { ops.push({ type: 'add', oldLine: null, newLine: pre + j + 1, text: mb[j] }); j++; }
  } else {
    for (let i = 0; i < ma.length; i++) ops.push({ type: 'del', oldLine: pre + i + 1, newLine: null, text: ma[i] });
    for (let j = 0; j < mb.length; j++) ops.push({ type: 'add', oldLine: null, newLine: pre + j + 1, text: mb[j] });
  }
  for (let k = 0; k < suf; k++) {
    ops.push({ type: 'eq', oldLine: a.length - suf + k + 1, newLine: b.length - suf + k + 1, text: a[a.length - suf + k] });
  }
  return buildHunks(ops, contextLines);
}

function makeId() {
  return `s_${Date.now().toString(36)}_${randomBytes(3).toString('hex')}`;
}

function diffCounts(prevText, nextText) {
  if (prevText === null || prevText === undefined) return { added: 0, removed: 0 };
  const d = computeLineDiff(prevText, nextText, 0);
  return { added: d.added, removed: d.removed };
}

function appendEntry(blobsDir, index, { content, hash, source, label, note = '', pinned = false, prevContent = null, rawBuffer = null }) {
  writeBlob(blobsDir, content, hash, rawBuffer);
  const { added, removed } = diffCounts(prevContent, content);
  const now = new Date().toISOString();
  const entry = {
    id: makeId(),
    hash,
    source,
    label: label || SOURCE_LABELS[source] || source,
    note: String(note || '').trim().slice(0, 300),
    pinned: Boolean(pinned),
    isBinary: Boolean(rawBuffer),
    createdAt: now,
    updatedAt: now,
    size: rawBuffer ? rawBuffer.length : Buffer.byteLength(String(content ?? ''), 'utf8'),
    lines: splitLines(content).length,
    added,
    removed,
  };
  index.entries.push(entry);
  return entry;
}

function getLatestEntry(index) {
  return index.entries.length ? index.entries[index.entries.length - 1] : null;
}

export function createHistoryStore(historyRoot) {
  const rootDir = resolve(String(historyRoot));
  const lastObserved = new Map();

  function onFileObserved(absPath, content, hash, { inFlightSaves = 0, rawBuffer = null } = {}) {
    const abs = resolve(String(absPath || ''));
    const key = fileHistoryKey(abs);
    const prev = lastObserved.get(key);
    if (!prev) {
      const { blobsDir, indexPath } = getFileDirs(rootDir, abs);
      const count = withFileLock(indexPath, () => {
        const index = loadIndexUnlocked(indexPath, abs);
        const latest = getLatestEntry(index);
        if (!latest) {
          appendEntry(blobsDir, index, { content, hash, source: 'baseline', pinned: true, rawBuffer });
          saveIndexUnlocked(indexPath, blobsDir, abs, index);
        } else if (latest.hash !== hash) {
          const latestContent = readBlobFromDir(blobsDir, latest.hash);
          appendEntry(blobsDir, index, {
            content, hash, source: 'ai_edit', label: SOURCE_LABELS.ai_edit, pinned: true, prevContent: latestContent, rawBuffer,
          });
          saveIndexUnlocked(indexPath, blobsDir, abs, index);
        }
        return index.entries.length;
      });
      lastObserved.set(key, { path: abs, content, hash, source: 'baseline', observedAt: Date.now() });
      return { captured: false, count };
    }
    if (prev.hash === hash || inFlightSaves > 0) return { captured: false };

    const { blobsDir, indexPath } = getFileDirs(rootDir, abs);
    const result = withFileLock(indexPath, () => {
      const index = loadIndexUnlocked(indexPath, abs);
      const latest = getLatestEntry(index);
      if (!latest || latest.hash !== prev.hash) {
        const baseContent = latest ? readBlobFromDir(blobsDir, latest.hash) : null;
        const prevBin = isDocxPath(abs) ? readBinaryBlobFromDir(blobsDir, prev.hash) : null;
        appendEntry(blobsDir, index, {
          content: prev.content, hash: prev.hash, source: 'user_before_ai', pinned: true, prevContent: baseContent, rawBuffer: prevBin,
        });
      } else if (latest.source === 'user_save') {
        latest.source = 'user_before_ai';
        latest.label = SOURCE_LABELS.user_before_ai;
        latest.pinned = true;
      }
      const aiEntry = appendEntry(blobsDir, index, {
        content, hash, source: 'ai_edit', pinned: true, prevContent: prev.content, rawBuffer,
      });
      saveIndexUnlocked(indexPath, blobsDir, abs, index);
      return { captured: true, entry: aiEntry, count: index.entries.length };
    });
    lastObserved.set(key, { path: abs, content, hash, source: 'ai_edit', observedAt: Date.now() });
    return result;
  }

  function onUserSave(absPath, prevDiskContent, nextContent, nextHash, { prevBuffer = null, nextBuffer = null, source = 'user_save' } = {}) {
    const abs = resolve(String(absPath || ''));
    const key = fileHistoryKey(abs);
    const { blobsDir, indexPath } = getFileDirs(rootDir, abs);
    const isAi = source === 'ai_edit';
    const result = withFileLock(indexPath, () => {
      const index = loadIndexUnlocked(indexPath, abs);
      const latest = getLatestEntry(index);
      if (prevDiskContent !== null && prevDiskContent !== undefined) {
        const prevHash = prevBuffer ? sha1Buf(prevBuffer) : sha1(prevDiskContent);
        if (!latest) {
          appendEntry(blobsDir, index, { content: prevDiskContent, hash: prevHash, source: 'baseline', pinned: true, rawBuffer: prevBuffer });
        } else if (latest.hash !== prevHash) {
          const baseContent = readBlobFromDir(blobsDir, latest.hash);
          appendEntry(blobsDir, index, {
            content: prevDiskContent, hash: prevHash, source: 'ai_edit', label: SOURCE_LABELS.ai_edit, pinned: true, prevContent: baseContent, rawBuffer: prevBuffer,
          });
        }
      }
      const curLatest = getLatestEntry(index);
      if (curLatest && curLatest.hash === nextHash) {
        saveIndexUnlocked(indexPath, blobsDir, abs, index);
        return { entry: curLatest, coalesced: true, count: index.entries.length };
      }
      if (!isAi && curLatest && curLatest.source === 'user_save' && !curLatest.pinned) {
        const ageMs = Date.now() - Date.parse(curLatest.updatedAt || curLatest.createdAt || 0);
        if (Number.isFinite(ageMs) && ageMs >= 0 && ageMs <= USER_COALESCE_MS) {
          const oldHash = curLatest.hash;
          writeBlob(blobsDir, nextContent, nextHash, nextBuffer);
          const beforePrev = index.entries.length >= 2 ? readBlobFromDir(blobsDir, index.entries[index.entries.length - 2].hash) : null;
          const { added, removed } = diffCounts(beforePrev, nextContent);
          curLatest.hash = nextHash;
          curLatest.isBinary = Boolean(nextBuffer);
          curLatest.updatedAt = new Date().toISOString();
          curLatest.size = nextBuffer ? nextBuffer.length : Buffer.byteLength(String(nextContent ?? ''), 'utf8');
          curLatest.lines = splitLines(nextContent).length;
          curLatest.added = added;
          curLatest.removed = removed;
          saveIndexUnlocked(indexPath, blobsDir, abs, index);
          if (oldHash && oldHash !== nextHash && SHA1_RE.test(oldHash) && !index.entries.some((e) => e && e.hash === oldHash)) {
            for (const ext of ['.blob', '.md', '.docx']) {
              try { unlinkSync(join(blobsDir, `${oldHash}${ext}`)); } catch {}
            }
          }
          return { entry: curLatest, coalesced: true, count: index.entries.length };
        }
      }
      const baseContent = curLatest ? readBlobFromDir(blobsDir, curLatest.hash) : prevDiskContent;
      const entry = appendEntry(blobsDir, index, {
        content: nextContent, hash: nextHash, source: isAi ? 'ai_edit' : 'user_save', pinned: isAi, prevContent: baseContent, rawBuffer: nextBuffer,
      });
      saveIndexUnlocked(indexPath, blobsDir, abs, index);
      return { entry, coalesced: false, count: index.entries.length };
    });
    lastObserved.set(key, { path: abs, content: nextContent, hash: nextHash, source: isAi ? 'ai_edit' : 'user_save', observedAt: Date.now() });
    return result;
  }

  const ALLOWED_SNAP_SOURCES = new Set(['manual', 'pre_ai', 'user_before_ai', 'ai_edit', 'baseline', 'format_backup']);

  function createSnapshot(absPath, { source = 'manual', label = '', note = '', rawBuffer = null, textMirror = null } = {}) {
    const abs = resolve(String(absPath || ''));
    if (!existsSync(abs)) throw Object.assign(new Error(`文件不存在: ${abs}`), { statusCode: 404 });
    const cleanSrc = ALLOWED_SNAP_SOURCES.has(String(source || '').trim()) ? String(source).trim() : 'manual';
    const binary = isDocxPath(abs);
    const buf = binary ? (rawBuffer || readFileRetrySync(abs, null)) : null;
    const content = binary ? String(textMirror ?? '[Word .docx 二进制快照]') : readFileRetrySync(abs, 'utf8');
    const hash = binary ? sha1Buf(buf) : sha1(content);
    const { blobsDir, indexPath } = getFileDirs(rootDir, abs);
    const out = withFileLock(indexPath, () => {
      const index = loadIndexUnlocked(indexPath, abs);
      const latest = getLatestEntry(index);
      const prevContent = latest ? readBlobFromDir(blobsDir, latest.hash) : null;
      if (latest && latest.hash === hash && latest.source === cleanSrc && !String(note || '').trim()) {
        latest.pinned = true;
        saveIndexUnlocked(indexPath, blobsDir, abs, index);
        return { entry: latest, deduplicated: true, count: index.entries.length };
      }
      const entry = appendEntry(blobsDir, index, { content, hash, source: cleanSrc, label, note, pinned: true, prevContent, rawBuffer: buf });
      saveIndexUnlocked(indexPath, blobsDir, abs, index);
      return { entry, deduplicated: false, count: index.entries.length };
    });
    lastObserved.set(fileHistoryKey(abs), { path: abs, content, hash, source: cleanSrc, observedAt: Date.now() });
    return out;
  }

  function listHistory(absPath) {
    const abs = resolve(String(absPath || ''));
    const { indexPath } = getFilePaths(rootDir, abs);
    const index = loadIndexUnlocked(indexPath, abs);
    const currentHash = existsSync(abs)
      ? (isDocxPath(abs) ? sha1Buf(readFileRetrySync(abs, null)) : sha1(readFileRetrySync(abs, 'utf8')))
      : '';
    const entries = [...index.entries].reverse();
    return { path: abs, currentHash, count: entries.length, entries };
  }

  function getSnapshotDiff(absPath, snapId, compare = 'prev', { currentText = null } = {}) {
    const abs = resolve(String(absPath || ''));
    const { blobsDir, indexPath } = getFilePaths(rootDir, abs);
    const index = loadIndexUnlocked(indexPath, abs);
    const idx = index.entries.findIndex((e) => e.id === snapId);
    if (idx < 0) throw Object.assign(new Error('未找到对应的历史快照'), { statusCode: 404 });
    const entry = index.entries[idx];
    const snapText = readBlobFromDir(blobsDir, entry.hash);
    if (snapText === null) throw Object.assign(new Error('快照正文文件已丢失'), { statusCode: 404 });

    let oldText = '';
    let newText = '';
    let compareLabel = '';
    if (compare === 'current') {
      oldText = snapText;
      newText = currentText !== null
        ? String(currentText)
        : (existsSync(abs) && !isDocxPath(abs) ? readFileRetrySync(abs, 'utf8') : snapText);
      compareLabel = '此快照 → 当前文件';
    } else {
      const prevEntry = idx > 0 ? index.entries[idx - 1] : null;
      oldText = prevEntry ? (readBlobFromDir(blobsDir, prevEntry.hash) ?? '') : '';
      newText = snapText;
      compareLabel = prevEntry ? `相对上一版（${prevEntry.label}）的改动` : '初始版本（无更早对比）';
    }
    return { entry, compare, compareLabel, ...computeLineDiff(oldText, newText, 2), snapshotContent: snapText };
  }

  function restoreSnapshot(absPath, snapId, { currentText = null } = {}) {
    const abs = resolve(String(absPath || ''));
    const binary = isDocxPath(abs);
    const { blobsDir, indexPath } = getFileDirs(rootDir, abs);
    const out = withFileLock(indexPath, () => {
      const index = loadIndexUnlocked(indexPath, abs);
      const target = index.entries.find((e) => e.id === snapId);
      if (!target) throw Object.assign(new Error('未找到要恢复的历史版本'), { statusCode: 404 });
      const targetText = readBlobFromDir(blobsDir, target.hash);
      if (targetText === null) throw Object.assign(new Error('历史快照正文已丢失'), { statusCode: 404 });
      const targetBin = binary ? readBinaryBlobFromDir(blobsDir, target.hash) : null;
      if (binary && !targetBin) throw Object.assign(new Error('Word 历史二进制快照已丢失'), { statusCode: 404 });

      let curText = '';
      if (existsSync(abs)) {
        const curBuf = binary ? readFileRetrySync(abs, null) : null;
        curText = binary ? String(currentText ?? '[Word .docx 二进制备份]') : readFileRetrySync(abs, 'utf8');
        const curHash = binary ? sha1Buf(curBuf) : sha1(curText);
        const latest = getLatestEntry(index);
        if (!latest || latest.hash !== curHash) {
          const baseContent = latest ? readBlobFromDir(blobsDir, latest.hash) : null;
          appendEntry(blobsDir, index, {
            content: curText, hash: curHash, source: 'restore_backup', pinned: true, prevContent: baseContent, rawBuffer: curBuf,
          });
        }
      }
      try {
        if (binary) atomicWriteFileSync(abs, targetBin, null);
        else atomicWriteFileSync(abs, targetText, 'utf8');
      } catch (err) {
        if (err && (err.code === 'EPERM' || err.code === 'EBUSY' || err.code === 'EACCES')) {
          throw Object.assign(new Error('该 .docx 文件正被桌面 Word 锁定占用，请先关闭 Word 后重试恢复'), { statusCode: 423 });
        }
        throw err;
      }
      const nextHash = binary ? sha1Buf(targetBin) : sha1(targetText);
      const restoredEntry = appendEntry(blobsDir, index, {
        content: targetText, hash: nextHash, source: 'restore',
        label: `已恢复：${target.label}`, note: `回退至 ${target.id}`, pinned: true, prevContent: curText, rawBuffer: targetBin,
      });
      saveIndexUnlocked(indexPath, blobsDir, abs, index);
      return { content: targetText, contentHash: nextHash, entry: restoredEntry, count: index.entries.length, rawBuffer: targetBin };
    });
    lastObserved.set(fileHistoryKey(abs), { path: abs, content: out.content, hash: out.contentHash, source: 'restore', observedAt: Date.now() });
    return out;
  }

  function getHistoryCount(absPath) {
    if (!absPath) return 0;
    try {
      const { indexPath } = getFilePaths(rootDir, resolve(String(absPath)));
      return loadIndexUnlocked(indexPath, absPath).entries.length;
    } catch { return 0; }
  }

  function getLastObservedHash(absPath) {
    const prev = lastObserved.get(fileHistoryKey(resolve(String(absPath || ''))));
    return prev ? prev.hash : '';
  }

  return { onFileObserved, onUserSave, createSnapshot, listHistory, getSnapshotDiff, restoreSnapshot, getHistoryCount, getLastObservedHash };
}

export function createSnapshotAt(historyRoot, absPath, opts) {
  return createHistoryStore(historyRoot).createSnapshot(absPath, opts);
}

export function listHistoryAt(historyRoot, absPath) {
  return createHistoryStore(historyRoot).listHistory(absPath);
}
