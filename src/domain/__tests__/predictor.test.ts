import { describe, expect, it } from 'vitest';
import { analyzeCsvImport, buildSyntheticDemoCsv } from '../csvImporter';
import {
  BEDTIME_THRESHOLD,
  PredictorSample,
  UNCERTAIN_HIGH,
  UNCERTAIN_LOW,
  buildSamplesFromEvents,
  elapsedMinutesExact,
  isoWallMinutes,
  predictFromSamples,
} from '../predictor';

function buildHistory(day: string, i2Kind: 'NAP' | 'BED_TIME'): PredictorSample[] {
  const [y, m, d] = day.split('-').map(Number);
  const history: PredictorSample[] = [];
  for (let k = 12; k >= 1; k -= 1) {
    const dt = new Date(Date.UTC(y, m - 1, d - k));
    const dd = `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
    history.push({
      day: dd, i: 0, clock: 6 * 60 + 30, previous: 0, total: 0, gap: 140, kind: 'NAP', nextNetDurationMin: 50,
    });
    history.push({
      day: dd, i: 1, clock: 9 * 60 + 20, previous: 50, total: 50, gap: 150, kind: 'NAP', nextNetDurationMin: 50,
    });
    history.push(
      i2Kind === 'BED_TIME'
        ? { day: dd, i: 2, clock: 17 * 60, previous: 40, total: 170, gap: 120, kind: 'BED_TIME', nextNetDurationMin: 0 }
        : { day: dd, i: 2, clock: 13 * 60, previous: 50, total: 110, gap: 150, kind: 'NAP', nextNetDurationMin: 50 }
    );
  }
  return history;
}

describe('T09 equivalencia y ausencia de fuga temporal', () => {
  it('usa segundos enteros en reloj y mantiene precisión del intervalo', () => {
    expect(isoWallMinutes('2027-01-01T10:00:30.999+01:00')).toBe(600.5);
    expect(elapsedMinutesExact('2027-01-01T10:00:30.100+01:00','2027-01-01T10:01:30.900+01:00')).toBeCloseTo(60.8/60, 9);
  });
  it('maneja cambios de offset estacional en tiempo transcurrido', () => {
    expect(elapsedMinutesExact('2026-10-25T02:30:00+02:00','2026-10-25T02:30:00+01:00')).toBe(60);
    expect(elapsedMinutesExact('2027-03-28T01:30:00+01:00','2027-03-28T03:30:00+02:00')).toBe(60);
  });
  it('excluye muestras de hoy, del futuro y anteriores a 42 días', () => {
    const preview = analyzeCsvImport({ csvText: buildSyntheticDemoCsv(), childId: 'test',
      timezone: 'Europe/Madrid', existingEvents: [] });
    const {samples} = buildSamplesFromEvents(preview.acceptedEvents);
    const result = predictFromSamples(samples, '2027-01-12', 0, 7*60+28, 0, 0);
    expect(result).toEqual(predictFromSamples([
      ...samples, { ...samples[0], day: '2027-01-12', gap: 9999 },
      { ...samples[0], day: '2027-01-13', gap: 9999 },
      { ...samples[0], day: '2026-11-01', gap: 9999 },
    ], '2027-01-12', 0, 7*60+28, 0, 0));
    expect(result.kind).toBe('NAP');
    expect(result.estimates.similares).toBeGreaterThan(0);
  });
});

describe('H028 v0.2-fase5: decisión siesta/noche tras la segunda siesta', () => {
  it('sin fuga temporal: futuro y muestras fuera de 42 días no alteran probabilidad ni esperas', () => {
    const day = '2026-12-10';
    const mixed = [...buildHistory(day, 'NAP'), ...buildHistory(day, 'BED_TIME')];
    const args: [string, number, number, number, number] = [day, 2, 14 * 60, 60, 130];
    const expected = predictFromSamples(mixed, ...args);
    const future = Array.from({ length: 10 }, () => ({
      day: '2026-12-11', i: 2, clock: 17 * 60, previous: 40, total: 170, gap: 60, kind: 'BED_TIME' as const, nextNetDurationMin: 0,
    }));
    const old = Array.from({ length: 10 }, () => ({
      day: '2026-10-11', i: 2, clock: 17 * 60, previous: 40, total: 170, gap: 60, kind: 'BED_TIME' as const, nextNetDurationMin: 0,
    }));
    expect(predictFromSamples([...mixed, ...future, ...old], ...args)).toEqual(expected);
  });

  it('mantiene sin cambios las dos primeras siestas y usa probabilidad 0 sin duda', () => {
    const day = '2026-12-10';
    const mixed = [...buildHistory(day, 'NAP'), ...buildHistory(day, 'BED_TIME')];
    for (const res of [
      predictFromSamples(mixed, day, 0, 390, 0, 0),
      predictFromSamples(mixed, day, 1, 570, 50, 50),
    ]) {
      expect(res.kind).toBe('NAP');
      expect(res.probabilityBedtime).toBe(0);
      expect(res.uncertain).toBe(false);
      expect(res.napWaitMinutes).toBe(res.estimates.similares);
      expect(res.bedWaitMinutes).toBe(res.estimates.similares);
    }
  });

  it('separa decisión y espera condicional, y marca la franja de duda', () => {
    const day = '2026-12-10';
    const bed = predictFromSamples(buildHistory(day, 'BED_TIME'), day, 2, 17 * 60, 40, 170);
    expect(bed.kind).toBe('BED_TIME');
    expect(bed.probabilityBedtime).toBeGreaterThanOrEqual(BEDTIME_THRESHOLD);
    expect(bed.estimates.similares).toBe(bed.bedWaitMinutes);
    expect(bed.uncertain).toBe(
      bed.probabilityBedtime >= UNCERTAIN_LOW && bed.probabilityBedtime < UNCERTAIN_HIGH
    );
    const nap = predictFromSamples(buildHistory(day, 'NAP'), day, 2, 13 * 60, 50, 110);
    expect(nap.kind).toBe('NAP');
    expect(nap.probabilityBedtime).toBeLessThan(BEDTIME_THRESHOLD);
    expect(nap.estimates.similares).toBe(nap.napWaitMinutes);
  });

  it('aplica el umbral congelado 0,35 y coherencia de campos', () => {
    const day = '2026-12-10';
    const mixed = [...buildHistory(day, 'NAP'), ...buildHistory(day, 'BED_TIME')];
    const res = predictFromSamples(mixed, day, 2, 14 * 60, 60, 130);
    expect(res.probabilityBedtime).toBeGreaterThanOrEqual(0);
    expect(res.probabilityBedtime).toBeLessThanOrEqual(1);
    expect(res.kind).toBe(res.probabilityBedtime >= BEDTIME_THRESHOLD ? 'BED_TIME' : 'NAP');
    expect(res.uncertain).toBe(
      res.probabilityBedtime >= UNCERTAIN_LOW && res.probabilityBedtime < UNCERTAIN_HIGH
    );
    expect(res.napWaitMinutes).toBeGreaterThanOrEqual(0);
    expect(res.bedWaitMinutes).toBeGreaterThanOrEqual(0);
  });
});
