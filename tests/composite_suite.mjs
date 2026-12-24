#!/usr/bin/env node
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { detectCapabilities, detectPython } from '../core/lib/env.mjs';
import { loadFigureTags } from '../core/lib/figure-tags.mjs';
import { findActiveInstance } from '../core/lib/runtime-registry.mjs';
import { startServer } from '../core/server.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(__dirname, '..');
const MCP_BIN = join(REPO, 'mcp', 'server.mjs');
const CLI_BIN = join(REPO, 'adapters', 'cli-app', 'index.mjs');
const PNG_1X1 = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c6360000000020001e221bc330000000049454e44ae426082', 'hex');

function runMcpRaw(dataDir, chunks) {
  return new Promise((resolveP, rejectP) => {
    const child = spawn(process.execPath, [MCP_BIN], {
      env: { ...process.env, MD_WORD_PREVIEW_DATA_DIR: dataDir },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const out = [];
    const err = [];
    child.stdout.on('data', (c) => out.push(c));
    child.stderr.on('data', (c) => err.push(c));
    child.on('error', rejectP);
    child.on('close', (code) => resolveP({ code, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8') }));
    (async () => {
      for (const ch of chunks) {
        child.stdin.write(ch);
        await new Promise((r) => setTimeout(r, 1));
      }
      child.stdin.end();
    })();
  });
}

async function testMcpChaosAndLock(root) {
  const dataDir = join(root, 'mcp_data');
  const workDir = join(root, 'mcp_work');
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(workDir, { recursive: true });
  const md = join(workDir, 'doc.md');
  writeFileSync(md, '# 测试\n\n![图](f0.png)\n', 'utf8');

  // 1. Non-'{' malformed NDJSON + >70 leading spaces + no-'\n' EOF
  const r1 = await runMcpRaw(dataDir, [
    'THIS IS NOT JSON AT ALL\n',
    '123invalid\n',
    ' '.repeat(72) + JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }) + '\n',
    JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
  ]);
  assert.equal(r1.code, 0, r1.stderr);
  const lines1 = r1.stdout.trim().split(/\r?\n/).map((l) => JSON.parse(l));
  assert.equal(lines1.filter((x) => x.error && x.error.code === -32700).length, 2, lines1);
  assert.deepEqual(lines1.filter((x) => x.id !== null).map((x) => x.id), [1, 2], lines1);

  // 2. Content-Type before Content-Length + UTF-8 multi-byte chunked
  const body = JSON.stringify({
    jsonrpc: '2.0', id: 10, method: 'tools/call',
    params: { name: 'update_figure_tag', arguments: { md_path: md, rel_src: 'f0.png', status: 'todo', note: '中文备注🎨换蓝', alt: '图1' } },
  });
  const frame = `Content-Type: application/vscode-jsonrpc; charset=utf-8\r\nContent-Length: ${Buffer.byteLength(body, 'utf8')}\r\n\r\n${body}`;
  const frameBuf = Buffer.from(frame, 'utf8');
  const splitChunks = [];
  for (let i = 0; i < frameBuf.length; i += 3) splitChunks.push(frameBuf.slice(i, i + 3));
  const r2 = await runMcpRaw(dataDir, splitChunks);
  assert.equal(r2.code, 0, r2.stderr);
  assert.ok(r2.stdout.startsWith('Content-Length:'), r2.stdout);
  const body2 = JSON.parse(r2.stdout.split('\r\n\r\n')[1]);
  const res2 = JSON.parse(body2.result.content[0].text);
  assert.equal(res2.ok, true);
  assert.equal(res2.tag.note, '中文备注🎨换蓝');

  // 3. Omitting note/alt on status='doing' MUST preserve existing note & alt
  const r3 = await runMcpRaw(dataDir, [
    JSON.stringify({
      jsonrpc: '2.0', id: 11, method: 'tools/call',
      params: { name: 'update_figure_tag', arguments: { md_path: md, rel_src: 'f0.png', status: 'doing' } },
    }) + '\n',
  ]);
  const res3 = JSON.parse(JSON.parse(r3.stdout.trim()).result.content[0].text);
  assert.equal(res3.tag.status, 'doing');
  assert.equal(res3.tag.note, '中文备注🎨换蓝', 'Omitted note was wiped!');
  assert.equal(res3.tag.alt, '图1', 'Omitted alt was wiped!');

  // 4. 5 concurrent offline MCP processes x 5 disjoint tags = 25/25 persisted (zero lost updates!)
  const concData = join(root, 'conc_data');
  mkdirSync(concData, { recursive: true });
  const workers = Array.from({ length: 5 }, (_, ci) => {
    const reqs = Array.from({ length: 5 }, (__, fi) =>
      JSON.stringify({
        jsonrpc: '2.0', id: fi + 1, method: 'tools/call',
        params: { name: 'update_figure_tag', arguments: { md_path: md, rel_src: `u_${ci}_${fi}.png`, status: 'todo', note: `n_${ci}_${fi}` } },
      }) + '\n',
    );
    return runMcpRaw(concData, reqs);
  });
  const outs = await Promise.all(workers);
  for (const o of outs) assert.equal(o.code, 0, o.stderr);
  const stored = loadFigureTags(join(concData, 'figure-tags.json'));
  assert.equal(Object.keys(stored).length, 25, `Expected 25 persisted tags, got ${Object.keys(stored).length}`);
  const leftovers = readdirSync(concData).filter((f) => f.endsWith('.tmp') || f.endsWith('.lock'));
  assert.equal(leftovers.length, 0, `Leftover temp/lock files: ${leftovers}`);
  console.log('PASS [1] MCP chaos + note preservation + 5x5 offline lock stress (25/25)');
}

async function testSpecialCharsSecurityAndScan(root) {
  const dataDir = join(root, 'sec_data');
  const workDir = join(root, 'sec_work');
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(workDir, { recursive: true });
  const md = join(workDir, '测试 #1 & a+b (2026).md');
  const img = join(workDir, '图表 #1 & a+b.png');
  const svg = join(workDir, 'diag.svg');
  writeFileSync(img, PNG_1X1);
  writeFileSync(svg, '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', 'utf8');
  writeFileSync(md, '# 特殊字符\n\n![图1](图表 #1 & a+b.png)\n\n![图2](diag.svg)\n', 'utf8');

  const srv = await startServer({ port: 0, dataDir, token: 'sec-tok', mode: 'test' });
  try {
    const hdr = { 'X-Sidecar-Token': 'sec-tok' };
    // Special '#' image in /api/asset
    const aRes = await fetch(`${srv.url}/api/asset?base=${encodeURIComponent(md)}&rel=${encodeURIComponent('图表 #1 & a+b.png')}`, { headers: hdr });
    assert.equal(aRes.status, 200, 'Image with # failed /api/asset');
    // SVG sandbox CSP + nosniff
    const svgRes = await fetch(`${srv.url}/api/asset?base=${encodeURIComponent(md)}&rel=diag.svg`, { headers: hdr });
    assert.equal(svgRes.status, 200);
    assert.equal(svgRes.headers.get('content-security-policy'), 'sandbox');
    assert.equal(svgRes.headers.get('x-content-type-options'), 'nosniff');
    // Special '#' image in /api/figure-tags
    const tRes = await (await fetch(`${srv.url}/api/figure-tags`, {
      method: 'POST',
      headers: { ...hdr, 'Content-Type': 'application/json' },
      body: JSON.stringify({ mdPath: md, relSrc: '图表 #1 & a+b.png', status: 'todo', note: '保留#号' }),
    })).json();
    assert.equal(tRes.ok, true);
    assert.equal(tRes.tag.relSrc, '图表 #1 & a+b.png');
    // assetsStamp MUST NOT be hash of missing '0:0'
    const st1 = await (await fetch(`${srv.url}/api/file/stat?path=${encodeURIComponent(md)}`, { headers: hdr })).json();
    writeFileSync(img, Buffer.concat([PNG_1X1, Buffer.from([0, 0, 0, 0])]));
    const st2 = await (await fetch(`${srv.url}/api/file/stat?path=${encodeURIComponent(md)}`, { headers: hdr })).json();
    assert.notEqual(st1.assetsStamp, st2.assetsStamp, 'assetsStamp failed to detect # filename change!');
    // Cross-origin CSRF 403 & wrong token 401
    const csrfRes = await fetch(`${srv.url}/api/bootstrap`, { headers: { ...hdr, Origin: 'https://evil.example' } });
    assert.equal(csrfRes.status, 403);
    const unauthRes = await fetch(`${srv.url}/api/bootstrap`);
    assert.equal(unauthRes.status, 401);
    // /vendor/ existence oracle closed: both existing & nonexistent outside paths -> 403
    const outsideExisting = process.platform === 'win32' ? 'C:%5CWindows%5Cwin.ini' : '%2Fetc%2Fhosts';
    const outsideMissing = process.platform === 'win32' ? 'C:%5CWindows%5Cno_such_99999.ini' : '%2Fnonexistent_path_99999';
    const v1 = await fetch(`${srv.url}/vendor/${outsideExisting}`);
    const v2 = await fetch(`${srv.url}/vendor/${outsideMissing}`);
    assert.equal(v1.status, 403);
    assert.equal(v2.status, 403);
    // Large synthetic directory scan must stay within BFS time budget (<900ms)
    const bigDir = join(root, 'big_scan');
    mkdirSync(join(bigDir, 'sub_a'), { recursive: true });
    mkdirSync(join(bigDir, 'sub_b'), { recursive: true });
    writeFileSync(join(bigDir, 'chapter.md'), '# Top\n', 'utf8');
    for (let i = 0; i < 600; i++) writeFileSync(join(bigDir, 'sub_a', `f_${i}.dat`), '');
    const t0 = Date.now();
    const scanned = srv.bridge.scanMarkdownFiles([bigDir]);
    assert.ok(Date.now() - t0 < 900, `Large scan blocked too long: ${Date.now() - t0}ms`);
    assert.ok(scanned.some((f) => f.name === 'chapter.md'), 'BFS scan missed shallow .md');
    // Explicit invalid Python override must NOT silently fall back to PATH
    const badCaps = detectCapabilities(join(root, 'nonexistent_python_xyz_999'));
    assert.equal(badCaps.python, false, 'Explicit invalid python silently fell back to PATH!');
  } finally {
    await srv.close();
  }
  console.log('PASS [2] Special #/&/+ paths + security headers + oracle closed + scan cap + strict Python override');
}

async function testCliAppCleanReuse(root) {
  const dataDir = join(root, 'cli_data');
  const workDir = join(root, 'cli_work');
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(workDir, { recursive: true });
  const md1 = join(workDir, 'a.md');
  const md2 = join(workDir, 'b.md');
  writeFileSync(md1, '# A\n', 'utf8');
  writeFileSync(md2, '# B\n', 'utf8');

  const p1 = spawn(process.execPath, [CLI_BIN, '--no-browser', '--port', '0', '--data-dir', dataDir, '--file', md1], {
    stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
  });
  try {
    let alive = null;
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 150));
      alive = await findActiveInstance(join(dataDir, 'runtime.json'), 800);
      if (alive) break;
    }
    assert.ok(alive && alive.token && alive.token.length >= 16, 'cli-app failed to boot with random token');
    const r2 = spawnSync(process.execPath, [CLI_BIN, '--no-browser', '--data-dir', dataDir, '--file', md2], {
      encoding: 'utf8', timeout: 10000, windowsHide: true,
    });
    assert.equal(r2.status, 0, `cli-app reuse crashed: status=${r2.status} stderr=${r2.stderr}`);
    assert.equal(r2.stderr.trim(), '', `cli-app reuse stderr not empty: ${r2.stderr}`);
  } finally {
    p1.kill();
  }
  console.log('PASS [3] CLI-App cold start + clean exit-0 reuse (no Node 24 libuv crash)');
}

