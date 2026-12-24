# -*- coding: utf-8 -*-
"""Markdown -> Pandoc(.docx) -> OOXML polish -> Isolated Word COM(.pdf) -> PyMuPDF PNG pages."""

import glob
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import zipfile
from pathlib import Path
from lxml import etree

W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
M_NS = "http://schemas.openxmlformats.org/officeDocument/2006/math"
W = f"{{{W_NS}}}"
M = f"{{{M_NS}}}"


def _ensure(parent, tag):
    el = parent.find(f"{W}{tag}")
    if el is None:
        el = etree.SubElement(parent, f"{W}{tag}")
    return el


def _set_border(parent, side, val, sz=None, color="000000"):
    b = _ensure(parent, side)
    b.set(f"{W}val", val)
    if sz is not None:
        b.set(f"{W}sz", str(sz))
        b.set(f"{W}space", "0")
        b.set(f"{W}color", color)
    else:
        for k in ("sz", "space", "color"):
            b.attrib.pop(f"{W}{k}", None)


def _style_three_line_table(tbl, spec):
    tblPr = _ensure(tbl, "tblPr")
    _ensure(tblPr, "jc").set(f"{W}val", "center")
    tblW = _ensure(tblPr, "tblW")
    tblW.set(f"{W}w", "5000")
    tblW.set(f"{W}type", "pct")

    borders = _ensure(tblPr, "tblBorders")
    _set_border(borders, "top", "single", 12)
    _set_border(borders, "bottom", "single", 12)
    for side in ("left", "right", "insideH", "insideV"):
        _set_border(borders, side, "none")

    t_sz = str(int(round(float(spec.get("table_size_pt", 10.5)) * 2.0)))
    fn_cn = spec.get("body_font_cn", "SimSun")
    fn_en = spec.get("body_font_en", "Times New Roman")

    rows = tbl.findall(f"{W}tr")
    for r_idx, tr in enumerate(rows):
        for tc in tr.findall(f"{W}tc"):
            tcPr = _ensure(tc, "tcPr")
            _ensure(tcPr, "vAlign").set(f"{W}val", "center")
            if r_idx == 0:
                tcBdr = _ensure(tcPr, "tcBorders")
                _set_border(tcBdr, "bottom", "single", 6)
            for p in tc.findall(f"{W}p"):
                pPr = _ensure(p, "pPr")
                ind = pPr.find(f"{W}ind")
                if ind is not None:
                    pPr.remove(ind)
                sp = _ensure(pPr, "spacing")
                sp.set(f"{W}before", "40")
                sp.set(f"{W}after", "40")
                sp.set(f"{W}line", "276")
                sp.set(f"{W}lineRule", "auto")
                for r in p.findall(f"{W}r"):
                    rPr = _ensure(r, "rPr")
                    rf = _ensure(rPr, "rFonts")
                    rf.set(f"{W}ascii", fn_en)
                    rf.set(f"{W}hAnsi", fn_en)
                    rf.set(f"{W}eastAsia", fn_cn)
                    _ensure(rPr, "sz").set(f"{W}val", t_sz)
                    _ensure(rPr, "szCs").set(f"{W}val", t_sz)
                    if r_idx == 0:
                        _ensure(rPr, "b")


def _polish_generated_docx(docx_path, spec):
    if not spec or spec.get("kind") == "docx":
        return
    tmp_path = f"{docx_path}.{os.getpid()}.tmp"
    try:
        with zipfile.ZipFile(docx_path, "r") as zin, zipfile.ZipFile(tmp_path, "w", zipfile.ZIP_DEFLATED) as zout:
            for item in zin.infolist():
                data = zin.read(item.filename)
                if item.filename == "word/document.xml":
                    root = etree.fromstring(data)
                    if spec.get("three_line_table", True):
                        for tbl in root.findall(f".//{W}tbl"):
                            _style_three_line_table(tbl, spec)
                    for p in root.findall(f".//{W}body/{W}p"):
                        has_media = p.find(f".//{W}drawing") is not None or p.find(f".//{M}oMathPara") is not None
                        if has_media:
                            pPr = _ensure(p, "pPr")
                            ind = _ensure(pPr, "ind")
                            ind.set(f"{W}firstLine", "0")
                            ind.set(f"{W}firstLineChars", "0")
                            if p.find(f".//{W}drawing") is not None:
                                _ensure(pPr, "jc").set(f"{W}val", "center")
                    data = etree.tostring(root, xml_declaration=True, encoding="UTF-8", standalone="yes")
                zout.writestr(item, data)
        os.replace(tmp_path, docx_path)
    finally:
        if os.path.exists(tmp_path):
            try: os.remove(tmp_path)
            except Exception: pass


