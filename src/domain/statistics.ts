import type { SleepEvent } from './types';
import { computeNapNetSeconds, formatLocalDate } from './time';
export const shiftDate = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86400000).toISOString().slice(0,10);
export function sleepSummary(events: SleepEvent[], endDay: string, days: number, timezone: string) {
  const sorted = [...events].sort((a,b) => Date.parse(a.startedAt)-Date.parse(b.startedAt));
  const rows = Array.from({length: days}, (_,i) => {
    const date = shiftDate(endDay, i-days+1);
    const list = sorted.filter(e => e.localDate === date);
    const wake = list.find(e => e.kind === 'WOKE_UP');
    const bedtime = list.find(e => e.kind === 'BED_TIME' && wake && Date.parse(e.startedAt)>Date.parse(wake.startedAt));
    const naps = list.filter(e => e.kind === 'NAP');
    const complete = Boolean(wake && bedtime && naps.every(e => e.endedAt && Date.parse(e.startedAt)>=Date.parse(wake!.startedAt) && Date.parse(e.endedAt)<=Date.parse(bedtime!.startedAt)));
    const napSeconds = complete ? naps.reduce((n,e) => n+computeNapNetSeconds(e,Date.parse(e.endedAt!)),0) : null;
    const awakeSeconds = complete ? Math.max(0,(Date.parse(bedtime!.startedAt)-Date.parse(wake!.startedAt))/1000-napSeconds!) : null;
    const nextWake = bedtime && sorted.find(e => e.kind==='WOKE_UP' && Date.parse(e.startedAt)>Date.parse(bedtime.startedAt) && formatLocalDate(e.startedAt,timezone)===shiftDate(date,1));
    const nightSpanSeconds = nextWake && bedtime ? (Date.parse(nextWake.startedAt)-Date.parse(bedtime.startedAt))/1000 : null;
    return { date, complete, napSeconds, awakeSeconds, nightSpanSeconds, naps: complete ? naps.length : null };
  });
  const mean = (values: (number|null)[]) => {const valid=values.filter((v):v is number=>v!==null); return valid.length ? valid.reduce((a,b)=>a+b,0)/valid.length : null;};
  return { rows, completeDays:rows.filter(r=>r.complete).length, nightCount:rows.filter(r=>r.nightSpanSeconds!==null).length,
    napMean:mean(rows.map(r=>r.napSeconds)), awakeMean:mean(rows.map(r=>r.awakeSeconds)), nightMean:mean(rows.map(r=>r.nightSpanSeconds)), napsMean:mean(rows.map(r=>r.naps)) };
}
