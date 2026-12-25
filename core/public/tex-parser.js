(function () {
  const MATH_ENVS = new Set([
    'equation', 'equation*', 'align', 'align*', 'gather', 'gather*',
    'multline', 'multline*', 'eqnarray', 'eqnarray*', 'flalign', 'flalign*',
  ]);
  const BLOCK_ENV_TYPE = {
    figure: 'image', 'figure*': 'image',
    table: 'table', 'table*': 'table', tabular: 'table', 'tabular*': 'table', longtable: 'table',
    itemize: 'list', enumerate: 'list', description: 'list',
    abstract: 'blockquote', quote: 'blockquote', quotation: 'blockquote',
    verbatim: 'code', lstlisting: 'code', minted: 'code',
  };
  const META_CMD_RE = /^(?:\\(?:begin|end)\{document\}|\\(?:documentclass|usepackage|RequirePackage|title|author|date|thanks|institute|affiliation|maketitle|tableofcontents|listoffigures|listoftables|bibliography|bibliographystyle|addbibresource|printbibliography|newcommand|renewcommand|DeclareMathOperator|newtheorem|geometry|hypersetup|graphicspath|setlength|pagestyle|thispagestyle|input|include|appendix|clearpage|newpage|vspace|hspace|noindent)\b)/;
  const HEADING_RE = /^\\(chapter|section|subsection|subsubsection|paragraph)\*?(?:\s*\[[^\]]*\])?\s*\{/;

  function isTexFile(filePath) {
    return /\.tex$/i.test(String(filePath || '').trim());
  }

  function stripTexComment(line) {
    let out = '';
    for (let i = 0; i < line.length; i++) {
      if (line[i] === '\\' && i + 1 < line.length) {
        out += line[i] + line[i + 1];
        i++;
        continue;
      }
      if (line[i] === '%') break;
      out += line[i];
    }
    return out;
  }

  function extractBraceArg(str, bracePos) {
    if (!str || str[bracePos] !== '{') return null;
    let depth = 0;
    for (let i = bracePos; i < str.length; i++) {
      if (str[i] === '\\') { i++; continue; }
      if (str[i] === '{') depth++;
      else if (str[i] === '}') {
        depth--;
        if (depth === 0) return { content: str.slice(bracePos + 1, i), end: i + 1 };
      }
    }
    return { content: str.slice(bracePos + 1), end: str.length };
  }

  function extractCommandArg(str, cmdName) {
    const re = new RegExp(`\\\\${cmdName}\\*?(?:\\s*\\[[^\\]]*\\])?\\s*\\{`);
    const m = re.exec(str);
    if (!m) return '';
    const arg = extractBraceArg(str, m.index + m[0].length - 1);
    return arg ? arg.content.trim() : '';
  }

  function isTexBoundary(lines, i) {
    const raw = lines[i] || '';
    const t = raw.trim();
    if (!t) return true;
    if (t.startsWith('%')) return true;
    if (HEADING_RE.test(t) || META_CMD_RE.test(t)) return true;
    if (t.startsWith('$$') || t.startsWith('\\[')) return true;
    if (/^\\includegraphics(?:\s*\[[^\]]*\])?\s*\{/.test(t)) return true;
    const bm = t.match(/^\\begin\{([a-zA-Z*]+)\}/);
    if (bm && (MATH_ENVS.has(bm[1]) || BLOCK_ENV_TYPE[bm[1]])) return true;
    return false;
  }

  function parseTexBlocks(text) {
    const rawLines = String(text || '').split(/\r?\n/);
    const blocks = [];
    let i = 0;
    while (i < rawLines.length) {
      const line = rawLines[i];
      const t = line.trim();
      if (!t) { i++; continue; }
      const start = i;

      if (t.startsWith('%')) {
        i++;
        while (i < rawLines.length && rawLines[i].trim().startsWith('%')) i++;
        blocks.push({ startLine: start, endLine: i - 1, type: 'texmeta', raw: rawLines.slice(start, i).join('\n') });
        continue;
      }

      const bm = t.match(/^\\begin\{([a-zA-Z*]+)\}/);
      if (bm && (MATH_ENVS.has(bm[1]) || BLOCK_ENV_TYPE[bm[1]])) {
        const envName = bm[1];
        const endToken = `\\end{${envName}}`;
        if (!t.includes(endToken)) {
          i++;
          while (i < rawLines.length && !rawLines[i].includes(endToken)) i++;
        }
        if (i < rawLines.length) i++;
        const type = MATH_ENVS.has(envName) ? 'math' : BLOCK_ENV_TYPE[envName];
        blocks.push({ startLine: start, endLine: i - 1, type, raw: rawLines.slice(start, i).join('\n'), texEnv: envName });
        continue;
      }

      if (t.startsWith('\\[')) {
        if (!t.includes('\\]')) {
          i++;
          while (i < rawLines.length && !rawLines[i].includes('\\]')) i++;
        }
        if (i < rawLines.length) i++;
        blocks.push({ startLine: start, endLine: i - 1, type: 'math', raw: rawLines.slice(start, i).join('\n') });
        continue;
      }

      if (t.startsWith('$$')) {
        if (t.length >= 4 && t.endsWith('$$')) i++;
        else {
          i++;
          while (i < rawLines.length && !rawLines[i].trim().endsWith('$$')) i++;
          if (i < rawLines.length) i++;
        }
        blocks.push({ startLine: start, endLine: i - 1, type: 'math', raw: rawLines.slice(start, i).join('\n') });
        continue;
      }

      if (HEADING_RE.test(t)) {
        i++;
        blocks.push({ startLine: start, endLine: start, type: 'heading', raw: line });
        continue;
      }

      if (/^\\includegraphics(?:\s*\[[^\]]*\])?\s*\{/.test(t)) {
        i++;
        blocks.push({ startLine: start, endLine: start, type: 'image', raw: line });
        continue;
      }

      if (META_CMD_RE.test(t)) {
        i++;
        while (i < rawLines.length && rawLines[i].trim() && (META_CMD_RE.test(rawLines[i].trim()) || rawLines[i].trim().startsWith('%'))) {
          i++;
        }
        blocks.push({ startLine: start, endLine: i - 1, type: 'texmeta', raw: rawLines.slice(start, i).join('\n') });
        continue;
      }

      i++;
      while (i < rawLines.length && !isTexBoundary(rawLines, i)) i++;
      blocks.push({ startLine: start, endLine: i - 1, type: 'paragraph', raw: rawLines.slice(start, i).join('\n') });
    }
    return { blocks, lines: rawLines, eol: String(text || '').includes('\r\n') ? '\r\n' : '\n' };
  }

  function parseTexImageMeta(raw) {
    const clean = String(raw || '').split(/\r?\n/).map(stripTexComment).join('\n');
    const src = extractCommandArg(clean, 'includegraphics');
    const alt = extractCommandArg(clean, 'caption');
    return { alt, src };
  }

  function extractTexHeader(blocks) {
    for (const b of blocks || []) {
      if (b.type === 'texmeta') {
        const title = extractCommandArg(b.raw, 'title');
        if (title) return title.replace(/\\[a-zA-Z]+\s*/g, '').replace(/[{}]/g, '').trim();
      }
      if (b.type === 'heading') {
        const arg = extractCommandArg(b.raw, 'chapter') || extractCommandArg(b.raw, 'section');
        if (arg) return arg.replace(/\\[a-zA-Z]+\s*/g, '').replace(/[{}]/g, '').trim();
      }
    }
    return '';
  }

  function isSafeHref(rawHref) {
    if (!rawHref || rawHref.includes('\u0000')) return false;
    const href = String(rawHref).trim();
    const probe = href.replace(/[\u0000-\u0020]+/g, '');
    if (/^[^:/?#]*[\u0000-\u001f]/.test(href)) return false;
    if (/^[^/?#]*:/.test(probe)) return /^(?:https?:|mailto:)/i.test(probe);
    return /^(?:https?:|mailto:|#|\/|\.\.?\/)/i.test(probe) || !/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(probe);
  }

  function replaceSimpleCmd(html, cmdName, wrapFn) {
    let cur = html;
    const re = new RegExp(`\\\\${cmdName}\\s*\\{`, 'g');
    let guard = 0;
    while (guard++ < 60) {
      re.lastIndex = 0;
      const m = re.exec(cur);
      if (!m) break;
      const arg = extractBraceArg(cur, m.index + m[0].length - 1);
      if (!arg) break;
      cur = cur.slice(0, m.index) + wrapFn(arg.content) + cur.slice(arg.end);
    }
    return cur;
  }

  function renderTexInline(text, { escHtml, renderKatex, caretPos = -1, caretHtml = '' }) {
    const src = String(text || '').split(/\r?\n/).map(stripTexComment).join('\n');
    const hasCaret = caretPos >= 0 && caretPos <= src.length;
    let sentPrefix = '\u0000TX';
    while (src.includes(sentPrefix)) sentPrefix += '_';
    const tokens = [];
    const stash = (html) => {
      const id = tokens.length;
      tokens.push(html);
      return `${sentPrefix}${id}\u0000`;
    };

    let out = '';
    let caretEmitted = false;
    for (let i = 0; i < src.length; i++) {
      if (hasCaret && !caretEmitted && i === caretPos) { out += stash(caretHtml); caretEmitted = true; }
      if (src[i] === '\\' && src[i + 1] === '$') {
        let bs = 0;
        for (let k = i; k >= 0 && src[k] === '\\'; k--) bs++;
        if (bs % 2 === 1) {
          out += stash('$');
          if (hasCaret && caretPos === i + 1) { out += stash(caretHtml); caretEmitted = true; }
          i++;
          continue;
        }
      }
      if (src[i] === '\\' && src[i + 1] === '(') {
        const end = src.indexOf('\\)', i + 2);
        if (end > i + 2) {
          const active = hasCaret && caretPos > i && caretPos <= end + 2;
          if (active) caretEmitted = true;
          out += stash(`<span class="paper-math-inline${active ? ' caret-active' : ''}">${renderKatex(src.slice(i + 2, end), false)}</span>`);
          i = end + 1;
          continue;
        }
      }
      if (src[i] === '$' && src[i + 1] !== '$') {
        let j = i + 1;
        let found = -1;
        while (j < src.length && src[j] !== '\n') {
          if (src[j] === '\\' && j + 1 < src.length && src[j + 1] !== '\n') { j += 2; continue; }
          if (src[j] === '$') { found = j; break; }
          j++;
        }
        if (found > i + 1) {
          const active = hasCaret && caretPos > i && caretPos <= found + 1;
          if (active) caretEmitted = true;
          out += stash(`<span class="paper-math-inline${active ? ' caret-active' : ''}">${renderKatex(src.slice(i + 1, found), false)}</span>`);
          i = found;
          continue;
        }
      }
      out += src[i];
    }
    if (hasCaret && !caretEmitted) out += stash(caretHtml);

    let html = escHtml(out);
    html = html.replace(/\\label\s*\{[^}]*\}/g, '');
    // Replace \href{url}{label} and \url{url} and stash <a> tags so later regexes cannot mutate href
    html = html.replace(/\\href\s*\{([^}]+)\}\s*\{([^}]+)\}/g, (_, u, lbl) => (
      isSafeHref(u)
        ? `${stash(`<a class="paper-link" href="${u.trim()}" target="_blank" rel="noopener noreferrer">`)}${lbl}${stash('</a>')}`
        : lbl
    ));
    html = replaceSimpleCmd(html, 'url', (u) => (
      isSafeHref(u)
        ? stash(`<a class="paper-link" href="${u.trim()}" target="_blank" rel="noopener noreferrer">${u.trim()}</a>`)
        : u
    ));
    html = replaceSimpleCmd(html, 'textbf', (c) => `<strong>${c}</strong>`);
    html = replaceSimpleCmd(html, 'textit', (c) => `<em>${c}</em>`);
    html = replaceSimpleCmd(html, 'emph', (c) => `<em>${c}</em>`);
    html = replaceSimpleCmd(html, 'texttt', (c) => `<code class="paper-code-inline">${c}</code>`);
    html = replaceSimpleCmd(html, 'underline', (c) => `<u>${c}</u>`);
    html = html.replace(/\\cite[pt]?\*?(?:\[[^\]]*\])*\s*\{([^}]+)\}/g, '<sup class="paper-cite">[$1]</sup>');
    html = html.replace(/\\eqref\s*\{([^}]+)\}/g, '<span class="tex-ref">($1)</span>');
    html = html.replace(/\\(?:ref|autoref|cref|Cref)\s*\{([^}]+)\}/g, '<span class="tex-ref">[$1]</span>');
    html = html.replace(/\\(?:noindent|centering|quad|qquad)\b\s*/g, ' ');
    html = html.replace(/\\\\(?:\[[^\]]*\])?/g, '<br/>');
    html = html.replace(/\\([%&_#{}])/g, '$1');
    html = html.replace(/~/g, '&nbsp;');
    const restoreRe = new RegExp(`${sentPrefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\d+)\u0000`, 'g');
    return html.replace(restoreRe, (_, k) => tokens[Number(k)]);
  }

  function splitTexRowCells(row) {
    const cells = [];
    let cur = '';
    let inMath = false;
    let depth = 0;
    for (let i = 0; i < row.length; i++) {
      const ch = row[i];
      if (ch === '\\' && i + 1 < row.length) { cur += ch + row[i + 1]; i++; continue; }
      if (ch === '$') inMath = !inMath;
      if (ch === '{') depth++;
      else if (ch === '}' && depth > 0) depth--;
      if (ch === '&' && !inMath && depth === 0) { cells.push(cur.trim()); cur = ''; continue; }
      cur += ch;
    }
    cells.push(cur.trim());
    return cells;
  }

  function renderTexTableHtml(raw, helpers) {
    const clean = String(raw || '').split(/\r?\n/).map(stripTexComment).join('\n');
    const caption = extractCommandArg(clean, 'caption');
    const capHtml = caption
      ? `<div class="paper-caption">${renderTexInline(caption, helpers)}</div>`
      : '';
    const tabStart = clean.match(/\\begin\{tabular\*?\}(?:\{[^}]*\})?\s*\{([^}]*)\}/);
    const tabEnd = clean.lastIndexOf('\\end{tabular');
    if (!tabStart || tabEnd < 0) {
      return `${capHtml}<pre class="paper-pre"><code>${helpers.escHtml(raw)}</code></pre>`;
    }
    const specStr = tabStart[1] || '';
    const aligns = [];
    for (const ch of specStr) {
      if (ch === 'l') aligns.push('left');
      else if (ch === 'c') aligns.push('center');
      else if (ch === 'r') aligns.push('right');
      else if (ch === 'p' || ch === 'm' || ch === 'b') aligns.push('left');
    }
    const body = clean.slice(tabStart.index + tabStart[0].length, tabEnd);
    const rawRows = body
      .replace(/\\(?:toprule|midrule|bottomrule|hline)\b/g, '')
      .replace(/\\cline\s*\{[^}]*\}/g, '')
      .replace(/\\cmidrule(?:\([^)]*\))?\s*\{[^}]*\}/g, '')
      .split(/\\\\(?:\[[^\]]*\])?/);
    const rows = rawRows.map((r) => r.trim()).filter((r) => r && r.includes('&'));
    if (!rows.length) {
      return `${capHtml}<pre class="paper-pre"><code>${helpers.escHtml(raw)}</code></pre>`;
    }
    const headers = splitTexRowCells(rows[0]);
    const ths = headers.map((h, i) => `<th style="text-align:${aligns[i] || 'center'}">${renderTexInline(h, helpers)}</th>`).join('');
    const trs = rows.slice(1).map((r) => {
      const cols = splitTexRowCells(r);
      const tds = headers.map((_, i) => `<td style="text-align:${aligns[i] || 'left'}">${renderTexInline(cols[i] || '', helpers)}</td>`).join('');
      return `<tr>${tds}</tr>`;
    }).join('');
    return `${capHtml}<div class="paper-table-wrap"><table class="paper-table"><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table></div>`;
  }

  function prepareTexDisplayMath(raw, autoEqNum = 0) {
    let s = String(raw || '').split(/\r?\n/).map(stripTexComment).join('\n').trim();
    const envM = s.match(/^\\begin\{([a-zA-Z*]+)\}([\s\S]*?)\\end\{\1\}$/);
    let numbered = false;
    if (envM) {
      const env = envM[1];
      let inner = envM[2].trim();
      numbered = !env.endsWith('*');
      inner = inner.replace(/\\label\s*\{[^}]*\}/g, '').replace(/\\(?:nonumber|notag)\b/g, '').trim();
      if (env.startsWith('align') || env.startsWith('flalign') || env.startsWith('eqnarray')) {
        s = `\\begin{aligned}\n${inner}\n\\end{aligned}`;
      } else if (env.startsWith('gather') || env.startsWith('multline')) {
        s = `\\begin{gathered}\n${inner}\n\\end{gathered}`;
      } else {
        s = inner;
      }
    } else if (s.startsWith('\\[') && s.endsWith('\\]')) {
      s = s.slice(2, -2).trim();
    } else if (s.startsWith('$$') && s.endsWith('$$')) {
      s = s.slice(2, -2).trim();
    }
    s = s.replace(/\\label\s*\{[^}]*\}/g, '').trim();
    if (numbered && autoEqNum > 0 && !/\\tag\s*\{/.test(s)) {
      s = `${s}\n\\tag{${autoEqNum}}`;
    }
    return s;
  }

  function renderTexBlockHtml(block, helpers, caretPos = -1, autoEqNum = 0) {
    const raw = block.raw || '';
    if (block.type === 'texmeta') {
      const lines = raw.split(/\r?\n/).filter((l) => l.trim());
      const title = extractCommandArg(raw, 'title');
      if (title) {
        const author = extractCommandArg(raw, 'author');
        const authHtml = author ? `<div class="tex-author">${renderTexInline(author, helpers)}</div>` : '';
        return `<div class="tex-title-block"><h1 class="paper-h paper-h1">${renderTexInline(title, helpers)}</h1>${authHtml}</div>`;
      }
      const preview = (lines[0] || '').trim().slice(0, 64);
      const label = preview.startsWith('%') ? `LaTeX 注释 (${lines.length} 行)` : `LaTeX 导言/控制指令 (${lines.length} 行)`;
      return `<div class="tex-meta-chip"><span class="tex-meta-badge">TeX</span><span class="tex-meta-text">${helpers.escHtml(label)} · ${helpers.escHtml(preview)}</span></div>`;
    }
    if (block.type === 'heading') {
      const m = raw.trim().match(/^\\(chapter|section|subsection|subsubsection|paragraph)\*?(?:\s*\[[^\]]*\])?\s*\{/);
      const kind = m ? m[1] : 'section';
      const lvlMap = { chapter: 1, section: 2, subsection: 3, subsubsection: 4, paragraph: 4 };
      const lvl = lvlMap[kind] || 2;
      const body = extractCommandArg(raw, kind) || raw;
      return `<h${lvl} class="paper-h paper-h${lvl}">${renderTexInline(body, helpers)}</h${lvl}>`;
    }
    if (block.type === 'math') {
      return `<div class="paper-math-block">${helpers.renderKatex(prepareTexDisplayMath(raw, autoEqNum), true)}</div>`;
    }
    if (block.type === 'image') {
      const { alt, src } = parseTexImageMeta(raw);
      const capHtml = alt
        ? `<div class="paper-caption">${renderTexInline(alt, helpers)}</div>`
        : '';
      return `<figure class="paper-figure"><img class="paper-img" data-rel-src="${helpers.escHtml(src)}" alt="${helpers.escHtml(alt)}" /><figcaption class="paper-img-alt">${helpers.escHtml(alt || src)}</figcaption></figure>${capHtml}`;
    }
    if (block.type === 'table') return renderTexTableHtml(raw, helpers);
    if (block.type === 'code') {
      const inner = raw.replace(/^\\begin\{[^}]+\}(?:\[[^\]]*\])?(?:\{[^}]*\})?\r?\n?/, '').replace(/\r?\n?\\end\{[^}]+\}\s*$/, '');
      return `<pre class="paper-pre"><code>${helpers.escHtml(inner)}</code></pre>`;
    }
    if (block.type === 'blockquote') {
      const isAbs = /\\begin\{abstract\}/.test(raw);
      const inner = raw.replace(/^\\begin\{[^}]+\}\r?\n?/, '').replace(/\r?\n?\\end\{[^}]+\}\s*$/, '').trim();
      const head = isAbs ? '<div class="tex-abs-title">摘要 / Abstract</div>' : '';
      return `<blockquote class="paper-quote">${head}${renderTexInline(inner, helpers)}</blockquote>`;
    }
    if (block.type === 'list') {
      const ordered = /\\begin\{enumerate\}/.test(raw);
      const inner = raw.replace(/^\\begin\{[^}]+\}(?:\[[^\]]*\])?\r?\n?/, '').replace(/\r?\n?\\end\{[^}]+\}\s*$/, '');
      const parts = inner.split(/\\item(?:\s*\[[^\]]*\])?\s+/).map((x) => x.trim()).filter(Boolean);
      const lis = parts.map((p) => `<li>${renderTexInline(p.replace(/\n/g, ' '), helpers)}</li>`).join('');
      return ordered ? `<ol class="paper-list">${lis}</ol>` : `<ul class="paper-list">${lis}</ul>`;
    }
    const clean = raw.replace(/\n/g, ' ');
    const noIndent = /^\\noindent\b|^(?:式中|其中|注[:：]|注意[:：])/.test(clean.trim());
    return `<p class="paper-p${noIndent ? ' no-indent' : ''}">${renderTexInline(clean, { ...helpers, caretPos })}</p>`;
  }

  window.TexParser = {
    isTexFile,
    parseTexBlocks,
    parseTexImageMeta,
    extractTexHeader,
    renderTexInline,
    renderTexBlockHtml,
  };
})();
