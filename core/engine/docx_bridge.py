# -*- coding: utf-8 -*-
"""Surgical OOXML (.docx) parser, OMML->MathML previewer, and lossless XML patcher."""

import base64
import copy
import hashlib
import html
import json
import os
import posixpath
import re
import sys
import zipfile
from pathlib import Path
from lxml import etree

W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
M_NS = "http://schemas.openxmlformats.org/officeDocument/2006/math"
R_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
A_NS = "http://schemas.openxmlformats.org/drawingml/2006/main"
WP_NS = "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
REL_NS = "http://schemas.openxmlformats.org/package/2006/relationships"
XML_NS = "http://www.w3.org/XML/1998/namespace"

W = f"{{{W_NS}}}"
M = f"{{{M_NS}}}"
R = f"{{{R_NS}}}"
A = f"{{{A_NS}}}"
WP = f"{{{WP_NS}}}"

IMAGE_MIME = {
    ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
    ".gif": "image/gif", ".webp": "image/webp", ".svg": "image/svg+xml; charset=utf-8",
    ".bmp": "image/bmp",
}

MAX_XML_BYTES = 20 * 1024 * 1024
MAX_MEDIA_BYTES = 25 * 1024 * 1024
MAX_OMML_DEPTH = 40
SAFE_XML_PARSER = etree.XMLParser(
    resolve_entities=False, no_network=True, load_dtd=False, dtd_validation=False, huge_tree=False
)


def _read_zip_capped(zin: zipfile.ZipFile, member: str, max_bytes: int = MAX_XML_BYTES) -> bytes:
    chunks = []
    total = 0
    with zin.open(member, "r") as fp:
        while True:
            buf = fp.read(65536)
            if not buf:
                break
            total += len(buf)
            if total > max_bytes:
                raise ValueError(f"压缩包内成员解压体积超过安全上限 ({max_bytes // (1024 * 1024)}MB): {member}")
            chunks.append(buf)
    return b"".join(chunks)


def _parse_xml_safe(data: bytes):
    if b"<!DOCTYPE" in data[:4096].upper() or b"<!ENTITY" in data[:4096].upper():
        raise ValueError("OOXML XML 含非法 DOCTYPE/ENTITY 声明（已拦截 XXE）")
    return etree.fromstring(data, parser=SAFE_XML_PARSER)


def _sha1_bytes(data: bytes) -> str:
    return hashlib.sha1(data).hexdigest()


def _local(tag) -> str:
    if not isinstance(tag, str):
        return ""
    return tag.split("}", 1)[-1]


def _omml_val(parent, child_name: str, default: str = "") -> str:
    if parent is None:
        return default
    el = parent.find(f"{M}{child_name}")
    if el is None:
        return default
    return el.get(f"{M}val", default)


def _omml_children_mml(el, depth: int = 0) -> str:
    if el is None or depth > MAX_OMML_DEPTH:
        return "<mrow/>"
    parts = [_omml_node_to_mml(ch, depth + 1) for ch in el]
    parts = [p for p in parts if p]
    if not parts:
        return "<mrow/>"
    return parts[0] if len(parts) == 1 else f"<mrow>{''.join(parts)}</mrow>"


def _tokenize_math_text(txt: str) -> str:
    out = []
    i = 0
    n = len(txt)
    while i < n:
        ch = txt[i]
        if ch.isspace():
            i += 1
            continue
        if ch.isdigit():
            j = i + 1
            while j < n and (txt[j].isdigit() or txt[j] == "."):
                j += 1
            out.append(f"<mn>{html.escape(txt[i:j])}</mn>")
            i = j
        elif ch in "+-=<>*/()[]{}|,;:!·×÷±≤≥≠≈∈∉∑∫∂∇∞→←↔":
            out.append(f"<mo>{html.escape(ch)}</mo>")
            i += 1
        else:
            out.append(f"<mi>{html.escape(ch)}</mi>")
            i += 1
    return "".join(out)


def _omml_node_to_mml(el, depth: int = 0) -> str:
    if depth > MAX_OMML_DEPTH:
        return "<mtext>…</mtext>"
    loc = _local(el.tag)
    if loc in ("oMathParaPr", "rPr", "ctrlPr", "fPr", "sSupPr", "sSubPr", "sSubSupPr", "radPr", "dPr", "mPr", "naryPr", "accPr", "barPr", "limLowPr", "limUppPr", "funcPr", "boxPr"):
        return ""
    if loc in ("oMathPara", "oMath", "e", "box", "borderBox"):
        return _omml_children_mml(el, depth + 1)
    if loc == "r":
        txt = "".join(t.text or "" for t in el.findall(f"{M}t"))
        if not txt:
            return ""
        rpr = el.find(f"{M}rPr")
        sty = _omml_val(rpr, "sty", "")
        if sty == "p" or el.find(f"{M}rPr/{M}nor") is not None:
            return f"<mtext>{html.escape(txt)}</mtext>"
        return _tokenize_math_text(txt)
    if loc == "f":
        return f"<mfrac>{_omml_children_mml(el.find(f'{M}num'))}{_omml_children_mml(el.find(f'{M}den'))}</mfrac>"
    if loc == "sSup":
        return f"<msup>{_omml_children_mml(el.find(f'{M}e'))}{_omml_children_mml(el.find(f'{M}sup'))}</msup>"
    if loc == "sSub":
        return f"<msub>{_omml_children_mml(el.find(f'{M}e'))}{_omml_children_mml(el.find(f'{M}sub'))}</msub>"
    if loc == "sSubSup":
        return f"<msubsup>{_omml_children_mml(el.find(f'{M}e'))}{_omml_children_mml(el.find(f'{M}sub'))}{_omml_children_mml(el.find(f'{M}sup'))}</msubsup>"
    if loc == "rad":
        deg = el.find(f"{M}deg")
        base = _omml_children_mml(el.find(f"{M}e"))
        if deg is not None and len(deg):
            return f"<mroot>{base}{_omml_children_mml(deg)}</mroot>"
        return f"<msqrt>{base}</msqrt>"
    if loc == "d":
        dpr = el.find(f"{M}dPr")
        beg = html.escape(_omml_val(dpr, "begChr", "("))
        end = html.escape(_omml_val(dpr, "endChr", ")"))
        sep = html.escape(_omml_val(dpr, "sepChr", ","))
        es = [_omml_children_mml(c) for c in el.findall(f"{M}e")]
        mid = f"<mo>{sep}</mo>".join(es)
        return f"<mrow><mo>{beg}</mo>{mid}<mo>{end}</mo></mrow>"
    if loc == "nary":
        npr = el.find(f"{M}naryPr")
        op = html.escape(_omml_val(npr, "chr", "∫"))
        sub = el.find(f"{M}sub")
        sup = el.find(f"{M}sup")
        body = _omml_children_mml(el.find(f"{M}e"))
        has_sub = sub is not None and len(sub) > 0
        has_sup = sup is not None and len(sup) > 0
        if has_sub and has_sup:
            head = f"<msubsup><mo>{op}</mo>{_omml_children_mml(sub)}{_omml_children_mml(sup)}</msubsup>"
        elif has_sub:
            head = f"<msub><mo>{op}</mo>{_omml_children_mml(sub)}</msub>"
        elif has_sup:
            head = f"<msup><mo>{op}</mo>{_omml_children_mml(sup)}</msup>"
        else:
            head = f"<mo>{op}</mo>"
        return f"<mrow>{head}{body}</mrow>"
    if loc == "acc":
        ch = html.escape(_omml_val(el.find(f"{M}accPr"), "chr", "^"))
        return f"<mover>{_omml_children_mml(el.find(f'{M}e'))}<mo>{ch}</mo></mover>"
    if loc == "bar":
        pos = _omml_val(el.find(f"{M}barPr"), "pos", "top")
        tag = "munder" if pos == "bot" else "mover"
        return f"<{tag}>{_omml_children_mml(el.find(f'{M}e'))}<mo>‾</mo></{tag}>"
    if loc == "func":
        return f"<mrow>{_omml_children_mml(el.find(f'{M}fName'))}{_omml_children_mml(el.find(f'{M}e'))}</mrow>"
    if loc in ("limLow", "limUpp"):
        tag = "munder" if loc == "limLow" else "mover"
        return f"<{tag}>{_omml_children_mml(el.find(f'{M}e'))}{_omml_children_mml(el.find(f'{M}lim'))}</{tag}>"
    if loc == "m":
        rows = []
        for mr in el.findall(f"{M}mr"):
            cells = "".join(f"<mtd>{_omml_children_mml(c)}</mtd>" for c in mr.findall(f"{M}e"))
            rows.append(f"<mtr>{cells}</mtr>")
        return f"<mtable>{''.join(rows)}</mtable>"
    if loc == "eqArr":
        rows = "".join(f"<mtr><mtd>{_omml_children_mml(c)}</mtd></mtr>" for c in el.findall(f"{M}e"))
        return f"<mtable>{rows}</mtable>"
    return _omml_children_mml(el)


