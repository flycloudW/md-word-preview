#!/usr/bin/env node
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { listBlockTags, upsertBlockTag } from './block-tags.mjs';
import { isEntrypoint, resolveDataDir, resolveDataPaths } from './env.mjs';
import { assertDocPath, listFigureTags, resolveFigureAbs, upsertFigureTag } from './figure-tags.mjs';
import { appendProposalFeedback, listProposals, submitProposal } from './proposals.mjs';
import { callInstanceApi, findActiveInstance } from './runtime-registry.mjs';

function assertNoUnsafePath(rawPath) {
  const raw = String(rawPath ?? '');
  const trimmed = raw.trim();
  if (raw.includes('\0') || /^[\\/]{2}[?.][\\/]/.test(trimmed)) {
    throw new Error('禁止使用扩展设备路径或空字节路径');
  }
  return trimmed;
}

function resolveRealWithParent(rawPath) {
  const trimmed = assertNoUnsafePath(rawPath);
  let cur = resolve(trimmed);
  const tail = [];
  while (!existsSync(cur)) {
    const parent = dirname(cur);
    if (parent === cur) break;
    tail.unshift(cur.slice(parent.length).replace(/^[\\/]+/, ''));
    cur = parent;
  }
  let realBase = cur;
  try { realBase = realpathSync(cur); } catch {}
  const out = tail.length ? resolve(realBase, ...tail) : realBase;
  assertNoUnsafePath(out);
  return out;
}

function assertOutsideDataDir(rawPath, dataDir) {
  const trimmed = assertNoUnsafePath(rawPath);
  const abs = resolve(trimmed);
  const dataReal = resolveRealWithParent(dataDir);
  const targetReal = resolveRealWithParent(abs);
  const baseCmp = process.platform === 'win32' ? dataReal.toLowerCase() : dataReal;
  const targetCmp = process.platform === 'win32' ? targetReal.toLowerCase() : targetReal;
  const rel = relative(baseCmp, targetCmp);
  const isOutside = rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel);
  if (!rel || !isOutside) throw new Error('禁止通过提案 CLI 访问插件内部数据目录');
  return abs;
}

const BOOLEAN_FLAGS = new Set(['all']);

function parseFlags(argv) {
  const flags = {};
  const pos = [];
  let endOfFlags = false;
  for (let i = 0; i < argv.length; i++) {
    const a = String(argv[i] ?? '');
    if (endOfFlags) { pos.push(a); continue; }
    if (a === '--') { endOfFlags = true; continue; }
    if (a.startsWith('--') && a.length > 2) {
      const eq = a.indexOf('=');
      if (eq > 2) {
        const k = a.slice(2, eq);
        const v = a.slice(eq + 1);
        flags[k] = BOOLEAN_FLAGS.has(k) ? (v !== 'false' && v !== '0') : v;
      } else {
        const k = a.slice(2);
        if (BOOLEAN_FLAGS.has(k)) flags[k] = true;
        else if (i + 1 < argv.length && !String(argv[i + 1] ?? '').startsWith('--')) flags[k] = argv[++i];
        else flags[k] = true;
      }
    } else {
      pos.push(a);
    }
  }
  return { cmd: pos[0] || '', pos: pos.slice(1), flags };
}

function parseJsonObject(rawText, label) {
  const clean = String(rawText ?? '').replace(/^\uFEFF/, '').trim();
  if (!clean) throw new Error(`缺少 JSON 输入（${label}为空）`);
  const parsed = JSON.parse(clean);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`${label} 输入必须是 JSON 对象`);
  }
  return parsed;
}

function readPayload(flags) {
  if (flags['json-file'] === true) throw new Error('--json-file 缺少文件路径参数');
  if (typeof flags['json-file'] === 'string' && flags['json-file'].trim()) {
    const jp = assertNoUnsafePath(flags['json-file']);
    return parseJsonObject(readFileSync(resolve(jp), 'utf8'), '--json-file');
  }
  if (flags.json === true) throw new Error('--json 缺少 JSON 字符串参数');
  if (typeof flags.json === 'string' && flags.json.trim()) {
    return parseJsonObject(flags.json, '--json');
  }
  if (process.stdin.isTTY) {
    throw new Error('缺少 JSON 输入：请使用 --json-file <path>、--json <json> 或通过 stdin 管道传入');
  }
  const stdin = readFileSync(0, 'utf8');
  return parseJsonObject(stdin, 'stdin');
}

function parseOptionalBodyIndex(v) {
  if (v === undefined || v === null || typeof v === 'boolean') return -1;
  if (typeof v === 'string') {
    const t = v.trim();
    if (!t || !/^-?\d+$/.test(t)) return -1;
    const n = Number(t);
    return Number.isSafeInteger(n) ? n : -1;
  }
  return typeof v === 'number' && Number.isSafeInteger(v) ? v : -1;
}

