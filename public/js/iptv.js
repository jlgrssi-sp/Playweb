import { playVideo, isEpisodeWatched } from "./player.js?v=10";
import { renderEpgHtml } from "./tv.js?v=8";
import { renderQrSvg } from "./mobile.js?v=3";
import {
  getEffectiveOwnerToken,
  deriveLookupId,
  encryptJsonWithSecret,
  decryptJsonWithSecret,
  recordSyncDeletion,
  clearSyncDeletion,
} from "./sync.js?v=3";

const IPTV_PROFILES_KEY = "playweb_iptv_profiles_v1";
const iptvEpgMap = new Map(); // stream_id -> { now, next }
let iptvEpgInFlight = false;

function loadStoredProfiles() {
  try {
    const raw = localStorage.getItem(IPTV_PROFILES_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveStoredProfiles(list) {
  try {
    localStorage.setItem(IPTV_PROFILES_KEY, JSON.stringify(list));
    if (ctx && typeof ctx.onLocalDataChanged === "function") {
      ctx.onLocalDataChanged();
    }
  } catch (_) {}
}

function detectIptvUrl(fullUrl) {
  let raw = (fullUrl || "").trim();
  if (!/^https?:\/\//i.test(raw)) raw = "http://" + raw;
  try {
    const u = new URL(raw);
    const baseUrl = `${u.protocol}//${u.host}`;
    const user = u.searchParams.get("username") || u.searchParams.get("user");
    const pwd = u.searchParams.get("password") || u.searchParams.get("pass");
    if (user && pwd) {
      return { mode: "xtream", serverUrl: baseUrl, username: user, password: pwd, fullUrl: raw };
    }
    const parts = u.pathname.split("/").filter(Boolean);
    if (parts.length >= 3 && ["live", "movie", "series"].includes(parts[0])) {
      return { mode: "xtream", serverUrl: baseUrl, username: parts[1], password: parts[2], fullUrl: raw };
    }
    return { mode: "m3u_url", serverUrl: baseUrl, fullUrl: raw };
  } catch {
    return { mode: "m3u_url", serverUrl: "", fullUrl: raw };
  }
}

let ctx = null;
let profiles = [];
let activeProfile = null;
let formMode = "xtream"; // xtream | full_url | m3u_text
let currentSection = "live"; // live | vod | series
let currentCatId = "all";
let searchQuery = "";
let renderLimit = 120;

// Datos cargados del perfil activo
let state = {
  accountInfo: null,
  live: { categories: [], items: [], loaded: false },
  vod: { categories: [], items: [], loaded: false },
  series: { categories: [], items: [], loaded: false },
};

const els = {
  setupPanel: document.getElementById("iptvSetupPanel"),
  profilesList: document.getElementById("iptvProfilesList"),
  formPanel: document.getElementById("iptvFormPanel"),
  newProfileBtn: document.getElementById("newIptvProfileBtn"),
  modeTabs: document.getElementById("iptvModeTabs"),
  form: document.getElementById("iptvForm"),
  nameInput: document.getElementById("iptvName"),
  serverUrlInput: document.getElementById("iptvServerUrl"),
  usernameInput: document.getElementById("iptvUsername"),
  passwordInput: document.getElementById("iptvPassword"),
  fullUrlInput: document.getElementById("iptvFullUrl"),
  m3uFileInput: document.getElementById("iptvM3uFile"),
  m3uTextInput: document.getElementById("iptvM3uText"),
  connectBtn: document.getElementById("iptvConnectBtn"),
  cancelFormBtn: document.getElementById("iptvCancelFormBtn"),

  workspace: document.getElementById("iptvWorkspace"),
  activeName: document.getElementById("iptvActiveName"),
  accountMeta: document.getElementById("iptvAccountMeta"),
  shareActiveBtn: document.getElementById("iptvShareActiveBtn"),
  switchProfileBtn: document.getElementById("iptvSwitchProfileBtn"),
  sectionTabs: document.getElementById("iptvSectionTabs"),
  searchInput: document.getElementById("iptvSearchInput"),
  catsList: document.getElementById("iptvCategoriesList"),
  itemsGrid: document.getElementById("iptvItemsGrid"),
  seriesDetail: document.getElementById("iptvSeriesDetail"),

  codeImportForm: document.getElementById("iptvCodeImportForm"),
  joinCodeInput: document.getElementById("iptvJoinCodeInput"),
  joinCodeBtn: document.getElementById("iptvJoinCodeBtn"),

  shareModal: document.getElementById("iptvShareModal"),
  shareModalTitle: document.getElementById("iptvShareModalTitle"),
  closeShareModalBtn: document.getElementById("closeIptvShareModalBtn"),
  shareCodeDisplay: document.getElementById("iptvShareCodeDisplay"),
  shareTtlSelect: document.getElementById("iptvShareTtlSelect"),
  copyShareCodeBtn: document.getElementById("copyIptvShareCodeBtn"),
  regenShareCodeBtn: document.getElementById("regenIptvShareCodeBtn"),
  revokeShareBtn: document.getElementById("revokeIptvShareBtn"),
  shareQrContainer: document.getElementById("iptvShareQrContainer"),
  shareUrlText: document.getElementById("iptvShareUrlText"),
  copyShareUrlBtn: document.getElementById("copyIptvShareUrlBtn"),
};

let pendingShareCodeToClaim = "";
let currentModalProfile = null;
let currentShareCode = "";
let currentShareUrl = "";

export async function initIptv(appCtx) {
  ctx = appCtx;

  els.modeTabs.addEventListener("click", (e) => {
    const btn = e.target.closest(".seg-btn");
    if (!btn) return;
    setFormMode(btn.dataset.mode);
  });

  els.m3uFileInput.addEventListener("change", async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const text = await file.text();
    els.m3uTextInput.value = text;
    if (!els.nameInput.value.trim()) {
      els.nameInput.value = file.name.replace(/\.(m3u8?|txt)$/i, "");
    }
    ctx.toast(`Archivo cargado (${text.split("\n").length} líneas)`);
  });

  els.newProfileBtn.addEventListener("click", () => {
    els.workspace.classList.add("hidden");
    els.setupPanel.classList.remove("hidden");
    els.formPanel.classList.remove("hidden");
    if (activeProfile) els.cancelFormBtn.classList.remove("hidden");
    els.form.reset();
    setFormMode("xtream");
  });

  els.cancelFormBtn.addEventListener("click", () => {
    if (activeProfile) {
      els.setupPanel.classList.add("hidden");
      els.workspace.classList.remove("hidden");
    }
  });

  els.switchProfileBtn.addEventListener("click", () => {
    els.workspace.classList.add("hidden");
    els.setupPanel.classList.remove("hidden");
    els.cancelFormBtn.classList.remove("hidden");
  });

  els.form.addEventListener("submit", handleSaveAndConnect);

  els.sectionTabs.addEventListener("click", (e) => {
    const btn = e.target.closest(".seg-btn");
    if (!btn) return;
    currentSection = btn.dataset.section;
    currentCatId = "all";
    renderLimit = 120;
    els.seriesDetail.classList.add("hidden");
    els.itemsGrid.classList.remove("hidden");
    els.sectionTabs.querySelectorAll(".seg-btn").forEach((b) => b.classList.toggle("active", b === btn));
    loadCurrentSection();
  });

  let debounce = null;
  els.searchInput.addEventListener("input", () => {
    clearTimeout(debounce);
    debounce = setTimeout(() => {
      searchQuery = els.searchInput.value.trim().toLowerCase();
      renderLimit = 120;
      renderIptvItems();
    }, 180);
  });

  await loadProfiles();

  if (els.shareActiveBtn) {
    els.shareActiveBtn.addEventListener("click", () => {
      if (activeProfile) openShareIptvModal(activeProfile);
    });
  }

  if (els.codeImportForm && els.joinCodeInput) {
    els.codeImportForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const raw = els.joinCodeInput.value.trim();
      if (!raw) return;
      const ok = await importIptvByCode(raw);
      if (ok) els.joinCodeInput.value = "";
    });
  }

  if (els.closeShareModalBtn && els.shareModal) {
    els.closeShareModalBtn.addEventListener("click", () => els.shareModal.classList.add("hidden"));
    els.shareModal.addEventListener("click", (e) => {
      if (e.target === els.shareModal) els.shareModal.classList.add("hidden");
    });
  }

  if (els.copyShareCodeBtn) {
    els.copyShareCodeBtn.addEventListener("click", async () => {
      if (!currentShareCode) return;
      try {
        await navigator.clipboard.writeText(currentShareCode);
        ctx.toast(`Código ${currentShareCode} copiado`);
      } catch {
        ctx.toast(currentShareCode);
      }
    });
  }

  if (els.copyShareUrlBtn) {
    els.copyShareUrlBtn.addEventListener("click", async () => {
      if (!currentShareUrl) return;
      try {
        await navigator.clipboard.writeText(currentShareUrl);
        ctx.toast("Enlace IPTV copiado");
      } catch {
        ctx.toast(currentShareUrl);
      }
    });
  }

  if (els.regenShareCodeBtn) {
    els.regenShareCodeBtn.addEventListener("click", () => {
      if (currentModalProfile) openShareIptvModal(currentModalProfile, { regenerate: true });
    });
  }

  if (els.shareTtlSelect) {
    els.shareTtlSelect.addEventListener("change", () => {
      if (currentModalProfile && !els.shareModal?.classList.contains("hidden")) {
        openShareIptvModal(currentModalProfile, { regenerate: false });
      }
    });
  }

  if (els.revokeShareBtn) {
    els.revokeShareBtn.addEventListener("click", () => {
      if (currentModalProfile && currentShareCode) {
        revokeIptvShare(currentModalProfile, currentShareCode);
      }
    });
  }

  if (pendingShareCodeToClaim) {
    const code = pendingShareCodeToClaim;
    pendingShareCodeToClaim = "";
    await importIptvByCode(code);
  }
}

function generateE2eeIptvCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const randBytes = new Uint8Array(12);
  if (typeof crypto !== "undefined" && crypto.getRandomValues) {
    crypto.getRandomValues(randBytes);
  } else {
    for (let i = 0; i < 12; i++) randBytes[i] = Math.floor(Math.random() * 256);
  }
  const pick = (offset) => {
    let s = "";
    for (let i = 0; i < 4; i++) s += chars[randBytes[offset + i] % chars.length];
    return s;
  };
  return `IPTV-${pick(0)}-${pick(4)}-${pick(8)}`;
}

