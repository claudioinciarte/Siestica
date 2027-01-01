import {
  AppliedCommandRecord,
  CanonicalHouseholdState,
  CaregiverId,
  CaregiverProfile,
  ChildProfile,
  ConflictOption,
  Forecast,
  OutboxIssue,
  SleepEvent,
  SyncCommand,
  SyncCommandAction,
} from './types';
import {
  INITIAL_CHILDREN,
  INITIAL_LUNA_FORECAST,
  INITIAL_LUNA_WAKE,
  INITIAL_NOW_ISO,
  createLunaHistoricalEvents,
} from './fixtures';
import {
  FICTIONAL_DATE,
  computeDemoForecast,
  createEventId,
  deleteEventById,
  filterEventsForLocalDate,
  getActiveNap,
  sortEvents,
} from './hoyState';
import { eventKindLabel, formatLocalDate, formatLocalHHMM, validateEventInput } from './time';
import { buildSamplesFromEvents, isoWallDate } from './predictor';
import { classifyImportEvent } from './csvImporter';

export const CAREGIVERS: Record<CaregiverId, CaregiverProfile> = {
  'caregiver-a': {
    id: 'caregiver-a',
    name: 'Cuidador A',
    shortLabel: 'Cuidador A',
  },
  'caregiver-b': {
    id: 'caregiver-b',
    name: 'Cuidador B',
    shortLabel: 'Cuidador B',
  },
};

export function createInitialCanonicalState(): CanonicalHouseholdState {
  const initialWake: SleepEvent = {
    ...INITIAL_LUNA_WAKE,
    pauses: [],
    version: 1,
    createdBy: 'Cuidador A',
    updatedBy: 'Cuidador A',
  };
  return {
    children: INITIAL_CHILDREN.map((c) => ({ ...c })),
    eventsByChild: {
      'child-luna': [...createLunaHistoricalEvents(), initialWake],
      'child-mateo': [],
    },
    forecastsByChild: {
      'child-luna': { ...INITIAL_LUNA_FORECAST },
      'child-mateo': null,
    },
    revisionByChild: {
      'child-luna': 1,
      'child-mateo': 0,
    },
    appliedCommands: {},
    clockMode: 'simulated',
    simulatedNowIso: INITIAL_NOW_ISO,
    updatedAtMs: 0,
  };
}

export function computeCommandPayloadHash(
  input: Omit<SyncCommand, 'payloadHash' | 'createdAtIso'>
): string {
  return JSON.stringify({
    actorId: input.actorId,
    childId: input.childId,
    action: input.action,
    eventId: input.eventId ?? null,
    expectedVersion: input.expectedVersion ?? null,
    atIso: input.atIso ?? null,
    localDate: input.localDate ?? null,
    instantKind: input.instantKind ?? null,
    eventDraft: input.eventDraft
      ? {
          id: input.eventDraft.id,
          kind: input.eventDraft.kind,
          startedAt: input.eventDraft.startedAt,
          endedAt: input.eventDraft.endedAt,
          pauses: input.eventDraft.pauses,
        }
      : null,
    importFingerprint: input.importFingerprint ?? null,
    importedCount: input.importedEvents?.length ?? null,
    ...(input.importedEvents ? { importedEvents: input.importedEvents.map((e) => ({
      id: e.id, childId: e.childId, kind: e.kind, startedAt: e.startedAt, endedAt: e.endedAt,
      importedPauseSec: e.importedPauseSec ?? 0, sourceKey: e.sourceKey ?? null,
    })) } : {}),
    childPatch: input.childPatch ?? null,
  });
}

