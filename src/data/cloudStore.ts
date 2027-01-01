import type { CanonicalHouseholdState, ConflictOption, OutboxIssue, SyncCommand } from '@/domain/types';
import type { RemoteApplyEventResult, RemoteHousehold } from './supabaseRemote';

export interface CloudRecord {
  scope: string;
  household?: RemoteHousehold;
  base: CanonicalHouseholdState;
  activeChildId: string;
  queue: SyncCommand[];
  issues: Record<string, OutboxIssue>;
  conflicts: Record<string, ConflictOption[] | null>;
}

export function cloudScope(userId: string, householdId: string): string {
  return `${userId}/${householdId}`;
}

let opened: Promise<IDBDatabase> | undefined;
function open(): Promise<IDBDatabase> {
  if (!opened) opened = new Promise((resolve, reject) => {
    const req = indexedDB.open('siestica-cloud-v1', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('households', { keyPath: 'scope' });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => { opened = undefined; reject(req.error); };
  });
  return opened;
}
export async function readCloud(scope: string): Promise<CloudRecord | undefined> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const req = db.transaction('households').objectStore('households').get(scope);
    req.onsuccess = () => resolve(req.result as CloudRecord | undefined);
    req.onerror = () => reject(req.error);
  });
}
export async function listCloudUser(userId: string): Promise<CloudRecord[]> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const req = db.transaction('households').objectStore('households').getAll();
    req.onsuccess = () => resolve((req.result as CloudRecord[]).filter(r => r.scope.startsWith(`${userId}/`) && r.household));
    req.onerror = () => reject(req.error);
  });
}
export async function writeCloud(record: CloudRecord): Promise<void> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('households', 'readwrite');
    tx.objectStore('households').put(record);
    tx.oncomplete = () => resolve();
    tx.onabort = tx.onerror = () => reject(tx.error ?? new Error('No se pudo guardar la cola.'));
  });
}
export async function clearCloudUser(userId: string, allowed?: Set<string>): Promise<void> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('households', 'readwrite');
    const req = tx.objectStore('households').openCursor();
    req.onsuccess = () => {
      const c = req.result;
      if (!c) return;
      const key = String(c.key);
      if (key.startsWith(`${userId}/`) && !allowed?.has(key.slice(userId.length + 1))) c.delete();
      c.continue();
    };
    tx.oncomplete = () => resolve();
    tx.onerror = tx.onabort = () => reject(tx.error);
  });
}

/** No se retira ningún comando hasta tener acuse explícito del servidor. */
export function cloudAck(record: CloudRecord, command: SyncCommand, response: RemoteApplyEventResult): CloudRecord {
  if (response.status === 'APPLIED' || response.status === 'ALREADY_ACTIVE') {
    const issues = { ...record.issues };
    delete issues[command.commandId];
    return { ...record, queue: record.queue.filter(c => c.commandId !== command.commandId), issues,
      conflicts: command.action === 'resolve_conflict' ? { ...record.conflicts, [command.childId]: null } : record.conflicts };
  }
  if (response.status === 'VERSION_CONFLICT' && command.action === 'finish_nap' && response.current_ended_at && response.event_id) {
    return { ...record, conflicts: { ...record.conflicts, [command.childId]: [
      { id: 'conflict-remote', label: 'Hora guardada', author: 'Otro cuidador', endedAt: response.current_ended_at, eventId: response.event_id, expectedVersion: response.current_version },
      { id: 'conflict-local', label: 'Tu hora', author: 'Tú', endedAt: response.proposed_ended_at ?? command.atIso ?? '', eventId: response.event_id, expectedVersion: response.current_version },
    ] } };
  }
  return { ...record, issues: { ...record.issues, [command.commandId]: {
    commandId: command.commandId, status: response.status === 'COMMAND_MISMATCH' ? 'COMMAND_MISMATCH' : 'INVALID_INTERVAL',
    error: response.error ?? 'La operación requiere revisión por un cambio en el servidor.',
  } } };
}
