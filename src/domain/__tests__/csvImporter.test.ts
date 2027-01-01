import { describe, expect, it } from 'vitest';
import { analyzeCsvImport, buildSyntheticDemoCsv } from '../csvImporter';
import { applyCommandToCanonical, buildSyncCommand, createInitialCanonicalState, flushOutboxAgainstCanonical } from '../syncEngine';

const preview = (csvText: string, existingEvents: ReturnType<typeof analyzeCsvImport>['acceptedEvents'] = []) =>
  analyzeCsvImport({ csvText, childId: 'child-mateo', timezone: 'Europe/Madrid', existingEvents });
const csv = (...rows: string[]) => ['category,start,end,pausedMinutes', ...rows].join('\n');
const nap = (start: string, end: string) => `NAP,2027-01-02T${start}:00+01:00,2027-01-02T${end}:00+01:00,0`;

describe('T08 importación segura', () => {
  it('BOM, pausas, categorías ajenas, filas inválidas y ambiguas, y reimportación idempotente', () => {
    const result = preview(buildSyntheticDemoCsv());
    expect(result.acceptedEvents).toHaveLength(16);
    expect(result.duplicateCount).toBe(1);
    expect(result.otherCategoryCount).toBe(1);
    expect(result.rejectedCount).toBe(1);
    expect(result.ambiguousCount).toBe(1);
    expect(result.completeDaysAfterImport).toBe(3);
    expect(result.acceptedEvents.some((e) => e.importedPauseSec === 300)).toBe(true);
    expect(preview(buildSyntheticDemoCsv(), result.acceptedEvents).acceptedEvents).toHaveLength(0);
  });
  it('rechaza solapamientos en el lote y contra el historial; permite intervalos adyacentes', () => {
    const first = preview(csv(nap('09:00','10:00'),nap('09:30','10:30'),nap('10:00','11:00')));
    expect(first.acceptedEvents).toHaveLength(2);
    expect(first.rejectedCount).toBe(1);
    const second = preview(csv(nap('09:45','10:15')), first.acceptedEvents);
    expect(second.rejectedCount).toBe(1);
    expect(second.acceptedEvents).toHaveLength(0);
  });
  it('preserva duración de despertar nocturno que cruza medianoche y no sobrescribe diferencias', () => {
    const raw = csv('NIGHT_WAKING,2027-01-02T23:50:00+01:00,2027-01-03T00:15:00+01:00,0');
    const event = preview(raw).acceptedEvents[0];
    expect(Date.parse(event.endedAt!) - Date.parse(event.startedAt)).toBe(25 * 60000);
    expect(preview(raw, [event]).duplicateCount).toBe(1);
    expect(preview(raw.replace('00:15:00','00:20:00'), [event]).updatedCandidateCount).toBe(1);
  });
  it('revalida el lote al confirmar: una escritura nueva no puede quedar solapada', () => {
    const base = createInitialCanonicalState();
    const first = preview(csv(nap('09:00','10:00')));
    const stale = preview(csv(nap('09:45','10:15')));
    const command = (events: typeof first.acceptedEvents, id: string) => buildSyncCommand({
      action: 'commit_import', actorId: 'caregiver-a', childId: 'child-mateo', importedEvents: events, commandId: id
    });
    const applied = applyCommandToCanonical(base, command(first.acceptedEvents, 'first'));
    expect(applied.importedCount).toBe(1);
    const duplicate = applyCommandToCanonical(applied.canonical, command(first.acceptedEvents, 'second'));
    expect(duplicate.importedCount).toBe(0);
    const conflict = applyCommandToCanonical(applied.canonical, command(stale.acceptedEvents, 'stale'));
    expect(conflict.status).toBe('INVALID_INTERVAL');
    expect(conflict.canonical).toBe(applied.canonical);
    const flush = flushOutboxAgainstCanonical(applied.canonical, [command(stale.acceptedEvents, 'stale')]);
    expect(flush.remainingOutbox).toHaveLength(1);
    expect(flush.errors).toHaveLength(1);
    expect(flush.canonical).toBe(applied.canonical);
  });
  it('no importa eventos de otro perfil o intervalos nulos', () => {
    const base = createInitialCanonicalState();
    const event = preview(csv(nap('09:00','10:00'))).acceptedEvents[0];
    const command = buildSyncCommand({ action: 'commit_import', actorId: 'caregiver-a',
      childId: 'child-luna', importedEvents: [event] });
    expect(applyCommandToCanonical(base, command).status).toBe('INVALID_INTERVAL');
    expect(preview(csv(nap('09:00','09:00'))).rejectedCount).toBe(1);
  });
  it('conserva procedencia de CSV y protege correcciones contra versiones antiguas', () => {
    const first = preview(csv(nap('09:00','10:00')));
    const original = first.acceptedEvents[0];
    const base = applyCommandToCanonical(createInitialCanonicalState(), buildSyncCommand({
      action:'commit_import', actorId:'caregiver-a', childId:original.childId, importedEvents:[original],
    })).canonical;
    const draft = {...original, startedAt:'2027-01-02T09:05:00+01:00'};
    const command = buildSyncCommand({action:'upsert_event',actorId:'caregiver-a',childId:original.childId,
      eventDraft:draft, expectedVersion:1, eventId:original.id});
    const updated = applyCommandToCanonical(base,command);
    expect(updated.status).toBe('APPLIED');
    expect(updated.canonicalEvent?.sourceKey).toBe(original.sourceKey);
    const stale = buildSyncCommand({action:'upsert_event',actorId:'caregiver-b',childId:original.childId,
      eventDraft:{...original,startedAt:'2027-01-02T09:10:00+01:00'}, expectedVersion:1, eventId:original.id});
    expect(applyCommandToCanonical(updated.canonical,stale).status).toBe('INVALID_INTERVAL');
    const deletion = buildSyncCommand({action:'delete_event', actorId:'caregiver-b', childId:original.childId,
      eventId:original.id,expectedVersion:1});
    expect(applyCommandToCanonical(updated.canonical,deletion).status).toBe('INVALID_INTERVAL');
  });

});