export function buildSyncCommand(params: {
  commandId?: string;
  actorId: CaregiverId;
  childId: string;
  action: SyncCommandAction;
  createdAtIso?: string;
  eventId?: string;
  expectedVersion?: number;
  atIso?: string;
  localDate?: string;
  instantKind?: 'BED_TIME' | 'NIGHT_WAKING';
  eventDraft?: SleepEvent;
  importedEvents?: SleepEvent[];
  importFingerprint?: string;
  childPatch?: { alias: string; birthDate: string | null };
}): SyncCommand {
  const actor = CAREGIVERS[params.actorId];
  const commandId = params.commandId ?? createEventId('cmd');
  const createdAtIso = params.createdAtIso ?? INITIAL_NOW_ISO;
  const base = {
    commandId,
    actorId: params.actorId,
    actorName: actor.name,
    childId: params.childId,
    action: params.action,
    eventId: params.eventId,
    expectedVersion: params.expectedVersion,
    atIso: params.atIso,
    localDate: params.localDate,
    instantKind: params.instantKind,
    eventDraft: params.eventDraft,
    importedEvents: params.importedEvents,
    importFingerprint: params.importFingerprint,
    childPatch: params.childPatch,
  };
  return {
    ...base,
    createdAtIso,
    payloadHash: computeCommandPayloadHash(base),
  };
}

export type ApplyCommandStatus =
  | 'APPLIED'
  | 'DUPLICATE_IGNORED'
  | 'ALREADY_ACTIVE'
  | 'VERSION_CONFLICT'
  | 'INVALID_INTERVAL'
  | 'COMMAND_MISMATCH';

export interface ApplyCommandResult {
  status: ApplyCommandStatus;
  canonical: CanonicalHouseholdState;
  canonicalEvent?: SleepEvent;
  conflictOptions?: ConflictOption[];
  notice?: string;
  error?: string;
  importedCount?: number;
}

function findChild(state: CanonicalHouseholdState, childId: string): ChildProfile {
  return state.children.find((c) => c.id === childId) ?? state.children[0];
}

function recordApplied(
  state: CanonicalHouseholdState,
  key: string,
  record: AppliedCommandRecord
): Record<string, AppliedCommandRecord> {
  return {
    ...state.appliedCommands,
    [key]: record,
  };
}

