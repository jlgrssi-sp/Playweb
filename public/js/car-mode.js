import {
  playRadio,
  playAudioTrack,
  getAudioPlaybackState,
  toggleAudioPlayPause,
  nextAudioTrack,
  prevAudioTrack,
  toggleAudioShuffle,
  toggleAudioRepeat,
  retryCurrentRadio,
} from "./player.js?v=6";
import { getAllPlaylists } from "./playlists.js?v=11";

let ctx = null;
let currentTab = "playlists"; // "playlists" | "favorites" | "radios"
let cachedStations = [];
let wakeLockSentinel = null;
let isOpen = false;

const els = {
  overlay: document.getElementById("carModeOverlay"),
  closeBtn: document.getElementById("carModeCloseBtn"),
  wakeBadge: document.getElementById("carModeWakeBadge"),
  cover: document.getElementById("carNowCover"),
  title: document.getElementById("carNowTitle"),
  sub: document.getElementById("carNowSub"),
  prevBtn: document.getElementById("carPrevBtn"),
  playPauseBtn: document.getElementById("carPlayPauseBtn"),
  nextBtn: document.getElementById("carNextBtn"),
  shuffleBtn: document.getElementById("carShuffleBtn"),
  repeatBtn: document.getElementById("carRepeatBtn"),
  retryRadioBtn: document.getElementById("carRetryRadioBtn"),
  tabs: document.getElementById("carSourceTabs"),
  grid: document.getElementById("carItemsGrid"),
};

async function acquireWakeLock() {
  if (!isOpen || !("wakeLock" in navigator)) {
    updateWakeBadge(false);
    return;
  }
  try {
    if (wakeLockSentinel && !wakeLockSentinel.released) return;
    wakeLockSentinel = await navigator.wakeLock.request("screen");
    wakeLockSentinel.addEventListener("release", () => {
      updateWakeBadge(false);
    });
    updateWakeBadge(true);
  } catch {
    updateWakeBadge(false);
  }
}

async function releaseWakeLock() {
  if (wakeLockSentinel) {
    try {
      await wakeLockSentinel.release();
    } catch (_) {}
    wakeLockSentinel = null;
  }
  updateWakeBadge(false);
}

function updateWakeBadge(active) {
  if (!els.wakeBadge) return;
  els.wakeBadge.textContent = active ? "☀ Pantalla activa" : "🚗 Modo seguro";
  els.wakeBadge.classList.toggle("active", active);
}

async function ensureRadiosLoaded() {
  if (cachedStations.length) return cachedStations;
  try {
    const res = await fetch("/api/radios");
    const data = await res.json();
    const groups = Object.fromEntries((data.groups || []).map((g) => [g.id, g.name]));
    cachedStations = (data.stations || []).map((s) => ({
      ...s,
      groupName: groups[s.group] || "Radio España",
    }));
  } catch (_) {}
  return cachedStations;
}

export function syncCarModeUI() {
  if (!isOpen || !els.overlay) return;
  const st = getAudioPlaybackState();
  const item = st.item;

  if (!item) {
    els.title.textContent = "Elige una lista o emisora abajo";
    els.sub.textContent = "Controles grandes y pantalla siempre encendida";
    els.cover.style.background = "linear-gradient(135deg, #6366f1, #ec4899)";
    els.cover.textContent = "🚗";
    els.playPauseBtn.textContent = "▶";
    els.prevBtn.disabled = true;
    els.nextBtn.disabled = true;
    els.shuffleBtn.classList.add("hidden");
    els.repeatBtn.classList.add("hidden");
    els.retryRadioBtn.classList.add("hidden");
  } else {
    els.title.textContent = item.name || "Reproduciendo";
    els.sub.textContent = item.subtitle || (st.mode === "radio" ? "Radio en directo" : "Solo Audio");
    const img = item.thumbnail || item.logo || "";
    if (img) {
      els.cover.style.background = item.color || "#0f172a";
      els.cover.innerHTML = `<img src="${ctx.escapeHtml(img)}" alt="" onerror="this.parentElement.textContent='${st.mode === "radio" ? "📻" : "🎵"}'" />`;
    } else {
      els.cover.style.background = item.color || "linear-gradient(135deg, #6366f1, #ec4899)";
      els.cover.textContent = st.mode === "radio" ? "📻" : "🎵";
    }
    els.playPauseBtn.textContent = st.isPaused ? "▶" : "⏸";

    const isMusic = st.mode === "music";
    els.prevBtn.disabled = !isMusic;
    els.nextBtn.disabled = !isMusic;
    els.shuffleBtn.classList.toggle("hidden", !isMusic);
    els.repeatBtn.classList.toggle("hidden", !isMusic);
    els.retryRadioBtn.classList.toggle("hidden", st.mode !== "radio");
    els.shuffleBtn.classList.toggle("active", st.shuffle);
    els.repeatBtn.classList.toggle("active", st.repeat);
  }

  renderCarGrid();
}

