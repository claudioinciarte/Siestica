import { SleepEvent, SleepEventKind } from './types';
import { buildSamplesFromEvents, isoWallDate } from './predictor';

export interface CsvRowIssue {
  rowNumber: number;
  status: 'duplicate' | 'ambiguous' | 'rejected' | 'updated_diff';
  reason: string;
}

export interface CsvImportPreview {
  valid: boolean;
  fatalError?: string;
  fingerprint: string;
  totalRows: number;
  acceptedEvents: SleepEvent[];
  duplicateCount: number;
  otherCategoryCount: number;
  ambiguousCount: number;
  rejectedCount: number;
  updatedCandidateCount: number;
  minDate: string | null;
  maxDate: string | null;
  completeDaysAfterImport: number;
  issues: CsvRowIssue[];
}

/**
 * Lector RFC-4180 con soporte de UTF-8 BOM, comillas dobles escapadas ("") y saltos de línea dentro de campos.
 */
export function parseCsvMatrix(rawText: string): string[][] {
  const clean = rawText.charCodeAt(0) === 0xfeff ? rawText.slice(1) : rawText;
  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentField = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i += 1) {
    const ch = clean[i];

    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          currentField += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        currentField += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      currentRow.push(currentField);
      currentField = '';
    } else if (ch === '\r') {
      if (clean[i + 1] === '\n') i += 1;
      currentRow.push(currentField);
      rows.push(currentRow);
      currentRow = [];
      currentField = '';
    } else if (ch === '\n') {
      currentRow.push(currentField);
      rows.push(currentRow);
      currentRow = [];
      currentField = '';
    } else {
      currentField += ch;
    }
  }

  if (currentField.length > 0 || currentRow.length > 0) {
    currentRow.push(currentField);
    rows.push(currentRow);
  }

  return rows.filter((r) => !(r.length === 1 && r[0].trim() === ''));
}

function simpleHash(text: string): string {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `csv-${(h >>> 0).toString(16).padStart(8, '0')}-${text.length}`;
}

function hasExplicitTimezoneOffset(iso: string): boolean {
  return /(?:Z|[+-]\d{2}:\d{2}|[+-]\d{4})$/i.test(iso.trim());
}

function normalizeIsoTimestamp(raw: string): { iso: string | null; ambiguous: boolean } {
  const trimmed = raw.trim();
  if (!trimmed) return { iso: null, ambiguous: false };
  // Soportar espacio entre fecha y hora ("2026-12-01 07:30:00+01:00")
  const normalized = trimmed.replace(/^(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2})/, '$1T$2');
  if (!hasExplicitTimezoneOffset(normalized)) {
    return { iso: null, ambiguous: true };
  }
  const ms = Date.parse(normalized);
  if (!Number.isFinite(ms)) {
    return { iso: null, ambiguous: false };
  }
  return { iso: normalized, ambiguous: false };
}

const SUPPORTED_KINDS = new Set<string>(['WOKE_UP', 'NAP', 'BED_TIME', 'NIGHT_WAKING']);

