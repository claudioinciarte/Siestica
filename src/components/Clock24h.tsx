'use client';

import { HoyProjection, ScheduledNapSlot, SleepEvent } from '@/domain/types';
import { formatLocalHHMM } from '@/domain/time';

interface Clock24hProps {
  projection: HoyProjection;
  timezone: string;
  nowMs: number;
  onPressWake?: () => void;
  onPressBed?: () => void;
  onPressNap?: (event: SleepEvent) => void;
}

const VIEW_W = 340;
const VIEW_H = 286;
const CX = 170;
const CY = 152;
const R = 110;
const PILL_HALF = 14;
const R_LABEL = R + PILL_HALF + 12;

/**
 * Arco semicircular abierto por abajo (herradura):
 * empieza abajo a la izquierda (138°, despertar) y termina abajo a la derecha (402° = 42°, sueño nocturno).
 * 270° corresponde a la cúspide superior.
 */
const ARCH_START_DEG = 138;
const ARCH_END_DEG = 402;
const TIMELINE_START_DEG = 161;
const TIMELINE_END_DEG = 379;
const MIN_PILL_DEG = 18;

function degToRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

function polarDeg(deg: number, radius = R): { x: number; y: number } {
  const rad = degToRad(deg);
  return {
    x: Number((CX + radius * Math.cos(rad)).toFixed(2)),
    y: Number((CY + radius * Math.sin(rad)).toFixed(2)),
  };
}

function describeArcDeg(startDeg: number, endDeg: number, radius = R): string {
  const span = Math.max(1, Math.min(355, endDeg - startDeg));
  const p1 = polarDeg(startDeg, radius);
  const p2 = polarDeg(startDeg + span, radius);
  const largeArc = span > 180 ? 1 : 0;
  return `M ${p1.x} ${p1.y} A ${radius} ${radius} 0 ${largeArc} 1 ${p2.x} ${p2.y}`;
}

/**
 * Cápsula curva cerrada (stadium sobre arco circular) desde startDeg hasta endDeg.
 * Permite tanto relleno sólido como borde punteado exacto alrededor de la siesta.
 */
function describeCurvedPill(
  startDeg: number,
  endDeg: number,
  radius = R,
  halfWidth = PILL_HALF
): string {
  const span = Math.max(4, Math.min(330, endDeg - startDeg));
  const rOuter = radius + halfWidth;
  const rInner = radius - halfWidth;
  const largeArc = span > 180 ? 1 : 0;

  const p1 = polarDeg(startDeg, rOuter);
  const p2 = polarDeg(startDeg + span, rOuter);
  const p3 = polarDeg(startDeg + span, rInner);
  const p4 = polarDeg(startDeg, rInner);

  return [
    `M ${p1.x} ${p1.y}`,
    `A ${rOuter} ${rOuter} 0 ${largeArc} 1 ${p2.x} ${p2.y}`,
    `A ${halfWidth} ${halfWidth} 0 0 1 ${p3.x} ${p3.y}`,
    `A ${rInner} ${rInner} 0 ${largeArc} 0 ${p4.x} ${p4.y}`,
    `A ${halfWidth} ${halfWidth} 0 0 1 ${p1.x} ${p1.y}`,
    'Z',
  ].join(' ');
}

function labelRotationDeg(deg: number): number {
  const raw = deg - 270;
  return Number(Math.max(-86, Math.min(86, raw)).toFixed(2));
}

interface PositionedCapsule {
  slot: ScheduledNapSlot;
  a1: number;
  a2: number;
  aMid: number;
  startText: string;
  endText: string;
}

