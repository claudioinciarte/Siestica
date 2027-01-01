'use client';
import { useState } from 'react';
import { useSupabaseAuth } from '@/data/SupabaseAuthContext';
import { getSupabaseClient } from '@/data/supabaseClient';
import { useSiestica } from '@/data/SiesticaContext';

export function HouseholdBackup() {
  const { activeHousehold, user, refreshHouseholdData } = useSupabaseAuth();
  const { pendingCount } = useSiestica();
  const [busy, setBusy] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [message, setMessage] = useState('');
  const [confirmation, setConfirmation] = useState('');
  if (!user) return null;
  const owner = activeHousehold?.role === 'owner';
  const execute = async (action: 'export' | 'restore' | 'delete') => {
    const client = getSupabaseClient();
    if (!client || busy || pendingCount || !navigator.onLine) { setMessage('Conecta y sincroniza los cambios pendientes primero.'); return; }
    if (action !== 'restore' && (!owner || !activeHousehold)) return;
    setBusy(true); setMessage('');
    try {
      if (action === 'export') {
        const { data, error } = await client.rpc('export_household', { p_household_id: activeHousehold!.id });
        if (error) throw error;
        const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
        const a = document.createElement('a'); a.href = url; a.download = `Siestica-backup-${new Date().toISOString().slice(0,10)}.json`; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
        setMessage('Copia exportada. Guárdala en un lugar privado.');
      } else if (action === 'restore' && file) {
        if (file.size > 10000000) throw new Error('El archivo supera el límite de 10 MB.');
        const backup = JSON.parse(await file.text());
        if (backup?.format !== 'siestica-backup-v1' || !Array.isArray(backup.children)) throw new Error('Formato de copia no válido.');
        if (!window.confirm(`Se restaurarán ${backup.children.length} perfiles en un hogar nuevo, sin invitados. ¿Continuar?`)) return;
        const { error } = await client.rpc('restore_household', { p_backup: backup });
        if (error) throw error;
        await refreshHouseholdData(); setFile(null); setMessage('Copia restaurada. Selecciona el nuevo hogar para revisar los datos.');
      } else if (action === 'delete' && confirmation === 'ELIMINAR') {
        if (!window.confirm('Eliminar permanentemente el hogar, sus perfiles y registros. Esta acción no se puede deshacer. ¿Confirmas?')) return;
        const { error } = await client.rpc('delete_household', { p_household_id: activeHousehold!.id });
        if (error) throw error;
        await refreshHouseholdData(); setConfirmation(''); setMessage('Hogar eliminado.');
      }
    } catch { setMessage('No se pudo completar la operación. Verifica los permisos, el archivo y la conexión.'); }
    finally { setBusy(false); }
  };
  return <section className="agenda-card actions-stack">
    <h2>Copia y recuperación</h2>
    <p className="field-hint">La copia contiene datos privados. No incluye cuentas, contraseñas ni invitaciones.</p>
    {owner && <button className="btn btn-secondary" disabled={busy || pendingCount>0} onClick={() => void execute('export')}>Exportar hogar</button>}
    <label className="field-label" htmlFor="backup-file">Restaurar en un hogar nuevo</label>
    <input className="field-input" id="backup-file" type="file" accept=".json,application/json" onChange={e => setFile(e.target.files?.[0] ?? null)} />
    <button className="btn btn-secondary" disabled={busy || !file || pendingCount>0} onClick={() => void execute('restore')}>Restaurar copia</button>
    {owner && <><h3>Eliminar hogar</h3><p className="field-hint">Exporta una copia antes. Escribe ELIMINAR para habilitar la acción irreversible.</p><input className="field-input" aria-label="Confirmación de eliminación" value={confirmation} onChange={e => setConfirmation(e.target.value)} /><button className="btn btn-secondary" disabled={busy || confirmation !== 'ELIMINAR' || pendingCount>0} onClick={() => void execute('delete')}>Eliminar permanentemente</button></>}
    {message && <p role="status">{message}</p>}
  </section>;
}
