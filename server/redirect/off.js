/* Browsers that kept the site for offline use ask for this file at the old address. It switches that copy off and
 * reloads the open pages, which then follow the redirect to the new address. A redirect alone would not reach them. */
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil((async () => {
  for (const k of await caches.keys()) await caches.delete(k);
  await self.registration.unregister();
  for (const c of await self.clients.matchAll({ type: "window", includeUncontrolled: true })) c.navigate(c.url).catch(() => {});
})()));
