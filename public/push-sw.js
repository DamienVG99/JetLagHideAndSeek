// Meldingen van de spelserver (Web Push). Eigen, kleine service worker:
// de app registreert hem pas als iemand meldingen aanzet. Hij cachet niets.
/* eslint-disable no-undef */
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) =>
    event.waitUntil(self.clients.claim()),
);

self.addEventListener("push", (event) => {
    let data = {};
    try {
        data = event.data ? event.data.json() : {};
    } catch {
        data = { title: event.data ? event.data.text() : "" };
    }
    event.waitUntil(
        self.registration.showNotification(data.title || "Hide and Seek", {
            body: data.body || "",
            tag: data.tag,
            renotify: Boolean(data.tag),
            icon: "android-chrome-192x192.png",
            badge: "android-chrome-192x192.png",
            data: { url: self.registration.scope },
        }),
    );
});

self.addEventListener("notificationclick", (event) => {
    event.notification.close();
    event.waitUntil(
        self.clients
            .matchAll({ type: "window", includeUncontrolled: true })
            .then((windows) => {
                const open = windows.find((w) => "focus" in w);
                if (open) return open.focus();
                return self.clients.openWindow(event.notification.data.url);
            }),
    );
});
