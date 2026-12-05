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

let ctx = null;
let currentTab = "playlists"; // "playlists" | "favorites" | "recents" | "radios"
let selectedCarPlaylistId = null;
let cachedStations = [];
let wakeLockSentinel = null;
let isOpen = false;
let voiceRecognition = null;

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
    els.sub.textContent = "Toca abajo para reproducir";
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

  // Asistente de voz en Modo Coche: control del reproductor + búsqueda inteligente
  const normalizeVoice = (s) =>
    String(s || "")
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[¡!¿?.,;:]/g, " ")
      .replace(/\s+/g, " ")
      .trim();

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

  const handleVoiceCommand = async (norm) => {
    const st = getAudioPlaybackState();

    if (/^(ayuda|comandos|que puedo decir|como funciona)$/.test(norm)) {
      ctx.toast('🎙 Di: "pausa", "continúa", "siguiente", "sube volumen", "silencio", "para" o "pon + emisora/canción"');
      return true;
    }
    if (/^(pausa|pausar|pausa la musica|en pausa|espera)$/.test(norm)) {
      if (st.item && !st.isPaused) {
        toggleAudioPlayPause();
        ctx.toast("⏸ En pausa");
      } else {
        ctx.toast(st.item ? "Ya estaba en pausa" : "No hay nada reproduciéndose");
      }
      syncCarModeUI();
      return true;
    }
    if (/^(reproduce|reproducir|continua|continuar|reanuda|reanudar|play|sigue|pon la musica|musica)$/.test(norm)) {
      if (st.item) {
        if (st.isPaused) toggleAudioPlayPause();
        ctx.toast("▶ Reproduciendo");
      } else {
        await stepCarFavoriteOrStation(1);
      }
      syncCarModeUI();
      return true;
    }
    if (/^(para|parar|deten|detener|stop|callate|apaga|apagar)$/.test(norm)) {
      stopAudio();
      ctx.toast("⏹ Reproducción detenida");
      syncCarModeUI();
      return true;
    }
    if (/^(siguiente|pasa|pasar|salta|saltar|proxima|siguiente cancion|otra|cambia)$/.test(norm)) {
      if (st.mode === "music" && st.queueLength > 1) {
        nextAudioTrack();
        ctx.toast("⏭ Siguiente");
      } else {
        await stepCarFavoriteOrStation(1);
      }
      syncCarModeUI();
      return true;
    }
    if (/^(anterior|atras|vuelve|volver|cancion anterior|previa)$/.test(norm)) {
      if (st.mode === "music" && st.queueLength > 1) {
        prevAudioTrack();
        ctx.toast("⏮ Anterior");
      } else {
        await stepCarFavoriteOrStation(-1);
      }
      syncCarModeUI();
      return true;
    }
    if (/^(adelanta|adelantar|avanza|avanzar)/.test(norm)) {
      seekRelative(15);
      ctx.toast("⏩ +15s");
      return true;
    }
    if (/^(retrocede|retroceder|rebobina|rebobinar)/.test(norm)) {
      seekRelative(-15);
      ctx.toast("⏪ -15s");
      return true;
    }
    if (/(sube|subir|mas alto|aumenta).*volumen|^(sube|mas alto|mas volumen)$/.test(norm)) {
      const v = adjustVolume(0.15);
      ctx.toast(`🔊 Volumen ${Math.round(v * 100)}%`);
      return true;
    }
    if (/(baja|bajar|mas bajo|disminuye).*volumen|^(baja|mas bajo|menos volumen)$/.test(norm)) {
      const v = adjustVolume(-0.15);
      ctx.toast(`🔉 Volumen ${Math.round(v * 100)}%`);
      return true;
    }
    if (/^(silencio|silencia|silenciar|mute|calla)$/.test(norm)) {
      const muted = toggleMute();
      ctx.toast(muted ? "🔇 Silenciado" : "🔊 Sonido activado");
      return true;
    }
    if (/^(quita el silencio|quitar silencio|activa sonido|con sonido|desilenciar)$/.test(norm)) {
      adjustVolume(0);
      const audioEl = document.getElementById("html5Audio");
      if (audioEl && audioEl.muted) toggleMute();
      ctx.toast("🔊 Sonido activado");
      return true;
    }
    if (/^(aleatorio|modo aleatorio|mezcla)$/.test(norm)) {
      toggleAudioShuffle();
      syncCarModeUI();
      return true;
    }
    if (/^(repetir|bucle|repite)$/.test(norm)) {
      toggleAudioRepeat();
      syncCarModeUI();
      return true;
    }
    if (/^(reconecta|reconectar|reintenta|reintentar)$/.test(norm)) {
      retryCurrentRadio();
      return true;
    }
    if (/^(temporizador|apagado automatico|duerme)$/.test(norm)) {
      cycleSleepTimer();
      syncCarModeUI();
      return true;
    }
    const tabMatch = norm.match(/^(?:ver |ir a |abre |pon )?(listas|mis listas|favoritos|recientes|radios)$/);
    if (tabMatch) {
      const rawTab = tabMatch[1];
      const mapTab = { listas: "playlists", "mis listas": "playlists", favoritos: "favorites", recientes: "recents", radios: "radios" };
      const targetTab = mapTab[rawTab];
      if (targetTab && els.tabs) {
        const btn = els.tabs.querySelector(`[data-tab="${targetTab}"]`);
        if (btn) btn.click();
        ctx.toast(`📂 Pestaña ${rawTab}`);
        return true;
      }
    }
    if (/^(salir|cerrar|cierra modo coche|salir del modo coche)$/.test(norm)) {
      closeCarMode();
      return true;
    }
    return false;
  };

  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (els.voiceBtn && SpeechRec) {
    els.voiceBtn.classList.remove("hidden");
    els.voiceBtn.addEventListener("click", () => {
      if (voiceRecognition) {
        try { voiceRecognition.stop(); } catch (_) {}
        voiceRecognition = null;
        els.voiceBtn.textContent = "🎤 Voz";
        els.voiceBtn.classList.remove("active");
        return;
      }
      const rec = new SpeechRec();
      voiceRecognition = rec;
      rec.lang = "es-ES";
      rec.interimResults = false;
      rec.maxAlternatives = 1;
      els.voiceBtn.textContent = "🎙 Escuchando...";
      els.voiceBtn.classList.add("active");
      ctx.toast('🎙 Di un comando ("pausa", "siguiente", "sube volumen") o pide una emisora/canción');
      rec.onresult = async (ev) => {
        const spoken = (ev.results?.[0]?.[0]?.transcript || "").trim();
        if (!spoken) return;
        ctx.toast(`🎤 "${spoken}"`);
        const norm = normalizeVoice(spoken);

        // 1. Comandos de control del reproductor y navegación
        if (await handleVoiceCommand(norm)) return;

        // 2. Limpiar verbos iniciales ("pon ...", "busca ...", "escucha ...")
        const strippedNorm = norm
          .replace(/^(por favor )?(ponme|pon|poner|reproduce|reproducir|busca|buscar|escucha|escuchar|quiero escuchar|quiero oir|abre) /, "")
          .trim();
        const searchQuery = strippedNorm || norm;

        // 3. Buscar primero en emisoras locales, listas o favoritos
        await ensureRadiosLoaded();
        const radioMatch = cachedStations.find((s) => normalizeVoice(s.name).includes(searchQuery));
        if (radioMatch) {
          playRadio({ ...radioMatch, favKey: `radio:${radioMatch.id || radioMatch.stream}`, kind: "radio" });
          syncCarModeUI();
          return;
        }
        const plMatch = getAllPlaylists().find(
          (p) => normalizeVoice(p.name).includes(searchQuery) && p.items?.length
        );
        if (plMatch) {
          playAudioTrack(plMatch.items[0], plMatch.items, 0, plMatch.id);
          syncCarModeUI();
          return;
        }
        const favMatch = (ctx.getFavorites ? ctx.getFavorites() : []).find(
          (f) => (f.kind === "radio" || f.kind === "music" || f.kind === "youtube") && normalizeVoice(f.name).includes(searchQuery)
        );
        if (favMatch) {
          if (favMatch.kind === "radio") playRadio(favMatch);
          else if (favMatch.videoId) playAudioTrack({ videoId: favMatch.videoId, title: favMatch.name, channel: favMatch.channel || favMatch.subtitle });
          syncCarModeUI();
          return;
        }

        // 4. Buscar canción en YouTube y reproducir el mejor resultado en Solo Audio
        try {
          const res = await fetch(`/api/search?q=${encodeURIComponent(searchQuery)}&mode=music`);
          const data = await res.json();
          const first = (data.results || [])[0];
          if (first) {
            playAudioTrack(first, data.results.slice(0, 10), 0);
            syncCarModeUI();
          } else {
            ctx.toast(`No encontré "${searchQuery}"`);
          }
        } catch {
          ctx.toast("Error buscando por voz");
        }
      };
      rec.onerror = () => {
        ctx.toast("No se pudo reconocer la voz");
      };
      rec.onend = () => {
        voiceRecognition = null;
        els.voiceBtn.textContent = "🎤 Voz";
        els.voiceBtn.classList.remove("active");
      };
      try {
        rec.start();
      } catch {
        voiceRecognition = null;
        els.voiceBtn.textContent = "🎤 Voz";
        els.voiceBtn.classList.remove("active");
      }
    });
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
    }
  });

  return {
    open: openCarMode,
    close: closeCarMode,
    sync: syncCarModeUI,
  };
}
