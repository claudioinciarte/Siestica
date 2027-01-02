import {
  ChildProfile,
  ConflictOption,
  DaySchedulePlan,
  Forecast,
  HoyProjection,
  ScheduledNapSlot,
  SleepEvent,
  SleepEventKind,
} from './types';
import {
  computeAwakeMinutes,
  computeNapNetSeconds,
  computeTotalPauseSeconds,
  formatHMClock,
  formatLocalDate,
  formatLocalHHMM,
  formatMinutesEs,
  getLocalMinutesOfDay,
  shiftIsoMinutes,
  validateEventInput,
} from './time';
import {
  MODEL_VERSION,
  PredictorSample,
  buildSamplesFromEvents,
  calendarDaysDiff,
  isoWallDate,
  isoWallMinutes,
  predictFromSamples,
} from './predictor';

import { initialForecast, initialWakeRange, initialGap, initialNapCount, napDurationByOrdinal, eveningFit, EVENING_MODEL_VERSION } from './coldStart';

export const FICTIONAL_DATE = '2027-01-15';

/**
 * Plantilla de respaldo usada únicamente cuando `child.hasEnoughHistory` es `true`
 * pero en un test aislado no se inyectaron días históricos previos.
 * En ejecución normal, `predictFromSamples` calcula las horas desde las muestras de 42 días.
 */
const FALLBACK_NAP_TEMPLATE: Array<{ wakeMin: number; durationMin: number }> = [
  { wakeMin: 150, durationMin: 55 },
  { wakeMin: 160, durationMin: 55 },
  { wakeMin: 165, durationMin: 40 },
];
const FALLBACK_BEDTIME_AFTER_3_MIN = 175;
const FALLBACK_BEDTIME_AFTER_2_MIN = 205;
const LATEST_PREDICTED_NAP_START_MIN = 18 * 60 + 30;

export function ordinalNapLabel(index: number): string {
  switch (index) {
    case 1:
      return 'Primera siesta';
    case 2:
      return 'Segunda siesta';
    case 3:
      return 'Tercera siesta';
    case 4:
      return 'Cuarta siesta';
    default:
      return `${index}.ª siesta`;
  }
}

export function sortEvents(events: SleepEvent[]): SleepEvent[] {
  return [...events].sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt));
}

export function filterEventsForLocalDate(
  events: SleepEvent[],
  localDate: string
): SleepEvent[] {
  return sortEvents(
    events.filter((e) => (e.localDate || isoWallDate(e.startedAt)) === localDate)
  );
}

export function getActiveNap(events: SleepEvent[]): SleepEvent | null {
  return events.find((e) => e.kind === 'NAP' && e.endedAt === null) ?? null;
}

export function getLastWakeAnchor(events: SleepEvent[]): SleepEvent | null {
  const sorted = sortEvents(events);
  let anchor: SleepEvent | null = null;
  for (const e of sorted) {
    if (e.kind === 'WOKE_UP' || (e.kind === 'NAP' && e.endedAt !== null)) {
      anchor = e;
    }
  }
  return anchor;
}

function summarizeCompletedNapsState(dayEvents: SleepEvent[]): {
  completedCount: number;
  lastNapNetMin: number;
  totalNapNetMin: number;
} {
  const completedNaps = dayEvents.filter((e) => e.kind === 'NAP' && e.endedAt !== null);
  let lastNapNetMin = 0;
  let totalNapNetMin = 0;
  for (const nap of completedNaps) {
    const endMs = Date.parse(nap.endedAt!);
    const netMin = computeNapNetSeconds(nap, endMs) / 60;
    lastNapNetMin = netMin;
    totalNapNetMin += netMin;
  }
  return {
    completedCount: completedNaps.length,
    lastNapNetMin,
    totalNapNetMin,
  };
}

/**
 * Calcula la siguiente previsión del día activo usando el motor `similares` (equivalente a `siestica.py`)
 * cuando existen muestras en los 42 días previos.
 */