async function renderCarGrid() {
  if (!isOpen || !els.grid || !ctx) return;

  if (currentTab === "playlists") {
    const list = getAllPlaylists();
    if (!list.length) {
      els.grid.innerHTML = `<div class="empty-state"><h3>Sin listas todavía</h3><p>Crea o importa una lista en Mis Listas o cambia a <strong>Radios</strong>.</p></div>`;
      return;
    }
    els.grid.innerHTML = list
      .map((pl) => {
        const items = pl.items || [];
        const cover = items[0]?.thumbnail || "";
        return `
          <button type="button" class="car-tile" data-kind="playlist" data-id="${ctx.escapeHtml(pl.id)}">
            <div class="car-tile-icon" style="background:linear-gradient(135deg,#6366f1,#ec4899);">
              ${cover ? `<img src="${ctx.escapeHtml(cover)}" alt="" onerror="this.remove()" />` : "🎶"}
            </div>
            <div class="car-tile-text">
              <div class="car-tile-title">${ctx.escapeHtml(pl.name)}</div>
              <div class="car-tile-sub">${items.length} canción${items.length === 1 ? "" : "es"}</div>
            </div>
          </button>
        `;
      })
      .join("");
    return;
  }

  if (currentTab === "favorites") {
    const favs = (ctx.getFavorites ? ctx.getFavorites() : []).filter(
      (f) => f.kind === "radio" || f.kind === "music" || f.kind === "youtube"
    );
    if (!favs.length) {
      els.grid.innerHTML = `<div class="empty-state"><h3>Sin favoritos de audio</h3><p>Marca ☆ en tus emisoras o canciones favoritas para tenerlas aquí a un toque.</p></div>`;
      return;
    }
    const activeKey = ctx.getActiveFavKey();
    els.grid.innerHTML = favs
      .map((f, idx) => {
        const thumb = f.thumbnail || f.logo || "";
        const ico = f.kind === "radio" ? "📻" : "🎵";
        return `
          <button type="button" class="car-tile ${activeKey === f.favKey ? "active" : ""}" data-kind="fav" data-idx="${idx}">
            <div class="car-tile-icon" style="background:${f.color || "#334155"}">
              ${thumb ? `<img src="${ctx.escapeHtml(thumb)}" alt="" onerror="this.remove()" />` : ico}
            </div>
            <div class="car-tile-text">
              <div class="car-tile-title">${ctx.escapeHtml(f.name)}</div>
              <div class="car-tile-sub">${ctx.escapeHtml(f.subtitle || f.groupName || "Favorito")}</div>
            </div>
          </button>
        `;
      })
      .join("");
    return;
  }

  // Radios España
  if (!cachedStations.length) {
    els.grid.innerHTML = `<div class="empty-state"><p>Cargando emisoras...</p></div>`;
    await ensureRadiosLoaded();
  }
  const activeKey = ctx.getActiveFavKey();
  els.grid.innerHTML = cachedStations
    .map((s, idx) => {
      const favKey = `radio:${s.id || s.stream}`;
      return `
        <button type="button" class="car-tile ${activeKey === favKey ? "active" : ""}" data-kind="radio" data-idx="${idx}">
          <div class="car-tile-icon" style="background:${s.color || "#3b82f6"}">
            ${s.logo ? `<img src="${ctx.escapeHtml(s.logo)}" alt="" onerror="this.remove()" />` : "📻"}
          </div>
          <div class="car-tile-text">
            <div class="car-tile-title">${ctx.escapeHtml(s.name)}</div>
            <div class="car-tile-sub">${ctx.escapeHtml(s.groupName || "Radio")}</div>
          </div>
        </button>
      `;
    })
    .join("");
}

