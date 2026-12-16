import { renderQrSvg } from "./mobile.js?v=3";
import { playRadio, playVideo } from "./player.js?v=10";
import { suspendAllVoiceForMedia } from "./voice.js?v=9";

const E2EE_MAX_BYTES = 38 * 1024 * 1024; // 38 MB para cifrado cliente AES-GCM fluido en navegador móvil
const RECENT_ROOMS_STORAGE_KEY = "playweb_remote_recent_rooms_v1";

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
  quickRemoteBar: document.getElementById("mobileMediaQuickRemoteBar"),
  localInput: null,
  galleryBtn: document.getElementById("mobileMediaGalleryBtn"),
  camPhotoBtn: document.getElementById("mobileMediaCamPhotoBtn"),
  camVideoBtn: document.getElementById("mobileMediaCamVideoBtn"),
  linkForm: document.getElementById("mobileMediaLinkForm"),
  linkInput: document.getElementById("mobileMediaLinkInput"),
  grid: document.getElementById("mobileMediaGrid"),

  liveCamModal: document.getElementById("mobileLiveCameraModal"),
  liveCamTitle: document.getElementById("mobileLiveCamTitle"),
  liveCamFlipBtn: document.getElementById("mobileLiveCamFlipBtn"),
  closeLiveCamBtn: document.getElementById("closeMobileLiveCamBtn"),
  liveCamVideo: document.getElementById("mobileLiveCamVideo"),
  liveCamTimer: document.getElementById("mobileLiveCamTimer"),
  liveCamStatus: document.getElementById("mobileLiveCamStatus"),
  liveCamSnapBtn: document.getElementById("mobileLiveCamSnapBtn"),
  liveCamRecBtn: document.getElementById("mobileLiveCamRecBtn"),

  photoModal: document.getElementById("mobilePhotoViewerModal"),
  photoTitle: document.getElementById("mobilePhotoViewerTitle"),
  photoCounter: document.getElementById("mobilePhotoViewerCounter"),
  photoImg: document.getElementById("mobilePhotoViewerImg"),
  photoPrevBtn: document.getElementById("mobilePhotoPrevBtn"),
  photoNextBtn: document.getElementById("mobilePhotoNextBtn"),
  photoSlideBtn: document.getElementById("mobilePhotoSlideshowBtn"),
  closePhotoBtn: document.getElementById("closeMobilePhotoBtn"),

  webModal: document.getElementById("mobileWebViewerModal"),
  webTitle: document.getElementById("mobileWebViewerTitle"),
  webUrlText: document.getElementById("mobileWebViewerUrlText"),
  webOpenWinBtn: document.getElementById("mobileWebViewerOpenWinBtn"),
  webCopyBtn: document.getElementById("mobileWebViewerCopyBtn"),
  closeWebBtn: document.getElementById("closeMobileWebBtn"),
};

