/* Staff Hub service worker — bump CACHE on every release to force update.
   v79 toolbar up/down/save/close; v76 roster/schedule sync + audit fixes; v73 fast load: stale-while-revalidate. The cached page is served
   instantly (no network wait, no blank screen); a fresh copy is fetched
   in the background and used on the next open. A version bump still
   forces an update: install precaches the new shell with no-store,
   skipWaiting + clients.claim activate it, and the page reloads once. */
var CACHE = 'staff-hub-v2.3';
var SHELL = ['./', './index.html', './manifest.json', './icon.svg','./icon-192.png','./icon-512.png','./apple-touch-icon.png'];
self.addEventListener('install', function (e) {
  e.waitUntil(
    caches.open(CACHE).then(function (c) {
      return Promise.all(SHELL.map(function (u) {
        return fetch(u, { cache: 'no-store' }).then(function (res) {
          if (res && res.ok) return c.put(u, res);
        }).catch(function () {});
      }));
    }).then(function () { return self.skipWaiting(); })
  );
});
self.addEventListener('message', function (e) {
  if (e.data && e.data.type === 'SKIP_WAITING') self.skipWaiting();
});
self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k !== CACHE; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});
function staleWhileRevalidate(e, cacheKey) {
  var network = fetch(e.request, { cache: 'no-store' }).then(function (res) {
    if (res && res.ok) {
      var copy = res.clone();
      caches.open(CACHE).then(function (c) { c.put(cacheKey || e.request, copy); });
    }
    return res;
  });
  e.waitUntil(network.catch(function () {}));
  return caches.match(cacheKey || e.request, { ignoreSearch: true }).then(function (hit) {
    return hit || network;
  });
}
self.addEventListener('fetch', function (e) {
  var url = new URL(e.request.url);
  if (url.hostname.indexOf('supabase.co') !== -1) return;
  if (e.request.method !== 'GET') return;
  var isPage = e.request.mode === 'navigate' ||
    url.pathname.endsWith('/') || url.pathname.endsWith('/index.html');
  if (isPage) {
    /* Instant paint from cache; fresh page fetched in background. */
    e.respondWith(staleWhileRevalidate(e, './index.html'));
    return;
  }
  if (url.origin === self.location.origin) {
    e.respondWith(staleWhileRevalidate(e));
    return;
  }
  if (url.hostname === 'cdnjs.cloudflare.com') {
    /* Lazy-loaded SheetJS: cache-first so repeat Excel uploads are fast. */
    e.respondWith(
      caches.match(e.request).then(function (hit) {
        if (hit) return hit;
        return fetch(e.request).then(function (res) {
          if (res && res.ok) {
            var copy = res.clone();
            caches.open(CACHE).then(function (c) { c.put(e.request, copy); });
          }
          return res;
        });
      })
    );
  }
});
