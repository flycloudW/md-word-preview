(function () {
  const TYPE_LABELS = {
    heading: '标题',
    math: '公式',
    image: '插图',
    table: '三线表',
    caption: '图题/表题',
    list: '列表',
    blockquote: '引用',
    code: '代码块',
    hr: '分隔线',
    texmeta: 'TeX 指令',
    protected: 'Word 保护对象',
    paragraph: '正文',
  };

  function isTexPath(p) {
    return Boolean(window.TexParser && window.TexParser.isTexFile(p));
  }

  function isDocxPath(p) {
    return /\.docx$/i.test(String(p || '').trim());
  }

  function parseDocBlocks(text, isTex) {
    return isTex && window.TexParser ? window.TexParser.parseTexBlocks(text) : parseBlocks(text);
  }

  function parseDocImageMeta(raw, isTex, blk = null) {
    if (blk && blk.imageRel) return { alt: blk.imageAlt || '', src: blk.imageRel };
    return isTex && window.TexParser ? window.TexParser.parseTexImageMeta(raw) : parseImageMeta(raw);
  }

  const DOCX_SAFE_TAGS = new Set([
    'math', 'mrow', 'mi', 'mn', 'mo', 'mtext', 'mfrac', 'msup', 'msub', 'msubsup',
    'msqrt', 'mroot', 'mover', 'munder', 'mtable', 'mtr', 'mtd', 'span', 'br',
    'sup', 'sub', 'strong', 'em', 'b', 'i',
  ]);
  const DOCX_SAFE_ATTRS = new Set(['xmlns', 'display', 'class']);
  const DOCX_TAG_OPEN = { b: '<strong>', i: '<em>', sup: '<sup class="paper-cite">', sub: '<sub>' };
  const DOCX_TAG_CLOSE = { b: '</strong>', i: '</em>', sup: '</sup>', sub: '</sub>' };
  const DOCX_RICH_HINT_RE = /⟦公式\d+⟧|<(?:b|i|sup|sub)>/i;

  function sanitizeDocxMathHtml(rawHtml) {
    const s = String(rawHtml || '');
    if (!s || typeof DOMParser === 'undefined') return escHtml(s);
    try {
      const doc = new DOMParser().parseFromString(`<div>${s}</div>`, 'text/html');
      const root = doc.body.firstElementChild;
      if (!root) return '';
      const walk = (node) => {
        for (const ch of Array.from(node.childNodes)) {
          if (ch.nodeType === 3) continue;
          if (ch.nodeType !== 1) { ch.remove(); continue; }
          const tag = ch.tagName.toLowerCase();
          if (!DOCX_SAFE_TAGS.has(tag)) { ch.remove(); continue; }
          for (const attr of Array.from(ch.attributes)) {
            if (!DOCX_SAFE_ATTRS.has(attr.name.toLowerCase())) ch.removeAttribute(attr.name);
          }
          walk(ch);
        }
      };
      walk(root);
      return root.innerHTML;
    } catch {
      return escHtml(s);
    }
  }

  function renderDocxRichInline(raw, inlineMaths = null) {
    const mathMap = new Map();
    if (Array.isArray(inlineMaths)) {
      for (const im of inlineMaths) {
        if (im && im.idx) mathMap.set(String(im.idx), sanitizeDocxMathHtml(im.mathml || ''));
      }
    }
    const s = String(raw || '');
    const tokRe = /(⟦公式(\d+)⟧|<(\/)?(b|i|sup|sub)>)/gi;
    const tokens = [];
    let last = 0;
    let m;
    while ((m = tokRe.exec(s)) !== null) {
      if (m.index > last) tokens.push({ kind: 'text', raw: s.slice(last, m.index) });
      if (m[2] !== undefined) {
        tokens.push({ kind: 'math', raw: m[0], idx: m[2] });
      } else {
        tokens.push({ kind: m[3] ? 'close' : 'open', raw: m[0], tag: m[4].toLowerCase() });
      }
      last = m.index + m[0].length;
    }
    if (last < s.length) tokens.push({ kind: 'text', raw: s.slice(last) });

    const stack = [];
    const matchedOpen = new Set();
    const matchedClose = new Set();
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      if (tok.kind === 'open') {
        stack.push({ i, tag: tok.tag });
      } else if (tok.kind === 'close') {
        let hit = -1;
        for (let k = stack.length - 1; k >= 0; k--) {
          if (stack[k].tag === tok.tag) { hit = k; break; }
        }
        if (hit >= 0) {
          matchedOpen.add(stack[hit].i);
          matchedClose.add(i);
          stack.length = hit;
        }
      }
    }

    let out = '';
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      if (tok.kind === 'text') {
        out += escHtml(tok.raw).replace(/\n/g, '<br/>');
      } else if (tok.kind === 'math') {
        out += mathMap.has(tok.idx)
          ? `<span class="paper-math-inline">${mathMap.get(tok.idx)}</span>`
          : escHtml(tok.raw);
      } else if (tok.kind === 'open' && matchedOpen.has(i)) {
        out += DOCX_TAG_OPEN[tok.tag];
      } else if (tok.kind === 'close' && matchedClose.has(i)) {
        out += DOCX_TAG_CLOSE[tok.tag];
      } else {
        out += escHtml(tok.raw);
      }
    }
    return out;
  }

  function snapDocxCaretPos(s, caretPos) {
    const tokenRe = /⟦公式\d+⟧|<\/?(?:b|i|sup|sub)>/gi;
    let m;
    while ((m = tokenRe.exec(s)) !== null) {
      const start = m.index;
      const end = start + m[0].length;
      if (start < caretPos && caretPos < end) return end;
      if (start >= caretPos) break;
    }
    return caretPos;
  }

  function renderDocxPlain(text, caretPos = -1, inlineMaths = null) {
    const s = String(text || '');
    if (Number.isInteger(caretPos) && caretPos >= 0 && caretPos <= s.length) {
      const safePos = snapDocxCaretPos(s, caretPos);
      let sentinel = '\u0000DOCX_CARET\u0000';
      while (s.includes(sentinel)) sentinel = `\u0000${sentinel.slice(1, -1)}_\u0000`;
      const rendered = renderDocxRichInline(`${s.slice(0, safePos)}${sentinel}${s.slice(safePos)}`, inlineMaths);
      return rendered.replace(sentinel, () => CARET_HTML);
    }
    return renderDocxRichInline(s, inlineMaths);
  }

  function renderDocxEscaped(text, caretPos = -1) {
    const s = String(text || '');
    if (Number.isInteger(caretPos) && caretPos >= 0 && caretPos <= s.length) {
      return `${escHtml(s.slice(0, caretPos)).replace(/\n/g, '<br/>')}${CARET_HTML}${escHtml(s.slice(caretPos)).replace(/\n/g, '<br/>')}`;
    }
    return escHtml(s).replace(/\n/g, '<br/>');
  }

  function renderDocxBlockHtml(blk, caretPos = -1) {
    if (blk.type === 'math' && blk.mathml) {
      const mml = sanitizeDocxMathHtml(blk.mathml);
      if (blk.tag) {
        return `<div class="paper-math-block"><div class="paper-math-row"><span class="paper-math-spacer" aria-hidden="true"></span><div class="paper-math-core">${mml}</div><span class="paper-math-tag">${escHtml(blk.tag)}</span></div></div>`;
      }
      return `<div class="paper-math-block"><div class="paper-math-core">${mml}</div></div>`;
    }
    if (blk.type === 'image' && blk.imageRel) {
      return `<figure class="paper-figure"><img class="paper-img" data-docx-rel="${escHtml(blk.imageRel)}" alt="${escHtml(blk.imageAlt || '')}" /><figcaption class="paper-img-alt">${escHtml(blk.imageAlt || blk.imageRel)}</figcaption></figure>`;
    }
    if (blk.type === 'protected') {
      return `<div class="docx-protected-chip"><span class="docx-lock-badge">🔒 Word 原生保护</span><span>${escHtml(blk.raw || '')}</span></div>`;
    }
    if (blk.type === 'table') return renderTableHtml(blk.raw || '', caretPos);
    const im = blk.inlineMaths || null;
    const hasInlineMaths = Array.isArray(im) && im.length > 0;
    const renderInner = (rawText) => {
      if (caretPos < 0 && blk.htmlPreview) return sanitizeDocxMathHtml(blk.htmlPreview);
      if (!blk.htmlPreview && !blk.hasRich && !hasInlineMaths && (caretPos < 0 || !DOCX_RICH_HINT_RE.test(String(rawText || '')))) {
        return renderDocxEscaped(rawText, caretPos);
      }
      return renderDocxPlain(rawText, caretPos, im);
    };
    if (blk.type === 'heading') {
      const lvl = Math.max(1, Math.min(4, Number(blk.level) || 2));
      return `<h${lvl} class="paper-h paper-h${lvl}">${renderInner(blk.raw || '')}</h${lvl}>`;
    }
    if (blk.type === 'caption') {
      return `<div class="paper-caption">${renderInner(blk.raw || '')}</div>`;
    }
    if (blk.type === 'list') {
      return `<ul class="paper-list"><li>${renderInner(blk.raw || '')}</li></ul>`;
    }
    const raw = String(blk.raw || '');
    const noIndent = /^(?:式中|其中|注[:：]|注意[:：])/.test(raw.trim());
    return `<p class="paper-p${noIndent ? ' no-indent' : ''}">${renderInner(raw)}</p>`;
  }

  function renderDocBlockHtml(blk, isTex, caretPos = -1, autoEqNum = 0, isDocx = false) {
    if (isDocx) return renderDocxBlockHtml(blk, caretPos);
    if (isTex && window.TexParser) {
      return window.TexParser.renderTexBlockHtml(
        blk,
        { escHtml, renderKatex, caretHtml: CARET_HTML },
        caretPos,
        autoEqNum,
      );
    }
    return renderBlockHtml(blk, caretPos);
  }

  function detectEol(text) {
    return text.includes('\r\n') ? '\r\n' : '\n';
  }

  function isTableSep(line) {
    return /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/.test(line || '');
  }

  function isListLine(line) {
    return /^\s*(?:[-*+]\s+|\d+\.\s+)/.test(line || '');
  }

  const IMAGE_LINE_RE = /^!\[([^\]]*)\]\((<[^>]+>|(?:[^()]|\([^)]*\))+?)(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)\s*$/;

  function cleanImgSrcAttr(rawSrc) {
    let s = String(rawSrc || '').trim();
    if (s.startsWith('<') && s.endsWith('>')) s = s.slice(1, -1).trim();
    return s;
  }

  function isBlockBoundary(lines, i) {
    const t = (lines[i] || '').trim();
    if (!t) return true;
    if (/^#{1,6}\s+/.test(t)) return true;
    if (/^```/.test(t) || t.startsWith('$$')) return true;
    if (IMAGE_LINE_RE.test(t)) return true;
    if (/^(?:---|\*\*\*|___)\s*$/.test(t)) return true;
    if (t.startsWith('>') || isListLine(lines[i])) return true;
    if (t.includes('|') && isTableSep(lines[i + 1])) return true;
    return false;
  }

  function parseBlocks(text) {
    const rawLines = String(text || '').split(/\r?\n/);
    const blocks = [];
    let i = 0;
    while (i < rawLines.length) {
      const line = rawLines[i];
      const t = line.trim();
      if (!t) { i++; continue; }

      const start = i;
      if (/^```/.test(t)) {
        if (t.length >= 6 && t.slice(3).includes('```')) {
          i++;
        } else {
          i++;
          while (i < rawLines.length && !/^```/.test(rawLines[i].trim())) i++;
          if (i < rawLines.length) i++;
        }
        blocks.push({ startLine: start, endLine: i - 1, type: 'code', raw: rawLines.slice(start, i).join('\n') });
        continue;
      }
      if (t.startsWith('$$')) {
        if (t.length >= 4 && t.endsWith('$$')) {
          i++;
        } else {
          i++;
          while (i < rawLines.length && !rawLines[i].trim().endsWith('$$')) i++;
          if (i < rawLines.length) i++;
        }
        blocks.push({ startLine: start, endLine: i - 1, type: 'math', raw: rawLines.slice(start, i).join('\n') });
        continue;
      }
      if (/^#{1,6}\s+/.test(t)) {
        i++;
        blocks.push({ startLine: start, endLine: start, type: 'heading', raw: line });
        continue;
      }
      if (/^(?:---|\*\*\*|___)\s*$/.test(t)) {
        i++;
        blocks.push({ startLine: start, endLine: start, type: 'hr', raw: line });
        continue;
      }
      if (IMAGE_LINE_RE.test(t)) {
        i++;
        blocks.push({ startLine: start, endLine: start, type: 'image', raw: line });
        continue;
      }
      if (t.includes('|') && isTableSep(rawLines[i + 1])) {
        i += 2;
        while (i < rawLines.length && rawLines[i].trim() && rawLines[i].includes('|')) i++;
        blocks.push({ startLine: start, endLine: i - 1, type: 'table', raw: rawLines.slice(start, i).join('\n') });
        continue;
      }
      if (t.startsWith('>')) {
        i++;
        while (i < rawLines.length && rawLines[i].trim().startsWith('>')) i++;
        blocks.push({ startLine: start, endLine: i - 1, type: 'blockquote', raw: rawLines.slice(start, i).join('\n') });
        continue;
      }
      if (isListLine(line)) {
        i++;
        while (i < rawLines.length && rawLines[i].trim() && (isListLine(rawLines[i]) || /^\s{2,}\S/.test(rawLines[i]))) i++;
        blocks.push({ startLine: start, endLine: i - 1, type: 'list', raw: rawLines.slice(start, i).join('\n') });
        continue;
      }
      i++;
      while (i < rawLines.length && !isBlockBoundary(rawLines, i)) i++;
      const raw = rawLines.slice(start, i).join('\n');
      const isCaption = (i - start === 1) && /^(?:图|表)\s*[0-9A-Za-z]+[-—.][0-9A-Za-z]+/.test(t);
      blocks.push({ startLine: start, endLine: i - 1, type: isCaption ? 'caption' : 'paragraph', raw });
    }
    return { blocks, lines: rawLines, eol: detectEol(String(text || '')) };
  }

  function spliceBlockText(fullText, block, newRaw) {
    const eol = detectEol(fullText);
    const lines = String(fullText || '').split(/\r?\n/);
    const replacement = String(newRaw || '').replace(/\r\n/g, '\n').split('\n');
    lines.splice(block.startLine, block.endLine - block.startLine + 1, ...replacement);
    return lines.join(eol);
  }

  function insertAfterBlockText(fullText, block, newRaw) {
    const eol = detectEol(fullText);
    const lines = String(fullText || '').split(/\r?\n/);
    const insertLines = ['', ...String(newRaw || '').replace(/\r\n/g, '\n').split('\n')];
    lines.splice(block.endLine + 1, 0, ...insertLines);
    return lines.join(eol);
  }

  function deleteBlockText(fullText, block) {
    const eol = detectEol(fullText);
    const lines = String(fullText || '').split(/\r?\n/);
    let delStart = block.startLine;
    let delCount = block.endLine - block.startLine + 1;
    if (delStart + delCount < lines.length && !lines[delStart + delCount].trim()) delCount++;
    else if (delStart > 0 && !lines[delStart - 1].trim()) { delStart--; delCount++; }
    lines.splice(delStart, delCount);
    return lines.join(eol);
  }

  function escHtml(s) {
    return String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function renderKatex(tex, displayMode) {
    const clean = String(tex || '').trim();
    if (!clean) return '';
    if (window.temml && typeof window.temml.renderToString === 'function') {
      try {
        let tagText = '';
        let bodyTex = clean;
        if (displayMode) {
          const tm = bodyTex.match(/\\tag(\*)?\{([^{}]+)\}\s*$/);
          if (tm) {
            tagText = tm[1] ? tm[2].trim() : `(${tm[2].trim()})`;
            bodyTex = bodyTex.slice(0, tm.index).trim();
          }
        }
        const mml = window.temml.renderToString(bodyTex, {
          displayMode: Boolean(displayMode),
          xml: false,
          annotate: false,
          throwOnError: true,
          strict: false,
          trust: false,
          colorIsTextColor: true,
        });
        if (!displayMode) return mml;
        if (tagText) {
          return `<div class="paper-math-row"><span class="paper-math-spacer" aria-hidden="true"></span><div class="paper-math-core">${mml}</div><span class="paper-math-tag">${escHtml(tagText)}</span></div>`;
        }
        return `<div class="paper-math-core">${mml}</div>`;
      } catch {}
    }
    if (window.katex && typeof window.katex.renderToString === 'function') {
      try {
        return window.katex.renderToString(clean, {
          displayMode: Boolean(displayMode),
          throwOnError: false,
          strict: false,
          trust: false,
        });
      } catch {}
    }
    return `<code class="math-fallback">${escHtml(clean)}</code>`;
  }

  const CARET_HTML = '<span class="preview-caret" aria-hidden="true"></span>';

  function renderInline(text, caretPos = -1) {
    const src = String(text || '');
    const hasCaret = Number.isInteger(caretPos) && caretPos >= 0 && caretPos <= src.length;
    const tokens = [];
    const stash = (html) => {
      const idx = tokens.length;
      tokens.push(html);
      return `\u0000T${idx}\u0000`;
    };
    let caretEmitted = false;
    let out = '';

    for (let i = 0; i < src.length; i++) {
      if (hasCaret && !caretEmitted && i === caretPos) {
        out += stash(CARET_HTML);
        caretEmitted = true;
      }
      if (src[i] === '`') {
        const end = src.indexOf('`', i + 1);
        if (end > i + 1) {
          const active = hasCaret && caretPos > i && caretPos <= end + 1;
          if (active) caretEmitted = true;
          out += stash(`<code class="paper-code-inline${active ? ' caret-active' : ''}">${escHtml(src.slice(i + 1, end))}</code>`);
          i = end;
          continue;
        }
      }
      if (src[i] === '\\' && src[i + 1] === '$') {
        out += stash('$');
        if (hasCaret && caretPos === i + 1) { out += stash(CARET_HTML); caretEmitted = true; }
        i++;
        continue;
      }
      if (src[i] === '$' && src[i + 1] !== '$') {
        let j = i + 1;
        let found = -1;
        while (j < src.length) {
          if (src[j] === '\\') { j += 2; continue; }
          if (src[j] === '$') { found = j; break; }
          j++;
        }
        if (found > i + 1) {
          const active = hasCaret && caretPos > i && caretPos <= found + 1;
          if (active) caretEmitted = true;
          const tex = src.slice(i + 1, found);
          out += stash(`<span class="paper-math-inline${active ? ' caret-active' : ''}">${renderKatex(tex, false)}</span>`);
          i = found;
          continue;
        }
      }
      out += src[i];
    }
    if (hasCaret && !caretEmitted) out += stash(CARET_HTML);

    let html = escHtml(out);
    html = html.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (full, label, rawHref) => {
      if (rawHref.includes('\u0000')) return full;
      const href = rawHref.trim();
      const probe = href.replace(/[\u0000-\u0020]+/g, '');
      const hasCtrlInScheme = /^[^:/?#]*[\u0000-\u001f]/.test(href);
      const safe = !hasCtrlInScheme && (/^(?:https?:|mailto:|#|\/|\.\.?\/)/i.test(probe) || !/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(probe));
      if (!safe) return label;
      return `<a class="paper-link" href="${href}" target="_blank" rel="noopener noreferrer">${label}</a>`;
    });
    html = html.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    html = html.replace(/(?<!\*)\*([^*]+)\*(?!\*)/g, '<em>$1</em>');
    html = html.replace(/\[(\d+(?:\s*[-–,，]\s*\d+)*)\]/g, '<sup class="paper-cite">[$1]</sup>');
    return html.replace(/\u0000T(\d+)\u0000/g, (_, k) => tokens[Number(k)]);
  }

  function splitTableRow(line) {
    let s = String(line || '').trim();
    if (s.startsWith('|')) s = s.slice(1);
    if (s.endsWith('|')) s = s.slice(0, -1);
    const cells = [];
    let cur = '';
    let inMath = false;
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (ch === '\\' && i + 1 < s.length) { cur += ch + s[i + 1]; i++; continue; }
      if (ch === '$') inMath = !inMath;
      if (ch === '|' && !inMath) { cells.push(cur.trim()); cur = ''; continue; }
      cur += ch;
    }
    cells.push(cur.trim());
    return cells;
  }

  function renderTableHtml(raw, caretPos = -1) {
    const rawLines = raw.split(/\r?\n/);
    let caretRow = -1;
    let caretCol = -1;
    if (caretPos >= 0) {
      let acc = 0;
      for (let r = 0; r < rawLines.length; r++) {
        const len = rawLines[r].length;
        if (caretPos >= acc && caretPos <= acc + len) {
          caretRow = r;
          const prefix = rawLines[r].slice(0, caretPos - acc).replace(/^\s*\|/, '');
          caretCol = splitTableRow(prefix).length - 1;
          break;
        }
        acc += len + 1;
      }
    }
    const lines = rawLines.filter((l) => l.trim());
    if (lines.length < 2) return `<p class="paper-p">${renderInline(raw, caretPos)}</p>`;
    const headers = splitTableRow(lines[0]);
    const aligns = splitTableRow(lines[1]).map((c) => {
      if (c.startsWith(':') && c.endsWith(':')) return 'center';
      if (c.endsWith(':')) return 'right';
      return 'left';
    });
    const ths = headers.map((h, i) => {
      const act = caretRow === 0 && caretCol === i ? ' class="caret-cell"' : '';
      return `<th${act} style="text-align:${aligns[i] || 'center'}">${renderInline(h)}</th>`;
    }).join('');
    const rows = lines.slice(2).map((ln, rIdx) => {
      const cols = splitTableRow(ln);
      const tds = headers.map((_, i) => {
        const act = caretRow === rIdx + 2 && caretCol === i ? ' class="caret-cell"' : '';
        return `<td${act} style="text-align:${aligns[i] || 'left'}">${renderInline(cols[i] || '')}</td>`;
      }).join('');
      return `<tr>${tds}</tr>`;
    }).join('');
    return `<div class="paper-table-wrap"><table class="paper-table"><thead><tr>${ths}</tr></thead><tbody>${rows}</tbody></table></div>`;
  }

  function renderBlockHtml(block, caretPos = -1) {
    const raw = block.raw;
    if (block.type === 'heading') {
      const m = raw.match(/^(#{1,6}\s+)(.*)$/);
      const lvl = m ? Math.min(4, m[1].trim().length) : 2;
      const body = m ? m[2] : raw;
      const adj = caretPos >= 0 && m ? Math.max(0, caretPos - m[1].length) : caretPos;
      return `<h${lvl} class="paper-h paper-h${lvl}">${renderInline(body, adj)}</h${lvl}>`;
    }
    if (block.type === 'math') {
      let inner = raw.trim().replace(/^\$\$/, '').replace(/\$\$$/, '').trim();
      return `<div class="paper-math-block">${renderKatex(inner, true)}</div>`;
    }
    if (block.type === 'image') {
      const m = raw.trim().match(IMAGE_LINE_RE);
      const alt = m ? m[1] : '';
      const src = m ? cleanImgSrcAttr(m[2]) : '';
      return `<figure class="paper-figure"><img class="paper-img" data-rel-src="${escHtml(src)}" alt="${escHtml(alt)}" /><figcaption class="paper-img-alt">${escHtml(alt || src)}</figcaption></figure>`;
    }
    if (block.type === 'table') return renderTableHtml(raw, caretPos);
    if (block.type === 'caption') {
      const lead = raw.length - raw.trimStart().length;
      const adj = caretPos >= 0 ? Math.max(0, caretPos - lead) : -1;
      return `<div class="paper-caption">${renderInline(raw.trim(), adj)}</div>`;
    }
    if (block.type === 'hr') return '<hr class="paper-hr" />';
    if (block.type === 'code') {
      const code = raw.replace(/^```[^\n]*\n?/, '').replace(/\n?```\s*$/, '');
      return `<pre class="paper-pre"><code>${escHtml(code)}</code></pre>`;
    }
    if (block.type === 'blockquote') {
      const lines = raw.split(/\r?\n/).map((l) => renderInline(l.replace(/^\s*>\s?/, ''))).join('<br/>');
      return `<blockquote class="paper-quote">${lines}</blockquote>`;
    }
    if (block.type === 'list') {
      const lines = raw.split(/\r?\n/);
      const ordered = /^\s*\d+\.\s+/.test(lines[0] || '');
      const items = lines.map((l) => `<li>${renderInline(l.replace(/^\s*(?:[-*+]|\d+\.)\s+/, ''))}</li>`).join('');
      return ordered ? `<ol class="paper-list">${items}</ol>` : `<ul class="paper-list">${items}</ul>`;
    }
    const noIndent = /^(?:式中|其中|注[:：]|注意[:：])/.test(raw.trim());
    return `<p class="paper-p${noIndent ? ' no-indent' : ''}">${renderInline(raw.replace(/\n/g, ' '), caretPos)}</p>`;
  }

  function mapFontFamily(cn, en) {
    const enPart = en ? `"${en}"` : '"Times New Roman"';
    const cnName = cn || 'SimSun';
    const isSans = /Hei|YaHei|DengXian|PingFang/i.test(cnName);
    const fallback = isSans
      ? '"SimHei", "Heiti SC", "PingFang SC", "Noto Sans CJK SC", sans-serif'
      : '"SimSun", "Songti SC", "Noto Serif CJK SC", "Source Han Serif SC", serif';
    return `${enPart}, "${cnName}", ${fallback}`;
  }

  function applyPresetStyle(sheetEl, preset) {
    if (!sheetEl) return;
    const p = preset || {};
    const bodySz = Number(p.body_size_pt) || 12;
    const bodyPx = (bodySz * 96) / 72;
    const lh = p.line_spacing_type === 'exact'
      ? `${((Number(p.line_spacing_val) || 20) * 96) / 72}px`
      : String(Number(p.line_spacing_val) || 1.5);
    const indent = `${p.first_line_indent_chars ?? 2}em`;

    sheetEl.style.setProperty('--paper-font-body', mapFontFamily(p.body_font_cn || 'SimSun', p.body_font_en || 'Times New Roman'));
    sheetEl.style.setProperty('--paper-font-h1', mapFontFamily((p.h1 && p.h1.font_cn) || 'SimHei', p.body_font_en || 'Times New Roman'));
    sheetEl.style.setProperty('--paper-font-h2', mapFontFamily((p.h2 && p.h2.font_cn) || 'SimHei', p.body_font_en || 'Times New Roman'));
    sheetEl.style.setProperty('--paper-font-h3', mapFontFamily((p.h3 && p.h3.font_cn) || 'SimHei', p.body_font_en || 'Times New Roman'));
    sheetEl.style.setProperty('--paper-body-size', `${bodyPx.toFixed(2)}px`);
    sheetEl.style.setProperty('--paper-line-height', lh);
    sheetEl.style.setProperty('--paper-indent', indent);
    sheetEl.style.setProperty('--paper-h1-size', `${(((p.h1 && p.h1.size_pt) || 16) * 96 / 72).toFixed(2)}px`);
    sheetEl.style.setProperty('--paper-h2-size', `${(((p.h2 && p.h2.size_pt) || 14) * 96 / 72).toFixed(2)}px`);
    sheetEl.style.setProperty('--paper-h3-size', `${(((p.h3 && p.h3.size_pt) || 12) * 96 / 72).toFixed(2)}px`);
    sheetEl.style.setProperty('--paper-h1-align', (p.h1 && p.h1.align) || 'center');
    sheetEl.style.setProperty('--paper-h2-align', (p.h2 && p.h2.align) || 'left');
    sheetEl.style.setProperty('--paper-h3-align', (p.h3 && p.h3.align) || 'left');
  }

  function autoResize(ta) {
    ta.style.height = 'auto';
    ta.style.height = `${Math.max(44, ta.scrollHeight + 4)}px`;
  }

  const INTERACTIVE_BLOCK_UI_SEL = [
    'button', 'a', 'input', 'select', 'textarea',
    '.fig-tag-bar', '.blk-tag-bar', '.fig-tag-banner', '.blk-tag-banner',
    '.fig-tag-ghost', '.fig-tag-editor', '.prop-review-card',
    '.block-editor', '.block-editor-box', '.soft-unlock-bar',
    '[data-fig-ui="1"]', '[data-blk-ui="1"]', '[data-prop-ui="1"]',
  ].join(', ');

  function buildEditorBox(block, callbacks, { isTex = false, isDocx = false, autoEqNum = 0, forceUnlock = false } = {}) {
    const wrap = document.createElement('div');
    wrap.className = 'block-editor-box';

    const curRole = block.role || (block.type === 'heading' ? `h${Math.min(3, block.level || 1)}` : block.type);
    const roleSelectHtml = (isDocx && block.type !== 'table')
      ? `<select class="be-role-select" title="选择该段落的语义角色（保存时按所选规范自动排版）">
          <option value="paragraph"${curRole === 'paragraph' ? ' selected' : ''}>正文</option>
          <option value="h1"${curRole === 'h1' ? ' selected' : ''}>一级标题</option>
          <option value="h2"${curRole === 'h2' ? ' selected' : ''}>二级标题</option>
          <option value="h3"${curRole === 'h3' ? ' selected' : ''}>三级标题</option>
          <option value="caption"${curRole === 'caption' ? ' selected' : ''}>图题/表题</option>
          <option value="list"${curRole === 'list' ? ' selected' : ''}>列表项</option>
        </select>`
      : '';
    const locLabel = isDocx ? `Word 块 #${(block.bodyIndex ?? block.startLine) + 1}` : `第 ${block.startLine + 1} 行`;
    const unlockBadge = forceUnlock ? '<span class="be-unlock-badge">🔓 已解锁</span>' : '';

    const bar = document.createElement('div');
    bar.className = 'block-editor-bar';
    bar.innerHTML = `
      <span class="block-editor-tag">${TYPE_LABELS[block.type] || '段落'} · ${locLabel}${unlockBadge}</span>
      ${roleSelectHtml}
      <div class="block-editor-actions">
        <button type="button" class="be-btn be-primary" data-act="done" title="应用修改 (Ctrl+Enter)">完成</button>
        <button type="button" class="be-btn be-save" data-act="save" title="应用并保存到原文件 (Ctrl+S)">保存</button>
        <button type="button" class="be-btn" data-act="insert" title="在此块下方新增一个段落">+ 下方插段</button>
        <button type="button" class="be-btn be-danger" data-act="delete" title="删除当前块">删除</button>
        <button type="button" class="be-btn" data-act="cancel" title="放弃本次修改 (Esc)">取消</button>
      </div>`;

    const roleSel = bar.querySelector('.be-role-select');
    const getRole = () => (roleSel ? roleSel.value : (block.role || ''));

    const ta = document.createElement('textarea');
    const useMono = block.type === 'math' || block.type === 'table' || block.type === 'code' || block.type === 'texmeta' || (isTex && block.type === 'image');
    ta.className = `block-editor-ta${useMono ? ' mono' : ''}`;
    ta.spellcheck = false;
    ta.value = block.raw;

    const livePreview = document.createElement('div');
    livePreview.className = 'block-live-preview hidden';

    function updateLivePreview() {
      const val = ta.value;
      const shouldShow = block.type === 'math' || block.type === 'table' || block.type === 'caption'
        || (isDocx
          ? (Boolean(block.inlineMaths && block.inlineMaths.length) || DOCX_RICH_HINT_RE.test(val))
          : ((isTex && block.type !== 'texmeta' && block.type !== 'code')
            || /\$[^$\n]+\$|\*\*[^*]+\*\*|\[\d+(?:\s*[-–,，]\s*\d+)*\]/.test(val)));
      if (!shouldShow) { livePreview.classList.add('hidden'); return; }
      livePreview.classList.remove('hidden');
      const pos = typeof ta.selectionStart === 'number' ? ta.selectionStart : -1;
      const fake = { ...block, raw: val };
      const lineNo = pos >= 0 ? val.slice(0, pos).split('\n').length : 1;
      const posHint = pos >= 0
        ? (block.type === 'math' ? ` · 光标在第 ${lineNo} 行` : ` · 光标位置已蓝线标出`)
        : '';
      livePreview.innerHTML = `<div class="live-preview-label">实时排版预览${posHint}</div>${renderDocBlockHtml(fake, isTex, pos, autoEqNum, isDocx)}`;
    }

    ta.addEventListener('input', () => {
      autoResize(ta);
      updateLivePreview();
      if (callbacks.onLiveInput) callbacks.onLiveInput(ta.value);
    });
    ['click', 'keyup', 'mouseup', 'select', 'focus'].forEach((ev) => {
      ta.addEventListener(ev, () => requestAnimationFrame(updateLivePreview));
    });
    ta.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key === 'Enter') {
        e.preventDefault(); e.stopPropagation(); callbacks.onCommit(ta.value, false, getRole());
      } else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 's') {
        e.preventDefault(); e.stopPropagation(); callbacks.onCommit(ta.value, true, getRole());
      } else if (e.key === 'Escape') {
        e.preventDefault(); e.stopPropagation(); callbacks.onCancel();
      }
    });

    let deleteArmed = false;
    let deleteArmTimer = null;
    const delBtn = bar.querySelector('[data-act="delete"]');
    function disarmDelete() {
      deleteArmed = false;
      clearTimeout(deleteArmTimer);
      if (delBtn) { delBtn.textContent = '删除'; delBtn.classList.remove('arming'); }
    }

    bar.addEventListener('mousedown', (e) => { if (!e.target.closest('select')) e.preventDefault(); });
    bar.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-act]');
      if (!btn) return;
      const act = btn.dataset.act;
      if (act !== 'delete') disarmDelete();
      if (act === 'done') callbacks.onCommit(ta.value, false, getRole());
      else if (act === 'save') callbacks.onCommit(ta.value, true, getRole());
      else if (act === 'cancel') callbacks.onCancel();
      else if (act === 'insert') callbacks.onInsertAfter(ta.value, getRole());
      else if (act === 'delete') {
        if (!deleteArmed) {
          deleteArmed = true;
          btn.textContent = '确认删除？';
          btn.classList.add('arming');
          clearTimeout(deleteArmTimer);
          deleteArmTimer = setTimeout(disarmDelete, 3200);
        } else {
          disarmDelete();
          callbacks.onDelete();
        }
      }
    });

    wrap.appendChild(bar);
    wrap.appendChild(ta);
    wrap.appendChild(livePreview);
    requestAnimationFrame(() => { autoResize(ta); updateLivePreview(); ta.focus(); });
    return { wrap, ta, getRole, roleSel, updateLivePreview };
  }

  const FIG_STATUS_META = {
    todo:   { label: '待修改', cls: 'st-todo',   icon: '●' },
    doing:  { label: '修改中', cls: 'st-doing',  icon: '◐' },
    review: { label: '待验收', cls: 'st-review', icon: '✦' },
    done:   { label: '已定稿', cls: 'st-done',   icon: '✓' },
  };

  function parseImageMeta(raw) {
    const m = String(raw || '').trim().match(IMAGE_LINE_RE);
    return { alt: m ? m[1].trim() : '', src: m ? cleanImgSrcAttr(m[2]) : '' };
  }

  function normRelKey(src) {
    let s = String(src || '').trim();
    const m = s.match(/^(.*?\.(?:png|jpe?g|gif|webp|svg|bmp))(?:[?#].*)?$/i);
    s = m ? m[1] : s.split(/[?#]/)[0];
    try { s = decodeURIComponent(s); } catch {}
    return s.replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();
  }

  function normalizeBlockRaw(raw) {
    return String(raw || '').replace(/\r\n/g, '\n').trim().replace(/[ \t]+/g, ' ');
  }

  function computeBlockAnchor(raw, occurrence = 0) {
    const norm = normalizeBlockRaw(raw);
    let h1 = 0x811c9dc5;
    let h2 = 0x01000193;
    for (let i = 0; i < norm.length; i++) {
      const c = norm.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
      h2 = Math.imul(h2 ^ ((c + i) & 0xffff), 0x85ebca6b) >>> 0;
    }
    const hex = h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
    return occurrence > 0 ? `${hex}#${occurrence}` : hex;
  }

  function makeBlockSnippet(raw, maxLen = 96) {
    const oneLine = normalizeBlockRaw(raw).replace(/\n+/g, ' ');
    return oneLine.length > maxLen ? `${oneLine.slice(0, maxLen)}…` : oneLine;
  }

  function computeFileBlockAnchors(blks) {
    const counts = new Map();
    return blks.map((b) => {
      const base = computeBlockAnchor(b.raw, 0);
      const occ = counts.get(base) || 0;
      counts.set(base, occ + 1);
      return occ > 0 ? `${base}#${occ}` : base;
    });
  }

  function formatRevisionPrompt(figItems, blkItems, mdPath) {
    const figs = figItems || [];
    const blks = blkItems || [];
    const title = figs.length && blks.length
      ? '# 待修改论文清单（插图 + 段落，来自侧栏标注）'
      : (blks.length ? '# 待修改段落清单（来自侧栏论文标注）' : '# 待修改插图清单（来自侧栏论文标注）');
    const lines = [title, mdPath ? `- 对应章节：\`${mdPath}\`` : '', ''];
    let idx = 1;
    figs.forEach((it) => {
      const meta = FIG_STATUS_META[it.status] || FIG_STATUS_META.todo;
      lines.push(`## ${idx++}. [插图] ${it.alt || it.relSrc} [${meta.label}]`);
      lines.push(`- 图片路径：\`${it.absPath || it.relSrc}\``);
      lines.push(`- 修改要求：${it.note || '（未填写具体修改说明）'}`);
      lines.push('');
    });
    blks.forEach((it) => {
      const meta = FIG_STATUS_META[it.status] || FIG_STATUS_META.todo;
      const tName = TYPE_LABELS[it.blockType] || '段落';
      const loc = it.startLine ? `第 ${it.startLine}${it.endLine && it.endLine !== it.startLine ? `-${it.endLine}` : ''} 行` : '';
      lines.push(`## ${idx++}. [${tName}${loc ? ` · ${loc}` : ''}] [${meta.label}]`);
      if (it.snippet) lines.push(`- 原文摘录：${it.snippet}`);
      lines.push(`- 修改要求：${it.note || '（未填写具体修改说明）'}`);
      lines.push('');
    });
    return lines.filter((x, i, a) => !(x === '' && a[i - 1] === '')).join('\n').trim();
  }

  function buildFigureTagEditor(curTag, { onSave, onClose, kind = 'figure', autoFocus = true }) {
    let chosen = (curTag && curTag.status) || 'todo';
    const isBlock = kind === 'block';
    const box = document.createElement('div');
    box.className = 'fig-tag-editor';
    box.setAttribute(isBlock ? 'data-blk-ui' : 'data-fig-ui', '1');
    const titleText = isBlock ? '段落/块修改标注（不写入 .md 源码）' : '图片修改标注（不写入 .md 源码）';
    const phText = isBlock
      ? '记下这段哪里需要修改（例如：补充对比实验数据、精简表述去 AI 味、补齐文献引用…）'
      : '记下哪里需要修改（例如：放大坐标轴字号至 10pt、换蓝灰学术配色、对齐图例基线…）';
    box.innerHTML = `
      <div class="fig-te-row">
        <span class="fig-te-title">${titleText}</span>
        <div class="fig-te-pills">
          <button type="button" class="fig-pill-btn st-todo" data-st="todo">● 待修改</button>
          <button type="button" class="fig-pill-btn st-doing" data-st="doing">◐ 修改中</button>
          <button type="button" class="fig-pill-btn st-done" data-st="done">✓ 已定稿</button>
          <button type="button" class="fig-pill-btn st-none" data-st="none">清除标签</button>
        </div>
      </div>
      <textarea class="fig-te-ta" rows="2" placeholder="${phText}"></textarea>
      <div class="fig-te-foot">
        <span class="fig-te-hint">Ctrl+Enter 保存 · Esc 关闭</span>
        <div class="fig-te-acts">
          <button type="button" class="be-btn" data-act="cancel">取消</button>
          <button type="button" class="be-btn be-primary" data-act="save">仅保存标签</button>
          <button type="button" class="be-btn be-dispatch" data-act="save-dispatch" title="保存标签并直接自动发给 AI 开启子代理修改，改完后原地弹 Diff 供采纳或拒绝">⚡ 保存并派子代理改</button>
        </div>
      </div>`;

    const ta = box.querySelector('.fig-te-ta');
    ta.value = (curTag && curTag.note) || '';
    const syncPills = () => {
      box.querySelectorAll('.fig-pill-btn').forEach((b) => {
        b.classList.toggle('active', b.dataset.st === chosen);
      });
    };
    syncPills();

    ['mousedown', 'click', 'dblclick'].forEach((ev) => box.addEventListener(ev, (e) => e.stopPropagation()));
    box.addEventListener('click', (e) => {
      const pBtn = e.target.closest('.fig-pill-btn');
      if (pBtn) {
        chosen = pBtn.dataset.st;
        syncPills();
        if (chosen === 'none') { onSave('none', ''); return; }
        ta.focus();
        return;
      }
      const aBtn = e.target.closest('[data-act]');
      if (!aBtn) return;
      if (aBtn.dataset.act === 'cancel') onClose();
      else if (aBtn.dataset.act === 'save') onSave(chosen, ta.value.trim(), false);
      else if (aBtn.dataset.act === 'save-dispatch') onSave(chosen === 'none' || chosen === 'done' ? 'todo' : chosen, ta.value.trim(), true);
    });
    box.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && (e.key === 'Enter' || e.key.toLowerCase() === 's')) {
        e.preventDefault(); e.stopPropagation(); onSave(chosen, ta.value.trim());
      } else if (e.key === 'Escape') {
        e.preventDefault(); e.stopPropagation(); onClose();
      }
    });
    if (autoFocus) requestAnimationFrame(() => ta.focus());
    return box;
  }

  function createPaperEditor(opts) {
    const {
      container, sheetEl, headerEl, pageBadgeEl, fetchBlobUrl,
      onTextChange, onLiveInput, onSaveRequest, onSaveFigureTag, onSaveBlockTag, onCopyPrompt,
      onDocxPatch, onReadOnlyNotice,
      onAcceptProposal, onRejectProposal, onDismissProposal, onDiscussProposal, onOpenReviewDrawer,
      onStepProposal, onDispatchItem, onDispatchAll,
    } = opts;
    let fullText = '';
    let filePath = '';
    let docKind = 'md';
    let docxModel = null;
    let currentPreset = null;
    let chapterHeaderText = '';
    let blocks = [];
    let blockAnchors = [];
    let eqNums = [];
    let activeIdx = -1;
    let activeTa = null;
    let activeWrap = null;
    let activeRoleSel = null;
    let activeGetRole = null;
    let activeUpdateLivePreview = null;
    let activeForceUnlock = false;
    let activeConflictOverride = false;
    let activeConflictBanner = '';
    let softUnlockIdx = -1;
    let pageTops = [0];
    let totalPages = 1;
    let wideMathBlocks = [];
    let wideJumpCursor = 0;
    let figureTagsByRel = {};
    let pendingFigItems = [];
    let blockTagsByAnchor = {};
    let pendingBlockItems = [];
    let proposals = [];
    const propBlobUrls = [];
    let propBlobGen = 0;
    let figJumpCursor = 0;
    let openTagIdx = -1;
    let openBlockTagIdx = -1;
    let paginateTimer = null;
    let scrollRaf = 0;
    const undoStack = [];
    const imgCache = new Map();

    function clearImgCache() {
      for (const u of imgCache.values()) URL.revokeObjectURL(u);
      imgCache.clear();
    }

    function getPageBodyHeightPx() {
      const mt = Number(currentPreset && currentPreset.margin_top_cm) || 3.0;
      const mb = Number(currentPreset && currentPreset.margin_bottom_cm) || 3.0;
      const usableMm = Math.max(150, 297 - (mt + mb) * 10);
      const baseH = (usableMm / 25.4) * 96 - 12;
      const sheetW = sheetEl.clientWidth || 567;
      const narrowScale = sheetW < 567 ? Math.min(1.42, 567 / Math.max(360, sheetW)) : 1.0;
      return Math.round(baseH * narrowScale);
    }

    function updatePageBadge() {
      if (!pageBadgeEl) return;
      if (!blocks.length) { pageBadgeEl.classList.add('hidden'); return; }
      const probeY = container.scrollTop + Math.min(220, container.clientHeight * 0.32);
      let cur = 1;
      for (let i = 0; i < pageTops.length; i++) {
        if (probeY >= pageTops[i]) cur = i + 1;
        else break;
      }
      const warnTxt = wideMathBlocks.length
        ? ` <span class="pb-warn-pill" title="点击定位下一条可能跨行的过宽公式">· ⚠ ${wideMathBlocks.length} 处偏宽</span>`
        : '';
      const figN = pendingFigItems.length;
      const blkN = pendingBlockItems.length;
      const tagLabel = (figN && blkN)
        ? `${figN} 图 / ${blkN} 段待改`
        : (figN ? `${figN} 图待改` : (blkN ? `${blkN} 段待改` : ''));
      const figTxt = tagLabel
        ? ` <span class="pb-fig-pill" title="点击定位下一处待修改/修改中的插图或段落">· 🏷 ${tagLabel}</span><button type="button" class="pb-dispatch-btn" title="自动将本章所有待改插图与段落派发给子代理并发修改，改完原地弹 Diff 等你决定是否采纳">⚡ 派子代理改</button><button type="button" class="pb-copy-btn" title="复制本章所有待改插图与段落修改清单">复制</button>`
        : '';
      const revN = proposals.filter((x) => x.status === 'pending_review').length;
      const revTxt = revN
        ? ` <span class="pb-review-pill" title="点击跳转到待验收提案">· ✦ ${revN} 待验收</span>`
        : '';
      pageBadgeEl.innerHTML = `<span class="pb-num">第 ${cur} / ${totalPages} 页</span>${revTxt}${figTxt}${warnTxt}`;
      pageBadgeEl.classList.remove('hidden');
    }

    function checkMathOverflow() {
      wideMathBlocks = [];
      const maxFormulaPx = Math.min(sheetEl.clientWidth || 567, 567) - 62;
      const mathNodes = sheetEl.querySelectorAll('.paper-block.paper-type-math');
      mathNodes.forEach((node) => {
        let formulaW = 0;
        const mml = node.querySelector('.paper-math-core math, math.tml-display');
        if (mml) {
          const kids = Array.from(mml.children);
          if (kids.length) {
            let minL = Infinity;
            let maxR = -Infinity;
            kids.forEach((ch) => {
              const r = ch.getBoundingClientRect();
              if (r.width > 0) {
                minL = Math.min(minL, r.left);
                maxR = Math.max(maxR, r.right);
              }
            });
            if (maxR > minL) formulaW = maxR - minL;
          }
          if (!formulaW) formulaW = mml.getBoundingClientRect().width;
        } else {
          const khtml = node.querySelector('.katex-html');
          if (khtml) {
            Array.from(khtml.children).forEach((ch) => {
              if (!ch.classList.contains('tag')) formulaW += ch.getBoundingClientRect().width;
            });
          }
        }
        const isWide = formulaW > maxFormulaPx;
        node.classList.toggle('math-wide-warn', isWide);
        if (isWide) wideMathBlocks.push(node);
      });
    }

    function isHardLockedDocxBlock(blk) {
      if (docKind !== 'docx' || !blk) return false;
      if (blk.hardLocked === true) return true;
      if (blk.type === 'math' || blk.type === 'image' || blk.type === 'protected') return true;
      if (blk.softLocked === true && !blk.editable) return false;
      return blk.editable === false;
    }

    function isSoftLockedDocxBlock(blk) {
      if (docKind !== 'docx' || !blk) return false;
      if (isHardLockedDocxBlock(blk)) return false;
      return blk.softLocked === true && !blk.editable;
    }

    function clearSoftUnlockBar() {
      softUnlockIdx = -1;
      sheetEl.querySelectorAll('.soft-unlock-bar').forEach((n) => n.remove());
    }

    function showSoftUnlockBar(idx) {
      const blk = blocks[idx];
      if (!blk || !isSoftLockedDocxBlock(blk)) return;
      if (activeIdx >= 0) commitActive(false);
      const wasSame = softUnlockIdx === idx;
      clearSoftUnlockBar();
      if (wasSame) { schedulePaginate(40); return; }
      const node = sheetEl.querySelector(`.paper-block[data-idx="${idx}"]`);
      if (!node || node.classList.contains('editing')) return;
      softUnlockIdx = idx;
      const bar = document.createElement('div');
      bar.className = 'soft-unlock-bar';
      bar.setAttribute('data-blk-ui', '1');
      const reason = blk.lockReason || blk.protectedReason || '此段含超链接/特殊内联，强制解锁改写将保留段落格式但展平链接';
      bar.innerHTML = `
        <span class="su-text">🔓 ${escHtml(reason)}</span>
        <div class="su-acts">
          <button type="button" class="be-btn su-confirm">确认解锁编辑</button>
          <button type="button" class="be-btn su-cancel">取消</button>
        </div>`;
      ['mousedown', 'click', 'dblclick'].forEach((ev) => bar.addEventListener(ev, (e) => e.stopPropagation()));
      bar.querySelector('.su-confirm').onclick = () => {
        clearSoftUnlockBar();
        openBlockEditor(idx, { forceUnlock: true });
      };
      bar.querySelector('.su-cancel').onclick = () => {
        clearSoftUnlockBar();
        schedulePaginate(40);
      };
      node.appendChild(bar);
    }

    function paginatePaper() {
      if (activeIdx >= 0 || openTagIdx >= 0 || openBlockTagIdx >= 0 || softUnlockIdx >= 0) return;
      sheetEl.querySelectorAll('[data-visual-only="1"]').forEach((n) => n.remove());
      const nodes = Array.from(sheetEl.querySelectorAll('.paper-block'));
      if (!nodes.length) { totalPages = 1; pageTops = [0]; updatePageBadge(); return; }

      const limitH = getPageBodyHeightPx();
      const evenHeader = (currentPreset && currentPreset.header_text) || chapterHeaderText || '学位论文';
      const oddHeader = chapterHeaderText || evenHeader;
      let curPage = 1;
      let accH = 0;

      const contentHeightOf = (node) => {
        let h = node.getBoundingClientRect().height;
        node.querySelectorAll('[data-fig-ui="1"], [data-blk-ui="1"]:not(.blk-tag-btn), [data-prop-ui="1"], .soft-unlock-bar').forEach((ui) => {
          h -= ui.getBoundingClientRect().height + 6;
        });
        return Math.max(16, h);
      };

      for (let i = 0; i < nodes.length; i++) {
        const el = nodes[i];
        const blk = blocks[i];
        const nextEl = nodes[i + 1];
        const nextBlk = blocks[i + 1];
        const h = contentHeightOf(el);
        let groupH = h;
        if (blk && blk.type === 'heading' && nextEl) groupH = h + Math.min(contentHeightOf(nextEl), 84);
        else if (blk && blk.type === 'image' && nextBlk && nextBlk.type === 'caption' && nextEl) groupH = h + contentHeightOf(nextEl);

        if (accH > 0 && accH + groupH > limitH) {
          const nextPage = curPage + 1;
          const brk = document.createElement('div');
          brk.className = 'paper-page-break';
          brk.setAttribute('data-visual-only', '1');
          brk.dataset.nextPage = String(nextPage);
          const hdrTxt = nextPage % 2 === 0 ? evenHeader : oddHeader;
          brk.innerHTML = `<div class="pb-footer">${curPage}</div><div class="pb-gap"></div><div class="pb-header">${escHtml(hdrTxt)}</div>`;
          sheetEl.insertBefore(brk, el);
          curPage = nextPage;
          accH = 0;
        }
        el.dataset.page = String(curPage);
        accH += h;
      }

      const endFoot = document.createElement('div');
      endFoot.className = 'paper-final-footer';
      endFoot.setAttribute('data-visual-only', '1');
      endFoot.textContent = String(curPage);
      sheetEl.appendChild(endFoot);

      totalPages = curPage;
      const baseTop = container.getBoundingClientRect().top;
      pageTops = [0];
      sheetEl.querySelectorAll('.paper-page-break').forEach((brk) => {
        const hdr = brk.querySelector('.pb-header') || brk;
        pageTops.push(Math.max(0, Math.round(hdr.getBoundingClientRect().top - baseTop + container.scrollTop - 10)));
      });
      checkMathOverflow();
      updatePageBadge();
    }

    function schedulePaginate(delay = 40) {
      clearTimeout(paginateTimer);
      paginateTimer = setTimeout(() => requestAnimationFrame(paginatePaper), delay);
    }

    async function hydrateImages(rootEl, forceBust = false) {
      const targetFile = filePath;
      if (!targetFile) return;
      const imgs = rootEl.querySelectorAll('img[data-rel-src], img[data-docx-rel]');
      for (const img of imgs) {
        img.addEventListener('load', () => schedulePaginate(60), { once: true });
        const docxRel = img.getAttribute('data-docx-rel') || '';
        const rel = docxRel || img.getAttribute('data-rel-src') || '';
        if (!rel) continue;
        if (!docxRel && /^https?:|^data:/i.test(rel)) { img.src = rel; continue; }
        if (docxRel && !/^media\//i.test(docxRel)) continue;
        const key = `${targetFile}::${docxRel ? 'docx:' : ''}${rel}`;
        if (!forceBust && imgCache.has(key)) { img.src = imgCache.get(key); continue; }
        try {
          const bust = forceBust ? `&_t=${Date.now()}` : '';
          const endpoint = docxRel ? '/api/docx/asset' : '/api/asset';
          const url = `${endpoint}?base=${encodeURIComponent(targetFile)}&rel=${encodeURIComponent(rel)}${bust}`;
          const blobUrl = await fetchBlobUrl(url);
          if (filePath !== targetFile) { URL.revokeObjectURL(blobUrl); return; }
          if (imgCache.has(key)) URL.revokeObjectURL(imgCache.get(key));
          imgCache.set(key, blobUrl);
          img.src = blobUrl;
        } catch {
          img.alt = `[图片加载失败: ${rel}]`;
        }
      }
    }

    function pushUndo(prevText) {
      if (!prevText || undoStack[undoStack.length - 1] === prevText) return;
      undoStack.push(prevText);
      if (undoStack.length > 40) undoStack.shift();
    }

    function getLiveContent() {
      if (docKind === 'docx') return fullText;
      if (activeIdx >= 0 && activeTa && blocks[activeIdx]) {
        return spliceBlockText(fullText, blocks[activeIdx], activeTa.value);
      }
      return fullText;
    }

    let lastMatchedBlockMap = new Map();

    function syncMigratedBlockTag(prevIdx, nextText, isDelete) {
      const entry = lastMatchedBlockMap.get(prevIdx);
      const targetFile = filePath;
      if (!entry || !onSaveBlockTag || !targetFile) return;
      if (isDelete) {
        delete blockTagsByAnchor[entry.anc];
        onSaveBlockTag({ mdPath: targetFile, anchor: entry.anc, status: 'none', note: '' })
          .then((u) => { if (filePath === targetFile && u && typeof u === 'object') { blockTagsByAnchor = u; refreshAllBlockTags(); } })
          .catch(() => {});
        return;
      }
      const nextBlks = parseDocBlocks(nextText, isTexPath(filePath)).blocks;
      const nextAncs = computeFileBlockAnchors(nextBlks);
      const nb = nextBlks[prevIdx];
      const nextAnc = nextAncs[prevIdx];
      if (!nb || !nextAnc || nb.type === 'image') return;
      if (nextAnc === entry.anc && (nb.startLine + 1) === entry.tag.startLine) return;
      const migrated = {
        ...entry.tag,
        anchor: nextAnc,
        blockType: nb.type,
        startLine: nb.startLine + 1,
        endLine: nb.endLine + 1,
        snippet: makeBlockSnippet(nb.raw),
      };
      delete blockTagsByAnchor[entry.anc];
      blockTagsByAnchor[nextAnc] = migrated;
      onSaveBlockTag({
        mdPath: targetFile, prevAnchor: entry.anc, anchor: nextAnc,
        status: migrated.status, note: migrated.note,
        blockType: migrated.blockType, startLine: migrated.startLine,
        endLine: migrated.endLine, snippet: migrated.snippet,
      }).then((u) => { if (filePath === targetFile && u && typeof u === 'object') { blockTagsByAnchor = u; refreshAllBlockTags(); } }).catch(() => {});
    }

    function clearActiveEditorState() {
      activeIdx = -1;
      activeTa = null;
      activeWrap = null;
      activeRoleSel = null;
      activeGetRole = null;
      activeUpdateLivePreview = null;
      activeForceUnlock = false;
      activeConflictOverride = false;
      activeConflictBanner = '';
    }

    function applyNewText(nextText, { saveNow = false, reopenIdx = -1, skipAutoSave = false } = {}) {
      const changed = nextText !== fullText;
      if (changed) {
        pushUndo(fullText);
        fullText = nextText;
      }
      clearActiveEditorState();
      openTagIdx = -1;
      openBlockTagIdx = -1;
      softUnlockIdx = -1;
      renderAll();
      if (changed && onTextChange && !skipAutoSave) onTextChange(fullText, { immediateSave: !saveNow });
      if (reopenIdx >= 0 && reopenIdx < blocks.length) openBlockEditor(reopenIdx);
      if (saveNow && onSaveRequest) onSaveRequest();
    }

    function buildDocxAnchorMeta(idx, blk) {
      return {
        origRaw: blk.raw ?? '',
        origRole: blk.role || '',
        origType: blk.type || '',
        prevRaw: (idx > 0 && blocks[idx - 1] && typeof blocks[idx - 1].raw === 'string') ? blocks[idx - 1].raw : null,
        nextRaw: (idx + 1 < blocks.length && blocks[idx + 1] && typeof blocks[idx + 1].raw === 'string') ? blocks[idx + 1].raw : null,
      };
    }

    function commitActive(saveNow = false, { skipAutoSave = false, forceOverwrite = false, reopenOverride = false } = {}) {
      if (activeIdx < 0 || !activeTa || !blocks[activeIdx]) return false;
      const idx = activeIdx;
      const blk = blocks[idx];
      const val = activeTa.value;
      const role = activeGetRole ? activeGetRole() : (blk.role || '');
      const force = activeForceUnlock;
      const conflictOverride = Boolean(activeConflictOverride || forceOverwrite || reopenOverride);
      if (docKind === 'docx') {
        const anchorMeta = buildDocxAnchorMeta(idx, blk);
        clearActiveEditorState();
        const changed = val !== blk.raw || (role && role !== blk.role) || conflictOverride;
        renderAll();
        if (changed && onDocxPatch) {
          const op = !val.trim() ? 'delete' : 'update';
          onDocxPatch({
            op,
            bodyIndex: blk.bodyIndex,
            text: val,
            role,
            ...anchorMeta,
            ...(force ? { force: true } : {}),
          });
        }
        return changed;
      }
      const isDel = !val.trim();
      const changed = val !== blk.raw;
      const next = isDel
        ? deleteBlockText(fullText, blk)
        : (changed ? spliceBlockText(fullText, blk, val) : fullText);
      if (isDel || changed) syncMigratedBlockTag(idx, next, isDel);
      applyNewText(next, { saveNow, skipAutoSave });
      return changed || isDel;
    }

    function openBlockEditor(idx, { forceUnlock = false } = {}) {
      if (activeIdx === idx) return;
      if (activeIdx >= 0) commitActive(false);
      const blk = blocks[idx];
      if (!blk) return;
      if (docKind === 'docx') {
        if (isHardLockedDocxBlock(blk)) {
          if (onReadOnlyNotice) onReadOnlyNotice(blk.lockReason || blk.protectedReason || '该 Word 原生对象受保护（只读）');
          return;
        }
        if (isSoftLockedDocxBlock(blk) && !forceUnlock) {
          showSoftUnlockBar(idx);
          return;
        }
      }
      clearSoftUnlockBar();
      const node = sheetEl.querySelector(`.paper-block[data-idx="${idx}"]`);
      if (!node) return;
      if (openTagIdx === idx) openTagIdx = -1;
      if (openBlockTagIdx === idx) openBlockTagIdx = -1;
      activeIdx = idx;
      activeForceUnlock = Boolean(forceUnlock);
      activeConflictOverride = false;
      activeConflictBanner = '';
      node.classList.add('editing');
      node.removeAttribute('title');
      node.innerHTML = '';
      const isTex = isTexPath(filePath);
      const isDocx = docKind === 'docx';
      const { wrap, ta, getRole, roleSel, updateLivePreview } = buildEditorBox(blk, {
        onLiveInput: () => {
          if (!isDocx && onLiveInput) onLiveInput(getLiveContent());
        },
        onCommit: (val, saveNow, role, commitOpts = {}) => {
          const force = activeForceUnlock;
          const conflictOverride = Boolean(
            activeConflictOverride || (commitOpts && (commitOpts.forceOverwrite || commitOpts.reopenOverride)),
          );
          if (isDocx) {
            const anchorMeta = buildDocxAnchorMeta(idx, blk);
            clearActiveEditorState();
            const changed = val !== blk.raw || (role && role !== blk.role) || conflictOverride;
            renderAll();
            if (changed && onDocxPatch) {
              const op = !val.trim() ? 'delete' : 'update';
              onDocxPatch({
                op,
                bodyIndex: blk.bodyIndex,
                text: val,
                role,
                ...anchorMeta,
                ...(force ? { force: true } : {}),
              });
            }
            return;
          }
          const isDel = !val.trim();
          const changed = val !== blk.raw;
          const next = isDel
            ? deleteBlockText(fullText, blk)
            : (changed ? spliceBlockText(fullText, blk, val) : fullText);
          if (isDel || changed) syncMigratedBlockTag(idx, next, isDel);
          applyNewText(next, { saveNow });
        },
        onCancel: () => {
          const hadLiveEdit = !isDocx && activeTa && activeTa.value !== blk.raw;
          clearActiveEditorState();
          renderAll();
          if (hadLiveEdit && onTextChange) onTextChange(fullText, { immediateSave: true });
        },
        onInsertAfter: (val, role) => {
          const force = activeForceUnlock;
          const conflictOverride = activeConflictOverride;
          if (isDocx) {
            const anchorMeta = buildDocxAnchorMeta(idx, blk);
            clearActiveEditorState();
            renderAll();
            if (onDocxPatch) {
              const changed = val !== blk.raw || (role && role !== blk.role) || conflictOverride;
              onDocxPatch({
                op: 'insert_after',
                bodyIndex: blk.bodyIndex,
                text: '在此输入新段落…',
                ...anchorMeta,
                updateCurrent: changed ? {
                  text: val,
                  role,
                  ...anchorMeta,
                  ...(force ? { force: true } : {}),
                } : null,
                reopenNext: true,
                ...(force ? { force: true } : {}),
              });
            }
            return;
          }
          const base = val !== blk.raw ? spliceBlockText(fullText, blk, val) : fullText;
          if (val !== blk.raw) syncMigratedBlockTag(idx, base, false);
          const reparsed = parseDocBlocks(base, isTex).blocks;
          const anchor = reparsed[idx] || blk;
          const inserted = insertAfterBlockText(base, anchor, '在此输入新段落…');
          applyNewText(inserted, { reopenIdx: idx + 1 });
        },
        onDelete: () => {
          const force = activeForceUnlock;
          if (isDocx) {
            const anchorMeta = buildDocxAnchorMeta(idx, blk);
            clearActiveEditorState();
            renderAll();
            if (onDocxPatch) {
              onDocxPatch({
                op: 'delete',
                bodyIndex: blk.bodyIndex,
                ...anchorMeta,
                ...(force ? { force: true } : {}),
              });
            }
            return;
          }
          const next = deleteBlockText(fullText, blk);
          syncMigratedBlockTag(idx, next, true);
          applyNewText(next, { saveNow: false });
        },
      }, { isTex, isDocx, autoEqNum: eqNums[idx] || 0, forceUnlock: activeForceUnlock });
      activeTa = ta;
      activeWrap = wrap;
      activeRoleSel = roleSel;
      activeGetRole = getRole;
      activeUpdateLivePreview = updateLivePreview;
      node.appendChild(wrap);
    }

    function getActiveEditSnapshot() {
      if (activeIdx < 0 || !activeTa || !blocks[activeIdx]) return null;
      const blk = blocks[activeIdx];
      return {
        idx: activeIdx,
        bodyIndex: blk.bodyIndex ?? -1,
        origRaw: blk.raw || '',
        draftText: activeTa.value,
        role: activeGetRole ? activeGetRole() : (blk.role || ''),
        forceUnlock: activeForceUnlock,
        conflictOverride: activeConflictOverride,
        conflictBanner: activeConflictBanner,
        selStart: activeTa.selectionStart,
        selEnd: activeTa.selectionEnd,
      };
    }

    function pickClosestIdx(matches, refIdx) {
      if (!matches.length) return -1;
      if (!Number.isInteger(refIdx) || refIdx < 0) return matches[0];
      if (matches.includes(refIdx)) return refIdx;
      let best = matches[0];
      let bestDist = Math.abs(best - refIdx);
      for (let k = 1; k < matches.length; k++) {
        const d = Math.abs(matches[k] - refIdx);
        if (d < bestDist) {
          best = matches[k];
          bestDist = d;
        }
      }
      return best;
    }

    function reopenBlockWithDraft(arg0 = {}, draftTextArg, optsArg) {
      if (!blocks.length) return false;
      const obj = (arg0 && typeof arg0 === 'object') ? arg0 : {};
      const extra = (optsArg && typeof optsArg === 'object') ? optsArg : {};
      let bodyIndex = typeof arg0 === 'number' && docKind === 'docx' ? arg0 : (obj.bodyIndex ?? -1);
      let idx = typeof arg0 === 'number' && docKind !== 'docx' ? arg0 : (obj.idx ?? -1);
      if (extra.bodyIndex !== undefined) bodyIndex = extra.bodyIndex;
      if (extra.idx !== undefined) idx = extra.idx;
      const hasDraft = typeof draftTextArg === 'string'
        || (Object.prototype.hasOwnProperty.call(obj, 'draftText') && obj.draftText !== undefined);
      const draftText = typeof draftTextArg === 'string' ? draftTextArg : (obj.draftText ?? '');
      const origRaw = extra.origRaw !== undefined ? extra.origRaw : (obj.origRaw ?? '');
      const rawMatchList = extra.matchRaws !== undefined ? extra.matchRaws : obj.matchRaws;
      const hasMatchRawsParam = Array.isArray(rawMatchList);
      const matchRaws = hasMatchRawsParam ? rawMatchList.filter((s) => typeof s === 'string' && s.length > 0) : [];
      const useContentMatch = (typeof origRaw === 'string' && origRaw.length > 0) || hasMatchRawsParam;
      const role = extra.role !== undefined ? extra.role : (obj.role || '');
      const forceUnlock = extra.forceUnlock !== undefined ? extra.forceUnlock : Boolean(obj.forceUnlock);
      const conflictBanner = extra.conflictBanner !== undefined ? extra.conflictBanner : (obj.conflictBanner || '');
      const explicitOverride = extra.conflictOverride !== undefined
        ? extra.conflictOverride
        : (extra.forceOverwrite !== undefined
          ? extra.forceOverwrite
          : (obj.conflictOverride !== undefined ? obj.conflictOverride : obj.forceOverwrite));
      const selStart = extra.selStart !== undefined ? extra.selStart : (obj.selStart ?? null);
      const selEnd = extra.selEnd !== undefined ? extra.selEnd : (obj.selEnd ?? null);

      let targetIdx = -1;
      if (docKind === 'docx') {
        if (Number.isInteger(bodyIndex) && bodyIndex >= 0) {
          targetIdx = blocks.findIndex((b) => b && b.bodyIndex === bodyIndex);
          if (targetIdx < 0) return false;
        } else if (Number.isInteger(idx) && idx >= 0) {
          targetIdx = Math.max(0, Math.min(blocks.length - 1, idx));
        }
      } else if (useContentMatch) {
        const candidates = [];
        if (hasDraft && typeof draftText === 'string' && draftText.length > 0) candidates.push(draftText);
        for (const raw of matchRaws) {
          if (!candidates.includes(raw)) candidates.push(raw);
        }
        if (typeof origRaw === 'string' && origRaw.length > 0 && !candidates.includes(origRaw)) candidates.push(origRaw);
        for (const needle of candidates) {
          const hits = [];
          for (let i = 0; i < blocks.length; i++) {
            if (blocks[i] && blocks[i].raw === needle) hits.push(i);
          }
          if (hits.length) {
            targetIdx = pickClosestIdx(hits, idx);
            break;
          }
        }
        if (targetIdx < 0) return false;
      } else if (Number.isInteger(idx) && idx >= 0) {
        targetIdx = Math.max(0, Math.min(blocks.length - 1, idx));
      }
      if (targetIdx < 0) return false;

      openBlockEditor(targetIdx, { forceUnlock: Boolean(forceUnlock) });
      if (activeIdx !== targetIdx || !activeTa) return false;
      const ta = activeTa;
      if (hasDraft) ta.value = String(draftText);
      if (role && activeRoleSel && Array.from(activeRoleSel.options || []).some((o) => o.value === role)) {
        activeRoleSel.value = role;
      }
      const bannerText = String(conflictBanner || '').trim();
      activeConflictBanner = bannerText;
      activeConflictOverride = explicitOverride !== undefined ? Boolean(explicitOverride) : Boolean(bannerText);
      if (activeWrap) {
        activeWrap.querySelectorAll('.be-conflict-notice').forEach((n) => n.remove());
        if (bannerText) {
          const notice = document.createElement('div');
          notice.className = 'be-conflict-notice';
          notice.setAttribute('role', 'status');
          notice.textContent = bannerText;
          activeWrap.insertBefore(notice, activeWrap.firstChild);
        }
      }
      const applyUi = () => {
        if (activeTa !== ta) return;
        autoResize(ta);
        if (activeUpdateLivePreview) activeUpdateLivePreview();
        if (Number.isInteger(selStart) && selStart >= 0) {
          const len = ta.value.length;
          const s0 = Math.min(selStart, len);
          const s1 = Number.isInteger(selEnd) && selEnd >= s0 ? Math.min(selEnd, len) : s0;
          try { if (typeof ta.setSelectionRange === 'function') ta.setSelectionRange(s0, s1); } catch {}
        }
      };
      applyUi();
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(applyUi);
      return true;
    }

    function getTagForImageBlock(blk) {
      const { src } = parseDocImageMeta(blk.raw, isTexPath(filePath), blk);
      return src ? (figureTagsByRel[normRelKey(src)] || null) : null;
    }

    function captureOpenTagDraft(attr) {
      const ed = sheetEl.querySelector(`[${attr}="1"].fig-tag-editor`);
      if (!ed) return null;
      const ta = ed.querySelector('.fig-te-ta');
      const act = ed.querySelector('.fig-pill-btn.active');
      const blkEl = ed.closest('.paper-block');
      return {
        idx: blkEl ? Number(blkEl.dataset.idx) : -1,
        note: ta ? ta.value : '',
        status: act ? act.dataset.st : '',
      };
    }

    function isBlockActivelyEditing(el, idx) {
      if (idx === activeIdx) return true;
      if (!el) return false;
      return el.classList.contains('editing') || Boolean(el.querySelector('.block-editor-box, .block-editor-ta'));
    }

    function refreshAllFigureTags() {
      const openDraft = captureOpenTagDraft('data-fig-ui');
      pendingFigItems = [];
      sheetEl.querySelectorAll('.paper-block.paper-type-image').forEach((el) => {
        const idx = Number(el.dataset.idx);
        const blk = blocks[idx];
        if (!blk) return;
        const { alt, src } = parseDocImageMeta(blk.raw, isTexPath(filePath), blk);
        if (!src) return;
        const tag = figureTagsByRel[normRelKey(src)] || null;
        if (tag && (tag.status === 'todo' || tag.status === 'doing')) {
          pendingFigItems.push({ el, idx, alt: tag.alt || alt, relSrc: src, absPath: tag.absPath || src, status: tag.status, note: tag.note || '' });
        }
        if (isBlockActivelyEditing(el, idx)) return;
        el.querySelectorAll('[data-fig-ui="1"]').forEach((n) => {
          if (!n.closest('.block-editor-box')) n.remove();
        });
        const meta = tag && FIG_STATUS_META[tag.status];
        el.classList.toggle('fig-has-todo', Boolean(tag && (tag.status === 'todo' || tag.status === 'doing')));

        const bar = document.createElement('div');
        bar.setAttribute('data-fig-ui', '1');
        if (meta) {
          const hasNote = Boolean(String(tag.note || '').trim());
          const canDispatch = hasNote && tag.status !== 'done';
          bar.className = `fig-tag-banner ${meta.cls}`;
          bar.innerHTML = `
            <span class="fig-badge ${meta.cls}">${meta.icon} ${meta.label}</span>
            <span class="fig-note-text">${escHtml(tag.note || (tag.status === 'doing' ? '已采纳上一版，可双击或自行调整；满意后点「✓ 定稿」或「删除」' : '未填写具体修改说明，点右侧编辑补充'))}</span>
            <div class="fig-banner-acts">
              ${canDispatch ? '<button type="button" class="fig-mini-btn fig-mini-dispatch" data-fact="dispatch" title="直接自动派发给子代理重绘/修改此图，完成后原地并排对比供你选择采纳或拒绝">⚡ 派子代理改</button>' : ''}
              ${(!canDispatch && tag.status === 'doing') ? '<button type="button" class="fig-mini-btn" data-fact="done" title="标记该图为已定稿">✓ 定稿</button>' : ''}
              <button type="button" class="fig-mini-btn" data-fact="edit">编辑</button>
              ${hasNote ? '<button type="button" class="fig-mini-btn" data-fact="copy" title="复制此图路径与修改说明">复制</button>' : ''}
              <button type="button" class="fig-mini-btn fig-mini-danger" data-fact="clear" title="直接删除此图片标签（不改 .md）">删除</button>
            </div>`;
        } else {
          bar.className = 'fig-tag-ghost';
          bar.innerHTML = `<button type="button" class="fig-add-btn" data-fact="edit" title="给此图添加待修改标签与修改备注（不写入 .md）">+ 标记待改</button>`;
        }
        ['mousedown', 'click', 'dblclick'].forEach((ev) => bar.addEventListener(ev, (e) => e.stopPropagation()));
        bar.addEventListener('click', async (e) => {
          const btn = e.target.closest('[data-fact]');
          if (!btn) return;
          const targetFile = filePath;
          let effIdx = idx;
          if (activeIdx >= 0) {
            const prevActive = activeIdx;
            const prevCount = blocks.length;
            commitActive(false);
            if (effIdx > prevActive) effIdx += (blocks.length - prevCount);
          }
          if (btn.dataset.fact === 'edit') {
            openTagIdx = openTagIdx === effIdx ? -1 : effIdx;
            refreshAllFigureTags();
            schedulePaginate(40);
          } else if (btn.dataset.fact === 'dispatch' && onDispatchItem) {
            onDispatchItem({
              targetKind: 'figure', mdPath: targetFile, relSrc: src,
              absPath: (tag && tag.absPath) || src, alt: (tag && tag.alt) || alt,
              note: (tag && tag.note) || '', status: (tag && tag.status) || '',
            });
          } else if (btn.dataset.fact === 'copy' && onCopyPrompt) {
            const promptTxt = formatRevisionPrompt([{ alt: (tag && tag.alt) || alt, relSrc: src, absPath: (tag && tag.absPath) || src, status: (tag && tag.status) || 'todo', note: (tag && tag.note) || '' }], [], targetFile);
            onCopyPrompt(promptTxt, 1);
          } else if (btn.dataset.fact === 'done') {
            openTagIdx = -1;
            if (onSaveFigureTag) {
              const updated = await onSaveFigureTag({ mdPath: targetFile, relSrc: src, alt, status: 'done', note: (tag && tag.note) || '' });
              if (filePath !== targetFile) return;
              if (updated && typeof updated === 'object') figureTagsByRel = updated;
            }
            refreshAllFigureTags();
            schedulePaginate(40);
          } else if (btn.dataset.fact === 'clear') {
            openTagIdx = -1;
            if (onSaveFigureTag) {
              const updated = await onSaveFigureTag({ mdPath: targetFile, relSrc: src, alt, status: 'none', note: '' });
              if (filePath !== targetFile) return;
              if (updated && typeof updated === 'object') figureTagsByRel = updated;
            }
            refreshAllFigureTags();
            schedulePaginate(40);
          }
        });
        el.appendChild(bar);

        if (openTagIdx === idx) {
          const seedTag = (openDraft && openDraft.idx === idx)
            ? { ...(tag || {}), status: openDraft.status || (tag && tag.status) || 'todo', note: openDraft.note }
            : tag;
          const editorEl = buildFigureTagEditor(seedTag, {
            autoFocus: activeIdx < 0,
            onClose: () => { openTagIdx = -1; refreshAllFigureTags(); schedulePaginate(40); },
            onSave: async (status, note, shouldDispatch = false) => {
              const targetFile = filePath;
              if (onSaveFigureTag) {
                const updated = await onSaveFigureTag({ mdPath: targetFile, relSrc: src, alt, status, note });
                if (filePath !== targetFile) return;
                if (!updated || typeof updated !== 'object') return;
                figureTagsByRel = updated;
              }
              openTagIdx = -1;
              refreshAllFigureTags();
              schedulePaginate(40);
              if (shouldDispatch && onDispatchItem) {
                const saved = figureTagsByRel[normRelKey(src)] || {};
                onDispatchItem({
                  targetKind: 'figure', mdPath: targetFile, relSrc: src,
                  absPath: saved.absPath || src, alt: saved.alt || alt, note,
                  status: saved.status || status,
                });
              }
            },
          });
          el.appendChild(editorEl);
        }
      });
      updatePageBadge();
    }

    function refreshAllBlockTags() {
      const openDraft = captureOpenTagDraft('data-blk-ui');
      pendingBlockItems = [];
      const allByAnchor = blockTagsByAnchor || {};
      const matched = new Map();
      const usedAnchors = new Set();
      blocks.forEach((blk, idx) => {
        if (!blk || blk.type === 'image') return;
        const anc = blockAnchors[idx];
        if (anc && allByAnchor[anc]) {
          matched.set(idx, { anc, tag: allByAnchor[anc] });
          usedAnchors.add(anc);
        }
      });
      // Pass 2 fallback: match slightly edited blocks by prefix + closest line (never hijacking earlier untouched duplicates)
      for (const [anc, tag] of Object.entries(allByAnchor)) {
        if (usedAnchors.has(anc) || !tag || !tag.snippet) continue;
        const sig = String(tag.snippet).replace(/\s+/g, '').slice(0, 16);
        if (sig.length < 10) continue;
        const cands = [];
        blocks.forEach((blk, i) => {
          if (!blk || blk.type === 'image' || matched.has(i)) return;
          if (tag.blockType && blk.type !== tag.blockType) return;
          const candNorm = makeBlockSnippet(blk.raw).replace(/\s+/g, '');
          if (!candNorm.startsWith(sig)) return;
          // If this anchor had #occ suffix and cand still equals the untagged base hash, don't hijack an untouched duplicate
          const baseHex = anc.split('#')[0];
          const candBase = (blockAnchors[i] || '').split('#')[0];
          if (anc.includes('#') && candBase === baseHex) return;
          const dist = tag.startLine ? Math.abs((blk.startLine + 1) - tag.startLine) : i;
          cands.push({ i, dist });
        });
        cands.sort((a, b) => a.dist - b.dist);
        if (cands.length) {
          matched.set(cands[0].i, { anc, tag });
          usedAnchors.add(anc);
        }
      }
      lastMatchedBlockMap = matched;

      sheetEl.querySelectorAll('.paper-block').forEach((el) => {
        const idx = Number(el.dataset.idx);
        const blk = blocks[idx];
        if (!blk || blk.type === 'image') return;
        const anchor = blockAnchors[idx] || computeBlockAnchor(blk.raw, 0);
        const entry = matched.get(idx) || null;
        const tag = entry ? entry.tag : null;
        const storedAnchor = entry ? entry.anc : anchor;
        const snippet = makeBlockSnippet(blk.raw);
        const startLine = blk.startLine + 1;
        const endLine = blk.endLine + 1;

        if (tag && (tag.status === 'todo' || tag.status === 'doing')) {
          pendingBlockItems.push({
            el, idx, anchor: storedAnchor, blockType: blk.type,
            startLine, endLine, snippet: tag.snippet || snippet,
            status: tag.status, note: tag.note || '',
          });
        }
        if (isBlockActivelyEditing(el, idx)) return;
        el.querySelectorAll('[data-blk-ui="1"]:not(.blk-tag-btn)').forEach((n) => {
          if (!n.closest('.block-editor-box')) n.remove();
        });
        const meta = tag && FIG_STATUS_META[tag.status];
        el.classList.toggle('blk-has-todo', Boolean(tag && tag.status === 'todo'));
        el.classList.toggle('blk-has-doing', Boolean(tag && tag.status === 'doing'));
        el.classList.toggle('blk-has-done', Boolean(tag && tag.status === 'done'));
        const hoverBtn = el.querySelector('.blk-tag-btn');
        if (hoverBtn) hoverBtn.textContent = meta ? '🏷 编辑标签' : '🏷 标记待改';

        if (meta) {
          const hasNote = Boolean(String(tag.note || '').trim());
          const canDispatch = hasNote && tag.status !== 'done';
          const bar = document.createElement('div');
          bar.setAttribute('data-blk-ui', '1');
          bar.className = `fig-tag-banner blk-tag-banner ${meta.cls}`;
          bar.innerHTML = `
            <span class="fig-badge ${meta.cls}">${meta.icon} ${meta.label}</span>
            <span class="fig-note-text">${escHtml(tag.note || (tag.status === 'doing' ? '已采纳上一版，可双击段落继续微调；满意后点「✓ 定稿」或「删除」' : '未填写具体修改说明，点右侧编辑补充'))}</span>
            <div class="fig-banner-acts">
              ${canDispatch ? '<button type="button" class="fig-mini-btn fig-mini-dispatch" data-bact="dispatch" title="直接自动派发给子代理修改此段，完成后原地弹 Diff 供你选择采纳或拒绝">⚡ 派子代理改</button>' : ''}
              ${(!canDispatch && tag.status === 'doing') ? '<button type="button" class="fig-mini-btn" data-bact="done" title="标记该段为已定稿">✓ 定稿</button>' : ''}
              <button type="button" class="fig-mini-btn" data-bact="edit">编辑</button>
              ${hasNote ? '<button type="button" class="fig-mini-btn" data-bact="copy" title="复制此段原文与修改要求">复制</button>' : ''}
              <button type="button" class="fig-mini-btn fig-mini-danger" data-bact="clear" title="直接删除此段落标签（不改 .md）">删除</button>
            </div>`;
          ['mousedown', 'click', 'dblclick'].forEach((ev) => bar.addEventListener(ev, (e) => e.stopPropagation()));
          bar.addEventListener('click', async (e) => {
            const btn = e.target.closest('[data-bact]');
            if (!btn) return;
            const targetFile = filePath;
            let effIdx = idx;
            if (activeIdx >= 0) {
              const prevActive = activeIdx;
              const prevCount = blocks.length;
              commitActive(false);
              if (effIdx > prevActive) effIdx += (blocks.length - prevCount);
            }
            if (btn.dataset.bact === 'edit') {
              openBlockTagIdx = openBlockTagIdx === effIdx ? -1 : effIdx;
              refreshAllBlockTags();
              schedulePaginate(40);
            } else if (btn.dataset.bact === 'dispatch' && onDispatchItem) {
              onDispatchItem({
                targetKind: 'block', mdPath: targetFile, anchor: storedAnchor,
                bodyIndex: Number.isInteger(blk.bodyIndex) ? blk.bodyIndex : -1,
                blockType: blk.type, startLine, endLine, rawText: blk.raw || '', snippet,
                note: (tag && tag.note) || '', status: (tag && tag.status) || '',
              });
            } else if (btn.dataset.bact === 'copy' && onCopyPrompt) {
              const promptTxt = formatRevisionPrompt([], [{
                blockType: blk.type, startLine, endLine, snippet,
                status: tag.status || 'todo', note: tag.note || '',
              }], targetFile);
              onCopyPrompt(promptTxt, 1);
            } else if (btn.dataset.bact === 'done') {
              openBlockTagIdx = -1;
              if (onSaveBlockTag) {
                const updated = await onSaveBlockTag({
                  mdPath: targetFile, anchor: storedAnchor, status: 'done', note: (tag && tag.note) || '',
                });
                if (filePath !== targetFile) return;
                if (updated && typeof updated === 'object') blockTagsByAnchor = updated;
              }
              refreshAllBlockTags();
              schedulePaginate(40);
            } else if (btn.dataset.bact === 'clear') {
              openBlockTagIdx = -1;
              if (onSaveBlockTag) {
                const updated = await onSaveBlockTag({
                  mdPath: targetFile, anchor: storedAnchor, status: 'none', note: '',
                });
                if (filePath !== targetFile) return;
                if (updated && typeof updated === 'object') blockTagsByAnchor = updated;
              }
              refreshAllBlockTags();
              schedulePaginate(40);
            }
          });
          el.appendChild(bar);
        }

        if (openBlockTagIdx === idx) {
          const seedTag = (openDraft && openDraft.idx === idx)
            ? { ...(tag || {}), status: openDraft.status || (tag && tag.status) || 'todo', note: openDraft.note }
            : tag;
          const editorEl = buildFigureTagEditor(seedTag, {
            kind: 'block',
            autoFocus: activeIdx < 0,
            onClose: () => { openBlockTagIdx = -1; refreshAllBlockTags(); schedulePaginate(40); },
            onSave: async (status, note, shouldDispatch = false) => {
              const targetFile = filePath;
              if (onSaveBlockTag) {
                const updated = await onSaveBlockTag({
                  mdPath: targetFile, prevAnchor: storedAnchor, anchor,
                  status, note, blockType: blk.type, startLine, endLine, snippet,
                });
                if (filePath !== targetFile) return;
                if (!updated || typeof updated !== 'object') return;
                blockTagsByAnchor = updated;
              }
              openBlockTagIdx = -1;
              refreshAllBlockTags();
              schedulePaginate(40);
              if (shouldDispatch && onDispatchItem) {
                const saved = blockTagsByAnchor[anchor] || {};
                onDispatchItem({
                  targetKind: 'block', mdPath: targetFile, anchor,
                  bodyIndex: Number.isInteger(blk.bodyIndex) ? blk.bodyIndex : -1,
                  blockType: blk.type, startLine, endLine, rawText: blk.raw || '', snippet, note,
                  status: saved.status || status,
                });
              }
            },
          });
          el.appendChild(editorEl);
        }
      });
      updatePageBadge();
    }

    function clearPropBlobs() {
      propBlobGen++;
      while (propBlobUrls.length) URL.revokeObjectURL(propBlobUrls.pop());
    }

    function findBlockIdxForProposal(prop) {
      if (!prop) return -1;
      if (prop.targetKind === 'figure' && prop.relSrc) {
        const want = normRelKey(prop.relSrc);
        return blocks.findIndex((b) => {
          if (!b || b.type !== 'image') return false;
          const { src } = parseDocImageMeta(b.raw, isTexPath(filePath), b);
          return src && normRelKey(src) === want;
        });
      }
      if (docKind === 'docx' && Number.isInteger(prop.bodyIndex) && prop.bodyIndex >= 0) {
        const bi = blocks.findIndex((b) => b && b.bodyIndex === prop.bodyIndex);
        if (bi >= 0 && (!prop.baseText || normalizeBlockRaw(blocks[bi].raw) === normalizeBlockRaw(prop.baseText))) {
          return bi;
        }
      }
      if (prop.anchor) {
        const ai = blockAnchors.indexOf(prop.anchor);
        if (ai >= 0) return ai;
      }
      if (prop.baseText) {
        const needle = normalizeBlockRaw(prop.baseText);
        const hits = blocks.map((b, i) => (b && normalizeBlockRaw(b.raw) === needle ? i : -1)).filter((i) => i >= 0);
        if (hits.length === 1) return hits[0];
      }
      return -1;
    }

    function pulseJumpHighlight(targetEl) {
      if (!targetEl) return;
      targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
      targetEl.classList.remove('prop-jump-highlight', 'sync-flash');
      void targetEl.offsetWidth;
      targetEl.classList.add('prop-jump-highlight');
    }

    function refreshAllProposals() {
      clearPropBlobs();
      const myGen = propBlobGen;
      sheetEl.querySelectorAll('[data-prop-ui="1"]').forEach((n) => {
        const host = n.closest('.paper-block');
        if (n.closest('.block-editor-box') || (host && isBlockActivelyEditing(host, Number(host.dataset.idx)))) return;
        n.remove();
      });
      sheetEl.querySelectorAll('.paper-block.blk-has-review').forEach((n) => {
        if (!isBlockActivelyEditing(n, Number(n.dataset.idx))) n.classList.remove('blk-has-review');
      });
      if (!window.ReviewQueue || !window.ReviewQueue.buildProposalCardEl) { updatePageBadge(); return; }
      const pending = proposals.filter((x) => x && x.status === 'pending_review');
      const loadImage = (url, imgEl) => {
        if (!fetchBlobUrl) return;
        fetchBlobUrl(url).then((u) => {
          if (myGen !== propBlobGen) { URL.revokeObjectURL(u); return; }
          propBlobUrls.push(u);
          imgEl.src = u;
        }).catch(() => { imgEl.alt = '图片加载失败'; });
      };
      const mounted = [];
      for (const prop of pending) {
        const idx = findBlockIdxForProposal(prop);
        if (idx < 0) continue;
        const el = sheetEl.querySelector(`.paper-block[data-idx="${idx}"]`);
        if (!el || isBlockActivelyEditing(el, idx)) continue;
        mounted.push({ prop, idx, el });
      }
      mounted.sort((a, b) => a.idx - b.idx);
      const pendingTotal = mounted.length;
      mounted.forEach(({ prop, el }, pos) => {
        el.classList.add('blk-has-review');
        const card = window.ReviewQueue.buildProposalCardEl(prop, {
          isDrawer: false,
          loadImage,
          pendingIndex: pos,
          pendingTotal,
          onStep: (delta, p, curPos) => {
            if (typeof onStepProposal === 'function') {
              onStepProposal(delta, p, curPos);
              return;
            }
            if (typeof CustomEvent === 'function') {
              const ev = new CustomEvent('paperpane:proposal-step', {
                bubbles: true, cancelable: true,
                detail: { delta, prop: p, curPos },
              });
              if (!sheetEl.dispatchEvent(ev)) return;
            }
            const cards = Array.from(sheetEl.querySelectorAll('.prop-review-card'));
            if (!cards.length) return;
            const nextPos = ((curPos + delta) % cards.length + cards.length) % cards.length;
            pulseJumpHighlight(cards[nextPos]);
          },
          onAccept: onAcceptProposal,
          onReject: onRejectProposal,
          onDiscuss: onDiscussProposal,
          onDismiss: onDismissProposal,
        });
        card.setAttribute('data-prop-ui', '1');
        ['mousedown', 'click', 'dblclick'].forEach((ev) => card.addEventListener(ev, (e) => e.stopPropagation()));
        el.appendChild(card);
      });
      updatePageBadge();
    }

    function scrollToProposal(prop) {
      if (prop && prop.id) {
        const card = Array.from(sheetEl.querySelectorAll('.prop-review-card')).find((c) => c.dataset.proposalId === prop.id);
        if (card) { pulseJumpHighlight(card); return true; }
      }
      const idx = findBlockIdxForProposal(prop);
      if (idx < 0) return false;
      const el = sheetEl.querySelector(`.paper-block[data-idx="${idx}"]`);
      if (!el) return false;
      pulseJumpHighlight(el.querySelector('.prop-review-card') || el);
      return true;
    }

    function scrollToTag(tagItem) {
      if (!tagItem) return false;
      let target = null;
      if (tagItem.targetKind === 'figure' && tagItem.relSrc) {
        const want = normRelKey(tagItem.relSrc);
        target = Array.from(sheetEl.querySelectorAll('.paper-block.paper-type-image')).find((n) => n.dataset.figRel === want) || null;
      } else if (tagItem.anchor) {
        const ai = blockAnchors.indexOf(tagItem.anchor);
        if (ai >= 0) target = sheetEl.querySelector(`.paper-block[data-idx="${ai}"]`);
        if (!target) {
          for (const [idx, entry] of lastMatchedBlockMap.entries()) {
            if (entry && entry.anc === tagItem.anchor) { target = sheetEl.querySelector(`.paper-block[data-idx="${idx}"]`); break; }
          }
        }
      }
      if (!target) return false;
      pulseJumpHighlight(target);
      return true;
    }

    function renderAll(changedSet = null) {
      const scrollTop = container.scrollTop;
      const isDocx = docKind === 'docx';
      const isTex = !isDocx && isTexPath(filePath);
      blocks = isDocx ? ((docxModel && Array.isArray(docxModel.blocks)) ? docxModel.blocks : []) : parseDocBlocks(fullText, isTex).blocks;
      blockAnchors = computeFileBlockAnchors(blocks);
      let eqSeq = 0;
      eqNums = blocks.map((b) => {
        if (!isTex || b.type !== 'math') return 0;
        const m = String(b.raw || '').trim().match(/^\\begin\{([a-zA-Z*]+)\}/);
        return (m && !m[1].endsWith('*')) ? (++eqSeq) : 0;
      });
      sheetEl.innerHTML = '';
      if (headerEl) {
        if (isDocx) {
          chapterHeaderText = (docxModel && docxModel.headerText) || '';
        } else if (isTex && window.TexParser) {
          chapterHeaderText = window.TexParser.extractTexHeader(blocks);
        } else {
          const h1 = blocks.find((b) => b.type === 'heading' && /^#\s+/.test(b.raw));
          chapterHeaderText = h1 ? h1.raw.replace(/^#\s+/, '').trim() : '';
        }
        headerEl.textContent = chapterHeaderText;
      }
      if (!blocks.length) {
        clearPropBlobs();
        const empty = document.createElement('div');
        empty.className = 'paper-empty';
        empty.textContent = isDocx ? '当前 Word 文档暂无可显示的段落块' : '空文档 — 点击此处开始输入正文';
        if (!isDocx) empty.onclick = () => applyNewText('在此输入正文…', { reopenIdx: 0 });
        sheetEl.appendChild(empty);
        totalPages = 1;
        pageTops = [0];
        updatePageBadge();
        return;
      }
      const frag = document.createDocumentFragment();
      blocks.forEach((blk, idx) => {
        const el = document.createElement('div');
        const hardLocked = isHardLockedDocxBlock(blk);
        const softLocked = isSoftLockedDocxBlock(blk);
        const editable = !hardLocked && !softLocked;
        const lockCls = hardLocked ? ' docx-readonly docx-hard-locked' : (softLocked ? ' docx-soft-locked' : ' paper-editable');
        el.className = `paper-block paper-type-${blk.type}${lockCls}`;
        if (changedSet && changedSet.has(idx)) el.classList.add('sync-flash');
        el.dataset.idx = String(idx);
        if (blockAnchors[idx]) el.dataset.anchor = blockAnchors[idx];
        if (blk.type === 'image') {
          const { src } = parseDocImageMeta(blk.raw, isTex, blk);
          if (src) el.dataset.figRel = normRelKey(src);
        }
        if (editable) {
          el.title = '双击编辑，单击可选中复制文字';
        } else if (softLocked) {
          el.title = blk.lockReason || blk.protectedReason || '此段含超链接或特殊内联，双击可确认解锁编辑';
        } else {
          el.title = blk.lockReason || blk.protectedReason || '该 Word 原生对象受保护（只读）';
        }
        const tagBtnHtml = (blk.type !== 'image' && blk.type !== 'texmeta')
          ? `<button type="button" class="blk-tag-btn" data-blk-ui="1" title="给此段落/块添加待修改标签（不改原文件）">🏷 标记待改</button>`
          : '';
        const hoverLabel = hardLocked
          ? `${TYPE_LABELS[blk.type] || '对象'} · 🔒 只读保护`
          : (softLocked ? `${TYPE_LABELS[blk.type] || '段落'} · 🔓 双击解锁` : `${TYPE_LABELS[blk.type] || '段落'} · 双击编辑`);
        el.innerHTML = `<span class="block-hover-tag"><span>${hoverLabel}</span>${tagBtnHtml}</span>${renderDocBlockHtml(blk, isTex, -1, eqNums[idx] || 0, isDocx)}`;
        const trig = el.querySelector('.blk-tag-btn');
        if (trig) {
          trig.addEventListener('mousedown', (e) => e.stopPropagation());
          trig.addEventListener('dblclick', (e) => e.stopPropagation());
          trig.addEventListener('click', (e) => {
            e.stopPropagation();
            if (activeIdx >= 0) commitActive(false);
            openBlockTagIdx = openBlockTagIdx === idx ? -1 : idx;
            refreshAllBlockTags();
            schedulePaginate(40);
          });
        }
        el.addEventListener('dblclick', (e) => {
          const targetEl = (typeof Element !== 'undefined' && e.target instanceof Element)
            ? e.target
            : (e.target && e.target.nodeType === 1 ? e.target : (e.target && e.target.parentElement));
          if (el.classList.contains('editing') || (targetEl && targetEl.closest && targetEl.closest(INTERACTIVE_BLOCK_UI_SEL))) return;
          if (hardLocked) {
            if (onReadOnlyNotice) onReadOnlyNotice(blk.lockReason || blk.protectedReason || '该 Word 原生对象受保护（只读）');
            return;
          }
          e.preventDefault();
          try { if (window.getSelection) window.getSelection().removeAllRanges(); } catch {}
          if (softLocked) { showSoftUnlockBar(idx); return; }
          openBlockEditor(idx);
        });
        frag.appendChild(el);
      });
      sheetEl.appendChild(frag);
      hydrateImages(sheetEl);
      refreshAllFigureTags();
      refreshAllBlockTags();
      refreshAllProposals();
      container.scrollTop = scrollTop;
      schedulePaginate(20);
    }

    container.addEventListener('scroll', () => {
      if (scrollRaf) return;
      scrollRaf = requestAnimationFrame(() => { scrollRaf = 0; updatePageBadge(); });
    }, { passive: true });

    if (typeof ResizeObserver !== 'undefined') {
      new ResizeObserver(() => schedulePaginate(120)).observe(container);
    }

    if (pageBadgeEl) {
      pageBadgeEl.addEventListener('click', (e) => {
        if (e.target.closest('.pb-review-pill') && onOpenReviewDrawer) {
          onOpenReviewDrawer();
          return;
        }
        const allPending = [...pendingFigItems, ...pendingBlockItems].sort((a, b) => a.idx - b.idx);
        if (e.target.closest('.pb-dispatch-btn') && allPending.length && onDispatchAll) {
          onDispatchAll(pendingFigItems, pendingBlockItems);
          return;
        }
        if (e.target.closest('.pb-copy-btn') && allPending.length && onCopyPrompt) {
          onCopyPrompt(formatRevisionPrompt(pendingFigItems, pendingBlockItems, filePath), allPending.length);
          return;
        }
        if (e.target.closest('.pb-fig-pill') && allPending.length) {
          const item = allPending[figJumpCursor % allPending.length];
          figJumpCursor++;
          if (item && item.el) {
            item.el.scrollIntoView({ behavior: 'smooth', block: 'center' });
            item.el.classList.remove('sync-flash');
            void item.el.offsetWidth;
            item.el.classList.add('sync-flash');
          }
          return;
        }
        if (e.target.closest('.pb-warn-pill') && wideMathBlocks.length) {
          const target = wideMathBlocks[wideJumpCursor % wideMathBlocks.length];
          wideJumpCursor++;
          if (target) {
            target.scrollIntoView({ behavior: 'smooth', block: 'center' });
            target.classList.remove('sync-flash');
            void target.offsetWidth;
            target.classList.add('sync-flash');
          }
        }
      });
    }

    let mdStartedInEditing = false;
    const toTargetEl = (t) => {
      if (!t) return null;
      if (typeof Element !== 'undefined' ? t instanceof Element : t.nodeType === 1) return t;
      return t.parentElement || null;
    };
    container.addEventListener('mousedown', (e) => {
      const targetEl = toTargetEl(e.target);
      mdStartedInEditing = Boolean(activeIdx >= 0 && targetEl && targetEl.closest && targetEl.closest('.paper-block.editing'));
    });
    container.addEventListener('click', (e) => {
      if (activeIdx < 0) return;
      if (mdStartedInEditing) { mdStartedInEditing = false; return; }
      const targetEl = toTargetEl(e.target);
      if (targetEl && targetEl.closest && (targetEl.closest('.paper-block.editing') || targetEl.closest(INTERACTIVE_BLOCK_UI_SEL))) return;
      const sel = window.getSelection ? window.getSelection().toString() : '';
      if (sel) return;
      commitActive(false);
    });

    return {
      syncFromSource(nextText, { nextPath, preset, highlightChanges = false } = {}) {
        const switched = Boolean((nextPath && nextPath !== filePath) || docKind === 'docx');
        if (switched) {
          clearImgCache();
          if (nextPath) filePath = nextPath;
          undoStack.length = 0;
          figureTagsByRel = {};
          blockTagsByAnchor = {};
          proposals = [];
        }
        docKind = isTexPath(filePath) ? 'tex' : 'md';
        docxModel = null;
        if (preset) { currentPreset = preset; applyPresetStyle(sheetEl, preset); }
        const normalizedNext = String(nextText || '');
        if (!switched && !highlightChanges && activeIdx < 0 && normalizedNext === fullText && blocks.length > 0) {
          return;
        }
        if (highlightChanges) undoStack.length = 0;
        openTagIdx = -1;
        openBlockTagIdx = -1;
        softUnlockIdx = -1;
        const prevRaws = highlightChanges ? blocks.map((b) => b.raw) : null;
        fullText = normalizedNext;
        clearActiveEditorState();
        const nextBlocks = parseDocBlocks(fullText, isTexPath(filePath)).blocks;
        let changed = null;
        if (prevRaws) {
          changed = new Set();
          nextBlocks.forEach((b, i) => { if (prevRaws[i] !== b.raw) changed.add(i); });
        }
        renderAll(changed);
      },
      syncFromDocx(nextDocx, { nextPath, preset, highlightChanges = false, reopenBodyIndex = -1 } = {}) {
        const switched = Boolean((nextPath && nextPath !== filePath) || docKind !== 'docx');
        if (switched) {
          clearImgCache();
          if (nextPath) filePath = nextPath;
          undoStack.length = 0;
          figureTagsByRel = {};
          blockTagsByAnchor = {};
          proposals = [];
        }
        docKind = 'docx';
        if (preset) { currentPreset = preset; applyPresetStyle(sheetEl, preset); }
        const prevRaws = highlightChanges ? blocks.map((b) => b.raw) : null;
        docxModel = nextDocx || { blocks: [], plainText: '', headerText: '' };
        fullText = String(docxModel.plainText || '');
        openTagIdx = -1;
        openBlockTagIdx = -1;
        softUnlockIdx = -1;
        clearActiveEditorState();
        let changed = null;
        if (prevRaws && Array.isArray(docxModel.blocks)) {
          changed = new Set();
          docxModel.blocks.forEach((b, i) => { if (prevRaws[i] !== b.raw) changed.add(i); });
        }
        renderAll(changed);
        if (reopenBodyIndex >= 0) {
          const targetIdx = blocks.findIndex((b) => b.bodyIndex === reopenBodyIndex);
          if (targetIdx >= 0) openBlockEditor(targetIdx);
        }
      },
      isDocxMode() { return docKind === 'docx'; },
      clear() {
        clearImgCache();
        clearPropBlobs();
        fullText = '';
        filePath = '';
        docKind = 'md';
        docxModel = null;
        blocks = [];
        blockAnchors = [];
        eqNums = [];
        clearActiveEditorState();
        openTagIdx = -1;
        openBlockTagIdx = -1;
        softUnlockIdx = -1;
        figureTagsByRel = {};
        blockTagsByAnchor = {};
        proposals = [];
        pendingFigItems = [];
        pendingBlockItems = [];
        undoStack.length = 0;
        sheetEl.innerHTML = '';
        if (headerEl) headerEl.textContent = '';
        if (pageBadgeEl) pageBadgeEl.classList.add('hidden');
      },
      applyPreset(preset) { currentPreset = preset; applyPresetStyle(sheetEl, preset); schedulePaginate(40); },
      setFigureTags(byRel) { figureTagsByRel = byRel || {}; refreshAllFigureTags(); if (activeIdx < 0) schedulePaginate(40); },
      setBlockTags(byAnchor) { blockTagsByAnchor = byAnchor || {}; refreshAllBlockTags(); if (activeIdx < 0) schedulePaginate(40); },
      setProposals(items) { proposals = Array.isArray(items) ? items : []; refreshAllProposals(); if (activeIdx < 0) schedulePaginate(40); },
      scrollToProposal,
      scrollToTag,
      closeTagEditors() {
        const hadSoft = softUnlockIdx >= 0;
        if (hadSoft) clearSoftUnlockBar();
        if (openTagIdx < 0 && openBlockTagIdx < 0) {
          if (hadSoft) schedulePaginate(40);
          return hadSoft;
        }
        openTagIdx = -1;
        openBlockTagIdx = -1;
        refreshAllFigureTags();
        refreshAllBlockTags();
        schedulePaginate(40);
        return true;
      },
      refreshImages() { clearImgCache(); hydrateImages(sheetEl, true); },
      getEditingBlockMeta() {
        if (activeIdx < 0 || !activeTa || !blocks[activeIdx]) return null;
        return { idx: activeIdx, baseRaw: blocks[activeIdx].raw, liveRaw: activeTa.value };
      },
      getActiveEditSnapshot,
      reopenBlockWithDraft,
      getPageCount() { return totalPages; },
      getLiveContent,
      isEditing() { return activeIdx >= 0; },
      commitActive,
      undo() {
        if (activeIdx >= 0 || !undoStack.length) return false;
        const prev = undoStack.pop();
        fullText = prev;
        openTagIdx = -1;
        openBlockTagIdx = -1;
        softUnlockIdx = -1;
        renderAll();
        if (onTextChange) onTextChange(fullText, { immediateSave: true });
        return true;
      },
      getBlockCount() { return blocks.length; },
    };
  }

  window.PaperEditor = { createPaperEditor, parseBlocks, spliceBlockText };
})();