async function revokeIptvShare(profile, code) {
  const shareId = deriveLookupId("playweb-iptv-id-v1", code);
  try {
    const res = await fetch(
      `/api/iptv/share?id=${encodeURIComponent(shareId)}&ownerToken=${encodeURIComponent(getEffectiveOwnerToken())}`,
      {
        method: "DELETE",
        headers: { "X-Client-Id": getEffectiveOwnerToken() },
      }
    );
    if (!res.ok && res.status !== 404) {
      const d = await res.json().catch(() => ({}));
      throw new Error(d.error || `HTTP ${res.status}`);
    }
    delete profile.shareCode;
    profiles = profiles.map((p) => {
      if (p.id !== profile.id) return p;
      const copy = { ...p };
      delete copy.shareCode;
      return copy;
    });
    saveStoredProfiles(profiles);
    if (activeProfile && activeProfile.id === profile.id) {
      delete activeProfile.shareCode;
    }
    currentShareCode = "";
    currentShareUrl = "";
    if (els.shareModal) els.shareModal.classList.add("hidden");
    ctx.toast("🗑 Código IPTV revocado en el servidor");
  } catch (err) {
    ctx.toast(`No se pudo revocar: ${err.message}`);
  }
}

async function openShareIptvModal(profile, { regenerate = false } = {}) {
  if (!profile || !els.shareModal) return;
  currentModalProfile = profile;
  currentShareCode = "";
  currentShareUrl = "";
  if (els.shareModalTitle) els.shareModalTitle.textContent = `📡 Compartir "${profile.name}"`;
  if (els.shareCodeDisplay) els.shareCodeDisplay.textContent = "Cifrando...";
  if (els.shareUrlText) els.shareUrlText.textContent = "Generando enlace seguro...";
  if (els.shareQrContainer) els.shareQrContainer.innerHTML = "";
  els.shareModal.classList.remove("hidden");

  try {
    const code = !regenerate && profile.shareCode && profile.shareCode.replace(/-/g, "").length >= 16
      ? profile.shareCode
      : generateE2eeIptvCode();
    const shareId = deriveLookupId("playweb-iptv-id-v1", code);
    const plainPayload = {
      name: profile.name,
      mode: profile.mode,
      serverUrl: profile.serverUrl || "",
      username: profile.username || "",
      password: profile.password || "",
      fullUrl: profile.fullUrl || "",
      m3uText: profile.m3uText || "",
    };
    const encrypted = await encryptJsonWithSecret(plainPayload, `playweb-iptv-key-v1:${code}`);
    const ttlSeconds = parseInt(els.shareTtlSelect?.value ?? "604800", 10);

    const res = await fetch("/api/iptv/share", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Client-Id": getEffectiveOwnerToken(),
      },
      body: JSON.stringify({
        id: shareId,
        ownerToken: getEffectiveOwnerToken(),
        ttlSeconds: Number.isFinite(ttlSeconds) ? ttlSeconds : 604800,
        encrypted,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) throw new Error(data.error || `HTTP ${res.status}`);

    currentShareCode = code;
    profile.shareCode = code;
    profiles = profiles.map((p) => (p.id === profile.id ? { ...p, shareCode: code } : p));
    saveStoredProfiles(profiles);
    if (activeProfile && activeProfile.id === profile.id) {
      activeProfile.shareCode = code;
    }

    // Secreto en #fragment: el navegador nunca lo envía al servidor en las peticiones HTTP
    currentShareUrl = `${window.location.origin}${window.location.pathname}?view=iptv#iptvCode=${encodeURIComponent(code)}`;
    if (els.shareCodeDisplay) els.shareCodeDisplay.textContent = code;
    if (els.shareUrlText) els.shareUrlText.textContent = currentShareUrl;
    if (els.shareQrContainer) {
      try {
        els.shareQrContainer.innerHTML = renderQrSvg(currentShareUrl, 200);
      } catch {
        els.shareQrContainer.innerHTML = "";
      }
    }
  } catch (err) {
    if (els.shareCodeDisplay) els.shareCodeDisplay.textContent = "Error";
    if (els.shareUrlText) els.shareUrlText.textContent = err.message || "No se pudo cifrar/compartir";
    ctx.toast(`Error compartiendo IPTV: ${err.message}`);
  }
}

export async function importIptvByCode(rawCode) {
  const clean = String(rawCode || "").trim().toUpperCase().replace(/\s+/g, "");
  if (clean.replace(/-/g, "").length < 8) {
    ctx?.toast?.("Introduce un código IPTV válido.");
    return false;
  }
  if (els.joinCodeBtn) {
    els.joinCodeBtn.disabled = true;
    els.joinCodeBtn.textContent = "Descifrando...";
  }
  try {
    if (!profiles.length) profiles = loadStoredProfiles();
    const shareId = deriveLookupId("playweb-iptv-id-v1", clean);
    const res = await fetch(`/api/iptv/share?id=${encodeURIComponent(shareId)}&_t=${Date.now()}`, {
      cache: "no-store",
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok || !data.encrypted) {
      throw new Error(data.error || "Código IPTV no encontrado, caducado o revocado.");
    }

    const src = await decryptJsonWithSecret(data.encrypted, `playweb-iptv-key-v1:${clean}`);
    const match = profiles.find((p) =>
      p.shareCode === clean ||
      (src.mode === "xtream" && p.mode === "xtream" && p.serverUrl === src.serverUrl && p.username === src.username) ||
      (src.mode === "m3u_url" && p.mode === "m3u_url" && p.fullUrl === src.fullUrl)
    );

    const profile = {
      id: match ? match.id : (typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID().slice(0, 8) : Math.random().toString(36).slice(2, 10)),
      name: src.name || "IPTV Compartida",
      mode: src.mode || "xtream",
      serverUrl: (src.serverUrl || "").trim().replace(/\/+$/, ""),
      username: src.username || "",
      password: src.password || "",
      fullUrl: src.fullUrl || "",
      m3uText: src.m3uText || "",
      shareCode: clean,
      createdAt: match?.createdAt || Math.floor(Date.now() / 1000),
      updatedAt: Math.floor(Date.now() / 1000),
    };

    clearSyncDeletion("iptvProfiles", profile.id);
    profiles = [profile, ...profiles.filter((p) => p.id !== profile.id)];
    saveStoredProfiles(profiles);
    renderProfiles();
    ctx.toast(`🔒 IPTV "${profile.name}" descifrada y configurada`);
    await connectProfile(profile);
    return true;
  } catch (err) {
    ctx?.toast?.(err.message || "Código incorrecto o caducado");
    return false;
  } finally {
    if (els.joinCodeBtn) {
      els.joinCodeBtn.disabled = false;
      els.joinCodeBtn.textContent = "Conectar";
    }
  }
}

export async function openIptvByShareCode(rawCode) {
  if (!rawCode) return false;
  if (!ctx) {
    pendingShareCodeToClaim = rawCode;
    return false;
  }
  return importIptvByCode(rawCode);
}

function setFormMode(mode) {
  formMode = mode;
  els.modeTabs.querySelectorAll(".seg-btn").forEach((b) => b.classList.toggle("active", b.dataset.mode === mode));
  document.querySelectorAll(".iptv-mode-fields").forEach((panel) => {
    panel.classList.toggle("hidden", panel.dataset.modePanel !== mode);
  });
}

async function loadProfiles() {
  profiles = loadStoredProfiles();
  renderProfiles();
}

export async function refreshIptvProfiles() {
  if (!ctx) return;
  profiles = loadStoredProfiles();
  renderProfiles();
}

function renderProfiles() {
  if (!profiles.length) {
    els.profilesList.innerHTML = "";
    return;
  }

  els.profilesList.innerHTML = profiles
    .map((p) => {
      const modeLabel =
        p.mode === "xtream"
          ? `Xtream · ${p.username}@${p.serverUrl.replace(/^https?:\/\//, "")}`
          : p.mode === "m3u_url"
            ? `M3U URL · ${p.fullUrl}`
            : "Lista M3U local";
      return `
        <div class="profile-card" data-id="${ctx.escapeHtml(p.id)}">
          <div class="profile-card-info" data-action="open">
            <div class="profile-card-name">📡 ${ctx.escapeHtml(p.name)}</div>
            <div class="profile-card-meta">${ctx.escapeHtml(modeLabel)}</div>
          </div>
          <button class="btn btn-primary" data-action="open" style="padding:7px 12px;font-size:0.8rem;">Abrir</button>
          <button class="icon-btn" data-action="share" title="Compartir mediante código">📲</button>
          <button class="icon-btn" data-action="delete" title="Eliminar perfil">🗑</button>
        </div>
      `;
    })
    .join("");

  els.profilesList.onclick = async (e) => {
    const card = e.target.closest(".profile-card");
    if (!card) return;
    const p = profiles.find((item) => item.id === card.dataset.id);
    if (!p) return;

    const actionEl = e.target.closest("[data-action]");
    if (!actionEl) return;

    if (actionEl.dataset.action === "delete") {
      if (!confirm(`¿Eliminar el perfil "${p.name}"?`)) return;
      recordSyncDeletion("iptvProfiles", p.id);
      profiles = profiles.filter((item) => item.id !== p.id);
      saveStoredProfiles(profiles);
      if (activeProfile && activeProfile.id === p.id) activeProfile = null;
      renderProfiles();
      ctx.toast("Perfil IPTV eliminado");
      return;
    }

    if (actionEl.dataset.action === "share") {
      await openShareIptvModal(p);
      return;
    }

    if (actionEl.dataset.action === "open") {
      await connectProfile(p);
    }
  };
}

async function handleSaveAndConnect(e) {
  e.preventDefault();
  const payload = {
    name: els.nameInput.value.trim() || "Mi IPTV",
    mode: formMode,
    serverUrl: els.serverUrlInput.value.trim(),
    username: els.usernameInput.value.trim(),
    password: els.passwordInput.value.trim(),
    fullUrl: els.fullUrlInput.value.trim(),
    m3uText: els.m3uTextInput.value.trim(),
  };

  if (formMode === "xtream" && (!payload.serverUrl || !payload.username || !payload.password)) {
    ctx.toast("Introduce URL del servidor, usuario y contraseña.");
    return;
  }
  if (formMode === "full_url" && !payload.fullUrl) {
    ctx.toast("Pega la URL completa de tu lista IPTV.");
    return;
  }
  if (formMode === "m3u_text" && !payload.m3uText) {
    ctx.toast("Sube un archivo M3U o pega su contenido.");
    return;
  }

  els.connectBtn.disabled = true;
  els.connectBtn.textContent = "Conectando...";

  try {
    const profile = {
      id: (typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID().slice(0, 8) : Math.random().toString(36).slice(2, 10)),
      name: payload.name || "Mi Lista IPTV",
      mode: payload.mode || "xtream",
      serverUrl: (payload.serverUrl || "").trim().replace(/\/+$/, ""),
      username: (payload.username || "").trim(),
      password: (payload.password || "").trim(),
      fullUrl: (payload.fullUrl || "").trim(),
      m3uText: payload.m3uText || "",
      createdAt: Math.floor(Date.now() / 1000),
      updatedAt: Math.floor(Date.now() / 1000),
    };

    if (profile.mode === "full_url" && profile.fullUrl) {
      const detected = detectIptvUrl(profile.fullUrl);
      profile.mode = detected.mode;
      profile.serverUrl = (detected.serverUrl || "").replace(/\/+$/, "");
      if (detected.mode === "xtream") {
        profile.username = detected.username;
        profile.password = detected.password;
      }
      profile.fullUrl = detected.fullUrl;
    }

    if (profile.serverUrl && !/^https?:\/\//i.test(profile.serverUrl)) {
      profile.serverUrl = "http://" + profile.serverUrl;
    }

    profiles = [profile, ...profiles.filter((p) => p.id !== profile.id)];
    saveStoredProfiles(profiles);
    renderProfiles();
    await connectProfile(profile);
  } catch (err) {
    ctx.toast(`Error: ${err.message}`);
  } finally {
    els.connectBtn.disabled = false;
    els.connectBtn.textContent = "Conectar y guardar";
  }
}

async function xtreamCall(profile, action, params = {}) {
  const res = await fetch("/api/iptv/xtream", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      serverUrl: profile.serverUrl,
      username: profile.username,
      password: profile.password,
      action,
      params,
    }),
  });
  const json = await res.json();
  if (!res.ok || !json.ok) {
    throw new Error(json.error || "Error de conexión con servidor Xtream");
  }
  return json.data;
}