export async function runProposalCli(argv = process.argv.slice(2)) {
  const { cmd, pos, flags } = parseFlags(argv);
  const flagDataDir = typeof flags['data-dir'] === 'string' ? flags['data-dir'] : '';
  const paths = resolveDataPaths(resolveDataDir(flagDataDir || process.env.MD_WORD_PREVIEW_DATA_DIR || ''));

  if (cmd === 'queue') {
    const flagFile = typeof flags.file === 'string' ? flags.file : '';
    const fp = (flagFile || pos[0] || '').trim();
    const abs = fp ? assertOutsideDataDir(assertDocPath(assertNoUnsafePath(fp)), paths.dataDir) : '';
    const blocks = listBlockTags(paths.blockTagsPath, { filePath: abs }).items.filter((x) => x.status !== 'done');
    const figures = listFigureTags(paths.figureTagsPath, { filePath: abs }).items.filter((x) => x.status !== 'done');
    const allProposals = listProposals(paths.proposalsPath, { filePath: abs }).items;
    const proposals = flags.all
      ? allProposals
      : allProposals.filter((x) => x && (x.status === 'pending_review' || x.status === 'rejected'));
    return { ok: true, filePath: abs, blocks, figures, proposals };
  }

  if (cmd === 'submit') {
    const raw = readPayload(flags);
    const rawMdPath = raw.mdPath ?? raw.file_path ?? '';
    const mdAbs = assertOutsideDataDir(assertDocPath(assertNoUnsafePath(rawMdPath)), paths.dataDir);
    const kind = String(raw.targetKind || raw.target_kind || 'block').trim().toLowerCase();
    if (kind !== 'block' && kind !== 'figure') throw new Error('targetKind 必须为 block 或 figure');
    const rawImg = raw.proposedImagePath ?? raw.proposed_image_path ?? '';
    if (rawImg !== '' && typeof rawImg !== 'string') throw new Error('proposedImagePath 必须为字符串');
    const imgPath = typeof rawImg === 'string' ? rawImg.trim() : '';
    if (imgPath) assertOutsideDataDir(imgPath, paths.dataDir);
    const rawRel = raw.relSrc ?? raw.rel_src ?? '';
    if (rawRel !== '' && typeof rawRel !== 'string') throw new Error('relSrc 必须为字符串');
    const relSrc = typeof rawRel === 'string' ? rawRel.trim() : '';
    if (kind === 'figure' && relSrc) {
      assertNoUnsafePath(relSrc);
      assertOutsideDataDir(resolveFigureAbs(mdAbs, relSrc).absPath, paths.dataDir);
    }
    const rawBodyIdx = raw.bodyIndex !== undefined ? raw.bodyIndex : raw.body_index;
    const payload = {
      mdPath: mdAbs, targetKind: kind,
      anchor: raw.anchor || '',
      bodyIndex: parseOptionalBodyIndex(rawBodyIdx),
      relSrc, baseText: raw.baseText ?? raw.base_text ?? '',
      proposedText: raw.proposedText ?? raw.proposed_text ?? '',
      proposedImagePath: imgPath ? resolve(imgPath) : '',
      role: raw.role || '', rationale: raw.rationale || '',
      workerLabel: raw.workerLabel || raw.worker_label || 'subagent',
      ticketId: raw.ticketId || raw.ticket_id || '',
    };
    const active = await findActiveInstance(paths.runtimePath);
    if (active) {
      try {
        const res = await callInstanceApi(active, '/api/proposals/submit', { method: 'POST', body: payload, timeoutMs: 15000 });
        return { ok: true, syncedLive: true, proposal: res.proposal, pendingCount: res.pendingCount };
      } catch (err) {
        if (err && (err.isHttpError || err.name === 'AbortError')) throw err;
      }
    }
    const out = submitProposal(paths.proposalsPath, paths.stagedAssetsDir, payload);
    const prop = out.proposal;
    if (prop.targetKind === 'figure' && prop.relSrc) {
      try { upsertFigureTag(paths.figureTagsPath, { mdPath: mdAbs, relSrc: prop.relSrc, status: 'review' }); } catch {}
    } else if (prop.anchor) {
      try { upsertBlockTag(paths.blockTagsPath, { mdPath: mdAbs, anchor: prop.anchor, rawText: prop.baseText || '', status: 'review' }); } catch {}
    }
    return { ok: true, syncedLive: false, proposal: prop, pendingCount: out.pendingCount };
  }

  if (cmd === 'reply') {
    const hasFlagId = Object.prototype.hasOwnProperty.call(flags, 'id');
    const flagId = typeof flags.id === 'string' ? flags.id.trim() : '';
    const flagMsg = typeof flags.message === 'string' ? flags.message.trim() : '';
    const id = hasFlagId ? flagId : String(pos[0] || '').trim();
    const text = String(flagMsg || (hasFlagId ? pos.join(' ') : pos.slice(1).join(' ')) || '').trim();
    if (!id) throw new Error('reply 缺少提案 ID（请使用 --id <proposal_id> 或位置参数）');
    if (!text) throw new Error('reply 缺少回复内容（请使用 --message <text> 或位置参数）');
    const active = await findActiveInstance(paths.runtimePath);
    if (active) {
      try {
        const res = await callInstanceApi(active, '/api/proposals/feedback', { method: 'POST', body: { id, role: 'agent', text }, timeoutMs: 15000 });
        return { ok: true, syncedLive: true, proposal: res.proposal };
      } catch (err) {
        if (err && (err.isHttpError || err.name === 'AbortError')) throw err;
      }
    }
    const out = appendProposalFeedback(paths.proposalsPath, paths.stagedAssetsDir, id, 'agent', text);
    return { ok: true, syncedLive: false, proposal: out.proposal };
  }

  throw new Error('用法: node proposal-cli.mjs <queue|submit|reply> [--file <path>] [--json-file <path>] [--data-dir <dir>]');
}

if (isEntrypoint(import.meta.url)) {
  runProposalCli()
    .then((out) => console.log(JSON.stringify(out, null, 2)))
    .catch((err) => {
      console.error(JSON.stringify({ ok: false, error: err && err.message ? err.message : String(err) }));
      process.exit(1);
    });
}
