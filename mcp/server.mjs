#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { listBlockTags, upsertBlockTag } from '../core/lib/block-tags.mjs';
import { createBridge } from '../core/lib/bridge.mjs';
import { isEntrypoint, resolveDataDir, resolveDataPaths } from '../core/lib/env.mjs';
import { assertDocPath, isDocxPath, listFigureTags, upsertFigureTag } from '../core/lib/figure-tags.mjs';
import { createSnapshotAt, listHistoryAt } from '../core/lib/history.mjs';
import { callInstanceApi, findActiveInstance } from '../core/lib/runtime-registry.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const CLI_APP_ENTRY = resolve(__dirname, '..', 'adapters', 'cli-app', 'index.mjs');

function getDataPaths() {
  return resolveDataPaths(resolveDataDir(process.env.MD_WORD_PREVIEW_DATA_DIR || ''));
}

function assertSafeDocPath(rawPath, dataDir) {
  const abs = assertDocPath(rawPath);
  const dataDirReal = (() => { try { return realpathSync(dataDir); } catch { return resolve(dataDir); } })();
  let cur = abs;
  const tail = [];
  while (!existsSync(cur)) {
    const parent = dirname(cur);
    if (parent === cur) break;
    tail.unshift(cur.slice(parent.length).replace(/^[\\/]+/, ''));
    cur = parent;
  }
  let realBase = cur;
  try { realBase = realpathSync(cur); } catch {}
  const cmp = tail.length ? resolve(realBase, ...tail) : realBase;
  const rel = relative(dataDirReal, cmp);
  const isOutside = rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel);
  if (!rel || !isOutside) {
    throw new Error('禁止通过 MCP 文档接口访问插件内部数据目录');
  }
  return abs;
}

