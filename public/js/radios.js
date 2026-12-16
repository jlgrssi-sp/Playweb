import { playRadio } from "./player.js?v=10";

let radioData = { groups: [], stations: [] };
let directoryStations = [];
let directoryLoaded = false;
let currentType = "all"; // all | musica | programas | directorio
let currentGroup = "all";
let searchQuery = "";
let ctx = null;

const els = {
  typeFilter: document.getElementById("radioTypeFilter"),
  searchInput: document.getElementById("radioSearchInput"),
  groupChips: document.getElementById("radioGroupChips"),
  grid: document.getElementById("radioGrid"),
};

export async function initRadios(appCtx) {
  ctx = appCtx;

  els.typeFilter.addEventListener("click", (e) => {
    const btn = e.target.closest(".seg-btn");
    if (!btn) return;
    els.typeFilter.querySelectorAll(".seg-btn").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    currentType = btn.dataset.type;
    currentGroup = "all";
    if (currentType === "directorio" && !directoryLoaded) {
      loadDirectory();
    } else {
      renderChips();
      renderRadios();
    }
  });

  let debounce = null;
  els.searchInput.addEventListener("input", () => {
    searchQuery = els.searchInput.value.trim();
    clearTimeout(debounce);
    debounce = setTimeout(() => {
      if (currentType === "directorio") {
        loadDirectory(searchQuery);
      } else {
        renderRadios();
      }
    }, 250);
  });

  await loadCuratedRadios();
}

async function loadCuratedRadios() {
  if (typeof ctx?.renderSkeletonCards === "function") {
    ctx.renderSkeletonCards(els.grid, 10, "card");
  }
  try {
    const res = await fetch("/api/radios");
    radioData = await res.json();
    renderChips();
    renderRadios();
  } catch (err) {
    els.grid.innerHTML = `<div class="empty-state"><h3>Error cargando emisoras</h3><p>${err.message}</p></div>`;
  }
}

async function loadDirectory(q = "", tag = "") {
  if (typeof ctx?.renderSkeletonCards === "function") {
    ctx.renderSkeletonCards(els.grid, 10, "card");
  } else {
    els.grid.innerHTML = `<div class="empty-state"><div class="spinner" style="margin:0 auto 12px;"></div><p>Buscando emisoras españolas en el directorio...</p></div>`;
  }
  renderChips();
  try {
    const params = new URLSearchParams({ limit: "90" });
    if (q) params.set("q", q);
    if (tag && tag !== "all") params.set("tag", tag);
    const res = await fetch(`/api/radios/directory?${params.toString()}`);
    const data = await res.json();
    directoryStations = data.stations || [];
    directoryLoaded = true;
    renderRadios();
  } catch (err) {
    els.grid.innerHTML = `<div class="empty-state"><h3>No se pudo conectar al directorio</h3><p>Puedes seguir usando el catálogo principal de radios españolas.</p></div>`;
  }
}

function renderChips() {
  if (currentType === "directorio") {
    const dirTags = [
      { id: "all", name: "Más escuchadas" },
      { id: "pop", name: "Pop" },
      { id: "rock", name: "Rock" },
      { id: "news", name: "Noticias" },
      { id: "80s", name: "80s / 90s" },
      { id: "flamenco", name: "Flamenco" },
      { id: "dance", name: "Electrónica / Dance" },
      { id: "classical", name: "Clásica" },
      { id: "jazz", name: "Jazz" },
      { id: "latin", name: "Latina" },
    ];
    els.groupChips.innerHTML = dirTags
      .map((t) => `<button class="chip ${currentGroup === t.id ? "active" : ""}" data-group="${t.id}">${t.name}</button>`)
      .join("");
    els.groupChips.onclick = (e) => {
      const chip = e.target.closest(".chip");
      if (!chip) return;
      currentGroup = chip.dataset.group;
      loadDirectory(searchQuery, currentGroup);
    };
    return;
  }

  const groups = radioData.groups.filter((g) => currentType === "all" || g.type === currentType);
  els.groupChips.innerHTML =
    `<button class="chip ${currentGroup === "all" ? "active" : ""}" data-group="all">Todos los estilos y programas</button>` +
    groups
      .map((g) => `<button class="chip ${currentGroup === g.id ? "active" : ""}" data-group="${g.id}">${g.name}</button>`)
      .join("");

  els.groupChips.onclick = (e) => {
    const chip = e.target.closest(".chip");
    if (!chip) return;
    currentGroup = chip.dataset.group;
    renderChips();
    renderRadios();
  };
}

