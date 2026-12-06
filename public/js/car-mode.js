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
  cycleSleepTimer,
  seekRelative,
  adjustVolume,
  toggleMute,
  stopAudio,
} from "./player.js?v=9";
import { getAllPlaylists } from "./playlists.js?v=18";
import {
  createWakeWordController,
  isVoiceSupported,
  normalizeVoice,
  getWakeWord,
  interpretVoiceWithAI,
  createAiPushToTalk,
  findTrackInPlaylists,
} from "./voice.js?v=7";

let ctx = null;
let currentTab = "playlists"; // "playlists" | "favorites" | "recents" | "radios"
let selectedCarPlaylistId = null;
let cachedStations = [];
let wakeLockSentinel = null;
let isOpen = false;
let carVoiceCtrl = null;
const CAR_VOICE_AUTO_KEY = "playweb_car_voice_auto_v1";

function renderVoicePill(st) {
  if (!els.voiceBtn) return;
  const word = st.wakeWord || getWakeWord();
  els.voiceBtn.classList.toggle("active", st.listening && !st.armed);
  els.voiceBtn.classList.toggle("armed", st.armed);
  if (st.armed) {
    els.voiceBtn.textContent = "👂 Di tu orden...";
  } else if (st.listening && st.enabled) {
    els.voiceBtn.textContent = `🎙 "${word}..."`;
  } else if (st.blocked || st.enabled) {
    els.voiceBtn.textContent = `🎤 Activar "${word}"`;
  } else {
    els.voiceBtn.textContent = "🎤 Voz (off)";
  }
}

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
  voiceBtn: document.getElementById("carVoiceBtn"),
  aiVoiceBtn: document.getElementById("carAiVoiceBtn"),
  voiceWakeBtn: document.getElementById("carVoiceWakeBtn"),
  sleepBtn: document.getElementById("carSleepBtn"),
  tabs: document.getElementById("carSourceTabs"),
  subHeader: document.getElementById("carPlaylistSubHeader"),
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
    els.title.textContent = "Elige una lista o emisora";
    els.sub.textContent = isVoiceSupported() && (!carVoiceCtrl || carVoiceCtrl.isEnabled())
      ? `Di "${getWakeWord()}" + tu orden o toca abajo`
      : "Toca abajo para reproducir";
    els.cover.style.background = "linear-gradient(135deg, #6366f1, #ec4899)";
    els.cover.textContent = "🚗";
    els.playPauseBtn.classList.remove("is-loading");
    els.playPauseBtn.textContent = "▶";
    els.prevBtn.disabled = true;
    els.nextBtn.disabled = true;
    els.shuffleBtn.classList.add("hidden");
    els.repeatBtn.classList.add("hidden");
    els.retryRadioBtn.classList.add("hidden");
  } else {
    els.title.textContent = item.name || "Reproduciendo";
    if (st.status === "loading") {
      els.sub.textContent = st.mode === "radio" ? "Conectando emisora..." : "Cargando audio...";
    } else if (st.status === "paused") {
      els.sub.textContent = `En pausa · ${item.subtitle || ""}`;
    } else {
      els.sub.textContent = item.subtitle || (st.mode === "radio" ? "Radio en directo" : "Solo Audio");
    }

    const img = item.thumbnail || item.logo || "";
    if (img) {
      els.cover.style.background = item.color || "#0f172a";
      els.cover.innerHTML = `<img src="${ctx.escapeHtml(img)}" alt="" onerror="this.parentElement.textContent='${st.mode === "radio" ? "📻" : "🎵"}'" />`;
    } else {
      els.cover.style.background = item.color || "linear-gradient(135deg, #6366f1, #ec4899)";
      els.cover.textContent = st.mode === "radio" ? "📻" : "🎵";
    }

    els.playPauseBtn.classList.toggle("is-loading", st.status === "loading");
    els.playPauseBtn.textContent =
      st.status === "loading" ? "⏳" : st.status === "playing" ? "⏸" : "▶";

    const isMusic = st.mode === "music";
    els.prevBtn.disabled = !isMusic;
    els.nextBtn.disabled = !isMusic;
    els.shuffleBtn.classList.toggle("hidden", !isMusic);
    els.repeatBtn.classList.toggle("hidden", !isMusic);
    els.retryRadioBtn.classList.toggle("hidden", st.mode !== "radio");
    els.shuffleBtn.classList.toggle("active", st.shuffle);
    els.repeatBtn.classList.toggle("active", st.repeat);
  }

  if (els.sleepBtn) {
    els.sleepBtn.classList.toggle("active", Boolean(st.sleepLabel));
    els.sleepBtn.textContent = st.sleepLabel ? `⏲ ${st.sleepLabel}` : "⏲ Apagado";
  }

  renderCarGrid();
}

