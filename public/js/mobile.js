// Experiencia Móvil / Tablet (iPhone & iPad PWA) + Modal QR de conexión

// ---------------------------------------------------------------------------
// Generador de Código QR (Byte mode, ECC-L, Versiones 1-9, 100% offline)
// ---------------------------------------------------------------------------
const QR_EC_L = [
  null,
  { total: 26, ec: 7, blocks: 1 },   // v1 (21x21) cap 17 bytes
  { total: 44, ec: 10, blocks: 1 },  // v2 (25x25) cap 32 bytes
  { total: 70, ec: 15, blocks: 1 },  // v3 (29x29) cap 53 bytes
  { total: 100, ec: 20, blocks: 1 }, // v4 (33x33) cap 78 bytes
  { total: 134, ec: 26, blocks: 1 }, // v5 (37x37) cap 106 bytes
  { total: 172, ec: 18, blocks: 2 }, // v6 (41x41) cap 134 bytes
  { total: 196, ec: 20, blocks: 2 }, // v7 (45x45) cap 154 bytes
  { total: 242, ec: 24, blocks: 2 }, // v8 (49x49) cap 192 bytes
  { total: 292, ec: 30, blocks: 2 }, // v9 (53x53) cap 230 bytes
];

const QR_ALIGN = [
  null,
  [],
  [6, 18],
  [6, 22],
  [6, 26],
  [6, 30],
  [6, 34],
  [6, 22, 38],
  [6, 24, 42],
  [6, 26, 46],
];

const QR_VER_INFO = {
  7: 0x07c94,
  8: 0x085bc,
  9: 0x09a99,
};

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
})();