export function openCarMode() {
  if (!els.overlay) return;
  isOpen = true;
  els.overlay.classList.remove("hidden");
  document.body.classList.add("car-mode-open");
  acquireWakeLock();
  syncCarModeUI();
}

export function closeCarMode() {
  if (!els.overlay) return;
  isOpen = false;
  els.overlay.classList.add("hidden");
  document.body.classList.remove("car-mode-open");
  releaseWakeLock();
}

export function initCarMode(appCtx) {
  ctx = appCtx;

  const openBtns = [
    document.getElementById("carModeBtnSidebar"),
    document.getElementById("carModeBtnTop"),
    document.getElementById("carModeBtnMobile"),
    document.getElementById("carModeBtnHome"),
  ].filter(Boolean);
  openBtns.forEach((b) => b.addEventListener("click", openCarMode));

  if (els.closeBtn) els.closeBtn.addEventListener("click", closeCarMode);
  if (els.playPauseBtn) els.playPauseBtn.addEventListener("click", toggleAudioPlayPause);
  if (els.prevBtn) els.prevBtn.addEventListener("click", prevAudioTrack);
  if (els.nextBtn) els.nextBtn.addEventListener("click", nextAudioTrack);
  if (els.shuffleBtn) els.shuffleBtn.addEventListener("click", () => {
    toggleAudioShuffle();
    syncCarModeUI();
  });
  if (els.repeatBtn) els.repeatBtn.addEventListener("click", () => {
    toggleAudioRepeat();
    syncCarModeUI();
  });
  if (els.retryRadioBtn) els.retryRadioBtn.addEventListener("click", retryCurrentRadio);

  if (els.tabs) {
    els.tabs.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-tab]");
      if (!btn) return;
      currentTab = btn.dataset.tab || "playlists";
      els.tabs.querySelectorAll(".car-tab-btn").forEach((b) => b.classList.toggle("active", b === btn));
      renderCarGrid();
    });
  }

  if (els.grid) {
    els.grid.addEventListener("click", (e) => {
      const tile = e.target.closest(".car-tile");
      if (!tile) return;
      const kind = tile.dataset.kind;

      if (kind === "playlist") {
        const pl = getAllPlaylists().find((p) => p.id === tile.dataset.id);
        if (!pl || !pl.items || !pl.items.length) {
          ctx.toast("Esta lista está vacía");
          return;
        }
        playAudioTrack(pl.items[0], pl.items, 0, pl.id);
        syncCarModeUI();
        return;
      }

      if (kind === "fav") {
        const favs = (ctx.getFavorites ? ctx.getFavorites() : []).filter(
          (f) => f.kind === "radio" || f.kind === "music" || f.kind === "youtube"
        );
        const f = favs[parseInt(tile.dataset.idx, 10)];
        if (!f) return;
        if (f.kind === "radio") {
          playRadio(f);
        } else if (f.videoId) {
          playAudioTrack({
            videoId: f.videoId,
            title: f.name,
            channel: f.channel || f.subtitle,
            duration: f.duration || "",
            thumbnail: f.thumbnail || "",
          });
        }
        syncCarModeUI();
        return;
      }

      if (kind === "radio") {
        const s = cachedStations[parseInt(tile.dataset.idx, 10)];
        if (!s) return;
        playRadio({
          ...s,
          favKey: `radio:${s.id || s.stream}`,
          kind: "radio",
        });
        syncCarModeUI();
      }
    });
  }

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && isOpen) {
      acquireWakeLock();
    }
  });

  return {
    open: openCarMode,
    close: closeCarMode,
    sync: syncCarModeUI,
  };
}
