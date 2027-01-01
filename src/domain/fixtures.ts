import { AppState, ChildProfile, ConflictOption, Forecast, SleepEvent } from './types';
import { FICTIONAL_DATE } from './hoyState';

export const INITIAL_NOW_ISO = '2027-01-15T09:30:00+01:00';

export const INITIAL_CHILDREN: ChildProfile[] = [
  {
    id: 'child-luna',
    alias: 'Luna',
    birthDate: '2026-05-15',
    timezone: 'Europe/Madrid',
    hasEnoughHistory: true,
  },
  {
    id: 'child-mateo',
    alias: 'Mateo',
    birthDate: null,
    timezone: 'Europe/Madrid',
    hasEnoughHistory: false,
  },
];

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function minToHHMM(totalMin: number): string {
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return `${pad2(h)}:${pad2(m)}`;
}

/**
 * Genera 14 jornadas completas ficticias (2027-01-01 a 2027-01-14) para Luna,
 * sin ningún dato real, para que el predictor `similares` opere con 56 muestras reales.
 */
export function createLunaHistoricalEvents(): SleepEvent[] {
  const events: SleepEvent[] = [];
  const offsets = [-4, 2, -2, 4, 0, -3, 3, -1, 1, 0, -2, 2, -1, 1];

  for (let d = 1; d <= 14; d += 1) {
    const dateStr = `2027-01-${pad2(d)}`;
    const shift = offsets[d - 1];

    const wakeMin = 450 + shift; // ~07:30
    const nap1Start = wakeMin + 150; // vigilia 1 = 150 min
    const nap1End = nap1Start + 55; // duración 1 = 55 min
    const nap2Start = nap1End + 160; // vigilia 2 = 160 min
    const nap2End = nap2Start + 55; // duración 2 = 55 min
    const nap3Start = nap2End + 165; // vigilia 3 = 165 min
    const nap3End = nap3Start + 40; // duración 3 = 40 min
    const bedMin = nap3End + 175; // vigilia noche = 175 min (~20:50)

    const mkIso = (m: number) => `${dateStr}T${minToHHMM(m)}:00+01:00`;

    events.push(
      {
        id: `hist-luna-${dateStr}-wake`,
        childId: 'child-luna',
        kind: 'WOKE_UP',
        startedAt: mkIso(wakeMin),
        endedAt: mkIso(wakeMin),
        localDate: dateStr,
        timezone: 'Europe/Madrid',
        pauses: [],
        source: 'manual',
        version: 1,
        createdBy: 'Historial ficticio',
        updatedBy: 'Historial ficticio',
      },
      {
        id: `hist-luna-${dateStr}-nap1`,
        childId: 'child-luna',
        kind: 'NAP',
        startedAt: mkIso(nap1Start),
        endedAt: mkIso(nap1End),
        localDate: dateStr,
        timezone: 'Europe/Madrid',
        pauses: [],
        source: 'manual',
        version: 1,
        createdBy: 'Historial ficticio',
        updatedBy: 'Historial ficticio',
      },
      {
        id: `hist-luna-${dateStr}-nap2`,
        childId: 'child-luna',
        kind: 'NAP',
        startedAt: mkIso(nap2Start),
        endedAt: mkIso(nap2End),
        localDate: dateStr,
        timezone: 'Europe/Madrid',
        pauses: [],
        source: 'manual',
        version: 1,
        createdBy: 'Historial ficticio',
        updatedBy: 'Historial ficticio',
      },
      {
        id: `hist-luna-${dateStr}-nap3`,
        childId: 'child-luna',
        kind: 'NAP',
        startedAt: mkIso(nap3Start),
        endedAt: mkIso(nap3End),
        localDate: dateStr,
        timezone: 'Europe/Madrid',
        pauses: [],
        source: 'manual',
        version: 1,
        createdBy: 'Historial ficticio',
        updatedBy: 'Historial ficticio',
      },
      {
        id: `hist-luna-${dateStr}-bed`,
        childId: 'child-luna',
        kind: 'BED_TIME',
        startedAt: mkIso(bedMin),
        endedAt: mkIso(bedMin),
        localDate: dateStr,
        timezone: 'Europe/Madrid',
        pauses: [],
        source: 'manual',
        version: 1,
        createdBy: 'Historial ficticio',
        updatedBy: 'Historial ficticio',
      }
    );
  }
  return events;
}

export const INITIAL_LUNA_WAKE: SleepEvent = {
  id: 'evt-luna-wake-1',
  childId: 'child-luna',
  kind: 'WOKE_UP',
  startedAt: `${FICTIONAL_DATE}T07:30:00+01:00`,
  endedAt: `${FICTIONAL_DATE}T07:30:00+01:00`,
  localDate: FICTIONAL_DATE,
  timezone: 'Europe/Madrid',
  pauses: [],
};

export const INITIAL_LUNA_FORECAST: Forecast = {
  id: 'fc-luna-base-1000',
  childId: 'child-luna',
  anchorEventId: INITIAL_LUNA_WAKE.id,
  predictedKind: 'NAP',
  targetAt: `${FICTIONAL_DATE}T10:00:00+01:00`,
  gapMinutes: 150,
  neighborCount: 9,
  modelVersion: 'v0.2-fase5',
  reason: 'Motor v0.2 · 9 situaciones similares en los últimos 42 días (datos ficticios).',
};

export function createInitialAppState(): AppState {
  return {
    children: INITIAL_CHILDREN.map((c) => ({ ...c })),
    activeChildId: 'child-luna',
    eventsByChild: {
      'child-luna': [
        ...createLunaHistoricalEvents(),
        { ...INITIAL_LUNA_WAKE, pauses: [] },
      ],
      'child-mateo': [],
    },
    forecastsByChild: {
      'child-luna': { ...INITIAL_LUNA_FORECAST },
      'child-mateo': null,
    },
    conflictByChild: {
      'child-luna': null,
      'child-mateo': null,
    },
    clockMode: 'simulated',
    simulatedNowIso: INITIAL_NOW_ISO,
    syncStatus: 'synced',
    theme: 'system',
  };
}

export const DEMO_CONFLICT_OPTIONS: ConflictOption[] = [
  {
    id: 'opt-a',
    label: '10:42 · Cuidador A',
    endedAt: `${FICTIONAL_DATE}T10:42:00+01:00`,
    author: 'Cuidador A',
  },
  {
    id: 'opt-b',
    label: '10:47 · Cuidador B',
    endedAt: `${FICTIONAL_DATE}T10:47:00+01:00`,
    author: 'Cuidador B',
  },
];

export type DemoPresetId =
  | 'base'
  | 'no_wake'
  | 'rehearsal_finished'
  | 'overdue'
  | 'night'
  | 'conflict';
