import { playAudioTrack, playYouTube, syncActivePlaylistQueue, prewarmTracks } from "./player.js?v=10";
import {
  getEffectiveOwnerToken,
  getDisplayName,
  setDisplayName,
  getJoinedUnlistedIds,
  addJoinedUnlistedId,
  getAccessToken,
  recordSyncDeletion,
  clearSyncDeletion,
} from "./sync.js?v=3";
import { renderQrSvg } from "./mobile.js?v=3";

const PLAYLISTS_KEY = "playweb_playlists_v1";
const PLAYLISTS_VIEW_MODE_KEY = "playweb_playlists_view_v1";
const OWNED_PUBLIC_MIRROR_KEY = "playweb_owned_public_mirror_v1";
const PUBLIC_CACHE_KEY = "playweb_public_cache_v1";
const CLOUD_SEEN_IDS_KEY = "playweb_cloud_seen_ids_v1";

const VIS_HINTS = {
  private: "Solo visible en tus dispositivos.",
  unlisted: "Oculta del listado general: solo accede quien tenga el enlace o QR.",
  public: "Visible para todos los usuarios; solo tú puedes editarla.",
  shared: "Visible para todos y cualquiera puede añadir canciones.",
};

function getClientId() {
  return getEffectiveOwnerToken();
}

function getVisibility(pl) {
  if (pl.visibility === "shared" || pl.isShared) return "shared";
  if (pl.visibility === "unlisted" || pl.isUnlisted) return "unlisted";
  if (pl.visibility === "public" || pl.isPublic) return "public";
  return "private";
}

function canAddToPlaylist(pl) {
  if (!pl) return false;
  if (pl.isOwner) return true;
  const vis = getVisibility(pl);
  if (vis === "shared") return true;
  if (vis === "unlisted") return pl.allowCollab !== false;
  return false;
}

function renderVisBadge(vis, pl = null) {
  if (vis === "shared") {
    return `<span class="pl-vis-badge shared">🤝 Compartida</span>`;
  }
  if (vis === "unlisted") {
    const collab = !pl || pl.allowCollab !== false;
    return `<span class="pl-vis-badge unlisted">${collab ? "🔗 Solo enlace · Amigos+" : "🔗 Solo enlace"}</span>`;
  }
  if (vis === "public") {
    return `<span class="pl-vis-badge public">🌐 Pública</span>`;
  }
  return `<span class="pl-vis-badge private">🔒 Privada</span>`;
}

function loadStoredPlaylists() {
  try {
    const raw = localStorage.getItem(PLAYLISTS_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(parsed)) return [];
    return parsed.map((pl) => ({
      ...pl,
      visibility: "private",
      isPublic: false,
      isShared: false,
      isOwner: true,
      canAddItems: true,
    }));
  } catch {
    return [];
  }
}

function saveStoredPlaylists(list, notifySync = true) {
  try {
    const clean = list.map(({ isPublic, isShared, isOwner, canAddItems, visibility, ...rest }) => rest);
    localStorage.setItem(PLAYLISTS_KEY, JSON.stringify(clean));
    if (notifySync && ctx && typeof ctx.onLocalDataChanged === "function") {
      ctx.onLocalDataChanged();
    }
  } catch (_) {}
}

function loadOwnedPublicMirror() {
  try {
    const raw = localStorage.getItem(OWNED_PUBLIC_MIRROR_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveOwnedPublicMirror(list) {
  try {
    localStorage.setItem(OWNED_PUBLIC_MIRROR_KEY, JSON.stringify(list));
  } catch (_) {}
}

function upsertOwnedPublicMirror(pl) {
  if (!pl || !pl.id || !pl.isOwner) return;
  const vis = getVisibility(pl);
  if (vis === "private") return;
  const mirror = loadOwnedPublicMirror().filter((m) => m.id !== pl.id);
  mirror.unshift({
    id: pl.id,
    name: pl.name,
    description: pl.description || "",
    visibility: vis,
    createdAt: pl.createdAt || Math.floor(Date.now() / 1000),
    items: Array.isArray(pl.items) ? pl.items : [],
  });
  saveOwnedPublicMirror(mirror);
}

function removeOwnedPublicMirror(playlistId) {
  const mirror = loadOwnedPublicMirror().filter((m) => m.id !== playlistId);
  saveOwnedPublicMirror(mirror);
}

function loadCloudSeenIds() {
  try {
    const raw = localStorage.getItem(CLOUD_SEEN_IDS_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(parsed) ? parsed : []);
  } catch {
    return new Set();
  }
}

function saveCloudSeenIds(ids) {
  try {
    localStorage.setItem(CLOUD_SEEN_IDS_KEY, JSON.stringify(Array.from(ids || [])));
  } catch (_) {}
}

function makeShortId() {
  if (typeof crypto !== "undefined" && crypto.randomUUID) return crypto.randomUUID().slice(0, 8);
  return Math.random().toString(36).slice(2, 10);
}

let ctx = null;
let privatePlaylists = [];
let publicPlaylists = [];
let playlists = [];
let activeFilter = "all"; // "all" | "private" | "public" | "shared"
let playlistsViewMode = (() => {
  try {
    return localStorage.getItem(PLAYLISTS_VIEW_MODE_KEY) === "list" ? "list" : "grid";
  } catch {
    return "grid";
  }
})();
let newFormVisibility = "private";
let importYtVisibility = "private";
let aiPlaylistVisibility = "private";
let selectedPlaylistId = null;
let pendingShareUrl = "";
let pendingTrackForModal = null;
let inlineSearchQuery = "";
let inlineSearchResults = [];

const els = {
  countBadge: document.getElementById("playlistCountBadge"),
  syncStatus: document.getElementById("playlistsSyncStatus"),
  cloudAlert: document.getElementById("playlistsCloudAlert"),
  nicknameBtn: document.getElementById("myNicknameBtn"),
  nicknameLabel: document.getElementById("myNicknameLabel"),
  refreshBtn: document.getElementById("refreshPlaylistsBtn"),
  aiBtn: document.getElementById("aiPlaylistBtn"),
  aiPanel: document.getElementById("aiPlaylistPanel"),
  aiForm: document.getElementById("aiPlaylistForm"),
  aiPromptInput: document.getElementById("aiPlaylistPromptInput"),
  aiPromptChips: document.getElementById("aiPromptChips"),
  aiNameInput: document.getElementById("aiPlaylistNameInput"),
  aiCountSelect: document.getElementById("aiPlaylistCountSelect"),
  aiVisTabs: document.getElementById("aiPlaylistVisTabs"),
  aiSubmitBtn: document.getElementById("aiPlaylistSubmitBtn"),
  cancelAiBtn: document.getElementById("cancelAiPlaylistBtn"),
  importYtBtn: document.getElementById("importYtBtn"),
  importYtPanel: document.getElementById("importYtPanel"),
  importYtForm: document.getElementById("importYtForm"),
  importYtUrlInput: document.getElementById("importYtUrlInput"),
  importYtNameInput: document.getElementById("importYtNameInput"),
  importYtVisTabs: document.getElementById("importYtVisTabs"),
  importYtSubmitBtn: document.getElementById("importYtSubmitBtn"),
  cancelImportYtBtn: document.getElementById("cancelImportYtBtn"),
  newBtn: document.getElementById("newPlaylistBtn"),
  formPanel: document.getElementById("newPlaylistFormPanel"),
  form: document.getElementById("newPlaylistForm"),
  nameInput: document.getElementById("newPlaylistName"),
  descInput: document.getElementById("newPlaylistDesc"),
  visTabs: document.getElementById("newPlaylistVisTabs"),
  visHint: document.getElementById("newPlaylistVisHint"),
  collabRow: document.getElementById("newPlaylistCollabRow"),
  allowCollabCheck: document.getElementById("newPlaylistAllowCollab"),
  cancelBtn: document.getElementById("cancelNewPlaylistBtn"),
  toolbarRow: document.getElementById("playlistsToolbarRow"),
  filterTabs: document.getElementById("playlistsFilterTabs"),
  viewModeTabs: document.getElementById("playlistsViewModeTabs"),
  grid: document.getElementById("playlistsGrid"),
  detail: document.getElementById("playlistDetail"),

  // Modal compartir lista QR
  shareModal: document.getElementById("sharePlaylistModal"),
  closeShareModalBtn: document.getElementById("closeSharePlaylistModalBtn"),
  shareModalTitle: document.getElementById("sharePlaylistModalTitle"),
  shareModalDesc: document.getElementById("sharePlaylistModalDesc"),
  shareQrContainer: document.getElementById("sharePlaylistQrContainer"),
  shareUrlText: document.getElementById("sharePlaylistUrlText"),
  copyShareUrlBtn: document.getElementById("copySharePlaylistUrlBtn"),
  nativeShareBtn: document.getElementById("nativeSharePlaylistBtn"),

  // Modal añadir a lista
  modal: document.getElementById("addToPlaylistModal"),
  closeModalBtn: document.getElementById("closePlaylistModalBtn"),
  modalPreview: document.getElementById("modalTrackPreview"),
  modalList: document.getElementById("modalPlaylistList"),
  modalQuickForm: document.getElementById("modalQuickCreateForm"),
  modalQuickName: document.getElementById("modalQuickPlaylistName"),
};

function normalizeServerPlaylist(p) {
  const vis =
    p.visibility === "shared" || p.isShared
      ? "shared"
      : p.visibility === "unlisted" || p.isUnlisted
        ? "unlisted"
        : "public";
  const isOwner = Boolean(p.isOwner);
  const allowCollab = vis === "shared" ? true : vis === "unlisted" ? p.allowCollab !== false : false;
  return {
    ...p,
    visibility: vis,
    allowCollab,
    isPublic: vis === "public" || vis === "shared",
    isShared: vis === "shared",
    isUnlisted: vis === "unlisted",
    isOwner,
    canAddItems: Boolean(isOwner || allowCollab),
  };
}

function rebuildCombinedPlaylists() {
  const pubIds = new Set(publicPlaylists.map((p) => p.id));
  const uniquePrivate = privatePlaylists.filter((p) => !pubIds.has(p.id));
  playlists = [...uniquePrivate, ...publicPlaylists];
}

function syncNewFormVisibilityUI() {
  if (els.visTabs) {
    els.visTabs.querySelectorAll(".seg-btn").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.vis === newFormVisibility);
    });
  }
  if (els.visHint) {
    els.visHint.textContent = VIS_HINTS[newFormVisibility] || VIS_HINTS.private;
  }
  if (els.collabRow) {
    els.collabRow.classList.toggle("hidden", newFormVisibility !== "unlisted");
  }
}

let lastStorageMode = "";
let lastStorageError = "";
let lastIsEphemeral = false;
let lastServerVersion = 0;

