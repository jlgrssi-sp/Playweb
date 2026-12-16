import hashlib
import hmac
import os
import re
import secrets
import shutil
import time
import urllib.parse

MAX_MEDIA_FILE_BYTES = 256 * 1024 * 1024     # 256 MB por archivo (vídeos reales de móvil)
MAX_MEDIA_ROOM_BYTES = 640 * 1024 * 1024     # 640 MB por sala privada
MAX_MEDIA_ITEMS_PER_ROOM = 80

_PHOTO_MIMES = {
    "image/jpeg",
    "image/jpg",
    "image/png",
    "image/webp",
    "image/gif",
    "image/heic",
    "image/heif",
    "image/avif",
}

_VIDEO_MIMES = {
    "video/mp4",
    "video/quicktime",
    "video/webm",
    "video/ogg",
    "video/x-m4v",
}

_AUDIO_MIMES = {
    "audio/mpeg",
    "audio/mp3",
    "audio/mp4",
    "audio/aac",
    "audio/ogg",
    "audio/wav",
    "audio/x-wav",
    "audio/webm",
}

_EXT_TO_MIME = {
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".webp": "image/webp",
    ".gif": "image/gif",
    ".heic": "image/heic",
    ".heif": "image/heif",
    ".avif": "image/avif",
    ".mp4": "video/mp4",
    ".m4v": "video/x-m4v",
    ".mov": "video/quicktime",
    ".webm": "video/webm",
    ".mp3": "audio/mpeg",
    ".m4a": "audio/mp4",
    ".aac": "audio/aac",
    ".ogg": "audio/ogg",
    ".wav": "audio/wav",
}


def sanitize_media_item_id(raw_id):
    clean = re.sub(r"[^a-zA-Z0-9_-]", "", str(raw_id or "").strip())
    if len(clean) < 8 or len(clean) > 48:
        raise ValueError("Identificador de archivo multimedia inválido.")
    return clean


def sanitize_media_filename(raw_name):
    base = os.path.basename(str(raw_name or "").strip())
    base = re.sub(r"[\x00-\x1f/\\]+", "", base).strip()
    return (base or "archivo")[:120]


def classify_media_kind(mime_type, filename="", *, encrypted=False):
    if encrypted:
        return "e2ee", "application/octet-stream"

    m = str(mime_type or "").split(";", 1)[0].strip().lower()
    if not m or m == "application/octet-stream":
        ext = os.path.splitext(filename or "")[1].lower()
        m = _EXT_TO_MIME.get(ext, "")

    # Nunca permitir SVG, HTML o scripts servidos directamente
    if m in _PHOTO_MIMES:
        return "photo", ("image/jpeg" if m == "image/jpg" else m)
    if m in _VIDEO_MIMES:
        return "video", m
    if m in _AUDIO_MIMES:
        return "audio", ("audio/mpeg" if m == "audio/mp3" else m)

    raise ValueError("Tipo de archivo no admitido. Solo se permiten fotos, vídeos y audio.")


def make_media_file_token(room_id, secret, item_id):
    msg = f"pw-media:{room_id}:{item_id}".encode("utf-8")
    return hmac.new(str(secret).encode("utf-8"), msg, hashlib.sha256).hexdigest()[:32]


def verify_media_file_token(room_id, secret, item_id, candidate_token):
    if not candidate_token:
        return False
    expected = make_media_file_token(room_id, secret, item_id)
    return hmac.compare_digest(expected, str(candidate_token).strip())


def _room_dir(media_root, room_id):
    safe_room = re.sub(r"[^a-zA-Z0-9_-]", "", str(room_id or ""))
    if not safe_room:
        raise ValueError("Sala inválida.")
    path = os.path.join(media_root, safe_room)
    os.makedirs(path, exist_ok=True)
    return path


def cleanup_room_media_dir(media_root, room_id):
    safe_room = re.sub(r"[^a-zA-Z0-9_-]", "", str(room_id or ""))
    if not safe_room or not media_root:
        return
    target = os.path.join(media_root, safe_room)
    try:
        if os.path.isdir(target):
            shutil.rmtree(target, ignore_errors=True)
    except Exception:
        pass


