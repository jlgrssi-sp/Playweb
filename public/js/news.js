import { playAudioTrack, playRadio, playYouTube } from "./player.js?v=9";

let ctx = null;
let currentPeriod = "day"; // day | week | month
let currentCategory = "all"; // all | espana | internacional | deportes | politica | economia | entretenimiento
let currentMedia = "all"; // all | article | video | audio
let currentQuery = "";
let currentItems = [];
let fetchSeq = 0;

// Estado de locución por voz (SpeechSynthesis)
let speechQueue = [];
let speechIndex = -1;
let speechPaused = false;
let speechActiveItemId = "";
let activeReaderItem = null;
let activeReaderParagraphs = [];

const els = {
  periodTabs: document.getElementById("newsPeriodTabs"),
  categoryTabs: document.getElementById("newsCategoryTabs"),
  mediaTabs: document.getElementById("newsMediaFilterTabs"),
  searchForm: document.getElementById("newsSearchForm"),
  searchInput: document.getElementById("newsSearchInput"),
  clearSearchBtn: document.getElementById("newsClearSearchBtn"),
  speakAllBtn: document.getElementById("newsSpeakAllBtn"),
  refreshBtn: document.getElementById("newsRefreshBtn"),
  speechBanner: document.getElementById("newsSpeechBanner"),
  speechTitle: document.getElementById("newsSpeechTitle"),
  speechPauseBtn: document.getElementById("newsSpeechPauseBtn"),
  speechNextBtn: document.getElementById("newsSpeechNextBtn"),
  speechStopBtn: document.getElementById("newsSpeechStopBtn"),
  grid: document.getElementById("newsGrid"),
  readerModal: document.getElementById("newsReaderModal"),
  readerSource: document.getElementById("newsReaderSource"),
  readerDate: document.getElementById("newsReaderDate"),
  readerTitle: document.getElementById("newsReaderTitle"),
  readerSpeakBtn: document.getElementById("newsReaderSpeakBtn"),
  readerOriginalLink: document.getElementById("newsReaderOriginalLink"),
  readerImageWrap: document.getElementById("newsReaderImageWrap"),
  readerImage: document.getElementById("newsReaderImage"),
  readerBody: document.getElementById("newsReaderBody"),
  closeReaderBtn: document.getElementById("closeNewsReaderBtn"),
};

function hasSpeechSupport() {
  return typeof window !== "undefined" && "speechSynthesis" in window && typeof SpeechSynthesisUtterance === "function";
}

function pickSpanishVoice() {
  if (!hasSpeechSupport()) return null;
  const voices = window.speechSynthesis.getVoices() || [];
  return (
    voices.find((v) => /^es[-_]ES/i.test(v.lang)) ||
    voices.find((v) => /^es/i.test(v.lang)) ||
    null
  );
}

function syncSpeechUI() {
  const active = speechQueue.length > 0 && speechIndex >= 0 && speechIndex < speechQueue.length;
  if (els.speechBanner) els.speechBanner.classList.toggle("hidden", !active);
  if (els.speakAllBtn) {
    els.speakAllBtn.textContent = active ? "⏹ Detener locución" : "🎙️ Oír titulares";
  }
  if (els.speechPauseBtn) {
    els.speechPauseBtn.textContent = speechPaused ? "▶ Reanudar" : "⏸ Pausar";
  }
  if (els.speechNextBtn) {
    els.speechNextBtn.disabled = !active || speechIndex >= speechQueue.length - 1;
  }
  if (active && els.speechTitle) {
    const cur = speechQueue[speechIndex];
    els.speechTitle.textContent = `${speechIndex + 1}/${speechQueue.length} · ${cur.label || cur.title}`;
  }
  if (els.readerSpeakBtn && activeReaderItem) {
    const readingThis = active && speechActiveItemId === activeReaderItem.id;
    els.readerSpeakBtn.textContent = readingThis ? "⏹ Detener lectura" : "🎙️ Escuchar artículo";
  }
  if (els.grid) {
    els.grid.querySelectorAll(".news-card").forEach((card) => {
      card.classList.toggle("is-speaking", active && card.dataset.newsId === speechActiveItemId);
    });
  }
}