export function applyCommandToCanonical(
  canonical: CanonicalHouseholdState,
  cmd: SyncCommand
): ApplyCommandResult {
  const cmdKey = `${cmd.actorId}:${cmd.commandId}`;
  const previous = canonical.appliedCommands[cmdKey];
  if (previous) {
    if (previous.payloadHash !== cmd.payloadHash) {
      return {
        status: 'COMMAND_MISMATCH',
        canonical,
        error: 'El identificador del comando ya se usó con datos distintos.',
      };
    }
    const existingEvents = canonical.eventsByChild[cmd.childId] ?? [];
    const matched = previous.canonicalEventId
      ? existingEvents.find((e) => e.id === previous.canonicalEventId)
      : undefined;
    return {
      status: 'DUPLICATE_IGNORED',
      canonical,
      canonicalEvent: matched,
    };
  }

  if (!canonical.children.some((c) => c.id === cmd.childId)) {
    return { status: 'INVALID_INTERVAL', canonical, error: 'El perfil no existe.' };
  }
  const child = findChild(canonical, cmd.childId);
  const currentEvents = canonical.eventsByChild[child.id] ?? [];
  const nextRev = (canonical.revisionByChild[child.id] ?? 0) + 1;

  const commit = (
    nextEvents: SleepEvent[],
    options?: {
      explicitForecast?: Forecast | null;
      nextChildren?: ChildProfile[];
      canonicalEvent?: SleepEvent;
      recordStatus?: 'APPLIED' | 'ALREADY_ACTIVE';
      nextSimulatedNowIso?: string;
    }
  ): CanonicalHouseholdState => {
    const sorted = sortEvents(nextEvents);
    const updatedChild =
      options?.nextChildren?.find((c) => c.id === child.id) ?? child;
    const simClock = options?.nextSimulatedNowIso ?? canonical.simulatedNowIso;
    const activeDate =
      isoWallDate(simClock) || formatLocalDate(simClock, updatedChild.timezone) || FICTIONAL_DATE;
    const forecast =
      options && 'explicitForecast' in options && options.explicitForecast !== undefined
        ? options.explicitForecast
        : computeDemoForecast(updatedChild, sorted, activeDate);

    return {
      ...canonical,
      simulatedNowIso: simClock,
      children: options?.nextChildren ?? canonical.children,
      eventsByChild: {
        ...canonical.eventsByChild,
        [child.id]: sorted,
      },
      forecastsByChild: {
        ...canonical.forecastsByChild,
        [child.id]: forecast,
      },
      revisionByChild: {
        ...canonical.revisionByChild,
        [child.id]: nextRev,
      },
      appliedCommands: recordApplied(canonical, cmdKey, {
        key: cmdKey,
        payloadHash: cmd.payloadHash,
        resultRevision: nextRev,
        status: options?.recordStatus ?? 'APPLIED',
        canonicalEventId: options?.canonicalEvent?.id,
      }),
      updatedAtMs: canonical.updatedAtMs + 1,
    };
  };

  if (cmd.action === 'update_child' && cmd.childPatch) {
    const alias = cmd.childPatch.alias.trim();
    if (!alias) {
      return {
        status: 'INVALID_INTERVAL',
        canonical,
        error: 'Escribe un nombre o apodo para el niño.',
      };
    }
    const nextChildren = canonical.children.map((c) =>
      c.id === child.id
        ? { ...c, alias, birthDate: cmd.childPatch!.birthDate }
        : c
    );
    return {
      status: 'APPLIED',
      canonical: commit(currentEvents, {
        nextChildren,
        explicitForecast: canonical.forecastsByChild[child.id] ?? null,
      }),
    };
  }

  if (cmd.action === 'record_wake') {
    const at = cmd.atIso ?? canonical.simulatedNowIso;
    const targetDay = cmd.localDate ?? (isoWallDate(at) || FICTIONAL_DATE);
    const dayEvents = filterEventsForLocalDate(currentEvents, targetDay);
    const check = validateEventInput({
      kind: 'WOKE_UP',
      startedAt: at,
      endedAt: at,
      existingEvents: dayEvents,
    });
    if (!check.valid) {
      return { status: 'INVALID_INTERVAL', canonical, error: check.errors[0] };
    }
    const wake: SleepEvent = {
      id: cmd.eventId ?? createEventId('wake'),
      childId: child.id,
      kind: 'WOKE_UP',
      startedAt: at,
      endedAt: at,
      localDate: targetDay,
      timezone: child.timezone,
      pauses: [],
      version: 1,
      createdBy: cmd.actorName,
      updatedBy: cmd.actorName,
    };
    return {
      status: 'APPLIED',
      canonical: commit([...currentEvents, wake], { canonicalEvent: wake }),
      canonicalEvent: wake,
    };
  }

  if (cmd.action === 'start_nap') {
    const existingOpen = getActiveNap(currentEvents);
    if (existingOpen) {
      const recorded: CanonicalHouseholdState = {
        ...canonical,
        appliedCommands: recordApplied(canonical, cmdKey, {
          key: cmdKey,
          payloadHash: cmd.payloadHash,
          resultRevision: canonical.revisionByChild[child.id] ?? 0,
          status: 'ALREADY_ACTIVE',
          canonicalEventId: existingOpen.id,
        }),
      };
      return {
        status: 'ALREADY_ACTIVE',
        canonical: recorded,
        canonicalEvent: existingOpen,
        notice: `Ya había una siesta activa iniciada por ${
          existingOpen.createdBy ?? 'otro cuidador'
        } (${formatLocalHHMM(
          existingOpen.startedAt,
          child.timezone
        )}). Continuando el mismo temporizador.`,
      };
    }

    const at = cmd.atIso ?? canonical.simulatedNowIso;
    const nap: SleepEvent = {
      id: cmd.eventId ?? createEventId('nap'),
      childId: child.id,
      kind: 'NAP',
      startedAt: at,
      endedAt: null,
      localDate: cmd.localDate ?? (isoWallDate(at) || FICTIONAL_DATE),
      timezone: child.timezone,
      pauses: [],
      version: 1,
      createdBy: cmd.actorName,
      updatedBy: cmd.actorName,
    };
    return {
      status: 'APPLIED',
      canonical: commit([...currentEvents, nap], {
        canonicalEvent: nap,
        explicitForecast: canonical.forecastsByChild[child.id] ?? null,
      }),
      canonicalEvent: nap,
    };
  }

  if (cmd.action === 'pause_nap') {
    const target =
      (cmd.eventId ? currentEvents.find((e) => e.id === cmd.eventId) : null) ??
      getActiveNap(currentEvents);
    if (!target || target.kind !== 'NAP' || target.endedAt !== null) {
      return {
        status: 'INVALID_INTERVAL',
        canonical,
        error: 'No hay ninguna siesta en curso para pausar.',
      };
    }
    if (target.pauses.some((p) => p.endedAt === null)) {
      return { status: 'APPLIED', canonical, canonicalEvent: target };
    }
    const at = cmd.atIso ?? canonical.simulatedNowIso;
    if (Date.parse(at) < Date.parse(target.startedAt)) {
      return {
        status: 'INVALID_INTERVAL',
        canonical,
        error: 'La pausa no puede empezar antes del inicio de la siesta.',
      };
    }
    const updated: SleepEvent = {
      ...target,
      pauses: [
        ...target.pauses,
        { id: createEventId('pause'), startedAt: at, endedAt: null },
      ],
      version: (target.version ?? 1) + 1,
      updatedBy: cmd.actorName,
    };
    return {
      status: 'APPLIED',
      canonical: commit(
        currentEvents.map((e) => (e.id === target.id ? updated : e)),
        {
          canonicalEvent: updated,
          explicitForecast: canonical.forecastsByChild[child.id] ?? null,
        }
      ),
      canonicalEvent: updated,
    };
  }

  if (cmd.action === 'resume_nap') {
    const target =
      (cmd.eventId ? currentEvents.find((e) => e.id === cmd.eventId) : null) ??
      getActiveNap(currentEvents);
    if (!target || target.kind !== 'NAP' || target.endedAt !== null) {
      return {
        status: 'INVALID_INTERVAL',
        canonical,
        error: 'No hay ninguna siesta en curso para reanudar.',
      };
    }
    const openPause = target.pauses.find((p) => p.endedAt === null);
    if (!openPause) {
      return { status: 'APPLIED', canonical, canonicalEvent: target };
    }
    const at = cmd.atIso ?? canonical.simulatedNowIso;
    if (Date.parse(at) <= Date.parse(openPause.startedAt)) {
      return {
        status: 'INVALID_INTERVAL',
        canonical,
        error: 'La reanudación debe ser posterior al inicio de la pausa.',
      };
    }
    const updated: SleepEvent = {
      ...target,
      pauses: target.pauses.map((p) =>
        p.id === openPause.id ? { ...p, endedAt: at } : p
      ),
      version: (target.version ?? 1) + 1,
      updatedBy: cmd.actorName,
    };
    return {
      status: 'APPLIED',
      canonical: commit(
        currentEvents.map((e) => (e.id === target.id ? updated : e)),
        {
          canonicalEvent: updated,
          explicitForecast: canonical.forecastsByChild[child.id] ?? null,
        }
      ),
      canonicalEvent: updated,
    };
  }

  if (cmd.action === 'finish_nap') {
    const at = cmd.atIso ?? canonical.simulatedNowIso;
    const target =
      (cmd.eventId ? currentEvents.find((e) => e.id === cmd.eventId) : null) ??
      getActiveNap(currentEvents);

    if (!target || target.kind !== 'NAP') {
      return {
        status: 'INVALID_INTERVAL',
        canonical,
        error: 'No se encontró la siesta que se intenta finalizar.',
      };
    }

    // Si otro cuidador ya cerró esta siesta a una hora distinta -> VERSION_CONFLICT (T07)
    if (target.endedAt !== null) {
      if (target.endedAt === at) {
        return { status: 'APPLIED', canonical, canonicalEvent: target };
      }
      const existingAuthor = target.updatedBy ?? target.createdBy ?? 'Otro cuidador';
      const existingHHMM = formatLocalHHMM(target.endedAt, child.timezone);
      const incomingHHMM = formatLocalHHMM(at, child.timezone);
      return {
        status: 'VERSION_CONFLICT',
        canonical,
        canonicalEvent: target,
        conflictOptions: [
          {
            id: `conf-canonical-${target.version ?? 1}`,
            label: `${existingHHMM} · ${existingAuthor}`,
            endedAt: target.endedAt,
            author: existingAuthor,
            eventId: target.id,
            expectedVersion: target.version ?? 1,
          },
          {
            id: `conf-incoming-${cmd.commandId}`,
            label: `${incomingHHMM} · ${cmd.actorName}`,
            endedAt: at,
            author: cmd.actorName,
            eventId: target.id,
            expectedVersion: target.version ?? 1,
          },
        ],
        error: 'Dos horas de fin distintas guardadas sin conexión.',
      };
    }

    const closedPauses = target.pauses.map((p) =>
      p.endedAt === null ? { ...p, endedAt: at } : p
    );
    const check = validateEventInput({
      id: target.id,
      kind: 'NAP',
      startedAt: target.startedAt,
      endedAt: at,
      pauses: closedPauses,
      existingEvents: currentEvents,
    });
    if (!check.valid) {
      return { status: 'INVALID_INTERVAL', canonical, error: check.errors[0] };
    }

    const finished: SleepEvent = {
      ...target,
      endedAt: at,
      pauses: closedPauses,
      version: (target.version ?? 1) + 1,
      updatedBy: cmd.actorName,
    };
    return {
      status: 'APPLIED',
      canonical: commit(
        currentEvents.map((e) => (e.id === target.id ? finished : e)),
        { canonicalEvent: finished }
      ),
      canonicalEvent: finished,
    };
  }

  if (cmd.action === 'resolve_conflict') {
    const at = cmd.atIso ?? canonical.simulatedNowIso;
    const target =
      (cmd.eventId ? currentEvents.find((e) => e.id === cmd.eventId) : null) ??
      [...currentEvents].reverse().find((e) => e.kind === 'NAP');

    if (!target || target.kind !== 'NAP') {
      return {
        status: 'INVALID_INTERVAL',
        canonical,
        error: 'No se encontró la siesta en conflicto.',
      };
    }
    const endMs = Date.parse(at);
    const clampedPauses = target.pauses
      .filter((p) => Date.parse(p.startedAt) < endMs)
      .map((p) => {
        if (!p.endedAt || Date.parse(p.endedAt) > endMs) {
          return { ...p, endedAt: at };
        }
        return p;
      });

    const check = validateEventInput({
      id: target.id,
      kind: 'NAP',
      startedAt: target.startedAt,
      endedAt: at,
      pauses: clampedPauses,
      existingEvents: currentEvents,
    });
    if (!check.valid) {
      return { status: 'INVALID_INTERVAL', canonical, error: check.errors[0] };
    }

    const resolved: SleepEvent = {
      ...target,
      endedAt: at,
      pauses: clampedPauses,
      version: (target.version ?? 1) + 1,
      updatedBy: cmd.actorName,
    };
    return {
      status: 'APPLIED',
      canonical: commit(
        currentEvents.map((e) => (e.id === target.id ? resolved : e)),
        { canonicalEvent: resolved }
      ),
      canonicalEvent: resolved,
    };
  }

  if (cmd.action === 'record_instant') {
    const at = cmd.atIso ?? canonical.simulatedNowIso;
    const kind = cmd.instantKind ?? 'BED_TIME';
    const evt: SleepEvent = {
      id: cmd.eventId ?? createEventId(kind === 'BED_TIME' ? 'bed' : 'nwake'),
      childId: child.id,
      kind,
      startedAt: at,
      endedAt: at,
      localDate: cmd.localDate ?? (isoWallDate(at) || FICTIONAL_DATE),
      timezone: child.timezone,
      pauses: [],
      version: 1,
      createdBy: cmd.actorName,
      updatedBy: cmd.actorName,
    };
    return {
      status: 'APPLIED',
      canonical: commit([...currentEvents, evt], {
        canonicalEvent: evt,
        explicitForecast:
          kind === 'BED_TIME'
            ? null
            : canonical.forecastsByChild[child.id] ?? null,
      }),
      canonicalEvent: evt,
    };
  }

  if (cmd.action === 'upsert_event' && cmd.eventDraft) {
    const draft = cmd.eventDraft;
    const existing = currentEvents.find((e) => e.id === draft.id);
    if (draft.childId !== child.id || (!existing && cmd.expectedVersion !== undefined)) {
      return { status: 'INVALID_INTERVAL', canonical, error: 'El registro ya no existe o pertenece a otro perfil.' };
    }
    // El conflicto de dos horas de fin conserva el flujo existente; otras ediciones obsoletas no se sobrescriben.
    if (existing && cmd.expectedVersion !== undefined && existing.version !== cmd.expectedVersion &&
        (draft.kind !== 'NAP' || existing.endedAt === draft.endedAt || existing.endedAt === null || draft.endedAt === null ||
         existing.startedAt !== draft.startedAt || JSON.stringify(existing.pauses) !== JSON.stringify(draft.pauses))) {
      return { status: 'INVALID_INTERVAL', canonical, error: 'El registro cambió. Vuelve a abrirlo antes de editar.' };
    }
    if (
      existing &&
      cmd.expectedVersion !== undefined &&
      existing.version !== undefined &&
      cmd.expectedVersion !== existing.version &&
      existing.endedAt !== draft.endedAt &&
      existing.endedAt !== null &&
      draft.endedAt !== null
    ) {
      const existingAuthor = existing.updatedBy ?? existing.createdBy ?? 'Otro cuidador';
      return {
        status: 'VERSION_CONFLICT',
        canonical,
        canonicalEvent: existing,
        conflictOptions: [
          {
            id: `conf-canonical-${existing.version}`,
            label: `${formatLocalHHMM(existing.endedAt, child.timezone)} · ${existingAuthor}`,
            endedAt: existing.endedAt,
            author: existingAuthor,
            eventId: existing.id,
            expectedVersion: existing.version,
          },
          {
            id: `conf-incoming-${cmd.commandId}`,
            label: `${formatLocalHHMM(draft.endedAt, child.timezone)} · ${cmd.actorName}`,
            endedAt: draft.endedAt,
            author: cmd.actorName,
            eventId: existing.id,
            expectedVersion: existing.version,
          },
        ],
      };
    }

    const check = validateEventInput({
      id: draft.id,
      kind: draft.kind,
      startedAt: draft.startedAt,
      endedAt: draft.endedAt,
      pauses: draft.pauses,
      existingEvents: currentEvents,
    });
    if (!check.valid) {
      return { status: 'INVALID_INTERVAL', canonical, error: check.errors[0] };
    }

    if (draft.kind === 'NAP' && draft.endedAt && draft.pauses.length === 0 &&
        (draft.importedPauseSec ?? 0) * 1000 >= Date.parse(draft.endedAt) - Date.parse(draft.startedAt)) {
      return { status: 'INVALID_INTERVAL', canonical, error: 'La pausa importada supera la duración de la siesta.' };
    }
    const saved: SleepEvent = {
      ...existing,
      ...draft,
      version: existing ? (existing.version ?? 1) + 1 : 1,
      createdBy: existing?.createdBy ?? cmd.actorName,
      updatedBy: cmd.actorName,
      pendingSync: false,
    };
    const nextList = existing
      ? currentEvents.map((e) => (e.id === saved.id ? saved : e))
      : [...currentEvents, saved];

    return {
      status: 'APPLIED',
      canonical: commit(nextList, { canonicalEvent: saved }),
      canonicalEvent: saved,
    };
  }

  if (cmd.action === 'delete_event' && cmd.eventId) {
    const existing = currentEvents.find((e) => e.id === cmd.eventId);
    if (existing && cmd.expectedVersion !== undefined && existing.version !== cmd.expectedVersion) {
      return { status: 'INVALID_INTERVAL', canonical, error: 'El registro cambió. Revísalo antes de eliminarlo.' };
    }
    const nextList = deleteEventById(currentEvents, cmd.eventId);
    return {
      status: 'APPLIED',
      canonical: commit(nextList),
    };
  }

  if (cmd.action === 'commit_import' && cmd.importedEvents) {
    const freshImports: SleepEvent[] = [];
    for (const imp of cmd.importedEvents) {
      if (imp.childId !== child.id) {
        return { status: 'INVALID_INTERVAL', canonical, error: 'El registro pertenece a otro perfil.' };
      }
      const classification = classifyImportEvent(imp, [...currentEvents, ...freshImports]);
      if (classification === 'duplicate') continue;
      if (classification !== 'new') {
        return { status: 'INVALID_INTERVAL', canonical, error: 'El historial cambió o el lote contiene un intervalo incompatible. Revisa la vista previa.' };
      }
      freshImports.push({ ...imp, createdBy: cmd.actorName, updatedBy: cmd.actorName, pendingSync: false });
    }

    const merged = [...currentEvents, ...freshImports];
    const { completeDaysCount } = buildSamplesFromEvents(merged);
    const nextChildren = canonical.children.map((c) =>
      c.id === child.id
        ? { ...c, hasEnoughHistory: c.hasEnoughHistory || completeDaysCount > 0 }
        : c
    );

    return {
      status: 'APPLIED',
      canonical: commit(merged, { nextChildren }),
      importedCount: freshImports.length,
    };
  }

  return { status: 'APPLIED', canonical };
}

