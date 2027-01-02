'use client';

import Link from 'next/link';
import { AppShell, useActionSheet } from './AppShell';
import { CunaLunarMark } from './CunaLunarMark';
import { ChildSelector } from './ChildSelector';
import { Clock24h } from './Clock24h';
import { SyncSessionBar, formatEventAttribution } from './SyncSessionBar';
import { useSiestica } from '@/data/SiesticaContext';
import { SyncStatus, ThemePreference } from '@/domain/types';
import {
  computeNapNetSeconds,
  computeTotalPauseSeconds,
  eventKindLabel,
  formatHMClock,
  formatLocalHHMM,
  formatMinutesEs,
} from '@/domain/time';

const SYNC_LABELS: Record<SyncStatus, string> = {
  synced: 'Sincronizado',
  pending: 'Pendiente',
  review: 'Revisar',
};

const QUICK_TIMES = ['07:30', '09:30', '10:02', '10:15', '10:20', '10:47'];

function HoyContent() {
  const {
    state,
    pendingCount,
    childRevision,
    storageWarning,
    activeChild,
    projection,
    nowMs,
    nowIso,
    otherActiveNapChild,
    setActiveChildId,
    setTheme,
    setSyncStatus,
    setClockMode,
    setSimulatedTime,
    stepSimulatedMinutes,
    applyPreset,
    handleResolveConflict,
  } = useSiestica();

  const { openKind, openEditEvent } = useActionSheet();

  const simHHMM = formatLocalHHMM(nowIso, activeChild.timezone);
  const morningWake = projection.todayEvents.find((e) => e.kind === 'WOKE_UP') ?? null;
  const completedNapMinutes = Math.round(
    projection.todayEvents
      .filter((e) => e.kind === 'NAP' && e.endedAt !== null)
      .reduce((acc, e) => acc + computeNapNetSeconds(e, nowMs), 0) / 60
  );

  return (
    <>
      <header className="top-header">
        <CunaLunarMark variant="lockup" size={32} />
        <div className="header-controls">
          <ChildSelector
            childrenList={state.children}
            activeChild={activeChild}
            onSelect={setActiveChildId}
            showManageLink
          />
          <span className="sync-badge" data-status={state.syncStatus}>
            <span className="sync-dot" aria-hidden="true" />
            {state.syncStatus === 'pending' && pendingCount > 0
              ? `Pendiente (${pendingCount})`
              : SYNC_LABELS[state.syncStatus]}
          </span>
        </div>
      </header>

      <SyncSessionBar showClock />

      {storageWarning && (
        <div className="alert-card" role="alert">
          <strong>Almacenamiento local no disponible</strong>
          Los cambios se muestran en pantalla, pero podrían no conservarse al recargar.
        </div>
      )}

      {otherActiveNapChild && (
        <div className="notice-card">
          <strong>Siesta activa en {otherActiveNapChild.alias}.</strong> Estás viendo el perfil de{' '}
          <strong>{activeChild.alias}</strong>. Cambia de niño antes de detener esa siesta.
        </div>
      )}

      {(projection.state === 'awake' || projection.state === 'overdue') &&
        projection.forecast?.alternativeKind &&
        projection.forecast.alternativeTargetAt && (
          <div className="notice-card" role="status">
            <strong>Duda entre otra siesta y el inicio nocturno.</strong>{' '}
            Franjas posibles:{' '}
            {projection.forecast.predictedKind === 'BED_TIME' ? 'inicio nocturno' : 'siesta'} a las{' '}
            {formatLocalHHMM(projection.forecast.targetAt, activeChild.timezone)} o{' '}
            {projection.forecast.alternativeKind === 'BED_TIME' ? 'inicio nocturno' : 'siesta'} a
            las {formatLocalHHMM(projection.forecast.alternativeTargetAt, activeChild.timezone)}
            {typeof projection.forecast.probabilityBedtime === 'number'
              ? ` · Probabilidad de noche: ${Math.round(projection.forecast.probabilityBedtime * 100)} %.`
              : ''}
          </div>
        )}

      {projection.forecast?.initialWindow && projection.state === 'awake' && (
        <div className="notice-card" role="status">
          <strong>{projection.forecast.eveningPlan ? 'Ajuste de tarde: ' : 'Franja orientativa: '}{formatLocalHHMM(projection.forecast.initialWindow.startAt, activeChild.timezone)}{projection.forecast.initialWindow.startAt !== projection.forecast.initialWindow.endAt && `–${formatLocalHHMM(projection.forecast.initialWindow.endAt, activeChild.timezone)}`}.</strong>{' '}
          {projection.forecast.reason}{' '}
          {projection.forecast.eveningPlan && <>Noche estimada a las {formatLocalHHMM(projection.forecast.eveningPlan.bedtimeAt, activeChild.timezone)}{projection.forecast.eveningPlan.napDurationMinutes !== null && `, con una siesta de ${projection.forecast.eveningPlan.napDurationMinutes} min`}.{' '}</>}
          El plan no obliga a esperar ni a despertar al bebé.
        </div>
      )}
      {projection.state === 'learning' && !activeChild.birthDate && (
        <div className="notice-card">Añade la fecha de nacimiento para obtener una referencia inicial por edad.{' '}<Link href="/perfil">Editar perfil</Link></div>
      )}
      {projection.state === 'learning' && activeChild.birthDate && (
        <div className="notice-card">La referencia por edad está disponible durante el primer año de vida. Si no corresponde, sigue registrando el sueño para obtener una estimación con historial.</div>
      )}
      <h1 className="visually-hidden">Hoy · {activeChild.alias}</h1>

      {projection.state === 'conflict' && projection.conflictOptions && (
        <section className="conflict-box" aria-label="Resolver conflicto de hora de fin">
          <h2>Dos horas de fin guardadas</h2>
          <p>
            Elige qué hora de fin debe conservarse para cerrar la siesta de{' '}
            {activeChild.alias}:
          </p>
          <div className="actions-stack">
            {projection.conflictOptions.map((opt) => (
              <button
                key={opt.id}
                type="button"
                className="btn btn-primary"
                onClick={() => handleResolveConflict(opt.id)}
              >
                Confirmar {opt.label}
              </button>
            ))}
          </div>
        </section>
      )}

      <section aria-label={`Estado actual de ${activeChild.alias}`} className="actions-stack">
        <Clock24h
          projection={projection}
          timezone={activeChild.timezone}
          nowMs={nowMs}
          onPressWake={() =>
            morningWake ? openEditEvent(morningWake) : openKind('WOKE_UP')
          }
          onPressBed={() =>
            projection.dayPlan.bedtimeEvent
              ? openEditEvent(projection.dayPlan.bedtimeEvent)
              : openKind('BED_TIME')
          }
          onPressNap={(evt) => openEditEvent(evt)}
        />

        <div className="metrics-row">
          {projection.state === 'sleeping' || projection.state === 'paused' ? (
            <>
              <div className="metric-card">
                <span className="metric-label">Inicio</span>
                <span className="metric-value">
                  {projection.activeNap
                    ? formatLocalHHMM(projection.activeNap.startedAt, activeChild.timezone)
                    : '--:--'}
                </span>
              </div>
              <div className="metric-card">
                <span className="metric-label">Pausa acumulada</span>
                <span className="metric-value">{formatHMClock(projection.pauseSeconds)}</span>
              </div>
            </>
          ) : (
            <>
              <div className="metric-card">
                <span className="metric-label">Tiempo despierto</span>
                <span className="metric-value">
                  {projection.awakeMinutes !== null
                    ? formatMinutesEs(projection.awakeMinutes)
                    : '—'}
                </span>
              </div>
              <div className="metric-card">
                <span className="metric-label">Siestas de hoy</span>
                <span className="metric-value">
                  {projection.completedNapsCount === 0
                    ? '0'
                    : `${projection.completedNapsCount} · ${formatMinutesEs(completedNapMinutes)}`}
                </span>
              </div>
            </>
          )}
        </div>
      </section>

      {/* Lista accesible con todas las horas del día */}
      <section className="agenda-card" aria-labelledby="titulo-agenda">
        <h2 id="titulo-agenda">Registros de hoy ({activeChild.alias})</h2>
        {projection.todayEvents.length === 0 ? (
          <p className="status-subtitle" style={{ textAlign: 'left' }}>
            Sin registros todavía para {activeChild.alias}. Pulsa el botón <strong>+</strong> de abajo para empezar.
          </p>
        ) : (
          <ol className="event-list">
            {projection.todayEvents.map((evt) => {
              const startStr = formatLocalHHMM(evt.startedAt, activeChild.timezone);
              const endStr = evt.endedAt
                ? formatLocalHHMM(evt.endedAt, activeChild.timezone)
                : 'En curso';
              const isNap = evt.kind === 'NAP';
              const netMin = isNap
                ? Math.round(computeNapNetSeconds(evt, nowMs) / 60)
                : null;
              const pauseMin = isNap
                ? Math.round(computeTotalPauseSeconds(evt.pauses, nowMs) / 60)
                : 0;
              const attribution = formatEventAttribution(evt);
              return (
                <li className="event-item" key={evt.id}>
                  <button
                    type="button"
                    className="event-row-btn"
                    onClick={() => openEditEvent(evt)}
                  >
                    <span className="event-meta">
                      <span className="event-title-row">
                        <span className="marker-shape" data-kind={evt.kind} aria-hidden="true" />
                        <span>{eventKindLabel(evt.kind)}</span>
                      </span>
                      <span className="event-time">
                        {isNap
                          ? `${startStr} – ${endStr} · ${netMin} min netos${
                              pauseMin > 0 ? ` (pausa ${pauseMin} min)` : ''
                            }`
                          : startStr}
                        {attribution ? ` · ${attribution}` : ''}
                      </span>
                    </span>
                    <span className="event-edit-hint" aria-hidden="true">
                      Editar
                    </span>
                  </button>
                </li>
              );
            })}
            {projection.forecast && (
              <li className="event-item">
                <div className="event-meta">
                  <div className="event-title-row">
                    <span className="marker-shape" data-kind="FORECAST" aria-hidden="true" />
                    <span>
                      {projection.forecast.initialWindow ? 'Referencia inicial: ' : 'Previsto: '}
                      {projection.forecast.initialWindow ? 'Próximo descanso' : projection.forecast.predictedKind === 'BED_TIME'
                        ? 'Inicio nocturno'
                        : 'Siesta'}
                    </span>
                  </div>
                  <span className="event-time">
                    {formatLocalHHMM(projection.forecast.targetAt, activeChild.timezone)} ·{' '}
                    {projection.forecast.reason}
                  </span>
                  {projection.forecast.alternativeKind && projection.forecast.alternativeTargetAt && (
                    <span className="event-time">
                      Alternativa posible:{' '}
                      {projection.forecast.alternativeKind === 'BED_TIME'
                        ? 'inicio nocturno'
                        : 'siesta'}{' '}
                      a las{' '}
                      {formatLocalHHMM(projection.forecast.alternativeTargetAt, activeChild.timezone)}
                    </span>
                  )}
                </div>
              </li>
            )}
          </ol>
        )}
      </section>

      {/* Banco de pruebas plegable para explorar reloj, estados y tema */}
      <details className="workbench">
        <summary>
          <span>Banco de pruebas (reloj, estados y tema)</span>
          <span aria-hidden="true">▾</span>
        </summary>
        <div className="workbench-body">
          <div className="workbench-group">
            <span className="workbench-label">Reloj simulado ({simHHMM})</span>
            <div className="chip-grid">
              <button
                type="button"
                className="btn-chip"
                onClick={() => stepSimulatedMinutes(-5)}
              >
                −5 min
              </button>
              <button
                type="button"
                className="btn-chip"
                onClick={() => stepSimulatedMinutes(1)}
              >
                +1 min
              </button>
              <button
                type="button"
                className="btn-chip"
                onClick={() => stepSimulatedMinutes(5)}
              >
                +5 min
              </button>
              <button
                type="button"
                className="btn-chip"
                onClick={() => stepSimulatedMinutes(15)}
              >
                +15 min
              </button>
              <button
                type="button"
                className="btn-chip"
                aria-pressed={state.clockMode === 'live'}
                onClick={() =>
                  setClockMode(state.clockMode === 'live' ? 'simulated' : 'live')
                }
              >
                {state.clockMode === 'live' ? 'Volver a simulado' : 'Reloj en vivo'}
              </button>
            </div>
            <div className="chip-grid">
              {QUICK_TIMES.map((hhmm) => (
                <button
                  key={hhmm}
                  type="button"
                  className="btn-chip"
                  aria-pressed={state.clockMode === 'simulated' && simHHMM === hhmm}
                  onClick={() => setSimulatedTime(hhmm)}
                >
                  {hhmm}
                </button>
              ))}
            </div>
          </div>

          <div className="workbench-group">
            <span className="workbench-label">Escenarios ficticios</span>
            <div className="chip-grid">
              <button type="button" className="btn-chip" onClick={() => applyPreset('base')}>
                Base 09:30
              </button>
              <button type="button" className="btn-chip" onClick={() => applyPreset('no_wake')}>
                Sin despertar
              </button>
              <button
                type="button"
                className="btn-chip"
                onClick={() => applyPreset('rehearsal_finished')}
              >
                Ensayo 10:02–10:47
              </button>
              <button type="button" className="btn-chip" onClick={() => applyPreset('overdue')}>
                Vencida 10:12
              </button>
              <button type="button" className="btn-chip" onClick={() => applyPreset('night')}>
                Noche
              </button>
              <button type="button" className="btn-chip" onClick={() => applyPreset('conflict')}>
                Conflicto
              </button>
            </div>
          </div>

          <div className="workbench-group">
            <span className="workbench-label">Tema</span>
            <div className="chip-grid">
              {(['system', 'light', 'dark'] as ThemePreference[]).map((opt) => (
                <button
                  key={opt}
                  type="button"
                  className="btn-chip"
                  aria-pressed={state.theme === opt}
                  onClick={() => setTheme(opt)}
                >
                  {opt === 'system' ? 'Sistema' : opt === 'light' ? 'Día' : 'Noche'}
                </button>
              ))}
            </div>
          </div>

          <div className="workbench-group">
            <span className="workbench-label">
              IndexedDB y sincronización · Revisión {childRevision} · Cola pendiente: {pendingCount}
            </span>
            <p className="field-hint">
              Abre otra pestaña con el botón <strong>+B ↗</strong> de arriba para probar que un cuidador inicie la siesta y el otro la termine en tiempo real, o activa <strong>Sin red</strong> para probar la cola sin conexión y conflictos de hora de fin.
            </p>
            <div className="chip-grid">
              {(['synced', 'pending', 'review'] as SyncStatus[]).map((st) => (
                <button
                  key={st}
                  type="button"
                  className="btn-chip"
                  aria-pressed={state.syncStatus === st}
                  onClick={() => setSyncStatus(st)}
                >
                  {SYNC_LABELS[st]}
                </button>
              ))}
            </div>
          </div>

          <div className="workbench-group">
            <span className="workbench-label">Lectura de marca Cuna lunar (24 px y 48 px)</span>
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 16, padding: '8px 0' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <CunaLunarMark variant="symbol" size={24} decorative />
                <span className="field-hint">24 px (simplificada)</span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <CunaLunarMark variant="symbol" size={48} decorative />
                <span className="field-hint">48 px (estrella visible)</span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <CunaLunarMark variant="mono" size={24} decorative />
                <span className="field-hint">Mono</span>
              </div>
            </div>
          </div>
        </div>
      </details>
    </>
  );
}

export function HoyScreen() {
  return (
    <AppShell>
      <HoyContent />
    </AppShell>
  );
}
