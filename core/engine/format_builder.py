# -*- coding: utf-8 -*-
"""Format spec parser and Pandoc reference.docx builder (lxml + Pandoc 3.x)."""

import copy
import io
import json
import os
import re
import subprocess
import sys
import zipfile
from lxml import etree

W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
R_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
XML_NS = "http://www.w3.org/XML/1998/namespace"
W = f"{{{W_NS}}}"

CN_FONT_SIZES = {
    "初号": 42.0, "小初": 36.0, "一号": 26.0, "小一": 24.0,
    "二号": 22.0, "小二": 18.0, "三号": 16.0, "小三": 15.0,
    "四号": 14.0, "小四": 12.0, "五号": 10.5, "小五": 9.0,
    "六号": 7.5, "小六": 6.5, "七号": 5.5, "八号": 5.0,
}

CN_FONT_MAP = {
    "宋体": "SimSun", "新宋体": "NSimSun", "黑体": "SimHei",
    "仿宋": "FangSong", "仿宋_GB2312": "FangSong_GB2312",
    "楷体": "KaiTi", "楷体_GB2312": "KaiTi_GB2312",
    "微软雅黑": "Microsoft YaHei", "华文中宋": "STZhongsong",
    "华文宋体": "STSong", "华文楷体": "STKaiti", "等线": "DengXian",
}

DEFAULT_SPEC = {
    "id": "cn-thesis",
    "name": "通用中文学位论文（1.5倍行距）",
    "description": "A4、小四宋体+Times New Roman、1.5倍行距、首行缩进2字符、黑体三/四/小四标题、三线表与居中页码",
    "kind": "spec",
    "margin_top_cm": 2.54,
    "margin_bottom_cm": 2.54,
    "margin_left_cm": 3.17,
    "margin_right_cm": 3.17,
    "body_font_cn": "SimSun",
    "body_font_en": "Times New Roman",
    "body_size_pt": 12.0,
    "line_spacing_type": "multiple",
    "line_spacing_val": 1.5,
    "first_line_indent_chars": 2.0,
    "space_before_pt": 0.0,
    "space_after_pt": 0.0,
    "h1": {"font_cn": "SimHei", "font_en": "Times New Roman", "size_pt": 16.0, "bold": True, "align": "center", "space_before_pt": 18.0, "space_after_pt": 12.0},
    "h2": {"font_cn": "SimHei", "font_en": "Times New Roman", "size_pt": 14.0, "bold": True, "align": "left", "space_before_pt": 12.0, "space_after_pt": 6.0},
    "h3": {"font_cn": "SimHei", "font_en": "Times New Roman", "size_pt": 12.0, "bold": True, "align": "left", "space_before_pt": 6.0, "space_after_pt": 4.0},
    "three_line_table": True,
    "table_size_pt": 10.5,
    "page_number": True,
    "header_text": "",
}

BUILTIN_PRESETS = [
    DEFAULT_SPEC,
    {
        **copy.deepcopy(DEFAULT_SPEC),
        "id": "cn-thesis-20pt",
        "name": "工科硕论紧凑版（固定值20磅）",
        "description": "A4、上下左右2.5cm、小四宋体+Times New Roman、固定值20磅行距、首行缩进2字符、三线表",
        "margin_top_cm": 2.5,
        "margin_bottom_cm": 2.5,
        "margin_left_cm": 2.5,
        "margin_right_cm": 2.5,
        "line_spacing_type": "exact",
        "line_spacing_val": 20.0,
    },
    {
        **copy.deepcopy(DEFAULT_SPEC),
        "id": "clean-report",
        "name": "科研汇报 / 简洁文档",
        "description": "A4、微软雅黑+Calibri、1.25倍行距、无首行缩进、段后6磅、三线表",
        "margin_top_cm": 2.2,
        "margin_bottom_cm": 2.2,
        "margin_left_cm": 2.4,
        "margin_right_cm": 2.4,
        "body_font_cn": "Microsoft YaHei",
        "body_font_en": "Calibri",
        "body_size_pt": 10.5,
        "line_spacing_type": "multiple",
        "line_spacing_val": 1.25,
        "first_line_indent_chars": 0.0,
        "space_after_pt": 6.0,
        "h1": {"font_cn": "Microsoft YaHei", "font_en": "Calibri", "size_pt": 16.0, "bold": True, "align": "left", "space_before_pt": 14.0, "space_after_pt": 8.0},
        "h2": {"font_cn": "Microsoft YaHei", "font_en": "Calibri", "size_pt": 13.0, "bold": True, "align": "left", "space_before_pt": 10.0, "space_after_pt": 6.0},
        "h3": {"font_cn": "Microsoft YaHei", "font_en": "Calibri", "size_pt": 11.5, "bold": True, "align": "left", "space_before_pt": 6.0, "space_after_pt": 4.0},
    },
]