export const TOOLS = [
  {
    name: 'open_in_preview',
    description: 'Open a local Markdown (.md) file in the running md-word-preview sidebar or companion window (VS Code / Cursor / Antigravity / CLI app). Auto-launches the frameless companion window if no preview instance is open.',
    inputSchema: {
      type: 'object',
      properties: {
        file_path: { type: 'string', description: 'Absolute or relative path to the Markdown (.md) file to open.' },
        launch_if_closed: { type: 'boolean', description: 'Launch the standalone frameless companion window if no sidebar instance is running (default: true).' },
        no_external_window: { type: 'boolean', description: 'Start/reuse the local server without popping up an external browser window (ideal for Codex in-app browser sidebar).' },
      },
      required: ['file_path'],
    },
  },
  {
    name: 'list_figure_tags',
    description: 'Read out-of-band figure modification tags (todo / doing / done) and revision notes created in the paper preview sidebar, without mutating Markdown files.',
    inputSchema: {
      type: 'object',
      properties: {
        file_path: { type: 'string', description: 'Optional Markdown (.md) chapter path to filter tags to a single file.' },
        status: { type: 'string', enum: ['todo', 'doing', 'done'], description: 'Optional status filter.' },
      },
    },
  },
  {
    name: 'update_figure_tag',
    description: 'Create, update, or clear a figure modification tag in shared figure-tags.json and immediately refresh any open preview sidebar.',
    inputSchema: {
      type: 'object',
      properties: {
        md_path: { type: 'string', description: 'Path to the Markdown (.md) file referencing the figure.' },
        rel_src: { type: 'string', description: 'Image path referenced in Markdown (relative to md_path or absolute path).' },
        status: { type: 'string', enum: ['todo', 'doing', 'done', 'none'], description: 'New tag status ("none" clears the tag).' },
        note: { type: 'string', description: 'Revision request or completion note.' },
        alt: { type: 'string', description: 'Optional figure caption/alt text.' },
      },
      required: ['md_path', 'rel_src', 'status'],
    },
  },
  {
    name: 'list_block_tags',
    description: 'Read out-of-band paragraph/block modification tags (todo / doing / done), line ranges, text snippets, and revision notes created in the paper preview sidebar, without mutating Markdown files.',
    inputSchema: {
      type: 'object',
      properties: {
        file_path: { type: 'string', description: 'Optional Markdown (.md) chapter path to filter tags to a single file.' },
        status: { type: 'string', enum: ['todo', 'doing', 'done'], description: 'Optional status filter.' },
      },
    },
  },
  {
    name: 'update_block_tag',
    description: 'Create, update, or clear a paragraph/block modification tag in shared block-tags.json and immediately refresh any open preview sidebar.',
    inputSchema: {
      type: 'object',
      properties: {
        md_path: { type: 'string', description: 'Path to the Markdown (.md) file containing the block.' },
        anchor: { type: 'string', description: 'Stable block anchor ID (from list_block_tags). Optional if raw_text is provided.' },
        raw_text: { type: 'string', description: 'Optional raw Markdown block text used to compute anchor when anchor is omitted.' },
        occurrence: { type: 'integer', description: 'Optional 0-based occurrence index when multiple identical blocks exist and raw_text is used.' },
        status: { type: 'string', enum: ['todo', 'doing', 'done', 'none'], description: 'New tag status ("none" clears the tag).' },
        note: { type: 'string', description: 'Revision request or completion note.' },
        block_type: { type: 'string', description: 'Optional block type (paragraph, math, table, heading, list, etc.).' },
        start_line: { type: 'integer', description: 'Optional 1-based start line number.' },
        end_line: { type: 'integer', description: 'Optional 1-based end line number.' },
        snippet: { type: 'string', description: 'Optional short excerpt of the block.' },
      },
      required: ['md_path', 'status'],
    },
  },
  {
    name: 'create_snapshot',
    description: 'Create a version snapshot of a local Markdown (.md) or LaTeX (.tex) file in the shared history vault BEFORE AI edits, guaranteeing human edits can never be lost on overwrite.',
    inputSchema: {
      type: 'object',
      properties: {
        file_path: { type: 'string', description: 'Path to the .md or .tex file to snapshot.' },
        source: { type: 'string', enum: ['pre_ai', 'manual', 'user_before_ai'], description: 'Snapshot tag (default: "pre_ai").' },
        note: { type: 'string', description: 'Optional short note describing the upcoming edit.' },
      },
      required: ['file_path'],
    },
  },
  {
    name: 'list_history',
    description: 'List saved version history snapshots for a local Markdown (.md), LaTeX (.tex), or Word (.docx) file (newest first).',
    inputSchema: {
      type: 'object',
      properties: {
        file_path: { type: 'string', description: 'Path to the .md, .tex, or .docx file.' },
      },
      required: ['file_path'],
    },
  },
  {
    name: 'read_docx_blocks',
    description: 'Read structured XML blocks (headings, paragraphs, tables, embedded images, protected OMML equations/TOC/fields) from a local Word (.docx) file without altering it.',
    inputSchema: {
      type: 'object',
      properties: {
        file_path: { type: 'string', description: 'Path to the .docx file.' },
        start_index: { type: 'integer', description: 'Optional 0-based start offset in blocks array (default: 0).' },
        limit: { type: 'integer', description: 'Optional max blocks to return (default: 60).' },
      },
      required: ['file_path'],
    },
  },
  {
    name: 'patch_docx_block',
    description: 'Surgically edit, insert after, or delete a single block in a local Word (.docx) file without breaking styles, headers, footers, TOC, bookmarks, or equations. Always saves a pre_ai binary snapshot first.',
    inputSchema: {
      type: 'object',
      properties: {
        file_path: { type: 'string', description: 'Path to the .docx file.' },
        body_index: { type: 'integer', description: 'Exact bodyIndex from read_docx_blocks.' },
        op: { type: 'string', enum: ['update', 'insert_after', 'delete'], description: 'Operation (default: "update").' },
        text: { type: 'string', description: 'New paragraph text or Markdown pipe-table text.' },
        role: { type: 'string', enum: ['paragraph', 'h1', 'h2', 'h3', 'caption', 'list'], description: 'Optional semantic role to enforce via the selected format spec.' },
        preset_id: { type: 'string', description: 'Optional format preset ID (defaults to active preset when enforce_spec or role is set).' },
        enforce_spec: { type: 'boolean', description: 'Apply the format preset strictly to the edited/inserted block.' },
        expected_hash: { type: 'string', description: 'Optional fileHash from read_docx_blocks for optimistic concurrency (409 conflict guard).' },
        note: { type: 'string', description: 'Optional note recorded on the automatic pre_ai binary backup.' },
      },
      required: ['file_path', 'body_index'],
    },
  },
  {
    name: 'apply_format_spec_to_docx',
    description: 'Apply a saved university/journal format preset (margins, Chinese/English fonts, font sizes, line spacing, indents, H1-H3 headings, three-line tables) losslessly across a .docx file, saving a binary backup snapshot first.',
    inputSchema: {
      type: 'object',
      properties: {
        file_path: { type: 'string', description: 'Path to the .docx file.' },
        preset_id: { type: 'string', description: 'Optional format preset ID (defaults to last active preset or built-in default).' },
      },
      required: ['file_path'],
    },
  },
];

