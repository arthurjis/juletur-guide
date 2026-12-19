/* juletur guide — service worker. Makes the installed PWA work offline.
   - The page itself (navigations) is cached on every successful load, so it
     opens with no signal afterwards.
   - App icons/manifest are precached on install.
   - Map tiles are runtime-cached as you view them, so areas you've already
     looked at still render offline (fresh areas need data, as designed). */
const SHELL = "juletur-shell-v5";
const TILES = "juletur-tiles-v5";
const SHELL_FILES = ["./manifest.webmanifest", "./tickets.html", "./guide-map.html",
                     "./icon-180.png", "./icon-192.png", "./icon-512.png"];

self.addEventListener("install", (e) => {
  self.skipWaiting();
  e.waitUntil(caches.open(SHELL).then(async (c) => {
    await Promise.allSettled(SHELL_FILES.map((u) => c.add(u)));
    // Precache everything the app needs offline — photos, encrypted tickets,
    // the map page (the manifest is written by gen_guide.py).
    try {
      const names = await (await fetch("./precache-manifest.json")).json();
      await c.put("./precache-manifest.json",
                  new Response(JSON.stringify(names)));
      await Promise.allSettled(names.map((n) => c.add("./" + n)));
    } catch (_) {}   // manifest missing — fine
  }));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(
    keys.filter((k) => k !== SHELL && k !== TILES).map((k) => caches.delete(k)))));
  self.clients.claim();
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);

  // The page itself: network-first (fresh when online), fall back to the
  // cached page offline. The body is fully buffered and length-checked BEFORE
  // caching — iOS has been seen caching a mid-download truncated page, which
  // then renders half the itinerary with no working scripts.
  if (req.mode === "navigate") {
    e.respondWith((async () => {
      const c = await caches.open(SHELL);
      try {
        const res = await fetch(req);
        if (!res.ok) throw new Error("http " + res.status);
        const buf = await res.arrayBuffer();           // forces a COMPLETE body
        const tail = new TextDecoder().decode(buf.slice(-32)).trim();
        const looksWhole = tail.endsWith("</html>");
        if (looksWhole) {
          await c.put(req, new Response(buf.slice(0), {
            status: res.status, headers: res.headers }));
          return new Response(buf, { status: res.status, headers: res.headers });
        }
        // Truncated download (flaky network/proxy): prefer the last COMPLETE
        // copy we cached over serving half a page with dead scripts.
        const cached = (await c.match(req)) || (await c.match("./index.html"));
        return cached || new Response(buf, { status: res.status, headers: res.headers });
      } catch (_) {
        return (await c.match(req)) || (await c.match("./index.html"))
            || (await c.match("./trip.html")) || Response.error();
      }
    })());
    return;
  }

  // Map tiles (cross-origin, Esri): cache-first, fill cache as you browse.
  if (url.hostname.endsWith("arcgisonline.com")) {
    e.respondWith(caches.open(TILES).then(async (c) => {
      const hit = await c.match(req);
      if (hit) return hit;
      try {
        const res = await fetch(req);
        if (res.ok) c.put(req, res.clone());
        return res;
      } catch (_) {
        return hit || Response.error();
      }
    }));
    return;
  }

  // Other same-origin assets: cache-first, then network (and cache it).
  e.respondWith(caches.match(req).then((hit) =>
    hit || fetch(req).then((res) => {
      if (res.ok && url.origin === location.origin) {
        caches.open(SHELL).then((c) => c.put(req, res.clone()));
      }
      return res;
    }).catch(() => caches.match(req))));
});
