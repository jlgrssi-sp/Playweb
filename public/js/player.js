import { updateMediaSession, clearMediaSession } from "./mobile.js?v=3";

// Motor universal de reproducción:
// - Radio en directo (MP3/AAC/HLS)
// - Canciones y Playlists Solo Audio (YouTube IFrame API oculto, sin ventana de vídeo)
// - TV / IPTV / VOD (HLS/MPEG-TS/MP4)
// - Vídeos de YouTube (visor de vídeo)

let hlsVideoInstance = null;
let hlsAudioInstance = null;
let mpegtsInstance = null;
let hlsLibPromise = null;
let mpegtsLibPromise = null;

function loadExternalScript(src) {
  return new Promise((resolve) => {
    const s = document.createElement("script");
    s.src = src;
    s.async = true;
    s.onload = () => resolve(true);
    s.onerror = () => resolve(false);
    document.head.appendChild(s);
  });
}

async function ensureHlsLib() {
  if (window.Hls) return window.Hls;
  if (!hlsLibPromise) {
    hlsLibPromise = loadExternalScript("https://cdn.jsdelivr.net/npm/hls.js@1.5.15/dist/hls.min.js");
  }
  await hlsLibPromise;
  return window.Hls || null;
}

async function ensureMpegtsLib() {
  if (window.mpegts) return window.mpegts;
  if (!mpegtsLibPromise) {
    mpegtsLibPromise = loadExternalScript("https://cdn.jsdelivr.net/npm/mpegts.js@1.7.3/dist/mpegts.min.js");
  }
  await mpegtsLibPromise;
  return window.mpegts || null;
}

// YouTube Solo Audio (reproductor oculto controlado por API)
let ytApiPromise = null;
let ytAudioPlayer = null;
let ytAudioReady = false;
let ytProgressTimer = null;
let ytAudioQueue = [];
let ytAudioIndex = -1;
let activePlaylistId = null;
let plannedNextShuffleIndex = -1;
let ytShuffle = false;
let ytRepeat = false;
let isSeeking = false;

let preloadAudioEl = null;
let preloadedVideoId = null;
let preloadScheduleTimer = null;
const prewarmedAt = new Map();

function isSmartTvBrowser() {
  const ua = navigator.userAgent || "";
  return /Tizen|SMART-TV|SmartTV|SamsungBrowser.*TV|Web0S|webOS|NetCast|HbbTV|VIDAA|Hisense|BRAVIA|AppleTV|FireTV|CrKey/i.test(ua);
}

function isAppleTouchHls() {
  const isAppleTouch = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const supportsNativeHls = !!(els.html5Audio && els.html5Audio.canPlayType("application/vnd.apple.mpegurl"));
  return isAppleTouch && supportsNativeHls;
}

function getDirectAudioUrl(videoId) {
  return isAppleTouchHls()
    ? `/api/yt-hls.m3u8?v=${encodeURIComponent(videoId)}`
    : `/api/yt-audio?v=${encodeURIComponent(videoId)}`;
}

export function prewarmTracks(tracks) {
  if (!Array.isArray(tracks) || !tracks.length) return;
  const now = Date.now();
  const ids = [];
  for (const t of tracks) {
    const vid = (typeof t === "string" ? t : t?.videoId || "").trim();
    if (!vid) continue;
    const prev = prewarmedAt.get(vid) || 0;
    if (now - prev < 10 * 60 * 1000) continue;
    prewarmedAt.set(vid, now);
    ids.push(vid);
    if (ids.length >= 4) break;
  }
  if (!ids.length) return;
  fetch("/api/yt-prewarm", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ videoIds: ids, hls: isAppleTouchHls() }),
  }).catch(() => {});
}

function resetPreloadDeck() {
  if (preloadScheduleTimer) {
    clearTimeout(preloadScheduleTimer);
    preloadScheduleTimer = null;
  }
  preloadedVideoId = null;
  if (preloadAudioEl) {
    try {
      preloadAudioEl.pause();
      preloadAudioEl.removeAttribute("src");
      preloadAudioEl.load();
    } catch (_) {}
  }
}

function getPlannedNextIndex() {
  const len = ytAudioQueue.length;
  if (!len) return -1;
  if (ytShuffle && len > 1) {
    if (plannedNextShuffleIndex >= 0 && plannedNextShuffleIndex < len && plannedNextShuffleIndex !== ytAudioIndex) {
      return plannedNextShuffleIndex;
    }
    let nextIdx = ytAudioIndex;
    while (nextIdx === ytAudioIndex) {
      nextIdx = Math.floor(Math.random() * len);
    }
    plannedNextShuffleIndex = nextIdx;
    return nextIdx;
  }
  if (ytAudioIndex + 1 < len) return ytAudioIndex + 1;
  if (ytRepeat) return 0;
  return -1;
}

function getUpcomingTracks(count = 3) {
  const len = ytAudioQueue.length;
  if (!len) return [];
  const list = [];
  const nextIdx = getPlannedNextIndex();
  if (nextIdx >= 0 && ytAudioQueue[nextIdx]) {
    list.push(ytAudioQueue[nextIdx]);
  }
  if (!ytShuffle) {
    for (let offset = 2; offset <= count; offset++) {
      let idx = ytAudioIndex + offset;
      if (idx >= len) {
        if (!ytRepeat) break;
        idx = idx % len;
      }
      if (idx !== ytAudioIndex && ytAudioQueue[idx] && !list.includes(ytAudioQueue[idx])) {
        list.push(ytAudioQueue[idx]);
      }
    }
  }
  return list;
}

function preloadNextTrackNow() {
  if (currentAudioMode !== "music" || !ytAudioQueue.length) return;
  const upcoming = getUpcomingTracks(3);
  if (!upcoming.length) return;

  // 1) Pre-resolver en el servidor los próximos 3 temas en paralelo
  prewarmTracks(upcoming);

  // 2) Pre-cargar en el navegador el siguiente tema inmediato para transición sin cortes
  const nextTrack = upcoming[0];
  if (!nextTrack || !nextTrack.videoId) return;
  const nextUrl = getDirectAudioUrl(nextTrack.videoId);

  if (isAppleTouchHls()) {
    // En iOS mantenemos el mismo <audio> activo para no perder reproducción con pantalla bloqueada,
    // pero pre-calentamos el manifiesto HLS en caché HTTP + servidor.
    if (preloadedVideoId !== nextTrack.videoId) {
      preloadedVideoId = nextTrack.videoId;
      fetch(nextUrl).catch(() => {});
    }
    return;
  }

  if (preloadAudioEl && preloadedVideoId !== nextTrack.videoId) {
    preloadedVideoId = nextTrack.videoId;
    try {
      preloadAudioEl.pause();
      preloadAudioEl.preload = "auto";
      preloadAudioEl.volume = parseFloat(els.audioVolume.value);
      preloadAudioEl.src = nextUrl;
      preloadAudioEl.load();
    } catch (_) {}
  }
}

function schedulePreloadNextTrack(delayMs = 1200) {
  if (preloadScheduleTimer) clearTimeout(preloadScheduleTimer);
  preloadScheduleTimer = setTimeout(() => {
    preloadScheduleTimer = null;
    preloadNextTrackNow();
  }, delayMs);
}

let currentAudioMode = null; // "radio" | "music" | null
let audioPlaybackStatus = "idle"; // "idle" | "loading" | "playing" | "paused"
let musicEngine = "html5"; // "html5" (audio directo /api/yt-audio) | "youtube" (IFrame fallback)
let consecutiveMusicErrors = 0;
let currentAudioItem = null;
let currentVideoItem = null;
let currentVideoOptions = [];
let currentVideoOptionIdx = 0;
let useProxyForVideo = true;
let audioAttemptFallback = false;

function setAudioPlaybackStatus(status, customSubtitle = null) {
  audioPlaybackStatus = status;
  if (els.audioPlayPauseBtn) {
    els.audioPlayPauseBtn.classList.toggle("is-loading", status === "loading");
    if (status === "loading") {
      els.audioPlayPauseBtn.textContent = "⏳";
      els.audioPlayPauseBtn.title = "Cargando... (pulsa para pausar)";
    } else if (status === "playing") {
      els.audioPlayPauseBtn.textContent = "⏸";
      els.audioPlayPauseBtn.title = "Pausar";
    } else {
      els.audioPlayPauseBtn.textContent = "▶";
      els.audioPlayPauseBtn.title = "Reanudar";
    }
  }
  if (els.audioEq) {
    els.audioEq.classList.toggle("paused", status !== "playing");
  }
  if (els.audioSubtitle && currentAudioItem) {
    if (customSubtitle !== null) {
      els.audioSubtitle.textContent = customSubtitle;
    } else if (status === "loading") {
      els.audioSubtitle.textContent = currentAudioMode === "radio" ? "Conectando emisora..." : "Cargando audio...";
    } else if (status === "paused") {
      els.audioSubtitle.textContent = `En pausa · ${currentAudioItem.subtitle}`;
    } else if (status === "playing") {
      els.audioSubtitle.textContent = currentAudioItem.subtitle;
    }
  }
  if ("mediaSession" in navigator && currentAudioItem) {
    try {
      navigator.mediaSession.playbackState = status === "playing" ? "playing" : "paused";
    } catch (_) {}
  }
  callbacks.onPlaybackChange(currentAudioItem);
  if (tvSsActive && status === "playing") {
    syncTvScreensaverMedia();
  }
}

let callbacks = {
  isFavorite: () => false,
  toggleFavorite: () => false,
  addRecent: () => {},
  toast: () => {},
  onPlaybackChange: () => {},
  onAddToPlaylist: () => {},
  getPlaybackProgress: () => null,
  savePlaybackProgress: () => {},
};

const els = {
  // Video overlay
  videoOverlay: document.getElementById("videoOverlay"),
  videoTitle: document.getElementById("videoTitle"),
  videoSubtitle: document.getElementById("videoSubtitle"),
  videoLiveBadge: document.getElementById("videoLiveBadge"),
  videoSourceSelect: document.getElementById("videoSourceSelect"),
  videoQualitySelect: document.getElementById("videoQualitySelect"),
  videoAudioTrackSelect: document.getElementById("videoAudioTrackSelect"),
  videoSubtitleSelect: document.getElementById("videoSubtitleSelect"),
  videoSpeedBtn: document.getElementById("videoSpeedBtn"),
  videoPipBtn: document.getElementById("videoPipBtn"),
  videoCastBtn: document.getElementById("videoCastBtn"),
  videoAddPlaylistBtn: document.getElementById("videoAddPlaylistBtn"),
  videoFavBtn: document.getElementById("videoFavBtn"),
  videoMinimizeBtn: document.getElementById("videoMinimizeBtn"),
  videoCloseBtn: document.getElementById("videoCloseBtn"),
  videoVodQuickBar: document.getElementById("videoVodQuickBar"),
  videoSkipBackBtn: document.getElementById("videoSkipBackBtn"),
  videoSkipFwdBtn: document.getElementById("videoSkipFwdBtn"),
  videoNextEpBtn: document.getElementById("videoNextEpBtn"),
  html5Video: document.getElementById("html5Video"),
  youtubeContainer: document.getElementById("youtubeContainer"),
  videoStatusOverlay: document.getElementById("videoStatusOverlay"),
  videoStatusText: document.getElementById("videoStatusText"),
  videoErrorActions: document.getElementById("videoErrorActions"),
  videoRetryBtn: document.getElementById("videoRetryBtn"),
  videoDirectFallbackBtn: document.getElementById("videoDirectFallbackBtn"),
  openNowPlayingBtn: document.getElementById("openNowPlayingBtn"),

  // Audio bar
  audioBar: document.getElementById("audioBar"),
  html5Audio: document.getElementById("html5Audio"),
  ytAudioHost: document.getElementById("ytAudioHost"),
  tvScreensaverYtStage: document.getElementById("tvScreensaverYtStage"),
  audioCover: document.getElementById("audioCover"),
  audioTitle: document.getElementById("audioTitle"),
  audioSubtitle: document.getElementById("audioSubtitle"),
  audioEq: document.getElementById("audioEq"),
  audioShuffleBtn: document.getElementById("audioShuffleBtn"),
  audioPrevBtn: document.getElementById("audioPrevBtn"),
  audioPlayPauseBtn: document.getElementById("audioPlayPauseBtn"),
  audioNextBtn: document.getElementById("audioNextBtn"),
  audioRepeatBtn: document.getElementById("audioRepeatBtn"),
  audioSpeedBtn: document.getElementById("audioSpeedBtn"),
  audioQueueBtn: document.getElementById("audioQueueBtn"),
  audioSleepBtn: document.getElementById("audioSleepBtn"),
  audioSleepMenu: document.getElementById("audioSleepMenu"),
  sleepOptionsGrid: document.getElementById("sleepOptionsGrid"),
  closeSleepMenuBtn: document.getElementById("closeSleepMenuBtn"),
  audioQueueDrawer: document.getElementById("audioQueueDrawer"),
  audioQueueList: document.getElementById("audioQueueList"),
  audioQueueCount: document.getElementById("audioQueueCount"),
  closeAudioQueueBtn: document.getElementById("closeAudioQueueBtn"),
  audioRetryBtn: document.getElementById("audioRetryBtn"),
  audioAddPlaylistBtn: document.getElementById("audioAddPlaylistBtn"),
  audioFavBtn: document.getElementById("audioFavBtn"),
  audioProgressWrap: document.getElementById("audioProgressWrap"),
  audioCurrentTime: document.getElementById("audioCurrentTime"),
  audioSeek: document.getElementById("audioSeek"),
  audioDuration: document.getElementById("audioDuration"),
  audioVolume: document.getElementById("audioVolume"),
  audioCloseBtn: document.getElementById("audioCloseBtn"),
};