def _run_pandoc(md_path, reference_docx, out_docx):
    md_dir = os.path.dirname(os.path.abspath(md_path))
    is_tex = Path(md_path).suffix.lower() == ".tex"
    res_paths = [
        md_dir,
        os.path.join(md_dir, "images"),
        os.path.join(md_dir, "assets"),
        os.path.join(md_dir, "figs"),
        os.path.join(md_dir, "figures"),
    ]
    resource_arg = os.pathsep.join([p for p in res_paths if os.path.isdir(p)] or [md_dir])
    from_fmt = "latex" if is_tex else "markdown+tex_math_dollars+tex_math_single_backslash+pipe_tables+grid_tables+fenced_code_blocks+footnotes+raw_tex"
    cmd = [
        "pandoc",
        os.path.abspath(md_path),
        "-f", from_fmt,
        "-t", "docx",
        "--resource-path", resource_arg,
        "-o", os.path.abspath(out_docx),
    ]
    if reference_docx and os.path.isfile(reference_docx):
        cmd.extend(["--reference-doc", os.path.abspath(reference_docx)])
    proc = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=90)
    if proc.returncode != 0:
        raise RuntimeError(f"Pandoc 转换失败: {proc.stderr.strip() or proc.stdout.strip()}")


def _run_custom_builder(md_path, out_docx, spec):
    builder = os.path.expandvars(spec.get("builder_script") or "")
    py_exe = os.path.expandvars(spec.get("builder_python") or "") or sys.executable
    if not builder or not os.path.isfile(builder):
        raise RuntimeError(f"未找到外部论文构建脚本: {builder}（如已换设备，可改选通用预设或更新预设内路径）")
    if not os.path.isfile(py_exe):
        py_exe = sys.executable
    env = os.environ.copy()
    env["PYTHONUTF8"] = "1"
    env["PYTHONIOENCODING"] = "utf-8"
    cmd = [py_exe, builder, "--md", os.path.abspath(md_path), "--out", os.path.abspath(out_docx)]
    proc = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace", env=env)
    if proc.returncode != 0 or not os.path.isfile(out_docx):
        raise RuntimeError(f"外部自定义构建器执行失败: {(proc.stderr or proc.stdout).strip()[-400:]}")


def _docx_to_pdf_via_word(docx_path, pdf_path, spec):
    import pythoncom
    import win32com.client

    pythoncom.CoInitialize()
    word = None
    doc = None
    try:
        word = win32com.client.DispatchEx("Word.Application")
        word.Visible = False
        word.DisplayAlerts = 0
        try:
            word.AutomationSecurity = 3  # msoAutomationSecurityForceDisable
        except Exception:
            pass
        try:
            word.Options.ConfirmConversions = False
        except Exception:
            pass

        need_hf = bool(
            spec and spec.get("kind") != "docx" and not spec.get("builder_script")
            and (spec.get("page_number") or spec.get("header_text"))
        )
        doc = word.Documents.Open(
            os.path.abspath(docx_path),
            ConfirmConversions=False,
            ReadOnly=not need_hf,
            AddToRecentFiles=False,
        )

        if need_hf:
            try:
                sec = doc.Sections(1)
                if spec.get("page_number"):
                    ftr = sec.Footers(1)
                    if not ftr.Range.Text.strip():
                        ftr.PageNumbers.Add(PageNumberAlignment=1, FirstPage=True)
                header_txt = (spec.get("header_text") or "").strip()
                if header_txt:
                    hdr = sec.Headers(1)
                    hdr.Range.Text = header_txt
                    hdr.Range.ParagraphFormat.Alignment = 1
                    hdr.Range.Font.NameFarEast = spec.get("body_font_cn", "SimSun")
                    hdr.Range.Font.NameAscii = spec.get("body_font_en", "Times New Roman")
                    hdr.Range.Font.Size = 9
                doc.Fields.Update()
                doc.Save()
            except Exception:
                pass

        doc.ExportAsFixedFormat(
            OutputFileName=os.path.abspath(pdf_path),
            ExportFormat=17,  # wdExportFormatPDF
            OpenAfterExport=False,
            OptimizeFor=0,
            CreateBookmarks=1,
        )
    finally:
        if doc is not None:
            try:
                doc.Close(SaveChanges=0)
            except Exception:
                pass
        if word is not None:
            try:
                word.Quit(SaveChanges=0)
            except Exception:
                pass
        pythoncom.CoUninitialize()


