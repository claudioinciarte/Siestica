'use client';

import { useEffect, useId, useState } from 'react';
import Link from 'next/link';
import { AppShell } from './AppShell';
import { CunaLunarMark } from './CunaLunarMark';
import { useSiestica } from '@/data/SiesticaContext';
import { useSupabaseAuth } from '@/data/SupabaseAuthContext';
import { getSupabaseClient } from '@/data/supabaseClient';
import { isUuid, registerDeviceRpc, setRemindersRpc } from '@/data/supabaseRemote';
import {
  ReminderSettingsLocal,
  getNotificationSupport,
  readLocalReminderSettings,
  saveLocalReminderSettings,
  sendLocalTestNotification,
  subscribeBrowserWebPush,
} from '@/data/webPush';
import { ChildProfile, ThemePreference } from '@/domain/types';

function ChildProfileForm({
  child,
  onSave,
}: {
  child: ChildProfile;
  onSave: (patch: { id: string; alias: string; birthDate: string | null }) => Promise<{ ok: boolean; error?: string }>;
}) {
  const { activeLocalDate } = useSiestica();
  const aliasId = useId();
  const birthId = useId();
  const errorId = useId();

  const [alias, setAlias] = useState(child.alias);
  const [birthDate, setBirthDate] = useState(child.birthDate ?? '');
  const [error, setError] = useState<string | null>(null);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await onSave({
      id: child.id,
      alias,
      birthDate: birthDate.trim() ? birthDate.trim() : null,
    });
    if (!res.ok) {
      setError(res.error ?? 'No se pudo guardar el perfil.');
      setSavedMsg(null);
      return;
    }
    setError(null);
    setSavedMsg('Cambios guardados. El historial permanece vinculado al mismo identificador.');
  };

  return (
    <form onSubmit={handleSubmit} className="actions-stack" noValidate>
      <div className="field-group">
        <label htmlFor={aliasId} className="field-label">
          Nombre o apodo
        </label>
        <input
          id={aliasId}
          type="text"
          className="field-input"
          value={alias}
          onChange={(e) => setAlias(e.target.value)}
          aria-describedby={error ? errorId : undefined}
          required
        />
      </div>

      <div className="field-group">
        <label htmlFor={birthId} className="field-label">
          Fecha de nacimiento (opcional)
        </label>
        <span className="field-hint">
          No modifica aún las predicciones.
        </span>
        <input
          id={birthId}
          type="date"
          className="field-input"
          value={birthDate}
          onChange={(e) => setBirthDate(e.target.value)}
          max={activeLocalDate}
        />
        <p className="field-hint">La fecha permite mostrar una referencia inicial por edad antes de reunir historial.</p>
      </div>

      {error && (
        <p id={errorId} className="field-error" role="alert">
          {error}
        </p>
      )}
      {savedMsg && (
        <p className="notice-card" style={{ margin: 0 }}>
          {savedMsg}
        </p>
      )}

      <button type="submit" className="btn btn-primary">
        Guardar cambios
      </button>
    </form>
  );
}

