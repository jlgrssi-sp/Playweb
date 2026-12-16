import hashlib
import re
import urllib.parse


def normalize_web_url(raw_url):
    text = str(raw_url or "").strip()
    if not text:
        raise ValueError("Introduce un enlace web válido.")
    if not re.match(r"^https?://", text, re.IGNORECASE):
        text = "https://" + text.lstrip("/")
    parsed = urllib.parse.urlparse(text)
    if parsed.scheme not in ("http", "https") or not parsed.hostname or "." not in parsed.hostname:
        raise ValueError("El enlace web debe tener un dominio válido (ej. https://...).")
    if len(text) > 2048:
        raise ValueError("El enlace es demasiado largo.")
    return text


def _friendly_link_title(parsed):
    host = (parsed.hostname or "").lower().removeprefix("www.")
    if host == "icloud.com" or host.endswith(".icloud.com"):
        return "Álbum de Apple Fotos (iCloud)"
    if host in ("photos.google.com", "photos.app.goo.gl"):
        return "Google Fotos"
    return host or "Enlace web"


def resolve_web_link_media(
    raw_url,
    *,
    http_fetch_fn=None,
    is_safe_url_fn,
    cache_get_fn=None,
    cache_set_fn=None,
    post_json_fn=None,
):
    target = normalize_web_url(raw_url)
    if not is_safe_url_fn(target):
        raise ValueError("Enlace bloqueado por seguridad.")

    parsed = urllib.parse.urlparse(target)
    path_low = (parsed.path or "").lower()
    digest = hashlib.sha1(target.encode("utf-8")).hexdigest()[:12]

    # Archivos multimedia directos por extensión; cualquier página/álbum (Google Fotos, iCloud, web)
    # se devuelve como enlace directo para abrirse en pestaña del navegador sin errores de servidor ni iframe.
    if re.search(r"\.(jpe?g|png|webp|gif|avif)(\?|$)", path_low):
        base = parsed.path.rsplit("/", 1)[-1] or "Imagen web"
        item = {
            "id": f"cld_dir_{digest}",
            "name": urllib.parse.unquote(base)[:120],
            "kind": "photo",
            "mime": "image/jpeg",
            "size": 0,
            "encrypted": False,
            "provider": "web_link",
            "url": target,
            "thumb": target,
        }
    elif re.search(r"\.(mp4|mov|m4v|webm|m3u8)(\?|$)", path_low):
        base = parsed.path.rsplit("/", 1)[-1] or "Vídeo web"
        item = {
            "id": f"cld_dir_{digest}",
            "name": urllib.parse.unquote(base)[:120],
            "kind": "video",
            "mime": "video/mp4",
            "size": 0,
            "encrypted": False,
            "provider": "web_link",
            "url": target,
            "thumb": "",
        }
    else:
        item = {
            "id": f"cld_web_{digest}",
            "name": _friendly_link_title(parsed),
            "kind": "web",
            "mime": "text/html",
            "size": 0,
            "encrypted": False,
            "provider": "web_link",
            "url": target,
            "thumb": "",
        }

    return {
        "ok": True,
        "provider": item["provider"],
        "albumTitle": item["name"],
        "items": [item],
    }
