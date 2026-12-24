# -*- coding: utf-8 -*-
"""Journal LaTeX template (.tex / .cls / .zip) importer, parser, and Markdown -> LaTeX exporter."""

import json
import os
import re
import shutil
import stat
import subprocess
import sys
import zipfile
from pathlib import Path

MAX_ZIP_FILES = 300
MAX_ZIP_BYTES = 50 * 1024 * 1024
ALLOWED_TPL_EXTS = {
    ".tex", ".cls", ".sty", ".bst", ".bib", ".def", ".cfg", ".clo", ".fd",
    ".png", ".jpg", ".jpeg", ".pdf", ".eps", ".svg", ".txt", ".md",
}


def _to_cm(val_str: str, unit: str, default_cm: float) -> float:
    try:
        v = float(val_str)
    except Exception:
        return default_cm
    u = (unit or "cm").lower()
    if u == "mm":
        return round(v / 10.0, 2)
    if u == "in":
        return round(v * 2.54, 2)
    if u == "pt":
        return round(v * 0.03528, 2)
    return round(v, 2)


def _safe_extract_zip(zip_path: Path, dest_dir: Path):
    dest_real = dest_dir.resolve()
    total_size = 0
    extracted = 0
    with zipfile.ZipFile(zip_path, "r") as zf:
        infos = zf.infolist()
        if len(infos) > MAX_ZIP_FILES:
            raise ValueError(f"模板压缩包文件数超过上限 ({MAX_ZIP_FILES})")
        for info in infos:
            if info.is_dir():
                continue
            if stat.S_ISLNK(info.external_attr >> 16):
                raise ValueError(f"压缩包包含符号链接（已拦截）: {info.filename}")
            raw_name = info.filename.replace("\\", "/")
            if raw_name.startswith("/") or ".." in Path(raw_name).parts or re.match(r"^[A-Za-z]:", raw_name):
                raise ValueError(f"检测到非法压缩包路径（已拦截 Zip Slip）: {info.filename}")
            if "__MACOSX" in Path(raw_name).parts:
                continue
            ext = Path(raw_name).suffix.lower()
            if ext not in ALLOWED_TPL_EXTS:
                continue
            target = (dest_real / raw_name).resolve()
            if not target.is_relative_to(dest_real):
                raise ValueError(f"越界路径被拦截: {info.filename}")
            target.parent.mkdir(parents=True, exist_ok=True)
            with zf.open(info, "r") as src, open(target, "wb") as dst:
                while True:
                    chunk = src.read(65536)
                    if not chunk:
                        break
                    total_size += len(chunk)
                    if total_size > MAX_ZIP_BYTES:
                        dst.close()
                        try:
                            target.unlink(missing_ok=True)
                        except Exception:
                            pass
                        raise ValueError("模板压缩包实际解压体积超过 50MB 限制")
                    dst.write(chunk)
            extracted += 1
    if extracted == 0:
        raise ValueError("压缩包中未发现可用的 .tex / .cls / .sty 模板文件")


def _find_main_tex(tpl_dir: Path):
    tex_files = sorted(tpl_dir.rglob("*.tex"), key=lambda p: (len(p.parts), p.name.lower()))
    for p in tex_files:
        txt = p.read_text(encoding="utf-8", errors="ignore")
        if "\\documentclass" in txt and "\\begin{document}" in txt:
            return p
    return tex_files[0] if tex_files else None


