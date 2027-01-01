'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { NapPause, SleepEvent, SleepEventKind } from '@/domain/types';
import {
  buildIsoForLocalDayTime,
  computeNapNetSeconds,
  eventKindLabel,
  formatLocalHHMM,
  formatMinutesEs,
  shiftIsoMinutes,
  validateEventInput,
} from '@/domain/time';
import { FICTIONAL_DATE, createEventId, filterEventsForLocalDate } from '@/domain/hoyState';
import { isoWallDate } from '@/domain/predictor';

interface ManualEventDialogProps {
  open: boolean;
  childId: string;
  timezone: string;
  defaultTimeIso: string;
  existingEvents: SleepEvent[];
  editingEvent: SleepEvent | null;
  initialKind?: SleepEventKind;
  onClose: () => void;
  onSave: (event: SleepEvent) => Promise<{ ok: boolean; error?: string; warnings: string[] }>;
}

function stepHHMM(hhmm: string, delta: number): string {
  if (!/^\d{2}:\d{2}$/.test(hhmm)) return '09:30';
  const [h, m] = hhmm.split(':').map(Number);
  const total = (((h * 60 + m + delta) % 1440) + 1440) % 1440;
  const nh = String(Math.floor(total / 60)).padStart(2, '0');
  const nm = String(total % 60).padStart(2, '0');
  return `${nh}:${nm}`;
}

interface InnerFormProps extends Omit<ManualEventDialogProps, 'open' | 'onClose'> {
  onRequestClose: () => void;
  titleId: string;
}