export function stopNewsSpeech() {
  speechQueue = [];
  speechIndex = -1;
  speechPaused = false;
  speechActiveItemId = "";
  if (hasSpeechSupport()) {
    try {
      window.speechSynthesis.cancel();
    } catch (_) {}
  }
  syncSpeechUI();
}

function speakChunkAt(idx) {
  if (!hasSpeechSupport()) {
    ctx?.toast("Tu navegador no soporta lectura por voz.");
    return;
  }
  if (idx < 0 || idx >= speechQueue.length) {
    stopNewsSpeech();
    return;
  }
  speechIndex = idx;
  speechPaused = false;
  const entry = speechQueue[idx];
  speechActiveItemId = entry.itemId || "";
  syncSpeechUI();

  try {
    window.speechSynthesis.cancel();
  } catch (_) {}

  const utter = new SpeechSynthesisUtterance(entry.text);
  const voice = pickSpanishVoice();
  if (voice) utter.voice = voice;
  utter.lang = voice?.lang || "es-ES";
  utter.rate = 1.02;

  utter.onend = () => {
    if (speechQueue.length === 0 || speechIndex !== idx) return;
    if (idx + 1 < speechQueue.length) {
      speakChunkAt(idx + 1);
    } else {
      stopNewsSpeech();
    }
  };
  utter.onerror = () => {
    if (speechIndex === idx) {
      stopNewsSpeech();
    }
  };
  window.speechSynthesis.speak(utter);
}

function toggleSpeakHeadlineQueue() {
  if (!hasSpeechSupport()) {
    ctx?.toast("Lectura por voz no disponible en este navegador.");
    return;
  }
  const active = speechQueue.length > 0 && speechIndex >= 0;
  if (active) {
    stopNewsSpeech();
    return;
  }
  if (!currentItems.length) {
    ctx?.toast("No hay noticias cargadas para leer.");
    return;
  }
  speechQueue = currentItems.slice(0, 12).map((item, i) => ({
    itemId: item.id,
    label: item.source ? `${item.source}: ${item.title}` : item.title,
    text: `Noticia ${i + 1}. ${item.source ? item.source + "." : ""} ${item.title}. ${item.summary || ""}`,
  }));
  speakChunkAt(0);
}

function speakSingleItem(item, customParagraphs = null) {
  if (!hasSpeechSupport()) {
    ctx?.toast("Lectura por voz no disponible en este navegador.");
    return;
  }
  const active = speechQueue.length > 0 && speechActiveItemId === item.id;
  if (active) {
    stopNewsSpeech();
    return;
  }
  const parts = Array.isArray(customParagraphs) && customParagraphs.length
    ? [`${item.title}.`, ...customParagraphs]
    : [`${item.source ? item.source + "." : ""} ${item.title}. ${item.summary || ""}`];

  speechQueue = parts.map((txt, idx) => ({
    itemId: item.id,
    label: idx === 0 ? item.title : `${item.title} (${idx + 1}/${parts.length})`,
    text: txt,
  }));
  speakChunkAt(0);
}

function closeNewsReader() {
  if (!els.readerModal) return;
  els.readerModal.classList.add("hidden");
  activeReaderItem = null;
  activeReaderParagraphs = [];
}