def omml_to_mathml(el, display_block: bool = True) -> str:
    inner = _omml_node_to_mml(el)
    disp = ' display="block"' if display_block else ""
    return f'<math xmlns="http://www.w3.org/1998/Math/MathML"{disp}>{inner}</math>'


def _load_rels(zin: zipfile.ZipFile) -> dict:
    rels = {}
    if "word/_rels/document.xml.rels" not in zin.namelist():
        return rels
    root = _parse_xml_safe(_read_zip_capped(zin, "word/_rels/document.xml.rels"))
    for rel in root.findall(f"{{{REL_NS}}}Relationship"):
        if (rel.get("TargetMode") or "").lower() == "external":
            continue
        rid = rel.get("Id", "")
        tgt = rel.get("Target", "")
        if rid and tgt:
            rels[rid] = tgt.lstrip("/")
    return rels


def _load_style_meta(zin: zipfile.ZipFile) -> dict:
    meta = {}
    if "word/styles.xml" not in zin.namelist():
        return meta
    root = _parse_xml_safe(_read_zip_capped(zin, "word/styles.xml"))
    for st in root.findall(f"{W}style"):
        sid = st.get(f"{W}styleId", "")
        if not sid:
            continue
        name_el = st.find(f"{W}name")
        name = name_el.get(f"{W}val", "") if name_el is not None else ""
        lvl_el = st.find(f"{W}pPr/{W}outlineLvl")
        olvl = int(lvl_el.get(f"{W}val")) if (lvl_el is not None and (lvl_el.get(f"{W}val") or "").isdigit()) else None
        meta[sid] = {"id": sid, "name": name, "outlineLvl": olvl, "el": st}
    return meta


def _detect_heading_level(p, style_meta: dict) -> int:
    ppr = p.find(f"{W}pPr")
    if ppr is None:
        return 0
    ol = ppr.find(f"{W}outlineLvl")
    if ol is not None and (ol.get(f"{W}val") or "").isdigit():
        v = int(ol.get(f"{W}val"))
        if 0 <= v <= 3:
            return v + 1
    ps = ppr.find(f"{W}pStyle")
    if ps is not None:
        sid = ps.get(f"{W}val", "")
        info = style_meta.get(sid, {})
        if info.get("outlineLvl") is not None and 0 <= info["outlineLvl"] <= 3:
            return info["outlineLvl"] + 1
        probe = f"{sid} {info.get('name', '')}".lower()
        m = re.search(r"(?:heading|标题)\s*([1-4])", probe)
        if m:
            return int(m.group(1))
        if sid in ("1", "2", "3", "4"):
            return int(sid)
    return 0


def _p_text(p) -> str:
    parts = []
    for node in p.iter():
        loc = _local(node.tag)
        if loc == "t" and node.text:
            parts.append(node.text)
        elif loc == "tab":
            parts.append("\t")
        elif loc in ("br", "cr"):
            parts.append("\n")
    return "".join(parts)


def _p_inline_html(p) -> str:
    chunks = []
    for ch in p:
        loc = _local(ch.tag)
        if loc == "r":
            for sub in ch:
                sl = _local(sub.tag)
                if sl == "t" and sub.text:
                    chunks.append(html.escape(sub.text))
                elif sl == "tab":
                    chunks.append("&emsp;")
                elif sl in ("br", "cr"):
                    chunks.append("<br/>")
        elif loc == "oMath":
            chunks.append(f'<span class="paper-math-inline">{omml_to_mathml(ch, False)}</span>')
        elif loc == "hyperlink":
            chunks.append(html.escape(_p_text(ch)))
    return "".join(chunks)


def _has_mixed_run_formatting(p) -> bool:
    sigs = set()
    for r in p.findall(f"{W}r"):
        txt = "".join(t.text or "" for t in r.findall(f"{W}t"))
        if not txt.strip():
            continue
        rpr = r.find(f"{W}rPr")
        if rpr is None:
            sigs.add((False, False, "", ""))
            continue
        b_el = rpr.find(f"{W}b")
        i_el = rpr.find(f"{W}i")
        va_el = rpr.find(f"{W}vertAlign")
        u_el = rpr.find(f"{W}u")
        b = b_el is not None and (b_el.get(f"{W}val", "1") not in ("0", "false"))
        it = i_el is not None and (i_el.get(f"{W}val", "1") not in ("0", "false"))
        va = va_el.get(f"{W}val", "") if va_el is not None else ""
        u = u_el.get(f"{W}val", "") if (u_el is not None and u_el.get(f"{W}val", "") != "none") else ""
        sigs.add((b, it, va, u))
        if len(sigs) > 1:
            return True
    return False


def _has_complex_inline(el) -> str:
    if el.find(f".//{W}fldChar") is not None or el.find(f".//{W}fldSimple") is not None:
        return "含 Word 域代码 / 交叉引用 / 文献引用（保护只读，防破坏域代码）"
    if el.find(f".//{W}commentRangeStart") is not None or el.find(f".//{W}commentRangeEnd") is not None or el.find(f".//{W}commentReference") is not None:
        return "含 Word 审阅批注（保护只读，防丢失批注）"
    if any(el.find(f".//{W}{t}") is not None for t in ("ins", "del", "moveFrom", "moveTo")):
        return "含 Word 修订模式痕迹（保护只读，防破坏修订记录）"
    if el.find(f".//{W}sdt") is not None:
        return "含内嵌 Word 内容控件 / 文献引用（保护只读）"
    if el.find(f".//{W}footnoteReference") is not None or el.find(f".//{W}endnoteReference") is not None:
        return "含 Word 脚注 / 尾注引用（保护只读）"
    if el.find(f".//{W}object") is not None or el.find(f".//{W}pict") is not None:
        return "含嵌入 OLE 对象 / 图表（保护只读）"
    if el.find(f".//{W}hyperlink") is not None:
        return "含超链接节点（保护只读）"
    if el.find(f".//{M}oMath") is not None or el.find(f".//{M}oMathPara") is not None:
        return "含 Word 原生公式（Phase 1 保护只读，防破坏 OMML）"
    if el.find(f".//{W}drawing") is not None:
        return "含内嵌图形对象（保护只读）"
    if _local(el.tag) == "p" and _has_mixed_run_formatting(el):
        return "含段内多样式混排（上下标/局部加粗斜体，保护只读防扁平化）"
    return ""