function loadCachedPublicPlaylists() {
  try {
    const raw = localStorage.getItem(PUBLIC_CACHE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.map(normalizeServerPlaylist) : [];
  } catch {
    return [];
  }
}

function saveCachedPublicPlaylists(list) {
  try {
    localStorage.setItem(PUBLIC_CACHE_KEY, JSON.stringify(list));
  } catch (_) {}
}

function renderCloudAlertBanner() {
  if (!els.cloudAlert) return;
  const cachedRecoverables =
    publicPlaylists.length === 0
      ? loadCachedPublicPlaylists().filter((p) => p && p.id && p.name)
      : [];
  const needsCloudSetup = lastStorageMode === "local_file" && lastIsEphemeral;
  const hasErr = Boolean(lastStorageError);

  if (!needsCloudSetup && !hasErr && cachedRecoverables.length === 0) {
    els.cloudAlert.classList.add("hidden");
    els.cloudAlert.innerHTML = "";
    return;
  }

  els.cloudAlert.classList.remove("hidden");
  if (hasErr) {
    els.cloudAlert.innerHTML = `
      <div><strong>⚠️ Error en la persistencia en la nube:</strong> ${ctx.escapeHtml(lastStorageError)}</div>
      <div style="margin-top:6px;opacity:0.9;">Revisa tus variables de entorno en Render (si usas <code>GITHUB_TOKEN</code>, debe ser un Classic Token con permiso <code>gist</code>, o usa <code>FIREBASE_DB_URL</code> / <code>UPSTASH_REDIS_REST_URL</code>).</div>
    `;
    return;
  }

  const recoverBtnHtml = cachedRecoverables.length
    ? `<button type="button" class="btn-mini primary" id="recoverCachedPlaylistsBtn" style="flex-shrink:0;">📥 Recuperar ${cachedRecoverables.length} lista${cachedRecoverables.length === 1 ? "" : "s"} de este navegador</button>`
    : "";

  if (!needsCloudSetup && cachedRecoverables.length) {
    els.cloudAlert.innerHTML = `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;">
        <div><strong>💾 Listas detectadas en la caché de este navegador:</strong> el servidor está vacío, puedes volver a publicarlas ahora para que aparezcan en todos los dispositivos.</div>
        ${recoverBtnHtml}
      </div>
    `;
  } else {
    els.cloudAlert.innerHTML = `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;">
        <div>
          <strong>⚠️ Persistencia temporal activa en Render:</strong> las listas públicas/compartidas se borrarán al reiniciar la instancia si no configuras una nube gratuita.
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          ${recoverBtnHtml}
          <button type="button" class="btn-mini" id="toggleCloudSetupBtn" style="flex-shrink:0;">Cómo activarlo (1 min)</button>
        </div>
      </div>
      <div class="cloud-persistence-steps hidden" id="cloudSetupSteps">
        <ol>
          <li>Crea en GitHub un <strong>Personal Access Token (classic)</strong> marcando solo el permiso <code>gist</code> (o usa <strong>Firebase RTDB</strong> / <strong>Upstash Redis</strong>).</li>
          <li>En <strong>Render → tu servicio → Environment</strong>, añade <code>GITHUB_TOKEN</code> con ese valor y guarda.</li>
          <li>Al reiniciar, abre este dispositivo una vez para que suban automáticamente y serán permanentes en cualquier móvil, portátil o TV.</li>
        </ol>
      </div>
    `;
  }

  const toggleBtn = document.getElementById("toggleCloudSetupBtn");
  const stepsEl = document.getElementById("cloudSetupSteps");
  if (toggleBtn && stepsEl) {
    toggleBtn.onclick = () => stepsEl.classList.toggle("hidden");
  }
  const recoverBtn = document.getElementById("recoverCachedPlaylistsBtn");
  if (recoverBtn) {
    recoverBtn.onclick = async () => {
      recoverBtn.disabled = true;
      recoverBtn.textContent = "Subiendo...";
      let okCount = 0;
      for (const item of cachedRecoverables) {
        try {
          const saved = await apiPublishPlaylist(item, getVisibility(item));
          upsertOwnedPublicMirror(saved);
          okCount++;
        } catch (_) {}
      }
      await fetchPlaylists({ force: true });
      ctx.toast(okCount ? `✅ Recuperadas ${okCount} listas en el servidor` : "No se pudieron subir las listas");
    };
  }
}

function updateSyncStatusUI(errorMsg = "") {
  if (!els.syncStatus) return;
  if (errorMsg) {
    els.syncStatus.textContent = `⚠️ Error sincronizando listas con el servidor: ${errorMsg}`;
    renderCloudAlertBanner();
    return;
  }
  const serverCount = publicPlaylists.length;
  const modeLabel =
    lastStorageMode === "firebase"
      ? "Nube (Firebase · tiempo real)"
      : lastStorageMode === "github_gist"
        ? "Nube (GitHub Gist · tiempo real)"
        : lastStorageMode === "upstash"
          ? "Nube (Upstash Redis · tiempo real)"
          : lastIsEphemeral
            ? "Temporal en Render (sin nube configurada)"
            : "Archivo local";
  if (lastStorageError) {
    els.syncStatus.textContent = `⚠️ ${modeLabel} · ${lastStorageError}`;
  } else {
    els.syncStatus.textContent = `☁️ ${modeLabel} · ${serverCount} lista${serverCount === 1 ? "" : "s"} pública${serverCount === 1 ? "" : "s"}/compartida${serverCount === 1 ? "" : "s"}`;
  }
  renderCloudAlertBanner();
}

function updateNicknameUI() {
  if (!els.nicknameLabel) return;
  const nick = getDisplayName();
  els.nicknameLabel.textContent = nick ? nick : "Tu apodo";
}

function promptNicknameIfNeeded({ force = false } = {}) {
  const current = getDisplayName();
  if (!force && current) return current;
  const entered = prompt(
    "Tu apodo para que tus amigos sepan quién añadió cada canción (opcional):",
    current || ""
  );
  if (entered === null) return current;
  const saved = setDisplayName(entered);
  updateNicknameUI();
  if (ctx && typeof ctx.onLocalDataChanged === "function") {
    ctx.onLocalDataChanged();
  }
  if (saved) ctx?.toast?.(`👤 Apodo guardado: ${saved}`);
  return saved;
}

async function apiFetchPublicPlaylists(force = false) {
  const joinedIds = getJoinedUnlistedIds();
  const params = new URLSearchParams();
  params.set("_t", String(Date.now()));
  if (force) params.set("force", "1");
  if (joinedIds.length) params.set("ids", joinedIds.join(","));
  const res = await fetch(`/api/playlists/public?${params.toString()}`, {
    cache: "no-store",
    headers: { "X-Client-Id": getClientId() },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  lastStorageMode = data.storageMode || "";
  lastStorageError = data.storageError || "";
  lastIsEphemeral = Boolean(data.isEphemeral);
  if (typeof data.playlistsVersion === "number") {
    lastServerVersion = data.playlistsVersion;
  }
  const list = Array.isArray(data.playlists) ? data.playlists : [];
  return list.map(normalizeServerPlaylist);
}

async function apiFetchSinglePublicPlaylist(playlistId) {
  const res = await fetch(`/api/playlists/public/${encodeURIComponent(playlistId)}?_t=${Date.now()}`, {
    cache: "no-store",
    headers: { "X-Client-Id": getClientId() },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.playlist) throw new Error(data.error || `HTTP ${res.status}`);
  return normalizeServerPlaylist(data.playlist);
}

async function apiPublishPlaylist(pl, visibility = "public") {
  const ownerName = getDisplayName();
  const res = await fetch("/api/playlists/public", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Client-Id": getClientId(),
    },
    body: JSON.stringify({
      ownerToken: getClientId(),
      playlist: { ...pl, visibility, ownerName: pl.ownerName || ownerName },
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return normalizeServerPlaylist({ ...data.playlist, isOwner: true });
}

async function apiUpdatePublicPlaylist(pl) {
  const res = await fetch(`/api/playlists/public/${encodeURIComponent(pl.id)}`, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      "X-Client-Id": getClientId(),
    },
    body: JSON.stringify({
      ownerToken: getClientId(),
      playlist: pl,
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return normalizeServerPlaylist({ ...data.playlist, isOwner: true });
}

async function apiAddTrackToSharedPlaylist(playlistId, item) {
  const addedByName = getDisplayName();
  const res = await fetch(`/api/playlists/public/${encodeURIComponent(playlistId)}/items`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Client-Id": getClientId(),
    },
    body: JSON.stringify({
      ownerToken: getClientId(),
      addedByName,
      item: { ...item, addedByName },
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return normalizeServerPlaylist(data.playlist);
}

async function apiRemoveTrackFromSharedPlaylist(playlistId, itemId) {
  const res = await fetch(
    `/api/playlists/public/${encodeURIComponent(playlistId)}/items/${encodeURIComponent(itemId)}`,
    {
      method: "DELETE",
      headers: { "X-Client-Id": getClientId() },
    }
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return normalizeServerPlaylist(data.playlist);
}

async function apiDeletePublicPlaylist(playlistId) {
  const res = await fetch(`/api/playlists/public/${encodeURIComponent(playlistId)}`, {
    method: "DELETE",
    headers: { "X-Client-Id": getClientId() },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return true;
}

export async function initPlaylists(appCtx) {
  ctx = appCtx;
  updateNicknameUI();

  if (els.nicknameBtn) {
    els.nicknameBtn.addEventListener("click", () => {
      promptNicknameIfNeeded({ force: true });
    });
  }

  els.newBtn.addEventListener("click", () => {
    if (els.aiPanel) els.aiPanel.classList.add("hidden");
    if (els.importYtPanel) els.importYtPanel.classList.add("hidden");
    els.formPanel.classList.remove("hidden");
    els.nameInput.focus();
  });

  if (els.refreshBtn) {
    els.refreshBtn.addEventListener("click", async () => {
      await fetchPlaylists({ silent: false, force: true });
      ctx.toast("Listas sincronizadas con el servidor");
    });
  }

  // Crear lista automática con IA gratuita
  if (els.aiBtn && els.aiPanel) {
    els.aiBtn.addEventListener("click", () => {
      els.formPanel.classList.add("hidden");
      if (els.importYtPanel) els.importYtPanel.classList.add("hidden");
      els.aiPanel.classList.toggle("hidden");
      if (!els.aiPanel.classList.contains("hidden") && els.aiPromptInput) {
        els.aiPromptInput.focus();
      }
    });
  }
  if (els.cancelAiBtn && els.aiPanel) {
    els.cancelAiBtn.addEventListener("click", () => {
      els.aiPanel.classList.add("hidden");
      els.aiForm?.reset();
    });
  }
  if (els.aiPromptChips && els.aiPromptInput) {
    els.aiPromptChips.addEventListener("click", (e) => {
      const chip = e.target.closest("[data-prompt]");
      if (!chip) return;
      els.aiPromptInput.value = chip.dataset.prompt || "";
      els.aiPromptInput.focus();
    });
  }
  if (els.aiVisTabs) {
    els.aiVisTabs.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-vis]");
      if (!btn) return;
      aiPlaylistVisibility = btn.dataset.vis || "private";
      els.aiVisTabs.querySelectorAll(".seg-btn").forEach((b) => {
        b.classList.toggle("active", b === btn);
      });
    });
  }
  if (els.aiForm) {
    els.aiForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const prompt = (els.aiPromptInput?.value || "").trim();
      const customName = (els.aiNameInput?.value || "").trim();
      const count = parseInt(els.aiCountSelect?.value || "15", 10) || 15;
      if (!prompt) return;
      await generateAiPlaylistAsNew(prompt, customName, count, aiPlaylistVisibility);
    });
  }

  // Importar playlist desde YouTube
  if (els.importYtBtn && els.importYtPanel) {
    els.importYtBtn.addEventListener("click", () => {
      els.formPanel.classList.add("hidden");
      if (els.aiPanel) els.aiPanel.classList.add("hidden");
      els.importYtPanel.classList.toggle("hidden");
      if (!els.importYtPanel.classList.contains("hidden") && els.importYtUrlInput) {
        els.importYtUrlInput.focus();
      }
    });
  }
  if (els.cancelImportYtBtn && els.importYtPanel) {
    els.cancelImportYtBtn.addEventListener("click", () => {
      els.importYtPanel.classList.add("hidden");
      els.importYtForm?.reset();
    });
  }
  if (els.importYtVisTabs) {
    els.importYtVisTabs.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-vis]");
      if (!btn) return;
      importYtVisibility = btn.dataset.vis || "private";
      els.importYtVisTabs.querySelectorAll(".seg-btn").forEach((b) => {
        b.classList.toggle("active", b === btn);
      });
    });
  }
  if (els.importYtForm) {
    els.importYtForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const url = (els.importYtUrlInput?.value || "").trim();
      const customName = (els.importYtNameInput?.value || "").trim();
      if (!url) return;
      await importYoutubePlaylistAsNew(url, customName, importYtVisibility);
    });
  }

  // Modal compartir lista (QR + enlace)
  if (els.closeShareModalBtn && els.shareModal) {
    els.closeShareModalBtn.addEventListener("click", () => els.shareModal.classList.add("hidden"));
    els.shareModal.addEventListener("click", (e) => {
      if (e.target === els.shareModal) els.shareModal.classList.add("hidden");
    });
  }
  if (els.copyShareUrlBtn) {
    els.copyShareUrlBtn.addEventListener("click", async () => {
      if (!pendingShareUrl) return;
      try {
        await navigator.clipboard.writeText(pendingShareUrl);
        ctx.toast("Enlace de la lista copiado");
      } catch {
        ctx.toast(pendingShareUrl);
      }
    });
  }
  if (els.nativeShareBtn) {
    els.nativeShareBtn.addEventListener("click", async () => {
      if (!pendingShareUrl || !navigator.share) return;
      try {
        await navigator.share({
          title: els.shareModalTitle?.textContent || "Lista PlayWeb",
          url: pendingShareUrl,
        });
      } catch (_) {}
    });
  }

  if (els.visTabs) {
    els.visTabs.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-vis]");
      if (!btn) return;
      newFormVisibility = btn.dataset.vis || "private";
      syncNewFormVisibilityUI();
    });
    syncNewFormVisibilityUI();
  }

  els.cancelBtn.addEventListener("click", () => {
    els.formPanel.classList.add("hidden");
    els.form.reset();
    newFormVisibility = "private";
    syncNewFormVisibilityUI();
  });

  els.form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const name = els.nameInput.value.trim();
    const description = els.descInput.value.trim();
    const visibility = newFormVisibility;
    const allowCollab = visibility === "shared" ? true : visibility === "unlisted" ? els.allowCollabCheck?.checked !== false : false;
    if (!name) return;
    const created = await createPlaylist(name, description, visibility, [], { allowCollab });
    els.form.reset();
    if (els.allowCollabCheck) els.allowCollabCheck.checked = true;
    newFormVisibility = "private";
    syncNewFormVisibilityUI();
    els.formPanel.classList.add("hidden");
    if (created) {
      selectedPlaylistId = created.id;
      inlineSearchQuery = "";
      inlineSearchResults = [];
      renderPlaylists();
    }
  });

  if (els.filterTabs) {
    els.filterTabs.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-filter]");
      if (!btn) return;
      activeFilter = btn.dataset.filter || "all";
      els.filterTabs.querySelectorAll(".seg-btn").forEach((b) => {
        b.classList.toggle("active", b === btn);
      });
      renderPlaylists();
    });
  }

  if (els.viewModeTabs) {
    const syncViewModeBtns = () => {
      els.viewModeTabs.querySelectorAll("[data-layout]").forEach((b) => {
        b.classList.toggle("active", b.dataset.layout === playlistsViewMode);
      });
    };
    syncViewModeBtns();
    els.viewModeTabs.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-layout]");
      if (!btn) return;
      playlistsViewMode = btn.dataset.layout === "list" ? "list" : "grid";
      try { localStorage.setItem(PLAYLISTS_VIEW_MODE_KEY, playlistsViewMode); } catch (_) {}
      syncViewModeBtns();
      renderPlaylists();
    });
  }

  // Modal events
  els.closeModalBtn.addEventListener("click", closeAddToPlaylistModal);
  els.modal.addEventListener("click", (e) => {
    if (e.target === els.modal) closeAddToPlaylistModal();
  });

  els.modalQuickForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const name = els.modalQuickName.value.trim();
    if (!name || !pendingTrackForModal) return;
    const pl = await createPlaylist(name, "", "private");
    if (pl) {
      await addTrackToPlaylist(pl.id, pendingTrackForModal);
      els.modalQuickName.value = "";
      closeAddToPlaylistModal();
    }
  });

  // Mostrar al instante las listas guardadas en caché local mientras el servidor despierta
  privatePlaylists = loadStoredPlaylists();
  publicPlaylists = loadCachedPublicPlaylists();
  rebuildCombinedPlaylists();
  updateBadge();
  renderPlaylists();

  const ok = await fetchPlaylists({ force: true });
  if (!ok && publicPlaylists.length === 0) {
    // Reintento rápido por si el servidor estaba despertando en Render
    setTimeout(() => {
      fetchPlaylists({ silent: true, force: true });
    }, 2500);
  }
  startAutoSync();
}