function escHtml(s) {
  return String(s || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

let cachedServerStatus = null;
let serverStatusPromise = null;

async function fetchServerAuthMeta() {
  if (cachedServerStatus !== null) return cachedServerStatus;
  if (serverStatusPromise) return serverStatusPromise;
  serverStatusPromise = fetch("/api/auth/status", { cache: "no-store" })
    .then((res) => (res.ok ? res.json() : {}))
    .then((data) => {
      cachedServerStatus = {
        lanOrigin: String(data?.lanOrigin || "").trim(),
      };
      return cachedServerStatus;
    })
    .catch(() => {
      cachedServerStatus = { lanOrigin: "" };
      return cachedServerStatus;
    });
  return serverStatusPromise;
}

export function getEffectiveShareOrigin() {
  const host = String(window.location?.hostname || "").toLowerCase();
  const isLoopback = host === "localhost" || host === "127.0.0.1" || host === "0.0.0.0";
  if (isLoopback && cachedServerStatus?.lanOrigin) {
    return cachedServerStatus.lanOrigin;
  }
  return window.location.origin;
}

export async function ensureLanOriginResolved() {
  await fetchServerAuthMeta();
  return getEffectiveShareOrigin();
}

function triggerFreshFileInput({ accept = "image/*,video/*", multiple = true, onFiles }) {
  suspendAllVoiceForMedia();
  const prev = document.getElementById("pwDynMediaInput");
  if (prev) prev.remove();
  const inp = document.createElement("input");
  inp.id = "pwDynMediaInput";
  inp.type = "file";
  inp.accept = accept;
  if (multiple) inp.multiple = true;
  inp.style.cssText = "position:fixed;left:-9999px;top:0;width:1px;height:1px;opacity:0;";
  inp.addEventListener("change", () => {
    const files = Array.from(inp.files || []);
    setTimeout(() => inp.remove(), 50);
    if (files.length) onFiles?.(files);
  });
  document.body.appendChild(inp);
  inp.click();
}

let liveCamStream = null;
let liveCamRecorder = null;
let liveCamChunks = [];
let liveCamTimerId = null;
let liveCamFacing = "environment";
let liveCamMode = "photo";
let liveCamCallback = null;
let liveCamBound = false;

function stopLiveCamStreamOnly() {
  if (liveCamTimerId) {
    clearInterval(liveCamTimerId);
    liveCamTimerId = null;
  }
  if (liveCamRecorder && liveCamRecorder.state !== "inactive") {
    try { liveCamRecorder.onstop = null; liveCamRecorder.stop(); } catch (_) {}
  }
  liveCamRecorder = null;
  liveCamChunks = [];
  if (liveCamStream) {
    try {
      for (const tr of liveCamStream.getTracks()) tr.stop();
    } catch (_) {}
    liveCamStream = null;
  }
  if (els.liveCamVideo) {
    try { els.liveCamVideo.srcObject = null; } catch (_) {}
  }
}

function closeLiveCameraModal() {
  stopLiveCamStreamOnly();
  if (els.liveCamTimer) {
    els.liveCamTimer.classList.add("hidden");
    els.liveCamTimer.textContent = "● 00:00";
  }
  if (els.liveCamRecBtn) {
    els.liveCamRecBtn.textContent = "🔴 Empezar vídeo";
    els.liveCamRecBtn.disabled = false;
  }
  if (els.liveCamModal) els.liveCamModal.classList.add("hidden");
  liveCamCallback = null;
}

async function startLiveCamFeed() {
  stopLiveCamStreamOnly();
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error(window.isSecureContext === false ? "HTTPS_REQUIRED" : "NO_GETUSERMEDIA");
  }
  const wantsAudio = liveCamMode === "video";
  let stream = null;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: liveCamFacing }, width: { ideal: 1920 }, height: { ideal: 1080 } },
      audio: wantsAudio,
    });
  } catch (err1) {
    stream = await navigator.mediaDevices
      .getUserMedia({ video: { facingMode: liveCamFacing }, audio: wantsAudio })
      .catch(() =>
        wantsAudio ? navigator.mediaDevices.getUserMedia({ video: true, audio: false }) : Promise.reject(err1)
      );
  }
  liveCamStream = stream;
  if (els.liveCamVideo) {
    els.liveCamVideo.playsInline = true;
    els.liveCamVideo.muted = true;
    els.liveCamVideo.srcObject = stream;
    await els.liveCamVideo.play().catch(() => {});
  }
}