export function renderRadios() {
  if (!ctx) return;

  const groupMap = Object.fromEntries((radioData.groups || []).map((g) => [g.id, g]));
  let list = [];

  if (currentType === "directorio") {
    list = directoryStations;
  } else {
    const q = searchQuery.toLowerCase();
    list = (radioData.stations || []).filter((s) => {
      const g = groupMap[s.group];
      if (currentType !== "all" && g && g.type !== currentType) return false;
      if (currentGroup !== "all" && s.group !== currentGroup) return false;
      if (q) {
        const hay = `${s.name} ${s.desc || ""} ${(s.tags || []).join(" ")} ${g ? g.name : ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  if (!list.length) {
    els.grid.innerHTML = `<div class="empty-state"><h3>Sin resultados</h3><p>Prueba con otro término o cambia el filtro de estilo.</p></div>`;
    return;
  }

  const activeKey = ctx.getActiveFavKey();

  els.grid.innerHTML = list
    .map((s) => {
      const g = groupMap[s.group];
      const groupName = g ? g.name : (s.state || "Radio España");
      const favKey = `radio:${s.id || s.stream}`;
      const isFav = ctx.isFavorite(favKey);
      const isPlaying = activeKey === favKey;
      const initials = (s.name || "FM").slice(0, 2).toUpperCase();
      const avatarHtml = s.logo
        ? `<img src="${ctx.escapeHtml(s.logo)}" alt="${ctx.escapeHtml(s.name)}" loading="lazy" onerror="this.style.display='none';if(this.nextElementSibling)this.nextElementSibling.style.display='grid'" /><span class="avatar-fallback" style="display:none;">${ctx.escapeHtml(initials)}</span>`
        : `<span class="avatar-fallback">${ctx.escapeHtml(initials)}</span>`;

      return `
        <div class="media-card ${isPlaying ? "playing" : ""}" data-id="${ctx.escapeHtml(s.id)}">
          <button class="card-fav ${isFav ? "active" : ""}" data-fav="${ctx.escapeHtml(favKey)}" title="Favorito">${isFav ? "★" : "☆"}</button>
          <div class="card-top">
            <div class="station-avatar radio-station-avatar" style="background:${s.color || "#3b82f6"}">${avatarHtml}</div>
            <div style="min-width:0;flex:1;">
              <div class="card-title">${ctx.escapeHtml(s.name)}</div>
              <div class="card-sub">${ctx.escapeHtml(groupName)}${s.bitrate ? ` · ${s.bitrate} kbps` : ""}</div>
            </div>
          </div>
          ${s.desc ? `<div class="card-desc">${ctx.escapeHtml(s.desc)}</div>` : ""}
          <div class="tags-row">
            ${(s.tags || []).slice(0, 4).map((t) => `<span class="tag">${ctx.escapeHtml(t)}</span>`).join("")}
          </div>
        </div>
      `;
    })
    .join("");

  els.grid.onclick = (e) => {
    const favBtn = e.target.closest(".card-fav");
    const card = e.target.closest(".media-card");
    if (!card) return;
    const st = list.find((item) => item.id === card.dataset.id);
    if (!st) return;
    const g = groupMap[st.group];
    const enriched = {
      ...st,
      favKey: `radio:${st.id || st.stream}`,
      kind: "radio",
      groupName: g ? g.name : (st.state || "Radio España"),
    };

    if (favBtn) {
      e.stopPropagation();
      ctx.toggleFavorite(enriched);
      renderRadios();
      return;
    }

    playRadio(enriched);
    renderRadios();
  };
}