async function renderCarGrid() {
  if (!isOpen || !els.grid || !ctx) return;

  if (currentTab !== "playlists" || !selectedCarPlaylistId) {
    if (els.subHeader) els.subHeader.classList.add("hidden");
  }

  if (currentTab === "playlists") {
    const list = getAllPlaylists();

    // Si hay una lista abierta dentro de Modo Coche, mostrar sus canciones
    if (selectedCarPlaylistId) {
      const pl = list.find((p) => p.id === selectedCarPlaylistId);
      if (pl) {
        const items = pl.items || [];
        const activeKey = ctx.getActiveFavKey();
        if (els.subHeader) {
          els.subHeader.classList.remove("hidden");
          els.subHeader.innerHTML = `
            <button type="button" class="car-sub-btn" id="carBackToPlaylistsBtn">← Listas</button>
            <div class="car-sub-title">🎶 ${ctx.escapeHtml(pl.name)} (${items.length})</div>
            <button type="button" class="car-sub-btn primary" id="carPlayWholePlBtn" ${items.length ? "" : "disabled"}>▶ Toda</button>
          `;
          document.getElementById("carBackToPlaylistsBtn").onclick = () => {
            selectedCarPlaylistId = null;
            renderCarGrid();
          };
          document.getElementById("carPlayWholePlBtn").onclick = () => {
            if (items.length) {
              playAudioTrack(items[0], items, 0, pl.id);
              syncCarModeUI();
            }
          };
        }

        if (!items.length) {
          els.grid.innerHTML = `<div class="empty-state"><h3>Esta lista está vacía</h3><p>Añade canciones desde Vídeos y Música o vuelve a otra lista.</p></div>`;
          return;
        }

        els.grid.innerHTML = items
          .map((t, idx) => {
            const isPlaying = activeKey === `music:${t.videoId}`;
            return `
              <button type="button" class="car-tile ${isPlaying ? "active" : ""}" data-kind="pl-track" data-pl-id="${ctx.escapeHtml(pl.id)}" data-idx="${idx}">
                <div class="car-tile-icon" style="background:#1e293b;">
                  ${t.thumbnail ? `<img src="${ctx.escapeHtml(t.thumbnail)}" alt="" loading="lazy" onerror="this.remove()" />` : "🎵"}
                </div>
                <div class="car-tile-text">
                  <div class="car-tile-title">${isPlaying ? "▶ " : `${idx + 1}. `}${ctx.escapeHtml(t.title)}</div>
                  <div class="car-tile-sub">${ctx.escapeHtml(t.channel || "Música")}${t.duration ? ` · ${ctx.escapeHtml(t.duration)}` : ""}</div>
                </div>
              </button>
            `;
          })
          .join("");
        return;
      }
      selectedCarPlaylistId = null;
      if (els.subHeader) els.subHeader.classList.add("hidden");
    }

    if (!list.length) {
      els.grid.innerHTML = `<div class="empty-state"><h3>Sin listas todavía</h3><p>Crea o importa una lista en Mis Listas o cambia a <strong>Radios</strong>.</p></div>`;
      return;
    }

    els.grid.innerHTML = list
      .map((pl) => {
        const items = pl.items || [];
        const cover = items[0]?.thumbnail || "";
        return `
          <div class="car-tile car-pl-card" data-kind="playlist-open" data-id="${ctx.escapeHtml(pl.id)}">
            <div class="car-tile-icon" style="background:linear-gradient(135deg,#6366f1,#ec4899);">
              ${cover ? `<img src="${ctx.escapeHtml(cover)}" alt="" onerror="this.remove()" />` : "🎶"}
            </div>
            <div class="car-tile-text">
              <div class="car-tile-title">${ctx.escapeHtml(pl.name)}</div>
              <div class="car-tile-sub">${items.length} canción${items.length === 1 ? "" : "es"} · Toca para abrir</div>
            </div>
            <button type="button" class="car-quick-play" data-kind="playlist-play" data-id="${ctx.escapeHtml(pl.id)}" title="Reproducir lista">▶</button>
          </div>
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

  if (currentTab === "recents") {
    const recs = (ctx.getRecents ? ctx.getRecents() : []).filter(
      (r) => r.kind === "radio" || r.kind === "music" || r.kind === "youtube"
    );
    if (!recs.length) {
      els.grid.innerHTML = `<div class="empty-state"><h3>Sin escuchas recientes</h3><p>Lo que escuches aparecerá aquí para volver en un toque.</p></div>`;
      return;
    }
    const activeKey = ctx.getActiveFavKey();
    els.grid.innerHTML = recs
      .map((r, idx) => {
        const thumb = r.thumbnail || r.logo || "";
        const ico = r.kind === "radio" ? "📻" : "🎵";
        return `
          <button type="button" class="car-tile ${activeKey === r.favKey ? "active" : ""}" data-kind="recent" data-idx="${idx}">
            <div class="car-tile-icon" style="background:${r.color || "#334155"}">
              ${thumb ? `<img src="${ctx.escapeHtml(thumb)}" alt="" onerror="this.remove()" />` : ico}
            </div>
            <div class="car-tile-text">
              <div class="car-tile-title">${ctx.escapeHtml(r.name)}</div>
              <div class="car-tile-sub">${ctx.escapeHtml(r.subtitle || r.groupName || "Reciente")}</div>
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
  ctx?.onCarModeToggle?.(true);
  els.overlay.classList.remove("hidden");
  document.body.classList.add("car-mode-open");
  acquireWakeLock();
  syncCarModeUI();
  if (isVoiceSupported() && carVoiceCtrl && carVoiceCtrl.isEnabled() && !carVoiceCtrl.isBlocked()) {
    carVoiceCtrl.start({ armNow: false, silent: false });
  }
}

export function closeCarMode() {
  if (!els.overlay) return;
  isOpen = false;
  if (carVoiceCtrl) carVoiceCtrl.stop();
  els.overlay.classList.add("hidden");
  document.body.classList.remove("car-mode-open");
  releaseWakeLock();
  ctx?.onCarModeToggle?.(false);
}

export function initCarMode(appCtx) {
  ctx = appCtx;

  const openBtns = [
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
  if (els.sleepBtn) {
    els.sleepBtn.addEventListener("click", () => {
      cycleSleepTimer();
      syncCarModeUI();
    });
  }

  // Asistente de voz en Modo Coche usando módulo compartido voice.js ("Picha")
  const stepCarFavoriteOrStation = async (dir) => {
    const audioFavs = (ctx.getFavorites ? ctx.getFavorites() : []).filter(
      (f) => f.kind === "radio" || f.kind === "music" || f.kind === "youtube"
    );
    if (audioFavs.length > 0) {
      const activeKey = ctx.getActiveFavKey ? ctx.getActiveFavKey() : "";
      const curIdx = audioFavs.findIndex((f) => f.favKey === activeKey);
      const nextIdx = curIdx >= 0 ? (curIdx + dir + audioFavs.length) % audioFavs.length : 0;
      const picked = audioFavs[nextIdx];
      if (picked.kind === "radio") playRadio(picked);
      else if (picked.videoId) playAudioTrack({ videoId: picked.videoId, title: picked.name, channel: picked.channel || picked.subtitle });
      ctx.toast(`${dir > 0 ? "⏭" : "⏮"} ${picked.name}`);
      syncCarModeUI();
      return;
    }
    await ensureRadiosLoaded();
    if (cachedStations.length > 0) {
      const activeKey = ctx.getActiveFavKey ? ctx.getActiveFavKey() : "";
      const curIdx = cachedStations.findIndex((s) => `radio:${s.id || s.stream}` === activeKey);
      const nextIdx = curIdx >= 0 ? (curIdx + dir + cachedStations.length) % cachedStations.length : 0;
      const s = cachedStations[nextIdx];
      playRadio({ ...s, favKey: `radio:${s.id || s.stream}`, kind: "radio" });
      ctx.toast(`${dir > 0 ? "⏭" : "⏮"} ${s.name}`);
      syncCarModeUI();
    }
  };

  const buildCarAiContext = () => ({
    view: "car",
    inCarMode: true,
    playlists: getAllPlaylists().map((p) => p.name).slice(0, 25),
    favorites: (ctx.getFavorites ? ctx.getFavorites() : []).map((f) => f.name).slice(0, 20),
    radios: cachedStations.map((s) => s.name).slice(0, 30),
  });

  const executeCarParsedOrder = async (parsed, spoken, commandPart = "", { allowAiFallback = true } = {}) => {
    if (!parsed) return;
    if (parsed.type === "cmd") {
      const st = getAudioPlaybackState();
      switch (parsed.action) {
        case "help":
          ctx.toast(`🎙 Di "${getWakeWord()}": radios, listas, favoritos, pausa, siguiente, sube volumen, baja, abre el 1 o "buscar ..."`);
          return;
        case "play_pause":
          toggleAudioPlayPause();
          syncCarModeUI();
          return;
        case "pause":
          if (st.item && !st.isPaused) {
            toggleAudioPlayPause();
            ctx.toast("⏸ En pausa");
          } else {
            ctx.toast(st.item ? "Ya estaba en pausa" : "No hay nada reproduciéndose");
          }
          syncCarModeUI();
          return;
        case "play":
          if (st.item) {
            if (st.isPaused) toggleAudioPlayPause();
            ctx.toast("▶ Reproduciendo");
          } else {
            await stepCarFavoriteOrStation(1);
          }
          syncCarModeUI();
          return;
        case "stop":
          stopAudio();
          ctx.toast("⏹ Reproducción detenida");
          syncCarModeUI();
          return;
        case "next":
          if (st.mode === "music" && st.queueLength > 1) {
            nextAudioTrack();
            ctx.toast("⏭ Siguiente");
          } else {
            await stepCarFavoriteOrStation(1);
          }
          syncCarModeUI();
          return;
        case "prev":
          if (st.mode === "music" && st.queueLength > 1) {
            prevAudioTrack();
            ctx.toast("⏮ Anterior");
          } else {
            await stepCarFavoriteOrStation(-1);
          }
          syncCarModeUI();
          return;
        case "seek_fwd":
          seekRelative(15);
          ctx.toast("⏩ +15s");
          return;
        case "seek_back":
          seekRelative(-15);
          ctx.toast("⏪ -15s");
          return;
        case "vol_up": {
          const v = adjustVolume(0.15);
          ctx.toast(`🔊 Volumen ${Math.round(v * 100)}%`);
          return;
        }
        case "vol_down": {
          const v = adjustVolume(-0.15);
          ctx.toast(`🔉 Volumen ${Math.round(v * 100)}%`);
          return;
        }
        case "mute": {
          const muted = toggleMute();
          ctx.toast(muted ? "🔇 Silenciado" : "🔊 Sonido activado");
          return;
        }
        case "unmute": {
          adjustVolume(0);
          const audioEl = document.getElementById("html5Audio");
          if (audioEl && audioEl.muted) toggleMute();
          ctx.toast("🔊 Sonido activado");
          return;
        }
        case "shuffle":
          toggleAudioShuffle();
          syncCarModeUI();
          return;
        case "repeat":
          toggleAudioRepeat();
          syncCarModeUI();
          return;
        case "retry_radio":
          retryCurrentRadio();
          return;
        case "sleep":
          cycleSleepTimer();
          syncCarModeUI();
          return;
        case "car_tab": {
          const btn = els.tabs?.querySelector(`[data-tab="${parsed.value}"]`);
          if (btn) btn.click();
          ctx.toast(`📂 Pestaña ${parsed.label || parsed.value}`);
          return;
        }
        case "scroll_down":
          if (els.grid) els.grid.scrollBy({ top: 320, behavior: "smooth" });
          return;
        case "scroll_up":
          if (els.grid) els.grid.scrollBy({ top: -320, behavior: "smooth" });
          return;
        case "scroll_top":
          if (els.grid) els.grid.scrollTo({ top: 0, behavior: "smooth" });
          return;
        case "open_index": {
          const tiles = els.grid ? Array.from(els.grid.querySelectorAll(".car-tile")) : [];
          const target = tiles[(parsed.value || 1) - 1];
          if (target) target.click();
          else ctx.toast(`No hay elemento ${parsed.value} en esta lista`);
          return;
        }
        case "play_fav_index": {
          const favs = (ctx.getFavorites ? ctx.getFavorites() : []).filter(
            (f) => f.kind === "radio" || f.kind === "music" || f.kind === "youtube"
          );
          const f = favs[(parsed.value || 1) - 1];
          if (!f) {
            ctx.toast(`No hay favorito ${parsed.value}`);
            return;
          }
          if (f.kind === "radio") playRadio(f);
          else if (f.videoId) playAudioTrack({ videoId: f.videoId, title: f.name, channel: f.channel || f.subtitle });
          syncCarModeUI();
          return;
        }
        case "car_close":
        case "back":
          closeCarMode();
          return;
      }
    }

    if (parsed.type === "unknown") {
      if (allowAiFallback && (commandPart || spoken)) {
        await ensureRadiosLoaded();
        const ai = await interpretVoiceWithAI(commandPart || spoken, buildCarAiContext());
        if (ai && ai.action && ai.action !== "unknown") {
          if (ai.reply) ctx.toast(`🤖 ${ai.reply}`);
          await executeCarAiDecision(ai);
          return;
        }
      }
      ctx.toast(`No entendí "${spoken}". Di "ayuda" o "buscar ..."`);
      return;
    }

    if (parsed.type === "play_track_in_playlist") {
      const match = findTrackInPlaylists(getAllPlaylists(), parsed.query, parsed.playlist || "", selectedCarPlaylistId);
      if (!match) {
        ctx.toast(parsed.playlist
          ? `No encontré "${parsed.query}" en la lista "${parsed.playlist}"`
          : `No encontré "${parsed.query}" en tus listas`);
        return;
      }
      playAudioTrack(match.track, match.playlist.items, match.index, match.playlist.id);
      syncCarModeUI();
      ctx.toast(`🎵 ${match.track.title} · en "${match.playlist.name}"`);
      return;
    }

    if (parsed.type === "open_playlist" || parsed.type === "play_playlist") {
      const pq = normalizeVoice(parsed.query);
      const pl = getAllPlaylists().find((p) => normalizeVoice(p.name).includes(pq));
      if (!pl) {
        ctx.toast(`No encontré la lista "${parsed.query}"`);
        return;
      }
      if (parsed.type === "open_playlist") {
        currentTab = "playlists";
        selectedCarPlaylistId = pl.id;
        els.tabs?.querySelectorAll(".car-tab-btn").forEach((b) => b.classList.toggle("active", b.dataset.tab === "playlists"));
        renderCarGrid();
        ctx.toast(`📂 Lista "${pl.name}"`);
      } else if (pl.items?.length) {
        playAudioTrack(pl.items[0], pl.items, 0, pl.id);
        syncCarModeUI();
        ctx.toast(`🎶 Reproduciendo "${pl.name}"`);
      }
      return;
    }

    const q = parsed.query || normalizeVoice(spoken);
    await ensureRadiosLoaded();
    const radioMatch = cachedStations.find((s) => normalizeVoice(s.name).includes(q));
    if (radioMatch) {
      playRadio({ ...radioMatch, favKey: `radio:${radioMatch.id || radioMatch.stream}`, kind: "radio" });
      syncCarModeUI();
      return;
    }
    const plMatch = getAllPlaylists().find((p) => normalizeVoice(p.name).includes(q) && p.items?.length);
    if (plMatch) {
      playAudioTrack(plMatch.items[0], plMatch.items, 0, plMatch.id);
      syncCarModeUI();
      return;
    }
    const favMatch = (ctx.getFavorites ? ctx.getFavorites() : []).find(
      (f) => (f.kind === "radio" || f.kind === "music" || f.kind === "youtube") && normalizeVoice(f.name).includes(q)
    );
    if (favMatch) {
      if (favMatch.kind === "radio") playRadio(favMatch);
      else if (favMatch.videoId) playAudioTrack({ videoId: favMatch.videoId, title: favMatch.name, channel: favMatch.channel || favMatch.subtitle });
      syncCarModeUI();
      return;
    }

    const inPlMatch = findTrackInPlaylists(getAllPlaylists(), q, "", selectedCarPlaylistId);
    if (inPlMatch) {
      playAudioTrack(inPlMatch.track, inPlMatch.playlist.items, inPlMatch.index, inPlMatch.playlist.id);
      syncCarModeUI();
      ctx.toast(`🎵 ${inPlMatch.track.title} · en "${inPlMatch.playlist.name}"`);
      return;
    }

    if (parsed.type !== "search_ui") {
      ctx.toast(`No encontré "${q}" en tus emisoras o listas. Di "buscar ${q}" para buscar fuera.`);
      return;
    }

    try {
      const res = await fetch(`/api/search?q=${encodeURIComponent(q)}&mode=music`);
      const data = await res.json();
      const first = (data.results || [])[0];
      if (first) {
        playAudioTrack(first, data.results.slice(0, 10), 0);
        syncCarModeUI();
      } else {
        ctx.toast(`No encontré "${q}"`);
      }
    } catch {
      ctx.toast("Error buscando por voz");
    }
  };

  const executeCarAiDecision = async (ai) => {
    if (!ai || !ai.action || ai.action === "unknown") {
      ctx.toast(ai?.reply || "No entendí la orden en Modo Coche");
      return;
    }
    if (ai.action === "open_playlist" || ai.action === "play_playlist") {
      await executeCarParsedOrder({ type: ai.action, query: ai.value || "" }, ai.value || "", "", { allowAiFallback: false });
    } else if (ai.action === "play_track_in_playlist") {
      const song = typeof ai.value === "object" ? (ai.value?.song || "") : String(ai.value || "");
      const playlist = typeof ai.value === "object" ? (ai.value?.playlist || "") : "";
      await executeCarParsedOrder({ type: "play_track_in_playlist", query: song, playlist }, song, "", { allowAiFallback: false });
    } else if (ai.action === "open_local") {
      await executeCarParsedOrder({ type: "open_local", query: ai.value || "" }, ai.value || "", "", { allowAiFallback: false });
    } else if (ai.action === "search_ui") {
      await executeCarParsedOrder({ type: "search_ui", query: ai.value || "" }, ai.value || "", "", { allowAiFallback: false });
    } else {
      await executeCarParsedOrder({ type: "cmd", action: ai.action, value: ai.value }, "", "", { allowAiFallback: false });
    }
  };

  if (els.voiceBtn && isVoiceSupported()) {
    els.voiceBtn.classList.remove("hidden");
    if (els.voiceWakeBtn) {
      els.voiceWakeBtn.classList.remove("hidden");
      els.voiceWakeBtn.addEventListener("click", () => ctx.openVoiceWakeModal?.());
    }
    window.addEventListener("playweb:wakeword-changed", () => {
      if (isOpen) syncCarModeUI();
    });
    carVoiceCtrl = createWakeWordController({
      storageKey: CAR_VOICE_AUTO_KEY,
      defaultAuto: true,
      inCarMode: true,
      toast: (msg) => ctx.toast(msg),
      onStateChange: renderVoicePill,
      onOrder: async (parsed, spoken, commandPart) => {
        ctx.toast(`🎤 "${spoken}"`);
        await executeCarParsedOrder(parsed, spoken, commandPart, { allowAiFallback: true });
      },
    });
    els.voiceBtn.addEventListener("click", () => carVoiceCtrl?.toggle());
  }

  if (els.aiVoiceBtn) {
    const carAiCtrl = createAiPushToTalk({
      inCarMode: true,
      toast: (msg) => ctx.toast(msg),
      getContext: buildCarAiContext,
      beforeListen: () => {
        ensureRadiosLoaded();
        carVoiceCtrl?.suspend();
      },
      afterListen: () => carVoiceCtrl?.resume({ silent: true }),
      onStateChange: (st) => {
        els.aiVoiceBtn.classList.toggle("ai-recording", st === "recording");
        els.aiVoiceBtn.classList.toggle("ai-thinking", st === "thinking");
        els.aiVoiceBtn.textContent = st === "recording" ? "🎙 Habla..." : st === "thinking" ? "🤖..." : "🤖 IA";
      },
      onResolved: async ({ source, transcript, parsed, ai, reply }) => {
        if (source === "local" && parsed) {
          await executeCarParsedOrder(parsed, transcript, transcript, { allowAiFallback: true });
        } else if (ai) {
          if (reply) ctx.toast(`🤖 ${reply}`);
          await executeCarAiDecision(ai);
        }
      },
    });
    els.aiVoiceBtn.addEventListener("click", () => carAiCtrl.trigger());
  }

  if (els.tabs) {
    els.tabs.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-tab]");
      if (!btn) return;
      currentTab = btn.dataset.tab || "playlists";
      selectedCarPlaylistId = null;
      els.tabs.querySelectorAll(".car-tab-btn").forEach((b) => b.classList.toggle("active", b === btn));
      renderCarGrid();
    });
  }

  if (els.grid) {
    els.grid.addEventListener("click", (e) => {
      const quickPlay = e.target.closest('[data-kind="playlist-play"]');
      if (quickPlay) {
        e.stopPropagation();
        const pl = getAllPlaylists().find((p) => p.id === quickPlay.dataset.id);
        if (!pl || !pl.items || !pl.items.length) {
          ctx.toast("Esta lista está vacía");
          return;
        }
        playAudioTrack(pl.items[0], pl.items, 0, pl.id);
        syncCarModeUI();
        return;
      }

      const tile = e.target.closest("[data-kind]");
      if (!tile) return;
      const kind = tile.dataset.kind;

      if (kind === "playlist-open") {
        selectedCarPlaylistId = tile.dataset.id;
        renderCarGrid();
        if (els.grid) els.grid.scrollTop = 0;
        return;
      }

      if (kind === "pl-track") {
        const pl = getAllPlaylists().find((p) => p.id === tile.dataset.plId);
        const idx = parseInt(tile.dataset.idx, 10);
        if (!pl || !pl.items || !pl.items[idx]) return;
        playAudioTrack(pl.items[idx], pl.items, idx, pl.id);
        syncCarModeUI();
        return;
      }

      if (kind === "fav" || kind === "recent") {
        const list =
          kind === "recent"
            ? (ctx.getRecents ? ctx.getRecents() : []).filter(
                (f) => f.kind === "radio" || f.kind === "music" || f.kind === "youtube"
              )
            : (ctx.getFavorites ? ctx.getFavorites() : []).filter(
                (f) => f.kind === "radio" || f.kind === "music" || f.kind === "youtube"
              );
        const f = list[parseInt(tile.dataset.idx, 10)];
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

  window.addEventListener("playweb:playlists-updated", () => {
    if (!isOpen) return;
    const prevScroll = els.grid ? els.grid.scrollTop : 0;
    renderCarGrid();
    if (els.grid) els.grid.scrollTop = prevScroll;
    syncCarModeUI();
  });

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && isOpen) {
      acquireWakeLock();
      if (carVoiceCtrl && carVoiceCtrl.isEnabled() && !carVoiceCtrl.isBlocked() && !carVoiceCtrl.isListening()) {
        carVoiceCtrl.start({ armNow: false, silent: true });
      }
    }
  });

  return {
    open: openCarMode,
    close: closeCarMode,
    sync: syncCarModeUI,
  };
}