def _parse_tex_spec(tex_text: str, cls_files, name_hint: str) -> dict:
    clean = re.sub(r"(?<!\\)%[^\n]*", "", tex_text)
    dc = re.search(r"\\documentclass(?:\s*\[([^\]]*)\])?\s*\{([^}]+)\}", clean)
    cls_opts = (dc.group(1) if dc and dc.group(1) else "").strip()
    doc_cls = (dc.group(2) if dc else (Path(cls_files[0]).stem if cls_files else "article")).strip()
    twocol = bool(re.search(r"\btwocolumn\b", cls_opts, re.I) or re.search(r"IEEEtran|cas-dc", doc_cls, re.I))
    is_cn = bool(re.search(r"ctex|xeCJK|CJK|thesis|bachelor|master", f"{doc_cls} {clean}", re.I))

    sz_m = re.search(r"\b(9|10|10\.5|11|12)pt\b", cls_opts)
    body_sz = float(sz_m.group(1)) if sz_m else (12.0 if is_cn else 10.5)

    mt, mb, ml, mr = (2.54, 2.54, 3.17, 3.17) if is_cn else (2.0, 2.0, 2.0, 2.0)
    geo_m = re.search(r"\\usepackage\s*\[([^\]]+)\]\s*\{geometry\}|\\geometry\s*\{([^}]+)\}", clean)
    if geo_m:
        g = geo_m.group(1) or geo_m.group(2) or ""
        m_all = re.search(r"\bmargin\s*=\s*([0-9.]+)\s*(cm|mm|in|pt)?", g, re.I)
        if m_all:
            mt = mb = ml = mr = _to_cm(m_all.group(1), m_all.group(2), mt)
        for key, target in (("top", "t"), ("bottom", "b"), ("left", "l"), ("right", "r")):
            km = re.search(rf"\b{key}\s*=\s*([0-9.]+)\s*(cm|mm|in|pt)?", g, re.I)
            if km:
                val = _to_cm(km.group(1), km.group(2), 2.5)
                if target == "t": mt = val
                elif target == "b": mb = val
                elif target == "l": ml = val
                else: mr = val

    fn_en_m = re.search(r"\\setmainfont(?:\[[^\]]*\])?\{([^}]+)\}", clean)
    fn_cn_m = re.search(r"\\setCJKmainfont(?:\[[^\]]*\])?\{([^}]+)\}", clean)
    body_en = fn_en_m.group(1).strip() if fn_en_m else "Times New Roman"
    body_cn = fn_cn_m.group(1).strip() if fn_cn_m else "SimSun"

    ls_m = re.search(r"\\(?:linespread|setstretch)\s*\{([0-9.]+)\}", clean)
    ls_val = float(ls_m.group(1)) if ls_m else (1.5 if is_cn else 1.15)
    notes = [f"文档类 \\documentclass{{{doc_cls}}}", f"字号 {body_sz}pt", f"页边距 {mt}/{mb}/{ml}/{mr}cm"]
    if twocol:
        notes.append("双栏期刊版式")
    if cls_files:
        notes.append(f"含自定义类 {', '.join(cls_files[:3])}")

    return {
        "spec": {
            "name": name_hint or f"{doc_cls} 期刊模板",
            "description": f"导入自 LaTeX 期刊/学校模板（\\documentclass{{{doc_cls}}}）",
            "margin_top_cm": mt, "margin_bottom_cm": mb, "margin_left_cm": ml, "margin_right_cm": mr,
            "body_font_cn": body_cn, "body_font_en": body_en, "body_size_pt": body_sz,
            "line_spacing_type": "multiple", "line_spacing_val": ls_val,
            "first_line_indent_chars": 2.0 if is_cn else 0.0,
            "space_before_pt": 0.0, "space_after_pt": 0.0 if is_cn else 4.0,
            "h1": {"font_cn": "SimHei" if is_cn else body_en, "font_en": body_en, "size_pt": round(body_sz + 3.0, 1), "bold": True, "align": "center" if is_cn else "left", "space_before_pt": 14.0, "space_after_pt": 8.0},
            "h2": {"font_cn": "SimHei" if is_cn else body_en, "font_en": body_en, "size_pt": round(body_sz + 1.5, 1), "bold": True, "align": "left", "space_before_pt": 10.0, "space_after_pt": 5.0},
            "h3": {"font_cn": "SimHei" if is_cn else body_en, "font_en": body_en, "size_pt": body_sz, "bold": True, "align": "left", "space_before_pt": 6.0, "space_after_pt": 4.0},
            "three_line_table": True, "table_size_pt": max(9.0, round(body_sz - 1.5, 1)), "page_number": True, "header_text": "",
        },
        "latexMeta": {
            "docClass": doc_cls,
            "classOptions": cls_opts,
            "twocolumn": twocol,
            "isChinese": is_cn,
            "clsFiles": cls_files,
        },
        "matched_notes": notes,
    }


