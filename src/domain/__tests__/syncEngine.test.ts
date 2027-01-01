import { describe, expect, it } from 'vitest';
import {
  applyCommandToCanonical,
  buildSyncCommand,
  createInitialCanonicalState,
  describeSyncCommand,
  discardInvalidOutboxCommand,
  flushOutboxAgainstCanonical,
  outboxIssuesById,
  projectDeviceView,
  pruneOutboxIssues,
} from '../syncEngine';
import { FICTIONAL_DATE } from '../hoyState';
import { computeNapNetSeconds } from '../time';

describe('domain/syncEngine (T04–T07)', () => {
  it('T04: Cuidador A inicia siesta y Cuidador B la termina → un único evento confirmado', () => {
    let canonical = createInitialCanonicalState();

    const startCmd = buildSyncCommand({
      commandId: 'cmd-a-start',
      actorId: 'caregiver-a',
      childId: 'child-luna',
      action: 'start_nap',
      eventId: 'nap-shared-1',
      atIso: `${FICTIONAL_DATE}T10:02:00+01:00`,
    });
    const r1 = applyCommandToCanonical(canonical, startCmd);
    expect(r1.status).toBe('APPLIED');
    canonical = r1.canonical;

    const finishCmd = buildSyncCommand({
      commandId: 'cmd-b-finish',
      actorId: 'caregiver-b',
      childId: 'child-luna',
      action: 'finish_nap',
      eventId: 'nap-shared-1',
      expectedVersion: 1,
      atIso: `${FICTIONAL_DATE}T10:47:00+01:00`,
    });
    const r2 = applyCommandToCanonical(canonical, finishCmd);
    expect(r2.status).toBe('APPLIED');
    canonical = r2.canonical;

    const naps = canonical.eventsByChild['child-luna'].filter((e) => e.kind === 'NAP' && e.localDate === FICTIONAL_DATE);
    expect(naps).toHaveLength(1);
    expect(naps[0].createdBy).toBe('Cuidador A');
    expect(naps[0].updatedBy).toBe('Cuidador B');
    expect(naps[0].version).toBe(2);
    expect(computeNapNetSeconds(naps[0], Date.parse(`${FICTIONAL_DATE}T10:47:00+01:00`))).toBe(
      45 * 60
    );
    expect(canonical.forecastsByChild['child-luna']?.targetAt).toBe(
      `${FICTIONAL_DATE}T13:27:00+01:00`
    );
  });

  it('T05: Ambos cuidadores inician simultáneamente → ALREADY_ACTIVE y una sola siesta activa', () => {
    let canonical = createInitialCanonicalState();

    const startA = buildSyncCommand({
      commandId: 'cmd-a-1',
      actorId: 'caregiver-a',
      childId: 'child-luna',
      action: 'start_nap',
      eventId: 'nap-a',
      atIso: `${FICTIONAL_DATE}T10:01:00+01:00`,
    });
    canonical = applyCommandToCanonical(canonical, startA).canonical;

    const startB = buildSyncCommand({
      commandId: 'cmd-b-1',
      actorId: 'caregiver-b',
      childId: 'child-luna',
      action: 'start_nap',
      eventId: 'nap-b',
      atIso: `${FICTIONAL_DATE}T10:02:00+01:00`,
    });
    const resB = applyCommandToCanonical(canonical, startB);

    expect(resB.status).toBe('ALREADY_ACTIVE');
    expect(resB.canonicalEvent?.id).toBe('nap-a');
    const openNaps = resB.canonical.eventsByChild['child-luna'].filter(
      (e) => e.kind === 'NAP' && e.endedAt === null
    );
    expect(openNaps).toHaveLength(1);
  });

  it('T06: Cola sin red (inicio, pausa, reanudación, fin) y reconexión repetida sin duplicados', () => {
    const baseCanonical = createInitialCanonicalState();
    const outbox = [
      buildSyncCommand({
        commandId: 'offline-1',
        actorId: 'caregiver-a',
        childId: 'child-luna',
        action: 'start_nap',
        eventId: 'nap-offline-1',
        atIso: `${FICTIONAL_DATE}T10:02:00+01:00`,
      }),
      buildSyncCommand({
        commandId: 'offline-2',
        actorId: 'caregiver-a',
        childId: 'child-luna',
        action: 'pause_nap',
        eventId: 'nap-offline-1',
        atIso: `${FICTIONAL_DATE}T10:15:00+01:00`,
      }),
      buildSyncCommand({
        commandId: 'offline-3',
        actorId: 'caregiver-a',
        childId: 'child-luna',
        action: 'resume_nap',
        eventId: 'nap-offline-1',
        atIso: `${FICTIONAL_DATE}T10:20:00+01:00`,
      }),
      buildSyncCommand({
        commandId: 'offline-4',
        actorId: 'caregiver-a',
        childId: 'child-luna',
        action: 'finish_nap',
        eventId: 'nap-offline-1',
        atIso: `${FICTIONAL_DATE}T10:47:00+01:00`,
      }),
    ];

    // Vista optimista mientras sigue desconectado
    const optimistic = projectDeviceView(baseCanonical, outbox);
    const optNap = optimistic.eventsByChild['child-luna'].find((e) => e.id === 'nap-offline-1')!;
    expect(optNap.pendingSync).toBe(true);
    expect(computeNapNetSeconds(optNap, Date.parse(`${FICTIONAL_DATE}T10:47:00+01:00`))).toBe(2400);

    // Primera reconexión
    const flush1 = flushOutboxAgainstCanonical(baseCanonical, outbox);
    expect(flush1.errors).toHaveLength(0);
    const napsAfter1 = flush1.canonical.eventsByChild['child-luna'].filter((e) => e.kind === 'NAP' && e.localDate === FICTIONAL_DATE);
    expect(napsAfter1).toHaveLength(1);
    expect(
      computeNapNetSeconds(napsAfter1[0], Date.parse(`${FICTIONAL_DATE}T10:47:00+01:00`))
    ).toBe(2400);

    // Segunda reconexión con los mismos commandId (reintento de transporte)
    const flush2 = flushOutboxAgainstCanonical(flush1.canonical, outbox);
    const napsAfter2 = flush2.canonical.eventsByChild['child-luna'].filter((e) => e.kind === 'NAP' && e.localDate === FICTIONAL_DATE);
    expect(napsAfter2).toHaveLength(1);
  });

  it('T07: A y B finalizan sin red a horas distintas → VERSION_CONFLICT y resolución explícita', () => {
    let canonical = createInitialCanonicalState();

    // Siesta iniciada antes de perder red
    canonical = applyCommandToCanonical(
      canonical,
      buildSyncCommand({
        commandId: 'start-shared',
        actorId: 'caregiver-a',
        childId: 'child-luna',
        action: 'start_nap',
        eventId: 'nap-conflict-1',
        atIso: `${FICTIONAL_DATE}T10:02:00+01:00`,
      })
    ).canonical;

    // Cuidador A finaliza a las 10:42 y sincroniza primero
    canonical = applyCommandToCanonical(
      canonical,
      buildSyncCommand({
        commandId: 'finish-a-1042',
        actorId: 'caregiver-a',
        childId: 'child-luna',
        action: 'finish_nap',
        eventId: 'nap-conflict-1',
        expectedVersion: 1,
        atIso: `${FICTIONAL_DATE}T10:42:00+01:00`,
      })
    ).canonical;

    // Cuidador B había finalizado sin red a las 10:47 y reconecta después
    const flushB = flushOutboxAgainstCanonical(canonical, [
      buildSyncCommand({
        commandId: 'finish-b-1047',
        actorId: 'caregiver-b',
        childId: 'child-luna',
        action: 'finish_nap',
        eventId: 'nap-conflict-1',
        expectedVersion: 1,
        atIso: `${FICTIONAL_DATE}T10:47:00+01:00`,
      }),
    ]);

    const options = flushB.conflictsByChild['child-luna'];
    expect(options).toBeDefined();
    expect(options).toHaveLength(2);
    expect(options![0].endedAt).toBe(`${FICTIONAL_DATE}T10:42:00+01:00`);
    expect(options![1].endedAt).toBe(`${FICTIONAL_DATE}T10:47:00+01:00`);

    // Resolución explícita eligiendo 10:47
    const resolved = applyCommandToCanonical(
      flushB.canonical,
      buildSyncCommand({
        commandId: 'resolve-1047',
        actorId: 'caregiver-b',
        childId: 'child-luna',
        action: 'resolve_conflict',
        eventId: 'nap-conflict-1',
        expectedVersion: 2,
        atIso: `${FICTIONAL_DATE}T10:47:00+01:00`,
      })
    );
    expect(resolved.status).toBe('APPLIED');
    const finalNap = resolved.canonical.eventsByChild['child-luna'].find(
      (e) => e.id === 'nap-conflict-1'
    )!;
    expect(finalNap.endedAt).toBe(`${FICTIONAL_DATE}T10:47:00+01:00`);
    expect(finalNap.version).toBe(3);
  });

  it('COMMAND_MISMATCH: rechaza reutilizar el mismo commandId con otra hora', () => {
    const canonical = createInitialCanonicalState();
    const cmd1 = buildSyncCommand({
      commandId: 'same-id',
      actorId: 'caregiver-a',
      childId: 'child-luna',
      action: 'start_nap',
      eventId: 'nap-1',
      atIso: `${FICTIONAL_DATE}T10:00:00+01:00`,
    });
    const after1 = applyCommandToCanonical(canonical, cmd1).canonical;

    const cmdTampered = buildSyncCommand({
      commandId: 'same-id',
      actorId: 'caregiver-a',
      childId: 'child-luna',
      action: 'start_nap',
      eventId: 'nap-1',
      atIso: `${FICTIONAL_DATE}T10:15:00+01:00`,
    });
    const res2 = applyCommandToCanonical(after1, cmdTampered);
    expect(res2.status).toBe('COMMAND_MISMATCH');
  });

  it('revisión explícita: conserva el comando inválido con su motivo y no bloquea los válidos posteriores', () => {
    const canonical = createInitialCanonicalState();
    const staleDelete = buildSyncCommand({
      commandId: 'offline-stale-delete',
      actorId: 'caregiver-a',
      childId: 'child-luna',
      action: 'delete_event',
      eventId: 'evt-luna-wake-1',
      expectedVersion: 99,
      createdAtIso: `${FICTIONAL_DATE}T09:35:00+01:00`,
    });
    const validStart = buildSyncCommand({
      commandId: 'offline-valid-start',
      actorId: 'caregiver-a',
      childId: 'child-luna',
      action: 'start_nap',
      eventId: 'nap-after-invalid',
      atIso: `${FICTIONAL_DATE}T10:02:00+01:00`,
    });

    const flush = flushOutboxAgainstCanonical(canonical, [staleDelete, validStart]);
    expect(flush.remainingOutbox.map((c) => c.commandId)).toEqual(['offline-stale-delete']);
    expect(flush.issues).toEqual([
      {
        commandId: 'offline-stale-delete',
        status: 'INVALID_INTERVAL',
        error: 'El registro cambió. Revísalo antes de eliminarlo.',
      },
    ]);
    expect(flush.errors).toEqual(['El registro cambió. Revísalo antes de eliminarlo.']);
    const luna = flush.canonical.eventsByChild['child-luna'];
    expect(luna.some((e) => e.id === 'evt-luna-wake-1')).toBe(true);
    expect(luna.some((e) => e.id === 'nap-after-invalid')).toBe(true);

    const issues = outboxIssuesById(flush.issues);
    expect(pruneOutboxIssues(issues, [validStart])).toEqual({});
    // No se puede descartar un comando que no está marcado como no aplicable.
    expect(discardInvalidOutboxCommand(flush.remainingOutbox, issues, 'offline-valid-start')).toBeNull();
    const discarded = discardInvalidOutboxCommand(flush.remainingOutbox, issues, 'offline-stale-delete');
    expect(discarded).not.toBeNull();
    expect(discarded?.outbox).toEqual([]);
    expect(discarded?.issues).toEqual({});

    expect(describeSyncCommand(staleDelete, 'Europe/Madrid')).toBe(
      'Eliminación de registro · registrada 2027-01-15 09:35 · Cuidador A'
    );
    expect(describeSyncCommand(validStart, 'Europe/Madrid')).toBe(
      'Inicio de siesta · 2027-01-15 10:02 · Cuidador A'
    );
  });

  it('COMMAND_MISMATCH también queda en la cola con motivo para revisión explícita', () => {
    let canonical = createInitialCanonicalState();
    const cmd = buildSyncCommand({
      commandId: 'same-id',
      actorId: 'caregiver-a',
      childId: 'child-luna',
      action: 'start_nap',
      eventId: 'nap-1',
      atIso: `${FICTIONAL_DATE}T10:00:00+01:00`,
    });
    canonical = applyCommandToCanonical(canonical, cmd).canonical;
    const tampered = buildSyncCommand({
      commandId: 'same-id',
      actorId: 'caregiver-a',
      childId: 'child-luna',
      action: 'start_nap',
      eventId: 'nap-1',
      atIso: `${FICTIONAL_DATE}T10:15:00+01:00`,
    });
    const flush = flushOutboxAgainstCanonical(canonical, [tampered]);
    expect(flush.remainingOutbox.map((c) => c.commandId)).toEqual(['same-id']);
    expect(flush.issues[0]).toMatchObject({
      commandId: 'same-id',
      status: 'COMMAND_MISMATCH',
    });
  });
});
