import { playAudioTrack, playYouTube, enqueueAudioTracks } from "./player.js?v=10";
import { openAddToPlaylistModal } from "./playlists.js?v=18";

let ctx = null;
let currentMode = "music"; // music (solo audio) | video | all
let lastResults = [];
let queue = [];

const els = {
  modeTabs: document.getElementById("searchModeTabs"),
  form: document.getElementById("mediaSearchForm"),
  input: document.getElementById("mediaSearchInput"),
  quickChips: document.getElementById("searchQuickChips"),
  grid: document.getElementById("searchResultsGrid"),
  layout: document.querySelector(".search-layout"),
  queuePanel: document.getElementById("queuePanel"),
  queueList: document.getElementById("queueList"),
  clearQueueBtn: document.getElementById("clearQueueBtn"),
};

export function initSearch(appCtx) {
  ctx = appCtx;

  els.modeTabs.addEventListener("click", (e) => {
    const btn = e.target.closest(".seg-btn");
    if (!btn) return;
    currentMode = btn.dataset.mode;
    els.modeTabs.querySelectorAll(".seg-btn").forEach((b) => b.classList.toggle("active", b === btn));
    if (els.input.value.trim()) {
      performSearch(els.input.value.trim());
    } else if (lastResults.length) {
      renderResults();
    }
  });

  els.form.addEventListener("submit", (e) => {
    e.preventDefault();
    const q = els.input.value.trim();
    if (q) performSearch(q);
  });

  els.quickChips.addEventListener("click", (e) => {
    const chip = e.target.closest(".chip");
    if (!chip) return;
    const q = chip.dataset.q;
    els.input.value = q;
    performSearch(q);
  });

  els.clearQueueBtn.addEventListener("click", () => {
    queue = [];
    renderQueue();
  });

  window.addEventListener("playweb:queue-updated", (e) => {
    const det = e?.detail;
    if (!det || det.mode !== "music" || !Array.isArray(det.tracks) || !det.tracks.length) return;
    queue = det.tracks.map((t) => ({
      ...t,
      title: t.title || t.name || "Pista",
      audioOnly: true,
    }));
    renderQueue();
  });

  els.grid.innerHTML = `
    <div class="empty-state">
      <h3>Busca cualquier canción o vídeo</h3>
      <p>En <strong>Canciones (Solo Audio)</strong> escucharás música directamente sin vídeo y podrás guardarla en tus listas de reproducción.</p>
    </div>
  `;
}