def _has_complex_table(tbl) -> str:
    if tbl.find(f".//{W}tbl") is not None:
        return "含嵌套表格（保护只读）"
    if tbl.find(f".//{W}gridSpan") is not None or tbl.find(f".//{W}vMerge") is not None or tbl.find(f".//{W}hMerge") is not None:
        return "含合并单元格（保护只读，防错位）"
    for tc in tbl.findall(f"{W}tr/{W}tc"):
        non_empty_ps = [p for p in tc.findall(f"{W}p") if _p_text(p).strip()]
        if len(non_empty_ps) > 1:
            return "含多段落单元格（保护只读）"
        reason = _has_complex_inline(tc)
        if reason:
            return reason
    return ""


def _extract_drawing_info(p, rels: dict):
    blip = p.find(f".//{A}blip")
    if blip is None:
        return None
    rid = blip.get(f"{R}embed") or ""
    tgt = rels.get(rid, "")
    if not tgt:
        return None
    norm_rel = posixpath.normpath(tgt.replace("\\", "/")).lstrip("/")
    if norm_rel.startswith("word/"):
        norm_rel = norm_rel[5:]
    if not norm_rel.startswith("media/") or ".." in norm_rel.split("/"):
        return None
    docpr = p.find(f".//{WP}docPr")
    alt = ""
    if docpr is not None:
        alt = (docpr.get("descr") or docpr.get("title") or docpr.get("name") or "").strip()
    return {"imageRel": norm_rel, "imageAlt": alt or posixpath.basename(norm_rel)}


def _rows_to_pipe(rows) -> str:
    if not rows:
        return ""
    ncols = max((len(r) for r in rows), default=1)
    def fmt_row(r):
        padded = [(r[i] if i < len(r) else "").replace("|", "\\|").replace("\n", " ").strip() for i in range(ncols)]
        return "| " + " | ".join(padded) + " |"
    lines = [fmt_row(rows[0]), "| " + " | ".join(["---"] * ncols) + " |"]
    for r in rows[1:]:
        lines.append(fmt_row(r))
    return "\n".join(lines)


def _extract_header_text(zin: zipfile.ZipFile) -> str:
    hdr_names = sorted(
        (n for n in zin.namelist() if re.match(r"^word/header\d+\.xml$", n)),
        key=lambda n: int(re.search(r"(\d+)", n).group(1)),
    )
    front_re = re.compile(r"^(?:摘\s*要|ABSTRACT|目\s*录|图目录|表目录|主要符号表|缩略词表|致\s*谢)$", re.I)
    first_any = ""
    first_body = ""
    for name in hdr_names:
        try:
            hroot = _parse_xml_safe(_read_zip_capped(zin, name))
            txt = " ".join(_p_text(p).strip() for p in hroot.findall(f".//{W}p") if _p_text(p).strip())
            if not txt:
                continue
            if not first_any:
                first_any = txt[:120]
            if not front_re.match(txt):
                if re.search(r"学位论文|大学|University|Thesis|Dissertation", txt, re.I):
                    return txt[:120]
                if not first_body:
                    first_body = txt[:120]
        except Exception:
            pass
    return first_body or first_any


def parse_docx(docx_path: str) -> dict:
    abs_path = os.path.abspath(docx_path)
    if not os.path.isfile(abs_path):
        raise FileNotFoundError(f"Word 文档不存在: {abs_path}")
    raw_bytes = Path(abs_path).read_bytes()
    file_hash = _sha1_bytes(raw_bytes)
    blocks = []
    plain_lines = []
    header_text = ""

    with zipfile.ZipFile(abs_path, "r") as zin:
        rels = _load_rels(zin)
        style_meta = _load_style_meta(zin)
        header_text = _extract_header_text(zin)
        doc_root = _parse_xml_safe(_read_zip_capped(zin, "word/document.xml"))
        body = doc_root.find(f"{W}body")
        if body is None:
            raise ValueError("无效的 .docx 文件：缺少 word/document.xml <w:body>")

        for idx, child in enumerate(list(body)):
            loc = _local(child.tag)
            if loc == "sectPr":
                continue
            if loc == "sdt":
                snippet = " ".join(_p_text(p).strip() for p in child.findall(f".//{W}p") if _p_text(p).strip())[:120]
                blocks.append({
                    "bodyIndex": idx, "startLine": idx, "endLine": idx,
                    "type": "protected", "role": "protected",
                    "raw": snippet or "[Word 目录 / 内容控件]",
                    "editable": False,
                    "protectedReason": "Word 目录 / 内容控件（保护只读，编辑正文后可在 Word 中更新域）",
                })
                plain_lines.append(snippet or "[SDT]")
                continue
            if loc == "tbl":
                trs = child.findall(f"{W}tr")
                eq_om = child.find(f".//{M}oMathPara")
                if eq_om is None:
                    eq_om = child.find(f".//{M}oMath")
                if len(trs) == 1 and eq_om is not None:
                    tag_txt = ""
                    for tc in trs[0].findall(f"{W}tc"):
                        if tc.find(f".//{M}oMathPara") is None and tc.find(f".//{M}oMath") is None:
                            ct = " ".join(_p_text(p).strip() for p in tc.findall(f"{W}p") if _p_text(p).strip())
                            if ct:
                                tag_txt = ct
                    raw_eq = f"[公式] {tag_txt}".strip()
                    blocks.append({
                        "bodyIndex": idx, "startLine": idx, "endLine": idx,
                        "type": "math", "role": "math", "raw": raw_eq,
                        "mathml": omml_to_mathml(eq_om, True),
                        "tag": tag_txt,
                        "editable": False,
                        "protectedReason": "Word 原生公式表（保护只读，防破坏 OMML 与编号排版）",
                    })
                    plain_lines.append(raw_eq)
                    continue
                rows = []
                complex_reason = _has_complex_table(child)
                for tr in child.findall(f"{W}tr"):
                    row_cells = []
                    for tc in tr.findall(f"{W}tc"):
                        cell_txt = "\n".join(_p_text(p) for p in tc.findall(f"{W}p")).strip()
                        row_cells.append(cell_txt)
                    rows.append(row_cells)
                pipe = _rows_to_pipe(rows)
                blocks.append({
                    "bodyIndex": idx, "startLine": idx, "endLine": idx,
                    "type": "table", "role": "table", "raw": pipe, "rows": rows,
                    "editable": not bool(complex_reason),
                    "protectedReason": complex_reason,
                })
                plain_lines.append(pipe)
                continue
            if loc != "p":
                continue

            omath_para = child.find(f"{M}oMathPara")
            if omath_para is not None:
                txt = _p_text(child).strip()
                blocks.append({
                    "bodyIndex": idx, "startLine": idx, "endLine": idx,
                    "type": "math", "role": "math", "raw": txt or "[公式]",
                    "mathml": omml_to_mathml(omath_para, True),
                    "editable": False,
                    "protectedReason": "Word 原生公式（Phase 1 保护只读，防破坏 OMML）",
                })
                plain_lines.append(f"[公式] {txt}")
                continue

            img_info = _extract_drawing_info(child, rels)
            txt = _p_text(child)
            if img_info and not txt.strip():
                alt = img_info["imageAlt"]
                rel_src = img_info["imageRel"]
                blocks.append({
                    "bodyIndex": idx, "startLine": idx, "endLine": idx,
                    "type": "image", "role": "image",
                    "raw": f"![{alt}]({rel_src})",
                    "imageRel": rel_src, "imageAlt": alt,
                    "editable": False,
                    "protectedReason": "Word 内嵌插图（可点击「+ 标记待改」记录修改要求）",
                })
                plain_lines.append(f"![{alt}]({rel_src})")
                continue

            if not txt.strip():
                continue

            lvl = _detect_heading_level(child, style_meta)
            has_num = child.find(f"{W}pPr/{W}numPr") is not None
            ps_el = child.find(f"{W}pPr/{W}pStyle")
            style_id = ps_el.get(f"{W}val", "") if ps_el is not None else ""
            style_name = (style_meta.get(style_id, {}).get("name", "") if style_id else "")
            is_cap = bool(re.search(r"caption|题注", f"{style_id} {style_name}", re.I)) or bool(
                re.match(r"^(?:图|表)\s*[0-9A-Za-z]+[-—.][0-9A-Za-z]+", txt.strip())
            )
            complex_reason = _has_complex_inline(child)
            has_inline_math = child.find(f".//{M}oMath") is not None

            if lvl > 0:
                btype, role = "heading", f"h{min(3, lvl)}"
            elif is_cap:
                btype, role = "caption", "caption"
            elif has_num:
                btype, role = "list", "list"
            else:
                btype, role = "paragraph", "paragraph"

            blk = {
                "bodyIndex": idx, "startLine": idx, "endLine": idx,
                "type": btype, "role": role, "level": lvl, "styleId": style_id,
                "raw": txt,
                "editable": not bool(complex_reason),
                "protectedReason": complex_reason,
            }
            if has_inline_math:
                blk["htmlPreview"] = _p_inline_html(child)
            blocks.append(blk)
            plain_lines.append(txt)

    if not header_text:
        for b in blocks:
            if b["type"] == "heading" and b.get("level") == 1:
                header_text = b["raw"].strip()
                break

    st = os.stat(abs_path)
    return {
        "ok": True,
        "docKind": "docx",
        "path": abs_path,
        "fileHash": file_hash,
        "mtimeMs": st.st_mtime * 1000.0,
        "size": st.st_size,
        "headerText": header_text,
        "plainText": "\n".join(plain_lines),
        "blocks": blocks,
    }


