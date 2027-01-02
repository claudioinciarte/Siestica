'use client';

import { useId, useState } from 'react';
import Link from 'next/link';
import { HouseholdBackup } from './HouseholdBackup';
import { AppShell } from './AppShell';
import { CunaLunarMark } from './CunaLunarMark';
import { useSupabaseAuth } from '@/data/SupabaseAuthContext';
import { useSiestica } from '@/data/SiesticaContext';
import type { RemoteInviteResult } from '@/data/supabaseRemote';

export function HogarScreen() {
  const {
    configured,
    loading,
    user,
    households,
    activeHousehold,
    remoteChildren,
    members,
    realtimeStatus,
    setActiveHouseholdId,
    createHousehold,
    issueInvite,
    redeemInvite,
    revokeMember,
    saveRemoteChild,
    signOut,
  } = useSupabaseAuth();
  const { pendingCount } = useSiestica();

  const householdNameId = useId();
  const inviteInputId = useId();
  const childAliasId = useId();
  const childBirthId = useId();

  const [householdName, setHouseholdName] = useState('');
  const [inviteCodeInput, setInviteCodeInput] = useState('');
  const [childAlias, setChildAlias] = useState('');
  const [childBirth, setChildBirth] = useState('');
  const [issuedInvite, setIssuedInvite] = useState<RemoteInviteResult | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const handleCreateHousehold = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setFeedback(null);
    if (!householdName.trim()) {
      setError('Escribe un nombre para el hogar.');
      return;
    }
    setBusy(true);
    const res = await createHousehold(householdName.trim());
    setBusy(false);
    if (!res.ok) {
      setError(res.error ?? 'No se pudo crear el hogar.');
      return;
    }
    setHouseholdName('');
    setFeedback('Hogar creado.');
  };

  const handleRedeemInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setFeedback(null);
    if (!inviteCodeInput.trim()) {
      setError('Introduce el código de invitación.');
      return;
    }
    setBusy(true);
    const res = await redeemInvite(inviteCodeInput.trim());
    setBusy(false);
    if (!res.ok) {
      setError(res.error ?? 'No se pudo canjear la invitación.');
      return;
    }
    setInviteCodeInput('');
    setFeedback(`Te has unido al hogar «${res.householdName ?? ''}».`);
  };

  const handleIssueInvite = async () => {
    setError(null);
    setFeedback(null);
    setBusy(true);
    const res = await issueInvite(24);
    setBusy(false);
    if (!res.ok || !res.invite) {
      setError(res.error ?? 'No se pudo generar la invitación.');
      return;
    }
    setIssuedInvite(res.invite);
  };

  const handleAddChild = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setFeedback(null);
    if (!childAlias.trim()) {
      setError('Escribe un nombre o apodo para el niño.');
      return;
    }
    setBusy(true);
    const res = await saveRemoteChild({
      alias: childAlias.trim(),
      birthDate: childBirth.trim() ? childBirth.trim() : null,
    });
    setBusy(false);
    if (!res.ok) {
      setError(res.error ?? 'No se pudo guardar el perfil infantil.');
      return;
    }
    setChildAlias('');
    setChildBirth('');
    setFeedback('Bebé agregado.');
  };

  const handleRevoke = async (targetUserId: string) => {
    setError(null);
    setFeedback(null);
    setBusy(true);
    const res = await revokeMember(targetUserId);
    setBusy(false);
    if (!res.ok) {
      setError(res.error ?? 'No se pudo revocar al cuidador.');
      return;
    }
    setFeedback('Acceso revocado.');
  };

  const handleSignOut = async () => {
    if (
      pendingCount > 0 &&
      !window.confirm(
        `Hay ${pendingCount} operaciones locales pendientes que se eliminarán de este dispositivo al cerrar sesión. ¿Seguro que quieres hacerlo?`
      )
    ) {
      return;
    }
    await signOut();
  };

  return (
    <AppShell>
      <header className="top-header">
        <CunaLunarMark variant="lockup" size={28} />
        <Link href="/hoy" className="btn-chip">
          Volver a Hoy
        </Link>
      </header>

      <h1 className="page-title">Hogar y cuidadores</h1>

      {!configured ? (
        <div className="alert-card" role="alert">
          <strong>Sincronización no disponible.</strong> El servicio de cuentas no está activo en
          este entorno.
        </div>
      ) : loading ? (
        <section className="agenda-card">
          <p className="field-hint">Cargando sesión y hogar…</p>
        </section>
      ) : !user ? (
        <section className="agenda-card actions-stack">
          <h2>Inicia sesión para gestionar tu hogar</h2>
          <p className="field-hint">
            Sin sesión activa, Siestica funciona en modo prototipo local con datos ficticios.
          </p>
          <Link href="/acceso" className="btn btn-primary" style={{ width: '100%' }}>
            Ir a Acceso
          </Link>
        </section>
      ) : (
        <>
          <div className="local-banner">
            <span>
              Sesión activa ({user.email ?? 'usuario'}) ·{' '}
              {realtimeStatus === 'connected' ? 'Sincronización en vivo' : 'Conectando…'}
            </span>
          </div>

          {error && (
            <div className="alert-card" role="alert">
              {error}
            </div>
          )}
          {feedback && (
            <div className="notice-card" role="status">
              {feedback}
            </div>
          )}

          {households.length > 0 && activeHousehold && (
            <section className="agenda-card actions-stack">
              <h2>Hogar activo: {activeHousehold.name}</h2>
              {households.length > 1 && (
                <div className="chip-grid">
                  {households.map((h) => (
                    <button
                      key={h.id}
                      type="button"
                      className="btn-chip"
                      aria-pressed={h.id === activeHousehold.id}
                      onClick={() => setActiveHouseholdId(h.id)}
                    >
                      {h.name} ({h.role === 'owner' ? 'Responsable' : 'Cuidador'})
                    </button>
                  ))}
                </div>
              )}

              <p className="field-hint">
                Rol: <strong>{activeHousehold.role === 'owner' ? 'Responsable' : 'Cuidador'}</strong>{' '}
                · Zona horaria: {activeHousehold.timezone}
              </p>

              <h3>Bebés en el hogar ({remoteChildren.length})</h3>
              {remoteChildren.length === 0 ? (
                <p className="field-hint">Aún no hay bebés registrados en este hogar.</p>
              ) : (
                <ul className="event-list">
                  {remoteChildren.map((c) => (
                    <li key={c.id} className="event-item">
                      <div className="event-meta">
                        <span className="event-title-row">{c.alias}</span>
                        <span className="event-time">
                          Revisión {c.revision} · {c.timezone}
                          {c.birthDate ? ` · Nac. ${c.birthDate}` : ''}
                        </span>
                      </div>
                    </li>
                  ))}
                </ul>
              )}

              {activeHousehold.role === 'owner' && (
                <form onSubmit={handleAddChild} className="actions-stack" noValidate>
                  <h3>Agregar bebé</h3>
                  <div className="field-group">
                    <label htmlFor={childAliasId} className="field-label">
                      Nombre o apodo
                    </label>
                    <input
                      id={childAliasId}
                      type="text"
                      className="field-input"
                      value={childAlias}
                      onChange={(e) => setChildAlias(e.target.value)}
                      required
                    />
                  </div>
                  <div className="field-group">
                    <label htmlFor={childBirthId} className="field-label">
                      Fecha de nacimiento (opcional)
                    </label>
                    <input
                      id={childBirthId}
                      type="date"
                      className="field-input"
                      value={childBirth}
                      onChange={(e) => setChildBirth(e.target.value)}
                    />
        <p className="field-hint">La fecha permite mostrar una referencia inicial por edad antes de reunir historial.</p>
                  </div>
                  <button type="submit" className="btn btn-primary" disabled={busy}>
                    Agregar bebé
                  </button>
                </form>
              )}

              <h3>Miembros ({members.filter((m) => !m.revokedAt).length} activos)</h3>
              <ul className="event-list">
                {members.map((m) => (
                  <li key={m.userId} className="event-item">
                    <div className="event-meta">
                      <span className="event-title-row">
                        {m.userId === user.id ? 'Tú' : `Cuidador ${m.userId.slice(0, 8)}`} ·{' '}
                        {m.role === 'owner' ? 'Responsable' : 'Cuidador'}
                      </span>
                      <span className="event-time">
                        {m.revokedAt ? 'Revocado' : 'Activo'}
                      </span>
                    </div>
                    {activeHousehold.role === 'owner' &&
                      !m.revokedAt &&
                      m.userId !== user.id && (
                        <button
                          type="button"
                          className="btn-chip"
                          disabled={busy}
                          onClick={() => void handleRevoke(m.userId)}
                        >
                          Revocar
                        </button>
                      )}
                  </li>
                ))}
              </ul>

              {activeHousehold.role === 'owner' && (
                <div className="actions-stack">
                  <button
                    type="button"
                    className="btn btn-secondary"
                    disabled={busy}
                    onClick={() => void handleIssueInvite()}
                  >
                    Generar código de invitación (24 h)
                  </button>
                  {issuedInvite && (
                    <div className="notice-card" role="status">
                      <strong>Código de un solo uso (se muestra una sola vez):</strong>{' '}
                      <code>{issuedInvite.code}</code>
                      <div className="field-hint">
                        Caduca: {new Date(issuedInvite.expiresAt).toLocaleString('es-ES')}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </section>
          )}

          <section className="agenda-card actions-stack">
            <h2>Crear un hogar nuevo</h2>
            <form onSubmit={handleCreateHousehold} className="actions-stack" noValidate>
              <div className="field-group">
                <label htmlFor={householdNameId} className="field-label">
                  Nombre del hogar
                </label>
                <input
                  id={householdNameId}
                  type="text"
                  className="field-input"
                  placeholder="Ej. Casa familiar"
                  value={householdName}
                  onChange={(e) => setHouseholdName(e.target.value)}
                  required
                />
              </div>
              <button type="submit" className="btn btn-primary" disabled={busy}>
                Crear hogar
              </button>
            </form>
          </section>

          <section className="agenda-card actions-stack">
            <h2>Unirme con código de invitación</h2>
            <form onSubmit={handleRedeemInvite} className="actions-stack" noValidate>
              <div className="field-group">
                <label htmlFor={inviteInputId} className="field-label">
                  Código de invitación
                </label>
                <input
                  id={inviteInputId}
                  type="text"
                  className="field-input"
                  placeholder="12 caracteres"
                  value={inviteCodeInput}
                  onChange={(e) => setInviteCodeInput(e.target.value)}
                  required
                />
              </div>
              <button type="submit" className="btn btn-secondary" disabled={busy}>
                Canjear código
              </button>
            </form>
          </section>

          <section className="agenda-card">
            <button
              type="button"
              className="btn btn-secondary"
              style={{ width: '100%' }}
              onClick={() => void handleSignOut()}
            >
              Cerrar sesión
            </button>
          </section>
        </>
      )}
      <HouseholdBackup key={activeHousehold?.id ?? user?.id ?? "none"} />
    </AppShell>
  );
}