function RemindersCard({
  child,
  hasCloudSession,
  accountKey,
}: {
  child: ChildProfile;
  hasCloudSession: boolean;
  accountKey: string;
}) {
  const leadId = useId();
  const lateId = useId();
  const showNameId = useId();

  const [settings, setSettings] = useState<ReminderSettingsLocal>(() =>
    readLocalReminderSettings(`${accountKey}:${child.id}`)
  );
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const support = getNotificationSupport();

  const persist = async (next: ReminderSettingsLocal) => {
    setSettings(next);
    saveLocalReminderSettings(`${accountKey}:${child.id}`, next);
    if (hasCloudSession && isUuid(child.id) && next.deviceId) {
      const client = getSupabaseClient();
      if (client) {
        try {
          await setRemindersRpc(client, {
            deviceId: next.deviceId,
            childId: child.id,
            enabled: next.enabled,
            leadMin: next.leadMin,
            lateMin: next.lateMin,
            showName: next.showName,
          });
        } catch (err) {
          setError(err instanceof Error ? err.message : 'No se pudieron guardar los avisos en la nube.');
        }
      }
    }
  };

  const handleToggleEnabled = async () => {
    setError(null);
    setNote(null);
    if (settings.enabled) {
      await persist({ ...settings, enabled: false });
      setNote('Avisos desactivados para este niño en este dispositivo.');
      return;
    }

    setBusy(true);
    const subRes = await subscribeBrowserWebPush();
    let deviceId = settings.deviceId;
    if (subRes.ok && subRes.subscription && hasCloudSession) {
      const client = getSupabaseClient();
      if (client) {
        try {
          const reg = await registerDeviceRpc(client, {
            endpoint: subRes.subscription.endpoint,
            p256dh: subRes.subscription.p256dh,
            authSecret: subRes.subscription.auth,
          });
          deviceId = reg.deviceId;
        } catch (err) {
          setError(err instanceof Error ? err.message : 'No se pudieron activar los avisos en este dispositivo.');
        }
      }
    }
    setBusy(false);

    if (!subRes.ok) {
      setNote(subRes.note ?? 'No se pudo activar el permiso de notificaciones.');
      return;
    }

    await persist({ ...settings, enabled: true, deviceId });
    setNote(
      subRes.note ??
        'Avisos activados: preparación (−' +
          settings.leadMin +
          ' min), inicio previsto y seguimiento (+' +
          settings.lateMin +
          ' min).'
    );
  };

  const handleTest = async () => {
    setError(null);
    const res = await sendLocalTestNotification({
      showName: settings.showName,
      childAlias: child.alias,
    });
    if (!res.ok) {
      setError(res.error ?? 'No se pudo mostrar el aviso de prueba.');
    } else {
      setNote('Aviso de prueba enviado a este navegador.');
    }
  };

  return (
    <section className="agenda-card actions-stack" aria-label="Avisos de siesta">
      <h2>Avisos de siesta ({child.alias})</h2>
      <p className="field-hint">
        Tres avisos opcionales por dispositivo: preparación antes de la siesta, hora prevista y
        seguimiento si aún no empezó. El nombre permanece oculto en pantalla bloqueada por defecto.
      </p>

      <div className="chip-grid">
        <button
          type="button"
          className={settings.enabled ? 'btn btn-secondary' : 'btn btn-primary'}
          disabled={busy}
          onClick={() => void handleToggleEnabled()}
        >
          {busy
            ? 'Activando…'
            : settings.enabled
            ? 'Desactivar avisos'
            : 'Activar avisos en este dispositivo'}
        </button>
        {support.permission === 'granted' && (
          <button type="button" className="btn-chip" onClick={() => void handleTest()}>
            Probar aviso
          </button>
        )}
      </div>

      <div className="metrics-row">
        <div className="field-group">
          <label htmlFor={leadId} className="field-label">
            Preparación (min antes)
          </label>
          <input
            id={leadId}
            type="number"
            min={5}
            max={90}
            step={5}
            className="field-input"
            value={settings.leadMin}
            onChange={(e) => {
              const val = Math.max(5, Math.min(90, Number(e.target.value) || 30));
              void persist({ ...settings, leadMin: val });
            }}
          />
        </div>
        <div className="field-group">
          <label htmlFor={lateId} className="field-label">
            Seguimiento (min después)
          </label>
          <input
            id={lateId}
            type="number"
            min={5}
            max={90}
            step={5}
            className="field-input"
            value={settings.lateMin}
            onChange={(e) => {
              const val = Math.max(5, Math.min(90, Number(e.target.value) || 30));
              void persist({ ...settings, lateMin: val });
            }}
          />
        </div>
      </div>

      <label htmlFor={showNameId} style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <input
          id={showNameId}
          type="checkbox"
          checked={settings.showName}
          onChange={(e) => void persist({ ...settings, showName: e.target.checked })}
        />
        <span className="field-hint" style={{ margin: 0 }}>
          Mostrar nombre de {child.alias} en pantalla bloqueada (oculto por defecto)
        </span>
      </label>

      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
      {note && (
        <p className="notice-card" style={{ margin: 0 }} role="status">
          {note}
        </p>
      )}
    </section>
  );
}