async function testUnpackedVsixMockHost(root) {
  const extPkg = JSON.parse(readFileSync(join(REPO, 'adapters', 'vscode-ext', 'package.json'), 'utf8'));
  const vsixPath = join(REPO, 'dist', `${extPkg.name}-${extPkg.version}.vsix`);
  assert.ok(existsSync(vsixPath), `Run npm run build:vsix before composite_suite (missing ${vsixPath})`);
  const unpackDir = join(root, 'vsix_unpacked');
  const dataDir = join(root, 'vsix_data');
  const workDir = join(root, 'vsix_work');
  mkdirSync(unpackDir, { recursive: true });
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(workDir, { recursive: true });

  const py = detectPython();
  assert.ok(py.ok, 'Python required to unpack VSIX in test');
  const pyRes = spawnSync(py.command, [...py.prefixArgs, '-c', 'import zipfile,sys; zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])', vsixPath, unpackDir], {
    encoding: 'utf8', windowsHide: true,
  });
  assert.equal(pyRes.status, 0, pyRes.stderr);

  const trickyMd = join(workDir, '第一章 # & + 空格 中文.md');
  writeFileSync(trickyMd, '# 特殊文件名\n\n测试正文。\n', 'utf8');

  const harness = `
const Module = require('node:module');
const origLoad = Module._load;
let registeredProvider = null;
const commands = {};
const mockVscode = {
  Uri: {
    parse(s) {
      const u = new URL(s);
      return {
        toString(skip) {
          if (skip) return u.toString();
          return u.origin + u.pathname + (u.search ? '?' + encodeURIComponent(u.search.slice(1)) : '');
        },
      };
    },
  },
  env: { async asExternalUri(uri) { return uri; } },
  ViewColumn: { Beside: 2 },
  ConfigurationTarget: { Global: 1 },
  workspace: {
    workspaceFolders: [{ uri: { fsPath: ${JSON.stringify(workDir)} } }],
    onDidChangeConfiguration() { return { dispose(){} }; },
    getConfiguration: () => ({
      get(k, def) {
        if (k === 'dataDir') return ${JSON.stringify(dataDir)};
        return def;
      },
      async update() {},
    }),
  },
  window: {
    activeTextEditor: { document: { isUntitled: false, uri: { fsPath: ${JSON.stringify(trickyMd)} } } },
    registerWebviewViewProvider(id, prov) { registeredProvider = prov; return { dispose(){} }; },
    onDidChangeActiveTextEditor() { return { dispose(){} }; },
    showInformationMessage() {},
    createWebviewPanel() { return { webview: { html: '', postMessage(){} }, reveal(){}, onDidDispose(){} }; },
  },
  commands: {
    registerCommand(id, fn) { commands[id] = fn; return { dispose(){} }; },
    async executeCommand() {},
  },
};
Module._load = (req, parent, isMain) => req === 'vscode' ? mockVscode : origLoad(req, parent, isMain);
const ext = require(${JSON.stringify(join(unpackDir, 'extension', 'src', 'extension.js'))});
(async () => {
  ext.activate({ extensionPath: ${JSON.stringify(join(unpackDir, 'extension'))}, subscriptions: [] });
  const fakeView = { webview: { options: {}, html: '', postMessage(){} }, onDidDispose(){} };
  await registeredProvider.resolveWebviewView(fakeView);
  const m = fakeView.webview.html.match(/src="([^"]+)"/);
  if (!m) throw new Error('Missing iframe src');
  const decodedAttr = m[1].replace(/&amp;/g, '&').replace(/&quot;/g, '"');
  const parsed = new URL(decodedAttr);
  console.log(JSON.stringify({
    token: parsed.searchParams.get('token'),
    host: parsed.searchParams.get('host'),
    file: parsed.searchParams.get('file'),
    origin: parsed.origin,
  }));
  ext.deactivate();
})().catch((e) => { console.error(e); process.exit(1); });
`;
  const run = spawnSync(process.execPath, ['-e', harness], { encoding: 'utf8', timeout: 20000, windowsHide: true });
  assert.equal(run.status, 0, `VSIX harness failed: ${run.stderr || run.stdout}`);
  const out = JSON.parse(run.stdout.trim().split(/\r?\n/).pop());
  assert.ok(out.token && out.token.length >= 16, `Mangled token: ${JSON.stringify(out)}`);
  assert.equal(out.host, 'vscode');
  assert.equal(out.file, trickyMd, `Mangled file param: ${out.file}`);
  assert.ok(!existsSync(join(dataDir, 'runtime.json')), 'runtime.json leaked after deactivate()');
  console.log('PASS [4] Standalone unpacked VSIX + mock VSCode host + #/&/+ iframe URL + clean deactivate');
}