/** Regla compartida entre vista previa y confirmación: nunca sobrescribir ni solapar intervalos. */
export function classifyImportEvent(candidate: SleepEvent, existing: SleepEvent[]): 'new' | 'duplicate' | 'updated_diff' | 'overlap' | 'invalid' {
  const start = Date.parse(candidate.startedAt);
  const end = candidate.endedAt === null ? NaN : Date.parse(candidate.endedAt);
  const durationKind = candidate.kind === 'NAP' || candidate.kind === 'NIGHT_WAKING';
  const pause = candidate.importedPauseSec ?? 0;
  if (!SUPPORTED_KINDS.has(candidate.kind) || !Number.isFinite(start) || !Number.isFinite(end) ||
      end < start || !Number.isFinite(pause) || pause < 0 ||
      (candidate.kind === 'NAP' && end - start <= pause * 1000) ||
      (!durationKind && end !== start)) return 'invalid';
  const peers = existing.filter((e) => e.childId === candidate.childId);
  const previous = peers.find((e) => e.kind === candidate.kind && (
    e.id === candidate.id || (candidate.sourceKey && e.sourceKey === candidate.sourceKey) ||
    Math.floor(Date.parse(e.startedAt) / 60_000) === Math.floor(start / 60_000)
  ));
  if (previous) {
    const prevEnd = previous.endedAt === null ? NaN : Date.parse(previous.endedAt);
    const prevPause = previous.importedPauseSec ?? previous.pauses.reduce((acc, p) =>
      acc + (p.endedAt ? Math.max(0, Date.parse(p.endedAt) - Date.parse(p.startedAt)) / 1000 : 0), 0);
    return Date.parse(previous.startedAt) === start && prevEnd === end && Math.abs(prevPause - pause) < 1
      ? 'duplicate' : 'updated_diff';
  }
  if (durationKind && end > start && peers.some((e) => {
    if (e.kind !== 'NAP' && e.kind !== 'NIGHT_WAKING') return false;
    const es = Date.parse(e.startedAt);
    const ee = e.endedAt === null && e.kind === 'NAP' ? Infinity : Date.parse(e.endedAt ?? e.startedAt);
    return ee > es && start < ee && es < end;
  })) return 'overlap';
  return 'new';
}