async function openNewsReader(item) {
  if (!els.readerModal) return;
  activeReaderItem = item;
  const initialRssParas = Array.isArray(item.rssParagraphs) ? item.rssParagraphs : [];
  activeReaderParagraphs = initialRssParas;
  els.readerSource.textContent = item.source || "Prensa";
  els.readerDate.textContent = item.publishedLabel || "";
  els.readerTitle.textContent = item.title || "Noticia";
  if (item.url) {
    els.readerOriginalLink.href = item.url;
    els.readerOriginalLink.classList.remove("hidden");
  } else {
    els.readerOriginalLink.classList.add("hidden");
  }
  if (item.image) {
    els.readerImage.src = item.image;
    els.readerImageWrap.classList.remove("hidden");
  } else {
    els.readerImageWrap.classList.add("hidden");
  }
  if (initialRssParas.length > 0) {
    els.readerBody.innerHTML =
      initialRssParas.map((p) => `<p>${ctx.escapeHtml(p)}</p>`).join("") +
      `<div class="news-reader-notice">Comprobando texto ampliado del medio...</div>`;
  } else {
    els.readerBody.innerHTML = `
      ${item.summary ? `<p class="news-reader-lead">${ctx.escapeHtml(item.summary)}</p>` : ""}
      <div class="news-reader-notice">Cargando cuerpo completo del artículo...</div>
    `;
  }
  els.readerModal.classList.remove("hidden");
  syncSpeechUI();

  if (!item.url) {
    els.readerBody.innerHTML = initialRssParas.length > 0
      ? initialRssParas.map((p) => `<p>${ctx.escapeHtml(p)}</p>`).join("")
      : item.summary
      ? `<p>${ctx.escapeHtml(item.summary)}</p>`
      : `<div class="news-reader-notice">Este elemento no dispone de texto ampliado.</div>`;
    return;
  }

  try {
    const res = await fetch(`/api/news/article?url=${encodeURIComponent(item.url)}`);
    const data = await res.json();
    if (!activeReaderItem || activeReaderItem.id !== item.id) return;
    if (!res.ok || !data.ok) {
      throw new Error(data.error || "No se pudo extraer el texto completo");
    }

    if (data.image && !item.image) {
      els.readerImage.src = data.image;
      els.readerImageWrap.classList.remove("hidden");
    }
    if (data.source && !item.source) {
      els.readerSource.textContent = data.source;
    }
    if (data.sourceUrl) {
      els.readerOriginalLink.href = data.sourceUrl;
    }

    const webParas = Array.isArray(data.paragraphs) ? data.paragraphs : [];
    const paras = webParas.length >= initialRssParas.length ? webParas : initialRssParas;
    activeReaderParagraphs = paras;

    if (paras.length > 0) {
      const lead = item.summary && !paras[0].startsWith(item.summary.slice(0, 30))
        ? `<p class="news-reader-lead">${ctx.escapeHtml(item.summary)}</p>`
        : "";
      els.readerBody.innerHTML =
        lead + paras.map((p) => `<p>${ctx.escapeHtml(p)}</p>`).join("");
    } else {
      const desc = data.description || item.summary || "";
      els.readerBody.innerHTML = `
        ${desc ? `<p class="news-reader-lead">${ctx.escapeHtml(desc)}</p>` : ""}
        <div class="news-reader-notice">
          Este medio protege el texto completo bajo suscripción o muro JavaScript estricto. Puedes pulsar <strong>"🎙️ Escuchar artículo"</strong> o abrir el enlace directo arriba.
        </div>
      `;
    }
  } catch (err) {
    if (!activeReaderItem || activeReaderItem.id !== item.id) return;
    if (initialRssParas.length > 0) {
      els.readerBody.innerHTML = initialRssParas.map((p) => `<p>${ctx.escapeHtml(p)}</p>`).join("");
      return;
    }
    els.readerBody.innerHTML = `
      ${item.summary ? `<p class="news-reader-lead">${ctx.escapeHtml(item.summary)}</p>` : ""}
      <div class="news-reader-notice">
        No se pudo extraer el texto completo (${ctx.escapeHtml(err.message)}). Puedes abrir el medio original arriba o escucharlo pulsando "🎙️ Escuchar artículo".
      </div>
    `;
  }
}

function triggerNewsPlayVideo(item) {
  stopNewsSpeech();
  playYouTube({
    videoId: item.videoId,
    title: item.title,
    channel: item.source || "Noticias",
    duration: item.duration || "",
    thumbnail: item.image || "",
    isLive: !!item.isLive,
  });
}

function triggerNewsPlayAudio(item) {
  stopNewsSpeech();
  if (item.videoId) {
    playAudioTrack(
      {
        videoId: item.videoId,
        title: item.title,
        channel: item.source || "Noticias Audio",
        duration: item.duration || "",
        thumbnail: item.image || "",
        audioOnly: true,
      },
      null,
      0,
      null
    );
    return;
  }
  if (item.audioUrl) {
    playRadio({
      id: item.id,
      name: item.title,
      groupName: item.source || "Boletín de noticias",
      stream: item.audioUrl,
      logo: item.image || "",
      color: "#4f46e5",
    });
  }
}

