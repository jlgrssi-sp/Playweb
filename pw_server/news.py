import base64
import calendar
import email.utils
import hashlib
import html
import http.cookiejar
import json
import re
import ssl
import subprocess
import time
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone

VALID_CATEGORIES = (
    "all",
    "espana",
    "internacional",
    "deportes",
    "politica",
    "economia",
    "entretenimiento",
)

VALID_PERIODS = ("day", "week", "month", "all")

VALID_MEDIA_FILTERS = ("all", "article", "video", "audio")

CATEGORY_LABELS = {
    "all": "Todas",
    "espana": "España",
    "internacional": "Internacional",
    "deportes": "Deportes",
    "politica": "Política",
    "economia": "Economía",
    "entretenimiento": "Entretenimiento",
}

PERIOD_LABELS = {
    "day": "Hoy",
    "week": "Esta semana",
    "month": "Este mes",
    "all": "Histórico",
}

# Cookies de consentimiento EXCLUSIVAS para dominios de Google (no enviarlas a periódicos)
_GOOGLE_CONSENT_HEADERS = {
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "es-ES,es;q=0.9,en;q=0.7",
    "Referer": "https://www.google.com/",
    "Cookie": (
        "SOCS=CAESHAgBEhJnd3NfMjAyMzA4MTAtMF9SQzIaAmVzIAEaBgiA_LyaBg; "
        "CONSENT=YES+es.es+V14+BX"
    ),
}

# Cabeceras HTTP limpias estándar para periódicos (sin cookies ajenas que disparen 403 en WAF)
_PLAIN_BROWSER_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
    ),
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
    "Accept-Language": "es-ES,es;q=0.9,en;q=0.8",
    "Cache-Control": "no-cache",
    "Pragma": "no-cache",
    "Referer": "https://www.google.com/",
    "Upgrade-Insecure-Requests": "1",
}

def _headers_for_url(url):
    host = (urllib.parse.urlparse(url).hostname or "").lower()
    if "google." in host:
        return _GOOGLE_CONSENT_HEADERS
    return _PLAIN_BROWSER_HEADERS

_SSL_CTX = ssl._create_unverified_context()

_CATEGORY_FEED_CONFIG = {
    "all": {
        "rss": [
            ("RTVE Noticias", "https://api2.rtve.es/rss/temas_noticias.xml"),
            ("El País", "https://feeds.elpais.com/mrss-s/pages/ep/site/elpais.com/portada"),
            ("El Mundo", "https://e00-elmundo.uecdn.es/elmundo/rss/portada.xml"),
            ("ABC", "https://www.abc.es/rss/2.0/ultima-hora/"),
            ("20Minutos", "https://www.20minutos.es/rss/"),
            ("elDiario.es", "https://www.eldiario.es/rss/"),
            ("Público", "https://www.publico.es/rss/"),
        ],
        "gnews_query": "actualidad España noticias",
        "yt_query": {
            "day": "telediario noticias hoy españa rtve",
            "week": "resumen noticias semana españa actualidad",
            "month": "noticias destacadas mes españa reportaje",
        },
    },
    "espana": {
        "rss": [
            ("RTVE España", "https://api2.rtve.es/rss/temas_espana.xml"),
            ("El País España", "https://feeds.elpais.com/mrss-s/pages/ep/site/elpais.com/section/espana/portada"),
            ("El Mundo España", "https://e00-elmundo.uecdn.es/elmundo/rss/espana.xml"),
            ("ABC España", "https://www.abc.es/rss/2.0/espana/"),
            ("20Minutos Nacional", "https://www.20minutos.es/rss/nacional/"),
            ("elDiario.es España", "https://www.eldiario.es/rss/espana/"),
        ],
        "gnews_query": "España noticias nacional",
        "yt_query": {
            "day": "noticias españa hoy rtve antena 3",
            "week": "actualidad españa resumen semana noticias",
            "month": "reportaje españa noticias mes",
        },
    },
    "internacional": {
        "rss": [
            ("BBC Mundo", "https://feeds.bbci.co.uk/mundo/rss.xml"),
            ("RTVE Internacional", "https://api2.rtve.es/rss/temas_internacional.xml"),
            ("Euronews", "https://es.euronews.com/rss"),
            ("El País Internacional", "https://feeds.elpais.com/mrss-s/pages/ep/site/elpais.com/section/internacional/portada"),
            ("El Mundo Internacional", "https://e00-elmundo.uecdn.es/elmundo/rss/internacional.xml"),
            ("ABC Internacional", "https://www.abc.es/rss/2.0/internacional/"),
            ("20Minutos Internacional", "https://www.20minutos.es/rss/internacional/"),
        ],
        "gnews_query": "noticias internacional mundo",
        "yt_query": {
            "day": "noticias internacionales hoy euronews bbc mundo",
            "week": "resumen internacional semana noticias mundo",
            "month": "geopolitica noticias mes mundo reportaje",
        },
    },
    "deportes": {
        "rss": [
            ("RTVE Deportes", "https://api2.rtve.es/rss/temas_deportes.xml"),
            ("Marca", "https://e00-marca.uecdn.es/rss/portada.xml"),
            ("AS", "https://feeds.as.com/mrss-s/pages/as/site/as.com/portada"),
            ("ABC Deportes", "https://www.abc.es/rss/2.0/deportes/"),
            ("20Minutos Deportes", "https://www.20minutos.es/rss/deportes/"),
        ],
        "gnews_query": "deportes España fútbol liga",
        "yt_query": {
            "day": "noticias deportes hoy futbol españa",
            "week": "resumen deportivo semana liga futbol",
            "month": "mejores momentos deporte mes reportaje",
        },
    },
    "politica": {
        "rss": [
            ("elDiario Política", "https://www.eldiario.es/rss/politica/"),
        ],
        "gnews_query": "política España gobierno congreso elecciones",
        "yt_query": {
            "day": "actualidad politica españa hoy noticias",
            "week": "analisis politica españa semana",
            "month": "debate politica españa mes",
        },
    },
    "economia": {
        "rss": [
            ("RTVE Economía", "https://api2.rtve.es/rss/temas_economia.xml"),
            ("Cinco Días", "https://feeds.elpais.com/mrss-s/pages/ep/site/cincodias.elpais.com/portada"),
            ("Expansión", "https://e00-expansion.uecdn.es/rss/portada.xml"),
            ("El Mundo Economía", "https://e00-elmundo.uecdn.es/elmundo/rss/economia.xml"),
            ("ABC Economía", "https://www.abc.es/rss/2.0/economia/"),
            ("elDiario Economía", "https://www.eldiario.es/rss/economia/"),
        ],
        "gnews_query": "economía España finanzas empresas ibex",
        "yt_query": {
            "day": "noticias economia españa hoy mercados",
            "week": "resumen economia finanzas semana españa",
            "month": "analisis economia españa mes",
        },
    },
    "entretenimiento": {
        "rss": [
            ("RTVE Cultura", "https://api2.rtve.es/rss/temas_cultura.xml"),
            ("El País Cultura", "https://feeds.elpais.com/mrss-s/pages/ep/site/elpais.com/section/cultura/portada"),
            ("El Mundo Cultura", "https://e00-elmundo.uecdn.es/elmundo/rss/cultura.xml"),
            ("20Minutos Cultura", "https://www.20minutos.es/rss/artes/"),
            ("20Minutos Gente", "https://www.20minutos.es/rss/gente/"),
            ("elDiario Cultura", "https://www.eldiario.es/rss/cultura/"),
        ],
        "gnews_query": "cultura cine música series entretenimiento España",
        "yt_query": {
            "day": "noticias cine musica cultura hoy españa",
            "week": "estrenos cine musica cultura semana",
            "month": "tendencias cultura cine series mes",
        },
    },
}

