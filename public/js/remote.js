import { renderQrSvg } from "./mobile.js?v=3";
import { getAccessToken, randomHexToken } from "./sync.js?v=3";

const REMOTE_ROOM_STORAGE = "playweb_remote_host_v1";

function loadOrCreateHostRoom(forceNew = false) {
  if (!forceNew) {
    try {
      const raw = sessionStorage.getItem(REMOTE_ROOM_STORAGE);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed?.room && parsed?.secret) return parsed;
      }
    } catch (_) {}
  }
  const next = {
    room: `tv_${randomHexToken(4)}`,
    secret: randomHexToken(12),
  };
  try {
    sessionStorage.setItem(REMOTE_ROOM_STORAGE, JSON.stringify(next));
  } catch (_) {}
  return next;
}

export function initRemoteControl({
  toast,
  onCommand,
  getSnapshot,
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
    nowTitle: document.getElementById("remoteNowTitle"),
    nowSub: document.getElementById("remoteNowSub"),
    searchForm: document.getElementById("remoteSearchForm"),
    searchInput: document.getElementById("remoteSearchInput"),
  };

  let hostCreds = null;
  let hostStream = null;
  let currentHostUrl = "";
  let ctrlCreds = null;
  let ctrlPollTimer = null;

  function buildControllerUrl(creds) {
    return `${window.location.origin}${window.location.pathname}?remote=${encodeURIComponent(creds.room)}&rs=${encodeURIComponent(creds.secret)}`;
  }

  async function pushHostState() {
    if (!hostCreds || !getSnapshot) return;
    try {
      await fetch("/api/remote/state", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          room: hostCreds.room,
          secret: hostCreds.secret,
          state: getSnapshot(),
        }),
      });
    } catch (_) {}
  }

  function connectHostStream() {
    if (!hostCreds || typeof EventSource === "undefined") return;
    if (hostStream) {
      try { hostStream.close(); } catch (_) {}
      hostStream = null;
    }
    const params = new URLSearchParams({
      room: hostCreds.room,
      secret: hostCreds.secret,
    });
    const tok = getAccessToken();
    if (tok) params.set("accessToken", tok);
    const es = new EventSource(`/api/remote/stream?${params.toString()}`);
    hostStream = es;

    es.addEventListener("remote_ready", () => {
      if (els.hostStatusText) {
        els.hostStatusText.textContent = "● Escuchando comandos en directo";
        els.hostStatusText.style.color = "#6ee7b7";
      }
      pushHostState();
    });

    es.addEventListener("remote_cmd", (ev) => {
      try {
        const cmd = JSON.parse(ev.data || "{}");
        if (cmd.action && onCommand) {
          onCommand(cmd.action, cmd.value);
          setTimeout(pushHostState, 250);
        }
      } catch (_) {}
    });

    es.onerror = () => {
      if (els.hostStatusText) {
        els.hostStatusText.textContent = "○ Reconectando sala...";
        els.hostStatusText.style.color = "#fcd34d";
      }
      if (es.readyState === EventSource.CLOSED) {
        hostStream = null;
        setTimeout(() => {
          if (hostCreds && document.visibilityState === "visible") connectHostStream();
        }, 3000);
      }
    };
  }

  function renderHostModal() {
    if (!hostCreds) hostCreds = loadOrCreateHostRoom(false);
    currentHostUrl = buildControllerUrl(hostCreds);
    if (els.hostUrlText) els.hostUrlText.textContent = currentHostUrl;
    if (els.hostQrContainer) {
      try {
        els.hostQrContainer.innerHTML = renderQrSvg(currentHostUrl, 210);
      } catch {
        els.hostQrContainer.innerHTML = "";
      }
    }
    connectHostStream();
  }

  function openHostModal() {
    renderHostModal();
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
      if (!currentHostUrl) return;
      try {
        await navigator.clipboard.writeText(currentHostUrl);
        toast?.("Enlace de mando copiado");
      } catch {
        toast?.(currentHostUrl);
      }
    });
  }
  if (els.regenHostBtn) {
    els.regenHostBtn.addEventListener("click", () => {
      hostCreds = loadOrCreateHostRoom(true);
      renderHostModal();
      toast?.("Nuevo código de mando generado");
    });
  }

  // Modo controlador en móvil
  async function sendRemoteCommand(action, value = null) {
    if (!ctrlCreds) return;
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
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      setTimeout(refreshRemoteState, 350);
    } catch (err) {
      toast?.(err.message || "No se pudo enviar el comando");
    }
  }

  async function refreshRemoteState() {
    if (!ctrlCreds || !els.ctrlOverlay || els.ctrlOverlay.classList.contains("hidden")) return;
    try {
      const params = new URLSearchParams({ room: ctrlCreds.room, secret: ctrlCreds.secret, _t: String(Date.now()) });
      const res = await fetch(`/api/remote/state?${params.toString()}`, { cache: "no-store" });
      if (!res.ok) return;
      const data = await res.json();
      const st = data.state || {};
      if (els.nowTitle) {
        els.nowTitle.textContent = st.title || "Nada reproduciéndose en la pantalla";
      }
      if (els.nowSub) {
        const statusLabel = st.status === "playing" ? "▶ Reproduciendo" : st.status === "paused" ? "⏸ En pausa" : "En espera";
        els.nowSub.textContent = st.subtitle ? `${statusLabel} · ${st.subtitle}` : statusLabel;
      }
    } catch (_) {}
  }

  function openController(room, secret) {
    if (!room || !secret || !els.ctrlOverlay) return;
    ctrlCreds = { room, secret };
    if (els.ctrlRoomLabel) els.ctrlRoomLabel.textContent = `Sala ${room}`;
    els.ctrlOverlay.classList.remove("hidden");
    refreshRemoteState();
    if (ctrlPollTimer) clearInterval(ctrlPollTimer);
    ctrlPollTimer = setInterval(refreshRemoteState, 2500);
  }

  function closeController() {
    if (els.ctrlOverlay) els.ctrlOverlay.classList.add("hidden");
    if (ctrlPollTimer) {
      clearInterval(ctrlPollTimer);
      ctrlPollTimer = null;
    }
  }

  if (els.ctrlCloseBtn) els.ctrlCloseBtn.addEventListener("click", closeController);
  if (els.ctrlOverlay) {
    els.ctrlOverlay.addEventListener("click", (e) => {
      const cmdBtn = e.target.closest("[data-rcmd]");
      if (cmdBtn) {
        sendRemoteCommand(cmdBtn.dataset.rcmd);
        return;
      }
      const viewBtn = e.target.closest("[data-rview]");
      if (viewBtn) {
        sendRemoteCommand("switch_view", viewBtn.dataset.rview);
        toast?.("Vista enviada a la pantalla");
      }
    });
  }

  if (els.searchForm && els.searchInput) {
    els.searchForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const q = els.searchInput.value.trim();
      if (!q) return;
      await sendRemoteCommand("search_play", q);
      els.searchInput.value = "";
      toast?.(`Enviado a la pantalla: "${q}"`);
    });
  }

  return {
    openController,
    notifyStateChange: () => {
      if (hostCreds) pushHostState();
    },
  };
}
