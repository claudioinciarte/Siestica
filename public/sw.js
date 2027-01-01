// Siestica · Service Worker de avisos Web Push (Etapa F · docs/08-avisos.md)
// No guarda datos sensibles ni muestra nombres por defecto en pantalla bloqueada.

const STAGE_COPY = {
  prepare: {
    title: 'Preparar la siesta',
    body: 'Queda media hora. Podemos bajar las luces y elegir un juego tranquilo.',
  },
  due: {
    title: 'Hora prevista de siesta',
    body: 'Se acerca el sueño. Cuando estéis listos, podéis empezar la siesta.',
  },
  followup: {
    title: 'Seguimiento de siesta',
    body: 'Parece que hoy la siesta se hace de rogar. ¿Ya se durmió?',
  },
};

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('push', (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch {
    payload = {};
  }

  const stage = typeof payload.stage === 'string' && STAGE_COPY[payload.stage] ? payload.stage : 'due';
  const base = STAGE_COPY[stage];
  const aliasPrefix =
    payload.showName === true && typeof payload.childAlias === 'string' && payload.childAlias.trim()
      ? `${payload.childAlias.trim()} · `
      : '';

  const title = payload.title || `${aliasPrefix}${base.title}`;
  const body = payload.body || base.body;
  const tag = payload.tag || `siestica-${stage}`;
  const targetUrl = typeof payload.url === 'string' && payload.url.startsWith('/') && !payload.url.startsWith('//') ? payload.url : '/hoy';

  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      tag,
      renotify: false,
      icon: '/icons/icon-192.png',
      badge: '/icons/icon-192.png',
      data: { url: targetUrl },
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const raw = event.notification.data?.url;
  const targetUrl = typeof raw === 'string' && raw.startsWith('/') && !raw.startsWith('//') ? raw : '/hoy';

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if ('focus' in client) {
          if (client.url.includes(targetUrl)) {
            return client.focus();
          }
          if ('navigate' in client) {
            return client.navigate(targetUrl).then((navigated) => (navigated ? navigated.focus() : client.focus()));
          }
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
      return undefined;
    })
  );
});

// Solo documentos estáticos de la PWA y recursos públicos del mismo origen.
const SHELL_CACHE = 'siestica-shell-h038-v1';
const SHELL_ROUTES = new Set(['/hoy', '/historial', '/perfil', '/hogar', '/acceso', '/importar']);
self.addEventListener('fetch', event => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin || url.search || req.headers.get('authorization')) return;
  const navigation = req.mode === 'navigate' && SHELL_ROUTES.has(url.pathname);
  const asset = url.pathname.startsWith('/_next/static/') || url.pathname.startsWith('/icons/') || url.pathname === '/manifest.webmanifest';
  if (!navigation && !asset) return;
  event.respondWith((async () => {
    const cache = await caches.open(SHELL_CACHE);
    try {
      const response = await fetch(req);
      if (response.ok && response.type === 'basic') await cache.put(req, response.clone());
      return response;
    } catch (error) {
      const stored = await cache.match(req);
      if (stored) return stored;
      if (navigation) return new Response('Abre previamente esta pantalla con conexión para usarla sin red.', {status:503,headers:{'Content-Type':'text/plain; charset=utf-8'}});
      throw error;
    }
  })());
});

// Cachear la pantalla de arranque y sus recursos estáticos durante instalación.
self.addEventListener('install', event => {
  event.waitUntil((async () => {
    try {
      const cache = await caches.open(SHELL_CACHE);
      const response = await fetch('/hoy', {credentials:'omit'});
      if (!response.ok) return;
      const html = await response.clone().text();
      await cache.put('/hoy', response);
      const paths = [...new Set([...html.matchAll(/(?:src|href)="(\/_next\/static\/[^"?]+)"/g)].map(m=>m[1]))];
      await Promise.allSettled(paths.map(path=>cache.add(path)));
    } catch { /* el siguiente acceso con red completará la caché */ }
  })());
});