async function testSecurityHardeningAndBlockTags(root) {
  const dataDir = join(root, 'sec_data');
  const workDir = join(root, 'sec_work');
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(workDir, { recursive: true });
  const mdPath = join(workDir, 'sec_ch.md');
  writeFileSync(mdPath, '# Security\n\n原始段落内容。\n', 'utf8');

  const srv = await startServer({ port: 0, dataDir, token: 'sec_tok_123', registerRuntime: false });
  try {
    // 1. Origin: null CSRF blocked (403) + text/plain simple POST blocked (415)
    const rNullOrigin = await fetch(`${srv.url}/api/state`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': srv.token, 'Origin': 'null', 'Content-Type': 'application/json' },
      body: JSON.stringify({ autoRefresh: false }),
    });
    assert.equal(rNullOrigin.status, 403, 'Origin: null must be rejected');

    const rPlain = await fetch(`${srv.url}/api/state`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': srv.token, 'Content-Type': 'text/plain' },
      body: JSON.stringify({ autoRefresh: false }),
    });
    assert.equal(rPlain.status, 415, 'text/plain JSON POST must be rejected');

    // 2. save-spec must strip builder_script / builder_python
    const rSpec = await fetch(`${srv.url}/api/presets/save-spec`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': srv.token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ spec: { name: '安全测试预设', builder_script: 'evil.py', builder_python: 'evil_py', header_text: 'Test "Header" & <XML>' } }),
    });
    const specData = await rSpec.json();
    assert.equal(rSpec.status, 200, JSON.stringify(specData));
    assert.equal(specData.preset.builder_script, undefined, 'builder_script leaked into saved preset!');
    assert.equal(specData.preset.builder_python, undefined, 'builder_python leaked into saved preset!');

    // 3. Builtin preset deletion bypass blocked (../cn-thesis and CN-THESIS)
    for (const badId of ['../cn-thesis', 'CN-THESIS', '!!!']) {
      const rDel = await fetch(`${srv.url}/api/presets/delete`, {
        method: 'POST',
        headers: { 'X-Sidecar-Token': srv.token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: badId }),
      });
      assert.equal(rDel.status, 400, `Builtin delete bypass succeeded for ${badId}`);
    }

    // 4. .json & dataDir blocked on /api/file and /api/file/save; missing content rejected without truncation
    const rJsonRead = await fetch(`${srv.url}/api/file?path=${encodeURIComponent(join(dataDir, 'state.json'))}`, {
      headers: { 'X-Sidecar-Token': srv.token },
    });
    assert.ok(rJsonRead.status === 400 || rJsonRead.status === 403, `Reading state.json allowed: ${rJsonRead.status}`);
    const rMissingContent = await fetch(`${srv.url}/api/file/save`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': srv.token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: mdPath }),
    });
    assert.equal(rMissingContent.status, 400, 'Missing content must return 400');
    assert.ok(readFileSync(mdPath, 'utf8').includes('原始段落内容'), 'File was truncated on missing content!');

    // 5. Block-tag prevAnchor atomic migration + null/empty status validation
    const rBadStatus = await fetch(`${srv.url}/api/block-tags`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': srv.token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ mdPath, anchor: 'aaaa1111bbbb2222', status: '' }),
    });
    assert.equal(rBadStatus.status, 400, 'Empty status must return 400');
    const rAdd = await fetch(`${srv.url}/api/block-tags`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': srv.token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ mdPath, anchor: 'aaaa1111bbbb2222', status: 'todo', note: '原备注', snippet: '原摘录', startLine: 3, endLine: 3 }),
    });
    const addJson = await rAdd.json();
    assert.ok(addJson.ok && addJson.tagsStamp, 'Missing tagsStamp on block-tag save');
    const rMig = await fetch(`${srv.url}/api/block-tags`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': srv.token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ mdPath, prevAnchor: 'aaaa1111bbbb2222', anchor: 'cccc3333dddd4444', status: 'doing' }),
    });
    const migJson = await rMig.json();
    assert.ok(migJson.byAnchor['cccc3333dddd4444'] && !migJson.byAnchor['aaaa1111bbbb2222'], 'prevAnchor migration failed');
    assert.equal(migJson.byAnchor['cccc3333dddd4444'].note, '原备注', 'prevAnchor migration lost note');

    // 6. Verify OOXML header1.xml + footer1.xml exist in built preset docx when pandoc+lxml present
    const builtDocx = join(dataDir, 'presets', `${specData.preset.id}.docx`);
    if (existsSync(builtDocx)) {
      const py = detectPython();
      const chk = spawnSync(py.command, [...py.prefixArgs, '-c',
        'import sys, zipfile; z=set(zipfile.ZipFile(sys.argv[1]).namelist()); assert "word/footer1.xml" in z and "word/header1.xml" in z, z; print("OOXML_HF_OK")',
        builtDocx,
      ], { encoding: 'utf8', windowsHide: true });
      assert.equal(chk.status, 0, chk.stderr || chk.stdout);
    }
  } finally {
    await srv.close();
  }

  // 7. Concurrent 5x5 offline MCP block-tags lock stress
  const stressDir = join(root, 'blk_stress');
  mkdirSync(stressDir, { recursive: true });
  const workers = Array.from({ length: 5 }, (_, w) => new Promise((res, rej) => {
    const c = spawn(process.execPath, [MCP_BIN], {
      env: { ...process.env, MD_WORD_PREVIEW_DATA_DIR: stressDir },
      stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
    });
    let out = '';
    c.stdout.on('data', (d) => { out += d.toString('utf8'); });
    c.on('close', (code) => code === 0 ? res(out) : rej(new Error(`blk worker ${w} exit ${code}`)));
    for (let k = 0; k < 5; k++) {
      c.stdin.write(JSON.stringify({
        jsonrpc: '2.0', id: k + 1, method: 'tools/call',
        params: { name: 'update_block_tag', arguments: { md_path: mdPath, raw_text: `并发段落_${w}_${k}`, status: 'todo', note: `bn_${w}_${k}` } },
      }) + '\n');
    }
    c.stdin.end();
  }));
  await Promise.all(workers);
  const blkStore = JSON.parse(readFileSync(join(stressDir, 'block-tags.json'), 'utf8'));
  assert.equal(Object.keys(blkStore).length, 25, `Expected 25 concurrent block tags, got ${Object.keys(blkStore).length}`);
  console.log('PASS [5] Security (CSRF/builder_script/builtin/dataDir) + block-tag lock 25/25 + OOXML header/footer');
}

