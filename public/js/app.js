import {
  initPlayer,
  playRadio,
  playAudioTrack,
  playVideo,
  playYouTube,
  stopVideo,
  stopAudio,
  getActiveItem,
  toggleAudioPlayPause,
  nextAudioTrack,
  prevAudioTrack,
  seekRelative,
  adjustVolume,
  setVolumeDirect,
  toggleMute,
  getFullPlaybackSnapshot,
  toggleAudioShuffle,
  toggleAudioRepeat,
  retryCurrentRadio,
  cycleSleepTimer,
  setTvMusicScreensaverActive,
} from "./player.js?v=9";
import { initRadios, renderRadios } from "./radios.js?v=7";
import { initTv, renderTv } from "./tv.js?v=8";
import { initIptv, refreshIptvProfiles, openIptvByShareCode } from "./iptv.js?v=11";
import { initSearch, performSearch, renderResults } from "./search.js?v=12";
import { initNews, setNewsFilter, stopNewsSpeech } from "./news.js?v=1";
import { initMobileMediaView, handleMobileMediaCommand, refreshRemoteMediaList } from "./mobile-media.js?v=2";
import { initPlaylists, renderPlaylists, openAddToPlaylistModal, fetchPlaylists, openPlaylistById, getAllPlaylists } from "./playlists.js?v=18";
import { initMobileExperience, renderQrSvg } from "./mobile.js?v=3";
import { initTvRemote, triggerRemoteBack, triggerRemoteDirection, triggerRemoteOk, isSmartTvUserAgent } from "./tv-remote.js?v=5";
import { initCarMode } from "./car-mode.js?v=15";
import { initRemoteControl } from "./remote.js?v=11";
import {
  createWakeWordController,
  isVoiceSupported,
  normalizeVoice,
  getWakeWord,
  setWakeWord,
  findTrackInPlaylists,
} from "./voice.js?v=8";
import {
  installAuthFetchInterceptor,
  getAccessToken,
  setAccessToken,
  getSyncKey,
  generateSyncKey,
  linkSyncKey,
  unlinkSyncKey,
  pullCloudSyncProfile,
  pushCloudSyncProfile,
  getSyncIncludeIptv,
  setSyncIncludeIptv,
  getDisplayName,
  setDisplayName,
  getJoinedUnlistedIds,
  setJoinedUnlistedIds,
  getPlaybackProgress,
  savePlaybackProgress,
  getPlaybackProgressMap,
  setPlaybackProgressMap,
  mergePlaybackProgress,
  mergeRecentsLists,
  getSyncTombstones,
  saveSyncTombstones,
  recordSyncDeletion,
  clearSyncDeletion,
  mergeTombstoneMaps,
  mergeWithTombstones,
} from "./sync.js?v=3";

installAuthFetchInterceptor();

let mobileCtrl = null;
let tvRemoteCtrl = null;
let carModeCtrl = null;
let remoteCtrl = null;
let globalVoiceCtrl = null;
let cachedVoiceTvChannels = [];
let cachedVoiceStations = [];

const FAV_KEY = "playweb_favorites_v1";
const RECENT_KEY = "playweb_recents_v1";
const PLAYLISTS_KEY = "playweb_playlists_v1";
const IPTV_PROFILES_KEY = "playweb_iptv_profiles_v1";

let favorites = loadStore(FAV_KEY, []);
let recents = loadStore(RECENT_KEY, []);

const els = {
  sidebar: document.getElementById("sidebar"),
  mobileMenuBtn: document.getElementById("mobileMenuBtn"),
  navItems: document.querySelectorAll(".nav-item"),
  views: document.querySelectorAll(".view"),
  favCountBadge: document.getElementById("favCountBadge"),
  favoritesGrid: document.getElementById("favoritesGrid"),
  homeContinueBlock: document.getElementById("homeContinueBlock"),
  homeContinueGrid: document.getElementById("homeContinueGrid"),
  homeFavQuickBlock: document.getElementById("homeFavQuickBlock"),
  homeFavQuickGrid: document.getElementById("homeFavQuickGrid"),
  homeRecentsBlock: document.getElementById("homeRecentsBlock"),
  homeRecentsGrid: document.getElementById("homeRecentsGrid"),
  clearRecentsBtn: document.getElementById("clearRecentsBtn"),
  settingsMenuBtnTop: document.getElementById("settingsMenuBtnTop"),
  settingsMenuDropdown: document.getElementById("settingsMenuDropdown"),
  themeCycleBtnTop: document.getElementById("themeCycleBtnTop"),
  mobileThemeBtn: document.getElementById("mobileThemeBtn"),
  globalSearchForm: document.getElementById("globalSearchForm"),
  globalSearchInput: document.getElementById("globalSearchInput"),
  toastContainer: document.getElementById("toastContainer"),
  serverStatusText: document.getElementById("serverStatusText"),
  serverStatusDot: document.getElementById("serverStatusDot"),
  serverWakeBanner: document.getElementById("serverWakeBanner"),
  serverWakeText: document.getElementById("serverWakeText"),
  backupBtnTop: document.getElementById("backupBtnTop"),
  mobileBackupBtn: document.getElementById("mobileBackupBtn"),
  backupModal: document.getElementById("backupModal"),
  closeBackupModalBtn: document.getElementById("closeBackupModalBtn"),
  exportBackupBtn: document.getElementById("exportBackupBtn"),
  importBackupInput: document.getElementById("importBackupInput"),

  // Modal sincronizar dispositivos
  syncBtnTop: document.getElementById("syncDevicesBtnTop"),
  mobileSyncBtn: document.getElementById("mobileSyncBtn"),
  syncModal: document.getElementById("syncDevicesModal"),
  closeSyncModalBtn: document.getElementById("closeSyncDevicesModalBtn"),
  syncCurrentKeyLabel: document.getElementById("syncCurrentKeyLabel"),
  syncKeyQrContainer: document.getElementById("syncKeyQrContainer"),
  generateSyncKeyBtn: document.getElementById("generateSyncKeyBtn"),
  copySyncKeyBtn: document.getElementById("copySyncKeyBtn"),
  unlinkSyncKeyBtn: document.getElementById("unlinkSyncKeyBtn"),
  syncIncludeIptvCheck: document.getElementById("syncIncludeIptvCheck"),
  joinSyncKeyForm: document.getElementById("joinSyncKeyForm"),
  joinSyncKeyInput: document.getElementById("joinSyncKeyInput"),

  // Acceso privado e invitación amigos
  accessSessionBtnTop: document.getElementById("accessSessionBtnTop"),
  mobileAccessBtn: document.getElementById("mobileAccessBtn"),
  accessSessionModal: document.getElementById("accessSessionModal"),
  closeAccessSessionModalBtn: document.getElementById("closeAccessSessionModalBtn"),
  inviteLinkGenForm: document.getElementById("inviteLinkGenForm"),
  inviteCodeGenInput: document.getElementById("inviteCodeGenInput"),
  inviteLinkResultBox: document.getElementById("inviteLinkResultBox"),
  inviteLinkQrContainer: document.getElementById("inviteLinkQrContainer"),
  inviteLinkUrlText: document.getElementById("inviteLinkUrlText"),
  copyInviteLinkBtn: document.getElementById("copyInviteLinkBtn"),
  accessLogoutBtn: document.getElementById("accessLogoutBtn"),
  accessGateOverlay: document.getElementById("accessGateOverlay"),
  accessGateForm: document.getElementById("accessGateForm"),
  accessGateCodeInput: document.getElementById("accessGateCodeInput"),
  accessGateError: document.getElementById("accessGateError"),
  accessGateSubmitBtn: document.getElementById("accessGateSubmitBtn"),
};

