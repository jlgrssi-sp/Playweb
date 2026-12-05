// Clave de sincronización entre dispositivos (sin registro ni contraseñas)

const CLIENT_ID_KEY = "playweb_client_id_v1";
const SYNC_KEY_STORAGE = "playweb_sync_key_v1";

// SHA-256 puro en JS (funciona tanto en HTTPS como en HTTP local/TV sin crypto.subtle)
export function sha256Bytes(input) {
  const bytes = input instanceof Uint8Array ? input : new TextEncoder().encode(String(input || ""));
  const K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ]);
  const H = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  const w = new Uint32Array(64);
  const rotr = (x, n) => (x >>> n) | (x << (32 - n));

  for (let i = 0; i < paddedLen; i += 64) {
    for (let t = 0; t < 16; t++) w[t] = view.getUint32(i + t * 4, false);
    for (let t = 16; t < 64; t++) {
      const s0 = rotr(w[t - 15], 7) ^ rotr(w[t - 15], 18) ^ (w[t - 15] >>> 3);
      const s1 = rotr(w[t - 2], 17) ^ rotr(w[t - 2], 19) ^ (w[t - 2] >>> 10);
      w[t] = (w[t - 16] + s0 + w[t - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let t = 0; t < 64; t++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + K[t] + w[t]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + temp1) >>> 0;
      d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
    }
    H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0;
    H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
    H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0;
    H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
  }
  const out = new Uint8Array(32);
  const ov = new DataView(out.buffer);
  for (let i = 0; i < 8; i++) ov.setUint32(i * 4, H[i], false);
  return out;
}

export function sha256Hex(str) {
  return Array.from(sha256Bytes(str)).map((x) => x.toString(16).padStart(2, "0")).join("");
}

function hmacSha256Bytes(keyBytes, dataBytes) {
  const blockSize = 64;
  let k = keyBytes;
  if (k.length > blockSize) k = sha256Bytes(k);
  const kPad = new Uint8Array(blockSize);
  kPad.set(k);
  const oPad = new Uint8Array(blockSize);
  const iPad = new Uint8Array(blockSize);
  for (let i = 0; i < blockSize; i++) {
    oPad[i] = kPad[i] ^ 0x5c;
    iPad[i] = kPad[i] ^ 0x36;
  }
  const inner = new Uint8Array(blockSize + dataBytes.length);
  inner.set(iPad);
  inner.set(dataBytes, blockSize);
  const innerHash = sha256Bytes(inner);
  const outer = new Uint8Array(blockSize + 32);
  outer.set(oPad);
  outer.set(innerHash, blockSize);
  return sha256Bytes(outer);
}

