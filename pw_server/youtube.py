import re
import time
import urllib.parse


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


def extract_yt_results_from_data(yt_data):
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


def extract_yt_playlist_id(raw_url):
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


def find_playlist_videos(node, out):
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
            find_playlist_videos(v, out)
    elif isinstance(node, list):
        for item in node:
            find_playlist_videos(item, out)


def extract_playlist_title(yt_data):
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


def parse_lockup_item(vm, fallback_idx):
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


def parse_music_item(mr, fallback_idx):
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


def parse_yt_playlist_data(yt_data):
    renderers = []
    find_playlist_videos(yt_data, renderers)
    items = []
    seen = set()
    now_ts = int(time.time())
    for kind, vr in renderers:
        parsed = None
        if kind == "lockup":
            parsed = parse_lockup_item(vr, len(items) + 1)
        elif kind == "music":
            parsed = parse_music_item(vr, len(items) + 1)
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
    pl_title = extract_playlist_title(yt_data)
    return pl_title, items
