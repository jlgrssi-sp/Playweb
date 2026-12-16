import { playVideo } from "./player.js?v=10";

let tvData = { categories: [], channels: [], sources: [] };
let tvEpg = { byId: {}, byName: {} };
let currentCat = "all";
let searchQuery = "";
let ctx = null;

const els = {
  subtitle: document.getElementById("tvSourceSubtitle"),
  refreshBtn: document.getElementById("refreshTvBtn"),
  searchInput: document.getElementById("tvSearchInput"),
  catChips: document.getElementById("tvCategoryChips"),
  grid: document.getElementById("tvGrid"),
};

function normChannelName(name) {
  return String(name || "")
    .trim()
    .toLowerCase()
    .replace(/\s*\(.*?\)\s*/g, " ")
    .replace(/\b(hd|sd|fhd|uhd|4k|es|esp)\b/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function formatHour(ts) {
  if (!ts) return "";
  try {
    return new Date(ts * 1000).toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" });
  } catch {
    return "";
  }
}

function getChannelEpg(ch) {
  const epgId = String(ch.epgId || "").trim().toLowerCase();
  if (epgId && tvEpg.byId?.[epgId]) return tvEpg.byId[epgId];
  const nk = normChannelName(ch.name);
  if (nk && tvEpg.byName?.[nk]) return tvEpg.byName[nk];
  return null;
}

export function renderEpgHtml(epgEntry, escapeFn) {
  if (!epgEntry || (!epgEntry.now && !epgEntry.next)) return "";
  const nowHtml = epgEntry.now
    ? `<div class="epg-line epg-now"><span class="epg-tag">Ahora</span>${epgEntry.now.start ? `<span class="epg-time">${escapeFn(formatHour(epgEntry.now.start))}</span>` : ""}<span class="epg-title">${escapeFn(epgEntry.now.title)}</span></div>`
    : "";
  const nextHtml = epgEntry.next
    ? `<div class="epg-line epg-next"><span class="epg-tag">Después</span>${epgEntry.next.start ? `<span class="epg-time">${escapeFn(formatHour(epgEntry.next.start))}</span>` : ""}<span class="epg-title">${escapeFn(epgEntry.next.title)}</span></div>`
    : "";
  return `<div class="epg-box">${nowHtml}${nextHtml}</div>`;
}

export async function initTv(appCtx) {
  ctx = appCtx;

  els.refreshBtn.addEventListener("click", () => loadTvChannels(true));
  els.searchInput.addEventListener("input", () => {
    searchQuery = els.searchInput.value.trim().toLowerCase();
    renderTv();
  });

  await loadTvChannels(false);
  setInterval(() => {
    if (document.getElementById("view-tv")?.classList.contains("active")) {
      loadTvEpg();
    }
  }, 5 * 60 * 1000);
}

async function loadTvEpg() {
  try {
    const res = await fetch("/api/tv/epg", { cache: "no-store" });
    if (!res.ok) return;
    const data = await res.json();
    if (data && (data.byId || data.byName)) {
      tvEpg = { byId: data.byId || {}, byName: data.byName || {} };
      renderTv();
    }
  } catch (_) {}
}

async function loadTvChannels(showToast) {
  if (typeof ctx?.renderSkeletonCards === "function") {
    ctx.renderSkeletonCards(els.grid, 10, "card");
  } else {
    els.grid.innerHTML = `<div class="empty-state"><div class="spinner" style="margin:0 auto 12px;"></div><p>Cargando canales de televisión española en directo...</p></div>`;
  }
  try {
    const res = await fetch("/api/tv");
    tvData = await res.json();
    const sources = (tvData.sources || []).join(" + ");
    els.subtitle.textContent = `${tvData.total || 0} canales en abierto (${sources || "TDT España"})`;
    renderCategoryChips();
    renderTv();
    loadTvEpg();
    if (showToast) ctx.toast("Lista de TV actualizada");
  } catch (err) {
    els.subtitle.textContent = "Error al cargar canales";
    els.grid.innerHTML = `<div class="empty-state"><h3>No se pudo cargar la TV</h3><p>${err.message}</p></div>`;
  }
}

function renderCategoryChips() {
  const cats = tvData.categories || [];
  els.catChips.innerHTML =
    `<button class="chip ${currentCat === "all" ? "active" : ""}" data-cat="all">Todos (${tvData.channels.length})</button>` +
    cats
      .map((c) => `<button class="chip ${currentCat === c ? "active" : ""}" data-cat="${ctx.escapeHtml(c)}">${ctx.escapeHtml(c)}</button>`)
      .join("");

  els.catChips.onclick = (e) => {
    const chip = e.target.closest(".chip");
    if (!chip) return;
    currentCat = chip.dataset.cat;
    renderCategoryChips();
    renderTv();
  };
}

export function renderTv() {
  if (!ctx) return;

  const list = (tvData.channels || []).filter((ch) => {
    if (currentCat !== "all" && ch.category !== currentCat) return false;
    if (searchQuery) {
      const hay = `${ch.name} ${ch.category} ${ch.ambit || ""}`.toLowerCase();
      if (!hay.includes(searchQuery)) return false;
    }
    return true;
  });

  if (!list.length) {
    els.grid.innerHTML = `<div class="empty-state"><h3>No hay canales que coincidan</h3><p>Prueba con otra categoría o búsqueda.</p></div>`;
    return;
  }

  const activeKey = ctx.getActiveFavKey();

  els.grid.innerHTML = list
    .map((ch) => {
      const favKey = `tv:${ch.name.toLowerCase()}`;
      const isFav = ctx.isFavorite(favKey);
      const isPlaying = activeKey === favKey;
      const logoHtml = ch.logo
        ? `<img src="${ctx.escapeHtml(ch.logo)}" alt="${ctx.escapeHtml(ch.name)}" loading="lazy" onerror="this.outerHTML='<div class=tv-placeholder>${ctx.escapeHtml(ch.name.slice(0, 3).toUpperCase())}</div>'" />`
        : `<div class="tv-placeholder">${ctx.escapeHtml(ch.name.slice(0, 3).toUpperCase())}</div>`;

      const opts = ch.options || [];
      const hasDirectStream = opts.some((o) => (o.format || "").toLowerCase() !== "web");
      const signalLabel = hasDirectStream
        ? `${opts.length} señal${opts.length > 1 ? "es" : ""}`
        : "Directo oficial";
      const epgHtml = renderEpgHtml(getChannelEpg(ch), ctx.escapeHtml);

      return `
        <div class="media-card ${isPlaying ? "playing" : ""}" data-id="${ctx.escapeHtml(ch.id)}">
          <button class="card-fav ${isFav ? "active" : ""}" title="Favorito">${isFav ? "★" : "☆"}</button>
          <div class="tv-card-logo">${logoHtml}</div>
          <div>
            <div class="card-title">${ctx.escapeHtml(ch.name)}</div>
            <div class="card-sub">${ctx.escapeHtml(ch.category)} · ${signalLabel}</div>
          </div>
          ${epgHtml}
        </div>
      `;
    })
    .join("");

  els.grid.onclick = (e) => {
    const favBtn = e.target.closest(".card-fav");
    const card = e.target.closest(".media-card");
    if (!card) return;
    const ch = list.find((c) => c.id === card.dataset.id);
    if (!ch) return;

    const epg = getChannelEpg(ch);
    const epgSub = epg?.now?.title ? ` · Ahora: ${epg.now.title}` : "";
    const item = {
      favKey: `tv:${ch.name.toLowerCase()}`,
      kind: "tv",
      id: ch.id,
      name: ch.name,
      subtitle: `${ch.category} · TV España${epgSub}`,
      logo: ch.logo || "",
      web: ch.web || "",
      options: ch.options || [],
      isLive: true,
    };

    if (favBtn) {
      e.stopPropagation();
      ctx.toggleFavorite(item);
      renderTv();
      return;
    }

    playVideo(item);
    renderTv();
  };
}
