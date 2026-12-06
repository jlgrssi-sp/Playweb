// Modo Smart TV: navegación espacial con mando a distancia (D-pad / flechas, OK, Atrás, teclas multimedia)

const TV_MODE_KEY = "playweb_tv_mode_v1";
const TV_ZOOM_KEY = "playweb_tv_zoom_v1";

function applyTvZoomClass(zoomLevel) {
  document.documentElement.classList.remove("tv-zoom-lg", "tv-zoom-xl");
  if (zoomLevel === "lg") document.documentElement.classList.add("tv-zoom-lg");
  else if (zoomLevel === "xl") document.documentElement.classList.add("tv-zoom-xl");

  const zoomBtn = document.getElementById("tvZoomToggleBtn");
  if (zoomBtn) {
    const label = zoomLevel === "xl" ? "Sofá++" : zoomLevel === "lg" ? "Grande" : "Zoom";
    zoomBtn.innerHTML = `🔍 <span>${label}</span>`;
    zoomBtn.classList.toggle("active", zoomLevel !== "normal");
  }
}

export function isSmartTvUserAgent() {
  const ua = navigator.userAgent || "";
  return /Tizen|SMART-TV|SmartTV|SamsungBrowser.*TV|Web0S|webOS|NetCast|HbbTV|VIDAA|Hisense|BRAVIA|AppleTV|FireTV|CrKey/i.test(ua);
}

export function isTvModeEnabled() {
  try {
    const saved = localStorage.getItem(TV_MODE_KEY);
    if (saved === "1") return true;
    if (saved === "0") return false;
  } catch (_) {}
  return isSmartTvUserAgent();
}

function applyTvModeClasses(enabled) {
  document.documentElement.classList.toggle("tv-remote-mode", enabled);
  if (enabled) {
    document.documentElement.classList.add("is-smart-tv");
  } else if (!isSmartTvUserAgent()) {
    document.documentElement.classList.remove("is-smart-tv");
  }
  const btns = [
    document.getElementById("tvModeToggleTop"),
    document.getElementById("mobileTvModeBtn"),
  ];
  btns.forEach((btn) => {
    if (!btn) return;
    btn.classList.toggle("active", enabled);
    btn.setAttribute("aria-pressed", String(enabled));
    if (btn.id === "mobileTvModeBtn") {
      btn.textContent = enabled ? "📺 Modo Smart TV: Activado" : "📺 Modo Smart TV";
    }
  });
  if (typeof window.__playwebSyncStickyOffsets === "function") {
    requestAnimationFrame(() => window.__playwebSyncStickyOffsets());
  }
}

function getSafeViewportBounds() {
  let safeTop = 12;
  const topbar = document.querySelector(".topbar");
  if (topbar) {
    const r = topbar.getBoundingClientRect();
    if (r.height > 0 && r.bottom > safeTop) safeTop = r.bottom;
  }
  const stickyCandidates = [
    document.querySelector(".view.active .playlist-hero:not(.hidden)"),
    document.querySelector(".view.active:not(.in-playlist-detail) .view-header"),
  ];
  for (const h of stickyCandidates) {
    if (!h) continue;
    const style = window.getComputedStyle(h);
    if (style.display === "none" || style.visibility === "hidden") continue;
    const r = h.getBoundingClientRect();
    if (r.height > 0 && r.top <= safeTop + 24 && r.bottom > safeTop) {
      safeTop = r.bottom;
    }
  }

  let safeBottom = window.innerHeight - 16;
  const audioBar = document.getElementById("audioBar");
  if (audioBar && !audioBar.classList.contains("hidden")) {
    const ar = audioBar.getBoundingClientRect();
    if (ar.height > 0 && ar.top < safeBottom) {
      safeBottom = ar.top - 10;
    }
  }
  return { safeTop: safeTop + 10, safeBottom };
}

