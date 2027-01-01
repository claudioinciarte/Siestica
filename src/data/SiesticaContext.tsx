'use client';

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from 'react';
import {
  AppState,
  CanonicalHouseholdState,
  CaregiverId,
  CaregiverProfile,
  ChildProfile,
  ConflictOption,
  HoyProjection,
  OutboxIssue,
  SleepEvent,
  SleepEventKind,
  SyncCommand,
  SyncStatus,
  ThemePreference,
} from '@/domain/types';
import {
  DEMO_CONFLICT_OPTIONS,
  DemoPresetId,
  INITIAL_LUNA_WAKE,
  INITIAL_NOW_ISO,
  createLunaHistoricalEvents,
} from '@/domain/fixtures';
import {
  FICTIONAL_DATE,
  computeDemoForecast,
  createEventId,
  deriveHoyProjection,
  filterEventsForLocalDate,
  getActiveNap,
} from '@/domain/hoyState';
import { buildSamplesFromEvents, isoWallDate } from '@/domain/predictor';
import {
  CAREGIVERS,
  applyCommandToCanonical,
  buildSyncCommand,
  createInitialCanonicalState,
  discardInvalidOutboxCommand,
  flushOutboxAgainstCanonical,
  outboxIssuesById,
  projectDeviceView,
  pruneOutboxIssues,
} from '@/domain/syncEngine';
import {
  buildIsoForLocalDayTime,
  formatLocalDate,
  formatLocalHHMM,
  formatMinutesEs,
  shiftIsoMinutes,
  validateEventInput,
} from '@/domain/time';
import {
  COLOR_SCHEME_KEY,
  applyThemePreference,
  readStoredThemePreference,
} from './localStore';
import { getSupabaseClient } from './supabaseClient';
import { useSupabaseAuth } from './SupabaseAuthContext';
import {
  applySyncCommandRpc,
  commitImportRpc,
  fetchChildEvents,
  isUuid,
  publishForecastRpc,
  saveChildRpc,
} from './supabaseRemote';
import {
  DevicePersistRecord,
  broadcastSyncMessage,
  createInitialDeviceRecord,
  persistTabCaregiver,
  readCanonicalFromIdb,
  readDeviceRecordFromIdb,
  resetAllIdbState,
  resolveInitialTabCaregiver,
  subscribeSyncMessages,
  writeCanonicalToIdb,
  writeDeviceRecordToIdb,
  writeCanonicalAndDeviceToIdb,
  withHouseholdLock,
} from './indexedDbStore';

interface RuntimeStoreSnapshot {
  caregiverId: CaregiverId;
  isOffline: boolean;
  activeChildId: string;
  baseCanonical: CanonicalHouseholdState;
  outbox: SyncCommand[];
  outboxIssues: Record<string, OutboxIssue>;
  conflictsByChild: Record<string, ConflictOption[] | null>;
  offlineSimulatedNowIso: string | null;
  manualSyncOverride: SyncStatus | null;
  theme: ThemePreference;
  storageWarning: boolean;
  syncNotice: string | null;
}

const INITIAL_CANONICAL = createInitialCanonicalState();

const SERVER_SNAPSHOT: RuntimeStoreSnapshot = {
  caregiverId: 'caregiver-a',
  isOffline: false,
  activeChildId: 'child-luna',
  baseCanonical: INITIAL_CANONICAL,
  outbox: [],
  outboxIssues: {},
  conflictsByChild: {},
  offlineSimulatedNowIso: null,
  manualSyncOverride: null,
  theme: 'system',
  storageWarning: false,
  syncNotice: null,
};

let storeSnapshot: RuntimeStoreSnapshot = SERVER_SNAPSHOT;
const storeListeners = new Set<() => void>();
let opQueue: Promise<void> = Promise.resolve();
const TAB_ID = `tab-${Math.random().toString(36).slice(2, 9)}`;

function emitStoreChange(): void {
  for (const listener of storeListeners) listener();
}

function setStoreSnapshot(
  updater: (prev: RuntimeStoreSnapshot) => RuntimeStoreSnapshot
): RuntimeStoreSnapshot {
  storeSnapshot = updater(storeSnapshot);
  emitStoreChange();
  return storeSnapshot;
}

function subscribeRuntimeStore(listener: () => void): () => void {
  storeListeners.add(listener);
  return () => {
    storeListeners.delete(listener);
  };
}

function getRuntimeClientSnapshot(): RuntimeStoreSnapshot {
  return storeSnapshot;
}

function getRuntimeServerSnapshot(): RuntimeStoreSnapshot {
  return SERVER_SNAPSHOT;
}

function enqueueStoreOp(fn: () => Promise<void>): Promise<boolean> {
  const next = opQueue.then(() => withHouseholdLock(fn)).then(() => true, (error: unknown) => {
    setStoreSnapshot((prev) => ({
      ...prev,
      storageWarning: true,
      syncNotice: error instanceof Error ? error.message : 'No se pudo guardar. Vuelve a intentarlo.',
    }));
    return false;
  });
  opQueue = next.then(() => undefined);
  return next;
}

function buildDeviceRecordFromSnapshot(snap: RuntimeStoreSnapshot): DevicePersistRecord {
  return {
    caregiverId: snap.caregiverId,
    isOffline: snap.isOffline,
    activeChildId: snap.activeChildId,
    baseCanonical: snap.baseCanonical,
    outbox: snap.outbox,
    outboxIssues: snap.outboxIssues,
    conflictsByChild: snap.conflictsByChild,
  };
}

async function hydrateFromIdbForCaregiver(targetCaregiverId: CaregiverId): Promise<void> {
  const canonical = await readCanonicalFromIdb();
  const device = await readDeviceRecordFromIdb(targetCaregiverId, canonical);
  const storedTheme = readStoredThemePreference();
  applyThemePreference(storedTheme);

  if (!device.isOffline && device.outbox.length > 0) {
    const flushed = flushOutboxAgainstCanonical(canonical, device.outbox);
    const mergedConflicts = {
      ...device.conflictsByChild,
      ...flushed.conflictsByChild,
    };
    const nextDevice: DevicePersistRecord = {
      ...device,
      baseCanonical: flushed.canonical,
      outbox: flushed.remainingOutbox,
      outboxIssues: outboxIssuesById(flushed.issues),
      conflictsByChild: mergedConflicts,
    };
    await writeCanonicalAndDeviceToIdb(flushed.canonical, nextDevice, true);
    setStoreSnapshot((prev) => ({
      ...prev,
      caregiverId: targetCaregiverId,
      isOffline: false,
      activeChildId: nextDevice.activeChildId,
      baseCanonical: flushed.canonical,
      outbox: flushed.remainingOutbox,
      outboxIssues: outboxIssuesById(flushed.issues),
      conflictsByChild: mergedConflicts,
      offlineSimulatedNowIso: null,
      theme: storedTheme,
      storageWarning: false,
      syncNotice: flushed.errors[0] ?? flushed.notices[0] ?? prev.syncNotice,
    }));
    broadcastSyncMessage({
      type: 'CANONICAL_UPDATED',
      senderTabId: TAB_ID,
      timestamp: Date.now(),
    });
    return;
  }

  const effectiveBase = device.isOffline ? device.baseCanonical : canonical;
  if (!device.isOffline) {
    await writeDeviceRecordToIdb({ ...device, baseCanonical: canonical });
  }
  setStoreSnapshot((prev) => ({
    ...prev,
    caregiverId: targetCaregiverId,
    isOffline: device.isOffline,
    activeChildId: device.activeChildId,
    baseCanonical: effectiveBase,
    outbox: device.outbox,
    outboxIssues: device.outboxIssues ?? {},
    conflictsByChild: device.conflictsByChild,
    offlineSimulatedNowIso: device.isOffline
      ? prev.offlineSimulatedNowIso ?? effectiveBase.simulatedNowIso
      : null,
    theme: storedTheme,
  }));
}

