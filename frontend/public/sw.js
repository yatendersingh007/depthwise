/* TradeView service worker: shows server alert push notifications. No caching or fetch handling. */

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch {
    payload = { title: "TradeView alert", body: event.data ? event.data.text() : "" };
  }
  const title = payload.title || "TradeView alert";
  const data = payload.data || {};

  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      // Open tabs refresh their alert history and show an in-app toast.
      windows.forEach((client) => client.postMessage({ type: "alert-fired", data }));
      await self.registration.showNotification(title, {
        body: payload.body || "",
        tag: payload.tag || undefined,
        renotify: Boolean(payload.tag),
        icon: "/icon.svg",
        badge: "/icon.svg",
        data,
      });
    })(),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const existing = windows.find((c) => new URL(c.url).origin === self.location.origin);
      if (existing) return existing.focus();
      return self.clients.openWindow("/");
    })(),
  );
});
