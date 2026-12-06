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
    .replace(/[-_/¡!¿?.,;:]/g, " ")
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

const SPANISH_NUMBERS = {
  1: 1, uno: 1, una: 1, primero: 1, primera: 1,
  2: 2, dos: 2, segundo: 2, segunda: 2,
  3: 3, tres: 3, tercero: 3, tercera: 3,
  4: 4, cuatro: 4, cuarto: 4, cuarta: 4,
  5: 5, cinco: 5, quinto: 5, quinta: 5,
  6: 6, seis: 6, sexto: 6, sexta: 6,
  7: 7, siete: 7, septimo: 7, septima: 7,
  8: 8, ocho: 8, octavo: 8, octava: 8,
  9: 9, nueve: 9, noveno: 9, novena: 9,
  10: 10, diez: 10, decimo: 10, decima: 10,
};

export function parseVoiceAction(rawOrder, { inCarMode = false } = {}) {
  const norm = normalizeVoice(rawOrder);
  if (!norm) return null;

  const clean = norm.replace(/^(?:por favor |me puedes |puedes |quiero )+/g, "").trim();
  if (!clean) return null;

  if (/^(ayuda|comandos|que puedo decir|como funciona)$/.test(clean)) {
    return { type: "cmd", action: "help" };
  }
  if (/^(desactiva voz|apaga voz|apaga micro|silencia micro|desactiva micro|callate micro)$/.test(clean)) {
    return { type: "cmd", action: "voice_off" };
  }

  // Búsqueda explícita SOLO si antepone "buscar" o "busca"
  const explicitSearch = clean.match(/^(?:busca|buscar)(?:\s+(?:en\s+)?(?:youtube|musica|videos))?\s+(.+)$/);
  if (explicitSearch && explicitSearch[1].trim()) {
    return { type: "search_ui", query: explicitSearch[1].trim(), raw: rawOrder };
  }

  // Volumen y silencio (comprobar antes de sube/baja de scroll)
  if (/(sube|subir|aumenta|mas).*volumen|^(mas alto|mas volumen|sube el audio|sube audio)$/.test(clean)) {
    return { type: "cmd", action: "vol_up" };
  }
  if (/(baja|bajar|disminuye|menos).*volumen|^(mas bajo|menos volumen|baja el audio|baja audio)$/.test(clean)) {
    return { type: "cmd", action: "vol_down" };
  }
  if (/^(silencio|silencia|silenciar|mute|calla)$/.test(clean)) {
    return { type: "cmd", action: "mute" };
  }
  if (/^(quita el silencio|quitar silencio|activa el sonido|activa sonido|con sonido|desilenciar)$/.test(clean)) {
    return { type: "cmd", action: "unmute" };
  }

  // Control del reproductor
  if (/^(pausa|pausar|en pausa|pausa el video|pausa la musica|pausa la radio)$/.test(clean)) {
    return { type: "cmd", action: "pause" };
  }
  if (/^(reproduce|reproducir|continua|continuar|reanuda|reanudar|play|sigue|dale al play|pon la musica|pon el video)$/.test(clean)) {
    return { type: "cmd", action: "play" };
  }
  if (/^(para|parar|deten|detener|stop|callate|apaga|apagar|para todo|deten todo)$/.test(clean)) {
    return { type: "cmd", action: "stop" };
  }
  if (/^(siguiente|pasa|pasar|salta|saltar|proxima|siguiente cancion|siguiente canal|otra|cambia de canal|cambia de cancion)$/.test(clean)) {
    return { type: "cmd", action: "next" };
  }
  if (/^(anterior|cancion anterior|canal anterior|previa|retrocede canal)$/.test(clean)) {
    return { type: "cmd", action: "prev" };
  }
  if (/^(adelanta|adelantar|avanza|avanzar)/.test(clean)) {
    return { type: "cmd", action: "seek_fwd" };
  }
  if (/^(retrocede|retroceder|rebobina|rebobinar)/.test(clean)) {
    return { type: "cmd", action: "seek_back" };
  }
  if (/^(aleatorio|modo aleatorio|mezcla)$/.test(clean)) {
    return { type: "cmd", action: "shuffle" };
  }
  if (/^(repetir|bucle|repite)$/.test(clean)) {
    return { type: "cmd", action: "repeat" };
  }
  if (/^(reconecta|reconectar|reintenta|reintentar)$/.test(clean)) {
    return { type: "cmd", action: "retry_radio" };
  }
  if (/^(temporizador|apagado automatico|duerme)$/.test(clean)) {
    return { type: "cmd", action: "sleep" };
  }
  if (/^(favorito|me gusta|anade a favoritos|anadir a favoritos|guarda en favoritos|quita de favoritos)$/.test(clean)) {
    return { type: "cmd", action: "toggle_favorite" };
  }
  if (/^(minimiza|minimizar|reproductor pequeno|hazlo pequeno|encoge)$/.test(clean)) {
    return { type: "cmd", action: "minimize_player" };
  }
  if (/^(expande|expandir|maximiza|maximizar|hazlo grande|ver video|abre reproductor|abre el reproductor)$/.test(clean)) {
    return { type: "cmd", action: "expand_player" };
  }
  if (/^(pantalla completa|fullscreen)$/.test(clean)) {
    return { type: "cmd", action: "fullscreen" };
  }
  if (/^(cierra el video|cierra video|cierra el reproductor|cerrar reproductor)$/.test(clean)) {
    return { type: "cmd", action: "close_player" };
  }
  if (/^(cola|ver cola|abre la cola|lista actual)$/.test(clean)) {
    return { type: "cmd", action: "toggle_queue" };
  }

  // Modos y herramientas
  if (/^(?:abre |activa |pon |ir a |ve a )?(modo coche)$/.test(clean)) {
    return { type: "cmd", action: "toggle_car", value: true };
  }
  if (/^(?:cierra|salir|sal)(?: del)? modo coche$/.test(clean) || (inCarMode && /^(salir|cerrar)$/.test(clean))) {
    return { type: "cmd", action: "car_close" };
  }
  if (/^(?:abre |activa |cambia a )?(modo tv|modo smart tv)$/.test(clean)) {
    return { type: "cmd", action: "toggle_tv" };
  }
  if (/^(?:zoom|zoom tv|cambia zoom|tamano tv)$/.test(clean)) {
    return { type: "cmd", action: "tv_zoom" };
  }
  if (/^(?:abre |ver |muestra )?(?:el )?(mando|mando movil|codigo qr)$/.test(clean)) {
    return { type: "cmd", action: "open_remote" };
  }

  // Scroll, cruceta y selección en la web
  if (/^(?:al principio|inicio de pagina|arriba del todo)$/.test(clean)) {
    return { type: "cmd", action: "scroll_top" };
  }
  if (/^(?:baja|bajar|scroll abajo|desliza abajo|pagina abajo|baja pagina|baja la pagina)$/.test(clean)) {
    return { type: "cmd", action: "scroll_down" };
  }
  if (/^(?:sube|subir|scroll arriba|desliza arriba|pagina arriba|sube pagina|sube la pagina)$/.test(clean)) {
    return { type: "cmd", action: "scroll_up" };
  }
  if (/^(?:flecha |foco |mueve )?arriba$/.test(clean)) {
    return { type: "cmd", action: "dpad_up" };
  }
  if (/^(?:flecha |foco |mueve )?abajo$/.test(clean)) {
    return { type: "cmd", action: "dpad_down" };
  }
  if (/^(?:flecha |foco |mueve )?izquierda$/.test(clean)) {
    return { type: "cmd", action: "dpad_left" };
  }
  if (/^(?:flecha |foco |mueve )?derecha$/.test(clean)) {
    return { type: "cmd", action: "dpad_right" };
  }
  if (/^(?:ok|aceptar|acepta|entra|entrar|selecciona|seleccionar|pulsa|pulsar|clic|click)$/.test(clean)) {
    return { type: "cmd", action: "dpad_ok" };
  }
  if (/^(atras|volver|vuelve|cierra|cerrar)$/.test(clean)) {
    return { type: "cmd", action: "back" };
  }

  // Navegación por vistas y pestañas de la web
  const viewMatch = clean.match(
    /^(?:ir a |ve a |vete a |cambia a |cambiate a |entra en |entra a |abre |ver |muestra |pon )?(?:la |el |las |los |mi |mis )?(inicio|home|principal|portada|radios?|emisoras?|tv|tele|television|canales|iptv|smarters|videos?|musica|buscador|buscar|listas?|playlists?|favoritos?|preferidos?|recientes|directo|en vivo|cine|peliculas|pelis|series)$/
  );
  if (viewMatch) {
    const rawView = viewMatch[1];
    if (!inCarMode && /^(directo|en vivo|cine|peliculas|pelis|series)$/.test(rawView)) {
      const iptvMap = { directo: "live", "en vivo": "live", cine: "vod", peliculas: "vod", pelis: "vod", series: "series" };
      return { type: "cmd", action: "iptv_tab", value: iptvMap[rawView], label: rawView };
    }
    if (inCarMode && /^(recientes|listas?|playlists?|favoritos?|preferidos?|radios?|emisoras?)$/.test(rawView)) {
      let carTab = "playlists";
      if (/^(favoritos?|preferidos?)$/.test(rawView)) carTab = "favorites";
      else if (rawView === "recientes") carTab = "recents";
      else if (/^(radios?|emisoras?)$/.test(rawView)) carTab = "radios";
      return { type: "cmd", action: "car_tab", value: carTab, label: rawView };
    }
    let view = "home";
    if (/^(radios?|emisoras?)$/.test(rawView)) view = "radios";
    else if (/^(tv|tele|television|canales)$/.test(rawView)) view = "tv";
    else if (/^(iptv|smarters)$/.test(rawView)) view = "iptv";
    else if (/^(videos?|musica|buscador|buscar)$/.test(rawView)) view = "search";
    else if (/^(listas?|playlists?)$/.test(rawView)) view = "playlists";
    else if (/^(favoritos?|preferidos?)$/.test(rawView)) view = "favorites";
    return { type: "cmd", action: "switch_view", value: view, label: rawView };
  }

  // Seleccionar tarjeta/opción por número ("abre el 1", "segundo", "favorito 3")
  const numMatch = clean.match(
    /^(?:(?:abre|pon|selecciona|reproduce|elige|pulsa|ver|favorito)\s+)?(?:el\s+|la\s+|numero\s+)?(\d+|uno|una|primero|primera|dos|segundo|segunda|tres|tercero|tercera|cuatro|cuarto|cuarta|cinco|quinto|quinta|seis|sexto|sexta|siete|septimo|septima|ocho|octavo|octava|nueve|noveno|novena|diez|decimo|decima)$/
  );
  if (numMatch) {
    const idx = SPANISH_NUMBERS[numMatch[1]] || parseInt(numMatch[1], 10);
    if (idx >= 1 && idx <= 50) {
      const isFav = clean.startsWith("favorito");
      return { type: "cmd", action: isFav ? "play_fav_index" : "open_index", value: idx };
    }
  }

  // Canción o artista concreto dentro de una lista ("reproduce Taylor Swift dentro de la lista pop-rock", "pon Taylor Swift de mis listas")
  const inPlMatch = clean.match(
    /^(?:pon|ponme|poner|reproduce|reproducir|escucha|escuchar|busca|buscar|abre|abrir)\s+(?:a\s+|la\s+cancion\s+de\s+|canciones\s+de\s+|tema\s+de\s+)?(.+?)\s+(?:dentro\s+de|en|de)\s+(?:(?:la|mi|esta)\s+)?(?:lista|playlist)(?:\s+de)?(?:\s+(.+))?$/
  );
  if (inPlMatch && inPlMatch[1].trim()) {
    return {
      type: "play_track_in_playlist",
      query: inPlMatch[1].trim(),
      playlist: (inPlMatch[2] || "").trim(),
      raw: rawOrder,
    };
  }
  const inAnyPlMatch = clean.match(
    /^(?:pon|ponme|poner|reproduce|reproducir|escucha|escuchar|busca|buscar)\s+(?:a\s+)?(.+?)\s+(?:de|en)\s+(?:mis|las)\s+(?:listas|playlists)$/
  );
  if (inAnyPlMatch && inAnyPlMatch[1].trim()) {
    return {
      type: "play_track_in_playlist",
      query: inAnyPlMatch[1].trim(),
      playlist: "",
      raw: rawOrder,
    };
  }

  // Abrir o reproducir una lista concreta ("abrir lista pop-rock", "pon la lista pop rock", "lista pop rock")
  const playPlMatch = clean.match(
    /^(?:pon|ponme|poner|reproduce|reproducir|escucha|escuchar)\s+(?:la\s+|mi\s+)?(?:lista|playlist)(?:\s+de)?\s+(.+)$/
  );
  if (playPlMatch && playPlMatch[1].trim()) {
    return { type: "play_playlist", query: playPlMatch[1].trim(), raw: rawOrder };
  }
  const openPlMatch = clean.match(
    /^(?:(?:abre|abrir|entra en|entra a|ver|muestra|ir a|ve a|vete a)\s+)?(?:la\s+|mi\s+)?(?:lista|playlist)(?:\s+de)?\s+(.+)$/
  );
  if (openPlMatch && openPlMatch[1].trim()) {
    return { type: "open_playlist", query: openPlMatch[1].trim(), raw: rawOrder };
  }

  // Abrir/pulsar algo local ya presente en la web ("abre Cadena SER", "pon La 1", "pulsa Guardar")
  const openLocalMatch = clean.match(
    /^(?:abre|abrir|pon|ponme|poner|reproduce|reproducir|entra en|entra a|pulsa|selecciona|elige|ver)\s+(?:el |la |los |las )?(?:(?:emisora|radio|canal de tv|canal|favorito)\s+)?(?:de\s+)?(.+)$/
  );
  if (openLocalMatch && openLocalMatch[1].trim()) {
    return { type: "open_local", query: openLocalMatch[1].trim(), raw: rawOrder };
  }

  // Nunca buscar en YouTube si no antepuso "buscar"
  return { type: "unknown", raw: rawOrder };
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

  let lastSpokenNorm = "";
  let lastSpokenAt = 0;

  const processTranscriptAlternatives = async (alts) => {
    const candidates = (Array.isArray(alts) ? alts : [alts]).map((x) => String(x || "").trim()).filter(Boolean);
    if (!candidates.length) return;
    const primary = candidates[0];
    const primaryNorm = normalizeVoice(primary);
    const now = Date.now();
    if (primaryNorm && primaryNorm === lastSpokenNorm && now - lastSpokenAt < 1200) {
      return;
    }
    lastSpokenNorm = primaryNorm;
    lastSpokenAt = now;

    const isArmed = Date.now() <= armedUntil;
    const wakeRe = buildWakeWordRegex(getWakeWord());

    let chosenSpoken = primary;
    let commandPart = "";

    if (isArmed) {
      armedUntil = 0;
      if (armTimer) clearTimeout(armTimer);
      notify();
      const matched = candidates.find((c) => wakeRe.test(normalizeVoice(c))) || primary;
      chosenSpoken = matched;
      const mn = normalizeVoice(matched);
      const wm = mn.match(wakeRe);
      commandPart = wm ? mn.slice(wm.index + wm[0].length).trim() : mn;
      if (!commandPart) {
        arm(8000, { chime: false, showToast: false });
        return;
      }
    } else {
      const wakeCandidate = candidates.find((c) => wakeRe.test(normalizeVoice(c)));
      if (!wakeCandidate) return;
      chosenSpoken = wakeCandidate;
      const wn = normalizeVoice(wakeCandidate);
      const wm = wn.match(wakeRe);
      commandPart = wm ? wn.slice(wm.index + wm[0].length).trim() : "";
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
      await onOrder(parsed, chosenSpoken, commandPart);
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
    rec.maxAlternatives = 3;
    let handledIdx = 0;

    rec.onresult = (ev) => {
      if (recognition !== rec) return;
      for (let i = Math.max(ev.resultIndex || 0, handledIdx); i < ev.results.length; i++) {
        const res = ev.results[i];
        if (res && res.isFinal) {
          handledIdx = i + 1;
          const alts = [];
          for (let j = 0; j < Math.min(3, res.length || 0); j++) {
            if (res[j]?.transcript) alts.push(res[j].transcript);
          }
          processTranscriptAlternatives(alts);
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

let cachedVoiceCaps = null;

export async function getVoiceCapabilities({ force = false } = {}) {
  if (cachedVoiceCaps && !force) return cachedVoiceCaps;
  try {
    const res = await fetch("/api/voice/capabilities");
    if (res.ok) {
      cachedVoiceCaps = await res.json();
      return cachedVoiceCaps;
    }
  } catch (_) {}
  return { aiInterpret: true, aiAudio: false, audioProvider: "" };
}

export async function interpretVoiceWithAI(text, context = {}) {
  const clean = String(text || "").trim();
  if (!clean) return { action: "unknown", value: null, reply: "" };
  try {
    const res = await fetch("/api/voice/interpret", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: clean, context }),
    });
    if (!res.ok) return { action: "unknown", value: null, reply: "" };
    return await res.json();
  } catch (_) {
    return { action: "unknown", value: null, reply: "" };
  }
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const s = String(reader.result || "");
      const idx = s.indexOf(",");
      resolve(idx >= 0 ? s.slice(idx + 1) : s);
    };
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

export function createAiPushToTalk({
  inCarMode = false,
  getContext,
  beforeListen,
  afterListen,
  onResolved,
  onStateChange,
  toast,
  lang = "es-ES",
} = {}) {
  let state = "idle"; // "idle" | "recording" | "thinking"
  let activeRecorder = null;
  let activeStream = null;
  let stopTimer = null;
  let activeRec = null;

  const setState = (next) => {
    state = next;
    onStateChange?.(next);
  };

  const cleanupMedia = () => {
    if (stopTimer) {
      clearTimeout(stopTimer);
      stopTimer = null;
    }
    if (activeStream) {
      try { activeStream.getTracks().forEach((t) => t.stop()); } catch (_) {}
      activeStream = null;
    }
    activeRecorder = null;
  };

  const finishTextWithRulesOrAI = async (spoken) => {
    const text = String(spoken || "").trim();
    if (!text) return;
    if (toast) toast(`🤖 "${text}"`);
    const local = parseVoiceAction(text, { inCarMode });
    if (local && local.type !== "unknown") {
      await onResolved?.({
        source: "local",
        transcript: text,
        parsed: local,
        reply: "",
      });
      return;
    }
    setState("thinking");
    if (toast) toast("🤖 Pensando...");
    const ctxObj = getContext ? getContext() : {};
    const ai = await interpretVoiceWithAI(text, ctxObj);
    await onResolved?.({
      source: "ai",
      transcript: text,
      ai,
      reply: ai.reply || "",
    });
  };

  const trigger = async () => {
    if (state === "recording") {
      if (activeRecorder && activeRecorder.state !== "inactive") {
        try { activeRecorder.stop(); } catch (_) {}
      } else if (activeRec) {
        try { activeRec.stop(); } catch (_) {}
      }
      return;
    }
    if (state === "thinking") return;

    beforeListen?.();
    const caps = await getVoiceCapabilities();

    // Ruta 1: Audio real -> Groq Whisper / Gemini Audio (cuando el servidor tiene clave IA de audio)
    if (caps.aiAudio && navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== "undefined") {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        activeStream = stream;
        const mimeType = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
          ? "audio/webm;codecs=opus"
          : MediaRecorder.isTypeSupported("audio/mp4")
            ? "audio/mp4"
            : "audio/webm";
        const rec = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
        activeRecorder = rec;
        const chunks = [];
        rec.ondataavailable = (ev) => {
          if (ev.data && ev.data.size > 0) chunks.push(ev.data);
        };
        rec.onstop = async () => {
          const blob = new Blob(chunks, { type: rec.mimeType || mimeType || "audio/webm" });
          cleanupMedia();
          if (blob.size < 600) {
            setState("idle");
            afterListen?.();
            return;
          }
          setState("thinking");
          if (toast) toast("🤖 Procesando voz con IA...");
          try {
            const audioBase64 = await blobToBase64(blob);
            const res = await fetch("/api/voice/audio", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                audioBase64,
                mimeType: blob.type || "audio/webm",
                context: getContext ? getContext() : {},
              }),
            });
            const data = await res.json();
            if (res.ok && data.action) {
              await onResolved?.({
                source: "ai_audio",
                transcript: data.transcript || "",
                ai: data,
                reply: data.reply || "",
              });
            } else {
              if (toast) toast(data.error || "No se pudo interpretar el audio");
            }
          } catch (_) {
            if (toast) toast("Error enviando audio a la IA");
          }
          setState("idle");
          afterListen?.();
        };

        playWakeChime();
        setState("recording");
        if (toast) toast("🤖🎙 Habla ahora (toca otra vez al terminar, máx 5s)");
        rec.start();
        stopTimer = setTimeout(() => {
          if (activeRecorder && activeRecorder.state !== "inactive") {
            try { activeRecorder.stop(); } catch (_) {}
          }
        }, 5000);
        return;
      } catch (_) {
        cleanupMedia();
      }
    }

    // Ruta 2: SpeechRecognition 1-disparo (continuous=false, mucho más estable en móviles) + IA
    if (SpeechRecClass) {
      const rec = new SpeechRecClass();
      activeRec = rec;
      rec.lang = lang;
      rec.continuous = false;
      rec.interimResults = false;
      rec.maxAlternatives = 3;
      let done = false;

      rec.onresult = async (ev) => {
        if (done) return;
        done = true;
        const transcript = ev.results?.[0]?.[0]?.transcript || "";
        activeRec = null;
        await finishTextWithRulesOrAI(transcript);
        setState("idle");
        afterListen?.();
      };
      rec.onerror = (ev) => {
        if (done) return;
        done = true;
        activeRec = null;
        setState("idle");
        afterListen?.();
        const err = ev?.error || "";
        if (err !== "no-speech" && err !== "aborted" && toast) {
          toast("No se pudo usar el micrófono; escribe tu orden");
        }
      };
      rec.onend = () => {
        activeRec = null;
        if (!done && state === "recording") {
          setState("idle");
          afterListen?.();
        }
      };
      try {
        playWakeChime();
        setState("recording");
        if (toast) toast("🤖🎙 Dime qué quieres hacer en PlayWeb...");
        rec.start();
        return;
      } catch (_) {
        activeRec = null;
        setState("idle");
      }
    }

    // Ruta 3: Cuadro de texto rápido hacia el asistente IA (funciona en cualquier navegador o HTTP)
    const typed = window.prompt("🤖 Asistente IA PlayWeb: escribe qué quieres hacer (ej. 'abrir lista pop rock', 'vete a radios', 'baja el volumen', 'buscar Queen')");
    if (typed && typed.trim()) {
      await finishTextWithRulesOrAI(typed.trim());
    }
    setState("idle");
    afterListen?.();
  };

  return {
    trigger,
    getState: () => state,
  };
}