def _twips_to_cm(val, default_cm: float) -> float:
    try:
        return round(int(val) / 567.0, 2)
    except Exception:
        return default_cm


def _read_rpr_props(rpr) -> dict:
    out = {}
    if rpr is None:
        return out
    rf = rpr.find(f"{W}rFonts")
    if rf is not None:
        if rf.get(f"{W}eastAsia"):
            out["font_cn"] = rf.get(f"{W}eastAsia")
        if rf.get(f"{W}ascii") or rf.get(f"{W}hAnsi"):
            out["font_en"] = rf.get(f"{W}ascii") or rf.get(f"{W}hAnsi")
    sz = rpr.find(f"{W}sz")
    if sz is not None and (sz.get(f"{W}val") or "").isdigit():
        out["size_pt"] = round(int(sz.get(f"{W}val")) / 2.0, 1)
    if rpr.find(f"{W}b") is not None:
        bval = rpr.find(f"{W}b").get(f"{W}val", "1")
        out["bold"] = bval not in ("0", "false")
    return out


def _read_ppr_props(ppr) -> dict:
    out = {}
    if ppr is None:
        return out
    sp = ppr.find(f"{W}spacing")
    if sp is not None:
        lr = sp.get(f"{W}lineRule", "")
        lv = sp.get(f"{W}line", "")
        if lv.isdigit():
            if lr == "exact":
                out["line_spacing_type"] = "exact"
                out["line_spacing_val"] = round(int(lv) / 20.0, 1)
            else:
                out["line_spacing_type"] = "multiple"
                out["line_spacing_val"] = round(int(lv) / 240.0, 2)
        if (sp.get(f"{W}before") or "").isdigit():
            out["space_before_pt"] = round(int(sp.get(f"{W}before")) / 20.0, 1)
        if (sp.get(f"{W}after") or "").isdigit():
            out["space_after_pt"] = round(int(sp.get(f"{W}after")) / 20.0, 1)
    ind = ppr.find(f"{W}ind")
    if ind is not None:
        if (ind.get(f"{W}firstLineChars") or "").isdigit():
            out["first_line_indent_chars"] = round(int(ind.get(f"{W}firstLineChars")) / 100.0, 1)
        elif (ind.get(f"{W}firstLine") or "").isdigit():
            out["first_line_indent_chars"] = round(int(ind.get(f"{W}firstLine")) / 240.0, 1)
    jc = ppr.find(f"{W}jc")
    if jc is not None and jc.get(f"{W}val") in ("left", "center", "right", "both"):
        out["align"] = "left" if jc.get(f"{W}val") == "both" else jc.get(f"{W}val")
    return out


