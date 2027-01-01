import { SleepEvent } from './types';
import { computeTotalPauseSeconds } from './time';

/**
 * Muestra histórica extraída de un día completo (equivalente exacto a `samples()` en `siestica.py`).
 * Tupla en Python: `(day, i, minutes(last), previous, total, gap, kind)`
 */
export interface PredictorSample {
  /** Fecha local AAAA-MM-DD */
  day: string;
  /** Número de siestas ya terminadas antes de esta vigilia */
  i: number;
  /** Minuto local del día (con fracción de segundos) del último despertar */
  clock: number;
  /** Minutos netos de la última siesta (0 al despertar por la mañana) */
  previous: number;
  /** Minutos netos acumulados de siestas hoy (0 al despertar por la mañana) */
  total: number;
  /** Minutos reales transcurridos hasta el inicio del siguiente evento */
  gap: number;
  /** Tipo real del siguiente evento */
  kind: 'NAP' | 'BED_TIME';
  /** Duración neta en minutos si el siguiente evento fue NAP (para estimar el fin de cápsula) */
  nextNetDurationMin: number;
}

export interface PredictionEstimates {
  reloj: number;
  vigilia: number;
  mixto: number;
  similares: number;
}

export interface PredictionResult {
  estimates: PredictionEstimates;
  kind: 'NAP' | 'BED_TIME';
  neighborCount: number;
  estimatedDurationMin: number;
  /** v0.2-fase5: probabilidad estimada de inicio nocturno (0 en i<2 o sin entrenamiento). */
  probabilityBedtime: number;
  napWaitMinutes: number;
  bedWaitMinutes: number;
  /** true si P(noche) está en la franja de duda [0.25, 0.50): mostrar ambas franjas. */
  uncertain: boolean;
}

export const MODEL_VERSION = 'v0.2-fase5';
export const BEDTIME_HALFLIFE_DAYS = 14;
export const BEDTIME_L2 = 0.1;
export const BEDTIME_ITERATIONS = 400;
export const BEDTIME_LR = 0.3;
export const BEDTIME_THRESHOLD = 0.35;
export const UNCERTAIN_LOW = 0.25;
export const UNCERTAIN_HIGH = 0.50;

/**
 * Diferencia entera en días calendario entre dos fechas AAAA-MM-DD (`dayA - dayB`).
 */
export function calendarDaysDiff(dayA: string, dayB: string): number {
  const [ya, ma, da] = dayA.split('-').map(Number);
  const [yb, mb, db] = dayB.split('-').map(Number);
  const utcA = Date.UTC(ya, ma - 1, da);
  const utcB = Date.UTC(yb, mb - 1, db);
  return Math.round((utcA - utcB) / 86_400_000);
}

/**
 * Extrae `hour*60 + minute + second/60` directamente de la representación ISO local
 * (idéntico a `t.hour*60 + t.minute + t.second/60` de `datetime.fromisoformat` en Python).
 */
export function isoWallMinutes(iso: string): number {
  const match = iso.match(/T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?/);
  if (!match) return 0;
  const h = Number(match[1]);
  const m = Number(match[2]);
  const s = Number(match[3] ?? '0');
  // Python minutes() omite la fracción de segundo. Los intervalos conservan su precisión.
  return h * 60 + m + s / 60;
}

export function isoWallDate(iso: string): string {
  const match = iso.match(/^(\d{4}-\d{2}-\d{2})T/);
  return match ? match[1] : '';
}

export function elapsedMinutesExact(startIso: string, endIso: string): number {
  return (Date.parse(endIso) - Date.parse(startIso)) / 60_000;
}

export function medianNumber(values: number[]): number {
  if (values.length === 0) {
    throw new Error('No se puede calcular la mediana de una lista vacía');
  }
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return sorted[mid];
  }
  return (sorted[mid - 1] + sorted[mid]) / 2;
}

function eventPausedMinutes(event: SleepEvent): number {
  if (event.pauses.length > 0 && event.endedAt) {
    return computeTotalPauseSeconds(event.pauses, Date.parse(event.endedAt)) / 60;
  }
  if (event.importedPauseSec && event.importedPauseSec > 0) {
    return event.importedPauseSec / 60;
  }
  return 0;
}