let isSyncingPlaylists = false;
let autoSyncStarted = false;
let playlistStream = null;
let playlistBroadcast = null;
let sseConnected = false;

function notifyPlaylistsUpdated({ broadcast = true } = {}) {
  window.dispatchEvent(new CustomEvent("playweb:playlists-updated"));
  if (broadcast && playlistBroadcast) {
    try {
      playlistBroadcast.postMessage({ type: "updated", ts: Date.now() });
    } catch (_) {}
  }
}

function connectPlaylistsStream() {
  if (typeof EventSource === "undefined") return;
  if (playlistStream) {
    try { playlistStream.close(); } catch (_) {}
    playlistStream = null;
  }
  try {
    const tok = getAccessToken();
    const streamUrl = tok
      ? `/api/playlists/stream?accessToken=${encodeURIComponent(tok)}`
      : "/api/playlists/stream";
    const es = new EventSource(streamUrl);
    playlistStream = es;
    es.onopen = () => {
      sseConnected = true;
    };
    es.addEventListener("playlists_version", (ev) => {
      try {
        const data = JSON.parse(ev.data || "{}");
        const ver = Number(data.version || 0);
        if (ver && ver !== lastServerVersion) {
          lastServerVersion = ver;
          fetchPlaylists({ silent: true, fromSync: true, force: true });
        }
      } catch (_) {}
    });
    es.onerror = () => {
      sseConnected = false;
      if (es.readyState === EventSource.CLOSED) {
        playlistStream = null;
        setTimeout(() => {
          if (document.visibilityState === "visible") connectPlaylistsStream();
        }, 4000);
      }
    };
  } catch (_) {
    sseConnected = false;
  }
}

function startAutoSync() {
  if (autoSyncStarted) return;
  autoSyncStarted = true;

  if (typeof BroadcastChannel !== "undefined") {
    try {
      playlistBroadcast = new BroadcastChannel("playweb_playlists_v1");
      playlistBroadcast.onmessage = () => {
        fetchPlaylists({ silent: true, fromSync: true, force: true });
      };
    } catch (_) {}
  }

  connectPlaylistsStream();

  const runSilentSync = (force = true) => {
    if (document.visibilityState !== "visible") return;
    fetchPlaylists({ silent: true, fromSync: true, force });
  };

  let tick = 0;
  setInterval(() => {
    tick++;
    // Con SSE abierto validamos nube cada 12s; sin SSE cada 4s
    if (sseConnected && tick % 3 !== 0) return;
    runSilentSync(true);
    if (!sseConnected && !playlistStream) connectPlaylistsStream();
  }, 4000);

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      runSilentSync(true);
      if (!playlistStream) connectPlaylistsStream();
    }
  });
  window.addEventListener("focus", () => runSilentSync(true));
}

