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

function resolveSafeSameOriginUrl(rawUrl) {
  const fallback = new URL("/", self.location.origin).href;
  if (typeof rawUrl !== "string") return fallback;
  const trimmed = rawUrl.trim();
  if (!trimmed) return fallback;
  try {
    const resolved = new URL(trimmed, self.location.origin);
    if (resolved.origin !== self.location.origin) {
      return fallback;
    }
    return resolved.href;
  } catch {
    return fallback;
  }
}

async function openOrFocusAppUrl(rawUrl) {
  const targetUrl = resolveSafeSameOriginUrl(rawUrl);

  const clientList = await self.clients.matchAll({
    type: "window",
    includeUncontrolled: true,
  });

  for (const client of clientList) {
    try {
      const clientUrl = new URL(client.url);
      if (clientUrl.origin === self.location.origin) {
        if ("navigate" in client && typeof client.navigate === "function") {
          await client.navigate(targetUrl).catch(() => {});
        }
        if ("focus" in client && typeof client.focus === "function") {
          return client.focus();
        }
        return client;
      }
    } catch {
      // Ignore malformed client URLs
    }
  }

  return self.clients.openWindow(targetUrl);
}

self.addEventListener("push", (event) => {
  let payload = null;
  if (event.data) {
    try {
      payload = event.data.json();
    } catch {
      const text = event.data.text();
      if (text) {
        payload = { title: "Pocket Assist", body: text };
      }
    }
  }

  const title =
    payload && typeof payload.title === "string" && payload.title.trim()
      ? payload.title
      : "Pocket Assist";
  const body =
    payload && typeof payload.body === "string" ? payload.body : "";
  const tag =
    payload && typeof payload.tag === "string" && payload.tag.trim()
      ? payload.tag
      : "pocket-assist";
  const url = resolveSafeSameOriginUrl(payload?.url);
  const kind =
    payload && typeof payload.kind === "string" ? payload.kind : "general";
  const dateIso =
    payload && typeof payload.dateIso === "string" ? payload.dateIso : null;
  const userId =
    payload && typeof payload.userId === "string" && payload.userId.trim()
      ? payload.userId.trim()
      : null;
  const actions = Array.isArray(payload?.actions)
    ? payload.actions
        .filter(
          (a) =>
            a &&
            typeof a.action === "string" &&
            typeof a.title === "string",
        )
        .slice(0, 2)
    : [];

  const options = {
    body,
    tag,
    icon: "/icon-192.png",
    badge: "/icon-192.png",
    data: { url, kind, dateIso, userId },
  };
  if (actions.length > 0) {
    options.actions = actions;
  }

  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();

  const data = event.notification.data || {};
  const action = event.action || "";

  if (action === "nothing_today") {
    const intendedUserId =
      typeof data.userId === "string" && data.userId.trim()
        ? data.userId.trim()
        : null;
    const bodyObj =
      typeof data.dateIso === "string" && data.dateIso
        ? { occurredOn: data.dateIso }
        : {};
    const fallbackPath =
      typeof data.dateIso === "string" && data.dateIso
        ? "/check-in?date=" + encodeURIComponent(data.dateIso)
        : "/check-in";

    event.waitUntil(
      (async () => {
        try {
          if (!intendedUserId) {
            return await openOrFocusAppUrl(fallbackPath);
          }
          const meRes = await fetch("/api/v1/me", {
            method: "GET",
            credentials: "same-origin",
            cache: "no-store",
          });
          if (!meRes.ok) {
            return await openOrFocusAppUrl(fallbackPath);
          }
          const meData = await meRes.json().catch(() => null);
          if (!meData?.user?.id || meData.user.id !== intendedUserId) {
            return await openOrFocusAppUrl(fallbackPath);
          }

          const res = await fetch("/api/v1/check-ins", {
            method: "POST",
            credentials: "same-origin",
            headers: {
              "Content-Type": "application/json",
              "x-expected-user-id": intendedUserId,
            },
            body: JSON.stringify(bodyObj),
          });
          if (!res.ok) {
            return await openOrFocusAppUrl(fallbackPath);
          }
          return undefined;
        } catch {
          return await openOrFocusAppUrl(fallbackPath);
        }
      })(),
    );
    return;
  }

  const targetUrl =
    action === "add_spending"
      ? "/?quickEntry=1"
      : resolveSafeSameOriginUrl(data.url);

  event.waitUntil(openOrFocusAppUrl(targetUrl));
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