def _extract_font_cn(text):
    for label, internal in sorted(CN_FONT_MAP.items(), key=lambda kv: -len(kv[0])):
        if label in text or internal.lower() in text.lower():
            return internal
    return None


def _extract_font_en(text):
    for fn in ["Times New Roman", "Calibri", "Arial", "Cambria", "Georgia", "Consolas"]:
        if fn.lower() in text.lower():
            return fn
    return None


def _extract_size_pt(text):
    for label in sorted(CN_FONT_SIZES.keys(), key=len, reverse=True):
        if label in text:
            return CN_FONT_SIZES[label]
    m = re.search(r"(\d+(?:\.\d+)?)\s*(?:pt|磅)", text, re.I)
    if m:
        val = float(m.group(1))
        if 5.0 <= val <= 48.0:
            return val
    return None


def _apply_heading_line(spec, key, line, notes, label):
    h = spec[key]
    fn_cn = _extract_font_cn(line)
    if fn_cn:
        h["font_cn"] = fn_cn
    fn_en = _extract_font_en(line)
    if fn_en:
        h["font_en"] = fn_en
    sz = _extract_size_pt(line)
    if sz:
        h["size_pt"] = sz
    if "居中" in line:
        h["align"] = "center"
    elif "左对齐" in line or "居左" in line:
        h["align"] = "left"
    elif "右对齐" in line:
        h["align"] = "right"
    if "不加粗" in line:
        h["bold"] = False
    elif "加粗" in line or "粗体" in line:
        h["bold"] = True
    m_b = re.search(r"段前\s*(\d+(?:\.\d+)?)\s*(?:磅|pt|行)", line, re.I)
    if m_b:
        v = float(m_b.group(1))
        h["space_before_pt"] = v * 12.0 if "行" in m_b.group(0) else v
    m_a = re.search(r"段后\s*(\d+(?:\.\d+)?)\s*(?:磅|pt|行)", line, re.I)
    if m_a:
        v = float(m_a.group(1))
        h["space_after_pt"] = v * 12.0 if "行" in m_a.group(0) else v
    notes.append(f"{label}: {h['font_cn']} {h['size_pt']}pt {'加粗' if h['bold'] else '常规'} {h['align']}")