function formatBlockTagsMarkdown(items) {
  if (!items.length) return '当前没有符合条件的段落/块级修改标签。';
  const labels = { todo: '待修改', doing: '修改中', done: '已定稿' };
  return items.map((it, i) => {
    const loc = it.startLine ? `第 ${it.startLine}${it.endLine && it.endLine !== it.startLine ? `-${it.endLine}` : ''} 行` : '位置未知';
    return [
      `${i + 1}. [${labels[it.status] || it.status}] (${it.blockType || 'paragraph'} · ${loc}) anchor=${it.anchor}`,
      `   - 所属章节: ${it.mdPath || '(未知)'}`,
      `   - 原文摘录: ${it.snippet || '(无摘录)'}`,
      `   - 修改说明: ${it.note || '(无备注)'}`,
    ].join('\n');
  }).join('\n');
}

function formatTagsMarkdown(items) {
  if (!items.length) return '当前没有符合条件的插图修改标签。';
  const labels = { todo: '待修改', doing: '修改中', done: '已定稿' };
  return items.map((it, i) => [
    `${i + 1}. [${labels[it.status] || it.status}] ${it.alt || it.relSrc}`,
    `   - 图片路径: ${it.absPath}`,
    `   - 所属章节: ${it.mdPath || '(未知)'}`,
    `   - 修改说明: ${it.note || '(无备注)'}`,
  ].join('\n')).join('\n');
}

async function handleOpenInPreview(args) {
  const paths = getDataPaths();
  const abs = assertSafeDocPath(args && args.file_path, paths.dataDir);
  if (!existsSync(abs)) {
    throw new Error(`找不到目标文档文件: ${abs}`);
  }
  const active = await findActiveInstance(paths.runtimePath);
  const noExternalWin = process.env.MD_WORD_PREVIEW_NO_EXTERNAL_WINDOW === '1' || Boolean(args && args.no_external_window);
  if (active) {
    const res = await callInstanceApi(active, '/api/open-file', {
      method: 'POST',
      body: { path: abs, source: 'mcp' },
    });
    const openUrl = new URL('/', active.baseUrl);
    if (active.token) openUrl.searchParams.set('token', active.token);
    openUrl.searchParams.set('file', abs);
    const listeners = res.listeners ?? 0;
    if (listeners === 0 && !(args && args.launch_if_closed === false) && !noExternalWin) {
      const cliChild = spawn(process.execPath, [CLI_APP_ENTRY, '--file', abs, '--data-dir', paths.dataDir], {
        detached: true, stdio: 'ignore', windowsHide: true,
      });
      cliChild.unref();
    }
    return {
      ok: true,
      action: 'switched_live',
      file_path: abs,
      url: openUrl.toString(),
      base_url: active.baseUrl,
      mode: active.mode,
      listeners,
    };
  }
  if (args && args.launch_if_closed === false) {
    return {
      ok: false,
      action: 'not_running',
      file_path: abs,
      hint: '当前未检测到运行中的 md-word-preview 侧栏或伴侣窗，可设 launch_if_closed=true 自动拉起。',
    };
  }
  const cliArgs = [CLI_APP_ENTRY, '--file', abs, '--data-dir', paths.dataDir];
  if (noExternalWin) cliArgs.push('--no-browser');
  const child = spawn(process.execPath, cliArgs, {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
  child.unref();
  let launched = null;
  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 200));
    launched = await findActiveInstance(paths.runtimePath, 600);
    if (launched) break;
  }
  if (!launched) {
    return {
      ok: false,
      action: 'launch_timeout',
      file_path: abs,
      pid: child.pid,
      error: '已触发启动本地预览服务，但在 12 秒内未检测到服务就绪',
    };
  }
  const openUrl = new URL('/', launched.baseUrl);
  if (launched.token) openUrl.searchParams.set('token', launched.token);
  openUrl.searchParams.set('file', abs);
  return {
    ok: true,
    action: noExternalWin ? 'server_ready_for_in_app_browser' : 'launched_companion',
    file_path: abs,
    url: openUrl.toString(),
    base_url: launched.baseUrl,
    pid: child.pid,
    ...(noExternalWin ? { next_step: '请使用 Codex 内置浏览器 (@browser / in-app browser) 打开 url，直接在 Codex 侧栏中显示。' } : {}),
  };
}