function isUserTypingInDetail() {
  const active = document.activeElement;
  if (!active || !els.detail || els.detail.classList.contains("hidden")) return false;
  if (!els.detail.contains(active)) return false;
  const tag = (active.tagName || "").toUpperCase();
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

function buildSongListHtml(pl) {
  const items = pl.items || [];
  const activeKey = ctx.getActiveFavKey();
  const vis = getVisibility(pl);
  const canEdit = Boolean(pl.isOwner);
  const canAdd = canAddToPlaylist(pl);
  const showAddedBy = vis === "shared" || (vis === "unlisted" && pl.allowCollab !== false);
  if (!items.length) {
    return `<div class="empty-state"><h3>Esta lista aún no tiene canciones</h3><p>${canAdd ? `Usa el buscador de arriba para añadir canciones directamente a <strong>${ctx.escapeHtml(pl.name)}</strong>.` : "El autor todavía no ha añadido canciones a esta lista."}</p></div>`;
  }
  return items
    .map((t, idx) => {
      const isPlaying = activeKey === `music:${t.videoId}`;
      const canRemoveThis = Boolean(canEdit || t.canRemove || t.addedByMine);
      const addedByLabel = showAddedBy && t.addedByName ? ` · añadida por ${t.addedByName}` : "";
      return `
        <div class="song-row ${isPlaying ? "playing" : ""}" data-idx="${idx}" ${canEdit ? 'draggable="true"' : ""}>
          <div class="song-main">
            <span class="song-num">${isPlaying ? "▶" : idx + 1}</span>
            <div class="song-cover">
              ${t.thumbnail ? `<img src="${ctx.escapeHtml(t.thumbnail)}" alt="" loading="lazy"/>` : "🎵"}
            </div>
            <div class="song-meta">
              <div class="song-title">${ctx.escapeHtml(t.title)}</div>
              <div class="song-artist">${ctx.escapeHtml(t.channel || "Música")}${t.duration ? ` · ${ctx.escapeHtml(t.duration)}` : ""}${ctx.escapeHtml(addedByLabel)}</div>
            </div>
          </div>
          <div class="song-actions">
            <button class="btn-mini primary" data-action="audio">▶ Audio</button>
            <button class="btn-mini" data-action="video" title="Abrir vídeo">🎬</button>
            ${
              canEdit
                ? `
                  <button class="btn-mini" data-action="up" title="Subir posición" ${idx === 0 ? "disabled" : ""}>↑</button>
                  <button class="btn-mini" data-action="down" title="Bajar posición" ${idx === items.length - 1 ? "disabled" : ""}>↓</button>
                  <button class="btn-mini" data-action="remove" title="Quitar de la lista">✕</button>
                `
                : canRemoveThis
                  ? `<button class="btn-mini" data-action="remove" title="Quitar canción que añadiste">✕</button>`
                  : ""
            }
          </div>
        </div>
      `;
    })
    .join("");
}

export async function fetchPlaylists({ silent = false, fromSync = false, force = false } = {}) {
  if (fromSync && isSyncingPlaylists) return false;
  isSyncingPlaylists = true;
  try {
    const prevSnapshot = JSON.stringify(playlists);
    privatePlaylists = loadStoredPlaylists();
    let fetchErrMsg = "";
    try {
      const prevCachedList = loadCachedPublicPlaylists();
      publicPlaylists = await apiFetchPublicPlaylists(force);
      const serverIds = new Set(publicPlaylists.map((p) => p.id));
      for (const pl of publicPlaylists) {
        if (pl.isOwner) upsertOwnedPublicMirror(pl);
      }

      if (!lastStorageError) {
        if (lastStorageMode === "local_file") {
          const missingOwned = loadOwnedPublicMirror().filter((m) => m.id && !serverIds.has(m.id));
          for (const m of missingOwned) {
            try {
              const restored = await apiPublishPlaylist(m, m.visibility || "public");
              publicPlaylists.unshift(restored);
              serverIds.add(restored.id);
              upsertOwnedPublicMirror(restored);
            } catch (_) {}
          }
        } else if (lastStorageMode) {
          // Subir listas locales propias aún no migradas a la nube y limpiar solo las que sí existieron en nube y se borraron
          const seenOnCloud = loadCloudSeenIds();
          const ownedMirror = loadOwnedPublicMirror();
          const toMigrate = ownedMirror.filter((m) => m.id && !serverIds.has(m.id) && !seenOnCloud.has(m.id));
          for (const m of toMigrate) {
            try {
              const restored = await apiPublishPlaylist(m, m.visibility || "public");
              publicPlaylists.unshift(restored);
              serverIds.add(restored.id);
              upsertOwnedPublicMirror(restored);
            } catch (_) {}
          }
          const cleanedMirror = loadOwnedPublicMirror().filter((m) => serverIds.has(m.id) || !seenOnCloud.has(m.id));
          saveOwnedPublicMirror(cleanedMirror);
          saveCloudSeenIds(serverIds);
        }
      }
      if (publicPlaylists.length > 0 || prevCachedList.length === 0) {
        saveCachedPublicPlaylists(publicPlaylists);
      }
    } catch (err) {
      fetchErrMsg = err?.message || String(err);
      if (!silent) {
        console.warn("[Playlists] No se pudieron cargar listas públicas:", err);
      }
    }
    updateSyncStatusUI(fetchErrMsg);
    rebuildCombinedPlaylists();

    // Sincronizar la cola de reproducción activa sin interrumpir la canción que suena
    for (const pl of playlists) {
      syncActivePlaylistQueue(pl.id, pl.items || []);
    }

    const changed = JSON.stringify(playlists) !== prevSnapshot;
    if (silent && !changed) return false;

    updateBadge();

    // Si el detalle de la misma lista ya está abierto, actualizar su contenido sin cerrar paneles ni perder foco/scroll
    const currentPl = selectedPlaylistId ? playlists.find((p) => p.id === selectedPlaylistId) : null;
    if (
      currentPl &&
      els.detail &&
      !els.detail.classList.contains("hidden") &&
      els.detail.dataset.playlistId === currentPl.id &&
      els.detail.dataset.canEdit === String(Boolean(currentPl.isOwner)) &&
      patchOpenPlaylistDetailDom(currentPl)
    ) {
      // Parcheado en sitio sin perder estado ni scroll
    } else if (selectedPlaylistId && isUserTypingInDetail()) {
      const songListEl = document.getElementById("plSongList");
      const playAllBtn = document.getElementById("plPlayAllBtn");
      if (currentPl && songListEl) {
        songListEl.innerHTML = buildSongListHtml(currentPl);
        if (playAllBtn) playAllBtn.disabled = !(currentPl.items && currentPl.items.length);
      }
    } else {
      renderPlaylists();
    }

    if (els.modal && !els.modal.classList.contains("hidden")) {
      renderModalList();
    }
    if (changed) {
      notifyPlaylistsUpdated({ broadcast: false });
    }
    return changed;
  } finally {
    isSyncingPlaylists = false;
  }
}

function updateBadge() {
  if (els.countBadge) {
    els.countBadge.textContent = String(playlists.length);
  }
}

function buildSharePlaylistUrl(playlistId) {
  return `${window.location.origin}${window.location.pathname}?view=playlists&playlist=${encodeURIComponent(playlistId)}`;
}

function openSharePlaylistModal(pl) {
  if (!els.shareModal || !pl) return;
  const vis = getVisibility(pl);
  const url = buildSharePlaylistUrl(pl.id);
  pendingShareUrl = url;
  if (els.shareModalTitle) {
    els.shareModalTitle.textContent = `📲 Compartir "${pl.name}"`;
  }
  if (els.shareModalDesc) {
    if (vis === "shared") {
      els.shareModalDesc.textContent =
        "Modo Fiesta (Pública): cualquiera que escanee este QR podrá escuchar esta lista y añadir canciones desde su móvil.";
    } else if (vis === "unlisted") {
      els.shareModalDesc.textContent =
        pl.allowCollab !== false
          ? "Solo con enlace (Amigos): oculta del listado general. Quienes tengan este QR/enlace pueden escucharla y añadir canciones."
          : "Solo con enlace: oculta del listado general. Quienes tengan este QR/enlace podrán abrirla y escucharla.";
    } else {
      els.shareModalDesc.textContent =
        "Escanea este código QR o envía el enlace para abrir y escuchar esta lista pública en otro dispositivo.";
    }
  }
  if (els.shareUrlText) {
    els.shareUrlText.textContent = url;
  }
  if (els.shareQrContainer) {
    try {
      els.shareQrContainer.innerHTML = renderQrSvg(url, 220);
    } catch {
      els.shareQrContainer.innerHTML = `<div style="padding:14px;color:#090b10;font-size:0.82rem;">Usa el enlace de abajo para compartir esta lista.</div>`;
    }
  }
  if (els.nativeShareBtn) {
    els.nativeShareBtn.classList.toggle("hidden", typeof navigator.share !== "function");
  }
  els.shareModal.classList.remove("hidden");
}

export async function openPlaylistById(playlistId) {
  if (!playlistId) return false;
  await fetchPlaylists({ force: true });
  let target = playlists.find((p) => p.id === playlistId);
  if (!target) {
    try {
      target = await apiFetchSinglePublicPlaylist(playlistId);
      if (target) {
        if (getVisibility(target) === "unlisted" && !target.isOwner) {
          addJoinedUnlistedId(target.id);
          if (ctx && typeof ctx.onLocalDataChanged === "function") {
            ctx.onLocalDataChanged();
          }
        }
        publicPlaylists = [target, ...publicPlaylists.filter((p) => p.id !== target.id)];
        saveCachedPublicPlaylists(publicPlaylists);
        rebuildCombinedPlaylists();
        updateBadge();
      }
    } catch (_) {}
  } else if (getVisibility(target) === "unlisted" && !target.isOwner) {
    addJoinedUnlistedId(target.id);
  }
  if (!target) {
    ctx.toast("Lista compartida no encontrada o aún no disponible");
    return false;
  }
  selectedPlaylistId = target.id;
  inlineSearchQuery = "";
  inlineSearchResults = [];
  renderPlaylists();
  return true;
}

async function generateAiPlaylistAsNew(prompt, customName, count, visibility) {
  if (els.aiSubmitBtn) {
    els.aiSubmitBtn.disabled = true;
    els.aiSubmitBtn.textContent = "🤖 Creando lista con IA...";
  }
  ctx.toast("✨ La IA está eligiendo canciones...");
  try {
    const res = await fetch("/api/playlists/generate-ai", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt, count }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) throw new Error(data.error || `HTTP ${res.status}`);

    const plName = customName || data.title || prompt.slice(0, 48);
    const created = await createPlaylist(plName, data.description || prompt, visibility, data.items);
    if (created) {
      els.aiForm?.reset();
      els.aiPanel?.classList.add("hidden");
      selectedPlaylistId = created.id;
      inlineSearchQuery = "";
      inlineSearchResults = [];
      renderPlaylists();
      ctx.toast(`✨ Lista "${created.name}" creada (${data.items.length} canciones · ${data.provider || "IA"})`);
    }
  } catch (err) {
    ctx.toast(`Error creando lista con IA: ${err.message}`);
  } finally {
    if (els.aiSubmitBtn) {
      els.aiSubmitBtn.disabled = false;
      els.aiSubmitBtn.textContent = "✨ Generar lista gratis";
    }
  }
}

async function importYoutubePlaylistAsNew(url, customName, visibility) {
  if (els.importYtSubmitBtn) {
    els.importYtSubmitBtn.disabled = true;
    els.importYtSubmitBtn.textContent = "Importando...";
  }
  try {
    const res = await fetch("/api/playlists/import-youtube", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) throw new Error(data.error || `HTTP ${res.status}`);

    const plName = customName || data.title || "Lista importada";
    const created = await createPlaylist(plName, `Importada de YouTube (${data.items.length} canciones)`, visibility, data.items);
    if (created) {
      els.importYtForm?.reset();
      els.importYtPanel?.classList.add("hidden");
      selectedPlaylistId = created.id;
      renderPlaylists();
      ctx.toast(`📥 Importadas ${data.items.length} canciones en "${created.name}"`);
    }
  } catch (err) {
    ctx.toast(`Error importando lista: ${err.message}`);
  } finally {
    if (els.importYtSubmitBtn) {
      els.importYtSubmitBtn.disabled = false;
      els.importYtSubmitBtn.textContent = "📥 Importar canciones";
    }
  }
}

