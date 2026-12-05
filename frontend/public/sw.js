/* Depthbeam service worker: shows server alert push notifications. No caching or fetch handling. */

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch {
    payload = { title: "Depthbeam alert", body: event.data ? event.data.text() : "" };
  }
  const title = payload.title || "Depthbeam alert";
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

// A click opens the chart on the alert's symbol: an open tab is focused and told which one,
// otherwise a new tab opens /?symbol=XYZ (page.tsx reads it once and drops it from the URL).
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const raw = event.notification.data && event.notification.data.symbol;
  const symbol = typeof raw === "string" && /^[A-Z0-9]{2,20}$/.test(raw) ? raw : null;
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const existing = windows.find((c) => new URL(c.url).origin === self.location.origin);
      if (existing) {
        const focused = await existing.focus();
        if (symbol) (focused || existing).postMessage({ type: "open-symbol", symbol });
        return focused;
      }
      return self.clients.openWindow(symbol ? `/?symbol=${encodeURIComponent(symbol)}` : "/");
    })(),
  );
});