function loadStore(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function saveStore(key, val) {
  try {
    localStorage.setItem(key, JSON.stringify(val));
  } catch (_) {}
}

export function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const THEME_KEY = "playweb_theme_v1";
const THEME_MODES = [
  { id: "dark", topLabel: "🎨 Tema: Oscuro", mobileLabel: "🌙 Oscuro", toast: "Tema oscuro" },
  { id: "light", topLabel: "☀️ Tema: Claro", mobileLabel: "☀️ Claro", toast: "Tema claro" },
  { id: "oled", topLabel: "🖤 Tema: Negro OLED", mobileLabel: "🖤 OLED", toast: "Tema Negro OLED" },
];

function applyTheme(themeId) {
  const mode = THEME_MODES.find((t) => t.id === themeId) || THEME_MODES[0];
  if (mode.id === "dark") {
    delete document.documentElement.dataset.theme;
  } else {
    document.documentElement.dataset.theme = mode.id;
  }
  try { localStorage.setItem(THEME_KEY, mode.id); } catch (_) {}
  if (els.themeCycleBtnTop) els.themeCycleBtnTop.textContent = mode.topLabel;
  if (els.mobileThemeBtn) els.mobileThemeBtn.textContent = mode.mobileLabel;
  return mode;
}

function getCurrentThemeId() {
  try {
    const saved = localStorage.getItem(THEME_KEY) || "dark";
    return THEME_MODES.some((t) => t.id === saved) ? saved : "dark";
  } catch (_) {
    return "dark";
  }
}

applyTheme(getCurrentThemeId());

export function renderSkeletonCards(container, count = 8, variant = "card") {
  if (!container) return;
  const n = Math.max(1, Math.min(24, count || 8));
  if (variant === "row") {
    container.innerHTML = `<div class="song-list">${Array.from({ length: n }, () => '<div class="skeleton-block" style="height:62px;border-radius:12px;"></div>').join("")}</div>`;
    return;
  }
  container.innerHTML = Array.from(
    { length: n },
    () => `
      <div class="media-card skeleton-card" aria-hidden="true">
        <div class="skeleton-block" style="height:54px;width:54px;border-radius:12px;"></div>
        <div class="skeleton-block" style="height:16px;width:78%;"></div>
        <div class="skeleton-block" style="height:12px;width:52%;"></div>
      </div>
    `
  ).join("");
}

function toast(message) {
  const el = document.createElement("div");
  el.className = "toast";
  el.textContent = message;
  els.toastContainer.appendChild(el);
  setTimeout(() => {
    el.style.opacity = "0";
    setTimeout(() => el.remove(), 220);
  }, 2600);
}

function isFavorite(favKey) {
  return favorites.some((f) => f.favKey === favKey);
}

function toggleFavorite(item) {
  const idx = favorites.findIndex((f) => f.favKey === item.favKey);
  let added = false;
  if (idx >= 0) {
    favorites.splice(idx, 1);
    recordSyncDeletion("favorites", item.favKey);
    toast("Eliminado de favoritos");
  } else {
    clearSyncDeletion("favorites", item.favKey);
    favorites.unshift({ ...item, updatedAt: Math.floor(Date.now() / 1000) });
    added = true;
    toast("Guardado en favoritos");
  }
  saveStore(FAV_KEY, favorites);
  updateFavBadge();
  renderFavorites();
  schedulePushSyncProfile();
  return added;
}

function formatResumeShort(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (h > 0) return `${h}:${m < 10 ? "0" : ""}${m}:${r < 10 ? "0" : ""}${r}`;
  return `${m}:${r < 10 ? "0" : ""}${r}`;
}

function addRecent(item) {
  const stamped = { ...item, playedAt: Math.floor(Date.now() / 1000) };
  recents = recents.filter((r) => r.favKey !== item.favKey);
  recents.unshift(stamped);
  if (recents.length > 12) recents = recents.slice(0, 12);
  saveStore(RECENT_KEY, recents);
  renderRecents();
  schedulePushSyncProfile();
}

function updateFavBadge() {
  els.favCountBadge.textContent = String(favorites.length);
  if (mobileCtrl) mobileCtrl.syncBadges({ favCount: favorites.length });
}

function playSavedItem(item) {
  if (item.kind === "radio") {
    playRadio(item);
  } else if (item.kind === "music") {
    playAudioTrack({
      videoId: item.videoId,
      title: item.name,
      channel: item.channel || item.subtitle,
      duration: item.duration || "",
      thumbnail: item.thumbnail,
    });
  } else if (item.kind === "youtube") {
    playYouTube({
      videoId: item.videoId,
      title: item.name,
      channel: item.subtitle,
      thumbnail: item.thumbnail,
      isLive: item.isLive,
    });
  } else {
    playVideo(item);
  }
}

function renderSavedCards(container, list, allowRemoveFav = false) {
  if (!list.length) {
    container.innerHTML = `<div class="empty-state"><h3>Aún no hay elementos aquí</h3><p>Pulsa la estrella ☆ en cualquier emisora, canal de TV o vídeo para guardarlo.</p></div>`;
    return;
  }

  const progMap = getPlaybackProgressMap();
  container.innerHTML = list
    .map((item, idx) => {
      const icon = item.kind === "radio" ? "📻" : item.kind === "music" ? "🎵" : item.kind === "youtube" ? "🎬" : item.kind === "iptv" ? "📡" : "📺";
      const thumb = item.thumbnail || item.logo || "";
      const avatar = thumb
        ? `<img src="${escapeHtml(thumb)}" alt="" loading="lazy" onerror="this.remove()" />`
        : icon;
      const prog = item.favKey ? progMap[item.favKey] : null;
      const resumeBadge = prog && prog.time >= 5 ? ` · ⏩ ${formatResumeShort(prog.time)}` : "";
      const pct = prog && prog.time >= 5 && prog.duration > 0
        ? Math.max(3, Math.min(100, Math.round((prog.time / prog.duration) * 100)))
        : 0;
      const progressBarHtml = pct
        ? `<div class="card-progress-track"><div class="card-progress-fill" style="width:${pct}%"></div></div>`
        : "";
      return `
        <div class="media-card" data-idx="${idx}">
          ${allowRemoveFav ? `<button class="card-fav active" data-remove="${idx}" title="Quitar de favoritos">★</button>` : ""}
          <div class="card-top">
            <div class="station-avatar" style="background:${item.color || "#334155"}">${avatar}</div>
            <div style="min-width:0;flex:1;">
              <div class="card-title">${escapeHtml(item.name)}</div>
              <div class="card-sub">${escapeHtml((item.subtitle || item.groupName || item.kind) + resumeBadge)}</div>
            </div>
          </div>
          ${progressBarHtml}
          ${
            item.videoId
              ? `<div class="video-card-actions"><button class="btn-mini primary" data-play="${idx}">▶ Reproducir</button><button class="btn-mini" data-addpl="${idx}">+ Lista</button></div>`
              : ""
          }
        </div>
      `;
    })
    .join("");

  container.onclick = (e) => {
    const rem = e.target.closest("[data-remove]");
    if (rem) {
      e.stopPropagation();
      const it = list[parseInt(rem.dataset.remove, 10)];
      if (it) toggleFavorite(it);
      return;
    }
    const addPl = e.target.closest("[data-addpl]");
    if (addPl) {
      e.stopPropagation();
      const it = list[parseInt(addPl.dataset.addpl, 10)];
      if (it && it.videoId) {
        openAddToPlaylistModal({
          videoId: it.videoId,
          title: it.name,
          channel: it.channel || it.subtitle || "",
          duration: it.duration || "",
          thumbnail: it.thumbnail || "",
          audioOnly: it.kind === "music",
        });
      }
      return;
    }
    const card = e.target.closest(".media-card");
    if (!card) return;
    const it = list[parseInt(card.dataset.idx, 10)];
    if (it) playSavedItem(it);
  };
}

function renderHomeContinueAndFavs() {
  if (els.homeContinueBlock && els.homeContinueGrid) {
    const progMap = getPlaybackProgressMap();
    const inProgress = recents
      .filter((item) => {
        const prog = item.favKey ? progMap[item.favKey] : null;
        if (!prog || prog.time < 5) return false;
        if (prog.duration > 30 && prog.time / prog.duration >= 0.95) return false;
        return true;
      })
      .slice(0, 6);
    els.homeContinueBlock.style.display = inProgress.length ? "block" : "none";
    if (inProgress.length) renderSavedCards(els.homeContinueGrid, inProgress, false);
  }
  if (els.homeFavQuickBlock && els.homeFavQuickGrid) {
    const quickFavs = favorites.slice(0, 6);
    els.homeFavQuickBlock.style.display = quickFavs.length ? "block" : "none";
    if (quickFavs.length) renderSavedCards(els.homeFavQuickGrid, quickFavs, false);
  }
}

function renderFavorites() {
  renderSavedCards(els.favoritesGrid, favorites, true);
  renderHomeContinueAndFavs();
}

function renderRecents() {
  renderHomeContinueAndFavs();
  if (!recents.length) {
    els.homeRecentsBlock.style.display = "none";
    return;
  }
  els.homeRecentsBlock.style.display = "block";
  renderSavedCards(els.homeRecentsGrid, recents.slice(0, 6), false);
}

const initializedViews = {
  radios: false,
  tv: false,
  iptv: false,
  news: false,
  "mobile-media": false,
};

function ensureViewInitialized(viewName) {
  if (viewName === "radios" && !initializedViews.radios) {
    initializedViews.radios = true;
    initRadios(appCtx);
  } else if (viewName === "tv" && !initializedViews.tv) {
    initializedViews.tv = true;
    initTv(appCtx);
  } else if (viewName === "iptv" && !initializedViews.iptv) {
    initializedViews.iptv = true;
    initIptv(appCtx);
  } else if (viewName === "news" && !initializedViews.news) {
    initializedViews.news = true;
    initNews(appCtx);
  } else if (viewName === "mobile-media" && !initializedViews["mobile-media"]) {
    initializedViews["mobile-media"] = true;
    initMobileMediaView(appCtx, remoteCtrl);
  }
}

function switchView(viewName) {
  els.navItems.forEach((btn) => btn.classList.toggle("active", btn.dataset.view === viewName));
  els.views.forEach((v) => v.classList.toggle("active", v.id === `view-${viewName}`));
  els.sidebar.classList.remove("open");
  if (mobileCtrl) mobileCtrl.syncActiveView(viewName);
  ensureViewInitialized(viewName);
  if (viewName === "favorites") renderFavorites();
  if (viewName === "playlists") {
    renderPlaylists();
    fetchPlaylists({ silent: true });
  }
  if (viewName === "home") renderRecents();
  if (viewName === "mobile-media") refreshRemoteMediaList();
  window.scrollTo({ top: 0 });
  requestAnimationFrame(syncStickyHeaderMetrics);
}

let pushSyncTimer = null;
let lastCloudIptvBackup = null;

function buildCloudSyncPayload({
  favs = favorites,
  privatePl = loadStore(PLAYLISTS_KEY, []),
  iptvList = null,
  tombstones = getSyncTombstones(),
  joinedUnlistedIds = getJoinedUnlistedIds(),
  displayName = getDisplayName(),
  recentsList = recents,
  playbackProgress = getPlaybackProgressMap(),
} = {}) {
  const includeIptv = getSyncIncludeIptv();
  const effectiveIptv = includeIptv
    ? (Array.isArray(iptvList) ? iptvList : loadStore(IPTV_PROFILES_KEY, []))
    : (Array.isArray(lastCloudIptvBackup) ? lastCloudIptvBackup : []);
  return {
    favorites: favs,
    privatePlaylists: privatePl,
    iptvProfiles: effectiveIptv,
    tombstones,
    joinedUnlistedIds,
    displayName,
    recents: Array.isArray(recentsList) ? recentsList.slice(0, 12) : [],
    playbackProgress,
  };
}

function schedulePushSyncProfile() {
  if (!getSyncKey()) return;
  if (pushSyncTimer) clearTimeout(pushSyncTimer);
  pushSyncTimer = setTimeout(async () => {
    pushSyncTimer = null;
    try {
      await pushCloudSyncProfile(buildCloudSyncPayload());
    } catch (_) {}
  }, 600);
}

async function pullAndMergeSyncProfile({ pushMerged = true } = {}) {
  if (!getSyncKey()) return false;
  try {
    const cloud = await pullCloudSyncProfile();
    if (!cloud) {
      if (pushMerged) {
        await pushCloudSyncProfile(buildCloudSyncPayload());
      }
      return true;
    }

    if (Array.isArray(cloud.iptvProfiles)) {
      lastCloudIptvBackup = cloud.iptvProfiles;
    }

    const localTombs = getSyncTombstones();
    const cloudTombs = cloud.tombstones || {};
    const mergedTombs = {
      favorites: mergeTombstoneMaps(localTombs.favorites, cloudTombs.favorites),
      privatePlaylists: mergeTombstoneMaps(localTombs.privatePlaylists, cloudTombs.privatePlaylists),
      iptvProfiles: mergeTombstoneMaps(localTombs.iptvProfiles, cloudTombs.iptvProfiles),
    };
    const tombsChanged = JSON.stringify(mergedTombs) !== JSON.stringify(localTombs);
    if (tombsChanged) saveSyncTombstones(mergedTombs);

    const mergedFavs = mergeWithTombstones(favorites, cloud.favorites, mergedTombs.favorites, (f) => f?.favKey);
    const localPl = loadStore(PLAYLISTS_KEY, []);
    const mergedPl = mergeWithTombstones(localPl, cloud.privatePlaylists, mergedTombs.privatePlaylists, (p) => p?.id);

    const includeIptv = getSyncIncludeIptv();
    const localIptv = loadStore(IPTV_PROFILES_KEY, []);
    const mergedIptv = includeIptv
      ? mergeWithTombstones(localIptv, cloud.iptvProfiles, mergedTombs.iptvProfiles, (p) => p?.id)
      : localIptv;

    const localJoined = getJoinedUnlistedIds();
    const mergedJoined = Array.from(
      new Set([
        ...localJoined,
        ...(Array.isArray(cloud.joinedUnlistedIds) ? cloud.joinedUnlistedIds : []),
      ])
    ).slice(0, 100);
    const joinedChanged = JSON.stringify(mergedJoined) !== JSON.stringify(localJoined);
    if (joinedChanged) setJoinedUnlistedIds(mergedJoined);

    const localNick = getDisplayName();
    if (!localNick && cloud.displayName) {
      setDisplayName(cloud.displayName);
    }

    const mergedRecents = mergeRecentsLists(recents, cloud.recents, 12);
    const recentsChanged = JSON.stringify(mergedRecents) !== JSON.stringify(recents);
    const localProgress = getPlaybackProgressMap();
    const mergedProgress = mergePlaybackProgress(localProgress, cloud.playbackProgress);
    const progressChanged = JSON.stringify(mergedProgress) !== JSON.stringify(localProgress);

    const favChanged = JSON.stringify(mergedFavs) !== JSON.stringify(favorites);
    const plChanged = JSON.stringify(mergedPl) !== JSON.stringify(localPl);
    const iptvChanged = includeIptv && JSON.stringify(mergedIptv) !== JSON.stringify(localIptv);

    if (progressChanged) {
      setPlaybackProgressMap(mergedProgress);
    }
    if (recentsChanged || progressChanged) {
      if (recentsChanged) {
        recents = mergedRecents;
        saveStore(RECENT_KEY, recents);
      }
      renderRecents();
    }

    if (favChanged) {
      favorites = mergedFavs;
      saveStore(FAV_KEY, favorites);
      updateFavBadge();
      renderFavorites();
    }
    if (plChanged || joinedChanged) {
      if (plChanged) saveStore(PLAYLISTS_KEY, mergedPl);
      await fetchPlaylists({ silent: true, force: joinedChanged });
    }
    if (iptvChanged) {
      saveStore(IPTV_PROFILES_KEY, mergedIptv);
      await refreshIptvProfiles();
    }

    const cloudTombsDiffer = JSON.stringify(mergedTombs) !== JSON.stringify(cloudTombs);
    if (pushMerged && (favChanged || plChanged || iptvChanged || joinedChanged || recentsChanged || progressChanged || cloudTombsDiffer)) {
      await pushCloudSyncProfile(
        buildCloudSyncPayload({
          favs: mergedFavs,
          privatePl: mergedPl,
          iptvList: mergedIptv,
          tombstones: mergedTombs,
          joinedUnlistedIds: mergedJoined,
          displayName: getDisplayName() || cloud.displayName || "",
          recentsList: mergedRecents,
          playbackProgress: mergedProgress,
        })
      );
    }
    return true;
  } catch {
    return false;
  }
}

const appCtx = {
  escapeHtml,
  toast,
  switchView,
  isFavorite,
  getFavorites: () => favorites.slice(),
  getRecents: () => recents.slice(),
  toggleFavorite,
  addRecent,
  renderSkeletonCards,
  getActiveFavKey: () => getActiveItem()?.favKey || null,
  onLocalDataChanged: schedulePushSyncProfile,
  onCarModeToggle: (opened) => {
    if (!globalVoiceCtrl) return;
    if (opened) globalVoiceCtrl.suspend();
    else globalVoiceCtrl.resume({ silent: true });
  },
  openVoiceWakeModal: () => openVoiceWakeModalRef?.(),
};

let openVoiceWakeModalRef = null;

// Inicialización
async function bootstrap() {
  // Navegación sidebar
  els.navItems.forEach((btn) => {
    btn.addEventListener("click", () => switchView(btn.dataset.view));
  });

  // Botones con data-goto (Home)
  document.querySelectorAll("[data-goto]").forEach((el) => {
    el.addEventListener("click", () => switchView(el.dataset.goto));
  });

  // Menú móvil
  els.mobileMenuBtn.addEventListener("click", () => {
    els.sidebar.classList.toggle("open");
  });

  // Menú desplegable de Ajustes en cabecera (agrupado)
  if (els.settingsMenuBtnTop && els.settingsMenuDropdown) {
    els.settingsMenuBtnTop.addEventListener("click", (e) => {
      e.stopPropagation();
      els.settingsMenuDropdown.classList.toggle("hidden");
    });
    els.settingsMenuDropdown.addEventListener("click", (e) => {
      const btn = e.target.closest("button");
      if (btn && btn !== els.themeCycleBtnTop) {
        els.settingsMenuDropdown.classList.add("hidden");
      }
    });
    document.addEventListener("click", (e) => {
      if (!els.settingsMenuDropdown.classList.contains("hidden")) {
        if (!els.settingsMenuDropdown.contains(e.target) && e.target !== els.settingsMenuBtnTop) {
          els.settingsMenuDropdown.classList.add("hidden");
        }
      }
    });
  }

  // Selector de tema (Oscuro / Claro / Negro OLED)
  function cycleTheme() {
    const cur = getCurrentThemeId();
    const curIdx = THEME_MODES.findIndex((t) => t.id === cur);
    const next = THEME_MODES[(curIdx + 1) % THEME_MODES.length];
    applyTheme(next.id);
    toast(`🎨 ${next.toast}`);
  }
  applyTheme(getCurrentThemeId());
  if (els.themeCycleBtnTop) els.themeCycleBtnTop.addEventListener("click", cycleTheme);
  if (els.mobileThemeBtn) els.mobileThemeBtn.addEventListener("click", cycleTheme);

  // Atajos de teclado globales en escritorio
  document.addEventListener("keydown", (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (document.body.classList.contains("tv-remote-mode")) return;
    const tag = (document.activeElement?.tagName || "").toUpperCase();
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || document.activeElement?.isContentEditable) return;
    const openModal = document.querySelector(".modal-backdrop:not(.hidden), .access-gate-overlay:not(.hidden), #carModeOverlay:not(.hidden), #remoteControllerOverlay:not(.hidden)");
    if (openModal) return;

    if (e.code === "Space") {
      if (tag === "BUTTON" || tag === "A") return;
      if (!getActiveItem()) return;
      e.preventDefault();
      runAppCommand("toggle_play");
    } else if (e.key === "ArrowLeft") {
      if (!getActiveItem()) return;
      e.preventDefault();
      seekRelative(-10);
      toast("⏪ -10s");
    } else if (e.key === "ArrowRight") {
      if (!getActiveItem()) return;
      e.preventDefault();
      seekRelative(10);
      toast("⏩ +10s");
    } else if (e.key === "m" || e.key === "M") {
      if (!getActiveItem()) return;
      e.preventDefault();
      runAppCommand("mute");
    } else if (e.key === "f" || e.key === "F") {
      const videoOv = document.getElementById("videoOverlay");
      const viewport = document.getElementById("videoViewport");
      if (!videoOv || videoOv.classList.contains("hidden") || videoOv.classList.contains("minimized") || !viewport) return;
      e.preventDefault();
      if (document.fullscreenElement) {
        document.exitFullscreen().catch(() => {});
      } else if (typeof viewport.requestFullscreen === "function") {
        viewport.requestFullscreen().catch(() => {});
      }
    }
  });

  // Limpiar recientes
  els.clearRecentsBtn.addEventListener("click", () => {
    recents = [];
    saveStore(RECENT_KEY, recents);
    renderRecents();
  });

  // Búsqueda global en la barra superior
  els.globalSearchForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const q = els.globalSearchInput.value.trim();
    if (!q) return;
    switchView("search");
    performSearch(q);
  });

  // Copia de seguridad (Exportar / Importar datos locales del navegador)
  function openBackupModal() {
    if (els.backupModal) els.backupModal.classList.remove("hidden");
  }
  function closeBackupModal() {
    if (els.backupModal) els.backupModal.classList.add("hidden");
  }
  if (els.backupBtnTop) els.backupBtnTop.addEventListener("click", openBackupModal);
  if (els.mobileBackupBtn) els.mobileBackupBtn.addEventListener("click", openBackupModal);
  if (els.closeBackupModalBtn) els.closeBackupModalBtn.addEventListener("click", closeBackupModal);
  if (els.backupModal) {
    els.backupModal.addEventListener("click", (e) => {
      if (e.target === els.backupModal) closeBackupModal();
    });
  }

  if (els.exportBackupBtn) {
    els.exportBackupBtn.addEventListener("click", () => {
      const payload = {
        app: "PlayWeb",
        version: 1,
        exportedAt: new Date().toISOString(),
        favorites,
        recents,
        playlists: loadStore(PLAYLISTS_KEY, []),
        ownedPublicMirror: loadStore("playweb_owned_public_mirror_v1", []),
        iptvProfiles: loadStore(IPTV_PROFILES_KEY, []),
      };
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `playweb-backup-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      toast("Copia de seguridad descargada");
    });
  }

  if (els.importBackupInput) {
    els.importBackupInput.addEventListener("change", async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        const text = await file.text();
        const data = JSON.parse(text);
        if (Array.isArray(data.favorites)) {
          favorites = data.favorites;
          saveStore(FAV_KEY, favorites);
          updateFavBadge();
          renderFavorites();
        }
        if (Array.isArray(data.recents)) {
          recents = data.recents;
          saveStore(RECENT_KEY, recents);
          renderRecents();
        }
        if (Array.isArray(data.ownedPublicMirror)) {
          saveStore("playweb_owned_public_mirror_v1", data.ownedPublicMirror);
          localStorage.removeItem("playweb_cloud_seen_ids_v1");
        }
        if (Array.isArray(data.playlists)) {
          saveStore(PLAYLISTS_KEY, data.playlists);
          await fetchPlaylists({ force: true });
        } else if (Array.isArray(data.ownedPublicMirror)) {
          await fetchPlaylists({ force: true });
        }
        if (Array.isArray(data.iptvProfiles)) {
          saveStore(IPTV_PROFILES_KEY, data.iptvProfiles);
          await refreshIptvProfiles();
        }
        schedulePushSyncProfile();
        closeBackupModal();
        toast("Copia de seguridad restaurada correctamente");
      } catch (err) {
        toast("Archivo de copia no válido");
      } finally {
        els.importBackupInput.value = "";
      }
    });
  }

  // Modal Sincronizar Dispositivos (Clave sin registro)
  function updateSyncModalUI() {
    const key = getSyncKey();
    if (els.syncCurrentKeyLabel) {
      els.syncCurrentKeyLabel.textContent = key ? `🔑 ${key}` : "Sin vincular (solo este navegador)";
    }
    if (els.copySyncKeyBtn) els.copySyncKeyBtn.classList.toggle("hidden", !key);
    if (els.unlinkSyncKeyBtn) els.unlinkSyncKeyBtn.classList.toggle("hidden", !key);
    if (els.syncIncludeIptvCheck) {
      els.syncIncludeIptvCheck.checked = getSyncIncludeIptv();
    }
    if (els.syncKeyQrContainer) {
      if (key) {
        const syncUrl = `${window.location.origin}${window.location.pathname}?sync=${encodeURIComponent(key)}`;
        try {
          els.syncKeyQrContainer.innerHTML = renderQrSvg(syncUrl, 180);
          els.syncKeyQrContainer.classList.remove("hidden");
        } catch {
          els.syncKeyQrContainer.classList.add("hidden");
        }
      } else {
        els.syncKeyQrContainer.innerHTML = "";
        els.syncKeyQrContainer.classList.add("hidden");
      }
    }
    if (els.mobileSyncBtn) {
      els.mobileSyncBtn.textContent = key ? `🔄 Sincronizado (${key})` : "🔄 Sincronizar dispositivos";
    }
    if (els.syncBtnTop) {
      els.syncBtnTop.classList.toggle("toggle-active", Boolean(key));
      els.syncBtnTop.title = key ? `Sincronizado (${key})` : "Sincronizar dispositivos (Clave / QR)";
    }
  }

  if (els.syncIncludeIptvCheck) {
    els.syncIncludeIptvCheck.addEventListener("change", async () => {
      const enabled = Boolean(els.syncIncludeIptvCheck.checked);
      setSyncIncludeIptv(enabled);
      if (enabled && getSyncKey()) {
        await pullAndMergeSyncProfile({ pushMerged: true });
        toast("📡 Perfiles IPTV incluidos en la sincronización");
      } else if (!enabled) {
        toast("📡 Este dispositivo ya no sincronizará credenciales IPTV");
      }
    });
  }

  function openSyncModal() {
    updateSyncModalUI();
    if (els.syncModal) els.syncModal.classList.remove("hidden");
  }
  function closeSyncModal() {
    if (els.syncModal) els.syncModal.classList.add("hidden");
  }

  if (els.syncBtnTop) els.syncBtnTop.addEventListener("click", openSyncModal);
  if (els.mobileSyncBtn) els.mobileSyncBtn.addEventListener("click", openSyncModal);
  if (els.closeSyncModalBtn) els.closeSyncModalBtn.addEventListener("click", closeSyncModal);
  if (els.syncModal) {
    els.syncModal.addEventListener("click", (e) => {
      if (e.target === els.syncModal) closeSyncModal();
    });
  }

  if (els.generateSyncKeyBtn) {
    els.generateSyncKeyBtn.addEventListener("click", async () => {
      const nextKey = generateSyncKey();
      await linkSyncKey(nextKey, { claimLocalOwnership: true });
      await pullAndMergeSyncProfile({ pushMerged: true });
      await fetchPlaylists({ force: true });
      updateSyncModalUI();
      toast(`🔑 Clave creada y sincronizada: ${nextKey}`);
    });
  }

  if (els.copySyncKeyBtn) {
    els.copySyncKeyBtn.addEventListener("click", async () => {
      const k = getSyncKey();
      if (!k) return;
      try {
        await navigator.clipboard.writeText(k);
        toast(`Clave ${k} copiada`);
      } catch {
        toast(k);
      }
    });
  }

  if (els.unlinkSyncKeyBtn) {
    els.unlinkSyncKeyBtn.addEventListener("click", async () => {
      unlinkSyncKey();
      updateSyncModalUI();
      await fetchPlaylists({ force: true });
      toast("Dispositivo desvinculado de la clave");
    });
  }

  if (els.joinSyncKeyForm) {
    els.joinSyncKeyForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const raw = els.joinSyncKeyInput?.value || "";
      try {
        const key = await linkSyncKey(raw, { claimLocalOwnership: true });
        await pullAndMergeSyncProfile({ pushMerged: true });
        await fetchPlaylists({ force: true });
        if (els.joinSyncKeyInput) els.joinSyncKeyInput.value = "";
        updateSyncModalUI();
        toast(`🔄 Dispositivo vinculado con clave ${key}`);
      } catch (err) {
        toast(err.message || "Clave no válida");
      }
    });
  }

  // Modal de acceso privado e invitación para amigos (visible solo si ACCESS_CODE está activo)
  let pendingInviteUrl = "";
  function openAccessSessionModal() {
    if (els.inviteLinkResultBox) els.inviteLinkResultBox.classList.add("hidden");
    if (els.inviteCodeGenInput) els.inviteCodeGenInput.value = "";
    if (els.accessSessionModal) els.accessSessionModal.classList.remove("hidden");
  }
  function closeAccessSessionModal() {
    if (els.accessSessionModal) els.accessSessionModal.classList.add("hidden");
  }
  if (els.accessSessionBtnTop) els.accessSessionBtnTop.addEventListener("click", openAccessSessionModal);
  if (els.mobileAccessBtn) els.mobileAccessBtn.addEventListener("click", openAccessSessionModal);
  if (els.closeAccessSessionModalBtn) els.closeAccessSessionModalBtn.addEventListener("click", closeAccessSessionModal);
  if (els.accessSessionModal) {
    els.accessSessionModal.addEventListener("click", (e) => {
      if (e.target === els.accessSessionModal) closeAccessSessionModal();
    });
  }
  if (els.inviteLinkGenForm) {
    els.inviteLinkGenForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const code = (els.inviteCodeGenInput?.value || "").trim();
      if (!code) return;
      try {
        const res = await fetch("/api/auth/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ code }),
        });
        if (!res.ok) {
          toast("Código incorrecto");
          return;
        }
        pendingInviteUrl = `${window.location.origin}${window.location.pathname}?invite=${encodeURIComponent(code)}`;
        if (els.inviteLinkUrlText) els.inviteLinkUrlText.textContent = pendingInviteUrl;
        if (els.inviteLinkQrContainer) {
          try {
            els.inviteLinkQrContainer.innerHTML = renderQrSvg(pendingInviteUrl, 200);
          } catch {
            els.inviteLinkQrContainer.innerHTML = "";
          }
        }
        if (els.inviteLinkResultBox) els.inviteLinkResultBox.classList.remove("hidden");
      } catch {
        toast("No se pudo validar el código");
      }
    });
  }
  if (els.copyInviteLinkBtn) {
    els.copyInviteLinkBtn.addEventListener("click", async () => {
      if (!pendingInviteUrl) return;
      try {
        await navigator.clipboard.writeText(pendingInviteUrl);
        toast("Enlace de invitación copiado");
      } catch {
        toast(pendingInviteUrl);
      }
    });
  }
  if (els.accessLogoutBtn) {
    els.accessLogoutBtn.addEventListener("click", async () => {
      try {
        await fetch("/api/auth/logout", { method: "POST" });
      } catch (_) {}
      setAccessToken("");
      window.location.reload();
    });
  }

  initPlayer({
    isFavorite,
    toggleFavorite,
    addRecent,
    toast,
    onAddToPlaylist: openAddToPlaylistModal,
    getPlaybackProgress,
    savePlaybackProgress: (favKey, timeSec, durationSec) => {
      if (savePlaybackProgress(favKey, timeSec, durationSec)) {
        renderRecents();
        schedulePushSyncProfile();
      }
    },
    onPlaybackChange: (active) => {
      if (active) stopNewsSpeech();
      renderRadios();
      renderTv();
      renderResults();
      renderPlaylists();
      if (carModeCtrl) carModeCtrl.sync();
      if (remoteCtrl) remoteCtrl.notifyStateChange();
      if (tvRemoteCtrl) tvRemoteCtrl.notifyPlaybackChange();
    },
  });

  mobileCtrl = initMobileExperience({ switchView, toast });
  tvRemoteCtrl = initTvRemote({
    toast,
    onSwitchView: switchView,
    onSeekRelative: seekRelative,
    isActivelyPlaying: () => {
      const snap = getFullPlaybackSnapshot();
      return Boolean(snap && snap.mode && snap.status === "playing");
    },
    onMusicScreensaverToggle: setTvMusicScreensaverActive,
    onStopPlayback: () => {
      stopVideo();
      stopAudio();
    },
    onPlayFavoriteIndex: (idx) => {
      const it = favorites[idx];
      if (!it) {
        toast(`No hay favorito guardado en la posición ${idx + 1}`);
        return;
      }
      toast(`⭐ ${idx + 1}. ${it.name}`);
      playSavedItem(it);
    },
  });
  carModeCtrl = initCarMode(appCtx);
  const sendYouTubeIframeCmd = (iframe, func, args = []) => {
    if (!iframe || !iframe.contentWindow) return false;
    try {
      iframe.contentWindow.postMessage(JSON.stringify({ event: "command", func, args }), "*");
      return true;
    } catch (_) {
      return false;
    }
  };

  const revealScreenForRemote = ({ closeCar = true, minimizeVideo = true } = {}) => {
    document.querySelectorAll(".modal-backdrop:not(.hidden)").forEach((m) => m.classList.add("hidden"));
    document.getElementById("mobileMoreMenu")?.classList.add("hidden");
    if (closeCar) {
      const carOv = document.getElementById("carModeOverlay");
      if (carOv && !carOv.classList.contains("hidden")) carModeCtrl?.close();
    }
    if (minimizeVideo) {
      const videoOv = document.getElementById("videoOverlay");
      if (videoOv && !videoOv.classList.contains("hidden") && !videoOv.classList.contains("minimized")) {
        document.getElementById("videoMinimizeBtn")?.click();
      }
    }
  };

  const scrollActiveContainer = (dy, { toTop = false } = {}) => {
    const candidates = [
      document.querySelector(".modal-backdrop:not(.hidden) .modal-card"),
      document.getElementById("carModeOverlay")?.classList.contains("hidden") ? null : document.getElementById("carItemsGrid"),
      document.querySelector(".view.active .iptv-items-area"),
      document.getElementById("mainContent"),
      document.scrollingElement || document.documentElement,
    ].filter(Boolean);
    const target =
      candidates.find((el) => el.scrollHeight > el.clientHeight + 8 && window.getComputedStyle(el).overflowY !== "visible") ||
      document.scrollingElement ||
      document.documentElement;
    try {
      if (toTop) target.scrollTo({ top: 0, behavior: "smooth" });
      else target.scrollBy({ top: dy, behavior: "smooth" });
    } catch (_) {
      if (toTop) window.scrollTo(0, 0);
      else window.scrollBy(0, dy);
    }
  };

  const openLocalByVoice = async (rawQuery) => {
    tvRemoteCtrl?.notifyActivity();
    const q = normalizeVoice(rawQuery);
    if (!q) return;

    // 1. Buscar elemento visible clicable en la pantalla actual (botones, pestañas, tarjetas, menú)
    const rootScope =
      document.querySelector(".modal-backdrop:not(.hidden)") ||
      (!document.getElementById("carModeOverlay")?.classList.contains("hidden") ? document.getElementById("carModeOverlay") : null) ||
      document;
    const clickables = Array.from(
      rootScope.querySelectorAll(
        ".view.active button, .view.active .media-card, .view.active .playlist-card, .view.active .iptv-card, .view.active .channel-row, .view.active .quick-card, .nav-item, .seg-btn, .chip, .car-tile, .modal-card button"
      )
    ).filter((el) => el.offsetParent !== null && !el.disabled);
    const uiMatch = clickables.find((el) => {
      const label = normalizeVoice(el.getAttribute("aria-label") || el.textContent || "");
      return label && (label === q || label.includes(q));
    });
    if (uiMatch) {
      uiMatch.click();
      toast(`👆 ${(uiMatch.textContent || q).trim().slice(0, 40)}`);
      return;
    }

    // 2. Canales de TV España locales
    try {
      if (!cachedVoiceTvChannels.length) {
        const res = await fetch("/api/tv");
        const data = await res.json();
        cachedVoiceTvChannels = data.channels || [];
      }
      const tvMatch = cachedVoiceTvChannels.find((c) => normalizeVoice(c.name).includes(q));
      if (tvMatch) {
        revealScreenForRemote({ closeCar: true, minimizeVideo: false });
        playVideo({
          favKey: `tv:${tvMatch.name.toLowerCase()}`,
          kind: "tv",
          id: tvMatch.id,
          name: tvMatch.name,
          subtitle: `${tvMatch.category || "TV"} · TV España`,
          logo: tvMatch.logo || "",
          web: tvMatch.web || "",
          options: tvMatch.options || [],
          isLive: true,
        });
        toast(`📺 ${tvMatch.name}`);
        return;
      }
    } catch (_) {}

    // 3. Emisoras de radio locales
    try {
      if (!cachedVoiceStations.length) {
        const res = await fetch("/api/radios");
        const data = await res.json();
        cachedVoiceStations = data.stations || [];
      }
      const radioMatch = cachedVoiceStations.find((s) => normalizeVoice(s.name).includes(q));
      if (radioMatch) {
        revealScreenForRemote({ closeCar: true, minimizeVideo: true });
        playRadio({ ...radioMatch, favKey: `radio:${radioMatch.id || radioMatch.stream}`, kind: "radio" });
        toast(`📻 ${radioMatch.name}`);
        return;
      }
    } catch (_) {}

    // 4. Listas de reproducción locales
    const plMatch = getAllPlaylists().find((p) => normalizeVoice(p.name).includes(q) && p.items?.length);
    if (plMatch) {
      revealScreenForRemote({ closeCar: true, minimizeVideo: true });
      playAudioTrack(plMatch.items[0], plMatch.items, 0, plMatch.id);
      toast(`🎶 ${plMatch.name}`);
      return;
    }

    // 5. Favoritos guardados (IPTV / TV / Radio / Música)
    const favMatch = favorites.find((f) => normalizeVoice(f.name).includes(q));
    if (favMatch) {
      revealScreenForRemote({ closeCar: favMatch.kind === "radio" || favMatch.kind === "music", minimizeVideo: false });
      playSavedItem(favMatch);
      toast(`⭐ ${favMatch.name}`);
      return;
    }

    // 6. Canción / artista dentro de cualquiera de tus listas locales
    const inPlMatch = findTrackInPlaylists(getAllPlaylists(), rawQuery, "");
    if (inPlMatch) {
      revealScreenForRemote({ closeCar: true, minimizeVideo: true });
      playAudioTrack(inPlMatch.track, inPlMatch.playlist.items, inPlMatch.index, inPlMatch.playlist.id);
      toast(`🎵 ${inPlMatch.track.title} · en "${inPlMatch.playlist.name}"`);
      return;
    }

    toast(`No encontré "${rawQuery}" en la web. Para buscar fuera di "buscar ${rawQuery}".`);
  };

  const runAppCommand = (action, value) => {
    if (String(action || "").startsWith("media_")) {
      ensureViewInitialized("mobile-media");
      handleMobileMediaCommand(action, value);
      return;
    }
    const keepTvScreensaver = action === "next" || action === "prev";
    const wokeFromTvIdle = keepTvScreensaver ? false : (tvRemoteCtrl?.notifyActivity?.() || false);
    if (wokeFromTvIdle && ["back", "dpad_up", "dpad_down", "dpad_left", "dpad_right", "dpad_ok"].includes(action)) {
      return;
    }
    const ytBox = document.getElementById("youtubeContainer");
    const ytIframe = ytBox && !ytBox.classList.contains("hidden") ? ytBox.querySelector("iframe") : null;

    if (action === "play_pause" || action === "pause" || action === "play") {
      const wantPause = action === "pause";
      const wantPlay = action === "play";
      const videoOv = document.getElementById("videoOverlay");
      const v = document.getElementById("html5Video");
      if (videoOv && !videoOv.classList.contains("hidden")) {
        if (v && !v.classList.contains("hidden") && (v.currentSrc || v.src)) {
          if (wantPause ? !v.paused : wantPlay ? false : !v.paused) {
            v.pause();
            toast("⏸ Vídeo en pausa");
          } else {
            v.play().catch(() => {});
            toast("▶ Reproducir vídeo");
          }
        } else if (ytIframe) {
          const isPaused = ytIframe.dataset.ytPaused === "1";
          const nextPause = wantPause ? true : wantPlay ? false : !isPaused;
          sendYouTubeIframeCmd(ytIframe, nextPause ? "pauseVideo" : "playVideo");
          ytIframe.dataset.ytPaused = nextPause ? "1" : "0";
          tvRemoteCtrl?.notifyPlaybackChange();
          toast(nextPause ? "⏸ Vídeo en pausa" : "▶ Reproducir vídeo");
        }
        return;
      }
      const snap = getFullPlaybackSnapshot();
      if (snap && snap.mode) {
        const isPaused = snap.status === "paused" || snap.status === "idle";
        if (wantPause && isPaused) {
          toast("Ya estaba en pausa");
          return;
        }
        if (wantPlay && !isPaused) {
          toast("▶ Ya está reproduciéndose");
          return;
        }
        toggleAudioPlayPause();
      } else if (!wantPause && recents.length > 0) {
        playSavedItem(recents[0]);
        toast(`▶ ${recents[0].name}`);
      } else {
        toast("Nada en reproducción. Elige una emisora, canal o música.");
      }
    } else if (action === "next" || action === "prev") {
      const snap = getFullPlaybackSnapshot();
      if (snap && snap.mode === "music") {
        if (action === "next") nextAudioTrack();
        else prevAudioTrack();
        return;
      }
      const pool = favorites.length > 0 ? favorites : recents;
      if (!pool.length) {
        toast("Guarda favoritos o reproduce algo para saltar con ⏮ / ⏭");
        return;
      }
      const active = getActiveItem();
      const curIdx = active
        ? pool.findIndex((it) => (it.favKey && active.favKey && it.favKey === active.favKey) || it.name === active.name)
        : -1;
      const step = action === "next" ? 1 : -1;
      const nextIdx = curIdx >= 0 ? (curIdx + step + pool.length) % pool.length : 0;
      const picked = pool[nextIdx];
      if (picked) {
        toast(`${action === "next" ? "⏭" : "⏮"} ${picked.name}`);
        playSavedItem(picked);
      }
    } else if (action === "seek_back" || action === "seek_fwd") {
      const delta = action === "seek_back" ? -15 : 15;
      seekRelative(delta);
      toast(delta < 0 ? "⏪ -15s" : "⏩ +15s");
    } else if (action === "vol_up" || action === "vol_down") {
      const nextVol = adjustVolume(action === "vol_up" ? 0.1 : -0.1);
      const pct = Math.round((nextVol ?? 0.9) * 100);
      if (ytIframe) sendYouTubeIframeCmd(ytIframe, "setVolume", [pct]);
      toast(`🔊 Volumen ${pct}%`);
    } else if (action === "set_volume") {
      const targetPct = Math.max(0, Math.min(100, parseInt(value, 10) || 0));
      const nextVol = setVolumeDirect(targetPct / 100);
      const pct = Math.round((nextVol ?? 0) * 100);
      if (ytIframe) sendYouTubeIframeCmd(ytIframe, "setVolume", [pct]);
    } else if (action === "mute" || action === "unmute") {
      let muted;
      if (action === "unmute") {
        const audioEl = document.getElementById("html5Audio");
        const videoEl = document.getElementById("html5Video");
        if (videoEl && videoEl.muted) toggleMute();
        if (audioEl && audioEl.muted) toggleMute();
        muted = false;
      } else {
        muted = toggleMute();
      }
      if (ytIframe) {
        const nextYtMute = action === "unmute" ? false : ytIframe.dataset.ytMuted !== "1";
        ytIframe.dataset.ytMuted = nextYtMute ? "1" : "0";
        sendYouTubeIframeCmd(ytIframe, nextYtMute ? "mute" : "unMute");
        muted = nextYtMute;
      }
      toast(muted ? "🔇 Silenciado" : "🔊 Sonido activado");
    } else if (action === "stop") {
      stopNewsSpeech();
      stopVideo();
      stopAudio();
      toast("⏹ Reproducción detenida");
    } else if (action === "switch_view" && value && document.getElementById(`view-${value}`)) {
      revealScreenForRemote({ closeCar: true, minimizeVideo: true });
      switchView(String(value));
    } else if (action === "open_news" && value && typeof value === "object") {
      revealScreenForRemote({ closeCar: true, minimizeVideo: true });
      switchView("news");
      setNewsFilter(value);
    } else if (action === "search_play" && value) {
      revealScreenForRemote({ closeCar: true, minimizeVideo: true });
      switchView("search");
      if (els.globalSearchInput) els.globalSearchInput.value = String(value);
      performSearch(String(value));
    } else if (action === "voice_open_local" && value) {
      openLocalByVoice(String(value));
    } else if ((action === "open_playlist" || action === "play_playlist") && value) {
      const q = normalizeVoice(value);
      const plMatch = getAllPlaylists().find((p) => normalizeVoice(p.name).includes(q));
      if (!plMatch) {
        toast(`No encontré la lista "${value}"`);
        return;
      }
      revealScreenForRemote({ closeCar: true, minimizeVideo: true });
      if (action === "play_playlist" && plMatch.items?.length) {
        playAudioTrack(plMatch.items[0], plMatch.items, 0, plMatch.id);
        toast(`🎶 Reproduciendo lista "${plMatch.name}"`);
      } else {
        switchView("playlists");
        openPlaylistById(plMatch.id);
        toast(`📂 Lista "${plMatch.name}"`);
      }
    } else if (action === "play_track_in_playlist" && value) {
      const songQ = typeof value === "object" ? (value.song || value.query || "") : String(value);
      const plQ = typeof value === "object" ? (value.playlist || "") : "";
      const match = findTrackInPlaylists(getAllPlaylists(), songQ, plQ);
      if (!match) {
        toast(plQ
          ? `No encontré "${songQ}" dentro de la lista "${plQ}"`
          : `No encontré "${songQ}" en tus listas`);
        return;
      }
      revealScreenForRemote({ closeCar: true, minimizeVideo: true });
      playAudioTrack(match.track, match.playlist.items, match.index, match.playlist.id);
      toast(`🎵 ${match.track.title} · en "${match.playlist.name}"`);
    } else if (action === "iptv_tab" && value) {
      revealScreenForRemote({ closeCar: true, minimizeVideo: true });
      switchView("iptv");
      const tabBtn = document.querySelector(`#iptvSectionTabs [data-section="${value}"]`);
      if (tabBtn) tabBtn.click();
    } else if (action === "open_index") {
      const idx = Math.max(1, parseInt(value, 10) || 1) - 1;
      const cards = Array.from(
        document.querySelectorAll(
          ".view.active .media-card, .view.active .playlist-card, .view.active .iptv-card, .view.active .channel-row, .view.active .search-item, .view.active .quick-card"
        )
      ).filter((el) => el.offsetParent !== null);
      if (cards[idx]) {
        cards[idx].scrollIntoView({ behavior: "smooth", block: "center" });
        cards[idx].click();
      } else {
        toast(`No hay elemento ${idx + 1} visible en esta vista`);
      }
    } else if (action === "play_fav_index") {
      const idx = Math.max(1, parseInt(value, 10) || 1) - 1;
      if (favorites[idx]) {
        toast(`⭐ ${idx + 1}. ${favorites[idx].name}`);
        playSavedItem(favorites[idx]);
      } else {
        toast(`No hay favorito ${idx + 1}`);
      }
    } else if (action === "scroll_down") {
      scrollActiveContainer(380);
    } else if (action === "scroll_up") {
      scrollActiveContainer(-380);
    } else if (action === "scroll_top") {
      scrollActiveContainer(0, { toTop: true });
    } else if (action === "toggle_favorite") {
      const videoOv = document.getElementById("videoOverlay");
      if (videoOv && !videoOv.classList.contains("hidden")) {
        document.getElementById("videoFavBtn")?.click();
      } else if (!document.getElementById("audioBar")?.classList.contains("hidden")) {
        document.getElementById("audioFavBtn")?.click();
      }
    } else if (action === "minimize_player") {
      const videoOv = document.getElementById("videoOverlay");
      if (videoOv && !videoOv.classList.contains("hidden") && !videoOv.classList.contains("minimized")) {
        document.getElementById("videoMinimizeBtn")?.click();
      } else {
        document.getElementById("audioCollapseBtn")?.click();
      }
    } else if (action === "expand_player") {
      const videoOv = document.getElementById("videoOverlay");
      if (videoOv && !videoOv.classList.contains("hidden") && videoOv.classList.contains("minimized")) {
        document.getElementById("videoMinimizeBtn")?.click();
      } else {
        const nowBtn = document.getElementById("openNowPlayingBtn");
        if (nowBtn && nowBtn.style.display !== "none") nowBtn.click();
      }
    } else if (action === "fullscreen") {
      const vp = document.getElementById("videoViewport");
      if (vp && vp.requestFullscreen) vp.requestFullscreen().catch(() => {});
    } else if (action === "close_player") {
      const videoOv = document.getElementById("videoOverlay");
      if (videoOv && !videoOv.classList.contains("hidden")) {
        document.getElementById("videoCloseBtn")?.click();
      } else {
        document.getElementById("audioCloseBtn")?.click();
      }
    } else if (action === "toggle_queue") {
      document.getElementById("audioQueueBtn")?.click();
    } else if (action === "shuffle") {
      toggleAudioShuffle();
    } else if (action === "repeat") {
      toggleAudioRepeat();
    } else if (action === "retry_radio") {
      retryCurrentRadio();
    } else if (action === "sleep") {
      cycleSleepTimer();
    } else if (action === "tv_zoom") {
      document.getElementById("tvZoomToggleBtn")?.click();
    } else if (action === "open_remote") {
      document.getElementById("remoteHostBtnTop")?.click();
    } else if (action === "toggle_car") {
      const carOv = document.getElementById("carModeOverlay");
      const isOpen = carOv && !carOv.classList.contains("hidden");
      if (isOpen && value !== true) {
        carModeCtrl?.close();
        toast("Modo Coche cerrado");
      } else if (!isOpen) {
        revealScreenForRemote({ closeCar: false, minimizeVideo: true });
        carModeCtrl?.open();
        toast("🚗 Modo Coche activado");
      }
    } else if (action === "toggle_tv") {
      revealScreenForRemote({ closeCar: true, minimizeVideo: false });
      document.getElementById("tvModeToggleTop")?.click();
    } else if (action === "back") {
      if (!triggerRemoteBack()) switchView("home");
    } else if (action === "dpad_up" || action === "dpad_down") {
      if (document.documentElement.classList.contains("tv-remote-mode")) {
        triggerRemoteDirection(action.replace("dpad_", ""));
      } else {
        scrollActiveContainer(action === "dpad_down" ? 340 : -340);
      }
    } else if (action === "dpad_left" || action === "dpad_right") {
      triggerRemoteDirection(action.replace("dpad_", ""));
    } else if (action === "dpad_ok") {
      triggerRemoteOk();
    }
  };

  const voiceWakeModal = document.getElementById("voiceWakeModal");
  const closeVoiceWakeModalBtn = document.getElementById("closeVoiceWakeModalBtn");
  const voiceWakeCurrentLabel = document.getElementById("voiceWakeCurrentLabel");
  const voiceWakePresets = document.getElementById("voiceWakePresets");
  const voiceWakeForm = document.getElementById("voiceWakeForm");
  const voiceWakeWordInput = document.getElementById("voiceWakeWordInput");
  const resetVoiceWakeBtn = document.getElementById("resetVoiceWakeBtn");
  const voiceWakeSettingsBtnTop = document.getElementById("voiceWakeSettingsBtnTop");
  const mobileVoiceWakeBtn = document.getElementById("mobileVoiceWakeBtn");

  const syncWakeWordLabels = () => {
    const word = getWakeWord();
    if (voiceWakeCurrentLabel) voiceWakeCurrentLabel.textContent = `"${word}"`;
    if (mobileVoiceWakeBtn) mobileVoiceWakeBtn.textContent = `🗣️ Palabra de voz: "${word}"`;
    if (voiceWakeSettingsBtnTop) voiceWakeSettingsBtnTop.title = `Cambiar palabra de voz (actual: "${word}")`;
    if (voiceWakePresets) {
      const normCur = normalizeVoice(word);
      voiceWakePresets.querySelectorAll("[data-wake-preset]").forEach((btn) => {
        btn.classList.toggle("active", normalizeVoice(btn.dataset.wakePreset) === normCur);
      });
    }
  };

  const openVoiceWakeModal = () => {
    syncWakeWordLabels();
    if (voiceWakeWordInput) voiceWakeWordInput.value = getWakeWord();
    if (voiceWakeModal) {
      voiceWakeModal.classList.remove("hidden");
      setTimeout(() => voiceWakeWordInput?.focus(), 60);
    }
  };
  openVoiceWakeModalRef = openVoiceWakeModal;

  const applyNewWakeWord = (raw) => {
    const saved = setWakeWord(raw);
    syncWakeWordLabels();
    if (voiceWakeModal) voiceWakeModal.classList.add("hidden");
    toast(`🗣️ Palabra de voz cambiada a "${saved}"`);
  };

  if (closeVoiceWakeModalBtn && voiceWakeModal) {
    closeVoiceWakeModalBtn.addEventListener("click", () => voiceWakeModal.classList.add("hidden"));
    voiceWakeModal.addEventListener("click", (e) => {
      if (e.target === voiceWakeModal) voiceWakeModal.classList.add("hidden");
    });
  }
  if (voiceWakeForm) {
    voiceWakeForm.addEventListener("submit", (e) => {
      e.preventDefault();
      applyNewWakeWord(voiceWakeWordInput?.value || "");
    });
  }
  if (voiceWakePresets) {
    voiceWakePresets.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-wake-preset]");
      if (!btn) return;
      applyNewWakeWord(btn.dataset.wakePreset);
    });
  }
  if (resetVoiceWakeBtn) {
    resetVoiceWakeBtn.addEventListener("click", () => applyNewWakeWord("Picha"));
  }
  if (voiceWakeSettingsBtnTop) voiceWakeSettingsBtnTop.addEventListener("click", openVoiceWakeModal);
  if (mobileVoiceWakeBtn) {
    mobileVoiceWakeBtn.addEventListener("click", () => {
      document.getElementById("mobileMoreMenu")?.classList.add("hidden");
      openVoiceWakeModal();
    });
  }
  window.addEventListener("playweb:wakeword-changed", syncWakeWordLabels);
  syncWakeWordLabels();

  remoteCtrl = initRemoteControl({
    toast,
    getSnapshot: getFullPlaybackSnapshot,
    onCommand: runAppCommand,
    onControllerToggle: (opened) => {
      if (!globalVoiceCtrl) return;
      if (opened) globalVoiceCtrl.suspend();
      else globalVoiceCtrl.resume({ silent: true });
    },
    onOpenVoiceWakeModal: openVoiceWakeModal,
  });

  // Voz manos libres personalizable por defecto en Ordenador o Móvil (no en el navegador de la Smart TV)
  const voiceBtnTop = document.getElementById("voiceModeBtnTop");
  const voiceBtnMobile = document.getElementById("voiceModeBtnMobile");
  const isRemoteControllerParam = Boolean(new URLSearchParams(window.location.search).get("remote"));
  if (!isSmartTvUserAgent() && isVoiceSupported() && (voiceBtnTop || voiceBtnMobile)) {
    if (voiceBtnTop) voiceBtnTop.classList.remove("hidden");
    if (voiceBtnMobile) voiceBtnMobile.classList.remove("hidden");
    if (voiceWakeSettingsBtnTop) voiceWakeSettingsBtnTop.classList.remove("hidden");

    const renderGlobalVoiceBtns = (st) => {
      const word = st.wakeWord || getWakeWord();
      if (voiceBtnTop) {
        voiceBtnTop.classList.toggle("active", st.listening && !st.armed);
        voiceBtnTop.classList.toggle("armed", st.armed);
        voiceBtnTop.innerHTML = st.armed
          ? "👂 <span>Di tu orden...</span>"
          : st.listening && st.enabled
            ? `🎙 <span>"${word}..."</span>`
            : st.blocked || st.enabled
              ? `🎤 <span>Activar "${word}"</span>`
              : "🎤 <span>Voz (off)</span>";
      }
      if (voiceBtnMobile) {
        voiceBtnMobile.classList.toggle("active", st.listening && !st.armed);
        voiceBtnMobile.classList.toggle("armed", st.armed);
        voiceBtnMobile.textContent = st.armed ? "👂" : st.listening && st.enabled ? "🎙" : "🎤";
        voiceBtnMobile.title = `Voz "${word}"`;
      }
    };

    globalVoiceCtrl = createWakeWordController({
      storageKey: "playweb_global_voice_auto_v1",
      defaultAuto: true,
      inCarMode: false,
      toast,
      onStateChange: renderGlobalVoiceBtns,
      onOrder: async (parsed, spoken) => {
        toast(`🎤 "${spoken}"`);
        if (parsed.type === "unknown") {
          toast(`No entendí "${spoken}". Di "ayuda" o antepón "buscar ..."`);
          return;
        }
        if (parsed.type === "cmd") {
          if (parsed.action === "help") {
            toast(`🎙 Di "${getWakeWord()}": radios, TV, IPTV, listas, baja, sube, abre el 1, pausa, siguiente, volumen, minimiza o "buscar + tema"`);
            return;
          }
          if (parsed.action === "car_close") {
            carModeCtrl?.close();
            return;
          }
          runAppCommand(parsed.action, parsed.value);
          return;
        }
        if (parsed.type === "search_ui") {
          runAppCommand("search_play", parsed.query);
          return;
        }
        if (parsed.type === "open_playlist" || parsed.type === "play_playlist") {
          runAppCommand(parsed.type, parsed.query);
          return;
        }
        if (parsed.type === "play_track_in_playlist") {
          runAppCommand("play_track_in_playlist", { song: parsed.query, playlist: parsed.playlist || "" });
          return;
        }
        await openLocalByVoice(parsed.query || spoken);
      },
    });

    if (voiceBtnTop) voiceBtnTop.addEventListener("click", () => globalVoiceCtrl?.toggle());
    if (voiceBtnMobile) voiceBtnMobile.addEventListener("click", () => globalVoiceCtrl?.toggle());
  }

  // Sincronizar badge móvil de listas de reproducción
  const plBadge = document.getElementById("playlistCountBadge");
  if (plBadge) {
    const syncPl = () => mobileCtrl.syncBadges({ playlistCount: parseInt(plBadge.textContent || "0", 10) || 0 });
    new MutationObserver(syncPl).observe(plBadge, { childList: true, characterData: true, subtree: true });
    syncPl();
  }

  updateFavBadge();
  renderRecents();
  renderFavorites();
  updateSyncModalUI();
  initStickyHeaderLayout();

  // Si el servidor tiene ACCESS_CODE activo, desbloquear antes de cargar APIs
  await ensureAuthenticatedAccess();

  initSearch(appCtx);
  initPlaylists(appCtx);

  // Manejar enlaces profundos: ?sync=PW-XXXX-YYYY y ?view=playlists&playlist=<id>
  handleUrlDeepLinks(updateSyncModalUI);

  if (globalVoiceCtrl && !isRemoteControllerParam) {
    globalVoiceCtrl.ensureArmedOrAutoStart({ silent: true });
  }

  // Keep-alive y reconexión automática para instancias gratuitas de Render
  startBackendHealthMonitor();
}