function scrollFocusedIntoSafeZone(el) {
  if (!el) return;
  if (el.closest(".topbar") || el.closest(".view-header") || el.closest(".playlist-hero")) {
    if (el.closest(".view-header, .playlist-hero") && window.scrollY > 0) {
      // Si el foco sube a la cabecera fija y estamos en la parte alta, mantenerla cómoda sin ocultarla
      const r = el.getBoundingClientRect();
      const topbarH = document.querySelector(".topbar")?.getBoundingClientRect().bottom || 0;
      if (r.top < topbarH + 4) {
        window.scrollTo({ top: Math.max(0, window.scrollY + r.top - topbarH - 10), behavior: "auto" });
      }
    }
    return;
  }

  const r = el.getBoundingClientRect();
  const { safeTop, safeBottom } = getSafeViewportBounds();
  if (r.top < safeTop) {
    window.scrollTo({
      top: Math.max(0, window.scrollY + r.top - safeTop),
      behavior: "auto",
    });
  } else if (r.bottom > safeBottom) {
    const delta = r.bottom - safeBottom;
    // Nunca empujar el elemento por encima de safeTop
    const maxScrollDown = Math.max(0, r.top - safeTop);
    window.scrollTo({
      top: window.scrollY + Math.min(delta, maxScrollDown),
      behavior: "auto",
    });
  }
}

function isVisible(el) {
  if (!el) return false;
  if (el.disabled || el.getAttribute("aria-hidden") === "true") return false;
  const style = window.getComputedStyle(el);
  if (style.display === "none" || style.visibility === "hidden" || parseFloat(style.opacity) === 0) return false;
  const rect = el.getBoundingClientRect();
  return rect.width > 4 && rect.height > 4;
}

function getActiveScopeRoot() {
  // 1) Si hay un modal abierto, navegar solo dentro del modal
  const openModal = Array.from(document.querySelectorAll(".modal-backdrop")).find(
    (m) => !m.classList.contains("hidden") && isVisible(m)
  );
  if (openModal) return openModal;

  // 2) Si el reproductor de vídeo está abierto a pantalla completa
  const videoOverlay = document.getElementById("videoOverlay");
  if (videoOverlay && !videoOverlay.classList.contains("hidden") && !videoOverlay.classList.contains("minimized")) {
    return videoOverlay;
  }

  return document.body;
}

function getFocusableElements() {
  const root = getActiveScopeRoot();
  const selector = [
    ".nav-item",
    ".media-card",
    ".quick-card",
    ".mobile-lib-card",
    ".song-row",
    ".iptv-cat-btn",
    ".episode-row",
    ".modal-playlist-item",
    "button:not([disabled])",
    "a[href]",
    "input:not([type='hidden'])",
    "select",
    "textarea",
  ].join(",");

  const seen = new Set();
  const list = [];
  for (const el of root.querySelectorAll(selector)) {
    if (seen.has(el)) continue;
    // Ignorar botones internos dentro de un song-row o media-card solo si queremos enfocar también botones?
    // Permitimos enfocar tanto la tarjeta como botones de acción visibles.
    if (root === document.body) {
      const view = el.closest(".view");
      if (view && !view.classList.contains("active")) continue;
      if (el.closest(".modal-backdrop.hidden")) continue;
      if (el.closest(".audio-bar.hidden")) continue;
      if (el.closest(".video-player-overlay.hidden")) continue;
    }
    if (!isVisible(el)) continue;
    if (!el.hasAttribute("tabindex") && !["BUTTON", "A", "INPUT", "SELECT", "TEXTAREA"].includes(el.tagName)) {
      el.setAttribute("tabindex", "0");
    }
    seen.add(el);
    list.push(el);
  }
  return list;
}