export function computeDemoForecast(
  child: ChildProfile,
  allEvents: SleepEvent[],
  explicitActiveDate?: string
): Forecast | null {
  const sortedAll = sortEvents(allEvents);
  if (sortedAll.length === 0) return null;

  const activeDate =
    explicitActiveDate ??
    sortedAll[sortedAll.length - 1].localDate ??
    FICTIONAL_DATE;
  const dayEvents = filterEventsForLocalDate(sortedAll, activeDate);
  const lastWake = getLastWakeAnchor(dayEvents);
  if (!lastWake) return null;

  const anchorIso = lastWake.endedAt ?? lastWake.startedAt;
  const { completedCount, lastNapNetMin, totalNapNetMin } =
    summarizeCompletedNapsState(dayEvents);

  if (child.id !== 'child-luna' && completedCount >= 2 && !getActiveNap(dayEvents) && !dayEvents.some(e=>e.kind === 'BED_TIME')) {
    const evening = eveningFit(child,sortedAll,activeDate,Date.parse(anchorIso),anchorIso,completedCount);
    if (evening) return {...evening,id:`evening-${child.id}-${lastWake.id}`,childId:child.id,anchorEventId:lastWake.id,modelVersion:EVENING_MODEL_VERSION};
  }

  const { samples } = buildSamplesFromEvents(sortedAll);
  const pastSamples = samples.filter((s) => {
    const diff = calendarDaysDiff(activeDate, s.day);
    return diff > 0 && diff <= 42;
  });
  // Product gate, not a clinically validated cutoff: up to two complete previous days
  // use the separate age/observation estimate, never modify the frozen v0.2 predictor.
  const pastDays = new Set(pastSamples.map(s => s.day)).size;
  if (pastDays < 3 && child.id !== 'child-luna' && initialWakeRange(child.birthDate, activeDate)) {
    if (getActiveNap(dayEvents) || dayEvents.some(e => e.kind === 'BED_TIME')) return null;
    return initialForecast(child, sortedAll, lastWake, activeDate);
  }

  if (pastSamples.length > 0) {
    const pred = predictFromSamples(
      samples,
      activeDate,
      completedCount,
      isoWallMinutes(anchorIso),
      lastNapNetMin,
      totalNapNetMin
    );
    const roundedWait = Math.round(pred.estimates.similares);
    const targetAt = shiftIsoMinutes(anchorIso, roundedWait, child.timezone);
    let alternativeKind: 'NAP' | 'BED_TIME' | undefined;
    let alternativeGapMinutes: number | undefined;
    let alternativeTargetAt: string | undefined;
    if (pred.uncertain && completedCount >= 2) {
      alternativeKind = pred.kind === 'BED_TIME' ? 'NAP' : 'BED_TIME';
      alternativeGapMinutes =
        alternativeKind === 'NAP' ? pred.napWaitMinutes : pred.bedWaitMinutes;
      alternativeTargetAt = shiftIsoMinutes(
        anchorIso,
        Math.round(alternativeGapMinutes),
        child.timezone
      );
    }
    const lowSampleNote =
      pred.neighborCount < 5 ? ' · Estimación inicial con pocos ejemplos' : '';
    const probabilityNote =
      completedCount >= 2
        ? ` · Probabilidad de noche ${Math.round(pred.probabilityBedtime * 100)} %`
        : '';
    const uncertaintyNote = alternativeKind
      ? ' · Duda entre siesta y noche: se muestran ambas franjas'
      : '';

    return {
      id: `fc-${child.id}-${activeDate}-${completedCount}`,
      childId: child.id,
      anchorEventId: lastWake.id,
      predictedKind: pred.kind,
      targetAt,
      gapMinutes: pred.estimates.similares,
      neighborCount: pred.neighborCount,
      modelVersion: MODEL_VERSION,
      probabilityBedtime: completedCount >= 2 ? pred.probabilityBedtime : undefined,
      alternativeKind,
      alternativeTargetAt,
      alternativeGapMinutes,
      reason: `Motor v0.2 · ${pred.neighborCount} situaciones cercanas en 42 días${probabilityNote}${uncertaintyNote}${lowSampleNote}.`,
    };
  }

  // Only the explicit fictional demo profile may use the old template.
  if (!child.hasEnoughHistory || child.id !== 'child-luna') {
    return null;
  }

  if (completedCount < FALLBACK_NAP_TEMPLATE.length) {
    const slot = FALLBACK_NAP_TEMPLATE[completedCount];
    const candidateStart = shiftIsoMinutes(anchorIso, slot.wakeMin, child.timezone);
    const candidateMin = getLocalMinutesOfDay(candidateStart, child.timezone);
    if (completedCount < 2 || candidateMin < LATEST_PREDICTED_NAP_START_MIN) {
      return {
        id: `fc-${child.id}-n${completedCount + 1}`,
        childId: child.id,
        anchorEventId: lastWake.id,
        predictedKind: 'NAP',
        targetAt: candidateStart,
        gapMinutes: slot.wakeMin,
        modelVersion: 'fallback-template',
        reason: 'Ventana orientativa de referencia (datos ficticios).',
      };
    }
  }

  const wakeToBed =
    completedCount >= 3 ? FALLBACK_BEDTIME_AFTER_3_MIN : FALLBACK_BEDTIME_AFTER_2_MIN;
  return {
    id: `fc-${child.id}-bed`,
    childId: child.id,
    anchorEventId: lastWake.id,
    predictedKind: 'BED_TIME',
    targetAt: shiftIsoMinutes(anchorIso, wakeToBed, child.timezone),
    gapMinutes: wakeToBed,
    modelVersion: 'fallback-template',
    reason: 'Inicio nocturno orientativo tras las siestas del día.',
  };
}