export interface FlushOutboxResult {
  canonical: CanonicalHouseholdState;
  remainingOutbox: SyncCommand[];
  issues: OutboxIssue[];
  conflictsByChild: Record<string, ConflictOption[] | null>;
  notices: string[];
  errors: string[];
}

export function outboxIssuesById(issues: OutboxIssue[]): Record<string, OutboxIssue> {
  return Object.fromEntries(issues.map((issue) => [issue.commandId, issue]));
}

/** Conserva solo los avisos de comandos que siguen en la cola durable. */
export function pruneOutboxIssues(
  issues: Record<string, OutboxIssue>,
  outbox: SyncCommand[]
): Record<string, OutboxIssue> {
  const ids = new Set(outbox.map((cmd) => cmd.commandId));
  return Object.fromEntries(
    Object.entries(issues).filter(([commandId]) => ids.has(commandId))
  );
}

/** Descarte explícito: solo se permite sobre un comando marcado como no aplicable. */
export function discardInvalidOutboxCommand(
  outbox: SyncCommand[],
  issues: Record<string, OutboxIssue>,
  commandId: string
): { outbox: SyncCommand[]; issues: Record<string, OutboxIssue> } | null {
  if (!issues[commandId]) return null;
  const nextOutbox = outbox.filter((cmd) => cmd.commandId !== commandId);
  if (nextOutbox.length === outbox.length) return null;
  const nextIssues = { ...issues };
  delete nextIssues[commandId];
  return { outbox: nextOutbox, issues: nextIssues };
}