async function ensureAuthenticatedAccess() {
  const url = new URL(window.location.href);
  const inviteParam = url.searchParams.get("invite");
  if (inviteParam) {
    url.searchParams.delete("invite");
    if (window.history?.replaceState) {
      window.history.replaceState(null, "", url.pathname + (url.search ? url.search : "") + url.hash);
    }
    try {
      const loginRes = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: inviteParam.trim() }),
      });
      const loginData = await loginRes.json().catch(() => ({}));
      if (loginRes.ok && loginData.token) {
        setAccessToken(loginData.token);
      }
    } catch (_) {}
  }

  try {
    const res = await fetch(`/api/auth/status?_t=${Date.now()}`, { cache: "no-store" });
    if (!res.ok) return;
    const st = await res.json();
    const authRequired = Boolean(st.authRequired);
    if (els.accessSessionBtnTop) els.accessSessionBtnTop.classList.toggle("hidden", !authRequired);
    if (els.mobileAccessBtn) els.mobileAccessBtn.classList.toggle("hidden", !authRequired);
    if (!authRequired || st.authenticated) return;
  } catch {
    return;
  }

  // Mostrar pantalla de código de invitación hasta desbloquear
  if (!els.accessGateOverlay || !els.accessGateForm) return;
  els.accessGateOverlay.classList.remove("hidden");
  setTimeout(() => els.accessGateCodeInput?.focus(), 60);

  await new Promise((resolve) => {
    const onSubmit = async (e) => {
      e.preventDefault();
      const code = (els.accessGateCodeInput?.value || "").trim();
      if (!code) return;
      if (els.accessGateSubmitBtn) {
        els.accessGateSubmitBtn.disabled = true;
        els.accessGateSubmitBtn.textContent = "Verificando...";
      }
      if (els.accessGateError) {
        els.accessGateError.classList.add("hidden");
        els.accessGateError.textContent = "";
      }
      try {
        const res = await fetch("/api/auth/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ code }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(data.error || "Código incorrecto");
        }
        if (data.token) setAccessToken(data.token);
        els.accessGateForm.removeEventListener("submit", onSubmit);
        els.accessGateOverlay.classList.add("hidden");
        resolve();
      } catch (err) {
        if (els.accessGateError) {
          els.accessGateError.textContent = err.message || "Código incorrecto";
          els.accessGateError.classList.remove("hidden");
        }
      } finally {
        if (els.accessGateSubmitBtn) {
          els.accessGateSubmitBtn.disabled = false;
          els.accessGateSubmitBtn.textContent = "🔓 Entrar";
        }
      }
    };
    els.accessGateForm.addEventListener("submit", onSubmit);
  });
}

