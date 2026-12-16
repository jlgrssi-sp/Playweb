import html
import json
import re
import ssl
import urllib.error
import urllib.parse
import urllib.request

_SSL_CTX = ssl._create_unverified_context()
_ICLOUD_HOST_RE = re.compile(r"^p\d{1,3}-sharedstreams\.icloud\.com$", re.IGNORECASE)
_ICLOUD_TOKEN_RE = re.compile(r"^[A-Za-z0-9]{8,40}$")

_UA = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)


def extract_icloud_album_token(raw_url):
    text = str(raw_url or "").strip()
    if not text:
        return ""
    parsed = urllib.parse.urlparse(text)
    host = (parsed.hostname or "").lower()
    if (host != "icloud.com" and not host.endswith(".icloud.com")) or "sharedalbum" not in parsed.path.lower():
        return ""
    frag = (parsed.fragment or "").strip().lstrip("/")
    if ";" in frag:
        frag = frag.split(";", 1)[0]
    if _ICLOUD_TOKEN_RE.match(frag):
        return frag
    return ""


def _http_post_json(url, payload_obj, *, timeout=10):
    data = json.dumps(payload_obj).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=data,
        headers={
            "Content-Type": "application/json",
            "Accept": "application/json",
            "User-Agent": _UA,
            "Origin": "https://www.icloud.com",
            "Referer": "https://www.icloud.com/",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout, context=_SSL_CTX) as resp:
            return resp.status, dict(resp.headers.items()), json.loads(resp.read().decode("utf-8", errors="replace"))
    except urllib.error.HTTPError as he:
        body = {}
        try:
            raw = he.read().decode("utf-8", errors="replace")
            if raw.strip().startswith("{"):
                body = json.loads(raw)
        except Exception:
            pass
        return he.code, dict(he.headers.items()), body


def _pick_best_icloud_derivative(derivatives, is_video=False):
    if not isinstance(derivatives, dict) or not derivatives:
        return None
    best = None
    best_score = -1
    for key, val in derivatives.items():
        if not isinstance(val, dict) or not val.get("checksum"):
            continue
        k_low = str(key).lower()
        if is_video and k_low in ("720p", "360p"):
            score = 10000000 if k_low == "720p" else 5000000
        else:
            try:
                score = int(val.get("width") or 0) * int(val.get("height") or 0)
            except Exception:
                score = 0
            if score <= 0:
                try:
                    score = int(re.sub(r"\D+", "", k_low) or "0")
                except Exception:
                    score = 1
        if score > best_score:
            best_score = score
            best = val
    return best