def parse_format_spec_text(raw_text):
    spec = copy.deepcopy(DEFAULT_SPEC)
    notes = []
    txt = (raw_text or "").strip()
    if not txt:
        return {"spec": spec, "matched_notes": ["未输入文本，使用默认硕博论文参数"]}

    if txt.startswith("{"):
        try:
            obj = json.loads(txt)
            if isinstance(obj, dict):
                for k, v in obj.items():
                    if k in ("h1", "h2", "h3") and isinstance(v, dict):
                        spec[k].update(v)
                    elif k in spec:
                        spec[k] = v
                return {"spec": spec, "matched_notes": ["已按 JSON 配置直接导入"]}
        except Exception:
            pass

    lines = [ln.strip() for ln in re.split(r"[\r\n；;]+", txt) if ln.strip()]
    for line in lines:
        if re.search(r"(一级标题|1级标题|章标题|第[一1]级|H1|Heading\s*1)", line, re.I):
            _apply_heading_line(spec, "h1", line, notes, "一级标题")
            continue
        if re.search(r"(二级标题|2级标题|节标题|第[二2]级|H2|Heading\s*2)", line, re.I):
            _apply_heading_line(spec, "h2", line, notes, "二级标题")
            continue
        if re.search(r"(三级标题|3级标题|条标题|第[三3]级|H3|Heading\s*3)", line, re.I):
            _apply_heading_line(spec, "h3", line, notes, "三级标题")
            continue

        if "边距" in line or re.search(r"上\s*\d+(?:\.\d+)?\s*(?:cm|厘米)", line, re.I):
            m_tb = re.search(r"上下\s*(?:各|为)?\s*(\d+(?:\.\d+)?)\s*(?:cm|厘米)", line, re.I)
            m_lr = re.search(r"左右\s*(?:各|为)?\s*(\d+(?:\.\d+)?)\s*(?:cm|厘米)", line, re.I)
            if m_tb:
                spec["margin_top_cm"] = spec["margin_bottom_cm"] = float(m_tb.group(1))
            if m_lr:
                spec["margin_left_cm"] = spec["margin_right_cm"] = float(m_lr.group(1))
            for side, key in [("上", "margin_top_cm"), ("下", "margin_bottom_cm"), ("左", "margin_left_cm"), ("右", "margin_right_cm")]:
                ms = re.search(rf"{side}(?:边距)?\s*(?:为|:|：)?\s*(\d+(?:\.\d+)?)\s*(?:cm|厘米)", line, re.I)
                if ms:
                    spec[key] = float(ms.group(1))
            if not (m_tb or m_lr) and "上下左右" in line:
                ma = re.search(r"(\d+(?:\.\d+)?)\s*(?:cm|厘米)", line, re.I)
                if ma:
                    v = float(ma.group(1))
                    spec["margin_top_cm"] = spec["margin_bottom_cm"] = spec["margin_left_cm"] = spec["margin_right_cm"] = v
            notes.append(f"页边距: 上{spec['margin_top_cm']} 下{spec['margin_bottom_cm']} 左{spec['margin_left_cm']} 右{spec['margin_right_cm']} cm")

        if any(k in line for k in ["正文", "行距", "缩进", "字体", "字号", "段落"]):
            fn_cn = _extract_font_cn(line)
            if fn_cn and "正文" in line or (fn_cn and "表" not in line and "页眉" not in line):
                spec["body_font_cn"] = fn_cn
                notes.append(f"正文中文字体: {fn_cn}")
            fn_en = _extract_font_en(line)
            if fn_en:
                spec["body_font_en"] = fn_en
                notes.append(f"正文西文字体: {fn_en}")
            if "正文" in line or ("表" not in line and "行距" not in line and "段前" not in line and "段后" not in line):
                sz = _extract_size_pt(line)
                if sz:
                    spec["body_size_pt"] = sz
                    notes.append(f"正文字号: {sz}pt")

        m_exact = re.search(r"(?:固定值|行距)\s*(?:为)?\s*(\d+(?:\.\d+)?)\s*(?:磅|pt)", line, re.I)
        m_mult = re.search(r"(\d+(?:\.\d+)?)\s*倍行距|单倍行距", line)
        if m_exact:
            spec["line_spacing_type"] = "exact"
            spec["line_spacing_val"] = float(m_exact.group(1))
            notes.append(f"行距: 固定值 {spec['line_spacing_val']} 磅")
        elif m_mult:
            spec["line_spacing_type"] = "multiple"
            spec["line_spacing_val"] = 1.0 if "单倍" in m_mult.group(0) else float(m_mult.group(1))
            notes.append(f"行距: {spec['line_spacing_val']} 倍")

        if "无首行缩进" in line or "不缩进" in line:
            spec["first_line_indent_chars"] = 0.0
            notes.append("首行缩进: 无")
        else:
            mi = re.search(r"首行缩进\s*(\d+(?:\.\d+)?)\s*(?:字符|个字符|汉字|格)", line)
            if mi:
                spec["first_line_indent_chars"] = float(mi.group(1))
                notes.append(f"首行缩进: {spec['first_line_indent_chars']} 字符")

        if "三线表" in line:
            spec["three_line_table"] = "不用三线表" not in line and "非三线表" not in line
            notes.append(f"三线表: {'开启' if spec['three_line_table'] else '关闭'}")
        if "表" in line and ("字号" in line or _extract_size_pt(line)):
            tsz = _extract_size_pt(line)
            if tsz:
                spec["table_size_pt"] = tsz
                notes.append(f"表格字号: {tsz}pt")
        if "页码" in line:
            spec["page_number"] = "无页码" not in line and "不显示页码" not in line
            notes.append(f"页码: {'显示' if spec['page_number'] else '隐藏'}")
        mh = re.search(r"页眉(?:文字|内容)?\s*(?:为|:|：)\s*([^\s，,；;]+)", line)
        if mh:
            spec["header_text"] = mh.group(1).strip("\"'“”")
            notes.append(f"页眉: {spec['header_text']}")

    return {"spec": spec, "matched_notes": notes or ["已载入默认论文参数，可在下方微调"]}


