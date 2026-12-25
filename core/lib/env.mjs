import { randomBytes } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
export const CORE_DIR = resolve(__dirname, '..');
export const PUBLIC_DIR = join(CORE_DIR, 'public');
export const ENGINE_DIR = join(CORE_DIR, 'engine');

export function resolveDataDir(override = '') {
  const raw = String(override || process.env.MD_WORD_PREVIEW_DATA_DIR || '').trim();
  if (raw) return resolve(raw);
  return join(homedir(), '.md-word-preview');
}

export function resolveDataPaths(dataDir) {
  const root = resolve(dataDir);
  return {
    dataDir: root,
    presetsDir: join(root, 'presets'),
    cacheDir: join(root, 'cache'),
    statePath: join(root, 'state.json'),
    figureTagsPath: join(root, 'figure-tags.json'),
    blockTagsPath: join(root, 'block-tags.json'),
    bookmarksPath: join(root, 'bookmarks.json'),
    proposalsPath: join(root, 'proposals.json'),
    stagedAssetsDir: join(root, 'staged_assets'),
    historyDir: join(root, 'history'),
    runtimePath: join(root, 'runtime.json'),
  };
}

let cachedPythonMap = new Map();

function probePythonCandidate(command, prefixArgs = []) {
  try {
    const res = spawnSync(command, [...prefixArgs, '-c', 'import sys; print(sys.executable)'], {
      encoding: 'utf8',
      timeout: 4000,
      windowsHide: true,
    });
    if (res.status === 0 && res.stdout && res.stdout.trim()) {
      return { ok: true, command, prefixArgs, executable: res.stdout.trim() };
    }
  } catch {}
  return null;
}

export function detectPython(override = '') {
  const envPy = String(override || process.env.MD_WORD_PREVIEW_PYTHON || '').trim();
  const cacheKey = envPy || '__auto__';
  if (cachedPythonMap.has(cacheKey)) return cachedPythonMap.get(cacheKey);

  const candidates = envPy
    ? [[envPy, []]]
    : (process.platform === 'win32'
      ? [['python', []], ['py', ['-3']], ['python3', []]]
      : [['python3', []], ['python', []]]);

  for (const [cmd, args] of candidates) {
    const found = probePythonCandidate(cmd, args);
    if (found) {
      cachedPythonMap.set(cacheKey, found);
      return found;
    }
  }
  const missing = { ok: false, command: envPy || 'python', prefixArgs: [], executable: '' };
  return missing;
}

function probeCommandOk(cmd, args = ['--version']) {
  try {
    const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 4000, windowsHide: true });
    return r.status === 0;
  } catch {
    return false;
  }
}

export function detectSoffice() {
  const envBin = String(process.env.MD_WORD_PREVIEW_SOFFICE || '').trim();
  const candidates = [envBin, 'soffice', 'libreoffice'].filter(Boolean);
  if (process.platform === 'darwin') {
    candidates.push('/Applications/LibreOffice.app/Contents/MacOS/soffice');
  } else if (process.platform === 'win32') {
    candidates.push(
      'C:\\Program Files\\LibreOffice\\program\\soffice.exe',
      'C:\\Program Files (x86)\\LibreOffice\\program\\soffice.exe',
    );
  }
  for (const c of candidates) {
    if ((c.includes('/') || c.includes('\\')) && !existsSync(c)) continue;
    if (probeCommandOk(c, ['--version'])) return c;
  }
  return '';
}

export function detectTexEngine() {
  const envTex = String(process.env.MD_WORD_PREVIEW_TEX_ENGINE || '').trim();
  const candidates = (envTex && envTex !== 'auto' && envTex !== 'pandoc')
    ? [envTex]
    : ['xelatex', 'lualatex', 'pdflatex'];
  for (const c of candidates) {
    if (probeCommandOk(c, ['--version'])) return c;
  }
  return '';
}