type DispatchResult =
  | { status: 'saved'; addedCount: number }
  | { status: 'queued' }
  | { status: 'error'; error: string };

interface SiesticaContextValue {
  state: AppState;
  caregiver: CaregiverProfile;
  isOffline: boolean;
  pendingCount: number;
  outboxCommands: SyncCommand[];
  outboxIssues: Record<string, OutboxIssue>;
  childRevision: number;
  syncNotice: string | null;
  storageWarning: boolean;
  activeChild: ChildProfile;
  activeEvents: SleepEvent[];
  activeLocalDate: string;
  completeDaysCount: number;
  projection: HoyProjection;
  nowMs: number;
  nowIso: string;
  otherActiveNapChild: ChildProfile | null;
  liveAnnouncement: string;
  setCaregiverId: (id: CaregiverId) => void;
  setIsOffline: (offline: boolean) => void;
  retrySyncNow: () => void;
  discardOutboxCommand: (commandId: string) => Promise<{ ok: boolean; error?: string }>;
  dismissSyncNotice: () => void;
  setActiveChildId: (childId: string) => void;
  updateChildProfile: (patch: { id: string; alias: string; birthDate: string | null }) => {
    ok: boolean;
    error?: string;
  };
  setTheme: (theme: ThemePreference) => void;
  setSyncStatus: (status: SyncStatus) => void;
  setClockMode: (mode: 'simulated' | 'live') => void;
  setSimulatedTime: (hhmm: string) => void;
  setSimulatedDate: (localDate: string) => void;
  stepSimulatedMinutes: (delta: number) => void;
  applyPreset: (preset: DemoPresetId) => void;
  handlePrimaryWake: (atIso?: string) => void;
  handleStartNap: (atIso?: string) => void;
  handlePauseNap: (atIso?: string) => void;
  handleResumeNap: (atIso?: string) => void;
  handleFinishNap: (atIso?: string) => void;
  handleRecordInstant: (
    kind: Extract<SleepEventKind, 'BED_TIME' | 'NIGHT_WAKING'>,
    atIso?: string
  ) => void;
  handleSaveEvent: (event: SleepEvent) => Promise<{ ok: boolean; error?: string; warnings: string[] }>;
  handleDeleteEvent: (eventId: string) => void;
  handleResolveConflict: (optionId: string) => void;
  handleCommitImport: (params: {
    childId: string;
    events: SleepEvent[];
    fingerprint: string;
    jumpToDate?: string | null;
  }) => Promise<DispatchResult>;
  announce: (message: string) => void;
}

const SiesticaContext = createContext<SiesticaContextValue | null>(null);

