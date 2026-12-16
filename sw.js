/* ==========================================================================
   SERVICE WORKER – lets the app open without internet (bus, plane, basement)
   Network first: when you are online you always get the newest version,
   when you are offline the saved copy is used.
   Your words are NOT stored here – they are in IndexedDB (and in Supabase).
   ========================================================================== */

const CACHE_NAME = 'my-vocabulary-v9';
const APP_FILES = [
  './',
  './index.html',
  './config.js',
  './cloud.js',
  './app.js',
  './tts-worker.js',
  './manifest.json',
  './icon-192.png',
  './icon-512.png',
  './apple-touch-icon.png'
];
const NETWORK_TIMEOUT_MS = 4000;          // slow network: use the saved copy after 4 s

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      // add files one by one, so one missing icon does not break everything
      .then(cache => Promise.all(APP_FILES.map(file => cache.add(file).catch(() => null))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      // delete only OUR old versions – never other caches, e.g. "transformers-cache" (the Kokoro voice model)
      .then(names => Promise.all(names
        .filter(name => name.startsWith('my-vocabulary-') && name !== CACHE_NAME)
        .map(name => caches.delete(name))))
      .then(() => self.clients.claim())
  );
});

function fetchWithTimeout(request) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), NETWORK_TIMEOUT_MS);
    // cache: 'no-cache' = always ask the server if the file changed.
    // GitHub Pages lets browsers keep files for 10 minutes, so without this you could get
    // a new cloud.js together with an old index.html after an update.
    fetch(request, { cache: 'no-cache' }).then(
      response => {
        clearTimeout(timer);
        resolve(response);
      },
      error => {
        clearTimeout(timer);
        reject(error);
      }
    );
  });
}

self.addEventListener('fetch', event => {
  const request = event.request;
  const isOwnFile = new URL(request.url).origin === self.location.origin;
  // Supabase requests (other origin) and uploads go straight to the network
  if (request.method !== 'GET' || !isOwnFile) return;

  event.respondWith(
    fetchWithTimeout(request)
      .then(response => {
        if (response.ok) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then(cache => cache.put(request, copy));
        }
        return response;
      })
      .catch(() => caches.match(request, { ignoreSearch: true })
        .then(saved => saved || caches.match('./index.html')))
  );
});
