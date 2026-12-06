#!/usr/bin/env python3
"""
PlayWeb - Backend Multimedia Web (Python 3 stdlib, cero dependencias)
Listo para desplegar en Render, Railway, Fly.io, Docker o servidor propio.
Sirve la SPA web, proxy CORS/HLS/IPTV seguro, Radios Españolas, TV TDT España,
IPTV Smarters (Xtream Codes + M3U) y Buscador de YouTube.
"""

import base64
import gzip
import hashlib
import hmac
import http.client
import io
import ipaddress
import json
import math
import os
import re
import secrets
import socket
import ssl
import struct
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
PUBLIC_DIR = os.path.join(BASE_DIR, "public")
DATA_DIR = os.path.join(BASE_DIR, "data")
PUBLIC_DATA_DIR = os.environ.get("DATA_DIR") or DATA_DIR
PUBLIC_PLAYLISTS_FILE = os.path.join(PUBLIC_DATA_DIR, "public_playlists.json")
SYNC_PROFILES_FILE = os.path.join(PUBLIC_DATA_DIR, "sync_profiles.json")
IPTV_SHARES_FILE = os.path.join(PUBLIC_DATA_DIR, "iptv_shares.json")
PLAYLISTS_LOCK = threading.Lock()
SYNC_LOCK = threading.Lock()
IPTV_SHARE_LOCK = threading.Lock()

HOST = os.environ.get("HOST", "0.0.0.0")
PORT = int(os.environ.get("PORT", "8080"))
ALLOW_PRIVATE_PROXY = os.environ.get("ALLOW_PRIVATE_PROXY", "0") == "1"
ACCESS_CODE = os.environ.get("ACCESS_CODE", "").strip()
ACCESS_SECRET = os.environ.get("ACCESS_SECRET", "").strip()
ACCESS_COOKIE_NAME = "playweb_access"
USER_AGENT = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
)

# Contexto SSL estricto para APIs en la nube (Firebase, Upstash, GitHub) y contexto tolerante solo para streams IPTV de terceros
STRICT_SSL_CTX = ssl.create_default_context()
SSL_CTX = ssl._create_unverified_context()
MAX_PROXY_STREAMS = max(8, int(os.environ.get("MAX_PROXY_STREAMS", "48")))
_PROXY_ACTIVE_SEM = threading.BoundedSemaphore(MAX_PROXY_STREAMS)


def _cloud_urlopen(req, timeout=10):
    return urllib.request.urlopen(req, timeout=timeout, context=STRICT_SSL_CTX)

# Caché simple en memoria: { key: (timestamp, data) }
CACHE = {}


def _get_access_signing_key():
    if ACCESS_SECRET:
        return hashlib.sha256(f"playweb-secret:{ACCESS_SECRET}".encode("utf-8")).digest()
    seed = f"playweb-access-v1:{ACCESS_CODE}:{os.environ.get('GITHUB_TOKEN', '')}:{os.environ.get('FIREBASE_DB_SECRET', '')}:{os.environ.get('UPSTASH_REDIS_REST_TOKEN', '')}"
    return hashlib.sha256(seed.encode("utf-8")).digest()


def _make_access_token(ttl_seconds=30 * 86400):
    exp = int(time.time()) + int(ttl_seconds)
    nonce = secrets.token_hex(8)
    code_fp = hashlib.sha256(ACCESS_CODE.encode("utf-8")).hexdigest()[:12]
    payload = f"{exp}.{nonce}.{code_fp}"
    sig = hmac.new(_get_access_signing_key(), payload.encode("utf-8"), hashlib.sha256).hexdigest()
    return f"{payload}.{sig}", exp


def _verify_access_token(token):
    if not ACCESS_CODE:
        return True
    raw = str(token or "").strip()
    parts = raw.split(".")
    if len(parts) != 4:
        return False
    exp_str, nonce, code_fp, sig = parts
    try:
        exp = int(exp_str)
    except ValueError:
        return False
    if exp < int(time.time()):
        return False
    expected_fp = hashlib.sha256(ACCESS_CODE.encode("utf-8")).hexdigest()[:12]
    if not hmac.compare_digest(code_fp, expected_fp):
        return False
    payload = f"{exp_str}.{nonce}.{code_fp}"
    expected_sig = hmac.new(_get_access_signing_key(), payload.encode("utf-8"), hashlib.sha256).hexdigest()
    return hmac.compare_digest(sig, expected_sig)


def _extract_cookie_value(cookie_header, name):
    if not cookie_header:
        return ""
    for part in cookie_header.split(";"):
        k, sep, v = part.strip().partition("=")
        if sep and k.strip() == name:
            return urllib.parse.unquote(v.strip())
    return ""


def cache_get(key, ttl_seconds):
    item = CACHE.get(key)
    if not item:
        return None
    ts, val = item
    if time.time() - ts > ttl_seconds:
        return None
    return val


def cache_set(key, val):
    CACHE[key] = (time.time(), val)


def is_safe_public_url(url):
    """Protección SSRF básica: impide acceder a IPs privadas/loopback/metadata desde el proxy público."""
    if not url or not isinstance(url, str):
        return False
    parsed = urllib.parse.urlparse(url.strip())
    if parsed.scheme not in ("http", "https"):
        return False
    host = (parsed.hostname or "").strip().lower()
    if not host:
        return False
    if ALLOW_PRIVATE_PROXY:
        return True
    if host in ("localhost", "ip6-localhost", "ip6-loopback") or host.endswith(".local") or host.endswith(".internal"):
        return False
    try:
        ip = ipaddress.ip_address(host)
        if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_multicast or ip.is_reserved or ip.is_unspecified:
            return False
    except ValueError:
        # Es un nombre de dominio; resolver DNS para validar que no apunte a IP interna
        try:
            infos = socket.getaddrinfo(host, parsed.port or (443 if parsed.scheme == "https" else 80), type=socket.SOCK_STREAM)
            for info in infos:
                addr = info[4][0]
                ip = ipaddress.ip_address(addr)
                if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_multicast or ip.is_reserved or ip.is_unspecified:
                    return False
        except Exception:
            # Si el DNS falla aquí, urlopen fallará igualmente de forma segura
            pass
    return True


def http_fetch(url, headers=None, timeout=15):
    req_headers = {
        "User-Agent": USER_AGENT,
        "Accept": "*/*",
        "Accept-Language": "es-ES,es;q=0.9,en;q=0.8",
    }
    if headers:
        req_headers.update(headers)
    req = urllib.request.Request(url, headers=req_headers)
    with urllib.request.urlopen(req, timeout=timeout, context=SSL_CTX) as resp:
        data = resp.read()
        content_type = resp.headers.get("Content-Type", "")
        final_url = resp.geturl()
        return data, content_type, final_url


def load_json_file(path, default):
    try:
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return default


# ---------------------------------------------------------------------------
# Listas de reproducción públicas y compartidas (persistencia local o en nube)
# ---------------------------------------------------------------------------

FIREBASE_DB_URL = os.environ.get("FIREBASE_DB_URL", "").strip().rstrip("/")
FIREBASE_DB_SECRET = os.environ.get("FIREBASE_DB_SECRET", "").strip()

UPSTASH_URL = os.environ.get("UPSTASH_REDIS_REST_URL", "").strip().rstrip("/")
UPSTASH_TOKEN = os.environ.get("UPSTASH_REDIS_REST_TOKEN", "").strip()
UPSTASH_KEY = os.environ.get("UPSTASH_PLAYLISTS_KEY", "playweb:public_playlists").strip()

_RAW_GIST_ID = os.environ.get("GITHUB_GIST_ID", "").strip().rstrip("/")
GITHUB_GIST_ID = _RAW_GIST_ID.split("/")[-1].split("?")[0].split("#")[0] if _RAW_GIST_ID else ""
GITHUB_TOKEN = os.environ.get("GITHUB_TOKEN", "").strip()
GITHUB_GIST_FILE = os.environ.get("GITHUB_GIST_FILE", "public_playlists.json").strip()
GITHUB_GIST_DESC = "PlayWeb Public Playlists"

_PLAYLISTS_MEM_CACHE = None
_PLAYLISTS_MEM_TS = 0.0
_PLAYLISTS_MEM_TTL = 1.5
_PLAYLISTS_LAST_ERROR = ""
_PLAYLISTS_VERSION = 1
_PLAYLISTS_EVENTS_COND = threading.Condition()


def _notify_playlists_changed():
    global _PLAYLISTS_VERSION
    with _PLAYLISTS_EVENTS_COND:
        _PLAYLISTS_VERSION += 1
        _PLAYLISTS_EVENTS_COND.notify_all()


# ---------------------------------------------------------------------------
# Salas de mando a distancia (Móvil -> PC / Smart TV) en memoria
# ---------------------------------------------------------------------------

_REMOTE_ROOMS_LOCK = threading.Lock()
_REMOTE_ROOMS = {}
_REMOTE_ROOM_TTL = 12 * 3600


def _sanitize_remote_id(val, min_len=6, max_len=48):
    clean = re.sub(r"[^a-zA-Z0-9_-]", "", str(val or "").strip())
    if len(clean) < min_len:
        raise ValueError("Identificador de sala remota inválido.")
    return clean[:max_len]


def _cleanup_stale_remote_rooms(now):
    stale = [rid for rid, r in _REMOTE_ROOMS.items() if now - r.get("updatedAt", 0) > _REMOTE_ROOM_TTL]
    for rid in stale:
        _REMOTE_ROOMS.pop(rid, None)
    if len(_REMOTE_ROOMS) > 500:
        oldest = sorted(_REMOTE_ROOMS.items(), key=lambda kv: kv[1].get("updatedAt", 0))[:100]
        for rid, _ in oldest:
            _REMOTE_ROOMS.pop(rid, None)


def _ensure_remote_room(room_id_raw, secret_raw, create=False):
    room_id = _sanitize_remote_id(room_id_raw, 4, 32)
    secret = _sanitize_remote_id(secret_raw, 8, 64)
    now = time.time()
    with _REMOTE_ROOMS_LOCK:
        _cleanup_stale_remote_rooms(now)
        room = _REMOTE_ROOMS.get(room_id)
        if not room:
            if not create:
                return None
            room = {
                "secret": secret,
                "cond": threading.Condition(),
                "seq": 0,
                "commands": [],
                "state": {},
                "updatedAt": now,
            }
            _REMOTE_ROOMS[room_id] = room
            return room
        if not hmac.compare_digest(room["secret"], secret):
            raise PermissionError("Código secreto de sala remota incorrecto.")
        room["updatedAt"] = now
        return room


def is_ephemeral_environment():
    return bool(
        os.environ.get("RENDER")
        or os.environ.get("RENDER_SERVICE_ID")
        or os.environ.get("RAILWAY_ENVIRONMENT")
        or os.environ.get("FLY_APP_NAME")
    )


def get_playlists_storage_mode():
    if FIREBASE_DB_URL:
        return "firebase"
    if UPSTASH_URL and UPSTASH_TOKEN:
        return "upstash"
    if GITHUB_TOKEN:
        return "github_gist"
    return "local_file"


def _firebase_playlists_url():
    base = f"{FIREBASE_DB_URL}/playweb_playlists.json"
    if FIREBASE_DB_SECRET:
        return f"{base}?auth={urllib.parse.quote(FIREBASE_DB_SECRET, safe='')}"
    return base


def _load_playlists_firebase():
    req = urllib.request.Request(_firebase_playlists_url(), method="GET")
    with _cloud_urlopen(req, timeout=8) as resp:
        raw = resp.read().decode("utf-8", errors="replace").strip()
    if not raw or raw == "null":
        return []
    return _parse_playlists_payload(json.loads(raw))