def extract_spec_from_docx(docx_path: str) -> dict:
    abs_path = os.path.abspath(docx_path)
    if not os.path.isfile(abs_path):
        raise FileNotFoundError(f"Word 模板不存在: {abs_path}")
    spec = {
        "name": Path(abs_path).stem + "（提取规范）",
        "description": f"从 {Path(abs_path).name} 自动提取的真实 Word 样式规范",
        "margin_top_cm": 2.54, "margin_bottom_cm": 2.54,
        "margin_left_cm": 3.17, "margin_right_cm": 3.17,
        "body_font_cn": "SimSun", "body_font_en": "Times New Roman", "body_size_pt": 12.0,
        "line_spacing_type": "multiple", "line_spacing_val": 1.5, "first_line_indent_chars": 2.0,
        "space_before_pt": 0.0, "space_after_pt": 0.0,
        "h1": {"font_cn": "SimHei", "font_en": "Times New Roman", "size_pt": 16.0, "bold": True, "align": "center", "space_before_pt": 18.0, "space_after_pt": 12.0},
        "h2": {"font_cn": "SimHei", "font_en": "Times New Roman", "size_pt": 14.0, "bold": True, "align": "left", "space_before_pt": 12.0, "space_after_pt": 6.0},
        "h3": {"font_cn": "SimHei", "font_en": "Times New Roman", "size_pt": 12.0, "bold": True, "align": "left", "space_before_pt": 6.0, "space_after_pt": 4.0},
        "three_line_table": True, "table_size_pt": 10.5, "page_number": True, "header_text": "",
    }
    notes = []
    with zipfile.ZipFile(abs_path, "r") as zin:
        spec["header_text"] = _extract_header_text(zin)
        doc_root = _parse_xml_safe(_read_zip_capped(zin, "word/document.xml"))
        pg_mar = doc_root.find(f"{W}body/{W}sectPr/{W}pgMar")
        if pg_mar is None:
            all_mars = doc_root.findall(f".//{W}sectPr/{W}pgMar")
            pg_mar = all_mars[-1] if all_mars else None
        if pg_mar is not None:
            spec["margin_top_cm"] = _twips_to_cm(pg_mar.get(f"{W}top"), 2.54)
            spec["margin_bottom_cm"] = _twips_to_cm(pg_mar.get(f"{W}bottom"), 2.54)
            spec["margin_left_cm"] = _twips_to_cm(pg_mar.get(f"{W}left"), 3.17)
            spec["margin_right_cm"] = _twips_to_cm(pg_mar.get(f"{W}right"), 3.17)
            notes.append(f"页边距 {spec['margin_top_cm']}/{spec['margin_bottom_cm']}/{spec['margin_left_cm']}/{spec['margin_right_cm']}cm")

        if "word/styles.xml" in zin.namelist():
            sroot = _parse_xml_safe(_read_zip_capped(zin, "word/styles.xml"))
            def_r = _read_rpr_props(sroot.find(f"{W}docDefaults/{W}rPrDefault/{W}rPr"))
            def_p = _read_ppr_props(sroot.find(f"{W}docDefaults/{W}pPrDefault/{W}pPr"))
            if def_r.get("font_cn"): spec["body_font_cn"] = def_r["font_cn"]
            if def_r.get("font_en"): spec["body_font_en"] = def_r["font_en"]
            if def_r.get("size_pt"): spec["body_size_pt"] = def_r["size_pt"]
            for k in ("line_spacing_type", "line_spacing_val", "first_line_indent_chars", "space_before_pt", "space_after_pt"):
                if k in def_p: spec[k] = def_p[k]

            for st in sroot.findall(f"{W}style"):
                if st.get(f"{W}type") != "paragraph":
                    continue
                sid = st.get(f"{W}styleId", "")
                nm_el = st.find(f"{W}name")
                nm = (nm_el.get(f"{W}val", "") if nm_el is not None else "").lower()
                is_normal = (
                    st.get(f"{W}default") == "1"
                    or nm in ("normal", "正文")
                    or (sid.lower() == "normal" and not st.get(f"{W}customStyle"))
                )
                rp = _read_rpr_props(st.find(f"{W}rPr"))
                pp = _read_ppr_props(st.find(f"{W}pPr"))
                if is_normal:
                    if rp.get("font_cn"): spec["body_font_cn"] = rp["font_cn"]
                    if rp.get("font_en"): spec["body_font_en"] = rp["font_en"]
                    if rp.get("size_pt"): spec["body_size_pt"] = rp["size_pt"]
                    for k in ("line_spacing_type", "line_spacing_val", "first_line_indent_chars", "space_before_pt", "space_after_pt"):
                        if k in pp: spec[k] = pp[k]
                else:
                    m = re.search(r"(?:heading|标题)\s*([1-3])", f"{sid} {nm}", re.I)
                    if m:
                        hk = f"h{m.group(1)}"
                        for k in ("font_cn", "font_en", "size_pt", "bold"):
                            if k in rp: spec[hk][k] = rp[k]
                        for k in ("align", "space_before_pt", "space_after_pt"):
                            if k in pp: spec[hk][k] = pp[k]
        notes.append(f"正文 {spec['body_font_cn']}/{spec['body_font_en']} {spec['body_size_pt']}pt")
        notes.append(f"行距 {spec['line_spacing_type']}={spec['line_spacing_val']} · 缩进 {spec['first_line_indent_chars']}字符")
        if spec["header_text"]:
            notes.append(f"页眉「{spec['header_text'][:24]}」")
    return {"ok": True, "spec": spec, "matched_notes": notes}


PPR_ORDER = [
    "pStyle", "keepNext", "keepLines", "pageBreakBefore", "framePr", "widowControl",
    "numPr", "suppressLineNumbers", "pBdr", "shd", "tabs", "suppressAutoHyphens",
    "kinsoku", "wordWrap", "overflowPunct", "topLinePunct", "autoSpaceDE", "autoSpaceDN",
    "bidi", "adjustRightInd", "snapToGrid", "spacing", "ind", "contextualSpacing",
    "mirrorIndents", "suppressOverlap", "jc", "textDirection", "textAlignment",
    "textboxTightWrap", "outlineLvl", "divId", "cnfStyle", "rPr", "sectPr", "pPrChange",
]
RPR_ORDER = [
    "rStyle", "rFonts", "b", "bCs", "i", "iCs", "caps", "smallCaps", "strike", "dstrike",
    "outline", "shadow", "emboss", "imprint", "noProof", "snapToGrid", "vanish", "webHidden",
    "color", "spacing", "w", "kern", "position", "sz", "szCs", "highlight", "u", "effect",
    "bdr", "shd", "fitText", "vertAlign", "rtl", "cs", "em", "lang", "eastAsianLayout",
    "specVanish", "oMath",
]
TBLPR_ORDER = [
    "tblStyle", "tblpPr", "tblOverlap", "bidiVisual", "tblStyleRowBandSize", "tblStyleColBandSize",
    "tblW", "jc", "tblCellSpacing", "tblInd", "tblBorders", "shd", "tblLayout", "tblCellMar",
    "tblLook", "tblCaption", "tblDescription",
]
BDR_ORDER = ["top", "left", "bottom", "right", "insideH", "insideV"]
TCPR_ORDER = [
    "cnfStyle", "tcW", "gridSpan", "hMerge", "vMerge", "tcBorders", "shd", "noWrap",
    "tcMar", "textDirection", "tcFitText", "vAlign", "hideMark", "headers",
]
SECTPR_ORDER = [
    "headerReference", "footerReference", "footnotePr", "endnotePr", "type", "pgSz", "pgMar",
    "paperSrc", "pgBorders", "lnNumType", "pgNumType", "cols", "formProt", "vAlign",
    "noEndnote", "titlePg", "textDirection", "bidi", "rtlGutter", "docGrid", "printerSettings",
]
VALID_ALIGNS = {"left", "center", "right", "both"}


def _ensure_first(parent, tag):
    el = parent.find(f"{W}{tag}")
    if el is None:
        el = etree.Element(f"{W}{tag}")
        parent.insert(0, el)
    return el


def _ensure_ordered(parent, tag, order_list):
    el = parent.find(f"{W}{tag}")
    if el is not None:
        return el
    el = etree.Element(f"{W}{tag}")
    rank = {name: i for i, name in enumerate(order_list)}
    my_r = rank.get(tag, len(order_list))
    ins_at = len(parent)
    for idx, ch in enumerate(parent):
        ch_r = rank.get(_local(ch.tag), len(order_list))
        if ch_r > my_r:
            ins_at = idx
            break
    parent.insert(ins_at, el)
    return el


def _set_bdr(parent, side, val, sz=None, color="000000"):
    b = _ensure_ordered(parent, side, BDR_ORDER)
    b.set(f"{W}val", val)
    if sz is not None:
        b.set(f"{W}sz", str(sz))
        b.set(f"{W}space", "0")
        b.set(f"{W}color", color)
    else:
        for k in ("sz", "space", "color"):
            b.attrib.pop(f"{W}{k}", None)


def _set_rpr_from_spec(rpr, font_cn: str, font_en: str, size_pt: float, bold: bool = False):
    rf = _ensure_ordered(rpr, "rFonts", RPR_ORDER)
    rf.set(f"{W}ascii", font_en)
    rf.set(f"{W}hAnsi", font_en)
    rf.set(f"{W}eastAsia", font_cn)
    rf.set(f"{W}cs", font_en)
    hp = str(int(round(float(size_pt) * 2.0)))
    _ensure_ordered(rpr, "sz", RPR_ORDER).set(f"{W}val", hp)
    _ensure_ordered(rpr, "szCs", RPR_ORDER).set(f"{W}val", hp)
    for bt in ("b", "bCs"):
        el = rpr.find(f"{W}{bt}")
        if bold:
            if el is None:
                el = _ensure_ordered(rpr, bt, RPR_ORDER)
            el.attrib.pop(f"{W}val", None)
        elif el is not None:
            rpr.remove(el)