export function computeDayPlan(params: {
  child: ChildProfile;
  allEvents?: SleepEvent[];
  todayEvents: SleepEvent[];
  forecast: Forecast | null;
  nowMs: number;
  activeDate: string;
}): DaySchedulePlan {
  const { child, todayEvents, forecast, nowMs, activeDate } = params;
  const allEvents = params.allEvents ?? todayEvents;
  const wakeEvent = todayEvents.find((e) => e.kind === 'WOKE_UP') ?? null;
  const bedtimeEvent = [...todayEvents].reverse().find((e) => e.kind === 'BED_TIME') ?? null;

  if (!wakeEvent) {
    return {
      wakeIso: null,
      wakeEvent: null,
      bedtimeIso: bedtimeEvent?.startedAt ?? null,
      bedtimeEvent,
      bedtimeIsPredicted: false,
      naps: [],
    };
  }

  const { samples } = buildSamplesFromEvents(allEvents);
  const pastSamples: PredictorSample[] = samples.filter((s) => {
    const diff = calendarDaysDiff(activeDate, s.day);
    return diff > 0 && diff <= 42;
  });
  const provisional = child.id !== 'child-luna' && new Set(pastSamples.map(s => s.day)).size < 3 && Boolean(initialWakeRange(child.birthDate, activeDate));
  const useSimilaresChain = pastSamples.length > 0 && !provisional;

  const recordedNaps = todayEvents.filter((e) => e.kind === 'NAP');
  const knownAnchor = getLastWakeAnchor(todayEvents);
  const observationCutoff = Math.min(nowMs, Date.parse(knownAnchor?.endedAt ?? knownAnchor?.startedAt ?? wakeEvent.startedAt));
  const durationFor = (index: number, fallback: number) => child.id === 'child-luna' ? fallback : napDurationByOrdinal(child, allEvents, activeDate, observationCutoff, index, fallback);
  const slots: ScheduledNapSlot[] = [];
  let cursorWakeIso = wakeEvent.endedAt ?? wakeEvent.startedAt;
  let simPrevMin = 0;
  let simTotalMin = 0;

  for (let i = 0; i < recordedNaps.length; i += 1) {
    const nap = recordedNaps[i];
    const idx = i + 1;
    if (nap.endedAt !== null) {
      const netMin = computeNapNetSeconds(nap, Date.parse(nap.endedAt)) / 60;
      slots.push({
        id: nap.id,
        index: idx,
        label: ordinalNapLabel(idx),
        startIso: nap.startedAt,
        endIso: nap.endedAt,
        status: 'completed',
        event: nap,
      });
      cursorWakeIso = nap.endedAt;
      simPrevMin = netMin;
      simTotalMin += netMin;
    } else {
      const isPaused = nap.pauses.some((p) => p.endedAt === null);
      let estDurationMin =
        FALLBACK_NAP_TEMPLATE[Math.min(i, FALLBACK_NAP_TEMPLATE.length - 1)].durationMin;
      if (useSimilaresChain) {
        try {
          const pred = predictFromSamples(
            pastSamples,
            activeDate,
            i,
            isoWallMinutes(cursorWakeIso),
            simPrevMin,
            simTotalMin
          );
          estDurationMin = pred.estimatedDurationMin;
        } catch {
          // Conservar duración de respaldo
        }
      }
      estDurationMin = durationFor(idx, provisional ? (idx >= 3 ? 30 : 45) : estDurationMin);
      const pauseMin = Math.round(computeTotalPauseSeconds(nap.pauses, nowMs) / 60);
      const expectedEnd = shiftIsoMinutes(
        nap.startedAt,
        estDurationMin + pauseMin,
        child.timezone
      );
      const minActiveEnd = shiftIsoMinutes(new Date(nowMs).toISOString(), 5, child.timezone);
      const projectedEndIso =
        Date.parse(expectedEnd) >= Date.parse(minActiveEnd) ? expectedEnd : minActiveEnd;

      slots.push({
        id: nap.id,
        index: idx,
        label: ordinalNapLabel(idx),
        startIso: nap.startedAt,
        endIso: projectedEndIso,
        status: isPaused ? 'paused' : 'active',
        event: nap,
      });
      cursorWakeIso = projectedEndIso;
      simPrevMin = estDurationMin;
      simTotalMin += estDurationMin;
    }
  }

  if (bedtimeEvent) {
    return {
      wakeIso: wakeEvent.startedAt,
      wakeEvent,
      bedtimeIso: bedtimeEvent.startedAt,
      bedtimeEvent,
      bedtimeIsPredicted: false,
      naps: slots,
    };
  }

  const addEvening = (decision: Pick<Forecast,'predictedKind'|'targetAt'|'eveningPlan'> | null) => {
    if (!decision?.eveningPlan) return null;
    if (decision.predictedKind === 'NAP') {
      const index = slots.length+1;
      slots.push({id:`evening-nap-${index}`,index,label:ordinalNapLabel(index),status:'predicted',startIso:decision.targetAt,endIso:new Date(Date.parse(decision.targetAt)+(decision.eveningPlan.napDurationMinutes ?? 30)*60000).toISOString()});
    }
    return decision.eveningPlan.bedtimeAt;
  };
  if (forecast?.eveningPlan) {
    const bed = addEvening(forecast);
    return {wakeIso:wakeEvent.startedAt,wakeEvent,bedtimeIso:bed,bedtimeEvent:null,bedtimeIsPredicted:bed !== null,naps:slots};
  }

  if (provisional || forecast?.initialWindow) {
    const planCount = initialNapCount(child, allEvents, activeDate, observationCutoff);
    // Under 3 months do not assume a daily rhythm: only the next rest.
    const maxNaps = planCount ?? (slots.length + 1);
    const addMinutes = (iso: string, minutes: number) => new Date(Date.parse(iso) + minutes*60000).toISOString();
    let nextBed: string | null = null;
    let first = !recordedNaps.some(n => n.endedAt === null);
    while (slots.length < maxNaps || slots.length >= 2) {
      const evening = eveningFit(child,allEvents,activeDate,observationCutoff,cursorWakeIso,slots.length);
      if (evening) { nextBed = addEvening(evening); break; }
      if (slots.length >= maxNaps) break;
      const index = slots.length+1;
      const gap = initialGap(child, allEvents, activeDate, observationCutoff, index);
      if (!gap) break;
      const startIso = first && forecast?.initialWindow ? forecast.targetAt : addMinutes(cursorWakeIso, gap.minutes);
      if (planCount !== null && ((first && forecast?.predictedKind === 'BED_TIME') || (index >= 3 && getLocalMinutesOfDay(startIso, child.timezone) >= LATEST_PREDICTED_NAP_START_MIN))) { nextBed = startIso; break; }
      first = false;
      const endIso = addMinutes(startIso, durationFor(index,index >= 3 ? 30 : 45));
      slots.push({id:`initial-nap-${index}`, index, label:ordinalNapLabel(index), startIso, endIso, status:'predicted'});
      cursorWakeIso = endIso;
    }
    if (planCount !== null && !nextBed) {
      const gap = initialGap(child, allEvents, activeDate, observationCutoff, slots.length+1);
      nextBed = forecast?.initialWindow && forecast.predictedKind === 'BED_TIME' && first ? forecast.targetAt : gap ? addMinutes(cursorWakeIso,gap.minutes) : null;
    }
    return {wakeIso:wakeEvent.startedAt, wakeEvent, bedtimeIso:nextBed, bedtimeEvent:null, bedtimeIsPredicted:nextBed !== null, naps:slots};
  }

  if (!useSimilaresChain && (!child.hasEnoughHistory || child.id !== 'child-luna')) {
    return {
      wakeIso: wakeEvent.startedAt,
      wakeEvent,
      bedtimeIso: null,
      bedtimeEvent: null,
      bedtimeIsPredicted: false,
      naps: slots,
    };
  }

  const hasOpenNap = recordedNaps.some((n) => n.endedAt === null);

  if (useSimilaresChain) {
    let firstStep = !hasOpenNap;
    let predictedBedIso: string | null = null;
    const MAX_TOTAL_NAPS = 4;

    for (let step = 0; step < 5; step += 1) {
      const i = slots.length;
      const evening = child.id !== 'child-luna' && (!firstStep || !forecast || forecast.eveningPlan) ? eveningFit(child,allEvents,activeDate,observationCutoff,cursorWakeIso,i) : null;
      if (evening) { predictedBedIso = addEvening(evening); break; }
      const pred = predictFromSamples(
        pastSamples,
        activeDate,
        i,
        isoWallMinutes(cursorWakeIso),
        simPrevMin,
        simTotalMin
      );

      if (pred.kind === 'BED_TIME' || i >= MAX_TOTAL_NAPS) {
        const bedTarget =
          firstStep && forecast && forecast.predictedKind === 'BED_TIME'
            ? forecast.targetAt
            : shiftIsoMinutes(
                cursorWakeIso,
                Math.round(pred.estimates.similares),
                child.timezone
              );
        predictedBedIso = bedTarget;
        break;
      }

      const startIso =
        firstStep && forecast && forecast.predictedKind === 'NAP'
          ? forecast.targetAt
          : shiftIsoMinutes(
              cursorWakeIso,
              Math.round(pred.estimates.similares),
              child.timezone
            );
      firstStep = false;

      const startLocalMin = getLocalMinutesOfDay(startIso, child.timezone);
      if (i >= 2 && startLocalMin >= LATEST_PREDICTED_NAP_START_MIN) {
        predictedBedIso = shiftIsoMinutes(cursorWakeIso, 180, child.timezone);
        break;
      }

      const dur = durationFor(i+1, Math.max(25, pred.estimatedDurationMin));
      const endIso = shiftIsoMinutes(startIso, dur, child.timezone);
      const displayIdx = i + 1;
      slots.push({
        id: `pred-nap-${displayIdx}`,
        index: displayIdx,
        label: ordinalNapLabel(displayIdx),
        startIso,
        endIso,
        status: 'predicted',
      });

      cursorWakeIso = endIso;
      simPrevMin = dur;
      simTotalMin += dur;
    }

    if (!predictedBedIso) {
      predictedBedIso = shiftIsoMinutes(cursorWakeIso, 175, child.timezone);
    }

    return {
      wakeIso: wakeEvent.startedAt,
      wakeEvent,
      bedtimeIso: predictedBedIso,
      bedtimeEvent: null,
      bedtimeIsPredicted: true,
      naps: slots,
    };
  }

  // Cadena de respaldo cuando no hay días históricos previos en memoria
  let nextSlotZeroIdx = slots.length;
  let firstPredicted = !hasOpenNap;

  while (nextSlotZeroIdx < FALLBACK_NAP_TEMPLATE.length) {
    const tmpl = FALLBACK_NAP_TEMPLATE[nextSlotZeroIdx];
    const startIso =
      firstPredicted && forecast && forecast.predictedKind === 'NAP'
        ? forecast.targetAt
        : shiftIsoMinutes(cursorWakeIso, tmpl.wakeMin, child.timezone);

    firstPredicted = false;
    const startLocalMin = getLocalMinutesOfDay(startIso, child.timezone);
    if (nextSlotZeroIdx >= 2 && startLocalMin >= LATEST_PREDICTED_NAP_START_MIN) {
      break;
    }

    const endIso = shiftIsoMinutes(startIso, tmpl.durationMin, child.timezone);
    const displayIdx = nextSlotZeroIdx + 1;
    slots.push({
      id: `pred-nap-${displayIdx}`,
      index: displayIdx,
      label: ordinalNapLabel(displayIdx),
      startIso,
      endIso,
      status: 'predicted',
    });
    cursorWakeIso = endIso;
    nextSlotZeroIdx += 1;
  }

  const totalNapsPlanned = slots.length;
  const bedtimeIso =
    !hasOpenNap &&
    forecast &&
    forecast.predictedKind === 'BED_TIME' &&
    Date.parse(forecast.targetAt) > Date.parse(cursorWakeIso)
      ? forecast.targetAt
      : shiftIsoMinutes(
          cursorWakeIso,
          totalNapsPlanned >= 3
            ? FALLBACK_BEDTIME_AFTER_3_MIN
            : FALLBACK_BEDTIME_AFTER_2_MIN,
          child.timezone
        );

  return {
    wakeIso: wakeEvent.startedAt,
    wakeEvent,
    bedtimeIso,
    bedtimeEvent: null,
    bedtimeIsPredicted: true,
    naps: slots,
  };
}