function moveFocusInDirection(direction) {
  const candidates = getFocusableElements();
  if (!candidates.length) return;

  const current = document.activeElement;
  if (!current || !candidates.includes(current)) {
    candidates[0].focus();
    scrollFocusedIntoSafeZone(candidates[0]);
    return;
  }

  const curRect = current.getBoundingClientRect();
  const cx = curRect.left + curRect.width / 2;
  const cy = curRect.top + curRect.height / 2;

  let best = null;
  let bestScore = Infinity;

  for (const el of candidates) {
    if (el === current) continue;
    // Evitar saltar de un contenedor padre a su propio hijo inmediato con flecha lateral salvo si es el único
    const r = el.getBoundingClientRect();
    const ex = r.left + r.width / 2;
    const ey = r.top + r.height / 2;
    const dx = ex - cx;
    const dy = ey - cy;

    let valid = false;
    let primary = 0;
    let secondary = 0;

    if (direction === "right" && dx > 8) {
      valid = true;
      primary = dx;
      secondary = Math.abs(dy);
    } else if (direction === "left" && dx < -8) {
      valid = true;
      primary = -dx;
      secondary = Math.abs(dy);
    } else if (direction === "down" && dy > 8) {
      valid = true;
      primary = dy;
      secondary = Math.abs(dx);
    } else if (direction === "up" && dy < -8) {
      valid = true;
      primary = -dy;
      secondary = Math.abs(dx);
    }

    if (!valid) continue;

    // Penalizar desalineación perpendicular para mantener filas/columnas naturales
    const score = primary + secondary * 2.2;
    if (score < bestScore) {
      bestScore = score;
      best = el;
    }
  }

  if (best) {
    best.focus();
    scrollFocusedIntoSafeZone(best);
  }
}

function handleBackKey() {
  // 0a) Cerrar Modo Coche si está abierto
  const carOverlay = document.getElementById("carModeOverlay");
  if (carOverlay && !carOverlay.classList.contains("hidden")) {
    const carClose = document.getElementById("carModeCloseBtn");
    if (carClose) carClose.click();
    else carOverlay.classList.add("hidden");
    return true;
  }

  // 0b) Cerrar menú móvil si está abierto
  const moreMenu = document.getElementById("mobileMoreMenu");
  if (moreMenu && !moreMenu.classList.contains("hidden")) {
    moreMenu.classList.add("hidden");
    return true;
  }

  // 1) Cerrar modal abierto
  const openModal = Array.from(document.querySelectorAll(".modal-backdrop")).find(
    (m) => !m.classList.contains("hidden")
  );
  if (openModal) {
    const closeBtn = openModal.querySelector(".modal-header .icon-btn");
    if (closeBtn) closeBtn.click();
    else openModal.classList.add("hidden");
    return true;
  }

  // 2) Minimizar o cerrar reproductor de vídeo si está expandido
  const videoOverlay = document.getElementById("videoOverlay");
  if (videoOverlay && !videoOverlay.classList.contains("hidden") && !videoOverlay.classList.contains("minimized")) {
    const closeBtn = document.getElementById("videoCloseBtn");
    if (closeBtn) closeBtn.click();
    return true;
  }

  // 3) Volver atrás en detalle de lista o detalle de serie IPTV
  const plBack = document.getElementById("plBackBtn");
  const plDetail = document.getElementById("playlistDetail");
  if (plBack && plDetail && !plDetail.classList.contains("hidden")) {
    plBack.click();
    return true;
  }

  const seriesBack = document.getElementById("backToSeriesBtn");
  const seriesDetail = document.getElementById("iptvSeriesDetail");
  if (seriesBack && seriesDetail && !seriesDetail.classList.contains("hidden")) {
    seriesBack.click();
    return true;
  }

  return false;
}

export function triggerRemoteBack() {
  return handleBackKey();
}

export function triggerRemoteDirection(dir) {
  if (!["up", "down", "left", "right"].includes(dir)) return false;
  moveFocusInDirection(dir);
  return true;
}

export function triggerRemoteOk() {
  let active = document.activeElement;
  if (!active || active === document.body || active === document.documentElement) {
    const fallback = document.querySelector(".nav-item.active") || document.querySelector(".media-card, .btn, .nav-item");
    if (fallback && typeof fallback.focus === "function") {
      fallback.focus();
      active = fallback;
    }
  }
  if (active && active !== document.body && typeof active.click === "function") {
    active.click();
    return true;
  }
  return false;
}