export function SiesticaProvider({ children }: { children: React.ReactNode }) {
  const { user, activeHousehold, remoteChildren, realtimeTick, refreshHouseholdData } =
    useSupabaseAuth();
  const snap = useSyncExternalStore(
    subscribeRuntimeStore,
    getRuntimeClientSnapshot,
    getRuntimeServerSnapshot
  );
  const [liveTickMs, setLiveTickMs] = useState<number>(() => Date.parse(INITIAL_NOW_ISO));
  const [liveAnnouncement, setLiveAnnouncement] = useState('');
  const isCloudMode = Boolean(user && activeHousehold && remoteChildren.length > 0);

  const syncRemoteCanonical = useCallback(async () => {
    const client = getSupabaseClient();
    if (!client || !user || !activeHousehold || remoteChildren.length === 0) return;
    try {
      const eventsEntries = await Promise.all(
        remoteChildren.map(async (child) => {
          const evts = await fetchChildEvents(client, child.id);
          return [child.id, evts] as const;
        })
      );
      const eventsByChild: Record<string, SleepEvent[]> = {};
      const forecastsByChild: Record<string, ReturnType<typeof computeDemoForecast>> = {};
      const revisionByChild: Record<string, number> = {};
      const hydratedChildren: ChildProfile[] = [];
      const todayIso = new Date().toISOString();

      for (const child of remoteChildren) {
        const evts = eventsEntries.find(([id]) => id === child.id)?.[1] ?? [];
        const completeDays = buildSamplesFromEvents(evts).completeDaysCount;
        const hydratedChild: ChildProfile = {
          id: child.id,
          alias: child.alias,
          birthDate: child.birthDate,
          timezone: child.timezone,
          hasEnoughHistory: completeDays > 0,
        };
        hydratedChildren.push(hydratedChild);
        eventsByChild[child.id] = evts;
        revisionByChild[child.id] = child.revision;
        const todayLocal = formatLocalDate(todayIso, child.timezone) || FICTIONAL_DATE;
        forecastsByChild[child.id] = computeDemoForecast(hydratedChild, evts, todayLocal);
      }

      setStoreSnapshot((prev) => {
        const stillValid = hydratedChildren.some((c) => c.id === prev.activeChildId);
        return {
          ...prev,
          activeChildId: stillValid ? prev.activeChildId : hydratedChildren[0].id,
          baseCanonical: {
            ...prev.baseCanonical,
            children: hydratedChildren,
            eventsByChild,
            forecastsByChild,
            revisionByChild,
            clockMode: 'live',
            updatedAtMs: Date.now(),
          },
        };
      });
    } catch {
      // Conservar último estado conocido ante fallo puntual de red
    }
  }, [user, activeHousehold, remoteChildren]);

  useEffect(() => {
    if (!isCloudMode) return;
    void syncRemoteCanonical();
  }, [isCloudMode, realtimeTick, syncRemoteCanonical]);

  const announce = useCallback((message: string) => {
    setLiveAnnouncement('');
    window.setTimeout(() => setLiveAnnouncement(message), 10);
  }, []);

  useEffect(() => {
    const initialCaregiver = resolveInitialTabCaregiver();
    enqueueStoreOp(async () => {
      await hydrateFromIdbForCaregiver(initialCaregiver);
    });

    const unsubBroadcast = subscribeSyncMessages(TAB_ID, (msg) => {
      if (msg.type === 'HOUSEHOLD_RESET') {
        enqueueStoreOp(async () => {
          const current = getRuntimeClientSnapshot();
          await hydrateFromIdbForCaregiver(current.caregiverId);
        });
        return;
      }
      if (msg.type === 'CANONICAL_UPDATED') {
        enqueueStoreOp(async () => {
          const current = getRuntimeClientSnapshot();
          if (current.isOffline) return;
          const latestCanonical = await readCanonicalFromIdb();
          const cleanedConflicts = { ...current.conflictsByChild };
          for (const child of latestCanonical.children) {
            const prevRev = current.baseCanonical.revisionByChild[child.id] ?? 0;
            const newRev = latestCanonical.revisionByChild[child.id] ?? 0;
            if (newRev > prevRev) {
              cleanedConflicts[child.id] = null;
            }
          }
          const updatedSnap = setStoreSnapshot((prev) => ({
            ...prev,
            baseCanonical: latestCanonical,
            conflictsByChild: cleanedConflicts,
            manualSyncOverride: null,
          }));
          await writeDeviceRecordToIdb(buildDeviceRecordFromSnapshot(updatedSnap));
        });
      }
    });

    const onStorage = (event: StorageEvent) => {
      if (event.key === COLOR_SCHEME_KEY) {
        const nextTheme: ThemePreference =
          event.newValue === 'light' || event.newValue === 'dark' ? event.newValue : 'system';
        applyThemePreference(nextTheme);
        setStoreSnapshot((prev) => ({ ...prev, theme: nextTheme }));
      }
    };

    const onBrowserOffline = () => {
      enqueueStoreOp(async () => {
        const next = setStoreSnapshot((prev) => ({
          ...prev,
          isOffline: true,
          offlineSimulatedNowIso: prev.baseCanonical.simulatedNowIso,
        }));
        await writeDeviceRecordToIdb(buildDeviceRecordFromSnapshot(next));
      });
    };

    const onBrowserOnline = () => {
      enqueueStoreOp(async () => {
        const current = getRuntimeClientSnapshot();
        if (!current.isOffline) return;
        const latestCanonical = await readCanonicalFromIdb();
        const persistedDevice = await readDeviceRecordFromIdb(current.caregiverId, latestCanonical);
        const flushed = flushOutboxAgainstCanonical(latestCanonical, persistedDevice.outbox);
        const mergedConflicts = {
          ...current.conflictsByChild,
          ...flushed.conflictsByChild,
        };
        const next = {
          ...current,
          isOffline: false,
          baseCanonical: flushed.canonical,
          outbox: flushed.remainingOutbox,
          outboxIssues: outboxIssuesById(flushed.issues),
          conflictsByChild: mergedConflicts,
          offlineSimulatedNowIso: null,
          storageWarning: false,
          syncNotice: flushed.errors[0] ?? flushed.notices[0] ?? current.syncNotice,
        };
        await writeCanonicalAndDeviceToIdb(flushed.canonical, buildDeviceRecordFromSnapshot(next), true);
        setStoreSnapshot(() => next);
        broadcastSyncMessage({
          type: 'CANONICAL_UPDATED',
          senderTabId: TAB_ID,
          timestamp: Date.now(),
        });
      });
    };

    window.addEventListener('storage', onStorage);
    window.addEventListener('offline', onBrowserOffline);
    window.addEventListener('online', onBrowserOnline);
    return () => {
      unsubBroadcast();
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('offline', onBrowserOffline);
      window.removeEventListener('online', onBrowserOnline);
    };
  }, []);

  const clockMode = snap.baseCanonical.clockMode;
  const effectiveSimNowIso =
    snap.isOffline && snap.offlineSimulatedNowIso
      ? snap.offlineSimulatedNowIso
      : snap.baseCanonical.simulatedNowIso;

  useEffect(() => {
    if (clockMode !== 'live') return;
    const id = window.setInterval(() => {
      setLiveTickMs(Date.now());
    }, 1000);
    return () => window.clearInterval(id);
  }, [clockMode]);

  const projectedView = useMemo(
    () => projectDeviceView(snap.baseCanonical, snap.outbox),
    [snap.baseCanonical, snap.outbox]
  );

  const activeChild = useMemo(
    () =>
      projectedView.children.find((c) => c.id === snap.activeChildId) ??
      projectedView.children[0],
    [projectedView.children, snap.activeChildId]
  );

  const activeEvents = useMemo(
    () => projectedView.eventsByChild[activeChild.id] ?? [],
    [projectedView.eventsByChild, activeChild.id]
  );

  const activeConflict = snap.conflictsByChild[activeChild.id] ?? null;

  const computedSyncStatus: SyncStatus = useMemo(() => {
    if (snap.manualSyncOverride) return snap.manualSyncOverride;
    if (activeConflict && activeConflict.length >= 2) return 'review';
    if (snap.isOffline || snap.outbox.length > 0) return 'pending';
    return 'synced';
  }, [snap.manualSyncOverride, activeConflict, snap.isOffline, snap.outbox.length]);

  const state: AppState = useMemo(
    () => ({
      children: projectedView.children,
      activeChildId: activeChild.id,
      eventsByChild: projectedView.eventsByChild,
      forecastsByChild: projectedView.forecastsByChild,
      conflictByChild: snap.conflictsByChild,
      clockMode,
      simulatedNowIso: effectiveSimNowIso,
      syncStatus: computedSyncStatus,
      theme: snap.theme,
    }),
    [
      projectedView,
      activeChild.id,
      snap.conflictsByChild,
      clockMode,
      effectiveSimNowIso,
      computedSyncStatus,
      snap.theme,
    ]
  );

  const nowMs = useMemo(() => {
    if (clockMode === 'live') return liveTickMs;
    const parsed = Date.parse(effectiveSimNowIso);
    return Number.isFinite(parsed) ? parsed : Date.parse(INITIAL_NOW_ISO);
  }, [clockMode, effectiveSimNowIso, liveTickMs]);

  const nowIso = useMemo(() => {
    if (clockMode === 'live') {
      const d = new Date(liveTickMs);
      const localDate = formatLocalDate(d.toISOString(), activeChild.timezone) || FICTIONAL_DATE;
      const hhmm = formatLocalHHMM(d.toISOString(), activeChild.timezone);
      const base = buildIsoForLocalDayTime(localDate, hhmm, activeChild.timezone);
      const sec = String(d.getSeconds()).padStart(2, '0');
      return base.replace(/:00([+-]\d{2}:\d{2}|Z)$/, `:${sec}$1`);
    }
    return effectiveSimNowIso;
  }, [clockMode, effectiveSimNowIso, liveTickMs, activeChild.timezone]);

  const activeLocalDate = useMemo(
    () => isoWallDate(nowIso) || formatLocalDate(nowIso, activeChild.timezone) || FICTIONAL_DATE,
    [nowIso, activeChild.timezone]
  );

  const completeDaysCount = useMemo(
    () => buildSamplesFromEvents(activeEvents).completeDaysCount,
    [activeEvents]
  );

  const projection = useMemo(
    () =>
      deriveHoyProjection({
        child: activeChild,
        events: activeEvents,
        forecast: projectedView.forecastsByChild[activeChild.id] ?? null,
        nowMs,
        activeDate: activeLocalDate,
        conflict: activeConflict,
      }),
    [activeChild, activeEvents, projectedView.forecastsByChild, nowMs, activeLocalDate, activeConflict]
  );

  const otherActiveNapChild = useMemo(() => {
    for (const child of projectedView.children) {
      if (child.id === activeChild.id) continue;
      const evts = projectedView.eventsByChild[child.id] ?? [];
      if (getActiveNap(evts)) return child;
    }
    return null;
  }, [projectedView.children, projectedView.eventsByChild, activeChild.id]);

  const dispatchSyncCommand = useCallback(
    async (cmd: SyncCommand): Promise<DispatchResult> => {
      let result: DispatchResult = { status: 'error', error: 'No se pudo guardar el comando.' };
      const ok = await enqueueStoreOp(async () => {
        const current = getRuntimeClientSnapshot();
        if (current.isOffline) {
          if (cmd.action === 'commit_import') {
            result = { status: 'error', error: 'Conecta el cuidador antes de confirmar la importación.' };
            return;
          }
          // Leer la cola durable para evitar sobrescribir cambios de otra pestaña del mismo cuidador.
          const persisted = await readDeviceRecordFromIdb(current.caregiverId, current.baseCanonical);
          const nextOutbox = [...persisted.outbox, cmd];
          const nextSnap = {
            ...current,
            outbox: nextOutbox,
            outboxIssues: pruneOutboxIssues(persisted.outboxIssues ?? {}, persisted.outbox),
            manualSyncOverride: null,
            storageWarning: false,
          };
          await writeDeviceRecordToIdb(buildDeviceRecordFromSnapshot(nextSnap), true);
          setStoreSnapshot(() => nextSnap);
          result = { status: 'queued' };
          return;
        }

        if (isCloudMode && isUuid(cmd.childId)) {
          const client = getSupabaseClient();
          if (client && activeHousehold) {
            try {
              if (cmd.action === 'commit_import' && cmd.importedEvents && cmd.importFingerprint) {
                const impRes = await commitImportRpc(client, {
                  childId: cmd.childId,
                  fingerprint: cmd.importFingerprint,
                  events: cmd.importedEvents,
                });
                await syncRemoteCanonical();
                result = { status: 'saved', addedCount: impRes.accepted };
                return;
              }
              if (cmd.action === 'update_child' && cmd.childPatch) {
                const targetChild = remoteChildren.find((c) => c.id === cmd.childId);
                await saveChildRpc(client, {
                  householdId: activeHousehold.id,
                  alias: cmd.childPatch.alias,
                  birthDate: cmd.childPatch.birthDate,
                  timezone: targetChild?.timezone ?? activeHousehold.timezone,
                  childId: cmd.childId,
                  expectedVersion: targetChild?.version ?? null,
                });
                await refreshHouseholdData();
                await syncRemoteCanonical();
                result = { status: 'saved', addedCount: 0 };
                return;
              }
              const targetChild = remoteChildren.find((c) => c.id === cmd.childId);
              const rpcRes = await applySyncCommandRpc(
                client,
                cmd,
                targetChild?.timezone ?? activeHousehold.timezone
              );
              if (rpcRes.status === 'VERSION_CONFLICT') {
                const options: ConflictOption[] = [
                  {
                    id: 'conflict-remote',
                    label: `Hora guardada (${rpcRes.current_ended_at ? formatLocalHHMM(rpcRes.current_ended_at, targetChild?.timezone ?? 'Europe/Madrid') : 'actual'})`,
                    endedAt: rpcRes.current_ended_at ?? cmd.atIso ?? nowIso,
                    author: 'Otro cuidador',
                    eventId: rpcRes.event_id,
                    expectedVersion: rpcRes.current_version,
                  },
                  {
                    id: 'conflict-local',
                    label: `Tu hora (${rpcRes.proposed_ended_at ? formatLocalHHMM(rpcRes.proposed_ended_at, targetChild?.timezone ?? 'Europe/Madrid') : 'propuesta'})`,
                    endedAt: rpcRes.proposed_ended_at ?? cmd.atIso ?? nowIso,
                    author: user?.email ?? 'Tú',
                    eventId: rpcRes.event_id,
                    expectedVersion: rpcRes.current_version,
                  },
                ];
                setStoreSnapshot((prev) => ({
                  ...prev,
                  conflictsByChild: { ...prev.conflictsByChild, [cmd.childId]: options },
                  syncNotice: 'Dos horas de fin guardadas. Elige cuál conservar.',
                }));
                result = { status: 'error', error: 'Conflicto de versión detectado.' };
                return;
              }
              if (rpcRes.status === 'INVALID_INTERVAL' || rpcRes.status === 'COMMAND_MISMATCH') {
                const msg = rpcRes.error ?? 'No se pudo guardar el cambio.';
                setStoreSnapshot((prev) => ({ ...prev, syncNotice: msg }));
                result = { status: 'error', error: msg };
                return;
              }
              await syncRemoteCanonical();
              const updatedForecast = getRuntimeClientSnapshot().baseCanonical.forecastsByChild[cmd.childId];
              const updatedRev = rpcRes.child_revision ?? targetChild?.revision ?? 1;
              if (updatedForecast && updatedForecast.anchorEventId && isUuid(updatedForecast.anchorEventId)) {
                void publishForecastRpc(client, {
                  childId: cmd.childId,
                  revision: updatedRev,
                  forecast: updatedForecast,
                }).catch(() => undefined);
              }
              result = { status: 'saved', addedCount: 0 };
              return;
            } catch (err) {
              const msg = err instanceof Error ? err.message : 'No se pudo sincronizar el cambio.';
              setStoreSnapshot((prev) => ({ ...prev, syncNotice: msg }));
              result = { status: 'error', error: msg };
              return;
            }
          }
        }

        const latestCanonical = await readCanonicalFromIdb();
        const res = applyCommandToCanonical(latestCanonical, cmd);
        if (res.status === 'VERSION_CONFLICT' && res.conflictOptions) {
          const nextSnap = {
            ...current,
            baseCanonical: res.canonical,
            conflictsByChild: { ...current.conflictsByChild, [cmd.childId]: res.conflictOptions },
            manualSyncOverride: null,
            syncNotice: res.error ?? 'Conflicto de edición detectado.',
          };
          await writeDeviceRecordToIdb(buildDeviceRecordFromSnapshot(nextSnap));
          setStoreSnapshot(() => nextSnap);
          result = { status: 'error', error: nextSnap.syncNotice };
          announce(nextSnap.syncNotice);
          return;
        }
        if (res.status === 'INVALID_INTERVAL' || res.status === 'COMMAND_MISMATCH') {
          const message = res.error ?? 'El comando no es válido.';
          setStoreSnapshot((prev) => ({ ...prev, syncNotice: message }));
          result = { status: 'error', error: message };
          announce(message);
          return;
        }
        const nextSnap = {
          ...current,
          baseCanonical: res.canonical,
          activeChildId: cmd.action === 'commit_import' ? cmd.childId : current.activeChildId,
          conflictsByChild: cmd.action === 'resolve_conflict'
            ? { ...current.conflictsByChild, [cmd.childId]: null }
            : current.conflictsByChild,
          manualSyncOverride: null,
          storageWarning: false,
          syncNotice: res.notice ?? current.syncNotice,
        };
        await writeCanonicalAndDeviceToIdb(res.canonical, buildDeviceRecordFromSnapshot(nextSnap));
        setStoreSnapshot(() => nextSnap);
        broadcastSyncMessage({ type: 'CANONICAL_UPDATED', senderTabId: TAB_ID, timestamp: Date.now() });
        if (res.notice) announce(res.notice);
        result = { status: 'saved', addedCount: res.importedCount ?? 0 };
      });
      return ok ? result : { status: 'error', error: getRuntimeClientSnapshot().syncNotice ?? 'No se pudo guardar.' };
    },
    [
      announce,
      isCloudMode,
      activeHousehold,
      remoteChildren,
      user,
      nowIso,
      refreshHouseholdData,
      syncRemoteCanonical,
    ]
  );

  const setCaregiverId = useCallback(
    (id: CaregiverId) => {
      persistTabCaregiver(id);
      enqueueStoreOp(async () => {
        await hydrateFromIdbForCaregiver(id);
      });
      announce(`Sesión activa en esta pestaña: ${CAREGIVERS[id].name}.`);
    },
    [announce]
  );

  const setIsOffline = useCallback(
    (offline: boolean) => {
      enqueueStoreOp(async () => {
        const current = getRuntimeClientSnapshot();
        if (offline) {
          const nextSnap = setStoreSnapshot((prev) => ({
            ...prev,
            isOffline: true,
            offlineSimulatedNowIso: prev.baseCanonical.simulatedNowIso,
            manualSyncOverride: null,
          }));
          await writeDeviceRecordToIdb(buildDeviceRecordFromSnapshot(nextSnap));
          announce(`${CAREGIVERS[current.caregiverId].name} sin conexión. Los cambios se guardarán en la cola local.`);
          return;
        }

        const latestCanonical = await readCanonicalFromIdb();
        const persistedDevice = await readDeviceRecordFromIdb(current.caregiverId, latestCanonical);
        const flushed = flushOutboxAgainstCanonical(latestCanonical, persistedDevice.outbox);
        const mergedConflicts = {
          ...current.conflictsByChild,
          ...flushed.conflictsByChild,
        };
        const nextSnap = {
          ...current,
          isOffline: false,
          baseCanonical: flushed.canonical,
          outbox: flushed.remainingOutbox,
          outboxIssues: outboxIssuesById(flushed.issues),
          conflictsByChild: mergedConflicts,
          offlineSimulatedNowIso: null,
          manualSyncOverride: null,
          storageWarning: false,
          syncNotice: flushed.errors[0] ?? flushed.notices[0] ?? current.syncNotice,
        };
        await writeCanonicalAndDeviceToIdb(flushed.canonical, buildDeviceRecordFromSnapshot(nextSnap), true);
        setStoreSnapshot(() => nextSnap);
        broadcastSyncMessage({
          type: 'CANONICAL_UPDATED',
          senderTabId: TAB_ID,
          timestamp: Date.now(),
        });

        const hasConflict = Object.values(flushed.conflictsByChild).some(
          (opts) => opts && opts.length >= 2
        );
        if (hasConflict) {
          announce('Conexión recuperada. Hay un conflicto de horas de fin que requiere revisión.');
        } else if (flushed.remainingOutbox.length > 0) {
          announce('Hay operaciones pendientes de revisión; no se han descartado.');
        } else {
          announce('Conexión recuperada y cola sincronizada.');
        }
      });
    },
    [announce]
  );

  const retrySyncNow = useCallback(() => {
    setIsOffline(false);
  }, [setIsOffline]);

  const discardOutboxCommand = useCallback(
    async (commandId: string): Promise<{ ok: boolean; error?: string }> => {
      let result: { ok: boolean; error?: string } = {
        ok: false,
        error: 'No se pudo descartar la operación.',
      };
      const ok = await enqueueStoreOp(async () => {
        const current = getRuntimeClientSnapshot();
        const persisted = await readDeviceRecordFromIdb(current.caregiverId, current.baseCanonical);
        const discarded = discardInvalidOutboxCommand(
          persisted.outbox,
          { ...current.outboxIssues, ...(persisted.outboxIssues ?? {}) },
          commandId
        );
        if (!discarded) {
          result = {
            ok: false,
            error: 'La operación ya no está pendiente de revisión; no se descartó nada.',
          };
          return;
        }
        const remainingErrors = Object.values(discarded.issues).map((issue) => issue.error);
        const nextSnap = {
          ...current,
          outbox: discarded.outbox,
          outboxIssues: discarded.issues,
          manualSyncOverride: null,
          syncNotice: remainingErrors[0] ?? null,
        };
        await writeDeviceRecordToIdb(buildDeviceRecordFromSnapshot(nextSnap), true);
        setStoreSnapshot(() => nextSnap);
        result = { ok: true };
        announce('Operación inválida descartada de la cola local tras revisión.');
      });
      return ok ? result : { ok: false, error: getRuntimeClientSnapshot().syncNotice ?? 'No se pudo guardar.' };
    },
    [announce]
  );

  const dismissSyncNotice = useCallback(() => {
    setStoreSnapshot((prev) => ({ ...prev, syncNotice: null }));
  }, []);

  const setActiveChildId = useCallback(
    (childId: string) => {
      const current = getRuntimeClientSnapshot();
      const target = projectedView.children.find((c) => c.id === childId);
      if (!target) return;
      enqueueStoreOp(async () => {
        const nextSnap = setStoreSnapshot((prev) => ({
          ...prev,
          activeChildId: childId,
        }));
        await writeDeviceRecordToIdb(buildDeviceRecordFromSnapshot(nextSnap));
      });
      announce(`Perfil cambiado a ${target.alias} (${CAREGIVERS[current.caregiverId].name}).`);
    },
    [projectedView.children, announce]
  );

  const updateChildProfile = useCallback(
    (patch: { id: string; alias: string; birthDate: string | null }) => {
      const trimmed = patch.alias.trim();
      if (!trimmed) {
        return { ok: false, error: 'Escribe un nombre o apodo para el niño.' };
      }
      if (patch.birthDate) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(patch.birthDate)) {
          return { ok: false, error: 'Usa el formato AAAA-MM-DD para la fecha de nacimiento.' };
        }
        if (patch.birthDate > FICTIONAL_DATE) {
          return { ok: false, error: 'La fecha de nacimiento no puede ser futura.' };
        }
      }
      const current = getRuntimeClientSnapshot();
      dispatchSyncCommand(
        buildSyncCommand({
          actorId: current.caregiverId,
          childId: patch.id,
          action: 'update_child',
          createdAtIso: nowIso,
          childPatch: { alias: trimmed, birthDate: patch.birthDate },
        })
      );
      announce(`Perfil actualizado: ${trimmed}.`);
      return { ok: true };
    },
    [dispatchSyncCommand, nowIso, announce]
  );

  const setTheme = useCallback((theme: ThemePreference) => {
    applyThemePreference(theme);
    setStoreSnapshot((prev) => ({ ...prev, theme }));
  }, []);

  const setSyncStatus = useCallback((syncStatus: SyncStatus) => {
    setStoreSnapshot((prev) => ({ ...prev, manualSyncOverride: syncStatus }));
  }, []);

  const setClockMode = useCallback(
    (nextMode: 'simulated' | 'live') => {
      if (nextMode === 'live') setLiveTickMs(Date.now());
      enqueueStoreOp(async () => {
        const current = getRuntimeClientSnapshot();
        if (current.isOffline) {
          setStoreSnapshot((prev) => ({
            ...prev,
            baseCanonical: { ...prev.baseCanonical, clockMode: nextMode },
          }));
          return;
        }
        const latest = await readCanonicalFromIdb();
        const updated: CanonicalHouseholdState = { ...latest, clockMode: nextMode };
        await writeCanonicalToIdb(updated);
        const nextSnap = setStoreSnapshot((prev) => ({ ...prev, baseCanonical: updated }));
        await writeDeviceRecordToIdb(buildDeviceRecordFromSnapshot(nextSnap));
        broadcastSyncMessage({
          type: 'CANONICAL_UPDATED',
          senderTabId: TAB_ID,
          timestamp: Date.now(),
        });
      });
      announce(nextMode === 'live' ? 'Reloj en vivo activado.' : 'Reloj simulado activado.');
    },
    [announce]
  );

  const setSimulatedTime = useCallback(
    (hhmm: string) => {
      if (!/^\d{2}:\d{2}$/.test(hhmm)) return;
      enqueueStoreOp(async () => {
        const current = getRuntimeClientSnapshot();
        const baseIso =
          current.isOffline && current.offlineSimulatedNowIso
            ? current.offlineSimulatedNowIso
            : current.baseCanonical.simulatedNowIso;
        const currentDay = isoWallDate(baseIso) || FICTIONAL_DATE;
        const nextIso = buildIsoForLocalDayTime(currentDay, hhmm, activeChild.timezone);

        if (current.isOffline) {
          setStoreSnapshot((prev) => ({
            ...prev,
            offlineSimulatedNowIso: nextIso,
          }));
          return;
        }
        const latest = await readCanonicalFromIdb();
        const updated: CanonicalHouseholdState = {
          ...latest,
          clockMode: 'simulated',
          simulatedNowIso: nextIso,
        };
        await writeCanonicalToIdb(updated);
        const nextSnap = setStoreSnapshot((prev) => ({ ...prev, baseCanonical: updated }));
        await writeDeviceRecordToIdb(buildDeviceRecordFromSnapshot(nextSnap));
        broadcastSyncMessage({
          type: 'CANONICAL_UPDATED',
          senderTabId: TAB_ID,
          timestamp: Date.now(),
        });
      });
    },
    [activeChild.timezone]
  );

  const setSimulatedDate = useCallback(
    (localDate: string) => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(localDate)) return;
      enqueueStoreOp(async () => {
        const current = getRuntimeClientSnapshot();
        const baseIso =
          current.isOffline && current.offlineSimulatedNowIso
            ? current.offlineSimulatedNowIso
            : current.baseCanonical.simulatedNowIso;
        const hhmm = formatLocalHHMM(baseIso, activeChild.timezone);
        const nextIso = buildIsoForLocalDayTime(localDate, hhmm, activeChild.timezone);

        if (current.isOffline) {
          setStoreSnapshot((prev) => ({
            ...prev,
            offlineSimulatedNowIso: nextIso,
          }));
          return;
        }
        const latest = await readCanonicalFromIdb();
        const child =
          latest.children.find((c) => c.id === current.activeChildId) ?? latest.children[0];
        const nextForecast = computeDemoForecast(
          child,
          latest.eventsByChild[child.id] ?? [],
          localDate
        );
        const updated: CanonicalHouseholdState = {
          ...latest,
          clockMode: 'simulated',
          simulatedNowIso: nextIso,
          forecastsByChild: {
            ...latest.forecastsByChild,
            [child.id]: nextForecast,
          },
        };
        await writeCanonicalToIdb(updated);
        const nextSnap = setStoreSnapshot((prev) => ({ ...prev, baseCanonical: updated }));
        await writeDeviceRecordToIdb(buildDeviceRecordFromSnapshot(nextSnap));
        broadcastSyncMessage({
          type: 'CANONICAL_UPDATED',
          senderTabId: TAB_ID,
          timestamp: Date.now(),
        });
      });
    },
    [activeChild.timezone]
  );

  const stepSimulatedMinutes = useCallback(
    (delta: number) => {
      enqueueStoreOp(async () => {
        const current = getRuntimeClientSnapshot();
        if (current.isOffline) {
          const baseIso =
            current.offlineSimulatedNowIso ?? current.baseCanonical.simulatedNowIso;
          const nextIso = shiftIsoMinutes(baseIso, delta, activeChild.timezone);
          setStoreSnapshot((prev) => ({ ...prev, offlineSimulatedNowIso: nextIso }));
          return;
        }
        const latest = await readCanonicalFromIdb();
        const nextIso = shiftIsoMinutes(latest.simulatedNowIso, delta, activeChild.timezone);
        const updated: CanonicalHouseholdState = {
          ...latest,
          clockMode: 'simulated',
          simulatedNowIso: nextIso,
        };
        await writeCanonicalToIdb(updated);
        const nextSnap = setStoreSnapshot((prev) => ({ ...prev, baseCanonical: updated }));
        await writeDeviceRecordToIdb(buildDeviceRecordFromSnapshot(nextSnap));
        broadcastSyncMessage({
          type: 'CANONICAL_UPDATED',
          senderTabId: TAB_ID,
          timestamp: Date.now(),
        });
      });
    },
    [activeChild.timezone]
  );

  const handlePrimaryWake = useCallback(
    (atIso?: string) => {
      const at = atIso ?? nowIso;
      const targetDay = isoWallDate(at) || activeLocalDate;
      const dayEvents = filterEventsForLocalDate(activeEvents, targetDay);
      const check = validateEventInput({
        kind: 'WOKE_UP',
        startedAt: at,
        endedAt: at,
        existingEvents: dayEvents,
      });
      if (!check.valid) {
        const errMsg = check.errors[0] ?? 'No se pudo terminar la siesta todavía.';
        setStoreSnapshot((prev) => ({ ...prev, syncNotice: errMsg }));
        announce(errMsg);
        return;
      }
      const current = getRuntimeClientSnapshot();
      dispatchSyncCommand(
        buildSyncCommand({
          actorId: current.caregiverId,
          childId: activeChild.id,
          action: 'record_wake',
          eventId: createEventId('wake'),
          atIso: at,
          localDate: targetDay,
          createdAtIso: nowIso,
        })
      );
      announce(`Despertar registrado a las ${formatLocalHHMM(at, activeChild.timezone)}.`);
    },
    [nowIso, activeLocalDate, activeEvents, activeChild, dispatchSyncCommand, announce]
  );

  const handleStartNap = useCallback(
    (atIso?: string) => {
      const at = atIso ?? nowIso;
      const targetDay = isoWallDate(at) || activeLocalDate;
      const current = getRuntimeClientSnapshot();
      dispatchSyncCommand(
        buildSyncCommand({
          actorId: current.caregiverId,
          childId: activeChild.id,
          action: 'start_nap',
          eventId: createEventId('nap'),
          atIso: at,
          localDate: targetDay,
          createdAtIso: nowIso,
        })
      );
      announce(`Siesta iniciada a las ${formatLocalHHMM(at, activeChild.timezone)}.`);
    },
    [nowIso, activeLocalDate, activeChild, dispatchSyncCommand, announce]
  );

  const handlePauseNap = useCallback(
    (atIso?: string) => {
      const at = atIso ?? nowIso;
      const open = getActiveNap(activeEvents);
      if (!open) return;
      const current = getRuntimeClientSnapshot();
      dispatchSyncCommand(
        buildSyncCommand({
          actorId: current.caregiverId,
          childId: activeChild.id,
          action: 'pause_nap',
          eventId: open.id,
          expectedVersion: open.version ?? 1,
          atIso: at,
          createdAtIso: nowIso,
        })
      );
      announce(`Siesta en pausa desde las ${formatLocalHHMM(at, activeChild.timezone)}.`);
    },
    [nowIso, activeEvents, activeChild.id, activeChild.timezone, dispatchSyncCommand, announce]
  );

  const handleResumeNap = useCallback(
    (atIso?: string) => {
      const at = atIso ?? nowIso;
      const open = getActiveNap(activeEvents);
      if (!open) return;
      const current = getRuntimeClientSnapshot();
      dispatchSyncCommand(
        buildSyncCommand({
          actorId: current.caregiverId,
          childId: activeChild.id,
          action: 'resume_nap',
          eventId: open.id,
          expectedVersion: open.version ?? 1,
          atIso: at,
          createdAtIso: nowIso,
        })
      );
      announce(`Siesta reanudada a las ${formatLocalHHMM(at, activeChild.timezone)}.`);
    },
    [nowIso, activeEvents, activeChild.id, activeChild.timezone, dispatchSyncCommand, announce]
  );

  const handleFinishNap = useCallback(
    (atIso?: string) => {
      const at = atIso ?? nowIso;
      const open = getActiveNap(activeEvents);
      if (!open) return;
      const closedPauses = open.pauses.map((p) =>
        p.endedAt === null ? { ...p, endedAt: at } : p
      );
      const dayEvents = filterEventsForLocalDate(activeEvents, open.localDate);
      const check = validateEventInput({
        id: open.id,
        kind: 'NAP',
        startedAt: open.startedAt,
        endedAt: at,
        pauses: closedPauses,
        existingEvents: dayEvents,
      });
      if (!check.valid) {
        const errMsg = check.errors[0] ?? 'No se pudo terminar la siesta todavía.';
        setStoreSnapshot((prev) => ({ ...prev, syncNotice: errMsg }));
        announce(errMsg);
        return;
      }
      const current = getRuntimeClientSnapshot();
      dispatchSyncCommand(
        buildSyncCommand({
          actorId: current.caregiverId,
          childId: activeChild.id,
          action: 'finish_nap',
          eventId: open.id,
          expectedVersion: open.version ?? 1,
          atIso: at,
          createdAtIso: nowIso,
        })
      );
      const mins = Math.round((check.netSeconds ?? 0) / 60);
      announce(
        `Siesta terminada a las ${formatLocalHHMM(at, activeChild.timezone)}. Duración neta: ${formatMinutesEs(mins)}.`
      );
    },
    [nowIso, activeEvents, activeChild, dispatchSyncCommand, announce]
  );

  const handleRecordInstant = useCallback(
    (kind: Extract<SleepEventKind, 'BED_TIME' | 'NIGHT_WAKING'>, atIso?: string) => {
      const at = atIso ?? nowIso;
      const targetDay = isoWallDate(at) || activeLocalDate;
      const current = getRuntimeClientSnapshot();
      dispatchSyncCommand(
        buildSyncCommand({
          actorId: current.caregiverId,
          childId: activeChild.id,
          action: 'record_instant',
          eventId: createEventId(kind === 'BED_TIME' ? 'bed' : 'nwake'),
          instantKind: kind,
          atIso: at,
          localDate: targetDay,
          createdAtIso: nowIso,
        })
      );
      announce(
        `${kind === 'BED_TIME' ? 'Inicio nocturno' : 'Despertar nocturno'} registrado a las ${formatLocalHHMM(at, activeChild.timezone)}.`
      );
    },
    [nowIso, activeLocalDate, activeChild, dispatchSyncCommand, announce]
  );

  const handleSaveEvent = useCallback(
    async (event: SleepEvent) => {
      const dayEvents = filterEventsForLocalDate(activeEvents, event.localDate);
      const check = validateEventInput({
        id: event.id,
        kind: event.kind,
        startedAt: event.startedAt,
        endedAt: event.endedAt,
        pauses: event.pauses,
        existingEvents: dayEvents,
      });
      if (!check.valid) {
        return { ok: false, error: check.errors[0], warnings: check.warnings };
      }
      const existing = activeEvents.find((e) => e.id === event.id);
      const current = getRuntimeClientSnapshot();
      const result = await dispatchSyncCommand(
        buildSyncCommand({
          actorId: current.caregiverId,
          childId: activeChild.id,
          action: 'upsert_event',
          eventId: event.id,
          expectedVersion: existing?.version,
          eventDraft: event,
          createdAtIso: nowIso,
        })
      );
      if (result.status === 'error') return { ok: false, error: result.error, warnings: check.warnings };
      announce(result.status === 'saved' ? 'Registro guardado.' : 'Registro guardado en la cola local.');
      return { ok: true, warnings: check.warnings };
    },
    [activeEvents, activeChild.id, nowIso, dispatchSyncCommand, announce]
  );

  const handleDeleteEvent = useCallback(
    async (eventId: string) => {
      const current = getRuntimeClientSnapshot();
      const result = await dispatchSyncCommand(
        buildSyncCommand({
          actorId: current.caregiverId,
          childId: activeChild.id,
          action: 'delete_event',
          eventId,
          expectedVersion: activeEvents.find((e) => e.id === eventId)?.version,
          createdAtIso: nowIso,
        })
      );
      if (result.status !== 'error') announce(result.status === 'saved' ? 'Registro eliminado.' : 'Eliminación guardada en la cola local.');
    },
    [activeEvents, activeChild.id, nowIso, dispatchSyncCommand, announce]
  );

  const handleResolveConflict = useCallback(
    (optionId: string) => {
      const current = getRuntimeClientSnapshot();
      const options = current.conflictsByChild[activeChild.id];
      const chosen = options?.find((o) => o.id === optionId);
      if (!chosen) return;

      dispatchSyncCommand(
        buildSyncCommand({
          actorId: current.caregiverId,
          childId: activeChild.id,
          action: 'resolve_conflict',
          eventId: chosen.eventId,
          expectedVersion: chosen.expectedVersion,
          atIso: chosen.endedAt,
          createdAtIso: nowIso,
        })
      );
      announce(
        `Conflicto resuelto con la hora ${formatLocalHHMM(chosen.endedAt, activeChild.timezone)}.`
      );
    },
    [activeChild.id, activeChild.timezone, nowIso, dispatchSyncCommand, announce]
  );

  const handleCommitImport = useCallback(
    async (params: {
      childId: string;
      events: SleepEvent[];
      fingerprint: string;
      jumpToDate?: string | null;
    }): Promise<DispatchResult> => {
      const current = getRuntimeClientSnapshot();
      const result = await dispatchSyncCommand(
        buildSyncCommand({
          actorId: current.caregiverId,
          childId: params.childId,
          action: 'commit_import',
          importedEvents: params.events,
          importFingerprint: params.fingerprint,
          createdAtIso: nowIso,
        })
      );
      if (result.status === 'saved') {
        if (params.jumpToDate) setSimulatedDate(params.jumpToDate);
        announce(`Importación guardada: ${result.addedCount} registros nuevos.`);
      }
      return result;
    },
    [dispatchSyncCommand, nowIso, setSimulatedDate, announce]
  );

  const applyPreset = useCallback(
    (preset: DemoPresetId) => {
      enqueueStoreOp(async () => {
        const current = getRuntimeClientSnapshot();
        const child =
          current.baseCanonical.children.find((c) => c.id === current.activeChildId) ??
          current.baseCanonical.children[0];
        const baseHistory = child.id === 'child-luna' ? createLunaHistoricalEvents() : [];

        let fresh = createInitialCanonicalState();
        let nextConflicts: Record<string, ConflictOption[] | null> = {};

        if (preset === 'no_wake') {
          fresh = {
            ...fresh,
            simulatedNowIso: `${FICTIONAL_DATE}T07:45:00+01:00`,
            eventsByChild: { ...fresh.eventsByChild, [child.id]: baseHistory },
            forecastsByChild: { ...fresh.forecastsByChild, [child.id]: null },
          };
        } else if (preset === 'rehearsal_finished') {
          const rehearsalNap: SleepEvent = {
            id: 'evt-rehearsal-nap',
            childId: child.id,
            kind: 'NAP',
            startedAt: `${FICTIONAL_DATE}T10:02:00+01:00`,
            endedAt: `${FICTIONAL_DATE}T10:47:00+01:00`,
            localDate: FICTIONAL_DATE,
            timezone: child.timezone,
            version: 2,
            createdBy: 'Cuidador A',
            updatedBy: 'Cuidador B',
            pauses: [
              {
                id: 'p-rehearsal-1',
                startedAt: `${FICTIONAL_DATE}T10:15:00+01:00`,
                endedAt: `${FICTIONAL_DATE}T10:20:00+01:00`,
              },
            ],
          };
          const events: SleepEvent[] = [
            ...baseHistory,
            {
              ...INITIAL_LUNA_WAKE,
              childId: child.id,
              id: `wake-${child.id}`,
              version: 1,
              createdBy: 'Cuidador A',
              updatedBy: 'Cuidador A',
            },
            rehearsalNap,
          ];
          fresh = {
            ...fresh,
            simulatedNowIso: `${FICTIONAL_DATE}T10:55:00+01:00`,
            eventsByChild: { ...fresh.eventsByChild, [child.id]: events },
            forecastsByChild: {
              ...fresh.forecastsByChild,
              [child.id]: computeDemoForecast(child, events, FICTIONAL_DATE),
            },
          };
        } else if (preset === 'overdue') {
          const events: SleepEvent[] = [
            ...baseHistory,
            {
              ...INITIAL_LUNA_WAKE,
              childId: child.id,
              id: `wake-${child.id}`,
              version: 1,
              createdBy: 'Cuidador A',
              updatedBy: 'Cuidador A',
            },
          ];
          fresh = {
            ...fresh,
            simulatedNowIso: `${FICTIONAL_DATE}T10:12:00+01:00`,
            eventsByChild: { ...fresh.eventsByChild, [child.id]: events },
            forecastsByChild: {
              ...fresh.forecastsByChild,
              [child.id]: computeDemoForecast(child, events, FICTIONAL_DATE),
            },
          };
        } else if (preset === 'night') {
          const events: SleepEvent[] = [
            ...baseHistory,
            {
              ...INITIAL_LUNA_WAKE,
              childId: child.id,
              id: `wake-${child.id}`,
              version: 1,
              createdBy: 'Cuidador A',
              updatedBy: 'Cuidador A',
            },
            {
              id: `bed-${child.id}`,
              childId: child.id,
              kind: 'BED_TIME',
              startedAt: `${FICTIONAL_DATE}T20:15:00+01:00`,
              endedAt: `${FICTIONAL_DATE}T20:15:00+01:00`,
              localDate: FICTIONAL_DATE,
              timezone: child.timezone,
              pauses: [],
              version: 1,
              createdBy: 'Cuidador B',
              updatedBy: 'Cuidador B',
            },
          ];
          fresh = {
            ...fresh,
            simulatedNowIso: `${FICTIONAL_DATE}T21:10:00+01:00`,
            eventsByChild: { ...fresh.eventsByChild, [child.id]: events },
            forecastsByChild: { ...fresh.forecastsByChild, [child.id]: null },
          };
        } else if (preset === 'conflict') {
          const conflictNap: SleepEvent = {
            id: `nap-conflict-${child.id}`,
            childId: child.id,
            kind: 'NAP',
            startedAt: `${FICTIONAL_DATE}T10:02:00+01:00`,
            endedAt: `${FICTIONAL_DATE}T10:42:00+01:00`,
            localDate: FICTIONAL_DATE,
            timezone: child.timezone,
            pauses: [],
            version: 2,
            createdBy: 'Cuidador A',
            updatedBy: 'Cuidador A',
          };
          const events: SleepEvent[] = [
            ...baseHistory,
            {
              ...INITIAL_LUNA_WAKE,
              childId: child.id,
              id: `wake-${child.id}`,
              version: 1,
              createdBy: 'Cuidador A',
              updatedBy: 'Cuidador A',
            },
            conflictNap,
          ];
          fresh = {
            ...fresh,
            simulatedNowIso: `${FICTIONAL_DATE}T10:50:00+01:00`,
            eventsByChild: { ...fresh.eventsByChild, [child.id]: events },
            forecastsByChild: {
              ...fresh.forecastsByChild,
              [child.id]: computeDemoForecast(child, events, FICTIONAL_DATE),
            },
          };
          nextConflicts = {
            [child.id]: DEMO_CONFLICT_OPTIONS.map((opt) => ({
              ...opt,
              eventId: conflictNap.id,
              expectedVersion: 2,
            })),
          };
        }

        const persisted = await readCanonicalFromIdb();
        const [deviceA, deviceB] = await Promise.all([readDeviceRecordFromIdb('caregiver-a', persisted), readDeviceRecordFromIdb('caregiver-b', persisted)]);
        if (deviceA.outbox.length || deviceB.outbox.length) {
          setStoreSnapshot((prev) => ({ ...prev, syncNotice: 'No se reinició el escenario: contiene registros pendientes.' }));
          return;
        }
        if (Object.values(persisted.eventsByChild).some((events) => events.some((event) => event.source === 'csv'))) {
          setStoreSnapshot((prev) => ({ ...prev, syncNotice: 'No se reinició el escenario: contiene historial importado.' }));
          return;
        }
        const ok = await resetAllIdbState(fresh);
        const rec = {
          ...createInitialDeviceRecord(current.caregiverId, fresh),
          activeChildId: preset === 'base' ? 'child-luna' : current.activeChildId,
          conflictsByChild: nextConflicts,
        };
        await writeDeviceRecordToIdb(rec);
        setStoreSnapshot((prev) => ({
          ...prev,
          isOffline: false,
          activeChildId: rec.activeChildId,
          baseCanonical: fresh,
          outbox: [],
          outboxIssues: {},
          conflictsByChild: nextConflicts,
          offlineSimulatedNowIso: null,
          manualSyncOverride: null,
          storageWarning: !ok,
          syncNotice: null,
        }));
        broadcastSyncMessage({
          type: 'HOUSEHOLD_RESET',
          senderTabId: TAB_ID,
          timestamp: Date.now(),
        });
      });
      // El resultado se comunica tras la escritura o mediante el aviso de error.
    },
    []
  );

  const caregiver = CAREGIVERS[snap.caregiverId];
  const pendingCount = snap.outbox.length;
  const childRevision = snap.baseCanonical.revisionByChild[activeChild.id] ?? 0;

  const value: SiesticaContextValue = {
    state,
    caregiver,
    isOffline: snap.isOffline,
    pendingCount,
    outboxCommands: snap.outbox,
    outboxIssues: snap.outboxIssues,
    childRevision,
    syncNotice: snap.syncNotice,
    storageWarning: snap.storageWarning,
    activeChild,
    activeEvents,
    activeLocalDate,
    completeDaysCount,
    projection,
    nowMs,
    nowIso,
    otherActiveNapChild,
    liveAnnouncement,
    setCaregiverId,
    setIsOffline,
    retrySyncNow,
    discardOutboxCommand,
    dismissSyncNotice,
    setActiveChildId,
    updateChildProfile,
    setTheme,
    setSyncStatus,
    setClockMode,
    setSimulatedTime,
    setSimulatedDate,
    stepSimulatedMinutes,
    applyPreset,
    handlePrimaryWake,
    handleStartNap,
    handlePauseNap,
    handleResumeNap,
    handleFinishNap,
    handleRecordInstant,
    handleSaveEvent,
    handleDeleteEvent,
    handleResolveConflict,
    handleCommitImport,
    announce,
  };

  return (
    <SiesticaContext.Provider value={value}>
      {children}
      <div role="status" aria-live="polite" aria-atomic="true" className="visually-hidden">
        {liveAnnouncement}
      </div>
    </SiesticaContext.Provider>
  );
}

export function useSiestica(): SiesticaContextValue {
  const ctx = useContext(SiesticaContext);
  if (!ctx) {
    throw new Error('useSiestica debe usarse dentro de SiesticaProvider');
  }
  return ctx;
}
