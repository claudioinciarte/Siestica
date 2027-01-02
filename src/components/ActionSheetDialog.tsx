'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { useSiestica } from '@/data/SiesticaContext';
import { SleepEvent, SleepEventKind } from '@/domain/types';
import {
  buildIsoForLocalDayTime,
  eventKindLabel,
  formatHMClock,
  formatLocalHHMM,
  formatMinutesEs,
} from '@/domain/time';
import { FICTIONAL_DATE } from '@/domain/hoyState';
import { isoWallDate } from '@/domain/predictor';
import { EventGlyph } from './EventGlyph';

export type SheetViewMode = 'menu' | 'detail';

export interface SheetRequest {
  open: boolean;
  mode: SheetViewMode;
  kind?: SleepEventKind;
  editingEvent?: SleepEvent | null;
}

interface ActionSheetDialogProps {
  request: SheetRequest;
  onClose: () => void;
  onSelectMode: (next: SheetRequest) => void;
  onOpenAdvanced: (kind: SleepEventKind, editingEvent?: SleepEvent | null) => void;
  onRequestDelete: (event: SleepEvent) => void;
}

function stepHHMM(hhmm: string, delta: number): string {
  if (!/^\d{2}:\d{2}$/.test(hhmm)) return '09:30';
  const [h, m] = hhmm.split(':').map(Number);
  const total = (((h * 60 + m + delta) % 1440) + 1440) % 1440;
  const nh = String(Math.floor(total / 60)).padStart(2, '0');
  const nm = String(total % 60).padStart(2, '0');
  return `${nh}:${nm}`;
}

function relativeLabel(targetIso: string, nowMs: number): string {
  const diffMin = Math.round((Date.parse(targetIso) - nowMs) / 60000);
  if (Math.abs(diffMin) === 0) return 'Ahora mismo';
  if (diffMin < 0) return `Hace ${formatMinutesEs(Math.abs(diffMin))}`;
  return `En ${formatMinutesEs(diffMin)}`;
}

function sheetKindTitle(kind: SleepEventKind): string {
  if (kind === 'BED_TIME') return 'A dormir';
  return eventKindLabel(kind);
}

