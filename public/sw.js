// Minimal SpotBacktest Service Worker (passthrough, never caches live Binance API calls)
const BYPASS_HOSTS = new Set([
  'data-api.binance.vision',
  'api.binance.com',
  'api1.binance.com',
  'api2.binance.com',
  'api3.binance.com',
  'api4.binance.com',
]);

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }

  // Never intercept or cache live Binance market data or backend API requests
  if (BYPASS_HOSTS.has(url.hostname) || url.pathname.startsWith('/api/')) {
    return;
  }

  // Pure network passthrough for app shell and static assets
  if (url.origin === self.location.origin) {
    event.respondWith(fetch(request));
  }
});
