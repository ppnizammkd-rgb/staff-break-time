/* Staff Hub service worker — bump CACHE on every release to force update.
   v2.5: index.html is NETWORK-FIRST. The old stale-while-revalidate
   page handling served the cached (old) index instantly and only used
   the fresh copy on the NEXT open, so a just-pushed release (e.g. the
   Performance Share button) looked "not ready" on first open.
   Now a navigation always fetches the fresh index.html first
   (cache: 'no-store', so the ?v= link and GitHub Pages CDN cache are
   bypassed), stores it as the offline copy, and only falls back to
   the cached copy when the network fails (offline / no signal).
   Install precaches the shell with no-store, skipWaiting +
   clients.claim activate the new worker immediately, and old caches
   are deleted on activate. */
var CACHE = 'staff-hub-v2.5';
var SHELL = ['./', './index.html', './manifest.json?v=125', './icon.svg?v=125'];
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
/* Network-first for the page: fresh index.html wins whenever the
   network answers; the cached copy is only an offline fallback.
   The fresh copy is stored under the canonical './index.html' key so
   the fallback works whatever ?v= query the navigation used. */
function networkFirstPage(e) {
  return fetch(e.request, { cache: 'no-store' }).then(function (res) {
    if (res && res.ok) {
      var copy = res.clone();
      e.waitUntil(
        caches.open(CACHE).then(function (c) { return c.put('./index.html', copy); })
          .catch(function () {})
      );
    }
    return res;
  }).catch(function () {
    return caches.match('./index.html', { ignoreSearch: true }).then(function (hit) {
      return hit || caches.match('./', { ignoreSearch: true });
    }).then(function (hit) {
      if (hit) return hit;
      throw new Error('Staff Hub: offline and no cached page');
    });
  });
}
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
    /* Fresh page from the network; cache only when offline. */
    e.respondWith(networkFirstPage(e));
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