function ManualEventForm({
  childId,
  timezone,
  defaultTimeIso,
  existingEvents,
  editingEvent,
  initialKind = 'NAP',
  onRequestClose,
  onSave,
  titleId,
}: InnerFormProps) {
  const errorId = useId();
  const kindId = useId();
  const startId = useId();
  const endId = useId();

  const targetKind = editingEvent?.kind ?? initialKind;
  const baseStart = editingEvent?.startedAt ?? defaultTimeIso;

  const [kind, setKind] = useState<SleepEventKind>(targetKind);
  const [startHHMM, setStartHHMM] = useState(() => formatLocalHHMM(baseStart, timezone));
  const [hasEnd, setHasEnd] = useState(() =>
    targetKind === 'NAP' ? (editingEvent ? editingEvent.endedAt !== null : true) :
      targetKind === 'NIGHT_WAKING' && !!editingEvent?.endedAt && editingEvent.endedAt !== editingEvent.startedAt
  );
  const [endHHMM, setEndHHMM] = useState(() => {
    if (editingEvent?.endedAt) return formatLocalHHMM(editingEvent.endedAt, timezone);
    if (editingEvent) return formatLocalHHMM(defaultTimeIso, timezone);
    return formatLocalHHMM(shiftIsoMinutes(baseStart, 45, timezone), timezone);
  });
  const [pauses, setPauses] = useState<Array<{ id: string; start: string; end: string }>>(() =>
    targetKind === 'NAP' && editingEvent
      ? editingEvent.pauses.map((p) => ({
          id: p.id,
          start: formatLocalHHMM(p.startedAt, timezone),
          end: p.endedAt
            ? formatLocalHHMM(p.endedAt, timezone)
            : formatLocalHHMM(defaultTimeIso, timezone),
        }))
      : []
  );
  const [error, setError] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);

  const buildDraftEvent = (): { event?: SleepEvent; parseError?: string } => {
    try {
      const localDate =
        editingEvent?.localDate ?? (isoWallDate(defaultTimeIso) || FICTIONAL_DATE);
      const startedAt = editingEvent && startHHMM === formatLocalHHMM(editingEvent.startedAt, timezone)
        ? editingEvent.startedAt : buildIsoForLocalDayTime(localDate, startHHMM, timezone);
      const endDay = editingEvent?.endedAt ? isoWallDate(editingEvent.endedAt) || localDate : localDate;
      const endedAt =
        kind === 'NAP' || kind === 'NIGHT_WAKING'
          ? hasEnd
            ? editingEvent?.endedAt && endHHMM === formatLocalHHMM(editingEvent.endedAt, timezone)
              ? editingEvent.endedAt
              : buildIsoForLocalDayTime(endDay, endHHMM, timezone)
            : kind === 'NAP' ? null : startedAt
          : startedAt;
      const builtPauses: NapPause[] =
        kind === 'NAP'
          ? pauses.map((p) => ({
              id: p.id,
              startedAt: buildIsoForLocalDayTime(localDate, p.start, timezone),
              endedAt: p.end ? buildIsoForLocalDayTime(localDate, p.end, timezone) : null,
            }))
          : [];
      return {
        event: {
          ...editingEvent,
          id: editingEvent?.id ?? createEventId('manual'),
          childId,
          kind,
          startedAt,
          endedAt,
          localDate,
          timezone,
          pauses: builtPauses,
          importedPauseSec: kind === 'NAP' && builtPauses.length === 0 ? editingEvent?.importedPauseSec : undefined,
        },
      };
    } catch (exc) {
      return {
        parseError: exc instanceof Error ? exc.message : 'Hora inválida.',
      };
    }
  };

  const draftResult = buildDraftEvent();
  const sameDayExisting = draftResult.event
    ? filterEventsForLocalDate(existingEvents, draftResult.event.localDate)
    : existingEvents;
  const previewValidation = draftResult.event
    ? validateEventInput({
        id: draftResult.event.id,
        kind: draftResult.event.kind,
        startedAt: draftResult.event.startedAt,
        endedAt: draftResult.event.endedAt,
        pauses: draftResult.event.pauses,
        existingEvents: sameDayExisting,
      })
    : null;

  const previewNetSeconds =
    draftResult.event &&
    draftResult.event.kind === 'NAP' &&
    draftResult.event.endedAt !== null &&
    previewValidation?.valid
      ? computeNapNetSeconds(draftResult.event, Date.parse(draftResult.event.endedAt))
      : null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (draftResult.parseError || !draftResult.event) {
      setError(draftResult.parseError ?? 'Revisa las horas introducidas.');
      return;
    }
    if (saving) return;
    setSaving(true);
    const result = await onSave(draftResult.event);
    setSaving(false);
    if (!result.ok) {
      setError(result.error ?? 'No se pudo guardar el registro.');
      setWarnings(result.warnings);
      return;
    }
    setError(null);
    setWarnings([]);
    onRequestClose();
  };

  return (
    <>
      <h1 id={titleId} className="dialog-title">
        {editingEvent
          ? `Editar ${eventKindLabel(editingEvent.kind).toLowerCase()}`
          : 'Registro manual'}
      </h1>

      <form onSubmit={handleSubmit} className="actions-stack" noValidate>
        <div className="field-group">
          <label htmlFor={kindId} className="field-label">
            Tipo de evento
          </label>
          <select
            id={kindId}
            className="field-select"
            value={kind}
            disabled={Boolean(editingEvent)}
            onChange={(e) => {
              const nextKind = e.target.value as SleepEventKind;
              setKind(nextKind);
              setHasEnd(nextKind === 'NAP');
              if (nextKind !== 'NAP') setPauses([]);
            }}
          >
            <option value="WOKE_UP">Despertar</option>
            <option value="NAP">Siesta</option>
            <option value="BED_TIME">Inicio nocturno</option>
            <option value="NIGHT_WAKING">Despertar nocturno</option>
          </select>
        </div>

        <div className="field-group">
          <label htmlFor={startId} className="field-label">
            {kind === 'NAP' ? 'Hora de inicio' : 'Hora del registro'}
          </label>
          <div className="time-stepper">
            <button
              type="button"
              className="btn-chip"
              aria-label="Restar un minuto al inicio"
              onClick={() => setStartHHMM((prev) => stepHHMM(prev, -1))}
            >
              −1
            </button>
            <input
              id={startId}
              type="time"
              className="field-input"
              value={startHHMM}
              onChange={(e) => setStartHHMM(e.target.value)}
              aria-describedby={error ? errorId : undefined}
              required
              autoFocus
            />
            <button
              type="button"
              className="btn-chip"
              aria-label="Sumar un minuto al inicio"
              onClick={() => setStartHHMM((prev) => stepHHMM(prev, 1))}
            >
              +1
            </button>
          </div>
        </div>

        {(kind === 'NAP' || kind === 'NIGHT_WAKING') && (
          <>
            <div className="field-group">
              <label
                className="field-label"
                style={{ display: 'flex', alignItems: 'center', gap: 10 }}
              >
                <input
                  type="checkbox"
                  checked={hasEnd}
                  onChange={(e) => setHasEnd(e.target.checked)}
                  style={{ width: 22, height: 22 }}
                />
                <span>{kind === 'NAP' ? 'Siesta terminada' : 'Registrar duración'}</span>
              </label>
            </div>

            {hasEnd && (
              <div className="field-group">
                <label htmlFor={endId} className="field-label">
                  Hora de fin
                </label>
                <div className="time-stepper">
                  <button
                    type="button"
                    className="btn-chip"
                    aria-label="Restar un minuto al fin"
                    onClick={() => setEndHHMM((prev) => stepHHMM(prev, -1))}
                  >
                    −1
                  </button>
                  <input
                    id={endId}
                    type="time"
                    className="field-input"
                    value={endHHMM}
                    onChange={(e) => setEndHHMM(e.target.value)}
                    aria-describedby={error ? errorId : undefined}
                    required
                  />
                  <button
                    type="button"
                    className="btn-chip"
                    aria-label="Sumar un minuto al fin"
                    onClick={() => setEndHHMM((prev) => stepHHMM(prev, 1))}
                  >
                    +1
                  </button>
                </div>
              </div>
            )}

            {kind === 'NAP' && (
              <>
                {editingEvent?.importedPauseSec && !pauses.length ? <p className="field-hint">Pausa importada: {Math.round(editingEvent.importedPauseSec / 60)} min. Si añades pausas detalladas, sustituirán el total importado.</p> : null}
            <div className="field-group">
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                }}
              >
                <span className="field-label">Pausas</span>
                <button
                  type="button"
                  className="btn-chip"
                  onClick={() =>
                    setPauses((prev) => [
                      ...prev,
                      {
                        id: createEventId('pause'),
                        start: startHHMM,
                        end: stepHHMM(startHHMM, 5),
                      },
                    ])
                  }
                >
                  Añadir pausa
                </button>
              </div>
              {pauses.map((p, idx) => (
                <div className="pause-row" key={p.id}>
                  <div className="field-group">
                    <label htmlFor={`${p.id}-s`} className="field-hint">
                      Inicio pausa {idx + 1}
                    </label>
                    <input
                      id={`${p.id}-s`}
                      type="time"
                      className="field-input"
                      value={p.start}
                      onChange={(e) =>
                        setPauses((prev) =>
                          prev.map((item) =>
                            item.id === p.id ? { ...item, start: e.target.value } : item
                          )
                        )
                      }
                    />
                  </div>
                  <div className="field-group">
                    <label htmlFor={`${p.id}-e`} className="field-hint">
                      Fin pausa {idx + 1}
                    </label>
                    <input
                      id={`${p.id}-e`}
                      type="time"
                      className="field-input"
                      value={p.end}
                      onChange={(e) =>
                        setPauses((prev) =>
                          prev.map((item) =>
                            item.id === p.id ? { ...item, end: e.target.value } : item
                          )
                        )
                      }
                    />
                  </div>
                  <button
                    type="button"
                    className="btn-chip"
                    aria-label={`Quitar pausa ${idx + 1}`}
                    onClick={() =>
                      setPauses((prev) => prev.filter((item) => item.id !== p.id))
                    }
                  >
                    ✕
                  </button>
                </div>
              ))}
            </div>
              </>
            )}

            {previewNetSeconds !== null && (
              <div className="notice-card">
                <strong>Duración neta prevista:</strong>{' '}
                {formatMinutesEs(previewNetSeconds / 60)} (
                {Math.round(previewNetSeconds / 60)} min)
              </div>
            )}
          </>
        )}

        {(error || (previewValidation && !previewValidation.valid)) && (
          <p id={errorId} className="field-error" role="alert">
            {error ?? previewValidation?.errors[0]}
          </p>
        )}

        {(warnings.length > 0 || (previewValidation?.warnings.length ?? 0) > 0) && (
          <p className="field-warning">
            {warnings[0] ?? previewValidation?.warnings[0]}
          </p>
        )}

        <div className="dialog-actions">
          <button
            type="button"
            className="btn btn-secondary"
            onClick={onRequestClose}
          >
            Cancelar
          </button>
          <button type="submit" className="btn btn-primary" disabled={saving}>
            {saving ? 'Guardando…' : 'Guardar'}
          </button>
        </div>
      </form>
    </>
  );
}

export function ManualEventDialog({
  open,
  childId,
  timezone,
  defaultTimeIso,
  existingEvents,
  editingEvent,
  initialKind = 'NAP',
  onClose,
  onSave,
}: ManualEventDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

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

  const formKey = editingEvent ? editingEvent.id : `new-${initialKind}-${defaultTimeIso}`;

  return (
    <dialog
      ref={dialogRef}
      className="app-dialog"
      aria-labelledby={titleId}
      onClose={() => {
        if (dialogRef.current) dialogRef.current.returnValue = '';
        onClose();
      }}
      {...({ closedby: 'any' } as Record<string, string>)}
    >
      {open && (
        <ManualEventForm
          key={formKey}
          childId={childId}
          timezone={timezone}
          defaultTimeIso={defaultTimeIso}
          existingEvents={existingEvents}
          editingEvent={editingEvent}
          initialKind={initialKind}
          titleId={titleId}
          onRequestClose={() => dialogRef.current?.close()}
          onSave={onSave}
        />
      )}
    </dialog>
  );
}