export function flushOutboxAgainstCanonical(
  initialCanonical: CanonicalHouseholdState,
  outbox: SyncCommand[]
): FlushOutboxResult {
  let canonical = initialCanonical;
  const remainingOutbox: SyncCommand[] = [];
  const issues: OutboxIssue[] = [];
  const conflictsByChild: Record<string, ConflictOption[] | null> = {};
  const notices: string[] = [];
  const errors: string[] = [];
  const remappedEventIds = new Map<string, string>();

  for (const rawCmd of outbox) {
    const mappedEventId =
      rawCmd.eventId && remappedEventIds.has(rawCmd.eventId)
        ? remappedEventIds.get(rawCmd.eventId)
        : rawCmd.eventId;

    const cmd: SyncCommand =
      mappedEventId !== rawCmd.eventId
        ? buildSyncCommand({
            ...rawCmd,
            eventId: mappedEventId,
          })
        : rawCmd;

    const res = applyCommandToCanonical(canonical, cmd);
    canonical = res.canonical;

    if (res.status === 'ALREADY_ACTIVE') {
      if (rawCmd.eventId && res.canonicalEvent && rawCmd.eventId !== res.canonicalEvent.id) {
        remappedEventIds.set(rawCmd.eventId, res.canonicalEvent.id);
      }
      if (res.notice) notices.push(res.notice);
    } else if (res.status === 'VERSION_CONFLICT' && res.conflictOptions) {
      conflictsByChild[cmd.childId] = res.conflictOptions;
      if (res.error) notices.push(res.error);
    } else if (res.status === 'INVALID_INTERVAL' || res.status === 'COMMAND_MISMATCH') {
      const error = res.error ?? 'El comando no es válido.';
      errors.push(error);
      // Mantener los comandos no aplicados para revisión explícita; no declarar sincronizado.
      remainingOutbox.push(cmd);
      issues.push({ commandId: cmd.commandId, status: res.status, error });
    }
  }

  return {
    canonical,
    remainingOutbox,
    issues,
    conflictsByChild,
    notices,
    errors,
  };
}