def import_latex_template(source_path: str, dest_dir: str, name_hint: str = "") -> dict:
    src = Path(os.path.abspath(source_path))
    if not src.exists():
        raise FileNotFoundError(f"找不到 LaTeX 模板文件: {src}")
    dest = Path(os.path.abspath(dest_dir))
    if dest.exists():
        shutil.rmtree(dest, ignore_errors=True)
    dest.mkdir(parents=True, exist_ok=True)

    ext = src.suffix.lower()
    if ext == ".zip":
        _safe_extract_zip(src, dest)
    elif ext in (".tex", ".cls", ".sty"):
        shutil.copy2(src, dest / src.name)
    else:
        raise ValueError(f"仅支持导入 .tex / .cls / .zip 格式的 LaTeX 模板（收到: {ext}）")

    cls_files = sorted(p.relative_to(dest).as_posix() for p in dest.rglob("*.cls"))
    main_tex = _find_main_tex(dest)
    if main_tex is None:
        cls_stem = Path(cls_files[0]).stem if cls_files else "article"
        main_tex = dest / "template_main.tex"
        main_tex.write_text(
            f"\\documentclass[11pt,a4paper]{{{cls_stem}}}\n"
            "\\usepackage{amsmath,amssymb,graphicx,booktabs}\n"
            "\\begin{document}\n"
            "% BODY_PLACEHOLDER\n"
            "\\end{document}\n",
            encoding="utf-8",
        )

    tex_text = main_tex.read_text(encoding="utf-8", errors="ignore")
    parsed = _parse_tex_spec(tex_text, cls_files, name_hint or src.stem)
    parsed["latexMeta"]["mainTex"] = main_tex.relative_to(dest).as_posix()
    parsed["latexMeta"]["templateDir"] = str(dest)
    return {"ok": True, **parsed}


def _default_latex_preamble(spec: dict, has_cjk: bool) -> str:
    mt = spec.get("margin_top_cm", 2.54)
    mb = spec.get("margin_bottom_cm", 2.54)
    ml = spec.get("margin_left_cm", 3.17 if has_cjk else 2.2)
    mr = spec.get("margin_right_cm", 3.17 if has_cjk else 2.2)
    sz = int(round(float(spec.get("body_size_pt", 12 if has_cjk else 11))))
    sz_opt = sz if sz in (10, 11, 12) else (12 if has_cjk else 11)
    doc_cls = "ctexart" if has_cjk else "article"
    return (
        f"\\documentclass[{sz_opt}pt,a4paper]{{{doc_cls}}}\n"
        f"\\usepackage[top={mt}cm,bottom={mb}cm,left={ml}cm,right={mr}cm]{{geometry}}\n"
        "\\usepackage{amsmath,amssymb,graphicx,booktabs,hyperref}\n"
        "\\providecommand{\\tightlist}{\\setlength{\\itemsep}{0pt}\\setlength{\\parskip}{0pt}}\n"
    )


def _md_body_to_latex(md_path: Path) -> str:
    if shutil.which("pandoc"):
        proc = subprocess.run(
            ["pandoc", str(md_path), "-f", "markdown+tex_math_dollars+pipe_tables", "-t", "latex"],
            capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=60,
        )
        if proc.returncode == 0 and proc.stdout.strip():
            return proc.stdout.strip()
    raw = md_path.read_text(encoding="utf-8", errors="ignore")
    lines = []
    for ln in raw.splitlines():
        m = re.match(r"^(#{1,3})\s+(.*)$", ln)
        if m:
            cmd = {1: "section", 2: "subsection", 3: "subsubsection"}[len(m.group(1))]
            lines.append(f"\\{cmd}{{{m.group(2).strip()}}}")
        else:
            lines.append(ln)
    return "\n".join(lines)