def _apply_role_spec_to_p(p, role: str, spec: dict, style_ids: dict = None, preserve_style: bool = False):
    if not spec:
        return
    ppr = _ensure_first(p, "pPr")
    style_ids = style_ids or {}
    body_cn = spec.get("body_font_cn", "SimSun")
    body_en = spec.get("body_font_en", "Times New Roman")
    body_sz = float(spec.get("body_size_pt", 12.0))

    if role in ("h1", "h2", "h3"):
        lvl = int(role[1])
        hcfg = spec.get(role) or {}
        fn_cn = hcfg.get("font_cn", "SimHei")
        fn_en = hcfg.get("font_en", body_en)
        sz_pt = float(hcfg.get("size_pt", {1: 16.0, 2: 14.0, 3: 12.0}[lvl]))
        bold = hcfg.get("bold", True)
        raw_al = str(hcfg.get("align", "center" if lvl == 1 else "left")).lower()
        align = raw_al if raw_al in VALID_ALIGNS else ("center" if lvl == 1 else "left")
        sb = int(round(float(hcfg.get("space_before_pt", 12.0)) * 20))
        sa = int(round(float(hcfg.get("space_after_pt", 6.0)) * 20))
        sid = style_ids.get(role) or f"Heading{lvl}"
        if not preserve_style:
            _ensure_ordered(ppr, "pStyle", PPR_ORDER).set(f"{W}val", sid)
        _ensure_ordered(ppr, "outlineLvl", PPR_ORDER).set(f"{W}val", str(lvl - 1))
        _ensure_ordered(ppr, "jc", PPR_ORDER).set(f"{W}val", align)
        ind = _ensure_ordered(ppr, "ind", PPR_ORDER)
        ind.set(f"{W}firstLine", "0")
        ind.set(f"{W}firstLineChars", "0")
        sp = _ensure_ordered(ppr, "spacing", PPR_ORDER)
        sp.set(f"{W}before", str(sb))
        sp.set(f"{W}after", str(sa))
        if spec.get("line_spacing_type") == "exact":
            lv = float(spec.get("line_spacing_val", 20.0))
            if lv >= sz_pt:
                sp.set(f"{W}line", str(int(round(lv * 20))))
                sp.set(f"{W}lineRule", "exact")
            else:
                sp.set(f"{W}line", "240")
                sp.set(f"{W}lineRule", "auto")
        else:
            sp.set(f"{W}line", "240")
            sp.set(f"{W}lineRule", "auto")
    else:
        ps = ppr.find(f"{W}pStyle")
        if not preserve_style:
            if role == "caption" and style_ids.get("caption"):
                _ensure_ordered(ppr, "pStyle", PPR_ORDER).set(f"{W}val", style_ids["caption"])
            elif ps is not None:
                _ensure_ordered(ppr, "pStyle", PPR_ORDER).set(f"{W}val", style_ids.get("normal") or "Normal")
            ol = ppr.find(f"{W}outlineLvl")
            if ol is not None:
                ppr.remove(ol)
        fn_cn, fn_en = body_cn, body_en
        sz_pt = float(spec.get("table_size_pt", 10.5)) if role == "caption" else body_sz
        bold = False
        _ensure_ordered(ppr, "jc", PPR_ORDER).set(f"{W}val", "center" if role == "caption" else "both")
        ind = _ensure_ordered(ppr, "ind", PPR_ORDER)
        if role == "paragraph":
            txt_lead = _p_text(p).strip()
            no_indent = bool(re.match(r"^(?:式中|其中[，,:：]|注[:：]|注意[:：])", txt_lead))
            ch = 0.0 if no_indent else float(spec.get("first_line_indent_chars", 2.0))
            ind.set(f"{W}firstLineChars", str(int(round(ch * 100))))
            ind.set(f"{W}firstLine", str(int(round(ch * body_sz * 20))))
        else:
            ind.set(f"{W}firstLineChars", "0")
            ind.set(f"{W}firstLine", "0")
        sp = _ensure_ordered(ppr, "spacing", PPR_ORDER)
        sp.set(f"{W}before", str(int(round(float(spec.get("space_before_pt", 0.0)) * 20))))
        sp.set(f"{W}after", str(int(round(float(spec.get("space_after_pt", 0.0)) * 20))))
        if spec.get("line_spacing_type") == "exact":
            sp.set(f"{W}line", str(int(round(float(spec.get("line_spacing_val", 20.0)) * 20))))
            sp.set(f"{W}lineRule", "exact")
        else:
            sp.set(f"{W}line", str(int(round(float(spec.get("line_spacing_val", 1.5)) * 240))))
            sp.set(f"{W}lineRule", "auto")

    pr_rpr = _ensure_ordered(ppr, "rPr", PPR_ORDER)
    _set_rpr_from_spec(pr_rpr, fn_cn, fn_en, sz_pt, bold=bold)
    for r in p.findall(f"{W}r"):
        if r.find(f"{W}drawing") is not None:
            continue
        _set_rpr_from_spec(_ensure_first(r, "rPr"), fn_cn, fn_en, sz_pt, bold=bold)


def _apply_tbl_spec(tbl, spec: dict):
    if not spec or not spec.get("three_line_table", True):
        return
    tblPr = _ensure_first(tbl, "tblPr")
    _ensure_ordered(tblPr, "jc", TBLPR_ORDER).set(f"{W}val", "center")
    borders = _ensure_ordered(tblPr, "tblBorders", TBLPR_ORDER)
    _set_bdr(borders, "top", "single", 12)
    _set_bdr(borders, "left", "none")
    _set_bdr(borders, "bottom", "single", 12)
    for side in ("right", "insideH", "insideV"):
        _set_bdr(borders, side, "none")
    fn_cn = spec.get("body_font_cn", "SimSun")
    fn_en = spec.get("body_font_en", "Times New Roman")
    t_sz = float(spec.get("table_size_pt", 10.5))
    for r_idx, tr in enumerate(tbl.findall(f"{W}tr")):
        for tc in tr.findall(f"{W}tc"):
            tcPr = _ensure_first(tc, "tcPr")
            if r_idx == 0:
                _set_bdr(_ensure_ordered(tcPr, "tcBorders", TCPR_ORDER), "bottom", "single", 6)
            _ensure_ordered(tcPr, "vAlign", TCPR_ORDER).set(f"{W}val", "center")
            for p in tc.findall(f"{W}p"):
                ppr = _ensure_first(p, "pPr")
                ind = ppr.find(f"{W}ind")
                if ind is not None:
                    ppr.remove(ind)
                for r in p.findall(f"{W}r"):
                    _set_rpr_from_spec(_ensure_first(r, "rPr"), fn_cn, fn_en, t_sz, bold=(r_idx == 0))


def _apply_sect_margins(doc_root, spec: dict):
    if not spec:
        return
    for sect in doc_root.findall(f".//{W}sectPr"):
        pg_mar = _ensure_ordered(sect, "pgMar", SECTPR_ORDER)
        pg_mar.set(f"{W}top", str(int(round(float(spec.get("margin_top_cm", 2.54)) * 567))))
        pg_mar.set(f"{W}bottom", str(int(round(float(spec.get("margin_bottom_cm", 2.54)) * 567))))
        pg_mar.set(f"{W}left", str(int(round(float(spec.get("margin_left_cm", 3.17)) * 567))))
        pg_mar.set(f"{W}right", str(int(round(float(spec.get("margin_right_cm", 3.17)) * 567))))


