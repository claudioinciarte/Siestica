'use client';

import { useState } from 'react';
import { useSiestica } from '@/data/SiesticaContext';
import { useSupabaseAuth } from '@/data/SupabaseAuthContext';
import { CaregiverId } from '@/domain/types';
import { formatLocalHHMM } from '@/domain/time';
import { OutboxReviewDialog } from './OutboxReviewDialog';

const RAW_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function readableAuthor(value?: string): string | null {
  if (!value || RAW_UUID_RE.test(value.trim())) return null;
  return value;
}

export function formatEventAttribution(evt: {
  createdBy?: string;
  updatedBy?: string;
  pendingSync?: boolean;
}): string {
  const parts: string[] = [];
  const created = readableAuthor(evt.createdBy);
  const updated = readableAuthor(evt.updatedBy);
  if (created && updated && created !== updated) {
    parts.push(`${created} → ${updated}`);
  } else if (updated || created) {
    parts.push((updated ?? created)!);
  }
  if (evt.pendingSync) {
    parts.push('Pendiente de enviar');
  }
  return parts.join(' · ');
}

export function SyncSessionBar({ showClock = true }: { showClock?: boolean }) {
  const {
    state,
    caregiver,
    isOffline,
    pendingCount,
    outboxCommands,
    outboxIssues,
    syncNotice,
    projection,
    activeChild,
    nowIso,
    setCaregiverId,
    setIsOffline,
    dismissSyncNotice,
    retrySyncNow,
  } = useSiestica();
  const { user } = useSupabaseAuth();

  const [reviewOpen, setReviewOpen] = useState(false);
  const invalidCommands = outboxCommands.filter((cmd) => Boolean(outboxIssues[cmd.commandId]));

  const simHHMM = formatLocalHHMM(nowIso, activeChild.timezone);
  const otherQuery = caregiver.id === 'caregiver-a' ? 'b' : 'a';
  const otherName = caregiver.id === 'caregiver-a' ? 'Cuidador B' : 'Cuidador A';

  return (
    <div className="sync-session-wrap">
      {!user && (
      <div className="sync-session-bar">
        <div className="sync-session-left">
          <label htmlFor="selector-cuidador" className="visually-hidden">
            Cuidador en esta pestaña
          </label>
          <select
            id="selector-cuidador"
            className="caregiver-pill-select"
            value={caregiver.id}
            onChange={(e) => setCaregiverId(e.target.value as CaregiverId)}
          >
            <option value="caregiver-a">Cuidador A</option>
            <option value="caregiver-b">Cuidador B</option>
          </select>

          <button
            type="button"
            className="net-toggle-btn"
            data-offline={isOffline ? 'true' : 'false'}
            aria-pressed={isOffline}
            onClick={() => setIsOffline(!isOffline)}
          >
            <span className="net-dot" aria-hidden="true" />
            <span>
              {isOffline
                ? pendingCount > 0
                  ? `Sin red (${pendingCount})`
                  : 'Sin red'
                : 'En línea'}
            </span>
          </button>
        </div>

        <div className="sync-session-right">
          {showClock && (
            <span className="sim-clock-chip tabular">
              {state.clockMode === 'live' ? 'En vivo' : simHHMM}
            </span>
          )}
          <a
            href={`/hoy?cuidador=${otherQuery}`}
            target="_blank"
            rel="noopener noreferrer"
            className="second-tab-link"
            aria-label={`Abrir nueva pestaña como ${otherName}`}
          >
            <span>+{otherName.replace('Cuidador ', '')}</span>
            <span aria-hidden="true">↗</span>
          </a>
        </div>
      </div>
      )}

      {user && (isOffline || pendingCount > 0) && <div className="notice-card sync-notice-row" role="status"><span>{isOffline ? "Sin conexión" : "Pendiente de sincronizar"} · {pendingCount} cambios</span><button type="button" className="btn-chip" onClick={retrySyncNow} disabled={isOffline}>Reintentar</button></div>}
      {syncNotice && projection.state !== 'conflict' && invalidCommands.length === 0 && (
        <div className="notice-card sync-notice-row" role="status">
          <span>{syncNotice}</span>
          <button
            type="button"
            className="notice-dismiss-btn"
            aria-label="Cerrar aviso de sincronización"
            onClick={dismissSyncNotice}
          >
            ✕
          </button>
        </div>
      )}

      {invalidCommands.length > 0 && (
        <div className="alert-card actions-stack" role="alert">
          <div>
            <strong>
              {invalidCommands.length === 1
                ? 'Hay 1 operación pendiente que no se pudo aplicar'
                : `Hay ${invalidCommands.length} operaciones pendientes que no se pudieron aplicar`}
            </strong>
            Se conservan en la cola local y no se han descartado. Revísalas para decidir qué hacer.
          </div>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => setReviewOpen(true)}
          >
            Revisar operaciones ({invalidCommands.length})
          </button>
        </div>
      )}

      <OutboxReviewDialog open={reviewOpen} onClose={() => setReviewOpen(false)} />
    </div>
  );
}