function DetailBody({
  kind,
  editingEvent,
  onBack,
  onClose,
  onOpenAdvanced,
  onRequestDelete,
}: {
  kind: SleepEventKind;
  editingEvent: SleepEvent | null;
  onBack: () => void;
  onClose: () => void;
  onOpenAdvanced: (kind: SleepEventKind, editingEvent?: SleepEvent | null) => void;
  onRequestDelete: (event: SleepEvent) => void;
}) {
  const {
    activeChild,
    projection,
    nowMs,
    nowIso,
    handlePrimaryWake,
    handleStartNap,
    handlePauseNap,
    handleResumeNap,
    handleFinishNap,
    handleRecordInstant,
    handleSaveEvent,
  } = useSiestica();

  const timeInputId = useId();
  const isEditingActiveNap =
    kind === 'NAP' &&
    !editingEvent &&
    (projection.state === 'sleeping' || projection.state === 'paused');

  const initialIso = editingEvent?.startedAt ?? nowIso;
  const [hhmm, setHhmm] = useState(() => formatLocalHHMM(initialIso, activeChild.timezone));
  const [error, setError] = useState<string | null>(null);

  const selectedIso = (() => {
    try {
      return buildIsoForLocalDayTime(
        editingEvent?.localDate ?? (isoWallDate(nowIso) || FICTIONAL_DATE),
        hhmm,
        activeChild.timezone
      );
    } catch {
      return initialIso;
    }
  })();

  const handleConfirmInstant = async () => {
    setError(null);
    if (editingEvent) {
      const updated: SleepEvent = {
        ...editingEvent,
        startedAt: selectedIso,
        endedAt: editingEvent.kind === 'NAP' ? editingEvent.endedAt :
          editingEvent.kind === 'NIGHT_WAKING' && editingEvent.endedAt
            ? new Date(Date.parse(selectedIso) + Date.parse(editingEvent.endedAt) - Date.parse(editingEvent.startedAt)).toISOString()
            : selectedIso,
      };
      const res = await handleSaveEvent(updated);
      if (!res.ok) {
        setError(res.error ?? 'No se pudo guardar la hora.');
        return;
      }
      onClose();
      return;
    }

    if (kind === 'WOKE_UP') {
      handlePrimaryWake(selectedIso);
    } else if (kind === 'BED_TIME' || kind === 'NIGHT_WAKING') {
      handleRecordInstant(kind, selectedIso);
    } else if (kind === 'NAP') {
      handleStartNap(selectedIso);
    }
    onClose();
  };

  return (
    <div className="sheet-detail">
      <div className="sheet-topbar">
        <button
          type="button"
          className="sheet-icon-btn"
          aria-label="Volver al menú"
          onClick={onBack}
        >
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M15 18l-6-6 6-6" />
          </svg>
        </button>

        <div className="sheet-topbar-right">
          {editingEvent && (
            <button
              type="button"
              className="sheet-icon-btn sheet-icon-danger"
              aria-label="Eliminar registro"
              onClick={() => {
                onClose();
                onRequestDelete(editingEvent);
              }}
            >
              <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14" />
              </svg>
            </button>
          )}
          <button
            type="button"
            className="sheet-icon-btn"
            aria-label="Edición avanzada con pausas y fin"
            onClick={() => {
              onClose();
              onOpenAdvanced(kind, editingEvent);
            }}
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <circle cx="5" cy="12" r="2" />
              <circle cx="12" cy="12" r="2" />
              <circle cx="19" cy="12" r="2" />
            </svg>
          </button>
          <button
            type="button"
            className="sheet-icon-btn"
            aria-label="Cerrar"
            onClick={onClose}
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        </div>
      </div>

      <div className="sheet-detail-hero">
        <EventGlyph kind={kind} size={64} />
        <p className="sheet-detail-title">
          {isEditingActiveNap
            ? projection.state === 'paused'
              ? 'Siesta en pausa'
              : 'Siesta en curso'
            : sheetKindTitle(kind)}
        </p>

        {isEditingActiveNap ? (
          <>
            <p className="sheet-big-time" aria-live="off">
              {formatHMClock(projection.netSeconds)}
            </p>
            <p className="sheet-rel-label">
              {projection.state === 'paused'
                ? `Contador detenido · Pausa ${formatHMClock(projection.pauseSeconds)}`
                : `Empezó a las ${formatLocalHHMM(
                    projection.activeNap?.startedAt ?? nowIso,
                    activeChild.timezone
                  )}`}
            </p>
          </>
        ) : (
          <>
            <label htmlFor={timeInputId} className="visually-hidden">
              Hora del registro
            </label>
            <input
              id={timeInputId}
              type="time"
              className="sheet-time-input"
              value={hhmm}
              onChange={(e) => setHhmm(e.target.value)}
            />
            <p className="sheet-rel-label">{relativeLabel(selectedIso, nowMs)}</p>
          </>
        )}
      </div>

      {error && (
        <p className="field-error" role="alert" style={{ textAlign: 'center' }}>
          {error}
        </p>
      )}

      {isEditingActiveNap ? (
        <div className="sheet-controls-row">
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => {
              if (projection.state === 'paused') {
                handleResumeNap();
              } else {
                handlePauseNap();
              }
              onClose();
            }}
          >
            {projection.state === 'paused' ? 'Reanudar' : 'Pausar'}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => {
              handleFinishNap();
              onClose();
            }}
          >
            Terminar siesta
          </button>
        </div>
      ) : (
        <div className="sheet-controls-row">
          <button
            type="button"
            className="sheet-step-btn"
            aria-label="Restar 1 minuto"
            onClick={() => setHhmm((prev) => stepHHMM(prev, -1))}
          >
            <span>−1</span>
            <small>min</small>
          </button>

          <button
            type="button"
            className="sheet-cta-circle"
            aria-label={
              kind === 'NAP' && !editingEvent
                ? `Iniciar siesta a las ${hhmm}`
                : `Confirmar ${sheetKindTitle(kind).toLowerCase()} a las ${hhmm}`
            }
            onClick={handleConfirmInstant}
          >
            {kind === 'NAP' && !editingEvent ? (
              <svg width="28" height="28" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <path d="M8 5.5v13l10.5-6.5L8 5.5Z" />
              </svg>
            ) : (
              <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M5 12.5l4.8 4.8L19 7.5" />
              </svg>
            )}
          </button>

          <button
            type="button"
            className="sheet-step-btn"
            aria-label="Sumar 1 minuto"
            onClick={() => setHhmm((prev) => stepHHMM(prev, 1))}
          >
            <span>+1</span>
            <small>min</small>
          </button>
        </div>
      )}
    </div>
  );
}

