import { describe, expect, it, vi } from 'vitest';
import type { ChildProfile, SleepEvent } from '../types';
import type { SupabaseClient } from '@supabase/supabase-js';
import { initialWakeRange, initialForecast, INITIAL_MODEL_VERSION, EVENING_MODEL_VERSION } from '../coldStart';
import { computeDemoForecast, deriveHoyProjection } from '../hoyState';
import { publishForecastRpc } from '../../data/supabaseRemote';
import { MODEL_VERSION } from '../predictor';

const child: ChildProfile = { id: 'example-child', alias: 'A', birthDate: '2026-05-15', timezone: 'Europe/Madrid', hasEnoughHistory: false };
const day = '2027-01-02';
const evt = (id: string, kind: SleepEvent['kind'], start: string, end: string | null = start, childId = child.id): SleepEvent => ({ id, childId, kind, startedAt: start, endedAt: end, localDate: start.slice(0, 10), timezone: child.timezone, pauses: [] });
const wake = evt('w', 'WOKE_UP', `${day}T06:14:00+01:00`);
const nap = evt('n', 'NAP', `${day}T08:14:00+01:00`, `${day}T09:00:00+01:00`);

describe('cold start', () => {
  it('checks calendar age, month boundaries, invalid dates and scope', () => {
    expect(initialWakeRange('2027-01-01', day)).toEqual([30, 60]);
    expect(initialWakeRange('2026-10-02', day)).toEqual([90, 180]);
    expect(initialWakeRange('2026-07-02', day)).toEqual([120, 180]);
    expect(initialWakeRange('2026-07-03', day)).toEqual([90, 180]);
    expect(initialWakeRange('2026-01-02', day)).toBeNull();
    expect(initialWakeRange('2027-02-01', day)).toBeNull();
    expect(initialWakeRange('2026-02-30', day)).toBeNull();
    expect(initialWakeRange(null, day)).toBeNull();
  });
  it('calculates the same orientation for both carers, with a provisional daily arc', () => {
    const fc = computeDemoForecast(child, [wake], day)!;
    expect(fc.modelVersion).toBe(INITIAL_MODEL_VERSION);
    expect(fc.targetAt).toBe('2027-01-02T07:44:00.000Z');
    expect(fc.initialWindow).toEqual({startAt:'2027-01-02T07:14:00.000Z',endAt:'2027-01-02T08:14:00.000Z',observations:0});
    const proj = deriveHoyProjection({ child, events:[wake], forecast:fc, nowMs:Date.parse(`${day}T10:00:00+01:00`), activeDate:day });
    expect(proj.state).toBe('awake'); // initial range is never a deadline
    expect(proj.headline).toBe('08:44');
    expect(proj.centerSubtext).toBe('Estimación inicial');
    expect(proj.dayPlan.naps).toHaveLength(3);
    expect(proj.dayPlan.naps[0].startIso).toBe(fc.targetAt);
    expect((Date.parse(proj.dayPlan.naps[0].endIso)-Date.parse(proj.dayPlan.naps[0].startIso))/60000).toBe(45);
    expect(proj.dayPlan.bedtimeIsPredicted).toBe(true);
    expect(computeDemoForecast({...child}, [{...wake}], day)).toEqual(fc);
  });
  it('recomputes after the nap ends, using only observations known by the anchor', () => {
    const fc = computeDemoForecast(child, [wake, nap], day)!;
    expect(fc.anchorEventId).toBe(nap.id);
    expect(fc.initialWindow?.observations).toBe(0); // first nap is not a second-nap observation
    expect(fc.gapMinutes).toBe(150);
    const future = evt('future', 'NAP', `${day}T11:00:00+01:00`, `${day}T12:00:00+01:00`);
    const other = evt('other', 'NAP', `${day}T07:00:00+01:00`, `${day}T07:45:00+01:00`, 'other-child');
    expect(initialForecast(child, [wake, nap, future, other], nap, day)).toEqual(fc);
    expect(computeDemoForecast(child, [wake, {...nap, endedAt:null}], day)).toBeNull();
    expect(computeDemoForecast(child, [wake, nap, evt('bed','BED_TIME',`${day}T20:00:00+01:00`)], day)).toBeNull();
  });
  it('learns nap duration by ordinal even from partial days and cascades from actual end', () => {
    const yesterday = [evt('pw','WOKE_UP','2027-01-01T06:14:00+01:00'),evt('pn','NAP','2027-01-01T08:44:00+01:00','2027-01-01T09:44:00+01:00')];
    const first = deriveHoyProjection({child,events:[...yesterday,wake],forecast:null,nowMs:Date.parse(`${day}T06:15:00+01:00`),activeDate:day});
    const duration = (slot: {startIso:string;endIso:string}) => (Date.parse(slot.endIso)-Date.parse(slot.startIso))/60000;
    expect(duration(first.dayPlan.naps[0])).toBe(60);
    expect(duration(first.dayPlan.naps[1])).toBe(45);
    const short = evt('actual','NAP',`${day}T08:44:00+01:00`,`${day}T09:29:00+01:00`);
    const actual = {...short,endedAt:`${day}T09:44:00+01:00`};
    const before = deriveHoyProjection({child,events:[...yesterday,wake,short],forecast:null,nowMs:Date.parse(`${day}T09:29:00+01:00`),activeDate:day});
    const after = deriveHoyProjection({child,events:[...yesterday,wake,actual],forecast:null,nowMs:Date.parse(`${day}T09:44:00+01:00`),activeDate:day});
    expect(after.dayPlan.naps[0].status).toBe('completed');
    expect(Date.parse(after.dayPlan.naps[1].startIso)-Date.parse(before.dayPlan.naps[1].startIso)).toBe(15*60000);
    expect(after.dayPlan.naps[1].startIso).toBe(after.forecast?.targetAt);
    expect(Date.parse(after.dayPlan.naps[2].startIso)-Date.parse(before.dayPlan.naps[2].startIso)).toBe(15*60000);
    expect(duration(after.dayPlan.naps[1])).toBe(45);
  });
  it('keeps the existing model for complete past days and avoids fake data on missing age', () => {
    const past = [evt('pw','WOKE_UP','2027-01-01T07:00:00+01:00'),evt('pn','NAP','2027-01-01T09:10:00+01:00','2027-01-01T10:00:00+01:00'),evt('pb','BED_TIME','2027-01-01T19:00:00+01:00')];
    expect(computeDemoForecast(child, [...past, wake], day)?.modelVersion).toBe(INITIAL_MODEL_VERSION);
    const threeDays = ['2026-12-30','2026-12-31','2027-01-01'].flatMap(d => past.map(e => ({...e, id:`${e.id}-${d}`, localDate:d, startedAt:e.startedAt.replace('2027-01-01',d), endedAt:e.endedAt?.replace('2027-01-01',d) ?? null})));
    expect(computeDemoForecast(child, [...threeDays,wake], day)?.modelVersion).toBe(MODEL_VERSION);
    expect(computeDemoForecast({...child,birthDate:null}, [wake], day)).toBeNull();
    expect(computeDemoForecast({...child,birthDate:null,hasEnoughHistory:true}, [wake], day)).toBeNull();
  });
  it('fits a bridging nap after a long second nap, or advances bedtime when it does not fit', () => {
    const priorBed = evt('prior-bed','BED_TIME','2027-01-01T19:00:00+01:00');
    const first = evt('first','NAP',`${day}T08:30:00+01:00`,`${day}T09:30:00+01:00`);
    const second = evt('second','NAP',`${day}T11:00:00+01:00`,`${day}T13:00:00+01:00`);
    const events = [priorBed,wake,first,second];
    const pred = computeDemoForecast(child,events,day)!;
    expect(pred.modelVersion).toBe(EVENING_MODEL_VERSION);
    expect(pred.predictedKind).toBe('NAP');
    expect(pred.targetAt).toBe('2027-01-02T14:30:00.000Z'); // 15:30 local
    expect(pred.eveningPlan?.napDurationMinutes).toBe(30);
    const plan = deriveHoyProjection({child,events,forecast:pred,nowMs:Date.parse(second.endedAt!),activeDate:day}).dayPlan;
    expect(plan.naps).toHaveLength(3);
    expect(plan.naps[2].endIso).toBe('2027-01-02T15:00:00.000Z'); // 16:00 local
    expect(Date.parse(plan.bedtimeIso!)).toBe(Date.parse(`${day}T19:00:00+01:00`));
    const late = {...second,startedAt:`${day}T13:30:00+01:00`,endedAt:`${day}T15:30:00+01:00`};
    const lateEvents = [priorBed,wake,first,late];
    const noNap = computeDemoForecast(child,lateEvents,day)!;
    expect(noNap.predictedKind).toBe('BED_TIME');
    expect(noNap.targetAt).toBe('2027-01-02T17:30:00.000Z'); // 18:30 local
    const latePlan = deriveHoyProjection({child,events:lateEvents,forecast:noNap,nowMs:Date.parse(late.endedAt!),activeDate:day}).dayPlan;
    expect(latePlan.naps).toHaveLength(2);
    expect(latePlan.bedtimeIso).toBe(noNap.targetAt);
  });
  it('learns a two-hour second nap without mixing it with the first', () => {
    const prior = [evt('pw','WOKE_UP','2027-01-01T06:14:00+01:00'),evt('p1','NAP','2027-01-01T08:44:00+01:00','2027-01-01T09:44:00+01:00'),evt('p2','NAP','2027-01-01T11:50:00+01:00','2027-01-01T13:50:00+01:00')];
    const proj = deriveHoyProjection({child,events:[...prior,wake],forecast:null,nowMs:Date.parse(wake.startedAt),activeDate:day});
    const duration=(n: {startIso:string;endIso:string})=>(Date.parse(n.endIso)-Date.parse(n.startIso))/60000;
    expect(duration(proj.dayPlan.naps[0])).toBe(60);
    expect(duration(proj.dayPlan.naps[1])).toBe(120);
    expect(duration(proj.dayPlan.naps[2])).toBe(30);
  });
  it('does not publish initial predictions to the reminder scheduler', async () => {
    const rpc = vi.fn();
    const fc = computeDemoForecast(child, [wake], day)!;
    expect(await publishForecastRpc({rpc} as unknown as SupabaseClient, {childId:child.id,revision:1,forecast:fc})).toEqual({status:'SKIPPED_INITIAL_WINDOW'});
    expect(rpc).not.toHaveBeenCalled();
  });
});
