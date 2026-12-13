const CACHE_NAME = "listino-prezzi-shell-v26";
const APP_SHELL = [
  "./",
  "./index.html",
  "./manifest.webmanifest",
  "./assets/styles.css",
  "./assets/app.js",
  "./assets/config.js",
  "./assets/vendor/supabase-2.118.0.js",
  "./assets/cart-icon.svg",
  "./assets/app/constants.js",
  "./assets/app/groups.js",
  "./assets/app/store.js",
  "./assets/app/utils.js",
  "./assets/app/receipt.js",
  "./assets/app/dati.js"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      // "reload": la nuova versione si copia dal server, non dalla cache del browser, cosi' e' tutta della stessa versione
      .then((cache) => cache.addAll(APP_SHELL.map((file) => new Request(file, { cache: "reload" }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((cacheNames) => Promise.all(
      cacheNames
        .filter((cacheName) => cacheName !== CACHE_NAME)
        .map((cacheName) => caches.delete(cacheName))
    )).then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") {
    return;
  }

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) {
    return;
  }

  const shouldHandle =
    url.pathname.endsWith("/") ||
    url.pathname.endsWith("/index.html") ||
    url.pathname.endsWith("/manifest.webmanifest") ||
    url.pathname.startsWith(`${new URL(self.registration.scope).pathname}assets/`);

  if (!shouldHandle) {
    return;
  }

  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    const cacheKey = new Request(url.origin + url.pathname, { method: "GET" });
    const cachedResponse = await cache.match(cacheKey);

    // "no-cache": il browser ricontrolla col server (304 se uguale) invece di usare una copia vecchia
    // dalla sua cache. Le richieste di navigazione non si possono copiare con altre opzioni.
    const fromNetwork = () => fetch(request.mode === "navigate" ? request : new Request(request, { cache: "no-cache" }))
      .then(async (networkResponse) => {
        if (networkResponse.ok) {
          await cache.put(cacheKey, networkResponse.clone());
        }
        return networkResponse;
      });

    if (cachedResponse) {
      // Subito la copia salvata, e intanto si scarica quella nuova: si vede al caricamento dopo
      // (le versioni nuove di tutto l'insieme arrivano comunque con CACHE_NAME, che si alza a ogni modifica)
      event.waitUntil(fromNetwork().catch(() => {}));
      return cachedResponse;
    }
    return fromNetwork();
  })());
});