def save_remote_media_file(
    room,
    room_id,
    *,
    raw_name,
    mime_type,
    kind_hint="",
    encrypted=False,
    enc_meta="",
    reader_stream,
    content_length,
    media_root,
):
    if content_length <= 0:
        raise ValueError("Archivo vacío.")
    if content_length > MAX_MEDIA_FILE_BYTES:
        raise ValueError("El archivo supera el límite de 64 MB por subida.")

    clean_name = sanitize_media_filename(raw_name)
    detected_kind, clean_mime = classify_media_kind(mime_type, clean_name, encrypted=encrypted)

    kind_val = str(kind_hint or "").strip().lower()
    if detected_kind == "e2ee":
        item_kind = kind_val if kind_val in ("photo", "video", "audio") else "photo"
    else:
        item_kind = detected_kind

    rdir = _room_dir(media_root, room_id)
    item_id = f"mm_{secrets.token_hex(10)}"
    file_path = os.path.join(rdir, item_id)

    # Escritura en chunks validando tamaño exacto recibido
    remaining = int(content_length)
    written = 0
    try:
        with open(file_path, "wb") as f:
            while remaining > 0:
                chunk = reader_stream.read(min(65536, remaining))
                if not chunk:
                    break
                written += len(chunk)
                if written > MAX_MEDIA_FILE_BYTES:
                    raise ValueError("Archivo demasiado grande.")
                f.write(chunk)
                remaining -= len(chunk)
        if written <= 0:
            raise ValueError("No se recibieron datos del archivo.")
    except Exception:
        try:
            if os.path.exists(file_path):
                os.remove(file_path)
        except Exception:
            pass
        raise

    now = int(time.time())
    entry = {
        "id": item_id,
        "name": "Contenido cifrado" if encrypted else clean_name,
        "kind": item_kind,
        "mime": clean_mime,
        "size": written,
        "encrypted": bool(encrypted),
        "encMeta": str(enc_meta or "")[:600] if encrypted else "",
        "createdAt": now,
        "path": file_path,
    }

    cond = room["cond"]
    with cond:
        media_list = room.setdefault("media", [])
        media_list.append(entry)

        # Control de cuota de sala (expulsa archivos más antiguos si supera límites)
        total_bytes = sum(int(m.get("size") or 0) for m in media_list)
        while len(media_list) > MAX_MEDIA_ITEMS_PER_ROOM or total_bytes > MAX_MEDIA_ROOM_BYTES:
            if len(media_list) <= 1:
                break
            old = media_list.pop(0)
            total_bytes -= int(old.get("size") or 0)
            old_path = old.get("path")
            if old_path and os.path.exists(old_path):
                try:
                    os.remove(old_path)
                except Exception:
                    pass

        room["seq"] += 1
        cmd = {
            "seq": room["seq"],
            "action": "media_added",
            "value": serialize_media_item(entry, room_id, room["secret"]),
            "ts": now,
        }
        room["commands"].append(cmd)
        if len(room["commands"]) > 100:
            room["commands"] = room["commands"][-100:]
        room["updatedAt"] = time.time()
        cond.notify_all()

    return serialize_media_item(entry, room_id, room["secret"])


def serialize_media_item(entry, room_id, secret):
    if entry.get("isWebLink"):
        return {
            "id": entry["id"],
            "name": entry["name"],
            "kind": entry["kind"],
            "mime": entry.get("mime") or "image/jpeg",
            "size": int(entry.get("size") or 0),
            "encrypted": False,
            "isWebLink": True,
            "provider": entry.get("provider") or "",
            "thumb": entry.get("thumb") or "",
            "createdAt": entry.get("createdAt") or int(time.time()),
            "url": entry.get("url") or "",
            **({"options": entry["options"]} if entry.get("options") else {}),
        }
    tok = make_media_file_token(room_id, secret, entry["id"])
    url = (
        f"/api/remote/media/file?room={urllib.parse.quote(room_id)}"
        f"&id={urllib.parse.quote(entry['id'])}"
        f"&token={urllib.parse.quote(tok)}"
    )
    return {
        "id": entry["id"],
        "name": entry["name"],
        "kind": entry["kind"],
        "mime": entry["mime"],
        "size": entry["size"],
        "encrypted": bool(entry.get("encrypted")),
        "encMeta": entry.get("encMeta") or "",
        "createdAt": entry["createdAt"],
        "url": url,
    }