def fetch_icloud_shared_album(raw_url, *, post_json_fn=None):
    token = extract_icloud_album_token(raw_url)
    if not token:
        raise ValueError("Enlace de álbum compartido de Apple iCloud no válido (debe incluir #código).")

    poster = post_json_fn or _http_post_json
    host = "p23-sharedstreams.icloud.com"
    stream_data = None

    for _ in range(3):
        endpoint = f"https://{host}/{token}/sharedstreams/webstream"
        status, hdrs, body = poster(endpoint, {"streamCtag": None})
        if status == 330:
            next_host = ""
            for hk, hv in hdrs.items():
                if hk.lower() == "x-apple-mme-host":
                    next_host = str(hv).strip()
                    break
            if not next_host and isinstance(body, dict):
                next_host = str(body.get("X-Apple-MMe-Host") or "").strip()
            if not next_host or not _ICLOUD_HOST_RE.match(next_host):
                raise RuntimeError("Servidor iCloud inválido en redirección.")
            host = next_host
            continue
        if status == 401 or status == 404:
            raise ValueError("Álbum de Apple no encontrado o privado. Activa «Sitio web público» en el álbum.")
        if status >= 400 or not isinstance(body, dict):
            raise RuntimeError(f"iCloud devolvió HTTP {status}")
        stream_data = body
        break

    if not stream_data or not isinstance(stream_data.get("photos"), list):
        raise ValueError("No se encontraron fotos ni vídeos públicos en este álbum de Apple.")

    photos_meta = stream_data.get("photos") or []
    guids = [p.get("photoGuid") for p in photos_meta if isinstance(p, dict) and p.get("photoGuid")][:120]
    if not guids:
        return {"ok": True, "provider": "apple_icloud", "albumTitle": stream_data.get("streamName") or "Álbum de Apple", "items": []}

    assets_ep = f"https://{host}/{token}/sharedstreams/webasseturls"
    ast_status, _, ast_body = poster(assets_ep, {"photoGuids": guids})
    if ast_status >= 400 or not isinstance(ast_body, dict):
        raise RuntimeError(f"No se pudieron resolver las URLs multimedia de iCloud (HTTP {ast_status}).")

    url_map = ast_body.get("items") if isinstance(ast_body.get("items"), dict) else {}
    items = []
    for idx, p in enumerate(photos_meta[:120]):
        if not isinstance(p, dict):
            continue
        is_video = str(p.get("mediaAssetType") or "").lower() == "video"
        deriv = _pick_best_icloud_derivative(p.get("derivatives"), is_video=is_video)
        if not deriv:
            continue
        csum = deriv.get("checksum")
        asset = url_map.get(csum)
        if not isinstance(asset, dict):
            continue
        loc = str(asset.get("url_location") or "").strip()
        upath = str(asset.get("url_path") or "").strip()
        if not loc or not upath:
            continue
        full_url = f"https://{loc}{upath}"

        # Miniatura para vídeo o foto
        thumb_url = ""
        if is_video:
            img_deriv = _pick_best_icloud_derivative(p.get("derivatives"), is_video=False)
            if img_deriv and isinstance(url_map.get(img_deriv.get("checksum")), dict):
                t_asset = url_map[img_deriv["checksum"]]
                if t_asset.get("url_location") and t_asset.get("url_path"):
                    thumb_url = f"https://{t_asset['url_location']}{t_asset['url_path']}"
        else:
            thumb_url = full_url

        caption = str(p.get("caption") or "").strip()
        label = caption or (f"Vídeo iCloud {idx + 1}" if is_video else f"Foto iCloud {idx + 1}")
        items.append({
            "id": f"cld_ic_{p.get('photoGuid') or idx}",
            "name": label[:120],
            "kind": "video" if is_video else "photo",
            "mime": "video/mp4" if is_video else "image/jpeg",
            "size": int(deriv.get("fileSize") or 0),
            "encrypted": False,
            "provider": "apple_icloud",
            "url": full_url,
            "thumb": thumb_url,
        })

    return {
        "ok": True,
        "provider": "apple_icloud",
        "albumTitle": str(stream_data.get("streamName") or "Álbum de Apple iCloud"),
        "items": items,
    }


def _walk_af_for_media(node, results):
    """Recorre la estructura JSON de AF_initDataCallback para identificar fotos y vídeos."""
    if isinstance(node, list):
        # Detectar tupla de elemento multimedia en Google Photos:
        # suele contener ["https://lh3.googleusercontent.com/...", width, height, ...]
        direct_lh3 = ""
        direct_video_dl = ""
        nested_video_hint = False

        for el in node:
            if isinstance(el, str):
                s = el.replace("\\u003d", "=").replace("\\/", "/").strip()
                if s.startswith("https://lh3.googleusercontent.com/") and "/a/" not in s and "/a-/" not in s:
                    base = s.split("=", 1)[0]
                    if len(base) >= 48 and not direct_lh3:
                        direct_lh3 = base
                elif s.startswith("https://video-downloads.googleusercontent.com/") and not direct_video_dl:
                    direct_video_dl = s
                elif s.startswith("video/") or "=m18" in s or "=m22" in s or "=m37" in s or "=dv" in s:
                    nested_video_hint = True
            elif isinstance(el, list) and el:
                first = el[0]
                if (
                    isinstance(first, str)
                    and first.startswith("https://lh3.googleusercontent.com/")
                    and "/a/" not in first
                    and "/a-/" not in first
                    and len(el) >= 3
                    and isinstance(el[1], int)
                    and isinstance(el[2], int)
                ):
                    base = first.split("=", 1)[0]
                    if len(base) >= 48 and not direct_lh3:
                        direct_lh3 = base
                # Sub-bloque de metadatos de vídeo: en Google Photos suele incluir
                # duración positiva, URLs de stream o streams MPEG-DASH / MP4.
                for sub in el:
                    if isinstance(sub, str):
                        ss = sub.replace("\\u003d", "=").replace("\\/", "/")
                        if ss.startswith("https://video-downloads.googleusercontent.com/") and not direct_video_dl:
                            direct_video_dl = ss
                            nested_video_hint = True
                        elif ss.startswith("video/") or "=m22" in ss or "=m18" in ss or "=dv" in ss:
                            nested_video_hint = True
            elif isinstance(el, dict):
                # Diccionarios de metadatos internos de Google Photos para vídeo suelen llevar claves con stream/duración
                for dk, dv in el.items():
                    if isinstance(dv, str) and "video-downloads.googleusercontent.com" in dv:
                        direct_video_dl = dv.replace("\\u003d", "=").replace("\\/", "/")
                        nested_video_hint = True
                    elif isinstance(dv, list) and dv and any(
                        isinstance(x, str) and ("video/" in x or "video-downloads" in x) for x in dv[:6]
                    ):
                        nested_video_hint = True

        if direct_lh3:
            results.append((direct_lh3, bool(direct_video_dl or nested_video_hint), direct_video_dl))
            return

        for child in node:
            _walk_af_for_media(child, results)
    elif isinstance(node, dict):
        for val in node.values():
            _walk_af_for_media(val, results)


