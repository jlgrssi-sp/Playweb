import { renderQrSvg } from "./mobile.js?v=3";
import { playRadio, playVideo } from "./player.js?v=9";

const E2EE_MAX_BYTES = 38 * 1024 * 1024; // 38 MB para cifrado cliente AES-GCM fluido en navegador móvil

let ctx = null;
let remoteProvider = null;
let currentFilter = "all"; // all | photo | video | audio
let remoteItems = [];
let localItems = [];
let blobUrlCache = new Map(); // id -> objectUrl
let decryptedMetaCache = new Map(); // id -> { name, mime, kind }
let activeHostCreds = null;
let cachedAesKeyStr = "";
let cachedAesCryptoKey = null;

// Estado visor de fotos
let lightboxList = [];
let lightboxIdx = -1;
let slideshowTimer = null;

const els = {
  filterTabs: document.getElementById("mobileMediaFilterTabs"),
  regenBtn: document.getElementById("mobileMediaRegenBtn"),
  clearBtn: document.getElementById("mobileMediaClearBtn"),
  connectCard: document.getElementById("mobileMediaConnectCard"),
  qrBox: document.getElementById("mobileMediaQrBox"),
  copyUrlBtn: document.getElementById("mobileMediaCopyUrlBtn"),
  secBadge: document.getElementById("mobileMediaSecBadge"),
  pinCode: document.getElementById("mobileMediaPinCode"),
  statusText: document.getElementById("mobileMediaStatusText"),
  localInput: document.getElementById("mobileMediaLocalInput"),
  albumForm: document.getElementById("mobileMediaAlbumForm"),
  albumInput: document.getElementById("mobileMediaAlbumInput"),
  grid: document.getElementById("mobileMediaGrid"),

  photoModal: document.getElementById("mobilePhotoViewerModal"),
  photoTitle: document.getElementById("mobilePhotoViewerTitle"),
  photoCounter: document.getElementById("mobilePhotoViewerCounter"),
  photoImg: document.getElementById("mobilePhotoViewerImg"),
  photoPrevBtn: document.getElementById("mobilePhotoPrevBtn"),
  photoNextBtn: document.getElementById("mobilePhotoNextBtn"),
  photoSlideBtn: document.getElementById("mobilePhotoSlideshowBtn"),
  closePhotoBtn: document.getElementById("closeMobilePhotoBtn"),
};