function ensureLiveCamModalBindings() {
  if (liveCamBound) return;
  liveCamBound = true;

  els.closeLiveCamBtn?.addEventListener("click", closeLiveCameraModal);
  els.liveCamModal?.addEventListener("click", (e) => {
    if (e.target === els.liveCamModal) closeLiveCameraModal();
  });

  document.addEventListener("visibilitychange", () => {
    if (document.hidden && els.liveCamModal && !els.liveCamModal.classList.contains("hidden")) {
      closeLiveCameraModal();
    }
  });

  els.liveCamFlipBtn?.addEventListener("click", async () => {
    if (liveCamRecorder && liveCamRecorder.state === "recording") return;
    liveCamFacing = liveCamFacing === "environment" ? "user" : "environment";
    try {
      await startLiveCamFeed();
    } catch (_) {
      ctx?.toast?.("No se pudo cambiar de cámara");
    }
  });

  els.liveCamSnapBtn?.addEventListener("click", async () => {
    const vid = els.liveCamVideo;
    if (!vid || !vid.videoWidth || !vid.videoHeight || !liveCamCallback) {
      ctx?.toast?.("Espera un momento a que cargue la imagen de la cámara");
      return;
    }
    const canvas = document.createElement("canvas");
    canvas.width = vid.videoWidth;
    canvas.height = vid.videoHeight;
    const c2d = canvas.getContext("2d");
    if (!c2d) return;
    c2d.drawImage(vid, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((r) => canvas.toBlob(r, "image/jpeg", 0.92));
    if (!blob) return;
    const cb = liveCamCallback;
    closeLiveCameraModal();
    const file = makePickedFileObject(blob, `foto_${Date.now()}.jpg`, "image/jpeg");
    await cb([file]);
  });

  els.liveCamRecBtn?.addEventListener("click", () => {
    if (!liveCamStream || !liveCamCallback) return;
    if (liveCamRecorder && liveCamRecorder.state === "recording") {
      els.liveCamRecBtn.disabled = true;
      els.liveCamRecBtn.textContent = "⏳ Guardando vídeo...";
      try { liveCamRecorder.stop(); } catch (_) {}
      return;
    }
    if (typeof MediaRecorder === "undefined") {
      const cb = liveCamCallback;
      closeLiveCameraModal();
      triggerFreshFileInput({ accept: "video/*", multiple: false, onFiles: (files) => cb?.(files) });
      return;
    }
    const candidates = ["video/mp4", "video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm"];
    const mime =
      typeof MediaRecorder.isTypeSupported === "function"
        ? candidates.find((m) => MediaRecorder.isTypeSupported(m)) || ""
        : "";
    liveCamChunks = [];
    const rec = mime ? new MediaRecorder(liveCamStream, { mimeType: mime }) : new MediaRecorder(liveCamStream);
    liveCamRecorder = rec;
    const cb = liveCamCallback;
    const startedAt = Date.now();
    rec.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) liveCamChunks.push(ev.data);
    };
    rec.onstop = async () => {
      const outType = rec.mimeType || mime || "video/mp4";
      const ext = outType.includes("webm") ? "webm" : "mp4";
      const blob = new Blob(liveCamChunks, { type: outType });
      closeLiveCameraModal();
      if (blob.size > 0 && cb) {
        const file = makePickedFileObject(blob, `video_${Date.now()}.${ext}`, outType);
        await cb([file]);
      }
    };
    rec.start(500);
    els.liveCamRecBtn.textContent = "⏹ Parar y enviar vídeo";
    if (els.liveCamTimer) {
      els.liveCamTimer.classList.remove("hidden");
      els.liveCamTimer.textContent = "● 00:00";
      liveCamTimerId = setInterval(() => {
        const sec = Math.floor((Date.now() - startedAt) / 1000);
        const mm = String(Math.floor(sec / 60)).padStart(2, "0");
        const ss = String(sec % 60).padStart(2, "0");
        if (els.liveCamTimer) els.liveCamTimer.textContent = `● ${mm}:${ss}`;
        if (sec >= 60 && liveCamRecorder?.state === "recording") {
          liveCamRecorder.stop();
        }
      }, 500);
    }
  });
}

