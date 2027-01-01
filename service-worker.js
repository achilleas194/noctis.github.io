/* NOCTIS 2.0 — Service Worker
 * Application shell caching, offline fallback, lifecycle management,
 * local/SW notification delivery and generic Web Push event handling.
 * No third-party dependencies. No private data is cached or transmitted.
 */
'use strict';

const CACHE_PREFIX = 'noctis-shell-';
const CACHE_VERSION = 'v1';
const CACHE_NAME = CACHE_PREFIX + CACHE_VERSION;

const PRECACHE = [
  './',
  './index.html',
  './manifest.webmanifest',
  './service-worker.js',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-192-maskable.png',
  './icons/icon-512-maskable.png',
  './icons/apple-touch-icon.png'
];

const SCOPE = self.registration.scope;
const SCOPE_PATH = new URL(SCOPE).pathname;

/* Only static shell assets may enter the cache. API responses, user data,
 * query strings and cross-origin requests are never cached. */
function isShellAsset(url) {
  if (url.origin !== self.location.origin) return false;
  if (url.search) return false;
  const rel = url.pathname.slice(SCOPE_PATH.length);
  return (
    rel === '' ||
    rel === 'index.html' ||
    rel === 'manifest.webmanifest' ||
    rel === 'service-worker.js' ||
    rel.startsWith('icons/') ||
    rel.startsWith('assets/')
  );
}

const cacheable = res =>
  res && res.ok && res.type === 'basic' &&
  !/no-store|private/i.test(res.headers.get('Cache-Control') || '');

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => cache.addAll(PRECACHE))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(
        keys.filter(k => k.startsWith(CACHE_PREFIX) && k !== CACHE_NAME)
            .map(k => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then(res => {
          if (cacheable(res)) {
            const copy = res.clone();
            event.waitUntil(caches.open(CACHE_NAME).then(c => c.put('./index.html', copy)));
          }
          return res;
        })
        .catch(async () => (await caches.match('./index.html')) || (await caches.match('./')) ||
          new Response('NOCTIS is offline and its application shell is not cached yet.', {
            status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' }
          }))
    );
    return;
  }

  if (!isShellAsset(url)) return; // let the browser handle it without caching

  event.respondWith(
    caches.match(req).then(cached => {
      const network = fetch(req).then(res => {
        if (cacheable(res)) {
          const copy = res.clone();
          event.waitUntil(caches.open(CACHE_NAME).then(c => c.put(req, copy)));
        }
        return res;
      }).catch(() => cached);
      return cached || network;
    })
  );
});

/* Validates any notification payload — whether delivered by Web Push or by
 * the active page — so no arbitrary or private content is rendered. */
function safeNotification(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const text = (v, max) => typeof v === 'string' ? v.trim().slice(0, max) : '';
  const title = text(data.title, 100);
  const body = text(data.body, 240);
  if (!title) return null;
  let url = text(data.url, 64);
  if (!/^#[\w/-]{0,60}$/.test(url)) url = '#command';
  let icon = text(data.icon, 64);
  if (icon && !/^icons\/[\w.-]+\.png$/.test(icon)) icon = 'icons/icon-192.png';
  const tag = text(data.tag, 60) || 'noctis';
  return {
    title,
    options: {
      body,
      tag,
      icon: icon || 'icons/icon-192.png',
      badge: 'icons/icon-192.png',
      data: { url },
      vibrate: [40, 30, 40]
    }
  };
}

self.addEventListener('push', event => {
  let payload = null;
  try { payload = event.data ? event.data.json() : null; } catch { payload = null; }
  const note = safeNotification(payload);
  if (!note) {
    console.warn('NOCTIS: ignored invalid push payload.');
    return;
  }
  event.waitUntil(self.registration.showNotification(note.title, note.options));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const url = event.notification.data?.url || '#command';
  const target = new URL(url, SCOPE).href;
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
      for (const client of list) {
        if (client.url.startsWith(SCOPE) && 'focus' in client) {
          client.postMessage({ type: 'NAVIGATE', url });
          return client.focus();
        }
      }
      return self.clients.openWindow(target);
    })
  );
});

self.addEventListener('message', event => {
  const msg = event.data;
  if (!msg || typeof msg !== 'object') return;
  if (msg.type === 'SKIP_WAITING') {
    event.waitUntil(self.skipWaiting());
  } else if (msg.type === 'SHOW_NOTIFICATION') {
    // Only accept display requests from this app's own window clients.
    const src = event.source;
    if (!src || typeof src.url !== 'string' || !src.url.startsWith(SCOPE)) return;
    const note = safeNotification(msg);
    if (note) event.waitUntil(self.registration.showNotification(note.title, note.options));
  }
});
