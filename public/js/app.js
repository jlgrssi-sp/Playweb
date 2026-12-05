import { initPlayer, playRadio, playAudioTrack, playVideo, playYouTube, getActiveItem } from "./player.js?v=8";
import { initRadios, renderRadios } from "./radios.js?v=7";
import { initTv, renderTv } from "./tv.js?v=8";
import { initIptv, refreshIptvProfiles, openIptvByShareCode } from "./iptv.js?v=10";
import { initSearch, performSearch, renderResults } from "./search.js?v=12";
import { initPlaylists, renderPlaylists, openAddToPlaylistModal, fetchPlaylists, openPlaylistById } from "./playlists.js?v=17";
import { initMobileExperience, renderQrSvg } from "./mobile.js?v=3";
import { initTvRemote } from "./tv-remote.js?v=3";
import { initCarMode } from "./car-mode.js?v=4";
import {
  getSyncKey,
  generateSyncKey,
  linkSyncKey,
  unlinkSyncKey,
  pullCloudSyncProfile,
  pushCloudSyncProfile,
  mergeByKey,
} from "./sync.js?v=2";

let mobileCtrl = null;
let carModeCtrl = null;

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
  homeRecentsBlock: document.getElementById("homeRecentsBlock"),
  homeRecentsGrid: document.getElementById("homeRecentsGrid"),
  clearRecentsBtn: document.getElementById("clearRecentsBtn"),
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
  joinSyncKeyForm: document.getElementById("joinSyncKeyForm"),
  joinSyncKeyInput: document.getElementById("joinSyncKeyInput"),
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
    toast("Eliminado de favoritos");
  } else {
    favorites.unshift(item);
    added = true;
    toast("Guardado en favoritos");
  }
  saveStore(FAV_KEY, favorites);
  updateFavBadge();
  renderFavorites();
  schedulePushSyncProfile();
  return added;
}

function addRecent(item) {
  recents = recents.filter((r) => r.favKey !== item.favKey);
  recents.unshift(item);
  if (recents.length > 12) recents = recents.slice(0, 12);
  saveStore(RECENT_KEY, recents);
  renderRecents();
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

  container.innerHTML = list
    .map((item, idx) => {
      const icon = item.kind === "radio" ? "📻" : item.kind === "music" ? "🎵" : item.kind === "youtube" ? "🎬" : item.kind === "iptv" ? "📡" : "📺";
      const thumb = item.thumbnail || item.logo || "";
      const avatar = thumb
        ? `<img src="${escapeHtml(thumb)}" alt="" loading="lazy" onerror="this.remove()" />`
        : icon;
      return `
        <div class="media-card" data-idx="${idx}">
          ${allowRemoveFav ? `<button class="card-fav active" data-remove="${idx}" title="Quitar de favoritos">★</button>` : ""}
          <div class="card-top">
            <div class="station-avatar" style="background:${item.color || "#334155"}">${avatar}</div>
            <div style="min-width:0;flex:1;">
              <div class="card-title">${escapeHtml(item.name)}</div>
              <div class="card-sub">${escapeHtml(item.subtitle || item.groupName || item.kind)}</div>
            </div>
          </div>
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

function renderFavorites() {
  renderSavedCards(els.favoritesGrid, favorites, true);
}

function renderRecents() {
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
  window.scrollTo({ top: 0 });
  requestAnimationFrame(syncStickyHeaderMetrics);
}

let pushSyncTimer = null;

function schedulePushSyncProfile() {
  if (!getSyncKey()) return;
  if (pushSyncTimer) clearTimeout(pushSyncTimer);
  pushSyncTimer = setTimeout(async () => {
    pushSyncTimer = null;
    try {
      await pushCloudSyncProfile({
        favorites,
        privatePlaylists: loadStore(PLAYLISTS_KEY, []),
        iptvProfiles: loadStore(IPTV_PROFILES_KEY, []),
      });
    } catch (_) {}
  }, 600);
}

async function pullAndMergeSyncProfile({ pushMerged = true } = {}) {
  if (!getSyncKey()) return false;
  try {
    const cloud = await pullCloudSyncProfile();
    if (!cloud) {
      if (pushMerged) {
        await pushCloudSyncProfile({
          favorites,
          privatePlaylists: loadStore(PLAYLISTS_KEY, []),
          iptvProfiles: loadStore(IPTV_PROFILES_KEY, []),
        });
      }
      return true;
    }

    const mergedFavs = mergeByKey(favorites, cloud.favorites, (f) => f?.favKey);
    const localPl = loadStore(PLAYLISTS_KEY, []);
    const mergedPl = mergeByKey(localPl, cloud.privatePlaylists, (p) => p?.id);
    const localIptv = loadStore(IPTV_PROFILES_KEY, []);
    const mergedIptv = mergeByKey(localIptv, cloud.iptvProfiles, (p) => p?.id);

    const favChanged = JSON.stringify(mergedFavs) !== JSON.stringify(favorites);
    const plChanged = JSON.stringify(mergedPl) !== JSON.stringify(localPl);
    const iptvChanged = JSON.stringify(mergedIptv) !== JSON.stringify(localIptv);

    if (favChanged) {
      favorites = mergedFavs;
      saveStore(FAV_KEY, favorites);
      updateFavBadge();
      renderFavorites();
    }
    if (plChanged) {
      saveStore(PLAYLISTS_KEY, mergedPl);
      await fetchPlaylists({ silent: true });
    }
    if (iptvChanged) {
      saveStore(IPTV_PROFILES_KEY, mergedIptv);
      await refreshIptvProfiles();
    }

    if (pushMerged && (favChanged || plChanged || iptvChanged)) {
      await pushCloudSyncProfile({
        favorites: mergedFavs,
        privatePlaylists: mergedPl,
        iptvProfiles: mergedIptv,
      });
    }
    return true;
  } catch {
    return false;
  }
}

const appCtx = {
  escapeHtml,
  toast,
  isFavorite,
  getFavorites: () => favorites.slice(),
  toggleFavorite,
  addRecent,
  getActiveFavKey: () => getActiveItem()?.favKey || null,
  onLocalDataChanged: schedulePushSyncProfile,
};

// Inicialización
function bootstrap() {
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

  initPlayer({
    isFavorite,
    toggleFavorite,
    addRecent,
    toast,
    onAddToPlaylist: openAddToPlaylistModal,
    onPlaybackChange: () => {
      renderRadios();
      renderTv();
      renderResults();
      renderPlaylists();
      if (carModeCtrl) carModeCtrl.sync();
    },
  });

  mobileCtrl = initMobileExperience({ switchView, toast });
  initTvRemote({ toast });
  carModeCtrl = initCarMode(appCtx);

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

  initSearch(appCtx);
  initPlaylists(appCtx);
  initStickyHeaderLayout();

  // Manejar enlaces profundos: ?sync=PW-XXXX-YYYY y ?view=playlists&playlist=<id>
  handleUrlDeepLinks(updateSyncModalUI);

  // Keep-alive y reconexión automática para instancias gratuitas de Render
  startBackendHealthMonitor();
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
  const syncParam = params.get("sync");
  const playlistParam = params.get("playlist");
  const iptvCodeParam = hashParams.get("iptvCode") || params.get("iptvCode");
  const viewParam = params.get("view");
  const modeParam = params.get("mode");

  if (hashParams.has("iptvCode") && window.history?.replaceState) {
    // Limpiar el secreto de la barra de direcciones tras leerlo
    window.history.replaceState(null, "", window.location.pathname + window.location.search);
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