async function openLiveCamera({ mode = "photo", onFiles, toast }) {
  suspendAllVoiceForMedia();
  ensureLiveCamModalBindings();
  liveCamMode = mode === "video" ? "video" : "photo";
  liveCamCallback = onFiles;

  if (els.liveCamTitle) {
    els.liveCamTitle.textContent = liveCamMode === "video" ? "🎬 Grabar vídeo" : "📷 Hacer foto";
  }
  if (els.liveCamSnapBtn) els.liveCamSnapBtn.classList.toggle("hidden", liveCamMode !== "photo");
  if (els.liveCamRecBtn) {
    els.liveCamRecBtn.classList.toggle("hidden", liveCamMode !== "video");
    els.liveCamRecBtn.textContent = "🔴 Empezar vídeo";
    els.liveCamRecBtn.disabled = false;
  }
  if (els.liveCamStatus) {
    els.liveCamStatus.textContent = "";
    els.liveCamStatus.classList.add("hidden");
  }
  if (els.liveCamModal) els.liveCamModal.classList.remove("hidden");

  try {
    await startLiveCamFeed();
  } catch (err) {
    closeLiveCameraModal();
    const isInsecure = window.isSecureContext === false || err?.message === "HTTPS_REQUIRED";
    const isDenied = err?.name === "NotAllowedError" || err?.name === "PermissionDeniedError";
    if (isInsecure) {
      toast?.("🔒 En HTTP sin HTTPS el navegador bloquea la cámara directa. Abre PlayWeb por HTTPS o elige desde tu galería.");
    } else if (isDenied) {
      toast?.("📷 Permite acceso a la Cámara en los ajustes del navegador para usarla directamente.");
    } else {
      toast?.("📷 Abriendo selector del sistema (en iPhone si usas icono de pantalla de inicio, ábrelo en Safari).");
    }
    triggerFreshFileInput({
      accept: liveCamMode === "video" ? "video/*" : "image/*",
      multiple: false,
      onFiles,
    });
  }
}

function makePickedFileObject(blob, filename, mime) {
  const safeName = String(filename || "archivo").trim() || "archivo";
  const safeMime = String(mime || blob.type || "application/octet-stream");
  try {
    return new File([blob], safeName, { type: safeMime });
  } catch (_) {
    return {
      name: safeName,
      type: safeMime,
      size: blob.size || 0,
      arrayBuffer: () => blob.arrayBuffer(),
      _blob: blob,
    };
  }
}

async function maybeConvertHeicToJpeg(file) {
  if (!file) return file;
  const mime = String(file.type || "").toLowerCase();
  const name = String(file.name || "");
  const isHeic = mime === "image/heic" || mime === "image/heif" || /\.(heic|heif)$/i.test(name);
  if (!isHeic || typeof document === "undefined") return file;

  const srcBlob = file._blob || file;
  let objUrl = "";
  try {
    let w = 0;
    let h = 0;
    let drawSource = null;
    if (typeof createImageBitmap === "function") {
      try {
        const bmp = await createImageBitmap(srcBlob);
        w = bmp.width;
        h = bmp.height;
        drawSource = bmp;
      } catch (_) {}
    }
    if (!drawSource) {
      objUrl = URL.createObjectURL(srcBlob);
      drawSource = await new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = reject;
        img.src = objUrl;
      });
      w = drawSource.naturalWidth || drawSource.width || 0;
      h = drawSource.naturalHeight || drawSource.height || 0;
    }
    if (!w || !h) return file;
    const maxSide = 2560;
    const scale = Math.min(1, maxSide / Math.max(w, h));
    const tw = Math.max(1, Math.round(w * scale));
    const th = Math.max(1, Math.round(h * scale));
    const canvas = document.createElement("canvas");
    canvas.width = tw;
    canvas.height = th;
    const c2d = canvas.getContext("2d");
    if (!c2d) return file;
    c2d.drawImage(drawSource, 0, 0, tw, th);
    if (typeof drawSource.close === "function") {
      try { drawSource.close(); } catch (_) {}
    }
    const jpgBlob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.9));
    if (!jpgBlob || !jpgBlob.size) return file;
    const nextName = (name.replace(/\.(heic|heif)$/i, "") || "foto") + ".jpg";
    return makePickedFileObject(jpgBlob, nextName, "image/jpeg");
  } catch (_) {
    return file;
  } finally {
    if (objUrl) {
      try { URL.revokeObjectURL(objUrl); } catch (_) {}
    }
  }
}

