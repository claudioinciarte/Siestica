import {
  CanonicalHouseholdState,
  CaregiverId,
  ConflictOption,
  OutboxIssue,
  SyncCommand,
} from '@/domain/types';
import { createInitialCanonicalState, pruneOutboxIssues } from '@/domain/syncEngine';

// La base histórica de demo nunca debe hidratar registros de hogares reales.
function demoOnly(state: CanonicalHouseholdState): boolean {
  const known = new Set(createInitialCanonicalState().children.map(c => c.id));
  return state.children.every(c => known.has(c.id)) && Object.keys(state.eventsByChild).every(id => known.has(id));
}
const DB_NAME = 'siestica_h018_sync_v1';
const DB_VERSION = 1;
const STORE_CANONICAL = 'canonical';
const STORE_DEVICES = 'devices';
const CANONICAL_KEY = 'household-demo';
const BROADCAST_CHANNEL_NAME = 'siestica:household-sync:v1';
const STORAGE_PING_KEY = 'siestica:h018:sync-ping';
const SESSION_CAREGIVER_KEY = 'siestica:h018:tab-caregiver';

export interface DevicePersistRecord {
  caregiverId: CaregiverId;
  isOffline: boolean;
  activeChildId: string;
  baseCanonical: CanonicalHouseholdState;
  outbox: SyncCommand[];
  /** Motivo por comando cuando la cola conserva operaciones que el historial ya no admite. */
  outboxIssues: Record<string, OutboxIssue>;
  conflictsByChild: Record<string, ConflictOption[] | null>;
}

export type SyncBroadcastMessage =
  | { type: 'CANONICAL_UPDATED'; senderTabId: string; timestamp: number }
  | { type: 'DEVICE_QUEUE_UPDATED'; caregiverId: CaregiverId; senderTabId: string; timestamp: number }
  | { type: 'HOUSEHOLD_RESET'; senderTabId: string; timestamp: number };

let dbPromise: Promise<IDBDatabase> | null = null;

/** Las operaciones que leen y luego escriben deben compartir el mismo bloqueo entre pestañas.
 * Si el navegador no ofrece Web Locks no degradamos silenciosamente a escrituras inseguras. */
export async function withHouseholdLock<T>(operation: () => Promise<T>): Promise<T> {
  if (typeof navigator === 'undefined' || !navigator.locks) {
    throw new Error('Este navegador no permite bloquear el almacenamiento compartido. No se guardó ningún cambio.');
  }
  return navigator.locks.request('siestica:household-write:v1', { mode: 'exclusive' }, operation);
}

function openSyncDb(): Promise<IDBDatabase> {
  if (typeof window === 'undefined' || !('indexedDB' in window)) {
    return Promise.reject(new Error('IndexedDB no disponible'));
  }
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = window.indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_CANONICAL)) {
          db.createObjectStore(STORE_CANONICAL);
        }
        if (!db.objectStoreNames.contains(STORE_DEVICES)) {
          db.createObjectStore(STORE_DEVICES);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => {
        dbPromise = null;
        reject(req.error ?? new Error('No se pudo abrir IndexedDB'));
      };
    });
  }
  return dbPromise;
}

export async function readCanonicalFromIdb(): Promise<CanonicalHouseholdState> {
  try {
    const db = await openSyncDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_CANONICAL, 'readonly');
      const store = tx.objectStore(STORE_CANONICAL);
      const req = store.get(CANONICAL_KEY);
      req.onsuccess = () => {
        if (req.result) {
          const stored = req.result as CanonicalHouseholdState;
          if (!demoOnly(stored)) { reject(new Error("La copia histórica contiene registros no asignables a una cuenta; no se abrirá como demo.")); return; }
          resolve(stored);
        } else {
          resolve(createInitialCanonicalState());
        }
      };
      req.onerror = () => reject(req.error);
    });
  } catch (error) {
    throw new Error('No se pudo leer el historial; se conserva el almacenamiento existente.', { cause: error });
  }
}