function gfMul(a, b) {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(degree) {
  let poly = [1];
  for (let i = 0; i < degree; i++) {
    const next = new Array(poly.length + 1).fill(0);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function rsRemainder(data, ecLen) {
  const gen = rsGeneratorPoly(ecLen);
  const res = new Uint8Array(data.length + ecLen);
  res.set(data);
  for (let i = 0; i < data.length; i++) {
    const coef = res[i];
    if (coef !== 0) {
      for (let j = 0; j < gen.length; j++) {
        res[i + j] ^= gfMul(gen[j], coef);
      }
    }
  }
  return Array.from(res.slice(data.length));
}

function makeQrMatrix(text) {
  const bytes = Array.from(new TextEncoder().encode(text));
  let ver = 1;
  while (ver <= 9) {
    const spec = QR_EC_L[ver];
    const dataBytes = spec.total - spec.ec * spec.blocks;
    if (bytes.length + 2 <= dataBytes) break;
    ver++;
  }
  if (ver > 9) throw new Error("Texto demasiado largo para QR");

  const spec = QR_EC_L[ver];
  const dataCap = spec.total - spec.ec * spec.blocks;

  // Bitstream: mode 0100 (byte), length (8 bits), data, terminator, padding
  const bits = [];
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1);
  };
  pushBits(0b0100, 4);
  pushBits(bytes.length, 8);
  for (const b of bytes) pushBits(b, 8);
  for (let i = 0; i < 4 && bits.length < dataCap * 8; i++) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);

  const codewords = [];
  for (let i = 0; i < bits.length; i += 8) {
    let v = 0;
    for (let j = 0; j < 8; j++) v = (v << 1) | bits[i + j];
    codewords.push(v);
  }
  const padBytes = [0xec, 0x11];
  let pi = 0;
  while (codewords.length < dataCap) {
    codewords.push(padBytes[pi % 2]);
    pi++;
  }

  // Split into blocks & compute RS ECC
  const blockDataLen = Math.floor(dataCap / spec.blocks);
  const dataBlocks = [];
  const ecBlocks = [];
  for (let b = 0; b < spec.blocks; b++) {
    const slice = codewords.slice(b * blockDataLen, (b + 1) * blockDataLen);
    dataBlocks.push(slice);
    ecBlocks.push(rsRemainder(slice, spec.ec));
  }

  const finalBytes = [];
  for (let i = 0; i < blockDataLen; i++) {
    for (let b = 0; b < spec.blocks; b++) finalBytes.push(dataBlocks[b][i]);
  }
  for (let i = 0; i < spec.ec; i++) {
    for (let b = 0; b < spec.blocks; b++) finalBytes.push(ecBlocks[b][i]);
  }

  const size = ver * 4 + 17;
  const mat = Array.from({ length: size }, () => new Int8Array(size)); // 0 empty, 1 black, -1 white
  const reserved = Array.from({ length: size }, () => new Uint8Array(size));

  const setMod = (r, c, dark, isRes = true) => {
    if (r < 0 || c < 0 || r >= size || c >= size) return;
    mat[r][c] = dark ? 1 : -1;
    if (isRes) reserved[r][c] = 1;
  };

  // Finder patterns + separators
  const drawFinder = (r0, c0) => {
    for (let r = -1; r <= 7; r++) {
      for (let c = -1; c <= 7; c++) {
        const rr = r0 + r, cc = c0 + c;
        if (rr < 0 || cc < 0 || rr >= size || cc >= size) continue;
        const inOuter = r >= 0 && r <= 6 && c >= 0 && c <= 6;
        const isBorder = r === 0 || r === 6 || c === 0 || c === 6;
        const isInner = r >= 2 && r <= 4 && c >= 2 && c <= 4;
        setMod(rr, cc, inOuter && (isBorder || isInner), true);
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  // Alignment patterns
  const aligns = QR_ALIGN[ver];
  for (const r of aligns) {
    for (const c of aligns) {
      if (reserved[r][c]) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
          setMod(r + dr, c + dc, dark, true);
        }
      }
    }
  }

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    if (!reserved[6][i]) setMod(6, i, i % 2 === 0, true);
    if (!reserved[i][6]) setMod(i, 6, i % 2 === 0, true);
  }

  // Dark module & reserve format info areas
  setMod(size - 8, 8, true, true);
  for (let i = 0; i < 9; i++) {
    if (i !== 6) {
      reserved[8][i] = 1;
      reserved[i][8] = 1;
    }
  }
  for (let i = 0; i < 8; i++) {
    reserved[8][size - 1 - i] = 1;
    reserved[size - 1 - i][8] = 1;
  }

  // Version information (for v7+)
  if (ver >= 7 && QR_VER_INFO[ver]) {
    const vbits = QR_VER_INFO[ver];
    for (let i = 0; i < 18; i++) {
      const dark = ((vbits >> i) & 1) === 1;
      const r = Math.floor(i / 3);
      const c = size - 11 + (i % 3);
      setMod(r, c, dark, true);
      setMod(c, r, dark, true);
    }
  }

  // Place data bits (using mask 0: (r + c) % 2 === 0)
  const dataBits = [];
  for (const b of finalBytes) {
    for (let i = 7; i >= 0; i--) dataBits.push((b >> i) & 1);
  }
  let bitIdx = 0;
  let up = true;
  for (let col = size - 1; col > 0; col -= 2) {
    if (col === 6) col--;
    for (let i = 0; i < size; i++) {
      const r = up ? size - 1 - i : i;
      for (let dc = 0; dc < 2; dc++) {
        const c = col - dc;
        if (reserved[r][c]) continue;
        const bit = bitIdx < dataBits.length ? dataBits[bitIdx++] : 0;
        const masked = bit ^ ((r + c) % 2 === 0 ? 1 : 0);
        mat[r][c] = masked ? 1 : -1;
      }
    }
    up = !up;
  }

  // Format information for ECC-L (01) + Mask 0 (000) -> 15-bit BCH + XOR 0x5412 = 0x77c4
  const fmt = 0x77c4;
  const fmtBits = [];
  for (let i = 14; i >= 0; i--) fmtBits.push((fmt >> i) & 1);

  const coords1 = [
    [8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8],
    [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8],
  ];
  const coords2 = [
    [size - 1, 8], [size - 2, 8], [size - 3, 8], [size - 4, 8], [size - 5, 8], [size - 6, 8], [size - 7, 8],
    [8, size - 8], [8, size - 7], [8, size - 6], [8, size - 5], [8, size - 4], [8, size - 3], [8, size - 2], [8, size - 1],
  ];
  for (let i = 0; i < 15; i++) {
    const dark = fmtBits[i] === 1;
    mat[coords1[i][0]][coords1[i][1]] = dark ? 1 : -1;
    mat[coords2[i][0]][coords2[i][1]] = dark ? 1 : -1;
  }

  return mat;
}

