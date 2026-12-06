import hashlib
import os
import re

_HTML_ASSET_RE = re.compile(r'((?:\./)?(?:styles\.css|mobile\.css|js/app\.js))\?v=[A-Za-z0-9_.-]+')
_SW_CACHE_RE = re.compile(r'const\s+CACHE_NAME\s*=\s*"playweb-shell-[^"]+";')
_SW_VER_RE = re.compile(r'((?:\./)?(?:styles\.css|mobile\.css))\?v=[A-Za-z0-9_.-]+')
_JS_IMPORT_RE = re.compile(r'(\./[A-Za-z0-9_/-]+\.js)\?v=[A-Za-z0-9_.-]+')


def compute_asset_version(public_dir):
    """Calcula una versión determinista a partir del contenido/fechas de playweb/public."""
    h = hashlib.sha256()
    try:
        entries = []
        for root, _, files in os.walk(public_dir):
            for fname in files:
                if not fname.endswith((".html", ".css", ".js", ".json")):
                    continue
                full = os.path.join(root, fname)
                rel = os.path.relpath(full, public_dir)
                try:
                    st = os.stat(full)
                    entries.append((rel, st.st_mtime_ns, st.st_size))
                except OSError:
                    pass
        entries.sort()
        for rel, mtime_ns, size in entries:
            h.update(f"{rel}:{mtime_ns}:{size}|".encode("utf-8"))
        return "v" + h.hexdigest()[:10]
    except Exception:
        return "v1"


def render_versioned_static(rel_path, raw_bytes, asset_version):
    """Reescribe los parámetros ?v= y la caché del Service Worker con asset_version."""
    norm = rel_path.lstrip("/").replace("\\", "/")
    text = raw_bytes.decode("utf-8", errors="replace")
    if norm == "index.html":
        text = _HTML_ASSET_RE.sub(rf"\1?v={asset_version}", text)
    elif norm == "sw.js":
        text = _SW_CACHE_RE.sub(f'const CACHE_NAME = "playweb-shell-{asset_version}";', text)
        text = _SW_VER_RE.sub(rf"\1?v={asset_version}", text)
    elif norm.startswith("js/") and norm.endswith(".js"):
        text = _JS_IMPORT_RE.sub(rf"\1?v={asset_version}", text)
    return text.encode("utf-8")
