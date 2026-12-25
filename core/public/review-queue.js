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
      btnAcc.textContent = '✓ 采纳修改';
      btnAcc.onclick = async () => {
        btnAcc.disabled = true;
        btnAcc.textContent = '采纳中…';
        try { if (opts.onAccept) await opts.onAccept(prop); } finally { btnAcc.disabled = false; btnAcc.textContent = '✓ 采纳修改'; }
      };
      acts.appendChild(btnAcc);

      const btnDis = document.createElement('button');
      btnDis.type = 'button';
      btnDis.className = 'prop-btn prop-btn-dismiss';
      btnDis.textContent = '✕ 不修改';
      btnDis.title = '放弃这条提案，保持原文不变';
      btnDis.onclick = async () => {
        btnDis.disabled = true;
        btnDis.textContent = '处理中…';
        try { if (opts.onDismiss) await opts.onDismiss(prop); }
        finally { btnDis.disabled = false; btnDis.textContent = '✕ 不修改'; }
      };
      acts.appendChild(btnDis);

      const btnRej = document.createElement('button');
      btnRej.type = 'button';
      btnRej.className = 'prop-btn prop-btn-reject';
      btnRej.textContent = '↩ 打回重改';
      btnRej.onclick = () => {
        if (rejectBox) { rejectBox.classList.toggle('hidden'); return; }
        rejectBox = document.createElement('div');
        rejectBox.className = 'prop-reject-box';
        const ta = document.createElement('textarea');
        ta.placeholder = '写下具体退回意见（如：保留原公式符号，只精简后半句表达）…';
        const row = document.createElement('div');
        row.className = 'prop-acts';
        const sendAuto = document.createElement('button');
        sendAuto.type = 'button';
        sendAuto.className = 'prop-btn prop-btn-accept';
        sendAuto.textContent = '⚡ 打回并自动重派';
        sendAuto.onclick = async () => {
          sendAuto.disabled = true;
          sendOnly.disabled = true;
          try { if (opts.onReject) await opts.onReject(prop, ta.value.trim(), true); }
          finally { sendAuto.disabled = false; sendOnly.disabled = false; }
        };
        const sendOnly = document.createElement('button');
        sendOnly.type = 'button';
        sendOnly.className = 'prop-btn prop-btn-reject';
        sendOnly.textContent = '仅记录打回';
        sendOnly.onclick = async () => {
          sendAuto.disabled = true;
          sendOnly.disabled = true;
          try { if (opts.onReject) await opts.onReject(prop, ta.value.trim(), false); }
          finally { sendAuto.disabled = false; sendOnly.disabled = false; }
        };
        const cancel = document.createElement('button');
        cancel.type = 'button';
        cancel.className = 'prop-btn';
        cancel.textContent = '取消';
        cancel.onclick = () => rejectBox.classList.add('hidden');
        row.appendChild(sendAuto);
        row.appendChild(sendOnly);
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

    card.appendChild(acts);
    return card;
  }

  function computeBacktickFence(text) {
    const runs = String(text || '').match(/`+/g) || [];
    let maxLen = 2;
    for (const r of runs) {
      if (r.length > maxLen) maxLen = r.length;
    }
    return '`'.repeat(maxLen + 1);
  }

  function buildSubmitInstruction(proposalCliPath, { isDocxBlock = false } = {}) {
    const fields = isDocxBlock
      ? '`mdPath`, `targetKind`, `anchor`, `bodyIndex`, `baseText`, `proposedText`, `rationale`, `workerLabel`, `ticketId`'
      : '`mdPath`, `targetKind`, `anchor`/`relSrc`, `baseText`, `proposedText`/`proposedImagePath`, `rationale`, `workerLabel`, `ticketId`';
    const cli = proposalCliPath
      ? `；若当前环境未挂载 PaperPane MCP，请将 JSON 写入临时文件后直接运行：\`node "${proposalCliPath}" submit --json-file <tmp.json>\`（字段：${fields}）`
      : '';
    return `**严禁直接修改或覆盖原文档/原图！** 改完后统一调用 MCP \`submit_revision_proposal(...)\` 暂存提案${cli}。提交后侧栏将自动弹出原地红绿 Diff / 新旧图对比卡片，由我点击「✓ 采纳修改」或「✕ 不修改」决定是否落盘。`;
  }

  function buildSingleTicketPrompt(item, { proposalCliPath = '', extraFeedback = '' } = {}) {
    const isFig = item.targetKind === 'figure';
    const isDocxBlock = !isFig && (/\.docx$/i.test(String(item.mdPath || '')) || (Number.isInteger(item.bodyIndex) && item.bodyIndex >= 0));
    const lines = [
      `请开启一个**独立子代理**针对以下 1 处 PaperPane 论文标注进行修改（1-to-1 暂存提案模式）：`,
      `- 目标文档：\`${item.mdPath || ''}\``,
    ];
    if (isFig) {
      lines.push(`- 目标插图：\`${item.relSrc || ''}\`（本机路径：\`${item.absPath || ''}\`）`);
      if (item.alt) lines.push(`- 图题说明：${item.alt}`);
      lines.push(`- 修改要求：${item.note || '（请结合图题优化版式与清晰度）'}`);
      if (item.prevRationale) lines.push(`- 上一轮修改说明（仅供参考）：${item.prevRationale}`);
      if (extraFeedback) lines.push(`- 本轮打回补充意见：${extraFeedback}`);
      lines.push('- 生成新图时请输出到临时路径（如原目录旁 `*_cand.png`），并通过 `proposedImagePath` 提交暂存提案，**不要覆盖原图**。');
    } else {
      const loc = item.startLine ? `第 ${item.startLine}${item.endLine && item.endLine !== item.startLine ? `-${item.endLine}` : ''} 行` : '';
      lines.push(`- 目标段落：anchor=\`${item.anchor || ''}\`${Number.isInteger(item.bodyIndex) && item.bodyIndex >= 0 ? ` · bodyIndex=${item.bodyIndex}` : ''}${loc ? ` · ${loc}` : ''}`);
      lines.push(`- 修改要求：${item.note || '（请优化学术表达并保持原意准确）'}`);
      if (item.prevRationale) lines.push(`- 上一轮修改说明（仅供参考）：${item.prevRationale}`);
      if (extraFeedback) lines.push(`- 本轮打回补充意见：${extraFeedback}`);
      const rawBody = item.rawText || item.baseText || '';
      if (rawBody) {
        const fence = computeBacktickFence(rawBody);
        lines.push(`- 当前原文（\`baseText\` 请原样回传以便精准 Diff 与防冲突）：\n${fence}\n${rawBody}\n${fence}`);
      }
      if (isDocxBlock) {
        const tmpl = {
          mdPath: item.mdPath || '',
          targetKind: 'block',
          anchor: item.anchor || '',
          bodyIndex: Number.isInteger(item.bodyIndex) && item.bodyIndex >= 0 ? item.bodyIndex : 0,
          baseText: '<原样原文>',
          proposedText: '<修改后文本>',
          rationale: '<修改说明>',
          workerLabel: 'subagent',
        };
        lines.push(`- Word 提交 JSON 模板（请保留 \`bodyIndex\` 以精确回写原段落）：\`${JSON.stringify(tmpl)}\``);
      }
    }
    lines.push('', buildSubmitInstruction(proposalCliPath, { isDocxBlock }));
    return lines.join('\n');
  }

  function buildDispatchPromptText(filePath, openBlocks = [], openFigs = [], rejectedProps = [], { proposalCliPath = '' } = {}) {
    const cliQueue = proposalCliPath ? `（若无 MCP 可运行 \`node "${proposalCliPath}" queue "${filePath || ''}"\` 获取）` : '';
    const lines = [
      `请针对文档 \`${filePath || '(当前文档)'}\` 启动 **1-to-1 子代理并发修改（暂存提案模式）**：`,
      `1. 读取全部待修改工单与打回意见：优先调用 MCP \`list_revision_queue(file_path=...)\`${cliQueue}；`,
      '2. 为每一项待修改工单（段落 B* 或插图 F*）各派一个独立子代理并发处理；',
      `3. ${buildSubmitInstruction(proposalCliPath)}`,
    ];
    if (openBlocks.length || openFigs.length || rejectedProps.length) {
      lines.push('', `当前队列：待改段落 ${openBlocks.length} 处、待改插图 ${openFigs.length} 幅、已打回待重改 ${rejectedProps.length} 条。`);
    }
    return lines.join('\n');
  }

  function createReviewQueue(opts) {
    const drawerEl = document.getElementById('reviewDrawer');
    const listEl = document.getElementById('reviewDrawerList');
    const subEl = document.getElementById('reviewDrawerSub');
    const badgeEl = document.getElementById('reviewBadge');
    const btnAcceptAll = document.getElementById('btnAcceptAllProposals');
    const btnDispatchAll = document.getElementById('btnDispatchAll');
    const btnCopyDispatch = document.getElementById('btnCopyDispatch');
    const modeSel = document.getElementById('dispatchModeSelect');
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
          onReject: (p, fb, auto) => (opts.onReject ? opts.onReject(p, fb, auto) : null),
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
    if (modeSel && opts.getDispatchMode && opts.setDispatchMode) {
      modeSel.value = opts.getDispatchMode();
      modeSel.onchange = () => opts.setDispatchMode(modeSel.value);
    }
    if (btnDispatchAll) {
      btnDispatchAll.onclick = () => { if (opts.onDispatchAll) opts.onDispatchAll(items); };
    }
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

  window.ReviewQueue = { buildInlineDiffEl, buildProposalCardEl, buildSingleTicketPrompt, buildDispatchPromptText, createReviewQueue };
})();