export function renderQrSvg(text, pixelSize = 210) {
  const mat = makeQrMatrix(text);
  const n = mat.length;
  const quiet = 3;
  const total = n + quiet * 2;
  let paths = "";
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (mat[r][c] === 1) {
        paths += `M${c + quiet},${r + quiet}h1v1h-1z`;
      }
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" width="${pixelSize}" height="${pixelSize}" shape-rendering="crispEdges" role="img" aria-label="Código QR de conexión">
    <rect width="${total}" height="${total}" rx="2" fill="#ffffff"/>
    <path d="${paths}" fill="#090b10"/>
  </svg>`;
}

// ---------------------------------------------------------------------------
// MediaSession API (Pantalla bloqueada, Dynamic Island y AirPods en iOS)
// ---------------------------------------------------------------------------
export function updateMediaSession(item, { isPlaying = true, onPlay, onPause, onPrev, onNext } = {}) {
  if (!("mediaSession" in navigator) || !item) return;
  try {
    const artwork = [];
    const img = item.thumbnail || item.logo || "/icons/icon-512.png";
    if (img) {
      artwork.push({ src: img, sizes: "512x512", type: "image/png" });
    }
    navigator.mediaSession.metadata = new MediaMetadata({
      title: item.name || "PlayWeb",
      artist: item.subtitle || "PlayWeb",
      album: "PlayWeb",
      artwork,
    });
    navigator.mediaSession.playbackState = isPlaying ? "playing" : "paused";

    if (onPlay) navigator.mediaSession.setActionHandler("play", onPlay);
    if (onPause) navigator.mediaSession.setActionHandler("pause", onPause);
    navigator.mediaSession.setActionHandler("previoustrack", onPrev || null);
    navigator.mediaSession.setActionHandler("nexttrack", onNext || null);
  } catch (_) {}
}

export function clearMediaSession() {
  if (!("mediaSession" in navigator)) return;
  try {
    navigator.mediaSession.playbackState = "none";
    navigator.mediaSession.metadata = null;
  } catch (_) {}
}

// ---------------------------------------------------------------------------
// Inicialización de la experiencia Móvil / Tablet + Modal QR
// ---------------------------------------------------------------------------
export function initMobileExperience({ switchView, toast }) {
  // 1. Registrar Service Worker para instalación PWA
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  }

  // 2. Detectar si se accede desde un dispositivo remoto (iPhone/iPad por Wi-Fi)
  const host = window.location.hostname;
  const isLocalhost = host === "localhost" || host === "127.0.0.1" || host === "::1";
  const isStandalone = window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true;
  const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const isAndroid = /Android/i.test(navigator.userAgent);

  if (isStandalone) {
    document.body.classList.add("is-standalone");
  }
  if (!isLocalhost) {
    document.body.classList.add("is-remote-client");
  }

  // 3. Banner de instalación en pantalla de inicio para iOS Safari y Android Chrome
  const installBanner = document.getElementById("iosInstallBanner");
  const installText = document.getElementById("mobileInstallText");
  const androidInstallBtn = document.getElementById("androidInstallPromptBtn");
  const dismissInstallBtn = document.getElementById("dismissIosInstallBtn");
  const dismissedKey = "playweb_mobile_banner_dismissed_v1";
  let deferredInstallPrompt = null;

  if (installBanner && !isStandalone && !localStorage.getItem(dismissedKey)) {
    if (isIOS) {
      if (installText) {
        installText.innerHTML =
          `<strong>Instala PlayWeb en tu iPhone / iPad</strong>Pulsa <b>Compartir (□↑)</b> en Safari y elige <b>«Añadir a pantalla de inicio»</b>.`;
      }
      installBanner.classList.remove("hidden");
    } else if (isAndroid) {
      if (installText) {
        installText.innerHTML =
          `<strong>Instala PlayWeb en tu Android</strong>Pulsa el menú <b>(⋮)</b> de Chrome y elige <b>«Añadir a pantalla de inicio»</b>.`;
      }
      installBanner.classList.remove("hidden");
    }
  }

  // Soporte nativo de instalación 1 toque en Android / Chrome (cuando está disponible)
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    if (installBanner && !isStandalone) {
      if (installText) {
        installText.innerHTML =
          `<strong>Instala PlayWeb como App</strong>Accede a pantalla completa desde tu pantalla de inicio.`;
      }
      if (androidInstallBtn) androidInstallBtn.classList.remove("hidden");
      installBanner.classList.remove("hidden");
    }
  });

  if (androidInstallBtn) {
    androidInstallBtn.addEventListener("click", async () => {
      if (!deferredInstallPrompt) return;
      deferredInstallPrompt.prompt();
      await deferredInstallPrompt.userChoice;
      deferredInstallPrompt = null;
      if (installBanner) installBanner.classList.add("hidden");
    });
  }

  if (dismissInstallBtn && installBanner) {
    dismissInstallBtn.addEventListener("click", () => {
      installBanner.classList.add("hidden");
      try { localStorage.setItem(dismissedKey, "1"); } catch (_) {}
    });
  }

  // 4. Barra de navegación inferior móvil (Tab Bar)
  const tabBtns = document.querySelectorAll(".mobile-tab-btn");
  tabBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      const view = btn.dataset.view;
      if (view) switchView(view);
      window.scrollTo({ top: 0, behavior: "smooth" });
    });
  });

  // Botones rápidos de cabecera móvil (Buscar, Listas, Favoritos)
  const mobileSearchTrigger = document.getElementById("mobileSearchTrigger");
  if (mobileSearchTrigger) {
    mobileSearchTrigger.addEventListener("click", () => {
      switchView("search");
      setTimeout(() => {
        const inp = document.getElementById("mediaSearchInput");
        if (inp) inp.focus();
      }, 120);
    });
  }

  document.querySelectorAll("[data-mobile-goto]").forEach((btn) => {
    btn.addEventListener("click", () => {
      switchView(btn.dataset.mobileGoto);
      window.scrollTo({ top: 0, behavior: "smooth" });
    });
  });

  // Menú compacto "Más opciones" en cabecera móvil
  const moreBtn = document.getElementById("mobileMoreBtn");
  const moreMenu = document.getElementById("mobileMoreMenu");
  if (moreBtn && moreMenu) {
    const closeMore = () => {
      moreMenu.classList.add("hidden");
      moreBtn.setAttribute("aria-expanded", "false");
    };
    moreBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      const willOpen = moreMenu.classList.contains("hidden");
      moreMenu.classList.toggle("hidden", !willOpen);
      moreBtn.setAttribute("aria-expanded", String(willOpen));
    });
    moreMenu.addEventListener("click", (e) => {
      if (e.target.closest(".mobile-more-item")) {
        closeMore();
      }
    });
    document.addEventListener("click", (e) => {
      if (!moreMenu.classList.contains("hidden") && !e.target.closest(".mobile-more-wrap")) {
        closeMore();
      }
    });
  }

  // 5. Reproductor de Audio expandible (Mini-player <-> Pantalla Completa en móvil/tablet)
  const audioBar = document.getElementById("audioBar");
  const audioInfo = audioBar?.querySelector(".audio-info");
  const audioSheetHeader = audioBar?.querySelector(".audio-sheet-header");
  const audioCollapseBtn = document.getElementById("audioCollapseBtn");

  function isTouchLayout() {
    return window.matchMedia("(max-width: 1024px)").matches;
  }

  function collapseAudioSheet() {
    if (!audioBar) return;
    audioBar.classList.remove("expanded");
    document.body.classList.remove("player-sheet-open");
  }

  if (audioBar && audioInfo) {
    audioInfo.title = "Pulsa para expandir o contraer Ahora Sonando";
    audioInfo.addEventListener("click", (e) => {
      e.stopPropagation();
      if (!audioBar.classList.contains("expanded")) {
        audioBar.classList.add("expanded");
        document.body.classList.add("player-sheet-open");
      } else if (!isTouchLayout()) {
        collapseAudioSheet();
      }
    });
  }

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && audioBar?.classList.contains("expanded")) {
      collapseAudioSheet();
    }
  });

  if (audioCollapseBtn) {
    audioCollapseBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      collapseAudioSheet();
    });
  }

  if (audioSheetHeader) {
    audioSheetHeader.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      collapseAudioSheet();
    });
  }

  // Gesto deslizar hacia abajo para cerrar el sheet expandido
  if (audioBar) {
    let touchStartY = 0;
    let touchActive = false;
    audioBar.addEventListener("touchstart", (e) => {
      if (!audioBar.classList.contains("expanded") || e.touches.length !== 1) return;
      // No interceptar gestos sobre sliders (progreso / volumen)
      if (e.target && e.target.tagName === "INPUT") return;
      touchStartY = e.touches[0].clientY;
      touchActive = true;
    }, { passive: true });
    audioBar.addEventListener("touchend", (e) => {
      if (!touchActive || !audioBar.classList.contains("expanded")) return;
      touchActive = false;
      const dy = e.changedTouches[0].clientY - touchStartY;
      if (dy > 70) {
        collapseAudioSheet();
      }
    }, { passive: true });
  }

  // 6. Modal "Conectar iPhone / Tablet" con QR (desde escritorio)
  const connectModal = document.getElementById("connectMobileModal");
  const openConnectBtns = [
    document.getElementById("connectMobileBtnTop"),
  ].filter(Boolean);
  const closeConnectBtn = document.getElementById("closeConnectModalBtn");
  const qrContainer = document.getElementById("mobileQrContainer");
  const urlDisplay = document.getElementById("mobileConnectUrl");
  const copyUrlBtn = document.getElementById("copyMobileUrlBtn");

  let cachedUrl = "";

  async function openConnectModal() {
    if (!connectModal) return;
    connectModal.classList.remove("hidden");
    cachedUrl = window.location.origin + window.location.pathname;
    if (urlDisplay) urlDisplay.textContent = cachedUrl;
    if (qrContainer) qrContainer.innerHTML = renderQrSvg(cachedUrl, 210);
  }

  openConnectBtns.forEach((btn) => btn.addEventListener("click", openConnectModal));
  if (closeConnectBtn && connectModal) {
    closeConnectBtn.addEventListener("click", () => connectModal.classList.add("hidden"));
    connectModal.addEventListener("click", (e) => {
      if (e.target === connectModal) connectModal.classList.add("hidden");
    });
  }
  if (copyUrlBtn) {
    copyUrlBtn.addEventListener("click", async () => {
      if (!cachedUrl) return;
      try {
        await navigator.clipboard.writeText(cachedUrl);
        toast("Dirección copiada al portapapeles");
      } catch (_) {
        toast(cachedUrl);
      }
    });
  }

  // 7. Helper para sincronizar estado activo de la Tab Bar y badges móviles
  return {
    syncActiveView(viewName) {
      tabBtns.forEach((btn) => {
        btn.classList.toggle("active", btn.dataset.view === viewName);
      });
      document.querySelectorAll("[data-mobile-goto]").forEach((btn) => {
        btn.classList.toggle("active", btn.dataset.mobileGoto === viewName);
      });
    },
    syncBadges({ favCount, playlistCount }) {
      const mf = document.getElementById("mobileFavBadge");
      const mp = document.getElementById("mobilePlaylistBadge");
      if (mf && favCount !== undefined) {
        mf.textContent = String(favCount);
        mf.classList.toggle("hidden", favCount === 0);
      }
      if (mp && playlistCount !== undefined) {
        mp.textContent = String(playlistCount);
        mp.classList.toggle("hidden", playlistCount === 0);
      }
    },
  };
}