export function detectCapabilities(pythonOverride = '') {
  const py = detectPython(pythonOverride);
  const pandoc = probeCommandOk('pandoc', ['--version']);
  const soffice = detectSoffice();
  const texEngine = detectTexEngine();
  let wordCom = false;
  let pymupdf = false;
  let lxml = false;

  if (py.ok) {
    const probeCode = [
      'import importlib.util, json, sys',
      'has_lxml = importlib.util.find_spec("lxml") is not None',
      'has_fitz = importlib.util.find_spec("fitz") is not None',
      'has_word = sys.platform == "win32" and importlib.util.find_spec("win32com") is not None',
      'print(json.dumps({"lxml": has_lxml, "pymupdf": has_fitz, "wordCom": has_word}))',
    ].join('; ');
    try {
      const r = spawnSync(py.command, [...py.prefixArgs, '-c', probeCode], {
        encoding: 'utf8', timeout: 5000, windowsHide: true,
      });
      if (r.status === 0 && r.stdout.trim()) {
        const parsed = JSON.parse(r.stdout.trim());
        lxml = Boolean(parsed.lxml);
        pymupdf = Boolean(parsed.pymupdf);
        wordCom = Boolean(parsed.wordCom);
      }
    } catch {}
  }

  const preferredRenderBackend = process.platform === 'win32'
    ? (wordCom ? 'word' : (soffice ? 'libreoffice' : 'none'))
    : (soffice ? 'libreoffice' : 'none');

  return {
    platform: process.platform,
    python: py.ok,
    pythonExecutable: py.executable,
    pandoc,
    lxml,
    pymupdf,
    wordCom,
    libreoffice: Boolean(soffice),
    sofficePath: soffice,
    texEngine,
    preferredRenderBackend,
    canRealRender: Boolean(py.ok && pymupdf && ((pandoc && preferredRenderBackend !== 'none') || texEngine)),
  };
}

export function isEntrypoint(importMetaUrl) {
  if (!process.argv[1]) return false;
  const norm = (p) => {
    let real;
    try { real = realpathSync(p); } catch { real = resolve(p); }
    return (process.platform === 'win32' || process.platform === 'darwin') ? real.toLowerCase() : real;
  };
  return norm(fileURLToPath(importMetaUrl)) === norm(process.argv[1]);
}

export function normalizeConnectHost(host = '127.0.0.1') {
  const h = String(host || '127.0.0.1').trim();
  if (!h || h === '0.0.0.0' || h === '::') return '127.0.0.1';
  if (h.includes(':') && !h.startsWith('[')) return `[${h}]`;
  return h;
}

export function atomicWriteFileSync(targetPath, content, encoding = 'utf8', { mode } = {}) {
  let abs = resolve(String(targetPath));
  let preserveMode = mode;
  try {
    if (existsSync(abs)) {
      abs = realpathSync(abs);
      if (preserveMode === undefined && process.platform !== 'win32') {
        preserveMode = statSync(abs).mode & 0o777;
      }
    }
  } catch {}
  mkdirSync(dirname(abs), { recursive: true });
  const tmp = `${abs}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    const writeOpts = preserveMode !== undefined ? { encoding, mode: preserveMode } : encoding;
    writeFileSync(tmp, content, writeOpts);
    let lastErr = null;
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        renameSync(tmp, abs);
        return;
      } catch (err) {
        lastErr = err;
        if (err && (err.code === 'EPERM' || err.code === 'EBUSY' || err.code === 'EACCES') && attempt < 3) {
          const sab = new Int32Array(new SharedArrayBuffer(4));
          Atomics.wait(sab, 0, 0, 25 * (attempt + 1));
          continue;
        }
        break;
      }
    }
    if (lastErr && lastErr.code === 'EXDEV') {
      copyFileSync(tmp, abs);
      return;
    }
    throw lastErr;
  } finally {
    try { if (existsSync(tmp)) rmSync(tmp, { force: true }); } catch {}
  }
}

export function openTargetWithSystem(target) {
  const raw = String(target || '').trim();
  if (!raw) return false;
  if (process.platform === 'win32') {
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', 'Start-Process -FilePath $env:MDWP_OPEN_TARGET'],
      { env: { ...process.env, MDWP_OPEN_TARGET: raw }, detached: true, stdio: 'ignore', windowsHide: true },
    );
    child.on('error', () => {});
    child.unref();
    return true;
  }
  const opener = process.platform === 'darwin' ? 'open' : 'xdg-open';
  const child = spawn(opener, [raw], { detached: true, stdio: 'ignore' });
  child.on('error', () => {});
  child.unref();
  return true;
}

export function openFileWithSystem(targetPath) {
  const abs = resolve(String(targetPath || ''));
  if (!existsSync(abs)) return false;
  return openTargetWithSystem(abs);
}