/**
 * Construye las muestras ordenadas de días completos de un niño, replicando `samples()` de `siestica.py`.
 * Exige exactamente: `WOKE_UP`, cero o más `NAP` terminadas y `BED_TIME`, con `gap > 0` y duración neta `> 0`.
 * Si cualquier evento del día es incoherente, descarta el día entero.
 */
export function buildSamplesFromEvents(events: SleepEvent[]): {
  samples: PredictorSample[];
  completeDaysCount: number;
  excludedDays: Array<{ day: string; reason: string }>;
} {
  const byDay = new Map<string, SleepEvent[]>();

  for (const evt of events) {
    if (evt.kind !== 'WOKE_UP' && evt.kind !== 'NAP' && evt.kind !== 'BED_TIME') {
      continue;
    }
    // Si una siesta sigue abierta (endedAt === null), el día aún no está completo
    const dayKey = isoWallDate(evt.startedAt) || evt.localDate;
    if (!dayKey) continue;
    const list = byDay.get(dayKey) ?? [];
    list.push(evt);
    byDay.set(dayKey, list);
  }

  const sortedDays = [...byDay.keys()].sort();
  const samples: PredictorSample[] = [];
  const excludedDays: Array<{ day: string; reason: string }> = [];
  let completeDaysCount = 0;

  for (const day of sortedDays) {
    const dayEvents = [...(byDay.get(day) ?? [])].sort((a, b) => {
      const ds = Date.parse(a.startedAt) - Date.parse(b.startedAt);
      if (ds !== 0) return ds;
      const ea = Date.parse(a.endedAt ?? a.startedAt);
      const eb = Date.parse(b.endedAt ?? b.startedAt);
      if (ea !== eb) return ea - eb;
      return a.kind.localeCompare(b.kind);
    });

    if (dayEvents.some((e) => e.kind === 'NAP' && e.endedAt === null)) {
      excludedDays.push({ day, reason: 'Siesta abierta' });
      continue;
    }

    const kinds = dayEvents.map((e) => e.kind);
    const napCount = kinds.filter((k) => k === 'NAP').length;
    const expected = ['WOKE_UP', ...Array(napCount).fill('NAP'), 'BED_TIME'];
    const samePattern =
      kinds.length === expected.length && kinds.every((k, idx) => k === expected[idx]);

    if (!samePattern) {
      excludedDays.push({ day, reason: 'Día incompleto o ambiguo' });
      continue;
    }

    let lastIso = dayEvents[0].startedAt;
    let total = 0;
    let previous = 0;
    const batch: PredictorSample[] = [];
    let validSequence = true;

    for (let i = 0; i < dayEvents.length - 1; i += 1) {
      const curr = dayEvents[i + 1];
      const endIso = curr.endedAt ?? curr.startedAt;
      const pauseMin = curr.kind === 'NAP' ? eventPausedMinutes(curr) : 0;
      const gap = elapsedMinutesExact(lastIso, curr.startedAt);
      const gross = elapsedMinutesExact(curr.startedAt, endIso);

      if (gap <= 0 || (curr.kind === 'NAP' && gross <= pauseMin)) {
        excludedDays.push({ day, reason: 'Secuencia inválida' });
        validSequence = false;
        break;
      }

      const net = curr.kind === 'NAP' ? gross - pauseMin : 0;
      batch.push({
        day,
        i,
        clock: isoWallMinutes(lastIso),
        previous,
        total,
        gap,
        kind: curr.kind as 'NAP' | 'BED_TIME',
        nextNetDurationMin: net,
      });

      previous = net;
      total += previous;
      lastIso = endIso;
    }

    if (validSequence) {
      completeDaysCount += 1;
      samples.push(...batch);
    }
  }

  return { samples, completeDaysCount, excludedDays };
}

interface BedtimeLogisticModel {
  coeff: number[];
  means: number[];
  sds: number[];
}