function renderNewsCards() {
  if (!els.grid) return;
  if (!currentItems.length) {
    els.grid.innerHTML = `<div class="empty-state">No se encontraron noticias para esta combinación de fecha, categoría y búsqueda.</div>`;
    return;
  }

  els.grid.innerHTML = currentItems
    .map((item, idx) => {
      const formatBadge =
        item.mediaType === "video"
          ? `<span class="news-format-badge is-video">🎬 Vídeo</span>`
          : item.mediaType === "audio"
          ? `<span class="news-format-badge is-audio">🎙️ Audio</span>`
          : `<span class="news-format-badge">📰 Prensa</span>`;

      const fallbackIcon = item.mediaType === "video" ? "🎬" : item.mediaType === "audio" ? "🎙️" : "📰";
      const thumbHtml = item.image
        ? `<img src="${ctx.escapeHtml(item.image)}" alt="" loading="lazy" onerror="this.remove()" />`
        : `<span class="news-thumb-fallback">${fallbackIcon}</span>`;

      // Botones adaptados dinámicamente según la fuente de la noticia
      let actionsHtml = "";
      if (item.mediaType === "video" && item.videoId) {
        actionsHtml = `
          <button type="button" class="btn-mini primary" data-news-action="video" data-idx="${idx}">▶ Ver vídeo</button>
          <button type="button" class="btn-mini" data-news-action="audio" data-idx="${idx}">🎧 Oír audio</button>
        `;
      } else if (item.mediaType === "audio" && item.audioUrl) {
        actionsHtml = `
          <button type="button" class="btn-mini primary" data-news-action="audio" data-idx="${idx}">🎧 Escuchar</button>
          ${item.url || item.summary ? `<button type="button" class="btn-mini" data-news-action="read" data-idx="${idx}">📖 Ver ficha</button>` : ""}
        `;
      } else {
        actionsHtml = `
          <button type="button" class="btn-mini primary" data-news-action="read" data-idx="${idx}">📖 Leer</button>
          <button type="button" class="btn-mini" data-news-action="speak" data-idx="${idx}">🎙️ Oír</button>
        `;
      }

      return `
        <article class="media-card news-card" data-idx="${idx}" data-news-id="${ctx.escapeHtml(item.id)}">
          <div class="news-thumb-wrap">
            ${thumbHtml}
            ${formatBadge}
          </div>
          <div class="news-meta-row">
            <span class="news-source-pill">${ctx.escapeHtml(item.source || "Actualidad")}</span>
            <span>${ctx.escapeHtml(item.publishedLabel || "")}</span>
          </div>
          <div class="news-card-title">${ctx.escapeHtml(item.title)}</div>
          ${item.summary ? `<div class="news-card-summary">${ctx.escapeHtml(item.summary)}</div>` : ""}
          <div class="news-card-actions">${actionsHtml}</div>
        </article>
      `;
    })
    .join("");
  syncSpeechUI();
}

export async function loadNews({ forceRefresh = false } = {}) {
  const seq = ++fetchSeq;
  if (els.grid) ctx?.renderSkeletonCards(els.grid, 6);
  const params = new URLSearchParams({
    period: currentPeriod,
    category: currentCategory,
    media: currentMedia,
    q: currentQuery,
  });
  if (forceRefresh) params.set("_t", String(Date.now()));

  try {
    const res = await fetch(`/api/news?${params.toString()}`);
    const data = await res.json();
    if (seq !== fetchSeq) return;
    if (!res.ok) throw new Error(data.error || "Error al cargar noticias");
    currentItems = Array.isArray(data.items) ? data.items : [];
    renderNewsCards();
  } catch (err) {
    if (seq !== fetchSeq) return;
    if (els.grid) {
      els.grid.innerHTML = `<div class="empty-state">No se pudieron cargar las noticias (${ctx.escapeHtml(err.message)}).</div>`;
    }
  }
}

export function setNewsFilter({ category = null, period = null, media = null, query = null } = {}) {
  let changed = false;
  if (period && ["day", "week", "month"].includes(period) && period !== currentPeriod) {
    currentPeriod = period;
    els.periodTabs?.querySelectorAll(".seg-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.period === currentPeriod);
    });
    changed = true;
  }
  if (category && category !== currentCategory) {
    currentCategory = category;
    els.categoryTabs?.querySelectorAll(".chip").forEach((c) => {
      c.classList.toggle("active", c.dataset.category === currentCategory);
    });
    changed = true;
  }
  if (media && ["all", "article", "video", "audio"].includes(media) && media !== currentMedia) {
    currentMedia = media;
    els.mediaTabs?.querySelectorAll(".seg-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.media === currentMedia);
    });
    changed = true;
  }
  if (query !== null && query !== currentQuery) {
    currentQuery = query.trim();
    if (els.searchInput) els.searchInput.value = currentQuery;
    if (els.clearSearchBtn) els.clearSearchBtn.classList.toggle("hidden", !currentQuery);
    changed = true;
  }
  if (changed || !currentItems.length) {
    loadNews();
  }
}