export function deriveHoyProjection(params: {
  child: ChildProfile;
  events: SleepEvent[];
  forecast: Forecast | null;
  nowMs: number;
  activeDate?: string;
  conflict?: ConflictOption[] | null;
}): HoyProjection {
  const { child, nowMs } = params;
  const allEvents = sortEvents(params.events);
  const activeDate =
    params.activeDate ?? formatLocalDate(new Date(nowMs).toISOString(), child.timezone);
  const todayEvents = filterEventsForLocalDate(allEvents, activeDate);

  const completedNapsCount = todayEvents.filter(
    (e) => e.kind === 'NAP' && e.endedAt !== null
  ).length;
  const lastWake = getLastWakeAnchor(todayEvents);
  const lastWakeIso = lastWake ? lastWake.endedAt ?? lastWake.startedAt : null;
  const awakeMinutes = lastWakeIso ? computeAwakeMinutes(lastWakeIso, nowMs) : null;
  const activeNap = getActiveNap(todayEvents);
  const activePause = activeNap?.pauses.find((p) => p.endedAt === null) ?? null;

  // Si hay muestras históricas reales en los 42 días previos, calcular la previsión para `activeDate`
  const computedFromHistory = computeDemoForecast(child, allEvents, activeDate);
  const forecastMatchesToday =
    params.forecast?.anchorEventId != null && !params.forecast.initialWindow &&
    todayEvents.some((e) => e.id === params.forecast!.anchorEventId);
  const effectiveForecast = computedFromHistory?.initialWindow ? computedFromHistory : forecastMatchesToday
    ? params.forecast
    : computedFromHistory ?? (todayEvents.length > 0 && !params.forecast?.initialWindow ? params.forecast : null);

  const dayPlan = computeDayPlan({
    child,
    allEvents,
    todayEvents,
    forecast: effectiveForecast,
    nowMs,
    activeDate,
  });

  if (params.conflict && params.conflict.length >= 2) {
    const netSeconds = activeNap ? computeNapNetSeconds(activeNap, nowMs) : 0;
    const pauseSeconds = activeNap ? computeTotalPauseSeconds(activeNap.pauses, nowMs) : 0;
    return {
      state: 'conflict',
      title: 'Dos horas de fin guardadas',
      subtitle: 'Revisa ambas horas y confirma cuál debe conservarse.',
      headline: 'Revisar',
      nextSleepLabel: 'Conflicto de fin',
      centerSubtext: 'Elige una hora',
      primaryAction: 'resolve_conflict',
      lastWakeIso,
      awakeMinutes,
      activeNap,
      activePause,
      netSeconds,
      pauseSeconds,
      forecast: effectiveForecast,
      deltaMinutes: null,
      todayEvents,
      conflictOptions: params.conflict,
      completedNapsCount,
      dayPlan,
    };
  }

  if (activeNap) {
    const netSeconds = computeNapNetSeconds(activeNap, nowMs);
    const pauseSeconds = computeTotalPauseSeconds(activeNap.pauses, nowMs);
    const hm = formatHMClock(netSeconds);
    const currentNapLabel = ordinalNapLabel(completedNapsCount + 1);
    const pauseMin = Math.floor(pauseSeconds / 60);

    if (activePause) {
      return {
        state: 'paused',
        title: `${currentNapLabel} · En pausa`,
        subtitle: `Pausa acumulada: ${formatHMClock(pauseSeconds)}`,
        headline: hm,
        nextSleepLabel: currentNapLabel,
        centerSubtext: pauseMin > 0 ? `En pausa · ${formatMinutesEs(pauseMin)}` : 'En pausa',
        primaryAction: 'resume_nap',
        lastWakeIso,
        awakeMinutes,
        activeNap,
        activePause,
        netSeconds,
        pauseSeconds,
        forecast: effectiveForecast,
        deltaMinutes: null,
        todayEvents,
        conflictOptions: null,
        completedNapsCount,
        dayPlan,
      };
    }
    return {
      state: 'sleeping',
      title: `${currentNapLabel} · En curso`,
      subtitle: `Empezó a las ${formatLocalHHMM(activeNap.startedAt, child.timezone)}`,
      headline: hm,
      nextSleepLabel: currentNapLabel,
      centerSubtext: `En curso · ${formatLocalHHMM(activeNap.startedAt, child.timezone)}`,
      primaryAction: 'finish_nap',
      lastWakeIso,
      awakeMinutes,
      activeNap,
      activePause: null,
      netSeconds,
      pauseSeconds,
      forecast: effectiveForecast,
      deltaMinutes: null,
      todayEvents,
      conflictOptions: null,
      completedNapsCount,
      dayPlan,
    };
  }

  const lastEvent = todayEvents[todayEvents.length - 1] ?? null;
  if (lastEvent && (lastEvent.kind === 'BED_TIME' || lastEvent.kind === 'NIGHT_WAKING')) {
    const bedTime = [...todayEvents].reverse().find((e) => e.kind === 'BED_TIME');
    const bedStr = bedTime ? formatLocalHHMM(bedTime.startedAt, child.timezone) : 'Noche';
    return {
      state: 'night',
      title: 'Descanso nocturno',
      subtitle: bedTime
        ? `Inicio nocturno a las ${bedStr}`
        : 'Puedes registrar un despertar nocturno o iniciar el día.',
      headline: bedStr,
      nextSleepLabel: 'Descanso nocturno',
      centerSubtext: 'Dormido',
      primaryAction: 'register_night_waking',
      lastWakeIso,
      awakeMinutes,
      activeNap: null,
      activePause: null,
      netSeconds: 0,
      pauseSeconds: 0,
      forecast: null,
      deltaMinutes: null,
      todayEvents,
      conflictOptions: null,
      completedNapsCount,
      dayPlan,
    };
  }

  const hasMorningWake = todayEvents.some((e) => e.kind === 'WOKE_UP');
  if (!hasMorningWake) {
    return {
      state: 'no_morning_wake',
      title: '¿A qué hora se despertó?',
      subtitle: 'Registra el despertar de la mañana para empezar el día.',
      headline: '--:--',
      nextSleepLabel: 'Inicio del día',
      centerSubtext: 'Registra el despertar',
      primaryAction: 'register_wake',
      lastWakeIso: null,
      awakeMinutes: null,
      activeNap: null,
      activePause: null,
      netSeconds: 0,
      pauseSeconds: 0,
      forecast: null,
      deltaMinutes: null,
      todayEvents,
      conflictOptions: null,
      completedNapsCount,
      dayPlan,
    };
  }

  if (!effectiveForecast) {
    return {
      state: 'learning',
      title: 'Estamos aprendiendo su ritmo',
      subtitle:
        'Puedes registrar siestas y despertares normalmente mientras reunimos días completos.',
      headline: awakeMinutes !== null ? formatMinutesEs(awakeMinutes) : 'Sin datos',
      nextSleepLabel: 'Tiempo despierto',
      centerSubtext: 'Aprendiendo su ritmo',
      primaryAction: 'start_nap',
      lastWakeIso,
      awakeMinutes,
      activeNap: null,
      activePause: null,
      netSeconds: 0,
      pauseSeconds: 0,
      forecast: null,
      deltaMinutes: null,
      todayEvents,
      conflictOptions: null,
      completedNapsCount,
      dayPlan,
    };
  }

  const targetMs = Date.parse(effectiveForecast.targetAt);
  const deltaMinutes = Math.round((targetMs - nowMs) / 60000);
  const targetLabel = formatLocalHHMM(effectiveForecast.targetAt, child.timezone);
  const nextLabel =
    effectiveForecast.alternativeKind && effectiveForecast.alternativeTargetAt
      ? 'Siesta o noche'
      : effectiveForecast.predictedKind === 'BED_TIME'
      ? 'Hora de dormir'
      : ordinalNapLabel(completedNapsCount + 1);

  if (effectiveForecast.initialWindow) {
    return {
      state: 'awake', title: 'Próximo descanso orientativo', subtitle: effectiveForecast.reason,
      headline: targetLabel, nextSleepLabel: effectiveForecast.predictedKind === 'BED_TIME' ? 'Inicio nocturno' : ordinalNapLabel(completedNapsCount+1), centerSubtext: effectiveForecast.eveningPlan ? 'Ajuste de tarde' : 'Estimación inicial',
      primaryAction: 'start_nap', lastWakeIso, awakeMinutes, activeNap: null, activePause: null,
      netSeconds: 0, pauseSeconds: 0, forecast: effectiveForecast, deltaMinutes,
      todayEvents, conflictOptions: null, completedNapsCount, dayPlan,
    };
  }

  if (nowMs > targetMs) {
    const overdueMin = Math.max(1, Math.round((nowMs - targetMs) / 60000));
    return {
      state: 'overdue',
      title: `${nextLabel} · Hace ${formatMinutesEs(overdueMin)}`,
      subtitle: `Prevista a las ${targetLabel}`,
      headline: targetLabel,
      nextSleepLabel: nextLabel,
      centerSubtext: `Hace ${formatMinutesEs(overdueMin)}`,
      primaryAction: 'register_nap',
      lastWakeIso,
      awakeMinutes,
      activeNap: null,
      activePause: null,
      netSeconds: 0,
      pauseSeconds: 0,
      forecast: effectiveForecast,
      deltaMinutes,
      todayEvents,
      conflictOptions: null,
      completedNapsCount,
      dayPlan,
    };
  }

  const countdownText =
    deltaMinutes <= 0 ? 'Ahora' : `Faltan ${formatMinutesEs(deltaMinutes)}`;

  return {
    state: 'awake',
    title: `${nextLabel} · ${targetLabel} · ${countdownText}`,
    subtitle: effectiveForecast.reason,
    headline: targetLabel,
    nextSleepLabel: nextLabel,
    centerSubtext: countdownText,
    primaryAction: 'start_nap',
    lastWakeIso,
    awakeMinutes,
    activeNap: null,
    activePause: null,
    netSeconds: 0,
    pauseSeconds: 0,
    forecast: effectiveForecast,
    deltaMinutes,
    todayEvents,
    conflictOptions: null,
    completedNapsCount,
    dayPlan,
  };
}

