// Service worker mínimo: permite instalar la app; el contenido siempre se pide en línea.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", () => {});
