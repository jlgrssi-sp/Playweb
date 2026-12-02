// Service Worker ligero para instalación PWA (sin interceptar tráfico para máxima velocidad)
self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});