_AUDIO_PODCAST_FEEDS = [
    ("RNE Radio 5 Informativos", "https://api2.rtve.es/rss/programas_radio5.xml"),
    ("RNE Las Mañanas", "https://api2.rtve.es/rss/programas_las-mananas-de-rne.xml"),
]

_NOISE_PARAGRAPH_RE = re.compile(
    r"(aceptar cookies|pol[ií]tica de cookies|configurar cookies|acepta y contin[uú]a|aceptar y continuar|"
    r"antes de ir a google|before you continue to google|inicia sesi[oó]n para continuar|"
    r"todos los derechos reservados|copyright\s*\d{4}|protegido por recaptcha|"
    r"gestionar preferencias|preferencias de privacidad|socio o suscriptor|ya eres suscriptor|"
    r"contin[uú]a leyendo con tu suscripci[oó]n|esta noticia es de acceso exclusivo|"
    r"suscr[ií]bete para seguir leyendo|para seguir leyendo|habilita javascript|enable javascript|"
    r"javascript is disabled|browser does not support)",
    re.IGNORECASE,
)


def _local_tag(tag):
    if not tag:
        return ""
    if "}" in tag:
        return tag.rsplit("}", 1)[-1].lower()
    return tag.lower()


def _decode_html_bytes(raw_bytes, content_type=""):
    sample = raw_bytes[:4096].decode("ascii", errors="ignore")
    charset = ""
    if content_type:
        m = re.search(r"charset=([a-zA-Z0-9_-]+)", content_type, re.IGNORECASE)
        if m:
            charset = m.group(1).strip()
    if not charset:
        m = re.search(r'<meta[^>]+charset=["\']?\s*([a-zA-Z0-9_-]+)', sample, re.IGNORECASE)
        if m:
            charset = m.group(1).strip()
    low_cs = charset.lower()
    if low_cs in ("latin-1", "latin1", "iso-8859-1", "iso8859-1"):
        charset = "cp1252"
    elif low_cs in ("iso-8859-15", "iso8859-15"):
        charset = "iso-8859-15"
    for enc in ([charset] if charset else []) + ["utf-8", "iso-8859-15", "cp1252"]:
        try:
            return raw_bytes[:1_800_000].decode(enc)
        except Exception:
            continue
    return raw_bytes[:1_800_000].decode("utf-8", errors="ignore")


def _strip_html(raw):
    if not raw:
        return ""
    txt = html.unescape(str(raw))
    txt = re.sub(r"(?is)<(script|style)[^>]*>.*?</\1>", " ", txt)
    txt = re.sub(r"<[^>]+>", " ", txt)
    txt = re.sub(r"\s+", " ", txt).strip()
    return txt


def _parse_pub_timestamp(raw_date):
    if not raw_date:
        return 0
    s = str(raw_date).strip()
    try:
        dt = email.utils.parsedate_to_datetime(s)
        if dt:
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=timezone.utc)
            return int(dt.timestamp())
    except Exception:
        pass
    m = re.match(
        r"^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?)?",
        s,
    )
    if m:
        try:
            y, mo, d = int(m.group(1)), int(m.group(2)), int(m.group(3))
            hh = int(m.group(4) or 0)
            mm = int(m.group(5) or 0)
            ss = int(m.group(6) or 0)
            base_ts = calendar.timegm((y, mo, d, hh, mm, ss, 0, 0, 0))
            tz_str = m.group(7) or ""
            if tz_str and tz_str != "Z":
                tz_clean = tz_str.replace(":", "")
                sign = -1 if tz_clean[0] == "-" else 1
                off_h = int(tz_clean[1:3])
                off_m = int(tz_clean[3:5]) if len(tz_clean) >= 5 else 0
                base_ts -= sign * (off_h * 3600 + off_m * 60)
            return int(base_ts)
        except Exception:
            pass
    return 0


def _parse_yt_published_ts(raw_label, now_ts, is_live=False):
    if is_live:
        return int(now_ts)
    s = str(raw_label or "").strip().lower()
    if not s:
        return 0
    if any(k in s for k in ("en directo", "ahora", "live", "just now", "justo ahora")):
        return int(now_ts)
    m = re.search(
        r"(\d+)\s*(seg(?:undo)?s?|min(?:uto)?s?|horas?|d[ií]as?|semanas?|mes(?:es)?|a[nñ]os?|"
        r"seconds?|minutes?|hours?|days?|weeks?|months?|years?)",
        s,
    )
    if not m:
        return 0
    val = int(m.group(1))
    unit = m.group(2)
    if unit.startswith(("seg", "sec")):
        delta = val
    elif unit.startswith("min"):
        delta = val * 60
    elif unit.startswith(("hora", "hour")):
        delta = val * 3600
    elif unit.startswith(("d", "day")):
        delta = val * 86400
    elif unit.startswith(("sem", "week")):
        delta = val * 7 * 86400
    elif unit.startswith(("mes", "month")):
        delta = val * 30 * 86400
    else:
        delta = val * 365 * 86400
    return max(1, int(now_ts) - delta)