async function handleListFigureTags(args = {}) {
  const paths = getDataPaths();
  const out = listFigureTags(paths.figureTagsPath, {
    filePath: args.file_path || '',
    status: args.status || '',
  });
  return {
    ok: true,
    count: out.items.length,
    store_path: out.storePath,
    items: out.items,
    summary: formatTagsMarkdown(out.items),
  };
}

async function handleUpdateFigureTag(args = {}) {
  const paths = getDataPaths();
  const mdAbs = assertDocPath(args.md_path);
  let relSrc = String(args.rel_src || '').trim();
  if (relSrc && (relSrc.startsWith('/') || /^[A-Za-z]:[\\/]/.test(relSrc))) {
    relSrc = relative(dirname(mdAbs), resolve(relSrc)).replace(/\\/g, '/');
  }
  const payload = {
    mdPath: mdAbs,
    relSrc,
    status: args.status,
  };
  if (args.note !== undefined) payload.note = args.note;
  if (args.alt !== undefined) payload.alt = args.alt;
  const active = await findActiveInstance(paths.runtimePath);
  if (active) {
    try {
      const res = await callInstanceApi(active, '/api/figure-tags', { method: 'POST', body: payload });
      return { ok: true, syncedLive: true, key: res.key, tag: res.tag, store_path: res.storePath };
    } catch {}
  }
  const res = upsertFigureTag(paths.figureTagsPath, payload);
  return { ok: true, syncedLive: false, key: res.key, tag: res.tag, store_path: res.storePath };
}

async function handleListBlockTags(args = {}) {
  const paths = getDataPaths();
  const out = listBlockTags(paths.blockTagsPath, {
    filePath: args.file_path || '',
    status: args.status || '',
  });
  return {
    ok: true,
    count: out.items.length,
    store_path: out.storePath,
    items: out.items,
    summary: formatBlockTagsMarkdown(out.items),
  };
}

async function handleUpdateBlockTag(args = {}) {
  const paths = getDataPaths();
  const mdAbs = assertDocPath(args.md_path);
  const payload = {
    mdPath: mdAbs,
    anchor: args.anchor || '',
    rawText: args.raw_text || '',
    status: args.status,
  };
  if (Number.isInteger(args.occurrence)) payload.occurrence = args.occurrence;
  if (args.note !== undefined) payload.note = args.note;
  if (args.block_type !== undefined) payload.blockType = args.block_type;
  if (Number.isInteger(args.start_line)) payload.startLine = args.start_line;
  if (Number.isInteger(args.end_line)) payload.endLine = args.end_line;
  if (args.snippet !== undefined) payload.snippet = args.snippet;
  const active = await findActiveInstance(paths.runtimePath);
  if (active) {
    try {
      const res = await callInstanceApi(active, '/api/block-tags', { method: 'POST', body: payload });
      return { ok: true, syncedLive: true, key: res.key, tag: res.tag, store_path: res.storePath };
    } catch {}
  }
  const res = upsertBlockTag(paths.blockTagsPath, payload);
  return { ok: true, syncedLive: false, key: res.key, tag: res.tag, store_path: res.storePath };
}