function toBase64(bytes) {
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

function fromBase64(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function randomBytes(len) {
  const buf = new Uint8Array(len);
  if (typeof crypto !== "undefined" && crypto.getRandomValues) {
    crypto.getRandomValues(buf);
  } else {
    for (let i = 0; i < len; i++) buf[i] = Math.floor(Math.random() * 256);
  }
  return buf;
}

function ctrKeystreamTransform(encKey, iv, input) {
  const out = new Uint8Array(input.length);
  const blockInput = new Uint8Array(encKey.length + iv.length + 4);
  blockInput.set(encKey, 0);
  blockInput.set(iv, encKey.length);
  const dv = new DataView(blockInput.buffer);
  const blocks = Math.ceil(input.length / 32);
  for (let counter = 0; counter < blocks; counter++) {
    dv.setUint32(encKey.length + iv.length, counter, false);
    const ks = sha256Bytes(blockInput);
    const offset = counter * 32;
    const n = Math.min(32, input.length - offset);
    for (let j = 0; j < n; j++) {
      out[offset + j] = input[offset + j] ^ ks[j];
    }
  }
  return out;
}

export function deriveLookupId(namespace, secret) {
  return sha256Hex(`${namespace}:${secret}`).slice(0, 32);
}

export async function encryptJsonWithSecret(obj, secret) {
  const pt = new TextEncoder().encode(JSON.stringify(obj));
  if (typeof crypto !== "undefined" && crypto.subtle) {
    const rawKey = sha256Bytes(`playweb-aes-v1:${secret}`);
    const key = await crypto.subtle.importKey("raw", rawKey, "AES-GCM", false, ["encrypt"]);
    const iv = randomBytes(12);
    const ctBuf = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, pt);
    return {
      v: 1,
      alg: "AES-GCM",
      iv: toBase64(iv),
      ct: toBase64(new Uint8Array(ctBuf)),
    };
  }
  const iv = randomBytes(16);
  const encKey = sha256Bytes(`playweb-ctr-enc-v1:${secret}`);
  const macKey = sha256Bytes(`playweb-ctr-mac-v1:${secret}`);
  const ct = ctrKeystreamTransform(encKey, iv, pt);
  const macData = new Uint8Array(iv.length + ct.length);
  macData.set(iv, 0);
  macData.set(ct, iv.length);
  const mac = hmacSha256Bytes(macKey, macData);
  return {
    v: 1,
    alg: "HMAC-CTR",
    iv: toBase64(iv),
    ct: toBase64(ct),
    mac: toBase64(mac),
  };
}

export async function decryptJsonWithSecret(envelope, secret) {
  if (!envelope || envelope.v !== 1 || !envelope.iv || !envelope.ct) {
    throw new Error("Formato de cifrado no válido.");
  }
  const iv = fromBase64(envelope.iv);
  const ct = fromBase64(envelope.ct);

  if (envelope.alg === "AES-GCM") {
    if (typeof crypto === "undefined" || !crypto.subtle) {
      throw new Error("Este navegador requiere HTTPS para descifrar este código.");
    }
    const rawKey = sha256Bytes(`playweb-aes-v1:${secret}`);
    const key = await crypto.subtle.importKey("raw", rawKey, "AES-GCM", false, ["decrypt"]);
    const ptBuf = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ct);
    return JSON.parse(new TextDecoder().decode(ptBuf));
  }

  if (envelope.alg === "HMAC-CTR") {
    if (!envelope.mac) throw new Error("Falta etiqueta de integridad.");
    const encKey = sha256Bytes(`playweb-ctr-enc-v1:${secret}`);
    const macKey = sha256Bytes(`playweb-ctr-mac-v1:${secret}`);
    const macData = new Uint8Array(iv.length + ct.length);
    macData.set(iv, 0);
    macData.set(ct, iv.length);
    const expectedMac = hmacSha256Bytes(macKey, macData);
    const givenMac = fromBase64(envelope.mac);
    if (expectedMac.length !== givenMac.length) throw new Error("Código o datos incorrectos.");
    let diff = 0;
    for (let i = 0; i < expectedMac.length; i++) diff |= expectedMac[i] ^ givenMac[i];
    if (diff !== 0) throw new Error("Código incorrecto o datos alterados.");
    const pt = ctrKeystreamTransform(encKey, iv, ct);
    return JSON.parse(new TextDecoder().decode(pt));
  }

  throw new Error("Algoritmo de cifrado desconocido.");
}

export function getRawLocalClientId() {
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

export function normalizeSyncKey(raw) {
  return String(raw || "").trim().toUpperCase().replace(/\s+/g, "");
}

export function getSyncKey() {
  try {
    return localStorage.getItem(SYNC_KEY_STORAGE) || "";
  } catch {
    return "";
  }
}

export function generateSyncKey() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const pick = (n) => {
    const rnd = randomBytes(n);
    let s = "";
    for (let i = 0; i < n; i++) {
      s += chars[rnd[i] % chars.length];
    }
    return s;
  };
  return `PW-${pick(4)}-${pick(4)}-${pick(4)}`;
}

const ACCESS_TOKEN_STORAGE = "playweb_access_token_v1";
const SYNC_INCLUDE_IPTV_KEY = "playweb_sync_include_iptv_v1";
const DISPLAY_NAME_KEY = "playweb_display_name_v1";
const JOINED_UNLISTED_KEY = "playweb_joined_unlisted_v1";
const TOMBSTONES_KEY = "playweb_sync_tombstones_v1";
const TOMBSTONE_MAX_AGE_SEC = 90 * 86400;

export function getAccessToken() {
  try {
    return localStorage.getItem(ACCESS_TOKEN_STORAGE) || "";
  } catch {
    return "";
  }
}

export function setAccessToken(token) {
  try {
    if (token) localStorage.setItem(ACCESS_TOKEN_STORAGE, String(token));
    else localStorage.removeItem(ACCESS_TOKEN_STORAGE);
  } catch (_) {}
}