def _resolve_style_ids(zin: zipfile.ZipFile) -> dict:
    ids = {"normal": "Normal", "h1": "Heading1", "h2": "Heading2", "h3": "Heading3", "caption": ""}
    meta = _load_style_meta(zin)
    for sid, info in meta.items():
        nm = (info.get("name") or "").lower()
        if sid.lower() in ("normal", "a") or nm in ("normal", "正文"):
            ids["normal"] = sid
        elif re.search(r"caption|题注", f"{sid} {nm}", re.I):
            ids["caption"] = sid
        else:
            m = re.search(r"(?:heading|标题)\s*([1-3])", f"{sid} {nm}", re.I)
            if m:
                ids[f"h{m.group(1)}"] = sid
    return ids


def _rewrite_docx_xml_atomic(docx_path: str, new_doc_root):
    abs_path = os.path.abspath(docx_path)
    tmp_path = f"{abs_path}.{os.getpid()}.tmp"
    xml_bytes = etree.tostring(new_doc_root, xml_declaration=True, encoding="UTF-8", standalone="yes")
    try:
        with zipfile.ZipFile(abs_path, "r") as zin, zipfile.ZipFile(tmp_path, "w") as zout:
            for item in zin.infolist():
                data = xml_bytes if item.filename == "word/document.xml" else zin.read(item.filename)
                info = zipfile.ZipInfo(item.filename, date_time=item.date_time)
                info.compress_type = item.compress_type
                info.external_attr = item.external_attr
                zout.writestr(info, data)
        os.replace(tmp_path, abs_path)
    except PermissionError as exc:
        raise PermissionError(f"LOCKED: 该 .docx 文件正被桌面 Word 或其他程序锁定占用，请先关闭 Word 窗口后重试保存 ({exc})") from exc
    finally:
        if os.path.exists(tmp_path):
            try:
                os.remove(tmp_path)
            except Exception:
                pass


def _replace_p_runs_preserving_props(p, new_text: str):
    ppr = p.find(f"{W}pPr")
    dom_rpr = None
    for r in p.findall(f"{W}r"):
        rpr = r.find(f"{W}rPr")
        if rpr is not None:
            dom_rpr = copy.deepcopy(rpr)
            break
    if dom_rpr is None and ppr is not None and ppr.find(f"{W}rPr") is not None:
        dom_rpr = copy.deepcopy(ppr.find(f"{W}rPr"))

    keep_bookmarks_start = [copy.deepcopy(el) for el in p if _local(el.tag) == "bookmarkStart"]
    keep_bookmarks_end = [copy.deepcopy(el) for el in p if _local(el.tag) == "bookmarkEnd"]
    for ch in list(p):
        if _local(ch.tag) != "pPr":
            p.remove(ch)

    for bm in keep_bookmarks_start:
        p.append(bm)
    lines = str(new_text).replace("\r\n", "\n").split("\n")
    r = etree.SubElement(p, f"{W}r")
    if dom_rpr is not None:
        r.append(dom_rpr)
    for li, ln in enumerate(lines):
        if li > 0:
            etree.SubElement(r, f"{W}br")
        tab_parts = ln.split("\t")
        for ti, seg in enumerate(tab_parts):
            if ti > 0:
                etree.SubElement(r, f"{W}tab")
            t = etree.SubElement(r, f"{W}t")
            if seg.startswith(" ") or seg.endswith(" ") or "  " in seg:
                t.set(f"{{{XML_NS}}}space", "preserve")
            t.text = seg
    for bm in keep_bookmarks_end:
        p.append(bm)


def _parse_pipe_table_text(pipe_text: str):
    raw_lines = [ln.strip() for ln in str(pipe_text or "").replace("\r\n", "\n").split("\n") if ln.strip()]
    rows = []
    for ln in raw_lines:
        if re.match(r"^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?$", ln):
            continue
        s = ln[1:] if ln.startswith("|") else ln
        s = s[:-1] if s.endswith("|") else s
        cells = [c.replace("\\|", "|").strip() for c in re.split(r"(?<!\\)\|", s)]
        rows.append(cells)
    return rows


def _make_new_paragraph(body, ref_idx: int, text: str, role: str, spec: dict, style_ids: dict):
    new_p = etree.Element(f"{W}p")
    children = list(body)
    ref_p = None
    if not spec:
        for cand in [children[ref_idx]] + children[max(0, ref_idx - 3):ref_idx + 4]:
            if _local(cand.tag) == "p" and cand.find(f"{W}pPr/{W}sectPr") is None and cand.find(f"{W}pPr/{W}outlineLvl") is None:
                ref_p = cand
                break
    if ref_p is not None and ref_p.find(f"{W}pPr") is not None:
        ppr = copy.deepcopy(ref_p.find(f"{W}pPr"))
        for bad in ppr.findall(f"{W}sectPr"):
            ppr.remove(bad)
        new_p.append(ppr)
        for r in ref_p.findall(f"{W}r"):
            if r.find(f"{W}rPr") is not None:
                r_el = etree.SubElement(new_p, f"{W}r")
                r_el.append(copy.deepcopy(r.find(f"{W}rPr")))
                break
    _replace_p_runs_preserving_props(new_p, text)
    if spec:
        _apply_role_spec_to_p(new_p, role or "paragraph", spec, style_ids)
    return new_p


def patch_docx(docx_path: str, payload: dict) -> dict:
    abs_path = os.path.abspath(docx_path)
    if not os.path.isfile(abs_path):
        raise FileNotFoundError(f"Word 文档不存在: {abs_path}")
    disk_hash = _sha1_bytes(Path(abs_path).read_bytes())
    expected = (payload.get("expectedHash") or "").strip()
    if expected and expected != disk_hash:
        return {"ok": False, "conflict": True, "diskHash": disk_hash, "error": "磁盘 .docx 已被外部或 AI 更新"}

    op = str(payload.get("op") or "update").strip()
    body_idx = int(payload.get("bodyIndex", -1))
    role = str(payload.get("role") or "").strip()
    spec = payload.get("spec") if isinstance(payload.get("spec"), dict) else None
    enforce_spec = bool(payload.get("enforceSpec", False))

    with zipfile.ZipFile(abs_path, "r") as zin:
        style_ids = _resolve_style_ids(zin)
        doc_root = _parse_xml_safe(_read_zip_capped(zin, "word/document.xml"))
    body = doc_root.find(f"{W}body")
    children = list(body)
    if body_idx < 0 or body_idx >= len(children):
        raise IndexError(f"无效的文档块索引: {body_idx}")
    target = children[body_idx]
    loc = _local(target.tag)
    if loc == "sectPr":
        raise ValueError("禁止修改或删除文档分节符 <w:sectPr>")

    if op == "insert_after":
        text = str(payload.get("text") or "在此输入新段落…")
        new_p = _make_new_paragraph(body, body_idx, text, role or "paragraph", spec, style_ids)
        body.insert(body_idx + 1, new_p)
    elif op == "delete":
        if target.find(f"{W}pPr/{W}sectPr") is not None:
            raise ValueError("该段落包含页面分节符（控制页眉/页边距），为保护排版已禁止删除")
        if target.find(f".//{W}bookmarkStart") is not None or target.find(f".//{W}bookmarkEnd") is not None:
            raise ValueError("该块含交叉引用书签标记，为防止交叉引用失效已禁止删除")
        if loc == "sdt" or _has_complex_inline(target) or (loc == "tbl" and _has_complex_table(target)):
            raise ValueError("该块含 Word 保护对象（公式/域代码/目录/图片/批注/合并表），Phase 1 禁止直接删除")
        body.remove(target)
    elif op == "update":
        if loc == "p":
            reason = _has_complex_inline(target)
            if reason:
                raise ValueError(f"受保护节点不可直接文本改写: {reason}")
            _replace_p_runs_preserving_props(target, str(payload.get("text") or ""))
            if spec and (enforce_spec or role):
                _apply_role_spec_to_p(target, role or "paragraph", spec, style_ids)
        elif loc == "tbl":
            tbl_reason = _has_complex_table(target)
            if tbl_reason:
                raise ValueError(f"受保护表格不可直接改写: {tbl_reason}")
            rows = payload.get("rows") if isinstance(payload.get("rows"), list) else _parse_pipe_table_text(payload.get("text") or "")
            trs = target.findall(f"{W}tr")
            if len(rows) != len(trs):
                raise ValueError(f"表格行数不匹配（原表 {len(trs)} 行，提交 {len(rows)} 行）；Phase 1 仅支持原地改写已有单元格内容")
            for r_i, tr in enumerate(trs):
                tcs = tr.findall(f"{W}tc")
                if len(rows[r_i]) != len(tcs):
                    raise ValueError(f"表格第 {r_i + 1} 行列数不匹配（原 {len(tcs)} 列，提交 {len(rows[r_i])} 列）")
            for r_i, tr in enumerate(trs):
                tcs = tr.findall(f"{W}tc")
                for c_i, tc in enumerate(tcs):
                    ps = tc.findall(f"{W}p")
                    if ps:
                        _replace_p_runs_preserving_props(ps[0], str(rows[r_i][c_i]))
            if spec and enforce_spec:
                _apply_tbl_spec(target, spec)
        else:
            raise ValueError(f"不支持修改该类型节点: {loc}")
    else:
        raise ValueError(f"未知操作类型: {op}")

    _rewrite_docx_xml_atomic(abs_path, doc_root)
    return parse_docx(abs_path)