async function importYoutubeIntoExistingPlaylist(playlistId, url) {
  const target = playlists.find((p) => p.id === playlistId);
  if (!target) return;
  const vis = getVisibility(target);
  const canAdd = canAddToPlaylist(target);
  if (!canAdd) {
    ctx.toast("No tienes permisos para añadir canciones a esta lista");
    return;
  }
  ctx.toast("Importando canciones de YouTube...");
  const res = await fetch("/api/playlists/import-youtube", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.ok) throw new Error(data.error || `HTTP ${res.status}`);

  const imported = data.items || [];
  let addedCount = 0;

  if (vis === "private") {
    if (!Array.isArray(target.items)) target.items = [];
    for (const item of imported) {
      if (!target.items.some((i) => i.videoId && i.videoId === item.videoId)) {
        target.items.push(item);
        addedCount++;
      }
    }
    saveStoredPlaylists(privatePlaylists);
    rebuildCombinedPlaylists();
    syncActivePlaylistQueue(target.id, target.items);
    updateBadge();
    renderPlaylists();
  } else if (target.isOwner) {
    if (!Array.isArray(target.items)) target.items = [];
    for (const item of imported) {
      if (!target.items.some((i) => i.videoId && i.videoId === item.videoId)) {
        target.items.push(item);
        addedCount++;
      }
    }
    await persistOwnedPlaylist(target);
    updateBadge();
    renderPlaylists();
  } else {
    // Lista compartida donde somos colaboradores: añadir pista a pista vía /items
    const existingIds = new Set((target.items || []).map((i) => i.videoId));
    for (const item of imported) {
      if (item.videoId && existingIds.has(item.videoId)) continue;
      const saved = await apiAddTrackToSharedPlaylist(target.id, item);
      const idx = publicPlaylists.findIndex((p) => p.id === target.id);
      if (idx >= 0) publicPlaylists[idx] = saved;
      existingIds.add(item.videoId);
      addedCount++;
    }
    rebuildCombinedPlaylists();
    syncActivePlaylistQueue(target.id, (playlists.find((p) => p.id === target.id) || target).items || []);
    updateBadge();
    renderPlaylists();
  }

  ctx.toast(`📥 Añadidas ${addedCount} canciones nuevas a "${target.name}"`);
}

async function createPlaylist(name, description, visibility = "private", initialItems = [], { allowCollab = true } = {}) {
  const cleanName = (name || "").trim();
  if (!cleanName) {
    ctx.toast("El nombre de la lista es obligatorio.");
    return null;
  }
  const vis =
    visibility === "shared"
      ? "shared"
      : visibility === "unlisted"
        ? "unlisted"
        : visibility === "public"
          ? "public"
          : "private";
  const nowSec = Math.floor(Date.now() / 1000);
  const basePl = {
    id: makeShortId(),
    name: cleanName,
    description: (description || "").trim(),
    ownerName: getDisplayName(),
    allowCollab: vis === "shared" ? true : vis === "unlisted" ? Boolean(allowCollab) : false,
    createdAt: nowSec,
    updatedAt: nowSec,
    items: Array.isArray(initialItems) ? initialItems : [],
  };

  if (vis !== "private") {
    try {
      const saved = await apiPublishPlaylist(basePl, vis);
      publicPlaylists.unshift(saved);
      upsertOwnedPublicMirror(saved);
      saveCachedPublicPlaylists(publicPlaylists);
      rebuildCombinedPlaylists();
      updateSyncStatusUI();
      updateBadge();
      renderPlaylists();
      notifyPlaylistsUpdated();
      ctx.toast(
        vis === "shared"
          ? `🤝 Lista compartida "${cleanName}" creada`
          : vis === "unlisted"
            ? `🔗 Lista solo enlace "${cleanName}" creada`
            : `🌐 Lista pública "${cleanName}" creada`
      );
      return saved;
    } catch (err) {
      ctx.toast(`No se pudo crear en el servidor: ${err.message}`);
      return null;
    }
  }

  const pl = {
    ...basePl,
    visibility: "private",
    isPublic: false,
    isShared: false,
    isUnlisted: false,
    isOwner: true,
    canAddItems: true,
  };
  clearSyncDeletion("privatePlaylists", pl.id);
  privatePlaylists.unshift(pl);
  saveStoredPlaylists(privatePlaylists);
  rebuildCombinedPlaylists();
  updateBadge();
  renderPlaylists();
  ctx.toast(`🔒 Lista privada "${cleanName}" creada`);
  return pl;
}

async function setPlaylistVisibility(playlistId, nextVis, nextAllowCollab = null) {
  const target = playlists.find((p) => p.id === playlistId);
  if (!target) return;
  if (!target.isOwner) {
    ctx.toast("Solo el creador puede cambiar la visibilidad de esta lista.");
    return;
  }
  const currentVis = getVisibility(target);
  const curCollab = Boolean(target.allowCollab);
  const wantedCollab = nextAllowCollab !== null ? Boolean(nextAllowCollab) : (nextVis === "unlisted" ? (currentVis === "unlisted" ? curCollab : true) : nextVis === "shared");
  if (currentVis === nextVis && (nextVis !== "unlisted" || curCollab === wantedCollab)) return;

  if (currentVis === "private" && nextVis !== "private") {
    try {
      const saved = await apiPublishPlaylist({ ...target, allowCollab: wantedCollab }, nextVis);
      recordSyncDeletion("privatePlaylists", target.id);
      privatePlaylists = privatePlaylists.filter((p) => p.id !== target.id);
      saveStoredPlaylists(privatePlaylists);
      publicPlaylists = [saved, ...publicPlaylists.filter((p) => p.id !== saved.id)];
      upsertOwnedPublicMirror(saved);
      saveCachedPublicPlaylists(publicPlaylists);
      if (selectedPlaylistId === target.id) selectedPlaylistId = saved.id;
      rebuildCombinedPlaylists();
      updateSyncStatusUI();
      updateBadge();
      renderPlaylists();
      notifyPlaylistsUpdated();
      ctx.toast(
        nextVis === "shared"
          ? `🤝 "${saved.name}" ahora es compartida (cualquiera puede añadir canciones)`
          : nextVis === "unlisted"
            ? `🔗 "${saved.name}" ahora es solo con enlace`
            : `🌐 "${saved.name}" ahora es pública`
      );
    } catch (err) {
      ctx.toast(`No se pudo cambiar la visibilidad: ${err.message}`);
      renderPlaylists();
    }
    return;
  }

  if (currentVis !== "private" && nextVis === "private") {
    try {
      await apiDeletePublicPlaylist(target.id);
      removeOwnedPublicMirror(target.id);
      publicPlaylists = publicPlaylists.filter((p) => p.id !== target.id);
      saveCachedPublicPlaylists(publicPlaylists);
      const localCopy = {
        ...target,
        visibility: "private",
        isPublic: false,
        isShared: false,
        isUnlisted: false,
        isOwner: true,
        canAddItems: true,
        updatedAt: Math.floor(Date.now() / 1000),
      };
      clearSyncDeletion("privatePlaylists", localCopy.id);
      privatePlaylists = [localCopy, ...privatePlaylists.filter((p) => p.id !== localCopy.id)];
      saveStoredPlaylists(privatePlaylists);
      rebuildCombinedPlaylists();
      updateSyncStatusUI();
      updateBadge();
      renderPlaylists();
      notifyPlaylistsUpdated();
      ctx.toast(`🔒 "${target.name}" ahora es privada`);
    } catch (err) {
      ctx.toast(`No se pudo hacer privada: ${err.message}`);
      renderPlaylists();
    }
    return;
  }

  // Cambio entre pública <-> solo enlace <-> compartida en el servidor
  try {
    const saved = await apiUpdatePublicPlaylist({ ...target, visibility: nextVis, allowCollab: wantedCollab });
    const idx = publicPlaylists.findIndex((p) => p.id === target.id);
    if (idx >= 0) publicPlaylists[idx] = saved;
    upsertOwnedPublicMirror(saved);
    saveCachedPublicPlaylists(publicPlaylists);
    rebuildCombinedPlaylists();
    updateSyncStatusUI();
    renderPlaylists();
    notifyPlaylistsUpdated();
    ctx.toast(
      nextVis === "shared"
        ? `🤝 "${saved.name}" ahora es compartida (cualquiera puede añadir canciones)`
        : nextVis === "unlisted"
          ? `🔗 "${saved.name}" ahora es solo con enlace${saved.allowCollab ? " (amigos añaden)" : ""}`
          : `🌐 "${saved.name}" ahora es pública (solo tú puedes editarla)`
    );
  } catch (err) {
    ctx.toast(`No se pudo actualizar la visibilidad: ${err.message}`);
    renderPlaylists();
  }
}

async function duplicatePublicPlaylist(playlistId) {
  const source = playlists.find((p) => p.id === playlistId);
  if (!source) return;
  const nowSec = Math.floor(Date.now() / 1000);
  const copy = {
    id: makeShortId(),
    name: `${source.name} (copia)`,
    description: source.description || "",
    createdAt: nowSec,
    updatedAt: nowSec,
    items: (source.items || []).map((i) => ({ ...i })),
    visibility: "private",
    isPublic: false,
    isShared: false,
    isUnlisted: false,
    isOwner: true,
    canAddItems: true,
  };
  clearSyncDeletion("privatePlaylists", copy.id);
  privatePlaylists.unshift(copy);
  saveStoredPlaylists(privatePlaylists);
  rebuildCombinedPlaylists();
  updateBadge();
  selectedPlaylistId = copy.id;
  renderPlaylists();
  ctx.toast(`Copia privada "${copy.name}" guardada`);
}

async function persistOwnedPlaylist(target) {
  if (getVisibility(target) === "private") {
    target.updatedAt = Math.floor(Date.now() / 1000);
    saveStoredPlaylists(privatePlaylists);
    rebuildCombinedPlaylists();
    syncActivePlaylistQueue(target.id, target.items || []);
    return true;
  }
  try {
    const saved = await apiUpdatePublicPlaylist(target);
    const idx = publicPlaylists.findIndex((p) => p.id === target.id);
    if (idx >= 0) publicPlaylists[idx] = saved;
    upsertOwnedPublicMirror(saved);
    saveCachedPublicPlaylists(publicPlaylists);
    rebuildCombinedPlaylists();
    syncActivePlaylistQueue(saved.id, saved.items || []);
    notifyPlaylistsUpdated();
    return true;
  } catch (err) {
    ctx.toast(`Error actualizando lista: ${err.message}`);
    await fetchPlaylists({ silent: true });
    return false;
  }
}

async function addTrackToPlaylist(playlistId, track) {
  const target = playlists.find((p) => p.id === playlistId);
  if (!target) {
    ctx.toast("Lista no encontrada");
    return;
  }
  const vis = getVisibility(target);
  const canAdd = canAddToPlaylist(target);
  if (!canAdd) {
    ctx.toast("Solo el creador puede añadir canciones a esta lista");
    return;
  }

  const nick = getDisplayName();
  const item = {
    id: track.videoId || track.id || makeShortId(),
    videoId: track.videoId || "",
    title: (track.title || track.name || "Sin título").trim(),
    channel: (track.channel || track.subtitle || "").trim(),
    duration: track.duration || "",
    thumbnail: track.thumbnail || track.logo || "",
    audioOnly: track.audioOnly !== undefined ? Boolean(track.audioOnly) : true,
    addedByName: nick,
    addedAt: Math.floor(Date.now() / 1000),
  };

  if (vis !== "private") {
    try {
      const saved = await apiAddTrackToSharedPlaylist(target.id, item);
      const idx = publicPlaylists.findIndex((p) => p.id === target.id);
      if (idx >= 0) publicPlaylists[idx] = saved;
      saveCachedPublicPlaylists(publicPlaylists);
      rebuildCombinedPlaylists();
      syncActivePlaylistQueue(saved.id, saved.items || []);
      updateBadge();
      renderPlaylists();
      notifyPlaylistsUpdated();
      ctx.toast(`Añadida a "${saved.name}"`);
    } catch (err) {
      ctx.toast(`No se pudo añadir: ${err.message}`);
    }
    return;
  }

  if (!Array.isArray(target.items)) target.items = [];
  if (!target.items.some((i) => i.videoId && i.videoId === item.videoId)) {
    target.items.push(item);
  }
  target.updatedAt = Math.floor(Date.now() / 1000);
  saveStoredPlaylists(privatePlaylists);
  rebuildCombinedPlaylists();
  syncActivePlaylistQueue(target.id, target.items || []);
  updateBadge();
  renderPlaylists();
  ctx.toast(`Añadida a "${target.name}"`);
}

