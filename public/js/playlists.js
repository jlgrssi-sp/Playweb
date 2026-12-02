import { playAudioTrack, playYouTube } from "./player.js?v=1";

const PLAYLISTS_KEY = "playweb_playlists_v1";
const CLIENT_ID_KEY = "playweb_client_id_v1";

function getClientId() {
  try {
    let id = localStorage.getItem(CLIENT_ID_KEY);
    if (!id) {
      id =
        typeof crypto !== "undefined" && crypto.randomUUID
          ? crypto.randomUUID()
          : `cli_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
      localStorage.setItem(CLIENT_ID_KEY, id);
    }
    return id;
  } catch {
    return "anon_client";
  }
}

function loadStoredPlaylists() {
  try {
    const raw = localStorage.getItem(PLAYLISTS_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(parsed)) return [];
    return parsed.map((pl) => ({
      ...pl,
      isPublic: false,
      isOwner: true,
    }));
  } catch {
    return [];
  }
}

function saveStoredPlaylists(list) {
  try {
    const clean = list.map(({ isPublic, isOwner, ...rest }) => rest);
    localStorage.setItem(PLAYLISTS_KEY, JSON.stringify(clean));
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
let activeFilter = "all"; // "all" | "public" | "private"
let selectedPlaylistId = null;
let pendingTrackForModal = null;
let inlineSearchQuery = "";
let inlineSearchResults = [];

const els = {
  countBadge: document.getElementById("playlistCountBadge"),
  newBtn: document.getElementById("newPlaylistBtn"),
  formPanel: document.getElementById("newPlaylistFormPanel"),
  form: document.getElementById("newPlaylistForm"),
  nameInput: document.getElementById("newPlaylistName"),
  descInput: document.getElementById("newPlaylistDesc"),
  publicCheckbox: document.getElementById("newPlaylistPublic"),
  publicToggleBtn: document.getElementById("newPlaylistPublicToggle"),
  cancelBtn: document.getElementById("cancelNewPlaylistBtn"),
  filterTabs: document.getElementById("playlistsFilterTabs"),
  grid: document.getElementById("playlistsGrid"),
  detail: document.getElementById("playlistDetail"),

  // Modal añadir a lista
  modal: document.getElementById("addToPlaylistModal"),
  closeModalBtn: document.getElementById("closePlaylistModalBtn"),
  modalPreview: document.getElementById("modalTrackPreview"),
  modalList: document.getElementById("modalPlaylistList"),
  modalQuickForm: document.getElementById("modalQuickCreateForm"),
  modalQuickName: document.getElementById("modalQuickPlaylistName"),
};

function rebuildCombinedPlaylists() {
  const pubIds = new Set(publicPlaylists.map((p) => p.id));
  const uniquePrivate = privatePlaylists.filter((p) => !pubIds.has(p.id));
  playlists = [...uniquePrivate, ...publicPlaylists];
}

function syncNewFormVisibilityUI() {
  if (!els.publicToggleBtn || !els.publicCheckbox) return;
  const isPub = Boolean(els.publicCheckbox.checked);
  els.publicToggleBtn.classList.toggle("is-public", isPub);
  els.publicToggleBtn.setAttribute("aria-pressed", String(isPub));
  const icon = els.publicToggleBtn.querySelector(".vis-icon");
  const label = els.publicToggleBtn.querySelector(".vis-label");
  if (icon) icon.textContent = isPub ? "🌐" : "🔒";
  if (label) {
    label.textContent = isPub
      ? "Pública (visible para todos los usuarios)"
      : "Privada (solo en este dispositivo)";
  }
}

async function apiFetchPublicPlaylists() {
  const res = await fetch("/api/playlists/public", {
    cache: "no-store",
    headers: { "X-Client-Id": getClientId() },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  const list = Array.isArray(data.playlists) ? data.playlists : [];
  return list.map((p) => ({
    ...p,
    isPublic: true,
    isOwner: Boolean(p.isOwner),
  }));
}

async function apiPublishPlaylist(pl) {
  const res = await fetch("/api/playlists/public", {
    method: "POST",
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
  return { ...data.playlist, isPublic: true, isOwner: true };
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
  return { ...data.playlist, isPublic: true, isOwner: true };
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

  els.newBtn.addEventListener("click", () => {
    els.formPanel.classList.remove("hidden");
    els.nameInput.focus();
  });

  if (els.publicToggleBtn && els.publicCheckbox) {
    els.publicToggleBtn.addEventListener("click", () => {
      els.publicCheckbox.checked = !els.publicCheckbox.checked;
      syncNewFormVisibilityUI();
    });
    syncNewFormVisibilityUI();
  }

  els.cancelBtn.addEventListener("click", () => {
    els.formPanel.classList.add("hidden");
    els.form.reset();
    if (els.publicCheckbox) els.publicCheckbox.checked = false;
    syncNewFormVisibilityUI();
  });

  els.form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const name = els.nameInput.value.trim();
    const description = els.descInput.value.trim();
    const isPublic = Boolean(els.publicCheckbox?.checked);
    if (!name) return;
    const created = await createPlaylist(name, description, isPublic);
    els.form.reset();
    if (els.publicCheckbox) els.publicCheckbox.checked = false;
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

  // Modal events
  els.closeModalBtn.addEventListener("click", closeAddToPlaylistModal);
  els.modal.addEventListener("click", (e) => {
    if (e.target === els.modal) closeAddToPlaylistModal();
  });

  els.modalQuickForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const name = els.modalQuickName.value.trim();
    if (!name || !pendingTrackForModal) return;
    const pl = await createPlaylist(name, "", false);
    if (pl) {
      await addTrackToPlaylist(pl.id, pendingTrackForModal);
      els.modalQuickName.value = "";
      closeAddToPlaylistModal();
    }
  });

  await fetchPlaylists();
}

export async function fetchPlaylists({ silent = false } = {}) {
  const prevSnapshot = JSON.stringify(playlists);
  privatePlaylists = loadStoredPlaylists();
  try {
    publicPlaylists = await apiFetchPublicPlaylists();
  } catch (err) {
    if (!silent) {
      console.warn("[Playlists] No se pudieron cargar listas públicas:", err);
    }
  }
  rebuildCombinedPlaylists();
  const changed = JSON.stringify(playlists) !== prevSnapshot;
  if (silent && !changed) return false;

  updateBadge();
  renderPlaylists();

  if (els.modal && !els.modal.classList.contains("hidden")) {
    renderModalList();
  }
  return changed;
}

function updateBadge() {
  if (els.countBadge) {
    els.countBadge.textContent = String(playlists.length);
  }
}

async function createPlaylist(name, description, isPublic = false) {
  const cleanName = (name || "").trim();
  if (!cleanName) {
    ctx.toast("El nombre de la lista es obligatorio.");
    return null;
  }
  const basePl = {
    id: makeShortId(),
    name: cleanName,
    description: (description || "").trim(),
    createdAt: Math.floor(Date.now() / 1000),
    items: [],
  };

  if (isPublic) {
    try {
      const saved = await apiPublishPlaylist(basePl);
      publicPlaylists.unshift(saved);
      rebuildCombinedPlaylists();
      updateBadge();
      renderPlaylists();
      ctx.toast(`🌐 Lista pública "${cleanName}" creada`);
      return saved;
    } catch (err) {
      ctx.toast(`No se pudo crear como pública: ${err.message}`);
      return null;
    }
  }

  const pl = { ...basePl, isPublic: false, isOwner: true };
  privatePlaylists.unshift(pl);
  saveStoredPlaylists(privatePlaylists);
  rebuildCombinedPlaylists();
  updateBadge();
  renderPlaylists();
  ctx.toast(`🔒 Lista privada "${cleanName}" creada`);
  return pl;
}

async function togglePlaylistVisibility(playlistId) {
  const target = playlists.find((p) => p.id === playlistId);
  if (!target) return;
  if (!target.isOwner) {
    ctx.toast("Solo el creador puede cambiar la visibilidad de esta lista.");
    return;
  }

  if (!target.isPublic) {
    // Privada -> Pública
    try {
      const saved = await apiPublishPlaylist(target);
      privatePlaylists = privatePlaylists.filter((p) => p.id !== target.id);
      saveStoredPlaylists(privatePlaylists);
      publicPlaylists = [saved, ...publicPlaylists.filter((p) => p.id !== saved.id)];
      if (selectedPlaylistId === target.id) {
        selectedPlaylistId = saved.id;
      }
      rebuildCombinedPlaylists();
      updateBadge();
      renderPlaylists();
      ctx.toast(`🌐 "${saved.name}" ahora es pública`);
    } catch (err) {
      ctx.toast(`No se pudo hacer pública: ${err.message}`);
    }
  } else {
    // Pública -> Privada
    try {
      await apiDeletePublicPlaylist(target.id);
      publicPlaylists = publicPlaylists.filter((p) => p.id !== target.id);
      const localCopy = {
        ...target,
        isPublic: false,
        isOwner: true,
      };
      privatePlaylists = [localCopy, ...privatePlaylists.filter((p) => p.id !== localCopy.id)];
      saveStoredPlaylists(privatePlaylists);
      rebuildCombinedPlaylists();
      updateBadge();
      renderPlaylists();
      ctx.toast(`🔒 "${target.name}" ahora es privada`);
    } catch (err) {
      ctx.toast(`No se pudo hacer privada: ${err.message}`);
    }
  }
}

async function duplicatePublicPlaylist(playlistId) {
  const source = playlists.find((p) => p.id === playlistId);
  if (!source) return;
  const copy = {
    id: makeShortId(),
    name: `${source.name} (copia)`,
    description: source.description || "",
    createdAt: Math.floor(Date.now() / 1000),
    items: (source.items || []).map((i) => ({ ...i })),
    isPublic: false,
    isOwner: true,
  };
  privatePlaylists.unshift(copy);
  saveStoredPlaylists(privatePlaylists);
  rebuildCombinedPlaylists();
  updateBadge();
  selectedPlaylistId = copy.id;
  renderPlaylists();
  ctx.toast(`Copia privada "${copy.name}" guardada`);
}

async function persistOwnedPlaylist(target) {
  if (!target.isPublic) {
    saveStoredPlaylists(privatePlaylists);
    rebuildCombinedPlaylists();
    return true;
  }
  try {
    const saved = await apiUpdatePublicPlaylist(target);
    const idx = publicPlaylists.findIndex((p) => p.id === target.id);
    if (idx >= 0) publicPlaylists[idx] = saved;
    rebuildCombinedPlaylists();
    return true;
  } catch (err) {
    ctx.toast(`Error actualizando lista pública: ${err.message}`);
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
  if (!target.isOwner) {
    ctx.toast("Solo el creador puede modificar esta lista pública");
    return;
  }
  const item = {
    id: track.videoId || track.id || makeShortId(),
    videoId: track.videoId || "",
    title: (track.title || track.name || "Sin título").trim(),
    channel: (track.channel || track.subtitle || "").trim(),
    duration: track.duration || "",
    thumbnail: track.thumbnail || track.logo || "",
    audioOnly: track.audioOnly !== undefined ? Boolean(track.audioOnly) : true,
    addedAt: Math.floor(Date.now() / 1000),
  };
  if (!Array.isArray(target.items)) target.items = [];
  if (!target.items.some((i) => i.videoId && i.videoId === item.videoId)) {
    target.items.push(item);
  }
  const ok = await persistOwnedPlaylist(target);
  if (ok) {
    updateBadge();
    renderPlaylists();
    ctx.toast(`Añadida a "${target.name}"`);
  }
}

async function removeTrackFromPlaylist(playlistId, itemId) {
  const target = playlists.find((p) => p.id === playlistId);
  if (!target || !target.isOwner) return;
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

  if (target.isPublic) {
    try {
      await apiDeletePublicPlaylist(playlistId);
      publicPlaylists = publicPlaylists.filter((p) => p.id !== playlistId);
    } catch (err) {
      ctx.toast(`No se pudo eliminar la lista pública: ${err.message}`);
      return;
    }
  } else {
    privatePlaylists = privatePlaylists.filter((p) => p.id !== playlistId);
    saveStoredPlaylists(privatePlaylists);
  }

  if (selectedPlaylistId === playlistId) selectedPlaylistId = null;
  rebuildCombinedPlaylists();
  updateBadge();
  renderPlaylists();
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
  els.modalList.innerHTML = `<div style="font-size:0.85rem;color:var(--text-muted);padding:8px 0;">Cargando tus listas...</div>`;
  els.modal.classList.remove("hidden");
  await fetchPlaylists();
  renderModalList();
}

function closeAddToPlaylistModal() {
  pendingTrackForModal = null;
  els.modal.classList.add("hidden");
}

function renderModalList() {
  const editable = playlists.filter((pl) => pl.isOwner);
  if (!editable.length) {
    els.modalList.innerHTML = `<div style="font-size:0.85rem;color:var(--text-muted);padding:8px 0;">Aún no tienes ninguna lista propia. Crea la primera abajo:</div>`;
    return;
  }

  els.modalList.innerHTML = editable
    .map(
      (pl) => `
      <div class="modal-playlist-item" data-id="${ctx.escapeHtml(pl.id)}">
        <div>
          <strong>🎶 ${ctx.escapeHtml(pl.name)} <span class="pl-vis-badge ${pl.isPublic ? "public" : "private"}">${pl.isPublic ? "🌐 Pública" : "🔒 Privada"}</span></strong>
          <div style="font-size:0.76rem;color:var(--text-muted);">${(pl.items || []).length} pista${(pl.items || []).length === 1 ? "" : "s"}</div>
        </div>
        <span style="color:#a5b4fc;font-size:0.82rem;font-weight:600;">+ Añadir</span>
      </div>
    `
    )
    .join("");

  els.modalList.onclick = async (e) => {
    const row = e.target.closest(".modal-playlist-item");
    if (!row || !pendingTrackForModal) return;
    await addTrackToPlaylist(row.dataset.id, pendingTrackForModal);
    closeAddToPlaylistModal();
  };
}

export function renderPlaylists() {
  if (!ctx) return;

  if (selectedPlaylistId) {
    const pl = playlists.find((p) => p.id === selectedPlaylistId);
    if (pl) {
      if (els.filterTabs) els.filterTabs.classList.add("hidden");
      renderPlaylistDetail(pl);
      return;
    }
    selectedPlaylistId = null;
  }

  if (els.filterTabs) els.filterTabs.classList.remove("hidden");
  els.detail.classList.add("hidden");
  els.grid.classList.remove("hidden");

  const filtered = playlists.filter((pl) => {
    if (activeFilter === "public") return pl.isPublic;
    if (activeFilter === "private") return !pl.isPublic;
    return true;
  });

  if (!filtered.length) {
    const emptyMsg =
      activeFilter === "public"
        ? `<h3>No hay listas públicas todavía</h3><p>Crea una lista y márcala como <strong>🌐 Pública</strong> para compartirla con todos los usuarios.</p>`
        : activeFilter === "private"
          ? `<h3>No tienes listas privadas</h3><p>Pulsa <strong>+ Nueva Lista</strong> para crear una lista privada en este dispositivo.</p>`
          : `<h3>Aún no hay listas de reproducción</h3><p>Pulsa <strong>+ Nueva Lista</strong> o añade cualquier canción desde el buscador de <strong>Vídeos y Música</strong>.</p>`;
    els.grid.innerHTML = `<div class="empty-state">${emptyMsg}</div>`;
    return;
  }

  els.grid.innerHTML = filtered
    .map((pl) => {
      const items = pl.items || [];
      const cover = items[0]?.thumbnail || "";
      const badgeHtml = pl.isPublic
        ? `<span class="pl-vis-badge public">🌐 Pública</span>`
        : `<span class="pl-vis-badge private">🔒 Privada</span>`;
      return `
        <div class="media-card" data-id="${ctx.escapeHtml(pl.id)}">
          <div class="card-top">
            <div class="station-avatar" style="background:linear-gradient(135deg,#6366f1,#ec4899);">
              ${cover ? `<img src="${ctx.escapeHtml(cover)}" style="object-fit:cover;padding:0;" alt="" onerror="this.remove()"/>` : "🎶"}
            </div>
            <div style="min-width:0;flex:1;">
              <div class="card-title">${ctx.escapeHtml(pl.name)}${badgeHtml}</div>
              <div class="card-sub">${items.length} canción${items.length === 1 ? "" : "es"}</div>
            </div>
          </div>
          ${pl.description ? `<div class="card-desc">${ctx.escapeHtml(pl.description)}</div>` : ""}
          <div class="video-card-actions">
            <button class="btn-mini primary" data-action="play">▶ Escuchar</button>
            <button class="btn-mini" data-action="open">Ver pistas</button>
            ${
              pl.isOwner
                ? `
                  <button
                    class="btn-mini ${pl.isPublic ? "public-active" : ""}"
                    data-action="toggle-visibility"
                    title="${pl.isPublic ? "Lista pública · Pulsar para hacer privada" : "Lista privada · Pulsar para hacer pública"}"
                    style="flex:0 0 auto;padding:6px 10px;"
                  >${pl.isPublic ? "🌐" : "🔒"}</button>
                  <button class="btn-mini" data-action="rename" title="Cambiar nombre" style="flex:0 0 auto;padding:6px 10px;">✏️</button>
                  <button class="btn-mini" data-action="delete" title="Eliminar lista" style="flex:0 0 auto;padding:6px 10px;">🗑</button>
                `
                : ""
            }
          </div>
        </div>
      `;
    })
    .join("");

  els.grid.onclick = (e) => {
    const card = e.target.closest(".media-card");
    if (!card) return;
    const pl = playlists.find((p) => p.id === card.dataset.id);
    if (!pl) return;

    const actionBtn = e.target.closest("[data-action]");
    const action = actionBtn ? actionBtn.dataset.action : "open";

    if (action === "toggle-visibility") {
      e.stopPropagation();
      togglePlaylistVisibility(pl.id);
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
      playAudioTrack(pl.items[0], pl.items, 0);
      return;
    }

    selectedPlaylistId = pl.id;
    inlineSearchQuery = "";
    inlineSearchResults = [];
    renderPlaylistDetail(pl);
  };
}

function renderPlaylistDetail(pl) {
  els.grid.classList.add("hidden");
  els.detail.classList.remove("hidden");
  const items = pl.items || [];
  const existingIds = new Set(items.map((i) => i.videoId));
  const activeKey = ctx.getActiveFavKey();
  const canEdit = Boolean(pl.isOwner);
  const badgeHtml = pl.isPublic
    ? `<span class="pl-vis-badge public">🌐 Pública</span>`
    : `<span class="pl-vis-badge private">🔒 Privada</span>`;

  els.detail.innerHTML = `
    <div class="playlist-hero">
      <div>
        <h2>🎶 ${ctx.escapeHtml(pl.name)}${badgeHtml}</h2>
        <p class="subtitle">${ctx.escapeHtml(pl.description || `${items.length} pista${items.length === 1 ? "" : "s"} · Reproducción continua solo audio`)}</p>
      </div>
      <div style="display:flex;flex-wrap:wrap;gap:8px;">
        <button class="btn btn-primary" id="plPlayAllBtn" ${items.length ? "" : "disabled"}>▶ Reproducir todo (Solo Audio)</button>
        ${
          canEdit
            ? `
              <button class="btn-visibility ${pl.isPublic ? "is-public" : ""}" id="plToggleVisibilityBtn" title="${pl.isPublic ? "Cambiar a privada" : "Publicar para todos los usuarios"}">
                <span>${pl.isPublic ? "🌐 Pública" : "🔒 Privada"}</span>
              </button>
              <button class="btn btn-secondary" id="plRenameBtn">✏️ Renombrar</button>
              <button class="btn btn-danger" id="plDeleteBtn">🗑 Eliminar lista</button>
            `
            : `<button class="btn btn-secondary" id="plCopyPrivateBtn">📋 Guardar copia privada</button>`
        }
        <button class="btn btn-secondary" id="plBackBtn">← Todas las listas</button>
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

          <div class="card-panel" style="margin-bottom:20px;padding:16px;">
            <div style="font-weight:700;font-size:0.95rem;margin-bottom:10px;">➕ Añadir canciones a "${ctx.escapeHtml(pl.name)}"</div>
            <form id="plInlineSearchForm" class="search-hero-bar" style="margin-bottom:${inlineSearchResults.length ? "14px" : "0"};">
              <input
                type="text"
                id="plInlineSearchInput"
                class="input-search"
                style="max-width:none;flex:1;"
                value="${ctx.escapeHtml(inlineSearchQuery)}"
                placeholder="Busca una canción o artista para añadir aquí (ej. Alejandro Sanz, Queen, Estopa)..."
              />
              <button type="submit" class="btn btn-primary">Buscar canciones</button>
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
                            <div class="song-cover">
                              <img src="${ctx.escapeHtml(r.thumbnail)}" alt="" loading="lazy" />
                            </div>
                            <div class="song-meta">
                              <div class="song-title">${ctx.escapeHtml(r.title)}</div>
                              <div class="song-artist">${ctx.escapeHtml(r.channel)} · ${ctx.escapeHtml(r.duration)}</div>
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

    <div class="song-list" id="plSongList">
      ${
        items.length
          ? items
              .map((t, idx) => {
                const isPlaying = activeKey === `music:${t.videoId}`;
                return `
                  <div class="song-row ${isPlaying ? "playing" : ""}" data-idx="${idx}" ${canEdit ? 'draggable="true"' : ""}>
                    <span class="song-num">${isPlaying ? "▶" : idx + 1}</span>
                    <div class="song-cover">
                      ${t.thumbnail ? `<img src="${ctx.escapeHtml(t.thumbnail)}" alt="" loading="lazy"/>` : "🎵"}
                    </div>
                    <div class="song-meta">
                      <div class="song-title">${ctx.escapeHtml(t.title)}</div>
                      <div class="song-artist">${ctx.escapeHtml(t.channel || "Música")}</div>
                    </div>
                    <span class="song-duration">${ctx.escapeHtml(t.duration || "")}</span>
                    <div class="song-actions">
                      ${
                        canEdit
                          ? `
                            <button class="btn-mini" data-action="up" title="Subir posición" ${idx === 0 ? "disabled" : ""}>↑</button>
                            <button class="btn-mini" data-action="down" title="Bajar posición" ${idx === items.length - 1 ? "disabled" : ""}>↓</button>
                          `
                          : ""
                      }
                      <button class="btn-mini primary" data-action="audio">▶ Audio</button>
                      <button class="btn-mini" data-action="video" title="Abrir vídeo">🎬</button>
                      ${canEdit ? `<button class="btn-mini" data-action="remove" title="Quitar de la lista">✕</button>` : ""}
                    </div>
                  </div>
                `;
              })
              .join("")
          : `<div class="empty-state"><h3>Esta lista aún no tiene canciones</h3><p>${canEdit ? `Usa el buscador de arriba para añadir canciones directamente a <strong>${ctx.escapeHtml(pl.name)}</strong>.` : "El autor todavía no ha añadido canciones a esta lista."}</p></div>`
      }
    </div>
  `;

  document.getElementById("plBackBtn").onclick = () => {
    selectedPlaylistId = null;
    inlineSearchQuery = "";
    inlineSearchResults = [];
    renderPlaylists();
  };

  const toggleVisBtn = document.getElementById("plToggleVisibilityBtn");
  if (toggleVisBtn) {
    toggleVisBtn.onclick = () => togglePlaylistVisibility(pl.id);
  }

  const copyPrivateBtn = document.getElementById("plCopyPrivateBtn");
  if (copyPrivateBtn) {
    copyPrivateBtn.onclick = () => duplicatePublicPlaylist(pl.id);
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
      if (items.length) playAudioTrack(items[0], items, 0);
    };
  }

  // Buscador integrado dentro de la lista (solo si puede editar)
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
        inlineResultsEl.innerHTML = `<div style="padding:12px;color:#fca5a5;">Error buscando: ${ctx.escapeHtml(err.message)}</div>`;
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
    const idx = parseInt(row.dataset.idx, 10);
    const track = items[idx];
    if (!track) return;

    const actionEl = e.target.closest("[data-action]");
    const action = actionEl ? actionEl.dataset.action : "audio";

    if (action === "up" && canEdit) {
      e.stopPropagation();
      reorderPlaylistItem(pl.id, idx, idx - 1);
      return;
    }

    if (action === "down" && canEdit) {
      e.stopPropagation();
      reorderPlaylistItem(pl.id, idx, idx + 1);
      return;
    }

    if (action === "remove" && canEdit) {
      e.stopPropagation();
      removeTrackFromPlaylist(pl.id, track.id || track.videoId);
      return;
    }

    if (action === "video") {
      e.stopPropagation();
      playYouTube(track);
      return;
    }

    playAudioTrack(track, items, idx);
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
