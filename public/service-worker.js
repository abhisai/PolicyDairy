const SHELL_CACHE = "policydairy-shell-v1";
const STATIC_CACHE = "policydairy-static-v1";
const APP_SHELL = ["/", "/manifest.webmanifest", "/icons/policydairy.svg"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE)
      .then((cache) => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys
        .filter((key) => key.startsWith("policydairy-") && ![SHELL_CACHE, STATIC_CACHE].includes(key))
        .map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) return;

  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request)
        .then(async (response) => {
          if (response.ok) {
            await caches.open(SHELL_CACHE).then((cache) => cache.put("/", response.clone()));
          }
          return response;
        })
        .catch(async () => {
          const cachedPage = await caches.match("/");
          if (cachedPage) return cachedPage;
          return new Response("PolicyDairy is unavailable offline.", {
            status: 503,
            headers: { "Content-Type": "text/plain; charset=utf-8" },
          });
        }),
    );
    return;
  }

  const isAppStaticFile = url.pathname === "/styles.css"
    || url.pathname === "/manifest.webmanifest"
    || url.pathname.startsWith("/assets/")
    || url.pathname.startsWith("/icons/");
  if (!isAppStaticFile) return;

  event.respondWith(
    fetch(request)
      .then(async (response) => {
        if (response.ok) {
          await caches.open(STATIC_CACHE).then((cache) => cache.put(request, response.clone()));
        }
        return response;
      })
      .catch(async () => {
        const cachedFile = await caches.match(url.href, { ignoreVary: true });
        if (cachedFile) return cachedFile;
        return new Response("This app file is unavailable offline.", {
          status: 503,
          headers: { "Content-Type": "text/plain; charset=utf-8" },
        });
      }),
  );
});

self.addEventListener("push", (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch {
    payload = { body: event.data?.text() || "You have reminders to review." };
  }

  event.waitUntil(self.registration.showNotification(payload.title || "PolicyDairy reminders", {
    body: payload.body || "You have reminders to review.",
    icon: "/icons/policydairy.svg",
    badge: "/icons/policydairy.svg",
    tag: payload.tag || "policydairy-reminders",
    data: { url: payload.url || "/" },
  }));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil((async () => {
    const requestedUrl = new URL(event.notification.data?.url || "/", self.location.origin);
    const targetUrl = requestedUrl.origin === self.location.origin ? requestedUrl.href : self.location.origin;
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const existingWindow = windows.find((client) => new URL(client.url).origin === self.location.origin);
    if (existingWindow) {
      await existingWindow.navigate(targetUrl);
      return existingWindow.focus();
    }
    return self.clients.openWindow(targetUrl);
  })());
});