export function analyzeCsvImport(params: {
  csvText: string;
  childId: string;
  timezone: string;
  existingEvents: SleepEvent[];
  actorName?: string;
}): CsvImportPreview {
  const { csvText, childId, timezone, existingEvents, actorName = 'Importación CSV' } = params;
  const fingerprint = simpleHash(csvText);
  const matrix = parseCsvMatrix(csvText);

  if (matrix.length === 0) {
    return {
      valid: false,
      fatalError: 'El archivo CSV está vacío.',
      fingerprint,
      totalRows: 0,
      acceptedEvents: [],
      duplicateCount: 0,
      otherCategoryCount: 0,
      ambiguousCount: 0,
      rejectedCount: 0,
      updatedCandidateCount: 0,
      minDate: null,
      maxDate: null,
      completeDaysAfterImport: 0,
      issues: [],
    };
  }

  const rawHeaders = matrix[0].map((h) => h.trim());
  const headerMap = new Map<string, number>();
  rawHeaders.forEach((h, idx) => headerMap.set(h.toLowerCase(), idx));

  const startIdx = headerMap.get('start');
  const endIdx = headerMap.get('end');
  const categoryIdx = headerMap.get('category');
  const pausedIdx = headerMap.get('pausedminutes');

  if (startIdx === undefined || endIdx === undefined || categoryIdx === undefined) {
    const looksLikeMeasurements =
      headerMap.has('weight') ||
      headerMap.has('height') ||
      headerMap.has('headcircumference') ||
      rawHeaders.some((h) => /measure|weight|height/i.test(h));
    return {
      valid: false,
      fatalError: looksLikeMeasurements
        ? 'Este archivo parece ser la exportación de medidas. Selecciona el CSV de historial de sueño (logs con start, end y category).'
        : 'Faltan columnas obligatorias en la cabecera. El CSV debe incluir start, end y category.',
      fingerprint,
      totalRows: Math.max(0, matrix.length - 1),
      acceptedEvents: [],
      duplicateCount: 0,
      otherCategoryCount: 0,
      ambiguousCount: 0,
      rejectedCount: 0,
      updatedCandidateCount: 0,
      minDate: null,
      maxDate: null,
      completeDaysAfterImport: 0,
      issues: [],
    };
  }

  if (matrix.length === 1) {
    return {
      valid: false,
      fatalError: 'El archivo solo contiene la cabecera y no tiene registros de sueño.',
      fingerprint,
      totalRows: 0,
      acceptedEvents: [],
      duplicateCount: 0,
      otherCategoryCount: 0,
      ambiguousCount: 0,
      rejectedCount: 0,
      updatedCandidateCount: 0,
      minDate: null,
      maxDate: null,
      completeDaysAfterImport: 0,
      issues: [],
    };
  }

  const acceptedEvents: SleepEvent[] = [];
  const issues: CsvRowIssue[] = [];
  let duplicateCount = 0;
  let otherCategoryCount = 0;
  let ambiguousCount = 0;
  let rejectedCount = 0;
  let updatedCandidateCount = 0;

  for (let r = 1; r < matrix.length; r += 1) {
    const cols = matrix[r];
    const rowNumber = r + 1;
    const rawKind = (cols[categoryIdx] ?? '').trim().toUpperCase();

    if (!rawKind) {
      rejectedCount += 1;
      issues.push({ rowNumber, status: 'rejected', reason: 'Categoría vacía.' });
      continue;
    }

    if (!SUPPORTED_KINDS.has(rawKind)) {
      otherCategoryCount += 1;
      continue;
    }

    const kind = rawKind as SleepEventKind;
    const startNorm = normalizeIsoTimestamp(cols[startIdx] ?? '');
    const rawEndCell = (cols[endIdx] ?? '').trim();
    const endNorm = rawEndCell
      ? normalizeIsoTimestamp(rawEndCell)
      : kind === 'NAP'
      ? { iso: null, ambiguous: false }
      : startNorm;

    if (startNorm.ambiguous || endNorm.ambiguous) {
      ambiguousCount += 1;
      issues.push({
        rowNumber,
        status: 'ambiguous',
        reason: 'Marca horaria sin zona u offset explícito (+HH:MM).',
      });
      continue;
    }

    if (!startNorm.iso || !endNorm.iso) {
      rejectedCount += 1;
      issues.push({
        rowNumber,
        status: 'rejected',
        reason: 'Formato de hora inválido o incompleto.',
      });
      continue;
    }

    const startMs = Date.parse(startNorm.iso);
    const endMs = Date.parse(endNorm.iso);

    if (endMs < startMs) {
      rejectedCount += 1;
      issues.push({
        rowNumber,
        status: 'rejected',
        reason: 'La hora de fin es anterior a la de inicio.',
      });
      continue;
    }

    let pausedMinutes = 0;
    if (pausedIdx !== undefined && (cols[pausedIdx] ?? '').trim() !== '') {
      const parsedPause = Number((cols[pausedIdx] ?? '').trim().replace(',', '.'));
      if (!Number.isFinite(parsedPause) || parsedPause < 0) {
        rejectedCount += 1;
        issues.push({
          rowNumber,
          status: 'rejected',
          reason: 'Valor de pausedMinutes inválido.',
        });
        continue;
      }
      pausedMinutes = parsedPause;
    }

    if (kind === 'NAP') {
      const grossMin = (endMs - startMs) / 60_000;
      if (grossMin <= pausedMinutes) {
        rejectedCount += 1;
        issues.push({
          rowNumber,
          status: 'rejected',
          reason: 'Siesta con duración neta nula o negativa.',
        });
        continue;
      }
    }

    const candidate: SleepEvent = {
      id: `imp-${childId}-${kind.toLowerCase()}-${startMs}`,
      childId,
      kind,
      startedAt: startNorm.iso,
      endedAt: kind === 'NAP' || kind === 'NIGHT_WAKING' ? endNorm.iso : startNorm.iso,
      localDate: isoWallDate(startNorm.iso),
      timezone,
      pauses: [],
      importedPauseSec: kind === 'NAP' ? Math.round(pausedMinutes * 60) : 0,
      source: 'csv',
      sourceKey: `${childId}:csv:${kind}:${startMs}`,
      version: 1,
      createdBy: actorName,
      updatedBy: actorName,
    };
    const classification = classifyImportEvent(candidate, [...existingEvents, ...acceptedEvents]);
    if (classification === 'duplicate') {
      duplicateCount += 1;
    } else if (classification === 'updated_diff') {
      updatedCandidateCount += 1;
      duplicateCount += 1;
      issues.push({ rowNumber, status: 'updated_diff', reason: 'Existe un registro parecido con otros tiempos o pausas. No se sobrescribe.' });
    } else if (classification === 'overlap' || classification === 'invalid') {
      rejectedCount += 1;
      issues.push({ rowNumber, status: 'rejected', reason: classification === 'overlap' ? 'El intervalo se solapa con otro registro de sueño o despertar.' : 'Intervalo inválido.' });
    } else {
      acceptedEvents.push(candidate);
    }
  }

  acceptedEvents.sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt));
  const dates = acceptedEvents.map((e) => e.localDate).filter(Boolean).sort();
  const minDate = dates.length > 0 ? dates[0] : null;
  const maxDate = dates.length > 0 ? dates[dates.length - 1] : null;

  const combinedSampleInfo = buildSamplesFromEvents([...existingEvents, ...acceptedEvents]);

  return {
    valid: true,
    fingerprint,
    totalRows: matrix.length - 1,
    acceptedEvents,
    duplicateCount,
    otherCategoryCount,
    ambiguousCount,
    rejectedCount,
    updatedCandidateCount,
    minDate,
    maxDate,
    completeDaysAfterImport: combinedSampleInfo.completeDaysCount,
    issues,
  };
}

