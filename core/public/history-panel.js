(function () {
  const $ = (id) => document.getElementById(id);

  function fmtTime(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso).slice(0, 19);
    const pad = (n) => String(n).padStart(2, '0');
    return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  }

  function sourceClass(src) {
    if (src === 'user_before_ai' || src === 'pre_ai') return 'hist-tag-preai';
    if (src === 'user_save') return 'hist-tag-user';
    if (src === 'ai_edit') return 'hist-tag-ai';
    if (src === 'manual') return 'hist-tag-manual';
    return 'hist-tag-sys';
  }

  function makeEl(tag, cls, text) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text !== undefined && text !== null) el.textContent = String(text);
    return el;
  }

  function createHistoryPanel(opts) {
    const { api, toast, copyText, getFilePath, ensureSaved, onRestored, onCountChange } = opts;
    let entries = [];
    let currentHash = '';
    let selectedId = '';
    let compareMode = 'prev';
    let currentDiff = null;
    let restoreArmedId = '';
    let restoreArmTimer = null;
    let selectSeq = 0;

    function clearRestoreArm() {
      restoreArmedId = '';
      clearTimeout(restoreArmTimer);
      const btn = $('btnRestoreSnap');
      if (btn) {
        btn.textContent = '恢复此版本';
        btn.classList.remove('btn-danger-armed');
      }
    }

    function updateBadge(count) {
      const el = $('historyBadge');
      if (!el) return;
      const n = Number(count) || 0;
      el.textContent = String(n);
      el.classList.toggle('hidden', n <= 0);
      if (onCountChange) onCountChange(n);
    }

    function isOpen() {
      const m = $('historyModal');
      return Boolean(m && !m.classList.contains('hidden'));
    }

    function setEmpty(box, msg) {
      if (!box) return;
      box.textContent = '';
      box.appendChild(makeEl('div', 'hist-empty', msg));
    }

    function renderList() {
      const box = $('historyList');
      if (!box) return;
      if (!entries.length) { setEmpty(box, '暂无历史版本快照'); return; }
      const frag = document.createDocumentFragment();
      for (const e of entries) {
        const item = makeEl('button', `hist-item${e.id === selectedId ? ' active' : ''}`);
        item.type = 'button';
        item.dataset.id = String(e.id || '');

        const top = makeEl('div', 'hist-item-top');
        top.appendChild(makeEl('span', `hist-tag ${sourceClass(e.source)}`, e.label || e.source));
        if (currentHash && e.hash === currentHash) top.appendChild(makeEl('span', 'hist-cur-pill', '当前'));
        item.appendChild(top);

        const meta = makeEl('div', 'hist-item-meta');
        meta.appendChild(makeEl('span', '', fmtTime(e.updatedAt || e.createdAt)));
        if (e.added || e.removed) {
          const st = makeEl('span', 'hist-stat');
          st.appendChild(makeEl('span', 'st-add', `+${Number(e.added) || 0}`));
          st.appendChild(document.createTextNode(' '));
          st.appendChild(makeEl('span', 'st-del', `-${Number(e.removed) || 0}`));
          meta.appendChild(st);
        }
        item.appendChild(meta);
        if (e.note) item.appendChild(makeEl('div', 'hist-note', e.note));
        item.onclick = () => selectEntry(e.id);
        frag.appendChild(item);
      }
      box.textContent = '';
      box.appendChild(frag);
    }

    function renderDiff(diffData) {
      currentDiff = diffData;
      const metaEl = $('historyDiffMeta');
      const bodyEl = $('historyDiffBody');
      const restoreBtn = $('btnRestoreSnap');
      const copyBtn = $('btnCopySnapText');
      if (!diffData || !bodyEl) return;

      const isSameAsCur = Boolean(currentHash && diffData.entry && diffData.entry.hash === currentHash);
      if (metaEl) {
        metaEl.textContent = `${diffData.compareLabel || ''} · +${Number(diffData.added) || 0} / -${Number(diffData.removed) || 0} 行`;
      }
      if (restoreBtn) restoreBtn.disabled = isSameAsCur;
      if (copyBtn) copyBtn.disabled = false;

      if (!diffData.hunks || !diffData.hunks.length) {
        setEmpty(bodyEl, '与对比目标内容完全一致（0 行差异）');
        return;
      }
      const frag = document.createDocumentFragment();
      for (const h of diffData.hunks) {
        frag.appendChild(makeEl('div', 'diff-hunk-head', `@@ 第 ${Number(h.oldStart) || 1} 行 → 第 ${Number(h.newStart) || 1} 行 @@`));
        for (const ln of h.lines || []) {
          const cls = ln.type === 'add' ? 'diff-add' : (ln.type === 'del' ? 'diff-del' : 'diff-eq');
          const sign = ln.type === 'add' ? '+' : (ln.type === 'del' ? '-' : ' ');
          const num = ln.newLine ?? ln.oldLine ?? '';
          const row = makeEl('div', `diff-line ${cls}`);
          row.appendChild(makeEl('span', 'diff-ln', num));
          row.appendChild(makeEl('span', 'diff-sign', sign));
          row.appendChild(makeEl('span', 'diff-txt', ln.text ?? ''));
          frag.appendChild(row);
        }
      }
      bodyEl.textContent = '';
      bodyEl.appendChild(frag);
    }

    async function selectEntry(id) {
      selectedId = id;
      const mySeq = ++selectSeq;
      clearRestoreArm();
      renderList();
      const fp = getFilePath();
      if (!fp || !id) return;
      const bodyEl = $('historyDiffBody');
      setEmpty(bodyEl, '正在计算差异…');
      try {
        const res = await api(`/api/history/diff?path=${encodeURIComponent(fp)}&id=${encodeURIComponent(id)}&compare=${encodeURIComponent(compareMode)}`);
        if (mySeq !== selectSeq) return;
        renderDiff(res);
      } catch (err) {
        if (mySeq !== selectSeq) return;
        setEmpty(bodyEl, `加载差异失败：${err.message || err}`);
      }
    }

    async function loadList(keepSelected = false) {
      const fp = getFilePath();
      if (!fp) return;
      const res = await api(`/api/history?path=${encodeURIComponent(fp)}`);
      entries = res.entries || [];
      currentHash = res.currentHash || '';
      updateBadge(res.count || entries.length);
      if ($('historyFileTitle')) $('historyFileTitle').textContent = fp.split(/[\\/]/).pop() || fp;
      if (!keepSelected || !entries.some((e) => e.id === selectedId)) {
        selectedId = entries[0] ? entries[0].id : '';
      }
      renderList();
      if (selectedId) await selectEntry(selectedId);
      else setEmpty($('historyDiffBody'), '暂无历史快照');
    }

    async function open() {
      const fp = getFilePath();
      if (!fp) { toast('请先打开一个 Markdown、LaTeX 或 Word 文件', true); return; }
      clearRestoreArm();
      entries = [];
      selectedId = '';
      currentDiff = null;
      if ($('historyFileTitle')) $('historyFileTitle').textContent = fp.split(/[\\/]/).pop() || fp;
      setEmpty($('historyList'), '正在加载历史快照…');
      setEmpty($('historyDiffBody'), '请选择左侧历史版本查看差异');
      if ($('historyDiffMeta')) $('historyDiffMeta').textContent = '';
      if ($('btnRestoreSnap')) $('btnRestoreSnap').disabled = true;
      if ($('btnCopySnapText')) $('btnCopySnapText').disabled = true;
      const m = $('historyModal');
      if (m) m.classList.remove('hidden');
      try { await loadList(false); } catch (err) { toast(`加载历史失败: ${err.message}`, true); }
    }

    function close() {
      clearRestoreArm();
      const m = $('historyModal');
      if (m) m.classList.add('hidden');
    }

    function bindUi() {
      const btnPrev = $('btnDiffPrev');
      const btnCur = $('btnDiffCurrent');
      if (btnPrev && btnCur) {
        btnPrev.onclick = () => {
          compareMode = 'prev';
          btnPrev.classList.add('active');
          btnCur.classList.remove('active');
          if (selectedId) selectEntry(selectedId);
        };
        btnCur.onclick = () => {
          compareMode = 'current';
          btnCur.classList.add('active');
          btnPrev.classList.remove('active');
          if (selectedId) selectEntry(selectedId);
        };
      }
      const btnSnap = $('btnTakeSnapshot');
      if (btnSnap) {
        btnSnap.onclick = async () => {
          const fp = getFilePath();
          if (!fp) return;
          try {
            if (ensureSaved) await ensureSaved();
            const note = ($('historyNoteInput')?.value || '').trim();
            await api('/api/history/snapshot', { method: 'POST', body: { path: fp, source: 'manual', note } });
            if ($('historyNoteInput')) $('historyNoteInput').value = '';
            await loadList(false);
            toast('已保存当前版本的手动快照');
          } catch (err) { toast(`保存快照失败: ${err.message}`, true); }
        };
      }
      const btnCopy = $('btnCopySnapText');
      if (btnCopy) {
        btnCopy.onclick = async () => {
          if (!currentDiff || typeof currentDiff.snapshotContent !== 'string') return;
          const ok = await copyText(currentDiff.snapshotContent);
          toast(ok ? '已复制该历史版本全文' : '复制失败', !ok);
        };
      }
      const btnRestore = $('btnRestoreSnap');
      if (btnRestore) {
        btnRestore.onclick = async () => {
          const fp = getFilePath();
          if (!fp || !selectedId) return;
          if (restoreArmedId !== selectedId) {
            restoreArmedId = selectedId;
            btnRestore.textContent = '再点确认恢复（当前版将自动备份）';
            btnRestore.classList.add('btn-danger-armed');
            clearTimeout(restoreArmTimer);
            restoreArmTimer = setTimeout(clearRestoreArm, 4500);
            return;
          }
          clearRestoreArm();
          try {
            const res = await api('/api/history/restore', { method: 'POST', body: { path: fp, id: selectedId } });
            if (onRestored) onRestored(res);
            await loadList(false);
            toast('已恢复所选历史版本（恢复前的版本已自动备份）');
          } catch (err) { toast(`恢复失败: ${err.message}`, true); }
        };
      }
    }

    bindUi();
    return { open, close, isOpen, updateBadge, reload: () => loadList(true) };
  }

  window.HistoryPanel = { createHistoryPanel };
})();