async function handleCreateSnapshot(args = {}) {
  const paths = getDataPaths();
  const abs = assertSafeDocPath(args.file_path, paths.dataDir);
  if (!existsSync(abs)) throw new Error(`找不到目标文件: ${abs}`);
  const payload = {
    path: abs,
    source: args.source || 'pre_ai',
    note: args.note !== undefined ? String(args.note) : '',
  };
  const active = await findActiveInstance(paths.runtimePath);
  if (active) {
    try {
      const res = await callInstanceApi(active, '/api/history/snapshot', { method: 'POST', body: payload });
      return { ok: true, syncedLive: true, entry: res.entry, count: res.history ? res.history.count : res.count };
    } catch (err) {
      if (err && err.isHttpError) throw err;
    }
  }
  let rawBuffer = null;
  let textMirror = null;
  if (isDocxPath(abs)) {
    rawBuffer = readFileSync(abs);
    try {
      const br = createBridge({ dataDir: paths.dataDir });
      textMirror = (await br.runPython('docx_bridge.py', ['extract-text', abs])).plainText || '';
    } catch {}
  }
  const res = createSnapshotAt(paths.historyDir, abs, { source: payload.source, note: payload.note, rawBuffer, textMirror });
  return { ok: true, syncedLive: false, entry: res.entry, count: res.count };
}

async function handleListHistory(args = {}) {
  const paths = getDataPaths();
  const abs = assertSafeDocPath(args.file_path, paths.dataDir);
  const out = listHistoryAt(paths.historyDir, abs);
  return { ok: true, ...out };
}

async function handleReadDocxBlocks(args = {}) {
  const paths = getDataPaths();
  const abs = assertSafeDocPath(args.file_path, paths.dataDir);
  if (!isDocxPath(abs) || !existsSync(abs)) throw new Error(`找不到目标 .docx 文件: ${abs}`);
  const br = createBridge({ dataDir: paths.dataDir });
  const parsed = await br.runPython('docx_bridge.py', ['parse', abs]);
  const start = Math.max(0, Number.isInteger(args.start_index) ? args.start_index : 0);
  const limit = Math.max(1, Math.min(200, Number.isInteger(args.limit) ? args.limit : 60));
  const figTags = listFigureTags(paths.figureTagsPath, { filePath: abs }).items;
  const blkTags = listBlockTags(paths.blockTagsPath, { filePath: abs }).items;
  return {
    ok: true,
    path: abs,
    fileHash: parsed.fileHash,
    headerText: parsed.headerText || '',
    totalBlocks: (parsed.blocks || []).length,
    start,
    blocks: (parsed.blocks || []).slice(start, start + limit),
    figureTags: figTags,
    blockTags: blkTags,
  };
}

async function handlePatchDocxBlock(args = {}) {
  const paths = getDataPaths();
  const abs = assertSafeDocPath(args.file_path, paths.dataDir);
  if (!isDocxPath(abs) || !existsSync(abs)) throw new Error(`找不到目标 .docx 文件: ${abs}`);
  const snap = await handleCreateSnapshot({ file_path: abs, source: 'pre_ai', note: args.note || `MCP ${args.op || 'update'} block#${args.body_index}` });
  const br = createBridge({ dataDir: paths.dataDir });
  const presetId = args.preset_id || br.loadState().lastPresetId || 'cn-thesis';
  const active = await findActiveInstance(paths.runtimePath);
  const payload = {
    path: abs,
    baseHash: args.expected_hash ? String(args.expected_hash).trim() : '',
    op: args.op || 'update',
    bodyIndex: Number(args.body_index),
    text: args.text,
    role: args.role || '',
    presetId,
    enforceSpec: Boolean(args.enforce_spec || args.role),
    source: 'ai_edit',
  };
  if (active) {
    try {
      const res = await callInstanceApi(active, '/api/docx/patch', { method: 'POST', body: payload });
      return { ok: true, syncedLive: true, fileHash: res.contentHash, backupSnapshotId: snap.entry?.id || '', blockCount: res.docx?.blocks?.length || 0 };
    } catch (err) {
      if (err && err.isHttpError) throw err;
    }
  }
  const presets = br.listPresets();
  const preset = presets.find((x) => x.id === presetId) || null;
  const patched = await br.runPython('docx_bridge.py', ['patch', abs], JSON.stringify({
    expectedHash: payload.baseHash, op: payload.op, bodyIndex: payload.bodyIndex, text: payload.text, role: payload.role,
    spec: preset, enforceSpec: payload.enforceSpec,
  }));
  if (patched && patched.conflict) throw new Error(patched.error || '磁盘 .docx 已被更新（409 冲突）');
  return { ok: true, syncedLive: false, fileHash: patched.fileHash, backupSnapshotId: snap.entry?.id || '', blockCount: (patched.blocks || []).length };
}

