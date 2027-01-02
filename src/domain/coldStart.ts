import type { ChildProfile, Forecast, SleepEvent } from './types';
import { buildIsoForLocalDayTime, computeNapNetSeconds, formatLocalDate, getLocalMinutesOfDay } from './time';
import { buildSamplesFromEvents, calendarDaysDiff, medianNumber } from './predictor';

export const INITIAL_MODEL_VERSION = 'initial-window-v1';
export const EVENING_MODEL_VERSION = 'evening-fit-v1';

// General educational ranges, not a validated individual prediction or a sleep deadline.
// Cleveland Clinic: birth-3 months; Raising Children Network: 3-12 months.
export function initialWakeRange(birthDate: string | null, localDate: string): [number, number] | null {
  const valid = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
  if (!birthDate || !valid(birthDate) || !valid(localDate) || birthDate > localDate) return null;
  const [by, bm, bd] = birthDate.split('-').map(Number);
  const [y, m, d] = localDate.split('-').map(Number);
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const ageMonths = (y - by) * 12 + m - bm - (d < Math.min(bd, lastDay) ? 1 : 0);
  if (ageMonths < 1) return [30, 60];
  if (ageMonths < 3) return [60, 120];
  if (ageMonths < 6) return [90, 180];
  if (ageMonths < 12) return [120, 180];
  return null; // No age-only estimate outside the documented infant range.
}

type NapObservation = { ordinal: number; gap: number; duration: number };

function observedNaps(child: ChildProfile, events: SleepEvent[], activeDate: string, cutoff: number): NapObservation[] {
  const sorted = events.filter(e => e.childId === child.id && Date.parse(e.startedAt) <= cutoff &&
    calendarDaysDiff(activeDate, e.localDate) >= 0 && calendarDaysDiff(activeDate, e.localDate) <= 14)
    .sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt));
  const observations: NapObservation[] = [];
  let previous: SleepEvent | null = null;
  let ordinal = 0;
  for (const e of sorted) {
    if (e.kind === 'WOKE_UP') { previous = e; ordinal = 0; continue; }
    if (e.kind === 'BED_TIME' || e.kind === 'NIGHT_WAKING') { previous = null; continue; }
    if (e.kind !== 'NAP') continue;
    if (!e.endedAt || Date.parse(e.endedAt) > cutoff) { previous = null; continue; }
    const gap = previous && previous.localDate === e.localDate
      ? (Date.parse(e.startedAt) - Date.parse(previous.endedAt ?? previous.startedAt)) / 60000 : 0;
    const duration = computeNapNetSeconds(e, Date.parse(e.endedAt)) / 60;
    if (gap > 0 && duration > 0) {
      ordinal += 1;
      observations.push({ ordinal, gap, duration });
      previous = e;
    } else { previous = null; }
  }
  return observations;
}

export function initialGap(child: ChildProfile, events: SleepEvent[], day: string, cutoff: number, ordinal: number) {
  const range = initialWakeRange(child.birthDate, day);
  if (!range) return null;
  const [low, high] = range;
  const recent = observedNaps(child, events, day, cutoff).filter(o => o.ordinal === ordinal).slice(-4);
  const midpoint = (low + high) / 2;
  const observed = recent.length ? Math.max(low, Math.min(high, medianNumber(recent.map(o => o.gap)))) : midpoint;
  const weight = recent.length / 5;
  return { low, high, minutes: Math.round(midpoint * (1-weight) + observed*weight), observations: recent.length };
}

// Duration is separate from the wake-window model. Learn the median of the last
// five completed naps of the same ordinal; never mix the first with the second.
export function napDurationByOrdinal(child: ChildProfile, events: SleepEvent[], day: string, cutoff: number, ordinal: number, fallback: number): number {
  const recent = observedNaps(child, events, day, cutoff).filter(o => o.ordinal === ordinal).slice(-5);
  return recent.length ? Math.max(1, Math.round(medianNumber(recent.map(o => o.duration)))) : fallback;
}

// An illustrative three-nap plan for 3-11 months, not a prescribed schedule.
// Under 3 months only the next rest is projected because rhythm varies greatly.
export function initialNapCount(child: ChildProfile, events: SleepEvent[], day: string, cutoff: number): number | null {
  const range = initialWakeRange(child.birthDate, day);
  if (!range || range[0] < 90) return null;
  const past = events.filter(e => e.childId === child.id && e.localDate < day && Date.parse(e.startedAt) <= cutoff && (!e.endedAt || Date.parse(e.endedAt) <= cutoff));
  const counts = buildSamplesFromEvents(past).samples.filter(s => s.kind === 'BED_TIME' && calendarDaysDiff(day,s.day) <= 14).map(s => s.i).slice(-5);
  return counts.length >= 2 ? Math.max(1, Math.min(4, Math.round(medianNumber(counts)))) : 3;
}