/**
 * Genera un CSV ficticio de demostración con BOM, pausas, una categoría ajena y una fila inválida
 * para ensayar la vista previa y la idempotencia (T08) sin usar datos reales.
 */
export function buildSyntheticDemoCsv(): string {
  const lines = [
    '\uFEFFcategory,start,end,pausedMinutes,notes',
    'WOKE_UP,2027-01-10T07:25:00+01:00,2027-01-10T07:25:00+01:00,0,"Día ficticio 1"',
    'NAP,2027-01-10T09:55:00+01:00,2027-01-10T10:50:00+01:00,0,"1a siesta"',
    'NAP,2027-01-10T13:30:00+01:00,2027-01-10T14:30:00+01:00,5,"Con pausa de 5 min"',
    'NAP,2027-01-10T17:15:00+01:00,2027-01-10T17:55:00+01:00,0,"3a siesta"',
    'BED_TIME,2027-01-10T20:45:00+01:00,2027-01-10T20:45:00+01:00,0,"Cierre nocturno"',
    'WOKE_UP,2027-01-11T07:32:00+01:00,2027-01-11T07:32:00+01:00,0,"Día ficticio 2"',
    'NAP,2027-01-11T10:02:00+01:00,2027-01-11T10:57:00+01:00,0,""',
    'NAP,2027-01-11T13:40:00+01:00,2027-01-11T14:35:00+01:00,0,""',
    'NAP,2027-01-11T17:20:00+01:00,2027-01-11T18:00:00+01:00,0,""',
    'BED_TIME,2027-01-11T20:50:00+01:00,2027-01-11T20:50:00+01:00,0,""',
    'NIGHT_WAKING,2027-01-11T23:40:00+01:00,2027-01-11T23:40:00+01:00,0,"Puntual"',
    'WOKE_UP,2027-01-12T07:28:00+01:00,2027-01-12T07:28:00+01:00,0,"Día ficticio 3"',
    'NAP,2027-01-12T09:58:00+01:00,2027-01-12T10:53:00+01:00,0,""',
    'NAP,2027-01-12T13:33:00+01:00,2027-01-12T14:28:00+01:00,0,""',
    'NAP,2027-01-12T17:13:00+01:00,2027-01-12T17:53:00+01:00,0,""',
    'BED_TIME,2027-01-12T20:48:00+01:00,2027-01-12T20:48:00+01:00,0,""',
    'FEEDING,2027-01-12T11:30:00+01:00,2027-01-12T11:45:00+01:00,0,"Otra categoría no importada"',
    'NAP,2027-01-12T09:58:00+01:00,2027-01-12T10:53:00+01:00,0,"Fila duplicada en el mismo CSV"',
    'NAP,2027-01-12T16:00:00+01:00,2027-01-12T15:30:00+01:00,0,"Fila inválida fin < inicio"',
    'NAP,2027-01-12T18:10:00,2027-01-12T18:40:00,0,"Fila ambigua sin zona"',
  ];
  return lines.join('\r\n');
}