function sigmoidClipped(logit: number): number {
  const clipped = Math.max(-30, Math.min(30, logit));
  return 1 / (1 + Math.exp(-clipped));
}

function bedtimeFeatures(r: PredictorSample): number[] {
  // Mismo orden que Python: reloj local, sueño diurno acumulado, última siesta.
  return [r.clock / 60, r.total / 60, r.previous / 60];
}

/** Ajuste causal con muestras i>=2 de los 42 días anteriores (paridad con `_bedtime_logistic`). */
function fitBedtimeLogistic(past: PredictorSample[], day: string): BedtimeLogisticModel | null {
  const training = past.filter((r) => r.i >= 2);
  if (training.length === 0) return null;
  const xs = training.map(bedtimeFeatures);
  const ys = training.map((r) => (r.kind === 'BED_TIME' ? 1 : 0));
  const rawW = training.map(
    (r) => 0.5 ** (calendarDaysDiff(day, r.day) / BEDTIME_HALFLIFE_DAYS)
  );
  const swTotal = rawW.reduce((acc, w) => acc + w, 0);
  const n = training.length;
  const weights = rawW.map((w) => (w * n) / swTotal);
  const means = [0, 1, 2].map(
    (j) => xs.reduce((acc, x) => acc + x[j], 0) / n
  );
  const sds = [0, 1, 2].map((j) => {
    const variance = xs.reduce((acc, x) => acc + (x[j] - means[j]) ** 2, 0) / n;
    const sd = Math.sqrt(variance);
    return sd > 0 ? sd : 1;
  });
  const zs = xs.map((x) => [1, ...x.map((v, j) => (v - means[j]) / sds[j])]);
  let coeff = [0, 0, 0, 0];
  for (let iter = 0; iter < BEDTIME_ITERATIONS; iter += 1) {
    const grad = [0, 0, 0, 0];
    for (let idx = 0; idx < n; idx += 1) {
      const z = zs[idx];
      const logit = coeff.reduce((acc, c, j) => acc + c * z[j], 0);
      const p = sigmoidClipped(logit);
      const err = (p - ys[idx]) * weights[idx];
      for (let j = 0; j < 4; j += 1) grad[j] += err * z[j];
    }
    for (let j = 0; j < 4; j += 1) grad[j] /= n;
    for (let j = 1; j < 4; j += 1) grad[j] += (BEDTIME_L2 * coeff[j]) / n;
    coeff = coeff.map((c, j) => c - BEDTIME_LR * grad[j]);
  }
  return { coeff, means, sds };
}

function predictBedtimeProbability(
  model: BedtimeLogisticModel,
  row: Pick<PredictorSample, 'clock' | 'previous' | 'total'>
): number {
  const x = [row.clock / 60, row.total / 60, row.previous / 60];
  const z = [1, ...x.map((v, j) => (v - model.means[j]) / model.sds[j])];
  const logit = model.coeff.reduce((acc, c, j) => acc + c * z[j], 0);
  return sigmoidClipped(logit);
}

/**
 * v0.2-fase5: mantiene v0.1 para las dos primeras siestas y, tras la segunda,
 * separa la probabilidad de otra siesta y de inicio nocturno con regresión
 * logística ponderada por recencia. Paridad con `predict_details` en `siestica.py`.
 * Usa solo muestras entre 1 y 42 días anteriores (`0 < (day - r.day) <= 42`).
 */
