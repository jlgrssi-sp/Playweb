import { playVideo } from "./player.js?v=4";

let tvData = { categories: [], channels: [], sources: [] };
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

export async function initTv(appCtx) {
  ctx = appCtx;

  els.refreshBtn.addEventListener("click", () => loadTvChannels(true));
  els.searchInput.addEventListener("input", () => {
    searchQuery = els.searchInput.value.trim().toLowerCase();
    renderTv();
  });

  await loadTvChannels(false);
}

async function loadTvChannels(showToast) {
  els.grid.innerHTML = `<div class="empty-state"><div class="spinner" style="margin:0 auto 12px;"></div><p>Cargando canales de televisión española en directo...</p></div>`;
  try {
    const res = await fetch("/api/tv");
    tvData = await res.json();
    const sources = (tvData.sources || []).join(" + ");
    els.subtitle.textContent = `${tvData.total || 0} canales en abierto (${sources || "TDT España"})`;
    renderCategoryChips();
    renderTv();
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

      return `
        <div class="media-card ${isPlaying ? "playing" : ""}" data-id="${ctx.escapeHtml(ch.id)}">
          <button class="card-fav ${isFav ? "active" : ""}" title="Favorito">${isFav ? "★" : "☆"}</button>
          <div class="tv-card-logo">${logoHtml}</div>
          <div>
            <div class="card-title">${ctx.escapeHtml(ch.name)}</div>
            <div class="card-sub">${ctx.escapeHtml(ch.category)} · ${signalLabel}</div>
          </div>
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

    const item = {
      favKey: `tv:${ch.name.toLowerCase()}`,
      kind: "tv",
      id: ch.id,
      name: ch.name,
      subtitle: `${ch.category} · TV España en directo`,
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
