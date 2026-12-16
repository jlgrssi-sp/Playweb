import email.utils
import hashlib
import html
import re
import time
import urllib.parse
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor

VALID_CATEGORIES = (
    "all",
    "espana",
    "internacional",
    "deportes",
    "politica",
    "economia",
    "entretenimiento",
)

VALID_PERIODS = ("day", "week", "month")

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
}

_CATEGORY_FEED_CONFIG = {
    "all": {
        "rss": [
            ("RTVE Noticias", "https://api2.rtve.es/rss/temas_noticias.xml"),
            ("El País", "https://feeds.elpais.com/mrss-s/pages/ep/site/elpais.com/portada"),
            ("20Minutos", "https://www.20minutos.es/rss/"),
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
            ("20Minutos Nacional", "https://www.20minutos.es/rss/nacional/"),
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
            ("El País Internacional", "https://feeds.elpais.com/mrss-s/pages/ep/site/elpais.com/section/internacional/portada"),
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
            ("Marca", "https://e00-marca.uecdn.es/rss/portada.xml"),
            ("AS", "https://feeds.as.com/mrss-s/pages/as/site/as.com/portada"),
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
            ("RTVE España", "https://api2.rtve.es/rss/temas_espana.xml"),
        ],
        "gnews_query": "política España gobierno congreso",
        "yt_query": {
            "day": "actualidad politica españa hoy noticias",
            "week": "analisis politica españa semana",
            "month": "debate politica españa mes",
        },
    },
    "economia": {
        "rss": [
            ("Cinco Días", "https://feeds.elpais.com/mrss-s/pages/ep/site/cincodias.elpais.com/portada"),
            ("Expansión", "https://e00-expansion.uecdn.es/rss/portada.xml"),
            ("El País Economía", "https://feeds.elpais.com/mrss-s/pages/ep/site/elpais.com/section/economia/portada"),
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
            ("El País Cultura", "https://feeds.elpais.com/mrss-s/pages/ep/site/elpais.com/section/cultura/portada"),
            ("20Minutos Cultura", "https://www.20minutos.es/rss/artes/"),
            ("20Minutos Gente", "https://www.20minutos.es/rss/gente/"),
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


def _local_tag(tag):
    if not tag:
        return ""
    if "}" in tag:
        return tag.rsplit("}", 1)[-1].lower()
    return tag.lower()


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
            return int(dt.timestamp())
    except Exception:
        pass
    # ISO-8601 simple fallback
    m = re.match(r"^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?", s)
    if m:
        try:
            y, mo, d = int(m.group(1)), int(m.group(2)), int(m.group(3))
            hh = int(m.group(4) or 0)
            mm = int(m.group(5) or 0)
            ss = int(m.group(6) or 0)
            return int(time.mktime((y, mo, d, hh, mm, ss, 0, 0, -1)))
        except Exception:
            pass
    return 0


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


def _parse_rss_feed(xml_bytes, default_source, category, max_items=18, force_audio=False):
    items = []
    if not xml_bytes:
        return items
    try:
        root = ET.fromstring(xml_bytes)
    except ET.ParseError:
        try:
            text = xml_bytes.decode("utf-8", errors="ignore")
            text = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f]", "", text)
            root = ET.fromstring(text.encode("utf-8"))
        except Exception:
            return items

    entry_elems = []
    for el in root.iter():
        lt = _local_tag(el.tag)
        if lt in ("item", "entry"):
            entry_elems.append(el)

    for el in entry_elems[: max_items * 2]:
        title = ""
        link = ""
        raw_desc = ""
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
            elif ctag in ("description", "summary", "encoded", "content") and not raw_desc:
                if ctext:
                    raw_desc = ctext
            elif ctag in ("pubdate", "published", "updated", "date") and not pub_raw:
                pub_raw = ctext
            elif ctag == "source" and ctext:
                source_name = _strip_html(ctext)

        if not title:
            continue

        # Google News suele anexar " - Nombre del medio" al final del título
        if "news.google.com" in default_source.lower() or default_source == "Google News":
            if " - " in title:
                parts = title.rsplit(" - ", 1)
                if len(parts[1]) <= 48:
                    title = parts[0].strip()
                    if parts[1].strip():
                        source_name = parts[1].strip()

        summary = _strip_html(raw_desc)
        if summary == title:
            summary = ""
        if len(summary) > 280:
            summary = summary[:277].rstrip() + "..."

        audio_url = _extract_audio_from_rss_item(el)
        if force_audio and not audio_url:
            continue
        image = _extract_image_from_rss_item(el, raw_desc)
        pub_ts = _parse_pub_timestamp(pub_raw)
        media_type = "audio" if audio_url else "article"
        capabilities = ["audio", "read"] if media_type == "audio" else ["read", "audio"]

        items.append({
            "id": _make_item_id(media_type, title, link or audio_url),
            "title": title,
            "summary": summary,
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


def _period_max_age_seconds(period):
    if period == "day":
        return 36 * 3600
    if period == "week":
        return 8 * 86400
    return 33 * 86400


def _google_news_rss_url(query_text, period):
    when_token = "when:1d" if period == "day" else ("when:7d" if period == "week" else "when:30d")
    q = f"{query_text} {when_token}".strip()
    return f"https://news.google.com/rss/search?q={urllib.parse.quote(q)}&hl=es&gl=ES&ceid=ES:es"


def fetch_news(
    *,
    category="all",
    period="day",
    media="all",
    query="",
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

    cache_key = f"news:{cat}:{per}:{med}:{clean_q.lower()}"
    cached = cache_get_fn(cache_key, 300)
    if cached is not None:
        return cached

    cfg = _CATEGORY_FEED_CONFIG[cat]
    max_age = _period_max_age_seconds(per)
    now_ts = int(time.time())

    rss_jobs = []
    if med in ("all", "article"):
        if clean_q:
            rss_jobs.append(("Google News", _google_news_rss_url(clean_q, per), False))
        else:
            rss_jobs.append(("Google News", _google_news_rss_url(cfg["gnews_query"], per), False))
            for src_name, src_url in cfg["rss"]:
                rss_jobs.append((src_name, src_url, False))

    if med in ("all", "audio"):
        for src_name, src_url in _AUDIO_PODCAST_FEEDS:
            rss_jobs.append((src_name, src_url, True))

    def _run_rss(job):
        src_name, src_url, force_audio = job
        try:
            data, _, _ = http_fetch_fn(src_url, timeout=8)
            return _parse_rss_feed(data, src_name, cat, max_items=16, force_audio=force_audio)
        except Exception:
            return []

    def _run_yt():
        if med not in ("all", "video"):
            return []
        yt_q = clean_q if clean_q else cfg["yt_query"].get(per, cfg["yt_query"]["day"])
        if clean_q and "noticias" not in clean_q.lower():
            yt_q = f"noticias {clean_q}"
        try:
            res = yt_search_fn(yt_q, mode="all") or {}
            out = []
            for idx, v in enumerate((res.get("results") or [])[:10]):
                vid = (v.get("videoId") or "").strip()
                if not vid:
                    continue
                pub_label = (v.get("published") or "").strip() or PERIOD_LABELS[per]
                dur = (v.get("duration") or "").strip()
                out.append({
                    "id": _make_item_id("video", v.get("title") or vid, vid),
                    "title": (v.get("title") or "Boletín en vídeo").strip(),
                    "summary": f"{v.get('channel') or 'Canal informativo'}{(' · ' + dur) if dur else ''}",
                    "source": (v.get("channel") or "YouTube Noticias").strip(),
                    "category": cat,
                    "publishedTs": max(1, now_ts - idx * 1800),
                    "publishedLabel": pub_label,
                    "image": (v.get("thumbnail") or "").strip(),
                    "url": (v.get("url") or f"https://www.youtube.com/watch?v={vid}").strip(),
                    "audioUrl": "",
                    "videoId": vid,
                    "duration": dur,
                    "isLive": bool(v.get("isLive")),
                    "mediaType": "video",
                    "capabilities": ["video", "audio"],
                })
            return out
        except Exception:
            return []

    collected = []
    max_workers = min(8, max(2, len(rss_jobs) + 1))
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

    # Filtrado suave por ventana temporal (si hay timestamps válidos)
    within_period = []
    older_fallback = []
    for item in collected:
        pts = item.get("publishedTs") or 0
        if pts == 0 or (now_ts - pts) <= max_age or item.get("mediaType") == "video":
            within_period.append(item)
        else:
            older_fallback.append(item)

    pool_items = within_period if len(within_period) >= 6 else (within_period + older_fallback)

    # Filtro de búsqueda local adicional si venía query y algunas fuentes directas no la traían
    if clean_q:
        terms = [t.lower() for t in clean_q.split() if len(t) > 1]
        if terms:
            matched = [
                it for it in pool_items
                if any(t in (it["title"] + " " + it["summary"] + " " + it["source"]).lower() for t in terms)
            ]
            if matched:
                pool_items = matched

    # Deduplicación + puntuación por frescura y diversidad de medio
    def _score(it):
        pts = it.get("publishedTs") or 0
        recency = pts
        bonus = 0
        if it.get("image"):
            bonus += 1800
        if it.get("mediaType") == "video":
            bonus += 1200
        if it.get("mediaType") == "audio":
            bonus += 1500
        return recency + bonus

    pool_items.sort(key=_score, reverse=True)
    seen_keys = set()
    final_items = []
    for it in pool_items:
        key = _normalize_title_key(it.get("title"))
        if not key or key in seen_keys:
            continue
        seen_keys.add(key)
        final_items.append(it)
        if len(final_items) >= 42:
            break

    result = {
        "ok": True,
        "category": cat,
        "period": per,
        "media": med,
        "query": clean_q,
        "count": len(final_items),
        "items": final_items,
    }
    cache_set_fn(cache_key, result)
    return result


def _extract_meta_content(html_text, attr_name, attr_val):
    pattern = (
        rf'<meta[^>]+{attr_name}=["\']{re.escape(attr_val)}["\'][^>]+content=["\']([^"\']+)["\']'
        rf'|<meta[^>]+content=["\']([^"\']+)["\'][^>]+{attr_name}=["\']{re.escape(attr_val)}["\']'
    )
    m = re.search(pattern, html_text, re.IGNORECASE)
    if not m:
        return ""
    return html.unescape((m.group(1) or m.group(2) or "").strip())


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

    # Aislar <article> o <main> si existe para reducir ruido de menús
    body_html = html_text
    art_m = re.search(r"(?is)<article\b[^>]*>(.*?)</article>", html_text)
    if art_m and len(art_m.group(1)) > 250:
        body_html = art_m.group(1)
    else:
        main_m = re.search(r"(?is)<main\b[^>]*>(.*?)</main>", html_text)
        if main_m and len(main_m.group(1)) > 250:
            body_html = main_m.group(1)

    cleaned = re.sub(
        r"(?is)<(script|style|noscript|svg|header|nav|footer|aside|form|button)[^>]*>.*?</\1>",
        " ",
        body_html,
    )

    paragraphs = []
    seen_p = set()
    noise_re = re.compile(
        r"(aceptar cookies|pol[ií]tica de cookies|suscr[ií]bete|inicia sesi[oó]n|todos los derechos reservados|publicidad|copyright\s*\d{4})",
        re.IGNORECASE,
    )
    for pm in re.finditer(r"(?is)<p\b[^>]*>(.*?)</p>", cleaned):
        text = _strip_html(pm.group(1))
        if len(text) < 42:
            continue
        if noise_re.search(text):
            continue
        norm = text[:80].lower()
        if norm in seen_p:
            continue
        seen_p.add(norm)
        paragraphs.append(text)
        if len(paragraphs) >= 40:
            break

    return {
        "title": title,
        "source": source,
        "description": description,
        "image": image,
        "paragraphs": paragraphs,
    }


def fetch_news_article(
    url,
    *,
    http_fetch_fn,
    is_safe_url_fn,
    cache_get_fn,
    cache_set_fn,
):
    target = str(url or "").strip()
    if not is_safe_url_fn(target):
        raise ValueError("URL de noticia no válida o no permitida.")

    cache_key = f"news_article:{target}"
    cached = cache_get_fn(cache_key, 900)
    if cached is not None:
        return cached

    raw_bytes, content_type, final_url = http_fetch_fn(target, timeout=10)
    if final_url and not is_safe_url_fn(final_url):
        raise ValueError("La redirección de la noticia apunta a una URL no permitida.")

    if content_type and "html" not in content_type.lower() and "xml" not in content_type.lower():
        raise ValueError("El enlace no corresponde a un artículo legible.")

    html_text = raw_bytes[:1_500_000].decode("utf-8", errors="ignore")
    extracted = extract_article_content(html_text, final_url or target)

    result = {
        "ok": True,
        "title": extracted["title"],
        "source": extracted["source"],
        "description": extracted["description"],
        "image": extracted["image"],
        "paragraphs": extracted["paragraphs"],
        "sourceUrl": final_url or target,
    }
    cache_set_fn(cache_key, result)
    return result