export function predictFromSamples(
  history: PredictorSample[],
  day: string,
  i: number,
  clock: number,
  previous: number,
  total: number
): PredictionResult {
  const past = history.filter((r) => {
    const diff = calendarDaysDiff(day, r.day);
    return diff > 0 && diff <= 42;
  });

  if (past.length === 0) {
    throw new Error('Sin historial en los 42 días anteriores');
  }

  const same = past.filter((r) => r.i === i);
  const recentSource = same.length > 0 ? same : past;
  const recent = recentSource.slice(-14);

  const distance = (r: PredictorSample): number =>
    Math.abs(clock - r.clock) / 60 +
    Math.abs(previous - r.previous) / 60 +
    Math.abs(total - r.total) / 90 +
    Math.abs(i - r.i) * 1.5 +
    calendarDaysDiff(day, r.day) / 28;

  // Ordenación estable: conserva orden cronológico en empates exactos
  const sortedByDist = [...past].sort((a, b) => distance(a) - distance(b));
  const near = sortedByDist.slice(0, 9);

  // Votación mayoritaria con desempate a favor del primero que aparece en `near` (igual que Counter.most_common)
  const counts = new Map<'NAP' | 'BED_TIME', number>();
  for (const r of near) {
    counts.set(r.kind, (counts.get(r.kind) ?? 0) + 1);
  }
  let votedKind: 'NAP' | 'BED_TIME' = near[0].kind;
  let bestCount = -1;
  for (const [k, count] of counts.entries()) {
    if (count > bestCount) {
      bestCount = count;
      votedKind = k;
    }
  }

  const nights = past.filter((r) => r.kind === 'BED_TIME').map((r) => r.clock + r.gap);
  const naps = sortedByDist
    .filter((r) => r.kind === 'NAP')
    .slice(0, 9)
    .map((r) => r.gap);

  let hybrid: number;
  if (votedKind === 'BED_TIME' && nights.length > 0) {
    hybrid = Math.max(0, medianNumber(nights.slice(-14)) - clock);
  } else {
    hybrid = medianNumber(naps.length > 0 ? naps : near.map((r) => r.gap));
  }

  const legacyEstimates: PredictionEstimates = {
    reloj: Math.max(0, medianNumber(recent.map((r) => r.clock + r.gap)) - clock),
    vigilia: medianNumber(recent.map((r) => r.gap)),
    mixto: hybrid,
    similares: medianNumber(near.map((r) => r.gap)),
  };
  const legacySim = legacyEstimates.similares;

  // Duración estimada de la siesta (mediana de duraciones netas de los vecinos NAP más cercanos)
  const nearNapDurations = sortedByDist
    .filter((r) => r.kind === 'NAP' && r.nextNetDurationMin > 0)
    .slice(0, 9)
    .map((r) => r.nextNetDurationMin);
  const estimatedDurationMin =
    nearNapDurations.length > 0 ? Math.round(medianNumber(nearNapDurations)) : 50;

  const baseResult: PredictionResult = {
    estimates: legacyEstimates,
    kind: votedKind,
    neighborCount: near.length,
    estimatedDurationMin,
    probabilityBedtime: 0,
    napWaitMinutes: legacySim,
    bedWaitMinutes: legacySim,
    uncertain: false,
  };

  // v0.1 exacto para las dos primeras siestas (sin cambios en esos grupos).
  if (i < 2) return baseResult;

  const model = fitBedtimeLogistic(past, day);
  if (!model) return baseResult;

  const probabilityBedtime = predictBedtimeProbability(model, { clock, previous, total });
  const kind: 'NAP' | 'BED_TIME' =
    probabilityBedtime >= BEDTIME_THRESHOLD ? 'BED_TIME' : 'NAP';
  const napGaps = near.filter((r) => r.kind === 'NAP').map((r) => r.gap);
  const bedGaps = near.filter((r) => r.kind === 'BED_TIME').map((r) => r.gap);
  const napWaitMinutes = napGaps.length > 0 ? medianNumber(napGaps) : legacySim;
  const bedNear = bedGaps.length > 0 ? medianNumber(bedGaps) : legacySim;
  const bedClock =
    nights.length > 0 ? Math.max(0, medianNumber(nights.slice(-14)) - clock) : legacySim;
  const bedWaitMinutes = (bedNear + bedClock) / 2;
  const chosenWait = kind === 'BED_TIME' ? bedWaitMinutes : napWaitMinutes;

  return {
    estimates: { ...legacyEstimates, similares: chosenWait },
    kind,
    neighborCount: near.length,
    estimatedDurationMin,
    probabilityBedtime,
    napWaitMinutes,
    bedWaitMinutes,
    uncertain: probabilityBedtime >= UNCERTAIN_LOW && probabilityBedtime < UNCERTAIN_HIGH,
  };
}
