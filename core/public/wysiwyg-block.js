(function () {
  'use strict';

  const RAW_HTML_TAG_RE = /<\/?[a-zA-Z][a-zA-Z0-9-]*\b[^>]*>/;
  const DOCX_TAG_TOKEN_RE = /<(\/?)(b|i|sup|sub)>/gi;
  const DOCX_PH_RE = /⟦(?:公式|粘贴公式)\d+⟧/y;
  const TEX_HEADING_RE = /^(\\(chapter|section|subsection|subsubsection|paragraph)\*?(?:\s*\[[^\]]*\])?\s*\{)([\s\S]*?)(\})\s*$/;
  const TEX_HEADING_LEVELS = { chapter: 1, section: 2, subsection: 3, subsubsection: 4, paragraph: 4 };

  function isEscapedAt(s, idx) {
    let bs = 0;
    for (let k = idx - 1; k >= 0 && s[k] === '\\'; k--) bs++;
    return (bs % 2) === 1;
  }

  function hasUnescapedTexComment(s) {
    const str = String(s || '');
    for (let i = 0; i < str.length; i++) {
      if (str[i] === '%' && !isEscapedAt(str, i)) return true;
    }
    return false;
  }

  function hasUnescapedDisplayMath(s) {
    const str = String(s || '');
    for (let i = 0; i < str.length - 1; i++) {
      if (str[i] === '$' && str[i + 1] === '$' && !isEscapedAt(str, i)) return true;
      if (str[i] === '\\' && str[i + 1] === '[' && !isEscapedAt(str, i)) return true;
    }
    return false;
  }

  function findClosingBrace(s, openIdx) {
    if (s[openIdx] !== '{') return -1;
    let depth = 0;
    for (let i = openIdx; i < s.length; i++) {
      if (s[i] === '\\' && i + 1 < s.length) { i++; continue; }
      if (s[i] === '{') depth++;
      else if (s[i] === '}') {
        depth--;
        if (depth === 0) return i;
      }
    }
    return -1;
  }

  function findClosingBracket(s, openIdx) {
    if (s[openIdx] !== '[') return -1;
    let bDepth = 0;
    let cDepth = 0;
    for (let i = openIdx; i < s.length; i++) {
      if (s[i] === '\\' && i + 1 < s.length) { i++; continue; }
      if (s[i] === '{') cDepth++;
      else if (s[i] === '}' && cDepth > 0) cDepth--;
      else if (cDepth === 0) {
        if (s[i] === '[') bDepth++;
        else if (s[i] === ']') {
          bDepth--;
          if (bDepth === 0) return i;
        }
      }
    }
    return -1;
  }

  function hasBalancedBraces(s) {
    let depth = 0;
    for (let i = 0; i < s.length; i++) {
      if (s[i] === '\\' && i + 1 < s.length) { i++; continue; }
      if (s[i] === '{') depth++;
      else if (s[i] === '}') {
        depth--;
        if (depth < 0) return false;
      }
    }
    return depth === 0;
  }

  function hasBalancedDocxTags(s) {
    const stack = [];
    DOCX_TAG_TOKEN_RE.lastIndex = 0;
    let m;
    while ((m = DOCX_TAG_TOKEN_RE.exec(s)) !== null) {
      const closing = m[1] === '/';
      const tag = m[2].toLowerCase();
      if (!closing) {
        stack.push(tag);
      } else {
        if (!stack.length || stack[stack.length - 1] !== tag) return false;
        stack.pop();
      }
    }
    return stack.length === 0;
  }

  function hasUnrecognizedHtmlInDocx(s) {
    const stripped = String(s || '').replace(/<\/?(?:b|i|sup|sub)>/gi, '');
    return RAW_HTML_TAG_RE.test(stripped);
  }

  function analyzeBlockForWysiwyg(block, { isDocx = false, isTex = false } = {}) {
    if (!block || !['paragraph', 'heading', 'caption'].includes(block.type)) return null;
    const raw = String(block.raw ?? '').replace(/\r\n/g, '\n');
    if (isDocx) {
      if (!hasBalancedDocxTags(raw) || hasUnrecognizedHtmlInDocx(raw)) return null;
      return { kind: 'docx', blockType: block.type, level: block.level || 0, prefix: '', suffix: '', body: raw };
    }
    if (isTex) {
      if (hasUnescapedTexComment(raw) || hasUnescapedDisplayMath(raw) || /\\begin\{/.test(raw) || !hasBalancedBraces(raw)) return null;
      if (block.type === 'heading') {
        const hm = raw.match(TEX_HEADING_RE);
        if (!hm) return null;
        const closeIdx = findClosingBrace(raw, hm[1].length - 1);
        if (closeIdx !== raw.trimEnd().length - 1) return null;
        const body = raw.slice(hm[1].length, closeIdx);
        if (body.includes('\n')) return null;
        const level = TEX_HEADING_LEVELS[hm[2]] || block.level || 2;
        return { kind: 'tex', blockType: 'heading', level, prefix: hm[1], suffix: raw.slice(closeIdx), body };
      }
      if (/\\(?:caption|title|author)\b/.test(raw)) return null;
      return { kind: 'tex', blockType: block.type, level: 0, prefix: '', suffix: '', body: raw };
    }
    // Markdown
    if (RAW_HTML_TAG_RE.test(raw) || hasUnescapedDisplayMath(raw)) return null;
    if (block.type === 'heading') {
      const hm = raw.match(/^(#{1,6}\s+)([^\n]*)$/);
      if (!hm) return null;
      return { kind: 'md', blockType: 'heading', level: Math.min(4, hm[1].trim().length), prefix: hm[1], suffix: '', body: hm[2] };
    }
    return { kind: 'md', blockType: block.type, level: 0, prefix: '', suffix: '', body: raw };
  }

  function findClosingDollar(s, openIdx) {
    if (s[openIdx] !== '$' || s[openIdx + 1] === '$') return -1;
    let j = openIdx + 1;
    while (j < s.length && s[j] !== '\n') {
      if (s[j] === '\\' && j + 1 < s.length && s[j + 1] !== '\n') { j += 2; continue; }
      if (s[j] === '$') return j > openIdx + 1 ? j : -1;
      j++;
    }
    return -1;
  }

  function findClosingBackticks(s, openIdx) {
    if (s[openIdx] !== '`') return null;
    let tickLen = 0;
    while (openIdx + tickLen < s.length && s[openIdx + tickLen] === '`') tickLen++;
    const contentStart = openIdx + tickLen;
    let j = contentStart;
    while (j < s.length) {
      if (s[j] === '\n') return null;
      if (s[j] === '`') {
        let run = 0;
        while (j + run < s.length && s[j + run] === '`') run++;
        if (run === tickLen) {
          let content = s.slice(contentStart, j);
          let padded = false;
          if (content.length >= 2 && content.startsWith(' ') && content.endsWith(' ') && /[^ ]/.test(content)) {
            content = content.slice(1, -1);
            padded = true;
          }
          return { tickLen, closeStart: j, closeEnd: j + run - 1, content, padded };
        }
        j += run;
        continue;
      }
      j++;
    }
    return null;
  }

  function findClosingMdDelim(s, start, delim) {
    const dLen = delim.length;
    for (let i = start; i <= s.length - dLen; i++) {
      if (s[i] === '\n') return -1;
      if (s[i] === '\\' && s[i + 1] === '(') {
        const pe = s.indexOf('\\)', i + 2);
        if (pe > i + 2 && !s.slice(i + 2, pe).includes('\n')) { i = pe + 1; continue; }
      }
      if (s[i] === '\\' && i + 1 < s.length) { i++; continue; }
      if (s[i] === '`') {
        const bt = findClosingBackticks(s, i);
        if (bt) { i = bt.closeEnd; continue; }
        let run = 0;
        while (i + run < s.length && s[i + run] === '`') run++;
        i += run - 1;
        continue;
      }
      if (s[i] === '$' && s[i + 1] !== '$') {
        const de = findClosingDollar(s, i);
        if (de > i + 1) { i = de; continue; }
      }
      if (s[i] === '[') {
        const lm = s.slice(i).match(/^\[([^\]\n]+)\]\(([^)\n]+)\)/);
        if (lm) { i += lm[0].length - 1; continue; }
      }
      if (delim === '***') {
        if (s.slice(i, i + 3) === '***') {
          if (i > start && s[i - 1] !== '*' && s[i + 3] !== '*' && !/\s/.test(s[i - 1])) return i;
        }
      } else if (delim === '**') {
        if (s.slice(i, i + 3) === '***') {
          if (i > start && s[i - 1] !== '*' && s[i + 3] !== '*' && !/\s/.test(s[i - 1])) return i + 1;
          let run = 0;
          while (i + run < s.length && s[i + run] === '*') run++;
          i += run - 1;
          continue;
        }
        if (s.slice(i, i + 2) === '**') {
          if (i > start && s[i - 1] !== '*' && s[i + 2] !== '*' && !/\s/.test(s[i - 1])) return i;
        }
      } else if (delim === '*') {
        if (s.slice(i, i + 3) === '***') {
          if (i > start && s[i - 1] !== '*' && s[i + 3] !== '*' && !/\s/.test(s[i - 1])) return i + 2;
          let run = 0;
          while (i + run < s.length && s[i + run] === '*') run++;
          i += run - 1;
          continue;
        }
        if (s[i] === '*') {
          if (i > start && s[i - 1] !== '*' && s[i + 1] !== '*' && !/\s/.test(s[i - 1])) return i;
        }
      }
    }
    return -1;
  }

  function makeMathChip(tex, delim, ctx) {
    const sp = document.createElement('span');
    sp.className = 'wys-chip wys-math-chip';
    sp.contentEditable = 'false';
    sp.dataset.wysKind = 'math';
    sp.dataset.wysDelim = delim || '$';
    sp.dataset.wysTex = String(tex || '');
    sp.title = '点击编辑行内公式';
    sp.innerHTML = ctx.renderInlineMathHtml(tex);
    return sp;
  }

  function lookupDocxMathInfo(token, ctx) {
    const ims = Array.isArray(ctx.inlineMaths) ? ctx.inlineMaths : [];
    for (let i = 0; i < ims.length; i++) {
      const im = ims[i];
      if (!im) continue;
      const ph = im.placeholder || im.token || `⟦公式${im.idx || (i + 1)}⟧`;
      if (ph === token) {
        return {
          mathml: ctx.sanitizeDocxMathHtml(im.mathml || ''),
          latex: String(im.latex || ''),
          ommlXml: String(im.ommlXml || ''),
          bodyIndex: ctx.bodyIndex,
          placeholder: ph,
        };
      }
    }
    if (ctx.extraMathmls && typeof ctx.extraMathmls[token] === 'string') {
      return {
        mathml: ctx.sanitizeDocxMathHtml(ctx.extraMathmls[token]),
        latex: '',
        ommlXml: (ctx.extraOmmls && ctx.extraOmmls[token]) || '',
        bodyIndex: -1,
        placeholder: token,
      };
    }
    return { mathml: '', latex: '', ommlXml: '', bodyIndex: -1, placeholder: token };
  }

  function makeDocxMathChip(token, ctx) {
    const info = lookupDocxMathInfo(token, ctx);
    const sp = document.createElement('span');
    sp.className = 'wys-chip wys-docx-math-chip';
    sp.contentEditable = 'false';
    sp.dataset.wysKind = 'docx-math';
    sp.dataset.wysToken = token;
    if (info.latex) sp.dataset.wysLatex = info.latex;
    sp.title = `Word 原生公式 ${token}（受保护，点击可查看或复制）`;
    if (info.mathml) sp.innerHTML = info.mathml;
    else sp.textContent = token;
    return sp;
  }

  function makeRawChip(raw, label, cls, title) {
    const sp = document.createElement('span');
    sp.className = `wys-chip ${cls || 'wys-raw-chip'}`;
    sp.contentEditable = 'false';
    sp.dataset.wysKind = 'raw';
    sp.dataset.wysRaw = raw;
    if (title) sp.title = title;
    sp.textContent = label;
    return sp;
  }

  function appendDocxNodes(parent, text, ctx) {
    const s = String(text || '');
    const stack = [parent];
    let i = 0;
    const pushText = (t) => { if (t) stack[stack.length - 1].appendChild(document.createTextNode(t)); };
    let buf = '';
    while (i < s.length) {
      if (s[i] === '\n') {
        pushText(buf); buf = '';
        const br = document.createElement('br');
        br.dataset.wysNl = '1';
        stack[stack.length - 1].appendChild(br);
        i++;
        continue;
      }
      if (s[i] === '⟦') {
        DOCX_PH_RE.lastIndex = i;
        const pm = DOCX_PH_RE.exec(s);
        if (pm) {
          pushText(buf); buf = '';
          stack[stack.length - 1].appendChild(makeDocxMathChip(pm[0], ctx));
          i += pm[0].length;
          continue;
        }
      }
      if (s[i] === '<') {
        const tm = s.slice(i).match(/^<(\/?)(b|i|sup|sub)>/i);
        if (tm) {
          pushText(buf); buf = '';
          const closing = tm[1] === '/';
          const tag = tm[2].toLowerCase();
          if (!closing) {
            const el = document.createElement(tag);
            stack[stack.length - 1].appendChild(el);
            stack.push(el);
          } else if (stack.length > 1) {
            stack.pop();
          }
          i += tm[0].length;
          continue;
        }
      }
      buf += s[i];
      i++;
    }
    pushText(buf);
  }

  function appendDocxPasteTokens(parent, text, ctx, { collapseNewlines = false } = {}) {
    let s = String(text || '').replace(/\r\n/g, '\n');
    if (collapseNewlines) s = s.replace(/\n+/g, ' ');
    let buf = '';
    const flush = () => { if (buf) { parent.appendChild(document.createTextNode(buf)); buf = ''; } };
    let i = 0;
    while (i < s.length) {
      if (s[i] === '\n') {
        flush();
        const br = document.createElement('br');
        br.dataset.wysNl = '1';
        parent.appendChild(br);
        i++;
        continue;
      }
      if (s[i] === '⟦') {
        DOCX_PH_RE.lastIndex = i;
        const pm = DOCX_PH_RE.exec(s);
        if (pm) {
          flush();
          parent.appendChild(makeDocxMathChip(pm[0], ctx));
          i += pm[0].length;
          continue;
        }
      }
      buf += s[i];
      i++;
    }
    flush();
  }

  function appendMarkdownNodes(parent, text, ctx) {
    const s = String(text || '');
    let buf = '';
    const flush = () => { if (buf) { parent.appendChild(document.createTextNode(buf)); buf = ''; } };
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (ch === '\n') {
        flush();
        const br = document.createElement('br');
        br.dataset.wysNl = '1';
        parent.appendChild(br);
        continue;
      }
      if (ch === '\\' && i + 1 < s.length && '`$*\\[]()_~'.includes(s[i + 1])) {
        if (s[i + 1] === '(') {
          const pe = s.indexOf('\\)', i + 2);
          if (pe > i + 2 && !s.slice(i + 2, pe).includes('\n')) {
            flush();
            parent.appendChild(makeMathChip(s.slice(i + 2, pe), '\\(', ctx));
            i = pe + 1;
            continue;
          }
        }
        flush();
        parent.appendChild(makeRawChip(s.slice(i, i + 2), s[i + 1], 'wys-esc-chip', `转义字符 ${s.slice(i, i + 2)}`));
        i++;
        continue;
      }
      if (ch === '`') {
        const bt = findClosingBackticks(s, i);
        if (bt) {
          flush();
          const code = document.createElement('code');
          code.className = 'paper-code-inline';
          if (bt.tickLen > 1) code.dataset.wysTicks = String(bt.tickLen);
          if (bt.padded) code.dataset.wysCodePad = '1';
          else if (bt.tickLen > 1) code.dataset.wysCodePad = '0';
          code.textContent = bt.content;
          parent.appendChild(code);
          i = bt.closeEnd;
          continue;
        }
        let run = 0;
        while (i + run < s.length && s[i + run] === '`') run++;
        buf += s.slice(i, i + run);
        i += run - 1;
        continue;
      }
      if (ch === '$' && s[i + 1] !== '$') {
        const de = findClosingDollar(s, i);
        if (de > i + 1) {
          flush();
          parent.appendChild(makeMathChip(s.slice(i + 1, de), '$', ctx));
          i = de;
          continue;
        }
      }
      if (ch === '[') {
        const lm = s.slice(i).match(/^\[([^\]\n]+)\]\(([^)\n]+)\)/);
        if (lm) {
          flush();
          parent.appendChild(makeRawChip(lm[0], lm[1], 'wys-link-chip', `链接：${lm[2]}（切源码可改地址）`));
          i += lm[0].length - 1;
          continue;
        }
      }
      if (ch === '*') {
        let run = 0;
        while (i + run < s.length && s[i + run] === '*') run++;
        const leftFlanking = (i + run < s.length) && !/\s/.test(s[i + run]);
        if (leftFlanking && run <= 3) {
          if (run === 3) {
            const end3 = findClosingMdDelim(s, i + 3, '***');
            if (end3 > i + 3) {
              flush();
              const st = document.createElement('strong');
              const em = document.createElement('em');
              appendMarkdownNodes(em, s.slice(i + 3, end3), ctx);
              st.appendChild(em);
              parent.appendChild(st);
              i = end3 + 2;
              continue;
            }
            const end2 = findClosingMdDelim(s, i + 2, '**');
            if (end2 > i + 2) {
              const inner2 = s.slice(i + 2, end2);
              if (findClosingMdDelim(inner2, 1, '*') > 1) {
                flush();
                const st = document.createElement('strong');
                appendMarkdownNodes(st, inner2, ctx);
                parent.appendChild(st);
                i = end2 + 1;
                continue;
              }
            }
            const end1 = findClosingMdDelim(s, i + 1, '*');
            if (end1 > i + 1) {
              flush();
              const em = document.createElement('em');
              appendMarkdownNodes(em, s.slice(i + 1, end1), ctx);
              parent.appendChild(em);
              i = end1;
              continue;
            }
          } else if (run === 2) {
            const end2 = findClosingMdDelim(s, i + 2, '**');
            if (end2 > i + 2) {
              flush();
              const st = document.createElement('strong');
              appendMarkdownNodes(st, s.slice(i + 2, end2), ctx);
              parent.appendChild(st);
              i = end2 + 1;
              continue;
            }
          } else if (run === 1) {
            const end1 = findClosingMdDelim(s, i + 1, '*');
            if (end1 > i + 1) {
              flush();
              const em = document.createElement('em');
              appendMarkdownNodes(em, s.slice(i + 1, end1), ctx);
              parent.appendChild(em);
              i = end1;
              continue;
            }
          }
        }
        buf += s.slice(i, i + run);
        i += run - 1;
        continue;
      }
      buf += ch;
    }
    flush();
  }

  function appendTexNodes(parent, text, ctx) {
    const s = String(text || '');
    let buf = '';
    const flush = () => { if (buf) { parent.appendChild(document.createTextNode(buf)); buf = ''; } };
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (ch === '\n') {
        flush();
        const br = document.createElement('br');
        br.dataset.wysNl = '1';
        parent.appendChild(br);
        continue;
      }
      if (ch === '$' && s[i + 1] !== '$') {
        const de = findClosingDollar(s, i);
        if (de > i + 1) {
          flush();
          parent.appendChild(makeMathChip(s.slice(i + 1, de), '$', ctx));
          i = de;
          continue;
        }
      }
      if (ch === '\\' && s[i + 1] === '(') {
        const pe = s.indexOf('\\)', i + 2);
        if (pe > i + 2 && !s.slice(i + 2, pe).includes('\n')) {
          flush();
          parent.appendChild(makeMathChip(s.slice(i + 2, pe), '\\(', ctx));
          i = pe + 1;
          continue;
        }
      }
      if (ch === '\\') {
        const cmdM = s.slice(i).match(/^\\(textbf|textit|emph|texttt)\{/);
        if (cmdM) {
          const openB = i + cmdM[0].length - 1;
          const closeB = findClosingBrace(s, openB);
          if (closeB > openB) {
            flush();
            const tagName = cmdM[1] === 'textbf' ? 'strong' : (cmdM[1] === 'texttt' ? 'code' : 'em');
            const node = document.createElement(tagName);
            if (tagName === 'code') node.className = 'paper-code-inline';
            if (cmdM[1] === 'emph') node.dataset.wysTexCmd = 'emph';
            appendTexNodes(node, s.slice(openB + 1, closeB), ctx);
            parent.appendChild(node);
            i = closeB;
            continue;
          }
        }
        const cmdHead = s.slice(i).match(/^\\([a-zA-Z]+\*?)/);
        if (cmdHead) {
          let pos = i + cmdHead[0].length;
          let hasBraceArg = false;
          let firstBraceArg = '';
          while (pos < s.length) {
            if (s[pos] === '[') {
              const cb = findClosingBracket(s, pos);
              if (cb < 0) break;
              pos = cb + 1;
            } else if (s[pos] === '{') {
              const cb = findClosingBrace(s, pos);
              if (cb < 0) break;
              if (!hasBraceArg) {
                hasBraceArg = true;
                firstBraceArg = s.slice(pos + 1, cb);
              }
              pos = cb + 1;
            } else {
              break;
            }
          }
          if (hasBraceArg) {
            flush();
            const fullRaw = s.slice(i, pos);
            const cmdName = cmdHead[1];
            const label = /^(?:cite|citep|citet|parencite|textcite)\*?$/.test(cmdName)
              ? `[${firstBraceArg}]`
              : (/^(?:ref|eqref|cref|Cref|autoref)\*?$/.test(cmdName) ? `↗${firstBraceArg}` : fullRaw);
            parent.appendChild(makeRawChip(fullRaw, label, 'wys-tex-chip', `LaTeX 命令：${fullRaw}`));
            i = pos - 1;
            continue;
          }
        }
        if (i + 1 < s.length && '%$&_#{}~\\'.includes(s[i + 1])) {
          flush();
          parent.appendChild(makeRawChip(s.slice(i, i + 2), s[i + 1] === '\\' ? '↵' : s[i + 1], 'wys-esc-chip', `LaTeX 符号 ${s.slice(i, i + 2)}`));
          i++;
          continue;
        }
      }
      buf += ch;
    }
    flush();
  }

  function wrapMdOuterSpace(inner, openTok, closeTok) {
    if (!inner) return '';
    if (inner.includes('\n')) {
      return inner.split('\n').map((line) => wrapMdOuterSpace(line, openTok, closeTok)).join('\n');
    }
    const m = inner.match(/^(\s*)([\s\S]*?)(\s*)$/);
    if (!m || !m[2]) return inner;
    return `${m[1]}${openTok}${m[2]}${closeTok}${m[3]}`;
  }

  function wrapMdCodeSpan(inner, el) {
    if (!inner) return '';
    if (inner.includes('\n')) {
      return inner.split('\n').map((line) => wrapMdCodeSpan(line, el)).join('\n');
    }
    const runs = inner.match(/`+/g);
    let maxRun = 0;
    if (runs) {
      for (const r of runs) if (r.length > maxRun) maxRun = r.length;
    }
    const origTicks = el && el.dataset && el.dataset.wysTicks ? parseInt(el.dataset.wysTicks, 10) : 1;
    const tickLen = Math.max(maxRun + 1, Number.isFinite(origTicks) && origTicks >= 1 ? origTicks : 1);
    const ticks = '`'.repeat(tickLen);
    const hasNonSpace = /[^ ]/.test(inner);
    const mustPad = inner.startsWith('`') || inner.endsWith('`')
      || (hasNonSpace && inner.startsWith(' ') && inner.endsWith(' '));
    const origPad = el && el.dataset ? el.dataset.wysCodePad : undefined;
    const pad = mustPad || (hasNonSpace && (origPad === '1' || (tickLen > 1 && origPad !== '0')));
    return pad ? `${ticks} ${inner} ${ticks}` : `${ticks}${inner}${ticks}`;
  }

  function serializeChildNodes(nodes, kind, isRoot = false, activeTags = null) {
    const arr = Array.from(nodes || []);
    const active = activeTags || new Set();
    let out = '';
    for (let i = 0; i < arr.length; i++) {
      const n = arr[i];
      if (!n) continue;
      if (n.nodeType === 3) {
        out += (n.nodeValue || '').replace(/\u200B/g, '');
        continue;
      }
      if (n.nodeType !== 1) continue;
      const wysKind = n.dataset && n.dataset.wysKind;
      if (wysKind === 'math') {
        const tex = String(n.dataset.wysTex || '').trim();
        if (!tex) continue;
        out += n.dataset.wysDelim === '\\(' ? `\\(${tex}\\)` : `$${tex}$`;
        continue;
      }
      if (wysKind === 'docx-math') {
        out += String(n.dataset.wysToken || '');
        continue;
      }
      if (wysKind === 'raw') {
        out += String(n.dataset.wysRaw || '');
        continue;
      }
      const tag = String(n.tagName || '').toUpperCase();
      if (tag === 'BR') {
        const isTrailingBrowserBr = isRoot && i === arr.length - 1 && !(n.dataset && n.dataset.wysNl === '1');
        if (!isTrailingBrowserBr) out += '\n';
        continue;
      }
      if (tag === 'STRONG' || tag === 'B') {
        const already = active.has('bold');
        const nextActive = already ? active : new Set(active).add('bold');
        const inner = serializeChildNodes(n.childNodes, kind, false, nextActive);
        if (!inner) continue;
        if (already) out += inner;
        else if (kind === 'docx') out += `<b>${inner}</b>`;
        else if (kind === 'tex') out += `\\textbf{${inner}}`;
        else out += wrapMdOuterSpace(inner, '**', '**');
      } else if (tag === 'EM' || tag === 'I') {
        const already = active.has('italic');
        const nextActive = already ? active : new Set(active).add('italic');
        const inner = serializeChildNodes(n.childNodes, kind, false, nextActive);
        if (!inner) continue;
        if (already) out += inner;
        else if (kind === 'docx') out += `<i>${inner}</i>`;
        else if (kind === 'tex') out += (n.dataset && n.dataset.wysTexCmd === 'emph') ? `\\emph{${inner}}` : `\\textit{${inner}}`;
        else out += wrapMdOuterSpace(inner, '*', '*');
      } else if (tag === 'SUP') {
        const already = active.has('sup');
        const nextActive = already ? active : new Set(active).add('sup');
        const inner = serializeChildNodes(n.childNodes, kind, false, nextActive);
        if (!inner) continue;
        out += already ? inner : `<sup>${inner}</sup>`;
      } else if (tag === 'SUB') {
        const already = active.has('sub');
        const nextActive = already ? active : new Set(active).add('sub');
        const inner = serializeChildNodes(n.childNodes, kind, false, nextActive);
        if (!inner) continue;
        out += already ? inner : `<sub>${inner}</sub>`;
      } else if (tag === 'CODE') {
        const already = active.has('code');
        const nextActive = already ? active : new Set(active).add('code');
        const inner = serializeChildNodes(n.childNodes, kind, false, nextActive);
        if (!inner) continue;
        if (already || kind === 'docx') out += inner;
        else if (kind === 'tex') out += `\\texttt{${inner}}`;
        else out += wrapMdCodeSpan(inner, n);
      } else if (tag === 'DIV' || tag === 'P') {
        const inner = serializeChildNodes(n.childNodes, kind, false, active);
        if (out && !out.endsWith('\n')) out += '\n';
        out += inner;
      } else {
        out += serializeChildNodes(n.childNodes, kind, false, active);
      }
    }
    return out;
  }

  function serializeSurfaceToRaw(surfaceEl, meta, opts = {}) {
    if (!surfaceEl || !meta) return '';
    let body = serializeChildNodes(surfaceEl.childNodes, meta.kind, true);
    const effectiveHeading = typeof opts.isHeading === 'boolean' ? opts.isHeading : (meta.blockType === 'heading');
    if (effectiveHeading) body = body.replace(/\r?\n+/g, ' ');
    if (!body.trim()) {
      if (opts.keepEmptyAffixes && (meta.prefix || meta.suffix)) {
        return `${meta.prefix || ''}${meta.suffix || ''}`;
      }
      return '';
    }
    return `${meta.prefix || ''}${body}${meta.suffix || ''}`;
  }

  function findAncestorTag(node, tagNames, boundary) {
    let cur = node;
    while (cur && cur !== boundary) {
      if (cur.nodeType === 1 && tagNames.includes(String(cur.tagName || '').toUpperCase())) return cur;
      cur = cur.parentNode;
    }
    return null;
  }

  function findOutermostAncestorTag(node, tagNames, boundary) {
    let cur = node;
    let found = null;
    while (cur && cur !== boundary) {
      if (cur.nodeType === 1 && tagNames.includes(String(cur.tagName || '').toUpperCase())) found = cur;
      cur = cur.parentNode;
    }
    return found;
  }

  function findAncestorChip(node, boundary) {
    let cur = node;
    while (cur && cur !== boundary) {
      if (cur.nodeType === 1 && cur.classList && cur.classList.contains('wys-chip')) return cur;
      cur = cur.parentNode;
    }
    return null;
  }

  function unwrapElement(el) {
    const parent = el && el.parentNode;
    if (!parent) return;
    while (el.firstChild) parent.insertBefore(el.firstChild, el);
    parent.removeChild(el);
  }

  function unwrapMatchingDescendants(root, aliases) {
    if (!root) return;
    const kids = Array.from(root.childNodes || []);
    for (const child of kids) {
      if (child.nodeType === 1) {
        unwrapMatchingDescendants(child, aliases);
        if (aliases.includes(String(child.tagName || '').toUpperCase())) {
          unwrapElement(child);
        }
      }
    }
  }

  function hasMeaningfulContent(node) {
    if (!node) return false;
    for (let cur = node.firstChild; cur; cur = cur.nextSibling) {
      if (cur.nodeType === 3) {
        if (cur.nodeValue && cur.nodeValue.replace(/\u200B/g, '').length > 0) return true;
      } else if (cur.nodeType === 1) {
        const tag = String(cur.tagName || '').toUpperCase();
        if (tag === 'BR' || (cur.classList && cur.classList.contains('wys-chip')) || hasMeaningfulContent(cur)) return true;
      }
    }
    return false;
  }

  function pruneEmptyInline(root) {
    if (!root) return;
    const kids = Array.from(root.childNodes || []);
    for (const child of kids) {
      if (child.nodeType === 1 && !(child.classList && child.classList.contains('wys-chip'))) {
        const tag = String(child.tagName || '').toUpperCase();
        if (tag === 'BR') continue;
        pruneEmptyInline(child);
        if (['STRONG', 'B', 'EM', 'I', 'SUP', 'SUB', 'CODE'].includes(tag) && !hasMeaningfulContent(child)) {
          if (child.parentNode) child.parentNode.removeChild(child);
        }
      }
    }
  }

  function containsBr(root) {
    if (!root) return false;
    for (let cur = root.firstChild; cur; cur = cur.nextSibling) {
      if (cur.nodeType === 1) {
        if (String(cur.tagName || '').toUpperCase() === 'BR') return true;
        if (!(cur.classList && cur.classList.contains('wys-chip')) && containsBr(cur)) return true;
      }
    }
    return false;
  }

  function splitFragmentByBr(frag) {
    const segments = [document.createDocumentFragment()];
    const brs = [];
    const appendNodes = (parent) => {
      const kids = Array.from(parent.childNodes || []);
      for (const child of kids) {
        if (child.nodeType === 1 && String(child.tagName || '').toUpperCase() === 'BR') {
          brs.push(child);
          segments.push(document.createDocumentFragment());
        } else if (child.nodeType === 1 && !(child.classList && child.classList.contains('wys-chip')) && containsBr(child)) {
          const sub = splitFragmentByBr(child);
          for (let k = 0; k < sub.segments.length; k++) {
            if (k > 0) {
              brs.push(sub.brs[k - 1]);
              segments.push(document.createDocumentFragment());
            }
            if (hasMeaningfulContent(sub.segments[k])) {
              const clone = child.cloneNode(false);
              clone.appendChild(sub.segments[k]);
              segments[segments.length - 1].appendChild(clone);
            } else {
              segments[segments.length - 1].appendChild(sub.segments[k]);
            }
          }
        } else {
          segments[segments.length - 1].appendChild(child);
        }
      }
    };
    appendNodes(frag);
    return { segments, brs };
  }

  function collectDocxMathChips(root, out = []) {
    if (!root) return out;
    for (let cur = root.firstChild; cur; cur = cur.nextSibling) {
      if (cur.nodeType === 1) {
        if (cur.classList && cur.classList.contains('wys-docx-math-chip')) out.push(cur);
        else collectDocxMathChips(cur, out);
      }
    }
    return out;
  }

  function getSafeRangeInSurface(surfaceEl) {
    const sel = window.getSelection ? window.getSelection() : null;
    if (sel && sel.rangeCount > 0) {
      const r = sel.getRangeAt(0);
      if (surfaceEl.contains(r.commonAncestorContainer)) {
        const range = r.cloneRange();
        const startChip = findAncestorChip(range.startContainer, surfaceEl);
        if (startChip) range.setStartAfter(startChip);
        const endChip = findAncestorChip(range.endContainer, surfaceEl);
        if (endChip) range.setEndAfter(endChip);
        return range;
      }
    }
    const fallback = document.createRange();
    fallback.selectNodeContents(surfaceEl);
    fallback.collapse(false);
    return fallback;
  }

  function selectNodeSpanSafe(first, last) {
    const sel = window.getSelection ? window.getSelection() : null;
    if (!sel || !first || !last) return;
    const r = document.createRange();
    r.setStartBefore(first);
    r.setEndAfter(last);
    sel.removeAllRanges();
    sel.addRange(r);
  }

  function selectNodeContentsSafe(node) {
    const sel = window.getSelection ? window.getSelection() : null;
    if (!sel || !node) return;
    const r = document.createRange();
    r.selectNodeContents(node);
    sel.removeAllRanges();
    sel.addRange(r);
  }

  function toggleInlineTag(surfaceEl, tagName, aliases, placeholder, { splitLines = false } = {}) {
    if (!surfaceEl) return;
    const range = getSafeRangeInSurface(surfaceEl);
    const existing = findOutermostAncestorTag(range.commonAncestorContainer, aliases, surfaceEl);
    if (existing) {
      if (range.collapsed) {
        unwrapMatchingDescendants(existing, aliases);
        const first = existing.firstChild;
        const last = existing.lastChild;
        unwrapElement(existing);
        selectNodeSpanSafe(first, last);
        surfaceEl.focus();
        return;
      }
      const beforeRange = document.createRange();
      beforeRange.setStart(existing, 0);
      beforeRange.setEnd(range.startContainer, range.startOffset);
      const afterRange = document.createRange();
      afterRange.setStart(range.endContainer, range.endOffset);
      afterRange.setEnd(existing, existing.childNodes.length);

      const beforeFrag = beforeRange.cloneContents();
      const midFrag = range.cloneContents();
      const afterFrag = afterRange.cloneContents();
      pruneEmptyInline(beforeFrag);
      pruneEmptyInline(afterFrag);
      unwrapMatchingDescendants(midFrag, aliases);
      pruneEmptyInline(midFrag);

      const hasBefore = hasMeaningfulContent(beforeFrag);
      const hasAfter = hasMeaningfulContent(afterFrag);
      if (!hasBefore && !hasAfter) {
        unwrapMatchingDescendants(existing, aliases);
        const first = existing.firstChild;
        const last = existing.lastChild;
        unwrapElement(existing);
        selectNodeSpanSafe(first, last);
        surfaceEl.focus();
        return;
      }

      const rep = document.createDocumentFragment();
      if (hasBefore) {
        const beforeEl = existing.cloneNode(false);
        beforeEl.appendChild(beforeFrag);
        rep.appendChild(beforeEl);
      }
      const midFirst = midFrag.firstChild;
      const midLast = midFrag.lastChild;
      let midNode = midFrag;
      if (midFirst) {
        let anc = range.commonAncestorContainer;
        while (anc && anc !== existing) {
          if (
            anc.nodeType === 1 &&
            !(anc.classList && anc.classList.contains('wys-chip')) &&
            !aliases.includes(String(anc.tagName || '').toUpperCase())
          ) {
            const wrapEl = anc.cloneNode(false);
            wrapEl.appendChild(midNode);
            midNode = wrapEl;
          }
          anc = anc.parentNode;
        }
      }
      rep.appendChild(midNode);
      if (hasAfter) {
        const afterEl = existing.cloneNode(false);
        afterEl.appendChild(afterFrag);
        rep.appendChild(afterEl);
      }
      if (existing.parentNode) {
        existing.parentNode.insertBefore(rep, existing);
        existing.parentNode.removeChild(existing);
      }
      selectNodeSpanSafe(midFirst, midLast);
      surfaceEl.focus();
      return;
    }

    if (range.collapsed) {
      const el = document.createElement(tagName);
      if (tagName === 'code') el.className = 'paper-code-inline';
      el.textContent = placeholder;
      range.insertNode(el);
      selectNodeContentsSafe(el);
      surfaceEl.focus();
      return;
    }

    const frag = range.extractContents();
    const meaningfulTop = Array.from(frag.childNodes).filter((n) => {
      if (n.nodeType === 3) return (n.nodeValue || '').replace(/\u200B/g, '').trim().length > 0;
      return n.nodeType === 1;
    });
    if (
      meaningfulTop.length === 1 &&
      meaningfulTop[0].nodeType === 1 &&
      aliases.includes(String(meaningfulTop[0].tagName || '').toUpperCase())
    ) {
      unwrapMatchingDescendants(frag, aliases);
      const first = frag.firstChild;
      const last = frag.lastChild;
      range.insertNode(frag);
      selectNodeSpanSafe(first, last);
      surfaceEl.focus();
      return;
    }

    unwrapMatchingDescendants(frag, aliases);

    if (splitLines && containsBr(frag)) {
      const { segments, brs } = splitFragmentByBr(frag);
      const outFrag = document.createDocumentFragment();
      for (let idx = 0; idx < segments.length; idx++) {
        if (idx > 0) outFrag.appendChild(brs[idx - 1]);
        if (hasMeaningfulContent(segments[idx])) {
          const el = document.createElement(tagName);
          if (tagName === 'code') el.className = 'paper-code-inline';
          el.appendChild(segments[idx]);
          outFrag.appendChild(el);
        } else {
          outFrag.appendChild(segments[idx]);
        }
      }
      const first = outFrag.firstChild;
      const last = outFrag.lastChild;
      range.insertNode(outFrag);
      selectNodeSpanSafe(first, last);
      surfaceEl.focus();
      return;
    }

    const el = document.createElement(tagName);
    if (tagName === 'code') el.className = 'paper-code-inline';
    el.appendChild(frag);
    range.insertNode(el);
    selectNodeContentsSafe(el);
    surfaceEl.focus();
  }

  function insertPlainTextAtCaret(surfaceEl, text) {
    const range = getSafeRangeInSurface(surfaceEl);
    range.deleteContents();
    const parts = String(text || '').replace(/\r\n/g, '\n').split('\n');
    const frag = document.createDocumentFragment();
    let lastNode = null;
    parts.forEach((part, idx) => {
      if (idx > 0) {
        const br = document.createElement('br');
        br.dataset.wysNl = '1';
        frag.appendChild(br);
        lastNode = br;
      }
      if (part) {
        const tn = document.createTextNode(part);
        frag.appendChild(tn);
        lastNode = tn;
      }
    });
    if (!lastNode) return;
    range.insertNode(frag);
    const sel = window.getSelection ? window.getSelection() : null;
    if (sel) {
      const r = document.createRange();
      r.setStartAfter(lastNode);
      r.collapse(true);
      sel.removeAllRanges();
      sel.addRange(r);
    }
  }

  function computeSurfaceClass(meta, role, bodyText) {
    const r = String(role || '').toLowerCase();
    if (r === 'h1' || (!r && meta.blockType === 'heading' && meta.level === 1)) return 'be-wysiwyg-surface paper-h paper-h1';
    if (r === 'h2' || (!r && meta.blockType === 'heading' && meta.level === 2)) return 'be-wysiwyg-surface paper-h paper-h2';
    if (r === 'h3' || (!r && meta.blockType === 'heading' && meta.level === 3)) return 'be-wysiwyg-surface paper-h paper-h3';
    if (r === 'h4' || (!r && meta.blockType === 'heading' && meta.level >= 4)) return 'be-wysiwyg-surface paper-h paper-h4';
    if (r === 'caption' || (!r && meta.blockType === 'caption')) return 'be-wysiwyg-surface paper-caption';
    const noIndent = /^(?:式中|其中|注[:：]|注意[:：])/.test(String(bodyText || '').trim());
    return `be-wysiwyg-surface paper-p${noIndent ? ' no-indent' : ''}`;
  }

  function sanitizeMathInput(raw, delim) {
    let s = String(raw || '').replace(/\r?\n/g, ' ').trim();
    let changed = true;
    while (changed && s) {
      changed = false;
      if (s.startsWith('\\(') && s.endsWith('\\)') && s.length >= 4 && !isEscapedAt(s, s.length - 2)) {
        s = s.slice(2, -2).trim();
        changed = true;
      } else if (s.startsWith('$$') && s.endsWith('$$') && s.length >= 4 && !isEscapedAt(s, s.length - 2)) {
        s = s.slice(2, -2).trim();
        changed = true;
      } else if (s.startsWith('$') && s.endsWith('$') && s.length >= 2 && !isEscapedAt(s, s.length - 1)) {
        s = s.slice(1, -1).trim();
        changed = true;
      }
    }
    if (!s) return '';
    let out = '';
    if (delim === '\\(') {
      for (let i = 0; i < s.length; i++) {
        if (s[i] === '\\' && s[i + 1] === ')' && !isEscapedAt(s, i)) {
          i++;
          continue;
        }
        out += s[i];
      }
    } else {
      for (let i = 0; i < s.length; i++) {
        if (s[i] === '$' && !isEscapedAt(s, i)) continue;
        out += s[i];
      }
    }
    return out.trim();
  }

  function createMathPopover(ctx, { onSync, onFocusAfterChip, onCopyDocxChip }) {
    const pop = document.createElement('div');
    pop.className = 'wys-math-pop hidden';
    pop.tabIndex = -1;
    pop.setAttribute('role', 'dialog');
    pop.setAttribute('aria-label', '行内公式微调');
    ['mousedown', 'click', 'dblclick'].forEach((ev) => pop.addEventListener(ev, (e) => e.stopPropagation()));

    let activeChip = null;
    let origTex = '';
    let isNewChip = false;

    const close = ({ revert = false, focusSurface = false } = {}) => {
      const chipRef = activeChip;
      const wasNew = isNewChip;
      const savedOrig = origTex;
      activeChip = null;
      origTex = '';
      isNewChip = false;
      if (chipRef) chipRef.classList.remove('is-active');
      pop.classList.add('hidden');
      pop.textContent = '';

      let needsSync = false;
      if (chipRef && chipRef.dataset && chipRef.dataset.wysKind === 'math') {
        if (revert) {
          if (wasNew) {
            if (chipRef.parentNode) {
              chipRef.parentNode.removeChild(chipRef);
              needsSync = true;
            }
          } else {
            chipRef.dataset.wysTex = savedOrig;
            chipRef.innerHTML = ctx.renderInlineMathHtml(savedOrig);
            needsSync = true;
          }
        } else if (!String(chipRef.dataset.wysTex || '').trim()) {
          if (chipRef.parentNode) {
            chipRef.parentNode.removeChild(chipRef);
            needsSync = true;
          }
        }
      }
      if (needsSync) onSync();
      if (focusSurface && onFocusAfterChip) {
        onFocusAfterChip(chipRef && chipRef.isConnected ? chipRef : null);
      }
    };

    pop.addEventListener('keydown', (e) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape' && !pop.classList.contains('hidden')) {
        e.preventDefault();
        e.stopPropagation();
        const isMath = Boolean(activeChip && activeChip.dataset && activeChip.dataset.wysKind === 'math');
        close({ revert: isMath, focusSurface: true });
      }
    });

    const closeIfDetached = () => {
      if (activeChip && !activeChip.isConnected) {
        close({ revert: false, focusSurface: false });
      }
    };

    const openForMathChip = (chip, { isNew = false } = {}) => {
      if (activeChip && activeChip !== chip) close({ revert: false, focusSurface: false });
      activeChip = chip;
      origTex = String(chip.dataset.wysTex || '');
      isNewChip = Boolean(isNew);
      chip.classList.add('is-active');
      pop.textContent = '';

      const head = document.createElement('div');
      head.className = 'wys-mp-head';
      const title = document.createElement('span');
      title.className = 'wys-mp-title';
      title.textContent = '∑ 行内公式编辑（实时排版，不展开整段源码）';
      const btnClose = document.createElement('button');
      btnClose.type = 'button';
      btnClose.className = 'wys-mp-close';
      btnClose.textContent = '✕';
      btnClose.title = '取消并恢复原公式 (Esc)';
      btnClose.onclick = () => close({ revert: true, focusSurface: true });
      head.appendChild(title);
      head.appendChild(btnClose);
      pop.appendChild(head);

      const row = document.createElement('div');
      row.className = 'wys-mp-row';
      const inp = document.createElement('input');
      inp.type = 'text';
      inp.className = 'wys-mp-input';
      inp.spellcheck = false;
      inp.placeholder = '输入 LaTeX 表达式，如 \\alpha + \\beta';
      inp.value = origTex;
      const preview = document.createElement('div');
      preview.className = 'wys-mp-preview';
      preview.innerHTML = ctx.renderInlineMathHtml(origTex);
      row.appendChild(inp);
      row.appendChild(preview);
      pop.appendChild(row);

      const foot = document.createElement('div');
      foot.className = 'wys-mp-foot';
      const hint = document.createElement('span');
      hint.className = 'wys-mp-hint';
      hint.textContent = 'Enter 应用 · Esc 取消';
      const acts = document.createElement('div');
      acts.className = 'wys-mp-acts';
      const btnDel = document.createElement('button');
      btnDel.type = 'button';
      btnDel.className = 'be-btn be-danger';
      btnDel.textContent = '删除公式';
      btnDel.onclick = () => {
        if (chip.parentNode) chip.parentNode.removeChild(chip);
        close({ revert: false, focusSurface: false });
        onSync();
      };
      const btnOk = document.createElement('button');
      btnOk.type = 'button';
      btnOk.className = 'be-btn be-primary';
      btnOk.textContent = '更新公式';
      const delim = (chip.dataset && chip.dataset.wysDelim) || '$';
      const commitChip = () => {
        const nextTex = sanitizeMathInput(inp.value, delim);
        if (!nextTex) {
          if (chip.parentNode) chip.parentNode.removeChild(chip);
          close({ revert: false, focusSurface: true });
          onSync();
          return;
        }
        chip.dataset.wysTex = nextTex;
        chip.innerHTML = ctx.renderInlineMathHtml(nextTex);
        onSync();
        close({ revert: false, focusSurface: true });
      };
      btnOk.onclick = commitChip;
      acts.appendChild(btnDel);
      acts.appendChild(btnOk);
      foot.appendChild(hint);
      foot.appendChild(acts);
      pop.appendChild(foot);

      inp.addEventListener('input', () => {
        const nextTex = sanitizeMathInput(inp.value, delim);
        preview.innerHTML = nextTex ? ctx.renderInlineMathHtml(nextTex) : '<span class="wys-mp-empty">（空公式将移除）</span>';
        if (nextTex) {
          chip.dataset.wysTex = nextTex;
          chip.innerHTML = ctx.renderInlineMathHtml(nextTex);
          onSync();
        } else {
          chip.dataset.wysTex = '';
          chip.innerHTML = '<span class="wys-mp-empty">∅</span>';
          onSync();
        }
      });
      inp.addEventListener('keydown', (e) => {
        if (e.isComposing || e.keyCode === 229) return;
        if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); commitChip(); }
        else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close({ revert: true, focusSurface: true }); }
      });

      pop.classList.remove('hidden');
      requestAnimationFrame(() => { inp.focus(); if (isNew) inp.select(); });
    };

    const openForDocxChip = (chip) => {
      if (activeChip && activeChip !== chip) close({ revert: false, focusSurface: false });
      activeChip = chip;
      chip.classList.add('is-active');
      const token = String(chip.dataset.wysToken || '');
      const info = lookupDocxMathInfo(token, ctx);
      pop.textContent = '';

      const head = document.createElement('div');
      head.className = 'wys-mp-head';
      const title = document.createElement('span');
      title.className = 'wys-mp-title';
      title.textContent = `Word 原生公式 ${token}（自动保护编号）`;
      const btnClose = document.createElement('button');
      btnClose.type = 'button';
      btnClose.className = 'wys-mp-close';
      btnClose.textContent = '✕';
      btnClose.onclick = () => close({ revert: false, focusSurface: true });
      head.appendChild(title);
      head.appendChild(btnClose);
      pop.appendChild(head);

      const body = document.createElement('div');
      body.className = 'wys-mp-docx-body';
      const pv = document.createElement('div');
      pv.className = 'wys-mp-preview';
      if (info.mathml) pv.innerHTML = info.mathml;
      else pv.textContent = token;
      body.appendChild(pv);
      if (info.latex) {
        const code = document.createElement('code');
        code.className = 'wys-mp-latex';
        code.textContent = `$${info.latex}$`;
        body.appendChild(code);
      }
      pop.appendChild(body);

      const foot = document.createElement('div');
      foot.className = 'wys-mp-foot';
      const hint = document.createElement('span');
      hint.className = 'wys-mp-hint';
      hint.textContent = 'Word 原生 OMML 公式受保护；复制后可跨段无损粘贴';
      const acts = document.createElement('div');
      acts.className = 'wys-mp-acts';
      if ((info.latex || info.ommlXml) && onCopyDocxChip) {
        const btnCopy = document.createElement('button');
        btnCopy.type = 'button';
        btnCopy.className = 'be-btn be-primary';
        btnCopy.textContent = '📋 复制公式';
        btnCopy.onclick = () => {
          onCopyDocxChip(info);
          close({ revert: false, focusSurface: true });
        };
        acts.appendChild(btnCopy);
      }
      foot.appendChild(hint);
      foot.appendChild(acts);
      pop.appendChild(foot);
      pop.classList.remove('hidden');
    };

    return {
      el: pop,
      openForMathChip,
      openForDocxChip,
      close,
      closeIfDetached,
      isOpen: () => !pop.classList.contains('hidden'),
    };
  }

  function createWysiwygController(opts) {
    const {
      block, isDocx = false, isTex = false, initialRole = '',
      renderInlineMathHtml, sanitizeDocxMathHtml,
      inlineMaths = null, extraOmmls = null, extraMathmls = null, bodyIndex = -1, docPath = '',
      onSyncToTextarea, onCommit, onCancel, onCopyDocxChip, onCopyDocxSelection, onDocxPaste,
    } = opts;

    let meta = analyzeBlockForWysiwyg(block, { isDocx, isTex });
    if (!meta) return null;

    const ctx = { renderInlineMathHtml, sanitizeDocxMathHtml, inlineMaths, extraOmmls, extraMathmls, bodyIndex };
    let curRole = initialRole || (block.role || '');

    const isEffectiveHeading = () => {
      const r = String(curRole || '').toLowerCase();
      return r ? /^h[1-4]$/.test(r) : meta.blockType === 'heading';
    };

    const wrap = document.createElement('div');
    wrap.className = 'be-wysiwyg-wrap';

    const surface = document.createElement('div');
    surface.className = computeSurfaceClass(meta, curRole, meta.body);
    surface.contentEditable = 'true';
    surface.spellcheck = false;
    surface.setAttribute('role', 'textbox');
    surface.setAttribute('aria-multiline', isEffectiveHeading() ? 'false' : 'true');
    surface.setAttribute('aria-label', '所见即所得正文编辑区');

    let mathPop = null;

    const syncNow = () => {
      if (mathPop) mathPop.closeIfDetached();
      const nextRaw = serializeSurfaceToRaw(surface, meta, { isHeading: isEffectiveHeading() });
      const effRole = String(curRole || '').toLowerCase();
      const isEffParagraph = effRole === 'paragraph' || (!effRole && meta.blockType === 'paragraph');
      if (isEffParagraph) {
        const bodyForIndent = meta.prefix ? nextRaw.slice(meta.prefix.length) : nextRaw;
        surface.classList.toggle('no-indent', /^(?:式中|其中|注[:：]|注意[:：])/.test(bodyForIndent.trim()));
      }
      if (onSyncToTextarea) onSyncToTextarea(nextRaw);
    };

    const focusAfterChip = (chip) => {
      if (!chip || !surface.contains(chip)) { surface.focus(); return; }
      const sel = window.getSelection ? window.getSelection() : null;
      if (sel) {
        const r = document.createRange();
        r.setStartAfter(chip);
        r.collapse(true);
        sel.removeAllRanges();
        sel.addRange(r);
      }
      surface.focus();
    };

    mathPop = createMathPopover(ctx, {
      onSync: syncNow,
      onFocusAfterChip: focusAfterChip,
      onCopyDocxChip,
    });

    const populateSurface = (m) => {
      surface.textContent = '';
      if (m.kind === 'docx') appendDocxNodes(surface, m.body, ctx);
      else if (m.kind === 'tex') appendTexNodes(surface, m.body, ctx);
      else appendMarkdownNodes(surface, m.body, ctx);
      surface.className = computeSurfaceClass(m, curRole, m.body);
      surface.setAttribute('aria-multiline', isEffectiveHeading() ? 'false' : 'true');
    };

    populateSurface(meta);

    surface.addEventListener('input', syncNow);
    surface.addEventListener('click', (e) => {
      const chip = e.target && e.target.closest ? e.target.closest('.wys-chip') : null;
      if (!chip || !surface.contains(chip)) {
        if (mathPop.isOpen()) mathPop.close({ revert: false, focusSurface: false });
        return;
      }
      if (chip.dataset.wysKind === 'math') {
        e.preventDefault(); e.stopPropagation();
        mathPop.openForMathChip(chip, { isNew: false });
      } else if (chip.dataset.wysKind === 'docx-math') {
        e.preventDefault(); e.stopPropagation();
        mathPop.openForDocxChip(chip);
      } else if (mathPop.isOpen()) {
        mathPop.close({ revert: false, focusSurface: false });
      }
    });

    surface.addEventListener('keydown', (e) => {
      if (e.isComposing || e.keyCode === 229) return;
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey) {
        const k = e.key.toLowerCase();
        if (k === 'b') { e.preventDefault(); e.stopPropagation(); applyFormat('bold'); return; }
        if (k === 'i') { e.preventDefault(); e.stopPropagation(); applyFormat('italic'); return; }
        if (k === 's') { e.preventDefault(); e.stopPropagation(); mathPop.close(); syncNow(); onCommit(true); return; }
      }
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key === 'Enter') {
        e.preventDefault(); e.stopPropagation(); mathPop.close(); syncNow(); onCommit(false); return;
      }
      if (e.key === 'Escape') {
        e.preventDefault(); e.stopPropagation();
        if (mathPop.isOpen()) mathPop.close({ revert: true, focusSurface: true });
        else onCancel();
        return;
      }
      if (e.key === 'Enter') {
        e.preventDefault(); e.stopPropagation();
        if (isEffectiveHeading()) return;
        insertPlainTextAtCaret(surface, '\n');
        syncNow();
      }
    });

    const handleCopyOrCut = (e, isCut) => {
      const sel = window.getSelection ? window.getSelection() : null;
      if (!sel || sel.rangeCount === 0) return;
      const rawRange = sel.getRangeAt(0);
      if (rawRange.collapsed || !surface.contains(rawRange.commonAncestorContainer)) return;
      const range = rawRange.cloneRange();
      const startChip = findAncestorChip(range.startContainer, surface);
      if (startChip) range.setStartBefore(startChip);
      const endChip = findAncestorChip(range.endContainer, surface);
      if (endChip) range.setEndAfter(endChip);
      const frag = range.cloneContents();
      const plainText = serializeChildNodes(frag.childNodes, meta.kind, false);
      const cd = e && e.clipboardData;
      if (cd || isCut) e.preventDefault();
      if (cd) {
        cd.setData('text/plain', plainText);
        if (isDocx) {
          const chips = collectDocxMathChips(frag);
          const items = [];
          for (const ch of chips) {
            const tok = String((ch.dataset && ch.dataset.wysToken) || '');
            if (!tok) continue;
            const info = lookupDocxMathInfo(tok, ctx);
            items.push({
              bodyIndex: info.bodyIndex,
              placeholder: info.placeholder || tok,
              latex: info.latex || '',
              latexToken: tok,
              mathml: info.mathml || '',
              ommlXml: info.ommlXml || '',
            });
          }
          const safeDocPath = String(docPath || '');
          if (items.length > 0) {
            try { cd.setData('application/x-paperpane-docx-math', JSON.stringify({ plainText, docPath: safeDocPath, items })); } catch {}
          }
          if (onCopyDocxSelection) onCopyDocxSelection({ plainText, docPath: safeDocPath, items });
        }
      }
      if (isCut) {
        range.deleteContents();
        const collapsed = range.cloneRange();
        collapsed.collapse(true);
        sel.removeAllRanges();
        sel.addRange(collapsed);
        syncNow();
      }
    };

    surface.addEventListener('copy', (e) => handleCopyOrCut(e, false));
    surface.addEventListener('cut', (e) => handleCopyOrCut(e, true));

    surface.addEventListener('paste', (e) => {
      if (isDocx && onDocxPaste) {
        const handled = onDocxPaste(e, (textWithTokens) => {
          const range = getSafeRangeInSurface(surface);
          range.deleteContents();
          const frag = document.createDocumentFragment();
          appendDocxPasteTokens(frag, textWithTokens, ctx, { collapseNewlines: isEffectiveHeading() });
          const last = frag.lastChild;
          range.insertNode(frag);
          if (last) {
            const sel = window.getSelection ? window.getSelection() : null;
            if (sel) {
              const r = document.createRange();
              r.setStartAfter(last);
              r.collapse(true);
              sel.removeAllRanges();
              sel.addRange(r);
            }
          }
          syncNow();
        });
        if (handled) return;
      }
      const cd = e && e.clipboardData;
      if (!cd) return;
      e.preventDefault();
      let plain = String(cd.getData('text/plain') || '').replace(/\r\n/g, '\n');
      if (isEffectiveHeading()) plain = plain.replace(/\n+/g, ' ');
      insertPlainTextAtCaret(surface, plain);
      syncNow();
    });

    surface.addEventListener('drop', (e) => {
      e.preventDefault();
      const dt = e && e.dataTransfer;
      if (!dt) return;
      let plain = String(dt.getData('text/plain') || '').replace(/\r\n/g, '\n');
      if (!plain) return;
      if (isEffectiveHeading()) plain = plain.replace(/\n+/g, ' ');
      if (typeof e.clientX === 'number' && typeof e.clientY === 'number') {
        try {
          let r = null;
          if (typeof document.caretRangeFromPoint === 'function') {
            r = document.caretRangeFromPoint(e.clientX, e.clientY);
          } else if (typeof document.caretPositionFromPoint === 'function') {
            const cp = document.caretPositionFromPoint(e.clientX, e.clientY);
            if (cp && cp.offsetNode) {
              r = document.createRange();
              r.setStart(cp.offsetNode, cp.offset);
              r.collapse(true);
            }
          }
          if (r && surface.contains(r.startContainer)) {
            const chip = findAncestorChip(r.startContainer, surface);
            if (chip) r.setStartAfter(chip);
            r.collapse(true);
            const sel = window.getSelection ? window.getSelection() : null;
            if (sel) {
              sel.removeAllRanges();
              sel.addRange(r);
            }
          }
        } catch {}
      }
      insertPlainTextAtCaret(surface, plain);
      syncNow();
    });

    const applyFormat = (kind) => {
      const splitLines = meta.kind === 'md';
      if (kind === 'bold') {
        toggleInlineTag(surface, isDocx ? 'b' : 'strong', ['B', 'STRONG'], '加粗文字', { splitLines });
        syncNow();
      } else if (kind === 'italic') {
        toggleInlineTag(surface, isDocx ? 'i' : 'em', ['I', 'EM'], '斜体文字', { splitLines });
        syncNow();
      } else if (kind === 'sup' && isDocx) {
        toggleInlineTag(surface, 'sup', ['SUP'], '2');
        syncNow();
      } else if (kind === 'sub' && isDocx) {
        toggleInlineTag(surface, 'sub', ['SUB'], '1');
        syncNow();
      } else if (kind === 'code' && !isDocx) {
        toggleInlineTag(surface, 'code', ['CODE'], 'code', { splitLines });
        syncNow();
      } else if (kind === 'math' && !isDocx) {
        const range = getSafeRangeInSurface(surface);
        const selTex = sanitizeMathInput(range.toString(), '$');
        const initTex = selTex || 'x';
        range.deleteContents();
        const chip = makeMathChip(initTex, '$', ctx);
        range.insertNode(chip);
        syncNow();
        mathPop.openForMathChip(chip, { isNew: !selTex });
      }
    };

    const syncFromRaw = (nextRaw, nextRole) => {
      const nextMeta = analyzeBlockForWysiwyg({ ...block, raw: nextRaw }, { isDocx, isTex });
      if (!nextMeta) return false;
      mathPop.close({ revert: false, focusSurface: false });
      meta = nextMeta;
      if (nextRole !== undefined) curRole = nextRole;
      populateSurface(meta);
      return true;
    };

    const updateRoleClass = (nextRole) => {
      curRole = nextRole || '';
      const curRaw = serializeSurfaceToRaw(surface, meta, { isHeading: isEffectiveHeading() });
      const bodyTxt = meta.prefix ? curRaw.slice(meta.prefix.length) : curRaw;
      surface.className = computeSurfaceClass(meta, curRole, bodyTxt);
      surface.setAttribute('aria-multiline', isEffectiveHeading() ? 'false' : 'true');
    };

    const focus = (clickPt) => {
      surface.focus();
      const sel = window.getSelection ? window.getSelection() : null;
      if (!sel) return;
      if (clickPt && typeof clickPt.x === 'number' && typeof clickPt.y === 'number') {
        try {
          let r = null;
          if (typeof document.caretRangeFromPoint === 'function') {
            r = document.caretRangeFromPoint(clickPt.x, clickPt.y);
          } else if (typeof document.caretPositionFromPoint === 'function') {
            const cp = document.caretPositionFromPoint(clickPt.x, clickPt.y);
            if (cp && cp.offsetNode) {
              r = document.createRange();
              r.setStart(cp.offsetNode, cp.offset);
              r.collapse(true);
            }
          }
          if (r && surface.contains(r.startContainer)) {
            const chip = findAncestorChip(r.startContainer, surface);
            if (chip) r.setStartAfter(chip);
            r.collapse(true);
            sel.removeAllRanges();
            sel.addRange(r);
            return;
          }
        } catch {}
      }
      const endR = document.createRange();
      endR.selectNodeContents(surface);
      endR.collapse(false);
      sel.removeAllRanges();
      sel.addRange(endR);
    };

    wrap.appendChild(surface);
    wrap.appendChild(mathPop.el);

    return {
      el: wrap,
      surfaceEl: surface,
      popEl: mathPop.el,
      applyFormat,
      syncFromRaw,
      updateRoleClass,
      focus,
      closePop: () => mathPop.close({ revert: false, focusSurface: false }),
      getSerialized: () => serializeSurfaceToRaw(surface, meta, { isHeading: isEffectiveHeading() }),
      getSourceText: () => serializeSurfaceToRaw(surface, meta, { keepEmptyAffixes: true, isHeading: isEffectiveHeading() }),
    };
  }

  window.PaperPaneWysiwyg = {
    analyzeBlockForWysiwyg,
    createWysiwygController,
    serializeSurfaceToRaw,
  };
})();
