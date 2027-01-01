'use client';

import { useId, useState } from 'react';
import Link from 'next/link';
import { AppShell } from './AppShell';
import { CunaLunarMark } from './CunaLunarMark';
import { useSupabaseAuth } from '@/data/SupabaseAuthContext';

export function RecuperarScreen() {
  const { configured, user, requestPasswordReset, updatePassword } = useSupabaseAuth();
  const emailId = useId();
  const passId = useId();
  const confirmId = useId();

  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!email.trim()) {
      setError('Escribe tu correo electrónico.');
      return;
    }
    setSubmitting(true);
    await requestPasswordReset(email);
    setSubmitting(false);
    setSent(true);
  };

  const handleUpdate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setStatusMsg(null);
    if (newPassword.length < 8) {
      setError('La nueva contraseña debe tener al menos 8 caracteres.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('Las contraseñas no coinciden.');
      return;
    }
    setSubmitting(true);
    const res = await updatePassword(newPassword);
    setSubmitting(false);
    if (!res.ok) {
      setError(res.error ?? 'No se pudo actualizar la contraseña.');
      return;
    }
    setNewPassword('');
    setConfirmPassword('');
    setStatusMsg('Contraseña actualizada correctamente.');
  };

  return (
    <AppShell>
      <header className="top-header">
        <CunaLunarMark variant="lockup" size={28} />
        <Link href="/acceso" className="btn-chip">
          Volver a Acceso
        </Link>
      </header>

      <h1 className="page-title">Recuperar contraseña</h1>

      {user ? (
        <section className="agenda-card">
          <h2>Definir nueva contraseña</h2>
          <p className="field-hint">
            Introduce una contraseña nueva de al menos 8 caracteres para tu cuenta.
          </p>
          <form onSubmit={handleUpdate} className="actions-stack" noValidate>
            <div className="field-group">
              <label htmlFor={passId} className="field-label">
                Nueva contraseña
              </label>
              <input
                id={passId}
                type="password"
                className="field-input"
                autoComplete="new-password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                required
              />
            </div>

            <div className="field-group">
              <label htmlFor={confirmId} className="field-label">
                Confirmar contraseña
              </label>
              <input
                id={confirmId}
                type="password"
                className="field-input"
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                required
              />
            </div>

            {error && (
              <p className="field-error" role="alert">
                {error}
              </p>
            )}
            {statusMsg && (
              <p className="notice-card" style={{ margin: 0 }}>
                {statusMsg}
              </p>
            )}

            <button type="submit" className="btn btn-primary" disabled={submitting}>
              {submitting ? 'Guardando…' : 'Guardar contraseña'}
            </button>
          </form>
        </section>
      ) : (
        <section className="agenda-card">
          <h2>Solicitar enlace de recuperación</h2>
          <p className="field-hint">
            Si el correo tiene una cuenta activa en Siestica, enviaremos un enlace de un solo uso
            para crear una nueva contraseña.
          </p>

          {sent ? (
            <div className="notice-card" role="status">
              Si existe una cuenta asociada a ese correo, recibirás el enlace en unos minutos.
              Revisa también tu carpeta de correo no deseado.
            </div>
          ) : (
            <form onSubmit={handleRequest} className="actions-stack" noValidate>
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
                {submitting ? 'Enviando…' : 'Enviar enlace'}
              </button>
            </form>
          )}
        </section>
      )}
    </AppShell>
  );
}