export function initTvRemote({ toast, onPlayFavoriteIndex, onSeekRelative, onStopPlayback, onSwitchView, isActivelyPlaying, onMusicScreensaverToggle } = {}) {
  let enabled = isTvModeEnabled();
  applyTvModeClasses(enabled);

  // Salvapantallas automático en Modo TV tras 30s sin interactuar mientras reproduce
  const IDLE_FULLSCREEN_MS = 30000;
  let idleTimer = null;
  let screensaverKind = null; // null | "video" | "audio"
  let wasVideoMinimized = false;
  let wasVideoControls = true;
  let wasAudioExpanded = false;
  let enteredNativeFullscreen = false;
  let lastPointerX = null;
  let lastPointerY = null;
  let suppressClickUntil = 0;

  const isOverlayBlocking = () => Boolean(
    document.querySelector(
      ".modal-backdrop:not(.hidden), .access-gate-overlay:not(.hidden), #carModeOverlay:not(.hidden), #remoteControllerOverlay:not(.hidden)"
    )
  );

  const canEnterIdleFullscreen = () => {
    if (!enabled || screensaverKind !== null) return false;
    if (typeof isActivelyPlaying === "function" && !isActivelyPlaying()) return false;
    if (isOverlayBlocking()) return false;
    return true;
  };

  const clearIdleTimer = () => {
    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
  };

  const scheduleIdleTimer = () => {
    clearIdleTimer();
    if (!enabled || screensaverKind !== null) return;
    if (typeof isActivelyPlaying === "function" && !isActivelyPlaying()) return;
    idleTimer = setTimeout(() => {
      idleTimer = null;
      enterIdleFullscreen();
    }, IDLE_FULLSCREEN_MS);
  };

  const getFullscreenElement = () =>
    document.fullscreenElement || document.webkitFullscreenElement || null;

  const requestDocumentFullscreen = () => {
    const el = document.documentElement;
    const fn = el?.requestFullscreen || el?.webkitRequestFullscreen || el?.mozRequestFullScreen || el?.msRequestFullscreen;
    if (typeof fn !== "function") return Promise.reject(new Error("unsupported"));
    try {
      return Promise.resolve(fn.call(el));
    } catch (err) {
      return Promise.reject(err);
    }
  };

  const exitDocumentFullscreen = () => {
    const fn = document.exitFullscreen || document.webkitExitFullscreen || document.mozCancelFullScreen || document.msExitFullscreen;
    if (typeof fn !== "function") return Promise.resolve();
    try {
      return Promise.resolve(fn.call(document));
    } catch (_) {
      return Promise.resolve();
    }
  };

  const hideFsFallbackBtn = () => {
    document.getElementById("tvScreensaverFsBtn")?.remove();
  };

  const showFsFallbackBtn = () => {
    if (screensaverKind === null || getFullscreenElement() || typeof document.createElement !== "function") return;
    if (document.getElementById("tvScreensaverFsBtn")) return;
    const btn = document.createElement("button");
    btn.id = "tvScreensaverFsBtn";
    btn.type = "button";
    btn.className = "tv-screensaver-fs-btn";
    btn.textContent = "⛶ Pantalla completa";
    btn.addEventListener("pointerdown", (e) => {
      e.stopPropagation();
    });
    btn.addEventListener("touchstart", (e) => {
      e.stopPropagation();
    }, { passive: true });
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      requestDocumentFullscreen()
        .then(() => {
          if (screensaverKind !== null) {
            enteredNativeFullscreen = true;
            hideFsFallbackBtn();
          }
        })
        .catch(() => {});
    });
    document.body?.appendChild(btn);
  };

  const enterNativeFullscreenForScreensaver = () => {
    if (getFullscreenElement()) {
      hideFsFallbackBtn();
      return;
    }
    requestDocumentFullscreen()
      .then(() => {
        if (screensaverKind !== null) {
          enteredNativeFullscreen = true;
          hideFsFallbackBtn();
        } else {
          exitDocumentFullscreen();
        }
      })
      .catch(() => {
        if (screensaverKind !== null && !getFullscreenElement()) {
          showFsFallbackBtn();
        }
      });
  };

  const enterIdleFullscreen = () => {
    if (!canEnterIdleFullscreen()) return;
    const videoOv = document.getElementById("videoOverlay");
    if (videoOv && !videoOv.classList.contains("hidden")) {
      screensaverKind = "video";
      wasVideoMinimized = videoOv.classList.contains("minimized");
      const html5Vid = document.getElementById("html5Video");
      if (html5Vid) {
        wasVideoControls = html5Vid.controls !== false;
        html5Vid.controls = false;
      }
      videoOv.classList.remove("minimized");
      videoOv.classList.add("tv-screensaver-video");
      document.documentElement.classList.add("tv-screensaver-active");
      enterNativeFullscreenForScreensaver();
      return;
    }

    const audioBar = document.getElementById("audioBar");
    if (audioBar && !audioBar.classList.contains("hidden")) {
      screensaverKind = "audio";
      wasAudioExpanded = audioBar.classList.contains("expanded");
      document.getElementById("audioQueueDrawer")?.classList.add("hidden");
      document.getElementById("audioSleepMenu")?.classList.add("hidden");
      audioBar.classList.add("expanded", "tv-screensaver-audio");
      document.body.classList.add("player-sheet-open");
      document.documentElement.classList.add("tv-screensaver-active");
      onMusicScreensaverToggle?.(true);
      enterNativeFullscreenForScreensaver();
    }
  };

  const exitIdleFullscreen = ({ reschedule = true } = {}) => {
    if (!screensaverKind) return false;
    const prevKind = screensaverKind;
    screensaverKind = null;
    hideFsFallbackBtn();
    document.documentElement.classList.remove("tv-screensaver-active");

    if (prevKind === "video") {
      const videoOv = document.getElementById("videoOverlay");
      if (videoOv) {
        videoOv.classList.remove("tv-screensaver-video");
        if (wasVideoMinimized) videoOv.classList.add("minimized");
      }
      const html5Vid = document.getElementById("html5Video");
      if (html5Vid && wasVideoControls) {
        html5Vid.controls = true;
      }
      wasVideoMinimized = false;
    } else if (prevKind === "audio") {
      onMusicScreensaverToggle?.(false);
      const audioBar = document.getElementById("audioBar");
      if (audioBar) {
        audioBar.classList.remove("tv-screensaver-audio");
        if (!wasAudioExpanded) {
          audioBar.classList.remove("expanded");
          document.body.classList.remove("player-sheet-open");
        }
      }
      wasAudioExpanded = false;
    }

    if (enteredNativeFullscreen && getFullscreenElement()) {
      exitDocumentFullscreen();
    }
    enteredNativeFullscreen = false;

    if (reschedule) scheduleIdleTimer();
    else clearIdleTimer();
    return true;
  };

  const notifyPlaybackChange = () => {
    if (!enabled) {
      if (screensaverKind) exitIdleFullscreen({ reschedule: false });
      else clearIdleTimer();
      return;
    }
    if (screensaverKind !== null) {
      const stillOpen =
        screensaverKind === "video"
          ? Boolean(document.getElementById("videoOverlay") && !document.getElementById("videoOverlay").classList.contains("hidden"))
          : Boolean(document.getElementById("audioBar") && !document.getElementById("audioBar").classList.contains("hidden"));
      if (!stillOpen) {
        exitIdleFullscreen({ reschedule: false });
      }
      return;
    }
    const activeNow = typeof isActivelyPlaying === "function" ? isActivelyPlaying() : true;
    if (!activeNow) {
      clearIdleTimer();
      return;
    }
    if (!idleTimer) {
      scheduleIdleTimer();
    }
  };

  const notifyActivity = () => {
    if (screensaverKind) {
      exitIdleFullscreen({ reschedule: true });
      return true;
    }
    scheduleIdleTimer();
    return false;
  };

  const isHardwareMediaKey = (e) => (
    e.key === "MediaPlayPause" ||
    e.key === "MediaPlay" ||
    e.key === "MediaPause" ||
    e.key === "MediaStop" ||
    e.key === "MediaRewind" ||
    e.key === "MediaFastForward" ||
    e.key === "MediaTrackNext" ||
    e.key === "MediaTrackPrevious" ||
    e.key === "ChannelUp" ||
    e.key === "ChannelDown" ||
    [415, 19, 413, 412, 417, 427, 428].includes(e.keyCode)
  );

  document.addEventListener("pointerdown", (e) => {
    if (e?.target?.closest?.("#tvScreensaverFsBtn")) return;
    if (screensaverKind) {
      suppressClickUntil = Date.now() + 380;
      exitIdleFullscreen({ reschedule: true });
    } else {
      scheduleIdleTimer();
    }
  }, true);

  document.addEventListener("click", (e) => {
    if (e?.target?.closest?.("#tvScreensaverFsBtn")) return;
    if (Date.now() < suppressClickUntil) {
      suppressClickUntil = 0;
      e.preventDefault();
      e.stopPropagation();
    }
  }, true);

  document.addEventListener("wheel", () => notifyActivity(), { passive: true, capture: true });
  document.addEventListener("touchstart", (e) => {
    if (e?.target?.closest?.("#tvScreensaverFsBtn")) return;
    notifyActivity();
  }, { passive: true, capture: true });

  const onPointerMove = (e) => {
    if (e?.target?.closest?.("#tvScreensaverFsBtn")) return;
    if (lastPointerX !== null && lastPointerY !== null) {
      if (Math.hypot((e.clientX || 0) - lastPointerX, (e.clientY || 0) - lastPointerY) < 10) {
        return;
      }
    }
    lastPointerX = e.clientX || 0;
    lastPointerY = e.clientY || 0;
    notifyActivity();
  };
  document.addEventListener("pointermove", onPointerMove, { passive: true, capture: true });

  const onFullscreenChange = () => {
    if (screensaverKind !== null && !getFullscreenElement() && enteredNativeFullscreen) {
      enteredNativeFullscreen = false;
      exitIdleFullscreen({ reschedule: true });
    }
  };
  document.addEventListener("fullscreenchange", onFullscreenChange);
  document.addEventListener("webkitfullscreenchange", onFullscreenChange);

  let tvZoom = "normal";
  try {
    const z = localStorage.getItem(TV_ZOOM_KEY);
    if (z === "lg" || z === "xl") tvZoom = z;
  } catch (_) {}
  applyTvZoomClass(tvZoom);

  const cycleTvZoom = () => {
    tvZoom = tvZoom === "normal" ? "lg" : tvZoom === "lg" ? "xl" : "normal";
    try { localStorage.setItem(TV_ZOOM_KEY, tvZoom); } catch (_) {}
    applyTvZoomClass(tvZoom);
    if (typeof window.__playwebSyncStickyOffsets === "function") {
      requestAnimationFrame(() => window.__playwebSyncStickyOffsets());
    }
    if (toast) {
      const msg =
        tvZoom === "xl" ? "🔍 Zoom TV: Sofá (128%)" : tvZoom === "lg" ? "🔍 Zoom TV: Grande (114%)" : "🔍 Zoom TV: Normal (100%)";
      toast(msg);
    }
  };
  const zoomBtn = document.getElementById("tvZoomToggleBtn");
  if (zoomBtn) zoomBtn.addEventListener("click", cycleTvZoom);

  const toggle = () => {
    enabled = !enabled;
    try {
      localStorage.setItem(TV_MODE_KEY, enabled ? "1" : "0");
    } catch (_) {}
    applyTvModeClasses(enabled);
    if (enabled) {
      const activeNav = document.querySelector(".nav-item.active") || document.querySelector(".nav-item");
      if (activeNav) activeNav.focus();
      scheduleIdleTimer();
    } else {
      exitIdleFullscreen({ reschedule: false });
      clearIdleTimer();
    }
    if (toast) {
      toast(enabled ? "📺 Modo Smart TV activado (usa las flechas y OK del mando)" : "Modo Smart TV desactivado");
    }
  };

  const mobileBtn = document.getElementById("mobileTvModeBtn");
  const topBtn = document.getElementById("tvModeToggleTop");
  if (mobileBtn) mobileBtn.addEventListener("click", toggle);
  if (topBtn) topBtn.addEventListener("click", toggle);

  document.addEventListener("keydown", (e) => {
    if (screensaverKind !== null) {
      const isTrackSkipKey =
        e.key === "MediaTrackNext" ||
        e.key === "ChannelUp" ||
        e.key === "MediaTrackPrevious" ||
        e.key === "ChannelDown" ||
        e.keyCode === 427 ||
        e.keyCode === 428;
      if (isTrackSkipKey) {
        return;
      }
      if (isHardwareMediaKey(e)) {
        exitIdleFullscreen({ reschedule: true });
      } else {
        e.preventDefault();
        e.stopPropagation();
        exitIdleFullscreen({ reschedule: true });
      }
      return;
    }
    scheduleIdleTimer();
  }, true);

  document.addEventListener("keydown", (e) => {
    // Teclas multimedia hardware (mando TV Samsung Tizen / LG webOS / teclado)
    if (e.key === "MediaPlayPause" || e.key === "MediaPlay" || e.key === "MediaPause" || e.keyCode === 415 || e.keyCode === 19) {
      const btn = document.getElementById("audioPlayPauseBtn");
      if (btn) btn.click();
      return;
    }
    if (e.key === "MediaStop" || e.keyCode === 413) {
      if (onStopPlayback) onStopPlayback();
      return;
    }
    if (e.key === "MediaRewind" || e.keyCode === 412) {
      if (onSeekRelative) onSeekRelative(-15);
      return;
    }
    if (e.key === "MediaFastForward" || e.keyCode === 417) {
      if (onSeekRelative) onSeekRelative(15);
      return;
    }
    if (e.key === "MediaTrackNext" || e.key === "ChannelUp" || e.keyCode === 427) {
      const btn = document.getElementById("audioNextBtn");
      if (btn && !btn.classList.contains("hidden")) btn.click();
      return;
    }
    if (e.key === "MediaTrackPrevious" || e.key === "ChannelDown" || e.keyCode === 428) {
      const btn = document.getElementById("audioPrevBtn");
      if (btn && !btn.classList.contains("hidden")) btn.click();
      return;
    }

    if (!enabled) return;

    const active = document.activeElement;
    const tag = active ? active.tagName.toUpperCase() : "";
    const inTextField = tag === "INPUT" || tag === "TEXTAREA";

    if (!inTextField && tag !== "SELECT" && !e.ctrlKey && !e.metaKey && !e.altKey && (e.key === "f" || e.key === "F")) {
      e.preventDefault();
      if (getFullscreenElement()) exitDocumentFullscreen();
      else requestDocumentFullscreen().catch(() => {});
      return;
    }

    // Atajos numéricos 0-9 en modo TV (0 = Inicio, 1-9 = Favoritos rápidos)
    if (!inTextField && !e.ctrlKey && !e.metaKey && !e.altKey && /^[0-9]$/.test(e.key)) {
      const num = parseInt(e.key, 10);
      if (num === 0 && onSwitchView) {
        e.preventDefault();
        onSwitchView("home");
      } else if (num >= 1 && onPlayFavoriteIndex) {
        e.preventDefault();
        onPlayFavoriteIndex(num - 1);
      }
      return;
    }

    if (e.key === "ArrowUp" || e.key === "ArrowDown" || e.key === "ArrowLeft" || e.key === "ArrowRight") {
      // Permitir mover cursor dentro de un input con izquierda/derecha
      if (inTextField && (e.key === "ArrowLeft" || e.key === "ArrowRight")) return;
      if (tag === "SELECT" && (e.key === "ArrowUp" || e.key === "ArrowDown")) return;
      e.preventDefault();
      moveFocusInDirection(e.key.replace("Arrow", "").toLowerCase());
      return;
    }

    if (e.key === "Enter" || e.keyCode === 13) {
      if (active && !inTextField && tag !== "SELECT" && tag !== "BUTTON" && tag !== "A") {
        e.preventDefault();
        active.click();
      }
      return;
    }

    if (
      e.key === "Escape" ||
      e.key === "XF86Back" ||
      e.key === "GoBack" ||
      e.key === "BrowserBack" ||
      e.keyCode === 10009 ||
      e.keyCode === 461 ||
      (e.key === "Backspace" && !inTextField)
    ) {
      if (handleBackKey()) {
        e.preventDefault();
      }
    }
  });

  return {
    isEnabled: () => enabled,
    toggle,
    notifyActivity,
    notifyPlaybackChange,
    exitIdleFullscreen,
  };
}
