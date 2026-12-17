const CACHE_PREFIX = "pocket-assist-shell-";

function buildServiceWorkerSource(buildId: string): string {
  const safeBuildId = buildId.replace(/[^a-zA-Z0-9._-]/g, "");
  const cacheName = `${CACHE_PREFIX}${safeBuildId || "v1"}`;

  return `const CACHE_PREFIX = ${JSON.stringify(CACHE_PREFIX)};
const CACHE_NAME = ${JSON.stringify(cacheName)};

// Only static shell assets and the minimal public /offline page (which contains NO amounts or user data).
const PRECACHE_URLS = [
  "/offline",
  "/manifest.webmanifest",
  "/icon-192.png",
  "/icon-512.png",
  "/icon-maskable-512.png",
  "/icon.svg",
];

function isCacheableStaticPath(pathname) {
  if (pathname.startsWith("/api/")) return false;
  if (pathname.startsWith("/_next/static/")) return true;
  if (pathname === "/offline") return true;
  if (pathname === "/manifest.webmanifest") return true;
  if (pathname === "/favicon.ico") return true;
  if (pathname === "/icon.svg") return true;
  if (/^\\/icon-[a-z0-9-]+\\.png$/i.test(pathname)) return true;
  return false;
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE_URLS))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Never cache API responses.
  if (url.pathname.startsWith("/api/")) {
    return;
  }

  // Static assets: read ONLY from this worker's named cache; runtime cache writes use event.waitUntil.
  if (isCacheableStaticPath(url.pathname) && request.mode !== "navigate") {
    event.respondWith(
      caches.open(CACHE_NAME).then((cache) =>
        cache.match(request).then((cached) => {
          if (cached) return cached;
          return fetch(request).then((response) => {
            if (response && response.ok && response.type === "basic") {
              const copy = response.clone();
              event.waitUntil(cache.put(request, copy));
            }
            return response;
          });
        }),
      ),
    );
    return;
  }

  // Navigation requests: network-first, NEVER cache authenticated HTML responses.
  // Fall back to the minimal /offline page from this worker's named cache when offline.
  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request).catch(() =>
        caches
          .open(CACHE_NAME)
          .then((cache) => cache.match("/offline"))
          .then((cached) => {
            if (cached) return cached;
            return new Response("Offline", {
              status: 503,
              headers: { "Content-Type": "text/plain; charset=utf-8" },
            });
          }),
      ),
    );
  }
});
`;
}

export function GET() {
  const buildId = process.env.SW_BUILD_ID || "dev";
  const body = buildServiceWorkerSource(buildId);
  return new Response(body, {
    status: 200,
    headers: {
      "Content-Type": "application/javascript; charset=utf-8",
      "Cache-Control": "no-cache, no-store, must-revalidate",
      "Service-Worker-Allowed": "/",
      "Content-Security-Policy": "default-src 'self'; script-src 'self'",
    },
  });
}
