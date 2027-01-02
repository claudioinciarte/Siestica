'use client';

import { useSiestica } from '@/data/SiesticaContext';
import { formatHMClock, formatLocalHHMM, formatMinutesEs } from '@/domain/time';
import { EventGlyph } from './EventGlyph';
import { SleepEventKind } from '@/domain/types';

interface FloatingMiniBarProps {
  onOpenKind: (kind: SleepEventKind) => void;
  onOpenMenu: () => void;
}

export function FloatingMiniBar({ onOpenKind, onOpenMenu }: FloatingMiniBarProps) {
  const {
    activeChild,
    projection,
    handleStartNap,
    handlePauseNap,
    handleResumeNap,
    handleFinishNap,
  } = useSiestica();

  const progressPct = (() => {
    if (projection.forecast?.initialWindow) return 0;
    if (projection.state === 'overdue') return 100;
    if (
      projection.state === 'awake' &&
      projection.lastWakeIso &&
      projection.forecast
    ) {
      const start = Date.parse(projection.lastWakeIso);
      const end = Date.parse(projection.forecast.targetAt);
      if (end > start && projection.awakeMinutes !== null) {
        const totalMin = (end - start) / 60000;
        return Math.max(8, Math.min(100, Math.round((projection.awakeMinutes / totalMin) * 100)));
      }
    }
    return 0;
  })();

  if (projection.state === 'conflict') {
    return (
      <div className="mini-bar" data-tone="error">
        <button type="button" className="mini-bar-main" onClick={onOpenMenu}>
          <EventGlyph kind="NAP" size={34} />
          <span className="mini-bar-copy">
            <span className="mini-bar-title">Dos horas de fin</span>
            <span className="mini-bar-sub">Toca para revisar en Hoy</span>
          </span>
        </button>
      </div>
    );
  }

  if (projection.state === 'sleeping' || projection.state === 'paused') {
    const isPaused = projection.state === 'paused';
    return (
      <div className="mini-bar" data-tone={isPaused ? 'warning' : 'active'}>
        <button
          type="button"
          className="mini-bar-main"
          onClick={() => onOpenKind('NAP')}
        >
          <EventGlyph kind="NAP" size={34} />
          <span className="mini-bar-copy">
            <span className="mini-bar-title">{projection.nextSleepLabel}</span>
            <span className="mini-bar-sub tabular">
              {formatHMClock(projection.netSeconds)} · {isPaused ? 'En pausa' : 'En curso'}
            </span>
          </span>
        </button>
        <div className="mini-bar-actions">
          <button
            type="button"
            className="mini-icon-btn"
            aria-label={isPaused ? 'Reanudar siesta' : 'Pausar siesta'}
            onClick={() => (isPaused ? handleResumeNap() : handlePauseNap())}
          >
            {isPaused ? (
              <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <path d="M8 5.5v13l10.5-6.5L8 5.5Z" />
              </svg>
            ) : (
              <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <rect x="6.5" y="5.5" width="4" height="13" rx="1.2" />
                <rect x="13.5" y="5.5" width="4" height="13" rx="1.2" />
              </svg>
            )}
          </button>
          <button
            type="button"
            className="mini-icon-btn mini-icon-btn-primary"
            aria-label="Terminar siesta"
            onClick={() => handleFinishNap()}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <rect x="5" y="5" width="14" height="14" rx="2.5" />
            </svg>
          </button>
        </div>
      </div>
    );
  }

  if (projection.state === 'no_morning_wake') {
    return (
      <div className="mini-bar">
        <button
          type="button"
          className="mini-bar-main"
          onClick={() => onOpenKind('WOKE_UP')}
        >
          <EventGlyph kind="WOKE_UP" size={34} />
          <span className="mini-bar-copy">
            <span className="mini-bar-title">¿A qué hora se despertó?</span>
            <span className="mini-bar-sub">Empieza el día de {activeChild.alias}</span>
          </span>
        </button>
        <button
          type="button"
          className="mini-text-btn"
          onClick={() => onOpenKind('WOKE_UP')}
        >
          Registrar
        </button>
      </div>
    );
  }

  if (projection.state === 'night') {
    return (
      <div className="mini-bar">
        <button
          type="button"
          className="mini-bar-main"
          onClick={() => onOpenKind('NIGHT_WAKING')}
        >
          <EventGlyph kind="BED_TIME" size={34} />
          <span className="mini-bar-copy">
            <span className="mini-bar-title">Descanso nocturno</span>
            <span className="mini-bar-sub">Registra un despertar o inicia el día</span>
          </span>
        </button>
        <button
          type="button"
          className="mini-text-btn"
          onClick={() => onOpenKind('WOKE_UP')}
        >
          Despertar
        </button>
      </div>
    );
  }

  const isOverdue = projection.state === 'overdue';
  const isBedtime = projection.forecast?.predictedKind === 'BED_TIME' && !projection.forecast.alternativeKind;
  const targetStr = projection.forecast
    ? formatLocalHHMM(projection.forecast.targetAt, activeChild.timezone)
    : null;
  const altTargetStr =
    projection.forecast?.alternativeKind && projection.forecast.alternativeTargetAt
      ? formatLocalHHMM(projection.forecast.alternativeTargetAt, activeChild.timezone)
      : null;
  const hasAlternative = Boolean(altTargetStr && projection.forecast?.alternativeKind);
  const targetText =
    targetStr && altTargetStr && hasAlternative ? `${targetStr} o ${altTargetStr}` : targetStr;
  const subLabel =
    projection.forecast?.initialWindow ? `${targetText} · Orientativo` :
    projection.state === 'learning'
      ? projection.awakeMinutes !== null
        ? `Despierto ${formatMinutesEs(projection.awakeMinutes)}`
        : 'Sin previsión aún'
      : isOverdue
      ? `${targetText} · Hace ${formatMinutesEs(Math.max(1, Math.abs(projection.deltaMinutes ?? 1)))}`
      : `${targetText} · Faltan ${formatMinutesEs(Math.max(0, projection.deltaMinutes ?? 0))}`;
  const titleLabel =
    projection.forecast?.initialWindow ? projection.nextSleepLabel :
    projection.state === 'learning'
      ? 'Aprendiendo su ritmo'
      : hasAlternative
      ? isOverdue
        ? 'Siesta o noche pendiente'
        : 'Siesta o noche'
      : isOverdue
      ? `${projection.nextSleepLabel} pendiente`
      : projection.nextSleepLabel;

  return (
    <div className="mini-bar" data-tone={isOverdue ? 'warning' : 'default'}>
      <button
        type="button"
        className="mini-bar-main"
        onClick={() => onOpenKind(isBedtime ? 'BED_TIME' : 'NAP')}
      >
        <EventGlyph kind={isBedtime ? 'BED_TIME' : 'NAP'} size={34} />
        <span className="mini-bar-copy">
          <span className="mini-bar-title">{titleLabel}</span>
          <span className="mini-bar-sub tabular">{subLabel}</span>
          {progressPct > 0 && (
            <span className="mini-progress-track" aria-hidden="true">
              <span
                className="mini-progress-fill"
                style={{ width: `${progressPct}%` }}
              />
            </span>
          )}
        </span>
      </button>
      <button
        type="button"
        className="mini-icon-btn mini-icon-btn-primary"
        aria-label={isBedtime ? "Registrar inicio nocturno" : "Iniciar siesta ahora"}
        onClick={() => isBedtime ? onOpenKind('BED_TIME') : handleStartNap()}
      >
        <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <path d="M8 5.5v13l10.5-6.5L8 5.5Z" />
        </svg>
      </button>
    </div>
  );
}
