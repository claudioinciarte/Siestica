'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useSupabaseAuth } from '@/data/SupabaseAuthContext';
import React, { createContext, useCallback, useContext, useState } from 'react';
import { BottomTabs } from './BottomTabs';
import { FloatingMiniBar } from './FloatingMiniBar';
import { ActionSheetDialog, SheetRequest } from './ActionSheetDialog';
import { ManualEventDialog } from './ManualEventDialog';
import { ConfirmDeleteDialog } from './ConfirmDeleteDialog';
import { useSiestica } from '@/data/SiesticaContext';
import { SleepEvent, SleepEventKind } from '@/domain/types';
import { eventKindLabel, formatLocalHHMM } from '@/domain/time';

interface ActionSheetContextValue {
  openMenu: () => void;
  openKind: (kind: SleepEventKind) => void;
  openEditEvent: (event: SleepEvent) => void;
}

const ActionSheetContext = createContext<ActionSheetContextValue | null>(null);

export function useActionSheet(): ActionSheetContextValue {
  const ctx = useContext(ActionSheetContext);
  if (!ctx) {
    throw new Error('useActionSheet debe usarse dentro de AppShell');
  }
  return ctx;
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const {
    cloudReady,
    activeChild,
    activeEvents,
    nowIso,
    handleSaveEvent,
    handleDeleteEvent,
  } = useSiestica();

  const { user, loading } = useSupabaseAuth();
  const pathname = usePathname();
  const accountRoute = ['/acceso', '/recuperar', '/hogar'].includes(pathname);
  const locked = loading || Boolean(user && !cloudReady);
  const [sheet, setSheet] = useState<SheetRequest>({ open: false, mode: 'menu' });
  const [manualState, setManualState] = useState<{
    open: boolean;
    kind: SleepEventKind;
    editing: SleepEvent | null;
  }>({ open: false, kind: 'NAP', editing: null });
  const [toDelete, setToDelete] = useState<SleepEvent | null>(null);

  const openMenu = useCallback(() => {
    setSheet({ open: true, mode: 'menu', editingEvent: null });
  }, []);

  const openKind = useCallback((kind: SleepEventKind) => {
    setSheet({ open: true, mode: 'detail', kind, editingEvent: null });
  }, []);

  const openEditEvent = useCallback((event: SleepEvent) => {
    setSheet({ open: true, mode: 'detail', kind: event.kind, editingEvent: event });
  }, []);

  const handleOpenAdvanced = useCallback(
    (kind: SleepEventKind, editingEvent?: SleepEvent | null) => {
      setManualState({ open: true, kind, editing: editingEvent ?? null });
    },
    []
  );

  return (
    <ActionSheetContext.Provider value={{ openMenu, openKind, openEditEvent }}>
      <div className="app-shell">
        <main className="app-main" id="contenido-principal">
          {locked && !accountRoute ? <section className="agenda-card actions-stack"><h2>{loading ? "Cargando sesión…" : "Selecciona un bebé de tu hogar"}</h2><p>No se muestran datos de otra sesión ni del modo de ejemplo.</p><Link className="btn btn-primary" href="/hogar">Gestionar hogar</Link></section> : children}
        </main>

        {!locked && <div className="floating-chrome">
          <FloatingMiniBar onOpenKind={openKind} onOpenMenu={openMenu} />
          <BottomTabs onOpenPlus={openMenu} />
        </div>}

        {!locked && <><ActionSheetDialog
          request={sheet}
          onClose={() => setSheet((prev) => ({ ...prev, open: false }))}
          onSelectMode={setSheet}
          onOpenAdvanced={handleOpenAdvanced}
          onRequestDelete={setToDelete}
        />

        <ManualEventDialog
          open={manualState.open}
          childId={activeChild.id}
          timezone={activeChild.timezone}
          defaultTimeIso={nowIso}
          existingEvents={activeEvents}
          editingEvent={manualState.editing}
          initialKind={manualState.kind}
          onClose={() => setManualState((prev) => ({ ...prev, open: false, editing: null }))}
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
        /></>}
      </div>
    </ActionSheetContext.Provider>
  );
}