async function testLatexSupport(root) {
  const dataDir = join(root, 'tex_data');
  const workDir = join(root, 'tex_work');
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(workDir, { recursive: true });
  const texPath = join(workDir, 'paper_demo.tex');
  const figSrc = join(REPO, 'tests', 'fixtures', 'sample_fig.svg');
  writeFileSync(texPath, readFileSync(join(REPO, 'tests', 'fixtures', 'sample_paper.tex'), 'utf8'), 'utf8');
  writeFileSync(join(workDir, 'sample_fig.svg'), readFileSync(figSrc));

  const srv = await startServer({ port: 0, dataDir, token: 'tex_tok_999', registerRuntime: false });
  try {
    // 1. Scanner discovers .tex files
    const scanned = srv.bridge.scanMarkdownFiles([workDir]);
    assert.ok(scanned.some((f) => f.name === 'paper_demo.tex'), 'scanMarkdownFiles missed .tex');

    // 2. /api/file reads .tex and computes assetsStamp for extensionless \includegraphics{sample_fig}
    const rFile = await fetch(`${srv.url}/api/file?path=${encodeURIComponent(texPath)}`, {
      headers: { 'X-Sidecar-Token': srv.token },
    });
    const fJson = await rFile.json();
    assert.equal(rFile.status, 200, JSON.stringify(fJson));
    assert.notEqual(fJson.assetsStamp, 'none', 'assetsStamp missed extensionless \\includegraphics{sample_fig}');

    // 3. /api/asset resolves extensionless sample_fig -> sample_fig.svg with sandbox CSP
    const rAsset = await fetch(`${srv.url}/api/asset?base=${encodeURIComponent(texPath)}&rel=sample_fig`, {
      headers: { 'X-Sidecar-Token': srv.token },
    });
    assert.equal(rAsset.status, 200, 'Extensionless LaTeX asset failed to resolve');
    assert.equal(rAsset.headers.get('content-security-policy'), 'sandbox');

    // 4. Out-of-band figure tag + block tag on .tex without mutating .tex
    const sha0 = readFileSync(texPath, 'utf8');
    const rFig = await fetch(`${srv.url}/api/figure-tags`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': srv.token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ mdPath: texPath, relSrc: 'sample_fig', status: 'todo', note: '调整 TeX 图宽', alt: 'Arch' }),
    });
    const figJson = await rFig.json();
    assert.equal(rFig.status, 200, JSON.stringify(figJson));
    assert.ok(figJson.byRel['sample_fig'] && figJson.byRel['sample_fig.svg'], 'Extensionless & full keys must both map');

    const rBlk = await fetch(`${srv.url}/api/block-tags`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': srv.token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ mdPath: texPath, rawText: 'Table~\\ref{tab:backends} summarizes the trade-off.', status: 'doing', note: '补充实验结论' }),
    });
    const blkJson = await rBlk.json();
    assert.equal(rBlk.status, 200, JSON.stringify(blkJson));
    assert.equal(Object.keys(blkJson.byAnchor).length, 1);
    assert.equal(readFileSync(texPath, 'utf8'), sha0, 'Tagging mutated .tex source!');
  } finally {
    await srv.close();
  }
  console.log('PASS [6] Native LaTeX (.tex) scan + extensionless \\includegraphics + out-of-band figure/block tags');
}

