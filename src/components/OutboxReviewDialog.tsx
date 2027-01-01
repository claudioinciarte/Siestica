'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { useSiestica } from '@/data/SiesticaContext';
import { describeSyncCommand } from '@/domain/syncEngine';

interface OutboxReviewDialogProps {
  open: boolean;
  onClose: () => void;
}

export function OutboxReviewDialog({ open, onClose }: OutboxReviewDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const {
    state,
    activeChild,
    outboxCommands,
    outboxIssues,
    discardOutboxCommand,
  } = useSiestica();
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const invalidCommands = outboxCommands.filter((cmd) => Boolean(outboxIssues[cmd.commandId]));

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  const handleDialogClose = () => {
    setConfirmingId(null);
    setBusyId(null);
    setError(null);
    onClose();
  };

  const handleConfirmDiscard = async (commandId: string) => {
    setBusyId(commandId);
    setError(null);
    const res = await discardOutboxCommand(commandId);
    setBusyId(null);
    if (!res.ok) {
      setError(res.error ?? 'No se pudo descartar la operación.');
      return;
    }
    setConfirmingId(null);
  };

  return (
    <dialog
      ref={dialogRef}
      className="app-dialog"
      aria-labelledby={titleId}
      onClose={() => {
        if (dialogRef.current) dialogRef.current.returnValue = '';
        handleDialogClose();
      }}
    >
      <h1 id={titleId} className="dialog-title">
        Operaciones pendientes de revisión
      </h1>
      <p style={{ margin: 0, color: 'var(--secundario)' }}>
        Se guardaron sin conexión, pero el historial cambió antes de aplicarlas. No se ha
        descartado nada: revisa cada una y decide.
      </p>

      {invalidCommands.length === 0 ? (
        <p className="notice-card" style={{ margin: 0 }}>
          No quedan operaciones pendientes de revisión.
        </p>
      ) : (
        <ul className="event-list">
          {invalidCommands.map((cmd) => {
            const issue = outboxIssues[cmd.commandId];
            const childAlias =
              state.children.find((c) => c.id === cmd.childId)?.alias ?? null;
            const isConfirming = confirmingId === cmd.commandId;
            const isBusy = busyId === cmd.commandId;
            return (
              <li
                key={cmd.commandId}
                className="event-item"
                style={{ flexDirection: 'column', alignItems: 'stretch', gap: 8 }}
              >
                <div>
                  <strong>{describeSyncCommand(cmd, activeChild.timezone)}</strong>
                  {childAlias && (
                    <div className="field-hint">Perfil: {childAlias}</div>
                  )}
                </div>
                <span className="field-error" role="alert">
                  {issue?.error ?? 'El comando no es válido.'}
                </span>
                {!isConfirming ? (
                  <div>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={() => {
                        setConfirmingId(cmd.commandId);
                        setError(null);
                      }}
                    >
                      Descartar…
                    </button>
                  </div>
                ) : (
                  <div className="alert-card" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <span>
                      ¿Descartar esta operación? No se aplicará y dejará de reintentarse. Si aún
                      la necesitas, repítela después en la pantalla correspondiente.
                    </span>
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        className="btn btn-danger"
                        disabled={isBusy}
                        onClick={() => void handleConfirmDiscard(cmd.commandId)}
                      >
                        {isBusy ? 'Descartando…' : 'Sí, descartar'}
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary"
                        disabled={isBusy}
                        onClick={() => setConfirmingId(null)}
                      >
                        No descartar
                      </button>
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}

      <div className="dialog-actions">
        <button
          type="button"
          className="btn btn-secondary"
          onClick={() => dialogRef.current?.close()}
        >
          Cerrar
        </button>
      </div>
    </dialog>
  );
}
