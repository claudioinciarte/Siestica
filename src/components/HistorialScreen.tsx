'use client';

import { useState } from 'react';
import Link from 'next/link';
import { AppShell } from './AppShell';
import { CunaLunarMark } from './CunaLunarMark';
import { ManualEventDialog } from './ManualEventDialog';
import { ConfirmDeleteDialog } from './ConfirmDeleteDialog';
import { SyncSessionBar, formatEventAttribution } from './SyncSessionBar';
import { useSiestica } from '@/data/SiesticaContext';
import { SleepEvent } from '@/domain/types';
import {
  computeNapNetSeconds,
  computeTotalPauseSeconds,
  eventKindLabel,
  formatLocalHHMM,
  formatMinutesEs,
} from '@/domain/time';

function shiftCalendarDate(localDate: string, deltaDays: number): string {
  const [y, m, d] = localDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  const ny = dt.getUTCFullYear();
  const nm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const nd = String(dt.getUTCDate()).padStart(2, '0');
  return `${ny}-${nm}-${nd}`;
}

export function HistorialScreen() {
  const {
    state,
    activeChild,
    activeEvents,
    activeLocalDate,
    completeDaysCount,
    projection,
    nowMs,
    nowIso,
    setActiveChildId,
    setSimulatedDate,
    handleSaveEvent,
    handleDeleteEvent,
  } = useSiestica();

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<SleepEvent | null>(null);
  const [toDelete, setToDelete] = useState<SleepEvent | null>(null);

  const completedNapSeconds = projection.todayEvents
    .filter((e) => e.kind === 'NAP' && e.endedAt !== null)
    .reduce((acc, evt) => acc + computeNapNetSeconds(evt, nowMs), 0);

  return (
    <AppShell>
      <header className="top-header">
        <CunaLunarMark variant="lockup" size={28} />
        <div className="header-controls">
          <label htmlFor="historial-nino" className="visually-hidden">
            Seleccionar niño
          </label>
          <select
            id="historial-nino"
            className="child-select"
            value={activeChild.id}
            onChange={(e) => setActiveChildId(e.target.value)}
          >
            {state.children.map((c) => (
              <option key={c.id} value={c.id}>
                {c.alias}
              </option>
            ))}
          </select>
          <Link
            href="/importar"
            className="btn-chip"
            style={{ display: 'inline-flex', alignItems: 'center' }}
          >
            Importar CSV
          </Link>
        </div>
      </header>

      <SyncSessionBar showClock={false} />

      <h1 className="page-title">Historial · {activeChild.alias}</h1>
      <p className="status-subtitle" style={{ textAlign: 'left' }}>
        Jornadas completas para el predictor: <strong>{completeDaysCount}</strong> · Siestas de este día:{' '}
        <strong>{formatMinutesEs(completedNapSeconds / 60)}</strong>
      </p>

      <section className="agenda-card" aria-label="Navegación por fecha">
        <div className="time-stepper">
          <button
            type="button"
            className="btn-chip"
            aria-label="Día anterior"
            onClick={() => setSimulatedDate(shiftCalendarDate(activeLocalDate, -1))}
          >
            ←
          </button>
          <label htmlFor="historial-fecha" className="visually-hidden">
            Fecha local del historial
          </label>
          <input
            id="historial-fecha"
            type="date"
            className="field-input"
            value={activeLocalDate}
            onChange={(e) => {
              if (e.target.value) setSimulatedDate(e.target.value);
            }}
          />
          <button
            type="button"
            className="btn-chip"
            aria-label="Día siguiente"
            onClick={() => setSimulatedDate(shiftCalendarDate(activeLocalDate, 1))}
          >
            →
          </button>
        </div>
      </section>

      <section className="agenda-card" aria-label="Eventos registrados">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
          <h2 style={{ margin: 0 }}>Eventos · {activeLocalDate}</h2>
          <button
            type="button"
            className="btn btn-primary"
            style={{ minBlockSize: 48 }}
            onClick={() => {
              setEditing(null);
              setDialogOpen(true);
            }}
          >
            Añadir
          </button>
        </div>

        {projection.todayEvents.length === 0 ? (
          <p className="status-subtitle" style={{ textAlign: 'left' }}>
            Sin registros en {activeLocalDate} para {activeChild.alias}.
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
              const pauseSec =
                isNap && evt.pauses.length > 0
                  ? computeTotalPauseSeconds(evt.pauses, nowMs)
                  : evt.importedPauseSec ?? 0;
              const pauseMin = Math.round(pauseSec / 60);
              const attribution = formatEventAttribution(evt);
              const label = `${eventKindLabel(evt.kind)} (${startStr})`;
              return (
                <li className="event-item" key={evt.id} style={{ flexWrap: 'wrap' }}>
                  <div className="event-meta">
                    <div className="event-title-row">
                      <span className="marker-shape" data-kind={evt.kind} aria-hidden="true" />
                      <span>{eventKindLabel(evt.kind)}</span>
                    </div>
                    <span className="event-time">
                      {isNap
                        ? `${startStr} – ${endStr} · ${netMin} min netos${
                            pauseMin > 0 ? ` · pausa ${pauseMin} min` : ''
                          }`
                        : evt.kind === 'NIGHT_WAKING' && evt.endedAt && evt.endedAt !== evt.startedAt
                          ? `${startStr} – ${endStr} · ${Math.round((Date.parse(evt.endedAt) - Date.parse(evt.startedAt)) / 60000)} min`
                          : startStr}
                      {attribution ? ` · ${attribution}` : ''}
                    </span>
                  </div>
                  <div className="event-actions">
                    <button
                      type="button"
                      className="btn-chip"
                      aria-label={`Editar ${label}`}
                      onClick={() => {
                        setEditing(evt);
                        setDialogOpen(true);
                      }}
                    >
                      Editar
                    </button>
                    <button
                      type="button"
                      className="btn-chip"
                      style={{ color: 'var(--error)', borderColor: 'var(--error)' }}
                      aria-label={`Eliminar ${label}`}
                      onClick={() => setToDelete(evt)}
                    >
                      Eliminar
                    </button>
                  </div>
                </li>
              );
            })}
          </ol>
        )}
      </section>

      <ManualEventDialog
        open={dialogOpen}
        childId={activeChild.id}
        timezone={activeChild.timezone}
        defaultTimeIso={nowIso}
        existingEvents={activeEvents}
        editingEvent={editing}
        onClose={() => {
          setDialogOpen(false);
          setEditing(null);
        }}
        onSave={handleSaveEvent}
      />

      <ConfirmDeleteDialog
        open={Boolean(toDelete)}
        label={
          toDelete
            ? `${eventKindLabel(toDelete.kind)} de las ${formatLocalHHMM(
                toDelete.startedAt,
                activeChild.timezone
              )}`
            : ''
        }
        onCancel={() => setToDelete(null)}
        onConfirm={() => {
          if (toDelete) handleDeleteEvent(toDelete.id);
          setToDelete(null);
        }}
      />
    </AppShell>
  );
}
