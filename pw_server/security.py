import hashlib
import ipaddress
import json
import socket
import ssl
import threading
import time
import urllib.parse

STRICT_SSL_CTX = ssl.create_default_context()
SSL_CTX = ssl._create_unverified_context()


def extract_cookie_value(cookie_header, name):
    if not cookie_header:
        return ""
    for part in cookie_header.split(";"):
        k, sep, v = part.strip().partition("=")
        if sep and k.strip() == name:
            return urllib.parse.unquote(v.strip())
    return ""


def hash_secret_id(raw):
    val = str(raw or "").strip()
    if not val:
        return ""
    return hashlib.sha256(val.encode("utf-8")).hexdigest()[:32]


def load_json_file(path, default):
    try:
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return default


def is_safe_public_url(url, allow_private_proxy=False):
    """Protección SSRF básica: impide acceder a IPs privadas/loopback/metadata desde el proxy público."""
    if not url or not isinstance(url, str):
        return False
    parsed = urllib.parse.urlparse(url.strip())
    if parsed.scheme not in ("http", "https"):
        return False
    host = (parsed.hostname or "").strip().lower()
    if not host:
        return False
    if allow_private_proxy:
        return True
    if host in ("localhost", "ip6-localhost", "ip6-loopback") or host.endswith(".local") or host.endswith(".internal"):
        return False
    try:
        ip = ipaddress.ip_address(host)
        if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_multicast or ip.is_reserved or ip.is_unspecified:
            return False
    except ValueError:
        try:
            infos = socket.getaddrinfo(host, parsed.port or (443 if parsed.scheme == "https" else 80), type=socket.SOCK_STREAM)
            for info in infos:
                addr = info[4][0]
                ip = ipaddress.ip_address(addr)
                if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_multicast or ip.is_reserved or ip.is_unspecified:
                    return False
        except Exception:
            pass
    return True


class RateLimiter:
    def __init__(self):
        self.lock = threading.Lock()
        self.buckets = {}

    def check(self, scope, client_ip, max_requests=25, window_seconds=60):
        now = time.time()
        key = (scope, client_ip or "unknown")
        with self.lock:
            arr = [ts for ts in self.buckets.get(key, []) if now - ts < window_seconds]
            if len(arr) >= max_requests:
                self.buckets[key] = arr
                return False
            arr.append(now)
            self.buckets[key] = arr
            if len(self.buckets) > 4000:
                stale = [k for k, v in self.buckets.items() if not v or now - v[-1] > window_seconds * 2]
                for k in stale:
                    self.buckets.pop(k, None)
            return True