def _cm_to_twips(cm):
    return str(int(round(float(cm) * 566.9291339)))


def _pt_to_twips(pt):
    return str(int(round(float(pt) * 20.0)))


def _pt_to_half_pt(pt):
    return str(int(round(float(pt) * 2.0)))


def _ensure_child(parent, tag):
    el = parent.find(f"{W}{tag}")
    if el is None:
        el = etree.SubElement(parent, f"{W}{tag}")
    return el


def _set_run_props(style_el, font_cn, font_en, size_pt, bold=None, color="000000"):
    rPr = _ensure_child(style_el, "rPr")
    rFonts = _ensure_child(rPr, "rFonts")
    for attr in ("asciiTheme", "hAnsiTheme", "eastAsiaTheme", "cstheme"):
        rFonts.attrib.pop(f"{W}{attr}", None)
    rFonts.set(f"{W}ascii", font_en)
    rFonts.set(f"{W}hAnsi", font_en)
    rFonts.set(f"{W}cs", font_en)
    rFonts.set(f"{W}eastAsia", font_cn)

    hp = _pt_to_half_pt(size_pt)
    _ensure_child(rPr, "sz").set(f"{W}val", hp)
    _ensure_child(rPr, "szCs").set(f"{W}val", hp)
    if color:
        col = _ensure_child(rPr, "color")
        col.attrib.pop(f"{W}themeColor", None)
        col.attrib.pop(f"{W}themeShade", None)
        col.set(f"{W}val", color)

    for btag in ("b", "bCs"):
        el = rPr.find(f"{W}{btag}")
        if bold is True:
            if el is None:
                el = etree.SubElement(rPr, f"{W}{btag}")
            el.attrib.pop(f"{W}val", None)
        elif bold is False:
            if el is None:
                el = etree.SubElement(rPr, f"{W}{btag}")
            el.set(f"{W}val", "0")


def _set_para_props(style_el, spacing_type, spacing_val, before_pt=0, after_pt=0, indent_chars=0, align=None, size_pt=12.0):
    pPr = _ensure_child(style_el, "pPr")
    sp = _ensure_child(pPr, "spacing")
    sp.set(f"{W}before", _pt_to_twips(before_pt))
    sp.set(f"{W}after", _pt_to_twips(after_pt))
    if spacing_type == "exact":
        sp.set(f"{W}line", _pt_to_twips(spacing_val))
        sp.set(f"{W}lineRule", "exact")
    else:
        sp.set(f"{W}line", str(int(round(float(spacing_val) * 240.0))))
        sp.set(f"{W}lineRule", "auto")

    ind = pPr.find(f"{W}ind")
    if indent_chars and float(indent_chars) > 0:
        if ind is None:
            ind = etree.SubElement(pPr, f"{W}ind")
        ind.set(f"{W}firstLineChars", str(int(round(float(indent_chars) * 100))))
        ind.set(f"{W}firstLine", _pt_to_twips(float(indent_chars) * float(size_pt)))
    elif ind is not None:
        ind.attrib.pop(f"{W}firstLineChars", None)
        ind.attrib.pop(f"{W}firstLine", None)

    if align in ("left", "center", "right", "both"):
        _ensure_child(pPr, "jc").set(f"{W}val", align)


