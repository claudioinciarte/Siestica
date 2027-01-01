'use client';

export interface ReminderSettingsLocal {
  enabled: boolean;
  leadMin: number;
  lateMin: number;
  showName: boolean;
  deviceId: string | null;
}

const REMINDER_PREFS_PREFIX = 'siestica-reminders-v1:';

export const DEFAULT_REMINDER_SETTINGS: ReminderSettingsLocal = {
  enabled: false,
  leadMin: 30,
  lateMin: 30,
  showName: false,
  deviceId: null,
};

export function readLocalReminderSettings(childId: string): ReminderSettingsLocal {
  if (typeof window === 'undefined') return DEFAULT_REMINDER_SETTINGS;
  try {
    const raw = window.localStorage.getItem(`${REMINDER_PREFS_PREFIX}${childId}`);
    if (!raw) return DEFAULT_REMINDER_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<ReminderSettingsLocal>;
    return {
      enabled: Boolean(parsed.enabled),
      leadMin:
        typeof parsed.leadMin === 'number' && parsed.leadMin >= 5 && parsed.leadMin <= 90
          ? Math.round(parsed.leadMin)
          : 30,
      lateMin:
        typeof parsed.lateMin === 'number' && parsed.lateMin >= 5 && parsed.lateMin <= 90
          ? Math.round(parsed.lateMin)
          : 30,
      showName: Boolean(parsed.showName),
      deviceId: typeof parsed.deviceId === 'string' ? parsed.deviceId : null,
    };
  } catch {
    return DEFAULT_REMINDER_SETTINGS;
  }
}

export function saveLocalReminderSettings(
  childId: string,
  settings: ReminderSettingsLocal
): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      `${REMINDER_PREFS_PREFIX}${childId}`,
      JSON.stringify(settings)
    );
  } catch {
    // Ignorar cuota de localStorage
  }
}

export function clearAccountReminderSettings(accountId: string): void {
  try { const prefix = `${REMINDER_PREFS_PREFIX}${accountId}:`; for (let i=localStorage.length-1;i>=0;i--) { const key=localStorage.key(i); if(key?.startsWith(prefix)) localStorage.removeItem(key); } } catch { /* local storage unavailable */ }
}
export function getNotificationSupport(): {
  supported: boolean;
  pushSupported: boolean;
  permission: NotificationPermission | 'unsupported';
} {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return { supported: false, pushSupported: false, permission: 'unsupported' };
  }
  const pushSupported = 'serviceWorker' in navigator && 'PushManager' in window;
  return {
    supported: true,
    pushSupported,
    permission: Notification.permission,
  };
}

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = window.atob(base64);
  const buffer = new ArrayBuffer(raw.length);
  const out = new Uint8Array(buffer);
  for (let i = 0; i < raw.length; i += 1) {
    out[i] = raw.charCodeAt(i);
  }
  return out;
}

export async function ensureServiceWorkerRegistration(): Promise<ServiceWorkerRegistration | null> {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return null;
  try {
    return await navigator.serviceWorker.register('/sw.js', { scope: '/' });
  } catch {
    return null;
  }
}

export interface SerializedPushSubscription {
  endpoint: string;
  p256dh: string;
  auth: string;
}

export async function subscribeBrowserWebPush(): Promise<{
  ok: boolean;
  permission: NotificationPermission | 'unsupported';
  subscription?: SerializedPushSubscription;
  note?: string;
}> {
  const support = getNotificationSupport();
  if (!support.supported) {
    return {
      ok: false,
      permission: 'unsupported',
      note: 'Este navegador no admite notificaciones. Los avisos seguirán visibles dentro de Hoy.',
    };
  }

  const permission =
    Notification.permission === 'granted'
      ? 'granted'
      : await Notification.requestPermission();

  if (permission !== 'granted') {
    return {
      ok: false,
      permission,
      note: 'Permiso no concedido. Los recordatorios permanecerán visibles dentro de Hoy.',
    };
  }

  const reg = await ensureServiceWorkerRegistration();
  const vapidPublicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY?.trim();
  if (!reg || !support.pushSupported || !vapidPublicKey) {
    return {
      ok: true,
      permission,
      note: vapidPublicKey
        ? 'Permiso concedido. El navegador no pudo activar Push en segundo plano.'
        : 'Permiso concedido. Falta configurar NEXT_PUBLIC_VAPID_PUBLIC_KEY para envío con la app cerrada.',
    };
  }

  try {
    let sub = await reg.pushManager.getSubscription();
    if (!sub) {
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(vapidPublicKey),
      });
    }
    const json = sub.toJSON();
    if (!json.endpoint || !json.keys?.p256dh || !json.keys?.auth) {
      return { ok: true, permission, note: 'Suscripción push incompleta en este navegador.' };
    }
    return {
      ok: true,
      permission,
      subscription: {
        endpoint: json.endpoint,
        p256dh: json.keys.p256dh,
        auth: json.keys.auth,
      },
    };
  } catch {
    return {
      ok: true,
      permission,
      note: 'No se pudo suscribir el servicio push; los avisos locales siguen disponibles.',
    };
  }
}

export async function unsubscribeBrowserWebPush(): Promise<string | null> {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return null;
  try {
    const reg = await navigator.serviceWorker.getRegistration('/');
    const sub = await reg?.pushManager.getSubscription();
    if (!sub) return null;
    const endpoint = sub.endpoint;
    await sub.unsubscribe();
    return endpoint;
  } catch {
    return null;
  }
}

export async function sendLocalTestNotification(params: {
  showName: boolean;
  childAlias: string;
}): Promise<{ ok: boolean; error?: string }> {
  const support = getNotificationSupport();
  if (!support.supported || Notification.permission !== 'granted') {
    return { ok: false, error: 'Activa primero el permiso de notificaciones.' };
  }
  const prefix = params.showName && params.childAlias.trim() ? `${params.childAlias.trim()} · ` : '';
  const title = `${prefix}Preparar la siesta`;
  const body = 'Queda media hora. Podemos bajar las luces y elegir un juego tranquilo.';
  const reg = await ensureServiceWorkerRegistration();
  if (reg && 'showNotification' in reg) {
    await reg.showNotification(title, {
      body,
      tag: 'siestica-prepare-test',
      icon: '/icons/icon-192.png',
      data: { url: '/hoy' },
    });
    return { ok: true };
  }
  new Notification(title, { body, tag: 'siestica-prepare-test', icon: '/icons/icon-192.png' });
  return { ok: true };
}