export function createEventId(prefix = 'evt'): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

export function recordWakeUp(
  events: SleepEvent[],
  child: ChildProfile,
  atIso: string,
  localDate: string
): { events: SleepEvent[]; error?: string } {
  const dayEvents = filterEventsForLocalDate(events, localDate);
  const newEvent: SleepEvent = {
    id: createEventId('wake'),
    childId: child.id,
    kind: 'WOKE_UP',
    startedAt: atIso,
    endedAt: atIso,
    localDate,
    timezone: child.timezone,
    pauses: [],
  };
  const check = validateEventInput({
    kind: 'WOKE_UP',
    startedAt: atIso,
    endedAt: atIso,
    existingEvents: dayEvents,
  });
  if (!check.valid) return { events, error: check.errors[0] };
  return { events: sortEvents([...events, newEvent]) };
}

export function startNap(
  events: SleepEvent[],
  child: ChildProfile,
  atIso: string,
  localDate: string
): { events: SleepEvent[]; nap?: SleepEvent; error?: string } {
  if (getActiveNap(events)) {
    return { events, error: 'Ya hay una siesta activa para este niño.' };
  }
  const nap: SleepEvent = {
    id: createEventId('nap'),
    childId: child.id,
    kind: 'NAP',
    startedAt: atIso,
    endedAt: null,
    localDate,
    timezone: child.timezone,
    pauses: [],
  };
  return { events: sortEvents([...events, nap]), nap };
}

