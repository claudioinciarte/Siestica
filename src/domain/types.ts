export type SleepEventKind = 'WOKE_UP' | 'NAP' | 'BED_TIME' | 'NIGHT_WAKING';

export type CaregiverId = 'caregiver-a' | 'caregiver-b';

export interface CaregiverProfile {
  id: CaregiverId;
  name: string;
  shortLabel: string;
}

export interface NapPause {
  id: string;
  startedAt: string;
  endedAt: string | null;
}

export interface SleepEvent {
  id: string;
  childId: string;
  kind: SleepEventKind;
  startedAt: string;
  endedAt: string | null;
  localDate: string;
  timezone: string;
  pauses: NapPause[];
  importedPauseSec?: number;
  source?: 'manual' | 'csv';
  sourceKey?: string;
  note?: string;
  version?: number;
  createdBy?: string;
  updatedBy?: string;
  pendingSync?: boolean;
}

export interface Forecast {
  id: string;
  childId: string;
  anchorEventId: string | null;
  predictedKind: 'NAP' | 'BED_TIME';
  targetAt: string;
  gapMinutes?: number;
  neighborCount?: number;
  modelVersion?: string;
  reason: string;
  /** Reference range for an initial, non-personalised estimate. */
  initialWindow?: { startAt: string; endAt: string; observations: number };
  /** Separate, uncalibrated evening plan; not a v0.2 prediction. */
  eveningPlan?: { bedtimeAt: string; habitualBedtimeAt: string; napDurationMinutes: number | null; nights: number };
  /** v0.2-fase5: probabilidad estimada de inicio nocturno tras la 2.ª siesta. */
  probabilityBedtime?: number;
  /** v0.2-fase5: segunda franja cuando hay duda entre siesta adicional y noche. */
  alternativeKind?: 'NAP' | 'BED_TIME';
  alternativeTargetAt?: string;
  alternativeGapMinutes?: number;
}

export interface ChildProfile {
  id: string;
  alias: string;
  birthDate: string | null;
  timezone: string;
  hasEnoughHistory: boolean;
}

export type SyncStatus = 'synced' | 'pending' | 'review';
export type ThemePreference = 'system' | 'light' | 'dark';

export type HoyStateKind =
  | 'no_morning_wake'
  | 'learning'
  | 'awake'
  | 'overdue'
  | 'sleeping'
  | 'paused'
  | 'night'
  | 'conflict';

export interface ConflictOption {
  id: string;
  label: string;
  endedAt: string;
  author: string;
  eventId?: string;
  expectedVersion?: number;
}

export type SyncCommandAction =
  | 'record_wake'
  | 'start_nap'
  | 'pause_nap'
  | 'resume_nap'
  | 'finish_nap'
  | 'record_instant'
  | 'upsert_event'
  | 'delete_event'
  | 'update_child'
  | 'resolve_conflict'
  | 'commit_import';

export interface SyncCommand {
  commandId: string;
  actorId: CaregiverId;
  actorName: string;
  childId: string;
  action: SyncCommandAction;
  createdAtIso: string;
  payloadHash: string;
  eventId?: string;
  expectedVersion?: number;
  atIso?: string;
  localDate?: string;
  instantKind?: 'BED_TIME' | 'NIGHT_WAKING';
  eventDraft?: SleepEvent;
  importedEvents?: SleepEvent[];
  importFingerprint?: string;
  childPatch?: { alias: string; birthDate: string | null };
}

export interface AppliedCommandRecord {
  key: string;
  payloadHash: string;
  resultRevision: number;
  status: 'APPLIED' | 'ALREADY_ACTIVE';
  canonicalEventId?: string;
}

/** Comando que la cola durable conserva porque el historial ya no admite aplicarlo. */
export interface OutboxIssue {
  commandId: string;
  status: 'INVALID_INTERVAL' | 'COMMAND_MISMATCH';
  error: string;
}

export interface CanonicalHouseholdState {
  children: ChildProfile[];
  eventsByChild: Record<string, SleepEvent[]>;
  forecastsByChild: Record<string, Forecast | null>;
  revisionByChild: Record<string, number>;
  appliedCommands: Record<string, AppliedCommandRecord>;
  clockMode: 'simulated' | 'live';
  simulatedNowIso: string;
  updatedAtMs: number;
}

export interface ScheduledNapSlot {
  id: string;
  index: number;
  label: string;
  startIso: string;
  endIso: string;
  status: 'completed' | 'active' | 'paused' | 'predicted';
  event?: SleepEvent;
}

export interface DaySchedulePlan {
  wakeIso: string | null;
  wakeEvent: SleepEvent | null;
  bedtimeIso: string | null;
  bedtimeEvent: SleepEvent | null;
  bedtimeIsPredicted: boolean;
  naps: ScheduledNapSlot[];
}

export interface AppState {
  children: ChildProfile[];
  activeChildId: string;
  eventsByChild: Record<string, SleepEvent[]>;
  forecastsByChild: Record<string, Forecast | null>;
  conflictByChild: Record<string, ConflictOption[] | null>;
  clockMode: 'simulated' | 'live';
  simulatedNowIso: string;
  syncStatus: SyncStatus;
  theme: ThemePreference;
}

export interface HoyProjection {
  state: HoyStateKind;
  title: string;
  subtitle: string;
  headline: string;
  nextSleepLabel: string;
  centerSubtext: string;
  primaryAction:
    | 'register_wake'
    | 'start_nap'
    | 'register_nap'
    | 'finish_nap'
    | 'resume_nap'
    | 'register_night_waking'
    | 'resolve_conflict';
  lastWakeIso: string | null;
  awakeMinutes: number | null;
  activeNap: SleepEvent | null;
  activePause: NapPause | null;
  netSeconds: number;
  pauseSeconds: number;
  forecast: Forecast | null;
  deltaMinutes: number | null;
  todayEvents: SleepEvent[];
  conflictOptions: ConflictOption[] | null;
  completedNapsCount: number;
  dayPlan: DaySchedulePlan;
}
