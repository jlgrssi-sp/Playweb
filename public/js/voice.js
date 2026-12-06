// Asistente de voz manos libres con palabra clave ("Picha") compartido entre App, Modo Coche y Mando Remoto

export const SpeechRecClass =
  typeof window !== "undefined" ? window.SpeechRecognition || window.webkitSpeechRecognition : null;

export function isVoiceSupported() {
  return Boolean(SpeechRecClass);
}

export function normalizeVoice(s) {
  return String(s || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[¡!¿?.,;:]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

let sharedAudioCtx = null;

export function playWakeChime() {
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    if (!sharedAudioCtx || sharedAudioCtx.state === "closed") sharedAudioCtx = new AC();
    if (sharedAudioCtx.state === "suspended") sharedAudioCtx.resume().catch(() => {});
    const now = sharedAudioCtx.currentTime;
    [587.33, 880].forEach((freq, idx) => {
      const osc = sharedAudioCtx.createOscillator();
      const gain = sharedAudioCtx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, now + idx * 0.075);
      gain.gain.setValueAtTime(0.001, now + idx * 0.075);
      gain.gain.exponentialRampToValueAtTime(0.06, now + idx * 0.075 + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.075 + 0.11);
      osc.connect(gain);
      gain.connect(sharedAudioCtx.destination);
      osc.start(now + idx * 0.075);
      osc.stop(now + idx * 0.075 + 0.12);
    });
  } catch (_) {}
}

export function parseVoiceAction(rawOrder, { inCarMode = false } = {}) {
  const norm = normalizeVoice(rawOrder);
  if (!norm) return null;

  if (/^(ayuda|comandos|que puedo decir|como funciona)$/.test(norm)) {
    return { type: "cmd", action: "help" };
  }
  if (/^(desactiva voz|apaga voz|apaga micro|silencia micro|desactiva micro|callate micro)$/.test(norm)) {
    return { type: "cmd", action: "voice_off" };
  }
  if (/^(pausa|pausar|pausa la musica|en pausa|espera)$/.test(norm)) {
    return { type: "cmd", action: "pause" };
  }
  if (/^(reproduce|reproducir|continua|continuar|reanuda|reanudar|play|sigue|pon la musica)$/.test(norm)) {
    return { type: "cmd", action: "play" };
  }
  if (/^(para|parar|deten|detener|stop|callate|apaga|apagar)$/.test(norm)) {
    return { type: "cmd", action: "stop" };
  }
  if (/^(siguiente|pasa|pasar|salta|saltar|proxima|siguiente cancion|otra|cambia|siguiente canal)$/.test(norm)) {
    return { type: "cmd", action: "next" };
  }
  if (/^(anterior|cancion anterior|canal anterior|previa|retrocede canal)$/.test(norm)) {
    return { type: "cmd", action: "prev" };
  }
  if (/^(adelanta|adelantar|avanza|avanzar)/.test(norm)) {
    return { type: "cmd", action: "seek_fwd" };
  }
  if (/^(retrocede|retroceder|rebobina|rebobinar)/.test(norm)) {
    return { type: "cmd", action: "seek_back" };
  }
  if (/(sube|subir|mas alto|aumenta).*volumen|^(sube|mas alto|mas volumen)$/.test(norm)) {
    return { type: "cmd", action: "vol_up" };
  }
  if (/(baja|bajar|mas bajo|disminuye).*volumen|^(baja|mas bajo|menos volumen)$/.test(norm)) {
    return { type: "cmd", action: "vol_down" };
  }
  if (/^(silencio|silencia|silenciar|mute|calla)$/.test(norm)) {
    return { type: "cmd", action: "mute" };
  }
  if (/^(quita el silencio|quitar silencio|activa sonido|con sonido|desilenciar)$/.test(norm)) {
    return { type: "cmd", action: "unmute" };
  }
  if (/^(aleatorio|modo aleatorio|mezcla)$/.test(norm)) {
    return { type: "cmd", action: "shuffle" };
  }
  if (/^(repetir|bucle|repite)$/.test(norm)) {
    return { type: "cmd", action: "repeat" };
  }
  if (/^(reconecta|reconectar|reintenta|reintentar)$/.test(norm)) {
    return { type: "cmd", action: "retry_radio" };
  }
  if (/^(temporizador|apagado automatico|duerme)$/.test(norm)) {
    return { type: "cmd", action: "sleep" };
  }
  if (/^(?:abre |activa |pon )?(modo coche)$/.test(norm)) {
    return { type: "cmd", action: "toggle_car", value: true };
  }
  if (/^(?:cierra|salir|sal)(?: del)? modo coche$/.test(norm) || (inCarMode && /^(salir|cerrar)$/.test(norm))) {
    return { type: "cmd", action: "car_close" };
  }
  if (/^(?:abre |activa |cambia a )?(modo tv|modo smart tv)$/.test(norm)) {
    return { type: "cmd", action: "toggle_tv" };
  }
  if (/^(atras|volver|vuelve|cierra|cerrar|minimiza)$/.test(norm)) {
    return { type: "cmd", action: "back" };
  }

  const viewMatch = norm.match(
    /^(?:ver |ir a |abre |pon )?(inicio|radios|tv|tele|television|iptv|musica|buscar|listas|mis listas|favoritos|recientes)$/
  );
  if (viewMatch) {
    const rawView = viewMatch[1];
    if (inCarMode && (rawView === "recientes" || rawView === "listas" || rawView === "mis listas" || rawView === "favoritos" || rawView === "radios")) {
      const carTabMap = { listas: "playlists", "mis listas": "playlists", favoritos: "favorites", recientes: "recents", radios: "radios" };
      return { type: "cmd", action: "car_tab", value: carTabMap[rawView], label: rawView };
    }
    const viewMap = {
      inicio: "home",
      radios: "radios",
      tv: "tv",
      tele: "tv",
      television: "tv",
      iptv: "iptv",
      musica: "search",
      buscar: "search",
      listas: "playlists",
      "mis listas": "playlists",
      favoritos: "favorites",
      recientes: "home",
    };
    return { type: "cmd", action: "switch_view", value: viewMap[rawView] || "home", label: rawView };
  }

  const stripped = norm
    .replace(
      /^(por favor )?(ponme|pon|poner|reproduce|reproducir|busca|buscar|escucha|escuchar|quiero escuchar|quiero oir|abre) /,
      ""
    )
    .trim();

  return {
    type: "voice_play",
    query: stripped || norm,
    raw: rawOrder,
  };
}

