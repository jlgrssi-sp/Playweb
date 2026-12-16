import { renderQrSvg } from "./mobile.js?v=3";
import { getAccessToken, randomHexToken } from "./sync.js?v=3";
import { createWakeWordController, isVoiceSupported, getWakeWord, suspendAllVoiceForMedia } from "./voice.js?v=9";
import {
  ensureLanOriginResolved,
  generateE2eKeyB64,
  getEffectiveShareOrigin,
  initMobileRemoteMediaTab,
} from "./mobile-media.js?v=8";

const REMOTE_ROOM_STORAGE = "playweb_remote_host_v1";
const REMOTE_RECENT_ROOMS_KEY = "playweb_remote_recent_rooms_v1";

function loadStoredHostCreds() {
  for (const store of [localStorage, sessionStorage]) {
    try {
      const raw = store.getItem(REMOTE_ROOM_STORAGE);
      if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && parsed.room && parsed.secret) {
        if (!parsed.e2eKey) {
          parsed.e2eKey = generateE2eKeyB64();
          try { localStorage.setItem(REMOTE_ROOM_STORAGE, JSON.stringify(parsed)); } catch (_) {}
        }
        if (store === sessionStorage) {
          try { localStorage.setItem(REMOTE_ROOM_STORAGE, JSON.stringify(parsed)); } catch (_) {}
        }
        return parsed;
      }
      }
    } catch (_) {}
  }
  return null;
}

function getOrCreateHostCreds({ forceNew = false } = {}) {
  if (!forceNew) {
    const existing = loadStoredHostCreds();
    if (existing) return existing;
  }
  const next = {
    room: randomHexToken(12),
    secret: randomHexToken(24),
    e2eKey: generateE2eKeyB64(),
  };
  try {
    localStorage.setItem(REMOTE_ROOM_STORAGE, JSON.stringify(next));
  } catch (_) {}
  return next;
}

const CLICKABLE_SELECTOR = [
  "button",
  "a[href]",
  "input",
  "textarea",
  "select",
  "label",
  "[role='button']",
  ".media-card",
  ".chip",
  ".nav-item",
  ".playlist-row",
  ".channel-row",
  ".car-item-card",
  ".car-tab-btn",
  ".search-item",
  "[tabindex]",
].join(",");

