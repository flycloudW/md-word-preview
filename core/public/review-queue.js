(function () {
  function tokenizeDiff(text) {
    const s = String(text ?? '').replace(/\r\n/g, '\n');
    const tokens = s.match(/[\u4e00-\u9fff]|[A-Za-z0-9_]+|\s+|[^\s]/g) || [];
    if (tokens.length <= 260) return tokens;
    return s.split(/(\n)/);
  }

  function computeDiffOps(oldText, newText) {
    const a = tokenizeDiff(oldText);
    const b = tokenizeDiff(newText);
    const n = a.length;
    const m = b.length;
    if (n * m > 80000) {
      return [
        ...(oldText ? [{ kind: 'del', text: String(oldText) }] : []),
        ...(newText ? [{ kind: 'add', text: String(newText) }] : []),
      ];
    }
    const dp = new Uint16Array((n + 1) * (m + 1));
    const stride = m + 1;
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        if (a[i] === b[j]) dp[i * stride + j] = dp[(i + 1) * stride + (j + 1)] + 1;
        else dp[i * stride + j] = Math.max(dp[(i + 1) * stride + j], dp[i * stride + (j + 1)]);
      }
    }
    const raw = [];
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (a[i] === b[j]) { raw.push({ kind: 'eq', text: a[i++] }); j++; }
      else if (dp[(i + 1) * stride + j] >= dp[i * stride + (j + 1)]) raw.push({ kind: 'del', text: a[i++] });
      else raw.push({ kind: 'add', text: b[j++] });
    }
    while (i < n) raw.push({ kind: 'del', text: a[i++] });
    while (j < m) raw.push({ kind: 'add', text: b[j++] });
    const merged = [];
    for (const op of raw) {
      const prev = merged[merged.length - 1];
      if (prev && prev.kind === op.kind) prev.text += op.text;
      else merged.push({ kind: op.kind, text: op.text });
    }
    return merged;
  }

  function buildInlineDiffEl(oldText, newText) {
    const box = document.createElement('div');
    box.className = 'prop-diff-box';
    const ops = computeDiffOps(oldText, newText);
    if (!ops.length) {
      box.textContent = '(无文本变更)';
      return box;
    }
    for (const op of ops) {
      const sp = document.createElement('span');
      sp.className = op.kind === 'del' ? 'prop-diff-del' : (op.kind === 'add' ? 'prop-diff-add' : 'prop-diff-eq');
      sp.textContent = op.text;
      box.appendChild(sp);
    }
    return box;
  }

  const STATUS_LABEL = {
    pending_review: '✦ 待验收',
    accepted: '✓ 已采纳',
    rejected: '↩ 已打回',
    dismissed: '✕ 已忽略',
  };

  function buildProposalCardEl(prop, opts = {}) {
    const isDrawer = Boolean(opts.isDrawer);
    const card = document.createElement('div');
    card.className = isDrawer
      ? `drawer-prop-card${prop.status === 'pending_review' ? ' is-pending' : ''}`
      : 'prop-review-card';
    card.dataset.proposalId = prop.id;
    card.addEventListener('click', (e) => e.stopPropagation());

    const head = document.createElement('div');
    head.className = 'prop-head';
    const title = document.createElement('div');
    title.className = 'prop-title';
    const badge = document.createElement('span');
    badge.className = 'prop-chip';
    badge.textContent = STATUS_LABEL[prop.status] || prop.status;
    title.appendChild(badge);
    const who = document.createElement('span');
    const tagPrefix = prop.ticketId ? `${prop.ticketId} · ` : '';
    const worker = prop.workerLabel || 'subagent';
    const roundTxt = prop.round > 1 ? ` · 第 ${prop.round} 轮` : '';
    who.textContent = `${tagPrefix}${worker}${roundTxt}`;
    title.appendChild(who);
    head.appendChild(title);
    if (isDrawer && typeof opts.onJump === 'function') {
      const btnJump = document.createElement('button');
      btnJump.type = 'button';
      btnJump.className = 'prop-btn';
      btnJump.textContent = '定位';
      btnJump.onclick = () => opts.onJump(prop);
      head.appendChild(btnJump);
    }
    card.appendChild(head);

    if (prop.rationale) {
      const rat = document.createElement('div');
      rat.className = 'prop-rationale';
      rat.textContent = `修改说明：${prop.rationale}`;
      card.appendChild(rat);
    }

    if (prop.targetKind === 'figure') {
      const cmp = document.createElement('div');
      cmp.className = 'prop-fig-compare';
      const oldPane = document.createElement('div');
      oldPane.className = 'prop-fig-pane';
      const oldLbl = document.createElement('span');
      oldLbl.textContent = '原图';
      const oldImg = document.createElement('img');
      oldImg.alt = prop.relSrc || '原图';
      oldPane.appendChild(oldLbl);
      oldPane.appendChild(oldImg);
      const newPane = document.createElement('div');
      newPane.className = 'prop-fig-pane';
      const newLbl = document.createElement('span');
      newLbl.textContent = '子代理候选新图';
      const newImg = document.createElement('img');
      newImg.alt = '候选新图';
      newPane.appendChild(newLbl);
      newPane.appendChild(newImg);
      cmp.appendChild(oldPane);
      cmp.appendChild(newPane);
      card.appendChild(cmp);
      if (typeof opts.loadImage === 'function') {
        if (prop.mdPath && prop.relSrc) {
          opts.loadImage(`/api/asset?base=${encodeURIComponent(prop.mdPath)}&rel=${encodeURIComponent(prop.relSrc)}&t=${Date.now()}`, oldImg);
        }
        if (prop.stagedImageName) {
          opts.loadImage(`/api/proposals/asset?id=${encodeURIComponent(prop.id)}&t=${Date.now()}`, newImg);
        }
      }
    } else {
      card.appendChild(buildInlineDiffEl(prop.baseText || '', prop.proposedText || ''));
    }

    if (Array.isArray(prop.feedbackHistory) && prop.feedbackHistory.length) {
      const fbWrap = document.createElement('div');
      fbWrap.className = 'prop-feedback-list';
      for (const fb of prop.feedbackHistory.slice(-4)) {
        const line = document.createElement('div');
        line.className = `prop-fb-item${fb.role === 'user' ? ' from-user' : ''}`;
        line.textContent = `${fb.role === 'user' ? '你' : 'AI'}：${fb.text}`;
        fbWrap.appendChild(line);
      }
      card.appendChild(fbWrap);
    }

    const acts = document.createElement('div');
    acts.className = 'prop-acts';
    let rejectBox = null;

    if (prop.status === 'pending_review') {
      const btnAcc = document.createElement('button');
      btnAcc.type = 'button';
      btnAcc.className = 'prop-btn prop-btn-accept';
      btnAcc.textContent = '✓ 采纳落盘';
      btnAcc.onclick = async () => {
        btnAcc.disabled = true;
        btnAcc.textContent = '采纳中…';
        try { if (opts.onAccept) await opts.onAccept(prop); } finally { btnAcc.disabled = false; btnAcc.textContent = '✓ 采纳落盘'; }
      };
      acts.appendChild(btnAcc);

      const btnRej = document.createElement('button');
      btnRej.type = 'button';
      btnRej.className = 'prop-btn prop-btn-reject';
      btnRej.textContent = '↩ 打回补意见';
      btnRej.onclick = () => {
        if (rejectBox) { rejectBox.classList.toggle('hidden'); return; }
        rejectBox = document.createElement('div');
        rejectBox.className = 'prop-reject-box';
        const ta = document.createElement('textarea');
        ta.placeholder = '写下具体退回意见（如：保留原公式符号，只精简后半句表达）…';
        const row = document.createElement('div');
        row.className = 'prop-acts';
        const send = document.createElement('button');
        send.type = 'button';
        send.className = 'prop-btn prop-btn-reject';
        send.textContent = '确认打回';
        send.onclick = async () => {
          send.disabled = true;
          try { if (opts.onReject) await opts.onReject(prop, ta.value.trim()); } finally { send.disabled = false; }
        };
        const cancel = document.createElement('button');
        cancel.type = 'button';
        cancel.className = 'prop-btn';
        cancel.textContent = '取消';
        cancel.onclick = () => rejectBox.classList.add('hidden');
        row.appendChild(send);
        row.appendChild(cancel);
        rejectBox.appendChild(ta);
        rejectBox.appendChild(row);
        card.appendChild(rejectBox);
        ta.focus();
      };
      acts.appendChild(btnRej);
    }

    const btnDiscuss = document.createElement('button');
    btnDiscuss.type = 'button';
    btnDiscuss.className = 'prop-btn';
    btnDiscuss.textContent = '💬 拷给主对话';
    btnDiscuss.onclick = () => { if (opts.onDiscuss) opts.onDiscuss(prop); };
    acts.appendChild(btnDiscuss);

    if (prop.status === 'pending_review') {
      const btnDis = document.createElement('button');
      btnDis.type = 'button';
      btnDis.className = 'prop-btn';
      btnDis.textContent = '✕ 忽略';
      btnDis.onclick = () => { if (opts.onDismiss) opts.onDismiss(prop); };
      acts.appendChild(btnDis);
    }

    card.appendChild(acts);
    return card;
  }

  function buildDispatchPromptText(filePath, openBlocks = [], openFigs = [], rejectedProps = []) {
    const lines = [
      `请针对文档 \`${filePath || '(当前文档)'}\` 启动 **1-to-1 子代理并发修改（暂存提案模式）**：`,
      '1. 先调用 MCP `list_revision_queue(file_path=...)` 获取所有待修改工单及上一轮打回意见；',
      '2. 为每一项待修改工单（段落 B* 或插图 F*）开启一个独立子代理并列处理，互不抢占上下文；',
      '3. **严禁子代理直接覆盖原文档或原图！** 每个子代理改完后统一调用 `submit_revision_proposal(...)` 暂存提案（段落提交 `base_text` + `proposed_text`，插图生成新图后提交 `proposed_image_path`）；',
      '4. 我将在侧栏纸面原地审阅 Diff / 新旧图对比后点击「采纳」原子落盘，或直接打回补充意见。',
    ];
    if (openBlocks.length || openFigs.length || rejectedProps.length) {
      lines.push('', `当前统计：待改段落 ${openBlocks.length} 处、待改插图 ${openFigs.length} 幅、已打回待二改 ${rejectedProps.length} 条。`);
    }
    return lines.join('\n');
  }

  function createReviewQueue(opts) {
    const drawerEl = document.getElementById('reviewDrawer');
    const listEl = document.getElementById('reviewDrawerList');
    const subEl = document.getElementById('reviewDrawerSub');
    const badgeEl = document.getElementById('reviewBadge');
    const btnAcceptAll = document.getElementById('btnAcceptAllProposals');
    const btnCopyDispatch = document.getElementById('btnCopyDispatch');
    const btnClose = document.getElementById('btnCloseReviewDrawer');
    const tabBtns = Array.from(document.querySelectorAll('[data-review-tab]'));

    let items = [];
    let activeTab = 'pending_review';
    let acceptAllArmedUntil = 0;
    let acceptAllTimer = null;
    let renderGen = 0;
    const blobUrls = [];

    function clearBlobs() {
      renderGen++;
      while (blobUrls.length) URL.revokeObjectURL(blobUrls.pop());
    }

    function loadImage(url, imgEl) {
      if (!opts.fetchBlobUrl) return;
      const myGen = renderGen;
      opts.fetchBlobUrl(url).then((u) => {
        if (myGen !== renderGen) { URL.revokeObjectURL(u); return; }
        blobUrls.push(u);
        imgEl.src = u;
      }).catch(() => { imgEl.alt = '图片加载失败'; });
    }

    function resetAcceptAllBtn(pendingCount) {
      acceptAllArmedUntil = 0;
      clearTimeout(acceptAllTimer);
      if (!btnAcceptAll) return;
      btnAcceptAll.classList.toggle('hidden', pendingCount === 0);
      btnAcceptAll.classList.remove('btn-danger-armed');
      btnAcceptAll.textContent = `✓ 全部采纳 (${pendingCount})`;
    }

    function updateSummaryUi() {
      const pending = items.filter((x) => x.status === 'pending_review');
      if (badgeEl) {
        badgeEl.textContent = String(pending.length);
        badgeEl.classList.toggle('hidden', pending.length === 0);
      }
      resetAcceptAllBtn(pending.length);
      if (subEl) {
        subEl.textContent = pending.length
          ? `当前 ${pending.length} 条子代理提案待验收 · 仅在点击采纳后原子落盘并自动进历史`
          : '子代理修改提案暂存隔离，仅在点击采纳后原子落盘（采纳前自动进历史）';
      }
    }

    function render() {
      clearBlobs();
      updateSummaryUi();
      if (!listEl || !isOpen()) return;
      listEl.innerHTML = '';
      const filtered = activeTab === 'all' ? items : items.filter((x) => x.status === activeTab);
      if (!filtered.length) {
        const empty = document.createElement('div');
        empty.className = 'review-empty';
        empty.textContent = activeTab === 'pending_review'
          ? '暂无待验收的子代理提案。\n可先在纸面给段落/插图打标，然后点上方「🚀 复制派单」发给主对话并发修改。'
          : '该分类下暂无提案记录。';
        listEl.appendChild(empty);
        return;
      }
      for (const prop of filtered) {
        listEl.appendChild(buildProposalCardEl(prop, {
          isDrawer: true,
          loadImage,
          onJump: (p) => { if (opts.onJump) opts.onJump(p); },
          onAccept: (p) => (opts.onAccept ? opts.onAccept(p) : null),
          onReject: (p, fb) => (opts.onReject ? opts.onReject(p, fb) : null),
          onDiscuss: (p) => { if (opts.onDiscuss) opts.onDiscuss(p); },
          onDismiss: (p) => (opts.onDismiss ? opts.onDismiss(p) : null),
        }));
      }
    }

    for (const btn of tabBtns) {
      btn.onclick = () => {
        activeTab = btn.dataset.reviewTab || 'pending_review';
        for (const b of tabBtns) b.classList.toggle('active', b === btn);
        render();
      };
    }
    if (btnClose) btnClose.onclick = () => close();
    if (btnCopyDispatch) {
      btnCopyDispatch.onclick = () => { if (opts.onCopyDispatch) opts.onCopyDispatch(items); };
    }
    if (btnAcceptAll) {
      btnAcceptAll.onclick = async () => {
        const pending = items.filter((x) => x.status === 'pending_review');
        if (!pending.length) return;
        if (Date.now() > acceptAllArmedUntil) {
          acceptAllArmedUntil = Date.now() + 5000;
          btnAcceptAll.classList.add('btn-danger-armed');
          btnAcceptAll.textContent = `再次点击确认采纳 ${pending.length} 条`;
          clearTimeout(acceptAllTimer);
          acceptAllTimer = setTimeout(() => resetAcceptAllBtn(pending.length), 5000);
          return;
        }
        resetAcceptAllBtn(pending.length);
        btnAcceptAll.disabled = true;
        try { if (opts.onAcceptAll) await opts.onAcceptAll(); } finally { btnAcceptAll.disabled = false; }
      };
    }

    function open() { if (drawerEl) { drawerEl.classList.remove('hidden'); render(); } }
    function close() { if (drawerEl) drawerEl.classList.add('hidden'); clearBlobs(); }
    function toggle() { if (isOpen()) close(); else open(); }
    function isOpen() { return Boolean(drawerEl && !drawerEl.classList.contains('hidden')); }
    function setProposals(nextItems) { items = Array.isArray(nextItems) ? nextItems : []; render(); }
    function clear() { items = []; close(); render(); }

    return { open, close, toggle, isOpen, setProposals, clear };
  }

  window.ReviewQueue = { buildInlineDiffEl, buildProposalCardEl, buildDispatchPromptText, createReviewQueue };
})();