export const WAKE_WORD_STORAGE_KEY = "playweb_wake_word_v1";
export const DEFAULT_WAKE_WORD = "Picha";

export function getWakeWord() {
  try {
    const raw = (localStorage.getItem(WAKE_WORD_STORAGE_KEY) || "").trim();
    if (raw) return raw.slice(0, 24);
  } catch (_) {}
  return DEFAULT_WAKE_WORD;
}

export function setWakeWord(rawWord) {
  const cleaned = String(rawWord || "")
    .replace(/[¡!¿?.,;:"'`~()[\]{}]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 24);
  const finalWord = cleaned
    ? cleaned.charAt(0).toUpperCase() + cleaned.slice(1)
    : DEFAULT_WAKE_WORD;
  try {
    localStorage.setItem(WAKE_WORD_STORAGE_KEY, finalWord);
  } catch (_) {}
  try {
    window.dispatchEvent(new CustomEvent("playweb:wakeword-changed", { detail: { wakeWord: finalWord } }));
  } catch (_) {}
  return finalWord;
}

function buildWakeWordRegex(word) {
  const normW = normalizeVoice(word) || "picha";
  const escaped = normW.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const core = normW === "picha" ? "(?:picha|pisha)" : escaped;
  return new RegExp(`(?:^|\\b)(?:oye\\s+|eh\\s+|vale\\s+|hola\\s+)?${core}(?:\\b|$)`, "i");
}

export function createWakeWordController({
  storageKey = "playweb_voice_auto_v1",
  defaultAuto = true,
  inCarMode = false,
  onOrder,
  onStateChange,
  toast,
  lang = "es-ES",
} = {}) {
  let recognition = null;
  let blocked = false;
  let suspended = false;
  let armedUntil = 0;
  let armTimer = null;
  let restartTimer = null;
  let gestureListener = null;

  const loadPref = () => {
    try {
      const v = localStorage.getItem(storageKey);
      if (v === "0") return false;
      if (v === "1") return true;
    } catch (_) {}
    return defaultAuto;
  };

  const savePref = (enabled) => {
    try {
      localStorage.setItem(storageKey, enabled ? "1" : "0");
    } catch (_) {}
  };

  let autoEnabled = loadPref();

  const notify = () => {
    if (onStateChange) {
      onStateChange({
        supported: Boolean(SpeechRecClass),
        enabled: autoEnabled,
        listening: Boolean(recognition),
        armed: Date.now() < armedUntil,
        blocked,
        suspended,
        wakeWord: getWakeWord(),
      });
    }
  };

  if (typeof window !== "undefined") {
    window.addEventListener("playweb:wakeword-changed", notify);
  }

  const detachGestureStarter = () => {
    if (!gestureListener) return;
    document.removeEventListener("pointerdown", gestureListener, true);
    document.removeEventListener("keydown", gestureListener, true);
    gestureListener = null;
  };

  const arm = (durationMs = 8000, { chime = true, showToast = true } = {}) => {
    armedUntil = Date.now() + durationMs;
    if (armTimer) clearTimeout(armTimer);
    if (chime) playWakeChime();
    if (showToast && toast) toast('👂 Te escucho... di un comando, canal o canción');
    notify();
    armTimer = setTimeout(() => {
      armedUntil = 0;
      notify();
    }, durationMs + 60);
  };

  const processTranscript = async (rawTranscript) => {
    const spoken = String(rawTranscript || "").trim();
    if (!spoken) return;
    const norm = normalizeVoice(spoken);
    if (!norm) return;

    const isArmed = Date.now() <= armedUntil;
    const wakeMatch = norm.match(buildWakeWordRegex(getWakeWord()));

    let commandPart = "";
    if (isArmed) {
      armedUntil = 0;
      if (armTimer) clearTimeout(armTimer);
      notify();
      commandPart = wakeMatch ? norm.slice(wakeMatch.index + wakeMatch[0].length).trim() : norm;
      if (!commandPart) {
        arm(8000, { chime: false, showToast: false });
        return;
      }
    } else {
      if (!wakeMatch) return;
      commandPart = norm.slice(wakeMatch.index + wakeMatch[0].length).trim();
      if (!commandPart) {
        arm(8000, { chime: true, showToast: true });
        return;
      }
      playWakeChime();
    }

    const parsed = parseVoiceAction(commandPart, { inCarMode });
    if (!parsed) return;
    if (parsed.type === "cmd" && parsed.action === "voice_off") {
      savePref(false);
      autoEnabled = false;
      stop();
      if (toast) toast(`🔇 Escucha "${getWakeWord()}" desactivada`);
      return;
    }
    if (onOrder) {
      await onOrder(parsed, spoken);
    }
  };

  const stop = ({ keepPref = true } = {}) => {
    if (!keepPref) {
      autoEnabled = false;
      savePref(false);
    }
    detachGestureStarter();
    if (restartTimer) {
      clearTimeout(restartTimer);
      restartTimer = null;
    }
    if (armTimer) {
      clearTimeout(armTimer);
      armTimer = null;
    }
    armedUntil = 0;
    const prev = recognition;
    recognition = null;
    if (prev) {
      try { prev.onend = null; } catch (_) {}
      try { prev.stop(); } catch (_) {}
    }
    notify();
  };

  const start = ({ armNow = false, silent = false } = {}) => {
    if (!SpeechRecClass || suspended) return false;
    detachGestureStarter();
    if (restartTimer) {
      clearTimeout(restartTimer);
      restartTimer = null;
    }
    if (recognition) {
      if (armNow) arm(8000);
      else notify();
      return true;
    }

    const rec = new SpeechRecClass();
    recognition = rec;
    rec.lang = lang;
    rec.continuous = true;
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    let handledIdx = 0;

    rec.onresult = (ev) => {
      if (recognition !== rec) return;
      for (let i = Math.max(ev.resultIndex || 0, handledIdx); i < ev.results.length; i++) {
        const res = ev.results[i];
        if (res && res.isFinal) {
          handledIdx = i + 1;
          processTranscript(res[0]?.transcript || "");
        }
      }
    };

    rec.onerror = (ev) => {
      if (recognition !== rec) return;
      const err = ev?.error || "";
      if (err === "no-speech" || err === "aborted") return;
      if (err === "not-allowed" || err === "service-not-allowed" || err === "audio-capture") {
        blocked = true;
        stop();
        if (!silent && toast) {
          toast(`🎙 Permite el micrófono para usar el modo voz "${getWakeWord()}"`);
        }
      }
    };

    rec.onend = () => {
      if (recognition !== rec) return;
      recognition = null;
      notify();
      if (autoEnabled && !blocked && !suspended) {
        restartTimer = setTimeout(() => {
          if (autoEnabled && !blocked && !suspended) {
            start({ armNow: false, silent: true });
          }
        }, 380);
      }
    };

    try {
      rec.start();
      if (armNow) {
        arm(8000);
      } else if (!silent && toast) {
        toast(`🎙 Voz activa: di "${getWakeWord()}" + orden`);
      }
      notify();
      return true;
    } catch (_) {
      recognition = null;
      notify();
      return false;
    }
  };

  const ensureArmedOrAutoStart = async ({ silent = true } = {}) => {
    if (!SpeechRecClass || !autoEnabled || blocked || suspended || recognition) {
      notify();
      return;
    }
    try {
      if (navigator.permissions && typeof navigator.permissions.query === "function") {
        const perm = await navigator.permissions.query({ name: "microphone" });
        if (perm && perm.state === "granted") {
          start({ armNow: false, silent });
          return;
        }
        if (perm && perm.state === "denied") {
          blocked = true;
          notify();
          return;
        }
      }
    } catch (_) {}

    // Esperar al primer toque/tecla del usuario para cumplir la política del navegador
    if (!gestureListener) {
      gestureListener = (ev) => {
        detachGestureStarter();
        if (ev?.target?.closest?.("#remoteVoiceBtn, #voiceModeBtnTop, #voiceModeBtnMobile, #carVoiceBtn")) {
          return;
        }
        if (autoEnabled && !blocked && !suspended && !recognition) {
          start({ armNow: false, silent });
        }
      };
      document.addEventListener("pointerdown", gestureListener, { capture: true, once: true });
      document.addEventListener("keydown", gestureListener, { capture: true, once: true });
    }
    notify();
  };

  const toggle = () => {
    if (!SpeechRecClass) {
      const msg = window.isSecureContext === false
        ? "El micrófono web requiere HTTPS (no HTTP en red local)"
        : "Este navegador no soporta reconocimiento de voz";
      if (toast) toast(msg);
      return;
    }
    if (!recognition || blocked) {
      blocked = false;
      autoEnabled = true;
      savePref(true);
      const started = start({ armNow: true, silent: false });
      if (!started && toast) {
        toast("No se pudo iniciar el micrófono (revisa permisos o usa HTTPS)");
      }
      return;
    }
    autoEnabled = false;
    savePref(false);
    stop();
    if (toast) toast(`🔇 Voz "${getWakeWord()}" pausada (toca 🎤 para reactivar)`);
  };

  const suspend = () => {
    suspended = true;
    stop();
  };

  const resume = ({ silent = true } = {}) => {
    suspended = false;
    if (autoEnabled && !blocked) {
      ensureArmedOrAutoStart({ silent });
    } else {
      notify();
    }
  };

  notify();
  return {
    start,
    stop,
    toggle,
    arm,
    suspend,
    resume,
    ensureArmedOrAutoStart,
    isEnabled: () => autoEnabled,
    isListening: () => Boolean(recognition),
    isArmed: () => Date.now() < armedUntil,
    isBlocked: () => blocked,
  };
}