export function initRemoteControl({
  toast,
  getSnapshot,
  onCommand,
  onControllerToggle,
  onOpenVoiceWakeModal,
} = {}) {
  const els = {
    hostBtnTop: document.getElementById("remoteHostBtnTop"),
    mobileHostBtn: document.getElementById("mobileRemoteHostBtn"),
    hostModal: document.getElementById("remoteHostModal"),
    closeHostModalBtn: document.getElementById("closeRemoteHostModalBtn"),
    hostStatusText: document.getElementById("remoteHostStatusText"),
    hostQrContainer: document.getElementById("remoteHostQrContainer"),
    hostUrlText: document.getElementById("remoteHostUrlText"),
    copyHostUrlBtn: document.getElementById("copyRemoteHostUrlBtn"),
    regenHostBtn: document.getElementById("regenRemoteHostBtn"),

    ctrlOverlay: document.getElementById("remoteControllerOverlay"),
    ctrlRoomLabel: document.getElementById("remoteCtrlRoomLabel"),
    ctrlCloseBtn: document.getElementById("remoteCtrlCloseBtn"),
    recentScreens: document.getElementById("remoteRecentScreens"),
    volumeSlider: document.getElementById("remoteVolumeSlider"),
    volumePctLabel: document.getElementById("remoteVolumePctLabel"),
    nowTitle: document.getElementById("remoteNowTitle"),
    nowSub: document.getElementById("remoteNowSub"),
    voiceBar: document.getElementById("remoteVoiceBar"),
    voiceBtn: document.getElementById("remoteVoiceBtn"),
    voiceEditBtn: document.getElementById("remoteVoiceEditBtn"),
    searchForm: document.getElementById("remoteSearchForm"),
    searchInput: document.getElementById("remoteSearchInput"),
    typeBtn: document.getElementById("remoteTypeBtn"),
    touchpad: document.getElementById("remoteTouchpad"),
    tabTouch: document.getElementById("remoteTabTouch"),
    tabDpad: document.getElementById("remoteTabDpad"),
    tabMedia: document.getElementById("remoteTabMedia"),
  };

  let hostCreds = null;
  let hostEventSource = null;
  let hostReconnectTimer = null;
  let hostReconnectAttempt = 0;
  let lastHostSeq = 0;
  let lastPushedJson = "";
  let statePushTimer = null;

  let ctrlCreds = null;
  let ctrlPollTimer = null;
  let ctrlDisconnectedToastShown = false;

  // Cursor virtual en la pantalla destino (TV / PC)
  let cursorEl = null;
  let cursorX = Math.round((window.innerWidth || 1280) / 2);
  let cursorY = Math.round((window.innerHeight || 720) / 2);
  let cursorHideTimer = null;
  let lastHoverEl = null;
  let lastFocusedInput = null;

  function setHostStatus(text) {
    if (els.hostStatusText) els.hostStatusText.textContent = text;
  }

  function getHostShareUrl(creds) {
    const base = `${getEffectiveShareOrigin()}${window.location.pathname}?remote=${encodeURIComponent(creds.room)}&rs=${encodeURIComponent(creds.secret)}`;
    return creds.e2eKey ? `${base}#k=${encodeURIComponent(creds.e2eKey)}` : base;
  }

  function ensureVirtualCursor() {
    if (cursorEl && document.body.contains(cursorEl)) return cursorEl;
    const el = document.createElement("div");
    el.id = "remoteVirtualCursor";
    el.className = "remote-virtual-cursor hidden";
    el.setAttribute("aria-hidden", "true");
    el.innerHTML = `<div class="remote-cursor-arrow"></div><div class="remote-cursor-ripple"></div>`;
    document.body.appendChild(el);
    cursorEl = el;
    return el;
  }

  function clearHoverHighlight() {
    if (lastHoverEl && lastHoverEl.classList) {
      lastHoverEl.classList.remove("remote-cursor-hover");
    }
    lastHoverEl = null;
  }

  function updateCursorVisual() {
    const el = ensureVirtualCursor();
    el.classList.remove("hidden");
    el.style.transform = `translate3d(${Math.round(cursorX)}px, ${Math.round(cursorY)}px, 0)`;

    const raw = document.elementFromPoint(cursorX, cursorY);
    const interactive = raw ? raw.closest(CLICKABLE_SELECTOR) : null;
    if (interactive !== lastHoverEl) {
      clearHoverHighlight();
      if (interactive && interactive !== document.body && interactive !== document.documentElement) {
        interactive.classList.add("remote-cursor-hover");
        lastHoverEl = interactive;
      }
    }

    if (cursorHideTimer) clearTimeout(cursorHideTimer);
    cursorHideTimer = setTimeout(() => {
      if (cursorEl) cursorEl.classList.add("hidden");
      clearHoverHighlight();
    }, 15000);
  }

  function handleCursorMove(val) {
    const dx = Number(val && val.dx ? val.dx : 0);
    const dy = Number(val && val.dy ? val.dy : 0);
    if (!Number.isFinite(dx) && !Number.isFinite(dy)) return;
    const maxW = Math.max(40, (window.innerWidth || 1280) - 6);
    const maxH = Math.max(40, (window.innerHeight || 720) - 6);
    cursorX = Math.max(4, Math.min(maxW, cursorX + (Number.isFinite(dx) ? dx : 0)));
    cursorY = Math.max(4, Math.min(maxH, cursorY + (Number.isFinite(dy) ? dy : 0)));
    updateCursorVisual();
  }

  function handleCursorClick() {
    const el = ensureVirtualCursor();
    updateCursorVisual();
    el.classList.remove("clicking");
    void el.offsetWidth;
    el.classList.add("clicking");
    setTimeout(() => el.classList.remove("clicking"), 260);

    const raw = document.elementFromPoint(cursorX, cursorY);
    if (!raw) return;

    if (raw.tagName === "IFRAME") {
      try { raw.focus(); } catch (_) {}
      if (toast) toast("Usa ⏯, 🔊 o ⏹ del mando para controlar el vídeo incrustado");
      return;
    }

    const target = raw.closest(CLICKABLE_SELECTOR) || raw;
    if (typeof target.focus === "function") {
      try { target.focus({ preventScroll: true }); } catch (_) {}
    }

    const tag = (target.tagName || "").toUpperCase();
    if (tag === "INPUT" || tag === "TEXTAREA") {
      lastFocusedInput = target;
      const type = (target.type || "").toLowerCase();
      if (type === "checkbox" || type === "radio" || type === "submit" || type === "button" || type === "range") {
        target.click();
      } else {
        target.click();
        if (toast) toast("⌨️ Campo seleccionado: usa «⌨️» en el mando para escribir");
      }
      return;
    }

    target.click();
  }

  function findScrollableTarget(x, y) {
    let cur = document.elementFromPoint(x, y);
    while (cur && cur !== document.body && cur !== document.documentElement) {
      const style = window.getComputedStyle(cur);
      const oy = style ? style.overflowY : "";
      if ((oy === "auto" || oy === "scroll" || oy === "overlay") && cur.scrollHeight > cur.clientHeight + 4) {
        return cur;
      }
      cur = cur.parentElement;
    }
    const main = document.querySelector(".main-content");
    if (main && main.scrollHeight > main.clientHeight + 4) return main;
    return document.scrollingElement || document.documentElement || window;
  }

  function handleCursorScroll(val) {
    const dy = Number(val && val.dy ? val.dy : 0);
    if (!Number.isFinite(dy) || dy === 0) return;
    updateCursorVisual();
    const scroller = findScrollableTarget(cursorX, cursorY);
    try {
      scroller.scrollBy({
        top: dy,
        behavior: Math.abs(dy) >= 120 ? "smooth" : "auto",
      });
    } catch (_) {
      window.scrollBy(0, dy);
    }
  }

  function handleTypeText(text) {
    const str = String(text ?? "");
    let input = null;
    const active = document.activeElement;
    if (active && (active.tagName === "INPUT" || active.tagName === "TEXTAREA") && active.type !== "hidden") {
      input = active;
    } else if (lastFocusedInput && document.body.contains(lastFocusedInput)) {
      input = lastFocusedInput;
    } else {
      input = document.querySelector(
        ".modal-backdrop:not(.hidden) input:not([type='hidden']):not([type='checkbox']), .view:not(.hidden) input:not([type='hidden']):not([type='checkbox']), #globalSearchInput"
      );
    }
    if (!input) {
      if (toast) toast("Toca primero un cuadro de texto con el puntero táctil");
      return;
    }
    try { input.focus(); } catch (_) {}
    input.value = str;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
    if (toast) toast(`⌨️ Texto enviado: "${str.slice(0, 28)}"`);
  }

  async function pushHostStateNow() {
    if (!hostCreds || !getSnapshot) return;
    const snap = getSnapshot() || {};
    const serialized = JSON.stringify(snap);
    if (serialized === lastPushedJson) return;
    lastPushedJson = serialized;
    try {
      await fetch("/api/remote/state", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          room: hostCreds.room,
          secret: hostCreds.secret,
          ...snap,
        }),
      });
    } catch (_) {}
  }

  function scheduleHostStatePush() {
    if (!hostCreds) return;
    if (statePushTimer) clearTimeout(statePushTimer);
    statePushTimer = setTimeout(pushHostStateNow, 180);
  }

  function closeHostStream({ clearTimer = true } = {}) {
    if (clearTimer && hostReconnectTimer) {
      clearTimeout(hostReconnectTimer);
      hostReconnectTimer = null;
    }
    if (hostEventSource) {
      try { hostEventSource.close(); } catch (_) {}
      hostEventSource = null;
    }
  }

  function handleIncomingCommand(cmd) {
    if (!cmd || !cmd.action) return;
    if (typeof cmd.seq === "number" && cmd.seq > lastHostSeq) {
      lastHostSeq = cmd.seq;
    }

    // Cerrar el modal del código QR automáticamente en cuanto el móvil empieza a mandar
    if (els.hostModal && !els.hostModal.classList.contains("hidden")) {
      els.hostModal.classList.add("hidden");
    }

    if (cmd.action === "cursor_move") {
      handleCursorMove(cmd.value);
      return;
    }
    if (cmd.action === "cursor_click") {
      handleCursorClick();
      return;
    }
    if (cmd.action === "cursor_scroll") {
      handleCursorScroll(cmd.value);
      return;
    }
    if (cmd.action === "type_text") {
      handleTypeText(cmd.value);
      return;
    }

    if (onCommand) {
      onCommand(cmd.action, cmd.value);
      scheduleHostStatePush();
    }
  }

  function connectHostStream(creds, { forceReconnect = false } = {}) {
    if (!creds) return;
    if (hostEventSource && !forceReconnect) return;
    closeHostStream();

    const params = new URLSearchParams({
      room: creds.room,
      secret: creds.secret,
    });
    if (lastHostSeq > 0) params.set("since", String(lastHostSeq));
    const tok = getAccessToken();
    if (tok) params.set("token", tok);

    setHostStatus("Conectando sala de mando...");
    const es = new EventSource(`/api/remote/stream?${params.toString()}`);
    hostEventSource = es;

    es.addEventListener("remote_ready", (ev) => {
      hostReconnectAttempt = 0;
      try {
        const data = JSON.parse(ev.data || "{}");
        if (typeof data.seq === "number" && data.seq > lastHostSeq) {
          lastHostSeq = data.seq;
        }
      } catch (_) {}
      setHostStatus("🟢 Conectado — Esperando órdenes del móvil");
      lastPushedJson = "";
      pushHostStateNow();
    });

    es.addEventListener("remote_cmd", (ev) => {
      try {
        const cmd = JSON.parse(ev.data || "{}");
        handleIncomingCommand(cmd);
      } catch (_) {}
    });

    es.onerror = () => {
      closeHostStream({ clearTimer: false });
      setHostStatus("🟡 Reconectando sala de mando...");
      hostReconnectAttempt += 1;
      const delay = Math.min(6000, 1000 * hostReconnectAttempt);
      if (hostReconnectTimer) clearTimeout(hostReconnectTimer);
      hostReconnectTimer = setTimeout(() => {
        if (hostCreds) connectHostStream(hostCreds, { forceReconnect: true });
      }, delay);
    };
  }

  function renderHostModal(creds) {
    const shareUrl = getHostShareUrl(creds);
    if (els.hostUrlText) els.hostUrlText.textContent = shareUrl;
    if (els.hostQrContainer) {
      try {
        els.hostQrContainer.innerHTML = renderQrSvg(shareUrl, 210);
      } catch (_) {
        els.hostQrContainer.innerHTML = "";
      }
    }
  }

  function openHostModal() {
    hostCreds = getOrCreateHostCreds();
    renderHostModal(hostCreds);
    ensureLanOriginResolved().then(() => {
      if (hostCreds) renderHostModal(hostCreds);
    });
    connectHostStream(hostCreds);
    if (els.hostModal) els.hostModal.classList.remove("hidden");
  }

  if (els.hostBtnTop) els.hostBtnTop.addEventListener("click", openHostModal);
  if (els.mobileHostBtn) els.mobileHostBtn.addEventListener("click", openHostModal);
  if (els.closeHostModalBtn && els.hostModal) {
    els.closeHostModalBtn.addEventListener("click", () => els.hostModal.classList.add("hidden"));
    els.hostModal.addEventListener("click", (e) => {
      if (e.target === els.hostModal) els.hostModal.classList.add("hidden");
    });
  }
  if (els.copyHostUrlBtn) {
    els.copyHostUrlBtn.addEventListener("click", async () => {
      if (!hostCreds) return;
      const url = getHostShareUrl(hostCreds);
      try {
        await navigator.clipboard.writeText(url);
        if (toast) toast("Enlace del mando móvil copiado");
      } catch (_) {
        if (toast) toast(url);
      }
    });
  }
  if (els.regenHostBtn) {
    els.regenHostBtn.addEventListener("click", () => {
      lastHostSeq = 0;
      hostCreds = getOrCreateHostCreds({ forceNew: true });
      renderHostModal(hostCreds);
      connectHostStream(hostCreds, { forceReconnect: true });
      if (toast) toast("Nueva sala de mando generada");
    });
  }

  // ---- MODO CONTROLADOR EN EL MÓVIL ----
  function hapticFeedback(ms = 12) {
    if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
      try { navigator.vibrate(ms); } catch (_) {}
    }
  }

  async function sendCmd(action, value = null, { silent = false } = {}) {
    if (!ctrlCreds) return false;
    if (!silent) hapticFeedback(action === "cursor_click" ? 18 : 10);
    try {
      const res = await fetch("/api/remote/command", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          room: ctrlCreds.room,
          secret: ctrlCreds.secret,
          action,
          value,
        }),
      });
      if (!res.ok) {
        if (res.status === 404) {
          if (els.ctrlRoomLabel) {
            els.ctrlRoomLabel.textContent = "⚠️ Pantalla desconectada (vuelve a abrir QR en TV)";
          }
          if (!ctrlDisconnectedToastShown && toast) {
            ctrlDisconnectedToastShown = true;
            toast("La pantalla destino no está conectada ahora");
          }
          return false;
        }
        const err = await res.json().catch(() => ({}));
        if (!silent && toast) toast(err.error || "No se pudo enviar orden");
        return false;
      }
      ctrlDisconnectedToastShown = false;
      return true;
    } catch (_) {
      if (!silent && toast) toast("Error de red al enviar orden");
      return false;
    }
  }

  let isDraggingVolume = false;
  let lastVolumeSentAt = 0;

  function loadRecentRooms() {
    try {
      const raw = JSON.parse(localStorage.getItem(REMOTE_RECENT_ROOMS_KEY) || "[]");
      return Array.isArray(raw) ? raw.filter((r) => r && r.room && r.secret) : [];
    } catch (_) {
      return [];
    }
  }

  function saveRecentRoom(room, secret, label = "", e2eKey = "") {
    if (!room || !secret) return;
    try {
      const prev = loadRecentRooms().find((r) => r.room === room);
      const list = loadRecentRooms().filter((r) => r.room !== room);
      list.unshift({
        room,
        secret,
        e2eKey: e2eKey || prev?.e2eKey || "",
        label: label || `Sala ${room.slice(0, 6)}`,
        ts: Date.now(),
      });
      localStorage.setItem(REMOTE_RECENT_ROOMS_KEY, JSON.stringify(list.slice(0, 4)));
      renderRecentRooms();
    } catch (_) {}
  }

  function removeRecentRoom(room) {
    try {
      const list = loadRecentRooms().filter((r) => r.room !== room);
      localStorage.setItem(REMOTE_RECENT_ROOMS_KEY, JSON.stringify(list));
      renderRecentRooms();
    } catch (_) {}
  }

  function renderRecentRooms() {
    if (!els.recentScreens) return;
    const list = loadRecentRooms();
    if (!list.length) {
      els.recentScreens.innerHTML = "";
      return;
    }
    els.recentScreens.innerHTML = list
      .map((r) => {
        const isCur = ctrlCreds && ctrlCreds.room === r.room;
        return `<span class="remote-recent-pill ${isCur ? "active" : ""}" data-rroom="${r.room}">
          <span data-rswitch="${r.room}">📺 ${r.label}</span>
          <button type="button" class="remote-recent-del" data-rdel="${r.room}" title="Quitar pantalla">✕</button>
        </span>`;
      })
      .join("");
  }

  async function refreshRemoteState() {
    if (!ctrlCreds) return;
    try {
      const res = await fetch(
        `/api/remote/state?room=${encodeURIComponent(ctrlCreds.room)}&secret=${encodeURIComponent(ctrlCreds.secret)}`
      );
      if (res.status === 404) {
        if (els.ctrlRoomLabel) els.ctrlRoomLabel.textContent = "⚠️ Esperando a que la pantalla se conecte";
        return;
      }
      if (!res.ok) return;
      const st = await res.json();
      if (els.ctrlRoomLabel) {
        els.ctrlRoomLabel.textContent = `🟢 Conectado · Sala ${ctrlCreds.room.slice(0, 6)}`;
      }
      if (typeof st.volume === "number" && !isDraggingVolume) {
        const pct = Math.max(0, Math.min(100, Math.round(st.volume * 100)));
        if (els.volumeSlider) els.volumeSlider.value = String(pct);
        if (els.volumePctLabel) els.volumePctLabel.textContent = st.muted ? "🔇" : `${pct}%`;
      }
      if (els.nowTitle) {
        els.nowTitle.textContent = st.title || "Nada reproduciéndose en la pantalla";
      }
      if (els.nowSub) {
        const volPct = typeof st.volume === "number" ? ` · Vol ${Math.round(st.volume * 100)}%` : "";
        const muteTag = st.muted ? " · 🔇" : "";
        const statusLabel = st.status === "playing" ? "▶ Reproduciendo" : st.status === "paused" ? "⏸ En pausa" : "En espera";
        els.nowSub.textContent = st.title ? `${statusLabel}${volPct}${muteTag}` : "Mueve el puntero táctil o usa accesos rápidos";
      }
    } catch (_) {}
  }

  let remoteVoiceCtrl = null;

  function renderRemoteVoiceBtn(st) {
    if (!els.voiceBtn) return;
    const word = st.wakeWord || getWakeWord();
    els.voiceBtn.classList.toggle("active", st.listening && !st.armed);
    els.voiceBtn.classList.toggle("armed", st.armed);
    if (st.armed) {
      els.voiceBtn.textContent = "👂 Di tu orden para la TV...";
    } else if (st.listening && st.enabled) {
      els.voiceBtn.textContent = `🎙 "${word}..." → TV`;
    } else if (st.blocked) {
      els.voiceBtn.textContent = `🎤 Activar "${word}" → TV`;
    } else if (st.enabled) {
      els.voiceBtn.textContent = `🎤 Pulsa para activar "${word}" → TV`;
    } else {
      els.voiceBtn.textContent = "🎤 Voz TV (pausada)";
    }
  }

  if (els.voiceEditBtn) {
    els.voiceEditBtn.addEventListener("click", () => onOpenVoiceWakeModal?.());
  }

  const sendParsedRemoteOrder = async (parsed, spoken) => {
    if (!parsed) return;
    if (parsed.type === "unknown") {
      if (toast) toast(`No entendí "${spoken}". Di "ayuda" o empieza por "buscar ..."`);
      return;
    }
    if (toast) toast(`🎤 → TV: "${spoken}"`);
    if (parsed.type === "cmd") {
      if (parsed.action === "help") {
        if (toast) toast(`🎙 Di "${getWakeWord()}": TV, radios, IPTV, listas, baja, sube, abre el 1, pausa, volumen, minimiza o "buscar + tema"`);
        return;
      }
      if (parsed.action === "scroll_up") {
        await sendCmd("cursor_scroll", { dy: -340 });
        return;
      }
      if (parsed.action === "scroll_down") {
        await sendCmd("cursor_scroll", { dy: 340 });
        return;
      }
      const cmdMap = {
        pause: "pause",
        play: "play",
        stop: "stop",
        next: "next",
        prev: "prev",
        seek_fwd: "seek_fwd",
        seek_back: "seek_back",
        vol_up: "vol_up",
        vol_down: "vol_down",
        mute: "mute",
        unmute: "unmute",
        shuffle: "shuffle",
        repeat: "repeat",
        retry_radio: "retry_radio",
        sleep: "sleep",
        toggle_favorite: "toggle_favorite",
        minimize_player: "minimize_player",
        expand_player: "expand_player",
        fullscreen: "fullscreen",
        close_player: "close_player",
        toggle_queue: "toggle_queue",
        scroll_top: "scroll_top",
        dpad_up: "dpad_up",
        dpad_down: "dpad_down",
        dpad_left: "dpad_left",
        dpad_right: "dpad_right",
        dpad_ok: "dpad_ok",
        back: "back",
        toggle_car: "toggle_car",
        car_close: "back",
        toggle_tv: "toggle_tv",
        tv_zoom: "tv_zoom",
      };
      if (parsed.action === "switch_view" || parsed.action === "iptv_tab" || parsed.action === "open_index" || parsed.action === "play_fav_index") {
        await sendCmd(parsed.action, parsed.value);
      } else if (cmdMap[parsed.action]) {
        await sendCmd(cmdMap[parsed.action]);
      }
      setTimeout(refreshRemoteState, 320);
      return;
    }
    if (parsed.type === "search_ui") {
      await sendCmd("search_play", parsed.query);
      setTimeout(refreshRemoteState, 500);
      return;
    }
    if (parsed.type === "open_playlist" || parsed.type === "play_playlist") {
      await sendCmd(parsed.type, parsed.query);
      setTimeout(refreshRemoteState, 400);
      return;
    }
    if (parsed.type === "play_track_in_playlist") {
      await sendCmd("play_track_in_playlist", { song: parsed.query, playlist: parsed.playlist || "" });
      setTimeout(refreshRemoteState, 400);
      return;
    }
    await sendCmd("voice_open_local", parsed.query || spoken);
    setTimeout(refreshRemoteState, 400);
  };

  if (els.voiceBtn && isVoiceSupported()) {
    remoteVoiceCtrl = createWakeWordController({
      storageKey: "playweb_remote_voice_auto_v1",
      defaultAuto: true,
      inCarMode: false,
      toast,
      onStateChange: renderRemoteVoiceBtn,
      onOrder: sendParsedRemoteOrder,
    });
    els.voiceBtn.addEventListener("click", () => remoteVoiceCtrl?.toggle());
  } else if (els.voiceBtn) {
    const insecure = typeof window !== "undefined" && window.isSecureContext === false;
    els.voiceBtn.textContent = insecure ? "🎤 Voz TV (requiere HTTPS)" : "🎤 Voz TV (no disponible)";
    els.voiceBtn.addEventListener("click", () => {
      if (toast) {
        toast(
          insecure
            ? "Para usar el micrófono en el móvil abre PlayWeb por HTTPS (en HTTP local el navegador bloquea el micro)"
            : "Este navegador móvil no soporta SpeechRecognition (usa Safari o Chrome)"
        );
      }
    });
  }

  function closeController() {
    if (remoteVoiceCtrl) remoteVoiceCtrl.stop();
    if (ctrlPollTimer) {
      clearInterval(ctrlPollTimer);
      ctrlPollTimer = null;
    }
    if (els.ctrlOverlay) els.ctrlOverlay.classList.add("hidden");
    onControllerToggle?.(false);
  }

  let remoteMediaTabCtrl = null;

  function switchRemoteTab(tab) {
    const target = tab === "dpad" || tab === "media" ? tab : "touch";
    if (els.tabTouch) els.tabTouch.classList.toggle("hidden", target !== "touch");
    if (els.tabDpad) els.tabDpad.classList.toggle("hidden", target !== "dpad");
    if (els.tabMedia) els.tabMedia.classList.toggle("hidden", target !== "media");
    document.querySelectorAll(".remote-tab-btn").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.rtab === target);
    });
    if (target === "media") {
      // Liberar inmediatamente micrófono y AVAudioSession para que la cámara nativa no salga en negro
      suspendAllVoiceForMedia();
      remoteMediaTabCtrl?.onTabOpened?.();
    } else if (remoteVoiceCtrl) {
      remoteVoiceCtrl.resume({ silent: true });
    }
  }

  function openController(room, secret, { tab = "touch", e2eKey = "" } = {}) {
    onControllerToggle?.(true);
    const existingRecent = loadRecentRooms().find((r) => r.room === room);
    const resolvedKey = e2eKey || existingRecent?.e2eKey || "";
    ctrlCreds = { room, secret, e2eKey: resolvedKey };
    saveRecentRoom(room, secret, "", resolvedKey);
    ctrlDisconnectedToastShown = false;
    if (els.ctrlRoomLabel) els.ctrlRoomLabel.textContent = `Conectando · Sala ${room.slice(0, 6)}`;
    if (els.ctrlOverlay) els.ctrlOverlay.classList.remove("hidden");
    renderRecentRooms();
    remoteMediaTabCtrl?.syncSecurityUI?.();
    const targetTab = tab === "dpad" || tab === "media" ? tab : "touch";
    switchRemoteTab(targetTab);
    refreshRemoteState();
    if (ctrlPollTimer) clearInterval(ctrlPollTimer);
    ctrlPollTimer = setInterval(refreshRemoteState, 2200);
    if (els.voiceBar) els.voiceBar.classList.remove("hidden");
    if (remoteVoiceCtrl && targetTab !== "media") {
      remoteVoiceCtrl.ensureArmedOrAutoStart({ silent: false });
    }
  }

  function setupTouchpad() {
    const pad = els.touchpad;
    if (!pad) return;

    let activePointerId = null;
    let mode = "cursor";
    let lastX = 0;
    let lastY = 0;
    let downTime = 0;
    let totalMove = 0;
    let pendingDx = 0;
    let pendingDy = 0;
    let flushTimer = null;

    const flush = () => {
      if (mode === "scroll") {
        if (Math.abs(pendingDy) >= 2) {
          const scrollDy = Math.round(pendingDy * 3.0);
          pendingDy = 0;
          sendCmd("cursor_scroll", { dy: scrollDy }, { silent: true });
        }
        return;
      }
      const dist = Math.hypot(pendingDx, pendingDy);
      if (dist < 1) return;
      const gain = dist > 18 ? 2.6 : dist > 6 ? 2.0 : 1.5;
      const dx = Math.round(pendingDx * gain);
      const dy = Math.round(pendingDy * gain);
      pendingDx = 0;
      pendingDy = 0;
      if (dx !== 0 || dy !== 0) {
        sendCmd("cursor_move", { dx, dy }, { silent: true });
      }
    };

    const stopTracking = () => {
      if (flushTimer) {
        clearInterval(flushTimer);
        flushTimer = null;
      }
      activePointerId = null;
      pad.classList.remove("touching");
    };

    pad.addEventListener("pointerdown", (e) => {
      if (activePointerId !== null) return;
      e.preventDefault();
      activePointerId = e.pointerId;
      try { pad.setPointerCapture(e.pointerId); } catch (_) {}

      const rect = pad.getBoundingClientRect();
      const onStrip = Boolean(e.target.closest(".remote-touchpad-scroll-strip")) ||
        (rect.width > 0 && e.clientX - rect.left >= rect.width * 0.82);
      mode = onStrip ? "scroll" : "cursor";

      lastX = e.clientX;
      lastY = e.clientY;
      downTime = performance.now();
      totalMove = 0;
      pendingDx = 0;
      pendingDy = 0;
      pad.classList.add("touching");

      if (flushTimer) clearInterval(flushTimer);
      flushTimer = setInterval(flush, 50);
    });

    pad.addEventListener("pointermove", (e) => {
      if (e.pointerId !== activePointerId) return;
      e.preventDefault();
      const dx = e.clientX - lastX;
      const dy = e.clientY - lastY;
      lastX = e.clientX;
      lastY = e.clientY;
      totalMove += Math.hypot(dx, dy);
      pendingDx += dx;
      pendingDy += dy;
    });

    pad.addEventListener("pointerup", (e) => {
      if (e.pointerId !== activePointerId) return;
      e.preventDefault();
      const elapsed = performance.now() - downTime;
      const wasTap = mode === "cursor" && totalMove < 10 && elapsed < 280;
      flush();
      stopTracking();
      if (wasTap) {
        sendCmd("cursor_click");
      }
    });

    pad.addEventListener("pointercancel", () => {
      stopTracking();
    });
  }

  setupTouchpad();

  if (els.ctrlCloseBtn) els.ctrlCloseBtn.addEventListener("click", closeController);
  if (els.recentScreens) {
    els.recentScreens.addEventListener("click", (e) => {
      const delBtn = e.target.closest("[data-rdel]");
      if (delBtn) {
        e.stopPropagation();
        removeRecentRoom(delBtn.dataset.rdel);
        return;
      }
      const swBtn = e.target.closest("[data-rswitch], [data-rroom]");
      if (!swBtn) return;
      const room = swBtn.dataset.rswitch || swBtn.dataset.rroom;
      const found = loadRecentRooms().find((r) => r.room === room);
      if (found) {
        openController(found.room, found.secret, { e2eKey: found.e2eKey || "" });
        if (toast) toast(`📺 Cambiado a ${found.label}`);
      }
    });
  }
  if (els.volumeSlider) {
    els.volumeSlider.addEventListener("pointerdown", () => { isDraggingVolume = true; });
    els.volumeSlider.addEventListener("pointerup", () => { isDraggingVolume = false; });
    els.volumeSlider.addEventListener("pointercancel", () => { isDraggingVolume = false; });
    els.volumeSlider.addEventListener("input", () => {
      isDraggingVolume = true;
      const pct = parseInt(els.volumeSlider.value, 10) || 0;
      if (els.volumePctLabel) els.volumePctLabel.textContent = `${pct}%`;
      const now = Date.now();
      if (now - lastVolumeSentAt >= 90) {
        lastVolumeSentAt = now;
        sendCmd("set_volume", pct, { silent: true });
      }
    });
    els.volumeSlider.addEventListener("change", () => {
      isDraggingVolume = false;
      const pct = parseInt(els.volumeSlider.value, 10) || 0;
      if (els.volumePctLabel) els.volumePctLabel.textContent = `${pct}%`;
      sendCmd("set_volume", pct, { silent: true });
      setTimeout(refreshRemoteState, 240);
    });
  }
  if (els.ctrlOverlay) {
    els.ctrlOverlay.addEventListener("click", (e) => {
      const tabBtn = e.target.closest(".remote-tab-btn[data-rtab]");
      if (tabBtn) {
        switchRemoteTab(tabBtn.dataset.rtab);
        return;
      }

      const cmdBtn = e.target.closest("[data-rcmd]");
      if (cmdBtn) {
        const rcmd = cmdBtn.dataset.rcmd;
        if (rcmd === "scroll_up") {
          sendCmd("cursor_scroll", { dy: -260 });
        } else if (rcmd === "scroll_down") {
          sendCmd("cursor_scroll", { dy: 260 });
        } else {
          sendCmd(rcmd);
        }
        setTimeout(refreshRemoteState, 320);
        return;
      }

      const viewBtn = e.target.closest("[data-rview]");
      if (viewBtn) {
        const targetView = viewBtn.dataset.rview;
        document.querySelectorAll(".remote-quick-grid .chip[data-rview]").forEach((ch) => {
          ch.classList.toggle("active", ch === viewBtn);
        });
        sendCmd("switch_view", targetView);
        setTimeout(refreshRemoteState, 320);
      }
    });
  }

  if (els.searchForm) {
    els.searchForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const q = (els.searchInput?.value || "").trim();
      if (!q) return;
      const ok = await sendCmd("search_play", q);
      if (ok) {
        if (els.searchInput) els.searchInput.value = "";
        if (toast) toast(`Enviado a la pantalla: "${q}"`);
        setTimeout(refreshRemoteState, 400);
      }
    });
  }

  if (els.typeBtn) {
    els.typeBtn.addEventListener("click", async () => {
      const text = (els.searchInput?.value || "").trim();
      if (!text) {
        if (toast) toast("Escribe primero en el cuadro de texto");
        return;
      }
      const ok = await sendCmd("type_text", text);
      if (ok && els.searchInput) els.searchInput.value = "";
    });
  }

  remoteMediaTabCtrl = initMobileRemoteMediaTab({
    getCtrlCreds: () => ctrlCreds,
    sendCmd,
    toast,
  });

  // Reconectar sala host automáticamente tras recargar si esta pantalla no es el controlador móvil
  const isControllerUrl = new URLSearchParams(window.location.search).get("remote");
  const existingCreds = loadStoredHostCreds();
  if (existingCreds && !isControllerUrl) {
    hostCreds = existingCreds;
    connectHostStream(hostCreds);
  }

  return {
    openHostModal,
    openController,
    notifyStateChange: scheduleHostStatePush,
    getHostCreds: () => {
      if (!hostCreds) hostCreds = getOrCreateHostCreds();
      return hostCreds;
    },
    regenerateHostCreds: () => {
      lastHostSeq = 0;
      hostCreds = getOrCreateHostCreds({ forceNew: true });
      connectHostStream(hostCreds, { forceReconnect: true });
      return hostCreds;
    },
    connectHostStream: () => {
      if (!hostCreds) hostCreds = getOrCreateHostCreds();
      connectHostStream(hostCreds);
    },
  };
}
