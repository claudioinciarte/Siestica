'use client';
import { useState } from 'react';
import type { SleepEvent } from '@/domain/types';
import { sleepSummary } from '@/domain/statistics';
import { formatMinutesEs } from '@/domain/time';
export function SleepStatistics({ events, date, timezone }: {events: SleepEvent[];date:string;timezone:string}) {
  const [period,setPeriod] = useState(7);
  const s = sleepSummary(events,date,period,timezone);
  const fmt = (seconds:number|null) => seconds===null ? 'Sin datos suficientes' : formatMinutesEs(Math.round(seconds/60));
  return <section className="agenda-card actions-stack">
    <h2>Estadísticas</h2><div className="chip-grid">{[1,7,30].map(n=><button key={n} className="btn-chip" aria-pressed={period===n} onClick={()=>setPeriod(n)}>{n===1?'Día':n===7?'7 días':'30 días'}</button>)}</div>
    <p className="field-hint">{s.completeDays} de {period} jornadas completas · {s.nightCount} noches con inicio y despertar registrados</p>
    <dl className="stats-summary"><div><dt>Siestas · media diaria</dt><dd>{fmt(s.napMean)}</dd></div><div><dt>Vigilia diurna · media</dt><dd>{fmt(s.awakeMean)}</dd></div><div><dt>Intervalo nocturno · media estimada</dt><dd>{fmt(s.nightMean)}</dd></div><div><dt>Número medio de siestas</dt><dd>{s.napsMean===null?'Sin datos suficientes':s.napsMean.toFixed(1)}</dd></div></dl>
    <p className="field-hint">La noche es el intervalo entre acostarse y despertar, no sueño neto. Los días incompletos no cuentan como cero.</p>
    <details><summary>Ver jornadas</summary><ul className="event-list">{s.rows.map(r=><li className="event-item" key={r.date}><span>{r.date}</span><span>{r.complete?fmt(r.napSeconds):'Incompleta'}</span></li>)}</ul></details>
  </section>;
}
