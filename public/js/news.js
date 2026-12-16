import { playAudioTrack, playRadio, playYouTube } from "./player.js?v=9";

const NEWS_VOICE_STORAGE_KEY = "playweb_news_voice_v1";

const METALLIC_VOICE_RE = /\b(eddy|flo|grandma|grandpa|reed|rocko|sandy|shelley|albert|fred|bells|boing|bubbles|cellos|deranged|hysterical|trinoids|zarvox|whisper|compact|espeak|bad news|good news|pipe organ|bahh)\b/i;
const NATURAL_VOICE_RE = /\b(natural|neural|online|google|microsoft|siri|enhanced|mejorad[ao]|premium|studio|wavenet|elvira|alvaro|monica|m[oó]nica|paulina|luciana|helena|jorge\s*\()\b/i;

let ctx = null;
let currentPeriod = "day"; // day | week | month
let currentCategory = "all"; // all | espana | internacional | deportes | politica | economia | entretenimiento
let currentMedia = "all"; // all | article | video | audio
let currentQuery = "";
let currentItems = [];
let fetchSeq = 0;

// Estado de locución por voz (Audio natural web + SpeechSynthesis)
let speechQueue = [];
let speechIndex = -1;
let speechPaused = false;
let speechActiveItemId = "";
let speechSessionToken = 0;
let activeReaderItem = null;
let activeReaderParagraphs = [];
let ttsAudio = null;
let selectedVoiceId = "cloud_es";

try {
  selectedVoiceId = localStorage.getItem(NEWS_VOICE_STORAGE_KEY) || "cloud_es";
} catch (_) {
  selectedVoiceId = "cloud_es";
}

const els = {
  periodTabs: document.getElementById("newsPeriodTabs"),
  categoryTabs: document.getElementById("newsCategoryTabs"),
  mediaTabs: document.getElementById("newsMediaFilterTabs"),
  voiceSelect: document.getElementById("newsVoiceSelect"),
  readerVoiceSelect: document.getElementById("newsReaderVoiceSelect"),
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

function scoreSpanishVoice(v) {
  const name = v.name || "";
  const lang = v.lang || "";
  let score = 0;
  if (/^es[-_]ES/i.test(lang)) score += 35;
  else if (/^es/i.test(lang)) score += 20;
  else return -999;

  if (NATURAL_VOICE_RE.test(name)) score += 120;
  if (!v.localService) score += 45;
  if (METALLIC_VOICE_RE.test(name)) score -= 140;
  return score;
}

function getRankedSpanishVoices() {
  if (!hasSpeechSupport()) return [];
  const all = window.speechSynthesis.getVoices() || [];
  return all
    .map((v) => ({ voice: v, score: scoreSpanishVoice(v), metallic: METALLIC_VOICE_RE.test(v.name || "") }))
    .filter((entry) => entry.score > -500)
    .sort((a, b) => b.score - a.score || (a.voice.name || "").localeCompare(b.voice.name || ""));
}

function resolveBrowserVoice() {
  const ranked = getRankedSpanishVoices();
  if (!ranked.length) return null;
  if (selectedVoiceId.startsWith("voice:")) {
    const targetName = selectedVoiceId.slice(6);
    const exact = ranked.find((r) => `${r.voice.name}||${r.voice.lang}` === targetName || r.voice.name === targetName);
    if (exact) return exact.voice;
  }
  return ranked[0].voice;
}

function refreshVoiceDropdowns() {
  const ranked = getRankedSpanishVoices();
  const options = [
    { value: "cloud_es", label: "✨ Voz Natural (Español)" },
    { value: "browser_auto", label: "🗣️ Mejor voz del dispositivo" },
  ];
  for (const r of ranked) {
    const v = r.voice;
    const tag = r.metallic ? " (Sintética)" : "";
    const langTag = v.lang ? ` [${v.lang}]` : "";
    options.push({
      value: `voice:${v.name}||${v.lang || ""}`,
      label: `${v.name}${langTag}${tag}`,
    });
  }

  const validValues = new Set(options.map((o) => o.value));
  if (!validValues.has(selectedVoiceId)) {
    selectedVoiceId = "cloud_es";
  }

  for (const sel of [els.voiceSelect, els.readerVoiceSelect]) {
    if (!sel) continue;
    sel.innerHTML = options
      .map((o) => `<option value="${ctx ? ctx.escapeHtml(o.value) : o.value}">${ctx ? ctx.escapeHtml(o.label) : o.label}</option>`)
      .join("");
    sel.value = selectedVoiceId;
  }
}

function setSelectedVoice(newVal) {
  selectedVoiceId = newVal || "cloud_es";
  try {
    localStorage.setItem(NEWS_VOICE_STORAGE_KEY, selectedVoiceId);
  } catch (_) {}
  for (const sel of [els.voiceSelect, els.readerVoiceSelect]) {
    if (sel && sel.value !== selectedVoiceId) sel.value = selectedVoiceId;
  }
  if (speechQueue.length > 0 && speechIndex >= 0) {
    speakChunkAt(speechIndex);
  }
}

function splitTextIntoSpeechChunks(text, maxLen = 200) {
  const clean = String(text || "").replace(/\s+/g, " ").trim();
  if (!clean) return [];
  if (clean.length <= maxLen) return [clean];

  const pieces = clean.split(/(?<=[.!?;:])\s+/);
  const out = [];
  let buf = "";

  const pushWrapped = (str) => {
    let rem = str.trim();
    while (rem.length > maxLen) {
      let cut = rem.lastIndexOf(",", maxLen);
      if (cut < 40) cut = rem.lastIndexOf(" ", maxLen);
      if (cut < 30) cut = maxLen;
      out.push(rem.slice(0, cut).trim());
      rem = rem.slice(cut).trim();
    }
    if (rem) out.push(rem);
  };

  for (const p of pieces) {
    if (!p) continue;
    if ((buf ? buf.length + 1 : 0) + p.length <= maxLen) {
      buf = buf ? `${buf} ${p}` : p;
    } else {
      if (buf) out.push(buf);
      buf = "";
      if (p.length <= maxLen) {
        buf = p;
      } else {
        pushWrapped(p);
      }
    }
  }
  if (buf) out.push(buf);
  return out;
}

function ensureTtsAudio() {
  if (!ttsAudio && typeof Audio === "function") {
    ttsAudio = new Audio();
    ttsAudio.preload = "auto";
  }
  return ttsAudio;
}

function cancelActiveAudioEngines() {
  if (ttsAudio) {
    try {
      ttsAudio.onended = null;
      ttsAudio.onerror = null;
      ttsAudio.pause();
      ttsAudio.removeAttribute("src");
    } catch (_) {}
  }
  if (hasSpeechSupport()) {
    try {
      window.speechSynthesis.cancel();
    } catch (_) {}
  }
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
    els.speechTitle.textContent = `${speechIndex + 1}/${speechQueue.length} · ${cur.label || ""}`;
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
  speechSessionToken += 1;
  speechQueue = [];
  speechIndex = -1;
  speechPaused = false;
  speechActiveItemId = "";
  cancelActiveAudioEngines();
  syncSpeechUI();
}

function speakWithBrowserTts(entry, idx, token) {
  if (!hasSpeechSupport()) {
    stopNewsSpeech();
    ctx?.toast("Tu navegador no soporta lectura por voz.");
    return;
  }
  const utter = new SpeechSynthesisUtterance(entry.text);
  const voice = resolveBrowserVoice();
  if (voice) utter.voice = voice;
  utter.lang = voice?.lang || "es-ES";
  utter.rate = 0.98;
  utter.pitch = 1.0;

  utter.onend = () => {
    if (token !== speechSessionToken || speechIndex !== idx) return;
    if (idx + 1 < speechQueue.length) {
      speakChunkAt(idx + 1);
    } else {
      stopNewsSpeech();
    }
  };
  utter.onerror = () => {
    if (token !== speechSessionToken || speechIndex !== idx) return;
    stopNewsSpeech();
  };
  window.speechSynthesis.speak(utter);
}

function speakWithCloudNaturalAudio(entry, idx, token) {
  const audio = ensureTtsAudio();
  if (!audio) {
    speakWithBrowserTts(entry, idx, token);
    return;
  }
  const ttsUrl = `/api/news/tts?lang=es&text=${encodeURIComponent(entry.text)}`;
  audio.src = ttsUrl;

  // Precalentar el siguiente fragmento para transición fluida sin pausas largas
  if (idx + 1 < speechQueue.length) {
    const nextUrl = `/api/news/tts?lang=es&text=${encodeURIComponent(speechQueue[idx + 1].text)}`;
    fetch(nextUrl).catch(() => {});
  }

  audio.onended = () => {
    if (token !== speechSessionToken || speechIndex !== idx) return;
    if (idx + 1 < speechQueue.length) {
      speakChunkAt(idx + 1);
    } else {
      stopNewsSpeech();
    }
  };
  audio.onerror = () => {
    if (token !== speechSessionToken || speechIndex !== idx) return;
    // Respaldo automático a la mejor voz local si el audio web no pudo cargar
    speakWithBrowserTts(entry, idx, token);
  };
  audio.play().catch(() => {
    if (token !== speechSessionToken || speechIndex !== idx) return;
    speakWithBrowserTts(entry, idx, token);
  });
}

function speakChunkAt(idx) {
  if (idx < 0 || idx >= speechQueue.length) {
    stopNewsSpeech();
    return;
  }
  const token = ++speechSessionToken;
  speechIndex = idx;
  speechPaused = false;
  const entry = speechQueue[idx];
  speechActiveItemId = entry.itemId || "";
  cancelActiveAudioEngines();
  syncSpeechUI();

  if (selectedVoiceId === "cloud_es") {
    speakWithCloudNaturalAudio(entry, idx, token);
  } else {
    speakWithBrowserTts(entry, idx, token);
  }
}

function buildQueueForEntries(items) {
  const out = [];
  for (const it of items) {
    const chunks = splitTextIntoSpeechChunks(it.fullText, 200);
    for (const chunk of chunks) {
      out.push({
        itemId: it.itemId,
        label: it.label,
        text: chunk,
      });
    }
  }
  return out;
}

function toggleSpeakHeadlineQueue() {
  const active = speechQueue.length > 0 && speechIndex >= 0;
  if (active) {
    stopNewsSpeech();
    return;
  }
  if (!currentItems.length) {
    ctx?.toast("No hay noticias cargadas para leer.");
    return;
  }
  speechQueue = buildQueueForEntries(
    currentItems.slice(0, 12).map((item, i) => ({
      itemId: item.id,
      label: item.source ? `${item.source}: ${item.title}` : item.title,
      fullText: `Noticia ${i + 1}. ${item.source ? item.source + "." : ""} ${item.title}. ${item.summary || ""}`,
    }))
  );
  if (speechQueue.length) speakChunkAt(0);
}

function speakSingleItem(item, customParagraphs = null) {
  const active = speechQueue.length > 0 && speechActiveItemId === item.id;
  if (active) {
    stopNewsSpeech();
    return;
  }
  const sourceParas =
    Array.isArray(customParagraphs) && customParagraphs.length
      ? customParagraphs
      : Array.isArray(item.rssParagraphs) && item.rssParagraphs.length
      ? item.rssParagraphs
      : [];

  const blocks = sourceParas.length
    ? [`${item.source ? item.source + "." : ""} ${item.title}.`, ...sourceParas]
    : [`${item.source ? item.source + "." : ""} ${item.title}. ${item.summary || ""}`];

  speechQueue = buildQueueForEntries(
    blocks.map((txt, idx) => ({
      itemId: item.id,
      label: idx === 0 ? item.title : `${item.title} (${idx + 1}/${blocks.length})`,
      fullText: txt,
    }))
  );
  if (speechQueue.length) speakChunkAt(0);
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
    const res = await fetch(
      `/api/news/article?url=${encodeURIComponent(item.url)}&title=${encodeURIComponent(item.title || "")}&source=${encodeURIComponent(item.source || "")}`
    );
    const data = await res.json();
    if (!activeReaderItem || activeReaderItem.id !== item.id) return;
    if (!res.ok || !data.ok) {
      throw new Error(data.error || "No se pudo extraer el texto completo");
    }

    if (data.image && !item.image && !/news\.google|googleusercontent\.com\/.+google/i.test(data.image)) {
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
      const extUrl = data.sourceUrl || item.url || "";
      const srcName = data.source || item.source || "el periódico";
      els.readerBody.innerHTML = `
        ${desc ? `<p class="news-reader-lead">${ctx.escapeHtml(desc)}</p>` : ""}
        <div class="news-reader-notice">
          <div>${ctx.escapeHtml(srcName)} limita la descarga automática desde el servidor (acceso editorial o protección anti-bot).</div>
          ${extUrl ? `<div style="margin-top:10px;"><a href="${ctx.escapeHtml(extUrl)}" target="_blank" rel="noopener noreferrer" class="btn btn-primary" style="text-decoration:none;">↗ Leer artículo completo en ${ctx.escapeHtml(srcName)}</a></div>` : ""}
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

  refreshVoiceDropdowns();
  if (hasSpeechSupport() && typeof window.speechSynthesis.addEventListener === "function") {
    window.speechSynthesis.addEventListener("voiceschanged", refreshVoiceDropdowns);
  }

  els.voiceSelect?.addEventListener("change", () => setSelectedVoice(els.voiceSelect.value));
  els.readerVoiceSelect?.addEventListener("change", () => setSelectedVoice(els.readerVoiceSelect.value));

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
    if (speechPaused) {
      if (ttsAudio && ttsAudio.src) {
        ttsAudio.play().catch(() => {});
      } else if (hasSpeechSupport()) {
        window.speechSynthesis.resume();
      }
      speechPaused = false;
    } else {
      if (ttsAudio && !ttsAudio.paused) {
        ttsAudio.pause();
      } else if (hasSpeechSupport()) {
        window.speechSynthesis.pause();
      }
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