function layoutNapCapsules(
  naps: ScheduledNapSlot[],
  dayStartMs: number,
  dayEndMs: number,
  timezone: string
): PositionedCapsule[] {
  const spanMs = Math.max(3600_000, dayEndMs - dayStartMs);
  const arcSpan = TIMELINE_END_DEG - TIMELINE_START_DEG;

  const mapTime = (ms: number): number => {
    const ratio = Math.max(0, Math.min(1, (ms - dayStartMs) / spanMs));
    return TIMELINE_START_DEG + ratio * arcSpan;
  };

  const preliminary = naps.map((slot) => {
    const raw1 = mapTime(Date.parse(slot.startIso));
    const raw2 = mapTime(Date.parse(slot.endIso));
    const mid = (raw1 + raw2) / 2;
    const desiredSpan = Math.max(MIN_PILL_DEG, raw2 - raw1);
    let a1 = mid - desiredSpan / 2;
    let a2 = mid + desiredSpan / 2;
    if (a1 < TIMELINE_START_DEG) {
      a2 += TIMELINE_START_DEG - a1;
      a1 = TIMELINE_START_DEG;
    }
    if (a2 > TIMELINE_END_DEG) {
      a1 -= a2 - TIMELINE_END_DEG;
      a2 = TIMELINE_END_DEG;
    }
    return {
      slot,
      a1,
      a2,
      startText: formatLocalHHMM(slot.startIso, timezone),
      endText: formatLocalHHMM(slot.endIso, timezone),
    };
  });

  // Evitar solape visual entre cápsulas consecutivas
  const MIN_GAP = 5;
  for (let i = 1; i < preliminary.length; i += 1) {
    const prev = preliminary[i - 1];
    const curr = preliminary[i];
    if (curr.a1 < prev.a2 + MIN_GAP) {
      const shift = prev.a2 + MIN_GAP - curr.a1;
      curr.a1 = Math.min(TIMELINE_END_DEG - MIN_PILL_DEG, curr.a1 + shift);
      curr.a2 = Math.min(TIMELINE_END_DEG, curr.a2 + shift);
    }
  }

  return preliminary.map((item) => ({
    ...item,
    a1: Number(item.a1.toFixed(2)),
    a2: Number(item.a2.toFixed(2)),
    aMid: Number(((item.a1 + item.a2) / 2).toFixed(2)),
  }));
}

function MiniNapCloudIcon({
  x,
  y,
  status,
}: {
  x: number;
  y: number;
  status: ScheduledNapSlot['status'];
}) {
  const sunColor =
    status === 'completed'
      ? 'var(--sobre-accion)'
      : status === 'active' || status === 'paused'
      ? 'var(--accion)'
      : 'var(--acento)';
  const cloudColor =
    status === 'completed' ? 'var(--superficie)' : 'var(--capsula-icono-nube)';

  return (
    <g transform={`translate(${x} ${y})`} aria-hidden="true">
      <circle cx="0" cy="-1.5" r="4.2" fill={sunColor} opacity="0.92" />
      <path
        d="M -6.2 3.2 A 2.4 2.4 0 0 1 -3.9 0.8 A 3.1 3.1 0 0 1 1.9 0.3 A 2.2 2.2 0 0 1 4.3 2.5 C 4.3 3.6 3.4 4.4 2.3 4.4 H -4.4 A 1.8 1.8 0 0 1 -6.2 3.2 Z"
        fill={cloudColor}
      />
    </g>
  );
}