export async function writeCanonicalToIdb(
  canonical: CanonicalHouseholdState
): Promise<boolean> {
  try {
    const db = await openSyncDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_CANONICAL, 'readwrite');
      tx.objectStore(STORE_CANONICAL).put(canonical, CANONICAL_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error ?? new Error('Transacción cancelada.'));
    });
    return true;
  } catch (error) {
    throw new Error('No se pudo guardar el cambio. Vuelve a intentarlo.', { cause: error });
  }
}

export function createInitialDeviceRecord(
  caregiverId: CaregiverId,
  canonical: CanonicalHouseholdState
): DevicePersistRecord {
  return {
    caregiverId,
    isOffline: false,
    activeChildId: 'child-luna',
    baseCanonical: canonical,
    outbox: [],
    outboxIssues: {},
    conflictsByChild: {},
  };
}

export async function readDeviceRecordFromIdb(
  caregiverId: CaregiverId,
  fallbackCanonical: CanonicalHouseholdState
): Promise<DevicePersistRecord> {
  try {
    const db = await openSyncDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_DEVICES, 'readonly');
      const req = tx.objectStore(STORE_DEVICES).get(caregiverId);
      req.onsuccess = () => {
        if (req.result) {
          const rec = req.result as DevicePersistRecord;
          if (!demoOnly(rec.baseCanonical) || rec.outbox.some(c => !fallbackCanonical.children.some(k => k.id === c.childId))) { reject(new Error("La cola histórica no pertenece al modo demo; se conserva sin abrir.")); return; }
          const merged: DevicePersistRecord = {
            ...createInitialDeviceRecord(caregiverId, fallbackCanonical),
            ...rec,
            caregiverId,
          };
          const ids = new Set(merged.outbox.map((cmd) => cmd.commandId));
          merged.outboxIssues = Object.fromEntries(
            Object.entries(merged.outboxIssues ?? {}).filter(([commandId]) => ids.has(commandId))
          );
          resolve(merged);
        } else {
          resolve(createInitialDeviceRecord(caregiverId, fallbackCanonical));
        }
      };
      req.onerror = () => reject(req.error);
    });
  } catch (error) {
    throw new Error('No se pudo leer la cola local.', { cause: error });
  }
}

function mergeQueueForPersist(
  record: DevicePersistRecord,
  previous: DevicePersistRecord | undefined,
  replaceOutbox: boolean
): DevicePersistRecord {
  if (replaceOutbox) {
    return {
      ...record,
      outboxIssues: pruneOutboxIssues(record.outboxIssues ?? {}, record.outbox),
    };
  }
  const outbox = previous?.outbox ?? record.outbox;
  return {
    ...record,
    outbox,
    outboxIssues: pruneOutboxIssues(previous?.outboxIssues ?? record.outboxIssues ?? {}, outbox),
  };
}

export async function writeDeviceRecordToIdb(
  record: DevicePersistRecord,
  replaceOutbox = false
): Promise<boolean> {
  try {
    const db = await openSyncDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_DEVICES, 'readwrite');
      const store = tx.objectStore(STORE_DEVICES);
      const request = store.get(record.caregiverId);
      request.onsuccess = () => {
        const previous = request.result as DevicePersistRecord | undefined;
        store.put(mergeQueueForPersist(record, previous, replaceOutbox), record.caregiverId);
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error ?? new Error('Transacción cancelada.'));
    });
    return true;
  } catch (error) {
    throw new Error('No se pudo guardar el cambio. Vuelve a intentarlo.', { cause: error });
  }
}

/** Historial y acuse de cola se guardan en la misma transacción; ambos o ninguno. */
export async function writeCanonicalAndDeviceToIdb(
  canonical: CanonicalHouseholdState,
  record: DevicePersistRecord,
  replaceOutbox = false
): Promise<void> {
  try {
    const db = await openSyncDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([STORE_CANONICAL, STORE_DEVICES], 'readwrite');
      tx.objectStore(STORE_CANONICAL).put(canonical, CANONICAL_KEY);
      const store = tx.objectStore(STORE_DEVICES);
      const request = store.get(record.caregiverId);
      request.onsuccess = () => {
        const previous = request.result as DevicePersistRecord | undefined;
        store.put(mergeQueueForPersist(record, previous, replaceOutbox), record.caregiverId);
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Error al guardar.'));
      tx.onabort = () => reject(tx.error ?? new Error('Transacción cancelada.'));
    });
  } catch (error) {
    throw new Error('No se pudo guardar el cambio. Vuelve a intentarlo.', { cause: error });
  }
}