let fetchInterceptorInstalled = false;
export function installAuthFetchInterceptor() {
  if (fetchInterceptorInstalled || typeof window === "undefined" || typeof window.fetch !== "function") return;
  fetchInterceptorInstalled = true;
  const origFetch = window.fetch.bind(window);
  window.fetch = (input, init = {}) => {
    const tok = getAccessToken();
    if (!tok) return origFetch(input, init);
    const urlStr = typeof input === "string" ? input : input instanceof Request ? input.url : "";
    const isSameOriginApi =
      urlStr.startsWith("/api/") ||
      (urlStr.startsWith(window.location.origin + "/api/"));
    if (!isSameOriginApi) return origFetch(input, init);
    const nextInit = { ...init };
    const headers = new Headers(init?.headers || (input instanceof Request ? input.headers : undefined) || {});
    if (!headers.has("X-Access-Token")) {
      headers.set("X-Access-Token", tok);
    }
    nextInit.headers = headers;
    return origFetch(input, nextInit);
  };
}

export function getSyncIncludeIptv() {
  try {
    const v = localStorage.getItem(SYNC_INCLUDE_IPTV_KEY);
    return v !== "0";
  } catch {
    return true;
  }
}

export function setSyncIncludeIptv(enabled) {
  try {
    localStorage.setItem(SYNC_INCLUDE_IPTV_KEY, enabled ? "1" : "0");
  } catch (_) {}
}

export function getDisplayName() {
  try {
    return (localStorage.getItem(DISPLAY_NAME_KEY) || "").trim().slice(0, 40);
  } catch {
    return "";
  }
}

export function setDisplayName(name) {
  const clean = String(name || "").trim().slice(0, 40);
  try {
    if (clean) localStorage.setItem(DISPLAY_NAME_KEY, clean);
    else localStorage.removeItem(DISPLAY_NAME_KEY);
  } catch (_) {}
  return clean;
}