def _pdf_to_pngs(pdf_path, out_dir, dpi=150):
    import fitz

    for old in glob.glob(os.path.join(out_dir, "page_*.png")):
        try:
            os.remove(old)
        except Exception:
            pass

    doc = fitz.open(pdf_path)
    pages = []
    safe_dpi = max(72.0, min(600.0, float(dpi or 150)))
    scale = safe_dpi / 72.0
    mat = fitz.Matrix(scale, scale)
    try:
        for i, page in enumerate(doc):
            pix = page.get_pixmap(matrix=mat, alpha=False)
            fname = f"page_{i + 1:03d}.png"
            pix.save(os.path.join(out_dir, fname))
            pages.append({"page": i + 1, "file": fname, "width": pix.width, "height": pix.height})
    finally:
        doc.close()
    return pages


def _find_soffice():
    env_bin = os.environ.get("MD_WORD_PREVIEW_SOFFICE", "").strip()
    candidates = [env_bin, "soffice", "libreoffice"]
    if sys.platform == "darwin":
        candidates.append("/Applications/LibreOffice.app/Contents/MacOS/soffice")
    elif sys.platform == "win32":
        candidates.extend([
            r"C:\Program Files\LibreOffice\program\soffice.exe",
            r"C:\Program Files (x86)\LibreOffice\program\soffice.exe",
        ])
    for c in candidates:
        if not c:
            continue
        if os.path.isabs(c):
            if os.path.isfile(c):
                return c
        else:
            found = shutil.which(c)
            if found:
                return found
    return ""


def _docx_to_pdf_via_libreoffice(docx_path, pdf_path, out_dir):
    soffice = _find_soffice()
    if not soffice:
        raise RuntimeError("未找到 LibreOffice (soffice)，请安装 LibreOffice 或设置 MD_WORD_PREVIEW_SOFFICE")
    profile_dir = tempfile.mkdtemp(prefix="mdwp_lo_")
    try:
        profile_uri = Path(profile_dir).resolve().as_uri()
        cmd = [
            soffice,
            f"-env:UserInstallation={profile_uri}",
            "--headless",
            "--nologo",
            "--nofirststartwizard",
            "--convert-to", "pdf",
            "--outdir", os.path.abspath(out_dir),
            os.path.abspath(docx_path),
        ]
        proc = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=120)
        if proc.returncode != 0:
            raise RuntimeError(f"LibreOffice 转 PDF 失败: {(proc.stderr or proc.stdout).strip()[-400:]}")
        expected_pdf = os.path.join(os.path.abspath(out_dir), Path(docx_path).stem + ".pdf")
        if not os.path.isfile(expected_pdf):
            raise RuntimeError(f"LibreOffice 未输出 PDF 文件: {expected_pdf}")
        if os.path.abspath(expected_pdf) != os.path.abspath(pdf_path):
            shutil.move(expected_pdf, pdf_path)
    finally:
        shutil.rmtree(profile_dir, ignore_errors=True)


def _convert_docx_to_pdf(docx_path, pdf_path, spec, out_dir, backend="auto"):
    mode = (backend or os.environ.get("MD_WORD_PREVIEW_RENDER_BACKEND") or "auto").strip().lower()
    if mode == "libreoffice":
        _docx_to_pdf_via_libreoffice(docx_path, pdf_path, out_dir)
        return "libreoffice"
    if mode == "word":
        if sys.platform != "win32":
            raise RuntimeError("Word COM 仅支持 Windows，请切换 backend=libreoffice 或 auto")
        _docx_to_pdf_via_word(docx_path, pdf_path, spec)
        return "word"
    if sys.platform == "win32":
        try:
            _docx_to_pdf_via_word(docx_path, pdf_path, spec)
            return "word"
        except Exception as word_err:
            if _find_soffice():
                _docx_to_pdf_via_libreoffice(docx_path, pdf_path, out_dir)
                return "libreoffice"
            raise RuntimeError(f"Microsoft Word COM 渲染失败且未安装 LibreOffice 兜底: {word_err}")
    _docx_to_pdf_via_libreoffice(docx_path, pdf_path, out_dir)
    return "libreoffice"


def _find_tex_engine():
    pref = os.environ.get("MD_WORD_PREVIEW_TEX_ENGINE", "auto").strip().lower()
    if pref == "pandoc":
        return ""
    candidates = [pref] if pref and pref != "auto" else ["xelatex", "lualatex", "pdflatex"]
    for c in candidates:
        found = shutil.which(c)
        if found:
            return found
    return ""


def _compile_tex_to_pdf(tex_path, pdf_path):
    engine = _find_tex_engine()
    if not engine:
        return ""
    tex_abs = os.path.abspath(tex_path)
    tex_dir = os.path.dirname(tex_abs)
    raw = Path(tex_abs).read_text(encoding="utf-8", errors="ignore")
    if "\\documentclass" not in raw:
        return ""
    work = tempfile.mkdtemp(prefix="mdwp_tex_")
    try:
        cmd = [
            engine,
            "-no-shell-escape",
            "-interaction=nonstopmode",
            "-halt-on-error",
            f"-output-directory={work}",
            tex_abs,
        ]
        proc = subprocess.run(cmd, cwd=tex_dir, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=90)
        built_pdf = os.path.join(work, Path(tex_abs).stem + ".pdf")
        if proc.returncode != 0 or not os.path.isfile(built_pdf):
            return ""
        shutil.copy2(built_pdf, pdf_path)
        return Path(engine).stem.lower()
    except Exception:
        return ""
    finally:
        shutil.rmtree(work, ignore_errors=True)