def _patch_styles_xml(xml_bytes, spec):
    root = etree.fromstring(xml_bytes)
    doc_def = root.find(f"{W}docDefaults")
    if doc_def is not None:
        rPrDef = doc_def.find(f"{W}rPrDefault")
        if rPrDef is not None:
            _set_run_props(rPrDef, spec["body_font_cn"], spec["body_font_en"], spec["body_size_pt"], bold=False)

    styles_by_id = {s.get(f"{W}styleId"): s for s in root.findall(f"{W}style")}
    sp_type = spec.get("line_spacing_type", "multiple")
    sp_val = spec.get("line_spacing_val", 1.5)
    body_sz = spec.get("body_size_pt", 12.0)
    indent = spec.get("first_line_indent_chars", 2.0)

    for sid in ("Normal", "BodyText", "FirstParagraph"):
        st = styles_by_id.get(sid)
        if st is not None:
            _set_run_props(st, spec["body_font_cn"], spec["body_font_en"], body_sz, bold=False)
            _set_para_props(
                st, sp_type, sp_val,
                before_pt=spec.get("space_before_pt", 0.0),
                after_pt=spec.get("space_after_pt", 0.0),
                indent_chars=indent if sid != "Normal" else 0.0,
                align="both",
                size_pt=body_sz,
            )

    for sid, hkey in [("Heading1", "h1"), ("Heading2", "h2"), ("Heading3", "h3")]:
        st = styles_by_id.get(sid)
        hc = spec.get(hkey)
        if st is not None and hc:
            _set_run_props(st, hc["font_cn"], hc["font_en"], hc["size_pt"], bold=hc.get("bold", True))
            _set_para_props(
                st, sp_type, sp_val,
                before_pt=hc.get("space_before_pt", 12.0),
                after_pt=hc.get("space_after_pt", 6.0),
                indent_chars=0.0,
                align=hc.get("align", "left"),
                size_pt=hc["size_pt"],
            )

    for cap_id in ("ImageCaption", "TableCaption", "CaptionedFigure", "Caption"):
        st = styles_by_id.get(cap_id)
        if st is not None:
            _set_run_props(st, spec["body_font_cn"], spec["body_font_en"], spec.get("table_size_pt", 10.5), bold=False)
            _set_para_props(st, "multiple", 1.15, before_pt=4.0, after_pt=4.0, indent_chars=0.0, align="center", size_pt=10.5)

    return etree.tostring(root, xml_declaration=True, encoding="UTF-8", standalone="yes")


def _patch_document_xml(xml_bytes, spec):
    root = etree.fromstring(xml_bytes)
    body = root.find(f"{W}body")
    if body is None:
        return xml_bytes
    sectPr = body.find(f"{W}sectPr")
    if sectPr is None:
        sectPr = etree.SubElement(body, f"{W}sectPr")

    pgSz = _ensure_child(sectPr, "pgSz")
    pgSz.set(f"{W}w", "11906")
    pgSz.set(f"{W}h", "16838")

    pgMar = _ensure_child(sectPr, "pgMar")
    pgMar.set(f"{W}top", _cm_to_twips(spec.get("margin_top_cm", 2.54)))
    pgMar.set(f"{W}bottom", _cm_to_twips(spec.get("margin_bottom_cm", 2.54)))
    pgMar.set(f"{W}left", _cm_to_twips(spec.get("margin_left_cm", 3.17)))
    pgMar.set(f"{W}right", _cm_to_twips(spec.get("margin_right_cm", 3.17)))
    pgMar.set(f"{W}header", "851")
    pgMar.set(f"{W}footer", "992")
    pgMar.set(f"{W}gutter", "0")

    return etree.tostring(root, xml_declaration=True, encoding="UTF-8", standalone="yes")