export function initialForecast(child: ChildProfile, events: SleepEvent[], anchor: SleepEvent, activeDate: string): Forecast | null {
  const anchorIso = anchor.endedAt ?? anchor.startedAt;
  const cutoff = Date.parse(anchorIso);
  if (!Number.isFinite(cutoff) || anchor.childId !== child.id || formatLocalDate(anchorIso, child.timezone) !== activeDate) return null;
  const completed = events.filter(e => e.childId === child.id && e.localDate === activeDate && e.kind === 'NAP' && e.endedAt && Date.parse(e.endedAt) <= cutoff).length;
  const gap = initialGap(child, events, activeDate, cutoff, completed+1);
  if (!gap) return null;
  const at = (minutes: number) => new Date(cutoff + minutes * 60_000).toISOString();
  const napCount = initialNapCount(child, events, activeDate, cutoff);
  const isBed = napCount !== null && (completed >= napCount || (completed >= 2 && getLocalMinutesOfDay(at(gap.minutes), child.timezone) >= 18*60+30));
  return {
    id: `initial-${child.id}-${anchor.id}`, childId: child.id, anchorEventId: anchor.id,
    predictedKind: isBed ? 'BED_TIME' : 'NAP', targetAt: at(gap.minutes),
    gapMinutes: gap.minutes, modelVersion: INITIAL_MODEL_VERSION,
    initialWindow: {
      startAt: at(gap.low), endAt: at(gap.high), observations: gap.observations,
    },
    reason: gap.observations ? 'Referencia inicial por edad ajustada con registros de la misma siesta; no es una hora obligatoria.'
      : 'Referencia inicial por edad; observa las señales de sueño.',
  };
}

/** A short bridging nap is feasible only if both wake intervals fit the individual plan.
 * Uses recorded bedtime from previous days and observed last wake intervals when available.
 * This is a planning heuristic, not a medical constraint or calibrated classifier. */
export function eveningFit(child: ChildProfile, events: SleepEvent[], day: string, cutoff: number, anchorIso: string, completed: number): Pick<Forecast, 'predictedKind'|'targetAt'|'gapMinutes'|'initialWindow'|'eveningPlan'|'reason'> | null {
  const ageRange = initialWakeRange(child.birthDate,day);
  if (completed < 2 || !ageRange || ageRange[0] < 90) return null;
  const previous = events.filter(e => e.childId === child.id && e.localDate < day && calendarDaysDiff(day,e.localDate) <= 14 && Date.parse(e.startedAt) <= cutoff);
  // One unambiguous recorded bedtime per prior day; most recent seven.
  const byDay = new Map<string,SleepEvent[]>();
  for (const e of previous.filter(e => e.kind === 'BED_TIME')) byDay.set(e.localDate,[...(byDay.get(e.localDate) ?? []),e]);
  const nights = [...byDay.entries()].filter(([,v])=>v.length===1).sort(([a],[b])=>a.localeCompare(b)).slice(-7).map(([,v])=>v[0]);
  if (!nights.length) return null;
  const habitualMin = Math.round(medianNumber(nights.map(e => {
    const m = getLocalMinutesOfDay(e.startedAt,child.timezone);
    return m < 360 ? m+1440 : m;
  })));
  const minutesOfDay = habitualMin % 1440;
  const clock = `${String(Math.floor(minutesOfDay/60)).padStart(2,'0')}:${String(minutesOfDay%60).padStart(2,'0')}`;
  const habitDay = habitualMin >= 1440 ? new Date(Date.parse(day)+86400000).toISOString().slice(0,10) : day;
  const habit = buildIsoForLocalDayTime(habitDay,clock,child.timezone);
  const habitMs = Date.parse(habit);
  const anchor = Date.parse(anchorIso);
  if (!Number.isFinite(anchor)) return null;
  const available = (habitMs-anchor)/60000;
  const gap = initialGap(child,events,day,cutoff,completed+1)!;
  const finalGaps = buildSamplesFromEvents(previous).samples.filter(s => s.kind==='BED_TIME').slice(-5).map(s=>s.gap);
  const typicalFinal = finalGaps.length >= 2 ? medianNumber(finalGaps) : (ageRange[0]+ageRange[1])/2;
  const finalLow = finalGaps.length >= 2 ? Math.max(15,typicalFinal-30) : ageRange[0];
  const finalHigh = finalGaps.length >= 2 ? typicalFinal+30 : ageRange[1];
  const at = (min:number) => new Date(anchor+min*60000).toISOString();
  const duration = napDurationByOrdinal(child,events,day,cutoff,completed+1,30);
  const feasibleLow = Math.max(gap.low,available-duration-finalHigh);
  const feasibleHigh = Math.min(gap.high,available-duration-finalLow);
  const maxNaps = ageRange[0] >= 120 ? 3 : 4;
  if (available > finalHigh && completed < maxNaps && feasibleLow <= feasibleHigh) {
    const wait = Math.max(feasibleLow,Math.min(feasibleHigh,gap.minutes));
    return {predictedKind:'NAP',targetAt:at(wait),gapMinutes:wait,initialWindow:{startAt:at(feasibleLow),endAt:at(feasibleHigh),observations:gap.observations},
      eveningPlan:{bedtimeAt:habit,habitualBedtimeAt:habit,napDurationMinutes:duration,nights:nights.length},
      reason:'Cabe una siesta de enlace antes de la hora nocturna habitual, dejando tiempo despierto después.'};
  }
  // If a bridging nap does not fit, propose a direct night instead of forcing a long wake.
  const wait = available > 0 ? Math.min(available,finalHigh) : typicalFinal;
  const targetAt = at(wait);
  return {predictedKind:'BED_TIME',targetAt,gapMinutes:wait,initialWindow:{startAt:targetAt,endAt:targetAt,observations:finalGaps.length},
    eveningPlan:{bedtimeAt:targetAt,habitualBedtimeAt:habit,napDurationMinutes:null,nights:nights.length},
    reason: available > finalHigh ? 'Otra siesta no encaja en el tiempo restante; inicio nocturno orientativo más temprano.' : 'La hora nocturna habitual queda próxima; no se propone otra siesta.'};
}