async function connectProfile(profile) {
  activeProfile = profile;
  state = {
    accountInfo: null,
    live: { categories: [], items: [], loaded: false },
    vod: { categories: [], items: [], loaded: false },
    series: { categories: [], items: [], loaded: false },
  };
  currentSection = "live";
  currentCatId = "all";
  searchQuery = "";
  renderLimit = 120;
  els.searchInput.value = "";
  els.seriesDetail.classList.add("hidden");
  els.itemsGrid.classList.remove("hidden");

  els.setupPanel.classList.add("hidden");
  els.workspace.classList.remove("hidden");
  iptvEpgMap.clear();
  els.activeName.textContent = `📡 ${profile.name}`;
  els.accountMeta.textContent = "Conectando...";

  // Mostrar u ocultar pestañas VOD/Series según modo
  const isXtream = profile.mode === "xtream";
  els.sectionTabs.querySelectorAll(".seg-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.section === "live");
    if (b.dataset.section !== "live") {
      b.classList.toggle("hidden", !isXtream);
    }
  });

  if (isXtream) {
    try {
      const auth = await xtreamCall(profile, "auth");
      const ui = auth.user_info || {};
      if (ui.auth === 0) {
        throw new Error("Usuario o contraseña incorrectos en el servidor IPTV.");
      }
      state.accountInfo = ui;
      const exp = ui.exp_date ? new Date(parseInt(ui.exp_date, 10) * 1000).toLocaleDateString("es-ES") : "Sin fecha";
      els.accountMeta.textContent = `Estado: ${ui.status || "Activo"} · Caduca: ${exp} · Conexiones: ${ui.active_cons || 0}/${ui.max_connections || 1}`;
      await loadCurrentSection();
    } catch (err) {
      els.accountMeta.textContent = `Error: ${err.message}`;
      els.itemsGrid.innerHTML = `<div class="empty-state"><h3>Error conectando a Xtream Codes</h3><p>${ctx.escapeHtml(err.message)}</p></div>`;
    }
  } else {
    // M3U URL o M3U Text
    els.itemsGrid.innerHTML = `<div class="empty-state"><div class="spinner" style="margin:0 auto 12px;"></div><p>Cargando y analizando lista M3U...</p></div>`;
    try {
      const res = await fetch("/api/iptv/m3u", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url: profile.mode === "m3u_url" ? profile.fullUrl : "",
          m3uText: profile.mode === "m3u_text" ? profile.m3uText : "",
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Error cargando M3U");

      state.live.categories = (data.categories || []).map((c) => ({ category_id: c, category_name: c }));
      state.live.items = (data.channels || []).map((ch) => ({
        id: ch.id,
        name: ch.name,
        logo: ch.logo,
        category_id: ch.category,
        url: ch.url,
      }));
      state.live.loaded = true;
      els.accountMeta.textContent = `Lista M3U · ${data.total} canales en ${(data.categories || []).length} categorías`;
      renderCategories();
      renderIptvItems();
    } catch (err) {
      els.accountMeta.textContent = `Error: ${err.message}`;
      els.itemsGrid.innerHTML = `<div class="empty-state"><h3>No se pudo cargar la lista M3U</h3><p>${ctx.escapeHtml(err.message)}</p></div>`;
    }
  }
}