export function ActionSheetDialog({
  request,
  onClose,
  onSelectMode,
  onOpenAdvanced,
  onRequestDelete,
}: ActionSheetDialogProps) {
  const { activeChild, projection, nowMs } = useSiestica();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (request.open && !dialog.open) {
      dialog.showModal();
    } else if (!request.open && dialog.open) {
      dialog.close();
    }
  }, [request.open]);

  // Fallback de light-dismiss para navegadores sin <dialog closedby>
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || 'closedBy' in HTMLDialogElement.prototype) return;
    let pressedOutside = false;
    const outside = (e: PointerEvent) => {
      const r = dialog.getBoundingClientRect();
      return (
        e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom
      );
    };
    const onDown = (e: PointerEvent) => {
      pressedOutside = outside(e);
    };
    const onUp = (e: PointerEvent) => {
      if (pressedOutside && outside(e)) {
        dialog.close();
      }
    };
    dialog.addEventListener('pointerdown', onDown);
    dialog.addEventListener('pointerup', onUp);
    return () => {
      dialog.removeEventListener('pointerdown', onDown);
      dialog.removeEventListener('pointerup', onUp);
    };
  }, []);

  const lastMorningWake = projection.todayEvents.find((e) => e.kind === 'WOKE_UP') ?? null;
  const lastBedTime =
    [...projection.todayEvents].reverse().find((e) => e.kind === 'BED_TIME') ?? null;

  const tiles: Array<{ kind: SleepEventKind; label: string; hint: string }> = [
    {
      kind: 'WOKE_UP',
      label: 'Despertar',
      hint: lastMorningWake
        ? `${formatLocalHHMM(lastMorningWake.startedAt, activeChild.timezone)} · ${relativeLabel(
            lastMorningWake.startedAt,
            nowMs
          )}`
        : 'Inicio del día',
    },
    {
      kind: 'NAP',
      label: 'Siesta',
      hint:
        projection.state === 'sleeping'
          ? 'En curso'
          : projection.state === 'paused'
          ? 'En pausa'
          : projection.forecast?.predictedKind === 'NAP'
          ? `${projection.forecast.initialWindow ? 'Orientativa' : 'Prevista'} ${formatLocalHHMM(projection.forecast.targetAt, activeChild.timezone)}`
          : projection.forecast?.alternativeKind === 'NAP' && projection.forecast.alternativeTargetAt
          ? `Posible ${formatLocalHHMM(projection.forecast.alternativeTargetAt, activeChild.timezone)}`
          : 'Iniciar o registrar',
    },
    {
      kind: 'BED_TIME',
      label: 'A dormir',
      hint: lastBedTime
        ? `Hoy ${formatLocalHHMM(lastBedTime.startedAt, activeChild.timezone)}`
        : 'Inicio nocturno',
    },
    {
      kind: 'NIGHT_WAKING',
      label: 'Despertar nocturno',
      hint: 'Registro puntual',
    },
  ];

  const activeKind = request.editingEvent?.kind ?? request.kind ?? 'NAP';

  return (
    <dialog
      ref={dialogRef}
      className="sheet-dialog"
      aria-labelledby={titleId}
      onClose={() => {
        if (dialogRef.current) dialogRef.current.returnValue = '';
        onClose();
      }}
      {...({ closedby: 'any' } as Record<string, string>)}
    >
      <span className="sheet-handle" aria-hidden="true" />
      <h1 id={titleId} className="visually-hidden">
        {request.mode === 'menu'
          ? `Registrar evento para ${activeChild.alias}`
          : sheetKindTitle(activeKind)}
      </h1>

      {request.open && request.mode === 'menu' && (
        <div className="sheet-menu">
          <div className="sheet-menu-header">
            <span className="sheet-menu-title">Registrar · {activeChild.alias}</span>
            <button
              type="button"
              className="sheet-icon-btn"
              aria-label="Cerrar"
              onClick={() => dialogRef.current?.close()}
            >
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
                <path d="M6 6l12 12M18 6L6 18" />
              </svg>
            </button>
          </div>

          <div className="sheet-grid">
            {tiles.map((tile) => (
              <button
                key={tile.kind}
                type="button"
                className="sheet-tile"
                autoFocus={tile.kind === 'NAP'}
                onClick={() =>
                  onSelectMode({
                    open: true,
                    mode: 'detail',
                    kind: tile.kind,
                    editingEvent: null,
                  })
                }
              >
                <EventGlyph kind={tile.kind} size={52} />
                <span className="sheet-tile-label">{tile.label}</span>
                <span className="sheet-tile-hint">{tile.hint}</span>
              </button>
            ))}
          </div>

          <button
            type="button"
            className="btn btn-secondary"
            style={{ width: '100%' }}
            onClick={() => {
              onClose();
              onOpenAdvanced('NAP', null);
            }}
          >
            Registro avanzado (inicio, fin y pausas)
          </button>
        </div>
      )}

      {request.open && request.mode === 'detail' && (
        <DetailBody
          key={`${activeKind}-${request.editingEvent?.id ?? 'new'}`}
          kind={activeKind}
          editingEvent={request.editingEvent ?? null}
          onBack={() => onSelectMode({ open: true, mode: 'menu' })}
          onClose={() => dialogRef.current?.close()}
          onOpenAdvanced={onOpenAdvanced}
          onRequestDelete={onRequestDelete}
        />
      )}
    </dialog>
  );
}