let stickyStuckState = false;

function syncStickyHeaderMetrics() {
  const root = document.documentElement;
  const topbar = document.querySelector(".topbar");
  const topbarH = topbar ? Math.round(topbar.getBoundingClientRect().height) : 68;
  root.style.setProperty("--topbar-h", `${topbarH}px`);

  const y = window.scrollY || window.pageYOffset || 0;
  if (!stickyStuckState && y > 40) stickyStuckState = true;
  else if (stickyStuckState && y < 10) stickyStuckState = false;

  const activeView = document.querySelector(".view.active");
  document.querySelectorAll(".view-header.is-stuck, .playlist-hero.is-stuck").forEach((el) => {
    if (!activeView || !activeView.contains(el) || !stickyStuckState) {
      el.classList.remove("is-stuck");
    }
  });

  let subH = 0;
  if (activeView) {
    const isDetail = activeView.classList.contains("in-playlist-detail");
    const activeStickyEl = isDetail
      ? activeView.querySelector(".playlist-hero")
      : activeView.querySelector(".view-header");

    if (activeStickyEl) {
      activeStickyEl.classList.toggle("is-stuck", stickyStuckState);
      const rect = activeStickyEl.getBoundingClientRect();
      if (rect.height > 0) subH = Math.round(rect.height);
    }
  }

  root.style.setProperty("--sticky-sub-top", `${topbarH + subH + 8}px`);
  root.style.setProperty("--sticky-scroll-pad", `${topbarH + subH + 16}px`);
}