// Temporizador de apagado automático (Sleep Timer)
let sleepMode = null; // null | "end" | "minutes"
let sleepEndsAt = 0;
let sleepTicker = null;

function getSleepLabelShort() {
  if (!sleepMode) return "";
  if (sleepMode === "end") return "Fin";
  const remSec = Math.max(0, Math.ceil((sleepEndsAt - Date.now()) / 1000));
  const mins = Math.floor(remSec / 60);
  const secs = remSec % 60;
  return mins >= 1 ? `${mins}:${secs < 10 ? "0" : ""}${secs}` : `${secs}s`;
}

function updateSleepUI() {
  const shortLabel = getSleepLabelShort();
  if (els.audioSleepBtn) {
    els.audioSleepBtn.classList.toggle("toggle-active", Boolean(sleepMode));
    els.audioSleepBtn.textContent = shortLabel ? `⏲ ${shortLabel}` : "⏲";
    els.audioSleepBtn.title = shortLabel
      ? `Temporizador activo (${shortLabel})`
      : "Temporizador de apagado";
  }
  if (els.sleepOptionsGrid) {
    els.sleepOptionsGrid.querySelectorAll("[data-sleep]").forEach((btn) => {
      const val = btn.dataset.sleep;
      const active =
        (!sleepMode && val === "0") ||
        (sleepMode === "end" && val === "end") ||
        (sleepMode === "minutes" && btn.dataset.active === "1");
      btn.classList.toggle("active", active);
    });
  }
  callbacks.onPlaybackChange(getActiveItem());
}

function triggerSleepExpiration() {
  clearSleepTimer(false);
  if (currentAudioItem) {
    setAudioPlaybackStatus("paused", "⏲ Temporizador finalizado");
    try { els.html5Audio.pause(); } catch (_) {}
    if (ytAudioPlayer && ytAudioReady) {
      try { ytAudioPlayer.pauseVideo(); } catch (_) {}
    }
  }
  if (currentVideoItem) {
    try { els.html5Video.pause(); } catch (_) {}
  }
  callbacks.toast("⏲ Temporizador de apagado finalizado");
  updateSleepUI();
}

function clearSleepTimer(notify = true) {
  sleepMode = null;
  sleepEndsAt = 0;
  if (sleepTicker) {
    clearInterval(sleepTicker);
    sleepTicker = null;
  }
  if (els.sleepOptionsGrid) {
    els.sleepOptionsGrid.querySelectorAll("[data-sleep]").forEach((b) => delete b.dataset.active);
  }
  if (notify) updateSleepUI();
}

export function setSleepTimer(opt) {
  clearSleepTimer(false);
  const val = String(opt || "0");
  if (val === "0") {
    updateSleepUI();
    callbacks.toast("⏲ Temporizador desactivado");
    return;
  }
  if (val === "end") {
    sleepMode = "end";
    updateSleepUI();
    callbacks.toast("⏲ Se pausará al terminar esta canción");
    return;
  }
  const mins = parseInt(val, 10);
  if (!Number.isFinite(mins) || mins <= 0) return;
  sleepMode = "minutes";
  sleepEndsAt = Date.now() + mins * 60 * 1000;
  if (els.sleepOptionsGrid) {
    els.sleepOptionsGrid.querySelectorAll("[data-sleep]").forEach((b) => {
      if (b.dataset.sleep === String(mins)) b.dataset.active = "1";
    });
  }
  sleepTicker = setInterval(() => {
    if (sleepMode !== "minutes") return;
    if (Date.now() >= sleepEndsAt) {
      triggerSleepExpiration();
    } else {
      updateSleepUI();
    }
  }, 1000);
  updateSleepUI();
  callbacks.toast(`⏲ Apagado automático en ${mins} min`);
}

export function cycleSleepTimer() {
  if (!sleepMode) return setSleepTimer("15");
  if (sleepMode === "minutes") {
    const remMin = (sleepEndsAt - Date.now()) / 60000;
    if (remMin <= 16) return setSleepTimer("30");
    if (remMin <= 31) return setSleepTimer("60");
    return setSleepTimer("end");
  }
  return setSleepTimer("0");
}

const WATCHED_EPISODES_KEY = "playweb_watched_episodes_v1";
const SPEED_STEPS = [1, 1.25, 1.5, 2, 0.75];
let currentVideoSpeed = 1;
let currentAudioSpeed = 1;

function loadWatchedEpisodesMap() {
  try {
    const raw = JSON.parse(localStorage.getItem(WATCHED_EPISODES_KEY) || "{}");
    return raw && typeof raw === "object" ? raw : {};
  } catch (_) {
    return {};
  }
}

export function isEpisodeWatched(favKey) {
  if (!favKey) return false;
  return Boolean(loadWatchedEpisodesMap()[favKey]);
}

export function markEpisodeWatched(favKey) {
  if (!favKey) return;
  try {
    const map = loadWatchedEpisodesMap();
    map[favKey] = Date.now();
    const entries = Object.entries(map).sort((a, b) => (b[1] || 0) - (a[1] || 0)).slice(0, 500);
    localStorage.setItem(WATCHED_EPISODES_KEY, JSON.stringify(Object.fromEntries(entries)));
    window.dispatchEvent(new CustomEvent("playweb:watched-updated", { detail: { favKey } }));
  } catch (_) {}
}

function applyAudioSpeed(rate) {
  const validRate = SPEED_STEPS.includes(rate) ? rate : 1;
  currentAudioSpeed = validRate;
  try {
    if (els.html5Audio) els.html5Audio.playbackRate = validRate;
    if (preloadAudioEl) preloadAudioEl.playbackRate = validRate;
    if (ytAudioPlayer && ytAudioReady && typeof ytAudioPlayer.setPlaybackRate === "function") {
      ytAudioPlayer.setPlaybackRate(validRate);
    }
  } catch (_) {}
  if (els.audioSpeedBtn) {
    els.audioSpeedBtn.textContent = `${validRate}x`;
    els.audioSpeedBtn.classList.toggle("toggle-active", validRate !== 1);
  }
}

function applyVideoSpeed(rate) {
  const validRate = SPEED_STEPS.includes(rate) ? rate : 1;
  currentVideoSpeed = validRate;
  try {
    if (els.html5Video) els.html5Video.playbackRate = validRate;
  } catch (_) {}
  if (els.videoSpeedBtn) {
    els.videoSpeedBtn.textContent = `${validRate}x`;
    els.videoSpeedBtn.classList.toggle("toggle-active", validRate !== 1);
  }
}

function renderAudioQueueDrawer() {
  if (els.audioQueueCount) els.audioQueueCount.textContent = String(ytAudioQueue.length);
  window.dispatchEvent(
    new CustomEvent("playweb:queue-updated", {
      detail: { tracks: ytAudioQueue.slice(), currentIndex: ytAudioIndex, mode: currentAudioMode },
    })
  );
  if (!els.audioQueueList || !els.audioQueueDrawer) return;
  if (els.audioQueueDrawer.classList.contains("hidden")) return;
  if (!ytAudioQueue.length) {
    els.audioQueueList.innerHTML = `<div style="padding:14px;color:var(--text-muted);font-size:0.84rem;">No hay pistas en la cola.</div>`;
    return;
  }
  els.audioQueueList.innerHTML = ytAudioQueue
    .map((t, idx) => {
      const isCur = idx === ytAudioIndex;
      const title = String(t.title || t.name || "Pista").replace(/</g, "&lt;");
      const ch = String(t.channel || "Música").replace(/</g, "&lt;");
      return `
        <div class="queue-drawer-row ${isCur ? "active" : ""}" data-qidx="${idx}">
          <span class="queue-drawer-num">${isCur ? "▶" : idx + 1}</span>
          <div class="queue-drawer-meta" data-qaction="play">
            <div class="queue-drawer-title">${title}</div>
            <div class="queue-drawer-sub">${ch}${t.duration ? ` · ${String(t.duration).replace(/</g, "&lt;")}` : ""}</div>
          </div>
          ${
            !isCur && idx !== ytAudioIndex + 1
              ? `<button type="button" class="btn-mini" data-qaction="next" title="Reproducir a continuación">⏭</button>`
              : ""
          }
          ${
            !isCur
              ? `<button type="button" class="btn-mini" data-qaction="remove" title="Quitar de la cola">✕</button>`
              : ""
          }
        </div>
      `;
    })
    .join("");
}

