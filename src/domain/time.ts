import { NapPause, SleepEvent, SleepEventKind } from './types';

export function computeTotalPauseSeconds(pauses: NapPause[], nowMs: number): number {
  let totalMs = 0;
  for (const pause of pauses) {
    const startMs = Date.parse(pause.startedAt);
    const endMs = pause.endedAt ? Date.parse(pause.endedAt) : nowMs;
    if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs) {
      totalMs += endMs - startMs;
    }
  }
  return Math.max(0, Math.round(totalMs / 1000));
}

export function computeNapNetSeconds(event: SleepEvent, nowMs: number): number {
  if (event.kind !== 'NAP') return 0;
  const startMs = Date.parse(event.startedAt);
  const endMs = event.endedAt ? Date.parse(event.endedAt) : nowMs;
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
    return 0;
  }
  const grossSeconds = Math.round((endMs - startMs) / 1000);
  // Regla docs/04-datos.md: restar pausas detalladas o importedPauseSec, nunca las dos.
  const pauseSeconds =
    event.pauses.length > 0
      ? computeTotalPauseSeconds(event.pauses, endMs)
      : Math.max(0, Math.round(event.importedPauseSec ?? 0));
  return Math.max(0, grossSeconds - pauseSeconds);
}

export function computeAwakeMinutes(lastWakeOrNapEndIso: string, nowMs: number): number {
  const startMs = Date.parse(lastWakeOrNapEndIso);
  if (!Number.isFinite(startMs) || nowMs <= startMs) return 0;
  return Math.floor((nowMs - startMs) / 60000);
}

export function formatHMS(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;
  return [hours, minutes, seconds].map((n) => String(n).padStart(2, '0')).join(':');
}

export function formatHMClock(totalSeconds: number): string {
  const totalMinutes = Math.max(0, Math.floor(totalSeconds / 60));
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return [hours, minutes].map((n) => String(n).padStart(2, '0')).join(':');
}

export function formatMinutesEs(totalMinutes: number): string {
  const safe = Math.max(0, Math.round(totalMinutes));
  const h = Math.floor(safe / 60);
  const m = safe % 60;
  if (h === 0) return `${m} min`;
  if (m === 0) return `${h} h`;
  return `${h} h ${m} min`;
}

export function formatLocalHHMM(iso: string, timezone: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '--:--';
  return new Intl.DateTimeFormat('es-ES', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: timezone,
  }).format(new Date(ms));
}

export function formatLocalDate(iso: string, timezone: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  const parts = new Intl.DateTimeFormat('en-CA', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    timeZone: timezone,
  }).formatToParts(new Date(ms));
  const y = parts.find((p) => p.type === 'year')?.value ?? '2027';
  const m = parts.find((p) => p.type === 'month')?.value ?? '01';
  const d = parts.find((p) => p.type === 'day')?.value ?? '01';
  return `${y}-${m}-${d}`;
}

export function getLocalMinutesOfDay(iso: string, timezone: string): number {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return 0;
  const parts = new Intl.DateTimeFormat('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
    timeZone: timezone,
  }).formatToParts(new Date(ms));
  const hRaw = Number(parts.find((p) => p.type === 'hour')?.value ?? '0');
  const h = hRaw === 24 ? 0 : hRaw;
  const m = Number(parts.find((p) => p.type === 'minute')?.value ?? '0');
  const s = Number(parts.find((p) => p.type === 'second')?.value ?? '0');
  return h * 60 + m + s / 60;
}

export function getOffsetString(isoOrDate: string, timezone: string): string {
  const ms = Date.parse(isoOrDate.includes('T') ? isoOrDate : `${isoOrDate}T12:00:00Z`);
  if (!Number.isFinite(ms)) return '+01:00';
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    timeZoneName: 'shortOffset',
  }).formatToParts(new Date(ms));
  const tzName = parts.find((p) => p.type === 'timeZoneName')?.value ?? 'GMT+1';
  const match = tzName.match(/GMT([+-])(\d{1,2})(?::(\d{2}))?/);
  if (!match) return '+00:00';
  const sign = match[1];
  const hh = match[2].padStart(2, '0');
  const mm = (match[3] ?? '00').padStart(2, '0');
  return `${sign}${hh}:${mm}`;
}

export function buildIsoForLocalDayTime(
  localDate: string,
  hhmm: string,
  timezone = 'Europe/Madrid',
  offsetStr?: string
): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(localDate)) {
    throw new Error('Fecha local inválida. Usa AAAA-MM-DD.');
  }
  if (!/^\d{2}:\d{2}$/.test(hhmm)) {
    throw new Error('Hora inválida. Usa HH:MM.');
  }
  const offset = offsetStr ?? getOffsetString(localDate, timezone);
  const iso = `${localDate}T${hhmm}:00${offset}`;
  if (!Number.isFinite(Date.parse(iso))) {
    throw new Error('No se pudo construir el instante local.');
  }
  return iso;
}