async function loadCurrentSection() {
  if (!activeProfile) return;
  const bucket = state[currentSection];
  if (bucket.loaded) {
    renderCategories();
    renderIptvItems();
    return;
  }

  els.catsList.innerHTML = `<div style="padding:12px;color:var(--text-muted);font-size:0.85rem;">Cargando...</div>`;
  if (typeof ctx?.renderSkeletonCards === "function") {
    ctx.renderSkeletonCards(els.itemsGrid, 8, "card");
  } else {
    els.itemsGrid.innerHTML = `<div class="empty-state"><div class="spinner" style="margin:0 auto 12px;"></div><p>Cargando catálogo...</p></div>`;
  }

  try {
    if (currentSection === "live") {
      const [cats, streams] = await Promise.all([
        xtreamCall(activeProfile, "get_live_categories"),
        xtreamCall(activeProfile, "get_live_streams"),
      ]);
      bucket.categories = Array.isArray(cats) ? cats : [];
      bucket.items = Array.isArray(streams) ? streams : [];
    } else if (currentSection === "vod") {
      const [cats, streams] = await Promise.all([
        xtreamCall(activeProfile, "get_vod_categories"),
        xtreamCall(activeProfile, "get_vod_streams"),
      ]);
      bucket.categories = Array.isArray(cats) ? cats : [];
      bucket.items = Array.isArray(streams) ? streams : [];
    } else if (currentSection === "series") {
      const [cats, streams] = await Promise.all([
        xtreamCall(activeProfile, "get_series_categories"),
        xtreamCall(activeProfile, "get_series"),
      ]);
      bucket.categories = Array.isArray(cats) ? cats : [];
      bucket.items = Array.isArray(streams) ? streams : [];
    }
    bucket.loaded = true;
    renderCategories();
    renderIptvItems();
  } catch (err) {
    els.itemsGrid.innerHTML = `<div class="empty-state"><h3>Error cargando sección</h3><p>${ctx.escapeHtml(err.message)}</p></div>`;
  }
}