async function removeTrackFromPlaylist(playlistId, itemId) {
  const target = playlists.find((p) => p.id === playlistId);
  if (!target) return;
  const track = (target.items || []).find((i) => i.id === itemId || i.videoId === itemId);
  if (!target.isOwner) {
    if (!track || (!track.canRemove && !track.addedByMine)) return;
    try {
      const saved = await apiRemoveTrackFromSharedPlaylist(target.id, itemId);
      const idx = publicPlaylists.findIndex((p) => p.id === target.id);
      if (idx >= 0) publicPlaylists[idx] = saved;
      saveCachedPublicPlaylists(publicPlaylists);
      rebuildCombinedPlaylists();
      syncActivePlaylistQueue(saved.id, saved.items || []);
      updateBadge();
      renderPlaylists();
      notifyPlaylistsUpdated();
      ctx.toast("Canción eliminada de la lista");
    } catch (err) {
      ctx.toast(`No se pudo eliminar: ${err.message}`);
    }
    return;
  }
  target.items = (target.items || []).filter((i) => i.id !== itemId && i.videoId !== itemId);
  const ok = await persistOwnedPlaylist(target);
  if (ok) {
    updateBadge();
    renderPlaylists();
    ctx.toast("Pista eliminada de la lista");
  }
}

async function deletePlaylist(playlistId) {
  const target = playlists.find((p) => p.id === playlistId);
  if (!target || !target.isOwner) return;

  if (getVisibility(target) !== "private") {
    try {
      await apiDeletePublicPlaylist(playlistId);
      removeOwnedPublicMirror(playlistId);
      publicPlaylists = publicPlaylists.filter((p) => p.id !== playlistId);
      saveCachedPublicPlaylists(publicPlaylists);
      updateSyncStatusUI();
    } catch (err) {
      ctx.toast(`No se pudo eliminar la lista: ${err.message}`);
      return;
    }
  } else {
    recordSyncDeletion("privatePlaylists", playlistId);
    privatePlaylists = privatePlaylists.filter((p) => p.id !== playlistId);
    saveStoredPlaylists(privatePlaylists);
  }

  if (selectedPlaylistId === playlistId) selectedPlaylistId = null;
  rebuildCombinedPlaylists();
  updateBadge();
  renderPlaylists();
  notifyPlaylistsUpdated();
  ctx.toast("Lista eliminada");
}

async function renamePlaylist(playlistId, name, description) {
  const target = playlists.find((p) => p.id === playlistId);
  if (!target || !target.isOwner) return false;
  const cleanName = (name || "").trim();
  if (!cleanName) {
    ctx.toast("El nombre no puede estar vacío");
    return false;
  }
  target.name = cleanName;
  target.description = (description || "").trim();
  const ok = await persistOwnedPlaylist(target);
  if (ok) {
    updateBadge();
    renderPlaylists();
    ctx.toast(`Lista renombrada a "${cleanName}"`);
  }
  return ok;
}

async function reorderPlaylistItem(playlistId, fromIndex, toIndex) {
  const pl = playlists.find((p) => p.id === playlistId);
  if (!pl || !pl.items || !pl.isOwner) return;
  if (fromIndex < 0 || toIndex < 0 || fromIndex >= pl.items.length || toIndex >= pl.items.length || fromIndex === toIndex) return;

  const moved = pl.items.splice(fromIndex, 1)[0];
  pl.items.splice(toIndex, 0, moved);
  const ok = await persistOwnedPlaylist(pl);
  if (ok) {
    renderPlaylists();
  }
}

export async function openAddToPlaylistModal(track) {
  pendingTrackForModal = track;
  els.modalPreview.textContent = `${track.title || track.name}${track.channel ? ` · ${track.channel}` : ""}`;
  els.modalList.innerHTML = `<div style="font-size:0.85rem;color:var(--text-muted);padding:8px 0;">Cargando listas...</div>`;
  els.modal.classList.remove("hidden");
  await fetchPlaylists();
  renderModalList();
}

function closeAddToPlaylistModal() {
  pendingTrackForModal = null;
  els.modal.classList.add("hidden");
}

function renderModalList() {
  const addable = playlists.filter((pl) => canAddToPlaylist(pl));
  if (!addable.length) {
    els.modalList.innerHTML = `<div style="font-size:0.85rem;color:var(--text-muted);padding:8px 0;">Aún no tienes listas propias ni compartidas disponibles. Crea la primera abajo:</div>`;
    return;
  }

  els.modalList.innerHTML = addable
    .map((pl) => {
      const vis = getVisibility(pl);
      return `
        <div class="modal-playlist-item" data-id="${ctx.escapeHtml(pl.id)}">
          <div style="min-width:0;flex:1;">
            <strong>🎶 ${ctx.escapeHtml(pl.name)} ${renderVisBadge(vis, pl)}</strong>
            <div style="font-size:0.76rem;color:var(--text-muted);">${(pl.items || []).length} pista${(pl.items || []).length === 1 ? "" : "s"}</div>
          </div>
          <span style="color:var(--accent, #6366f1);font-size:0.82rem;font-weight:600;flex-shrink:0;margin-left:8px;">+ Añadir</span>
        </div>
      `;
    })
    .join("");

  els.modalList.onclick = async (e) => {
    const row = e.target.closest(".modal-playlist-item");
    if (!row || !pendingTrackForModal) return;
    await addTrackToPlaylist(row.dataset.id, pendingTrackForModal);
    closeAddToPlaylistModal();
  };
}

export function getAllPlaylists() {
  return playlists.slice();
}

function setInPlaylistDetailMode(isOpen) {
  const view = document.getElementById("view-playlists");
  if (view) {
    view.classList.toggle("in-playlist-detail", Boolean(isOpen));
  }
  if (typeof window.__playwebSyncStickyOffsets === "function") {
    requestAnimationFrame(() => window.__playwebSyncStickyOffsets());
  }
}

export function renderPlaylists() {
  if (!ctx) return;

  if (selectedPlaylistId) {
    const pl = playlists.find((p) => p.id === selectedPlaylistId);
    if (pl) {
      if (els.toolbarRow) els.toolbarRow.classList.add("hidden");
      if (els.filterTabs) els.filterTabs.classList.add("hidden");
      renderPlaylistDetail(pl);
      return;
    }
    selectedPlaylistId = null;
  }

  setInPlaylistDetailMode(false);
  if (els.toolbarRow) els.toolbarRow.classList.remove("hidden");
  if (els.filterTabs) els.filterTabs.classList.remove("hidden");
  els.detail.classList.add("hidden");
  els.grid.classList.remove("hidden");
  els.grid.classList.toggle("playlists-list-view", playlistsViewMode === "list");

  const filtered = playlists.filter((pl) => {
    const vis = getVisibility(pl);
    if (activeFilter === "all") return true;
    return vis === activeFilter;
  });

  if (!filtered.length) {
    const emptyMap = {
      public: `<h3>No hay listas públicas todavía</h3><p>Crea una lista y márcala como <strong>🌐 Pública</strong> para que todos puedan escucharla.</p>`,
      unlisted: `<h3>No tienes listas solo con enlace</h3><p>Crea una lista <strong>🔗 Solo enlace</strong> para compartirla en privado con tus amigos por QR o enlace.</p>`,
      shared: `<h3>No hay listas compartidas todavía</h3><p>Crea una lista como <strong>🤝 Compartida</strong> para que cualquiera pueda añadir canciones.</p>`,
      private: `<h3>No tienes listas privadas</h3><p>Pulsa <strong>+ Nueva Lista</strong> para crear una lista privada en este dispositivo.</p>`,
      all: `<h3>Aún no hay listas de reproducción</h3><p>Pulsa <strong>+ Nueva Lista</strong> o añade cualquier canción desde el buscador de <strong>Vídeos y Música</strong>.</p>`,
    };
    els.grid.innerHTML = `<div class="empty-state">${emptyMap[activeFilter] || emptyMap.all}</div>`;
    return;
  }

  els.grid.innerHTML = filtered
    .map((pl) => {
      const items = pl.items || [];
      const cover = items[0]?.thumbnail || "";
      const vis = getVisibility(pl);
      return `
        <div class="media-card playlist-card" data-id="${ctx.escapeHtml(pl.id)}">
          <div class="card-top">
            <div class="station-avatar" style="background:linear-gradient(135deg,#6366f1,#ec4899);">
              ${cover ? `<img src="${ctx.escapeHtml(cover)}" style="object-fit:cover;padding:0;" alt="" onerror="this.remove()"/>` : "🎶"}
            </div>
            <div style="min-width:0;flex:1;">
              <div class="card-title">${ctx.escapeHtml(pl.name)}</div>
              <div class="card-sub pl-card-sub-row">
                <span>${items.length} canción${items.length === 1 ? "" : "es"}</span>
                ${renderVisBadge(vis, pl)}
              </div>
            </div>
          </div>
          ${pl.description ? `<div class="card-desc">${ctx.escapeHtml(pl.description)}</div>` : ""}
          <div class="pl-card-footer">
            <div class="pl-card-actions-main">
              <button class="btn-mini primary" data-action="play">▶ Escuchar</button>
              <button class="btn-mini" data-action="open">Ver pistas</button>
              ${vis !== "private" ? `<button class="btn-mini btn-icon-mini" data-action="share" title="Compartir enlace / QR">📲</button>` : ""}
              ${!pl.isOwner ? `<button class="btn-mini btn-icon-mini" data-action="duplicate" title="Guardar copia privada">📋</button>` : ""}
            </div>
            ${
              pl.isOwner
                ? `
                  <div class="pl-card-actions-owner">
                    <select class="vis-select vis-${vis}" data-action="vis-select" title="Cambiar visibilidad de la lista">
                      <option value="private" ${vis === "private" ? "selected" : ""}>🔒 Privada</option>
                      <option value="unlisted" ${vis === "unlisted" ? "selected" : ""}>🔗 Solo enlace</option>
                      <option value="public" ${vis === "public" ? "selected" : ""}>🌐 Pública</option>
                      <option value="shared" ${vis === "shared" ? "selected" : ""}>🤝 Compartida</option>
                    </select>
                    <button class="btn-mini btn-icon-mini" data-action="rename" title="Cambiar nombre">✏️</button>
                    <button class="btn-mini btn-icon-mini" data-action="delete" title="Eliminar lista">🗑</button>
                  </div>
                `
                : ""
            }
          </div>
        </div>
      `;
    })
    .join("");

  els.grid.onchange = (e) => {
    const sel = e.target.closest('select[data-action="vis-select"]');
    if (!sel) return;
    e.stopPropagation();
    const card = sel.closest(".media-card");
    if (!card) return;
    setPlaylistVisibility(card.dataset.id, sel.value);
  };

  els.grid.onclick = (e) => {
    if (e.target.closest('select[data-action="vis-select"]')) {
      e.stopPropagation();
      return;
    }
    const card = e.target.closest(".media-card");
    if (!card) return;
    const pl = playlists.find((p) => p.id === card.dataset.id);
    if (!pl) return;

    const actionBtn = e.target.closest("[data-action]");
    const action = actionBtn ? actionBtn.dataset.action : "open";

    if (action === "share") {
      e.stopPropagation();
      openSharePlaylistModal(pl);
      return;
    }

    if (action === "duplicate") {
      e.stopPropagation();
      duplicatePublicPlaylist(pl.id);
      return;
    }

    if (action === "rename") {
      e.stopPropagation();
      const newName = prompt("Nuevo nombre para la lista:", pl.name);
      if (newName && newName.trim() && newName.trim() !== pl.name) {
        renamePlaylist(pl.id, newName.trim(), pl.description || "");
      }
      return;
    }

    if (action === "delete") {
      e.stopPropagation();
      if (confirm(`¿Eliminar la lista "${pl.name}"?`)) {
        deletePlaylist(pl.id);
      }
      return;
    }

    if (action === "play") {
      e.stopPropagation();
      if (!pl.items || !pl.items.length) {
        ctx.toast("Esta lista está vacía. Añade canciones desde el buscador.");
        return;
      }
      playAudioTrack(pl.items[0], pl.items, 0, pl.id);
      return;
    }

    selectedPlaylistId = pl.id;
    inlineSearchQuery = "";
    inlineSearchResults = [];
    renderPlaylistDetail(pl);
    window.scrollTo({ top: 0 });
  };
}