def add_web_link_items(room, room_id, items_list):
    now = int(time.time())
    cond = room["cond"]
    added_items = []
    with cond:
        media_list = room.setdefault("media", [])
        existing_ids = {m["id"] for m in media_list}
        for raw in items_list[:120]:
            if not isinstance(raw, dict):
                continue
            iid = re.sub(r"[^a-zA-Z0-9_-]", "", str(raw.get("id") or ""))[:48]
            url = str(raw.get("url") or "").strip()
            if not iid or not url.startswith(("https://", "http://")):
                continue
            if iid in existing_ids:
                # Mover al final para que quede seleccionado como el más reciente al volver a enviarlo
                media_list = [m for m in media_list if m["id"] != iid]
                room["media"] = media_list
            existing_ids.add(iid)
            clean_opts = []
            for opt in (raw.get("options") or [])[:6]:
                if isinstance(opt, dict) and str(opt.get("url") or "").startswith(("https://", "http://")):
                    clean_opts.append({
                        "url": str(opt["url"]),
                        "format": str(opt.get("format") or "mp4")[:16],
                        "label": str(opt.get("label") or "Vídeo")[:40],
                    })
            raw_kind = str(raw.get("kind") or "photo")
            safe_kind = raw_kind if raw_kind in ("photo", "video", "web") else "web"
            entry = {
                "id": iid,
                "name": str(raw.get("name") or "Enlace web")[:120],
                "kind": safe_kind,
                "mime": str(raw.get("mime") or ("text/html" if safe_kind == "web" else "image/jpeg"))[:48],
                "size": int(raw.get("size") or 0),
                "encrypted": False,
                "isWebLink": True,
                "provider": str(raw.get("provider") or "")[:32],
                "thumb": str(raw.get("thumb") or ""),
                "url": url,
                **({"options": clean_opts} if clean_opts else {}),
                "createdAt": now,
                "path": "",
            }
            media_list.append(entry)
            added_items.append(serialize_media_item(entry, room_id, room["secret"]))
        while len(media_list) > 160:
            old = media_list.pop(0)
            old_path = old.get("path")
            if old_path and os.path.exists(old_path):
                try:
                    os.remove(old_path)
                except Exception:
                    pass
        room["seq"] += 1
        room["commands"].append({"seq": room["seq"], "action": "media_added", "value": "", "ts": now})
        if len(room["commands"]) > 100:
            room["commands"] = room["commands"][-100:]
        room["updatedAt"] = time.time()
        cond.notify_all()
    return added_items


def list_remote_media(room, room_id):
    with room["cond"]:
        items = list(room.get("media") or [])
    return [serialize_media_item(it, room_id, room["secret"]) for it in reversed(items)]


def get_remote_media_entry(room, raw_item_id):
    item_id = sanitize_media_item_id(raw_item_id)
    with room["cond"]:
        for it in room.get("media") or []:
            if it["id"] == item_id:
                return dict(it)
    return None


def delete_remote_media(room, room_id, *, raw_item_id="", clear_all=False, media_root=""):
    cond = room["cond"]
    now = int(time.time())
    with cond:
        media_list = room.setdefault("media", [])
        if clear_all:
            for it in media_list:
                p = it.get("path")
                if p and os.path.exists(p):
                    try:
                        os.remove(p)
                    except Exception:
                        pass
            media_list.clear()
            if media_root:
                cleanup_room_media_dir(media_root, room_id)
            room["seq"] += 1
            room["commands"].append({"seq": room["seq"], "action": "media_cleared", "value": "", "ts": now})
        else:
            item_id = sanitize_media_item_id(raw_item_id)
            kept = []
            removed = False
            for it in media_list:
                if it["id"] == item_id:
                    removed = True
                    p = it.get("path")
                    if p and os.path.exists(p):
                        try:
                            os.remove(p)
                        except Exception:
                            pass
                else:
                    kept.append(it)
            if not removed:
                return False
            room["media"] = kept
            room["seq"] += 1
            room["commands"].append({"seq": room["seq"], "action": "media_deleted", "value": item_id, "ts": now})
        if len(room["commands"]) > 100:
            room["commands"] = room["commands"][-100:]
        room["updatedAt"] = time.time()
        cond.notify_all()
    return True


def parse_byte_range(range_header, total_size):
    """Parsea cabeceras HTTP Range: bytes=start-end para streaming/vídeo HTML5."""
    if not range_header or total_size <= 0:
        return None
    m = re.match(r"^\s*bytes=(\d*)-(\d*)\s*$", str(range_header), re.IGNORECASE)
    if not m:
        return None
    start_s, end_s = m.group(1), m.group(2)
    if start_s == "" and end_s == "":
        return None
    if start_s == "":
        suffix = int(end_s)
        if suffix <= 0:
            return None
        start = max(0, total_size - suffix)
        end = total_size - 1
    else:
        start = int(start_s)
        end = int(end_s) if end_s else (total_size - 1)
    if start >= total_size or start > end:
        return "invalid"
    end = min(end, total_size - 1)
    return (start, end)
