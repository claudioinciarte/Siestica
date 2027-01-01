'use client';

import { useEffect, useId, useRef } from 'react';

interface ConfirmDeleteDialogProps {
  open: boolean;
  label: string;
  onCancel: () => void;
  onConfirm: () => void;
}

export function ConfirmDeleteDialog({
  open,
  label,
  onCancel,
  onConfirm,
}: ConfirmDeleteDialogProps) {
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

  return (
    <dialog
      ref={dialogRef}
      className="app-dialog"
      aria-labelledby={titleId}
      onClose={() => {
        if (dialogRef.current) dialogRef.current.returnValue = '';
        onCancel();
      }}
    >
      <h1 id={titleId} className="dialog-title">
        ¿Eliminar este registro?
      </h1>
      <p style={{ margin: 0, color: 'var(--secundario)' }}>
        Se eliminará <strong>{label}</strong> del historial local de prueba.
      </p>
      <div className="dialog-actions">
        <button
          type="button"
          className="btn btn-secondary"
          autoFocus
          onClick={() => dialogRef.current?.close()}
        >
          Cancelar
        </button>
        <button
          type="button"
          className="btn btn-danger"
          onClick={() => {
            onConfirm();
            dialogRef.current?.close();
          }}
        >
          Eliminar
        </button>
      </div>
    </dialog>
  );
}
