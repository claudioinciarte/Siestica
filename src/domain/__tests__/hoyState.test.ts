import { describe, expect, it } from 'vitest';
import {
  DEMO_CONFLICT_OPTIONS,
  INITIAL_CHILDREN,
  INITIAL_LUNA_FORECAST,
  INITIAL_LUNA_WAKE,
} from '../fixtures';
import {
  FICTIONAL_DATE,
  computeDemoForecast,
  deriveHoyProjection,
  finishNap,
  pauseNap,
  recordInstantEvent,
  recordWakeUp,
  resumeNap,
  startNap,
} from '../hoyState';

const luna = INITIAL_CHILDREN[0];
const mateo = INITIAL_CHILDREN[1];

describe('domain/hoyState', () => {
  it('cubre los 8 estados de la pantalla Hoy', () => {
    // 1. no_morning_wake
    expect(
      deriveHoyProjection({
        child: luna,
        events: [],
        forecast: null,
        nowMs: Date.parse(`${FICTIONAL_DATE}T07:45:00+01:00`),
      }).state
    ).toBe('no_morning_wake');

    // 2. learning (perfil sin historial T16)
    const mateoWake = recordWakeUp([], mateo, `${FICTIONAL_DATE}T07:30:00+01:00`, FICTIONAL_DATE).events;
    const mateoProj = deriveHoyProjection({
      child: mateo,
      events: mateoWake,
      forecast: computeDemoForecast(mateo, mateoWake),
      nowMs: Date.parse(`${FICTIONAL_DATE}T09:30:00+01:00`),
    });
    expect(mateoProj.state).toBe('learning');
    expect(mateoProj.forecast).toBeNull();

    // 3. awake
    const awakeProj = deriveHoyProjection({
      child: luna,
      events: [INITIAL_LUNA_WAKE],
      forecast: INITIAL_LUNA_FORECAST,
      nowMs: Date.parse(`${FICTIONAL_DATE}T09:30:00+01:00`),
    });
    expect(awakeProj.state).toBe('awake');
    expect(awakeProj.nextSleepLabel).toBe('Primera siesta');
    expect(awakeProj.headline).toBe('10:00');
    expect(awakeProj.centerSubtext).toBe('Faltan 30 min');
    expect(awakeProj.deltaMinutes).toBe(30);
    expect(awakeProj.dayPlan.naps).toHaveLength(3);
    expect(awakeProj.dayPlan.bedtimeIsPredicted).toBe(true);
    expect(awakeProj.dayPlan.bedtimeIso).not.toBeNull();

    // 4. overdue
    expect(
      deriveHoyProjection({
        child: luna,
        events: [INITIAL_LUNA_WAKE],
        forecast: INITIAL_LUNA_FORECAST,
        nowMs: Date.parse(`${FICTIONAL_DATE}T10:12:00+01:00`),
      }).state
    ).toBe('overdue');

    // 5. sleeping (solo HH:MM, sin segundos/milisegundos)
    const started = startNap([INITIAL_LUNA_WAKE], luna, `${FICTIONAL_DATE}T10:02:00+01:00`, FICTIONAL_DATE).events;
    const sleepingProj = deriveHoyProjection({
      child: luna,
      events: started,
      forecast: INITIAL_LUNA_FORECAST,
      nowMs: Date.parse(`${FICTIONAL_DATE}T10:15:42+01:00`),
    });
    expect(sleepingProj.state).toBe('sleeping');
    expect(sleepingProj.headline).toBe('00:13');
    expect(sleepingProj.nextSleepLabel).toBe('Primera siesta');

    // 6. paused
    const paused = pauseNap(started, `${FICTIONAL_DATE}T10:15:00+01:00`).events;
    expect(
      deriveHoyProjection({
        child: luna,
        events: paused,
        forecast: INITIAL_LUNA_FORECAST,
        nowMs: Date.parse(`${FICTIONAL_DATE}T10:18:00+01:00`),
      }).state
    ).toBe('paused');

    // 7. night
    const nightEvents = recordInstantEvent(
      [INITIAL_LUNA_WAKE],
      luna,
      'BED_TIME',
      `${FICTIONAL_DATE}T20:15:00+01:00`,
      FICTIONAL_DATE
    );
    expect(
      deriveHoyProjection({
        child: luna,
        events: nightEvents,
        forecast: null,
        nowMs: Date.parse(`${FICTIONAL_DATE}T21:00:00+01:00`),
      }).state
    ).toBe('night');

    // 8. conflict
    expect(
      deriveHoyProjection({
        child: luna,
        events: started,
        forecast: null,
        nowMs: Date.parse(`${FICTIONAL_DATE}T10:50:00+01:00`),
        conflict: DEMO_CONFLICT_OPTIONS,
      }).state
    ).toBe('conflict');
  });

  it('ejecuta el recorrido completo 07:30 → 10:02 → pausa 10:15–10:20 → fin 10:47', () => {
    let events = recordWakeUp([], luna, `${FICTIONAL_DATE}T07:30:00+01:00`, FICTIONAL_DATE).events;
    events = startNap(events, luna, `${FICTIONAL_DATE}T10:02:00+01:00`, FICTIONAL_DATE).events;
    events = pauseNap(events, `${FICTIONAL_DATE}T10:15:00+01:00`).events;
    events = resumeNap(events, `${FICTIONAL_DATE}T10:20:00+01:00`).events;
    const fin = finishNap(events, `${FICTIONAL_DATE}T10:47:00+01:00`);

    expect(fin.error).toBeUndefined();
    expect(fin.netSeconds).toBe(2400);

    const nextForecast = computeDemoForecast(luna, fin.events);
    expect(nextForecast).not.toBeNull();
    expect(nextForecast?.probabilityBedtime).toBeUndefined();
    const after = deriveHoyProjection({
      child: luna,
      events: fin.events,
      forecast: nextForecast,
      nowMs: Date.parse(`${FICTIONAL_DATE}T10:57:00+01:00`),
    });
    expect(after.state).toBe('awake');
    expect(after.nextSleepLabel).toBe('Segunda siesta');
    expect(after.headline).toBe('13:27');
    expect(after.lastWakeIso).toBe(`${FICTIONAL_DATE}T10:47:00+01:00`);
    expect(after.awakeMinutes).toBe(10);
    expect(after.dayPlan.naps[0].status).toBe('completed');
    expect(after.dayPlan.naps[1].status).toBe('predicted');
    expect(after.dayPlan.naps[1].startIso).toBe(`${FICTIONAL_DATE}T13:27:00+01:00`);
  });

  it('muestra ambas franjas cuando la previsión es dudosa tras la segunda siesta', () => {
    const ambiguousForecast = {
      ...INITIAL_LUNA_FORECAST,
      predictedKind: 'NAP' as const,
      modelVersion: 'v0.2-fase5',
      probabilityBedtime: 0.4,
      alternativeKind: 'BED_TIME' as const,
      alternativeTargetAt: `${FICTIONAL_DATE}T18:20:00+01:00`,
      alternativeGapMinutes: 300,
      reason: 'Motor v0.2 · Duda entre siesta y noche: se muestran ambas franjas.',
    };
    const proj = deriveHoyProjection({
      child: luna,
      events: [INITIAL_LUNA_WAKE],
      forecast: ambiguousForecast,
      nowMs: Date.parse(`${FICTIONAL_DATE}T09:30:00+01:00`),
    });
    expect(proj.state).toBe('awake');
    expect(proj.nextSleepLabel).toBe('Siesta o noche');
    expect(proj.forecast?.alternativeKind).toBe('BED_TIME');
    expect(proj.forecast?.alternativeTargetAt).toBe(`${FICTIONAL_DATE}T18:20:00+01:00`);
  });

  it('cierra automáticamente una pausa abierta al finalizar la siesta', () => {
    let events = startNap([INITIAL_LUNA_WAKE], luna, `${FICTIONAL_DATE}T10:00:00+01:00`, FICTIONAL_DATE).events;
    events = pauseNap(events, `${FICTIONAL_DATE}T10:20:00+01:00`).events;
    const fin = finishNap(events, `${FICTIONAL_DATE}T10:30:00+01:00`);

    expect(fin.error).toBeUndefined();
    expect(fin.finished?.pauses[0].endedAt).toBe(`${FICTIONAL_DATE}T10:30:00+01:00`);
    expect(fin.netSeconds).toBe(20 * 60);
  });
});