async function ensureRoomRegistered(creds) {
  if (!creds?.room || !creds?.secret) return;
  await fetch("/api/remote/state", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ room: creds.room, secret: creds.secret, state: {} }),
  }).catch(() => {});
}

async function sendWebLinkToRoom(creds, rawUrl) {
  if (!creds?.room || !creds?.secret) {
    throw new Error("No hay ninguna pantalla conectada");
  }
  const res = await fetch("/api/remote/media/link", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      room: creds.room,
      secret: creds.secret,
      url: String(rawUrl || "").trim(),
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Error HTTP ${res.status}`);
  }
  return data;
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
  if (!n) return "Web";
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
  const origin = getEffectiveShareOrigin();
  const base = `${origin}${window.location.pathname}?remote=${encodeURIComponent(creds.room)}&rs=${encodeURIComponent(creds.secret)}&rtab=media`;
  return creds.e2eKey ? `${base}#k=${encodeURIComponent(creds.e2eKey)}` : base;
}

function renderQuickRemoteSendBar() {
  const bar = els.quickRemoteBar;
  if (!bar) return;
  let recents = [];
  try {
    const raw = localStorage.getItem(RECENT_ROOMS_STORAGE_KEY);
    if (raw) recents = JSON.parse(raw);
  } catch (_) {}
  if (!Array.isArray(recents) || !recents.length || !remoteProvider?.openController) {
    bar.classList.add("hidden");
    bar.innerHTML = "";
    return;
  }
  const btns = recents
    .slice(0, 3)
    .map(
      (r) =>
        `<button type="button" class="btn btn-primary" data-mm-quick-room="${escHtml(r.room)}">📤 Enviar a ${escHtml(r.label || "Pantalla TV/PC")}</button>`
    )
    .join("");
  bar.innerHTML = `
    <div style="font-size:0.86rem;font-weight:700;">📺 Pantalla conectada recientemente:</div>
    <div style="display:flex;flex-wrap:wrap;gap:8px;">${btns}</div>
  `;
  bar.classList.remove("hidden");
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
  const mime =
    metaResolved.mime ||
    (metaResolved.kind === "photo" ? "image/jpeg" : metaResolved.kind === "video" ? "video/mp4" : "audio/mpeg");
  const blobUrl = URL.createObjectURL(new Blob([plainBuf], { type: mime }));
  blobUrlCache.set(item.id, blobUrl);
  return blobUrl;
}

function getAllVisibleItems() {
  const combined = [...localItems, ...remoteItems];
  if (currentFilter === "all") return combined;
  return combined.filter((it) => it.kind === currentFilter || (currentFilter === "photo" && it.kind === "web"));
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

function closeWebViewerModal() {
  if (els.webModal) els.webModal.classList.add("hidden");
}

function openWebPopupWindow(rawUrl) {
  const url = String(rawUrl || "").trim();
  if (!/^https?:\/\//i.test(url)) return null;
  const isDesktopLike = (window.innerWidth || 1024) > 760;
  if (!isDesktopLike) {
    return window.open(url, "_blank", "noopener,noreferrer");
  }
  const availW = window.screen?.availWidth || window.innerWidth || 1280;
  const availH = window.screen?.availHeight || window.innerHeight || 900;
  const w = Math.min(1120, Math.max(760, Math.round(availW * 0.86)));
  const h = Math.min(860, Math.max(600, Math.round(availH * 0.88)));
  const left = Math.max(0, Math.round((availW - w) / 2));
  const top = Math.max(0, Math.round((availH - h) / 2));
  const features = `width=${w},height=${h},left=${left},top=${top},scrollbars=yes,resizable=yes,noopener,noreferrer`;
  const win = window.open(url, "playweb_media_web_win", features);
  if (win && typeof win.focus === "function") {
    try { win.focus(); } catch (_) {}
    return win;
  }
  return window.open(url, "_blank", "noopener,noreferrer");
}

function openWebViewerModal(item) {
  closePhotoLightbox();
  if (!item?.url) return;
  try {
    const win = openWebPopupWindow(item.url);
    if (win && !win.closed) {
      closeWebViewerModal();
      return;
    }
  } catch (_) {}
  if (!els.webModal) return;
  if (els.webTitle) els.webTitle.textContent = item.name || "Enlace web";
  if (els.webUrlText) els.webUrlText.textContent = item.url;
  if (els.webOpenWinBtn) els.webOpenWinBtn.dataset.webUrl = item.url;
  els.webModal.classList.remove("hidden");
}

async function showPhotoAtIndex(idx) {
  if (!lightboxList.length) return;
  closeWebViewerModal();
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
  if (item.kind === "web") {
    openWebViewerModal(item);
    return;
  }
  closePhotoLightbox();
  closeWebViewerModal();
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
        options: Array.isArray(item.options) && item.options.length ? item.options : undefined,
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
        ? `🟢 Sesión activa · ${remoteItems.length} elemento${remoteItems.length === 1 ? "" : "s"} recibido${remoteItems.length === 1 ? "" : "s"}.`
        : "Escanea este código QR con tu móvil para enviar fotos, vídeos o enlaces web directamente a esta pantalla.";
  }

  if (!items.length) {
    els.grid.innerHTML = `<div class="empty-state">${
      totalCount === 0
        ? "Todavía no hay fotos, vídeos ni enlaces cargados. Escanea el QR con tu móvil, elige archivos o pega un enlace web arriba."
        : "No hay elementos en esta categoría."
    }</div>`;
    return;
  }

  els.grid.innerHTML = items
    .map((item) => {
      const icon =
        item.kind === "photo" ? "📷" : item.kind === "video" ? "🎬" : item.kind === "web" ? "🌐" : "🎵";
      const badge =
        item.kind === "photo" ? "Foto" : item.kind === "video" ? "Vídeo" : item.kind === "web" ? "Web" : "Audio";
      const secTag = item.encrypted ? "🛡️ E2EE" : item.isLocal ? "💻 Local" : "🔒 Privado";
      const actionLabel =
        item.kind === "photo" ? "👁️ Ver" : item.kind === "video" ? "▶ Reproducir" : item.kind === "web" ? "🌐 Mostrar" : "🎧 Escuchar";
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
          <div class="news-card-title">${ctx.escapeHtml(item.name || "Elemento multimedia")}</div>
          <div class="news-card-actions">
            <button type="button" class="btn-mini primary" data-mm-open="${ctx.escapeHtml(item.id)}">${actionLabel}</button>
            <button type="button" class="btn-mini" data-mm-del="${ctx.escapeHtml(item.id)}" title="Quitar">🗑️</button>
          </div>
        </article>
      `;
    })
    .join("");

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
    ctx?.toast("📱 Nuevo elemento recibido en Móvil");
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
    closeWebViewerModal();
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
    if (lightboxList.length) {
      await showPhotoAtIndex(lightboxIdx - 1);
    } else {
      const photos = getAllVisibleItems().filter((it) => it.kind === "photo");
      if (photos.length) {
        lightboxList = photos;
        await showPhotoAtIndex(photos.length - 1);
      }
    }
    return true;
  }
  if (action === "media_next") {
    if (lightboxList.length) {
      await showPhotoAtIndex(lightboxIdx + 1);
    } else {
      const photos = getAllVisibleItems().filter((it) => it.kind === "photo");
      if (photos.length) {
        lightboxList = photos;
        await showPhotoAtIndex(0);
      }
    }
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
  renderQuickRemoteSendBar();
  ensureLanOriginResolved().then(() => {
    refreshPairingCardUI();
  });
  remoteProvider?.connectHostStream?.();
  refreshRemoteMediaList();

  els.quickRemoteBar?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-mm-quick-room]");
    if (!btn) return;
    const roomId = btn.dataset.mmQuickRoom;
    let recents = [];
    try {
      recents = JSON.parse(localStorage.getItem(RECENT_ROOMS_STORAGE_KEY) || "[]");
    } catch (_) {}
    const found = Array.isArray(recents) ? recents.find((r) => r.room === roomId) : null;
    if (found && remoteProvider?.openController) {
      remoteProvider.openController(found.room, found.secret, { tab: "media", e2eKey: found.e2eKey || "" });
    }
  });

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
    closeWebViewerModal();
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
    ctx?.toast("Sesión cerrada y contenido borrado");
  });

  async function addLocalFilesToGallery(files) {
    if (!files?.length) return;
    for (const rawFile of files) {
      const f = await maybeConvertHeicToJpeg(rawFile);
      const id = `loc_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      const localUrl = URL.createObjectURL(f._blob || f);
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
    renderMobileMediaGrid();
  }

  els.galleryBtn?.addEventListener("click", () => {
    triggerFreshFileInput({
      accept: "image/*,video/*",
      multiple: true,
      onFiles: (files) => addLocalFilesToGallery(files),
    });
  });
  els.camPhotoBtn?.addEventListener("click", () => {
    openLiveCamera({
      mode: "photo",
      onFiles: (files) => addLocalFilesToGallery(files),
      toast: (msg) => ctx?.toast(msg),
    });
  });
  els.camVideoBtn?.addEventListener("click", () => {
    openLiveCamera({
      mode: "video",
      onFiles: (files) => addLocalFilesToGallery(files),
      toast: (msg) => ctx?.toast(msg),
    });
  });

  els.linkForm?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const rawUrl = (els.linkInput?.value || "").trim();
    if (!rawUrl) return;
    const creds = activeHostCreds || remoteProvider?.getHostCreds();
    if (!creds) return;
    const submitBtn = els.linkForm.querySelector("button[type='submit']");
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = "Cargando...";
    }
    try {
      await ensureRoomRegistered(creds);
      const data = await sendWebLinkToRoom(creds, rawUrl);
      if (els.linkInput) els.linkInput.value = "";
      await refreshRemoteMediaList();
      const target = remoteItems.find((it) => it.id === data.firstId) || remoteItems[0];
      if (target) await openMediaItem(target);
      ctx?.toast(`🌐 ${data.albumTitle || "Enlace"}: ${data.count || 0} elemento(s) listos`);
    } catch (err) {
      ctx?.toast(err.message || "No se pudo cargar el enlace");
    } finally {
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = "📺 Mostrar en pantalla";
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

  els.webOpenWinBtn?.addEventListener("click", () => {
    const url = els.webOpenWinBtn?.dataset?.webUrl || els.webUrlText?.textContent || "";
    if (!url) return;
    openWebPopupWindow(url);
    closeWebViewerModal();
  });
  els.webCopyBtn?.addEventListener("click", async () => {
    const url = els.webUrlText?.textContent || els.webOpenWinBtn?.dataset?.webUrl || "";
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      ctx?.toast("📋 Enlace copiado");
    } catch (_) {
      ctx?.toast(url);
    }
  });
  els.closeWebBtn?.addEventListener("click", closeWebViewerModal);
  els.webModal?.addEventListener("click", (e) => {
    if (e.target === els.webModal) closeWebViewerModal();
  });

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
    if (els.webModal && !els.webModal.classList.contains("hidden") && e.key === "Escape") {
      closeWebViewerModal();
      return;
    }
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
  const galleryBtn = document.getElementById("remoteMediaGalleryBtn");
  const camPhotoBtn = document.getElementById("remoteMediaCamPhotoBtn");
  const camVideoBtn = document.getElementById("remoteMediaCamVideoBtn");
  const linkForm = document.getElementById("remoteMediaLinkForm");
  const linkInput = document.getElementById("remoteMediaLinkInput");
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
      sentList.innerHTML = `<div class="subtitle" style="text-align:center;padding:12px;">Elige fotos o vídeos del móvil, o pega un enlace web arriba para mostrarlo en la pantalla.</div>`;
      return;
    }
    sentList.innerHTML = sentItems
      .map((it) => {
        const icon =
          it.kind === "photo" ? "📷" : it.kind === "video" ? "🎬" : it.kind === "web" ? "🌐" : "🎵";
        return `
          <div class="remote-media-sent-row" data-rm-show="${it.id}">
            <span class="remote-media-sent-ico">${icon}</span>
            <div style="min-width:0;flex:1;">
              <div style="font-weight:600;font-size:0.86rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escHtml(it.name)}</div>
              <div style="font-size:0.74rem;color:var(--text-muted);">${it.encrypted ? "🛡️ E2EE · " : ""}${formatFileSize(it.size)} · Toca para mostrar</div>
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

  async function uploadFilesToPairedScreen(files) {
    if (!files?.length) return;
    const creds = getCtrlCreds?.();
    if (!creds) {
      toast?.("No hay ninguna pantalla conectada");
      return;
    }

    const aesKey = await getImportedAesKey(creds.e2eKey || "");
    let uploadedOk = 0;

    for (let i = 0; i < files.length; i += 1) {
      if (uploadStatus) {
        uploadStatus.classList.remove("hidden");
        uploadStatus.textContent = `📤 Preparando ${i + 1}/${files.length}: ${files[i].name}...`;
      }
      const f = await maybeConvertHeicToJpeg(files[i]);
      const kind = inferKindFromMime(f.type, f.name);
      const useE2ee = Boolean(aesKey && f.size <= E2EE_MAX_BYTES);

      if (uploadStatus) {
        uploadStatus.classList.remove("hidden");
        uploadStatus.textContent = `${useE2ee ? "🛡️ Cifrando y subiendo" : "📤 Subiendo"} ${i + 1}/${files.length}: ${f.name}...`;
      }

      try {
        let bodyPayload = f._blob || f;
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

    if (uploadStatus) uploadStatus.classList.add("hidden");
    if (uploadedOk > 0) {
      toast?.(`✅ ${uploadedOk} archivo${uploadedOk === 1 ? "" : "s"} enviado${uploadedOk === 1 ? "" : "s"} a la pantalla`);
      await refreshSentList();
      if (sentItems[0]) {
        sendCmd?.("media_show", sentItems[0].id);
      }
    }
  }

  galleryBtn?.addEventListener("click", () => {
    triggerFreshFileInput({
      accept: "image/*,video/*",
      multiple: true,
      onFiles: (files) => uploadFilesToPairedScreen(files),
    });
  });
  camPhotoBtn?.addEventListener("click", () => {
    openLiveCamera({
      mode: "photo",
      onFiles: (files) => uploadFilesToPairedScreen(files),
      toast,
    });
  });
  camVideoBtn?.addEventListener("click", () => {
    openLiveCamera({
      mode: "video",
      onFiles: (files) => uploadFilesToPairedScreen(files),
      toast,
    });
  });

  linkForm?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const rawUrl = (linkInput?.value || "").trim();
    if (!rawUrl) return;
    const creds = getCtrlCreds?.();
    if (!creds) {
      toast?.("No hay ninguna pantalla conectada");
      return;
    }
    if (uploadStatus) {
      uploadStatus.classList.remove("hidden");
      uploadStatus.textContent = "🌐 Cargando enlace web en la pantalla...";
    }
    try {
      const data = await sendWebLinkToRoom(creds, rawUrl);
      if (linkInput) linkInput.value = "";
      await refreshSentList();
      const showId = data.firstId || sentItems[0]?.id;
      if (showId) sendCmd?.("media_show", showId);
      toast?.(`🌐 ${data.albumTitle || "Enlace"} enviado a la pantalla (${data.count || 0})`);
    } catch (err) {
      toast?.(err.message || "No se pudo abrir ese enlace");
    } finally {
      if (uploadStatus) uploadStatus.classList.add("hidden");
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