function renderCategories() {
  const bucket = state[currentSection];
  const cats = bucket.categories || [];
  els.catsList.innerHTML =
    `<button class="iptv-cat-btn ${currentCatId === "all" ? "active" : ""}" data-cat="all">Todas (${bucket.items.length})</button>` +
    cats
      .map(
        (c) =>
          `<button class="iptv-cat-btn ${String(currentCatId) === String(c.category_id) ? "active" : ""}" data-cat="${ctx.escapeHtml(String(c.category_id))}">${ctx.escapeHtml(c.category_name)}</button>`
      )
      .join("");

  els.catsList.onclick = (e) => {
    const btn = e.target.closest(".iptv-cat-btn");
    if (!btn) return;
    currentCatId = btn.dataset.cat;
    renderLimit = 120;
    els.seriesDetail.classList.add("hidden");
    els.itemsGrid.classList.remove("hidden");
    renderCategories();
    renderIptvItems();
  };
}

async function loadVisibleIptvEpg(visibleItems) {
  if (
    iptvEpgInFlight ||
    !activeProfile ||
    activeProfile.mode !== "xtream" ||
    currentSection !== "live"
  ) {
    return;
  }
  const missingIds = [];
  for (const it of visibleItems.slice(0, 24)) {
    const sid = it.stream_id !== undefined ? String(it.stream_id) : "";
    if (sid && !iptvEpgMap.has(sid)) missingIds.push(sid);
  }
  if (!missingIds.length) return;
  iptvEpgInFlight = true;
  try {
    const res = await fetch("/api/iptv/epg", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        serverUrl: activeProfile.serverUrl,
        username: activeProfile.username,
        password: activeProfile.password,
        streamIds: missingIds,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data.epg) {
      for (const sid of missingIds) {
        iptvEpgMap.set(sid, data.epg[sid] || null);
      }
      renderIptvItems({ skipEpgFetch: true });
    }
  } catch (_) {
  } finally {
    iptvEpgInFlight = false;
  }
}

