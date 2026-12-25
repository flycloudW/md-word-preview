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

  const UI_FONT = '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei UI", sans-serif';
  const PAGE_SIZE = 10;
  const DOCX_ACTION_LABELS = {
    replace: '改动',
    delete_current: '当前新增',
    insert_from_snap: '当前已删',
  };

  function fmtBytes(bytes) {
    const n = Number(bytes);
    if (!Number.isFinite(n) || n <= 0) return '0 B';
    if (n < 1024) return `${Math.round(n)} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
    return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  }

  function setSelectValSafe(sel, val, suffix = '') {
    if (!sel || val === undefined || val === null) return;
    const str = String(val);
    const opts = sel.options ? Array.from(sel.options) : (sel.children || []).filter((c) => c.tagName === 'OPTION');
    if (!opts.some((o) => String(o.value) === str)) {
      const opt = document.createElement('option');
      opt.value = str;
      opt.textContent = suffix ? `${str}${suffix}` : str;
      sel.appendChild(opt);
    }
    sel.value = str;
  }

  function makeEl(tag, cls, text) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text !== undefined && text !== null) el.textContent = String(text);
    return el;
  }

  function formatHunkLabel(h, fallbackIdx) {
    if (h && h.kind === 'docx_paragraph') {
      const paraNo = h.newStart || h.oldStart || (fallbackIdx + 1);
      const actionLabel = DOCX_ACTION_LABELS[h.action] || '改动';
      return `段落 #${paraNo} · ${actionLabel}`;
    }
    const oldStart = h && h.oldStart !== undefined && h.oldStart !== null ? Number(h.oldStart) : 1;
    const newStart = h && h.newStart !== undefined && h.newStart !== null ? Number(h.newStart) : 1;
    return `@@ -${oldStart} +${newStart} @@`;
  }

  function makePartialTip() {
    const tip = makeEl(
      'div',
      'diff-partial-tip',
      '提示：切换到上方「与当前文件对比」即可对任意单处改动点击「↩ 仅还原这一处」，不影响文档其他部分'
    );
    tip.style.cssText = [
      'margin: 2px 10px 8px',
      'padding: 6px 10px',
      'border-radius: 6px',
      'background: var(--wp-surface-subtle)',
      'border: 1px solid var(--wp-border)',
      'color: var(--wp-muted)',
      `font-family: ${UI_FONT}`,
      'font-size: 11.5px',
      'line-height: 1.5',
    ].join('; ');
    return tip;
  }

  function createHistoryPanel(opts) {
    const { api, toast, copyText, getFilePath, ensureSaved, onRestored, onCountChange } = opts;
    let entries = [];
    let currentHash = '';
    let selectedId = '';
    let compareMode = 'prev';
    let currentDiff = null;
    let currentPage = 1;
    let showAllPages = false;
    let totalBytes = 0;
    let blobCount = 0;
    let historySettings = { maxEntries: 40, maxMB: 150 };
    let restoreArmedId = '';
    let restoreArmTimer = null;
    let hunkArmedKey = '';
    let hunkArmedBtn = null;
    let hunkArmedLabel = '';
    let hunkArmTimer = null;
    let hunkRevertBusy = false;
    let delArmedId = '';
    let delArmedBtn = null;
    let delArmTimer = null;
    let deleteBusy = false;
    let pruneArmed = false;
    let pruneArmTimer = null;
    let pruneBusy = false;
    let settingsBusy = false;
    let selectSeq = 0;
    let listSeq = 0;

    function clearHunkArm() {
      hunkArmedKey = '';
      clearTimeout(hunkArmTimer);
      hunkArmTimer = null;
      if (hunkArmedBtn) {
        hunkArmedBtn.textContent = hunkArmedLabel;
        hunkArmedBtn.classList.remove('btn-danger-armed');
        hunkArmedBtn = null;
        hunkArmedLabel = '';
      }
    }

    function clearDeleteArm() {
      delArmedId = '';
      clearTimeout(delArmTimer);
      delArmTimer = null;
      if (delArmedBtn) {
        delArmedBtn.textContent = '删除';
        delArmedBtn.classList.remove('btn-danger-armed');
        delArmedBtn = null;
      }
    }

    function clearPruneArm() {
      pruneArmed = false;
      clearTimeout(pruneArmTimer);
      pruneArmTimer = null;
      const btn = $('btnPruneHistory');
      if (btn) {
        btn.textContent = '清理旧记录';
        btn.classList.remove('btn-danger-armed');
      }
    }

    function clearRestoreArm() {
      restoreArmedId = '';
      clearTimeout(restoreArmTimer);
      restoreArmTimer = null;
      const btn = $('btnRestoreSnap');
      if (btn) {
        btn.textContent = '恢复此版本';
        btn.classList.remove('btn-danger-armed');
      }
    }

    function clearAllArms() {
      clearRestoreArm();
      clearHunkArm();
      clearDeleteArm();
      clearPruneArm();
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

    function renderQuotaBar() {
      const statEl = $('historyStorageStat');
      if (statEl) {
        const sizeTxt = fmtBytes(totalBytes);
        statEl.textContent = `共 ${entries.length} 条 · 已占 ${sizeTxt}`;
        statEl.title = blobCount > 0
          ? `共 ${entries.length} 条历史快照，${blobCount} 个内容对象，总占用 ${sizeTxt}`
          : `共 ${entries.length} 条历史快照，总占用 ${sizeTxt}`;
      }
      setSelectValSafe($('historyMaxEntries'), historySettings.maxEntries, ' 条');
      setSelectValSafe($('historyMaxMB'), historySettings.maxMB, historySettings.maxMB === 0 ? '' : ' MB');
      const btnPrune = $('btnPruneHistory');
      if (btnPrune && !pruneBusy) btnPrune.disabled = entries.length === 0;
    }

    function syncPageToSelected() {
      if (!selectedId || !entries.length) return;
      const idx = entries.findIndex((e) => e.id === selectedId);
      if (idx >= 0) currentPage = Math.floor(idx / PAGE_SIZE) + 1;
    }

    function renderPager() {
      const pager = $('historyPager');
      if (!pager) return;
      const total = entries.length;
      if (total <= PAGE_SIZE) {
        pager.classList.add('hidden');
        pager.textContent = '';
        return;
      }
      const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
      if (currentPage > totalPages) currentPage = totalPages;
      if (currentPage < 1) currentPage = 1;
      pager.classList.remove('hidden');
      pager.textContent = '';
      if (showAllPages) {
        pager.appendChild(makeEl('span', 'hist-pager-info', `全部 ${total} 条`));
        const btnPaged = makeEl('button', 'hist-pager-btn hist-pager-mode', '分页');
        btnPaged.type = 'button';
        btnPaged.title = `切回每页 ${PAGE_SIZE} 条分页浏览`;
        btnPaged.onclick = () => {
          showAllPages = false;
          syncPageToSelected();
          renderList();
        };
        pager.appendChild(btnPaged);
        return;
      }
      const btnPrev = makeEl('button', 'hist-pager-btn hist-pager-prev', '‹ 上一页');
      btnPrev.type = 'button';
      btnPrev.disabled = currentPage <= 1;
      btnPrev.onclick = () => {
        if (currentPage <= 1) return;
        currentPage -= 1;
        renderList();
      };
      const info = makeEl('span', 'hist-pager-info', `第 ${currentPage} / ${totalPages} 页`);
      const btnNext = makeEl('button', 'hist-pager-btn hist-pager-next', '下一页 ›');
      btnNext.type = 'button';
      btnNext.disabled = currentPage >= totalPages;
      btnNext.onclick = () => {
        if (currentPage >= totalPages) return;
        currentPage += 1;
        renderList();
      };
      const btnAll = makeEl('button', 'hist-pager-btn hist-pager-mode', '全部');
      btnAll.type = 'button';
      btnAll.title = '展开全部历史快照滚动浏览';
      btnAll.onclick = () => {
        showAllPages = true;
        renderList();
      };
      pager.appendChild(btnPrev);
      pager.appendChild(info);
      pager.appendChild(btnNext);
      pager.appendChild(btnAll);
    }

    async function executeDeleteEntry(fp, entryId, btn) {
      deleteBusy = true;
      btn.disabled = true;
      btn.textContent = '删除中…';
      const deletedIdx = entries.findIndex((x) => x.id === entryId);
      const wasSelected = selectedId === entryId;
      const prevBytes = totalBytes;
      try {
        const res = await api('/api/history/delete', {
          method: 'POST',
          body: { path: fp, id: entryId },
        });
        if (wasSelected) {
          const remaining = entries.filter((x) => x.id !== entryId);
          const nextIdx = deletedIdx >= 0 ? Math.min(deletedIdx, remaining.length - 1) : 0;
          selectedId = remaining[nextIdx] ? remaining[nextIdx].id : '';
        }
        if (res && res.count !== undefined) updateBadge(res.count);
        await loadList(true, { syncPageToSelected: wasSelected });
        const freed = Number(res && (res.freedBytes ?? res.savedBytes))
          || (res && res.totalBytes !== undefined ? Math.max(0, prevBytes - (Number(res.totalBytes) || 0)) : 0);
        toast(freed > 0 ? `已删除该条历史快照并释放空间（${fmtBytes(freed)}）` : '已删除该条历史快照并释放空间');
      } catch (err) {
        toast(`删除历史快照失败: ${err && err.message ? err.message : err}`, true);
        btn.disabled = false;
        btn.textContent = '删除';
      } finally {
        deleteBusy = false;
      }
    }

    function renderList() {
      clearDeleteArm();
      const box = $('historyList');
      if (!box) return;
      if (!entries.length) {
        setEmpty(box, '暂无历史版本快照');
        renderPager();
        return;
      }
      const totalPages = Math.max(1, Math.ceil(entries.length / PAGE_SIZE));
      if (currentPage > totalPages) currentPage = totalPages;
      if (currentPage < 1) currentPage = 1;
      const visible = (showAllPages || entries.length <= PAGE_SIZE)
        ? entries
        : entries.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);

      const frag = document.createDocumentFragment();
      for (const e of visible) {
        const item = makeEl('div', `hist-item${e.id === selectedId ? ' active' : ''}`);
        if (typeof item.setAttribute === 'function') item.setAttribute('role', 'button');
        item.tabIndex = 0;
        item.dataset.id = String(e.id || '');

        const top = makeEl('div', 'hist-item-top');
        top.appendChild(makeEl('span', `hist-tag ${sourceClass(e.source)}`, e.label || e.source));
        const topRight = makeEl('div', 'hist-item-top-right');
        if (currentHash && e.hash === currentHash) topRight.appendChild(makeEl('span', 'hist-cur-pill', '当前'));
        const delBtn = makeEl('button', 'hist-del-btn', '删除');
        delBtn.type = 'button';
        delBtn.dataset.id = String(e.id || '');
        delBtn.title = '删除此条历史快照（不影响当前文档，立即释放空间）';
        delBtn.onclick = async (ev) => {
          if (ev && typeof ev.stopPropagation === 'function') ev.stopPropagation();
          if (deleteBusy) return;
          const fp = getFilePath();
          if (!fp || !e.id) return;
          if (delArmedId !== e.id) {
            clearAllArms();
            delArmedId = e.id;
            delArmedBtn = delBtn;
            delBtn.textContent = '确认删';
            delBtn.classList.add('btn-danger-armed');
            delArmTimer = setTimeout(clearDeleteArm, 3500);
            return;
          }
          clearDeleteArm();
          await executeDeleteEntry(fp, e.id, delBtn);
        };
        topRight.appendChild(delBtn);
        top.appendChild(topRight);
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
        item.onkeydown = (ev) => {
          if (ev && ev.target && ev.target !== item) return;
          if (ev && (ev.key === 'Enter' || ev.key === ' ')) {
            if (typeof ev.preventDefault === 'function') ev.preventDefault();
            selectEntry(e.id);
          }
        };
        frag.appendChild(item);
      }
      box.textContent = '';
      box.appendChild(frag);
      renderPager();
    }

    async function executeHunkRevert({ fp, snapId, hunkIndex, softLocked, btn, normalLabel }) {
      const diffBaseHash = (currentDiff && currentDiff.currentHash) || '';
      hunkRevertBusy = true;
      btn.disabled = true;
      btn.textContent = '正在还原…';
      try {
        if (ensureSaved) {
          const savedOk = await ensureSaved();
          if (savedOk === false) return;
        }
        const baseHash = diffBaseHash || (typeof opts.getContentHash === 'function' ? opts.getContentHash() : undefined);
        const res = await api('/api/history/revert-hunk', {
          method: 'POST',
          body: { path: fp, id: snapId, hunkIndex, baseHash, forceUnlock: Boolean(softLocked) },
        });
        if (onRestored) onRestored(res);
        if (res && res.historyCount !== undefined) updateBadge(res.historyCount);
        await loadList(true).catch(() => {});
        toast('已仅还原该处改动，文档其他部分保持不变（还原前已自动备份）');
      } catch (err) {
        const isConflict = Boolean(err && (err.status === 409 || err.statusCode === 409 || (err.data && err.data.conflict)));
        if (isConflict) {
          toast('检测到磁盘文件刚变化，已刷新对比，请核对后重试', true);
          await loadList(true).catch(() => selectEntry(snapId).catch(() => {}));
        } else {
          toast(`局部还原失败: ${err && err.message ? err.message : err}`, true);
        }
      } finally {
        hunkRevertBusy = false;
        btn.disabled = false;
        btn.textContent = normalLabel;
      }
    }

    function buildHunkControl(h, hunkIdx) {
      if (!h.revertible) {
        const pill = makeEl('button', 'diff-hunk-lock-badge', '🔒 原生受保护');
        pill.type = 'button';
        pill.disabled = true;
        pill.title = String(h.lockReason || '该块受保护，请使用整篇恢复');
        pill.style.cssText = [
          'height: 22px',
          'padding: 0 8px',
          'border-radius: 99px',
          'border: 1px solid var(--wp-border-strong)',
          'background: var(--wp-surface-subtle)',
          'color: var(--wp-muted)',
          `font-family: ${UI_FONT}`,
          'font-size: 11px',
          'font-weight: 500',
          'line-height: 1',
          'display: inline-flex',
          'align-items: center',
          'flex-shrink: 0',
          'cursor: not-allowed',
          'opacity: 0.85',
        ].join('; ');
        return pill;
      }
      const softLocked = Boolean(h.softLocked);
      const normalLabel = softLocked ? '🔓 解锁并仅还原此处' : '↩ 仅还原这一处';
      const armedLabel = softLocked ? '确认展平链接并还原此处' : '确认仅还原此处';
      const btn = makeEl('button', 'btn btn-soft btn-sm diff-hunk-revert-btn', normalLabel);
      btn.type = 'button';
      btn.dataset.hunkIndex = String(hunkIdx);
      btn.title = softLocked
        ? String(h.lockReason || '该段落含超链接或特殊内联元素，局部还原将展平为纯文本')
        : '仅还原这一处改动，文档其他部分保持不变（还原前自动备份）';
      btn.style.cssText = [
        'height: 22px',
        'padding: 0 8px',
        `font-family: ${UI_FONT}`,
        'font-size: 11px',
        'line-height: 1',
        'flex-shrink: 0',
        softLocked
          ? 'background: var(--wp-amber-soft); color: var(--wp-amber); border-color: var(--wp-amber-border)'
          : 'border-color: var(--wp-accent-border)',
      ].join('; ');
      btn.onclick = async () => {
        if (hunkRevertBusy) return;
        const fp = getFilePath();
        const snapId = selectedId;
        if (!fp || !snapId) return;
        const armKey = `${snapId}:${hunkIdx}`;
        if (hunkArmedKey !== armKey) {
          clearAllArms();
          hunkArmedKey = armKey;
          hunkArmedBtn = btn;
          hunkArmedLabel = normalLabel;
          btn.textContent = armedLabel;
          btn.classList.add('btn-danger-armed');
          toast('再次点击即可仅还原该处改动（文档其他部分不变，还原前自动备份）');
          hunkArmTimer = setTimeout(clearHunkArm, 3500);
          return;
        }
        clearHunkArm();
        await executeHunkRevert({ fp, snapId, hunkIndex: hunkIdx, softLocked, btn, normalLabel });
      };
      return btn;
    }

    function renderDiff(diffData) {
      clearHunkArm();
      currentDiff = diffData;
      const metaEl = $('historyDiffMeta');
      const bodyEl = $('historyDiffBody');
      const restoreBtn = $('btnRestoreSnap');
      const copyBtn = $('btnCopySnapText');
      if (!diffData || !bodyEl) return;

      const effectiveCompare = diffData.compare || compareMode;
      const isSameAsCur = Boolean(currentHash && diffData.entry && diffData.entry.hash === currentHash);
      if (metaEl) {
        metaEl.textContent = `${diffData.compareLabel || ''} · +${Number(diffData.added) || 0} / -${Number(diffData.removed) || 0} 行`;
      }
      if (restoreBtn) restoreBtn.disabled = isSameAsCur;
      if (copyBtn) copyBtn.disabled = false;

      if (!diffData.hunks || !diffData.hunks.length) {
        if (effectiveCompare === 'prev') {
          bodyEl.textContent = '';
          bodyEl.appendChild(makePartialTip());
          bodyEl.appendChild(makeEl('div', 'hist-empty', '与对比目标内容完全一致（0 行差异）'));
        } else {
          setEmpty(bodyEl, '与对比目标内容完全一致（0 行差异）');
        }
        return;
      }
      const frag = document.createDocumentFragment();
      if (effectiveCompare === 'prev') {
        frag.appendChild(makePartialTip());
      }
      diffData.hunks.forEach((h, i) => {
        const hunkIdx = Number.isInteger(h.hunkIndex) ? h.hunkIndex : i;
        const head = makeEl('div', 'diff-hunk-head');
        head.style.cssText = 'display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap;';
        head.appendChild(makeEl('span', 'diff-hunk-label', formatHunkLabel(h, hunkIdx)));
        if (effectiveCompare === 'current') {
          head.appendChild(buildHunkControl(h, hunkIdx));
        }
        frag.appendChild(head);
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
      });
      bodyEl.textContent = '';
      bodyEl.appendChild(frag);
    }

    async function selectEntry(id) {
      selectedId = id;
      const mySeq = ++selectSeq;
      clearAllArms();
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

    async function loadList(keepSelected = false, loadOpts = {}) {
      const fp = getFilePath();
      if (!fp) return;
      const myListSeq = ++listSeq;
      const res = await api(`/api/history?path=${encodeURIComponent(fp)}`);
      if (myListSeq !== listSeq) return;
      entries = res.entries || [];
      currentHash = res.currentHash || '';
      totalBytes = res.totalBytes !== undefined
        ? (Number(res.totalBytes) || 0)
        : entries.reduce((sum, e) => sum + (Number(e && e.size) || 0), 0);
      blobCount = Number(res.blobCount) || 0;
      if (res.settings && typeof res.settings === 'object') {
        const me = Number(res.settings.maxEntries);
        if (Number.isFinite(me) && me > 0) historySettings.maxEntries = me;
        const mb = Number(res.settings.maxMB);
        if (Number.isFinite(mb) && mb >= 0) historySettings.maxMB = mb;
      }
      updateBadge(res.count !== undefined ? res.count : entries.length);
      if ($('historyFileTitle')) $('historyFileTitle').textContent = fp.split(/[\\/]/).pop() || fp;
      const hadSelected = Boolean(selectedId);
      const selectionMissing = !keepSelected || !entries.some((e) => e.id === selectedId);
      if (selectionMissing) {
        selectedId = entries[0] ? entries[0].id : '';
      }
      if (!keepSelected) {
        currentPage = 1;
      } else if ((loadOpts && loadOpts.syncPageToSelected) || (selectionMissing && hadSelected)) {
        syncPageToSelected();
      }
      renderQuotaBar();
      renderList();
      if (selectedId) {
        await selectEntry(selectedId);
      } else {
        setEmpty($('historyDiffBody'), '暂无历史快照');
        if ($('historyDiffMeta')) $('historyDiffMeta').textContent = '';
        if ($('btnRestoreSnap')) $('btnRestoreSnap').disabled = true;
        if ($('btnCopySnapText')) $('btnCopySnapText').disabled = true;
      }
    }

    async function open() {
      const fp = getFilePath();
      if (!fp) { toast('请先打开一个 Markdown、LaTeX 或 Word 文件', true); return; }
      clearAllArms();
      entries = [];
      selectedId = '';
      currentDiff = null;
      currentPage = 1;
      showAllPages = false;
      totalBytes = 0;
      blobCount = 0;
      if ($('historyFileTitle')) $('historyFileTitle').textContent = fp.split(/[\\/]/).pop() || fp;
      renderQuotaBar();
      renderPager();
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
      clearAllArms();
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
      const selMaxEntries = $('historyMaxEntries');
      const selMaxMB = $('historyMaxMB');
      const handleSettingsChange = async () => {
        if (settingsBusy) return;
        const fp = getFilePath();
        if (!fp) return;
        const nextEntries = selMaxEntries ? Number(selMaxEntries.value) : historySettings.maxEntries;
        const nextMB = selMaxMB ? Number(selMaxMB.value) : historySettings.maxMB;
        if (!Number.isFinite(nextEntries) || nextEntries <= 0 || !Number.isFinite(nextMB) || nextMB < 0) return;
        settingsBusy = true;
        if (selMaxEntries) selMaxEntries.disabled = true;
        if (selMaxMB) selMaxMB.disabled = true;
        try {
          const res = await api('/api/history/settings', {
            method: 'POST',
            body: { path: fp, maxEntries: nextEntries, maxMB: nextMB, applyNow: true },
          });
          historySettings = {
            maxEntries: Number(res && res.settings && res.settings.maxEntries) || nextEntries,
            maxMB: (res && res.settings && Number.isFinite(Number(res.settings.maxMB)))
              ? Number(res.settings.maxMB)
              : nextMB,
          };
          const pruned = Number(res && (res.prunedCount ?? res.removedCount ?? res.deletedCount ?? res.removed)) || 0;
          await loadList(true).catch(() => { renderQuotaBar(); });
          if (pruned > 0) {
            toast(`历史配额已更新，已清理 ${pruned} 条旧快照`);
          } else {
            toast(`历史配额已更新（上限 ${historySettings.maxEntries} 条 / ${historySettings.maxMB > 0 ? `${historySettings.maxMB} MB` : '不限空间'}）`);
          }
        } catch (err) {
          renderQuotaBar();
          toast(`保存历史配额失败: ${err && err.message ? err.message : err}`, true);
        } finally {
          settingsBusy = false;
          if (selMaxEntries) selMaxEntries.disabled = false;
          if (selMaxMB) selMaxMB.disabled = false;
        }
      };
      if (selMaxEntries) selMaxEntries.onchange = handleSettingsChange;
      if (selMaxMB) selMaxMB.onchange = handleSettingsChange;

      const btnPrune = $('btnPruneHistory');
      if (btnPrune) {
        btnPrune.onclick = async () => {
          if (pruneBusy) return;
          const fp = getFilePath();
          if (!fp) return;
          if (!pruneArmed) {
            clearAllArms();
            pruneArmed = true;
            btnPrune.textContent = '确认仅留最新 10 条';
            btnPrune.classList.add('btn-danger-armed');
            toast('再次点击将仅保留最新 10 条历史快照以释放空间（不影响当前文档）');
            pruneArmTimer = setTimeout(clearPruneArm, 3500);
            return;
          }
          clearPruneArm();
          pruneBusy = true;
          btnPrune.disabled = true;
          btnPrune.textContent = '正在清理…';
          const prevBytes = totalBytes;
          try {
            const res = await api('/api/history/prune', {
              method: 'POST',
              body: { path: fp, keepLatest: 10, keepPinned: false },
            });
            const removed = Number(res && (res.removedCount ?? res.prunedCount ?? res.deletedCount ?? res.removed)) || 0;
            const freed = Number(res && (res.freedBytes ?? res.savedBytes))
              || (res && res.totalBytes !== undefined ? Math.max(0, prevBytes - (Number(res.totalBytes) || 0)) : 0);
            if (res && res.count !== undefined) updateBadge(res.count);
            currentPage = 1;
            await loadList(true).catch(() => {});
            if (removed > 0) {
              toast(freed > 0 ? `已清理 ${removed} 条旧快照，释放 ${fmtBytes(freed)}` : `已清理 ${removed} 条旧快照`);
            } else {
              toast('当前快照已在最新 10 条范围内，无需清理');
            }
          } catch (err) {
            toast(`清理历史失败: ${err && err.message ? err.message : err}`, true);
          } finally {
            pruneBusy = false;
            btnPrune.disabled = entries.length === 0;
            btnPrune.textContent = '清理旧记录';
          }
        };
      }

      const btnRestore = $('btnRestoreSnap');
      if (btnRestore) {
        btnRestore.onclick = async () => {
          const fp = getFilePath();
          if (!fp || !selectedId) return;
          if (restoreArmedId !== selectedId) {
            clearAllArms();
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