function formatTime(sec) {
  if (!Number.isFinite(sec) || sec < 0) return "0:00";
  const s = Math.floor(sec);
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${r < 10 ? "0" : ""}${r}`;
}

function loadYouTubeIframeAPI() {
  if (ytApiPromise) return ytApiPromise;
  ytApiPromise = new Promise((resolve) => {
    if (window.YT && window.YT.Player) {
      resolve(window.YT);
      return;
    }
    const prev = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      if (typeof prev === "function") prev();
      resolve(window.YT);
    };
    const tag = document.createElement("script");
    tag.src = "https://www.youtube.com/iframe_api";
    document.head.appendChild(tag);
  });
  return ytApiPromise;
}

async function ensureYtAudioPlayer() {
  const YT = await loadYouTubeIframeAPI();
  if (ytAudioPlayer && ytAudioReady) return ytAudioPlayer;

  return new Promise((resolve) => {
    els.ytAudioHost.innerHTML = `<div id="ytAudioMount"></div>`;
    const isSecureOrigin =
      window.location.protocol === "https:" ||
      window.location.hostname === "localhost" ||
      window.location.hostname === "127.0.0.1";
    const playerVars = {
      autoplay: 1,
      controls: 0,
      disablekb: 1,
      fs: 0,
      rel: 0,
      playsinline: 1,
    };
    if (isSecureOrigin) {
      playerVars.origin = window.location.origin;
    }
    ytAudioPlayer = new YT.Player("ytAudioMount", {
      height: "160",
      width: "240",
      playerVars,
      events: {
        onReady: () => {
          ytAudioReady = true;
          ytAudioPlayer.setVolume(Math.round(parseFloat(els.audioVolume.value) * 100));
          resolve(ytAudioPlayer);
        },
        onStateChange: (event) => {
          if (currentAudioMode !== "music" || musicEngine !== "youtube") return;
          const st = event.data;
          if (st === YT.PlayerState.PLAYING) {
            if (audioPlaybackStatus === "paused") {
              try { ytAudioPlayer.pauseVideo(); } catch (_) {}
              return;
            }
            consecutiveMusicErrors = 0;
            setAudioPlaybackStatus("playing");
            startYtProgressPolling();
          } else if (st === YT.PlayerState.PAUSED) {
            setAudioPlaybackStatus("paused");
          } else if (st === YT.PlayerState.BUFFERING) {
            if (audioPlaybackStatus !== "paused") {
              setAudioPlaybackStatus("loading");
            }
          } else if (st === YT.PlayerState.ENDED) {
            if (sleepMode === "end") {
              triggerSleepExpiration();
            } else {
              playNextAudioTrack(true);
            }
          }
        },
        onError: () => {
          if (currentAudioMode !== "music" || musicEngine !== "youtube") return;
          consecutiveMusicErrors += 1;
          if (ytAudioQueue.length > 1 && consecutiveMusicErrors < ytAudioQueue.length) {
            callbacks.toast("No se pudo reproducir esta pista; probando la siguiente...");
            playNextAudioTrack(true);
          } else {
            setAudioPlaybackStatus("paused", "Pista no disponible para reproducción externa");
          }
        },
      },
    });
  });
}

function startYtProgressPolling() {
  stopYtProgressPolling();
  ytProgressTimer = setInterval(() => {
    if (!ytAudioPlayer || !ytAudioReady || currentAudioMode !== "music" || isSeeking) return;
    try {
      const cur = ytAudioPlayer.getCurrentTime() || 0;
      const dur = ytAudioPlayer.getDuration() || 0;
      els.audioCurrentTime.textContent = formatTime(cur);
      els.audioDuration.textContent = formatTime(dur);
      if (dur > 0) {
        els.audioSeek.max = String(Math.floor(dur));
        els.audioSeek.value = String(Math.floor(cur));
      }
    } catch (_) {}
  }, 500);
}

function stopYtProgressPolling() {
  if (ytProgressTimer) {
    clearInterval(ytProgressTimer);
    ytProgressTimer = null;
  }
}

let tvSsActive = false;
let tvSsPlayer = null;
let tvSsReady = false;
let tvSsVideoId = "";
let tvSsSyncTimer = null;
let tvSsRequestSeq = 0;

function stopTvSsYtPlayer() {
  tvSsRequestSeq += 1;
  if (tvSsSyncTimer) {
    clearInterval(tvSsSyncTimer);
    tvSsSyncTimer = null;
  }
  tvSsReady = false;
  tvSsVideoId = "";
  if (tvSsPlayer) {
    try { tvSsPlayer.stopVideo?.(); } catch (_) {}
    try { tvSsPlayer.destroy?.(); } catch (_) {}
    tvSsPlayer = null;
  }
  if (els.tvScreensaverYtStage) {
    els.tvScreensaverYtStage.classList.add("hidden");
    els.tvScreensaverYtStage.innerHTML = `<div id="tvScreensaverYtMount"></div>`;
  }
  if (els.ytAudioHost) {
    els.ytAudioHost.classList.remove("tv-screensaver-yt-active");
  }
  if (els.audioBar) {
    els.audioBar.classList.remove("has-video");
  }
}

function syncTvSsFrameToHtml5Audio() {
  if (!tvSsActive || !tvSsPlayer || !tvSsReady || musicEngine !== "html5" || currentAudioMode !== "music") return;
  try {
    if (els.html5Audio.paused) {
      if (tvSsPlayer.getPlayerState?.() === window.YT?.PlayerState?.PLAYING) {
        tvSsPlayer.pauseVideo();
      }
      return;
    }
    if (tvSsPlayer.getPlayerState?.() !== window.YT?.PlayerState?.PLAYING) {
      tvSsPlayer.playVideo();
    }
    if (typeof tvSsPlayer.setPlaybackRate === "function") {
      tvSsPlayer.setPlaybackRate(currentAudioSpeed);
    }
    const targetSec = els.html5Audio.currentTime || 0;
    const ytSec = tvSsPlayer.getCurrentTime?.() || 0;
    if (Math.abs(targetSec - ytSec) > 2.5) {
      tvSsPlayer.seekTo(targetSec, true);
    }
  } catch (_) {}
}

async function syncTvScreensaverMedia() {
  if (!tvSsActive || currentAudioMode !== "music" || !currentAudioItem?.videoId) {
    stopTvSsYtPlayer();
    return;
  }
  // Al saltar de pista, mostrar la carátula de la nueva canción y esperar a que empiece la reproducción
  if (audioPlaybackStatus !== "playing") {
    stopTvSsYtPlayer();
    return;
  }

  const targetVid = currentAudioItem.videoId;
  if (musicEngine === "youtube") {
    if (tvSsSyncTimer) {
      clearInterval(tvSsSyncTimer);
      tvSsSyncTimer = null;
    }
    if (tvSsPlayer) {
      try { tvSsPlayer.destroy?.(); } catch (_) {}
      tvSsPlayer = null;
      tvSsReady = false;
      tvSsVideoId = "";
    }
    els.tvScreensaverYtStage?.classList.add("hidden");
    els.ytAudioHost?.classList.add("tv-screensaver-yt-active");
    els.audioBar?.classList.add("has-video");
    return;
  }

  els.ytAudioHost?.classList.remove("tv-screensaver-yt-active");
  if (tvSsPlayer && tvSsReady && tvSsVideoId === targetVid) {
    els.tvScreensaverYtStage?.classList.remove("hidden");
    els.audioBar?.classList.add("has-video");
    syncTvSsFrameToHtml5Audio();
    return;
  }

  const reqSeq = ++tvSsRequestSeq;
  els.audioBar?.classList.remove("has-video");
  if (els.tvScreensaverYtStage) {
    els.tvScreensaverYtStage.classList.add("hidden");
    els.tvScreensaverYtStage.innerHTML = `<div id="tvScreensaverYtMount"></div>`;
  }
  if (tvSsPlayer) {
    try { tvSsPlayer.destroy?.(); } catch (_) {}
    tvSsPlayer = null;
  }
  tvSsReady = false;
  tvSsVideoId = targetVid;

  try {
    const YT = await loadYouTubeIframeAPI();
    if (reqSeq !== tvSsRequestSeq || !tvSsActive || currentAudioItem?.videoId !== targetVid || musicEngine !== "html5") {
      return;
    }
    const startSec = Math.max(0, Math.floor(els.html5Audio?.currentTime || 0));
    const isSecureOrigin =
      window.location.protocol === "https:" ||
      window.location.hostname === "localhost" ||
      window.location.hostname === "127.0.0.1";
    const playerVars = {
      autoplay: 1,
      controls: 0,
      disablekb: 1,
      fs: 0,
      rel: 0,
      modestbranding: 1,
      iv_load_policy: 3,
      mute: 1,
      playsinline: 1,
      start: startSec,
    };
    if (isSecureOrigin) playerVars.origin = window.location.origin;

    tvSsPlayer = new YT.Player("tvScreensaverYtMount", {
      height: "100%",
      width: "100%",
      videoId: targetVid,
      playerVars,
      events: {
        onReady: () => {
          if (reqSeq !== tvSsRequestSeq || !tvSsActive) return;
          tvSsReady = true;
          try {
            tvSsPlayer.mute();
            if (typeof tvSsPlayer.setPlaybackRate === "function") {
              tvSsPlayer.setPlaybackRate(currentAudioSpeed);
            }
            const cur = els.html5Audio?.currentTime || 0;
            if (cur > 1) tvSsPlayer.seekTo(cur, true);
            if (!els.html5Audio?.paused) tvSsPlayer.playVideo();
          } catch (_) {}
          if (tvSsSyncTimer) clearInterval(tvSsSyncTimer);
          tvSsSyncTimer = setInterval(syncTvSsFrameToHtml5Audio, 2500);
        },
        onStateChange: (ev) => {
          if (reqSeq !== tvSsRequestSeq || !tvSsActive) return;
          if (ev.data === YT.PlayerState.PLAYING) {
            els.tvScreensaverYtStage?.classList.remove("hidden");
            els.audioBar?.classList.add("has-video");
            syncTvSsFrameToHtml5Audio();
          }
        },
        onError: () => {
          if (reqSeq !== tvSsRequestSeq) return;
          // Si YouTube bloquea el embed de este vídeo, se mantiene la carátula limpia sin cortar el audio
          els.tvScreensaverYtStage?.classList.add("hidden");
          els.audioBar?.classList.remove("has-video");
        },
      },
    });
  } catch (_) {}
}

export function setTvMusicScreensaverActive(active) {
  tvSsActive = Boolean(active);
  if (tvSsActive) {
    syncTvScreensaverMedia();
  } else {
    stopTvSsYtPlayer();
  }
}

export function initPlayer(cbs) {
  callbacks = { ...callbacks, ...cbs };
  if (isSmartTvBrowser()) {
    document.documentElement.classList.add("is-smart-tv");
  }

  // Eventos de barra de Audio (Radio + Música Solo Audio)
  els.audioPlayPauseBtn.addEventListener("click", () => {
    if (!currentAudioItem) return;
    const shouldPause = audioPlaybackStatus === "playing" || audioPlaybackStatus === "loading";

    if (currentAudioMode === "music" && musicEngine === "youtube" && ytAudioPlayer && ytAudioReady) {
      if (shouldPause) {
        setAudioPlaybackStatus("paused");
        try { ytAudioPlayer.pauseVideo(); } catch (_) {}
      } else {
        setAudioPlaybackStatus("loading");
        try { ytAudioPlayer.playVideo(); } catch (_) {}
      }
      return;
    }

    if (shouldPause) {
      setAudioPlaybackStatus("paused");
      try { els.html5Audio.pause(); } catch (_) {}
    } else {
      setAudioPlaybackStatus("loading");
      els.html5Audio.play().catch(() => {
        if (audioPlaybackStatus !== "paused") {
          setAudioPlaybackStatus("paused");
        }
      });
    }
  });

  els.audioPrevBtn.addEventListener("click", () => {
    if (currentAudioMode === "music") playPrevAudioTrack();
  });

  els.audioNextBtn.addEventListener("click", () => {
    if (currentAudioMode === "music") playNextAudioTrack(false);
  });

  els.audioShuffleBtn.addEventListener("click", () => {
    ytShuffle = !ytShuffle;
    plannedNextShuffleIndex = -1;
    els.audioShuffleBtn.classList.toggle("toggle-active", ytShuffle);
    callbacks.toast(ytShuffle ? "Modo aleatorio activado" : "Modo aleatorio desactivado");
    if (currentAudioMode === "music") schedulePreloadNextTrack(200);
  });

  els.audioRepeatBtn.addEventListener("click", () => {
    ytRepeat = !ytRepeat;
    els.audioRepeatBtn.classList.toggle("toggle-active", ytRepeat);
    callbacks.toast(ytRepeat ? "Repetir lista activado" : "Repetir lista desactivado");
    if (currentAudioMode === "music") schedulePreloadNextTrack(200);
  });

  els.audioSeek.addEventListener("input", () => {
    isSeeking = true;
    els.audioCurrentTime.textContent = formatTime(parseFloat(els.audioSeek.value));
  });

  els.audioSeek.addEventListener("change", () => {
    isSeeking = false;
    const targetSec = parseFloat(els.audioSeek.value);
    if (currentAudioMode === "music") {
      if (musicEngine === "html5") {
        if (Number.isFinite(targetSec)) {
          try { els.html5Audio.currentTime = targetSec; } catch (_) {}
        }
      } else if (ytAudioPlayer && ytAudioReady) {
        ytAudioPlayer.seekTo(targetSec, true);
      }
    }
  });

  els.audioRetryBtn.addEventListener("click", () => {
    if (!currentAudioItem || currentAudioMode !== "radio") return;
    audioAttemptFallback = !audioAttemptFallback;
    callbacks.toast("Reconectando emisora...");
    startRadioStream(currentAudioItem, audioAttemptFallback);
  });

  els.audioAddPlaylistBtn.addEventListener("click", () => {
    if (!currentAudioItem || !currentAudioItem.videoId) return;
    callbacks.onAddToPlaylist({
      videoId: currentAudioItem.videoId,
      title: currentAudioItem.name,
      channel: currentAudioItem.channel || "",
      duration: currentAudioItem.duration || "",
      thumbnail: currentAudioItem.thumbnail || "",
      audioOnly: true,
    });
  });

  els.audioFavBtn.addEventListener("click", () => {
    if (!currentAudioItem) return;
    const isFav = callbacks.toggleFavorite(currentAudioItem);
    updateFavButton(els.audioFavBtn, isFav);
  });

  els.audioVolume.addEventListener("input", () => {
    const v = parseFloat(els.audioVolume.value);
    els.html5Audio.volume = v;
    if (preloadAudioEl) preloadAudioEl.volume = v;
    if (ytAudioPlayer && ytAudioReady) {
      ytAudioPlayer.setVolume(Math.round(v * 100));
    }
  });
  els.html5Audio.volume = parseFloat(els.audioVolume.value);

  els.audioCloseBtn.addEventListener("click", stopAudio);

  // Temporizador de apagado automático
  if (els.audioSleepBtn && els.audioSleepMenu) {
    els.audioSleepBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      if (els.audioQueueDrawer) els.audioQueueDrawer.classList.add("hidden");
      els.audioSleepMenu.classList.toggle("hidden");
    });
  }
  if (els.closeSleepMenuBtn && els.audioSleepMenu) {
    els.closeSleepMenuBtn.addEventListener("click", () => els.audioSleepMenu.classList.add("hidden"));
  }
  if (els.sleepOptionsGrid) {
    els.sleepOptionsGrid.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-sleep]");
      if (!btn) return;
      setSleepTimer(btn.dataset.sleep);
      if (els.audioSleepMenu) els.audioSleepMenu.classList.add("hidden");
    });
  }

  // Cola interactiva ("A continuación")
  if (els.audioQueueBtn && els.audioQueueDrawer) {
    els.audioQueueBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      if (els.audioSleepMenu) els.audioSleepMenu.classList.add("hidden");
      els.audioQueueDrawer.classList.toggle("hidden");
      renderAudioQueueDrawer();
    });
  }
  if (els.closeAudioQueueBtn && els.audioQueueDrawer) {
    els.closeAudioQueueBtn.addEventListener("click", () => els.audioQueueDrawer.classList.add("hidden"));
  }
  if (els.audioQueueList) {
    els.audioQueueList.addEventListener("click", (e) => {
      const row = e.target.closest(".queue-drawer-row");
      if (!row) return;
      const idx = parseInt(row.dataset.qidx, 10);
      if (!Number.isFinite(idx) || idx < 0 || idx >= ytAudioQueue.length) return;
      const actionEl = e.target.closest("[data-qaction]");
      const action = actionEl ? actionEl.dataset.qaction : "play";
      if (action === "next") {
        e.stopPropagation();
        if (idx === ytAudioIndex || idx === ytAudioIndex + 1) return;
        const [moved] = ytAudioQueue.splice(idx, 1);
        if (idx < ytAudioIndex) ytAudioIndex -= 1;
        ytAudioQueue.splice(ytAudioIndex + 1, 0, moved);
        plannedNextShuffleIndex = -1;
        renderAudioQueueDrawer();
        schedulePreloadNextTrack(200);
        callbacks.toast(`⏭ "${moved.title || moved.name}" sonará a continuación`);
        return;
      }
      if (action === "remove") {
        e.stopPropagation();
        if (idx === ytAudioIndex) return;
        const [removed] = ytAudioQueue.splice(idx, 1);
        if (idx < ytAudioIndex) ytAudioIndex -= 1;
        plannedNextShuffleIndex = -1;
        renderAudioQueueDrawer();
        schedulePreloadNextTrack(200);
        callbacks.toast(`Quitada de la cola: ${removed.title || removed.name}`);
        return;
      }
      ytAudioIndex = idx;
      plannedNextShuffleIndex = -1;
      startYtAudioTrack(ytAudioQueue[ytAudioIndex]);
      renderAudioQueueDrawer();
    });
  }

  document.addEventListener("click", (e) => {
    if (els.audioSleepMenu && !els.audioSleepMenu.classList.contains("hidden")) {
      if (!els.audioSleepMenu.contains(e.target) && e.target !== els.audioSleepBtn) {
        els.audioSleepMenu.classList.add("hidden");
      }
    }
    if (els.audioQueueDrawer && !els.audioQueueDrawer.classList.contains("hidden")) {
      if (!els.audioQueueDrawer.contains(e.target) && e.target !== els.audioQueueBtn) {
        els.audioQueueDrawer.classList.add("hidden");
      }
    }
  });

  // Segundo deck oculto para pre-cargar la siguiente pista y cambiar casi sin corte
  preloadAudioEl = document.createElement("audio");
  preloadAudioEl.preload = "auto";
  preloadAudioEl.volume = parseFloat(els.audioVolume.value);

  const attachAudioListeners = (audioEl) => {
    audioEl.addEventListener("waiting", () => {
      if (audioEl !== els.html5Audio || audioPlaybackStatus === "paused") return;
      if (currentAudioMode === "radio" || (currentAudioMode === "music" && musicEngine === "html5")) {
        setAudioPlaybackStatus("loading");
      }
    });

    audioEl.addEventListener("playing", () => {
      if (audioEl !== els.html5Audio) return;
      if (audioPlaybackStatus === "paused") {
        try { audioEl.pause(); } catch (_) {}
        return;
      }
      if (currentAudioMode === "radio") {
        setAudioPlaybackStatus("playing");
      } else if (currentAudioMode === "music" && musicEngine === "html5") {
        consecutiveMusicErrors = 0;
        setAudioPlaybackStatus("playing");
        schedulePreloadNextTrack(400);
      }
    });

    audioEl.addEventListener("play", () => {
      if (audioEl !== els.html5Audio) return;
      if (audioPlaybackStatus === "paused") {
        try { audioEl.pause(); } catch (_) {}
        return;
      }
      // Si ya tiene datos suficientes (readyState >= 3), pasar directo a playing; si no, mostrar loading hasta 'playing'
      if (audioEl.readyState >= 3) {
        if (currentAudioMode === "radio") {
          setAudioPlaybackStatus("playing");
        } else if (currentAudioMode === "music" && musicEngine === "html5") {
          consecutiveMusicErrors = 0;
          setAudioPlaybackStatus("playing");
          schedulePreloadNextTrack(400);
        }
      } else if (audioPlaybackStatus !== "playing") {
        setAudioPlaybackStatus("loading");
      }
    });

    audioEl.addEventListener("pause", () => {
      if (audioEl !== els.html5Audio) return;
      if (currentAudioMode === "radio" || (currentAudioMode === "music" && musicEngine === "html5")) {
        setAudioPlaybackStatus("paused");
      }
    });

    audioEl.addEventListener("loadedmetadata", () => {
      if (audioEl !== els.html5Audio) return;
      if (currentAudioMode !== "music" || musicEngine !== "html5") return;
      const dur = audioEl.duration;
      if (Number.isFinite(dur) && dur > 0) {
        els.audioDuration.textContent = formatTime(dur);
        els.audioSeek.max = String(Math.floor(dur));
      }
    });

    audioEl.addEventListener("timeupdate", () => {
      if (audioEl !== els.html5Audio) return;
      if (currentAudioMode !== "music" || musicEngine !== "html5" || isSeeking) return;
      const cur = audioEl.currentTime || 0;
      const dur = audioEl.duration || 0;
      els.audioCurrentTime.textContent = formatTime(cur);
      if (Number.isFinite(dur) && dur > 0) {
        els.audioDuration.textContent = formatTime(dur);
        els.audioSeek.max = String(Math.floor(dur));
        els.audioSeek.value = String(Math.floor(cur));
      }
    });

    audioEl.addEventListener("ended", () => {
      if (audioEl !== els.html5Audio) return;
      if (currentAudioMode === "music" && musicEngine === "html5") {
        if (sleepMode === "end") {
          triggerSleepExpiration();
        } else {
          playNextAudioTrack(true);
        }
      }
    });

    audioEl.addEventListener("error", () => {
      if (audioEl !== els.html5Audio) return;
      if (!currentAudioItem) return;
      if (currentAudioMode === "radio") {
        if (!audioAttemptFallback) {
          audioAttemptFallback = true;
          startRadioStream(currentAudioItem, true);
        } else {
          setAudioPlaybackStatus("paused", "Señal no disponible — pulsa ↻ para reintentar");
        }
        return;
      }
      if (currentAudioMode === "music" && musicEngine === "html5") {
        // Fallback automático al reproductor YouTube IFrame si el stream directo falla
        startYtIframeFallback(currentAudioItem);
      }
    });
  };

  attachAudioListeners(els.html5Audio);
  attachAudioListeners(preloadAudioEl);

  // Eventos de Vídeo
  els.videoCloseBtn.addEventListener("click", stopVideo);

  if (els.audioSpeedBtn) {
    els.audioSpeedBtn.addEventListener("click", () => {
      const idx = SPEED_STEPS.indexOf(currentAudioSpeed);
      const next = SPEED_STEPS[(idx + 1) % SPEED_STEPS.length];
      applyAudioSpeed(next);
      callbacks.toast(`⚡ Velocidad audio: ${next}x`);
    });
  }

  if (els.videoSpeedBtn) {
    els.videoSpeedBtn.addEventListener("click", () => {
      const idx = SPEED_STEPS.indexOf(currentVideoSpeed);
      const next = SPEED_STEPS[(idx + 1) % SPEED_STEPS.length];
      applyVideoSpeed(next);
      callbacks.toast(`⚡ Velocidad vídeo: ${next}x`);
    });
  }

  if (els.videoSkipBackBtn) {
    els.videoSkipBackBtn.addEventListener("click", () => seekRelative(-10));
  }
  if (els.videoSkipFwdBtn) {
    els.videoSkipFwdBtn.addEventListener("click", () => seekRelative(10));
  }
  if (els.videoNextEpBtn) {
    els.videoNextEpBtn.addEventListener("click", () => playNextVideoEpisode(false));
  }

  if (els.videoQualitySelect) {
    els.videoQualitySelect.addEventListener("change", () => {
      if (!hlsVideoInstance) return;
      const lvl = parseInt(els.videoQualitySelect.value, 10);
      hlsVideoInstance.currentLevel = Number.isFinite(lvl) ? lvl : -1;
      const optLabel = els.videoQualitySelect.selectedOptions?.[0]?.textContent || "Auto";
      callbacks.toast(`🎞 Calidad: ${optLabel}`);
    });
  }
  if (els.videoAudioTrackSelect) {
    els.videoAudioTrackSelect.addEventListener("change", () => {
      if (!hlsVideoInstance) return;
      const id = parseInt(els.videoAudioTrackSelect.value, 10);
      if (Number.isFinite(id)) {
        hlsVideoInstance.audioTrack = id;
        const optLabel = els.videoAudioTrackSelect.selectedOptions?.[0]?.textContent || "Audio";
        callbacks.toast(`🔊 Pista: ${optLabel}`);
      }
    });
  }
  if (els.videoSubtitleSelect) {
    els.videoSubtitleSelect.addEventListener("change", () => {
      if (!hlsVideoInstance) return;
      const id = parseInt(els.videoSubtitleSelect.value, 10);
      if (Number.isFinite(id)) {
        hlsVideoInstance.subtitleTrack = id;
        hlsVideoInstance.subtitleDisplay = id >= 0;
        const optLabel = els.videoSubtitleSelect.selectedOptions?.[0]?.textContent || "Subtítulos";
        callbacks.toast(`💬 ${optLabel}`);
      }
    });
  }

  els.videoMinimizeBtn.addEventListener("click", () => {
    els.videoOverlay.classList.toggle("minimized");
  });

  els.openNowPlayingBtn.addEventListener("click", () => {
    if (currentVideoItem) {
      els.videoOverlay.classList.remove("hidden");
      els.videoOverlay.classList.remove("minimized");
    }
  });

  els.videoAddPlaylistBtn.addEventListener("click", () => {
    if (!currentVideoItem || !currentVideoItem.videoId) return;
    callbacks.onAddToPlaylist({
      videoId: currentVideoItem.videoId,
      title: currentVideoItem.name,
      channel: currentVideoItem.subtitle || "",
      duration: "",
      thumbnail: currentVideoItem.thumbnail || "",
      audioOnly: true,
    });
  });

  els.videoFavBtn.addEventListener("click", () => {
    if (!currentVideoItem) return;
    const isFav = callbacks.toggleFavorite(currentVideoItem);
    updateFavButton(els.videoFavBtn, isFav);
  });

  els.videoSourceSelect.addEventListener("change", () => {
    currentVideoOptionIdx = parseInt(els.videoSourceSelect.value, 10) || 0;
    const opt = currentVideoOptions[currentVideoOptionIdx];
    useProxyForVideo = !(currentVideoItem?.kind === "tv" && opt?.url?.startsWith("https://"));
    els.videoDirectFallbackBtn.textContent = useProxyForVideo ? "Probar sin proxy" : "Probar con proxy";
    loadCurrentVideoOption();
  });

  els.videoRetryBtn.addEventListener("click", () => {
    loadCurrentVideoOption();
  });

  els.videoDirectFallbackBtn.addEventListener("click", () => {
    useProxyForVideo = !useProxyForVideo;
    els.videoDirectFallbackBtn.textContent = useProxyForVideo ? "Probar sin proxy" : "Probar con proxy";
    loadCurrentVideoOption();
  });

  // Picture-in-Picture (PiP)
  if (els.videoPipBtn) {
    els.videoPipBtn.addEventListener("click", async () => {
      try {
        if (document.pictureInPictureElement) {
          await document.exitPictureInPicture();
        } else if (els.html5Video && typeof els.html5Video.requestPictureInPicture === "function") {
          await els.html5Video.requestPictureInPicture();
        } else {
          callbacks.toast("Picture-in-Picture no disponible en este navegador");
        }
      } catch (err) {
        callbacks.toast("No se pudo activar la ventana flotante (PiP)");
      }
    });
  }

  // AirPlay / Cast (Remote Playback API)
  if (els.videoCastBtn) {
    els.videoCastBtn.addEventListener("click", async () => {
      try {
        if (typeof els.html5Video.webkitShowPlaybackTargetPicker === "function") {
          els.html5Video.webkitShowPlaybackTargetPicker();
          return;
        }
        if (els.html5Video.remote && typeof els.html5Video.remote.prompt === "function") {
          await els.html5Video.remote.prompt();
          return;
        }
        callbacks.toast("Usa el menú de tu navegador para enviar a Chromecast o AirPlay");
      } catch (err) {
        if (err?.name !== "NotAllowedError" && err?.name !== "AbortError") {
          callbacks.toast("No se encontraron pantallas externas disponibles");
        }
      }
    });
  }

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !els.videoOverlay.classList.contains("hidden") && !els.videoOverlay.classList.contains("minimized")) {
      els.videoOverlay.classList.add("minimized");
    }
  });
}

function updateFavButton(btn, isFav) {
  btn.textContent = isFav ? "★" : "☆";
  btn.classList.toggle("fav-active", isFav);
}

function proxyUrl(url) {
  if (!url) return "";
  if (url.startsWith("/api/proxy")) return url;
  return `/api/proxy?url=${encodeURIComponent(url)}`;
}

function setAudioBarUI(mode) {
  const isMusic = mode === "music";
  els.audioShuffleBtn.classList.toggle("hidden", !isMusic);
  els.audioPrevBtn.classList.toggle("hidden", !isMusic);
  els.audioNextBtn.classList.toggle("hidden", !isMusic);
  els.audioRepeatBtn.classList.toggle("hidden", !isMusic);
  if (els.audioSpeedBtn) els.audioSpeedBtn.classList.toggle("hidden", !isMusic);
  if (els.audioQueueBtn) els.audioQueueBtn.classList.toggle("hidden", !isMusic);
  els.audioProgressWrap.classList.toggle("hidden", !isMusic);
  els.audioAddPlaylistBtn.classList.toggle("hidden", !isMusic);
  els.audioRetryBtn.classList.toggle("hidden", isMusic);
  if (!isMusic && els.audioQueueDrawer) els.audioQueueDrawer.classList.add("hidden");
  if (!isMusic && els.html5Audio) {
    try { els.html5Audio.playbackRate = 1; } catch (_) {}
  }
}

// ---------------------------------------------------------------------------
// DETENER AUDIO (RADIO O MÚSICA)
// ---------------------------------------------------------------------------

export function stopAudio() {
  // Ocultar y colapsar la UI de inmediato para evitar bloqueos en iOS Safari
  currentAudioMode = null;
  currentAudioItem = null;
  tvSsActive = false;
  stopTvSsYtPlayer();
  clearSleepTimer(true);
  if (els.audioSleepMenu) els.audioSleepMenu.classList.add("hidden");
  if (els.audioQueueDrawer) els.audioQueueDrawer.classList.add("hidden");
  els.audioBar.classList.remove("expanded");
  els.audioBar.classList.add("hidden");
  document.body.classList.remove("player-sheet-open", "has-active-audio");

  stopYtProgressPolling();
  if (hlsAudioInstance) {
    try {
      hlsAudioInstance.destroy();
    } catch (_) {}
    hlsAudioInstance = null;
  }
  try {
    els.html5Audio.pause();
    els.html5Audio.removeAttribute("src");
    els.html5Audio.src = "";
  } catch (_) {}

  if (ytAudioPlayer && ytAudioReady) {
    try {
      ytAudioPlayer.stopVideo();
    } catch (_) {}
  }

  clearMediaSession();
  activePlaylistId = null;
  plannedNextShuffleIndex = -1;
  audioPlaybackStatus = "idle";
  resetPreloadDeck();
  callbacks.onPlaybackChange(null);
}

// ---------------------------------------------------------------------------
// RADIO EN DIRECTO
// ---------------------------------------------------------------------------

export function playRadio(station) {
  if (currentVideoItem) stopVideo();
  activePlaylistId = null;
  plannedNextShuffleIndex = -1;
  resetPreloadDeck();
  stopYtProgressPolling();
  if (ytAudioPlayer && ytAudioReady) {
    try {
      ytAudioPlayer.stopVideo();
    } catch (_) {}
  }

  const item = {
    favKey: `radio:${station.id || station.stream}`,
    kind: "radio",
    id: station.id,
    name: station.name,
    subtitle: station.groupName || (station.tags && station.tags.slice(0, 2).join(" · ")) || "Radio en directo",
    stream: station.stream,
    fallback: station.fallback || "",
    logo: station.logo || "",
    color: station.color || "#6366f1",
  };

  currentAudioMode = "radio";
  currentAudioItem = item;
  audioAttemptFallback = false;

  setAudioBarUI("radio");
  els.audioBar.classList.remove("hidden");
  document.body.classList.add("has-active-audio");
  els.audioTitle.textContent = item.name;
  setAudioPlaybackStatus("loading");
  if (item.logo) {
    els.audioCover.innerHTML = `<img src="${item.logo}" alt="" onerror="this.parentElement.textContent='📻'"/>`;
  } else {
    els.audioCover.style.background = item.color;
    els.audioCover.textContent = item.name.slice(0, 2).toUpperCase();
  }

  updateFavButton(els.audioFavBtn, callbacks.isFavorite(item.favKey));
  updateMediaSession(item, {
    isPlaying: true,
    onPlay: () => {
      setAudioPlaybackStatus("loading");
      els.html5Audio.play().catch(() => {});
    },
    onPause: () => {
      setAudioPlaybackStatus("paused");
      els.html5Audio.pause();
    },
  });
  callbacks.addRecent(item);
  renderAudioQueueDrawer();
  callbacks.onPlaybackChange(item);
  if (tvSsActive) syncTvScreensaverMedia();

  startRadioStream(item, false);
}

async function startRadioStream(item, useFallback = false, forceProxy = false) {
  if (hlsAudioInstance) {
    hlsAudioInstance.destroy();
    hlsAudioInstance = null;
  }

  const rawUrl = useFallback && item.fallback ? item.fallback : item.stream;
  const isLocalOrBlob = rawUrl.startsWith("/") || rawUrl.startsWith("blob:");
  const isHttps = rawUrl.toLowerCase().startsWith("https://");
  const isHls = rawUrl.toLowerCase().includes(".m3u8");
  // Probar conexión directa si es HTTPS o local/blob; si falla o es HTTP externo, usar proxy
  const shouldUseProxy = !isLocalOrBlob && (forceProxy || !isHttps);
  const finalUrl = shouldUseProxy ? proxyUrl(rawUrl) : rawUrl;

  const retryWithProxyOrFallback = () => {
    if (currentAudioItem !== item) return;
    if (!forceProxy && isHttps) {
      startRadioStream(item, useFallback, true);
      return;
    }
    if (!useFallback && item.fallback) {
      audioAttemptFallback = true;
      startRadioStream(item, true, false);
      return;
    }
    setAudioPlaybackStatus("paused", "Señal no disponible — pulsa ↻ para reintentar");
  };

  setAudioPlaybackStatus("loading");

  const canNativeHls = !!els.html5Audio.canPlayType("application/vnd.apple.mpegurl");
  if (isHls && !canNativeHls) {
    const Hls = await ensureHlsLib();
    if (currentAudioItem !== item) return;
    if (Hls && Hls.isSupported()) {
      hlsAudioInstance = new Hls({ enableWorker: true, lowLatencyMode: true });
      hlsAudioInstance.loadSource(finalUrl);
      hlsAudioInstance.attachMedia(els.html5Audio);
      hlsAudioInstance.on(Hls.Events.MANIFEST_PARSED, () => {
        els.html5Audio.play().catch(() => {});
      });
      hlsAudioInstance.on(Hls.Events.ERROR, (_, data) => {
        if (data.fatal) {
          retryWithProxyOrFallback();
        }
      });
      return;
    }
  }

  els.html5Audio.src = finalUrl;
  els.html5Audio.play().catch(() => {
    retryWithProxyOrFallback();
  });
}

// ---------------------------------------------------------------------------
// CANCIONES Y PLAYLISTS (SOLO AUDIO, SIN VÍDEO)
// ---------------------------------------------------------------------------

export async function playAudioTrack(track, playlistTracks = null, startIndex = 0, playlistId = null) {
  if (currentVideoItem) stopVideo();
  if (hlsAudioInstance) {
    hlsAudioInstance.destroy();
    hlsAudioInstance = null;
  }

  consecutiveMusicErrors = 0;
  activePlaylistId = playlistId || null;
  plannedNextShuffleIndex = -1;
  if (Array.isArray(playlistTracks) && playlistTracks.length > 0) {
    ytAudioQueue = playlistTracks.slice();
    ytAudioIndex = Math.max(0, Math.min(startIndex, ytAudioQueue.length - 1));
  } else {
    ytAudioQueue = [track];
    ytAudioIndex = 0;
  }

  const active = ytAudioQueue[ytAudioIndex] || track;
  await startYtAudioTrack(active);
}

export function syncActivePlaylistQueue(playlistId, updatedTracks) {
  if (
    currentAudioMode !== "music" ||
    !activePlaylistId ||
    activePlaylistId !== playlistId ||
    !Array.isArray(updatedTracks)
  ) {
    return;
  }
  const currentVid = currentAudioItem?.videoId || "";
  ytAudioQueue = updatedTracks.slice();
  plannedNextShuffleIndex = -1;
  if (!ytAudioQueue.length) {
    ytAudioIndex = -1;
    return;
  }
  const newIdx = currentVid
    ? ytAudioQueue.findIndex((t) => (t.videoId || "") === currentVid)
    : -1;
  if (newIdx >= 0) {
    ytAudioIndex = newIdx;
  } else if (ytAudioIndex >= ytAudioQueue.length) {
    ytAudioIndex = ytAudioQueue.length - 1;
  }
  renderAudioQueueDrawer();
  schedulePreloadNextTrack(300);
}

export function getAudioQueue() {
  return {
    tracks: ytAudioQueue.slice(),
    currentIndex: ytAudioIndex,
    mode: currentAudioMode,
    activePlaylistId,
  };
}

export async function enqueueAudioTracks(tracks, { playNext = false } = {}) {
  const incoming = (Array.isArray(tracks) ? tracks : [tracks]).filter((t) => t && t.videoId);
  if (!incoming.length) return { started: false, count: 0 };

  if (currentAudioMode !== "music" || !ytAudioQueue.length || ytAudioIndex < 0) {
    await playAudioTrack(incoming[0], incoming, 0, null);
    return { started: true, count: incoming.length };
  }

  let insertAt = playNext ? ytAudioIndex + 1 : ytAudioQueue.length;
  let added = 0;
  for (const t of incoming) {
    const existingIdx = ytAudioQueue.findIndex((q) => q.videoId === t.videoId);
    if (existingIdx === ytAudioIndex) continue;
    if (existingIdx >= 0) {
      if (!playNext) continue;
      const [moved] = ytAudioQueue.splice(existingIdx, 1);
      if (existingIdx < ytAudioIndex) ytAudioIndex -= 1;
      insertAt = ytAudioIndex + 1;
      ytAudioQueue.splice(insertAt + added, 0, moved);
      added += 1;
      continue;
    }
    ytAudioQueue.splice(insertAt + added, 0, { ...t });
    added += 1;
  }

  plannedNextShuffleIndex = -1;
  renderAudioQueueDrawer();
  schedulePreloadNextTrack(200);
  return { started: false, count: added };
}

async function startYtAudioTrack(track) {
  stopYtProgressPolling();
  if (ytAudioPlayer && ytAudioReady) {
    try {
      ytAudioPlayer.stopVideo();
    } catch (_) {}
  }

  const item = {
    favKey: `music:${track.videoId}`,
    kind: "music",
    videoId: track.videoId,
    name: track.title || track.name || "Canción",
    subtitle: `${track.channel || "Música"}${track.duration ? ` · ${track.duration}` : ""} · Solo Audio`,
    channel: track.channel || "",
    duration: track.duration || "",
    thumbnail: track.thumbnail || "",
  };

  currentAudioMode = "music";
  musicEngine = "html5";
  currentAudioItem = item;
  plannedNextShuffleIndex = -1;

  setAudioBarUI("music");
  els.audioBar.classList.remove("hidden");
  document.body.classList.add("has-active-audio");
  els.audioTitle.textContent = item.name;
  setAudioPlaybackStatus("loading");
  els.audioCurrentTime.textContent = "0:00";
  els.audioDuration.textContent = item.duration || "0:00";
  els.audioSeek.value = "0";

  if (item.thumbnail) {
    els.audioCover.innerHTML = `<img src="${item.thumbnail}" style="object-fit:cover;padding:0;background:#000;" alt="" onerror="this.parentElement.textContent='🎵'"/>`;
  } else {
    els.audioCover.style.background = "linear-gradient(135deg, #6366f1, #ec4899)";
    els.audioCover.textContent = "🎵";
  }

  updateFavButton(els.audioFavBtn, callbacks.isFavorite(item.favKey));
  updateMediaSession(item, {
    isPlaying: true,
    onPlay: () => {
      setAudioPlaybackStatus("loading");
      if (musicEngine === "html5") els.html5Audio.play().catch(() => {});
      else if (ytAudioPlayer && ytAudioReady) ytAudioPlayer.playVideo();
    },
    onPause: () => {
      setAudioPlaybackStatus("paused");
      if (musicEngine === "html5") els.html5Audio.pause();
      else if (ytAudioPlayer && ytAudioReady) ytAudioPlayer.pauseVideo();
    },
    onPrev: () => playPrevAudioTrack(),
    onNext: () => playNextAudioTrack(false),
  });
  callbacks.addRecent(item);
  renderAudioQueueDrawer();
  callbacks.onPlaybackChange(item);
  if (tvSsActive) syncTvScreensaverMedia();

  // Pre-calentar en el servidor las próximas pistas inmediatamente
  const upcoming = getUpcomingTracks(3);
  if (upcoming.length) prewarmTracks(upcoming);

  // Vía rápida (Desktop / Android): si el deck secundario ya tiene pre-cargada esta pista,
  // intercambiamos los decks para arrancar en ~30ms sin corte.
  const canSwapPreloaded =
    !isAppleTouchHls() &&
    preloadAudioEl &&
    preloadedVideoId === item.videoId &&
    preloadAudioEl.readyState >= 1;

  if (canSwapPreloaded) {
    const oldDeck = els.html5Audio;
    try {
      oldDeck.pause();
      oldDeck.removeAttribute("src");
      oldDeck.load();
    } catch (_) {}

    els.html5Audio = preloadAudioEl;
    preloadAudioEl = oldDeck;
    preloadedVideoId = null;

    els.html5Audio.volume = parseFloat(els.audioVolume.value);
    applyAudioSpeed(currentAudioSpeed);
    try { els.html5Audio.currentTime = 0; } catch (_) {}
    if (Number.isFinite(els.html5Audio.duration) && els.html5Audio.duration > 0) {
      els.audioDuration.textContent = formatTime(els.html5Audio.duration);
      els.audioSeek.max = String(Math.floor(els.html5Audio.duration));
    }

    els.html5Audio.play().catch(() => {
      if (currentAudioItem === item && musicEngine === "html5" && els.html5Audio.error) {
        startYtIframeFallback(item);
      }
    });
    schedulePreloadNextTrack(800);
    return;
  }

  // Vía estándar (arranque inicial o iOS Safari con pantalla bloqueada)
  resetPreloadDeck();
  try {
    els.html5Audio.pause();
    els.html5Audio.removeAttribute("src");
  } catch (_) {}

  const directAudioUrl = getDirectAudioUrl(item.videoId);
  els.html5Audio.src = directAudioUrl;
  els.html5Audio.volume = parseFloat(els.audioVolume.value);
  applyAudioSpeed(currentAudioSpeed);
  els.html5Audio.play().catch((err) => {
    // Si falla el arranque inmediato en HTML5, el evento 'error' o este catch pasan a YouTube IFrame
    if (currentAudioItem === item && musicEngine === "html5" && els.html5Audio.error) {
      startYtIframeFallback(item);
    } else if (err && err.name === "NotAllowedError") {
      setAudioPlaybackStatus("paused", `Pulsa ▶ para reproducir · ${item.subtitle}`);
    }
  });
  schedulePreloadNextTrack(1500);
}

async function startYtIframeFallback(item) {
  if (!item || currentAudioItem !== item || currentAudioMode !== "music") return;
  musicEngine = "youtube";
  try {
    els.html5Audio.pause();
    els.html5Audio.removeAttribute("src");
  } catch (_) {}

  setAudioPlaybackStatus("loading", "Conectando reproductor alternativo...");
  if (tvSsActive) syncTvScreensaverMedia();
  try {
    const player = await ensureYtAudioPlayer();
    if (currentAudioItem !== item || currentAudioMode !== "music") return;
    player.loadVideoById(item.videoId);
    player.setVolume(Math.round(parseFloat(els.audioVolume.value) * 100));
    player.playVideo();
  } catch (err) {
    setAudioPlaybackStatus("paused", "Pista no disponible en modo solo audio");
  }
}

function playNextAudioTrack(fromAutoEnd) {
  if (!ytAudioQueue.length) return;
  if (ytShuffle && ytAudioQueue.length > 1) {
    const nextIdx = getPlannedNextIndex();
    ytAudioIndex = nextIdx >= 0 ? nextIdx : 0;
    plannedNextShuffleIndex = -1;
    startYtAudioTrack(ytAudioQueue[ytAudioIndex]);
    return;
  }

  if (ytAudioIndex + 1 < ytAudioQueue.length) {
    ytAudioIndex += 1;
    startYtAudioTrack(ytAudioQueue[ytAudioIndex]);
  } else if (ytRepeat) {
    ytAudioIndex = 0;
    startYtAudioTrack(ytAudioQueue[ytAudioIndex]);
  } else if (!fromAutoEnd && ytAudioQueue.length > 0) {
    ytAudioIndex = 0;
    startYtAudioTrack(ytAudioQueue[ytAudioIndex]);
  } else {
    els.audioPlayPauseBtn.textContent = "▶";
    els.audioEq.classList.add("paused");
  }
}

function playPrevAudioTrack() {
  if (!ytAudioQueue.length) return;
  if (musicEngine === "html5") {
    if ((els.html5Audio.currentTime || 0) > 4) {
      els.html5Audio.currentTime = 0;
      return;
    }
  } else if (ytAudioPlayer && ytAudioReady) {
    try {
      if ((ytAudioPlayer.getCurrentTime() || 0) > 4) {
        ytAudioPlayer.seekTo(0, true);
        return;
      }
    } catch (_) {}
  }
  ytAudioIndex = ytAudioIndex > 0 ? ytAudioIndex - 1 : ytAudioQueue.length - 1;
  startYtAudioTrack(ytAudioQueue[ytAudioIndex]);
}

// ---------------------------------------------------------------------------
// VÍDEO (TV ESPAÑA / IPTV / VOD)
// ---------------------------------------------------------------------------

let bufferingOverlayTimer = null;

function clearBufferingOverlayTimer() {
  if (bufferingOverlayTimer) {
    clearTimeout(bufferingOverlayTimer);
    bufferingOverlayTimer = null;
  }
}

let pendingResumeTime = 0;
let lastProgressSavedAt = 0;

function saveCurrentVideoProgress(force = false) {
  if (!currentVideoItem || currentVideoItem.isLive !== false || !currentVideoItem.favKey) return;
  const now = Date.now();
  if (!force && now - lastProgressSavedAt < 4000) return;
  const cur = els.html5Video?.currentTime || 0;
  const dur = els.html5Video?.duration || 0;
  if (dur > 30 && cur / dur >= 0.9 && !isEpisodeWatched(currentVideoItem.favKey)) {
    markEpisodeWatched(currentVideoItem.favKey);
  }
  if (cur >= 5 || force) {
    lastProgressSavedAt = now;
    callbacks.savePlaybackProgress(currentVideoItem.favKey, cur, dur);
  }
}

function resetVideoTrackSelectors() {
  if (els.videoQualitySelect) {
    els.videoQualitySelect.classList.add("hidden");
    els.videoQualitySelect.innerHTML = "";
  }
  if (els.videoAudioTrackSelect) {
    els.videoAudioTrackSelect.classList.add("hidden");
    els.videoAudioTrackSelect.innerHTML = "";
  }
  if (els.videoSubtitleSelect) {
    els.videoSubtitleSelect.classList.add("hidden");
    els.videoSubtitleSelect.innerHTML = "";
  }
}

function syncHlsTrackSelectors(hls) {
  if (!hls) return;
  if (els.videoQualitySelect) {
    const levels = Array.isArray(hls.levels) ? hls.levels : [];
    if (levels.length > 1) {
      const opts = ['<option value="-1">Calidad: Auto</option>'];
      levels.forEach((lv, i) => {
        const res = lv.height ? `${lv.height}p` : lv.name || `${Math.round((lv.bitrate || 0) / 1000)}k`;
        opts.push(`<option value="${i}">${String(res).replace(/</g, "&lt;")}</option>`);
      });
      els.videoQualitySelect.innerHTML = opts.join("");
      els.videoQualitySelect.value = String(Number.isFinite(hls.currentLevel) ? hls.currentLevel : -1);
      els.videoQualitySelect.classList.remove("hidden");
    } else {
      els.videoQualitySelect.classList.add("hidden");
    }
  }
  if (els.videoAudioTrackSelect) {
    const tracks = Array.isArray(hls.audioTracks) ? hls.audioTracks : [];
    if (tracks.length > 1) {
      els.videoAudioTrackSelect.innerHTML = tracks
        .map((t, i) => `<option value="${i}">Audio: ${String(t.name || t.lang || `Pista ${i + 1}`).replace(/</g, "&lt;")}</option>`)
        .join("");
      els.videoAudioTrackSelect.value = String(hls.audioTrack >= 0 ? hls.audioTrack : 0);
      els.videoAudioTrackSelect.classList.remove("hidden");
    } else {
      els.videoAudioTrackSelect.classList.add("hidden");
    }
  }
  if (els.videoSubtitleSelect) {
    const subs = Array.isArray(hls.subtitleTracks) ? hls.subtitleTracks : [];
    if (subs.length > 0) {
      const opts = ['<option value="-1">Sub: Desact.</option>'];
      subs.forEach((s, i) => {
        opts.push(`<option value="${i}">Sub: ${String(s.name || s.lang || `Sub ${i + 1}`).replace(/</g, "&lt;")}</option>`);
      });
      els.videoSubtitleSelect.innerHTML = opts.join("");
      els.videoSubtitleSelect.value = String(hls.subtitleTrack >= 0 ? hls.subtitleTrack : -1);
      els.videoSubtitleSelect.classList.remove("hidden");
    } else {
      els.videoSubtitleSelect.classList.add("hidden");
    }
  }
}

function updateVideoExtraControls(isHtml5) {
  if (els.videoPipBtn) {
    const canPip = isHtml5 && Boolean(document.pictureInPictureEnabled);
    els.videoPipBtn.classList.toggle("hidden", !canPip);
  }
  if (els.videoCastBtn) {
    const canCast =
      isHtml5 &&
      (typeof els.html5Video?.webkitShowPlaybackTargetPicker === "function" ||
        (els.html5Video && "remote" in els.html5Video));
    els.videoCastBtn.classList.toggle("hidden", !canCast);
  }
  const isVodHtml5 = isHtml5 && currentVideoItem && currentVideoItem.isLive === false;
  if (els.videoSpeedBtn) {
    els.videoSpeedBtn.classList.toggle("hidden", !isVodHtml5);
  }
  if (els.videoVodQuickBar) {
    els.videoVodQuickBar.classList.toggle("hidden", !isVodHtml5);
  }
  if (els.videoNextEpBtn) {
    const hasNext =
      isVodHtml5 &&
      Array.isArray(currentVideoItem.episodeQueue) &&
      Number.isFinite(currentVideoItem.episodeIndex) &&
      currentVideoItem.episodeIndex + 1 < currentVideoItem.episodeQueue.length;
    els.videoNextEpBtn.classList.toggle("hidden", !hasNext);
  }
}

function playNextVideoEpisode(fromAutoEnd = false) {
  if (!currentVideoItem || !Array.isArray(currentVideoItem.episodeQueue)) return false;
  if (currentVideoItem.favKey) markEpisodeWatched(currentVideoItem.favKey);
  const nextIdx = (currentVideoItem.episodeIndex ?? -1) + 1;
  if (nextIdx < 0 || nextIdx >= currentVideoItem.episodeQueue.length) {
    if (fromAutoEnd) callbacks.toast("✓ Has terminado todos los episodios disponibles");
    return false;
  }
  const nextEp = currentVideoItem.episodeQueue[nextIdx];
  if (!nextEp) return false;
  playVideo({
    ...nextEp,
    episodeQueue: currentVideoItem.episodeQueue,
    episodeIndex: nextIdx,
  });
  return true;
}

function cleanupVideoEngines() {
  clearBufferingOverlayTimer();
  resetVideoTrackSelectors();
  els.html5Video.onplaying = null;
  els.html5Video.oncanplay = null;
  els.html5Video.onloadedmetadata = null;
  els.html5Video.onpause = null;
  els.html5Video.onwaiting = null;
  els.html5Video.ontimeupdate = null;
  els.html5Video.onended = null;
  els.html5Video.onerror = null;
  if (hlsVideoInstance) {
    hlsVideoInstance.destroy();
    hlsVideoInstance = null;
  }
  if (mpegtsInstance) {
    try {
      mpegtsInstance.pause();
      mpegtsInstance.unload();
      mpegtsInstance.detachMediaElement();
      mpegtsInstance.destroy();
    } catch (_) {}
    mpegtsInstance = null;
  }
  els.html5Video.pause();
  els.html5Video.removeAttribute("src");
  els.html5Video.load();
  els.youtubeContainer.innerHTML = "";
}

export function stopVideo() {
  saveCurrentVideoProgress(true);
  pendingResumeTime = 0;
  cleanupVideoEngines();
  currentVideoItem = null;
  updateVideoExtraControls(false);
  applyVideoSpeed(1);
  els.videoOverlay.classList.add("hidden");
  els.videoOverlay.classList.remove("minimized");
  els.openNowPlayingBtn.style.display = "none";
  callbacks.onPlaybackChange(null);
}

let triedProxyForCurrentOption = false;

function ensureWebOfficialButton() {
  let btn = document.getElementById("videoOfficialWebBtn");
  if (!btn && els.videoErrorActions) {
    btn = document.createElement("a");
    btn.id = "videoOfficialWebBtn";
    btn.className = "btn btn-primary hidden";
    btn.target = "_blank";
    btn.rel = "noopener noreferrer";
    btn.textContent = "🌐 Ver directo oficial";
    els.videoErrorActions.prepend(btn);
  }
  return btn;
}

function showVideoStatus(text, isError = false, { webUrl = "", webOnly = false } = {}) {
  els.videoStatusOverlay.classList.remove("hidden");
  els.videoStatusText.textContent = text;
  els.videoErrorActions.classList.toggle("hidden", !isError && !webOnly);
  const spinner = els.videoStatusOverlay.querySelector(".spinner");
  if (spinner) spinner.classList.toggle("hidden", isError || webOnly);

  const officialBtn = ensureWebOfficialButton();
  const effectiveWeb = webUrl || currentVideoItem?.web || "";
  if (officialBtn) {
    if (effectiveWeb && (isError || webOnly)) {
      officialBtn.href = effectiveWeb;
      officialBtn.textContent = webOnly ? "▶ Abrir directo oficial" : "🌐 Ver en web oficial";
      officialBtn.classList.remove("hidden");
    } else {
      officialBtn.classList.add("hidden");
    }
  }
  if (els.videoRetryBtn) els.videoRetryBtn.classList.toggle("hidden", webOnly);
  if (els.videoDirectFallbackBtn) els.videoDirectFallbackBtn.classList.toggle("hidden", webOnly);
}

function hideVideoStatus() {
  els.videoStatusOverlay.classList.add("hidden");
}

function tryNextVideoFallback(loadingItem, errorMessage) {
  if (currentVideoItem !== loadingItem) return;
  const opt = currentVideoOptions[currentVideoOptionIdx];
  const isHttps = Boolean(opt?.url?.startsWith("https://"));

  // 1. Si falló el modo directo (sin proxy), probar automáticamente a través del proxy (y viceversa)
  if (!triedProxyForCurrentOption && isHttps) {
    triedProxyForCurrentOption = true;
    useProxyForVideo = !useProxyForVideo;
    els.videoDirectFallbackBtn.textContent = useProxyForVideo ? "Probar sin proxy" : "Probar con proxy";
    showVideoStatus(useProxyForVideo ? "Probando señal con proxy..." : "Probando señal directa...", false);
    loadCurrentVideoOption(true);
    return;
  }

  // 2. Si hay más opciones de señal en este canal, pasar automáticamente a la siguiente
  if (currentVideoOptionIdx + 1 < currentVideoOptions.length) {
    currentVideoOptionIdx += 1;
    if (els.videoSourceSelect) els.videoSourceSelect.value = String(currentVideoOptionIdx);
    const nextOpt = currentVideoOptions[currentVideoOptionIdx];
    useProxyForVideo = !((currentVideoItem?.kind === "tv" || currentVideoItem?.kind === "iptv") && nextOpt?.url?.startsWith("https://"));
    els.videoDirectFallbackBtn.textContent = useProxyForVideo ? "Probar sin proxy" : "Probar con proxy";
    triedProxyForCurrentOption = false;
    loadCurrentVideoOption(false);
    return;
  }

  showVideoStatus(errorMessage, true);
}

export function playVideo(item) {
  if (currentAudioItem) stopAudio();
  saveCurrentVideoProgress(true);
  cleanupVideoEngines();

  currentVideoItem = item;
  const savedProg = item.isLive === false && item.favKey ? callbacks.getPlaybackProgress(item.favKey) : null;
  pendingResumeTime = savedProg && savedProg.time >= 5 ? Number(savedProg.time) : 0;

  currentVideoOptions = item.options && item.options.length
    ? item.options
    : [{ url: item.url, format: item.format || "m3u8", label: "Directo" }];
  currentVideoOptionIdx = 0;
  const firstOpt = currentVideoOptions[0];
  const isLocalFirst = firstOpt?.url?.startsWith("/") || firstOpt?.url?.startsWith("blob:");
  // Para canales HTTPS (TV o IPTV) o streams locales/blob probamos primero conexión directa sin proxy.
  useProxyForVideo = !isLocalFirst && !((item.kind === "tv" || item.kind === "iptv") && firstOpt?.url?.startsWith("https://"));
  triedProxyForCurrentOption = false;

  els.videoOverlay.classList.remove("hidden");
  els.videoOverlay.classList.remove("minimized");
  els.openNowPlayingBtn.style.display = "inline-flex";

  els.html5Video.classList.remove("hidden");
  els.youtubeContainer.classList.add("hidden");
  els.videoAddPlaylistBtn.classList.add("hidden");
  updateVideoExtraControls(true);

  els.videoTitle.textContent = item.name;
  els.videoSubtitle.textContent = item.subtitle || "";
  els.videoLiveBadge.classList.toggle("hidden", item.isLive === false);
  els.videoDirectFallbackBtn.textContent = useProxyForVideo ? "Probar sin proxy" : "Probar con proxy";

  if (currentVideoOptions.length > 1) {
    els.videoSourceSelect.classList.remove("hidden");
    els.videoSourceSelect.innerHTML = currentVideoOptions
      .map((o, idx) => `<option value="${idx}">${o.label || `Señal ${idx + 1}`}</option>`)
      .join("");
  } else {
    els.videoSourceSelect.classList.add("hidden");
  }

  updateFavButton(els.videoFavBtn, callbacks.isFavorite(item.favKey));
  callbacks.addRecent(item);
  renderAudioQueueDrawer();
  callbacks.onPlaybackChange(item);
  if (tvSsActive) syncTvScreensaverMedia();

  loadCurrentVideoOption(false);
}

async function loadCurrentVideoOption(keepRetryFlag = false) {
  cleanupVideoEngines();
  if (!keepRetryFlag) triedProxyForCurrentOption = false;
  const opt = currentVideoOptions[currentVideoOptionIdx];
  const loadingItem = currentVideoItem;
  if (!opt || !opt.url) {
    showVideoStatus("No hay ninguna señal disponible para este canal.", true);
    return;
  }

  const rawUrl = opt.url;
  const lower = rawUrl.toLowerCase();
  const fmt = (opt.format || "").toLowerCase();

  // Canales con emisión oficial protegida en web (Atresplayer, Mitele, RTVE Play)
  if (fmt === "web") {
    showVideoStatus(
      `${loadingItem?.name || "Esta cadena"} emite su señal en directo protegida en su plataforma oficial.`,
      false,
      { webUrl: rawUrl, webOnly: true }
    );
    return;
  }

  showVideoStatus("Conectando con la señal...", false);

  const isLocalOrBlob = rawUrl.startsWith("/") || rawUrl.startsWith("blob:");
  const playUrl = (useProxyForVideo && !isLocalOrBlob) ? proxyUrl(rawUrl) : rawUrl;

  const isHls = fmt === "m3u8" || lower.includes(".m3u8");
  const isTs = fmt === "ts" || (lower.endsWith(".ts") && !isHls);
  const isSmartTv = isSmartTvBrowser();
  const isAppleTouch = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const supportsNativeHls = !!els.html5Video.canPlayType("application/vnd.apple.mpegurl");

  els.html5Video.preload = "auto";

  const hideSoonIfPlaying = () => {
    clearBufferingOverlayTimer();
    hideVideoStatus();
  };

  const applyPendingResume = () => {
    if (pendingResumeTime >= 5 && currentVideoItem === loadingItem && currentVideoItem?.isLive === false) {
      const dur = els.html5Video.duration;
      if (!Number.isFinite(dur) || pendingResumeTime < dur - 12) {
        const targetT = pendingResumeTime;
        pendingResumeTime = 0;
        try {
          els.html5Video.currentTime = targetT;
          callbacks.toast(`⏩ Reanudando desde ${formatTime(targetT)}`);
        } catch (_) {}
      } else {
        pendingResumeTime = 0;
      }
    }
  };

  els.html5Video.onloadedmetadata = () => {
    applyPendingResume();
    if (currentVideoItem?.isLive === false) applyVideoSpeed(currentVideoSpeed);
    else applyVideoSpeed(1);
  };
  els.html5Video.onplaying = () => {
    hideSoonIfPlaying();
    applyPendingResume();
    if (currentVideoItem?.isLive === false) applyVideoSpeed(currentVideoSpeed);
    callbacks.onPlaybackChange(currentVideoItem);
  };
  els.html5Video.oncanplay = () => {
    hideSoonIfPlaying();
    applyPendingResume();
  };
  els.html5Video.onpause = () => {
    saveCurrentVideoProgress(true);
    callbacks.onPlaybackChange(currentVideoItem);
  };
  els.html5Video.onended = () => {
    if (currentVideoItem !== loadingItem) return;
    if (currentVideoItem?.isLive === false && currentVideoItem.favKey) {
      markEpisodeWatched(currentVideoItem.favKey);
    }
    if (Array.isArray(currentVideoItem?.episodeQueue) && currentVideoItem.episodeIndex + 1 < currentVideoItem.episodeQueue.length) {
      callbacks.toast("⏭ Reproduciendo siguiente episodio...");
      playNextVideoEpisode(true);
    }
  };
  els.html5Video.ontimeupdate = () => {
    if (bufferingOverlayTimer || !els.videoStatusOverlay.classList.contains("hidden")) {
      if (els.html5Video.readyState >= 3) hideSoonIfPlaying();
    }
    saveCurrentVideoProgress(false);
  };
  els.html5Video.onwaiting = () => {
    if (currentVideoItem !== loadingItem || els.html5Video.readyState >= 3) return;
    if (bufferingOverlayTimer) return;
    // Esperar 750ms antes de mostrar el overlay para no parpadear en micro-ajustes de búfer
    bufferingOverlayTimer = setTimeout(() => {
      bufferingOverlayTimer = null;
      if (currentVideoItem === loadingItem && els.html5Video.readyState < 3 && !els.html5Video.paused) {
        showVideoStatus("Almacenando búfer...", false);
      }
    }, 750);
  };

  // En iOS o Smart TVs (Samsung Tizen / LG webOS) con HLS nativo por hardware,
  // usar el decodificador nativo evita sobrecarga de CPU y cortes.
  if (isHls && (isAppleTouch || isSmartTv) && supportsNativeHls) {
    els.html5Video.src = playUrl;
    els.html5Video.onerror = () => {
      if (isSmartTv) {
        // Si el nativo de la TV falla con esta señal, probar HLS.js en modo TV fluido
        startHlsJsVideo(playUrl, loadingItem, true);
      } else {
        tryNextVideoFallback(loadingItem, "No se pudo cargar esta señal HLS en iOS.");
      }
    };
    els.html5Video.play().catch(() => {});
    return;
  }

  if (isHls) {
    await startHlsJsVideo(playUrl, loadingItem, isSmartTv);
    return;
  }

  if (isTs) {
    const mpegts = await ensureMpegtsLib();
    if (currentVideoItem !== loadingItem) return;
    if (mpegts && mpegts.isSupported()) {
      let tsReconnects = 0;
      const startTsStream = () => {
        if (currentVideoItem !== loadingItem) return;
        if (mpegtsInstance) {
          try {
            mpegtsInstance.pause();
            mpegtsInstance.unload();
            mpegtsInstance.detachMediaElement();
            mpegtsInstance.destroy();
          } catch (_) {}
          mpegtsInstance = null;
        }
        mpegtsInstance = mpegts.createPlayer(
          {
            type: "mpegts",
            isLive: currentVideoItem?.isLive !== false,
            url: playUrl,
            hasAudio: true,
            hasVideo: true,
          },
          {
            enableWorker: !isSmartTv,
            enableStashBuffer: true,
            stashInitialSize: isSmartTv ? 1024 * 1024 : 512 * 1024,
            lazyLoad: false,
            autoCleanupSourceBuffer: true,
            autoCleanupMaxBackwardDuration: 25,
            autoCleanupMinBackwardDuration: 12,
            liveBufferLatencyChasing: currentVideoItem?.isLive !== false,
            liveBufferLatencyMaxLatency: 8.5,
            liveBufferLatencyMinRemain: 2.5,
            liveSync: false,
            fixAudioTimestampGap: true,
          }
        );
        mpegtsInstance.attachMediaElement(els.html5Video);
        mpegtsInstance.load();
        mpegtsInstance.play().catch(() => {});
        mpegtsInstance.on(mpegts.Events.ERROR, () => {
          if (currentVideoItem !== loadingItem) return;
          if (tsReconnects < 2 && els.html5Video.currentTime > 1) {
            tsReconnects++;
            setTimeout(startTsStream, 900 * tsReconnects);
            return;
          }
          tryNextVideoFallback(loadingItem, "Error al reproducir stream MPEG-TS.");
        });
      };
      startTsStream();
      setTimeout(() => {
        if (currentVideoItem === loadingItem && !els.html5Video.paused) hideVideoStatus();
      }, 2500);
      return;
    }
  }

  els.html5Video.src = playUrl;
  els.html5Video.onerror = () => {
    tryNextVideoFallback(loadingItem, "No se pudo reproducir este formato o la señal no responde.");
  };
  els.html5Video.play().catch((err) => {
    if (err && err.name === "NotAllowedError" && currentVideoItem === loadingItem && !els.html5Video.muted) {
      els.html5Video.muted = true;
      els.html5Video.play().then(() => {
        callbacks.toast?.("🔇 Vídeo iniciado sin audio (toca para activar sonido)");
      }).catch(() => {});
    }
  });
}

async function startHlsJsVideo(playUrl, loadingItem, isSmartTv) {
  const Hls = await ensureHlsLib();
  if (currentVideoItem !== loadingItem) return;
  if (!Hls || !Hls.isSupported()) {
    els.html5Video.src = playUrl;
    els.html5Video.onerror = () => {
      tryNextVideoFallback(loadingItem, "Tu navegador no soporta esta señal HLS.");
    };
    els.html5Video.play().catch(() => {});
    return;
  }

  if (hlsVideoInstance) {
    hlsVideoInstance.destroy();
    hlsVideoInstance = null;
  }

  let mediaRecoveryCount = 0;
  let networkRecoveryCount = 0;
  let lastRecoveryAt = 0;
  const isIptv = loadingItem?.kind === "iptv";

  hlsVideoInstance = new Hls({
    enableWorker: !isSmartTv,
    lowLatencyMode: false,
    liveSyncDurationCount: isSmartTv ? 5 : isIptv ? 4 : 3,
    liveMaxLatencyDurationCount: 15,
    maxBufferLength: isSmartTv ? 32 : 45,
    maxMaxBufferLength: isSmartTv ? 64 : 90,
    backBufferLength: isSmartTv ? 10 : 20,
    maxBufferSize: isSmartTv ? 45 * 1000 * 1000 : 90 * 1000 * 1000,
    capLevelToPlayerSize: true,
    abrEwmaDefaultEstimate: isSmartTv ? 1500000 : 3500000,
    abrEwmaFastLive: 3.0,
    abrEwmaSlowLive: 9.0,
    maxBufferHole: 1.5,
    nudgeOffset: 0.25,
    nudgeMaxRetry: 10,
    highBufferWatchdogPeriod: 3,
    startFragPrefetch: true,
    manifestLoadingTimeOut: 20000,
    manifestLoadingMaxRetry: 5,
    manifestLoadingRetryDelay: 750,
    levelLoadingTimeOut: 20000,
    levelLoadingMaxRetry: 5,
    levelLoadingRetryDelay: 750,
    fragLoadingTimeOut: 30000,
    fragLoadingMaxRetry: 6,
    fragLoadingRetryDelay: 600,
  });
  hlsVideoInstance.loadSource(playUrl);
  hlsVideoInstance.attachMedia(els.html5Video);
  hlsVideoInstance.on(Hls.Events.MANIFEST_PARSED, () => {
    clearBufferingOverlayTimer();
    hideVideoStatus();
    if (currentVideoItem === loadingItem) syncHlsTrackSelectors(hlsVideoInstance);
    els.html5Video.play().catch(() => {});
  });
  hlsVideoInstance.on(Hls.Events.AUDIO_TRACKS_UPDATED, () => {
    if (currentVideoItem === loadingItem) syncHlsTrackSelectors(hlsVideoInstance);
  });
  hlsVideoInstance.on(Hls.Events.SUBTITLE_TRACKS_UPDATED, () => {
    if (currentVideoItem === loadingItem) syncHlsTrackSelectors(hlsVideoInstance);
  });
  hlsVideoInstance.on(Hls.Events.ERROR, (_, data) => {
    if (currentVideoItem !== loadingItem || !hlsVideoInstance) return;

    // Recuperación proactiva ante micro-cortes de búfer sin interrumpir el reproductor
    if (!data.fatal) {
      if (data.details === Hls.ErrorDetails.BUFFER_STALLED_ERROR) {
        const v = els.html5Video;
        const buffered = v.buffered;
        const nowT = v.currentTime || 0;
        for (let i = 0; i < buffered.length; i++) {
          if (buffered.start(i) > nowT && buffered.start(i) - nowT < 4) {
            v.currentTime = buffered.start(i) + 0.05;
            break;
          }
        }
        hlsVideoInstance.startLoad();
      }
      return;
    }

    const nowMs = Date.now();
    if (data.type === Hls.ErrorTypes.MEDIA_ERROR && mediaRecoveryCount < 3) {
      mediaRecoveryCount++;
      lastRecoveryAt = nowMs;
      hlsVideoInstance.recoverMediaError();
      return;
    }
    if (
      data.type === Hls.ErrorTypes.NETWORK_ERROR &&
      networkRecoveryCount < 4 &&
      els.html5Video.currentTime > 1 &&
      nowMs - lastRecoveryAt > 1000
    ) {
      networkRecoveryCount++;
      lastRecoveryAt = nowMs;
      setTimeout(() => {
        if (currentVideoItem === loadingItem && hlsVideoInstance) {
          hlsVideoInstance.startLoad();
        }
      }, 600);
      return;
    }
    const msg =
      data.type === Hls.ErrorTypes.NETWORK_ERROR
        ? "No se pudo cargar esta señal (puede estar geo-bloqueada o caída)."
        : "Error reproduciendo el stream HLS.";
    tryNextVideoFallback(loadingItem, msg);
  });
}

// ---------------------------------------------------------------------------
// YOUTUBE (MODO VÍDEO)
// ---------------------------------------------------------------------------

export function playYouTube(video) {
  if (currentAudioItem) stopAudio();
  saveCurrentVideoProgress(true);
  pendingResumeTime = 0;
  cleanupVideoEngines();
  updateVideoExtraControls(false);

  const item = {
    favKey: `yt:${video.videoId}`,
    kind: "youtube",
    videoId: video.videoId,
    name: video.title,
    subtitle: `${video.channel || "YouTube"}${video.duration ? ` · ${video.duration}` : ""}`,
    thumbnail: video.thumbnail,
    isLive: !!video.isLive,
  };

  currentVideoItem = item;
  els.videoOverlay.classList.remove("hidden");
  els.videoOverlay.classList.remove("minimized");
  els.openNowPlayingBtn.style.display = "inline-flex";

  els.html5Video.classList.add("hidden");
  els.youtubeContainer.classList.remove("hidden");
  els.videoSourceSelect.classList.add("hidden");
  els.videoAddPlaylistBtn.classList.remove("hidden");
  hideVideoStatus();

  els.videoTitle.textContent = item.name;
  els.videoSubtitle.textContent = item.subtitle;
  els.videoLiveBadge.classList.toggle("hidden", !item.isLive);

  const embedUrl = `https://www.youtube-nocookie.com/embed/${encodeURIComponent(video.videoId)}?autoplay=1&playsinline=1&rel=0&modestbranding=1&iv_load_policy=3&enablejsapi=1`;
  els.youtubeContainer.innerHTML = `
    <iframe
      src="${embedUrl}"
      title="${item.name.replace(/"/g, "&quot;")}"
      allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
      allowfullscreen
    ></iframe>
  `;

  updateFavButton(els.videoFavBtn, callbacks.isFavorite(item.favKey));
  callbacks.addRecent(item);
  renderAudioQueueDrawer();
  callbacks.onPlaybackChange(item);
  if (tvSsActive) syncTvScreensaverMedia();
}