def _extract_google_photos_from_html(html_text):
    title = ""
    tm = re.search(r'<meta[^>]+property=["\']og:title["\'][^>]+content=["\']([^"\']+)["\']', html_text, re.IGNORECASE)
    if tm:
        title = html.unescape(tm.group(1).strip())
        title = re.sub(r"\s*-\s*Google Photos\s*$", "", title, flags=re.IGNORECASE)

    # Buscar también URLs directas video-downloads presentes en el documento
    video_dl_urls = [
        m.group(0).replace("\\u003d", "=").replace("\\/", "/")
        for m in re.finditer(r'https://video-downloads\.googleusercontent\.com/[^"\'\\<>\s]+', html_text)
    ]

    entries = []
    seen = set()

    def _add_entry(base_u, is_video=False, explicit_video_url=""):
        clean = base_u.replace("\\u003d", "=").replace("\\/", "/").strip()
        if not clean.startswith("https://lh3.googleusercontent.com/"):
            return
        if "/a/" in clean or "/a-/" in clean:
            return
        base = clean.split("=", 1)[0]
        if len(base) < 48 or base in seen:
            return
        seen.add(base)
        entries.append((base, bool(is_video), explicit_video_url))

    for cb in re.finditer(r"AF_initDataCallback\(\{.*?data:(\[.*?\])\s*(?:,\s*sideChannel:|\}\);)", html_text, re.DOTALL):
        chunk = cb.group(1)
        parsed_chunk = None
        try:
            parsed_chunk = json.loads(chunk)
        except Exception:
            parsed_chunk = None

        if parsed_chunk is not None:
            found_structured = []
            _walk_af_for_media(parsed_chunk, found_structured)
            for base_u, is_vid, v_dl in found_structured:
                _add_entry(base_u, is_video=is_vid, explicit_video_url=v_dl)

        # Respaldo por expresiones regulares si no hubo bloques estructurados válidos
        if not entries:
            for m in re.finditer(r'"(https://lh3\.googleusercontent\.com/pw/[^"\\]+)"', chunk):
                # Detectar si justo alrededor del match en el chunk JSON hay pistas de vídeo
                ctx_slice = chunk[m.start():min(len(chunk), m.end() + 900)]
                is_vid = bool(
                    re.search(r'video-downloads\.googleusercontent\.com|=dv\b|=m22\b|=m18\b|"video/', ctx_slice)
                )
                vdl_m = re.search(r'(https://video-downloads\.googleusercontent\.com/[^"\\]+)', ctx_slice)
                _add_entry(
                    m.group(1),
                    is_video=is_vid,
                    explicit_video_url=(vdl_m.group(1).replace("\\u003d", "=").replace("\\/", "/") if vdl_m else ""),
                )
            if not entries:
                for m in re.finditer(r'"(https://lh3\.googleusercontent\.com/[A-Za-z0-9_-]{40,}[^"\\]*)"', chunk):
                    _add_entry(m.group(1))

    if not entries:
        for m in re.finditer(r'https://lh3\.googleusercontent\.com/pw/[A-Za-z0-9_-]{25,}', html_text):
            ctx_slice = html_text[m.start():min(len(html_text), m.end() + 900)]
            is_vid = bool(re.search(r'video-downloads\.googleusercontent\.com|=dv\b|=m22\b|=m18\b|"video/', ctx_slice))
            _add_entry(m.group(0), is_video=is_vid)

    items = []
    # Si la página compartida (p. ej. un solo vídeo compartido) tiene video-downloads pero _add_entry no lo emparejó
    unused_vdl = [u for u in video_dl_urls if not any(e[2] == u for e in entries)]

    for idx, (base_u, is_vid, v_dl) in enumerate(entries[:120]):
        thumb_u = base_u + "=w640-h480"
        if is_vid:
            options = []
            if v_dl:
                options.append({"url": v_dl, "format": "mp4", "label": "Google Fotos HD"})
            options.append({"url": base_u + "=m22", "format": "mp4", "label": "720p MP4"})
            options.append({"url": base_u + "=m18", "format": "mp4", "label": "360p MP4"})
            options.append({"url": base_u + "=dv", "format": "mp4", "label": "Original"})
            items.append({
                "id": f"cld_gp_{idx}_{hash(base_u) & 0xfffffff:07x}",
                "name": f"{title or 'Google Fotos'} · Vídeo {idx + 1}",
                "kind": "video",
                "mime": "video/mp4",
                "size": 0,
                "encrypted": False,
                "provider": "google_photos",
                "url": options[0]["url"],
                "options": options,
                "thumb": thumb_u,
            })
        else:
            full_u = base_u + "=w1920-h1080"
            items.append({
                "id": f"cld_gp_{idx}_{hash(full_u) & 0xfffffff:07x}",
                "name": f"{title or 'Google Fotos'} · {idx + 1}",
                "kind": "photo",
                "mime": "image/jpeg",
                "size": 0,
                "encrypted": False,
                "provider": "google_photos",
                "url": full_u,
                "thumb": thumb_u,
            })

    if not items and unused_vdl:
        for idx, vu in enumerate(unused_vdl[:20]):
            items.append({
                "id": f"cld_gp_vid_{idx}_{hash(vu) & 0xfffffff:07x}",
                "name": f"{title or 'Google Fotos'} · Vídeo {idx + 1}",
                "kind": "video",
                "mime": "video/mp4",
                "size": 0,
                "encrypted": False,
                "provider": "google_photos",
                "url": vu,
                "options": [{"url": vu, "format": "mp4", "label": "Google Fotos"}],
                "thumb": "",
            })

    return title or "Álbum de Google Fotos", items