export function getJoinedUnlistedIds() {
  try {
    const raw = localStorage.getItem(JOINED_UNLISTED_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((x) => typeof x === "string" && x) : [];
  } catch {
    return [];
  }
}

export function setJoinedUnlistedIds(ids) {
  try {
    const unique = Array.from(new Set((Array.isArray(ids) ? ids : []).filter((x) => typeof x === "string" && x))).slice(0, 100);
    localStorage.setItem(JOINED_UNLISTED_KEY, JSON.stringify(unique));
  } catch (_) {}
}

export function addJoinedUnlistedId(id) {
  const clean = String(id || "").trim();
  if (!clean) return;
  const cur = getJoinedUnlistedIds();
  if (!cur.includes(clean)) {
    setJoinedUnlistedIds([clean, ...cur]);
  }
}

function pruneTombstonesObj(obj, nowSec) {
  const out = {};
  if (!obj || typeof obj !== "object") return out;
  for (const [k, ts] of Object.entries(obj)) {
    const n = Number(ts || 0);
    if (k && n > 0 && nowSec - n <= TOMBSTONE_MAX_AGE_SEC) {
      out[k] = n;
    }
  }
  return out;
}

export function getSyncTombstones() {
  const now = Math.floor(Date.now() / 1000);
  try {
    const raw = localStorage.getItem(TOMBSTONES_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return {
      favorites: pruneTombstonesObj(parsed.favorites, now),
      privatePlaylists: pruneTombstonesObj(parsed.privatePlaylists, now),
      iptvProfiles: pruneTombstonesObj(parsed.iptvProfiles, now),
    };
  } catch {
    return { favorites: {}, privatePlaylists: {}, iptvProfiles: {} };
  }
}

export function saveSyncTombstones(tombstones) {
  const now = Math.floor(Date.now() / 1000);
  try {
    const clean = {
      favorites: pruneTombstonesObj(tombstones?.favorites, now),
      privatePlaylists: pruneTombstonesObj(tombstones?.privatePlaylists, now),
      iptvProfiles: pruneTombstonesObj(tombstones?.iptvProfiles, now),
    };
    localStorage.setItem(TOMBSTONES_KEY, JSON.stringify(clean));
  } catch (_) {}
}

export function recordSyncDeletion(bucket, key) {
  if (!bucket || !key) return;
  const all = getSyncTombstones();
  if (!all[bucket]) all[bucket] = {};
  all[bucket][String(key)] = Math.floor(Date.now() / 1000);
  saveSyncTombstones(all);
}

export function clearSyncDeletion(bucket, key) {
  if (!bucket || !key) return;
  const all = getSyncTombstones();
  if (all[bucket] && Object.prototype.hasOwnProperty.call(all[bucket], String(key))) {
    delete all[bucket][String(key)];
    saveSyncTombstones(all);
  }
}

export function mergeTombstoneMaps(localMap, cloudMap) {
  const now = Math.floor(Date.now() / 1000);
  const a = pruneTombstonesObj(localMap, now);
  const b = pruneTombstonesObj(cloudMap, now);
  const out = { ...a };
  for (const [k, ts] of Object.entries(b)) {
    if (!out[k] || ts > out[k]) out[k] = ts;
  }
  return out;
}

function getItemTimestamp(item) {
  if (!item || typeof item !== "object") return 0;
  return Number(item.updatedAt || item.addedAt || item.createdAt || 0);
}

export function mergeWithTombstones(primaryList, secondaryList, tombstonesMap, keyFn) {
  const map = new Map();
  for (const list of [primaryList, secondaryList]) {
    for (const item of Array.isArray(list) ? list : []) {
      const k = keyFn(item);
      if (!k) continue;
      if (!map.has(k)) {
        map.set(k, item);
      } else {
        const existing = map.get(k);
        if (getItemTimestamp(item) > getItemTimestamp(existing)) {
          map.set(k, item);
        }
      }
    }
  }
  const tombs = tombstonesMap || {};
  const result = [];
  for (const [k, item] of map.entries()) {
    const delTs = Number(tombs[k] || 0);
    if (delTs > 0 && delTs >= getItemTimestamp(item)) {
      continue;
    }
    result.push(item);
  }
  return result;
}

export function getEffectiveOwnerToken() {
  const key = getSyncKey();
  if (key) {
    return `sync_${sha256Hex(`playweb_owner:${key}`).slice(0, 24)}`;
  }
  return getRawLocalClientId();
}

export function getSyncProfileToken() {
  const key = getSyncKey();
  if (!key) return "";
  return `prof_${sha256Hex(`playweb_profile:${key}`).slice(0, 32)}`;
}

export async function linkSyncKey(rawKey, { claimLocalOwnership = true } = {}) {
  const clean = normalizeSyncKey(rawKey);
  if (clean.length < 8) {
    throw new Error("La clave debe tener al menos 8 caracteres.");
  }
  const previousOwner = getEffectiveOwnerToken();
  const localRawId = getRawLocalClientId();
  localStorage.setItem(SYNC_KEY_STORAGE, clean);
  const newOwner = getEffectiveOwnerToken();

  if (claimLocalOwnership) {
    const candidates = Array.from(new Set([previousOwner, localRawId].filter((t) => t && t !== newOwner)));
    for (const oldToken of candidates) {
      try {
        await fetch("/api/sync/claim", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Client-Id": newOwner,
          },
          body: JSON.stringify({ oldClientId: oldToken, newOwnerToken: newOwner }),
        });
      } catch (_) {}
    }
  }
  return clean;
}

export function unlinkSyncKey() {
  try {
    localStorage.removeItem(SYNC_KEY_STORAGE);
  } catch (_) {}
}

