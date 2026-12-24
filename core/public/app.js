(function () {
  const $ = (id) => document.getElementById(id);

  const state = {
    filePath: '',
    docKind: 'md',
    docxLockSpec: true,
    eol: '\n',
    mtimeMs: 0,
    contentHash: '',
    assetsStamp: '',
    tagsStamp: '',
    assetVersion: '',
    bootId: '',
    dirty: false,
    mode: 'welcome',
    presets: [],
    presetId: 'cn-thesis',
    capabilities: null,
    autoRefresh: true,
    rendering: false,
    zoomMode: 'fit',
    zoomPct: 100,
    blobUrls: [],
    toastTimer: null,
  };

  function getFetcher() {
    return window.sidecar && typeof window.sidecar.fetch === 'function'
      ? window.sidecar.fetch.bind(window.sidecar)
      : window.fetch.bind(window);
  }

  async function api(url, opts = {}) {
    const reqOpts = { ...opts };
    if (reqOpts.body !== undefined) {
      if (typeof reqOpts.body !== 'string') reqOpts.body = JSON.stringify(reqOpts.body);
      reqOpts.headers = { 'Content-Type': 'application/json', ...(reqOpts.headers || {}) };
    }
    const resp = await getFetcher()(url, reqOpts);
    const data = await resp.json().catch(() => ({ ok: false, error: `HTTP ${resp.status}` }));
    if (!resp.ok || data.ok === false) {
      const err = new Error(data.error || `请求失败 (${resp.status})`);
      err.status = resp.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  function isSameFilePath(a, b) {
    const sa = String(a || '').trim();
    const sb = String(b || '').trim();
    if (!sa || !sb) return false;
    const isCaseSensitive = state.capabilities && state.capabilities.platform === 'linux';
    return isCaseSensitive ? sa === sb : sa.toLowerCase() === sb.toLowerCase();
  }

  function findUniqueLineSlice(haystack, needle) {
    if (!needle.length) return -1;
    let found = -1;
    for (let i = 0; i <= haystack.length - needle.length; i++) {
      let ok = true;
      for (let j = 0; j < needle.length; j++) {
        if (haystack[i + j] !== needle[j]) { ok = false; break; }
      }
      if (ok) {
        if (found >= 0) return -1;
        found = i;
      }
    }
    return found;
  }

  function tryThreeWayMerge(baseText, localText, diskText) {
    const base = String(baseText ?? '');
    const local = String(localText ?? '');
    const disk = String(diskText ?? '');
    const bNorm = base.replace(/\r\n/g, '\n');
    const lNorm = local.replace(/\r\n/g, '\n');
    const dNorm = disk.replace(/\r\n/g, '\n');
    if (lNorm === bNorm || lNorm === dNorm) return { ok: true, merged: disk, hadLocalChanges: false };

    const eol = disk.includes('\r\n') ? '\r\n' : '\n';
    const bLines = bNorm.split('\n');
    const lLines = lNorm.split('\n');
    const dLines = dNorm.split('\n');

    let p = 0;
    while (p < bLines.length && p < lLines.length && bLines[p] === lLines[p]) p++;
    let s = 0;
    while (s < bLines.length - p && s < lLines.length - p && bLines[bLines.length - 1 - s] === lLines[lLines.length - 1 - s]) s++;

    const oldSlice = bLines.slice(p, bLines.length - s);
    const newSlice = lLines.slice(p, lLines.length - s);

    if (oldSlice.length > 0 && oldSlice.some((ln) => ln.trim().length > 0)) {
      if (findUniqueLineSlice(bLines, oldSlice) >= 0) {
        const idx = findUniqueLineSlice(dLines, oldSlice);
        if (idx >= 0) {
          const merged = [...dLines.slice(0, idx), ...newSlice, ...dLines.slice(idx + oldSlice.length)].join(eol);
          return { ok: true, merged, hadLocalChanges: true };
        }
      }
      // Fallback with ±1 line context when oldSlice itself wasn't unique in base
      const ctxStart = Math.max(0, p - 1);
      const ctxEnd = Math.min(bLines.length, bLines.length - s + 1);
      const ctxOld = bLines.slice(ctxStart, ctxEnd);
      const ctxNew = [...bLines.slice(ctxStart, p), ...newSlice, ...bLines.slice(bLines.length - s, ctxEnd)];
      if (findUniqueLineSlice(bLines, ctxOld) >= 0) {
        const idx = findUniqueLineSlice(dLines, ctxOld);
        if (idx >= 0) {
          const merged = [...dLines.slice(0, idx), ...ctxNew, ...dLines.slice(idx + ctxOld.length)].join(eol);
          return { ok: true, merged, hadLocalChanges: true };
        }
      }
    } else if (oldSlice.length === 0 && newSlice.length > 0) {
      const ctxBefore = [];
      for (let k = p - 1; k >= 0 && ctxBefore.length < 4; k--) {
        ctxBefore.unshift(bLines[k]);
        if (bLines[k].trim()) break;
      }
      const ctxAfter = [];
      for (let k = bLines.length - s; k < bLines.length && ctxAfter.length < 4; k++) {
        ctxAfter.push(bLines[k]);
        if (bLines[k].trim()) break;
      }
      const anchor = [...ctxBefore, ...ctxAfter];
      if (anchor.length > 0 && anchor.some((ln) => ln.trim().length > 0) && findUniqueLineSlice(bLines, anchor) >= 0) {
        const idx = findUniqueLineSlice(dLines, anchor);
        if (idx >= 0) {
          const insAt = idx + ctxBefore.length;
          const merged = [...dLines.slice(0, insAt), ...newSlice, ...dLines.slice(insAt)].join(eol);
          return { ok: true, merged, hadLocalChanges: true };
        }
      }
    }
    return { ok: false };
  }

  async function fetchBlobUrl(url) {
    const resp = await getFetcher()(url, { method: 'GET' });
    if (!resp.ok) throw new Error(`图片加载失败 (${resp.status})`);
    const objUrl = URL.createObjectURL(await resp.blob());
    state.blobUrls.push(objUrl);
    return objUrl;
  }

  function clearBlobUrls() {
    for (const u of state.blobUrls) URL.revokeObjectURL(u);
    state.blobUrls = [];
  }

  function toast(msg, isError = false) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.toggle('error', Boolean(isError));
    el.classList.remove('hidden');
    clearTimeout(state.toastTimer);
    if (!isError) {
      state.toastTimer = setTimeout(() => el.classList.add('hidden'), 2600);
    }
  }

  function baseName(p) {
    return String(p || '').split(/[\\/]/).pop() || '选择 Markdown 文件…';
  }

  let paperEditor = null;
  let historyPanel = null;

  async function fetchPaperAssetUrl(url) {
    const resp = await getFetcher()(url, { method: 'GET' });
    if (!resp.ok) throw new Error(`资源加载失败 (${resp.status})`);
    return URL.createObjectURL(await resp.blob());
  }

  function getActivePreset() {
    return state.presets.find((p) => p.id === state.presetId) || state.presets[0] || null;
  }

  function updateMeta() {
    const txt = $('mdEditor').value;
    const lines = txt ? txt.split(/\r?\n/).length : 0;
    const blocks = paperEditor ? paperEditor.getBlockCount() : 0;
    $('dirtyDot').classList.toggle('hidden', !state.dirty);
    $('editorPathFoot').textContent = state.filePath || '';
    const status = state.dirty ? ' · 未保存' : ' · 已保存';
    $('metaText').textContent = state.filePath ? `${txt.length} 字 · ${lines} 行${status}` : '';
    if ($('paperMetaText')) {
      $('paperMetaText').textContent = state.filePath ? `${txt.length} 字 · ${blocks} 块${status}` : '';
    }
  }

  function syncDocxUiBar() {
    const isDocx = state.docKind === 'docx';
    if ($('docxFormatBar')) $('docxFormatBar').classList.toggle('hidden', !isDocx);
    if ($('btnExportTex')) $('btnExportTex').classList.toggle('hidden', state.docKind !== 'md');
    if ($('mdEditor')) $('mdEditor').readOnly = isDocx;
    if ($('paperHintFoot')) {
      $('paperHintFoot').textContent = isDocx
        ? '点击任意段落/标题/表格原地改写（按所选学校规范锁定格式） · 公式/目录/域代码自动保护 · 改前自动进历史时光机'
        : '点击任意段落/公式/表格原地编辑 · Ctrl+S 保存 · 改完实时同步原文件';
    }
  }

  function setMode(mode) {
    if (state.mode === 'paper' && mode !== 'paper' && paperEditor) paperEditor.commitActive(false);
    state.mode = mode;
    $('welcomeView').classList.toggle('active', mode === 'welcome');
    $('paperView').classList.toggle('active', mode === 'paper');
    $('editorView').classList.toggle('active', mode === 'edit');
    $('previewView').classList.toggle('active', mode === 'preview');
    $('btnModePaper').classList.toggle('active', mode === 'paper');
    $('btnModeEdit').classList.toggle('active', mode === 'edit');
    $('btnModePreview').classList.toggle('active', mode === 'preview');
    if (mode === 'paper' && paperEditor && state.filePath && state.docKind !== 'docx') {
      paperEditor.syncFromSource(restoreEol($('mdEditor').value), { nextPath: state.filePath, preset: getActivePreset() });
      updateMeta();
    }
  }

  function renderPresetOptions() {
    const sel = $('presetSelect');
    sel.innerHTML = '';
    for (const p of state.presets) {
      const opt = document.createElement('option');
      opt.value = p.id;
      opt.textContent = p.kind === 'docx' ? `[Word模板] ${p.name}` : (p.kind === 'latex' ? `[LaTeX模板] ${p.name}` : p.name);
      opt.title = p.description || p.name;
      sel.appendChild(opt);
    }
    if (state.presets.some((p) => p.id === state.presetId)) sel.value = state.presetId;
    else if (state.presets[0]) { state.presetId = state.presets[0].id; sel.value = state.presetId; }
    const cur = state.presets.find((p) => p.id === state.presetId);
    $('btnDeletePreset').classList.toggle('hidden', !cur || cur.builtin);
  }

  let autoSaveTimer = null;
  let activeSavePromise = null;
  let queuedSavePromise = null;
  let saveQueued = false;
  let saveQueuedSilent = true;
  let saveQueuedKeepEditing = true;
  let lastSavedContent = '';
  let fileSessionSeq = 0;

  function draftKey(p) { return `wp_draft_v1::${String(p || '').toLowerCase()}`; }

  function saveShadowDraft(content) {
    if (!state.filePath) return;
    try {
      localStorage.setItem(draftKey(state.filePath), JSON.stringify({
        content, baseHash: state.contentHash || '', savedAt: Date.now(),
      }));
    } catch {}
  }

  function clearShadowDraft(p = state.filePath) {
    if (!p) return;
    try { localStorage.removeItem(draftKey(p)); } catch {}
  }

  function restoreEol(text) {
    const norm = String(text ?? '').replace(/\r\n/g, '\n');
    return state.eol === '\r\n' ? norm.replace(/\n/g, '\r\n') : norm;
  }

  function getLiveFullText() {
    if (state.mode === 'paper' && paperEditor) {
      return paperEditor.getLiveContent();
    }
    return restoreEol($('mdEditor').value);
  }

  function scheduleAutoSave(delay = 1000) {
    if (!state.filePath) return;
    saveShadowDraft(getLiveFullText());
    clearTimeout(autoSaveTimer);
    autoSaveTimer = setTimeout(() => {
      saveFile({ silent: true, keepEditing: true }).catch(() => {});
    }, delay);
  }

  function emergencyFlush() {
    if (!state.filePath || !state.dirty || activeSavePromise) return;
    const live = getLiveFullText();
    if (live === lastSavedContent) return;
    saveShadowDraft(live);
    const body = JSON.stringify({
      path: state.filePath,
      content: live,
      baseHash: state.contentHash || undefined,
    });
    if (body.length > 58000) return;
    try {
      getFetcher()('/api/file/save', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
        keepalive: true,
      }).catch(() => {});
    } catch {}
  }

  let openingFileTarget = '';

  async function openFile(filePath, autoPreview = false) {
    const p = String(filePath || '').trim();
    if (!p) return;
    if (openingFileTarget && isSameFilePath(openingFileTarget, p)) return;
    openingFileTarget = p;
    const mySeq = ++fileSessionSeq;
    conflictForceArmedUntil = 0;
    try {
      if (state.filePath && state.dirty && !isSameFilePath(state.filePath, p)) {
        await saveFile({ silent: true, keepEditing: false }).catch(() => {});
      }
      const data = await api(`/api/file?path=${encodeURIComponent(p)}`);
      if (mySeq !== fileSessionSeq) return;
    const isDocx = data.docKind === 'docx' || /\.docx$/i.test(data.path);
    let content = data.content || '';
    let recovered = false;
    let recoveredNeedsManualSave = false;
    if (!isDocx) {
      try {
        const rawDraft = localStorage.getItem(draftKey(data.path));
        if (rawDraft) {
          const d = JSON.parse(rawDraft);
          if (d && typeof d.content === 'string' && d.savedAt > data.mtimeMs + 100 && d.content !== data.content) {
            if (!d.baseHash || d.baseHash === data.contentHash) {
              content = d.content;
              recovered = true;
            } else {
              recoveredNeedsManualSave = true;
            }
          } else {
            clearShadowDraft(data.path);
          }
        }
      } catch {}
    }

    state.filePath = data.path;
    state.docKind = isDocx ? 'docx' : (data.docKind || (/\.tex$/i.test(data.path) ? 'tex' : 'md'));
    state.eol = content.includes('\r\n') ? '\r\n' : '\n';
    state.mtimeMs = data.mtimeMs;
    state.contentHash = data.contentHash || '';
    state.assetsStamp = data.assetsStamp || '';
    state.tagsStamp = data.tagsStamp || '';
    if (historyPanel && data.historyCount !== undefined) historyPanel.updateBadge(data.historyCount);
    if (data.bootId) state.bootId = data.bootId;
    if (data.assetVersion) state.assetVersion = data.assetVersion;
    state.dirty = recovered;
    lastSavedContent = data.content || '';
    $('filePathInput').value = data.path;
    $('fileNameLabel').textContent = baseName(data.path);
    $('fileNameLabel').title = data.path;
    $('mdEditor').value = content;
    $('pathInputBar').classList.add('hidden');
    syncDocxUiBar();
    if (paperEditor) {
      if (isDocx && data.docx) {
        paperEditor.syncFromDocx(data.docx, { nextPath: data.path, preset: getActivePreset() });
      } else {
        paperEditor.syncFromSource(content, { nextPath: data.path, preset: getActivePreset() });
      }
      loadFigureTagsForFile(data.path, mySeq).catch(() => {});
      loadBlockTagsForFile(data.path, mySeq).catch(() => {});
    }
    updateMeta();
    if (recovered) {
      await saveFile({ silent: true, keepEditing: true }).catch(() => {});
      toast('已自动恢复上次未落盘改动并保存');
    } else if (recoveredNeedsManualSave) {
      clearShadowDraft(data.path);
      toast('磁盘文件已被外部更新，已加载最新磁盘版本以防覆盖');
    }
    if (window.parent && window.parent !== window) {
      try { window.parent.postMessage({ type: 'mdwp:file-opened', path: data.path }, '*'); } catch {}
    }
    if (window.sidecar && window.sidecar.ui && typeof window.sidecar.ui.setTabTitle === 'function') {
      try { window.sidecar.ui.setTabTitle(`${baseName(data.path)} · 论文预览`); } catch {}
    }
    if (autoPreview || state.mode === 'preview') {
      await renderPreview(false);
    } else if (state.mode === 'edit') {
      setMode('edit');
      if (!recovered) toast(`已打开 ${baseName(data.path)}`);
    } else {
      setMode('paper');
      if (!recovered) toast(`已打开 ${baseName(data.path)}（已开启自动保存，点击段落即可编辑）`);
    }
    } finally {
      if (isSameFilePath(openingFileTarget, p)) openingFileTarget = '';
    }
  }

  let conflictForceArmedUntil = 0;

  async function saveFile({ silent = false, keepEditing = false, force = false } = {}) {
    if (!state.filePath) { if (!silent) toast('请先打开一个文档文件', true); return false; }
    if (state.docKind === 'docx') {
      if (paperEditor && paperEditor.isEditing()) paperEditor.commitActive(false);
      else if (!silent) toast('Word 改动已实时原子写入原 .docx');
      return true;
    }
    clearTimeout(autoSaveTimer);
    if (!keepEditing && paperEditor && paperEditor.isEditing()) {
      paperEditor.commitActive(false, { skipAutoSave: true });
    }
    if (activeSavePromise) {
      saveQueued = true;
      if (!silent) saveQueuedSilent = false;
      if (!keepEditing) saveQueuedKeepEditing = false;
      if (!queuedSavePromise) {
        queuedSavePromise = activeSavePromise.catch(() => false).then(() => {
          const nextSilent = saveQueuedSilent;
          const nextKeep = saveQueuedKeepEditing;
          saveQueued = false;
          saveQueuedSilent = true;
          saveQueuedKeepEditing = true;
          queuedSavePromise = null;
          return saveFile({ silent: nextSilent, keepEditing: nextKeep }).catch(() => false);
        });
      }
      return queuedSavePromise;
    }
    const targetPath = state.filePath;
    const mySeq = fileSessionSeq;
    const contentToSave = getLiveFullText();
    if (state.mode !== 'edit') $('mdEditor').value = contentToSave;
    const allowForce = force || (!silent && Date.now() < conflictForceArmedUntil);
    const runSave = async () => {
      try {
        let data;
        let finalContent = contentToSave;
        let mergedExternal = false;
        try {
          data = await api('/api/file/save', {
            method: 'POST',
            body: {
              path: targetPath,
              content: contentToSave,
              baseHash: (!allowForce && state.contentHash) ? state.contentHash : undefined,
              force: allowForce,
            },
          });
        } catch (err) {
          if (err.status === 409 && err.data && err.data.conflict && typeof err.data.diskContent === 'string') {
            if (historyPanel && err.data.historyCount !== undefined) historyPanel.updateBadge(err.data.historyCount);
            const m = tryThreeWayMerge(lastSavedContent, contentToSave, err.data.diskContent);
            if (m.ok) {
              finalContent = m.merged;
              data = await api('/api/file/save', {
                method: 'POST',
                body: { path: targetPath, content: finalContent, baseHash: err.data.diskHash },
              });
              mergedExternal = true;
            } else {
              saveShadowDraft(contentToSave);
              conflictForceArmedUntil = Date.now() + 6000;
              toast('检测到 AI 同时改了当前段落：草稿已保底保存，6 秒内再按 Ctrl+S 可保留您的版本', true);
              return false;
            }
          } else {
            throw err;
          }
        }
        if (mySeq !== fileSessionSeq || !isSameFilePath(targetPath, state.filePath)) return true;
        conflictForceArmedUntil = 0;
        state.mtimeMs = data.mtimeMs;
        state.contentHash = data.contentHash || state.contentHash;
        if (historyPanel && data.historyCount !== undefined) historyPanel.updateBadge(data.historyCount);
        if (data.assetsStamp) {
          const imgChanged = Boolean(state.assetsStamp && data.assetsStamp !== state.assetsStamp);
          state.assetsStamp = data.assetsStamp;
          if (imgChanged && paperEditor) paperEditor.refreshImages();
        }
        lastSavedContent = finalContent;
        const nowLive = getLiveFullText();
        const typedDuringSave = nowLive !== contentToSave;
        if (mergedExternal) {
          state.eol = finalContent.includes('\r\n') ? '\r\n' : '\n';
          let displayText = finalContent;
          if (typedDuringSave) {
            const re = tryThreeWayMerge(contentToSave, nowLive, finalContent);
            if (re.ok) {
              displayText = re.merged;
              state.dirty = true;
              scheduleAutoSave(400);
            }
          }
          $('mdEditor').value = displayText;
          if (paperEditor) {
            paperEditor.syncFromSource(displayText, { nextPath: state.filePath, preset: getActivePreset(), highlightChanges: true });
          }
        }
        if (!typedDuringSave && getLiveFullText() === finalContent) {
          state.dirty = false;
          clearShadowDraft();
        } else {
          state.dirty = true;
        }
        updateMeta();
        if (mergedExternal) toast('已自动合并 AI 最新更新并保存您的修改');
        else if (!silent) toast('已保存到原文件');
        return true;
      } finally {
        activeSavePromise = null;
      }
    };
    activeSavePromise = runSave();
    return activeSavePromise;
  }

  let docxPatchChain = Promise.resolve();
  let docxPatchBusy = 0;

  function handleDocxPatch(req) {
    const job = docxPatchChain.then(() => runDocxPatchNow(req));
    docxPatchChain = job.catch(() => {});
    return job;
  }

  async function runDocxPatchNow(req) {
    if (!state.filePath || state.docKind !== 'docx') return;
    const targetPath = state.filePath;
    const mySeq = fileSessionSeq;
    docxPatchBusy++;
    try {
      let curHash = state.contentHash;
      if (req.op === 'insert_after' && req.updateCurrent) {
        const pre = await api('/api/docx/patch', {
          method: 'POST',
          body: {
            path: targetPath, baseHash: curHash, op: 'update', bodyIndex: req.bodyIndex,
            text: req.updateCurrent.text, role: req.updateCurrent.role,
            presetId: state.presetId, enforceSpec: state.docxLockSpec,
          },
        });
        curHash = pre.contentHash || curHash;
      }
      const res = await api('/api/docx/patch', {
        method: 'POST',
        body: {
          path: targetPath, baseHash: curHash, op: req.op || 'update', bodyIndex: req.bodyIndex,
          text: req.text, rows: req.rows, role: req.role || '',
          presetId: state.presetId, enforceSpec: state.docxLockSpec,
        },
      });
      if (mySeq !== fileSessionSeq || !isSameFilePath(targetPath, state.filePath)) return;
      state.mtimeMs = res.mtimeMs;
      state.contentHash = res.contentHash || '';
      state.assetsStamp = res.assetsStamp || state.assetsStamp;
      lastSavedContent = res.content || '';
      $('mdEditor').value = res.content || '';
      if (historyPanel && res.historyCount !== undefined) historyPanel.updateBadge(res.historyCount);
      if (paperEditor && res.docx) {
        paperEditor.syncFromDocx(res.docx, {
          nextPath: targetPath, preset: getActivePreset(),
          reopenBodyIndex: req.reopenNext ? (req.bodyIndex + 1) : -1,
        });
        loadFigureTagsForFile(targetPath, mySeq).catch(() => {});
        loadBlockTagsForFile(targetPath, mySeq).catch(() => {});
      }
      updateMeta();
      const opLabel = req.op === 'delete' ? '已删除该块' : (req.op === 'insert_after' ? '已按当前格式插入新段' : '已无损写回原 .docx');
      toast(opLabel);
    } catch (err) {
      if (err.status === 409) {
        toast('检测到外部或 AI 刚更新了 .docx，已刷新最新版本（原版已在历史时光机备份）', true);
        openFile(targetPath, false).catch(() => {});
      } else {
        toast(`保存 Word 失败: ${err.message}`, true);
      }
    } finally {
      docxPatchBusy = Math.max(0, docxPatchBusy - 1);
    }
  }

  async function applyCurrentSpecToDocx() {
    if (!state.filePath || state.docKind !== 'docx') return;
    if (paperEditor && paperEditor.isEditing()) paperEditor.commitActive(false);
    await docxPatchChain.catch(() => {});
    const preset = getActivePreset();
    toast(`正在按「${(preset && preset.name) || '当前规范'}」无损排版全篇 Word…`);
    docxPatchBusy++;
    try {
      const res = await api('/api/docx/apply-spec', {
        method: 'POST',
        body: { path: state.filePath, baseHash: state.contentHash || undefined, presetId: state.presetId },
      });
      state.mtimeMs = res.mtimeMs;
      state.contentHash = res.contentHash || '';
      state.assetsStamp = res.assetsStamp || state.assetsStamp;
      lastSavedContent = res.content || '';
      $('mdEditor').value = res.content || '';
      if (historyPanel && res.historyCount !== undefined) historyPanel.updateBadge(res.historyCount);
      if (paperEditor && res.docx) {
        paperEditor.syncFromDocx(res.docx, { nextPath: state.filePath, preset: getActivePreset(), highlightChanges: true });
      }
      updateMeta();
      toast(`已按「${res.presetName}」排版 ${res.formattedParagraphs || 0} 段 / ${res.formattedTables || 0} 表（原版已自动备份至历史）`);
    } catch (err) {
      toast(`套用格式失败: ${err.message}`, true);
    } finally {
      docxPatchBusy = Math.max(0, docxPatchBusy - 1);
    }
  }

  async function extractCurrentDocxSpec() {
    if (!state.filePath || state.docKind !== 'docx') return;
    toast('正在从当前 Word 提取页边距、字体与标题规范…');
    try {
      const res = await api('/api/docx/extract-spec', {
        method: 'POST',
        body: { path: state.filePath, saveAsPreset: true },
      });
      if (res.presets) state.presets = res.presets;
      if (res.preset) state.presetId = res.preset.id;
      renderPresetOptions();
      if (paperEditor) paperEditor.applyPreset(getActivePreset());
      toast(`已提取并切换为规范「${res.preset ? res.preset.name : ''}」`);
    } catch (err) {
      toast(`提取规范失败: ${err.message}`, true);
    }
  }

  function applyZoom() {
    $('zoomLabel').textContent = state.zoomMode === 'fit' ? '适宽' : `${state.zoomPct}%`;
    document.querySelectorAll('.page-img').forEach((img) => {
      img.style.width = state.zoomMode === 'fit'
        ? 'min(100%, 760px)'
        : `${Math.round(760 * (state.zoomPct / 100))}px`;
    });
  }

  function getBackendLabel() {
    const b = state.capabilities && state.capabilities.preferredRenderBackend;
    if (b === 'libreoffice') return 'LibreOffice';
    if (b === 'word') return 'Microsoft Word';
    return 'Word / LibreOffice';
  }

  function showSkeleton() {
    $('floatingBar').classList.add('hidden');
    $('pagesContainer').innerHTML = `
      <div class="skeleton-page">
        <div class="sk-line sk-title"></div>
        <div class="sk-line sk-sub"></div>
        <div class="sk-line"></div>
        <div class="sk-line"></div>
        <div class="sk-line sk-short"></div>
        <div class="sk-line sk-sub"></div>
        <div class="sk-line"></div>
        <div class="sk-line"></div>
        <div class="sk-hint">正在调用本机 ${getBackendLabel()} 渲染论文排版…</div>
      </div>`;
  }

  async function renderPreview(force = false) {
    if (!state.filePath) { toast('请先选择一个 .md 文件', true); return; }
    if (state.rendering) return;
    state.rendering = true;
    setMode('preview');
    $('btnModePreview').disabled = true;
    showSkeleton();

    try {
      if (state.dirty) {
        const savedOk = await saveFile({ silent: true, keepEditing: false });
        if (!savedOk) {
          state.rendering = false;
          $('btnModePreview').disabled = false;
          return;
        }
      }
      const res = await api('/api/render', {
        method: 'POST',
        body: {
          path: state.filePath,
          presetId: state.presetId,
          dpi: 150,
          force,
        },
      });
      clearBlobUrls();
      const box = $('pagesContainer');
      box.innerHTML = '';

      for (const pg of res.pages) {
        const card = document.createElement('div');
        card.className = 'page-card';
        const img = document.createElement('img');
        img.className = 'page-img';
        img.alt = `第 ${pg.page} 页`;
        const badge = document.createElement('div');
        badge.className = 'page-badge';
        badge.textContent = `${pg.page} / ${res.page_count}`;
        card.appendChild(img);
        card.appendChild(badge);
        box.appendChild(card);

        const imgUrl = `/api/page?cacheKey=${encodeURIComponent(res.cacheKey)}&file=${encodeURIComponent(pg.file)}`;
        fetchBlobUrl(imgUrl).then((u) => { img.src = u; }).catch(() => { img.alt = '图片加载失败'; });
      }
      applyZoom();
      const tag = res.cached ? '缓存' : `${(res.timings_ms.total / 1000).toFixed(1)}s`;
      $('pageSummary').textContent = `共 ${res.page_count} 页 · ${tag}`;
      $('floatingBar').classList.remove('hidden');
      toast(`Word 渲染完成（共 ${res.page_count} 页，${tag}）`);
    } catch (err) {
      const box = $('pagesContainer');
      box.innerHTML = '';
      const card = document.createElement('div');
      card.className = 'welcome-card';
      const h3 = document.createElement('h3');
      h3.textContent = '渲染未成功';
      const p = document.createElement('p');
      p.textContent = String(err && err.message ? err.message : err);
      card.appendChild(h3);
      card.appendChild(p);
      box.appendChild(card);
      toast(`渲染失败: ${err.message}`, true);
    } finally {
      state.rendering = false;
      $('btnModePreview').disabled = false;
    }
  }

  async function doExportTex() {
    if (!state.filePath || state.docKind !== 'md') return toast('仅 Markdown 文件支持一键导出为 .tex', true);
    if (state.dirty) {
      const savedOk = await saveFile({ silent: true, keepEditing: false });
      if (!savedOk) return;
    }
    toast('正在按当前期刊模板（或默认规范）导出 .tex…');
    try {
      const res = await api('/api/export-tex', {
        method: 'POST',
        body: { path: state.filePath, presetId: state.presetId },
      });
      toast(`已导出 ${baseName(res.tex_path)}（模板：${res.used_template}）`);
    } catch (err) {
      toast(`导出 .tex 失败: ${err.message}`, true);
    }
  }

  async function doExport(openInWord) {
    if (!state.filePath) return toast('请先打开一个 .md 文件', true);
    if (state.dirty) {
      const savedOk = await saveFile({ silent: true, keepEditing: false });
      if (!savedOk) return;
    }
    toast(openInWord ? '正在生成并在 Word 中打开…' : '正在导出 .docx…');
    try {
      const res = await api('/api/export', {
        method: 'POST',
        body: {
          path: state.filePath,
          presetId: state.presetId,
          openInWord,
        },
      });
      updateMeta();
      toast(openInWord ? `已在 Word 打开 ${baseName(res.docx_path)}` : `已导出 ${res.docx_path}`);
    } catch (err) {
      toast(`导出失败: ${err.message}`, true);
    }
  }

  let syncingExternal = false;
  let reloadScheduled = false;
  let lastConflictDiskHash = '';

  async function syncExternalChanges() {
    if (syncingExternal || reloadScheduled || state.rendering || activeSavePromise || openingFileTarget || docxPatchBusy > 0) return;
    syncingExternal = true;
    const mySeq = fileSessionSeq;
    const targetPath = state.filePath;
    try {
      const st = targetPath
        ? await api(`/api/file/stat?path=${encodeURIComponent(targetPath)}`)
        : await api('/health');
      if (mySeq !== fileSessionSeq || !isSameFilePath(targetPath, state.filePath)) return;

      if ((state.bootId && st.bootId && st.bootId !== state.bootId) ||
          (state.assetVersion && st.assetVersion && st.assetVersion !== state.assetVersion)) {
        if (state.filePath && (state.dirty || (paperEditor && paperEditor.isEditing()))) {
          const ok = await saveFile({ silent: true, keepEditing: false }).catch(() => false);
          if (!ok) return;
        }
        reloadScheduled = true;
        toast('检测到侧栏插件已更新，已自动保存并正在刷新…');
        setTimeout(() => location.reload(), 260);
        return;
      }

      if (!state.autoRefresh || !state.filePath || !st.exists) return;

      if (historyPanel && st.historyCount !== undefined) historyPanel.updateBadge(st.historyCount);

      if (st.tagsStamp !== undefined && st.tagsStamp !== state.tagsStamp) {
        state.tagsStamp = st.tagsStamp;
        loadFigureTagsForFile(state.filePath, mySeq).catch(() => {});
        loadBlockTagsForFile(state.filePath, mySeq).catch(() => {});
      }

      const mdChanged = Boolean(
        (st.contentHash && state.contentHash && st.contentHash !== state.contentHash) ||
        (!state.contentHash && st.mtimeMs && Math.abs(st.mtimeMs - state.mtimeMs) > 50)
      );
      if (mdChanged) {
        clearTimeout(autoSaveTimer);
        const f = await api(`/api/file?path=${encodeURIComponent(targetPath)}`);
        if (mySeq !== fileSessionSeq || !isSameFilePath(targetPath, state.filePath)) return;
        if (state.docKind === 'docx' || f.docKind === 'docx') {
          if (paperEditor && paperEditor.isEditing()) {
            if (lastConflictDiskHash !== f.contentHash) {
              lastConflictDiskHash = f.contentHash || '';
              toast('检测到外部或 AI 更新了 .docx：当前编辑不会被强行覆盖（历史版本已自动备份）', true);
            }
            return;
          }
          state.mtimeMs = f.mtimeMs;
          state.contentHash = f.contentHash || '';
          state.assetsStamp = f.assetsStamp || state.assetsStamp;
          state.tagsStamp = f.tagsStamp || state.tagsStamp;
          if (historyPanel && f.historyCount !== undefined) {
            historyPanel.updateBadge(f.historyCount);
            if (historyPanel.isOpen && historyPanel.isOpen()) historyPanel.reload().catch(() => {});
          }
          lastSavedContent = f.content || '';
          lastConflictDiskHash = '';
          $('mdEditor').value = f.content || '';
          if (paperEditor && f.docx) {
            paperEditor.syncFromDocx(f.docx, { nextPath: state.filePath, preset: getActivePreset(), highlightChanges: true });
          }
          loadFigureTagsForFile(state.filePath, mySeq).catch(() => {});
          loadBlockTagsForFile(state.filePath, mySeq).catch(() => {});
          updateMeta();
          if (state.mode === 'preview') await renderPreview(false);
          else toast('已自动同步 AI / 外部最新 Word 修改');
          return;
        }
        const hasLocal = state.dirty || (paperEditor && paperEditor.isEditing() && getLiveFullText() !== lastSavedContent);
        if (!hasLocal) {
          state.mtimeMs = f.mtimeMs;
          state.eol = f.content.includes('\r\n') ? '\r\n' : '\n';
          state.contentHash = f.contentHash || '';
          state.assetsStamp = f.assetsStamp || state.assetsStamp;
          state.tagsStamp = f.tagsStamp || state.tagsStamp;
          if (historyPanel && f.historyCount !== undefined) {
            historyPanel.updateBadge(f.historyCount);
            if (historyPanel.isOpen && historyPanel.isOpen()) historyPanel.reload().catch(() => {});
          }
          lastSavedContent = f.content;
          lastConflictDiskHash = '';
          clearShadowDraft();
          $('mdEditor').value = f.content;
          if (paperEditor) {
            if (f.docKind === 'docx' && f.docx) {
              paperEditor.syncFromDocx(f.docx, { nextPath: state.filePath, preset: getActivePreset(), highlightChanges: true });
            } else {
              paperEditor.syncFromSource(f.content, { nextPath: state.filePath, preset: getActivePreset(), highlightChanges: true });
              paperEditor.refreshImages();
            }
          }
          loadFigureTagsForFile(state.filePath, mySeq).catch(() => {});
          loadBlockTagsForFile(state.filePath, mySeq).catch(() => {});
          updateMeta();
          if (state.mode === 'preview') await renderPreview(false);
          else toast('已自动同步 AI / 外部最新修改');
        } else {
          const live = getLiveFullText();
          const m = tryThreeWayMerge(lastSavedContent, live, f.content);
          if (m.ok) {
            state.contentHash = f.contentHash || '';
            state.eol = m.merged.includes('\r\n') ? '\r\n' : '\n';
            if (m.hadLocalChanges) {
              const saved = await api('/api/file/save', {
                method: 'POST',
                body: { path: targetPath, content: m.merged, baseHash: f.contentHash },
              });
              if (mySeq !== fileSessionSeq || !isSameFilePath(targetPath, state.filePath)) return;
              state.mtimeMs = saved.mtimeMs;
              state.contentHash = saved.contentHash || '';
              state.assetsStamp = saved.assetsStamp || state.assetsStamp;
            } else {
              state.mtimeMs = f.mtimeMs;
            }
            lastSavedContent = m.merged;
            lastConflictDiskHash = '';
            const nowLive = getLiveFullText();
            if (nowLive === live) {
              state.dirty = false;
              clearShadowDraft();
              $('mdEditor').value = m.merged;
              if (paperEditor) {
                paperEditor.syncFromSource(m.merged, { nextPath: state.filePath, preset: getActivePreset(), highlightChanges: true });
              }
            } else {
              const re = tryThreeWayMerge(live, nowLive, m.merged);
              const nextDisplay = re.ok ? re.merged : m.merged;
              $('mdEditor').value = nextDisplay;
              if (paperEditor) {
                paperEditor.syncFromSource(nextDisplay, { nextPath: state.filePath, preset: getActivePreset(), highlightChanges: true });
              }
              state.dirty = re.ok;
              if (re.ok) scheduleAutoSave(500);
            }
            updateMeta();
            toast(m.hadLocalChanges ? '已同步 AI 更新并自动保存您的修改' : '已自动同步 AI / 外部最新修改');
          } else if (lastConflictDiskHash !== f.contentHash) {
            lastConflictDiskHash = f.contentHash || '';
            conflictForceArmedUntil = Date.now() + 6000;
            saveShadowDraft(live);
            toast('AI 修改了您正在编辑的段落：草稿已保底保存，6 秒内按 Ctrl+S 可保留您的版本', true);
          }
        }
        return;
      }

      if (st.assetsStamp !== undefined && st.assetsStamp !== state.assetsStamp) {
        state.assetsStamp = st.assetsStamp;
        if (paperEditor) paperEditor.refreshImages();
        if (state.mode === 'preview') await renderPreview(false);
        else toast('已自动刷新更新后的插图');
      }
    } catch {} finally {
      syncingExternal = false;
    }
  }

  setInterval(syncExternalChanges, 1200);
  window.addEventListener('focus', () => { syncExternalChanges(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) syncExternalChanges(); });

  function setSelectVal(id, val) {
    const sel = $(id);
    const s = String(val);
    if (!Array.from(sel.options).some((o) => o.value === s)) {
      const opt = document.createElement('option');
      opt.value = s;
      opt.textContent = `${s}pt`;
      sel.appendChild(opt);
    }
    sel.value = s;
  }

  async function loadRecentFiles() {
    try {
      const res = await api('/api/files');
      const top = (res.files || []).slice(0, 5);
      if (!top.length) return;
      $('recentSection').classList.remove('hidden');
      const box = $('recentList');
      box.innerHTML = '';
      for (const f of top) {
        const el = document.createElement('div');
        el.className = 'recent-item';
        const rn = document.createElement('div');
        rn.className = 'rname';
        rn.textContent = String(f.name || '');
        const rp = document.createElement('div');
        rp.className = 'rpath';
        rp.textContent = String(f.path || '');
        el.appendChild(rn);
        el.appendChild(rp);
        el.onclick = () => openFile(f.path, false).catch((e) => toast(e.message, true));
        box.appendChild(el);
      }
    } catch {}
  }

  async function loadFileList() {
    const root = $('scanRootInput').value.trim();
    const q = $('fileSearchInput').value.trim();
    const list = $('fileList');
    list.innerHTML = '<div class="file-item"><div class="fpath">正在扫描…</div></div>';
    try {
      const qs = new URLSearchParams();
      if (root) qs.set('root', root);
      if (q) qs.set('q', q);
      const res = await api(`/api/files?${qs.toString()}`);
      list.innerHTML = '';
      if (!res.files.length) {
        list.innerHTML = '<div class="file-item"><div class="fpath">未找到 .md 文件，请尝试更换扫描目录</div></div>';
        return;
      }
      for (const f of res.files) {
        const div = document.createElement('div');
        div.className = 'file-item';
        const d = new Date(f.mtimeMs).toLocaleString('zh-CN', { hour12: false });
        const fn = document.createElement('div');
        fn.className = 'fname';
        fn.textContent = String(f.name || '');
        const fp = document.createElement('div');
        fp.className = 'fpath';
        fp.textContent = `${f.path} · ${d}`;
        div.appendChild(fn);
        div.appendChild(fp);
        div.onclick = async () => {
          $('fileModal').classList.add('hidden');
          await openFile(f.path, false);
        };
        list.appendChild(div);
      }
    } catch (err) {
      list.innerHTML = '';
      const item = document.createElement('div');
      item.className = 'file-item';
      const fp = document.createElement('div');
      fp.className = 'fpath';
      fp.textContent = `扫描失败: ${err && err.message ? err.message : err}`;
      item.appendChild(fp);
      list.appendChild(item);
    }
  }

  function fillSpecForm(spec) {
    if (!spec) return;
    setSelectVal('pBodyCn', spec.body_font_cn || 'SimSun');
    setSelectVal('pBodyEn', spec.body_font_en || 'Times New Roman');
    setSelectVal('pBodySz', spec.body_size_pt ?? 12);
    $('pIndent').value = spec.first_line_indent_chars ?? 2;
    $('pLineType').value = spec.line_spacing_type || 'multiple';
    $('pLineVal').value = spec.line_spacing_val ?? 1.5;
    $('pMarT').value = spec.margin_top_cm ?? 2.54;
    $('pMarB').value = spec.margin_bottom_cm ?? 2.54;
    $('pMarL').value = spec.margin_left_cm ?? 3.17;
    $('pMarR').value = spec.margin_right_cm ?? 3.17;
    if (spec.h1) { setSelectVal('pH1Fn', spec.h1.font_cn || 'SimHei'); setSelectVal('pH1Sz', spec.h1.size_pt ?? 16); $('pH1Al').value = spec.h1.align || 'center'; }
    if (spec.h2) { setSelectVal('pH2Fn', spec.h2.font_cn || 'SimHei'); setSelectVal('pH2Sz', spec.h2.size_pt ?? 14); $('pH2Al').value = spec.h2.align || 'left'; }
    if (spec.h3) { setSelectVal('pH3Fn', spec.h3.font_cn || 'SimHei'); setSelectVal('pH3Sz', spec.h3.size_pt ?? 12); $('pH3Al').value = spec.h3.align || 'left'; }
    $('pHeader').value = spec.header_text || '';
    $('pThreeLine').checked = spec.three_line_table !== false;
    $('pPageNum').checked = spec.page_number !== false;
  }

  function readSpecForm() {
    const bodyEn = $('pBodyEn').value;
    const name = $('specName').value.trim() || `自定义格式_${new Date().toLocaleTimeString('zh-CN', { hour12: false }).replace(/:/g, '')}`;
    return {
      name,
      description: $('specRawText').value.trim().slice(0, 80) || '自定义文字格式要求预设',
      margin_top_cm: Number($('pMarT').value) || 2.54,
      margin_bottom_cm: Number($('pMarB').value) || 2.54,
      margin_left_cm: Number($('pMarL').value) || 3.17,
      margin_right_cm: Number($('pMarR').value) || 3.17,
      body_font_cn: $('pBodyCn').value,
      body_font_en: bodyEn,
      body_size_pt: Number($('pBodySz').value) || 12,
      line_spacing_type: $('pLineType').value,
      line_spacing_val: Number($('pLineVal').value) || 1.5,
      first_line_indent_chars: Number($('pIndent').value) || 0,
      space_before_pt: 0, space_after_pt: 0,
      h1: { font_cn: $('pH1Fn').value, font_en: bodyEn, size_pt: Number($('pH1Sz').value) || 16, bold: true, align: $('pH1Al').value, space_before_pt: 18, space_after_pt: 12 },
      h2: { font_cn: $('pH2Fn').value, font_en: bodyEn, size_pt: Number($('pH2Sz').value) || 14, bold: true, align: $('pH2Al').value, space_before_pt: 12, space_after_pt: 6 },
      h3: { font_cn: $('pH3Fn').value, font_en: bodyEn, size_pt: Number($('pH3Sz').value) || 12, bold: true, align: $('pH3Al').value, space_before_pt: 6, space_after_pt: 4 },
      three_line_table: $('pThreeLine').checked,
      table_size_pt: 10.5,
      page_number: $('pPageNum').checked,
      header_text: $('pHeader').value.trim(),
    };
  }

  function fileToBase64(file) {
    return new Promise((resolveP, rejectP) => {
      const r = new FileReader();
      r.onload = () => resolveP(String(r.result || '').split(',')[1] || '');
      r.onerror = rejectP;
      r.readAsDataURL(file);
    });
  }

  function openFormatModal() {
    const cur = state.presets.find((p) => p.id === state.presetId);
    if (cur && cur.kind === 'spec') fillSpecForm(cur);
    $('parseNotes').classList.add('hidden');
    $('formatModal').classList.remove('hidden');
  }

  function bindEvents() {
    $('btnModePaper').onclick = () => { if (state.filePath) setMode('paper'); else toast('请先选择一个 .md 文件'); };
    $('btnModeEdit').onclick = () => { if (state.filePath) setMode('edit'); else toast('请先选择一个 .md 文件'); };
    $('btnModePreview').onclick = () => { if (paperEditor && paperEditor.isEditing()) paperEditor.commitActive(false); renderPreview(false); };
    $('btnForceRender').onclick = () => renderPreview(true);
    $('btnSave').onclick = () => saveFile().catch((e) => toast(e.message, true));
    if ($('btnHistory')) $('btnHistory').onclick = () => historyPanel && historyPanel.open();
    if ($('chkDocxLockSpec')) $('chkDocxLockSpec').onchange = () => { state.docxLockSpec = Boolean($('chkDocxLockSpec').checked); };
    if ($('btnDocxApplySpec')) $('btnDocxApplySpec').onclick = () => applyCurrentSpecToDocx();
    if ($('btnDocxExtractSpec')) $('btnDocxExtractSpec').onclick = () => extractCurrentDocxSpec();
    $('btnExportDocx').onclick = () => doExport(false);
    if ($('btnExportTex')) $('btnExportTex').onclick = () => doExportTex();
    $('btnOpenWord').onclick = () => doExport(true);

    $('btnTogglePathEdit').onclick = () => {
      $('pathInputBar').classList.toggle('hidden');
      if (!$('pathInputBar').classList.contains('hidden')) $('filePathInput').focus();
    };
    $('btnClosePathBar').onclick = () => $('pathInputBar').classList.add('hidden');
    $('btnOpenPath').onclick = () => openFile($('filePathInput').value, false).catch((e) => toast(e.message, true));
    $('filePathInput').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') openFile($('filePathInput').value, false).catch((err) => toast(err.message, true));
    });

    $('btnPickFile').onclick = () => { $('fileModal').classList.remove('hidden'); loadFileList(); };
    $('btnWelcomePick').onclick = () => { $('fileModal').classList.remove('hidden'); loadFileList(); };
    $('btnWelcomeImport').onclick = openFormatModal;
    $('btnImportFormat').onclick = openFormatModal;
    $('btnScanFiles').onclick = () => loadFileList();
    $('fileSearchInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') loadFileList(); });

    $('mdEditor').addEventListener('input', () => { state.dirty = true; updateMeta(); scheduleAutoSave(1000); });
    $('mdEditor').addEventListener('keydown', (e) => {
      if (e.key === 'Tab') {
        e.preventDefault();
        const el = e.target;
        const s = el.selectionStart;
        el.value = el.value.slice(0, s) + '  ' + el.value.slice(el.selectionEnd);
        el.selectionStart = el.selectionEnd = s + 2;
        state.dirty = true;
        updateMeta();
        scheduleAutoSave(1000);
      }
    });

    window.addEventListener('blur', () => {
      if (state.dirty && !activeSavePromise) saveFile({ silent: true, keepEditing: true }).catch(() => emergencyFlush());
    });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden && state.dirty && !activeSavePromise) {
        saveFile({ silent: true, keepEditing: true }).catch(() => emergencyFlush());
      }
    });
    window.addEventListener('pagehide', emergencyFlush);
    window.addEventListener('beforeunload', emergencyFlush);

    document.addEventListener('keydown', (e) => {
      const inEditable = Boolean(e.target && e.target.closest && e.target.closest('input, textarea, [contenteditable="true"]'));
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        saveFile().then((ok) => { if (ok && state.autoRefresh && state.mode === 'preview') renderPreview(false); });
      } else if (((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'r') || e.key === 'F5') {
        if ((state.dirty || activeSavePromise) && state.filePath) {
          e.preventDefault();
          saveFile({ silent: true, keepEditing: true }).finally(() => location.reload());
        }
      } else if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key === 'Enter') {
        e.preventDefault();
        if (paperEditor && paperEditor.isEditing()) paperEditor.commitActive(false);
        renderPreview(false);
      } else if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && state.mode !== 'paper') {
        e.preventDefault();
        renderPreview(false);
      } else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'z' && !inEditable && state.mode === 'paper' && paperEditor && !paperEditor.isEditing()) {
        if (paperEditor.undo()) { e.preventDefault(); toast('已撤销上一次段落修改'); }
      } else if (e.key === 'Escape') {
        $('fileModal').classList.add('hidden');
        $('formatModal').classList.add('hidden');
        if (historyPanel) historyPanel.close();
        if (paperEditor && paperEditor.closeTagEditors) paperEditor.closeTagEditors();
      }
    });

    $('presetSelect').onchange = async () => {
      state.presetId = $('presetSelect').value;
      renderPresetOptions();
      if (paperEditor) paperEditor.applyPreset(getActivePreset());
      await api('/api/state', { method: 'POST', body: { lastPresetId: state.presetId } }).catch(() => {});
      if (state.mode === 'preview' && state.filePath) renderPreview(false);
    };

    $('chkAutoRefresh').onchange = () => {
      state.autoRefresh = $('chkAutoRefresh').checked;
      api('/api/state', { method: 'POST', body: { autoRefresh: state.autoRefresh } }).catch(() => {});
    };

    $('btnZoomFit').onclick = () => { state.zoomMode = 'fit'; applyZoom(); };
    $('btnZoomOut').onclick = () => { state.zoomMode = 'pct'; state.zoomPct = Math.max(50, state.zoomPct - 15); applyZoom(); };
    $('btnZoomIn').onclick = () => { state.zoomMode = 'pct'; state.zoomPct = Math.min(200, state.zoomPct + 15); applyZoom(); };

    document.querySelectorAll('[data-close]').forEach((b) => {
      b.onclick = () => $(b.dataset.close).classList.add('hidden');
    });
    document.querySelectorAll('.modal').forEach((m) => {
      m.addEventListener('click', (e) => { if (e.target === m) m.classList.add('hidden'); });
    });

    const switchFormatTab = (mode) => {
      $('tabSpecMode').classList.toggle('active', mode === 'spec');
      $('tabDocxMode').classList.toggle('active', mode === 'docx');
      if ($('tabLatexMode')) $('tabLatexMode').classList.toggle('active', mode === 'latex');
      $('panelSpecMode').classList.toggle('hidden', mode !== 'spec');
      $('panelDocxMode').classList.toggle('hidden', mode !== 'docx');
      if ($('panelLatexMode')) $('panelLatexMode').classList.toggle('hidden', mode !== 'latex');
    };
    $('tabSpecMode').onclick = () => switchFormatTab('spec');
    $('tabDocxMode').onclick = () => switchFormatTab('docx');
    if ($('tabLatexMode')) $('tabLatexMode').onclick = () => switchFormatTab('latex');

    $('btnFillSample').onclick = () => {
      $('specName').value = '工科硕士论文规范（示例）';
      $('specRawText').value = '页边距：上下2.54cm，左右3.17cm\n正文：小四宋体，英文Times New Roman，固定值20磅，首行缩进2字符\n一级标题：三号黑体加粗居中，段前18磅段后12磅\n二级标题：四号黑体加粗左对齐；三级标题：小四黑体加粗\n表格采用三线表，五号宋体，显示页码';
      $('btnParseSpec').click();
    };

    $('specTextFile').onchange = async (e) => {
      const f = e.target.files && e.target.files[0];
      if (!f) return;
      $('specRawText').value = await f.text();
      if (!$('specName').value.trim()) $('specName').value = f.name.replace(/\.[^.]+$/, '');
      $('btnParseSpec').click();
    };

    $('btnParseSpec').onclick = async () => {
      try {
        const res = await api('/api/presets/parse', { method: 'POST', body: { text: $('specRawText').value } });
        fillSpecForm(res.spec);
        $('parseNotes').textContent = '已识别：' + (res.matched_notes || []).join(' ｜ ');
        $('parseNotes').classList.remove('hidden');
      } catch (err) { toast(`识别失败: ${err.message}`, true); }
    };

    $('btnSaveSpecPreset').onclick = async () => {
      try {
        toast('正在生成 Word 格式模板…');
        const res = await api('/api/presets/save-spec', { method: 'POST', body: { spec: readSpecForm() } });
        state.presets = res.presets;
        state.presetId = res.preset.id;
        renderPresetOptions();
        $('formatModal').classList.add('hidden');
        toast(`已保存格式预设「${res.preset.name}」`);
        if (state.filePath && state.mode === 'preview') renderPreview(false);
      } catch (err) { toast(`保存失败: ${err.message}`, true); }
    };

    $('btnSaveDocxPreset').onclick = async () => {
      try {
        const file = $('docxFileUpload').files && $('docxFileUpload').files[0];
        const sourcePath = $('docxPathInput').value.trim();
        const name = $('docxPresetName').value.trim() || (file ? file.name.replace(/\.docx$/i, '') : '');
        const base64Data = file ? await fileToBase64(file) : '';
        const res = await api('/api/presets/import-docx', {
          method: 'POST',
          body: { name, description: $('docxPresetDesc').value.trim(), sourcePath, base64Data },
        });
        state.presets = res.presets;
        state.presetId = res.preset.id;
        renderPresetOptions();
        if (paperEditor) paperEditor.applyPreset(getActivePreset());
        $('formatModal').classList.add('hidden');
        const notes = res.preset && Array.isArray(res.preset.matched_notes) && res.preset.matched_notes.length
          ? `（已提取：${res.preset.matched_notes.slice(0, 2).join(' · ')}）` : '';
        toast(`已导入 Word 模板「${res.preset.name}」${notes}`);
        if (state.filePath && state.mode === 'preview') renderPreview(false);
      } catch (err) { toast(`导入失败: ${err.message}`, true); }
    };

    if ($('btnSaveLatexPreset')) {
      $('btnSaveLatexPreset').onclick = async () => {
        try {
          const file = $('latexFileUpload').files && $('latexFileUpload').files[0];
          const sourcePath = $('latexPathInput').value.trim();
          const name = $('latexPresetName').value.trim() || (file ? file.name.replace(/\.[^.]+$/, '') : '');
          const base64Data = file ? await fileToBase64(file) : '';
          const res = await api('/api/presets/import-latex', {
            method: 'POST',
            body: {
              name,
              description: $('latexPresetDesc').value.trim(),
              sourcePath,
              fileName: file ? file.name : '',
              base64Data,
            },
          });
          state.presets = res.presets;
          state.presetId = res.preset.id;
          renderPresetOptions();
          if (paperEditor) paperEditor.applyPreset(getActivePreset());
          $('formatModal').classList.add('hidden');
          const notes = res.preset && Array.isArray(res.preset.matched_notes) && res.preset.matched_notes.length
            ? `（${res.preset.matched_notes.slice(0, 2).join(' · ')}）` : '';
          toast(`已导入 LaTeX 期刊模板「${res.preset.name}」${notes}`);
        } catch (err) { toast(`导入 LaTeX 模板失败: ${err.message}`, true); }
      };
    }

    let presetDelArmed = false;
    let presetDelTimer = null;
    $('btnDeletePreset').onclick = async () => {
      const cur = state.presets.find((p) => p.id === state.presetId);
      if (!cur || cur.builtin) return;
      if (!presetDelArmed) {
        presetDelArmed = true;
        toast(`再次点击删除按钮以确认删除预设「${cur.name}」`);
        clearTimeout(presetDelTimer);
        presetDelTimer = setTimeout(() => { presetDelArmed = false; }, 3200);
        return;
      }
      presetDelArmed = false;
      clearTimeout(presetDelTimer);
      const res = await api('/api/presets/delete', { method: 'POST', body: { id: cur.id } });
      state.presets = res.presets;
      state.presetId = state.presets[0] ? state.presets[0].id : 'cn-thesis';
      renderPresetOptions();
      toast(`已删除预设「${cur.name}」`);
    };
  }

  function bindDragAndDrop() {
    let draggingInsideEditor = false;
    let dragDepth = 0;

    $('mdEditor').addEventListener('dragstart', () => { draggingInsideEditor = true; });
    document.addEventListener('dragend', () => {
      draggingInsideEditor = false;
      dragDepth = 0;
      $('dropOverlay').classList.add('hidden');
    });
    window.addEventListener('blur', () => {
      dragDepth = 0;
      $('dropOverlay').classList.add('hidden');
    });

    function showOverlay(e) {
      const types = Array.from((e.dataTransfer && e.dataTransfer.types) || []);
      const isDocx = types.some((t) => /docx/i.test(t));
      $('dropTitle').textContent = isDocx ? '松开鼠标，导入为 Word 格式模板' : '松开鼠标，立即打开并开始编辑';
      $('dropOverlay').classList.remove('hidden');
    }

    window.addEventListener('dragenter', (e) => {
      if (draggingInsideEditor) return;
      e.preventDefault();
      dragDepth++;
      showOverlay(e);
    }, true);

    window.addEventListener('dragover', (e) => {
      if (draggingInsideEditor) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    }, true);

    window.addEventListener('dragleave', (e) => {
      if (draggingInsideEditor) return;
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) $('dropOverlay').classList.add('hidden');
    }, true);

    window.addEventListener('drop', async (e) => {
      if (draggingInsideEditor) return;
      e.preventDefault();
      e.stopPropagation();
      dragDepth = 0;
      $('dropOverlay').classList.add('hidden');

      const dt = e.dataTransfer;
      if (!dt) return;

      const candidates = [];
      const types = Array.from(dt.types || []);
      for (const t of types) {
        if (t === 'Files') continue;
        try {
          const val = dt.getData(t);
          if (!val) continue;
          if (t === 'text/html') {
            const hrefs = val.match(/href=["']([^"']+)["']/gi) || [];
            for (const h of hrefs) candidates.push(h.replace(/^href=["']|["']$/gi, ''));
            const plain = val.replace(/<[^>]+>/g, ' ').trim();
            if (plain) candidates.push(plain);
          } else {
            for (const ln of val.split(/\r?\n/)) {
              if (ln.trim()) candidates.push(ln.trim());
            }
          }
        } catch {}
      }

      const file = dt.files && dt.files[0] ? dt.files[0] : null;
      if (file && file.path) candidates.unshift(file.path);

      try {
        const isDocxFile = (file && /\.docx$/i.test(file.name)) ||
          candidates.some((c) => /\.docx(?:[#?].*)?$/i.test(c));
        const formatModalOpen = Boolean($('formatModal') && !$('formatModal').classList.contains('hidden'));

        if (isDocxFile && formatModalOpen) {
          openFormatModal();
          $('tabDocxMode').click();
          if (file) {
            $('docxPresetName').value = file.name.replace(/\.docx$/i, '');
            if (file.path) {
              $('docxPathInput').value = file.path;
              toast('已填入拖入的 Word 模板路径，点击「导入为模板预设」即可');
            } else {
              const b64 = await fileToBase64(file);
              const res = await api('/api/presets/import-docx', {
                method: 'POST',
                body: { name: file.name.replace(/\.docx$/i, ''), description: '通过拖放导入的 Word 模板', base64Data: b64 },
              });
              state.presets = res.presets;
              state.presetId = res.preset.id;
              renderPresetOptions();
              $('formatModal').classList.add('hidden');
              toast(`已直接导入 Word 模板「${res.preset.name}」`);
            }
          } else {
            const res = await api('/api/file/resolve', { method: 'POST', body: { candidates } });
            $('docxPathInput').value = res.path;
            $('docxPresetName').value = baseName(res.path).replace(/\.docx$/i, '');
            toast('已识别拖入的 Word 模板，确认名称后点击导入');
          }
          return;
        }

        if (state.dirty) {
          await saveFile({ silent: true, keepEditing: false });
        }

        let resolvedPath = '';
        try {
          const res = await api('/api/file/resolve', {
            method: 'POST',
            body: {
              candidates,
              fileName: file ? file.name : '',
              fileSize: file ? file.size : 0,
              lastModified: file ? file.lastModified : 0,
            },
          });
          resolvedPath = res.path || '';
        } catch (resolveErr) {
          if (file && /\.(md|markdown|tex|txt)$/i.test(file.name)) {
            const txt = await file.text();
            state.filePath = '';
            state.dirty = true;
            $('fileNameLabel').textContent = `${file.name} (未绑定路径)`;
            $('mdEditor').value = txt;
            setMode('edit');
            updateMeta();
            $('mdEditor').focus();
            toast('已读取文件内容（拖放未携带原路径，可点右上角编辑路径绑定保存）');
            return;
          }
          throw resolveErr;
        }

        if (resolvedPath) {
          await openFile(resolvedPath, false);
          if (state.mode === 'edit') $('mdEditor').focus();
        }
      } catch (err) {
        toast(`无法打开拖入内容: ${err.message}`, true);
      }
    }, true);
  }

  async function loadFigureTagsForFile(mdPath, expectedSeq = fileSessionSeq) {
    if (!mdPath || !paperEditor) return;
    const res = await api(`/api/figure-tags?file=${encodeURIComponent(mdPath)}`);
    if (expectedSeq !== fileSessionSeq || !isSameFilePath(mdPath, state.filePath)) return;
    paperEditor.setFigureTags(res.byRel || {});
  }

  async function saveFigureTagItem(payload) {
    try {
      const res = await api('/api/figure-tags', { method: 'POST', body: payload });
      if (res && res.tagsStamp) state.tagsStamp = res.tagsStamp;
      toast(payload.status === 'none' ? '已清除图片标签' : '已保存图片修改标签（不改 .md）');
      return res.byRel || {};
    } catch (err) {
      toast(`保存标签失败: ${err.message}`, true);
      return null;
    }
  }

  async function loadBlockTagsForFile(mdPath, expectedSeq = fileSessionSeq) {
    if (!mdPath || !paperEditor) return;
    const res = await api(`/api/block-tags?file=${encodeURIComponent(mdPath)}`);
    if (expectedSeq !== fileSessionSeq || !isSameFilePath(mdPath, state.filePath)) return;
    paperEditor.setBlockTags(res.byAnchor || {});
  }

  async function saveBlockTagItem(payload) {
    try {
      const res = await api('/api/block-tags', { method: 'POST', body: payload });
      if (res && res.tagsStamp) state.tagsStamp = res.tagsStamp;
      toast(payload.status === 'none' ? '已清除段落标签' : '已保存段落修改标签（不改 .md）');
      return res.byAnchor || {};
    } catch (err) {
      toast(`保存段落标签失败: ${err.message}`, true);
      return null;
    }
  }

  async function copyTextSafe(text) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch {}
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch {
      return false;
    }
  }

  function resolveClientToken() {
    if (window.__WORD_PREVIEW_TOKEN__) return String(window.__WORD_PREVIEW_TOKEN__);
    const inj = window.__ANTIGRAVITY_SIDECAR_CONFIG__;
    if (inj && typeof inj.token === 'string' && inj.token) return inj.token;
    try {
      const q = new URLSearchParams(window.__ANTIGRAVITY_SIDECAR_SEARCH__ || window.location.search || '');
      return q.get('token') || '';
    } catch { return ''; }
  }

  function connectEventStream() {
    if (typeof EventSource === 'undefined') return;
    const tok = resolveClientToken();
    const qs = tok ? `?token=${encodeURIComponent(tok)}` : '';
    let es = null;
    try {
      es = new EventSource(`/api/events${qs}`);
      es.addEventListener('open-file', (ev) => {
        try {
          const payload = JSON.parse(ev.data || '{}');
          if (payload.path && !isSameFilePath(payload.path, state.filePath)) {
            openFile(payload.path, false).catch((e) => toast(`切换文件失败: ${e.message}`, true));
          }
        } catch {}
      });
      es.addEventListener('figure-tags-updated', () => {
        if (state.filePath) loadFigureTagsForFile(state.filePath).catch(() => {});
      });
      es.addEventListener('block-tags-updated', () => {
        if (state.filePath) loadBlockTagsForFile(state.filePath).catch(() => {});
      });
      es.addEventListener('history-updated', (ev) => {
        try {
          const payload = JSON.parse(ev.data || '{}');
          if (!state.filePath || !payload.path || !isSameFilePath(payload.path, state.filePath)) return;
          if (historyPanel && payload.count !== undefined) historyPanel.updateBadge(payload.count);
          if (historyPanel && historyPanel.isOpen && historyPanel.isOpen()) historyPanel.reload().catch(() => {});
        } catch {}
      });
      es.addEventListener('docx-updated', (ev) => {
        try {
          const payload = JSON.parse(ev.data || '{}');
          if (!state.filePath || !payload.path || !isSameFilePath(payload.path, state.filePath)) return;
          if (payload.contentHash && payload.contentHash === state.contentHash) return;
          syncExternalChanges();
        } catch {}
      });
    } catch {}
  }

  function bindHostMessages() {
    window.addEventListener('message', (e) => {
      const msg = e && e.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'mdwp:open-file' && msg.path) {
        if (!isSameFilePath(msg.path, state.filePath)) {
          openFile(msg.path, false).catch((err) => toast(`打开文件失败: ${err.message}`, true));
        }
      } else if (msg.type === 'mdwp:refresh-tags' && state.filePath) {
        loadFigureTagsForFile(state.filePath).catch(() => {});
        loadBlockTagsForFile(state.filePath).catch(() => {});
      }
    });
  }

  async function init() {
    if (window.PaperEditor) {
      paperEditor = window.PaperEditor.createPaperEditor({
        container: $('paperCanvas'),
        sheetEl: $('paperSheet'),
        headerEl: $('paperHeader'),
        pageBadgeEl: $('paperPageBadge'),
        fetchBlobUrl: fetchPaperAssetUrl,
        onTextChange: (nextText, meta) => {
          $('mdEditor').value = nextText;
          state.dirty = true;
          updateMeta();
          if (meta && meta.immediateSave) {
            saveShadowDraft(nextText);
            saveFile({ silent: true, keepEditing: false }).catch(() => {});
          } else {
            scheduleAutoSave(800);
          }
        },
        onLiveInput: () => {
          state.dirty = true;
          updateMeta();
          scheduleAutoSave(1000);
        },
        onSaveRequest: () => saveFile().catch((e) => toast(e.message, true)),
        onSaveFigureTag: (payload) => saveFigureTagItem(payload),
        onSaveBlockTag: (payload) => saveBlockTagItem(payload),
        onDocxPatch: (req) => handleDocxPatch(req),
        onReadOnlyNotice: (msg) => toast(msg || '该 Word 原生对象受保护（只读）'),
        onCopyPrompt: async (promptTxt, count) => {
          const ok = await copyTextSafe(promptTxt);
          toast(ok ? `已复制 ${count} 处待改标注清单，可直接粘贴到 AI 对话` : '复制失败，请检查剪贴板权限', !ok);
        },
      });
    }
    if (window.HistoryPanel) {
      historyPanel = window.HistoryPanel.createHistoryPanel({
        api,
        toast,
        copyText: copyTextSafe,
        getFilePath: () => state.filePath,
        ensureSaved: () => (state.dirty ? saveFile({ silent: true, keepEditing: false }) : Promise.resolve(true)),
        onRestored: (res) => {
          state.mtimeMs = res.mtimeMs;
          state.eol = String(res.content || '').includes('\r\n') ? '\r\n' : '\n';
          state.contentHash = res.contentHash || '';
          state.assetsStamp = res.assetsStamp || state.assetsStamp;
          if (res.historyCount !== undefined) historyPanel.updateBadge(res.historyCount);
          lastSavedContent = res.content || '';
          lastConflictDiskHash = '';
          state.dirty = false;
          clearShadowDraft();
          $('mdEditor').value = res.content || '';
          if (paperEditor) {
            if (res.docx) {
              paperEditor.syncFromDocx(res.docx, { nextPath: state.filePath, preset: getActivePreset(), highlightChanges: true });
            } else {
              paperEditor.syncFromSource(res.content, { nextPath: state.filePath, preset: getActivePreset(), highlightChanges: true });
            }
          }
          updateMeta();
          if (state.mode === 'preview') renderPreview(false);
        },
      });
    }
    bindEvents();
    bindDragAndDrop();
    bindHostMessages();
    connectEventStream();
    try {
      const boot = await api('/api/bootstrap');
      state.presets = boot.presets || [];
      state.capabilities = boot.capabilities || null;
      state.presetId = (boot.state && boot.state.lastPresetId) || (state.presets[0] && state.presets[0].id) || 'cn-thesis';
      state.autoRefresh = boot.state && typeof boot.state.autoRefresh === 'boolean' ? boot.state.autoRefresh : true;
      state.bootId = boot.bootId || '';
      state.assetVersion = boot.assetVersion || '';
      $('chkAutoRefresh').checked = state.autoRefresh;
      renderPresetOptions();
      const queryFile = new URLSearchParams(window.location.search || '').get('file') || '';
      const targetFile = queryFile || (boot.state && boot.state.lastFile) || boot.initialFile || '';
      if (targetFile) {
        await openFile(targetFile, false).catch(() => { setMode('welcome'); loadRecentFiles(); });
      } else {
        setMode('welcome');
        loadRecentFiles();
      }
    } catch (err) {
      toast(`初始化失败: ${err.message}`, true);
    }
  }

  init();
})();
