import { initPlayer, playRadio, playAudioTrack, playVideo, playYouTube, getActiveItem } from "./player.js?v=5";
import { initRadios, renderRadios } from "./radios.js?v=5";
import { initTv, renderTv } from "./tv.js?v=5";
import { initIptv, refreshIptvProfiles } from "./iptv.js?v=5";
import { initSearch, performSearch, renderResults } from "./search.js?v=9";
import { initPlaylists, renderPlaylists, openAddToPlaylistModal, fetchPlaylists } from "./playlists.js?v=9";
import { initMobileExperience } from "./mobile.js?v=1";

let mobileCtrl = null;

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
  backupBtnSidebar: document.getElementById("backupBtnSidebar"),
  backupBtnTop: document.getElementById("backupBtnTop"),
  backupModal: document.getElementById("backupModal"),
  closeBackupModalBtn: document.getElementById("closeBackupModalBtn"),
  exportBackupBtn: document.getElementById("exportBackupBtn"),
  importBackupInput: document.getElementById("importBackupInput"),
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
}

const appCtx = {
  escapeHtml,
  toast,
  isFavorite,
  toggleFavorite,
  addRecent,
  getActiveFavKey: () => getActiveItem()?.favKey || null,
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
  if (els.backupBtnSidebar) els.backupBtnSidebar.addEventListener("click", openBackupModal);
  if (els.backupBtnTop) els.backupBtnTop.addEventListener("click", openBackupModal);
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
        if (Array.isArray(data.playlists)) {
          saveStore(PLAYLISTS_KEY, data.playlists);
          await fetchPlaylists();
        }
        if (Array.isArray(data.iptvProfiles)) {
          saveStore(IPTV_PROFILES_KEY, data.iptvProfiles);
          await refreshIptvProfiles();
        }
        closeBackupModal();
        toast("Copia de seguridad restaurada correctamente");
      } catch (err) {
        toast("Archivo de copia no válido");
      } finally {
        els.importBackupInput.value = "";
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
    },
  });

  mobileCtrl = initMobileExperience({ switchView, toast });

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

  initSearch(appCtx);
  initPlaylists(appCtx);

  // Comprobar conexión con el servidor PlayWeb
  checkBackendHealth();
}

async function checkBackendHealth() {
  try {
    const res = await fetch("/api/health", { cache: "no-store" });
    if (res.ok && els.serverStatusText) {
      els.serverStatusText.textContent = "PlayWeb en línea";
    }
  } catch (_) {
    if (els.serverStatusText) {
      els.serverStatusText.textContent = "Sin conexión al servidor";
    }
  }
}

bootstrap();