export function pauseNap(
  events: SleepEvent[],
  atIso: string
): { events: SleepEvent[]; error?: string } {
  const active = getActiveNap(events);
  if (!active) return { events, error: 'No hay ninguna siesta en curso.' };
  if (active.pauses.some((p) => p.endedAt === null)) {
    return { events, error: 'La siesta ya está en pausa.' };
  }
  if (Date.parse(atIso) < Date.parse(active.startedAt)) {
    return { events, error: 'La pausa no puede empezar antes de la siesta.' };
  }
  const updated: SleepEvent = {
    ...active,
    pauses: [...active.pauses, { id: createEventId('pause'), startedAt: atIso, endedAt: null }],
  };
  return { events: sortEvents(events.map((e) => (e.id === active.id ? updated : e))) };
}

export function resumeNap(
  events: SleepEvent[],
  atIso: string
): { events: SleepEvent[]; error?: string } {
  const active = getActiveNap(events);
  if (!active) return { events, error: 'No hay ninguna siesta en curso.' };
  const openPause = active.pauses.find((p) => p.endedAt === null);
  if (!openPause) return { events, error: 'La siesta no está en pausa.' };
  if (Date.parse(atIso) <= Date.parse(openPause.startedAt)) {
    return { events, error: 'La reanudación debe ser posterior al inicio de la pausa.' };
  }
  const updated: SleepEvent = {
    ...active,
    pauses: active.pauses.map((p) => (p.id === openPause.id ? { ...p, endedAt: atIso } : p)),
  };
  return { events: sortEvents(events.map((e) => (e.id === active.id ? updated : e))) };
}