def render_markdown(payload):
    t0 = time.time()
    md_path = payload["md_path"]
    reference_docx = payload.get("reference_docx") or ""
    spec = payload.get("spec") or {}
    out_dir = payload["out_dir"]
    dpi = int(payload.get("dpi", 150))
    export_only = bool(payload.get("export_only", False))
    export_path = payload.get("export_path") or ""
    backend = payload.get("backend") or "auto"

    if not os.path.isfile(md_path):
        raise FileNotFoundError(f"文档不存在: {md_path}")

    os.makedirs(out_dir, exist_ok=True)
    out_docx = os.path.join(out_dir, "preview.docx")
    out_pdf = os.path.join(out_dir, "preview.pdf")
    suffix = Path(md_path).suffix.lower()
    is_tex = suffix == ".tex"
    is_docx = suffix == ".docx"

    if is_docx:
        shutil.copy2(md_path, out_docx)
        t_pandoc = time.time()
        pages = []
        used_backend = "none"
        t_word = t_pandoc
        if not export_only:
            used_backend = _convert_docx_to_pdf(out_docx, out_pdf, {"kind": "docx"}, out_dir, backend=backend)
            t_word = time.time()
            pages = _pdf_to_pngs(out_pdf, out_dir, dpi=dpi)
        if export_path and os.path.abspath(export_path) != os.path.abspath(md_path):
            os.makedirs(os.path.dirname(os.path.abspath(export_path)), exist_ok=True)
            shutil.copy2(out_docx, export_path)
        return {
            "ok": True,
            "md_path": os.path.abspath(md_path),
            "docx_path": os.path.abspath(export_path or md_path),
            "pdf_path": os.path.abspath(out_pdf) if not export_only else "",
            "render_backend": used_backend,
            "page_count": len(pages),
            "pages": pages,
            "timings_ms": {
                "pandoc": 0,
                "word_pdf": int((t_word - t_pandoc) * 1000),
                "total": int((time.time() - t0) * 1000),
            },
        }

    if is_tex and not export_only and not export_path and backend in ("auto", "tex", "xelatex", "pdflatex", "lualatex"):
        tex_backend = _compile_tex_to_pdf(md_path, out_pdf)
        if tex_backend:
            t_pdf = time.time()
            pages = _pdf_to_pngs(out_pdf, out_dir, dpi=dpi)
            return {
                "ok": True,
                "md_path": os.path.abspath(md_path),
                "docx_path": "",
                "pdf_path": os.path.abspath(out_pdf),
                "render_backend": tex_backend,
                "page_count": len(pages),
                "pages": pages,
                "timings_ms": {
                    "pandoc": 0,
                    "word_pdf": int((t_pdf - t0) * 1000),
                    "total": int((time.time() - t0) * 1000),
                },
            }

    if spec.get("builder_script"):
        _run_custom_builder(md_path, out_docx, spec)
        t_pandoc = time.time()
    else:
        _run_pandoc(md_path, reference_docx, out_docx)
        t_pandoc = time.time()
        _polish_generated_docx(out_docx, spec)

    pages = []
    used_backend = "none"
    t_word = t_pandoc
    if not export_only:
        used_backend = _convert_docx_to_pdf(out_docx, out_pdf, spec, out_dir, backend=backend)
        t_word = time.time()
        pages = _pdf_to_pngs(out_pdf, out_dir, dpi=dpi)

    if export_path:
        os.makedirs(os.path.dirname(os.path.abspath(export_path)), exist_ok=True)
        shutil.copy2(out_docx, export_path)

    return {
        "ok": True,
        "md_path": os.path.abspath(md_path),
        "docx_path": os.path.abspath(export_path or out_docx),
        "pdf_path": os.path.abspath(out_pdf) if not export_only else "",
        "render_backend": used_backend,
        "page_count": len(pages),
        "pages": pages,
        "timings_ms": {
            "pandoc": int((t_pandoc - t0) * 1000),
            "word_pdf": int((t_word - t_pandoc) * 1000),
            "total": int((time.time() - t0) * 1000),
        },
    }


if __name__ == "__main__":
    try:
        req = json.loads(sys.stdin.read())
        res = render_markdown(req)
        print(json.dumps(res, ensure_ascii=False))
    except Exception as exc:
        print(json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False))
        sys.exit(1)