def _save_playlists_firebase(playlists):
    payload = json.dumps(playlists, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(
        _firebase_playlists_url(),
        data=payload,
        headers={"Content-Type": "application/json"},
        method="PUT",
    )
    with _cloud_urlopen(req, timeout=8) as resp:
        resp.read()


def _github_headers(with_json=False):
    h = {
        "Authorization": f"Bearer {GITHUB_TOKEN}",
        "Accept": "application/vnd.github+json",
        "User-Agent": "PlayWeb/1.0",
    }
    if with_json:
        h["Content-Type"] = "application/json"
    return h


def _ensure_github_gist_id():
    """Si solo se configuró GITHUB_TOKEN sin GITHUB_GIST_ID, busca o crea automáticamente un Gist privado."""
    global GITHUB_GIST_ID
    if GITHUB_GIST_ID:
        return GITHUB_GIST_ID

    req = urllib.request.Request(
        "https://api.github.com/gists?per_page=100",
        headers=_github_headers(),
        method="GET",
    )
    try:
        with _cloud_urlopen(req, timeout=10) as resp:
            gists = json.loads(resp.read().decode("utf-8", errors="replace"))
    except urllib.error.HTTPError as e:
        if e.code in (401, 403, 404):
            raise RuntimeError(f"GitHub rechazó el acceso a Gists (HTTP {e.code}). Usa un Classic Token con permiso 'gist' o Firebase/Upstash.")
        raise
    if isinstance(gists, list):
        for g in gists:
            files = g.get("files") or {}
            if GITHUB_GIST_FILE in files or (g.get("description") or "").strip() == GITHUB_GIST_DESC:
                GITHUB_GIST_ID = str(g.get("id") or "").strip()
                if GITHUB_GIST_ID:
                    print(f"[Playlists] Gist encontrado automáticamente: {GITHUB_GIST_ID}", flush=True)
                    return GITHUB_GIST_ID

    # No existe todavía: crear uno secreto automáticamente
    create_payload = json.dumps({
        "description": GITHUB_GIST_DESC,
        "public": False,
        "files": {GITHUB_GIST_FILE: {"content": "[]"}},
    }).encode("utf-8")
    create_req = urllib.request.Request(
        "https://api.github.com/gists",
        data=create_payload,
        headers=_github_headers(with_json=True),
        method="POST",
    )
    with _cloud_urlopen(create_req, timeout=10) as resp:
        created = json.loads(resp.read().decode("utf-8", errors="replace"))
    GITHUB_GIST_ID = str(created.get("id") or "").strip()
    if not GITHUB_GIST_ID:
        raise RuntimeError("GitHub no devolvió ID al crear el Gist automático.")
    print(f"[Playlists] Gist privado creado automáticamente: {GITHUB_GIST_ID}", flush=True)
    return GITHUB_GIST_ID


def _parse_playlists_payload(data):
    if isinstance(data, dict) and isinstance(data.get("playlists"), list):
        return data["playlists"]
    return data if isinstance(data, list) else []


def _load_playlists_local():
    return _parse_playlists_payload(load_json_file(PUBLIC_PLAYLISTS_FILE, []))


def _save_playlists_local(playlists):
    os.makedirs(PUBLIC_DATA_DIR, exist_ok=True)
    tmp_path = PUBLIC_PLAYLISTS_FILE + ".tmp"
    with open(tmp_path, "w", encoding="utf-8") as f:
        json.dump(playlists, f, ensure_ascii=False, indent=2)
    os.replace(tmp_path, PUBLIC_PLAYLISTS_FILE)


def _load_playlists_upstash():
    req = urllib.request.Request(
        f"{UPSTASH_URL}/get/{urllib.parse.quote(UPSTASH_KEY, safe='')}",
        headers={"Authorization": f"Bearer {UPSTASH_TOKEN}"},
        method="GET",
    )
    with _cloud_urlopen(req, timeout=8) as resp:
        data = json.loads(resp.read().decode("utf-8", errors="replace"))
    raw_val = data.get("result")
    if not raw_val:
        return []
    parsed = json.loads(raw_val) if isinstance(raw_val, str) else raw_val
    return _parse_playlists_payload(parsed)


def _save_playlists_upstash(playlists):
    payload = json.dumps(["SET", UPSTASH_KEY, json.dumps(playlists, ensure_ascii=False)]).encode("utf-8")
    req = urllib.request.Request(
        UPSTASH_URL,
        data=payload,
        headers={
            "Authorization": f"Bearer {UPSTASH_TOKEN}",
            "Content-Type": "application/json",
        },
        method="POST",
    )
    with _cloud_urlopen(req, timeout=8) as resp:
        resp.read()


def _load_playlists_gist():
    gist_id = _ensure_github_gist_id()
    req = urllib.request.Request(
        f"https://api.github.com/gists/{urllib.parse.quote(gist_id, safe='')}",
        headers=_github_headers(),
        method="GET",
    )
    with _cloud_urlopen(req, timeout=10) as resp:
        data = json.loads(resp.read().decode("utf-8", errors="replace"))
    files = data.get("files") or {}
    file_obj = files.get(GITHUB_GIST_FILE)
    if not file_obj:
        # Tomar el primer archivo .json si el nombre difiere
        for fobj in files.values():
            if isinstance(fobj, dict) and fobj.get("content") is not None:
                file_obj = fobj
                break
    if not file_obj or not file_obj.get("content"):
        return []
    return _parse_playlists_payload(json.loads(file_obj["content"]))


def _save_playlists_gist(playlists):
    gist_id = _ensure_github_gist_id()
    payload = json.dumps({
        "files": {
            GITHUB_GIST_FILE: {
                "content": json.dumps(playlists, ensure_ascii=False, indent=2),
            }
        }
    }).encode("utf-8")
    req = urllib.request.Request(
        f"https://api.github.com/gists/{urllib.parse.quote(gist_id, safe='')}",
        data=payload,
        headers=_github_headers(with_json=True),
        method="PATCH",
    )
    with _cloud_urlopen(req, timeout=10) as resp:
        resp.read()


def load_public_playlists(force_refresh=False):
    global _PLAYLISTS_MEM_CACHE, _PLAYLISTS_MEM_TS, _PLAYLISTS_LAST_ERROR
    now = time.time()
    if not force_refresh and _PLAYLISTS_MEM_CACHE is not None and (now - _PLAYLISTS_MEM_TS) < _PLAYLISTS_MEM_TTL:
        return json.loads(json.dumps(_PLAYLISTS_MEM_CACHE))

    mode = get_playlists_storage_mode()
    try:
        if mode == "firebase":
            items = _load_playlists_firebase()
        elif mode == "upstash":
            items = _load_playlists_upstash()
        elif mode == "github_gist":
            items = _load_playlists_gist()
        else:
            items = _load_playlists_local()
        _PLAYLISTS_MEM_CACHE = items
        _PLAYLISTS_MEM_TS = now
        _PLAYLISTS_LAST_ERROR = ""
        return json.loads(json.dumps(items))
    except Exception as e:
        _PLAYLISTS_LAST_ERROR = f"Lectura ({mode}): {e}"
        print(f"[Playlists] Error leyendo almacenamiento ({mode}): {e}")
        if _PLAYLISTS_MEM_CACHE is not None:
            return json.loads(json.dumps(_PLAYLISTS_MEM_CACHE))
        return _load_playlists_local()


def save_public_playlists(playlists):
    global _PLAYLISTS_MEM_CACHE, _PLAYLISTS_MEM_TS, _PLAYLISTS_LAST_ERROR
    mode = get_playlists_storage_mode()
    # Guardar siempre copia local rápida además del backend en nube
    try:
        _save_playlists_local(playlists)
    except Exception:
        pass
    try:
        if mode == "firebase":
            _save_playlists_firebase(playlists)
        elif mode == "upstash":
            _save_playlists_upstash(playlists)
        elif mode == "github_gist":
            _save_playlists_gist(playlists)
        _PLAYLISTS_LAST_ERROR = ""
    except Exception as e:
        _PLAYLISTS_LAST_ERROR = f"Escritura ({mode}): {e}"
        print(f"[Playlists] Error guardando en nube ({mode}): {e}")
        raise
    _PLAYLISTS_MEM_CACHE = json.loads(json.dumps(playlists))
    _PLAYLISTS_MEM_TS = time.time()
    _notify_playlists_changed()


# ---------------------------------------------------------------------------
# Perfiles de sincronización entre dispositivos (sin registro)
# ---------------------------------------------------------------------------

GITHUB_SYNC_FILE = "sync_profiles.json"


def _sanitize_sync_token(token):
    t = re.sub(r"[^a-zA-Z0-9_-]", "", str(token or "").strip())
    if len(t) < 8:
        raise ValueError("Token de sincronización inválido.")
    return t[:96]


def _sanitize_sync_profile(raw):
    if not isinstance(raw, dict):
        raw = {}
    if isinstance(raw.get("encrypted"), dict):
        enc = _sanitize_encrypted_envelope(raw["encrypted"])
        return {
            "encrypted": enc,
            "updatedAt": int(raw.get("updatedAt") or time.time()),
        }
    favs = raw.get("favorites")
    priv = raw.get("privatePlaylists")
    iptv = raw.get("iptvProfiles")
    return {
        "favorites": favs[:300] if isinstance(favs, list) else [],
        "privatePlaylists": priv[:200] if isinstance(priv, list) else [],
        "iptvProfiles": iptv[:30] if isinstance(iptv, list) else [],
        "updatedAt": int(raw.get("updatedAt") or time.time()),
    }


def _load_sync_profile(sync_token):
    token = _sanitize_sync_token(sync_token)
    mode = get_playlists_storage_mode()

    if mode == "firebase":
        base = f"{FIREBASE_DB_URL}/playweb_sync/{urllib.parse.quote(token, safe='')}.json"
        url = f"{base}?auth={urllib.parse.quote(FIREBASE_DB_SECRET, safe='')}" if FIREBASE_DB_SECRET else base
        req = urllib.request.Request(url, method="GET")
        with _cloud_urlopen(req, timeout=8) as resp:
            raw = resp.read().decode("utf-8", errors="replace").strip()
        if not raw or raw == "null":
            return None
        return _sanitize_sync_profile(json.loads(raw))

    if mode == "upstash":
        key = f"playweb:sync:{token}"
        req = urllib.request.Request(
            f"{UPSTASH_URL}/get/{urllib.parse.quote(key, safe='')}",
            headers={"Authorization": f"Bearer {UPSTASH_TOKEN}"},
            method="GET",
        )
        with _cloud_urlopen(req, timeout=8) as resp:
            data = json.loads(resp.read().decode("utf-8", errors="replace"))
        raw_val = data.get("result")
        if not raw_val:
            return None
        return _sanitize_sync_profile(json.loads(raw_val) if isinstance(raw_val, str) else raw_val)

    if mode == "github_gist":
        gist_id = _ensure_github_gist_id()
        req = urllib.request.Request(
            f"https://api.github.com/gists/{urllib.parse.quote(gist_id, safe='')}",
            headers=_github_headers(),
            method="GET",
        )
        with _cloud_urlopen(req, timeout=10) as resp:
            data = json.loads(resp.read().decode("utf-8", errors="replace"))
        fobj = (data.get("files") or {}).get(GITHUB_SYNC_FILE)
        if not fobj or not fobj.get("content"):
            return None
        all_profiles = json.loads(fobj["content"])
        if isinstance(all_profiles, dict) and token in all_profiles:
            return _sanitize_sync_profile(all_profiles[token])
        return None

    all_profiles = load_json_file(SYNC_PROFILES_FILE, {})
    if isinstance(all_profiles, dict) and token in all_profiles:
        return _sanitize_sync_profile(all_profiles[token])
    return None


def _save_sync_profile(sync_token, profile_raw):
    token = _sanitize_sync_token(sync_token)
    profile = _sanitize_sync_profile(profile_raw)
    profile["updatedAt"] = int(time.time())
    mode = get_playlists_storage_mode()

    # Guardar siempre respaldo local
    try:
        all_local = load_json_file(SYNC_PROFILES_FILE, {})
        if not isinstance(all_local, dict):
            all_local = {}
        all_local[token] = profile
        os.makedirs(PUBLIC_DATA_DIR, exist_ok=True)
        tmp_path = SYNC_PROFILES_FILE + ".tmp"
        with open(tmp_path, "w", encoding="utf-8") as f:
            json.dump(all_local, f, ensure_ascii=False, indent=2)
        os.replace(tmp_path, SYNC_PROFILES_FILE)
    except Exception:
        pass

    if mode == "firebase":
        base = f"{FIREBASE_DB_URL}/playweb_sync/{urllib.parse.quote(token, safe='')}.json"
        url = f"{base}?auth={urllib.parse.quote(FIREBASE_DB_SECRET, safe='')}" if FIREBASE_DB_SECRET else base
        req = urllib.request.Request(
            url,
            data=json.dumps(profile, ensure_ascii=False).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="PUT",
        )
        with _cloud_urlopen(req, timeout=8) as resp:
            resp.read()
        return profile

    if mode == "upstash":
        key = f"playweb:sync:{token}"
        payload = json.dumps(["SET", key, json.dumps(profile, ensure_ascii=False)]).encode("utf-8")
        req = urllib.request.Request(
            UPSTASH_URL,
            data=payload,
            headers={"Authorization": f"Bearer {UPSTASH_TOKEN}", "Content-Type": "application/json"},
            method="POST",
        )
        with _cloud_urlopen(req, timeout=8) as resp:
            resp.read()
        return profile

    if mode == "github_gist":
        gist_id = _ensure_github_gist_id()
        get_req = urllib.request.Request(
            f"https://api.github.com/gists/{urllib.parse.quote(gist_id, safe='')}",
            headers=_github_headers(),
            method="GET",
        )
        with _cloud_urlopen(get_req, timeout=10) as resp:
            data = json.loads(resp.read().decode("utf-8", errors="replace"))
        fobj = (data.get("files") or {}).get(GITHUB_SYNC_FILE)
        all_profiles = {}
        if fobj and fobj.get("content"):
            try:
                parsed = json.loads(fobj["content"])
                if isinstance(parsed, dict):
                    all_profiles = parsed
            except Exception:
                pass
        all_profiles[token] = profile
        patch_payload = json.dumps({
            "files": {
                GITHUB_SYNC_FILE: {
                    "content": json.dumps(all_profiles, ensure_ascii=False, indent=2),
                }
            }
        }).encode("utf-8")
        patch_req = urllib.request.Request(
            f"https://api.github.com/gists/{urllib.parse.quote(gist_id, safe='')}",
            data=patch_payload,
            headers=_github_headers(with_json=True),
            method="PATCH",
        )
        with _cloud_urlopen(patch_req, timeout=10) as resp:
            resp.read()
        return profile

    return profile


# ---------------------------------------------------------------------------
# Compartir configuración IPTV cifrada extremo a extremo (Zero-Knowledge)
# ---------------------------------------------------------------------------

GITHUB_IPTV_FILE = "iptv_shares.json"
_RATE_LIMIT_LOCK = threading.Lock()
_RATE_LIMIT_BUCKETS = {}


def _check_rate_limit(scope, client_ip, max_requests=25, window_seconds=60):
    now = time.time()
    key = f"{scope}:{client_ip or 'unknown'}"
    with _RATE_LIMIT_LOCK:
        hits = [ts for ts in _RATE_LIMIT_BUCKETS.get(key, []) if (now - ts) < window_seconds]
        if len(hits) >= max_requests:
            _RATE_LIMIT_BUCKETS[key] = hits
            return False
        hits.append(now)
        _RATE_LIMIT_BUCKETS[key] = hits
        if len(_RATE_LIMIT_BUCKETS) > 1000:
            stale = [k for k, v in _RATE_LIMIT_BUCKETS.items() if not v or (now - v[-1]) >= window_seconds]
            for k in stale:
                _RATE_LIMIT_BUCKETS.pop(k, None)
    return True


def _hash_secret_id(raw):
    val = str(raw or "").strip()
    if not val:
        return ""
    return hashlib.sha256(val.encode("utf-8")).hexdigest()[:32]


def _normalize_iptv_share_id(raw):
    clean = re.sub(r"[^a-fA-F0-9]", "", str(raw or "").strip().lower())
    if len(clean) < 16 or len(clean) > 64:
        raise ValueError("Identificador de enlace IPTV inválido.")
    return clean


def _sanitize_encrypted_envelope(enc):
    if not isinstance(enc, dict):
        raise ValueError("Falta el paquete cifrado.")
    if int(enc.get("v") or 0) != 1:
        raise ValueError("Versión de cifrado no soportada.")
    alg = str(enc.get("alg") or "").strip()
    if alg not in ("AES-GCM", "HMAC-CTR"):
        raise ValueError("Algoritmo de cifrado no permitido.")
    iv = str(enc.get("iv") or "").strip()
    ct = str(enc.get("ct") or "").strip()
    if not iv or not ct or len(iv) > 128 or len(ct) > 2_200_000:
        raise ValueError("Datos cifrados inválidos o demasiado grandes.")
    out = {"v": 1, "alg": alg, "iv": iv, "ct": ct}
    if alg == "HMAC-CTR":
        mac = str(enc.get("mac") or "").strip()
        if not mac or len(mac) > 128:
            raise ValueError("Falta etiqueta de integridad HMAC.")
        out["mac"] = mac
    return out


def _purge_expired_iptv_shares(all_shares):
    if not isinstance(all_shares, dict):
        return {}, False
    now = int(time.time())
    changed = False
    cleaned = {}
    for k, v in all_shares.items():
        if not isinstance(v, dict):
            changed = True
            continue
        exp = int(v.get("expiresAt") or 0)
        if exp > 0 and exp < now:
            changed = True
            continue
        cleaned[k] = v
    return cleaned, changed


def _load_all_iptv_shares_gist():
    gist_id = _ensure_github_gist_id()
    req = urllib.request.Request(
        f"https://api.github.com/gists/{urllib.parse.quote(gist_id, safe='')}",
        headers=_github_headers(),
        method="GET",
    )
    with _cloud_urlopen(req, timeout=10) as resp:
        data = json.loads(resp.read().decode("utf-8", errors="replace"))
    fobj = (data.get("files") or {}).get(GITHUB_IPTV_FILE)
    if not fobj or not fobj.get("content"):
        return {}
    parsed = json.loads(fobj["content"])
    return parsed if isinstance(parsed, dict) else {}


def _save_all_iptv_shares_gist(all_shares):
    gist_id = _ensure_github_gist_id()
    patch_payload = json.dumps({
        "files": {
            GITHUB_IPTV_FILE: {
                "content": json.dumps(all_shares, ensure_ascii=False, indent=2),
            }
        }
    }).encode("utf-8")
    patch_req = urllib.request.Request(
        f"https://api.github.com/gists/{urllib.parse.quote(gist_id, safe='')}",
        data=patch_payload,
        headers=_github_headers(with_json=True),
        method="PATCH",
    )
    with _cloud_urlopen(patch_req, timeout=10) as resp:
        resp.read()


def _load_iptv_share(raw_id):
    share_id = _normalize_iptv_share_id(raw_id)
    mode = get_playlists_storage_mode()
    entry = None

    if mode == "firebase":
        base = f"{FIREBASE_DB_URL}/playweb_iptv_shares/{urllib.parse.quote(share_id, safe='')}.json"
        url = f"{base}?auth={urllib.parse.quote(FIREBASE_DB_SECRET, safe='')}" if FIREBASE_DB_SECRET else base
        req = urllib.request.Request(url, method="GET")
        with _cloud_urlopen(req, timeout=8) as resp:
            raw = resp.read().decode("utf-8", errors="replace").strip()
        if raw and raw != "null":
            entry = json.loads(raw)
    elif mode == "upstash":
        key = f"playweb:iptv_share:{share_id}"
        req = urllib.request.Request(
            f"{UPSTASH_URL}/get/{urllib.parse.quote(key, safe='')}",
            headers={"Authorization": f"Bearer {UPSTASH_TOKEN}"},
            method="GET",
        )
        with _cloud_urlopen(req, timeout=8) as resp:
            data = json.loads(resp.read().decode("utf-8", errors="replace"))
        raw_val = data.get("result")
        if raw_val:
            entry = json.loads(raw_val) if isinstance(raw_val, str) else raw_val
    elif mode == "github_gist":
        all_shares, changed = _purge_expired_iptv_shares(_load_all_iptv_shares_gist())
        if changed:
            try:
                _save_all_iptv_shares_gist(all_shares)
            except Exception:
                pass
        entry = all_shares.get(share_id)
    else:
        all_local, _ = _purge_expired_iptv_shares(load_json_file(IPTV_SHARES_FILE, {}))
        entry = all_local.get(share_id)

    if not isinstance(entry, dict) or not isinstance(entry.get("encrypted"), dict):
        return None
    exp = int(entry.get("expiresAt") or 0)
    if exp > 0 and exp < int(time.time()):
        try:
            _delete_iptv_share(share_id, owner_token="", skip_owner_check=True)
        except Exception:
            pass
        return None
    return entry


def _save_iptv_share(share_id_raw, encrypted_raw, owner_token="", ttl_seconds=604800):
    share_id = _normalize_iptv_share_id(share_id_raw)
    encrypted = _sanitize_encrypted_envelope(encrypted_raw)
    owner_hash = _hash_secret_id(owner_token)
    mode = get_playlists_storage_mode()

    existing = _load_iptv_share(share_id)
    if existing and existing.get("ownerHash") and owner_hash and not hmac.compare_digest(existing["ownerHash"], owner_hash):
        raise PermissionError("Conflicto con un código existente; genera un código nuevo.")

    ttl = int(ttl_seconds or 0)
    if ttl < 0:
        ttl = 0
    if ttl > 90 * 86400:
        ttl = 90 * 86400
    now = int(time.time())
    expires_at = (now + ttl) if ttl > 0 else 0

    entry = {
        "id": share_id,
        "ownerHash": owner_hash,
        "updatedAt": now,
        "expiresAt": expires_at,
        "encrypted": encrypted,
    }

    try:
        all_local, _ = _purge_expired_iptv_shares(load_json_file(IPTV_SHARES_FILE, {}))
        all_local[share_id] = entry
        os.makedirs(PUBLIC_DATA_DIR, exist_ok=True)
        tmp_path = IPTV_SHARES_FILE + ".tmp"
        with open(tmp_path, "w", encoding="utf-8") as f:
            json.dump(all_local, f, ensure_ascii=False, indent=2)
        os.replace(tmp_path, IPTV_SHARES_FILE)
    except Exception:
        pass

    if mode == "firebase":
        base = f"{FIREBASE_DB_URL}/playweb_iptv_shares/{urllib.parse.quote(share_id, safe='')}.json"
        url = f"{base}?auth={urllib.parse.quote(FIREBASE_DB_SECRET, safe='')}" if FIREBASE_DB_SECRET else base
        req = urllib.request.Request(
            url,
            data=json.dumps(entry, ensure_ascii=False).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="PUT",
        )
        with _cloud_urlopen(req, timeout=8) as resp:
            resp.read()
        return entry

    if mode == "upstash":
        key = f"playweb:iptv_share:{share_id}"
        if expires_at > 0:
            payload = json.dumps(["SET", key, json.dumps(entry, ensure_ascii=False), "EX", str(ttl)]).encode("utf-8")
        else:
            payload = json.dumps(["SET", key, json.dumps(entry, ensure_ascii=False)]).encode("utf-8")
        req = urllib.request.Request(
            UPSTASH_URL,
            data=payload,
            headers={"Authorization": f"Bearer {UPSTASH_TOKEN}", "Content-Type": "application/json"},
            method="POST",
        )
        with _cloud_urlopen(req, timeout=8) as resp:
            resp.read()
        return entry

    if mode == "github_gist":
        all_shares, _ = _purge_expired_iptv_shares(_load_all_iptv_shares_gist())
        all_shares[share_id] = entry
        _save_all_iptv_shares_gist(all_shares)
        return entry

    return entry


def _delete_iptv_share(raw_id, owner_token="", skip_owner_check=False):
    share_id = _normalize_iptv_share_id(raw_id)
    owner_hash = _hash_secret_id(owner_token)
    if not skip_owner_check:
        existing = _load_iptv_share(share_id)
        if not existing:
            return False
        if existing.get("ownerHash") and (not owner_hash or not hmac.compare_digest(existing["ownerHash"], owner_hash)):
            raise PermissionError("Solo el autor puede revocar este código IPTV.")
    mode = get_playlists_storage_mode()

    try:
        all_local = load_json_file(IPTV_SHARES_FILE, {})
        if isinstance(all_local, dict) and share_id in all_local:
            all_local.pop(share_id, None)
            tmp_path = IPTV_SHARES_FILE + ".tmp"
            with open(tmp_path, "w", encoding="utf-8") as f:
                json.dump(all_local, f, ensure_ascii=False, indent=2)
            os.replace(tmp_path, IPTV_SHARES_FILE)
    except Exception:
        pass

    if mode == "firebase":
        base = f"{FIREBASE_DB_URL}/playweb_iptv_shares/{urllib.parse.quote(share_id, safe='')}.json"
        url = f"{base}?auth={urllib.parse.quote(FIREBASE_DB_SECRET, safe='')}" if FIREBASE_DB_SECRET else base
        req = urllib.request.Request(url, method="DELETE")
        with _cloud_urlopen(req, timeout=8) as resp:
            resp.read()
    elif mode == "upstash":
        key = f"playweb:iptv_share:{share_id}"
        payload = json.dumps(["DEL", key]).encode("utf-8")
        req = urllib.request.Request(
            UPSTASH_URL,
            data=payload,
            headers={"Authorization": f"Bearer {UPSTASH_TOKEN}", "Content-Type": "application/json"},
            method="POST",
        )
        with _cloud_urlopen(req, timeout=8) as resp:
            resp.read()
    elif mode == "github_gist":
        all_shares = _load_all_iptv_shares_gist()
        if share_id in all_shares:
            all_shares.pop(share_id, None)
            _save_all_iptv_shares_gist(all_shares)
    return True


def sanitize_playlist_item(raw, default_added_by_name="", default_added_by_hash=""):
    if not isinstance(raw, dict):
        return None
    video_id = str(raw.get("videoId") or "").strip()[:64]
    item_id = str(raw.get("id") or video_id or uuid.uuid4().hex[:8]).strip()[:64]
    title = str(raw.get("title") or raw.get("name") or "Sin título").strip()[:200]
    if not title:
        title = "Sin título"
    added_by_name = str(raw.get("addedByName") or default_added_by_name or "").strip()[:40]
    added_by_hash = str(raw.get("addedByHash") or default_added_by_hash or "").strip()[:32]
    out = {
        "id": item_id,
        "videoId": video_id,
        "title": title,
        "channel": str(raw.get("channel") or raw.get("subtitle") or "").strip()[:140],
        "duration": str(raw.get("duration") or "").strip()[:32],
        "thumbnail": str(raw.get("thumbnail") or raw.get("logo") or "").strip()[:500],
        "audioOnly": bool(raw.get("audioOnly", True)),
        "addedAt": int(raw.get("addedAt") or time.time()),
    }
    if added_by_name:
        out["addedByName"] = added_by_name
    if added_by_hash:
        out["addedByHash"] = added_by_hash
    return out


def sanitize_public_playlist(raw, owner_token, existing=None):
    name = str(raw.get("name") or "").strip()[:120]
    if not name:
        raise ValueError("El nombre de la lista es obligatorio.")
    description = str(raw.get("description") or "").strip()[:300]
    vis_raw = str(raw.get("visibility") or (existing.get("visibility") if existing else "public") or "public").strip().lower()
    if vis_raw == "shared":
        visibility = "shared"
    elif vis_raw == "unlisted":
        visibility = "unlisted"
    else:
        visibility = "public"

    if visibility == "shared":
        allow_collab = True
    elif visibility == "unlisted":
        if "allowCollab" in raw:
            allow_collab = bool(raw.get("allowCollab"))
        elif existing is not None:
            allow_collab = bool(existing.get("allowCollab", True))
        else:
            allow_collab = True
    else:
        allow_collab = False

    owner_name = str(raw.get("ownerName") or (existing.get("ownerName") if existing else "") or "").strip()[:40]
    existing_by_id = {}
    existing_by_vid = {}
    if existing and isinstance(existing.get("items"), list):
        for old_it in existing["items"]:
            if not isinstance(old_it, dict):
                continue
            if old_it.get("id"):
                existing_by_id[old_it["id"]] = old_it
            if old_it.get("videoId"):
                existing_by_vid[old_it["videoId"]] = old_it

    owner_hash = _hash_secret_id(owner_token)[:16]
    raw_items = raw.get("items")
    if isinstance(raw_items, list):
        items = []
        for it in raw_items[:500]:
            old_match = None
            if isinstance(it, dict):
                old_match = existing_by_id.get(it.get("id")) or existing_by_vid.get(it.get("videoId"))
            def_name = (old_match or {}).get("addedByName") or owner_name
            def_hash = (old_match or {}).get("addedByHash") or owner_hash
            cleaned = sanitize_playlist_item(it, default_added_by_name=def_name, default_added_by_hash=def_hash)
            if cleaned:
                items.append(cleaned)
    elif existing is not None:
        items = existing.get("items", [])
    else:
        items = []

    now = int(time.time())
    pl_id = str(raw.get("id") or (existing.get("id") if existing else "") or uuid.uuid4().hex[:8]).strip()[:64]
    pl_id = re.sub(r"[^a-zA-Z0-9_-]", "", pl_id) or uuid.uuid4().hex[:8]
    created_at = int(existing.get("createdAt") if existing else (raw.get("createdAt") or now))
    out = {
        "id": pl_id,
        "name": name,
        "description": description,
        "visibility": visibility,
        "allowCollab": allow_collab,
        "createdAt": created_at,
        "updatedAt": now,
        "items": items,
        "ownerToken": owner_token,
    }
    if owner_name:
        out["ownerName"] = owner_name
    return out


def serialize_public_playlist(pl, client_id=""):
    vis_raw = pl.get("visibility")
    if vis_raw == "shared":
        visibility = "shared"
    elif vis_raw == "unlisted":
        visibility = "unlisted"
    else:
        visibility = "public"
    allow_collab = True if visibility == "shared" else (bool(pl.get("allowCollab", True)) if visibility == "unlisted" else False)
    is_owner = bool(client_id and pl.get("ownerToken") == client_id)
    client_hash = _hash_secret_id(client_id)[:16] if client_id else ""

    safe_items = []
    for it in (pl.get("items") or []):
        if not isinstance(it, dict):
            continue
        item_hash = str(it.get("addedByHash") or "")
        added_by_mine = bool(client_hash and item_hash and hmac.compare_digest(item_hash, client_hash))
        safe_it = {
            "id": it.get("id", ""),
            "videoId": it.get("videoId", ""),
            "title": it.get("title", "Sin título"),
            "channel": it.get("channel", ""),
            "duration": it.get("duration", ""),
            "thumbnail": it.get("thumbnail", ""),
            "audioOnly": bool(it.get("audioOnly", True)),
            "addedAt": it.get("addedAt", 0),
            "addedByMine": added_by_mine,
            "canRemove": bool(is_owner or added_by_mine),
        }
        if it.get("addedByName"):
            safe_it["addedByName"] = it["addedByName"]
        safe_items.append(safe_it)

    return {
        "id": pl.get("id", ""),
        "name": pl.get("name", ""),
        "description": pl.get("description", ""),
        "ownerName": pl.get("ownerName", ""),
        "visibility": visibility,
        "allowCollab": allow_collab,
        "createdAt": pl.get("createdAt", 0),
        "updatedAt": pl.get("updatedAt", pl.get("createdAt", 0)),
        "items": safe_items,
        "isPublic": visibility in ("public", "shared"),
        "isShared": visibility == "shared",
        "isUnlisted": visibility == "unlisted",
        "isOwner": is_owner,
        "canAddItems": bool(is_owner or allow_collab),
    }


# ---------------------------------------------------------------------------
# Parseo M3U y detección inteligente de URL completa IPTV Smarters
# ---------------------------------------------------------------------------

def parse_m3u_content(text):
    lines = [l.strip() for l in text.splitlines() if l.strip()]
    items = []
    categories = set()
    current = None

    attr_re = re.compile(r'([\w-]+)="([^"]*)"')

    for line in lines:
        if line.startswith("#EXTINF"):
            attrs = dict(attr_re.findall(line))
            comma_idx = line.rfind(",")
            title = line[comma_idx + 1:].strip() if comma_idx != -1 else attrs.get("tvg-name", "Canal")
            group = attrs.get("group-title") or "General"
            categories.add(group)
            current = {
                "id": f"m3u_{len(items)}",
                "name": title or "Sin nombre",
                "logo": attrs.get("tvg-logo", ""),
                "tvgId": attrs.get("tvg-id", ""),
                "category": group,
                "url": "",
            }
        elif not line.startswith("#"):
            if current is not None:
                current["url"] = line
                items.append(current)
                current = None
            elif line.startswith("http://") or line.startswith("https://"):
                items.append({
                    "id": f"m3u_{len(items)}",
                    "name": f"Canal {len(items) + 1}",
                    "logo": "",
                    "tvgId": "",
                    "category": "General",
                    "url": line,
                })
                categories.add("General")

    return {
        "categories": sorted(categories),
        "channels": items,
        "total": len(items),
    }


def detect_iptv_url(full_url):
    """
    Detecta si una URL completa contiene credenciales Xtream Codes
    (ej: http://host:port/get.php?username=u&password=p&type=m3u_plus
    o http://host:port/player_api.php?username=u&password=p
    o http://host:port/live/user/pass/...)
    """
    full_url = full_url.strip()
    parsed = urllib.parse.urlparse(full_url)
    if not parsed.scheme:
        full_url = "http://" + full_url
        parsed = urllib.parse.urlparse(full_url)

    qs = urllib.parse.parse_qs(parsed.query)
    user = (qs.get("username") or qs.get("user") or [None])[0]
    pwd = (qs.get("password") or qs.get("pass") or [None])[0]

    base_url = f"{parsed.scheme}://{parsed.netloc}"

    if user and pwd:
        return {
            "mode": "xtream",
            "serverUrl": base_url,
            "username": user,
            "password": pwd,
            "fullUrl": full_url,
        }

    # Detectar formato /live/user/pass o /movie/user/pass
    parts = [p for p in parsed.path.split("/") if p]
    if len(parts) >= 3 and parts[0] in ("live", "movie", "series"):
        return {
            "mode": "xtream",
            "serverUrl": base_url,
            "username": parts[1],
            "password": parts[2],
            "fullUrl": full_url,
        }

    return {
        "mode": "m3u_url",
        "serverUrl": base_url,
        "fullUrl": full_url,
    }


# ---------------------------------------------------------------------------
# TV Española en directo (TDTChannels + IPTV-org Spain + Fallback local)
# ---------------------------------------------------------------------------

def map_tv_category(raw_cat):
    c = (raw_cat or "").strip().lower()
    if "general" in c or "nacional" in c:
        return "Generalistas"
    if "inform" in c or "notic" in c or "news" in c:
        return "Informativos"
    if "deport" in c or "sport" in c:
        return "Deportes"
    if "infantil" in c or "kids" in c or "niñ" in c:
        return "Infantiles"
    if "auton" in c or "local" in c or "region" in c or any(
        reg in c for reg in ["andaluc", "catalu", "madrid", "galicia", "valenc", "eusk", "vasc", "arag", "canari", "astur", "murci", "extrem", "castill", "balear", "navarr", "rioja"]
    ):
        return "Autonómicas"
    if "músic" in c or "music" in c:
        return "Música"
    if "cine" in c or "serie" in c or "entreten" in c or "document" in c or "cultur" in c:
        return "Entretenimiento"
    return raw_cat.strip() if raw_cat else "Otros"


def _norm_tv_name(name):
    s = (name or "").strip().lower()
    s = re.sub(r"\s*\(.*?\)\s*", " ", s)
    s = re.sub(r"\b(hd|sd|fhd|uhd|4k|es|esp)\b", "", s)
    s = re.sub(r"\s+", " ", s).strip()
    return s


def tv_channel_priority(name):
    n = _norm_tv_name(name)
    exact_order = [
        ("la 1", 1),
        ("tve 1", 1),
        ("la 2", 2),
        ("tve 2", 2),
        ("24h", 3),
        ("canal 24h", 3),
        ("canal 24 horas", 3),
        ("24 horas", 3),
        ("antena 3", 4),
        ("antena3", 4),
        ("cuatro", 5),
        ("telecinco", 6),
        ("lasexta", 7),
        ("la sexta", 7),
        ("teledeporte", 8),
        ("tdp", 8),
        ("clan", 9),
        ("clan tv", 9),
        ("neox", 10),
        ("nova", 11),
        ("mega", 12),
        ("atreseries", 13),
        ("fdf", 14),
        ("factoria de ficcion", 14),
        ("divinity", 15),
        ("energy", 16),
        ("be mad", 17),
        ("boing", 18),
        ("dmax", 19),
        ("trece", 20),
        ("paramount network", 21),
        ("dkiss", 22),
        ("ten", 23),
    ]
    for key, rank in exact_order:
        if n == key:
            return rank
    return 100


def fetch_spanish_tv():
    cached = cache_get("tv_es", 900)
    if cached:
        return cached

    channels = []
    seen_by_norm = {}
    source_used = []

    def add_or_merge_channel(ch_obj, aliases=None):
        norm = _norm_tv_name(ch_obj.get("name"))
        keys = [norm] + [_norm_tv_name(a) for a in (aliases or []) if a]
        existing = None
        for k in keys:
            if k and k in seen_by_norm:
                existing = seen_by_norm[k]
                break
        if existing is not None:
            existing_urls = {o.get("url") for o in existing.get("options", [])}
            for opt in ch_obj.get("options", []):
                if opt.get("url") and opt["url"] not in existing_urls:
                    existing["options"].append(opt)
                    existing_urls.add(opt["url"])
            if not existing.get("logo") and ch_obj.get("logo"):
                existing["logo"] = ch_obj["logo"]
            if not existing.get("web") and ch_obj.get("web"):
                existing["web"] = ch_obj["web"]
            for k in keys:
                if k:
                    seen_by_norm[k] = existing
            return
        channels.append(ch_obj)
        for k in keys:
            if k:
                seen_by_norm[k] = ch_obj

    # 1. Intentar TDTChannels JSON oficial
    try:
        raw, _, _ = http_fetch("https://www.tdtchannels.com/lists/tv.json", timeout=12)
        data = json.loads(raw.decode("utf-8", errors="replace"))
        for country in data.get("countries", []):
            cname = (country.get("name") or "").lower()
            if cname not in ("spain", "españa"):
                continue
            for ambit in country.get("ambits", []):
                ambit_name = ambit.get("name") or "Generalistas"
                cat = map_tv_category(ambit_name)
                for ch in ambit.get("channels", []):
                    opts = []
                    web_url = (ch.get("web") or "").strip()
                    for opt in ch.get("options", []):
                        url = (opt.get("url") or "").strip()
                        fmt = (opt.get("format") or "").lower()
                        if not url:
                            continue
                        if fmt in ("m3u8", "stream", "mp4", "ts") or ".m3u8" in url.lower():
                            opts.append({
                                "url": url,
                                "format": fmt or "m3u8",
                                "label": opt.get("res") or ("Directo" if not opts else f"Opción {len(opts)+1}"),
                                "geo": opt.get("geo2") or "",
                            })
                    if not opts and web_url:
                        opts.append({
                            "url": web_url,
                            "format": "web",
                            "label": "Directo Oficial (Web)",
                            "geo": "ES",
                        })
                    if not opts:
                        continue
                    name = (ch.get("name") or "").strip()
                    if not name:
                        continue
                    add_or_merge_channel({
                        "id": f"tdt_{len(channels)}",
                        "name": name,
                        "category": cat,
                        "ambit": ambit_name,
                        "logo": ch.get("logo") or "",
                        "epgId": ch.get("epg_id") or "",
                        "web": web_url,
                        "options": opts,
                    })
        if channels:
            source_used.append("TDTChannels")
    except Exception as e:
        print(f"[TV] Aviso TDTChannels: {e}")

    # 2. Complementar o respaldo con IPTV-org Spain si hay pocos canales
    if len(channels) < 20:
        try:
            raw, _, _ = http_fetch("https://iptv-org.github.io/iptv/countries/es.m3u", timeout=12)
            parsed = parse_m3u_content(raw.decode("utf-8", errors="replace"))
            for ch in parsed["channels"]:
                add_or_merge_channel({
                    "id": f"iptvorg_{len(channels)}",
                    "name": ch["name"],
                    "category": map_tv_category(ch["category"]),
                    "ambit": ch["category"],
                    "logo": ch["logo"],
                    "epgId": ch["tvgId"],
                    "web": "",
                    "options": [{"url": ch["url"], "format": "m3u8", "label": "Directo"}],
                })
            if parsed["channels"]:
                source_used.append("IPTV-org")
        except Exception as e:
            print(f"[TV] Aviso IPTV-org: {e}")

    # 3. Asegurar y enriquecer canales principales desde el respaldo local
    fallback = load_json_file(os.path.join(DATA_DIR, "tv_fallback_es.json"), {"channels": []})
    for ch in fallback.get("channels", []):
        ch_copy = {
            "id": ch.get("id") or f"fb_{len(channels)}",
            "name": ch.get("name", ""),
            "category": ch.get("category", "Generalistas"),
            "ambit": ch.get("category", "Generalistas"),
            "logo": ch.get("logo", ""),
            "epgId": ch.get("epgId", ""),
            "web": ch.get("web", ""),
            "options": list(ch.get("options", [])),
        }
        add_or_merge_channel(ch_copy, aliases=ch.get("aliases"))
    if not source_used:
        source_used.append("Catálogo integrado")

    # Poner primero las señales HLS/m3u8 delante de las opciones web en cada canal
    for ch in channels:
        ch["options"] = sorted(
            ch.get("options", []),
            key=lambda o: 1 if (o.get("format") or "").lower() == "web" else 0,
        )

    # Priorizar cadenas principales españolas (La 1, La 2, 24h, Antena 3, Cuatro, Telecinco, laSexta...)
    channels = [
        ch for _, ch in sorted(
            enumerate(channels),
            key=lambda pair: (tv_channel_priority(pair[1].get("name")), pair[0]),
        )
    ]

    # Orden de categorías preferido
    order = ["Generalistas", "Informativos", "Deportes", "Entretenimiento", "Infantiles", "Autonómicas", "Música"]
    cats_found = sorted(
        set(c["category"] for c in channels),
        key=lambda x: (order.index(x) if x in order else 99, x),
    )

    result = {
        "sources": source_used,
        "categories": cats_found,
        "channels": channels,
        "total": len(channels),
    }
    cache_set("tv_es", result)
    return result


def _parse_xmltv_time(raw):
    s = (raw or "").strip()
    if not s:
        return None
    parts = s.split()
    dt_part = re.sub(r"\D", "", parts[0])[:14]
    if len(dt_part) < 12:
        return None
    if len(dt_part) == 12:
        dt_part += "00"
    try:
        dt = datetime.strptime(dt_part, "%Y%m%d%H%M%S")
    except ValueError:
        return None
    tz = timezone.utc
    if len(parts) > 1:
        m = re.match(r"^([+-])(\d{2}):?(\d{2})$", parts[1].strip())
        if m:
            sign = 1 if m.group(1) == "+" else -1
            offset = timedelta(hours=int(m.group(2)), minutes=int(m.group(3))) * sign
            tz = timezone(offset)
    return int(dt.replace(tzinfo=tz).timestamp())


def fetch_spanish_tv_epg():
    cached = cache_get("tv_epg_es", 600)
    if cached is not None:
        return cached

    now_ts = int(time.time())
    raw, _, _ = http_fetch("https://www.tdtchannels.com/epg/TV.xml.gz", timeout=15)
    if raw[:2] == b"\x1f\x8b":
        xml_bytes = gzip.decompress(raw)
    else:
        xml_bytes = raw

    channel_names = {}
    channel_progs = {}

    for _, elem in ET.iterparse(io.BytesIO(xml_bytes), events=("end",)):
        tag = elem.tag.split("}")[-1]
        if tag == "channel":
            cid = (elem.attrib.get("id") or "").strip()
            if cid:
                names = [dn.text.strip() for dn in elem.findall("display-name") if dn.text and dn.text.strip()]
                if names:
                    channel_names[cid] = names
            elem.clear()
        elif tag == "programme":
            cid = (elem.attrib.get("channel") or "").strip()
            start_ts = _parse_xmltv_time(elem.attrib.get("start"))
            stop_ts = _parse_xmltv_time(elem.attrib.get("stop"))
            if cid and start_ts is not None and stop_ts is not None and stop_ts > now_ts - 300 and start_ts < now_ts + 8 * 3600:
                title_el = elem.find("title")
                title = (title_el.text or "").strip() if title_el is not None and title_el.text else ""
                if title:
                    channel_progs.setdefault(cid, []).append({
                        "title": title,
                        "start": start_ts,
                        "stop": stop_ts,
                    })
            elem.clear()

    by_id = {}
    by_name = {}
    for cid, progs in channel_progs.items():
        progs.sort(key=lambda p: p["start"])
        now_prog = None
        next_prog = None
        for p in progs:
            if p["start"] <= now_ts < p["stop"]:
                now_prog = p
            elif p["start"] > now_ts and next_prog is None:
                next_prog = p
                if now_prog is not None:
                    break
        if not now_prog and not next_prog:
            continue
        entry = {"now": now_prog, "next": next_prog}
        by_id[cid.lower()] = entry
        for dn in channel_names.get(cid, []):
            nk = _norm_tv_name(dn)
            if nk and nk not in by_name:
                by_name[nk] = entry

    result = {"byId": by_id, "byName": by_name, "generatedAt": now_ts}
    cache_set("tv_epg_es", result)
    return result


def _decode_xtream_epg_text(val):
    s = str(val or "").strip()
    if not s:
        return ""
    try:
        if len(s) % 4 == 0 and re.match(r"^[A-Za-z0-9+/=]+$", s):
            decoded = base64.b64decode(s, validate=True).decode("utf-8", errors="strict").strip()
            if decoded and all(ord(c) >= 32 or c in "\n\r\t" for c in decoded):
                return decoded
    except Exception:
        pass
    return s


def _parse_xtream_epg_ts(item, ts_key, str_key):
    raw_ts = item.get(ts_key)
    if raw_ts is not None and str(raw_ts).strip().isdigit():
        return int(str(raw_ts).strip())
    raw_str = str(item.get(str_key) or "").strip()
    if raw_str:
        for fmt in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M"):
            try:
                return int(datetime.strptime(raw_str[:19], fmt).timestamp())
            except ValueError:
                continue
    return None


def fetch_xtream_short_epg(server, user, pwd, stream_ids):
    clean_ids = []
    for sid in (stream_ids or [])[:24]:
        s = str(sid or "").strip()
        if s and s not in clean_ids:
            clean_ids.append(s)

    now_ts = int(time.time())

    def _one(sid):
        cache_key = f"xt_epg:{server}:{sid}"
        cached = cache_get(cache_key, 240)
        if cached is not None:
            return sid, cached
        params = urllib.parse.urlencode({
            "username": user,
            "password": pwd,
            "action": "get_short_epg",
            "stream_id": sid,
            "limit": "4",
        })
        url = f"{server}/player_api.php?{params}"
        try:
            raw, _, _ = http_fetch(url, timeout=5)
            data = json.loads(raw.decode("utf-8", errors="replace"))
            listings = data.get("epg_listings") or []
            parsed = []
            for ev in listings:
                title = _decode_xtream_epg_text(ev.get("title"))
                if not title:
                    continue
                st = _parse_xtream_epg_ts(ev, "start_timestamp", "start")
                en = _parse_xtream_epg_ts(ev, "stop_timestamp", "end")
                parsed.append({"title": title, "start": st, "stop": en})
            now_prog = None
            next_prog = None
            for ev in parsed:
                st, en = ev.get("start"), ev.get("stop")
                if st is not None and en is not None:
                    if st <= now_ts < en:
                        now_prog = ev
                    elif st > now_ts and next_prog is None:
                        next_prog = ev
                elif now_prog is None:
                    now_prog = ev
                elif next_prog is None:
                    next_prog = ev
            res = {"now": now_prog, "next": next_prog} if (now_prog or next_prog) else None
            if res:
                cache_set(cache_key, res)
            return sid, res
        except Exception:
            return sid, None

    out = {}
    with ThreadPoolExecutor(max_workers=6) as pool:
        for sid, entry in pool.map(_one, clean_ids):
            if entry:
                out[sid] = entry
    return out


# ---------------------------------------------------------------------------
# Radio Browser España (cientos de emisoras adicionales en vivo)
# ---------------------------------------------------------------------------

def fetch_radio_browser(query="", tag="", limit=80):
    cache_key = f"rb:{query.lower()}:{tag.lower()}:{limit}"
    cached = cache_get(cache_key, 600)
    if cached:
        return cached

    params = {
        "countrycode": "ES",
        "hidebroken": "true",
        "order": "clickcount",
        "reverse": "true",
        "limit": str(min(max(int(limit), 10), 150)),
    }
    if query:
        params["name"] = query
    if tag:
        params["tag"] = tag

    qs = urllib.parse.urlencode(params)
    hosts = [
        "https://de1.api.radio-browser.info",
        "https://at1.api.radio-browser.info",
        "https://nl1.api.radio-browser.info",
    ]

    stations = []
    for host in hosts:
        try:
            url = f"{host}/json/stations/search?{qs}"
            raw, _, _ = http_fetch(url, headers={"User-Agent": "PlayWeb/1.0"}, timeout=8)
            data = json.loads(raw.decode("utf-8", errors="replace"))
            for s in data:
                stream = (s.get("url_resolved") or s.get("url") or "").strip()
                if not stream:
                    continue
                tags = [t.strip() for t in (s.get("tags") or "").split(",") if t.strip()][:4]
                stations.append({
                    "id": f"rb_{s.get('stationuuid', len(stations))}",
                    "name": (s.get("name") or "").strip(),
                    "stream": stream,
                    "logo": (s.get("favicon") or "").strip(),
                    "tags": tags,
                    "bitrate": s.get("bitrate") or 0,
                    "codec": s.get("codec") or "",
                    "state": s.get("state") or "",
                    "group": "directorio",
                })
            break
        except Exception as e:
            print(f"[RadioBrowser] {host} fallo: {e}")
            continue

    result = {"stations": stations, "total": len(stations)}
    if stations:
        cache_set(cache_key, result)
    return result


# ---------------------------------------------------------------------------
# Búsqueda de Vídeos y Canciones en YouTube (sin API key)
# ---------------------------------------------------------------------------

def extract_text(obj):
    if not obj:
        return ""
    if "simpleText" in obj:
        return obj["simpleText"]
    if "runs" in obj:
        return "".join(r.get("text", "") for r in obj["runs"])
    return ""


def find_video_renderers(node, out):
    if isinstance(node, dict):
        if "videoRenderer" in node:
            out.append(node["videoRenderer"])
            return
        if "videoWithContextRenderer" in node:
            out.append(node["videoWithContextRenderer"])
            return
        for v in node.values():
            find_video_renderers(v, out)
    elif isinstance(node, list):
        for item in node:
            find_video_renderers(item, out)


def _extract_yt_results_from_data(yt_data):
    results = []
    renderers = []
    find_video_renderers(yt_data, renderers)
    seen = set()
    for vr in renderers:
        vid = vr.get("videoId")
        if not vid or vid in seen:
            continue
        seen.add(vid)
        title = extract_text(vr.get("title")) or extract_text(vr.get("headline"))
        channel = (
            extract_text(vr.get("ownerText"))
            or extract_text(vr.get("longBylineText"))
            or extract_text(vr.get("shortBylineText"))
        )
        duration = extract_text(vr.get("lengthText"))
        views = extract_text(vr.get("shortViewCountText")) or extract_text(vr.get("viewCountText"))
        published = extract_text(vr.get("publishedTimeText"))
        thumbs = (vr.get("thumbnail") or {}).get("thumbnails") or []
        thumb = thumbs[-1]["url"] if thumbs else f"https://i.ytimg.com/vi/{vid}/hqdefault.jpg"
        is_live = not duration

        results.append({
            "videoId": vid,
            "title": title,
            "channel": channel,
            "duration": duration or "EN DIRECTO",
            "views": views,
            "published": published,
            "thumbnail": thumb,
            "isLive": is_live,
            "url": f"https://www.youtube.com/watch?v={vid}",
        })
        if len(results) >= 24:
            break
    return results


def _search_youtube_innertube(effective_q):
    clients = [
        (
            {"clientName": "WEB", "clientVersion": "2.20250301.00.00", "hl": "es", "gl": "ES"},
            USER_AGENT,
            "1",
            "2.20250301.00.00",
        ),
        (
            {"clientName": "MWEB", "clientVersion": "2.20250301.00.00", "hl": "es", "gl": "ES"},
            USER_AGENT,
            "2",
            "2.20250301.00.00",
        ),
    ]
    last_err = None
    for client_ctx, ua, cid, cver in clients:
        try:
            body = json.dumps({
                "query": effective_q,
                "context": {"client": client_ctx},
            }).encode("utf-8")
            req = urllib.request.Request(
                "https://www.youtube.com/youtubei/v1/search?prettyPrint=false",
                data=body,
                headers={
                    "Content-Type": "application/json",
                    "User-Agent": ua,
                    "Accept-Language": "es-ES,es;q=0.9",
                    "X-YouTube-Client-Name": cid,
                    "X-YouTube-Client-Version": cver,
                    "Origin": "https://www.youtube.com",
                    "Referer": "https://www.youtube.com/",
                },
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=10, context=SSL_CTX) as resp:
                yt_data = json.loads(resp.read().decode("utf-8", errors="replace"))
            results = _extract_yt_results_from_data(yt_data)
            if results:
                return results
        except Exception as e:
            last_err = e
            continue
    if last_err:
        print(f"[YouTube] Aviso Innertube search: {last_err}")
    return []


def search_youtube(query, mode="all"):
    q = query.strip()
    if not q:
        return {"query": q, "mode": mode, "results": []}

    effective_q = q
    if mode == "music" and not any(w in q.lower() for w in ("audio", "song", "cancion", "canción", "music", "música", "official", "letra")):
        effective_q = f"{q} audio oficial"

    cache_key = f"yt:{mode}:{effective_q.lower()}"
    cached = cache_get(cache_key, 300)
    if cached:
        return cached

    # 1) Método principal: API JSON Innertube (sin redirecciones 302 de consentimiento en Render/cloud)
    results = _search_youtube_innertube(effective_q)

    # 2) Respaldo HTML con cookie SOCS moderna si Innertube no devolvió resultados
    if not results:
        try:
            url = "https://www.youtube.com/results?search_query=" + urllib.parse.quote_plus(effective_q) + "&ucbcb=1"
            raw, _, _ = http_fetch(
                url,
                headers={
                    "User-Agent": USER_AGENT,
                    "Accept-Language": "es-ES,es;q=0.9",
                    "Cookie": "SOCS=CAESEwgDEgk0ODE3Nzk3MjQaAmVzIAEaBgiA_LyaBg",
                },
                timeout=10,
            )
            html = raw.decode("utf-8", errors="replace")
            match = re.search(r"var ytInitialData\s*=\s*(\{.+?\});\s*</script>", html, re.DOTALL)
            if not match:
                match = re.search(r"ytInitialData\"\s*\]\s*=\s*(\{.+?\});", html, re.DOTALL)
            if match:
                yt_data = json.loads(match.group(1))
                results = _extract_yt_results_from_data(yt_data)
        except Exception as e:
            print(f"[YouTube] Error respaldo HTML search: {e}")

    payload = {"query": q, "mode": mode, "results": results}
    if results:
        cache_set(cache_key, payload)
    return payload


def _extract_yt_playlist_id(raw_url):
    s = str(raw_url or "").strip()
    if not s:
        return ""
    if re.match(r"^[A-Za-z0-9_-]{10,80}$", s):
        return s
    try:
        parsed = urllib.parse.urlparse(s if "://" in s else "https://" + s)
        qs = urllib.parse.parse_qs(parsed.query)
        lid = (qs.get("list") or [""])[0].strip()
        if lid and re.match(r"^[A-Za-z0-9_-]{8,80}$", lid):
            return lid
    except Exception:
        pass
    m = re.search(r"[?&]list=([A-Za-z0-9_-]{8,80})", s)
    return m.group(1) if m else ""


def _find_playlist_videos(node, out):
    if isinstance(node, dict):
        if "lockupViewModel" in node:
            out.append(("lockup", node["lockupViewModel"]))
            return
        if "playlistVideoRenderer" in node:
            out.append(("classic", node["playlistVideoRenderer"]))
            return
        if "playlistPanelVideoRenderer" in node:
            out.append(("classic", node["playlistPanelVideoRenderer"]))
            return
        if "musicResponsiveListItemRenderer" in node:
            out.append(("music", node["musicResponsiveListItemRenderer"]))
            return
        for v in node.values():
            _find_playlist_videos(v, out)
    elif isinstance(node, list):
        for item in node:
            _find_playlist_videos(item, out)


def _extract_playlist_title(yt_data):
    meta = (yt_data.get("metadata") or {}).get("playlistMetadataRenderer") or {}
    t = str(meta.get("title") or "").strip()
    if t:
        return t
    header = yt_data.get("header") or {}
    for key in ("playlistHeaderRenderer", "pageHeaderRenderer", "musicDetailHeaderRenderer", "musicEditablePlaylistDetailHeaderRenderer"):
        h = header.get(key) or {}
        if key == "playlistHeaderRenderer":
            t = extract_text(h.get("title"))
            if t:
                return t
        elif key == "pageHeaderRenderer":
            ph_vm = ((h.get("content") or {}).get("pageHeaderViewModel") or {})
            t = str(((ph_vm.get("title") or {}).get("dynamicTextViewModel") or {}).get("text", {}).get("content") or "").strip()
            if not t:
                t = extract_text((h.get("pageTitle") and {"simpleText": h.get("pageTitle")}) or {})
            if t:
                return t
        else:
            t = extract_text(h.get("title")) or extract_text(((h.get("header") or {}).get("musicDetailHeaderRenderer") or {}).get("title"))
            if t:
                return t
    return ""


def _parse_lockup_item(vm, fallback_idx):
    vid = str(vm.get("contentId") or "").strip()
    ctype = str(vm.get("contentType") or "")
    if not vid or (ctype and ctype != "LOCKUP_CONTENT_TYPE_VIDEO"):
        return None
    lmeta = ((vm.get("metadata") or {}).get("lockupMetadataViewModel") or {})
    title = str((lmeta.get("title") or {}).get("content") or "").strip() or f"Pista {fallback_idx}"

    channel = ""
    rows = ((lmeta.get("metadata") or {}).get("contentMetadataViewModel") or {}).get("metadataRows") or []
    if rows:
        parts = rows[0].get("metadataParts") or []
        if parts:
            channel = str((parts[0].get("text") or {}).get("content") or "").strip()

    tvm = ((vm.get("contentImage") or {}).get("thumbnailViewModel") or {})
    sources = ((tvm.get("image") or {}).get("sources") or [])
    thumb = str(sources[-1].get("url") or "").strip() if sources else f"https://i.ytimg.com/vi/{vid}/hqdefault.jpg"

    duration = ""
    for ov in (tvm.get("overlays") or []):
        badges = ((ov.get("thumbnailBottomOverlayViewModel") or {}).get("badges") or [])
        for b in badges:
            txt = str(((b.get("thumbnailBadgeViewModel") or {}).get("text") or "")).strip()
            if txt and ":" in txt:
                duration = txt
                break
        if duration:
            break

    return {
        "videoId": vid,
        "title": title,
        "channel": channel or "YouTube",
        "duration": duration,
        "thumbnail": thumb,
    }


def _parse_music_item(mr, fallback_idx):
    vid = str(((mr.get("playlistItemData") or {}).get("videoId") or "")).strip()
    if not vid:
        play_btn = (((mr.get("overlay") or {}).get("musicItemThumbnailOverlayRenderer") or {}).get("content") or {}).get("musicPlayButtonRenderer") or {}
        vid = str((((play_btn.get("playNavigationEndpoint") or {}).get("watchEndpoint") or {}).get("videoId") or "")).strip()
    if not vid:
        return None

    flex = mr.get("flexColumns") or []
    title = ""
    channel = ""
    if len(flex) >= 1:
        title = extract_text((flex[0].get("musicResponsiveListItemFlexColumnRenderer") or {}).get("text"))
    if len(flex) >= 2:
        channel = extract_text((flex[1].get("musicResponsiveListItemFlexColumnRenderer") or {}).get("text"))
        if " • " in channel:
            channel = channel.split(" • ")[0].strip()

    duration = ""
    fixed = mr.get("fixedColumns") or []
    if fixed:
        duration = extract_text((fixed[0].get("musicResponsiveListItemFixedColumnRenderer") or {}).get("text"))

    thumbs = ((((mr.get("thumbnail") or {}).get("musicThumbnailRenderer") or {}).get("thumbnail") or {}).get("thumbnails") or [])
    thumb = str(thumbs[-1].get("url") or "").strip() if thumbs else f"https://i.ytimg.com/vi/{vid}/hqdefault.jpg"
    return {
        "videoId": vid,
        "title": title or f"Pista {fallback_idx}",
        "channel": channel or "YouTube Music",
        "duration": duration,
        "thumbnail": thumb,
    }


def _parse_yt_playlist_data(yt_data):
    renderers = []
    _find_playlist_videos(yt_data, renderers)
    items = []
    seen = set()
    now_ts = int(time.time())
    for kind, vr in renderers:
        parsed = None
        if kind == "lockup":
            parsed = _parse_lockup_item(vr, len(items) + 1)
        elif kind == "music":
            parsed = _parse_music_item(vr, len(items) + 1)
        else:
            vid = (vr.get("videoId") or "").strip()
            if vid:
                thumbs = (vr.get("thumbnail") or {}).get("thumbnails") or []
                parsed = {
                    "videoId": vid,
                    "title": extract_text(vr.get("title")) or f"Pista {len(items) + 1}",
                    "channel": (
                        extract_text(vr.get("shortBylineText"))
                        or extract_text(vr.get("longBylineText"))
                        or extract_text(vr.get("ownerText"))
                        or "YouTube"
                    ),
                    "duration": extract_text(vr.get("lengthText")),
                    "thumbnail": thumbs[-1]["url"] if thumbs else f"https://i.ytimg.com/vi/{vid}/hqdefault.jpg",
                }
        if not parsed:
            continue
        vid = parsed["videoId"]
        if not vid or vid in seen:
            continue
        seen.add(vid)
        items.append({
            "id": vid,
            "videoId": vid,
            "title": parsed["title"][:200],
            "channel": parsed["channel"][:140],
            "duration": parsed["duration"][:32],
            "thumbnail": parsed["thumbnail"][:500],
            "audioOnly": True,
            "addedAt": now_ts,
        })
        if len(items) >= 200:
            break
    pl_title = _extract_playlist_title(yt_data)
    return pl_title, items


def import_youtube_playlist(raw_url):
    list_id = _extract_yt_playlist_id(raw_url)
    if not list_id:
        raise ValueError("Enlace o ID de playlist de YouTube no válido. Debe incluir '?list=...'.")

    cache_key = f"yt_pl_v2:{list_id}"
    cached = cache_get(cache_key, 300)
    if cached:
        return cached

    pl_title = ""
    items = []
    browse_id = list_id if list_id.startswith("VL") else f"VL{list_id}"

    # 1) API Innertube browse (YouTube WEB y respaldo YouTube Music WEB_REMIX)
    browse_targets = [
        (
            "https://www.youtube.com/youtubei/v1/browse?prettyPrint=false",
            {"clientName": "WEB", "clientVersion": "2.20250301.00.00", "hl": "es", "gl": "ES"},
            USER_AGENT,
            "1",
            "2.20250301.00.00",
            "https://www.youtube.com",
        ),
        (
            "https://music.youtube.com/youtubei/v1/browse?prettyPrint=false",
            {"clientName": "WEB_REMIX", "clientVersion": "1.20250303.01.00", "hl": "es", "gl": "ES"},
            USER_AGENT,
            "67",
            "1.20250303.01.00",
            "https://music.youtube.com",
        ),
    ]

    for api_url, client_ctx, ua, cid, cver, origin in browse_targets:
        try:
            body = json.dumps({
                "browseId": browse_id,
                "context": {"client": client_ctx},
            }).encode("utf-8")
            req = urllib.request.Request(
                api_url,
                data=body,
                headers={
                    "Content-Type": "application/json",
                    "User-Agent": ua,
                    "Accept-Language": "es-ES,es;q=0.9",
                    "Cookie": "SOCS=CAESEwgDEgk0ODE3Nzk3MjQaAmVzIAEaBgiA_LyaBg",
                    "X-YouTube-Client-Name": cid,
                    "X-YouTube-Client-Version": cver,
                    "Origin": origin,
                    "Referer": origin + "/",
                },
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=12, context=SSL_CTX) as resp:
                yt_data = json.loads(resp.read().decode("utf-8", errors="replace"))
            t_found, it_found = _parse_yt_playlist_data(yt_data)
            if it_found:
                pl_title = t_found
                items = it_found
                break
        except Exception as e:
            print(f"[YouTube] Aviso Innertube playlist {list_id} ({client_ctx['clientName']}): {e}")

    # 2) Respaldo HTML playlist?list=
    if not items:
        try:
            url = f"https://www.youtube.com/playlist?list={urllib.parse.quote(list_id, safe='')}&ucbcb=1"
            raw, _, _ = http_fetch(
                url,
                headers={
                    "User-Agent": USER_AGENT,
                    "Accept-Language": "es-ES,es;q=0.9",
                    "Cookie": "SOCS=CAESEwgDEgk0ODE3Nzk3MjQaAmVzIAEaBgiA_LyaBg",
                },
                timeout=12,
            )
            html = raw.decode("utf-8", errors="replace")
            match = re.search(r"var ytInitialData\s*=\s*(\{.+?\});\s*</script>", html, re.DOTALL)
            if not match:
                match = re.search(r"ytInitialData\"\s*\]\s*=\s*(\{.+?\});", html, re.DOTALL)
            if match:
                yt_data = json.loads(match.group(1))
                t2, items2 = _parse_yt_playlist_data(yt_data)
                if items2:
                    pl_title = pl_title or t2
                    items = items2
        except Exception as e:
            print(f"[YouTube] Error respaldo HTML playlist {list_id}: {e}")

    if not items:
        raise ValueError("No se encontraron canciones en esa playlist (asegúrate de que sea pública o no listada).")

    result = {
        "ok": True,
        "listId": list_id,
        "title": pl_title or "Lista importada de YouTube",
        "items": items,
        "total": len(items),
    }
    cache_set(cache_key, result)
    return result


LAST_WORKING_YT_CLIENT = 0
PREWARM_LOCK = threading.Lock()
PREWARM_INFLIGHT = set()
_YT_MISS = object()


def resolve_youtube_audio_info(video_id):
    """Extrae URL, User-Agent y rangos init/index de audio M4A/MP4 desde YouTube Innertube."""
    global LAST_WORKING_YT_CLIENT
    video_id = (video_id or "").strip()
    if not re.match(r"^[A-Za-z0-9_-]{6,20}$", video_id):
        return None

    cache_key = f"yt_audio_v3:{video_id}"
    cached = cache_get(cache_key, 1200)  # 20 minutos
    if cached is not None:
        return cached
    if cache_get(f"yt_miss:{video_id}", 45) is _YT_MISS:
        return None

    clients = [
        (
            {
                "clientName": "IOS",
                "clientVersion": "20.10.4",
                "deviceMake": "Apple",
                "deviceModel": "iPhone16,2",
                "osName": "iPhone",
                "osVersion": "18.3.2.22D82",
                "hl": "es",
                "gl": "ES",
            },
            "com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)",
            "5",
            "20.10.4",
        ),
        (
            {
                "clientName": "ANDROID_VR",
                "clientVersion": "1.61.48",
                "deviceMake": "Oculus",
                "deviceModel": "Quest 3",
                "osName": "Android",
                "osVersion": "12L",
                "hl": "es",
                "gl": "ES",
            },
            "com.google.android.apps.youtube.vr.oculus/1.61.48 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip",
            "28",
            "1.61.48",
        ),
        (
            {
                "clientName": "TVHTML5_SIMPLY_EMBEDDED_PLAYER",
                "clientVersion": "2.0",
                "hl": "es",
                "gl": "ES",
            },
            "Mozilla/5.0 (ChromiumStylePlatform) Cobalt/Version",
            "85",
            "2.0",
        ),
    ]

    # Probar primero el último cliente que funcionó para reducir latencia
    start_idx = LAST_WORKING_YT_CLIENT if 0 <= LAST_WORKING_YT_CLIENT < len(clients) else 0
    ordered_indices = [start_idx] + [i for i in range(len(clients)) if i != start_idx]

    fallback_webm = None
    fallback_prog = None

    for idx in ordered_indices:
        client_ctx, ua, cid, cver = clients[idx]
        try:
            body = json.dumps({
                "videoId": video_id,
                "context": {
                    "client": client_ctx,
                    "thirdParty": {"embedUrl": "https://www.youtube.com/"},
                },
                "contentCheckOk": True,
                "racyCheckOk": True,
            }).encode("utf-8")
            req = urllib.request.Request(
                "https://www.youtube.com/youtubei/v1/player?prettyPrint=false",
                data=body,
                headers={
                    "Content-Type": "application/json",
                    "User-Agent": ua,
                    "X-YouTube-Client-Name": cid,
                    "X-YouTube-Client-Version": cver,
                    "Origin": "https://www.youtube.com",
                },
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=5, context=SSL_CTX) as resp:
                data = json.loads(resp.read().decode("utf-8", errors="replace"))

            sd = data.get("streamingData") or {}
            adaptive = sd.get("adaptiveFormats") or []
            formats = sd.get("formats") or []

            # 1) Preferir SIEMPRE audio/mp4 (AAC/M4A, itag 140) -> compatible 100% con iOS (vía HLS) y Android/Desktop
            mp4_audio = [
                f for f in adaptive
                if f.get("url") and "audio/mp4" in (f.get("mimeType") or "").lower()
            ]
            if mp4_audio:
                mp4_audio.sort(key=lambda f: f.get("bitrate", 0), reverse=True)
                best = mp4_audio[0]
                info = {
                    "url": best["url"],
                    "ua": ua,
                    "initRange": best.get("initRange"),
                    "indexRange": best.get("indexRange"),
                }
                LAST_WORKING_YT_CLIENT = idx
                cache_set(cache_key, info)
                return info

            # 2) Guardar MP4 progresivo como respaldo
            if not fallback_prog:
                prog = [
                    f for f in formats
                    if f.get("url") and "mp4" in (f.get("mimeType") or "").lower()
                ]
                if prog:
                    fallback_prog = {
                        "url": prog[0]["url"],
                        "ua": ua,
                        "initRange": None,
                        "indexRange": None,
                    }

            # 3) Último recurso: otro audio/*
            if not fallback_webm:
                any_audio = [
                    f for f in adaptive
                    if f.get("url") and (f.get("mimeType") or "").lower().startswith("audio/")
                ]
                if any_audio:
                    any_audio.sort(key=lambda f: f.get("bitrate", 0), reverse=True)
                    fallback_webm = {
                        "url": any_audio[0]["url"],
                        "ua": ua,
                        "initRange": any_audio[0].get("initRange"),
                        "indexRange": any_audio[0].get("indexRange"),
                    }
        except Exception:
            continue

    if fallback_prog:
        cache_set(cache_key, fallback_prog)
        return fallback_prog
    if fallback_webm:
        cache_set(cache_key, fallback_webm)
        return fallback_webm

    cache_set(f"yt_miss:{video_id}", _YT_MISS)
    return None


def _duration_to_seconds(dur_str):
    parts = [p for p in str(dur_str or "").strip().split(":") if p.isdigit()]
    if not parts:
        return 0
    total = 0
    for p in parts:
        total = total * 60 + int(p)
    return total


def _parse_ai_playlist_json(raw_text, prompt, target_count):
    text = str(raw_text or "").strip()
    if not text:
        return None
    # Extraer JSON aunque venga envuelto en bloque ```json
    m = re.search(r"\{.*\}", text, re.DOTALL)
    if m:
        try:
            obj = json.loads(m.group(0))
            if isinstance(obj, dict):
                songs = obj.get("songs") or obj.get("tracks") or obj.get("queries") or []
                clean_songs = []
                for s in songs:
                    if isinstance(s, dict):
                        artist = str(s.get("artist") or "").strip()
                        song_t = str(s.get("title") or s.get("song") or "").strip()
                        line = f"{artist} - {song_t}".strip(" -")
                    else:
                        line = str(s or "").strip()
                    line = re.sub(r"^\d+[\.\)\-\s]+", "", line).strip()
                    if len(line) >= 3 and line not in clean_songs:
                        clean_songs.append(line)
                if clean_songs:
                    return {
                        "title": str(obj.get("title") or obj.get("name") or "").strip()[:80],
                        "description": str(obj.get("description") or "").strip()[:220],
                        "songs": clean_songs[: max(target_count + 6, 15)],
                    }
        except Exception:
            pass

    # Respaldo por líneas ("1. Artista - Canción")
    lines = []
    for raw_line in text.splitlines():
        line = re.sub(r"^\s*(?:\d+[\.\)\-:]|[-*•])\s*", "", raw_line).strip().strip('"')
        if " - " in line and 5 <= len(line) <= 110 and not line.lower().startswith(("title", "description", "{", "}")):
            if line not in lines:
                lines.append(line)
    if len(lines) >= 3:
        return {"title": "", "description": "", "songs": lines[: max(target_count + 6, 15)]}
    return None


def _call_free_ai_text(sys_msg, user_msg, temperature=0.4, timeout=12):
    groq_key = os.environ.get("GROQ_API_KEY", "").strip()
    gemini_key = os.environ.get("GEMINI_API_KEY", "").strip()

    # 1) Groq (si está configurado - capa gratuita ultrarrápida)
    if groq_key:
        try:
            payload = json.dumps({
                "model": "llama-3.1-8b-instant",
                "messages": [
                    {"role": "system", "content": sys_msg},
                    {"role": "user", "content": user_msg},
                ],
                "temperature": temperature,
                "response_format": {"type": "json_object"},
            }).encode("utf-8")
            req = urllib.request.Request(
                "https://api.groq.com/openai/v1/chat/completions",
                data=payload,
                headers={"Content-Type": "application/json", "Authorization": f"Bearer {groq_key}"},
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=timeout, context=STRICT_SSL_CTX) as resp:
                data = json.loads(resp.read().decode("utf-8", errors="replace"))
            content = data["choices"][0]["message"]["content"]
            if content:
                return content, "Groq Llama 3 (Gratis)"
        except Exception:
            pass

    # 2) Gemini (si está configurado GEMINI_API_KEY - capa gratuita)
    if gemini_key:
        try:
            payload = json.dumps({
                "contents": [{"parts": [{"text": f"{sys_msg}\n\n{user_msg}"}]}],
                "generationConfig": {"responseMimeType": "application/json", "temperature": temperature},
            }).encode("utf-8")
            req = urllib.request.Request(
                f"https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key={urllib.parse.quote(gemini_key, safe='')}",
                data=payload,
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=timeout, context=STRICT_SSL_CTX) as resp:
                data = json.loads(resp.read().decode("utf-8", errors="replace"))
            content = data["candidates"][0]["content"]["parts"][0]["text"]
            if content:
                return content, "Gemini Flash (Gratis)"
        except Exception:
            pass

    # 3) IA pública gratuita sin clave (Pollinations AI)
    try:
        payload = json.dumps({
            "model": "openai",
            "messages": [
                {"role": "system", "content": sys_msg},
                {"role": "user", "content": user_msg},
            ],
            "jsonMode": True,
            "seed": int(time.time()) % 99999,
        }).encode("utf-8")
        req = urllib.request.Request(
            "https://text.pollinations.ai/openai",
            data=payload,
            headers={
                "Content-Type": "application/json",
                "User-Agent": "PlayWeb/1.0",
            },
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=max(timeout, 14), context=STRICT_SSL_CTX) as resp:
            raw = resp.read().decode("utf-8", errors="replace")
        try:
            data = json.loads(raw)
            content = (
                data.get("choices", [{}])[0].get("message", {}).get("content")
                if isinstance(data, dict) and "choices" in data
                else raw
            )
        except Exception:
            content = raw
        if content:
            return content, "IA Gratuita (Pollinations)"
    except Exception:
        pass

    return None, None


def _ask_free_ai_playlist(prompt, count):
    ask_n = min(count + 5, 40)
    sys_msg = (
        "Eres un DJ y curador musical experto. Responde SOLO con JSON válido con las claves exactas: "
        '{"title":"Título breve en español","description":"Descripción en 1 frase corta","songs":["Artista - Canción", ...]}. '
        f"Propón exactamente {ask_n} canciones reales variadas y muy representativas que encajen con la petición del usuario, "
        "en formato 'Artista - Título de la canción', sin recopilar mixes largos ni álbumes completos salvo que lo pida."
    )
    user_msg = f"Crea una lista musical para: {prompt}"
    content, provider = _call_free_ai_text(sys_msg, user_msg, temperature=0.8, timeout=12)
    if content:
        parsed = _parse_ai_playlist_json(content, prompt, count)
        if parsed:
            parsed["provider"] = provider
            return parsed
    return None


ALLOWED_VOICE_ACTIONS = {
    "switch_view", "iptv_tab", "car_tab", "open_playlist", "play_playlist",
    "play_track_in_playlist",
    "open_local", "search_ui", "scroll_up", "scroll_down", "scroll_top",
    "dpad_up", "dpad_down", "dpad_left", "dpad_right", "dpad_ok", "back",
    "open_index", "play_fav_index", "play_pause", "pause", "play", "stop",
    "next", "prev", "seek_fwd", "seek_back", "vol_up", "vol_down", "mute",
    "unmute", "shuffle", "repeat", "retry_radio", "sleep", "toggle_favorite",
    "minimize_player", "expand_player", "fullscreen", "close_player",
    "toggle_queue", "toggle_car", "car_close", "toggle_tv", "tv_zoom",
    "open_remote", "unknown",
}


def _parse_ai_voice_json(text, user_text=""):
    if not text:
        return None
    m = re.search(r"\{.*\}", str(text), re.S)
    if not m:
        return None
    try:
        obj = json.loads(m.group(0))
    except Exception:
        return None
    if not isinstance(obj, dict):
        return None

    action = str(obj.get("action") or "unknown").strip()[:32]
    if action not in ALLOWED_VOICE_ACTIONS:
        action = "unknown"
    value = obj.get("value")
    if isinstance(value, str):
        value = value.strip()[:160]
    elif isinstance(value, dict) and action == "play_track_in_playlist":
        song = str(value.get("song") or value.get("query") or "").strip()[:120]
        pl = str(value.get("playlist") or "").strip()[:80]
        value = {"song": song, "playlist": pl}
    elif isinstance(value, (int, float, bool)) or value is None:
        pass
    else:
        value = str(value)[:160]

    # Nunca convertir en búsqueda externa si el usuario no pidió explícitamente buscar
    if action == "search_ui":
        low = str(user_text or "").lower()
        if not re.search(r"\b(busca|buscar|buscame|búscame|encuentra)\b", low):
            action = "open_local" if value else "unknown"

    if action == "switch_view" and value not in ("home", "radios", "tv", "iptv", "search", "playlists", "favorites"):
        value = "home"
    if action == "iptv_tab" and value not in ("live", "vod", "series"):
        value = "live"
    if action == "car_tab" and value not in ("playlists", "favorites", "recents", "radios"):
        value = "playlists"
    if action in ("open_index", "play_fav_index"):
        try:
            value = max(1, min(50, int(value or 1)))
        except Exception:
            value = 1

    reply = str(obj.get("reply") or "").strip()[:140]
    return {"action": action, "value": value, "reply": reply}


def interpret_voice_command(text, context=None):
    clean_text = re.sub(r"\s+", " ", str(text or "").strip())[:300]
    if not clean_text:
        raise ValueError("Texto de voz vacío.")
    ctx = context if isinstance(context, dict) else {}

    playlists = [str(x)[:48] for x in (ctx.get("playlists") or [])[:25]]
    radios = [str(x)[:40] for x in (ctx.get("radios") or [])[:30]]
    tvs = [str(x)[:40] for x in (ctx.get("tvChannels") or [])[:30]]
    favs = [str(x)[:40] for x in (ctx.get("favorites") or [])[:20]]
    cur_view = str(ctx.get("view") or "home")[:24]
    in_car = bool(ctx.get("inCarMode"))

    sys_msg = (
        "Eres el asistente de voz inteligente de PlayWeb (app multimedia de TV, Radio, IPTV, Música y Listas). "
        "Interpreta peticiones habladas en español (incluso con errores de transcripción por voz) y devuélvelas "
        'ESTRICTO en JSON: {"action":"...","value":null o texto/numero,"reply":"confirmación breve en español"}.\n'
        "Reglas estrictas:\n"
        "- USA action='search_ui' SOLO si el usuario dice explícitamente 'buscar', 'búscame' o 'encuentra'.\n"
        "- Para ir a secciones: switch_view con value en [home, radios, tv, iptv, search, playlists, favorites].\n"
        "- Para listas del usuario: open_playlist (abrir/ver lista) o play_playlist (poner/reproducir lista) con el nombre real más cercano de 'playlists'.\n"
        '- Si pide una canción o artista concreto dentro de una lista o de sus listas (ej. "reproduce Taylor Swift dentro de Pop-Rock", "pon Shakira en esta lista"), '
        'usa action=\'play_track_in_playlist\' con value={"song":"nombre corregido de canción o artista","playlist":"nombre real de playlists o cadena vacía"}.\n'
        "- Para canales/emisoras/favoritos/botones locales: open_local con el nombre real más cercano de 'tvChannels', 'radios' o 'favorites'.\n"
        "- Otras acciones válidas: iptv_tab (live|vod|series), car_tab (playlists|favorites|recents|radios), "
        "scroll_up, scroll_down, scroll_top, dpad_up, dpad_down, dpad_left, dpad_right, dpad_ok, back, "
        "open_index (1..50), play_fav_index (1..50), play_pause, pause, play, stop, next, prev, seek_fwd, seek_back, "
        "vol_up, vol_down, mute, unmute, shuffle, repeat, retry_radio, sleep, toggle_favorite, minimize_player, "
        "expand_player, fullscreen, close_player, toggle_queue, toggle_car, car_close, toggle_tv, tv_zoom, open_remote, unknown."
    )
    user_msg = (
        f"Vista actual: {cur_view} | Modo Coche: {in_car}\n"
        f"Listas del usuario: {json.dumps(playlists, ensure_ascii=False)}\n"
        f"Favoritos: {json.dumps(favs, ensure_ascii=False)}\n"
        f"Radios ejemplo: {json.dumps(radios, ensure_ascii=False)}\n"
        f"TV ejemplo: {json.dumps(tvs, ensure_ascii=False)}\n"
        f"Frase del usuario: {clean_text}"
    )

    content, provider = _call_free_ai_text(sys_msg, user_msg, temperature=0.15, timeout=9)
    parsed = _parse_ai_voice_json(content, clean_text)
    if parsed:
        return {"ok": True, "provider": provider, **parsed}
    return {"ok": True, "provider": "none", "action": "unknown", "value": None, "reply": ""}


def _transcribe_audio_with_ai(audio_bytes, mime_type="audio/webm"):
    if not audio_bytes or len(audio_bytes) > 3 * 1024 * 1024:
        raise ValueError("Audio vacío o demasiado grande (máx 3 MB).")
    groq_key = os.environ.get("GROQ_API_KEY", "").strip()
    gemini_key = os.environ.get("GEMINI_API_KEY", "").strip()
    ext = "mp4" if "mp4" in mime_type or "m4a" in mime_type else ("ogg" if "ogg" in mime_type else "webm")

    if groq_key:
        boundary = f"----PlayWebAudio{uuid.uuid4().hex}"
        parts = [
            f"--{boundary}\r\nContent-Disposition: form-data; name=\"model\"\r\n\r\nwhisper-large-v3-turbo\r\n".encode("utf-8"),
            f"--{boundary}\r\nContent-Disposition: form-data; name=\"language\"\r\n\r\nes\r\n".encode("utf-8"),
            f"--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"voice.{ext}\"\r\nContent-Type: {mime_type}\r\n\r\n".encode("utf-8"),
            audio_bytes,
            f"\r\n--{boundary}--\r\n".encode("utf-8"),
        ]
        body = b"".join(parts)
        req = urllib.request.Request(
            "https://api.groq.com/openai/v1/audio/transcriptions",
            data=body,
            headers={
                "Content-Type": f"multipart/form-data; boundary={boundary}",
                "Authorization": f"Bearer {groq_key}",
            },
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=14, context=STRICT_SSL_CTX) as resp:
            data = json.loads(resp.read().decode("utf-8", errors="replace"))
        return str(data.get("text") or "").strip(), "Groq Whisper"

    if gemini_key:
        b64 = base64.b64encode(audio_bytes).decode("ascii")
        payload = json.dumps({
            "contents": [{
                "parts": [
                    {"text": "Transcribe literalmente en español lo que dice este audio. Responde SOLO con el texto transcrito, sin comillas ni explicaciones."},
                    {"inlineData": {"mimeType": mime_type.split(";")[0] or "audio/webm", "data": b64}},
                ]
            }],
            "generationConfig": {"temperature": 0.0},
        }).encode("utf-8")
        req = urllib.request.Request(
            f"https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key={urllib.parse.quote(gemini_key, safe='')}",
            data=payload,
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=14, context=STRICT_SSL_CTX) as resp:
            data = json.loads(resp.read().decode("utf-8", errors="replace"))
        text = data["candidates"][0]["content"]["parts"][0]["text"]
        return str(text or "").strip(), "Gemini Flash Audio"

    return None, None


def generate_ai_playlist(prompt, count=15):
    clean_prompt = re.sub(r"\s+", " ", str(prompt or "").strip())[:500]
    if len(clean_prompt) < 3:
        raise ValueError("Describe brevemente qué tipo de música o lista quieres (mínimo 3 caracteres).")
    try:
        target_count = max(5, min(35, int(count or 15)))
    except Exception:
        target_count = 15

    allow_long = any(
        w in clean_prompt.lower()
        for w in ("mix", "sesion", "sesión", "dj", "concierto", "live", "lofi", "lo-fi", "estudiar", "dormir", "relaj", "ambient")
    )

    ai_plan = _ask_free_ai_playlist(clean_prompt, target_count)
    if ai_plan:
        title = ai_plan.get("title") or clean_prompt[:48]
        desc = ai_plan.get("description") or f"Lista creada con IA: {clean_prompt[:120]}"
        queries = list(ai_plan.get("songs") or [])
        provider = ai_plan.get("provider") or "IA Gratuita"
    else:
        title = clean_prompt[:48].capitalize()
        desc = f"Selección automática: {clean_prompt[:120]}"
        queries = [
            clean_prompt,
            f"{clean_prompt} éxitos",
            f"{clean_prompt} mejores canciones",
        ]
        provider = "Búsqueda inteligente"

    def _search_one(q):
        try:
            return search_youtube(q, mode="music").get("results") or []
        except Exception:
            return []

    pools = []
    with ThreadPoolExecutor(max_workers=6) as ex:
        for res_list in ex.map(_search_one, queries[:30]):
            if res_list:
                pools.append(res_list)

    # Si faltan resultados, ampliar con búsquedas directas del prompt
    if len(pools) < target_count:
        extra_queries = [f"{clean_prompt} top canciones", f"{clean_prompt} playlist"]
        with ThreadPoolExecutor(max_workers=2) as ex:
            for res_list in ex.map(_search_one, extra_queries):
                if res_list:
                    pools.append(res_list)

    items = []
    seen_ids = set()
    seen_titles = set()

    def _pick_from(pool):
        # Primera pasada respetando duración estándar de canción suelta; segunda pasada acepta cualquiera
        for enforce_dur in (not allow_long, False):
            for r in pool:
                vid = (r.get("videoId") or "").strip()
                if not vid or vid in seen_ids:
                    continue
                t_norm = re.sub(r"[^a-z0-9]", "", (r.get("title") or "").lower())[:40]
                if t_norm and t_norm in seen_titles:
                    continue
                secs = _duration_to_seconds(r.get("duration"))
                if enforce_dur and secs > 600:
                    continue
                seen_ids.add(vid)
                if t_norm:
                    seen_titles.add(t_norm)
                return {
                    "id": vid,
                    "videoId": vid,
                    "title": (r.get("title") or "Sin título").strip()[:180],
                    "channel": (r.get("channel") or "YouTube").strip()[:120],
                    "duration": str(r.get("duration") or ""),
                    "thumbnail": str(r.get("thumbnail") or ""),
                    "audioOnly": True,
                }
        return None

    # Pasada 1: mejor canción por cada sugerencia de la IA
    for pool in pools:
        if len(items) >= target_count:
            break
        picked = _pick_from(pool)
        if picked:
            items.append(picked)

    # Pasada 2: rellenar si aún faltan hasta target_count
    while len(items) < target_count:
        added_any = False
        for pool in pools:
            if len(items) >= target_count:
                break
            picked = _pick_from(pool)
            if picked:
                items.append(picked)
                added_any = True
        if not added_any:
            break

    if not items:
        raise ValueError("No se encontraron canciones reales para esa descripción. Prueba con otros términos o artistas.")

    try:
        prewarm_youtube_tracks([it["videoId"] for it in items[:3]], include_hls=False)
    except Exception:
        pass

    return {
        "ok": True,
        "title": title,
        "description": desc,
        "provider": provider,
        "items": items,
    }


def prewarm_youtube_tracks(video_ids, include_hls=False):
    """Pre-resuelve en segundo plano los siguientes temas de la lista para transiciones casi instantáneas."""
    clean_ids = []
    for raw_vid in (video_ids or [])[:5]:
        vid = str(raw_vid or "").strip()
        if re.match(r"^[A-Za-z0-9_-]{6,20}$", vid) and vid not in clean_ids:
            clean_ids.append(vid)

    def _worker(vid):
        try:
            resolve_youtube_audio_info(vid)
            if include_hls:
                build_youtube_hls_manifest(vid)
        except Exception:
            pass
        finally:
            with PREWARM_LOCK:
                PREWARM_INFLIGHT.discard(vid)

    for vid in clean_ids:
        # Saltar si ya está en caché (y HLS también si se pidió)
        if cache_get(f"yt_audio_v3:{vid}", 1200) is not None:
            if not include_hls or cache_get(f"yt_hls:{vid}", 1200) is not None:
                continue
        with PREWARM_LOCK:
            if vid in PREWARM_INFLIGHT:
                continue
            PREWARM_INFLIGHT.add(vid)
        threading.Thread(target=_worker, args=(vid,), daemon=True).start()


def resolve_youtube_audio_url(video_id):
    info = resolve_youtube_audio_info(video_id)
    if not info:
        return None, None
    return info["url"], info["ua"]


def build_youtube_hls_manifest(video_id):
    """Genera un manifiesto HLS v7 fMP4 (.m3u8) a partir del box sidx para reproducción nativa en iPhone/iPad AVPlayer."""
    video_id = (video_id or "").strip()
    cache_key = f"yt_hls:{video_id}"
    cached = cache_get(cache_key, 1200)
    if cached:
        return cached

    info = resolve_youtube_audio_info(video_id)
    if not info or not info.get("initRange") or not info.get("indexRange"):
        return None

    try:
        init_start = int(info["initRange"]["start"])
        init_end = int(info["initRange"]["end"])
        idx_start = int(info["indexRange"]["start"])
        idx_end = int(info["indexRange"]["end"])

        req = urllib.request.Request(
            info["url"],
            headers={
                "User-Agent": info["ua"],
                "Range": f"bytes={idx_start}-{idx_end}",
            },
        )
        with urllib.request.urlopen(req, timeout=8, context=SSL_CTX) as resp:
            sidx = resp.read()

        if len(sidx) < 32:
            return None
        _, box_type = struct.unpack(">I4s", sidx[:8])
        if box_type != b"sidx":
            return None

        version = sidx[8]
        pos = 12
        _, timescale = struct.unpack(">II", sidx[pos:pos + 8])
        pos += 8
        if version == 0:
            _, first_off = struct.unpack(">II", sidx[pos:pos + 8])
            pos += 8
        else:
            _, first_off = struct.unpack(">QQ", sidx[pos:pos + 16])
            pos += 16
        pos += 2  # reserved
        ref_count = struct.unpack(">H", sidx[pos:pos + 2])[0]
        pos += 2

        if not timescale or ref_count <= 0:
            return None

        offset = idx_end + 1 + first_off
        segs = []
        max_dur = 1.0
        for _ in range(ref_count):
            if pos + 12 > len(sidx):
                break
            w0, dur_ticks, _ = struct.unpack(">III", sidx[pos:pos + 12])
            pos += 12
            size = w0 & 0x7FFFFFFF
            dur = dur_ticks / float(timescale)
            if dur > max_dur:
                max_dur = dur
            segs.append((size, offset, dur))
            offset += size

        if not segs:
            return None

        media_uri = f"/api/yt-audio?v={urllib.parse.quote(video_id, safe='')}"
        init_len = init_end - init_start + 1
        lines = [
            "#EXTM3U",
            "#EXT-X-VERSION:7",
            f"#EXT-X-TARGETDURATION:{max(1, int(math.ceil(max_dur)))}",
            "#EXT-X-MEDIA-SEQUENCE:0",
            "#EXT-X-PLAYLIST-TYPE:VOD",
            f'#EXT-X-MAP:URI="{media_uri}",BYTERANGE="{init_len}@{init_start}"',
        ]
        for size, seg_off, dur in segs:
            lines.append(f"#EXTINF:{dur:.3f},")
            lines.append(f"#EXT-X-BYTERANGE:{size}@{seg_off}")
            lines.append(media_uri)
        lines.append("#EXT-X-ENDLIST")

        manifest = "\n".join(lines) + "\n"
        cache_set(cache_key, manifest)
        return manifest
    except Exception:
        return None


# ---------------------------------------------------------------------------
# Reescritura de playlists HLS (.m3u8) para pasar por el proxy
# ---------------------------------------------------------------------------

def rewrite_m3u8(text, base_url):
    def proxify(u):
        abs_url = urllib.parse.urljoin(base_url, u.strip())
        return "/api/proxy?url=" + urllib.parse.quote(abs_url, safe="")

    uri_re = re.compile(r'URI="([^"]+)"')
    out_lines = []
    for line in text.splitlines():
        stripped = line.strip()
        if not stripped:
            out_lines.append(line)
            continue
        if stripped.startswith("#"):
            if 'URI="' in stripped:
                line = uri_re.sub(lambda m: f'URI="{proxify(m.group(1))}"', line)
            out_lines.append(line)
        else:
            out_lines.append(proxify(stripped))
    return "\n".join(out_lines) + "\n"


# ---------------------------------------------------------------------------
# Manejador HTTP Principal
# ---------------------------------------------------------------------------

_PROXY_POOL_LOCK = threading.Lock()
_PROXY_CONN_POOL = {}  # (scheme, host, port) -> [(ts, conn)]


def _proxy_pool_get(scheme, host, port, timeout=18):
    key = (scheme, host, port)
    now = time.time()
    with _PROXY_POOL_LOCK:
        bucket = _PROXY_CONN_POOL.get(key)
        while bucket:
            ts, conn = bucket.pop()
            if (now - ts) < 25.0 and getattr(conn, "sock", None) is not None:
                return conn
            try:
                conn.close()
            except Exception:
                pass
    if scheme == "https":
        return http.client.HTTPSConnection(host, port or 443, timeout=timeout, context=SSL_CTX)
    return http.client.HTTPConnection(host, port or 80, timeout=timeout)


def _proxy_pool_put(scheme, host, port, conn):
    if not conn or getattr(conn, "sock", None) is None:
        return
    key = (scheme, host, port)
    now = time.time()
    with _PROXY_POOL_LOCK:
        if len(_PROXY_CONN_POOL) > 128:
            stale_keys = [
                k for k, v in _PROXY_CONN_POOL.items()
                if not v or (now - v[-1][0]) >= 25.0
            ]
            for sk in stale_keys:
                for _, old_c in _PROXY_CONN_POOL.pop(sk, []):
                    try:
                        old_c.close()
                    except Exception:
                        pass
        bucket = _PROXY_CONN_POOL.setdefault(key, [])
        if len(bucket) < 4:
            bucket.append((now, conn))
            return
    try:
        conn.close()
    except Exception:
        pass


def _proxy_open_pooled(target_url, headers, method="GET", timeout=18, max_redirects=4):
    """Abre peticiones HTTP/HTTPS reutilizando conexiones keep-alive (reduce latencia en IPTV HLS)."""
    cur_url = target_url
    for _ in range(max_redirects + 1):
        parsed = urllib.parse.urlparse(cur_url)
        scheme = parsed.scheme.lower()
        host = parsed.hostname or ""
        port = parsed.port or (443 if scheme == "https" else 80)
        path_qs = parsed.path or "/"
        if parsed.query:
            path_qs += "?" + parsed.query

        req_headers = dict(headers)
        req_headers["Host"] = parsed.netloc
        req_headers.setdefault("Accept-Encoding", "identity")
        req_headers.setdefault("Connection", "keep-alive")

        resp = None
        conn = None
        last_exc = None
        for attempt in range(2):
            conn = _proxy_pool_get(scheme, host, port, timeout=timeout)
            try:
                conn.request(method, path_qs, headers=req_headers)
                resp = conn.getresponse()
                break
            except Exception as e:
                last_exc = e
                try:
                    conn.close()
                except Exception:
                    pass
                conn = None
                resp = None
                if attempt == 0:
                    continue
        if resp is None:
            raise last_exc or RuntimeError("No se pudo conectar al servidor upstream")

        if resp.status in (301, 302, 303, 307, 308):
            loc = resp.getheader("Location")
            try:
                resp.read()
            except Exception:
                pass
            if not resp.will_close:
                _proxy_pool_put(scheme, host, port, conn)
            else:
                try:
                    conn.close()
                except Exception:
                    pass
            if not loc:
                return cur_url, scheme, host, port, conn, resp
            next_url = urllib.parse.urljoin(cur_url, loc)
            if not is_safe_public_url(next_url):
                raise PermissionError("Redirección bloqueada por seguridad")
            cur_url = next_url
            continue

        return cur_url, scheme, host, port, conn, resp
    raise RuntimeError("Demasiadas redirecciones")


class PlayWebHandler(SimpleHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    timeout = 20
    disable_nagle_algorithm = True

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=PUBLIC_DIR, **kwargs)

    def handle(self):
        try:
            super().handle()
        except (ConnectionResetError, ConnectionAbortedError, BrokenPipeError, TimeoutError, socket.timeout):
            # Desconexión normal del navegador al cambiar de canal o cerrar conexión
            pass

    def end_headers(self):
        self.send_header("X-Content-Type-Options", "nosniff")
        if not self.path.startswith("/api/"):
            if self.path.startswith("/icons/"):
                self.send_header("Cache-Control", "public, max-age=86400")
            else:
                self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def log_message(self, format, *args):
        msg = format % args
        if (
            "/api/proxy" not in msg
            and "/api/health" not in msg
            and "/api/yt-prewarm" not in msg
            and "GET /api/playlists/public" not in msg
            and "GET /api/playlists/stream" not in msg
            and "/api/iptv/share" not in msg
            and "/api/sync/profile" not in msg
            and "/api/auth/status" not in msg
            and "/api/remote/" not in msg
        ):
            print(f"[HTTP] {self.address_string()} - {msg}")

    def send_cors_headers(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, Range, Authorization, X-Client-Id, X-Sync-Token, X-Access-Token")

    def _get_client_ip(self):
        return (self.headers.get("X-Forwarded-For") or self.client_address[0] or "").split(",")[0].strip()

    def _extract_access_token(self, qs=None):
        hdr_tok = (self.headers.get("X-Access-Token") or "").strip()
        if hdr_tok:
            return hdr_tok
        auth_hdr = (self.headers.get("Authorization") or "").strip()
        if auth_hdr.lower().startswith("bearer "):
            return auth_hdr[7:].strip()
        if qs:
            q_tok = (qs.get("accessToken") or [""])[0].strip()
            if q_tok:
                return q_tok
        cookie_tok = _extract_cookie_value(self.headers.get("Cookie") or "", ACCESS_COOKIE_NAME)
        return cookie_tok

    def _is_authorized(self, qs=None):
        if not ACCESS_CODE:
            return True
        tok = self._extract_access_token(qs)
        return _verify_access_token(tok)

    def _is_https_request(self):
        proto = (self.headers.get("X-Forwarded-Proto") or "").lower()
        return proto == "https" or (self.headers.get("Origin") or "").lower().startswith("https://")

    def _build_access_cookie(self, token, max_age):
        parts = [
            f"{ACCESS_COOKIE_NAME}={urllib.parse.quote(token, safe='')}",
            "Path=/",
            f"Max-Age={int(max_age)}",
            "HttpOnly",
            "SameSite=Lax",
        ]
        if self._is_https_request():
            parts.append("Secure")
        return "; ".join(parts)

    def send_json(self, status, data, extra_headers=None):
        body = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_cors_headers()
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0")
        self.send_header("Pragma", "no-cache")
        if extra_headers:
            for k, v in extra_headers:
                self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def _send_unauthorized(self):
        return self.send_json(401, {
            "error": "Acceso protegido. Introduce el código de invitación.",
            "authRequired": True,
        })

    def read_json_body(self):
        length = int(self.headers.get("Content-Length", "0"))
        if length <= 0:
            return {}
        if length > 15 * 1024 * 1024:
            raise ValueError("Cuerpo de petición demasiado grande")
        raw = self.rfile.read(length)
        return json.loads(raw.decode("utf-8", errors="replace"))

    def do_OPTIONS(self):
        self.send_response(204)
        self.send_cors_headers()
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_HEAD(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        qs = urllib.parse.parse_qs(parsed.query)
        if path == "/api/health":
            self.send_response(200)
            self.send_cors_headers()
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        if path.startswith("/api/") and not self._is_authorized(qs):
            self.send_response(401)
            self.send_cors_headers()
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        if path == "/api/yt-hls.m3u8":
            vid = (qs.get("v") or [""])[0]
            manifest = build_youtube_hls_manifest(vid)
            if not manifest:
                self.send_response(404)
                self.send_cors_headers()
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
            raw = manifest.encode("utf-8")
            self.send_response(200)
            self.send_cors_headers()
            self.send_header("Content-Type", "application/vnd.apple.mpegurl; charset=utf-8")
            self.send_header("Content-Length", str(len(raw)))
            self.send_header("Cache-Control", "no-cache")
            self.end_headers()
            return
        if path == "/api/yt-audio":
            vid = (qs.get("v") or [""])[0]
            audio_url, audio_ua = resolve_youtube_audio_url(vid)
            if not audio_url:
                self.send_response(404)
                self.send_cors_headers()
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
            return self.handle_proxy(audio_url, custom_ua=audio_ua, head_only=True)
        if path == "/api/proxy":
            target = (qs.get("url") or [""])[0]
            return self.handle_proxy(target, head_only=True)
        return super().do_HEAD()

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        qs = urllib.parse.parse_qs(parsed.query)

        if path == "/api/health":
            mode = get_playlists_storage_mode()
            return self.send_json(200, {
                "status": "ok",
                "app": "PlayWeb",
                "authRequired": bool(ACCESS_CODE),
                "authenticated": self._is_authorized(qs),
                "playlistsStorage": mode,
                "playlistsStorageError": _PLAYLISTS_LAST_ERROR or None,
                "playlistsVersion": _PLAYLISTS_VERSION,
                "isEphemeral": mode == "local_file" and is_ephemeral_environment(),
            })

        if path == "/api/auth/status":
            return self.send_json(200, {
                "ok": True,
                "authRequired": bool(ACCESS_CODE),
                "authenticated": self._is_authorized(qs),
            })

        if path.startswith("/api/") and not self._is_authorized(qs):
            return self._send_unauthorized()

        if path == "/api/remote/stream":
            room_id = (qs.get("room") or [""])[0]
            secret = (qs.get("secret") or [""])[0]
            try:
                room = _ensure_remote_room(room_id, secret, create=True)
            except PermissionError as e:
                return self.send_json(403, {"error": str(e)})
            except ValueError as e:
                return self.send_json(400, {"error": str(e)})
            self.send_response(200)
            self.send_cors_headers()
            self.send_header("Content-Type", "text/event-stream; charset=utf-8")
            self.send_header("Cache-Control", "no-cache, no-transform")
            self.send_header("Connection", "keep-alive")
            self.send_header("X-Accel-Buffering", "no")
            self.end_headers()
            cond = room["cond"]
            try:
                since_raw = (qs.get("since") or [""])[0]
                since_seq = int(since_raw) if since_raw else None
            except ValueError:
                since_seq = None
            with cond:
                cur_seq = room["seq"]
                if since_seq is not None and 0 <= since_seq < cur_seq:
                    last_seq = since_seq
                else:
                    last_seq = cur_seq
            try:
                hello = f"event: remote_ready\ndata: {json.dumps({'room': room_id, 'seq': cur_seq})}\n\n".encode("utf-8")
                self.wfile.write(hello)
                self.wfile.flush()
                while True:
                    pending = []
                    with cond:
                        if room["seq"] <= last_seq:
                            cond.wait(timeout=20.0)
                        if room["seq"] > last_seq:
                            pending = [c for c in room["commands"] if c["seq"] > last_seq]
                            last_seq = room["seq"]
                        room["updatedAt"] = time.time()
                    if pending:
                        for cmd in pending:
                            msg = f"event: remote_cmd\ndata: {json.dumps(cmd, ensure_ascii=False)}\n\n".encode("utf-8")
                            self.wfile.write(msg)
                    else:
                        self.wfile.write(b": keepalive\n\n")
                    self.wfile.flush()
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, TimeoutError, OSError):
                pass
            return

        if path == "/api/remote/state":
            room_id = (qs.get("room") or [""])[0]
            secret = (qs.get("secret") or [""])[0]
            try:
                room = _ensure_remote_room(room_id, secret, create=False)
                if not room:
                    return self.send_json(404, {"error": "Pantalla no conectada o sala caducada."})
                return self.send_json(200, {"ok": True, "state": room.get("state") or {}})
            except PermissionError as e:
                return self.send_json(403, {"error": str(e)})
            except ValueError as e:
                return self.send_json(400, {"error": str(e)})

        if path == "/api/playlists/stream":
            self.send_response(200)
            self.send_cors_headers()
            self.send_header("Content-Type", "text/event-stream; charset=utf-8")
            self.send_header("Cache-Control", "no-cache, no-transform")
            self.send_header("Connection", "keep-alive")
            self.send_header("X-Accel-Buffering", "no")
            self.end_headers()
            last_sent = -1
            try:
                while True:
                    with _PLAYLISTS_EVENTS_COND:
                        if last_sent == _PLAYLISTS_VERSION:
                            _PLAYLISTS_EVENTS_COND.wait(timeout=20.0)
                        cur_ver = _PLAYLISTS_VERSION
                    if cur_ver != last_sent:
                        last_sent = cur_ver
                        payload = json.dumps({
                            "version": cur_ver,
                            "storageMode": get_playlists_storage_mode(),
                        })
                        msg = f"event: playlists_version\ndata: {payload}\n\n".encode("utf-8")
                    else:
                        msg = b": keepalive\n\n"
                    self.wfile.write(msg)
                    self.wfile.flush()
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, TimeoutError, OSError):
                pass
            return

        if path == "/api/playlists/public":
            client_id = (self.headers.get("X-Client-Id") or (qs.get("clientId") or [""])[0]).strip()
            force = (qs.get("force") or ["0"])[0] == "1"
            raw_ids = (qs.get("ids") or [""])[0]
            allowed_unlisted_ids = {x.strip() for x in raw_ids.split(",") if x.strip()}
            mode = get_playlists_storage_mode()
            with PLAYLISTS_LOCK:
                items = load_public_playlists(force_refresh=force)
            visible = []
            for p in items:
                vis = p.get("visibility", "public")
                if vis == "unlisted":
                    is_own = bool(client_id and p.get("ownerToken") == client_id)
                    if not is_own and p.get("id") not in allowed_unlisted_ids:
                        continue
                visible.append(serialize_public_playlist(p, client_id))
            return self.send_json(200, {
                "playlists": visible,
                "storageMode": mode,
                "storageError": _PLAYLISTS_LAST_ERROR or None,
                "playlistsVersion": _PLAYLISTS_VERSION,
                "isEphemeral": mode == "local_file" and is_ephemeral_environment(),
            })

        if path.startswith("/api/playlists/public/"):
            pl_id = urllib.parse.unquote(path[len("/api/playlists/public/"):]).strip("/")
            if not pl_id or "/" in pl_id:
                return self.send_json(400, {"error": "ID de lista inválido."})
            client_id = (self.headers.get("X-Client-Id") or (qs.get("clientId") or [""])[0]).strip()
            with PLAYLISTS_LOCK:
                items = load_public_playlists(force_refresh=False)
            found = next((p for p in items if p.get("id") == pl_id), None)
            if not found:
                return self.send_json(404, {"error": "Lista no encontrada."})
            return self.send_json(200, {
                "ok": True,
                "playlist": serialize_public_playlist(found, client_id),
            })

        if path == "/api/radios":
            data = load_json_file(os.path.join(DATA_DIR, "radios_es.json"), {"groups": [], "stations": []})
            return self.send_json(200, data)

        if path == "/api/radios/directory":
            q = (qs.get("q") or [""])[0]
            tag = (qs.get("tag") or [""])[0]
            limit = (qs.get("limit") or ["80"])[0]
            try:
                data = fetch_radio_browser(query=q, tag=tag, limit=limit)
                return self.send_json(200, data)
            except Exception as e:
                return self.send_json(500, {"error": str(e), "stations": []})

        if path == "/api/tv":
            try:
                data = fetch_spanish_tv()
                return self.send_json(200, data)
            except Exception as e:
                return self.send_json(500, {"error": str(e), "channels": []})

        if path == "/api/tv/epg":
            try:
                data = fetch_spanish_tv_epg()
                return self.send_json(200, data)
            except Exception as e:
                return self.send_json(502, {"error": str(e), "byId": {}, "byName": {}})

        if path == "/api/iptv/share":
            client_ip = (self.headers.get("X-Forwarded-For") or self.client_address[0] or "").split(",")[0].strip()
            if not _check_rate_limit("iptv_share_get", client_ip, max_requests=25, window_seconds=60):
                return self.send_json(429, {"error": "Demasiados intentos. Espera un minuto."})
            share_id = (qs.get("id") or [""])[0].strip()
            try:
                with IPTV_SHARE_LOCK:
                    entry = _load_iptv_share(share_id)
                if not entry or not isinstance(entry.get("encrypted"), dict):
                    return self.send_json(404, {"error": "Código IPTV no encontrado, revocado o caducado."})
                return self.send_json(200, {
                    "ok": True,
                    "id": entry["id"],
                    "expiresAt": entry.get("expiresAt", 0),
                    "encrypted": entry["encrypted"],
                })
            except ValueError as e:
                return self.send_json(400, {"error": str(e)})
            except Exception as e:
                return self.send_json(502, {"error": f"No se pudo cargar el código IPTV: {e}"})

        if path == "/api/sync/profile":
            client_ip = (self.headers.get("X-Forwarded-For") or self.client_address[0] or "").split(",")[0].strip()
            if not _check_rate_limit("sync_get", client_ip, max_requests=30, window_seconds=60):
                return self.send_json(429, {"error": "Demasiados intentos de sincronización. Espera un minuto."})
            sync_token = (self.headers.get("X-Sync-Token") or (qs.get("token") or [""])[0]).strip()
            try:
                with SYNC_LOCK:
                    profile = _load_sync_profile(sync_token)
                return self.send_json(200, {"ok": True, "profile": profile})
            except ValueError as e:
                return self.send_json(400, {"error": str(e)})
            except Exception as e:
                return self.send_json(502, {"error": f"No se pudo cargar perfil sincronizado: {e}"})

        if path == "/api/voice/capabilities":
            has_groq = bool(os.environ.get("GROQ_API_KEY", "").strip())
            has_gemini = bool(os.environ.get("GEMINI_API_KEY", "").strip())
            return self.send_json(200, {
                "aiInterpret": True,
                "aiAudio": has_groq or has_gemini,
                "audioProvider": "Groq Whisper" if has_groq else ("Gemini Flash" if has_gemini else ""),
            })

        if path == "/api/search":
            client_ip = self._get_client_ip()
            if not _check_rate_limit("search_get", client_ip, max_requests=45, window_seconds=60):
                return self.send_json(429, {"error": "Demasiadas búsquedas seguidas. Espera un minuto.", "results": []})
            q = (qs.get("q") or [""])[0]
            mode = (qs.get("mode") or ["all"])[0]
            try:
                data = search_youtube(q, mode=mode)
                return self.send_json(200, data)
            except Exception as e:
                return self.send_json(500, {"error": str(e), "results": []})

        if path == "/api/proxy":
            target = (qs.get("url") or [""])[0]
            return self.handle_proxy(target)

        if path == "/api/yt-hls.m3u8":
            vid = (qs.get("v") or [""])[0]
            manifest = build_youtube_hls_manifest(vid)
            if not manifest:
                return self.send_json(404, {"error": "HLS audio no disponible"})
            raw = manifest.encode("utf-8")
            self.send_response(200)
            self.send_cors_headers()
            self.send_header("Content-Type", "application/vnd.apple.mpegurl; charset=utf-8")
            self.send_header("Content-Length", str(len(raw)))
            self.send_header("Cache-Control", "private, max-age=300")
            self.end_headers()
            self.wfile.write(raw)
            return

        if path == "/api/yt-audio":
            vid = (qs.get("v") or [""])[0]
            audio_url, audio_ua = resolve_youtube_audio_url(vid)
            if not audio_url:
                return self.send_json(404, {"error": "Audio directo no disponible"})
            return self.handle_proxy(audio_url, custom_ua=audio_ua, cacheable=True)

        # Archivos estáticos SPA
        if path == "/" or not os.path.exists(os.path.join(PUBLIC_DIR, path.lstrip("/"))):
            if not path.startswith("/api/"):
                self.path = "/index.html"
        return super().do_GET()

    def do_POST(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        qs = urllib.parse.parse_qs(parsed.query)

        if path == "/api/auth/login":
            client_ip = self._get_client_ip()
            if not _check_rate_limit("auth_login", client_ip, max_requests=10, window_seconds=60):
                return self.send_json(429, {"error": "Demasiados intentos. Espera un minuto."})
            if not ACCESS_CODE:
                return self.send_json(200, {"ok": True, "authRequired": False, "authenticated": True})
            try:
                body = self.read_json_body()
                code = str(body.get("code") or "").strip()
                if not code or not hmac.compare_digest(code.encode("utf-8"), ACCESS_CODE.encode("utf-8")):
                    return self.send_json(401, {"error": "Código de acceso incorrecto.", "authRequired": True})
                token, exp = _make_access_token(30 * 86400)
                cookie_hdr = self._build_access_cookie(token, 30 * 86400)
                return self.send_json(
                    200,
                    {"ok": True, "authRequired": True, "authenticated": True, "token": token, "expiresAt": exp},
                    extra_headers=[("Set-Cookie", cookie_hdr)],
                )
            except Exception as e:
                return self.send_json(400, {"error": str(e)})

        if path == "/api/auth/logout":
            cookie_hdr = self._build_access_cookie("", 0)
            return self.send_json(
                200,
                {"ok": True, "authenticated": not bool(ACCESS_CODE)},
                extra_headers=[("Set-Cookie", cookie_hdr)],
            )

        if path.startswith("/api/") and not self._is_authorized(qs):
            return self._send_unauthorized()

        if path == "/api/remote/command":
            client_ip = self._get_client_ip()
            if not _check_rate_limit("remote_cmd", client_ip, max_requests=600, window_seconds=60):
                return self.send_json(429, {"error": "Demasiados comandos seguidos."})
            try:
                body = self.read_json_body()
                room = _ensure_remote_room(body.get("room"), body.get("secret"), create=False)
                if not room:
                    return self.send_json(404, {"error": "La pantalla destino no está conectada ahora."})
                action = str(body.get("action") or "").strip()[:40]
                if not action:
                    return self.send_json(400, {"error": "Acción remota requerida."})
                value = body.get("value")
                if isinstance(value, str):
                    value = value[:300]
                elif isinstance(value, (int, float, bool)) or value is None:
                    pass
                elif isinstance(value, dict):
                    clean_dict = {}
                    for idx, (k, v) in enumerate(value.items()):
                        if idx >= 6:
                            break
                        key = str(k)[:32]
                        if isinstance(v, str):
                            clean_dict[key] = v[:120]
                        elif isinstance(v, (int, float, bool)) or v is None:
                            clean_dict[key] = v
                    value = clean_dict
                else:
                    value = str(value)[:300]
                cond = room["cond"]
                with cond:
                    room["seq"] += 1
                    cmd = {"seq": room["seq"], "action": action, "value": value, "ts": int(time.time())}
                    room["commands"].append(cmd)
                    if len(room["commands"]) > 100:
                        room["commands"] = room["commands"][-100:]
                    room["updatedAt"] = time.time()
                    cond.notify_all()
                return self.send_json(200, {"ok": True, "seq": cmd["seq"]})
            except PermissionError as e:
                return self.send_json(403, {"error": str(e)})
            except ValueError as e:
                return self.send_json(400, {"error": str(e)})
            except Exception as e:
                return self.send_json(500, {"error": str(e)})

        if path == "/api/remote/state":
            try:
                body = self.read_json_body()
                room = _ensure_remote_room(body.get("room"), body.get("secret"), create=True)
                raw_state = body.get("state") if isinstance(body.get("state"), dict) else {}
                clean_state = {
                    "title": str(raw_state.get("title") or "")[:140],
                    "subtitle": str(raw_state.get("subtitle") or "")[:140],
                    "mode": str(raw_state.get("mode") or "")[:24],
                    "status": str(raw_state.get("status") or "idle")[:24],
                    "volume": float(raw_state.get("volume", 0.9)) if isinstance(raw_state.get("volume"), (int, float)) else 0.9,
                    "updatedAt": int(time.time()),
                }
                room["state"] = clean_state
                room["updatedAt"] = time.time()
                return self.send_json(200, {"ok": True})
            except PermissionError as e:
                return self.send_json(403, {"error": str(e)})
            except ValueError as e:
                return self.send_json(400, {"error": str(e)})
            except Exception as e:
                return self.send_json(500, {"error": str(e)})

        if path == "/api/yt-prewarm":
            try:
                body = self.read_json_body()
                vids = body.get("videoIds") if isinstance(body.get("videoIds"), list) else []
                include_hls = bool(body.get("hls", False))
                prewarm_youtube_tracks(vids, include_hls=include_hls)
                return self.send_json(200, {"ok": True, "queued": min(len(vids), 5)})
            except Exception as e:
                return self.send_json(400, {"error": str(e)})

        if path == "/api/playlists/import-youtube":
            client_ip = self._get_client_ip()
            if not _check_rate_limit("yt_import", client_ip, max_requests=15, window_seconds=60):
                return self.send_json(429, {"error": "Demasiadas importaciones seguidas. Espera un minuto."})
            try:
                body = self.read_json_body()
                url = (body.get("url") or "").strip()
                data = import_youtube_playlist(url)
                return self.send_json(200, data)
            except ValueError as e:
                return self.send_json(400, {"error": str(e)})
            except Exception as e:
                return self.send_json(502, {"error": f"No se pudo importar la lista de YouTube: {e}"})

        if path == "/api/playlists/generate-ai":
            client_ip = self._get_client_ip()
            if not _check_rate_limit("ai_playlist", client_ip, max_requests=12, window_seconds=60):
                return self.send_json(429, {"error": "Demasiadas peticiones de IA seguidas. Espera un minuto."})
            try:
                body = self.read_json_body()
                prompt = (body.get("prompt") or "").strip()
                count = body.get("count", 15)
                data = generate_ai_playlist(prompt, count=count)
                return self.send_json(200, data)
            except ValueError as e:
                return self.send_json(400, {"error": str(e)})
            except Exception as e:
                return self.send_json(502, {"error": f"No se pudo generar la lista con IA: {e}"})

        if path == "/api/voice/interpret":
            client_ip = self._get_client_ip()
            if not _check_rate_limit("voice_ai", client_ip, max_requests=45, window_seconds=60):
                return self.send_json(429, {"error": "Demasiadas consultas de voz IA seguidas."})
            try:
                body = self.read_json_body()
                text = (body.get("text") or "").strip()
                data = interpret_voice_command(text, context=body.get("context"))
                return self.send_json(200, data)
            except ValueError as e:
                return self.send_json(400, {"error": str(e)})
            except Exception as e:
                return self.send_json(502, {"error": f"Error interpretando voz con IA: {e}"})

        if path == "/api/voice/audio":
            client_ip = self._get_client_ip()
            if not _check_rate_limit("voice_audio", client_ip, max_requests=20, window_seconds=60):
                return self.send_json(429, {"error": "Demasiadas grabaciones de voz seguidas."})
            try:
                body = self.read_json_body()
                b64 = str(body.get("audioBase64") or "").strip()
                mime = str(body.get("mimeType") or "audio/webm").strip()[:60]
                if not b64:
                    return self.send_json(400, {"error": "Falta el audio grabado."})
                audio_bytes = base64.b64decode(b64, validate=True)
                transcript, audio_provider = _transcribe_audio_with_ai(audio_bytes, mime_type=mime)
                if not transcript:
                    return self.send_json(503, {"error": "Configura GROQ_API_KEY o GEMINI_API_KEY para transcripción de audio por IA."})
                interpreted = interpret_voice_command(transcript, context=body.get("context"))
                interpreted["transcript"] = transcript
                interpreted["audioProvider"] = audio_provider
                return self.send_json(200, interpreted)
            except ValueError as e:
                return self.send_json(400, {"error": str(e)})
            except Exception as e:
                return self.send_json(502, {"error": f"Error procesando audio con IA: {e}"})

        if path == "/api/sync/claim":
            client_ip = self._get_client_ip()
            if not _check_rate_limit("sync_claim", client_ip, max_requests=15, window_seconds=60):
                return self.send_json(429, {"error": "Demasiadas peticiones de vinculación. Espera un minuto."})
            try:
                body = self.read_json_body()
                old_token = str(body.get("oldClientId") or "").strip()[:128]
                new_token = str(body.get("newOwnerToken") or self.headers.get("X-Client-Id") or "").strip()[:128]
                if not old_token or not new_token:
                    return self.send_json(400, {"error": "Faltan identificadores para vincular listas."})
                if old_token == new_token:
                    return self.send_json(200, {"ok": True, "claimed": 0})
                claimed = 0
                with PLAYLISTS_LOCK:
                    playlists = load_public_playlists(force_refresh=True)
                    for pl in playlists:
                        if pl.get("ownerToken") == old_token:
                            pl["ownerToken"] = new_token
                            claimed += 1
                    if claimed > 0:
                        save_public_playlists(playlists)
                return self.send_json(200, {"ok": True, "claimed": claimed})
            except Exception as e:
                return self.send_json(500, {"error": f"No se pudieron vincular las listas: {e}"})

        if path == "/api/iptv/share":
            client_ip = self._get_client_ip()
            if not _check_rate_limit("iptv_share_write", client_ip, max_requests=20, window_seconds=60):
                return self.send_json(429, {"error": "Demasiadas peticiones IPTV seguidas. Espera un minuto."})
            try:
                body = self.read_json_body()
                # Rechazar cualquier dato IPTV sin cifrar
                forbidden_plain = ("serverUrl", "username", "password", "fullUrl", "m3uText", "profile")
                if any(k in body for k in forbidden_plain):
                    return self.send_json(400, {"error": "Los datos IPTV deben cifrarse en el navegador antes de enviarse."})
                owner_token = str(body.get("ownerToken") or self.headers.get("X-Client-Id") or "").strip()[:128]
                share_id = str(body.get("id") or "").strip()
                ttl_seconds = body.get("ttlSeconds", 604800)
                encrypted = body.get("encrypted")
                with IPTV_SHARE_LOCK:
                    saved = _save_iptv_share(
                        share_id,
                        encrypted,
                        owner_token=owner_token,
                        ttl_seconds=ttl_seconds,
                    )
                return self.send_json(200, {
                    "ok": True,
                    "id": saved["id"],
                    "expiresAt": saved.get("expiresAt", 0),
                    "storageMode": get_playlists_storage_mode(),
                })
            except PermissionError as e:
                return self.send_json(403, {"error": str(e)})
            except ValueError as e:
                return self.send_json(400, {"error": str(e)})
            except Exception as e:
                return self.send_json(502, {"error": f"No se pudo compartir el perfil IPTV cifrado: {e}"})

        if path in ("/api/iptv/epg", "/api/iptv/xtream", "/api/iptv/m3u"):
            client_ip = self._get_client_ip()
            if not _check_rate_limit("iptv_proxy_api", client_ip, max_requests=35, window_seconds=60):
                return self.send_json(429, {"error": "Demasiadas peticiones IPTV seguidas. Espera un minuto."})

        if path == "/api/iptv/epg":
            try:
                body = self.read_json_body()
                server = (body.get("serverUrl") or "").strip().rstrip("/")
                user = (body.get("username") or "").strip()
                pwd = (body.get("password") or "").strip()
                stream_ids = body.get("streamIds") if isinstance(body.get("streamIds"), list) else []
                if not server or not user or not pwd:
                    return self.send_json(400, {"error": "Faltan credenciales IPTV."})
                if not server.startswith(("http://", "https://")):
                    server = "http://" + server
                if not is_safe_public_url(server):
                    return self.send_json(403, {"error": "URL de servidor IPTV no permitida."})
                epg = fetch_xtream_short_epg(server, user, pwd, stream_ids)
                return self.send_json(200, {"ok": True, "epg": epg})
            except Exception as e:
                return self.send_json(502, {"error": f"No se pudo cargar EPG IPTV: {e}"})

        if path == "/api/iptv/xtream":
            try:
                body = self.read_json_body()
                server = (body.get("serverUrl") or "").strip().rstrip("/")
                user = (body.get("username") or "").strip()
                pwd = (body.get("password") or "").strip()
                action = (body.get("action") or "").strip()
                extra = body.get("params") or {}

                if not server or not user or not pwd:
                    return self.send_json(400, {"error": "Faltan URL, usuario o contraseña."})
                if not server.startswith(("http://", "https://")):
                    server = "http://" + server
                if not is_safe_public_url(server):
                    return self.send_json(403, {"error": "URL de servidor IPTV no permitida."})

                params = {"username": user, "password": pwd}
                if action and action != "auth":
                    params["action"] = action
                for k, v in extra.items():
                    if v is not None and v != "":
                        params[k] = str(v)

                url = f"{server}/player_api.php?{urllib.parse.urlencode(params)}"
                raw, _, _ = http_fetch(url, timeout=20)
                data = json.loads(raw.decode("utf-8", errors="replace"))
                return self.send_json(200, {"ok": True, "data": data})
            except urllib.error.HTTPError as e:
                return self.send_json(502, {"error": f"El servidor IPTV devolvió HTTP {e.code}"})
            except Exception as e:
                return self.send_json(502, {"error": f"No se pudo conectar al servidor IPTV: {e}"})

        if path == "/api/iptv/m3u":
            try:
                body = self.read_json_body()
                text = body.get("m3uText") or ""
                url = (body.get("url") or "").strip()
                if not text and url:
                    if not url.startswith(("http://", "https://")):
                        url = "http://" + url
                    if not is_safe_public_url(url):
                        return self.send_json(403, {"error": "URL de lista M3U no permitida."})
                    raw, _, _ = http_fetch(url, timeout=25)
                    text = raw.decode("utf-8", errors="replace")
                if not text:
                    return self.send_json(400, {"error": "No se proporcionó ninguna lista M3U."})
                parsed = parse_m3u_content(text)
                return self.send_json(200, parsed)
            except Exception as e:
                return self.send_json(502, {"error": f"Error cargando lista M3U: {e}"})

        if path == "/api/playlists/public":
            client_ip = self._get_client_ip()
            if not _check_rate_limit("playlists_write", client_ip, max_requests=30, window_seconds=60):
                return self.send_json(429, {"error": "Demasiados cambios en listas seguidos. Espera un minuto."})
            try:
                body = self.read_json_body()
                owner_token = str(body.get("ownerToken") or self.headers.get("X-Client-Id") or "").strip()[:128]
                if not owner_token:
                    return self.send_json(400, {"error": "Falta identificador de cliente."})
                raw_pl = body.get("playlist") if isinstance(body.get("playlist"), dict) else body
                with PLAYLISTS_LOCK:
                    playlists = load_public_playlists(force_refresh=True)
                    req_id = str(raw_pl.get("id") or "").strip()
                    existing_idx = next((i for i, p in enumerate(playlists) if p.get("id") == req_id), None)
                    if existing_idx is not None:
                        existing = playlists[existing_idx]
                        if existing.get("ownerToken") == owner_token:
                            updated = sanitize_public_playlist(raw_pl, owner_token, existing=existing)
                            playlists[existing_idx] = updated
                            save_public_playlists(playlists)
                            return self.send_json(200, {"ok": True, "playlist": serialize_public_playlist(updated, owner_token)})
                        # Colisión de ID con otro autor: asignar un ID nuevo
                        raw_pl = dict(raw_pl)
                        raw_pl["id"] = uuid.uuid4().hex[:8]
                    created = sanitize_public_playlist(raw_pl, owner_token)
                    while any(p.get("id") == created["id"] for p in playlists):
                        created["id"] = uuid.uuid4().hex[:8]
                    playlists.insert(0, created)
                    save_public_playlists(playlists)
                return self.send_json(201, {"ok": True, "playlist": serialize_public_playlist(created, owner_token)})
            except ValueError as e:
                return self.send_json(400, {"error": str(e)})
            except Exception as e:
                return self.send_json(500, {"error": f"No se pudo publicar la lista: {e}"})

        if path.startswith("/api/playlists/public/") and path.endswith("/items"):
            mid = path[len("/api/playlists/public/"):-len("/items")].strip("/")
            pl_id = urllib.parse.unquote(mid)
            if not pl_id:
                return self.send_json(400, {"error": "ID de lista inválido."})
            try:
                body = self.read_json_body()
                client_id = str(body.get("ownerToken") or self.headers.get("X-Client-Id") or "").strip()[:128]
                added_by_name = str(body.get("addedByName") or "").strip()[:40]
                client_hash = _hash_secret_id(client_id)[:16] if client_id else ""
                raw_item = body.get("item") if isinstance(body.get("item"), dict) else body
                cleaned = sanitize_playlist_item(
                    raw_item,
                    default_added_by_name=added_by_name,
                    default_added_by_hash=client_hash,
                )
                if not cleaned or not cleaned.get("title"):
                    return self.send_json(400, {"error": "Datos de canción inválidos."})
                with PLAYLISTS_LOCK:
                    playlists = load_public_playlists(force_refresh=True)
                    idx = next((i for i, p in enumerate(playlists) if p.get("id") == pl_id), None)
                    if idx is None:
                        return self.send_json(404, {"error": "Lista no encontrada."})
                    pl = playlists[idx]
                    is_owner = bool(client_id and pl.get("ownerToken") == client_id)
                    vis = pl.get("visibility", "public")
                    can_collab = (vis == "shared") or (vis == "unlisted" and bool(pl.get("allowCollab", True)))
                    if not is_owner and not can_collab:
                        return self.send_json(403, {"error": "Esta lista no admite canciones de otros usuarios."})
                    items = pl.get("items")
                    if not isinstance(items, list):
                        items = []
                    if len(items) >= 500:
                        return self.send_json(400, {"error": "La lista ha alcanzado el límite de 500 canciones."})
                    if not (cleaned["videoId"] and any(i.get("videoId") == cleaned["videoId"] for i in items)):
                        items.append(cleaned)
                    pl["items"] = items
                    pl["updatedAt"] = int(time.time())
                    playlists[idx] = pl
                    save_public_playlists(playlists)
                return self.send_json(200, {"ok": True, "playlist": serialize_public_playlist(pl, client_id)})
            except ValueError as e:
                return self.send_json(400, {"error": str(e)})
            except Exception as e:
                return self.send_json(500, {"error": f"No se pudo añadir la canción: {e}"})

        return self.send_json(404, {"error": "Ruta no encontrada"})

    def do_PUT(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        qs = urllib.parse.parse_qs(parsed.query)

        if path.startswith("/api/") and not self._is_authorized(qs):
            return self._send_unauthorized()

        if path == "/api/sync/profile":
            client_ip = self._get_client_ip()
            if not _check_rate_limit("sync_put", client_ip, max_requests=30, window_seconds=60):
                return self.send_json(429, {"error": "Demasiadas actualizaciones seguidas. Espera un minuto."})
            sync_token = (self.headers.get("X-Sync-Token") or "").strip()
            try:
                body = self.read_json_body()
                with SYNC_LOCK:
                    saved = _save_sync_profile(sync_token, body.get("profile") if isinstance(body.get("profile"), dict) else body)
                return self.send_json(200, {"ok": True, "profile": saved})
            except ValueError as e:
                return self.send_json(400, {"error": str(e)})
            except Exception as e:
                return self.send_json(502, {"error": f"No se pudo guardar perfil sincronizado: {e}"})

        if path.startswith("/api/playlists/public/"):
            client_ip = self._get_client_ip()
            if not _check_rate_limit("playlists_write", client_ip, max_requests=30, window_seconds=60):
                return self.send_json(429, {"error": "Demasiados cambios en listas seguidos. Espera un minuto."})
            pl_id = urllib.parse.unquote(path[len("/api/playlists/public/"):]).strip("/")
            if not pl_id:
                return self.send_json(400, {"error": "ID de lista inválido."})
            try:
                body = self.read_json_body()
                owner_token = str(body.get("ownerToken") or self.headers.get("X-Client-Id") or "").strip()[:128]
                if not owner_token:
                    return self.send_json(400, {"error": "Falta identificador de cliente."})
                raw_pl = body.get("playlist") if isinstance(body.get("playlist"), dict) else body
                raw_pl = dict(raw_pl)
                raw_pl["id"] = pl_id
                with PLAYLISTS_LOCK:
                    playlists = load_public_playlists(force_refresh=True)
                    idx = next((i for i, p in enumerate(playlists) if p.get("id") == pl_id), None)
                    if idx is None:
                        return self.send_json(404, {"error": "Lista pública no encontrada."})
                    existing = playlists[idx]
                    if existing.get("ownerToken") != owner_token:
                        return self.send_json(403, {"error": "Solo el creador puede editar esta lista pública."})
                    updated = sanitize_public_playlist(raw_pl, owner_token, existing=existing)
                    playlists[idx] = updated
                    save_public_playlists(playlists)
                return self.send_json(200, {"ok": True, "playlist": serialize_public_playlist(updated, owner_token)})
            except ValueError as e:
                return self.send_json(400, {"error": str(e)})
            except Exception as e:
                return self.send_json(500, {"error": f"No se pudo actualizar la lista pública: {e}"})

        return self.send_json(404, {"error": "Ruta no encontrada"})

    def do_DELETE(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        qs = urllib.parse.parse_qs(parsed.query)

        if path.startswith("/api/") and not self._is_authorized(qs):
            return self._send_unauthorized()

        if path == "/api/iptv/share":
            client_ip = self._get_client_ip()
            if not _check_rate_limit("iptv_share_write", client_ip, max_requests=20, window_seconds=60):
                return self.send_json(429, {"error": "Demasiadas peticiones IPTV seguidas. Espera un minuto."})
            share_id = (qs.get("id") or [""])[0].strip()
            owner_token = str(self.headers.get("X-Client-Id") or (qs.get("ownerToken") or [""])[0]).strip()[:128]
            try:
                with IPTV_SHARE_LOCK:
                    deleted = _delete_iptv_share(share_id, owner_token=owner_token)
                if not deleted:
                    return self.send_json(404, {"error": "Código IPTV no encontrado."})
                return self.send_json(200, {"ok": True})
            except PermissionError as e:
                return self.send_json(403, {"error": str(e)})
            except ValueError as e:
                return self.send_json(400, {"error": str(e)})
            except Exception as e:
                return self.send_json(502, {"error": f"No se pudo revocar el código IPTV: {e}"})

        if path.startswith("/api/playlists/public/") and "/items/" in path:
            tail = path[len("/api/playlists/public/"):]
            parts = tail.split("/items/", 1)
            pl_id = urllib.parse.unquote(parts[0]).strip("/")
            item_id = urllib.parse.unquote(parts[1]).strip("/") if len(parts) > 1 else ""
            if not pl_id or not item_id:
                return self.send_json(400, {"error": "Identificador de lista o canción inválido."})
            client_id = str(self.headers.get("X-Client-Id") or (qs.get("ownerToken") or [""])[0]).strip()[:128]
            client_hash = _hash_secret_id(client_id)[:16] if client_id else ""
            try:
                with PLAYLISTS_LOCK:
                    playlists = load_public_playlists(force_refresh=True)
                    idx = next((i for i, p in enumerate(playlists) if p.get("id") == pl_id), None)
                    if idx is None:
                        return self.send_json(404, {"error": "Lista no encontrada."})
                    pl = playlists[idx]
                    is_owner = bool(client_id and pl.get("ownerToken") == client_id)
                    items = pl.get("items") or []
                    target_idx = next(
                        (i for i, it in enumerate(items) if it.get("id") == item_id or it.get("videoId") == item_id),
                        None,
                    )
                    if target_idx is None:
                        return self.send_json(404, {"error": "Canción no encontrada en la lista."})
                    target_item = items[target_idx]
                    item_hash = str(target_item.get("addedByHash") or "")
                    added_by_mine = bool(client_hash and item_hash and hmac.compare_digest(item_hash, client_hash))
                    if not is_owner and not added_by_mine:
                        return self.send_json(403, {"error": "Solo puedes quitar canciones añadidas por ti o si eres el autor."})
                    items.pop(target_idx)
                    pl["items"] = items
                    pl["updatedAt"] = int(time.time())
                    playlists[idx] = pl
                    save_public_playlists(playlists)
                return self.send_json(200, {"ok": True, "playlist": serialize_public_playlist(pl, client_id)})
            except Exception as e:
                return self.send_json(500, {"error": f"No se pudo quitar la canción: {e}"})

        if path.startswith("/api/playlists/public/"):
            client_ip = self._get_client_ip()
            if not _check_rate_limit("playlists_write", client_ip, max_requests=30, window_seconds=60):
                return self.send_json(429, {"error": "Demasiados cambios en listas seguidos. Espera un minuto."})
            pl_id = urllib.parse.unquote(path[len("/api/playlists/public/"):]).strip("/")
            if not pl_id:
                return self.send_json(400, {"error": "ID de lista inválido."})
            owner_token = str(self.headers.get("X-Client-Id") or (qs.get("ownerToken") or [""])[0]).strip()[:128]
            if not owner_token:
                return self.send_json(400, {"error": "Falta identificador de cliente."})
            try:
                with PLAYLISTS_LOCK:
                    playlists = load_public_playlists(force_refresh=True)
                    idx = next((i for i, p in enumerate(playlists) if p.get("id") == pl_id), None)
                    if idx is None:
                        return self.send_json(404, {"error": "Lista pública no encontrada."})
                    if playlists[idx].get("ownerToken") != owner_token:
                        return self.send_json(403, {"error": "Solo el creador puede cambiar o eliminar esta lista pública."})
                    playlists.pop(idx)
                    save_public_playlists(playlists)
                return self.send_json(200, {"ok": True, "deletedId": pl_id})
            except Exception as e:
                return self.send_json(500, {"error": f"No se pudo eliminar la lista pública: {e}"})

        return self.send_json(404, {"error": "Ruta no encontrada"})

    def handle_proxy(self, target_url, custom_ua=None, head_only=False, cacheable=False):
        if not target_url or not target_url.startswith(("http://", "https://")):
            return self.send_json(400, {"error": "URL inválida"})
        if not is_safe_public_url(target_url):
            return self.send_json(403, {"error": "Destino bloqueado por seguridad"})

        if not _PROXY_ACTIVE_SEM.acquire(timeout=1.5):
            return self.send_json(503, {"error": "Servidor ocupado (límite de conexiones simultáneas alcanzado)."})

        conn = None
        resp = None
        reusable_returned = False
        try:
            headers = {
                "User-Agent": custom_ua or USER_AGENT,
                "Accept": "*/*",
                "Accept-Encoding": "identity",
                "Connection": "keep-alive",
            }
            if "Range" in self.headers:
                headers["Range"] = self.headers["Range"]

            try:
                final_url, p_scheme, p_host, p_port, conn, resp = _proxy_open_pooled(
                    target_url,
                    headers,
                    method="HEAD" if head_only else "GET",
                    timeout=18,
                )
            except PermissionError as e:
                return self.send_json(403, {"error": str(e)})
            except Exception as e:
                return self.send_json(502, {"error": f"Proxy error: {e}"})

            if resp.status >= 400:
                err_status = resp.status
                try:
                    resp.read()
                except Exception:
                    pass
                if not resp.will_close:
                    _proxy_pool_put(p_scheme, p_host, p_port, conn)
                    reusable_returned = True
                else:
                    try:
                        conn.close()
                    except Exception:
                        pass
                    reusable_returned = True
                return self.send_json(err_status, {"error": f"Upstream HTTP {err_status}"})

            status = resp.status
            content_type = resp.getheader("Content-Type") or "application/octet-stream"
            content_length_hdr = resp.getheader("Content-Length")
            content_range_hdr = resp.getheader("Content-Range")
            accept_ranges_hdr = resp.getheader("Accept-Ranges")
            is_m3u8 = (
                not head_only and (
                    ".m3u8" in final_url.lower()
                    or "mpegurl" in content_type.lower()
                    or "m3u" in content_type.lower()
                )
            )

            if is_m3u8:
                raw = resp.read()
                if not resp.will_close:
                    _proxy_pool_put(p_scheme, p_host, p_port, conn)
                    reusable_returned = True
                text = raw.decode("utf-8", errors="replace")
                if "#EXTM3U" in text:
                    rewritten = rewrite_m3u8(text, final_url).encode("utf-8")
                    self.send_response(200)
                    self.send_cors_headers()
                    self.send_header("Content-Type", "application/vnd.apple.mpegurl; charset=utf-8")
                    self.send_header("Content-Length", str(len(rewritten)))
                    self.send_header("Cache-Control", "no-cache")
                    self.end_headers()
                    self.wfile.write(rewritten)
                    return
                self.send_response(status)
                self.send_cors_headers()
                self.send_header("Content-Type", content_type)
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)
                return

            # Streaming directo inmediato (sin esperar 64KB para reducir cortes en IPTV TS/HLS)
            self.send_response(status)
            self.send_cors_headers()
            self.send_header("Content-Type", content_type)
            if cacheable and status in (200, 206):
                self.send_header("Cache-Control", "private, max-age=300")
            if content_length_hdr:
                self.send_header("Content-Length", content_length_hdr)
            if content_range_hdr:
                self.send_header("Content-Range", content_range_hdr)
            if accept_ranges_hdr:
                self.send_header("Accept-Ranges", accept_ranges_hdr)
            elif content_length_hdr or content_range_hdr:
                self.send_header("Accept-Ranges", "bytes")
            if not content_length_hdr:
                self.send_header("Connection", "close")
            self.end_headers()

            if head_only:
                if not resp.will_close:
                    _proxy_pool_put(p_scheme, p_host, p_port, conn)
                    reusable_returned = True
                return

            eof_reached = False
            read_fn = getattr(resp, "read1", resp.read)
            while True:
                chunk = read_fn(32768)
                if not chunk:
                    eof_reached = True
                    break
                self.wfile.write(chunk)
                self.wfile.flush()

            if eof_reached and not resp.will_close:
                _proxy_pool_put(p_scheme, p_host, p_port, conn)
                reusable_returned = True
        except (BrokenPipeError, ConnectionResetError, TimeoutError, OSError):
            pass
        finally:
            if not reusable_returned:
                if resp is not None:
                    try:
                        resp.close()
                    except Exception:
                        pass
                if conn is not None:
                    try:
                        conn.close()
                    except Exception:
                        pass
            _PROXY_ACTIVE_SEM.release()


def _prewarm_tv():
    try:
        fetch_spanish_tv()
    except Exception:
        pass


def _prewarm_playlists():
    try:
        with PLAYLISTS_LOCK:
            items = load_public_playlists(force_refresh=True)
        print(f"[Playlists] Cargadas {len(items)} listas ({get_playlists_storage_mode()})", flush=True)
    except Exception as e:
        print(f"[Playlists] Aviso carga inicial: {e}", flush=True)


class PlayWebHTTPServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def handle_error(self, request, client_address):
        exc = sys.exc_info()[1]
        if isinstance(exc, (ConnectionResetError, ConnectionAbortedError, BrokenPipeError, TimeoutError, socket.timeout)):
            return
        super().handle_error(request, client_address)


def main():
    os.makedirs(DATA_DIR, exist_ok=True)
    server = PlayWebHTTPServer((HOST, PORT), PlayWebHandler)
    # Pre-calentar la lista TDT y las listas compartidas en segundo plano al iniciar la instancia
    threading.Thread(target=_prewarm_tv, daemon=True).start()
    threading.Thread(target=_prewarm_playlists, daemon=True).start()
    print("=" * 60, flush=True)
    print("  PlayWeb - Centro Multimedia Web iniciado", flush=True)
    print(f"  Escuchando en http://{HOST}:{PORT}", flush=True)
    print(f"  Almacenamiento listas: {get_playlists_storage_mode()}", flush=True)
    print("=" * 60, flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nDeteniendo PlayWeb...", flush=True)
        server.server_close()


if __name__ == "__main__":
    main()