export function Clock24h({
  projection,
  timezone,
  nowMs,
  onPressWake,
  onPressBed,
  onPressNap,
}: Clock24hProps) {
  const { dayPlan } = projection;
  const nowIso = new Date(nowMs).toISOString();

  const wakePt = polarDeg(ARCH_START_DEG, R);
  const bedPt = polarDeg(ARCH_END_DEG, R);

  const wakeLeftPct = Number(((wakePt.x / VIEW_W) * 100).toFixed(2));
  const wakeTopPct = Number(((wakePt.y / VIEW_H) * 100).toFixed(2));
  const bedLeftPct = Number(((bedPt.x / VIEW_W) * 100).toFixed(2));
  const bedTopPct = Number(((bedPt.y / VIEW_H) * 100).toFixed(2));

  const dayStartMs = dayPlan.wakeIso ? Date.parse(dayPlan.wakeIso) : null;
  const fallbackEndMs =
    dayStartMs !== null
      ? Math.max(
          dayStartMs + 13 * 3600_000,
          ...dayPlan.naps.map((n) => Date.parse(n.endIso) + 2 * 3600_000)
        )
      : null;
  const dayEndMs =
    dayPlan.bedtimeIso && dayStartMs !== null && Date.parse(dayPlan.bedtimeIso) > dayStartMs
      ? Date.parse(dayPlan.bedtimeIso)
      : fallbackEndMs;

  const capsules =
    dayStartMs !== null && dayEndMs !== null
      ? layoutNapCapsules(dayPlan.naps, dayStartMs, dayEndMs, timezone)
      : [];

  const nowMarkerPt = (() => {
    if (projection.state === 'sleeping' || projection.state === 'paused') return null;
    if (dayStartMs === null || dayEndMs === null || dayEndMs <= dayStartMs) return null;
    if (nowMs < dayStartMs || nowMs > dayEndMs) return null;
    const ratio = (nowMs - dayStartMs) / (dayEndMs - dayStartMs);
    const deg = TIMELINE_START_DEG + ratio * (TIMELINE_END_DEG - TIMELINE_START_DEG);
    return polarDeg(deg, R);
  })();

  const wakeTimeLabel = dayPlan.wakeIso
    ? formatLocalHHMM(dayPlan.wakeIso, timezone)
    : '--:--';
  const bedTimeLabel = dayPlan.bedtimeIso
    ? formatLocalHHMM(dayPlan.bedtimeIso, timezone)
    : '--:--';

  const isCompactHeadline =
    projection.state === 'conflict' || projection.headline.length > 6;

  return (
    <div className="clock-slot">
      <div className="clock-dial-wrap">
        <svg
          viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}
          className="clock-svg"
          role="img"
          aria-label={`Arco del día desde el despertar hasta el sueño nocturno. ${projection.nextSleepLabel}: ${projection.headline}, ${projection.centerSubtext}.`}
        >
          <defs>
            <radialGradient id="siestica-halo-grad" cx="50%" cy="52%" r="50%">
              <stop offset="0%" stopColor="var(--colina-2)" stopOpacity="0.32" />
              <stop offset="100%" stopColor="var(--colina-1)" stopOpacity="0" />
            </radialGradient>
          </defs>

          {/* Halo interior sutil Cuna lunar */}
          <circle cx={CX} cy={CY} r={R - 14} fill="url(#siestica-halo-grad)" />

          {/* Pista semicircular principal del día */}
          <path
            d={describeArcDeg(ARCH_START_DEG, ARCH_END_DEG, R)}
            fill="none"
            stroke="var(--arco-pista)"
            strokeWidth={PILL_HALF * 2}
            strokeLinecap="round"
          />

          {/* Cápsulas de siestas (previstas punteadas, en curso destacadas, terminadas sólidas) */}
          {capsules.map((cap) => {
            const pillPath = describeCurvedPill(cap.a1, cap.a2, R, PILL_HALF);
            const midPt = polarDeg(cap.aMid, R);
            const startLabelPt = polarDeg(cap.a1 + 1.5, R_LABEL);
            const endLabelPt = polarDeg(cap.a2 - 1.5, R_LABEL);
            const startRot = labelRotationDeg(cap.a1 + 1.5);
            const endRot = labelRotationDeg(cap.a2 - 1.5);

            const isPredicted = cap.slot.status === 'predicted';
            const isCompleted = cap.slot.status === 'completed';
            const isActive =
              cap.slot.status === 'active' || cap.slot.status === 'paused';

            const fill = isCompleted
              ? 'var(--capsula-completada-fondo)'
              : isActive
              ? 'var(--capsula-activa-fondo)'
              : 'var(--capsula-prevista-fondo)';

            const stroke = isCompleted
              ? 'var(--capsula-completada-borde)'
              : isActive
              ? 'var(--accion)'
              : 'var(--capsula-prevista-borde)';

            return (
              <g
                key={cap.slot.id}
                onClick={
                  cap.slot.event && onPressNap
                    ? () => onPressNap(cap.slot.event!)
                    : undefined
                }
                style={cap.slot.event && onPressNap ? { cursor: 'pointer' } : undefined}
              >
                <path
                  d={pillPath}
                  fill={fill}
                  stroke={stroke}
                  strokeWidth={isActive ? '2.2' : '1.7'}
                  strokeDasharray={isPredicted ? '1.4 5.2' : undefined}
                  strokeLinecap="round"
                />
                <MiniNapCloudIcon x={midPt.x} y={midPt.y} status={cap.slot.status} />

                <text
                  x={startLabelPt.x}
                  y={startLabelPt.y}
                  textAnchor="middle"
                  dominantBaseline="central"
                  fill="var(--capsula-hora-tinta)"
                  fontSize="11"
                  fontWeight="700"
                  transform={`rotate(${startRot} ${startLabelPt.x} ${startLabelPt.y})`}
                  style={{ fontVariantNumeric: 'tabular-nums' }}
                >
                  {cap.startText}
                </text>

                <text
                  x={endLabelPt.x}
                  y={endLabelPt.y}
                  textAnchor="middle"
                  dominantBaseline="central"
                  fill="var(--capsula-hora-tinta)"
                  fontSize="11"
                  fontWeight="700"
                  transform={`rotate(${endRot} ${endLabelPt.x} ${endLabelPt.y})`}
                  style={{ fontVariantNumeric: 'tabular-nums' }}
                >
                  {cap.endText}
                </text>
              </g>
            );
          })}

          {/* Punto discreto de hora actual sobre el semicírculo */}
          {nowMarkerPt && (
            <circle
              cx={nowMarkerPt.x}
              cy={nowMarkerPt.y}
              r="4.2"
              fill="var(--accion)"
              stroke="var(--tinta)"
              strokeWidth="1.8"
            />
          )}
        </svg>

        {/* Extremo izquierdo del semicírculo: símbolo de Despertar + hora */}
        <button
          type="button"
          className="arch-endpoint-btn"
          data-kind="wake"
          data-empty={dayPlan.wakeIso ? 'false' : 'true'}
          style={{ left: `${wakeLeftPct}%`, top: `${wakeTopPct}%` }}
          aria-label={
            dayPlan.wakeIso
              ? `Despertar a las ${wakeTimeLabel}. Toca para editar.`
              : 'Registrar despertar'
          }
          onClick={onPressWake}
        >
          <span className="arch-medallion arch-medallion-wake" aria-hidden="true">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none">
              <path
                d="M6.5 15.5h11M8.8 18.2h6.4"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
              />
              <path
                d="M7.2 14.5a4.8 4.8 0 0 1 9.6 0"
                fill="var(--accion)"
                stroke="currentColor"
                strokeWidth="1.4"
              />
              <path
                d="M12 5.4v2M6.8 7.8l1.3 1.3M17.2 7.8l-1.3 1.3"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
              />
            </svg>
          </span>
          <span className="arch-endpoint-time tabular">{wakeTimeLabel}</span>
        </button>

        {/* Extremo derecho del semicírculo: símbolo de Sueño nocturno + hora esperada/registrada */}
        <button
          type="button"
          className="arch-endpoint-btn"
          data-kind="bed"
          data-predicted={dayPlan.bedtimeIsPredicted ? 'true' : 'false'}
          data-empty={dayPlan.bedtimeIso ? 'false' : 'true'}
          style={{ left: `${bedLeftPct}%`, top: `${bedTopPct}%` }}
          aria-label={
            dayPlan.bedtimeIso
              ? dayPlan.bedtimeIsPredicted
                ? `Sueño nocturno esperado a las ${bedTimeLabel}. Toca para registrar.`
                : `Dormido a las ${bedTimeLabel}. Toca para editar.`
              : 'Registrar inicio nocturno'
          }
          onClick={onPressBed}
        >
          <span
            className="arch-medallion arch-medallion-bed"
            data-predicted={dayPlan.bedtimeIsPredicted ? 'true' : 'false'}
            aria-hidden="true"
          >
            <svg width="21" height="21" viewBox="0 0 24 24" fill="none">
              <path
                d="M14.8 6.4a5.8 5.8 0 1 0 3.7 10.3A4.8 4.8 0 0 1 14.8 6.4Z"
                fill="currentColor"
              />
              <path
                d="M6.8 18h10.4"
                stroke="currentColor"
                strokeWidth="1.7"
                strokeLinecap="round"
                opacity="0.85"
              />
            </svg>
          </span>
          <span className="arch-endpoint-time tabular">{bedTimeLabel}</span>
        </button>

        {/* Centro minimalista: Primera/Segunda/Tercera siesta, hora (o HH:MM en marcha) y minutos restantes */}
        <div className="clock-center" aria-hidden="true">
          <span className="clock-kicker">{projection.nextSleepLabel}</span>
          <p className="clock-headline" data-compact={isCompactHeadline ? 'true' : 'false'}>
            {projection.headline}
          </p>
          <span className="clock-sub">{projection.centerSubtext}</span>
        </div>
      </div>

      {/* Respaldo vertical solo en contenedores ultraestrechos (< 250 px, p. ej. zoom 200% extremo) */}
      <div className="clock-compact-card">
        <span className="clock-kicker">{projection.nextSleepLabel}</span>
        <p className="clock-headline" data-compact="true">
          {projection.headline}
        </p>
        <span className="clock-sub">{projection.centerSubtext}</span>
        <span className="event-time">
          Despertar {wakeTimeLabel} · Dormido {bedTimeLabel} · Ahora{' '}
          {formatLocalHHMM(nowIso, timezone)}
        </span>
      </div>
    </div>
  );
}