async function testHistoryVaultAndPreAiProtection(root) {
  const dataDir = join(root, 'hist_data');
  const workDir = join(root, 'hist_work');
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(workDir, { recursive: true });
  const mdPath = join(workDir, 'chapter_hist.md');
  const texPath = join(workDir, 'chapter_hist.tex');
  const v0 = '# 第一章\n\n初始基线段落。\n';
  const vUser = '# 第一章\n\n用户认真手改后的核心推导段落。\n';
  const vAi1 = '# 第一章\n\nAI 覆盖改写后的版本 1。\n';
  const vAi2 = '# 第一章\n\nAI 再次并发改写后的版本 2。\n';
  writeFileSync(mdPath, v0, 'utf8');
  writeFileSync(texPath, '\\section{Intro}\nOriginal LaTeX sentence.\n', 'utf8');

  const srv = await startServer({ port: 0, dataDir, token: 'hist_tok_777', registerRuntime: true });
  const hdr = { 'X-Sidecar-Token': srv.token, 'Content-Type': 'application/json' };
  try {
    // 1. Open creates baseline
    const rOpen = await (await fetch(`${srv.url}/api/file?path=${encodeURIComponent(mdPath)}`, { headers: hdr })).json();
    assert.equal(rOpen.ok, true);
    assert.equal(rOpen.historyCount, 1);

    // 2. User saves -> user_save
    const rSave = await (await fetch(`${srv.url}/api/file/save`, {
      method: 'POST', headers: hdr,
      body: JSON.stringify({ path: mdPath, content: vUser, baseHash: rOpen.contentHash }),
    })).json();
    assert.equal(rSave.ok, true);
    assert.equal(rSave.historyCount, 2);

    // 3. External AI overwrites disk -> /api/file/stat auto-pins user_before_ai + ai_edit
    writeFileSync(mdPath, vAi1, 'utf8');
    const rStat = await (await fetch(`${srv.url}/api/file/stat?path=${encodeURIComponent(mdPath)}`, { headers: hdr })).json();
    assert.equal(rStat.ok, true);
    assert.equal(rStat.historyCount, 3, `Expected 3 entries (baseline, user_before_ai, ai_edit), got ${rStat.historyCount}`);

    const h1 = await (await fetch(`${srv.url}/api/history?path=${encodeURIComponent(mdPath)}`, { headers: hdr })).json();
    const userSnap = h1.entries.find((e) => e.source === 'user_before_ai');
    const aiSnap = h1.entries.find((e) => e.source === 'ai_edit');
    assert.ok(userSnap && userSnap.pinned, 'user_before_ai must be pinned');
    assert.ok(aiSnap && aiSnap.pinned, 'ai_edit must be pinned');

    // 4. Diff check (prev & current)
    const dCur = await (await fetch(`${srv.url}/api/history/diff?path=${encodeURIComponent(mdPath)}&id=${encodeURIComponent(userSnap.id)}&compare=current`, { headers: hdr })).json();
    assert.equal(dCur.snapshotContent, vUser);
    assert.ok(dCur.hunks.length >= 1 && dCur.added >= 1 && dCur.removed >= 1, JSON.stringify(dCur));

    // 5. 409 conflict also captures AI disk update into history immediately
    writeFileSync(mdPath, vAi2, 'utf8');
    const r409 = await fetch(`${srv.url}/api/file/save`, {
      method: 'POST', headers: hdr,
      body: JSON.stringify({ path: mdPath, content: vUser + '冲突编辑\n', baseHash: rSave.contentHash }),
    });
    assert.equal(r409.status, 409);
    const j409 = await r409.json();
    assert.ok(j409.historyCount >= 4, `409 must preserve disk AI update in history, got ${j409.historyCount}`);

    // 6. Restore user_before_ai -> restores exact human text + creates restore_backup/restore
    const rRes = await (await fetch(`${srv.url}/api/history/restore`, {
      method: 'POST', headers: hdr,
      body: JSON.stringify({ path: mdPath, id: userSnap.id }),
    })).json();
    assert.equal(rRes.ok, true);
    assert.equal(readFileSync(mdPath, 'utf8'), vUser, 'Restore did not recover exact user text');
    const h2 = await (await fetch(`${srv.url}/api/history?path=${encodeURIComponent(mdPath)}`, { headers: hdr })).json();
    assert.equal(h2.entries[0].source, 'restore');
    assert.ok(h2.entries.some((e) => e.hash === j409.diskHash), 'Pre-restore AI version must remain recoverable');

    // 7. MCP create_snapshot (pre_ai) + list_history on .tex + security check on dataDir
    const mcpOut = await runMcpRaw(dataDir, [
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'create_snapshot', arguments: { file_path: texPath, source: 'pre_ai', note: 'AI润色前自动保底' } } }) + '\n',
      JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'list_history', arguments: { file_path: texPath } } }) + '\n',
    ]);
    assert.equal(mcpOut.code, 0, mcpOut.stderr);
    const [m1, m2] = mcpOut.stdout.trim().split(/\r?\n/).map((l) => JSON.parse(JSON.parse(l).result.content[0].text));
    assert.equal(m1.ok, true);
    assert.equal(m1.syncedLive, true);
    assert.equal(m1.entry.source, 'pre_ai');
    assert.equal(m2.count, 1);

    const rBad = await fetch(`${srv.url}/api/history?path=${encodeURIComponent(join(dataDir, 'state.json'))}`, { headers: hdr });
    assert.ok(rBad.status === 400 || rBad.status === 403, `History endpoint leaked dataDir: ${rBad.status}`);
  } finally {
    await srv.close();
  }
  console.log('PASS [7] Pre-AI auto-snapshot vault + 409 preservation + diff + safe restore + MCP pre_ai (.tex)');
}

async function main() {
  const root = mkdtempSync(join(tmpdir(), 'mdwp-composite-'));
  try {
    await testMcpChaosAndLock(root);
    await testSpecialCharsSecurityAndScan(root);
    await testCliAppCleanReuse(root);
    await testUnpackedVsixMockHost(root);
    await testSecurityHardeningAndBlockTags(root);
    await testLatexSupport(root);
    await testHistoryVaultAndPreAiProtection(root);
    console.log('ALL_COMPOSITE_SUITE_PASSED!');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('COMPOSITE_SUITE_FAILED:', err);
  process.exit(1);
});