async function handleApplyFormatSpecToDocx(args = {}) {
  const paths = getDataPaths();
  const abs = assertSafeDocPath(args.file_path, paths.dataDir);
  if (!isDocxPath(abs) || !existsSync(abs)) throw new Error(`找不到目标 .docx 文件: ${abs}`);
  const br = createBridge({ dataDir: paths.dataDir });
  const presetId = args.preset_id || br.loadState().lastPresetId || 'cn-thesis';
  const active = await findActiveInstance(paths.runtimePath);
  if (active) {
    try {
      const res = await callInstanceApi(active, '/api/docx/apply-spec', { method: 'POST', body: { path: abs, presetId, source: 'ai_edit' } });
      return { ok: true, syncedLive: true, fileHash: res.contentHash, presetName: res.presetName, formattedParagraphs: res.formattedParagraphs, formattedTables: res.formattedTables };
    } catch (err) {
      if (err && err.isHttpError) throw err;
    }
  }
  const presets = br.listPresets();
  const preset = presets.find((x) => x.id === presetId) || presets[0];
  await handleCreateSnapshot({ file_path: abs, source: 'format_backup', note: `MCP 套用规范「${preset.name || preset.id}」前自动备份` });
  const res = await br.runPython('docx_bridge.py', ['apply-spec', abs], JSON.stringify({ spec: preset }));
  return { ok: true, syncedLive: false, fileHash: res.fileHash, presetName: preset.name || preset.id, formattedParagraphs: res.formattedParagraphs, formattedTables: res.formattedTables };
}

export async function executeTool(name, args = {}) {
  if (name === 'open_in_preview') return handleOpenInPreview(args);
  if (name === 'list_figure_tags') return handleListFigureTags(args);
  if (name === 'update_figure_tag') return handleUpdateFigureTag(args);
  if (name === 'list_block_tags') return handleListBlockTags(args);
  if (name === 'update_block_tag') return handleUpdateBlockTag(args);
  if (name === 'create_snapshot') return handleCreateSnapshot(args);
  if (name === 'list_history') return handleListHistory(args);
  if (name === 'read_docx_blocks') return handleReadDocxBlocks(args);
  if (name === 'patch_docx_block') return handlePatchDocxBlock(args);
  if (name === 'apply_format_spec_to_docx') return handleApplyFormatSpecToDocx(args);
  throw new Error(`Unknown tool: ${name}`);
}

let useContentLength = false;

function writeMessage(obj) {
  const json = JSON.stringify(obj);
  if (useContentLength) {
    const len = Buffer.byteLength(json, 'utf8');
    process.stdout.write(`Content-Length: ${len}\r\n\r\n${json}`);
  } else {
    process.stdout.write(`${json}\n`);
  }
}