def _relative_time_es(ts, fallback=""):
    if not ts or ts <= 0:
        return fallback or "Reciente"
    diff = max(0, int(time.time()) - int(ts))
    if diff < 120:
        return "Ahora"
    if diff < 3600:
        mins = max(1, diff // 60)
        return f"Hace {mins} min"
    if diff < 86400:
        hrs = max(1, diff // 3600)
        return f"Hace {hrs} h"
    days = diff // 86400
    if days == 1:
        return "Ayer"
    if days < 30:
        return f"Hace {days} días"
    months = max(1, days // 30)
    return f"Hace {months} mes" if months == 1 else f"Hace {months} meses"


def _make_item_id(prefix, title, url):
    seed = f"{prefix}:{url or title}".encode("utf-8", errors="ignore")
    return f"nw_{hashlib.sha1(seed).hexdigest()[:14]}"


def _normalize_title_key(title):
    t = re.sub(r"[^a-z0-9áéíóúñü]+", " ", str(title or "").lower()).strip()
    words = [w for w in t.split() if len(w) > 2]
    return " ".join(words[:7])


def _extract_image_from_rss_item(elem, raw_desc=""):
    for child in elem.iter():
        tag = _local_tag(child.tag)
        if tag in ("thumbnail", "content"):
            url = (child.attrib.get("url") or "").strip()
            medium = (child.attrib.get("medium") or "").lower()
            mime = (child.attrib.get("type") or "").lower()
            if url.startswith(("http://", "https://")) and (
                tag == "thumbnail" or medium == "image" or mime.startswith("image/")
            ):
                return url
        elif tag == "enclosure":
            url = (child.attrib.get("url") or "").strip()
            mime = (child.attrib.get("type") or "").lower()
            if url.startswith(("http://", "https://")) and mime.startswith("image/"):
                return url
    if raw_desc:
        m = re.search(r'<img[^>]+src=["\'](https?://[^"\']+)["\']', raw_desc, re.IGNORECASE)
        if m:
            return html.unescape(m.group(1))
    return ""


def _extract_audio_from_rss_item(elem):
    for child in elem.iter():
        tag = _local_tag(child.tag)
        if tag in ("enclosure", "content"):
            url = (child.attrib.get("url") or "").strip()
            mime = (child.attrib.get("type") or "").lower()
            if url.startswith(("http://", "https://")) and (
                mime.startswith("audio/") or url.lower().endswith((".mp3", ".m4a", ".aac", ".ogg"))
            ):
                return url
    return ""


def _split_long_text_into_paragraphs(text, max_paragraphs=45):
    raw = re.sub(r"\r\n?", "\n", html.unescape(str(text or ""))).strip()
    if not raw:
        return []
    blocks = [re.sub(r"\s+", " ", b).strip() for b in re.split(r"\n{2,}", raw) if b.strip()]
    if len(blocks) == 1 and len(blocks[0]) > 420:
        sentences = re.split(r"(?<=[.!?])\s+(?=[A-ZÁÉÍÓÚÑ\"«])", blocks[0])
        blocks = []
        buf = []
        buf_len = 0
        for sent in sentences:
            s = sent.strip()
            if not s:
                continue
            buf.append(s)
            buf_len += len(s)
            if buf_len >= 260 or len(buf) >= 3:
                blocks.append(" ".join(buf))
                buf = []
                buf_len = 0
        if buf:
            blocks.append(" ".join(buf))
    out = []
    seen = set()
    for b in blocks:
        if len(b) < 28 or _NOISE_PARAGRAPH_RE.search(b):
            continue
        norm = b[:80].lower()
        if norm in seen:
            continue
        seen.add(norm)
        out.append(b)
        if len(out) >= max_paragraphs:
            break
    return out


def _extract_paragraphs_from_html_fragment(raw_html, max_paragraphs=45):
    if not raw_html:
        return []
    paras = []
    seen = set()
    cleaned = re.sub(
        r"(?is)<(script|style|noscript|svg|header|nav|footer|aside|form|button|dialog)[^>]*>.*?</\1>",
        " ",
        raw_html,
    )
    for m in re.finditer(r"(?is)<(?:p|h2|h3|li)\b[^>]*>(.*?)</(?:p|h2|h3|li)>", cleaned):
        text = _strip_html(m.group(1))
        if len(text) < 28 or _NOISE_PARAGRAPH_RE.search(text):
            continue
        # Evitar textos sueltos sin puntuación típicos de menús (cortos y sin punto ni coma)
        if len(text) < 55 and not re.search(r"[.,:;!?¿¡]", text):
            continue
        norm = text[:80].lower()
        if norm in seen:
            continue
        seen.add(norm)
        paras.append(text)
        if len(paras) >= max_paragraphs:
            break
    if not paras:
        plain = _strip_html(cleaned)
        if len(plain) >= 120 and not _NOISE_PARAGRAPH_RE.search(plain):
            paras = _split_long_text_into_paragraphs(plain, max_paragraphs=max_paragraphs)
    return paras


def _rss_elem_html(child):
    parts = [child.text or ""]
    for sub in list(child):
        try:
            parts.append(ET.tostring(sub, encoding="unicode", method="html"))
        except Exception:
            parts.append(" ".join(sub.itertext()))
        if sub.tail:
            parts.append(sub.tail)
    return "".join(parts).strip()


def _parse_rss_feed(xml_bytes, default_source, category, max_items=24, force_audio=False):
    items = []
    if not xml_bytes:
        return items
    try:
        root = ET.fromstring(xml_bytes)
    except ET.ParseError:
        try:
            text = _decode_html_bytes(xml_bytes, "application/xml")
            text = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f]", "", text)
            root = ET.fromstring(text.encode("utf-8"))
        except Exception:
            return items

    entry_elems = [el for el in root.iter() if _local_tag(el.tag) in ("item", "entry")]

    for el in entry_elems[: max_items * 2]:
        title = ""
        link = ""
        raw_desc = ""
        raw_encoded = ""
        pub_raw = ""
        source_name = default_source

        for child in list(el):
            ctag = _local_tag(child.tag)
            ctext = (child.text or "").strip()
            if ctag == "title" and not title:
                title = _strip_html(ctext)
            elif ctag == "link":
                href = (child.attrib.get("href") or "").strip()
                if href:
                    link = href
                elif ctext and not link:
                    link = ctext
            elif ctag in ("encoded", "content"):
                inner = _rss_elem_html(child)
                if len(inner) > len(raw_encoded):
                    raw_encoded = inner
            elif ctag in ("description", "summary") and not raw_desc:
                inner = _rss_elem_html(child)
                if inner:
                    raw_desc = inner
            elif ctag in ("pubdate", "published", "updated", "date") and not pub_raw:
                pub_raw = ctext
            elif ctag == "source" and ctext:
                source_name = _strip_html(ctext)

        if not title:
            continue

        if "news.google.com" in default_source.lower() or default_source == "Google News":
            if " - " in title:
                parts = title.rsplit(" - ", 1)
                if len(parts[1]) <= 48:
                    title = parts[0].strip()
                    if parts[1].strip():
                        source_name = parts[1].strip()

        rich_html = raw_encoded or raw_desc
        rss_paragraphs = _extract_paragraphs_from_html_fragment(rich_html, max_paragraphs=30)
        summary = _strip_html(raw_desc or raw_encoded)
        if summary == title:
            summary = ""
        if len(summary) > 280:
            summary = summary[:277].rstrip() + "..."

        audio_url = _extract_audio_from_rss_item(el)
        if force_audio and not audio_url:
            continue
        image = _extract_image_from_rss_item(el, rich_html)
        pub_ts = _parse_pub_timestamp(pub_raw)
        media_type = "audio" if audio_url else "article"
        capabilities = ["audio", "read"] if media_type == "audio" else ["read", "audio"]

        if link and "news.google.com/" in link:
            decoded_fast = _decode_google_news_base64(link)
            if decoded_fast:
                link = decoded_fast
        elif link and "bing.com/news/apiclick" in link:
            qs = urllib.parse.parse_qs(urllib.parse.urlparse(link).query)
            raw_u = (qs.get("url") or [""])[0].strip()
            if raw_u.startswith(("http://", "https://")):
                link = raw_u

        items.append({
            "id": _make_item_id(media_type, title, link or audio_url),
            "title": title,
            "summary": summary,
            "rssParagraphs": rss_paragraphs,
            "source": source_name or default_source,
            "category": category,
            "publishedTs": pub_ts,
            "publishedLabel": _relative_time_es(pub_ts),
            "image": image,
            "url": link,
            "audioUrl": audio_url,
            "videoId": "",
            "mediaType": media_type,
            "capabilities": capabilities,
        })
        if len(items) >= max_items:
            break
    return items


def _resolve_tz_offset_min(tz_offset_min):
    if tz_offset_min is not None:
        try:
            val = int(tz_offset_min)
            return max(-840, min(840, val))
        except (TypeError, ValueError):
            pass
    local_off = datetime.now().astimezone().utcoffset() or timedelta(0)
    return max(-840, min(840, -int(local_off.total_seconds() // 60)))


def _local_dt_from_ts(ts, tz_offset_min):
    return datetime.fromtimestamp(int(ts), tz=timezone.utc) - timedelta(minutes=tz_offset_min)


def _local_midnight_ts(local_date, tz_offset_min):
    utc_dt = datetime(local_date.year, local_date.month, local_date.day, 0, 0, 0, tzinfo=timezone.utc) + timedelta(minutes=tz_offset_min)
    return int(utc_dt.timestamp())


def _compute_calendar_range(period, tz_offset_min, now_ts):
    local_now = _local_dt_from_ts(now_ts, tz_offset_min)
    today = local_now.date()

    if period == "day":
        start_date = today
        end_excl_date = today + timedelta(days=1)
        label = f"Hoy ({today.day} dic)" if today.month == 12 else today.strftime("%d/%m/%Y")
    elif period == "week":
        # Semana natural Domingo -> Sábado que contiene hoy (p.ej. 13 al 19)
        sunday_off = (today.weekday() + 1) % 7
        start_date = today - timedelta(days=sunday_off)
        end_excl_date = start_date + timedelta(days=7)
        end_incl_date = end_excl_date - timedelta(days=1)
        label = f"{start_date.day}–{end_incl_date.day}"
    elif period == "month":
        start_date = today.replace(day=1)
        end_excl_date = (start_date.replace(day=28) + timedelta(days=4)).replace(day=1)
        label = "Mes actual"
    else:
        start_date = today - timedelta(days=365)
        end_excl_date = today + timedelta(days=1)
        label = "Histórico"

    return {
        "today": today,
        "start_date": start_date,
        "end_excl_date": end_excl_date,
        "start_ts": _local_midnight_ts(start_date, tz_offset_min),
        "end_excl_ts": _local_midnight_ts(end_excl_date, tz_offset_min),
        "label": label,
    }


def _google_news_rss_url(query_text, period, *, after_date=None, before_date=None):
    if after_date is not None and before_date is not None:
        q = f"{query_text} after:{after_date.isoformat()} before:{before_date.isoformat()}".strip()
    elif after_date is not None:
        q = f"{query_text} after:{after_date.isoformat()}".strip()
    else:
        when_token = "when:1d" if period == "day" else ("when:7d" if period == "week" else ("when:30d" if period == "month" else "when:365d"))
        q = f"{query_text} {when_token}".strip()
    return f"https://news.google.com/rss/search?q={urllib.parse.quote(q)}&hl=es&gl=ES&ceid=ES:es"


def _bing_news_rss_url(query_text):
    return f"https://www.bing.com/news/search?q={urllib.parse.quote(query_text)}&format=rss&mkt=es-ES"


def fetch_news(
    *,
    category="all",
    period="day",
    media="all",
    query="",
    tz_offset_min=None,
    now_ts=None,
    http_fetch_fn,
    yt_search_fn,
    cache_get_fn,
    cache_set_fn,
):
    cat = str(category or "all").strip().lower()
    if cat not in VALID_CATEGORIES:
        cat = "all"
    per = str(period or "day").strip().lower()
    if per not in VALID_PERIODS:
        per = "day"
    med = str(media or "all").strip().lower()
    if med not in VALID_MEDIA_FILTERS:
        med = "all"
    clean_q = re.sub(r"\s+", " ", str(query or "").strip())[:100]
    tz_min = _resolve_tz_offset_min(tz_offset_min)
    cur_now = int(now_ts if now_ts is not None else time.time())
    cal = _compute_calendar_range(per, tz_min, cur_now)

    cache_key = f"news_v7:{cat}:{per}:{med}:{tz_min}:{cal['today'].isoformat()}:{clean_q.lower()}"
    cached = cache_get_fn(cache_key, 240)
    if cached is not None:
        return cached

    cfg = _CATEGORY_FEED_CONFIG[cat]
    topic_q = clean_q if clean_q else cfg["gnews_query"]
    today = cal["today"]
    start_date = cal["start_date"]

    rss_jobs = []
    if med in ("all", "article"):
        # 1) Consultas acotadas por calendario en Google News para la categoría/búsqueda elegida
        if per == "day":
            rss_jobs.append((
                "Google News",
                _google_news_rss_url(topic_q, per, after_date=today - timedelta(days=1), before_date=today + timedelta(days=1)),
                False,
            ))
            if cat == "all" and not clean_q:
                rss_jobs.append(("Google News", "https://news.google.com/rss?hl=es&gl=ES&ceid=ES:es", False))
        elif per == "week":
            rss_jobs.append((
                "Google News",
                _google_news_rss_url(topic_q, per, after_date=start_date - timedelta(days=1), before_date=today + timedelta(days=1)),
                False,
            ))
            # Cubrir también los primeros días de la semana (p.ej. 13, 14, 15) para agrupar por día con contenido real
            d_ptr = start_date
            while d_ptr < today:
                rss_jobs.append((
                    "Google News",
                    _google_news_rss_url(topic_q, per, after_date=d_ptr - timedelta(days=1), before_date=d_ptr + timedelta(days=1)),
                    False,
                ))
                d_ptr += timedelta(days=1)
        elif per == "month":
            rss_jobs.append((
                "Google News",
                _google_news_rss_url(topic_q, per, after_date=start_date - timedelta(days=1), before_date=today + timedelta(days=1)),
                False,
            ))
            # Cortar el mes en semanas (Dom-Sáb) hasta hoy para traer noticias relevantes de todo el mes
            cur_slice_start = start_date
            slices = 0
            while cur_slice_start <= today and slices < 6:
                sunday_off = (cur_slice_start.weekday() + 1) % 7
                week_sat = cur_slice_start + timedelta(days=(6 - sunday_off))
                slice_end = min(today, week_sat)
                rss_jobs.append((
                    "Google News",
                    _google_news_rss_url(topic_q, per, after_date=cur_slice_start - timedelta(days=1), before_date=slice_end + timedelta(days=1)),
                    False,
                ))
                cur_slice_start = week_sat + timedelta(days=1)
                slices += 1
        else:
            rss_jobs.append(("Google News", _google_news_rss_url(topic_q, per), False))

        # 2) Medios directos españoles de la categoría + Bing News
        rss_jobs.append(("Bing Noticias", _bing_news_rss_url(topic_q), False))
        if not clean_q:
            for src_name, src_url in cfg["rss"]:
                rss_jobs.append((src_name, src_url, False))

    if med == "audio" or (med == "all" and cat in ("all", "espana", "politica")):
        for src_name, src_url in _AUDIO_PODCAST_FEEDS:
            rss_jobs.append((src_name, src_url, True))

    def _run_rss(job):
        src_name, src_url, force_audio = job
        try:
            data, _, _ = http_fetch_fn(src_url, headers=_headers_for_url(src_url), timeout=8)
            return _parse_rss_feed(data, src_name, cat, max_items=24, force_audio=force_audio)
        except TypeError:
            try:
                data, _, _ = http_fetch_fn(src_url, timeout=8)
                return _parse_rss_feed(data, src_name, cat, max_items=24, force_audio=force_audio)
            except Exception:
                return []
        except Exception:
            return []

    def _run_yt():
        if med not in ("all", "video"):
            return []
        yt_q = clean_q if clean_q else cfg["yt_query"].get(per, cfg["yt_query"]["day"])
        if clean_q and "noticias" not in clean_q.lower():
            yt_q = f"noticias {clean_q}"
        try:
            try:
                res = yt_search_fn(yt_q, mode="all", period=per) or {}
            except TypeError:
                res = yt_search_fn(yt_q, mode="all") or {}
            out = []
            for v in (res.get("results") or [])[:12]:
                vid = (v.get("videoId") or "").strip()
                if not vid:
                    continue
                is_live = bool(v.get("isLive"))
                pub_raw = (v.get("published") or "").strip()
                pts = _parse_yt_published_ts(pub_raw, cur_now, is_live=is_live)
                if pts < cal["start_ts"] or pts >= cal["end_excl_ts"]:
                    continue
                pub_label = "EN DIRECTO" if is_live else (pub_raw or _relative_time_es(pts))
                dur = (v.get("duration") or "").strip()
                out.append({
                    "id": _make_item_id("video", v.get("title") or vid, vid),
                    "title": (v.get("title") or "Boletín en vídeo").strip(),
                    "summary": f"{v.get('channel') or 'Canal informativo'}{(' · ' + dur) if dur else ''}",
                    "rssParagraphs": [],
                    "source": (v.get("channel") or "YouTube Noticias").strip(),
                    "category": cat,
                    "publishedTs": pts,
                    "publishedLabel": pub_label,
                    "image": (v.get("thumbnail") or "").strip(),
                    "url": (v.get("url") or f"https://www.youtube.com/watch?v={vid}").strip(),
                    "audioUrl": "",
                    "videoId": vid,
                    "duration": dur,
                    "isLive": is_live,
                    "mediaType": "video",
                    "capabilities": ["video", "audio"],
                })
            return out
        except Exception:
            return []

    collected = []
    max_workers = min(10, max(2, len(rss_jobs) + 1))
    with ThreadPoolExecutor(max_workers=max_workers) as pool:
        rss_futures = [pool.submit(_run_rss, job) for job in rss_jobs]
        yt_future = pool.submit(_run_yt) if med in ("all", "video") else None
        for fut in rss_futures:
            try:
                collected.extend(fut.result(timeout=9) or [])
            except Exception:
                pass
        if yt_future is not None:
            try:
                collected.extend(yt_future.result(timeout=10) or [])
            except Exception:
                pass

    # Filtrado ESTRICTO por calendario natural:
    # Hoy = [00:00 hoy .. 23:59 hoy], Semana = [Dom .. Sáb], Mes = [día 1 .. fin de mes]
    range_start = cal["start_ts"]
    range_end_excl = cal["end_excl_ts"]
    max_future = cur_now + 7200
    pool_items = []
    for item in collected:
        pts = item.get("publishedTs") or 0
        if pts <= 0 or pts > max_future:
            continue
        if range_start <= pts < range_end_excl:
            pool_items.append(item)

    if clean_q:
        terms = [t.lower() for t in clean_q.split() if len(t) > 1]
        if terms:
            matched = [
                it for it in pool_items
                if any(t in (it["title"] + " " + it["summary"] + " " + it["source"]).lower() for t in terms)
            ]
            pool_items = matched

    # Preferir SIEMPRE medios con enlace directo real frente a wrappers news.google.com y enriquecer metadatos
    best_by_key = {}
    for it in pool_items:
        key = _normalize_title_key(it.get("title"))
        if not key:
            continue
        is_direct = bool(it.get("url")) and "news.google.com/" not in it["url"]
        existing = best_by_key.get(key)
        if existing is None:
            best_by_key[key] = it
            continue
        existing_direct = bool(existing.get("url")) and "news.google.com/" not in existing["url"]
        if is_direct and not existing_direct:
            if not it.get("image") and existing.get("image"):
                it["image"] = existing["image"]
            if not it.get("summary") and existing.get("summary"):
                it["summary"] = existing["summary"]
            best_by_key[key] = it
        else:
            if not existing.get("image") and it.get("image"):
                existing["image"] = it["image"]
            if not existing.get("rssParagraphs") and it.get("rssParagraphs"):
                existing["rssParagraphs"] = it["rssParagraphs"]

    def _score(it):
        pts = it.get("publishedTs") or 0
        bonus = 0
        if it.get("url") and "news.google.com/" not in it["url"]:
            bonus += 100000
        if it.get("image"):
            bonus += 1200
        if it.get("mediaType") == "video":
            bonus += 900
        if it.get("mediaType") == "audio":
            bonus += 1000
        return pts + bonus

    all_deduped = list(best_by_key.values())
    if per in ("week", "month"):
        # Equilibrar cupos por día (en Semana) o por semana (en Mes) para que los días/semanas anteriores no queden vacíos
        buckets = {}
        for it in all_deduped:
            ldt = _local_dt_from_ts(it["publishedTs"], tz_min).date()
            if per == "week":
                b_key = ldt.isoformat()
            else:
                sun_off = (ldt.weekday() + 1) % 7
                b_key = (ldt - timedelta(days=sun_off)).isoformat()
            buckets.setdefault(b_key, []).append(it)
        per_bucket_cap = 12 if per == "week" else 16
        selected = []
        for b_key in sorted(buckets.keys(), reverse=True):
            b_items = sorted(buckets[b_key], key=_score, reverse=True)[:per_bucket_cap]
            selected.extend(b_items)
        final_items = sorted(selected, key=_score, reverse=True)[:72]
    else:
        final_items = sorted(all_deduped, key=_score, reverse=True)[:60]

    result = {
        "ok": True,
        "category": cat,
        "period": per,
        "media": med,
        "query": clean_q,
        "rangeStartTs": range_start,
        "rangeEndTs": range_end_excl,
        "count": len(final_items),
        "items": final_items,
    }
    cache_set_fn(cache_key, result)
    return result


def _decode_google_news_base64(url):
    try:
        parsed = urllib.parse.urlparse(url)
        parts = [p for p in parsed.path.split("/") if p]
        token = ""
        for idx, p in enumerate(parts):
            if p == "articles" and idx + 1 < len(parts):
                token = parts[idx + 1]
                break
        if not token:
            return ""
        pad = "=" * ((4 - len(token) % 4) % 4)
        raw = base64.urlsafe_b64decode(token + pad)
        if raw.startswith(b"\x08\x13\x22"):
            raw = raw[3:]
        m = re.search(rb"https?://[A-Za-z0-9._~:/?#\[\]@!$&'()*+,;=%-]+", raw)
        if not m:
            return ""
        candidate = m.group(0).decode("utf-8", errors="ignore").strip()
        cand_host = (urllib.parse.urlparse(candidate).hostname or "").lower()
        if cand_host and not any(g in cand_host for g in ("google.", "gstatic.", "googleusercontent.")):
            return candidate
    except Exception:
        pass
    return ""


def _parse_batchexecute_url(batch_raw):
    for line in str(batch_raw or "").splitlines():
        line = line.strip()
        if "garturlres" not in line:
            continue
        try:
            outer = json.loads(line)
            if isinstance(outer, list) and outer and isinstance(outer[0], list) and len(outer[0]) >= 3:
                inner = json.loads(outer[0][2])
                if isinstance(inner, list) and len(inner) >= 2 and isinstance(inner[1], str) and inner[1].startswith(("http://", "https://")):
                    return inner[1].strip()
        except Exception:
            pass
    m = re.search(r'"garturlres"[^"]*"(https?://[^"]+)"', str(batch_raw or "").replace('\\"', '"'))
    if m:
        return m.group(1).replace("\\u003d", "=").replace("\\u0026", "&").replace("\\/", "/")
    return ""


def _unwrap_aggregator_link(cand_url):
    if not cand_url:
        return cand_url
    if "bing.com/news/apiclick" in cand_url:
        qs = urllib.parse.parse_qs(urllib.parse.urlparse(cand_url).query)
        raw_u = (qs.get("url") or [""])[0].strip()
        if raw_u.startswith(("http://", "https://")):
            return raw_u
    return cand_url


def _title_token_overlap(a, b):
    wa = set(re.findall(r"[a-z0-9áéíóúñü]{3,}", str(a or "").lower()))
    wb = set(re.findall(r"[a-z0-9áéíóúñü]{3,}", str(b or "").lower()))
    if not wa or not wb:
        return 0.0
    return len(wa & wb) / float(min(len(wa), len(wb)))


def _find_direct_url_by_title(title, source="", *, http_fetch_fn, is_safe_url_fn):
    clean_title = re.sub(r"\s+", " ", str(title or "").strip())
    if len(clean_title) < 12:
        return ""
    clean_src = re.sub(r"\s+", " ", str(source or "").strip())
    queries = []
    if clean_src and "google" not in clean_src.lower():
        queries.append(f"{clean_title} {clean_src}")
    queries.append(clean_title)

    for q in queries:
        try:
            rss_url = _bing_news_rss_url(q)
            try:
                data, _, _ = http_fetch_fn(rss_url, headers=_PLAIN_BROWSER_HEADERS, timeout=7)
            except TypeError:
                data, _, _ = http_fetch_fn(rss_url, timeout=7)
            parsed_items = _parse_rss_feed(data, "Bing Noticias", "all", max_items=8, force_audio=False)
            best_url = ""
            best_score = 0.0
            for it in parsed_items:
                cand = _unwrap_aggregator_link(it.get("url") or "")
                chost = (urllib.parse.urlparse(cand).hostname or "").lower()
                if not cand or not chost or "google." in chost or "bing." in chost:
                    continue
                if not is_safe_url_fn(cand):
                    continue
                ov = _title_token_overlap(clean_title, it.get("title") or "")
                if clean_src and clean_src.lower() in (it.get("source") or "").lower():
                    ov += 0.25
                if ov > best_score:
                    best_score = ov
                    best_url = cand
            if best_url and best_score >= 0.45:
                return best_url
        except Exception:
            continue
    return ""


def _resolve_google_news_url(url, *, http_fetch_fn, is_safe_url_fn, title="", source=""):
    host = (urllib.parse.urlparse(url).hostname or "").lower()
    if "news.google.com" not in host:
        return _unwrap_aggregator_link(url)

    fast = _decode_google_news_base64(url)
    if fast and is_safe_url_fn(fast):
        return fast

    # Intento con sesión CookieJar en news.google.com/articles/<id> + DotsSplashUi/data/batchexecute
    id_m = re.search(r"/articles/([^/?#]+)", urllib.parse.urlparse(url).path)
    art_id = id_m.group(1) if id_m else ""
    try:
        jar = http.cookiejar.CookieJar()
        opener = urllib.request.build_opener(
            urllib.request.HTTPCookieProcessor(jar),
            urllib.request.HTTPSHandler(context=_SSL_CTX),
        )
        article_page_url = f"https://news.google.com/articles/{art_id}?hl=es&gl=ES&ceid=ES:es" if art_id else url
        get_req = urllib.request.Request(
            article_page_url,
            headers={
                "User-Agent": _PLAIN_BROWSER_HEADERS["User-Agent"],
                "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
                "Accept-Language": "es-ES,es;q=0.9,en;q=0.7",
                "Cookie": _GOOGLE_CONSENT_HEADERS["Cookie"],
            },
        )
        try:
            with opener.open(get_req, timeout=8) as resp:
                final_url = resp.geturl()
                ct = resp.headers.get("Content-Type", "")
                raw_bytes = resp.read()
        except Exception:
            try:
                raw_bytes, ct, final_url = http_fetch_fn(url, headers=_GOOGLE_CONSENT_HEADERS, timeout=8)
            except TypeError:
                raw_bytes, ct, final_url = http_fetch_fn(url, timeout=8)

        if final_url and "news.google.com" not in final_url and "consent.google." not in final_url:
            if is_safe_url_fn(final_url):
                return final_url

        html_text = _decode_html_bytes(raw_bytes, ct)

        sg_m = re.search(r'data-n-a-sg=["\']([^"\']+)["\']', html_text)
        ts_m = re.search(r'data-n-a-ts=["\'](\d+)["\']', html_text)
        if sg_m and ts_m and art_id:
            sg = sg_m.group(1)
            ts = ts_m.group(1)
            inner_payload = json.dumps([
                "garturlreq",
                [
                    ["es", "ES", ["FINANCE_TOP_INDICES", "WEB_TEST_1_0_0"], None, None, 1, 1, "ES:es", None, 180, None, None, None, None, None, 0, None, None, [1608992183, 723341000]],
                    "es",
                    "ES",
                    1,
                    [2, 3, 4, 8],
                    1,
                    0,
                    "655000234",
                    0,
                    0,
                    None,
                    0,
                ],
                art_id,
                int(ts),
                sg,
            ], separators=(",", ":"))
            freq = json.dumps([[["Fbv4je", inner_payload, None, "generic"]]], separators=(",", ":"))
            body = urllib.parse.urlencode({"f.req": freq}).encode("utf-8")
            post_req = urllib.request.Request(
                f"https://news.google.com/_/DotsSplashUi/data/batchexecute?rpcids=Fbv4je&source-path=%2Farticles%2F{urllib.parse.quote(art_id)}&hl=es&gl=ES",
                data=body,
                headers={
                    "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
                    "User-Agent": _PLAIN_BROWSER_HEADERS["User-Agent"],
                    "Origin": "https://news.google.com",
                    "Referer": "https://news.google.com/",
                    "X-Same-Domain": "1",
                },
                method="POST",
            )
            with opener.open(post_req, timeout=8) as resp:
                batch_raw = resp.read().decode("utf-8", errors="ignore")
            resolved = _parse_batchexecute_url(batch_raw)
            if resolved and is_safe_url_fn(resolved) and "google." not in (urllib.parse.urlparse(resolved).hostname or "").lower():
                return resolved

        for pat in (
            r'data-n-au=["\'](https?://[^"\']+)["\']',
            r'<meta[^>]+http-equiv=["\']refresh["\'][^>]+url=([^"\'>\s]+)',
            r'<a[^>]+href=["\'](https?://[^"\']+)["\']',
        ):
            for lm in re.finditer(pat, html_text, re.IGNORECASE):
                cand = html.unescape(lm.group(1).strip())
                chost = (urllib.parse.urlparse(cand).hostname or "").lower()
                if chost and not any(g in chost for g in ("google.", "gstatic.", "youtube.", "w3.org")):
                    if is_safe_url_fn(cand):
                        return cand
    except Exception:
        pass

    # Respaldo por titular/medio directo (evita quedarse atrapado en el wrapper de Google Noticias)
    if title:
        direct_by_title = _find_direct_url_by_title(
            title,
            source,
            http_fetch_fn=http_fetch_fn,
            is_safe_url_fn=is_safe_url_fn,
        )
        if direct_by_title:
            return direct_by_title

    return url


def _extract_meta_content(html_text, attr_name, attr_val):
    pattern = (
        rf'<meta[^>]+{attr_name}=["\']{re.escape(attr_val)}["\'][^>]+content=["\']([^"\']+)["\']'
        rf'|<meta[^>]+content=["\']([^"\']+)["\'][^>]+{attr_name}=["\']{re.escape(attr_val)}["\']'
    )
    m = re.search(pattern, html_text, re.IGNORECASE)
    if not m:
        return ""
    return html.unescape((m.group(1) or m.group(2) or "").strip())


def _extract_amp_url(html_text, base_url):
    m = re.search(
        r'<link[^>]+rel=["\']amphtml["\'][^>]+href=["\']([^"\']+)["\']'
        r'|<link[^>]+href=["\']([^"\']+)["\'][^>]+rel=["\']amphtml["\']',
        html_text,
        re.IGNORECASE,
    )
    if not m:
        return ""
    href = html.unescape((m.group(1) or m.group(2) or "").strip())
    if not href:
        return ""
    return urllib.parse.urljoin(base_url, href)


def _extract_jsonld_article_body(html_text):
    collected = []

    def _walk(node):
        if isinstance(node, dict):
            ab = node.get("articleBody")
            if isinstance(ab, str) and len(ab.strip()) > 80:
                collected.append(ab.strip())
            for v in node.values():
                _walk(v)
        elif isinstance(node, list):
            for it in node:
                _walk(it)

    for jm in re.finditer(r'(?is)<script[^>]+type=["\']application/ld\+json["\'][^>]*>(.*?)</script>', html_text):
        raw_json = jm.group(1).strip()
        if not raw_json:
            continue
        try:
            data = json.loads(raw_json)
            _walk(data)
        except Exception:
            continue

    if not collected:
        return []
    # Si hay varios articleBody (p.ej. partes de un mismo reportaje), unir sin duplicados
    unique_blocks = []
    seen = set()
    for blk in collected:
        key = blk[:100].lower()
        if key not in seen:
            seen.add(key)
            unique_blocks.append(blk)
    return _split_long_text_into_paragraphs("\n\n".join(unique_blocks), max_paragraphs=55)


def _extract_balanced_json_object(text, start_pos):
    if start_pos < 0 or start_pos >= len(text) or text[start_pos] != "{":
        return None
    depth = 0
    in_str = False
    esc = False
    end_limit = min(len(text), start_pos + 600_000)
    for i in range(start_pos, end_limit):
        ch = text[i]
        if in_str:
            if esc:
                esc = False
            elif ch == "\\":
                esc = True
            elif ch == '"':
                in_str = False
            continue
        if ch == '"':
            in_str = True
        elif ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth == 0:
                try:
                    return json.loads(text[start_pos : i + 1])
                except Exception:
                    return None
    return None


def _extract_embedded_cms_paragraphs(html_text):
    """Extrae texto de estructuras SSR (El País/AS Fusion.globalContent, __NEXT_DATA__, Arc content_elements)."""
    collected = []

    def _collect_from_obj(node):
        if isinstance(node, dict):
            ce = node.get("content_elements")
            if isinstance(ce, list):
                for el in ce:
                    if isinstance(el, dict) and el.get("type") in ("text", "header", "quote", "interstitial_link"):
                        c = el.get("content")
                        if isinstance(c, str):
                            clean = _strip_html(c)
                            if len(clean) >= 28 and not _NOISE_PARAGRAPH_RE.search(clean):
                                collected.append(clean)
            ab = node.get("articleBody") or node.get("body")
            if isinstance(ab, str) and "<" not in ab and len(ab) > 200:
                collected.extend(_split_long_text_into_paragraphs(ab, max_paragraphs=40))
            for k, v in node.items():
                if k != "content_elements":
                    _collect_from_obj(v)
        elif isinstance(node, list):
            for it in node:
                _collect_from_obj(it)

    for marker in ("Fusion.globalContent=", "Fusion.globalContent =", "__INITIAL_STATE__="):
        idx = html_text.find(marker)
        if idx >= 0:
            brace = html_text.find("{", idx)
            if brace >= 0:
                obj = _extract_balanced_json_object(html_text, brace)
                if obj:
                    _collect_from_obj(obj)
                    if len(collected) >= 3:
                        return collected[:55]

    nm = re.search(r'(?is)<script[^>]+id=["\']__NEXT_DATA__["\'][^>]*>(.*?)</script>', html_text)
    if nm:
        try:
            _collect_from_obj(json.loads(nm.group(1)))
            if len(collected) >= 3:
                return collected[:55]
        except Exception:
            pass

    return []


def _is_consent_wall_page(html_text, title="", paragraphs=None, base_url="", description=""):
    low_title = (title or "").lower()
    low_desc = (description or "").lower()
    low_url = (base_url or "").lower()
    if "news.google.com/" in low_url or "consent.google." in low_url:
        return True
    if "amplia cobertura actualizada de noticias" in low_desc or "comprehensive up-to-date news coverage" in low_desc:
        return True
    if any(k in low_title for k in ("antes de ir a google", "before you continue to google", "consentimiento", "consent.", "google noticias", "google news")):
        return True
    if not paragraphs:
        snippet = _strip_html(html_text[:8000]).lower()
        if any(k in snippet for k in ("antes de ir a google", "before you continue to google", "acepta nuestras cookies para continuar", "habilita javascript")):
            return True
    return False


def extract_article_content(html_text, base_url):
    title = (
        _extract_meta_content(html_text, "property", "og:title")
        or _extract_meta_content(html_text, "name", "twitter:title")
    )
    if not title:
        tm = re.search(r"(?is)<title[^>]*>(.*?)</title>", html_text)
        if tm:
            title = _strip_html(tm.group(1))

    source = _extract_meta_content(html_text, "property", "og:site_name")
    description = (
        _extract_meta_content(html_text, "property", "og:description")
        or _extract_meta_content(html_text, "name", "description")
    )
    image = (
        _extract_meta_content(html_text, "property", "og:image")
        or _extract_meta_content(html_text, "name", "twitter:image")
    )
    if image and not image.startswith(("http://", "https://")):
        image = urllib.parse.urljoin(base_url, image)
    if image and not image.startswith(("http://", "https://")):
        image = ""

    # 1) HTML SSR estático (equivalente a ver la página con JavaScript deshabilitado)
    dom_candidates = []
    for pat in (
        r"(?is)<article\b[^>]*>(.*?)</article>",
        r"(?is)<main\b[^>]*>(.*?)</main>",
        r"(?is)<body\b[^>]*>(.*?)</body>",
    ):
        for m in re.finditer(pat, html_text):
            frag = m.group(1)
            if len(frag) > 200:
                paras = _extract_paragraphs_from_html_fragment(frag, max_paragraphs=55)
                if paras:
                    dom_candidates.append(paras)
            if pat == r"(?is)<body\b[^>]*>(.*?)</body>":
                break

    if not dom_candidates:
        whole_paras = _extract_paragraphs_from_html_fragment(html_text, max_paragraphs=55)
        if whole_paras:
            dom_candidates.append(whole_paras)

    # 2) JSON-LD articleBody & 3) CMS JSON embebido (Fusion / __NEXT_DATA__)
    jsonld_paragraphs = _extract_jsonld_article_body(html_text)
    cms_paragraphs = _extract_embedded_cms_paragraphs(html_text)

    def _chars(lst):
        return sum(len(x) for x in lst)

    all_candidates = dom_candidates + [jsonld_paragraphs, cms_paragraphs]
    paragraphs = max(all_candidates, key=_chars) if all_candidates else []

    is_wall = _is_consent_wall_page(
        html_text,
        title=title,
        paragraphs=paragraphs,
        base_url=base_url,
        description=description,
    )
    return {
        "title": "" if is_wall else title,
        "source": "" if is_wall else source,
        "description": "" if is_wall else description,
        "image": "" if is_wall else image,
        "paragraphs": paragraphs if not is_wall else [],
        "ampUrl": _extract_amp_url(html_text, base_url),
        "consentWall": is_wall,
    }


def _parse_curl_http_response(raw_bytes):
    """Separa cabeceras y cuerpo tras saltar túneles proxy ('Connection established') o respuestas 1xx."""
    rem = raw_bytes
    for _ in range(5):
        sep_idx = rem.find(b"\r\n\r\n")
        sep_len = 4
        nl_idx = rem.find(b"\n\n")
        if nl_idx != -1 and (sep_idx == -1 or nl_idx < sep_idx):
            sep_idx = nl_idx
            sep_len = 2
        if sep_idx == -1:
            raise RuntimeError("Respuesta HTTP inválida")
        hdr_block = rem[:sep_idx].decode("iso-8859-1", errors="ignore")
        body = rem[sep_idx + sep_len :]
        lines = hdr_block.splitlines()
        status_line = lines[0] if lines else ""
        status_m = re.search(r"\s(\d{3})(?:\s|$)", status_line)
        status_code = int(status_m.group(1)) if status_m else 0
        if (100 <= status_code < 200) or (status_code == 200 and ("connection established" in status_line.lower() or body.lstrip().startswith(b"HTTP/"))):
            rem = body
            continue
        hdrs = {}
        for ln in lines[1:]:
            k, sep, v = ln.partition(":")
            if sep:
                hdrs[k.strip().lower()] = v.strip()
        return status_code, hdrs, body
    raise RuntimeError("Respuesta HTTP inválida")


def _curl_fetch_safe_html(url, *, is_safe_url_fn, timeout=10, max_redirects=4):
    """Petición HTTP/2 estándar mediante curl validando cada salto de redirección con is_safe_url_fn."""
    current = url
    for _ in range(max_redirects + 1):
        if not is_safe_url_fn(current):
            raise ValueError("La redirección de la noticia apunta a una URL no permitida.")
        cmd = [
            "curl",
            "-sS",
            "--compressed",
            "--max-redirs",
            "0",
            "--max-time",
            str(timeout),
            "-i",
            "-H",
            f"User-Agent: {_PLAIN_BROWSER_HEADERS['User-Agent']}",
            "-H",
            f"Accept: {_PLAIN_BROWSER_HEADERS['Accept']}",
            "-H",
            f"Accept-Language: {_PLAIN_BROWSER_HEADERS['Accept-Language']}",
            "-H",
            f"Referer: {_PLAIN_BROWSER_HEADERS['Referer']}",
            "-H",
            "Sec-Fetch-Dest: document",
            "-H",
            "Sec-Fetch-Mode: navigate",
            "-H",
            "Sec-Fetch-Site: cross-site",
            current,
        ]
        res = subprocess.run(cmd, capture_output=True, timeout=timeout + 2)
        if res.returncode != 0 or not res.stdout:
            raise RuntimeError(res.stderr.decode("utf-8", errors="ignore").strip() or "curl failed")
        status_code, hdrs, body = _parse_curl_http_response(res.stdout)
        if status_code in (301, 302, 303, 307, 308) and hdrs.get("location"):
            current = urllib.parse.urljoin(current, hdrs["location"])
            continue
        if status_code >= 400:
            raise RuntimeError(f"HTTP Error {status_code}")
        ct = hdrs.get("content-type", "")
        if ct and "html" not in ct.lower() and "xml" not in ct.lower():
            raise ValueError("El enlace no corresponde a un artículo legible.")
        return _decode_html_bytes(body, ct), current
    raise RuntimeError("Demasiadas redirecciones")


def _fetch_article_html(url, *, headers, http_fetch_fn, is_safe_url_fn):
    try:
        raw_bytes, ct, final_url = http_fetch_fn(url, headers=headers, timeout=10)
    except TypeError:
        raw_bytes, ct, final_url = http_fetch_fn(url, timeout=10)
    if final_url and not is_safe_url_fn(final_url):
        raise ValueError("La redirección de la noticia apunta a una URL no permitida.")
    if ct and "html" not in ct.lower() and "xml" not in ct.lower():
        raise ValueError("El enlace no corresponde a un artículo legible.")
    eff = final_url or url
    return _decode_html_bytes(raw_bytes, ct), eff


def fetch_news_article(
    url,
    *,
    http_fetch_fn,
    is_safe_url_fn,
    cache_get_fn,
    cache_set_fn,
    enable_curl_fallback=True,
    title="",
    source="",
):
    target = str(url or "").strip()
    if not is_safe_url_fn(target):
        raise ValueError("URL de noticia no válida o no permitida.")

    cache_key = f"news_article_v5:{target}:{str(title or '')[:60].lower()}"
    cached = cache_get_fn(cache_key, 900)
    if cached is not None:
        return cached

    resolved_target = _resolve_google_news_url(
        target,
        http_fetch_fn=http_fetch_fn,
        is_safe_url_fn=is_safe_url_fn,
        title=title,
        source=source,
    )
    if not is_safe_url_fn(resolved_target):
        raise ValueError("URL de noticia no válida o no permitida.")

    html_text = ""
    effective_url = resolved_target
    extracted = {"title": "", "source": "", "description": "", "image": "", "paragraphs": [], "ampUrl": "", "consentWall": False}
    last_fetch_err = ""

    # Si tras todos los intentos la URL sigue siendo wrapper de Google News, no scrapear la portada de Google ("G")
    resolved_host = (urllib.parse.urlparse(resolved_target).hostname or "").lower()
    if "news.google.com" in resolved_host:
        result = {
            "ok": True,
            "blocked": True,
            "blockedReason": "Enlace directo del medio no disponible",
            "title": "",
            "source": "",
            "description": "",
            "image": "",
            "paragraphs": [],
            "sourceUrl": resolved_target,
        }
        cache_set_fn(cache_key, result)
        return result

    # 1) Intento principal HTTP estándar limpio (sin cookies ajenas que provocan 403 en WAF)
    try:
        html_text, effective_url = _fetch_article_html(
            resolved_target,
            headers=_headers_for_url(resolved_target),
            http_fetch_fn=http_fetch_fn,
            is_safe_url_fn=is_safe_url_fn,
        )
        extracted = extract_article_content(html_text, effective_url)
    except ValueError:
        raise
    except Exception as e:
        last_fetch_err = str(e)

    # 2) Si urllib falló (p. ej. 403 por TLS/HTTP1.1) o devolvió poco texto, probar cliente HTTP/2 curl
    if enable_curl_fallback and (len(extracted["paragraphs"]) < 3 or extracted["consentWall"] or not html_text):
        try:
            curl_html, curl_eff = _curl_fetch_safe_html(
                resolved_target,
                is_safe_url_fn=is_safe_url_fn,
            )
            curl_ext = extract_article_content(curl_html, curl_eff)
            if (not html_text and curl_html) or sum(len(p) for p in curl_ext["paragraphs"]) > sum(len(p) for p in extracted["paragraphs"]):
                extracted = curl_ext
                effective_url = curl_eff
                html_text = curl_html
                last_fetch_err = ""
        except ValueError:
            raise
        except Exception as ce:
            if not last_fetch_err:
                last_fetch_err = str(ce)

    # 3) Si sigue habiendo < 3 párrafos o muro y existe <link rel="amphtml">, extraer versión AMP
    amp_url = extracted.get("ampUrl") or ""
    if (len(extracted["paragraphs"]) < 3 or extracted["consentWall"]) and amp_url and is_safe_url_fn(amp_url):
        try:
            amp_html, amp_eff = _fetch_article_html(
                amp_url,
                headers=_PLAIN_BROWSER_HEADERS,
                http_fetch_fn=http_fetch_fn,
                is_safe_url_fn=is_safe_url_fn,
            )
            amp_extracted = extract_article_content(amp_html, amp_eff)
            if sum(len(p) for p in amp_extracted["paragraphs"]) > sum(len(p) for p in extracted["paragraphs"]):
                extracted["paragraphs"] = amp_extracted["paragraphs"]
                if amp_extracted["image"] and not extracted["image"]:
                    extracted["image"] = amp_extracted["image"]
                if amp_extracted["description"] and not extracted["description"]:
                    extracted["description"] = amp_extracted["description"]
                extracted["consentWall"] = amp_extracted["consentWall"]
        except Exception:
            if enable_curl_fallback:
                try:
                    amp_html, amp_eff = _curl_fetch_safe_html(amp_url, is_safe_url_fn=is_safe_url_fn)
                    amp_extracted = extract_article_content(amp_html, amp_eff)
                    if sum(len(p) for p in amp_extracted["paragraphs"]) > sum(len(p) for p in extracted["paragraphs"]):
                        extracted["paragraphs"] = amp_extracted["paragraphs"]
                except Exception:
                    pass

    blocked = (not extracted["paragraphs"] and bool(last_fetch_err)) or bool(extracted["consentWall"])
    result = {
        "ok": True,
        "blocked": blocked,
        "blockedReason": last_fetch_err if blocked else "",
        "title": "" if extracted["consentWall"] else extracted["title"],
        "source": extracted["source"],
        "description": extracted["description"],
        "image": extracted["image"],
        "paragraphs": extracted["paragraphs"],
        "sourceUrl": effective_url,
    }
    cache_set_fn(cache_key, result)
    return result


def fetch_news_tts_audio(text, lang="es", *, http_fetch_fn, cache_get_fn, cache_set_fn):
    clean = re.sub(r"\s+", " ", str(text or "").strip())[:240]
    if not clean:
        raise ValueError("Texto vacío para locución.")
    clean_lang = re.sub(r"[^a-zA-Z-]", "", str(lang or "es"))[:8] or "es"
    cache_key = f"news_tts:{clean_lang}:{hashlib.sha1(clean.encode('utf-8')).hexdigest()}"
    cached = cache_get_fn(cache_key, 1800)
    if cached is not None:
        return cached

    q = urllib.parse.quote(clean)
    endpoints = [
        f"https://translate.googleapis.com/translate_tts?ie=UTF-8&tl={clean_lang}&client=gtx&q={q}",
        f"https://translate.google.com/translate_tts?ie=UTF-8&tl={clean_lang}&client=tw-ob&q={q}",
    ]
    last_err = None
    for ep in endpoints:
        try:
            raw, ct, _ = http_fetch_fn(
                ep,
                headers={
                    "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
                    "Referer": "https://translate.google.com/",
                    "Accept": "audio/mpeg,audio/*;q=0.9,*/*;q=0.8",
                },
                timeout=8,
            )
            if raw and len(raw) > 256 and ("audio" in ct.lower() or "mpeg" in ct.lower() or "octet" in ct.lower() or not ct):
                cache_set_fn(cache_key, raw)
                return raw
        except Exception as e:
            last_err = e
            continue
    raise RuntimeError(f"Voz web no disponible temporalmente: {last_err}")