function editDistanceAtMost2(a, b) {
  if (a === b) return true;
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > 2) return false;
  const dp = Array.from({ length: lb + 1 }, (_, j) => j);
  for (let i = 1; i <= la; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= lb; j++) {
      const tmp = dp[j];
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + cost);
      prev = tmp;
    }
  }
  return dp[lb] <= (Math.min(la, lb) >= 6 ? 2 : 1);
}

export function findTrackInPlaylists(playlists, songQuery, playlistQuery = "", preferredPlaylistId = null) {
  const sq = normalizeVoice(songQuery);
  const pq = normalizeVoice(playlistQuery);
  if (!sq || !Array.isArray(playlists) || !playlists.length) return null;

  let candidates = playlists.filter((p) => Array.isArray(p.items) && p.items.length > 0);
  if (pq) {
    const exactPl = candidates.filter((p) => normalizeVoice(p.name).includes(pq));
    if (exactPl.length) {
      candidates = exactPl;
    } else {
      const pWords = pq.split(" ").filter((w) => w.length >= 2);
      const fuzzyPl = candidates.filter((p) => {
        const pn = normalizeVoice(p.name);
        return pWords.some((w) => pn.includes(w));
      });
      if (!fuzzyPl.length) return null;
      candidates = fuzzyPl;
    }
  } else if (preferredPlaylistId) {
    candidates = [
      ...candidates.filter((p) => p.id === preferredPlaylistId),
      ...candidates.filter((p) => p.id !== preferredPlaylistId),
    ];
  }

  const qWords = sq.split(" ").filter((w) => w.length >= 2);
  let best = null;
  let bestScore = 0;

  for (const pl of candidates) {
    for (let i = 0; i < pl.items.length; i++) {
      const item = pl.items[i];
      const hay = normalizeVoice(`${item.title || ""} ${item.channel || ""}`);
      if (!hay) continue;

      if (hay.includes(sq)) {
        return { playlist: pl, index: i, track: item };
      }

      if (qWords.length) {
        const hayWords = hay.split(" ");
        let hits = 0;
        for (const qw of qWords) {
          if (hay.includes(qw) || (qw.length >= 4 && hayWords.some((hw) => hw.length >= 4 && editDistanceAtMost2(qw, hw)))) {
            hits += 1;
          }
        }
        const ratio = hits / qWords.length;
        if (hits >= Math.max(1, Math.ceil(qWords.length * 0.6)) && ratio > bestScore) {
          bestScore = ratio;
          best = { playlist: pl, index: i, track: item };
        }
      }
    }
  }

  return best;
}
