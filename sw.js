/* Offline support for the FOCUS explainers.
   - The page list comes from assets/nav.js, so a page added there works offline too.
   - Network first: online readers get the live page, so corrections show up at once.
     The saved copy is used when the network fails or takes longer than SLOW_MS.
   - Saved pages are refreshed in the background at most once a day.
   The other FOCUS sites share this origin, and so its cache storage: only touch
   caches that start with PREFIX. PDFs are not saved. */
"use strict";

self.window = self; // nav.js assigns window.SITE_NAV
importScripts("assets/nav.js");

const PREFIX = "focus-explainers-";
const CACHE = PREFIX + "v1";
const SLOW_MS = 4000;
const REFRESH_MS = 24 * 60 * 60 * 1000;

const abs = (path) => new URL(path, self.registration.scope).href;
const STAMP = abs("__saved-at"); // cache entry holding the last refresh time, not a real URL
const LOGO = new URL("/focus/assets/nelford-consulting-logo.png", self.location.origin).href;
const SHELL = [
  "design/bf.css", "design/bf.js",
  "assets/site.css", "assets/site.js", "assets/nav.js", "assets/agent-toggle.js",
  "assets/value-chain.css", "assets/value-chain.js",
  "index.html", "index.md", "manifest.webmanifest", "assets/icon-192.png",
].map(abs);
const PAGES = self.SITE_NAV.flatMap((group) => group.items.map((item) => abs(item.path)));
const SAVED = new Set([...SHELL, ...PAGES, LOGO]);

// One cache entry per file: drop ?query and #hash, and treat the folder as index.html.
function keyFor(url) {
  const u = new URL(url);
  u.search = u.hash = "";
  return u.href === self.registration.scope ? abs("index.html") : u.href;
}

async function save(cache, url) {
  const res = await fetch(url, { cache: "no-cache" });
  if (!res.ok) throw new Error(res.status + " " + url);
  await cache.put(url, res);
}

async function saveAll() {
  const cache = await caches.open(CACHE);
  const results = await Promise.allSettled([...SAVED].map((url) => save(cache, url)));
  // Leave the stamp alone after a partial save, so the next visit tries again.
  if (results.every((r) => r.status === "fulfilled")) {
    await cache.put(STAMP, new Response(String(Date.now())));
  }
}

let refreshing = null;
async function refreshIfOld() {
  const stamp = await (await caches.open(CACHE)).match(STAMP);
  if (stamp && Date.now() - Number(await stamp.text()) < REFRESH_MS) return;
  refreshing = refreshing || saveAll().finally(() => { refreshing = null; });
  await refreshing;
}

self.addEventListener("install", (event) => {
  self.skipWaiting();
  event.waitUntil(saveAll());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) {
      if (name.startsWith(PREFIX) && name !== CACHE) await caches.delete(name);
    }
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const key = keyFor(request.url);
  if (!SAVED.has(key)) return; // PDFs, other sites, missing pages: the browser handles them

  const live = fetch(request);
  event.waitUntil(live.then(async (res) => {
    if (res.ok) await (await caches.open(CACHE)).put(key, res.clone());
  }).catch(() => {}));
  if (request.mode === "navigate") event.waitUntil(refreshIfOld().catch(() => {}));

  event.respondWith((async () => {
    const saved = await (await caches.open(CACHE)).match(key);
    if (!saved) return (await live).clone();
    let timer;
    const slow = new Promise((resolve) => { timer = setTimeout(resolve, SLOW_MS, saved); });
    const fresh = live.then((res) => (res.status >= 500 ? saved : res.clone()), () => saved);
    return Promise.race([fresh, slow]).finally(() => clearTimeout(timer));
  })());
});