export function shiftIsoMinutes(iso: string, deltaMinutes: number, timezone = 'Europe/Madrid'): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  const shiftedMs = ms + deltaMinutes * 60000;
  const d = new Date(shiftedMs);
  const localDate = formatLocalDate(d.toISOString(), timezone);
  const hhmm = formatLocalHHMM(d.toISOString(), timezone);
  const offset = getOffsetString(localDate, timezone);
  return `${localDate}T${hhmm}:00${offset}`;
}

export interface ValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
  netSeconds?: number;
}

export function validateEventInput(params: {
  id?: string;
  kind: SleepEventKind;
  startedAt: string;
  endedAt: string | null;
  pauses?: NapPause[];
  existingEvents?: SleepEvent[];
}): ValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const startMs = Date.parse(params.startedAt);

  if (!Number.isFinite(startMs)) {
    errors.push('La hora de inicio no es válida.');
    return { valid: false, errors, warnings };
  }

  const pauses = params.pauses ?? [];
  let endMs: number | null = null;

  if (params.endedAt !== null) {
    endMs = Date.parse(params.endedAt);
    if (!Number.isFinite(endMs)) {
      errors.push('La hora de fin no es válida.');
    } else if (endMs < startMs) {
      errors.push('La hora de fin no puede ser anterior al inicio.');
    }
  }

  if (params.kind === 'NAP') {
    const normalizedPauses: Array<{ start: number; end: number | null }> = [];
    for (let i = 0; i < pauses.length; i += 1) {
      const p = pauses[i];
      const ps = Date.parse(p.startedAt);
      const pe = p.endedAt ? Date.parse(p.endedAt) : null;
      if (!Number.isFinite(ps)) {
        errors.push(`La pausa ${i + 1} tiene una hora de inicio inválida.`);
        continue;
      }
      if (ps < startMs) {
        errors.push(`La pausa ${i + 1} no puede empezar antes de la siesta.`);
      }
      if (endMs !== null && ps > endMs) {
        errors.push(`La pausa ${i + 1} no puede empezar después del fin de la siesta.`);
      }
      if (pe !== null) {
        if (!Number.isFinite(pe)) {
          errors.push(`La pausa ${i + 1} tiene una hora de fin inválida.`);
          continue;
        }
        if (pe <= ps) {
          errors.push(`La pausa ${i + 1} debe terminar después de su inicio.`);
        }
        if (endMs !== null && pe > endMs) {
          errors.push(`La pausa ${i + 1} no puede terminar después de la siesta.`);
        }
      }
      normalizedPauses.push({ start: ps, end: pe });
    }

    const sorted = normalizedPauses.sort((a, b) => a.start - b.start);
    let openCount = 0;
    for (let i = 0; i < sorted.length; i += 1) {
      if (sorted[i].end === null) openCount += 1;
      if (i > 0) {
        const prev = sorted[i - 1];
        const curr = sorted[i];
        const prevEnd = prev.end ?? Number.POSITIVE_INFINITY;
        if (curr.start < prevEnd) {
          errors.push('Hay pausas solapadas. Revisa las horas antes de guardar.');
          break;
        }
      }
    }
    if (openCount > 1) {
      errors.push('Solo puede haber una pausa abierta al mismo tiempo.');
    }

    if (endMs !== null && endMs >= startMs) {
      const grossSeconds = Math.round((endMs - startMs) / 1000);
      const pauseSeconds = computeTotalPauseSeconds(pauses, endMs);
      const netSeconds = grossSeconds - pauseSeconds;
      if (netSeconds <= 0) {
        errors.push('La duración neta de la siesta debe ser mayor que cero.');
      } else if (errors.length === 0) {
        checkOverlaps(params, startMs, endMs, warnings);
        return { valid: true, errors, warnings, netSeconds };
      }
    }
  }

  checkOverlaps(params, startMs, endMs ?? startMs, warnings);
  return { valid: errors.length === 0, errors, warnings };
}

function checkOverlaps(
  params: { id?: string; kind: SleepEventKind; existingEvents?: SleepEvent[] },
  startMs: number,
  endMs: number,
  warnings: string[]
) {
  if (!params.existingEvents) return;
  for (const other of params.existingEvents) {
    if (other.id === params.id) continue;
    const os = Date.parse(other.startedAt);
    const oe = other.endedAt ? Date.parse(other.endedAt) : os;
    if (!Number.isFinite(os) || !Number.isFinite(oe)) continue;
    if (params.kind === 'NAP' && other.kind === 'NAP') {
      if (startMs < oe && endMs > os) {
        warnings.push('Esta siesta se solapa con otra siesta registrada.');
        break;
      }
    } else if (params.kind === other.kind && Math.abs(startMs - os) < 60000) {
      warnings.push('Ya existe un evento del mismo tipo a esa hora.');
      break;
    }
  }
}

export function eventKindLabel(kind: SleepEventKind): string {
  switch (kind) {
    case 'WOKE_UP':
      return 'Despertar';
    case 'NAP':
      return 'Siesta';
    case 'BED_TIME':
      return 'Inicio nocturno';
    case 'NIGHT_WAKING':
      return 'Despertar nocturno';
  }
}