export async function pullCloudSyncProfile() {
  const token = getSyncProfileToken();
  const key = getSyncKey();
  if (!token || !key) return null;
  const res = await fetch(`/api/sync/profile?_t=${Date.now()}`, {
    cache: "no-store",
    headers: { "X-Sync-Token": token },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  const raw = data.profile;
  if (!raw) return null;
  if (raw.encrypted && raw.encrypted.ct) {
    return await decryptJsonWithSecret(raw.encrypted, `playweb-sync-e2ee-v1:${key}`);
  }
  return raw;
}

export async function pushCloudSyncProfile(profile) {
  const token = getSyncProfileToken();
  const key = getSyncKey();
  if (!token || !key) return null;
  const encrypted = await encryptJsonWithSecret(profile, `playweb-sync-e2ee-v1:${key}`);
  const res = await fetch("/api/sync/profile", {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      "X-Sync-Token": token,
    },
    body: JSON.stringify({
      profile: {
        encrypted,
        updatedAt: Math.floor(Date.now() / 1000),
      },
    }),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  await res.json();
  return profile;
}

export function mergeByKey(primaryList, secondaryList, keyFn) {
  const map = new Map();
  for (const item of Array.isArray(primaryList) ? primaryList : []) {
    const k = keyFn(item);
    if (k && !map.has(k)) map.set(k, item);
  }
  for (const item of Array.isArray(secondaryList) ? secondaryList : []) {
    const k = keyFn(item);
    if (k && !map.has(k)) map.set(k, item);
  }
  return Array.from(map.values());
}

const PLAYBACK_PROGRESS_KEY = "playweb_playback_progress_v1";
const PROGRESS_MAX_AGE_SEC = 60 * 86400;

export function randomHexToken(byteLen = 8) {
  const buf = randomBytes(byteLen);
  return Array.from(buf).map((b) => b.toString(16).padStart(2, "0")).join("");
}

function pruneProgressObj(raw) {
  const now = Math.floor(Date.now() / 1000);
  const out = {};
  if (!raw || typeof raw !== "object") return out;
  const entries = Object.entries(raw)
    .filter(([, v]) => v && typeof v === "object" && Number(v.time || 0) >= 5 && now - Number(v.updatedAt || 0) <= PROGRESS_MAX_AGE_SEC)
    .sort((a, b) => Number(b[1].updatedAt || 0) - Number(a[1].updatedAt || 0))
    .slice(0, 80);
  for (const [k, v] of entries) {
    out[k] = {
      time: Math.floor(Number(v.time || 0)),
      duration: Math.floor(Number(v.duration || 0)),
      updatedAt: Number(v.updatedAt || now),
    };
  }
  return out;
}

export function getPlaybackProgressMap() {
  try {
    const raw = localStorage.getItem(PLAYBACK_PROGRESS_KEY);
    return pruneProgressObj(raw ? JSON.parse(raw) : {});
  } catch {
    return {};
  }
}

export function setPlaybackProgressMap(map) {
  try {
    localStorage.setItem(PLAYBACK_PROGRESS_KEY, JSON.stringify(pruneProgressObj(map)));
  } catch (_) {}
}

export function getPlaybackProgress(favKey) {
  if (!favKey) return null;
  const map = getPlaybackProgressMap();
  return map[favKey] || null;
}

export function savePlaybackProgress(favKey, timeSec, durationSec = 0) {
  if (!favKey || !Number.isFinite(timeSec)) return false;
  const map = getPlaybackProgressMap();
  const t = Math.floor(timeSec);
  const d = Number.isFinite(durationSec) && durationSec > 0 ? Math.floor(durationSec) : 0;
  // Si terminó o está al principio (<5s), borrar marca de progreso
  if (t < 5 || (d > 30 && t >= d - 12)) {
    if (!map[favKey]) return false;
    delete map[favKey];
    setPlaybackProgressMap(map);
    return true;
  }
  const prev = map[favKey];
  if (prev && Math.abs(prev.time - t) < 3) return false;
  map[favKey] = {
    time: t,
    duration: d,
    updatedAt: Math.floor(Date.now() / 1000),
  };
  setPlaybackProgressMap(map);
  return true;
}

export function mergePlaybackProgress(localMap, cloudMap) {
  const a = pruneProgressObj(localMap);
  const b = pruneProgressObj(cloudMap);
  const merged = { ...a };
  for (const [k, v] of Object.entries(b)) {
    if (!merged[k] || Number(v.updatedAt || 0) > Number(merged[k].updatedAt || 0)) {
      merged[k] = v;
    }
  }
  return pruneProgressObj(merged);
}

export function mergeRecentsLists(localList, cloudList, maxItems = 12) {
  const map = new Map();
  for (const list of [localList, cloudList]) {
    for (const item of Array.isArray(list) ? list : []) {
      const k = item?.favKey;
      if (!k) continue;
      const existing = map.get(k);
      if (!existing || Number(item.playedAt || item.updatedAt || 0) > Number(existing.playedAt || existing.updatedAt || 0)) {
        map.set(k, item);
      }
    }
  }
  return Array.from(map.values())
    .sort((a, b) => Number(b.playedAt || b.updatedAt || 0) - Number(a.playedAt || a.updatedAt || 0))
    .slice(0, maxItems);
}