async function handleRpcMessage(msg) {
  if (!msg || typeof msg !== 'object') return;
  const { id, method, params } = msg;
  const hasId = id !== undefined && id !== null;

  if (method === 'initialize') {
    const proto = (params && params.protocolVersion) || '2024-11-05';
    writeMessage({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: proto,
        capabilities: { tools: {} },
        serverInfo: { name: 'md-word-preview-mcp', version: '2.2.0' },
      },
    });
    return;
  }
  if (method === 'notifications/initialized' || method === 'notifications/cancelled') return;
  if (method === 'ping') {
    if (hasId) writeMessage({ jsonrpc: '2.0', id, result: {} });
    return;
  }
  if (method === 'tools/list') {
    writeMessage({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
    return;
  }
  if (method === 'tools/call') {
    const toolName = params && params.name;
    const toolArgs = (params && params.arguments) || {};
    try {
      const out = await executeTool(toolName, toolArgs);
      writeMessage({
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify(out, null, 2) }],
          isError: Boolean(out && out.ok === false),
        },
      });
    } catch (err) {
      writeMessage({
        jsonrpc: '2.0',
        id,
        result: { content: [{ type: 'text', text: JSON.stringify({ ok: false, error: err.message || String(err) }) }], isError: true },
      });
    }
    return;
  }
  if (hasId) {
    writeMessage({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } });
  }
}

let rpcQueue = Promise.resolve();

function dispatchJson(rawText) {
  let msg;
  try { msg = JSON.parse(rawText); } catch {
    rpcQueue = rpcQueue.then(() => {
      writeMessage({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
    });
    return;
  }
  rpcQueue = rpcQueue.then(() => handleRpcMessage(msg)).catch((err) => {
    process.stderr.write(`[md-word-preview-mcp] rpc error: ${err && err.message ? err.message : err}\n`);
  });
}

function isHeaderPrefix(text, hasNewline) {
  if (/^content-(?:length|type)\s*:/i.test(text)) return true;
  if (hasNewline) return false;
  const low = text.toLowerCase();
  return 'content-length:'.startsWith(low) || 'content-type:'.startsWith(low);
}

const MAX_STDIO_FRAME_BYTES = 16 * 1024 * 1024;

function startStdioServer() {
  let buf = Buffer.alloc(0);
  const drain = (isEof = false) => {
    while (buf.length > 0) {
      const head = buf.slice(0, Math.min(buf.length, 64)).toString('utf8');
      const ws = head.match(/^\s+/);
      if (ws) {
        buf = buf.slice(Buffer.byteLength(ws[0], 'utf8'));
        continue;
      }
      const nl = buf.indexOf('\n');
      const lead = buf.slice(0, Math.min(buf.length, 64)).toString('utf8');
      if (isHeaderPrefix(lead, nl >= 0)) {
        let sep = buf.indexOf('\r\n\r\n');
        let sepLen = 4;
        const lfSep = buf.indexOf('\n\n');
        if (lfSep >= 0 && (sep < 0 || lfSep < sep)) { sep = lfSep; sepLen = 2; }
        if (sep < 0) {
          if (isEof || buf.length > 65536) buf = Buffer.alloc(0);
          return;
        }
        const hdr = buf.slice(0, sep).toString('utf8');
        const m = hdr.match(/Content-Length:\s*(\d+)/i);
        if (m) {
          useContentLength = true;
          const len = Number.parseInt(m[1], 10);
          if (!Number.isFinite(len) || len < 0 || len > MAX_STDIO_FRAME_BYTES) {
            buf = Buffer.alloc(0);
            writeMessage({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Frame exceeds limit' } });
            return;
          }
          const total = sep + sepLen + len;
          if (buf.length < total) return;
          const body = buf.slice(sep + sepLen, total).toString('utf8');
          buf = buf.slice(total);
          dispatchJson(body);
          continue;
        }
        buf = buf.slice(sep + sepLen);
        continue;
      }
      if (nl < 0) {
        if (buf.length > MAX_STDIO_FRAME_BYTES) { buf = Buffer.alloc(0); return; }
        if (isEof) {
          const tail = buf.toString('utf8').trim();
          buf = Buffer.alloc(0);
          if (tail) dispatchJson(tail);
        }
        return;
      }
      const line = buf.slice(0, nl).toString('utf8').trim();
      buf = buf.slice(nl + 1);
      if (line) dispatchJson(line);
    }
  };
  process.stdin.on('data', (chunk) => { buf = Buffer.concat([buf, chunk]); drain(false); });
  process.stdin.on('end', () => drain(true));
}

if (isEntrypoint(import.meta.url)) startStdioServer();