export function getActiveItem() {
  return currentVideoItem || currentAudioItem;
}

export function getAudioPlaybackState() {
  return {
    item: currentAudioItem,
    mode: currentAudioMode,
    status: audioPlaybackStatus,
    isLoading: audioPlaybackStatus === "loading",
    isPaused: audioPlaybackStatus === "paused" || audioPlaybackStatus === "idle",
    shuffle: ytShuffle,
    repeat: ytRepeat,
    queueLength: ytAudioQueue.length,
    sleepLabel: getSleepLabelShort(),
  };
}

export function getFullPlaybackSnapshot() {
  const active = currentVideoItem || currentAudioItem;
  const vol = parseFloat(els.audioVolume?.value ?? "0.9") || 0.9;
  if (currentVideoItem) {
    const isYtVideo = currentVideoItem.kind === "youtube";
    const ytIframe = isYtVideo ? els.youtubeContainer?.querySelector("iframe") : null;
    const isPlaying = isYtVideo
      ? Boolean(ytIframe && ytIframe.dataset.ytPaused !== "1")
      : Boolean(els.html5Video && !els.html5Video.paused);
    return {
      title: currentVideoItem.name || "Reproduciendo vídeo",
      subtitle: currentVideoItem.subtitle || "",
      mode: "video",
      status: isPlaying ? "playing" : "paused",
      volume: els.html5Video ? els.html5Video.volume : vol,
      muted: Boolean(els.html5Video?.muted),
    };
  }
  const ytMuted = Boolean(currentAudioMode === "music" && musicEngine === "yt" && ytAudioPlayer && ytAudioReady && ytAudioPlayer.isMuted?.());
  return {
    title: active?.name || "",
    subtitle: active?.subtitle || "",
    mode: currentAudioMode || "",
    status: audioPlaybackStatus || "idle",
    volume: vol,
    muted: Boolean(els.html5Audio?.muted || ytMuted),
  };
}