export async function resetAllIdbState(
  freshCanonical: CanonicalHouseholdState
): Promise<boolean> {
  try {
    const db = await openSyncDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([STORE_CANONICAL, STORE_DEVICES], 'readwrite');
      tx.objectStore(STORE_CANONICAL).put(freshCanonical, CANONICAL_KEY);
      tx.objectStore(STORE_DEVICES).put(
        createInitialDeviceRecord('caregiver-a', freshCanonical),
        'caregiver-a'
      );
      tx.objectStore(STORE_DEVICES).put(
        createInitialDeviceRecord('caregiver-b', freshCanonical),
        'caregiver-b'
      );
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error ?? new Error('Transacción cancelada.'));
    });
    return true;
  } catch (error) {
    throw new Error('No se pudo guardar el cambio. Vuelve a intentarlo.', { cause: error });
  }
}

export function resolveInitialTabCaregiver(): CaregiverId {
  if (typeof window === 'undefined') return 'caregiver-a';
  try {
    const params = new URLSearchParams(window.location.search);
    const param = params.get('cuidador')?.toLowerCase();
    if (param === 'b' || param === 'caregiver-b') {
      window.sessionStorage.setItem(SESSION_CAREGIVER_KEY, 'caregiver-b');
      return 'caregiver-b';
    }
    if (param === 'a' || param === 'caregiver-a') {
      window.sessionStorage.setItem(SESSION_CAREGIVER_KEY, 'caregiver-a');
      return 'caregiver-a';
    }
    const stored = window.sessionStorage.getItem(SESSION_CAREGIVER_KEY);
    if (stored === 'caregiver-b' || stored === 'caregiver-a') {
      return stored;
    }
  } catch {
    // Ignore sessionStorage restrictions
  }
  return 'caregiver-a';
}

export function persistTabCaregiver(caregiverId: CaregiverId): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.setItem(SESSION_CAREGIVER_KEY, caregiverId);
  } catch {
    // Ignore sessionStorage restrictions
  }
}

export function broadcastSyncMessage(msg: SyncBroadcastMessage): void {
  if (typeof window === 'undefined') return;
  try {
    if ('BroadcastChannel' in window) {
      const ch = new BroadcastChannel(BROADCAST_CHANNEL_NAME);
      ch.postMessage(msg);
      ch.close();
    }
  } catch {
    // Ignore BroadcastChannel errors
  }
  try {
    window.localStorage.setItem(STORAGE_PING_KEY, JSON.stringify(msg));
  } catch {
    // Ignore storage errors
  }
}

export function subscribeSyncMessages(
  currentTabId: string,
  onMessage: (msg: SyncBroadcastMessage) => void
): () => void {
  if (typeof window === 'undefined') return () => {};

  let channel: BroadcastChannel | null = null;
  try {
    if ('BroadcastChannel' in window) {
      channel = new BroadcastChannel(BROADCAST_CHANNEL_NAME);
      channel.onmessage = (ev: MessageEvent<SyncBroadcastMessage>) => {
        if (ev.data && ev.data.senderTabId !== currentTabId) {
          onMessage(ev.data);
        }
      };
    }
  } catch {
    channel = null;
  }

  const onStorage = (ev: StorageEvent) => {
    if (ev.key !== STORAGE_PING_KEY || !ev.newValue) return;
    try {
      const parsed = JSON.parse(ev.newValue) as SyncBroadcastMessage;
      if (parsed && parsed.senderTabId !== currentTabId) {
        onMessage(parsed);
      }
    } catch {
      // Ignore malformed storage ping
    }
  };
  window.addEventListener('storage', onStorage);

  return () => {
    if (channel) channel.close();
    window.removeEventListener('storage', onStorage);
  };
}
