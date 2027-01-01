'use client';

import { useId, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { AppShell } from './AppShell';
import { CunaLunarMark } from './CunaLunarMark';
import { useSupabaseAuth } from '@/data/SupabaseAuthContext';

export function AccesoScreen() {
  const router = useRouter();
  const { configured, loading, user, activeHousehold, signIn, signOut } = useSupabaseAuth();
  const emailId = useId();
  const passId = useId();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!email.trim() || !password) {
      setError('Introduce tu correo y tu contraseña.');
      return;
    }
    setSubmitting(true);
    const res = await signIn(email, password);
    setSubmitting(false);
    if (!res.ok) {
      setError(res.error ?? 'No se pudo iniciar sesión.');
      return;
    }
    router.push('/hogar');
  };

  return (
    <AppShell>
      <header className="top-header">
        <CunaLunarMark variant="lockup" size={28} />
        <Link href="/hoy" className="btn-chip">
          Volver a Hoy
        </Link>
      </header>

      <h1 className="page-title">Acceso privado</h1>

      {!configured && (
        <div className="alert-card" role="alert">
          <strong>Supabase no configurado en este entorno.</strong> Configura{' '}
          <code>NEXT_PUBLIC_SUPABASE_URL</code> y{' '}
          <code>NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY</code> en <code>web/.env.local</code>.
        </div>
      )}

      {loading ? (
        <section className="agenda-card">
          <p className="field-hint">Comprobando sesión…</p>
        </section>
      ) : user ? (
        <section className="agenda-card actions-stack">
          <h2>Sesión iniciada</h2>
          <p className="field-hint">
            Cuenta activa: <strong>{user.email ?? 'Usuario autenticado'}</strong>
            {activeHousehold ? ` · Hogar: ${activeHousehold.name}` : ' · Sin hogar todavía'}
          </p>
          <Link href="/hogar" className="btn btn-primary" style={{ width: '100%' }}>
            Ir a mi hogar
          </Link>
          <button
            type="button"
            className="btn btn-secondary"
            style={{ width: '100%' }}
            onClick={() => void signOut()}
          >
            Cerrar sesión
          </button>
        </section>
      ) : (
        <section className="agenda-card">
          <h2>Iniciar sesión</h2>
          <p className="field-hint">
            El acceso al piloto es privado por invitación. Usa el correo y la contraseña de tu
            cuenta.
          </p>

          <form onSubmit={handleSubmit} className="actions-stack" noValidate>
            <div className="field-group">
              <label htmlFor={emailId} className="field-label">
                Correo electrónico
              </label>
              <input
                id={emailId}
                type="email"
                className="field-input"
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
              />
            </div>

            <div className="field-group">
              <label htmlFor={passId} className="field-label">
                Contraseña
              </label>
              <input
                id={passId}
                type="password"
                className="field-input"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
              />
            </div>

            {error && (
              <p className="field-error" role="alert">
                {error}
              </p>
            )}

            <button
              type="submit"
              className="btn btn-primary"
              disabled={submitting || !configured}
            >
              {submitting ? 'Entrando…' : 'Entrar'}
            </button>
          </form>

          <div style={{ marginTop: 14 }}>
            <Link href="/recuperar" className="btn-chip">
              ¿Olvidaste tu contraseña?
            </Link>
          </div>
        </section>
      )}
    </AppShell>
  );
}