export function seekRelative(deltaSec) {
  if (currentVideoItem && els.html5Video && !els.html5Video.classList.contains("hidden")) {
    try {
      const next = Math.max(0, (els.html5Video.currentTime || 0) + deltaSec);
      els.html5Video.currentTime = next;
    } catch (_) {}
    return;
  }
  if (currentAudioMode === "music") {
    if (musicEngine === "html5") {
      try {
        els.html5Audio.currentTime = Math.max(0, (els.html5Audio.currentTime || 0) + deltaSec);
      } catch (_) {}
    } else if (ytAudioPlayer && ytAudioReady) {
      try {
        ytAudioPlayer.seekTo(Math.max(0, (ytAudioPlayer.getCurrentTime() || 0) + deltaSec), true);
      } catch (_) {}
    }
  }
}

export function setVolumeDirect(level01) {
  const next = Math.max(0, Math.min(1, Number((Number(level01) || 0).toFixed(2))));
  if (els.html5Audio) els.html5Audio.muted = false;
  if (ytAudioPlayer && ytAudioReady) {
    try {
      if (ytAudioPlayer.isMuted?.()) ytAudioPlayer.unMute();
      ytAudioPlayer.setVolume(Math.round(next * 100));
    } catch (_) {}
  }
  if (els.audioVolume) {
    els.audioVolume.value = String(next);
    els.audioVolume.dispatchEvent(new Event("input"));
  }
  if (els.html5Video) {
    els.html5Video.muted = false;
    els.html5Video.volume = next;
  }
  return next;
}