function describeCommandTime(iso: string | undefined, timezone: string): string {
  if (!iso || !Number.isFinite(Date.parse(iso))) return 'hora sin indicar';
  const day = formatLocalDate(iso, timezone);
  const time = formatLocalHHMM(iso, timezone);
  return day ? `${day} ${time}` : time;
}

/** Texto legible para revisar una operación de la cola local antes de descartarla. */
export function describeSyncCommand(cmd: SyncCommand, timezone: string): string {
  const draft = cmd.eventDraft;
  let label: string;
  switch (cmd.action) {
    case 'record_wake':
      label = 'Despertar de mañana';
      break;
    case 'start_nap':
      label = 'Inicio de siesta';
      break;
    case 'pause_nap':
      label = 'Pausa de siesta';
      break;
    case 'resume_nap':
      label = 'Reanudación de siesta';
      break;
    case 'finish_nap':
      label = 'Fin de siesta';
      break;
    case 'record_instant':
      label = cmd.instantKind === 'BED_TIME' ? 'Inicio nocturno' : 'Despertar nocturno';
      break;
    case 'upsert_event':
      label = `Edición de ${eventKindLabel(draft?.kind ?? 'NAP').toLowerCase()}`;
      break;
    case 'delete_event':
      label = 'Eliminación de registro';
      break;
    case 'update_child':
      label = `Cambio de perfil${cmd.childPatch?.alias ? ` (${cmd.childPatch.alias})` : ''}`;
      break;
    case 'resolve_conflict':
      label = 'Resolución de conflicto';
      break;
    case 'commit_import':
      label = `Importación CSV (${cmd.importedEvents?.length ?? 0} registros)`;
      break;
    default:
      label = 'Operación pendiente';
  }
  const timeIso = cmd.atIso ?? draft?.startedAt;
  const time = timeIso ? describeCommandTime(timeIso, timezone) : `registrada ${describeCommandTime(cmd.createdAtIso, timezone)}`;
  return `${label} · ${time} · ${cmd.actorName}`;
}

