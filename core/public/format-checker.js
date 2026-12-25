(function () {
  const SENT = '\u25A1';

  function stripNonProse(raw, docKind) {
    let s = String(raw || '').replace(/\r\n/g, '\n');
    s = s.replace(/```[\s\S]*?```/g, SENT);
    s = s.replace(/\$\$[\s\S]*?\$\$/g, SENT);
    s = s.replace(/\\\[[\s\S]*?\\\]/g, SENT);
    s = s.replace(/\\begin\{(equation|align|gather|multline|eqnarray|flalign|verbatim|lstlisting|minted)(\*?)\}[\s\S]*?\\end\{\1\2\}/g, SENT);
    s = s.replace(/`[^`\n]+`/g, SENT);
    s = s.replace(/\\\([\s\S]*?\\\)/g, SENT);
    s = s.replace(/(?<!\\)\$(?!\$)(?:\\.|[^$\\\n])+?\$/g, SENT);
    s = s.replace(/⟦(?:公式|粘贴公式)\d+⟧/g, SENT);
    s = s.replace(/<\/?(?:b|i|sup|sub)>/gi, '');
    s = s.replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1');
    s = s.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
    s = s.replace(/https?:\/\/\S+/gi, SENT);
    s = s.replace(/\[\d+(?:\s*[-–,，]\s*\d+)*\]/g, SENT);
    if (docKind === 'tex') {
      s = s.replace(/(?<!\\)%[^\n]*/g, '');
      s = s.replace(/\\(?:cite[pt]?|ref|eqref|autoref|cref|Cref|label|includegraphics|url|href)\*?(?:\[[^\]]*\])*\s*\{[^}]*\}/g, SENT);
      s = s.replace(/\\(?:textbf|textit|emph|texttt|underline)\s*\{([^}]*)\}/g, '$1');
      s = s.replace(/\\[a-zA-Z]+\*?/g, SENT);
    }
    return s;
  }

  function makeSnippet(raw, maxLen = 72) {
    const clean = String(raw || '').replace(/\u25A1/g, ' ').replace(/\s+/g, ' ').trim();
    return clean.length > maxLen ? `${clean.slice(0, maxLen - 1)}…` : clean;
  }

  function parseNumberSeq(numStr) {
    const raw = String(numStr || '').trim();
    const m = raw.match(/^(?:(\d+)([-.]))?(\d+)$/);
    if (!m) return null;
    return { prefix: m[1] || '', sep: m[2] || '', seq: Number(m[3]) };
  }

  function parseTexHeadingLevel(trimmed) {
    const m = trimmed.match(/^\\(chapter|section|subsection|subsubsection|paragraph)\*?(?:\s*\[[^\]]*\])?\s*\{/);
    if (!m) return 0;
    const map = { chapter: 1, section: 2, subsection: 3, subsubsection: 4, paragraph: 5 };
    return map[m[1]] || 0;
  }

  function isProseLeadIn(plainCap) {
    const t = String(plainCap || '').trim();
    if (!t) return true;
    if (/[。！？.!?]$/.test(t) || t.includes('。')) return true;
    return /^(?:图|表)\s*\d+(?:[-.]\d+)?\s*(?:(?:展示|给出|列出|对比|表明|说明|描绘|统计|反映|显示|总结|比较|验证|呈现)了|表明|所示|可见|可以看出|中(?:展示|给出|列出|表明|可见|所示|可以看出|包含|，)|为(?:了|此|如下))/.test(t);
  }

  function extractCaptionFromBlock(blk, docKind) {
    const raw = String(blk.raw || '');
    const trimmed = raw.trim();
    const labelMatch = raw.match(/\\label\s*\{([^}]+)\}/);
    const texLabel = labelMatch ? labelMatch[1].trim() : '';

    if (docKind === 'tex' && (blk.type === 'image' || blk.type === 'table')) {
      const cm = raw.match(/\\caption(?:\[[^\]]*\])?\s*\{([^{}]+)\}/);
      if (!cm) return null;
      const capTxt = cm[1].trim();
      const km = capTxt.match(/^(图|表)\s*(\d+(?:[-.]\d+)?)(?:\s|[:：.、]|$)/);
      if (km) {
        const parsed = parseNumberSeq(km[2]);
        if (parsed) return { kind: km[1], num: km[2], label: `${km[1]} ${km[2]}`, texLabel, ...parsed, snippet: makeSnippet(capTxt) };
      }
      return null;
    }

    if (blk.type === 'image') {
      const am = trimmed.match(/^!\[([^\]]+)\]\([^)]+\)/);
      if (!am) return null;
      const altTxt = am[1].trim();
      const km = altTxt.match(/^(图|表)\s*(\d+(?:[-.]\d+)?)(?:\s|[:：.、]|$)/);
      if (!km) return null;
      const parsed = parseNumberSeq(km[2]);
      return parsed ? { kind: km[1], num: km[2], label: `${km[1]} ${km[2]}`, texLabel, ...parsed, snippet: makeSnippet(altTxt) } : null;
    }

    const strippedLead = trimmed
      .replace(/^(?:\*\*|<\/?(?:b|i)>)+/gi, '')
      .replace(/(?:\*\*|<\/?(?:b|i)>)+$/gi, '')
      .replace(/<\/?(?:b|i|sup|sub)>/gi, '')
      .trim();
    const capMatch = strippedLead.match(/^(图|表)\s*(\d+(?:[-.]\d+)?)(?:\s|[:：.、]|$)/);
    if (!capMatch) return null;
    if (strippedLead.length > 120 || isProseLeadIn(strippedLead)) return null;
    const parsed = parseNumberSeq(capMatch[2]);
    if (!parsed) return null;
    return { kind: capMatch[1], num: capMatch[2], label: `${capMatch[1]} ${capMatch[2]}`, texLabel, ...parsed, snippet: makeSnippet(strippedLead) };
  }

  function hasCrossRefInProse(cap, cleanProse) {
    const numEsc = cap.num.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const directRe = new RegExp(`${cap.kind}\\s*${numEsc}(?![\\d.-])`);
    if (directRe.test(cleanProse)) return true;
    // Check combined/range refs like "图 2-1 和 2-2", "图 2-1、2-2", "图 2-1~2-3", "图 2-1 至 2-3"
    const prefEsc = cap.prefix ? `${cap.prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[-.]` : '';
    const comboRe = new RegExp(`${cap.kind}\\s*${prefEsc}(\\d+)(?:\\s*(?:[、,，和与及~～至-]|到)\\s*(?:${cap.kind}\\s*)?(?:${prefEsc})?(\\d+))+`, 'g');
    let m;
    while ((m = comboRe.exec(cleanProse)) !== null) {
      const seg = m[0];
      const nums = [];
      const nRe = cap.prefix ? new RegExp(`(?:${prefEsc})?(\\d+)`, 'g') : /(\d+)/g;
      const body = seg.slice(cap.kind.length);
      let nm;
      while ((nm = nRe.exec(body)) !== null) nums.push(Number(nm[1]));
      if (nums.includes(cap.seq)) return true;
      if (/[~～至到]/.test(body) && nums.length >= 2) {
        const lo = Math.min(...nums);
        const hi = Math.max(...nums);
        if (cap.seq >= lo && cap.seq <= hi) return true;
      }
    }
    if (cap.texLabel) {
      const lblEsc = cap.texLabel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const texRefRe = new RegExp(`\\\\(?:ref|autoref|cref|Cref)\\s*\\{(?:[^}]*[,\\s])?${lblEsc}(?:[,\\s][^}]*)?\\}`);
      if (texRefRe.test(cleanProse)) return true;
    }
    return false;
  }

  function analyzeDocument({ blocks = [], docKind = 'md', staleCount = 0 } = {}) {
    const list = Array.isArray(blocks) ? blocks : [];
    const findings = [];
    const add = (item) => findings.push({ id: `fc_${findings.length + 1}`, ...item });

    if (staleCount > 0) {
      add({
        severity: 'error',
        category: '审阅锚点',
        title: `存在 ${staleCount} 处失效审阅锚点`,
        detail: '原文档可能已重编或改写，导致旧待验收提案无法挂载到段落，建议立即清理。',
        snippet: `当前共 ${staleCount} 条未挂载待验收提案`,
        blockIdx: -1,
        actionKind: 'clear_stale',
      });
    }

    const captions = [];
    const eqTags = [];
    const proseTexts = [];
    let prevHeadingLvl = 0;

    list.forEach((blk) => {
      if (!blk || typeof blk !== 'object') return;
      const idx = Number.isInteger(blk.idx) ? blk.idx : -1;
      const raw = String(blk.raw || '');
      const trimmed = raw.trim();
      if (!trimmed || blk.type === 'code' || blk.type === 'texmeta' || blk.type === 'protected') return;

      if (blk.type === 'heading') {
        const lvl = Number(blk.level)
          || (trimmed.match(/^(#{1,6})\s/)?.[1]?.length)
          || parseTexHeadingLevel(trimmed);
        const rawHeadingBody = trimmed
          .replace(/^#{1,6}\s*/, '')
          .replace(/^\\(?:chapter|section|subsection|subsubsection|paragraph)\*?(?:\s*\[[^\]]*\])?\s*\{([\s\S]*)\}\s*$/, '$1')
          .replace(/<\/?(?:b|i|sup|sub)>/gi, '')
          .trim();
        if (!rawHeadingBody) {
          add({
            severity: 'warn', category: '标题规范', title: '检测到空白标题',
            detail: '标题行未包含有效文字，导出目录时将产生空目录项。',
            snippet: makeSnippet(trimmed), blockIdx: idx, anchor: blk.anchor || '',
            tagNote: '补充标题文字或删除空白标题行',
          });
        } else if (prevHeadingLvl > 0 && lvl > prevHeadingLvl + 1) {
          add({
            severity: 'warn', category: '标题规范',
            title: `标题层级跳跃（H${prevHeadingLvl} → H${lvl}）`,
            detail: `上一节为 ${prevHeadingLvl} 级标题，此处直接跳至 ${lvl} 级标题，建议补齐中间层级或调整标题级别。`,
            snippet: makeSnippet(rawHeadingBody), blockIdx: idx, anchor: blk.anchor || '',
            tagNote: `修正标题层级跳跃（当前 H${lvl}，上一级为 H${prevHeadingLvl}）`,
          });
        }
        if (lvl > 0) prevHeadingLvl = lvl;
        return;
      }

      if (blk.type === 'math') {
        const extracted = [];
        const explicitTag = String(blk.tag || '').trim();
        if (explicitTag) {
          extracted.push(explicitTag);
        } else if (docKind !== 'docx') {
          for (const tm of raw.matchAll(/\\tag\*?\{([^{}]+)\}/g)) {
            if (tm[1] && tm[1].trim()) extracted.push(tm[1].trim());
          }
          if (!extracted.length) {
            const tailM = trimmed.match(/(?:^|\s)[(\uff08]\s*(\d+(?:[-.]\d+)?)\s*[)\uff09]\s*$/);
            if (tailM && tailM[1]) extracted.push(tailM[1]);
          }
        }
        for (const rt of extracted) {
          const normTag = rt.replace(/^[(\uff08]|[)\uff09]$/g, '').trim();
          const parsed = parseNumberSeq(normTag);
          if (parsed) {
            eqTags.push({ kind: '式', label: `(${normTag})`, ...parsed, blockIdx: idx, anchor: blk.anchor || '', snippet: makeSnippet(trimmed) });
          }
        }
        return;
      }

      const capInfo = extractCaptionFromBlock(blk, docKind);
      if (capInfo) {
        captions.push({ ...capInfo, blockIdx: idx, anchor: blk.anchor || '', isImageBlock: blk.type === 'image' });
      } else if (blk.type === 'paragraph' || blk.type === 'list' || blk.type === 'blockquote' || blk.type === 'caption') {
        proseTexts.push(raw);
      }

      if (blk.type === 'paragraph' || blk.type === 'list' || blk.type === 'caption') {
        const clean = stripNonProse(raw, docKind);
        if (/[\u4e00-\u9fff]/.test(clean)) {
          const mixIssues = [];
          const badPunc = clean.match(/[\u4e00-\u9fff]\s*[,;:]\s*[\u4e00-\u9fff]/);
          if (badPunc) mixIssues.push(`中文间混用半角标点「${badPunc[0].trim()}」`);
          const mismatchParen = clean.match(/（[^（）()\n]{1,60}\)|\([^（）()\n]{1,60}）/);
          if (mismatchParen) mixIssues.push(`中英文括号不配对「${mismatchParen[0]}」`);
          const halfParenCn = clean.match(/\([\u4e00-\u9fff]{2,30}\)/);
          if (halfParenCn) mixIssues.push(`中文语境使用半角括号「${halfParenCn[0]}」`);
          if (mixIssues.length) {
            add({
              severity: 'warn', category: '标点规范',
              title: mixIssues[0],
              detail: mixIssues.join('；') + '。建议统一改为中文全角标点与括号。',
              snippet: makeSnippet(clean), blockIdx: idx, anchor: blk.anchor || '',
              tagNote: `修正中英文标点/括号混用：${mixIssues.join('；')}`,
            });
          }
          if (blk.type === 'paragraph') {
            const cjkCount = (clean.match(/[\u4e00-\u9fff]/g) || []).length;
            if (cjkCount >= 550) {
              add({
                severity: 'info', category: '段落可读性',
                title: `超长段落未分段（约 ${cjkCount} 字）`,
                detail: '单段超过 550 字在学位论文版面中较难阅读，建议按逻辑层次拆分为 2 段。',
                snippet: makeSnippet(clean), blockIdx: idx, anchor: blk.anchor || '',
                tagNote: `此段偏长（约 ${cjkCount} 字），建议按论述逻辑拆段`,
              });
            }
          }
          if (/[\u4e00-\u9fff] {3,}[\u4e00-\u9fff]/.test(clean)) {
            add({
              severity: 'info', category: '空白规范',
              title: '中文正文存在连续多余空格',
              detail: '检测到 3 个以上连续空格，可能导致 Word 排版对齐异常。',
              snippet: makeSnippet(clean), blockIdx: idx, anchor: blk.anchor || '',
              tagNote: '清理段落中多余连续空格',
            });
          }
        }
      }
    });

    const checkSequence = (items, catName) => {
      const groups = new Map();
      for (const it of items) {
        const gKey = `${it.kind}:${it.prefix}`;
        if (!groups.has(gKey)) groups.set(gKey, []);
        groups.get(gKey).push(it);
      }
      for (const arr of groups.values()) {
        const seen = new Set();
        const seps = new Set();
        let prevSeq = 0;
        for (const it of arr) {
          if (it.sep) seps.add(it.sep);
          const tagNote = it.isImageBlock ? '' : `修正编号问题：${it.label}`;
          if (seen.has(it.seq)) {
            add({
              severity: 'error', category: catName,
              title: `编号重复：${it.label}`,
              detail: `${it.label} 在本文中重复出现，请核对顺延编号。`,
              snippet: it.snippet, blockIdx: it.blockIdx, anchor: it.anchor || '', tagNote,
            });
          } else if (prevSeq > 0 && it.seq < prevSeq) {
            add({
              severity: 'error', category: catName,
              title: `编号乱序：${it.label} 出现在序号 ${prevSeq} 之后`,
              detail: `前文编号已到 ${prevSeq}，此处退回至 ${it.label}，请核对顺序。`,
              snippet: it.snippet, blockIdx: it.blockIdx, anchor: it.anchor || '', tagNote,
            });
          } else if (prevSeq > 0 && it.seq > prevSeq + 1) {
            const sepChar = it.sep || '-';
            const miss = it.prefix ? `${it.prefix}${sepChar}${prevSeq + 1}` : String(prevSeq + 1);
            const missLbl = it.kind === '式' ? `(${miss})` : `${it.kind} ${miss}`;
            add({
              severity: 'error', category: catName,
              title: `编号跳号：疑似缺少 ${missLbl}`,
              detail: `前一编号序号为 ${prevSeq}，此处直接跳至 ${it.label}，请核对是否存在漏号或误删。`,
              snippet: it.snippet, blockIdx: it.blockIdx, anchor: it.anchor || '',
              tagNote: it.isImageBlock ? '' : `检查编号跳号：从序号 ${prevSeq} 跳至 ${it.label}`,
            });
          }
          seen.add(it.seq);
          if (it.seq > prevSeq) prevSeq = it.seq;
        }
        if (seps.size > 1 && arr.length > 0) {
          const last = arr[arr.length - 1];
          add({
            severity: 'warn', category: catName,
            title: `${last.kind}编号分隔符不统一（混用 "-" 与 "."）`,
            detail: '同一章节内的编号建议统一使用「-」或「.」分隔符。',
            snippet: last.snippet, blockIdx: last.blockIdx, anchor: last.anchor || '',
            tagNote: last.isImageBlock ? '' : `统一${last.kind}编号分隔符风格`,
          });
        }
      }
    };
    checkSequence(captions, '图表编号');
    checkSequence(eqTags, '公式编号');

    const cleanProse = proseTexts
      .map((t) => {
        let s = String(t || '').replace(/<\/?(?:b|i|sup|sub)>/gi, '');
        if (docKind === 'tex') s = s.replace(/(?<!\\)%[^\n]*/g, '');
        return s;
      })
      .join('\n');

    for (const cap of captions) {
      if (!hasCrossRefInProse(cap, cleanProse)) {
        add({
          severity: 'warn', category: '交叉引用',
          title: `正文未引用 ${cap.label}`,
          detail: `检测到题注 ${cap.label}，但正文段落中未检索到对应的「${cap.label}」引用，请确认是否遗漏。`,
          snippet: cap.snippet, blockIdx: cap.blockIdx, anchor: cap.anchor || '',
          tagNote: cap.isImageBlock ? '' : `在正文合适位置补充对 ${cap.label} 的引用说明`,
        });
      }
    }

    const sevOrder = { error: 0, warn: 1, info: 2 };
    findings.sort((a, b) => (sevOrder[a.severity] ?? 9) - (sevOrder[b.severity] ?? 9) || (a.blockIdx - b.blockIdx));
    const counts = { error: 0, warn: 0, info: 0 };
    for (const f of findings) {
      if (counts[f.severity] !== undefined) counts[f.severity]++;
    }
    return { findings, counts, totalBlocks: list.length, checkedAt: new Date().toISOString() };
  }

  const SEV_META = {
    error: { label: '严重', cls: 'fc-sev-error' },
    warn: { label: '建议', cls: 'fc-sev-warn' },
    info: { label: '提示', cls: 'fc-sev-info' },
  };

  function createModal(modalEl, opts = {}) {
    if (!modalEl) return null;
    const summaryEl = modalEl.querySelector('#fcSummary');
    const tabsEl = modalEl.querySelector('#fcFilterTabs');
    const listEl = modalEl.querySelector('#fcList');
    const btnRefresh = modalEl.querySelector('#btnFcRefresh');
    let activeFilter = 'all';
    let lastReport = null;

    const renderList = () => {
      if (!listEl) return;
      listEl.textContent = '';
      if (!lastReport) return;
      const items = activeFilter === 'all'
        ? lastReport.findings
        : lastReport.findings.filter((f) => f.severity === activeFilter);
      if (!items.length) {
        const emp = document.createElement('div');
        emp.className = 'fc-empty';
        emp.textContent = lastReport.findings.length === 0
          ? `✓ 已检查 ${lastReport.totalBlocks} 个文档块，未发现明显编号、标点或锚点硬伤！`
          : '当前筛选分类下暂无问题。';
        listEl.appendChild(emp);
        return;
      }
      for (const f of items) {
        const card = document.createElement('div');
        card.className = `fc-item ${SEV_META[f.severity]?.cls || ''}`;
        const head = document.createElement('div');
        head.className = 'fc-item-head';
        const left = document.createElement('div');
        left.className = 'fc-item-title-wrap';
        const badge = document.createElement('span');
        badge.className = `fc-badge ${SEV_META[f.severity]?.cls || ''}`;
        badge.textContent = SEV_META[f.severity]?.label || f.severity;
        const cat = document.createElement('span');
        cat.className = 'fc-cat';
        cat.textContent = f.category;
        const title = document.createElement('span');
        title.className = 'fc-title';
        title.textContent = f.title;
        left.appendChild(badge);
        left.appendChild(cat);
        left.appendChild(title);
        head.appendChild(left);

        const acts = document.createElement('div');
        acts.className = 'fc-item-acts';
        if (f.actionKind === 'clear_stale' && typeof opts.onClearStale === 'function') {
          const btnClr = document.createElement('button');
          btnClr.type = 'button';
          btnClr.className = 'btn btn-primary btn-sm';
          btnClr.textContent = '🧹 立即清理';
          btnClr.onclick = async () => {
            btnClr.disabled = true;
            try { await opts.onClearStale(); run(); } finally { btnClr.disabled = false; }
          };
          acts.appendChild(btnClr);
        } else if (f.blockIdx >= 0) {
          if (typeof opts.onJumpBlock === 'function') {
            const btnJump = document.createElement('button');
            btnJump.type = 'button';
            btnJump.className = 'btn btn-outline btn-sm';
            btnJump.textContent = '定位';
            btnJump.onclick = () => { close(); opts.onJumpBlock(f.blockIdx, f); };
            acts.appendChild(btnJump);
          }
          if (f.tagNote && typeof opts.onTagBlock === 'function') {
            const btnTag = document.createElement('button');
            btnTag.type = 'button';
            btnTag.className = 'btn btn-soft btn-sm';
            btnTag.textContent = '标为待改';
            btnTag.title = '给该段落贴上待修改标签（若已有手写备注则自动追加保留，绝不覆盖）';
            btnTag.onclick = async () => {
              btnTag.disabled = true;
              try {
                const ok = await opts.onTagBlock(f);
                if (ok !== false) btnTag.textContent = '✓ 已标记';
                else btnTag.disabled = false;
              } catch { btnTag.disabled = false; }
            };
            acts.appendChild(btnTag);
          }
        }
        head.appendChild(acts);
        card.appendChild(head);

        const detail = document.createElement('div');
        detail.className = 'fc-detail';
        detail.textContent = f.detail || '';
        card.appendChild(detail);

        if (f.snippet) {
          const snip = document.createElement('div');
          snip.className = 'fc-snippet';
          snip.textContent = f.snippet;
          card.appendChild(snip);
        }
        listEl.appendChild(card);
      }
    };

    const syncTabs = () => {
      if (!tabsEl || !lastReport) return;
      const c = lastReport.counts;
      const total = lastReport.findings.length;
      const labels = {
        all: `全部 (${total})`,
        error: `严重 (${c.error})`,
        warn: `建议 (${c.warn})`,
        info: `提示 (${c.info})`,
      };
      tabsEl.querySelectorAll('[data-fc-filter]').forEach((btn) => {
        const k = btn.dataset.fcFilter;
        if (labels[k]) btn.textContent = labels[k];
        btn.classList.toggle('active', k === activeFilter);
      });
    };

    const run = () => {
      const ctx = typeof opts.getContext === 'function' ? opts.getContext() : {};
      lastReport = analyzeDocument(ctx || {});
      if (summaryEl) {
        const { error, warn, info } = lastReport.counts;
        const total = lastReport.findings.length;
        summaryEl.textContent = total === 0
          ? `共扫描 ${lastReport.totalBlocks} 个块 · 全部通过`
          : `共扫描 ${lastReport.totalBlocks} 个块 · 严重 ${error} · 建议 ${warn} · 提示 ${info}`;
      }
      syncTabs();
      renderList();
      return lastReport;
    };

    const open = () => {
      activeFilter = 'all';
      run();
      modalEl.classList.remove('hidden');
    };

    const close = () => {
      modalEl.classList.add('hidden');
    };

    if (tabsEl) {
      tabsEl.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-fc-filter]');
        if (!btn) return;
        activeFilter = btn.dataset.fcFilter || 'all';
        syncTabs();
        renderList();
      });
    }
    if (btnRefresh) btnRefresh.addEventListener('click', () => run());

    return { open, close, run, isOpen: () => !modalEl.classList.contains('hidden') };
  }

  window.PaperPaneChecker = { analyzeDocument, createModal, stripNonProse };
})();