def apply_spec_to_docx(docx_path: str, spec: dict, expected_hash: str = "") -> dict:
    abs_path = os.path.abspath(docx_path)
    if not os.path.isfile(abs_path):
        raise FileNotFoundError(f"Word 文档不存在: {abs_path}")
    if not isinstance(spec, dict) or not spec:
        raise ValueError("缺少有效的格式规范 spec")
    if expected_hash:
        disk_hash = _sha1_bytes(Path(abs_path).read_bytes())
        if disk_hash != expected_hash:
            return {"ok": False, "conflict": True, "diskHash": disk_hash, "error": "磁盘 .docx 已被外部或 AI 更新"}
    with zipfile.ZipFile(abs_path, "r") as zin:
        style_meta = _load_style_meta(zin)
        style_ids = _resolve_style_ids(zin)
        doc_root = _parse_xml_safe(_read_zip_capped(zin, "word/document.xml"))

    _apply_sect_margins(doc_root, spec)
    body = doc_root.find(f"{W}body")
    formatted_p = 0
    formatted_tbl = 0
    for child in list(body):
        loc = _local(child.tag)
        if loc == "tbl":
            if child.find(f".//{W}tbl") is None and child.find(f".//{M}oMathPara") is None and child.find(f".//{M}oMath") is None:
                _apply_tbl_spec(child, spec)
                formatted_tbl += 1
        elif loc == "p":
            if child.find(f".//{M}oMathPara") is not None:
                ppr = _ensure_first(child, "pPr")
                ind = _ensure_ordered(ppr, "ind", PPR_ORDER)
                ind.set(f"{W}firstLine", "0")
                ind.set(f"{W}firstLineChars", "0")
                continue
            if child.find(f".//{W}drawing") is not None and not _p_text(child).strip():
                ppr = _ensure_first(child, "pPr")
                ind = _ensure_ordered(ppr, "ind", PPR_ORDER)
                ind.set(f"{W}firstLine", "0")
                ind.set(f"{W}firstLineChars", "0")
                _ensure_ordered(ppr, "jc", PPR_ORDER).set(f"{W}val", "center")
                continue
            txt = _p_text(child).strip()
            if not txt or _has_complex_inline(child):
                continue
            lvl = _detect_heading_level(child, style_meta)
            has_num = child.find(f"{W}pPr/{W}numPr") is not None
            ps_el = child.find(f"{W}pPr/{W}pStyle")
            sid = ps_el.get(f"{W}val", "") if ps_el is not None else ""
            sname = style_meta.get(sid, {}).get("name", "") if sid else ""
            is_cap = bool(re.search(r"caption|题注", f"{sid} {sname}", re.I)) or bool(
                re.match(r"^(?:图|表)\s*[0-9A-Za-z]+[-—.][0-9A-Za-z]+", txt)
            )
            if lvl > 0:
                role = f"h{min(3, lvl)}"
            elif is_cap:
                role = "caption"
            elif has_num:
                role = "list"
            else:
                role = "paragraph"
            _apply_role_spec_to_p(child, role, spec, style_ids, preserve_style=True)
            formatted_p += 1

    _rewrite_docx_xml_atomic(abs_path, doc_root)
    res = parse_docx(abs_path)
    res["formattedParagraphs"] = formatted_p
    res["formattedTables"] = formatted_tbl
    return res


def extract_text(docx_path: str) -> dict:
    parsed = parse_docx(docx_path)
    return {"ok": True, "path": parsed["path"], "fileHash": parsed["fileHash"], "plainText": parsed["plainText"]}


def read_media(docx_path: str, rel_target: str) -> dict:
    abs_path = os.path.abspath(docx_path)
    if not os.path.isfile(abs_path):
        raise FileNotFoundError(f"Word 文档不存在: {abs_path}")
    clean = posixpath.normpath(str(rel_target or "").replace("\\", "/")).lstrip("/")
    if clean.startswith("word/"):
        clean = clean[5:]
    if not clean.startswith("media/") or ".." in clean.split("/"):
        raise ValueError(f"非法的 Word 内嵌媒体路径: {rel_target}")
    ext = Path(clean).suffix.lower()
    if ext not in IMAGE_MIME:
        raise ValueError(f"不支持预览的内嵌图片格式: {ext}")
    member = f"word/{clean}"
    with zipfile.ZipFile(abs_path, "r") as zin:
        if member not in zin.namelist():
            raise FileNotFoundError(f"Word 内嵌图片不存在: {member}")
        raw = _read_zip_capped(zin, member, MAX_MEDIA_BYTES)
    return {"ok": True, "mime": IMAGE_MIME[ext], "ext": ext, "base64": base64.b64encode(raw).decode("ascii")}


if __name__ == "__main__":
    try:
        cmd = sys.argv[1] if len(sys.argv) > 1 else ""
        if cmd == "parse":
            out = parse_docx(sys.argv[2])
        elif cmd == "patch":
            payload = json.loads(sys.stdin.read() or "{}")
            out = patch_docx(sys.argv[2], payload)
        elif cmd == "extract-spec":
            out = extract_spec_from_docx(sys.argv[2])
        elif cmd == "apply-spec":
            payload = json.loads(sys.stdin.read() or "{}")
            out = apply_spec_to_docx(sys.argv[2], payload.get("spec") or payload, str(payload.get("expectedHash") or ""))
        elif cmd == "extract-text":
            out = extract_text(sys.argv[2])
        elif cmd == "read-media":
            out = read_media(sys.argv[2], sys.argv[3] if len(sys.argv) > 3 else "")
        else:
            raise ValueError(f"Unknown command: {cmd}")
        print(json.dumps(out, ensure_ascii=False))
    except PermissionError as exc:
        print(json.dumps({"ok": False, "locked": True, "error": str(exc)}, ensure_ascii=False))
        sys.exit(2)
    except Exception as exc:
        print(json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False))
        sys.exit(1)