export function PerfilScreen() {
  const {
    state,
    activeChild,
    completeDaysCount,
    setActiveChildId,
    updateChildProfile,
    setTheme,
  } = useSiestica();
  const { configured, user, activeHousehold, realtimeStatus } = useSupabaseAuth();

  const [systemScheme, setSystemScheme] = useState<'claro' | 'oscuro'>('claro');

  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const sync = () => setSystemScheme(mq.matches ? 'oscuro' : 'claro');
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);

  return (
    <AppShell>
      <header className="top-header">
        <CunaLunarMark variant="lockup" size={28} />
      </header>

      <h1 className="page-title">Perfil y tema</h1>

      <div className="local-banner">
        <span>
          {user
            ? `Sesión activa (${user.email ?? 'cuenta'})${activeHousehold ? ` · ${activeHousehold.name}` : ''} · ${realtimeStatus === 'connected' ? 'Sincronizado' : 'Conectando…'}`
            : configured
            ? 'Modo local con datos de ejemplo · Puedes iniciar sesión para sincronizar'
            : 'Modo local con datos de ejemplo'}
        </span>
      </div>

      <section className="agenda-card actions-stack" aria-label="Cuenta y hogar">
        <h2>Cuenta y hogar compartido</h2>
        <p className="field-hint">
          {user
            ? `Conectado como ${user.email ?? 'usuario'}. Gestiona tu hogar, bebés e invitaciones de cuidadores.`
            : 'Inicia sesión con tu cuenta privada para crear o unirte a un hogar compartido.'}
        </p>
        <div className="chip-grid">
          <Link href={user ? '/hogar' : '/acceso'} className="btn btn-primary">
            {user ? 'Gestionar hogar' : 'Iniciar sesión'}
          </Link>
          {user && (
            <Link href="/acceso" className="btn btn-secondary">
              Cuenta
            </Link>
          )}
        </div>
      </section>

      <section className="agenda-card" aria-label="Seleccionar perfil infantil">
        <h2>Niño activo</h2>
        <div className="chip-grid">
          {state.children.map((c) => (
            <button
              key={c.id}
              type="button"
              className="btn-chip"
              aria-pressed={c.id === activeChild.id}
              onClick={() => setActiveChildId(c.id)}
            >
              {c.alias}
              {!c.hasEnoughHistory ? ' (sin historial)' : ''}
            </button>
          ))}
        </div>
        <p className="field-hint">
          Identificador fijo: <code>{activeChild.id}</code> · Zona: {activeChild.timezone} · Jornadas completas:{' '}
          <strong>{completeDaysCount}</strong>
        </p>
        <Link href="/importar" className="btn btn-secondary" style={{ width: '100%' }}>
          Importar historial CSV
        </Link>
      </section>

      <section className="agenda-card" aria-label="Editar perfil">
        <h2>Datos de {activeChild.alias}</h2>
        <ChildProfileForm
          key={`${activeChild.id}-${activeChild.alias}-${activeChild.birthDate ?? ''}`}
          child={activeChild}
          onSave={updateChildProfile}
        />
      </section>

      <RemindersCard
        key={`rem-${user?.id ?? "demo"}-${activeChild.id}`}
        accountKey={user?.id ?? "demo"}
        child={activeChild}
        hasCloudSession={Boolean(user)}
      />

      <section className="agenda-card" aria-label="Preferencia de color">
        <h2>Tema de pantalla</h2>
        <p className="field-hint">
          Por defecto sigue el ajuste del sistema. Tu elección manual se conserva en este
          navegador.
        </p>
        <div className="actions-stack">
          {(
            [
              { value: 'system', label: `Sistema (actualmente ${systemScheme})` },
              { value: 'light', label: 'Día (marfil cálido)' },
              { value: 'dark', label: 'Noche (índigo lunar)' },
            ] as Array<{ value: ThemePreference; label: string }>
          ).map((option) => (
            <button
              key={option.value}
              type="button"
              className="btn-chip"
              aria-pressed={state.theme === option.value}
              onClick={() => setTheme(option.value)}
              style={{ justifyContent: 'flex-start', paddingInline: 16 }}
            >
              {option.label}
            </button>
          ))}
        </div>
      </section>
    </AppShell>
  );
}