/**
 * Proyección optimista en el dispositivo: base confirmada + cola local pendiente.
 */
export function projectDeviceView(
  baseCanonical: CanonicalHouseholdState,
  outbox: SyncCommand[]
): Pick<CanonicalHouseholdState, 'children' | 'eventsByChild' | 'forecastsByChild'> {
  if (outbox.length === 0) {
    return {
      children: baseCanonical.children,
      eventsByChild: baseCanonical.eventsByChild,
      forecastsByChild: baseCanonical.forecastsByChild,
    };
  }

  let temp: CanonicalHouseholdState = {
    ...baseCanonical,
    appliedCommands: { ...baseCanonical.appliedCommands },
  };
  const pendingIds = new Set<string>();

  for (const cmd of outbox) {
    const res = applyCommandToCanonical(temp, cmd);
    temp = res.canonical;
    if (res.canonicalEvent && res.status === 'APPLIED') {
      pendingIds.add(res.canonicalEvent.id);
    }
  }

  const markedEvents: Record<string, SleepEvent[]> = {};
  for (const [childId, list] of Object.entries(temp.eventsByChild)) {
    markedEvents[childId] = list.map((e) =>
      pendingIds.has(e.id) ? { ...e, pendingSync: true } : e
    );
  }

  return {
    children: temp.children,
    eventsByChild: markedEvents,
    forecastsByChild: temp.forecastsByChild,
  };
}