function exportPlaylistAsM3u(pl) {
  const items = pl?.items || [];
  if (!items.length) {
    ctx.toast("La lista está vacía");
    return;
  }
  const lines = ["#EXTM3U", `#PLAYLIST:${pl.name || "PlayWeb"}`];
  for (const t of items) {
    const label = [t.channel || "Música", t.title || "Pista"].filter(Boolean).join(" - ");
    lines.push(`#EXTINF:-1,${label}`);
    lines.push(`https://www.youtube.com/watch?v=${encodeURIComponent(t.videoId || "")}`);
  }
  const blob = new Blob([lines.join("\n") + "\n"], { type: "audio/x-mpegurl;charset=utf-8" });
  const a = document.createElement("a");
  const safeName = String(pl.name || "playlist").replace(/[^a-z0-9\-_]+/gi, "_").slice(0, 60) || "playlist";
  a.href = URL.createObjectURL(blob);
  a.download = `${safeName}.m3u`;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(a.href);
    a.remove();
  }, 1000);
  ctx.toast(`⬇ Exportada "${pl.name}.m3u"`);
}

function formatVisSubtitle(pl, vis, itemsLen) {
  const label =
    vis === "shared"
      ? "Lista compartida"
      : vis === "unlisted"
        ? pl.allowCollab !== false
          ? "Solo con enlace (amigos añaden)"
          : "Solo con enlace"
        : vis === "public"
          ? "Lista pública"
          : "Lista privada";
  const byOwner = !pl.isOwner && pl.ownerName ? ` · de ${pl.ownerName}` : "";
  return pl.description || `${itemsLen} pista${itemsLen === 1 ? "" : "s"} · ${label}${byOwner}`;
}

function patchOpenPlaylistDetailDom(pl) {
  const titleEl = document.getElementById("plDetailTitle");
  const subEl = document.getElementById("plDetailSubtitle");
  const playAllBtn = document.getElementById("plPlayAllBtn");
  const songListEl = document.getElementById("plSongList");
  if (!titleEl || !subEl || !songListEl) return false;

  const items = pl.items || [];
  const vis = getVisibility(pl);
  titleEl.innerHTML = `🎶 ${ctx.escapeHtml(pl.name)} ${renderVisBadge(vis, pl)}`;
  subEl.textContent = formatVisSubtitle(pl, vis, items.length);
  if (playAllBtn) playAllBtn.disabled = items.length === 0;
  songListEl.innerHTML = buildSongListHtml(pl);
  const filterInput = document.getElementById("plTrackFilterInput");
  if (filterInput && filterInput.value.trim()) {
    const q = filterInput.value.trim().toLowerCase();
    songListEl.querySelectorAll(".song-row").forEach((row) => {
      const text = (row.textContent || "").toLowerCase();
      row.style.display = text.includes(q) ? "" : "none";
    });
  }
  return true;
}