export function adjustVolume(delta) {
  const cur = parseFloat(els.audioVolume?.value ?? "0.9") || 0.9;
  return setVolumeDirect(cur + delta);
}

export function toggleMute() {
  if (els.html5Video && currentVideoItem) {
    els.html5Video.muted = !els.html5Video.muted;
    return els.html5Video.muted;
  }
  if (currentAudioMode === "music" && musicEngine === "yt" && ytAudioPlayer && ytAudioReady) {
    try {
      const nextMuted = !ytAudioPlayer.isMuted();
      if (nextMuted) ytAudioPlayer.mute();
      else ytAudioPlayer.unMute();
      els.html5Audio.muted = nextMuted;
      return nextMuted;
    } catch (_) {}
  }
  els.html5Audio.muted = !els.html5Audio.muted;
  return els.html5Audio.muted;
}

export function toggleAudioPlayPause() {
  els.audioPlayPauseBtn?.click();
}

export function nextAudioTrack() {
  if (currentAudioMode === "music") playNextAudioTrack(false);
}

export function prevAudioTrack() {
  if (currentAudioMode === "music") playPrevAudioTrack();
}

export function toggleAudioShuffle() {
  els.audioShuffleBtn?.click();
}

export function toggleAudioRepeat() {
  els.audioRepeatBtn?.click();
}

export function retryCurrentRadio() {
  els.audioRetryBtn?.click();
}