function escHtml(s) {
  return String(s || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function hasWebCrypto() {
  return typeof window !== "undefined" && Boolean(window.crypto?.subtle && window.crypto?.getRandomValues);
}

function bytesToBase64Url(bytes) {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 1) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlToBytes(b64u) {
  const b64 = String(b64u || "").replace(/-/g, "+").replace(/_/g, "/");
  const pad = "=".repeat((4 - (b64.length % 4)) % 4);
  const bin = atob(b64 + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

export function generateE2eKeyB64() {
  if (typeof window !== "undefined" && window.crypto?.getRandomValues) {
    const raw = new Uint8Array(32);
    window.crypto.getRandomValues(raw);
    return bytesToBase64Url(raw);
  }
  let s = "";
  for (let i = 0; i < 43; i += 1) {
    s += Math.floor(Math.random() * 36).toString(36);
  }
  return s;
}

export function deriveVerificationPin(room, secret, e2eKey = "") {
  const seed = `${room || ""}:${secret || ""}:${e2eKey || ""}`;
  let h = 2166136261;
  for (let i = 0; i < seed.length; i += 1) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return String(h % 10000).padStart(4, "0");
}

async function getImportedAesKey(keyStr) {
  if (!keyStr || !hasWebCrypto()) return null;
  if (cachedAesKeyStr === keyStr && cachedAesCryptoKey) return cachedAesCryptoKey;
  try {
    const raw = base64UrlToBytes(keyStr);
    if (raw.length !== 32) return null;
    const cryptoKey = await window.crypto.subtle.importKey(
      "raw",
      raw,
      { name: "AES-GCM" },
      false,
      ["encrypt", "decrypt"]
    );
    cachedAesKeyStr = keyStr;
    cachedAesCryptoKey = cryptoKey;
    return cryptoKey;
  } catch (_) {
    return null;
  }
}

async function encryptBufferAesGcm(plainBuffer, aesKey) {
  const iv = new Uint8Array(12);
  window.crypto.getRandomValues(iv);
  const cipher = new Uint8Array(
    await window.crypto.subtle.encrypt({ name: "AES-GCM", iv }, aesKey, plainBuffer)
  );
  const packed = new Uint8Array(12 + cipher.length);
  packed.set(iv, 0);
  packed.set(cipher, 12);
  return packed;
}

async function decryptBufferAesGcm(packedBytes, aesKey) {
  if (!packedBytes || packedBytes.length <= 13) {
    throw new Error("Paquete cifrado incompleto");
  }
  const iv = packedBytes.slice(0, 12);
  const cipher = packedBytes.slice(12);
  return window.crypto.subtle.decrypt({ name: "AES-GCM", iv }, aesKey, cipher);
}

function inferKindFromMime(mime, name = "") {
  const m = String(mime || "").toLowerCase();
  if (m.startsWith("image/") || /\.(jpe?g|png|webp|gif|heic|heif|avif)$/i.test(name)) return "photo";
  if (m.startsWith("video/") || /\.(mp4|mov|m4v|webm|ogv)$/i.test(name)) return "video";
  return "audio";
}

function formatFileSize(bytes) {
  const n = Number(bytes || 0);
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function revokeCachedBlob(id) {
  const u = blobUrlCache.get(id);
  if (u && typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
    try { URL.revokeObjectURL(u); } catch (_) {}
  }
  blobUrlCache.delete(id);
}

function clearAllBlobCaches() {
  for (const id of Array.from(blobUrlCache.keys())) {
    revokeCachedBlob(id);
  }
  decryptedMetaCache.clear();
}

function buildMediaShareUrl(creds) {
  if (!creds) return "";
  const base = `${window.location.origin}${window.location.pathname}?remote=${encodeURIComponent(creds.room)}&rs=${encodeURIComponent(creds.secret)}&rtab=media`;
  return creds.e2eKey ? `${base}#k=${encodeURIComponent(creds.e2eKey)}` : base;
}

function refreshPairingCardUI() {
  if (!remoteProvider) return;
  activeHostCreds = remoteProvider.getHostCreds();
  if (!activeHostCreds) return;

  const shareUrl = buildMediaShareUrl(activeHostCreds);
  if (els.qrBox) {
    try {
      els.qrBox.innerHTML = renderQrSvg(shareUrl, 176);
    } catch (_) {
      els.qrBox.innerHTML = "";
    }
  }
  if (els.pinCode) {
    els.pinCode.textContent = deriveVerificationPin(
      activeHostCreds.room,
      activeHostCreds.secret,
      activeHostCreds.e2eKey
    );
  }
  if (els.secBadge) {
    const e2eReady = hasWebCrypto() && Boolean(activeHostCreds.e2eKey);
    els.secBadge.textContent = e2eReady
      ? "🛡️ Cifrado extremo a extremo AES-256-GCM"
      : "🔒 Sala privada autenticada por token";
  }
}

async function resolveEncryptedItemMeta(item, aesKey) {
  if (!item.encrypted || !item.encMeta || !aesKey) return item;
  if (decryptedMetaCache.has(item.id)) {
    return { ...item, ...decryptedMetaCache.get(item.id) };
  }
  try {
    const metaBytes = base64UrlToBytes(item.encMeta);
    const plainBuf = await decryptBufferAesGcm(metaBytes, aesKey);
    const parsed = JSON.parse(new TextDecoder().decode(plainBuf));
    const clean = {
      name: String(parsed.name || item.name || "Archivo del móvil").slice(0, 120),
      mime: String(parsed.mime || ""),
      kind: ["photo", "video", "audio"].includes(parsed.kind) ? parsed.kind : item.kind,
    };
    decryptedMetaCache.set(item.id, clean);
    return { ...item, ...clean };
  } catch (_) {
    return item;
  }
}

async function ensureDecryptedItemBlobUrl(item) {
  if (item.localUrl) return item.localUrl;
  if (!item.encrypted) return item.url;
  if (blobUrlCache.has(item.id)) return blobUrlCache.get(item.id);

  const creds = activeHostCreds || remoteProvider?.getHostCreds();
  const aesKey = await getImportedAesKey(creds?.e2eKey || "");
  if (!aesKey) {
    throw new Error("Falta clave E2EE para descifrar este archivo en el navegador");
  }

  const res = await fetch(item.url);
  if (!res.ok) throw new Error(`Error HTTP ${res.status}`);
  const packed = new Uint8Array(await res.arrayBuffer());
  const plainBuf = await decryptBufferAesGcm(packed, aesKey);
  const metaResolved = await resolveEncryptedItemMeta(item, aesKey);
  const mime = metaResolved.mime || (metaResolved.kind === "photo" ? "image/jpeg" : metaResolved.kind === "video" ? "video/mp4" : "audio/mpeg");
  const blobUrl = URL.createObjectURL(new Blob([plainBuf], { type: mime }));
  blobUrlCache.set(item.id, blobUrl);
  return blobUrl;
}

function getAllVisibleItems() {
  const combined = [...localItems, ...remoteItems];
  if (currentFilter === "all") return combined;
  return combined.filter((it) => it.kind === currentFilter);
}

function stopSlideshow() {
  if (slideshowTimer) {
    clearInterval(slideshowTimer);
    slideshowTimer = null;
  }
  if (els.photoSlideBtn) {
    els.photoSlideBtn.textContent = "▶ Presentación";
  }
}

function closePhotoLightbox() {
  stopSlideshow();
  if (els.photoModal) els.photoModal.classList.add("hidden");
  lightboxList = [];
  lightboxIdx = -1;
}

async function showPhotoAtIndex(idx) {
  if (!lightboxList.length) return;
  const wrapped = ((idx % lightboxList.length) + lightboxList.length) % lightboxList.length;
  lightboxIdx = wrapped;
  const item = lightboxList[wrapped];
  if (els.photoTitle) els.photoTitle.textContent = item.name || "Foto";
  if (els.photoCounter) els.photoCounter.textContent = `${wrapped + 1} / ${lightboxList.length}`;
  if (els.photoModal) els.photoModal.classList.remove("hidden");
  try {
    const resolvedUrl = await ensureDecryptedItemBlobUrl(item);
    if (lightboxIdx !== wrapped) return;
    if (els.photoImg) els.photoImg.src = resolvedUrl;
  } catch (err) {
    ctx?.toast(err.message || "No se pudo abrir la foto");
  }
}

function openPhotoLightbox(targetItem) {
  const photos = getAllVisibleItems().filter((it) => it.kind === "photo");
  if (!photos.length) return;
  lightboxList = photos;
  const startIdx = Math.max(0, photos.findIndex((p) => p.id === targetItem.id));
  showPhotoAtIndex(startIdx);
}

function toggleSlideshow() {
  if (slideshowTimer) {
    stopSlideshow();
    return;
  }
  if (lightboxList.length <= 1) {
    ctx?.toast("Añade al menos 2 fotos para iniciar la presentación");
    return;
  }
  if (els.photoSlideBtn) els.photoSlideBtn.textContent = "⏸ Pausar pase";
  slideshowTimer = setInterval(() => {
    if (!els.photoModal || els.photoModal.classList.contains("hidden")) {
      stopSlideshow();
      return;
    }
    showPhotoAtIndex(lightboxIdx + 1);
  }, 5000);
}

async function openMediaItem(item) {
  if (!item) return;
  if (item.kind === "photo") {
    openPhotoLightbox(item);
    return;
  }
  try {
    const playUrl = await ensureDecryptedItemBlobUrl(item);
    if (item.kind === "video") {
      playVideo({
        favKey: `mm:${item.id}`,
        kind: "mobile",
        name: item.name || "Vídeo del móvil",
        subtitle: item.isLocal ? "Archivo local" : "Compartido desde tu móvil",
        isLive: false,
        url: playUrl,
        format: "mp4",
      });
      return;
    }
    playRadio({
      id: item.id,
      name: item.name || "Audio del móvil",
      groupName: item.isLocal ? "Archivo local" : "Audio del móvil",
      stream: playUrl,
      color: "#0ea5e9",
    });
  } catch (err) {
    ctx?.toast(err.message || "No se pudo reproducir el archivo");
  }
}

async function renderMobileMediaGrid() {
  if (!els.grid) return;
  const items = getAllVisibleItems();
  const totalCount = localItems.length + remoteItems.length;

  if (els.statusText) {
    els.statusText.textContent =
      remoteItems.length > 0
        ? `🟢 Móvil conectado · ${remoteItems.length} archivo${remoteItems.length === 1 ? "" : "s"} recibido${remoteItems.length === 1 ? "" : "s"} en sesión privada.`
        : "Escanea este código QR con la cámara de tu móvil para compartir sus fotos, vídeos y música directamente con esta pantalla.";
  }

  if (!items.length) {
    els.grid.innerHTML = `<div class="empty-state">${
      totalCount === 0
        ? "Todavía no hay fotos, vídeos ni audios cargados. Escanea el QR con tu móvil o pulsa «Cargar archivos de este dispositivo»."
        : "No hay elementos en esta categoría."
    }</div>`;
    return;
  }

  els.grid.innerHTML = items
    .map((item) => {
      const icon = item.kind === "photo" ? "📷" : item.kind === "video" ? "🎬" : "🎵";
      const badge = item.kind === "photo" ? "Foto" : item.kind === "video" ? "Vídeo" : "Audio";
      const secTag = item.encrypted ? "🛡️ E2EE" : item.isLocal ? "💻 Local" : "🔒 Privado";
      const actionLabel = item.kind === "photo" ? "👁️ Ver" : item.kind === "video" ? "▶ Reproducir" : "🎧 Escuchar";
      const thumbMarkup =
        item.kind === "photo" && !item.encrypted && (item.thumb || item.localUrl || item.url)
          ? `<img src="${ctx.escapeHtml(item.thumb || item.localUrl || item.url)}" alt="" loading="lazy" referrerpolicy="no-referrer" />`
          : item.kind === "photo" && blobUrlCache.has(item.id)
          ? `<img src="${ctx.escapeHtml(blobUrlCache.get(item.id))}" alt="" loading="lazy" />`
          : item.kind === "video" && item.thumb
          ? `<img src="${ctx.escapeHtml(item.thumb)}" alt="" loading="lazy" referrerpolicy="no-referrer" />`
          : `<span class="news-thumb-fallback">${icon}</span>`;

      return `
        <article class="media-card mobile-media-card" data-mm-id="${ctx.escapeHtml(item.id)}">
          <div class="news-thumb-wrap mobile-media-thumb" data-mm-thumb="${ctx.escapeHtml(item.id)}">
            ${thumbMarkup}
            <span class="news-format-badge">${icon} ${badge}</span>
          </div>
          <div class="news-meta-row">
            <span class="news-source-pill">${secTag}</span>
            <span>${formatFileSize(item.size)}</span>
          </div>
          <div class="news-card-title">${ctx.escapeHtml(item.name || "Archivo multimedia")}</div>
          <div class="news-card-actions">
            <button type="button" class="btn-mini primary" data-mm-open="${ctx.escapeHtml(item.id)}">${actionLabel}</button>
            <button type="button" class="btn-mini" data-mm-del="${ctx.escapeHtml(item.id)}" title="Quitar">🗑️</button>
          </div>
        </article>
      `;
    })
    .join("");

  // Descifrar miniaturas de fotos E2EE en segundo plano para mostrar previsualización nítida
  for (const item of items) {
    if (item.kind === "photo" && item.encrypted && !blobUrlCache.has(item.id)) {
      ensureDecryptedItemBlobUrl(item)
        .then((blobUrl) => {
          const thumbEl = els.grid?.querySelector(`[data-mm-thumb="${CSS.escape(item.id)}"]`);
          if (thumbEl) {
            const img = document.createElement("img");
            img.src = blobUrl;
            img.alt = "";
            img.loading = "lazy";
            const fb = thumbEl.querySelector(".news-thumb-fallback");
            if (fb) fb.replaceWith(img);
          }
        })
        .catch(() => {});
    }
  }
}

export async function refreshRemoteMediaList() {
  const creds = activeHostCreds || remoteProvider?.getHostCreds();
  if (!creds) return;
  try {
    const res = await fetch("/api/remote/media/list", {
      headers: {
        "X-Remote-Room": creds.room,
        "X-Remote-Secret": creds.secret,
      },
      cache: "no-store",
    });
    if (!res.ok) return;
    const data = await res.json();
    const raw = Array.isArray(data.items) ? data.items : [];
    const aesKey = await getImportedAesKey(creds.e2eKey || "");
    const resolved = [];
    for (const it of raw) {
      resolved.push(await resolveEncryptedItemMeta(it, aesKey));
    }
    remoteItems = resolved;
    await renderMobileMediaGrid();
  } catch (_) {}
}

export async function handleMobileMediaCommand(action, value) {
  if (action === "media_added") {
    await refreshRemoteMediaList();
    ctx?.toast("📱 Nuevo archivo recibido en Multimedia del Móvil");
    return true;
  }
  if (action === "media_deleted") {
    if (value) revokeCachedBlob(String(value));
    await refreshRemoteMediaList();
    return true;
  }
  if (action === "media_cleared") {
    clearAllBlobCaches();
    remoteItems = [];
    closePhotoLightbox();
    await renderMobileMediaGrid();
    return true;
  }
  if (action === "media_show" && value) {
    await refreshRemoteMediaList();
    const target = [...localItems, ...remoteItems].find((it) => it.id === String(value));
    if (target) {
      ctx?.switchView?.("mobile-media");
      await openMediaItem(target);
    }
    return true;
  }
  if (action === "media_prev") {
    if (lightboxList.length) await showPhotoAtIndex(lightboxIdx - 1);
    return true;
  }
  if (action === "media_next") {
    if (lightboxList.length) await showPhotoAtIndex(lightboxIdx + 1);
    return true;
  }
  if (action === "media_slideshow") {
    if (!lightboxList.length) {
      const photos = getAllVisibleItems().filter((it) => it.kind === "photo");
      if (photos.length) {
        lightboxList = photos;
        await showPhotoAtIndex(0);
      }
    }
    toggleSlideshow();
    return true;
  }
  return false;
}

export function initMobileMediaView(appCtx, remoteCtrl) {
  ctx = appCtx;
  remoteProvider = remoteCtrl;

  refreshPairingCardUI();
  remoteProvider?.connectHostStream?.();
  refreshRemoteMediaList();

  els.filterTabs?.addEventListener("click", (e) => {
    const btn = e.target.closest(".seg-btn[data-mmfilter]");
    if (!btn) return;
    els.filterTabs.querySelectorAll(".seg-btn").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    currentFilter = btn.dataset.mmfilter;
    renderMobileMediaGrid();
  });

  els.copyUrlBtn?.addEventListener("click", async () => {
    const url = buildMediaShareUrl(activeHostCreds || remoteProvider?.getHostCreds());
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      ctx?.toast("Enlace privado copiado");
    } catch (_) {
      ctx?.toast(url);
    }
  });

  els.regenBtn?.addEventListener("click", () => {
    clearAllBlobCaches();
    remoteItems = [];
    activeHostCreds = remoteProvider?.regenerateHostCreds();
    refreshPairingCardUI();
    renderMobileMediaGrid();
    ctx?.toast("Nueva clave privada de sesión generada");
  });

  els.clearBtn?.addEventListener("click", async () => {
    const creds = activeHostCreds || remoteProvider?.getHostCreds();
    clearAllBlobCaches();
    localItems = [];
    remoteItems = [];
    closePhotoLightbox();
    if (creds) {
      try {
        await fetch("/api/remote/media/delete", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ room: creds.room, secret: creds.secret, all: true }),
        });
      } catch (_) {}
    }
    renderMobileMediaGrid();
    ctx?.toast("Sesión multimedia cerrada y archivos borrados");
  });

  els.localInput?.addEventListener("change", () => {
    const files = Array.from(els.localInput.files || []);
    if (!files.length) return;
    for (const f of files) {
      const id = `loc_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      const localUrl = URL.createObjectURL(f);
      blobUrlCache.set(id, localUrl);
      localItems.unshift({
        id,
        name: f.name || "Archivo local",
        kind: inferKindFromMime(f.type, f.name),
        mime: f.type || "",
        size: f.size || 0,
        encrypted: false,
        isLocal: true,
        localUrl,
      });
    }
    els.localInput.value = "";
    renderMobileMediaGrid();
  });

  els.albumForm?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const albumUrl = (els.albumInput?.value || "").trim();
    if (!albumUrl) return;
    const creds = activeHostCreds || remoteProvider?.getHostCreds();
    if (!creds) return;
    const submitBtn = els.albumForm.querySelector("button[type='submit']");
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = "Cargando...";
    }
    try {
      // Asegurar que la sala host esté registrada antes de importar el álbum
      await fetch("/api/remote/state", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ room: creds.room, secret: creds.secret, state: {} }),
      }).catch(() => {});
      const res = await fetch("/api/remote/media/album", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ room: creds.room, secret: creds.secret, url: albumUrl }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "No se pudo importar el álbum");
      if (els.albumInput) els.albumInput.value = "";
      await refreshRemoteMediaList();
      ctx?.toast(`☁️ ${data.albumTitle || "Álbum"}: ${data.count || 0} fotos/vídeos cargados`);
    } catch (err) {
      ctx?.toast(err.message || "Error importando álbum");
    } finally {
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = "☁️ Importar álbum";
      }
    }
  });

  els.grid?.addEventListener("click", async (e) => {
    const delBtn = e.target.closest("[data-mm-del]");
    if (delBtn) {
      e.stopPropagation();
      const id = delBtn.dataset.mmDel;
      revokeCachedBlob(id);
      if (id.startsWith("loc_")) {
        localItems = localItems.filter((it) => it.id !== id);
        renderMobileMediaGrid();
        return;
      }
      const creds = activeHostCreds || remoteProvider?.getHostCreds();
      if (creds) {
        try {
          await fetch("/api/remote/media/delete", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ room: creds.room, secret: creds.secret, id }),
          });
        } catch (_) {}
      }
      remoteItems = remoteItems.filter((it) => it.id !== id);
      renderMobileMediaGrid();
      return;
    }

    const card = e.target.closest("[data-mm-id]");
    if (!card) return;
    const item = [...localItems, ...remoteItems].find((it) => it.id === card.dataset.mmId);
    if (item) await openMediaItem(item);
  });

  els.photoPrevBtn?.addEventListener("click", () => showPhotoAtIndex(lightboxIdx - 1));
  els.photoNextBtn?.addEventListener("click", () => showPhotoAtIndex(lightboxIdx + 1));
  els.photoSlideBtn?.addEventListener("click", toggleSlideshow);
  els.closePhotoBtn?.addEventListener("click", closePhotoLightbox);
  els.photoModal?.addEventListener("click", (e) => {
    if (e.target === els.photoModal) closePhotoLightbox();
  });

  // Deslizar con el dedo (swipe) izquierda/derecha para pasar fotos
  let swipeStartX = 0;
  let swipeTracking = false;
  els.photoImg?.addEventListener("pointerdown", (e) => {
    swipeStartX = e.clientX;
    swipeTracking = true;
  });
  els.photoImg?.addEventListener("pointerup", (e) => {
    if (!swipeTracking) return;
    swipeTracking = false;
    const dx = e.clientX - swipeStartX;
    if (Math.abs(dx) >= 45) {
      showPhotoAtIndex(dx < 0 ? lightboxIdx + 1 : lightboxIdx - 1);
    }
  });
  els.photoImg?.addEventListener("pointercancel", () => { swipeTracking = false; });

  document.addEventListener("keydown", (e) => {
    if (!els.photoModal || els.photoModal.classList.contains("hidden")) return;
    if (e.key === "Escape") closePhotoLightbox();
    else if (e.key === "ArrowLeft") showPhotoAtIndex(lightboxIdx - 1);
    else if (e.key === "ArrowRight") showPhotoAtIndex(lightboxIdx + 1);
  });
}

// ---- MÓDULO PARA EL TELÉFONO EN EL MANDO REMOTO (#remoteTabMedia) ----
export function initMobileRemoteMediaTab({ getCtrlCreds, sendCmd, toast } = {}) {
  const secBadge = document.getElementById("remoteMediaSecBadge");
  const pinCode = document.getElementById("remoteMediaPinCode");
  const fileInput = document.getElementById("remoteMediaFileInput");
  const albumForm = document.getElementById("remoteMediaAlbumForm");
  const albumInput = document.getElementById("remoteMediaAlbumInput");
  const uploadStatus = document.getElementById("remoteMediaUploadStatus");
  const sentList = document.getElementById("remoteMediaSentList");
  const prevBtn = document.getElementById("remoteMediaPrevBtn");
  const nextBtn = document.getElementById("remoteMediaNextBtn");
  const slideBtn = document.getElementById("remoteMediaSlideBtn");
  const clearBtn = document.getElementById("remoteMediaClearBtn");

  let sentItems = [];

  function syncRemoteSecurityUI() {
    const creds = getCtrlCreds?.();
    if (!creds) return;
    if (pinCode) {
      pinCode.textContent = deriveVerificationPin(creds.room, creds.secret, creds.e2eKey || "");
    }
    if (secBadge) {
      const e2eReady = hasWebCrypto() && Boolean(creds.e2eKey);
      secBadge.textContent = e2eReady
        ? "🛡️ Cifrado extremo a extremo AES-256-GCM"
        : "🔒 Sesión privada por token";
    }
  }

  function renderSentList() {
    if (!sentList) return;
    if (!sentItems.length) {
      sentList.innerHTML = `<div class="subtitle" style="text-align:center;padding:12px;">Elige fotos, vídeos o canciones de tu móvil para mostrarlas en la pantalla conectada.</div>`;
      return;
    }
    sentList.innerHTML = sentItems
      .map((it) => {
        const icon = it.kind === "photo" ? "📷" : it.kind === "video" ? "🎬" : "🎵";
        return `
          <div class="remote-media-sent-row" data-rm-show="${it.id}">
            <span class="remote-media-sent-ico">${icon}</span>
            <div style="min-width:0;flex:1;">
              <div style="font-weight:600;font-size:0.86rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escHtml(it.name)}</div>
              <div style="font-size:0.74rem;color:var(--text-muted);">${it.encrypted ? "🛡️ E2EE · " : ""}${formatFileSize(it.size)} · Toca para proyectar</div>
            </div>
            <button type="button" class="btn-mini" data-rm-del="${it.id}" title="Eliminar">🗑️</button>
          </div>
        `;
      })
      .join("");
  }

  async function refreshSentList() {
    const creds = getCtrlCreds?.();
    if (!creds) return;
    syncRemoteSecurityUI();
    try {
      const res = await fetch("/api/remote/media/list", {
        headers: { "X-Remote-Room": creds.room, "X-Remote-Secret": creds.secret },
        cache: "no-store",
      });
      if (!res.ok) return;
      const data = await res.json();
      const aesKey = await getImportedAesKey(creds.e2eKey || "");
      const out = [];
      for (const it of data.items || []) {
        out.push(await resolveEncryptedItemMeta(it, aesKey));
      }
      sentItems = out;
      renderSentList();
    } catch (_) {}
  }

  fileInput?.addEventListener("change", async () => {
    const files = Array.from(fileInput.files || []);
    if (!files.length) return;
    const creds = getCtrlCreds?.();
    if (!creds) {
      toast?.("No hay ninguna pantalla conectada");
      fileInput.value = "";
      return;
    }

    const aesKey = await getImportedAesKey(creds.e2eKey || "");
    let uploadedOk = 0;

    for (let i = 0; i < files.length; i += 1) {
      const f = files[i];
      const kind = inferKindFromMime(f.type, f.name);
      const useE2ee = Boolean(aesKey && f.size <= E2EE_MAX_BYTES);

      if (uploadStatus) {
        uploadStatus.classList.remove("hidden");
        uploadStatus.textContent = `${useE2ee ? "🛡️ Cifrando y subiendo" : "📤 Subiendo"} ${i + 1}/${files.length}: ${f.name}...`;
      }

      try {
        let bodyPayload = f;
        let mimeParam = f.type || "application/octet-stream";
        let metaB64 = "";

        if (useE2ee) {
          const buf = await f.arrayBuffer();
          const cipherFile = await encryptBufferAesGcm(buf, aesKey);
          const metaPlain = new TextEncoder().encode(
            JSON.stringify({ name: f.name || "archivo", mime: f.type || "", kind })
          );
          const cipherMeta = await encryptBufferAesGcm(metaPlain.buffer, aesKey);
          bodyPayload = cipherFile;
          mimeParam = "application/octet-stream";
          metaB64 = bytesToBase64Url(cipherMeta);
        }

        const qs = new URLSearchParams({
          name: useE2ee ? "enc_media" : f.name || "archivo",
          mime: mimeParam,
          kind,
          enc: useE2ee ? "1" : "0",
        });

        const res = await fetch(`/api/remote/media/upload?${qs.toString()}`, {
          method: "POST",
          headers: {
            "Content-Type": mimeParam,
            "X-Remote-Room": creds.room,
            "X-Remote-Secret": creds.secret,
            ...(metaB64 ? { "X-Media-Meta": metaB64 } : {}),
          },
          body: bodyPayload,
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(data.error || `Error HTTP ${res.status}`);
        }
        uploadedOk += 1;
      } catch (err) {
        toast?.(`No se pudo subir ${f.name}: ${err.message}`);
      }
    }

    fileInput.value = "";
    if (uploadStatus) uploadStatus.classList.add("hidden");
    if (uploadedOk > 0) {
      toast?.(`✅ ${uploadedOk} archivo${uploadedOk === 1 ? "" : "s"} enviado${uploadedOk === 1 ? "" : "s"} a la pantalla`);
      await refreshSentList();
      if (sentItems[0]) {
        sendCmd?.("media_show", sentItems[0].id);
      }
    }
  });

  sentList?.addEventListener("click", async (e) => {
    const delBtn = e.target.closest("[data-rm-del]");
    if (delBtn) {
      e.stopPropagation();
      const creds = getCtrlCreds?.();
      if (!creds) return;
      const id = delBtn.dataset.rmDel;
      try {
        await fetch("/api/remote/media/delete", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ room: creds.room, secret: creds.secret, id }),
        });
        sentItems = sentItems.filter((x) => x.id !== id);
        renderSentList();
      } catch (_) {}
      return;
    }

    const row = e.target.closest("[data-rm-show]");
    if (row) {
      sendCmd?.("media_show", row.dataset.rmShow);
      toast?.("📺 Mostrando en pantalla");
    }
  });

  prevBtn?.addEventListener("click", () => sendCmd?.("media_prev"));
  nextBtn?.addEventListener("click", () => sendCmd?.("media_next"));
  slideBtn?.addEventListener("click", () => sendCmd?.("media_slideshow"));
  albumForm?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const albumUrl = (albumInput?.value || "").trim();
    if (!albumUrl) return;
    const creds = getCtrlCreds?.();
    if (!creds) {
      toast?.("No hay ninguna pantalla conectada");
      return;
    }
    if (uploadStatus) {
      uploadStatus.classList.remove("hidden");
      uploadStatus.textContent = "☁️ Importando álbum compartido a la pantalla...";
    }
    try {
      const res = await fetch("/api/remote/media/album", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ room: creds.room, secret: creds.secret, url: albumUrl }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "No se pudo importar el álbum");
      if (albumInput) albumInput.value = "";
      await refreshSentList();
      if (sentItems[0]) sendCmd?.("media_show", sentItems[0].id);
      toast?.(`☁️ ${data.albumTitle || "Álbum"} enviado (${data.count || 0} elementos)`);
    } catch (err) {
      toast?.(err.message || "Error al importar álbum");
    } finally {
      if (uploadStatus) uploadStatus.classList.add("hidden");
    }
  });
  clearBtn?.addEventListener("click", async () => {
    const creds = getCtrlCreds?.();
    if (!creds) return;
    try {
      await fetch("/api/remote/media/delete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ room: creds.room, secret: creds.secret, all: true }),
      });
      sentItems = [];
      renderSentList();
      toast?.("🗑️ Galería de la sesión borrada");
    } catch (_) {}
  });

  return {
    onTabOpened: refreshSentList,
    syncSecurityUI: syncRemoteSecurityUI,
  };
}