export function finishNap(
  events: SleepEvent[],
  atIso: string
): { events: SleepEvent[]; finished?: SleepEvent; netSeconds?: number; error?: string } {
  const active = getActiveNap(events);
  if (!active) return { events, error: 'No hay ninguna siesta en curso.' };

  const closedPauses = active.pauses.map((p) =>
    p.endedAt === null ? { ...p, endedAt: atIso } : p
  );
  const dayEvents = filterEventsForLocalDate(events, active.localDate);
  const check = validateEventInput({
    id: active.id,
    kind: 'NAP',
    startedAt: active.startedAt,
    endedAt: atIso,
    pauses: closedPauses,
    existingEvents: dayEvents,
  });
  if (!check.valid) return { events, error: check.errors[0] };

  const finished: SleepEvent = {
    ...active,
    endedAt: atIso,
    pauses: closedPauses,
  };
  return {
    events: sortEvents(events.map((e) => (e.id === active.id ? finished : e))),
    finished,
    netSeconds: check.netSeconds ?? computeNapNetSeconds(finished, Date.parse(atIso)),
  };
}

export function recordInstantEvent(
  events: SleepEvent[],
  child: ChildProfile,
  kind: Extract<SleepEventKind, 'BED_TIME' | 'NIGHT_WAKING'>,
  atIso: string,
  localDate: string
): SleepEvent[] {
  const newEvent: SleepEvent = {
    id: createEventId(kind === 'BED_TIME' ? 'bed' : 'nwake'),
    childId: child.id,
    kind,
    startedAt: atIso,
    endedAt: atIso,
    localDate,
    timezone: child.timezone,
    pauses: [],
  };
  return sortEvents([...events, newEvent]);
}

export function upsertEvent(
  events: SleepEvent[],
  event: SleepEvent
): { events: SleepEvent[]; warnings: string[]; error?: string } {
  const dayEvents = filterEventsForLocalDate(events, event.localDate);
  const check = validateEventInput({
    id: event.id,
    kind: event.kind,
    startedAt: event.startedAt,
    endedAt: event.endedAt,
    pauses: event.pauses,
    existingEvents: dayEvents,
  });
  if (!check.valid) {
    return { events, warnings: check.warnings, error: check.errors[0] };
  }
  const exists = events.some((e) => e.id === event.id);
  const next = exists
    ? events.map((e) => (e.id === event.id ? event : e))
    : [...events, event];
  return { events: sortEvents(next), warnings: check.warnings };
}

export function deleteEventById(events: SleepEvent[], eventId: string): SleepEvent[] {
  return sortEvents(events.filter((e) => e.id !== eventId));
}
