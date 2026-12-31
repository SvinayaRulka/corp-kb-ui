const CACHE_NAME = 'corp-kb-ui-shell-v9';
const SHELL_ASSETS = [
  './',
  './index.html',
  './styles.css',
  './manifest.json',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './js/app.js',
  './js/app-ui.js',
  './js/app-sync.js',
  './js/app-notes.js',
  './js/app-delete.js',
  './js/app-editor.js',
  './js/base64.js',
  './js/github.js',
  './js/inbox.js',
  './js/search.js',
  './js/markdown.js',
  './js/graph.js',
  './js/storage.js',
];

const SCOPE_URL = new URL(self.registration.scope);
const SHELL_PATHS = new Set(SHELL_ASSETS.map((asset) => new URL(asset, SCOPE_URL).pathname));

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(SHELL_ASSETS))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(
        keys
          .filter((key) => key.startsWith('corp-kb-ui-') && key !== CACHE_NAME)
          .map((key) => caches.delete(key)),
      ))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  // Only the same-origin static shell is handled here. Cross-origin requests
  // (including the GitHub API) bypass this worker and are never cached.
  if (url.origin !== self.location.origin) return;

  if (request.mode === 'navigate') {
    event.respondWith(
      caches
        .match(new URL('./index.html', SCOPE_URL).href)
        .then((cached) => cached || fetch(request)),
    );
    return;
  }

  if (!SHELL_PATHS.has(url.pathname)) return;

  event.respondWith(
    caches.match(request, { ignoreSearch: true }).then((cached) => {
      if (cached) return cached;
      return fetch(request).then((response) => {
        if (response && response.ok && response.type === 'basic') {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, copy)).catch(() => {});
        }
        return response;
      });
    }),
  );
});