def export_md_to_tex(md_path: str, out_tex_path: str, template_dir: str = "", main_tex_rel: str = "", spec: dict = None) -> dict:
    src = Path(os.path.abspath(md_path))
    if not src.is_file():
        raise FileNotFoundError(f"找不到源文件: {src}")
    out = Path(os.path.abspath(out_tex_path))
    out.parent.mkdir(parents=True, exist_ok=True)
    body_tex = _md_body_to_latex(src)
    spec = spec or {}
    used_template = "builtin-default"

    if template_dir and os.path.isdir(template_dir):
        tdir = Path(template_dir).resolve()
        if main_tex_rel:
            cand = (tdir / main_tex_rel).resolve()
            if not cand.is_relative_to(tdir):
                raise ValueError(f"非法模板主文件路径: {main_tex_rel}")
            mtex = cand
        else:
            mtex = _find_main_tex(tdir)
        if mtex and mtex.is_file():
            tpl_txt = mtex.read_text(encoding="utf-8", errors="ignore")
            b_m = re.search(r"\\begin\{document\}", tpl_txt)
            e_m = re.search(r"\\end\{document\}", tpl_txt)
            if b_m and e_m and e_m.start() > b_m.end():
                preamble = tpl_txt[:b_m.end()]
                if "\\tightlist" not in preamble:
                    preamble = preamble.replace(
                        "\\begin{document}",
                        "\\providecommand{\\tightlist}{\\setlength{\\itemsep}{0pt}\\setlength{\\parskip}{0pt}}\n\\begin{document}",
                        1,
                    )
                final_tex = f"{preamble}\n\n{body_tex}\n\n{tpl_txt[e_m.start():]}"
                used_template = mtex.name
            else:
                final_tex = f"{_default_latex_preamble(spec, bool(re.search(r'[\\u4e00-\\u9fff]', body_tex)))}\n\\begin{{document}}\n\n{body_tex}\n\n\\end{{document}}\n"
            for aux in tdir.rglob("*"):
                if aux.is_file() and aux.suffix.lower() in (".cls", ".sty", ".bst"):
                    dst_aux = out.parent / aux.name
                    if not dst_aux.exists():
                        shutil.copy2(aux, dst_aux)
        else:
            has_cjk = bool(re.search(r"[\u4e00-\u9fff]", body_tex))
            final_tex = f"{_default_latex_preamble(spec, has_cjk)}\n\\begin{{document}}\n\n{body_tex}\n\n\\end{{document}}\n"
    else:
        has_cjk = bool(re.search(r"[\u4e00-\u9fff]", body_tex))
        final_tex = f"{_default_latex_preamble(spec, has_cjk)}\n\\begin{{document}}\n\n{body_tex}\n\n\\end{{document}}\n"

    out.write_text(final_tex, encoding="utf-8")
    return {"ok": True, "tex_path": str(out), "used_template": used_template, "bytes": out.stat().st_size}


if __name__ == "__main__":
    try:
        cmd = sys.argv[1] if len(sys.argv) > 1 else ""
        if cmd == "import":
            out = import_latex_template(sys.argv[2], sys.argv[3], sys.argv[4] if len(sys.argv) > 4 else "")
        elif cmd == "export-md":
            payload = json.loads(sys.stdin.read() or "{}")
            out = export_md_to_tex(
                payload["md_path"], payload["out_tex_path"],
                payload.get("template_dir", ""), payload.get("main_tex_rel", ""), payload.get("spec") or {},
            )
        else:
            raise ValueError(f"Unknown command: {cmd}")
        print(json.dumps(out, ensure_ascii=False))
    except Exception as exc:
        print(json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False))
        sys.exit(1)
