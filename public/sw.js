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
  const targetUrl = typeof payload.url === 'string' && payload.url.startsWith('/') ? payload.url : '/hoy';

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
  const targetUrl = event.notification.data?.url || '/hoy';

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
