'use client';

import { useId, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { AppShell } from './AppShell';
import { CunaLunarMark } from './CunaLunarMark';
import { SyncSessionBar } from './SyncSessionBar';
import { useSiestica } from '@/data/SiesticaContext';
import {
  CsvImportPreview,
  analyzeCsvImport,
  buildSyntheticDemoCsv,
} from '@/domain/csvImporter';

export function ImportarScreen() {
  const router = useRouter();
  const {
    state,
    caregiver,
    isOffline,
    activeChild,
    handleCommitImport,
  } = useSiestica();

  const childSelectId = useId();
  const tzInputId = useId();
  const fileInputId = useId();

  const [selectedChildId, setSelectedChildId] = useState(activeChild.id);
  const [timezone, setTimezone] = useState(activeChild.timezone || 'Europe/Madrid');
  const [rawCsvText, setRawCsvText] = useState<string | null>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const [importedBanner, setImportedBanner] = useState<string | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [isImporting, setIsImporting] = useState(false);

  const targetChild =
    state.children.find((c) => c.id === selectedChildId) ?? activeChild;
  const targetEvents = useMemo(
    () => state.eventsByChild[targetChild.id] ?? [],
    [state.eventsByChild, targetChild.id]
  );

  const preview: CsvImportPreview | null = useMemo(() => {
    if (rawCsvText === null) return null;
    return analyzeCsvImport({
      csvText: rawCsvText,
      childId: targetChild.id,
      timezone,
      existingEvents: targetEvents,
      actorName: `${caregiver.name} (CSV)`,
    });
  }, [rawCsvText, targetChild.id, timezone, targetEvents, caregiver.name]);

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setImportedBanner(null);
    setImportError(null);
    setFileName(file.name);
    const text = await file.text();
    setRawCsvText(text);
  };

  const handleLoadDemoCsv = () => {
    setImportedBanner(null);
    setImportError(null);
    setFileName('ejemplo-ficticio-3dias.csv');
    setRawCsvText(buildSyntheticDemoCsv());
  };

  const handleCancel = () => {
    setRawCsvText(null);
    setFileName(null);
    setImportedBanner(null);
    setImportError(null);
  };

  const handleConfirm = async () => {
    if (isImporting || isOffline || !preview || !preview.valid || preview.acceptedEvents.length === 0) return;
    setIsImporting(true);
    setImportError(null);
    setImportedBanner(null);
    try {
      const result = await handleCommitImport({
        childId: targetChild.id,
        events: preview.acceptedEvents,
        fingerprint: preview.fingerprint,
        jumpToDate: preview.maxDate,
      });
      if (result.status === 'saved') {
        setImportedBanner(`Se guardaron ${result.addedCount} registros nuevos para ${targetChild.alias}.`);
      } else {
        setImportError(result.status === 'error' ? result.error : 'El lote sigue pendiente; no se ha confirmado.');
      }
    } catch {
      setImportError('No se pudo confirmar la importación. Conserva el CSV e inténtalo de nuevo.');
    } finally {
      setIsImporting(false);
    }
  };

  return (
    <AppShell>
      <header className="top-header">
        <CunaLunarMark variant="lockup" size={28} />
        <Link href="/historial" className="btn-chip" style={{ display: 'inline-flex', alignItems: 'center' }}>
          ← Historial
        </Link>
      </header>

      <SyncSessionBar showClock={false} />

      <h1 className="page-title">Importar CSV</h1>
      <p className="status-subtitle" style={{ textAlign: 'left' }}>
        El archivo se analiza localmente en este dispositivo. Confirma el niño y el período antes de guardar.
      </p>

      {importError && (
        <div className="alert-card" role="alert">
          <strong>La importación no se ha confirmado</strong>
          <span>{importError}</span>
          <p className="field-hint" style={{ margin: '4px 0 0' }}>
            No se ha añadido ningún registro. La vista previa sigue disponible para reintentar.
          </p>
        </div>
      )}
      {isOffline && <div className="notice-card">Conecta el cuidador antes de confirmar el lote.</div>}
      {importedBanner && (
        <div className="notice-card actions-stack" role="status">
          <div>
            <strong>Importación confirmada</strong>
            <p style={{ margin: '4px 0 0' }}>{importedBanner}</p>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn btn-primary"
              style={{ minBlockSize: 48 }}
              onClick={() => router.push('/hoy')}
            >
              Ver en Hoy
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => router.push('/historial')}
            >
              Ver en Historial
            </button>
          </div>
        </div>
      )}

      <section className="agenda-card" aria-label="Configuración del lote">
        <div className="field-group">
          <label htmlFor={childSelectId} className="field-label">
            1. Niño de destino
          </label>
          <select
            id={childSelectId}
            className="field-select"
            value={targetChild.id}
            onChange={(e) => {
              setSelectedChildId(e.target.value);
              setImportedBanner(null);
              setImportError(null);
            }}
          >
            {state.children.map((c) => (
              <option key={c.id} value={c.id}>
                {c.alias} ({(state.eventsByChild[c.id] ?? []).length} registros actuales)
              </option>
            ))}
          </select>
        </div>

        <div className="field-group">
          <label htmlFor={tzInputId} className="field-label">
            2. Zona horaria del perfil
          </label>
          <select
            id={tzInputId}
            className="field-select"
            value={timezone}
            onChange={(e) => setTimezone(e.target.value)}
          >
            <option value="Europe/Madrid">Europe/Madrid</option>
            <option value="Atlantic/Canary">Atlantic/Canary</option>
            <option value="UTC">UTC</option>
          </select>
        </div>

        <div className="field-group">
          <label htmlFor={fileInputId} className="field-label">
            3. Archivo CSV de eventos (logs)
          </label>
          <input
            id={fileInputId}
            type="file"
            accept=".csv,text/csv"
            className="field-input"
            style={{ paddingTop: 10 }}
            onChange={handleFileChange}
          />
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', paddingTop: 4 }}>
            <button
              type="button"
              className="btn-chip"
              onClick={handleLoadDemoCsv}
            >
              Cargar CSV ficticio de prueba
            </button>
          </div>
        </div>
      </section>

      {preview && (
        <section className="agenda-card" aria-label="Vista previa de importación">
          <h2 style={{ margin: 0 }}>
            Vista previa {fileName ? `· ${fileName}` : ''}
          </h2>

          {!preview.valid ? (
            <div className="alert-card" role="alert">
              <strong>No se puede importar este archivo</strong>
              {preview.fatalError}
            </div>
          ) : (
            <>
              <p className="field-hint">
                Niño: <strong>{targetChild.alias}</strong> · Filas leídas:{' '}
                <strong>{preview.totalRows}</strong>
                {preview.minDate && preview.maxDate
                  ? ` · Período nuevo: ${preview.minDate} a ${preview.maxDate}`
                  : ''}
                {' · '}Jornadas completas tras importar:{' '}
                <strong>{preview.completeDaysAfterImport}</strong>
              </p>

              <div className="metrics-row">
                <div className="metric-card">
                  <span className="metric-label">Válidas nuevas</span>
                  <span className="metric-value">{preview.acceptedEvents.length}</span>
                </div>
                <div className="metric-card">
                  <span className="metric-label">Duplicadas omitidas</span>
                  <span className="metric-value">{preview.duplicateCount}</span>
                </div>
                <div className="metric-card">
                  <span className="metric-label">Otras categorías</span>
                  <span className="metric-value">{preview.otherCategoryCount}</span>
                </div>
                <div className="metric-card">
                  <span className="metric-label">Ambiguas o descartadas</span>
                  <span className="metric-value">
                    {preview.ambiguousCount + preview.rejectedCount}
                  </span>
                </div>
              </div>

              {preview.issues.length > 0 && (
                <details className="workbench">
                  <summary>
                    <span>Detalle de filas omitidas o con diferencias ({preview.issues.length})</span>
                    <span aria-hidden="true">▾</span>
                  </summary>
                  <div className="workbench-body" style={{ paddingTop: 12 }}>
                    <ul className="event-list">
                      {preview.issues.slice(0, 25).map((iss, idx) => (
                        <li key={`${iss.rowNumber}-${idx}`} className="event-item">
                          <span className="event-time">
                            <strong>Fila {iss.rowNumber}:</strong> {iss.reason}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                </details>
              )}

              {preview.acceptedEvents.length === 0 ? (
                <div className="notice-card">
                  No hay registros nuevos para añadir (todos figuran ya importados o fueron descartados).
                </div>
              ) : null}

              <div className="actions-pair">
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={isImporting || isOffline || preview.acceptedEvents.length === 0}
                  style={
                    preview.acceptedEvents.length === 0
                      ? { opacity: 0.55, cursor: 'not-allowed' }
                      : undefined
                  }
                  onClick={handleConfirm}
                >
                  {isImporting ? 'Guardando…' : `Confirmar lote (${preview.acceptedEvents.length})`}
                </button>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={handleCancel}
                >
                  Cancelar
                </button>
              </div>
            </>
          )}
        </section>
      )}
    </AppShell>
  );
}