function initStickyHeaderLayout() {
  window.__playwebSyncStickyOffsets = syncStickyHeaderMetrics;
  syncStickyHeaderMetrics();

  if (typeof ResizeObserver !== "undefined") {
    const topbar = document.querySelector(".topbar");
    if (topbar) {
      new ResizeObserver(() => syncStickyHeaderMetrics()).observe(topbar);
    }
  }

  let rafPending = false;
  const onScrollOrResize = () => {
    if (rafPending) return;
    rafPending = true;
    requestAnimationFrame(() => {
      rafPending = false;
      syncStickyHeaderMetrics();
    });
  };

  window.addEventListener("scroll", onScrollOrResize, { passive: true });
  window.addEventListener("resize", onScrollOrResize, { passive: true });
  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(() => syncStickyHeaderMetrics()).catch(() => {});
  }
}

async function handleUrlDeepLinks(updateSyncModalUI) {
  const params = new URLSearchParams(window.location.search);
  const hashStr = (window.location.hash || "").replace(/^#/, "");
  const hashParams = new URLSearchParams(hashStr);
  const remoteRoom = params.get("remote");
  const remoteSecret = params.get("rs");
  const rtabParam = params.get("rtab") || "touch";
  const e2eKeyParam = hashParams.get("k") || "";
  const syncParam = params.get("sync");
  const playlistParam = params.get("playlist");
  const iptvCodeParam = hashParams.get("iptvCode") || params.get("iptvCode");
  const viewParam = params.get("view");
  const modeParam = params.get("mode");

  if ((hashParams.has("iptvCode") || hashParams.has("k") || remoteRoom) && window.history?.replaceState) {
    // Limpiar secretos y claves de la barra de direcciones tras leerlos
    const cleanUrl = new URL(window.location.href);
    cleanUrl.searchParams.delete("remote");
    cleanUrl.searchParams.delete("rs");
    cleanUrl.searchParams.delete("rtab");
    window.history.replaceState(null, "", cleanUrl.pathname + (cleanUrl.search || ""));
  }

  if (remoteRoom && remoteSecret && remoteCtrl) {
    remoteCtrl.openController(remoteRoom, remoteSecret, { tab: rtabParam, e2eKey: e2eKeyParam });
  }

  if (syncParam) {
    try {
      const key = await linkSyncKey(syncParam, { claimLocalOwnership: true });
      await pullAndMergeSyncProfile({ pushMerged: true });
      await fetchPlaylists({ force: true });
      if (updateSyncModalUI) updateSyncModalUI();
      toast(`🔄 Dispositivo sincronizado con clave ${key}`);
    } catch (_) {}
  } else if (getSyncKey()) {
    pullAndMergeSyncProfile({ pushMerged: true });
  }

  if (modeParam === "car" && carModeCtrl) {
    carModeCtrl.open();
  }

  if (iptvCodeParam) {
    switchView("iptv");
    await openIptvByShareCode(iptvCodeParam);
  } else if (playlistParam) {
    switchView("playlists");
    await openPlaylistById(playlistParam);
  } else if (viewParam && document.getElementById(`view-${viewParam}`)) {
    switchView(viewParam);
  }
}

let healthWasOffline = false;
let reconnectTimer = null;

function setWakeBannerVisible(visible, text = "") {
  if (els.serverWakeBanner) {
    els.serverWakeBanner.classList.toggle("hidden", !visible);
  }
  if (text && els.serverWakeText) {
    els.serverWakeText.textContent = text;
  }
  if (els.serverStatusDot) {
    els.serverStatusDot.style.background = visible ? "#f59e0b" : "";
  }
}

async function checkBackendHealth() {
  try {
    const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
    const tId = ctrl ? setTimeout(() => ctrl.abort(), 7000) : null;
    const res = await fetch(`/api/health?_t=${Date.now()}`, {
      cache: "no-store",
      signal: ctrl?.signal,
    });
    if (tId) clearTimeout(tId);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);

    if (els.serverStatusText) {
      els.serverStatusText.textContent = "PlayWeb en línea";
    }
    setWakeBannerVisible(false);

    if (healthWasOffline) {
      healthWasOffline = false;
      toast("✅ Conexión con PlayWeb restablecida");
      fetchPlaylists({ silent: true, force: true });
    }
    return true;
  } catch (_) {
    healthWasOffline = true;
    if (els.serverStatusText) {
      els.serverStatusText.textContent = "Despertando servidor...";
    }
    setWakeBannerVisible(
      true,
      "⏳ Despertando servidor en Render... Reconectando automáticamente."
    );
    if (!reconnectTimer) {
      reconnectTimer = setTimeout(async () => {
        reconnectTimer = null;
        await checkBackendHealth();
      }, 3500);
    }
    return false;
  }
}

function startBackendHealthMonitor() {
  checkBackendHealth();

  // Keep-alive cada 4 minutos mientras la pestaña/TV esté abierta para evitar que Render duerma a mitad de sesión
  setInterval(() => {
    if (document.visibilityState === "visible") {
      checkBackendHealth();
    }
  }, 4 * 60 * 1000);

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      checkBackendHealth();
      if (getSyncKey()) pullAndMergeSyncProfile({ pushMerged: true });
    }
  });
}

bootstrap();