function renderIptvItems({ skipEpgFetch = false } = {}) {
  const bucket = state[currentSection];
  const filtered = (bucket.items || []).filter((item) => {
    if (currentCatId !== "all" && String(item.category_id) !== String(currentCatId)) return false;
    if (searchQuery) {
      const name = (item.name || item.title || "").toLowerCase();
      if (!name.includes(searchQuery)) return false;
    }
    return true;
  });

  if (!filtered.length) {
    els.itemsGrid.innerHTML = `<div class="empty-state"><h3>Sin resultados</h3><p>Prueba otra categoría o término de búsqueda.</p></div>`;
    return;
  }

  const slice = filtered.slice(0, renderLimit);
  const isPoster = currentSection === "vod" || currentSection === "series";

  els.itemsGrid.innerHTML =
    slice
      .map((item, idx) => {
        const title = item.name || item.title || "Sin título";
        const img = item.stream_icon || item.cover || item.logo || "";
        const rating = item.rating ? `⭐ ${item.rating}` : "";

        if (isPoster) {
          return `
            <div class="media-card" data-idx="${idx}">
              <div class="poster-thumb">
                ${img ? `<img src="${ctx.escapeHtml(img)}" loading="lazy" alt="" onerror="this.remove()" />` : "🎬"}
              </div>
              <div class="card-title">${ctx.escapeHtml(title)}</div>
              ${rating ? `<div class="card-sub">${ctx.escapeHtml(rating)}</div>` : ""}
            </div>
          `;
        }

        const sid = item.stream_id !== undefined ? String(item.stream_id) : "";
        const epgEntry = sid ? iptvEpgMap.get(sid) : null;
        const epgHtml = epgEntry ? renderEpgHtml(epgEntry, ctx.escapeHtml) : "";

        return `
          <div class="media-card" data-idx="${idx}">
            <div class="tv-card-logo">
              ${img ? `<img src="${ctx.escapeHtml(img)}" loading="lazy" alt="" onerror="this.outerHTML='<div class=tv-placeholder>TV</div>'" />` : `<div class="tv-placeholder">${ctx.escapeHtml(title.slice(0, 3).toUpperCase())}</div>`}
            </div>
            <div class="card-title">${ctx.escapeHtml(title)}</div>
            ${epgHtml}
          </div>
        `;
      })
      .join("") +
    (filtered.length > renderLimit
      ? `<div class="empty-state" style="padding:18px;"><button class="btn btn-secondary" id="iptvLoadMoreBtn">Mostrar más (${filtered.length - renderLimit} restantes)</button></div>`
      : "");

  if (!skipEpgFetch && currentSection === "live" && activeProfile?.mode === "xtream") {
    loadVisibleIptvEpg(slice);
  }

  const moreBtn = document.getElementById("iptvLoadMoreBtn");
  if (moreBtn) {
    moreBtn.onclick = () => {
      renderLimit += 120;
      renderIptvItems();
    };
  }

  els.itemsGrid.onclick = (e) => {
    const card = e.target.closest(".media-card");
    if (!card) return;
    const item = slice[parseInt(card.dataset.idx, 10)];
    if (!item) return;

    if (currentSection === "live") {
      playIptvLive(item);
    } else if (currentSection === "vod") {
      playIptvVod(item);
    } else if (currentSection === "series") {
      openSeriesDetail(item);
    }
  };
}

