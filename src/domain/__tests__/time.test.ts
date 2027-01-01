import { describe, expect, it } from 'vitest';
import {
  computeNapNetSeconds,
  computeTotalPauseSeconds,
  formatHMClock,
  formatHMS,
  formatMinutesEs,
  validateEventInput,
} from '../time';
import { SleepEvent } from '../types';

const DAY = '2027-01-15';

describe('domain/time', () => {
  it('reproduce el ensayo 10:02–10:47 con pausa 10:15–10:20 -> 40 min netos (2400 s)', () => {
    const nap: SleepEvent = {
      id: 'nap-1',
      childId: 'child-luna',
      kind: 'NAP',
      startedAt: `${DAY}T10:02:00+01:00`,
      endedAt: `${DAY}T10:47:00+01:00`,
      localDate: DAY,
      timezone: 'Europe/Madrid',
      pauses: [
        {
          id: 'p-1',
          startedAt: `${DAY}T10:15:00+01:00`,
          endedAt: `${DAY}T10:20:00+01:00`,
        },
      ],
    };

    const pauseSec = computeTotalPauseSeconds(nap.pauses, Date.parse(`${DAY}T10:47:00+01:00`));
    const netSec = computeNapNetSeconds(nap, Date.parse(`${DAY}T10:47:00+01:00`));

    expect(pauseSec).toBe(300);
    expect(netSec).toBe(2400);
    expect(formatMinutesEs(netSec / 60)).toBe('40 min');
    expect(formatHMS(netSec)).toBe('00:40:00');
    expect(formatHMClock(netSec)).toBe('00:40');
    expect(formatHMClock(13 * 60 + 49)).toBe('00:13');
    expect(formatHMClock(75 * 60)).toBe('01:15');
  });

  it('congela la duración neta mientras una pausa está abierta', () => {
    const activeNap: SleepEvent = {
      id: 'nap-open',
      childId: 'child-luna',
      kind: 'NAP',
      startedAt: `${DAY}T10:02:00+01:00`,
      endedAt: null,
      localDate: DAY,
      timezone: 'Europe/Madrid',
      pauses: [
        {
          id: 'p-open',
          startedAt: `${DAY}T10:15:00+01:00`,
          endedAt: null,
        },
      ],
    };

    const at1017 = computeNapNetSeconds(activeNap, Date.parse(`${DAY}T10:17:00+01:00`));
    const at1025 = computeNapNetSeconds(activeNap, Date.parse(`${DAY}T10:25:00+01:00`));

    expect(at1017).toBe(13 * 60);
    expect(at1025).toBe(13 * 60);
  });

  it('rechaza hora de fin anterior al inicio (T03)', () => {
    const res = validateEventInput({
      kind: 'NAP',
      startedAt: `${DAY}T10:30:00+01:00`,
      endedAt: `${DAY}T10:10:00+01:00`,
      pauses: [],
    });
    expect(res.valid).toBe(false);
    expect(res.errors[0]).toContain('anterior al inicio');
  });

  it('rechaza pausas solapadas y pausas fuera del intervalo (T03)', () => {
    const overlap = validateEventInput({
      kind: 'NAP',
      startedAt: `${DAY}T10:00:00+01:00`,
      endedAt: `${DAY}T11:00:00+01:00`,
      pauses: [
        { id: 'p1', startedAt: `${DAY}T10:10:00+01:00`, endedAt: `${DAY}T10:25:00+01:00` },
        { id: 'p2', startedAt: `${DAY}T10:20:00+01:00`, endedAt: `${DAY}T10:30:00+01:00` },
      ],
    });
    expect(overlap.valid).toBe(false);
    expect(overlap.errors.some((e) => e.includes('solapadas'))).toBe(true);

    const outOfBounds = validateEventInput({
      kind: 'NAP',
      startedAt: `${DAY}T10:10:00+01:00`,
      endedAt: `${DAY}T10:40:00+01:00`,
      pauses: [
        { id: 'p1', startedAt: `${DAY}T10:05:00+01:00`, endedAt: `${DAY}T10:15:00+01:00` },
      ],
    });
    expect(outOfBounds.valid).toBe(false);
  });

  it('avisa cuando dos siestas se solapan', () => {
    const existing: SleepEvent[] = [
      {
        id: 'existing-1',
        childId: 'child-luna',
        kind: 'NAP',
        startedAt: `${DAY}T10:00:00+01:00`,
        endedAt: `${DAY}T10:40:00+01:00`,
        localDate: DAY,
        timezone: 'Europe/Madrid',
        pauses: [],
      },
    ];
    const res = validateEventInput({
      kind: 'NAP',
      startedAt: `${DAY}T10:30:00+01:00`,
      endedAt: `${DAY}T11:00:00+01:00`,
      pauses: [],
      existingEvents: existing,
    });
    expect(res.valid).toBe(true);
    expect(res.warnings.length).toBeGreaterThan(0);
  });
});