def fetch_google_photos_shared_album(raw_url, *, http_fetch_fn, is_safe_url_fn):
    url = str(raw_url or "").strip()
    parsed = urllib.parse.urlparse(url)
    host = (parsed.hostname or "").lower()
    if parsed.scheme != "https" or host not in ("photos.app.goo.gl", "photos.google.com"):
        raise ValueError("Enlace de Google Fotos no válido (usa photos.app.goo.gl o photos.google.com/share).")
    if not is_safe_url_fn(url):
        raise ValueError("URL de álbum no permitida.")

    raw_bytes, ct, final_url = http_fetch_fn(
        url,
        headers={
            "User-Agent": _UA,
            "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            "Accept-Language": "es-ES,es;q=0.9,en;q=0.7",
            "Cookie": "SOCS=CAESHAgBEhJnd3NfMjAyMzA4MTAtMF9SQzIaAmVzIAEaBgiA_LyaBg; CONSENT=YES+es.es+V14+BX",
        },
        timeout=10,
    )
    if final_url and not is_safe_url_fn(final_url):
        raise ValueError("Redirección del álbum no permitida.")
    final_host = (urllib.parse.urlparse(final_url or url).hostname or "").lower()
    if not final_host.endswith("google.com") and final_host != "photos.app.goo.gl":
        raise ValueError("El enlace redirige fuera de Google Fotos.")

    html_text = raw_bytes[:2_500_000].decode("utf-8", errors="ignore")
    album_title, items = _extract_google_photos_from_html(html_text)
    if not items:
        raise ValueError("No se encontraron fotos públicas en este álbum de Google Fotos. Verifica que el enlace compartido esté activo.")

    return {
        "ok": True,
        "provider": "google_photos",
        "albumTitle": album_title,
        "items": items,
    }


def fetch_shared_cloud_album(
    raw_url,
    *,
    http_fetch_fn,
    is_safe_url_fn,
    cache_get_fn,
    cache_set_fn,
    post_json_fn=None,
):
    target = str(raw_url or "").strip()
    if not target:
        raise ValueError("Pega un enlace de álbum compartido de Apple iCloud o Google Fotos.")

    parsed = urllib.parse.urlparse(target)
    if parsed.scheme not in ("http", "https"):
        raise ValueError("El enlace debe empezar por https://")
    host = (parsed.hostname or "").lower()

    cache_key = f"cloud_album:{target}"
    cached = cache_get_fn(cache_key, 180)
    if cached is not None:
        return cached

    if host == "icloud.com" or host.endswith(".icloud.com"):
        res = fetch_icloud_shared_album(target, post_json_fn=post_json_fn)
    elif host in ("photos.app.goo.gl", "photos.google.com"):
        res = fetch_google_photos_shared_album(target, http_fetch_fn=http_fetch_fn, is_safe_url_fn=is_safe_url_fn)
    else:
        raise ValueError("Solo se admiten enlaces de álbum compartido de Apple iCloud (icloud.com/sharedalbum) o Google Fotos (photos.app.goo.gl).")

    cache_set_fn(cache_key, res)
    return res