function playIptvLive(item) {
  let options = [];
  if (activeProfile.mode === "xtream") {
    const base = activeProfile.serverUrl.replace(/\/$/, "");
    const u = encodeURIComponent(activeProfile.username);
    const p = encodeURIComponent(activeProfile.password);
    const sid = item.stream_id;
    options = [
      { url: `${base}/live/${u}/${p}/${sid}.m3u8`, format: "m3u8", label: "HLS (.m3u8)" },
      { url: `${base}/live/${u}/${p}/${sid}.ts`, format: "ts", label: "MPEG-TS (.ts)" },
    ];
  } else {
    const isTs = (item.url || "").toLowerCase().endsWith(".ts");
    options = [{ url: item.url, format: isTs ? "ts" : "m3u8", label: "Directo" }];
  }

  playVideo({
    favKey: `iptv:${activeProfile.id}:${item.stream_id || item.id}`,
    kind: "iptv",
    name: item.name,
    subtitle: `${activeProfile.name} · IPTV Directo`,
    logo: item.stream_icon || item.logo || "",
    options,
    isLive: true,
  });
}

function playIptvVod(item) {
  const base = activeProfile.serverUrl.replace(/\/$/, "");
  const u = encodeURIComponent(activeProfile.username);
  const p = encodeURIComponent(activeProfile.password);
  const ext = item.container_extension || "mp4";
  const url = `${base}/movie/${u}/${p}/${item.stream_id}.${ext}`;

  playVideo({
    favKey: `iptv_vod:${activeProfile.id}:${item.stream_id}`,
    kind: "iptv",
    name: item.name,
    subtitle: `${activeProfile.name} · Película VOD`,
    logo: item.stream_icon || "",
    options: [{ url, format: ext, label: `VOD (${ext.toUpperCase()})` }],
    isLive: false,
  });
}