export function initNews(appCtx) {
  ctx = appCtx;

  els.periodTabs?.addEventListener("click", (e) => {
    const btn = e.target.closest(".seg-btn");
    if (!btn || !btn.dataset.period) return;
    els.periodTabs.querySelectorAll(".seg-btn").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    currentPeriod = btn.dataset.period;
    loadNews();
  });

  els.categoryTabs?.addEventListener("click", (e) => {
    const chip = e.target.closest(".chip");
    if (!chip || !chip.dataset.category) return;
    els.categoryTabs.querySelectorAll(".chip").forEach((c) => c.classList.remove("active"));
    chip.classList.add("active");
    currentCategory = chip.dataset.category;
    loadNews();
  });

  els.mediaTabs?.addEventListener("click", (e) => {
    const btn = e.target.closest(".seg-btn");
    if (!btn || !btn.dataset.media) return;
    els.mediaTabs.querySelectorAll(".seg-btn").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    currentMedia = btn.dataset.media;
    loadNews();
  });

  els.searchForm?.addEventListener("submit", (e) => {
    e.preventDefault();
    currentQuery = (els.searchInput?.value || "").trim();
    if (els.clearSearchBtn) els.clearSearchBtn.classList.toggle("hidden", !currentQuery);
    loadNews();
  });

  els.clearSearchBtn?.addEventListener("click", () => {
    currentQuery = "";
    if (els.searchInput) els.searchInput.value = "";
    els.clearSearchBtn.classList.add("hidden");
    loadNews();
  });

  els.refreshBtn?.addEventListener("click", () => loadNews({ forceRefresh: true }));
  els.speakAllBtn?.addEventListener("click", toggleSpeakHeadlineQueue);

  els.speechPauseBtn?.addEventListener("click", () => {
    if (!hasSpeechSupport()) return;
    if (speechPaused) {
      window.speechSynthesis.resume();
      speechPaused = false;
    } else {
      window.speechSynthesis.pause();
      speechPaused = true;
    }
    syncSpeechUI();
  });

  els.speechNextBtn?.addEventListener("click", () => {
    if (speechIndex + 1 < speechQueue.length) {
      speakChunkAt(speechIndex + 1);
    }
  });

  els.speechStopBtn?.addEventListener("click", stopNewsSpeech);

  els.grid?.addEventListener("click", (e) => {
    const actionBtn = e.target.closest("[data-news-action]");
    const card = e.target.closest(".news-card");
    if (!card) return;
    const idx = parseInt((actionBtn || card).dataset.idx, 10);
    const item = currentItems[idx];
    if (!item) return;

    const action = actionBtn?.dataset.newsAction;
    if (action === "video") {
      triggerNewsPlayVideo(item);
      return;
    }
    if (action === "audio") {
      triggerNewsPlayAudio(item);
      return;
    }
    if (action === "speak") {
      speakSingleItem(item);
      return;
    }
    if (action === "read") {
      openNewsReader(item);
      return;
    }

    // Pulsación general sobre la tarjeta: acción principal según fuente
    if (item.mediaType === "video" && item.videoId) {
      triggerNewsPlayVideo(item);
    } else if (item.mediaType === "audio" && item.audioUrl) {
      triggerNewsPlayAudio(item);
    } else {
      openNewsReader(item);
    }
  });

  els.readerSpeakBtn?.addEventListener("click", () => {
    if (!activeReaderItem) return;
    speakSingleItem(activeReaderItem, activeReaderParagraphs);
  });

  els.closeReaderBtn?.addEventListener("click", closeNewsReader);
  els.readerModal?.addEventListener("click", (e) => {
    if (e.target === els.readerModal) closeNewsReader();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && els.readerModal && !els.readerModal.classList.contains("hidden")) {
      closeNewsReader();
    }
  });

  loadNews();
}