export async function performSearch(query, modeOverride = null) {
  if (modeOverride) {
    currentMode = modeOverride;
    els.modeTabs.querySelectorAll(".seg-btn").forEach((b) => b.classList.toggle("active", b.dataset.mode === currentMode));
  }
  els.input.value = query;
  if (typeof ctx?.renderSkeletonCards === "function") {
    ctx.renderSkeletonCards(els.grid, 6, currentMode === "music" ? "row" : "card");
  } else {
    els.grid.innerHTML = `<div class="empty-state"><div class="spinner" style="margin:0 auto 12px;"></div><p>Buscando "${ctx.escapeHtml(query)}"...</p></div>`;
  }

  try {
    const params = new URLSearchParams({ q: query, mode: currentMode });
    const res = await fetch(`/api/search?${params.toString()}`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Error buscando contenido");
    lastResults = data.results || [];
    renderResults();
  } catch (err) {
    els.grid.innerHTML = `<div class="empty-state"><h3>No se pudo completar la búsqueda</h3><p>${ctx.escapeHtml(err.message)}</p></div>`;
  }
}

export function renderResults() {
  if (!ctx) return;
  if (!lastResults.length) {
    els.grid.innerHTML = `<div class="empty-state"><h3>Sin resultados</h3><p>Prueba con otras palabras clave.</p></div>`;
    return;
  }

  const activeKey = ctx.getActiveFavKey();

  // MODO CANCIONES: SOLO AUDIO (sin tarjetas de vídeo ni reproductor de vídeo)
  if (currentMode === "music") {
    els.grid.innerHTML = `
      <div class="song-list">
        ${lastResults
          .map((v, idx) => {
            const favKey = `music:${v.videoId}`;
            const isFav = ctx.isFavorite(favKey);
            const isPlaying = activeKey === favKey;
            return `
              <div class="song-row ${isPlaying ? "playing" : ""}" data-idx="${idx}">
                <div class="song-main">
                  <span class="song-num">${isPlaying ? "▶" : idx + 1}</span>
                  <div class="song-cover">
                    <img src="${ctx.escapeHtml(v.thumbnail)}" alt="" loading="lazy" />
                  </div>
                  <div class="song-meta">
                    <div class="song-title">${ctx.escapeHtml(v.title)}</div>
                    <div class="song-artist">${ctx.escapeHtml(v.channel)}${v.duration ? ` · ${ctx.escapeHtml(v.duration)}` : ""} · Solo Audio</div>
                  </div>
                </div>
                <div class="song-actions">
                  <button class="btn-mini primary" data-action="audio">▶ Escuchar</button>
                  <button class="btn-mini" data-action="playlist">+ Lista</button>
                  <button class="btn-mini" data-action="queue">+ Cola</button>
                  <button class="icon-btn ${isFav ? "fav-active" : ""}" data-action="fav" title="Favorito" style="width:30px;height:30px;font-size:0.85rem;">${isFav ? "★" : "☆"}</button>
                </div>
              </div>
            `;
          })
          .join("")}
      </div>
    `;

    els.grid.onclick = async (e) => {
      const row = e.target.closest(".song-row");
      if (!row) return;
      const idx = parseInt(row.dataset.idx, 10);
      const track = lastResults[idx];
      if (!track) return;

      const actionEl = e.target.closest("[data-action]");
      const action = actionEl ? actionEl.dataset.action : "audio";

      if (action === "fav") {
        e.stopPropagation();
        ctx.toggleFavorite({
          favKey: `music:${track.videoId}`,
          kind: "music",
          videoId: track.videoId,
          name: track.title,
          subtitle: `${track.channel} · ${track.duration} · Solo Audio`,
          channel: track.channel,
          duration: track.duration,
          thumbnail: track.thumbnail,
        });
        renderResults();
        return;
      }

      if (action === "playlist") {
        e.stopPropagation();
        openAddToPlaylistModal({ ...track, audioOnly: true });
        return;
      }

      if (action === "queue") {
        e.stopPropagation();
        const result = await enqueueAudioTracks({ ...track, audioOnly: true });
        if (result.started) {
          ctx.toast(`▶ Reproduciendo y añadiendo "${track.title}" a la cola`);
        } else if (result.count > 0) {
          ctx.toast(`✓ "${track.title}" añadida a la cola de reproducción`);
        } else {
          ctx.toast(`"${track.title}" ya está en la cola`);
        }
        return;
      }

      playAudioTrack(track, lastResults, idx);
      renderResults();
    };
    return;
  }

  // MODO VÍDEOS O TODO
  els.grid.innerHTML = lastResults
    .map((v, idx) => {
      const favKey = `yt:${v.videoId}`;
      const isFav = ctx.isFavorite(favKey);
      return `
        <div class="media-card video-card" data-idx="${idx}">
          <div class="video-thumb-wrap">
            <img src="${ctx.escapeHtml(v.thumbnail)}" alt="" loading="lazy" />
            <span class="video-duration">${ctx.escapeHtml(v.duration)}</span>
            <button class="card-fav ${isFav ? "active" : ""}" data-action="fav" title="Favorito">${isFav ? "★" : "☆"}</button>
          </div>
          <div class="video-card-body">
            <div class="card-title">${ctx.escapeHtml(v.title)}</div>
            <div class="card-sub">${ctx.escapeHtml(v.channel)}${v.views ? ` · ${ctx.escapeHtml(v.views)}` : ""}</div>
            <div class="video-card-actions">
              <button class="btn-mini primary" data-action="video">▶ Vídeo</button>
              <button class="btn-mini" data-action="audio" title="Escuchar solo audio">🎵 Audio</button>
              <button class="btn-mini" data-action="playlist">+ Lista</button>
            </div>
          </div>
        </div>
      `;
    })
    .join("");

  els.grid.onclick = (e) => {
    const card = e.target.closest(".video-card");
    if (!card) return;
    const idx = parseInt(card.dataset.idx, 10);
    const video = lastResults[idx];
    if (!video) return;

    const actionEl = e.target.closest("[data-action]");
    const action = actionEl ? actionEl.dataset.action : "video";

    if (action === "fav") {
      e.stopPropagation();
      ctx.toggleFavorite({
        favKey: `yt:${video.videoId}`,
        kind: "youtube",
        videoId: video.videoId,
        name: video.title,
        subtitle: `${video.channel} · ${video.duration}`,
        thumbnail: video.thumbnail,
        isLive: !!video.isLive,
      });
      renderResults();
      return;
    }

    if (action === "playlist") {
      e.stopPropagation();
      openAddToPlaylistModal({ ...video, audioOnly: false });
      return;
    }

    if (action === "audio") {
      e.stopPropagation();
      playAudioTrack(video, lastResults, idx);
      return;
    }

    playYouTube(video);
  };
}

function renderQueue() {
  const hasQueue = queue.length > 0;
  els.queuePanel.classList.toggle("hidden", !hasQueue);
  els.layout.classList.toggle("has-queue", hasQueue);

  if (!hasQueue) return;

  els.queueList.innerHTML = queue
    .map(
      (v, idx) => `
      <div class="queue-item" data-idx="${idx}">
        <img src="${ctx.escapeHtml(v.thumbnail)}" alt="" />
        <div class="queue-item-title">${ctx.escapeHtml(v.title)}</div>
        <button class="icon-btn" data-remove="${idx}" style="width:28px;height:28px;font-size:0.75rem;">✕</button>
      </div>
    `
    )
    .join("");

  els.queueList.onclick = (e) => {
    const rem = e.target.closest("[data-remove]");
    if (rem) {
      e.stopPropagation();
      queue.splice(parseInt(rem.dataset.remove, 10), 1);
      renderQueue();
      return;
    }
    const row = e.target.closest(".queue-item");
    if (!row) return;
    const idx = parseInt(row.dataset.idx, 10);
    const v = queue[idx];
    if (!v) return;
    if (v.audioOnly) {
      playAudioTrack(v, queue, idx);
    } else {
      playYouTube(v);
    }
  };
}