let watchedSyncListenerAttached = false;

async function openSeriesDetail(series) {
  els.itemsGrid.classList.add("hidden");
  els.seriesDetail.classList.remove("hidden");
  els.seriesDetail.innerHTML = `<div class="empty-state"><div class="spinner" style="margin:0 auto 12px;"></div><p>Cargando episodios de ${ctx.escapeHtml(series.name)}...</p></div>`;

  if (!watchedSyncListenerAttached) {
    watchedSyncListenerAttached = true;
    window.addEventListener("playweb:watched-updated", (e) => {
      const fk = e?.detail?.favKey;
      if (!fk || els.seriesDetail.classList.contains("hidden")) return;
      els.seriesDetail.querySelectorAll(".episode-row").forEach((rowEl) => {
        if (rowEl.dataset.favKey === fk) {
          rowEl.classList.add("watched");
          const titleBox = rowEl.querySelector("strong");
          if (titleBox && !rowEl.querySelector(".ep-watched-badge")) {
            titleBox.insertAdjacentHTML("afterend", '<span class="ep-watched-badge">✓ Visto</span>');
          }
        }
      });
    });
  }

  try {
    const info = await xtreamCall(activeProfile, "get_series_info", { series_id: series.series_id });
    const episodesBySeason = info.episodes || {};
    const seasons = Object.keys(episodesBySeason);
    const meta = info.info || {};
    const base = activeProfile.serverUrl.replace(/\/$/, "");
    const u = encodeURIComponent(activeProfile.username);
    const p = encodeURIComponent(activeProfile.password);

    const episodeQueue = [];
    const seasonEntries = seasons.map((s) => {
      const rows = (episodesBySeason[s] || []).map((ep) => {
        const ext = ep.container_extension || "mp4";
        const epTitle = ep.title || `Episodio ${ep.episode_num || ""}`;
        const favKey = `iptv_ep:${activeProfile.id}:${ep.id}`;
        const url = `${base}/series/${u}/${p}/${ep.id}.${ext}`;
        const qIdx = episodeQueue.length;
        episodeQueue.push({
          favKey,
          kind: "iptv",
          name: `${series.name} — ${epTitle}`,
          subtitle: `${activeProfile.name} · T${s} · E${ep.episode_num || ""}`,
          logo: series.cover || "",
          options: [{ url, format: ext, label: ext.toUpperCase() }],
          isLive: false,
        });
        return { ep, epTitle, favKey, qIdx, watched: isEpisodeWatched(favKey) };
      });
      return { season: s, rows };
    });

    els.seriesDetail.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;margin-bottom:16px;">
        <div>
          <h2>${ctx.escapeHtml(series.name)}</h2>
          <p class="subtitle">${ctx.escapeHtml(meta.plot || "")}</p>
        </div>
        <button class="btn btn-secondary" id="backToSeriesBtn">← Volver</button>
      </div>
      ${
        seasonEntries.length
          ? seasonEntries
              .map(
                ({ season, rows }) => `
            <h3 style="margin:16px 0 10px;">Temporada ${ctx.escapeHtml(season)}</h3>
            ${rows
              .map(
                ({ ep, epTitle, favKey, qIdx, watched }) => `
              <div class="episode-row ${watched ? "watched" : ""}" data-qidx="${qIdx}" data-fav-key="${ctx.escapeHtml(favKey)}">
                <div>
                  <strong>E${ctx.escapeHtml(String(ep.episode_num || ""))} · ${ctx.escapeHtml(epTitle)}</strong>${watched ? '<span class="ep-watched-badge">✓ Visto</span>' : ""}
                </div>
                <span class="btn btn-primary" style="padding:5px 12px;font-size:0.8rem;">▶ Ver</span>
              </div>
            `
              )
              .join("")}
          `
              )
              .join("")
          : `<div class="empty-state"><p>No hay episodios disponibles.</p></div>`
      }
    `;

    document.getElementById("backToSeriesBtn").onclick = () => {
      els.seriesDetail.classList.add("hidden");
      els.itemsGrid.classList.remove("hidden");
    };

    els.seriesDetail.onclick = (e) => {
      const row = e.target.closest(".episode-row");
      if (!row) return;
      const idx = parseInt(row.dataset.qidx, 10);
      const epItem = Number.isFinite(idx) ? episodeQueue[idx] : null;
      if (!epItem) return;
      playVideo({
        ...epItem,
        episodeQueue,
        episodeIndex: idx,
      });
    };
  } catch (err) {
    els.seriesDetail.innerHTML = `<div class="empty-state"><h3>Error cargando serie</h3><p>${ctx.escapeHtml(err.message)}</p><button class="btn btn-secondary" id="backToSeriesBtn" style="margin-top:12px;">← Volver</button></div>`;
    document.getElementById("backToSeriesBtn").onclick = () => {
      els.seriesDetail.classList.add("hidden");
      els.itemsGrid.classList.remove("hidden");
    };
  }
}