def _make_footer_xml(spec):
    fn_en = spec.get("body_font_en", "Times New Roman")
    return (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        f'<w:ftr xmlns:w="{W_NS}">'
        '<w:p><w:pPr><w:jc w:val="center"/></w:pPr>'
        f'<w:r><w:rPr><w:rFonts w:ascii="{fn_en}" w:hAnsi="{fn_en}"/><w:sz w:val="18"/></w:rPr>'
        '<w:fldChar w:fldCharType="begin"/></w:r>'
        f'<w:r><w:rPr><w:rFonts w:ascii="{fn_en}" w:hAnsi="{fn_en}"/><w:sz w:val="18"/></w:rPr>'
        '<w:instrText xml:space="preserve"> PAGE </w:instrText></w:r>'
        f'<w:r><w:rPr><w:rFonts w:ascii="{fn_en}" w:hAnsi="{fn_en}"/><w:sz w:val="18"/></w:rPr>'
        '<w:fldChar w:fldCharType="separate"/></w:r>'
        f'<w:r><w:rPr><w:rFonts w:ascii="{fn_en}" w:hAnsi="{fn_en}"/><w:sz w:val="18"/></w:rPr>'
        '<w:t>1</w:t></w:r>'
        '<w:r><w:fldChar w:fldCharType="end"/></w:r></w:p></w:ftr>'
    ).encode("utf-8")


def _make_header_xml(spec):
    text = (spec.get("header_text") or "").replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
    fn_cn = spec.get("body_font_cn", "SimSun")
    fn_en = spec.get("body_font_en", "Times New Roman")
    border = '<w:pBdr><w:bottom w:val="single" w:sz="4" w:space="1" w:color="444444"/></w:pBdr>' if text else ""
    return (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        f'<w:hdr xmlns:w="{W_NS}">'
        f'<w:p><w:pPr><w:jc w:val="center"/>{border}</w:pPr>'
        f'<w:r><w:rPr><w:rFonts w:ascii="{fn_en}" w:hAnsi="{fn_en}" w:eastAsia="{fn_cn}"/>'
        f'<w:sz w:val="18"/><w:szCs w:val="18"/></w:rPr><w:t>{text}</w:t></w:r></w:p></w:hdr>'
    ).encode("utf-8")


def build_reference_docx(spec, output_docx):
    base = subprocess.check_output(["pandoc", "--print-default-data-file", "reference.docx"])
    os.makedirs(os.path.dirname(os.path.abspath(output_docx)), exist_ok=True)
    with zipfile.ZipFile(io.BytesIO(base), "r") as zin, zipfile.ZipFile(output_docx, "w", zipfile.ZIP_DEFLATED) as zout:
        names = set(zin.namelist())
        for item in zin.infolist():
            data = zin.read(item.filename)
            if item.filename == "word/styles.xml":
                data = _patch_styles_xml(data, spec)
            elif item.filename == "word/document.xml":
                data = _patch_document_xml(data, spec)
            elif item.filename == "word/footer1.xml" and spec.get("page_number", True):
                data = _make_footer_xml(spec)
            elif item.filename == "word/header1.xml" and spec.get("header_text"):
                data = _make_header_xml(spec)
            zout.writestr(item, data)
    return output_docx


def init_builtin_presets(presets_dir):
    os.makedirs(presets_dir, exist_ok=True)
    for preset in BUILTIN_PRESETS:
        pid = preset["id"]
        json_path = os.path.join(presets_dir, f"{pid}.json")
        docx_path = os.path.join(presets_dir, f"{pid}.docx")
        if not os.path.exists(json_path):
            with open(json_path, "w", encoding="utf-8") as f:
                json.dump(preset, f, ensure_ascii=False, indent=2)
        if not os.path.exists(docx_path):
            build_reference_docx(preset, docx_path)


if __name__ == "__main__":
    cmd = sys.argv[1] if len(sys.argv) > 1 else ""
    if cmd == "init-presets":
        init_builtin_presets(sys.argv[2])
        print(json.dumps({"ok": True}))
    elif cmd == "parse-text":
        raw = sys.stdin.read()
        print(json.dumps(parse_format_spec_text(raw), ensure_ascii=False))
    elif cmd == "build-preset":
        spec = json.loads(sys.stdin.read())
        out_docx = sys.argv[2]
        build_reference_docx(spec, out_docx)
        print(json.dumps({"ok": True, "docx": out_docx}, ensure_ascii=False))
    else:
        print(json.dumps({"error": f"unknown command: {cmd}"}))
        sys.exit(1)