function renderPlaylistDetail(pl) {
  els.grid.classList.add("hidden");
  els.detail.classList.remove("hidden");
  setInPlaylistDetailMode(true);
  const items = pl.items || [];
  if (items.length) {
    prewarmTracks(items.slice(0, 3));
  }
  const existingIds = new Set(items.map((i) => i.videoId));
  const vis = getVisibility(pl);
  const canEdit = Boolean(pl.isOwner);
  const canAdd = canAddToPlaylist(pl);
  els.detail.dataset.playlistId = pl.id;
  els.detail.dataset.canEdit = String(canEdit);

  els.detail.innerHTML = `
    <div class="playlist-hero">
      <div style="min-width:0;">
        <h2 id="plDetailTitle">🎶 ${ctx.escapeHtml(pl.name)} ${renderVisBadge(vis, pl)}</h2>
        <p class="subtitle" id="plDetailSubtitle">${ctx.escapeHtml(formatVisSubtitle(pl, vis, items.length))}</p>
        ${
          canEdit && vis === "unlisted"
            ? `<label class="inline-check-row" style="margin-top:6px;">
                <input type="checkbox" id="plDetailCollabCheck" ${pl.allowCollab !== false ? "checked" : ""} />
                <span>🤝 Permitir que amigos con el enlace añadan canciones</span>
              </label>`
            : ""
        }
      </div>
      <div class="playlist-hero-actions">
        <button class="btn btn-primary" id="plPlayAllBtn" ${items.length ? "" : "disabled"}>▶ Reproducir</button>
        ${canAdd ? `<button class="btn ${items.length ? "btn-secondary" : "btn-primary"}" id="plToggleAddBtn">➕ Añadir</button>` : ""}
        ${vis !== "private" ? `<button class="btn btn-secondary" id="plShareBtn" title="Enlace directo y código QR">📲 Compartir</button>` : ""}
        ${
          canEdit
            ? `
              <div class="segmented visibility-segmented" id="plDetailVisTabs" title="Cambiar visibilidad">
                <button type="button" class="seg-btn ${vis === "private" ? "active" : ""}" data-vis="private">🔒 Privada</button>
                <button type="button" class="seg-btn ${vis === "unlisted" ? "active" : ""}" data-vis="unlisted">🔗 Solo enlace</button>
                <button type="button" class="seg-btn ${vis === "public" ? "active" : ""}" data-vis="public">🌐 Pública</button>
                <button type="button" class="seg-btn ${vis === "shared" ? "active" : ""}" data-vis="shared">🤝 Compartida</button>
              </div>
              <button class="btn btn-secondary" id="plRenameBtn">✏️ Renombrar</button>
              <button class="btn btn-secondary" id="plDuplicateLocalBtn" title="Duplicar como nueva lista">📋 Duplicar</button>
              <button class="btn btn-danger" id="plDeleteBtn">🗑</button>
            `
            : `<button class="btn btn-secondary" id="plCopyPrivateBtn">📋 Guardar copia</button>`
        }
        ${items.length ? `<button class="btn btn-secondary" id="plExportM3uBtn" title="Exportar lista en formato M3U">⬇ .m3u</button>` : ""}
        <button class="btn btn-secondary" id="plBackBtn">← Todas</button>
      </div>
    </div>

    ${
      canEdit
        ? `
          <div class="card-panel hidden" id="plRenamePanel" style="margin-bottom:16px;padding:14px;">
            <form id="plRenameForm" class="iptv-form" style="margin-top:0;">
              <div class="form-grid-2">
                <div class="form-row">
                  <label>Nuevo nombre de la lista</label>
                  <input type="text" id="plRenameNameInput" value="${ctx.escapeHtml(pl.name)}" required />
                </div>
                <div class="form-row">
                  <label>Descripción (opcional)</label>
                  <input type="text" id="plRenameDescInput" value="${ctx.escapeHtml(pl.description || "")}" placeholder="Descripción de la lista..." />
                </div>
              </div>
              <div class="form-actions">
                <button type="submit" class="btn btn-primary">Guardar cambios</button>
                <button type="button" class="btn btn-secondary" id="plRenameCancelBtn">Cancelar</button>
              </div>
            </form>
          </div>
        `
        : ""
    }

    ${
      canAdd
        ? `
          <div class="card-panel ${items.length && !inlineSearchQuery && !inlineSearchResults.length ? "hidden" : ""}" id="plAddPanel" style="margin-bottom:18px;padding:16px;">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:10px;">
              <div style="font-weight:700;font-size:0.95rem;">
                ➕ Añadir canciones
                ${!canEdit && (vis === "shared" || vis === "unlisted") ? `<span class="pl-vis-badge shared" style="margin-left:6px;">Colaborativa</span>` : ""}
              </div>
              <button type="button" class="btn-mini" id="plToggleInlineYtImportBtn" style="flex:0 0 auto;">📥 Importar YouTube</button>
            </div>
            <form id="plInlineYtImportForm" class="search-hero-bar hidden" style="margin-bottom:12px;">
              <input
                type="text"
                id="plInlineYtImportInput"
                class="input-search"
                style="max-width:none;flex:1;"
                placeholder="Enlace de playlist de YouTube..."
              />
              <button type="submit" class="btn btn-secondary" id="plInlineYtImportSubmitBtn">Importar todo</button>
            </form>
            <form id="plInlineSearchForm" class="search-hero-bar" style="margin-bottom:${inlineSearchResults.length ? "14px" : "0"};">
              <input
                type="text"
                id="plInlineSearchInput"
                class="input-search"
                style="max-width:none;flex:1;"
                value="${ctx.escapeHtml(inlineSearchQuery)}"
                placeholder="Buscar canción o artista para añadir..."
              />
              <button type="submit" class="btn btn-primary">Buscar</button>
            </form>
            <div id="plInlineResults" class="song-list">
              ${
                inlineSearchResults.length
                  ? inlineSearchResults
                      .slice(0, 10)
                      .map((r, rIdx) => {
                        const already = existingIds.has(r.videoId);
                        return `
                          <div class="song-row" data-ridx="${rIdx}">
                            <div class="song-main">
                              <div class="song-cover">
                                <img src="${ctx.escapeHtml(r.thumbnail)}" alt="" loading="lazy" />
                              </div>
                              <div class="song-meta">
                                <div class="song-title">${ctx.escapeHtml(r.title)}</div>
                                <div class="song-artist">${ctx.escapeHtml(r.channel)} · ${ctx.escapeHtml(r.duration)}</div>
                              </div>
                            </div>
                            <div class="song-actions">
                              <button class="btn-mini" data-raction="preview" title="Escuchar solo audio">▶</button>
                              <button class="btn-mini ${already ? "" : "primary"}" data-raction="add" ${already ? "disabled" : ""}>
                                ${already ? "✓ Añadida" : "+ Añadir"}
                              </button>
                            </div>
                          </div>
                        `;
                      })
                      .join("")
                  : ""
              }
            </div>
          </div>
        `
        : ""
    }

    ${
      items.length >= 6
        ? `<div class="pl-inline-tools">
            <input type="search" id="plTrackFilterInput" class="input-search" style="max-width:340px;" placeholder="🔎 Filtrar canciones en esta lista..." />
          </div>`
        : ""
    }

    <div class="song-list" id="plSongList">
      ${buildSongListHtml(pl)}
    </div>
  `;

  const detailCollabCheck = document.getElementById("plDetailCollabCheck");
  if (detailCollabCheck) {
    detailCollabCheck.onchange = () => {
      setPlaylistVisibility(pl.id, "unlisted", detailCollabCheck.checked);
    };
  }

  document.getElementById("plBackBtn").onclick = () => {
    selectedPlaylistId = null;
    inlineSearchQuery = "";
    inlineSearchResults = [];
    renderPlaylists();
  };

  const shareBtn = document.getElementById("plShareBtn");
  if (shareBtn) {
    shareBtn.onclick = () => openSharePlaylistModal(pl);
  }

  const detailVisTabs = document.getElementById("plDetailVisTabs");
  if (detailVisTabs) {
    detailVisTabs.onclick = (e) => {
      const btn = e.target.closest("[data-vis]");
      if (!btn) return;
      setPlaylistVisibility(pl.id, btn.dataset.vis);
    };
  }

  const copyPrivateBtn = document.getElementById("plCopyPrivateBtn");
  if (copyPrivateBtn) {
    copyPrivateBtn.onclick = () => duplicatePublicPlaylist(pl.id);
  }
  const dupLocalBtn = document.getElementById("plDuplicateLocalBtn");
  if (dupLocalBtn) {
    dupLocalBtn.onclick = () => duplicatePublicPlaylist(pl.id);
  }
  const exportM3uBtn = document.getElementById("plExportM3uBtn");
  if (exportM3uBtn) {
    exportM3uBtn.onclick = () => {
      const latestPl = playlists.find((p) => p.id === pl.id) || pl;
      exportPlaylistAsM3u(latestPl);
    };
  }
  const trackFilterInput = document.getElementById("plTrackFilterInput");
  if (trackFilterInput) {
    trackFilterInput.oninput = () => {
      const q = trackFilterInput.value.trim().toLowerCase();
      document.querySelectorAll("#plSongList .song-row").forEach((row) => {
        const text = (row.textContent || "").toLowerCase();
        row.style.display = !q || text.includes(q) ? "" : "none";
      });
    };
  }

  const renameBtn = document.getElementById("plRenameBtn");
  const renamePanel = document.getElementById("plRenamePanel");
  const renameForm = document.getElementById("plRenameForm");
  const renameCancelBtn = document.getElementById("plRenameCancelBtn");
  const renameNameInput = document.getElementById("plRenameNameInput");
  const renameDescInput = document.getElementById("plRenameDescInput");

  if (renameBtn && renamePanel) {
    renameBtn.onclick = () => {
      renamePanel.classList.toggle("hidden");
      if (!renamePanel.classList.contains("hidden") && renameNameInput) {
        renameNameInput.focus();
        renameNameInput.select();
      }
    };
  }
  if (renameCancelBtn && renamePanel) {
    renameCancelBtn.onclick = () => renamePanel.classList.add("hidden");
  }
  if (renameForm) {
    renameForm.onsubmit = async (e) => {
      e.preventDefault();
      const newName = (renameNameInput?.value || "").trim();
      const newDesc = (renameDescInput?.value || "").trim();
      if (!newName) return;
      const ok = await renamePlaylist(pl.id, newName, newDesc);
      if (ok && renamePanel) renamePanel.classList.add("hidden");
    };
  }

  const deleteBtn = document.getElementById("plDeleteBtn");
  if (deleteBtn) {
    deleteBtn.onclick = () => {
      if (confirm(`¿Eliminar la lista "${pl.name}"?`)) {
        deletePlaylist(pl.id);
      }
    };
  }

  const playAllBtn = document.getElementById("plPlayAllBtn");
  if (playAllBtn) {
    playAllBtn.onclick = () => {
      const latestPl = playlists.find((p) => p.id === pl.id) || pl;
      const latestItems = latestPl.items || [];
      if (latestItems.length) playAudioTrack(latestItems[0], latestItems, 0, latestPl.id);
    };
  }

  const toggleAddBtn = document.getElementById("plToggleAddBtn");
  const addPanel = document.getElementById("plAddPanel");
  const addSearchInput = document.getElementById("plInlineSearchInput");
  if (toggleAddBtn && addPanel) {
    toggleAddBtn.onclick = () => {
      addPanel.classList.toggle("hidden");
      if (!addPanel.classList.contains("hidden")) {
        addPanel.scrollIntoView({ behavior: "smooth", block: "nearest" });
        if (addSearchInput) addSearchInput.focus();
      }
    };
  }

  // Importador rápido de playlist YouTube dentro del detalle de la lista
  const inlineYtToggle = document.getElementById("plToggleInlineYtImportBtn");
  const inlineYtForm = document.getElementById("plInlineYtImportForm");
  const inlineYtInput = document.getElementById("plInlineYtImportInput");
  const inlineYtSubmit = document.getElementById("plInlineYtImportSubmitBtn");
  if (inlineYtToggle && inlineYtForm) {
    inlineYtToggle.onclick = () => {
      inlineYtForm.classList.toggle("hidden");
      if (!inlineYtForm.classList.contains("hidden") && inlineYtInput) inlineYtInput.focus();
    };
  }
  if (inlineYtForm && inlineYtInput) {
    inlineYtForm.onsubmit = async (e) => {
      e.preventDefault();
      const url = inlineYtInput.value.trim();
      if (!url) return;
      if (inlineYtSubmit) {
        inlineYtSubmit.disabled = true;
        inlineYtSubmit.textContent = "Importando...";
      }
      try {
        await importYoutubeIntoExistingPlaylist(pl.id, url);
        inlineYtInput.value = "";
        inlineYtForm.classList.add("hidden");
      } catch (err) {
        ctx.toast(`Error importando lista: ${err.message}`);
      } finally {
        if (inlineYtSubmit) {
          inlineYtSubmit.disabled = false;
          inlineYtSubmit.textContent = "Importar todo";
        }
      }
    };
  }

  // Buscador integrado dentro de la lista (propietario o lista compartida)
  const inlineForm = document.getElementById("plInlineSearchForm");
  const inlineInput = document.getElementById("plInlineSearchInput");
  const inlineResultsEl = document.getElementById("plInlineResults");

  if (inlineForm && inlineInput && inlineResultsEl) {
    inlineForm.onsubmit = async (e) => {
      e.preventDefault();
      const q = inlineInput.value.trim();
      if (!q) return;
      inlineSearchQuery = q;
      inlineResultsEl.innerHTML = `<div style="padding:12px;color:var(--text-muted);font-size:0.86rem;">Buscando canciones para "${ctx.escapeHtml(q)}"...</div>`;
      try {
        const res = await fetch(`/api/search?q=${encodeURIComponent(q)}&mode=music`);
        const data = await res.json();
        inlineSearchResults = data.results || [];
        renderPlaylistDetail(pl);
      } catch (err) {
        inlineResultsEl.innerHTML = `<div style="padding:12px;color:var(--danger, #ef4444);font-size:0.86rem;">Error buscando: ${ctx.escapeHtml(err.message)}</div>`;
      }
    };

    inlineResultsEl.onclick = async (e) => {
      const row = e.target.closest(".song-row");
      if (!row) return;
      const track = inlineSearchResults[parseInt(row.dataset.ridx, 10)];
      if (!track) return;
      const actionEl = e.target.closest("[data-raction]");
      const action = actionEl ? actionEl.dataset.raction : "add";

      if (action === "preview") {
        e.stopPropagation();
        playAudioTrack(track, inlineSearchResults, parseInt(row.dataset.ridx, 10));
        return;
      }

      await addTrackToPlaylist(pl.id, { ...track, audioOnly: true });
    };
  }

  const songList = document.getElementById("plSongList");
  songList.onclick = (e) => {
    const row = e.target.closest(".song-row");
    if (!row) return;
    const latestPl = playlists.find((p) => p.id === pl.id) || pl;
    const latestItems = latestPl.items || [];
    const idx = parseInt(row.dataset.idx, 10);
    const track = latestItems[idx];
    if (!track) return;

    const actionEl = e.target.closest("[data-action]");
    const action = actionEl ? actionEl.dataset.action : "audio";

    if (action === "up" && canEdit) {
      e.stopPropagation();
      reorderPlaylistItem(latestPl.id, idx, idx - 1);
      return;
    }

    if (action === "down" && canEdit) {
      e.stopPropagation();
      reorderPlaylistItem(latestPl.id, idx, idx + 1);
      return;
    }

    if (action === "remove" && (canEdit || track.canRemove || track.addedByMine)) {
      e.stopPropagation();
      removeTrackFromPlaylist(latestPl.id, track.id || track.videoId);
      return;
    }

    if (action === "video") {
      e.stopPropagation();
      playYouTube(track);
      return;
    }

    playAudioTrack(track, latestItems, idx, latestPl.id);
  };

  // Arrastrar y soltar (escritorio) para reordenar pistas
  if (canEdit) {
    let dragFromIdx = null;
    songList.ondragstart = (e) => {
      const row = e.target.closest(".song-row");
      if (!row) return;
      dragFromIdx = parseInt(row.dataset.idx, 10);
      row.style.opacity = "0.5";
      if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
    };
    songList.ondragend = (e) => {
      const row = e.target.closest(".song-row");
      if (row) row.style.opacity = "";
      dragFromIdx = null;
    };
    songList.ondragover = (e) => {
      if (dragFromIdx === null) return;
      e.preventDefault();
    };
    songList.ondrop = (e) => {
      if (dragFromIdx === null) return;
      e.preventDefault();
      const row = e.target.closest(".song-row");
      if (!row) return;
      const toIdx = parseInt(row.dataset.idx, 10);
      const fromIdx = dragFromIdx;
      dragFromIdx = null;
      if (Number.isFinite(fromIdx) && Number.isFinite(toIdx) && fromIdx !== toIdx) {
        reorderPlaylistItem(pl.id, fromIdx, toIdx);
      }
    };
  }
}
