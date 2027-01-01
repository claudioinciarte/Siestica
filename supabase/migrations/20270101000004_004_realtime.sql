-- Siestica · Migración 004
-- Publicación Realtime limitada a lo mínimo necesario y notas de cron inicialmente deshabilitado.
-- Referencias: docs/04-datos.md, docs/05-acceso.md y docs/08-avisos.md.

-- Publicar únicamente tablas de lectura compartida entre cuidadores del mismo hogar.
-- Nunca publicar invitations, commands, private.devices ni private.deliveries.
do $$
declare
  v_table text;
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    foreach v_table in array array['children', 'events', 'pauses', 'forecasts']
    loop
      if not exists (
        select 1
        from pg_publication_tables
        where pubname = 'supabase_realtime'
          and schemaname = 'public'
          and tablename = v_table
      ) then
        execute format('alter publication supabase_realtime add table public.%I', v_table);
      end if;
    end loop;
  end if;
end;
$$;

-- Cron de entregas Web Push inicialmente DESHABILITADO (etapa F).
-- Se activará únicamente tras configurar claves VAPID, Edge Function privada
-- y verificar cuotas vigentes en el proyecto de ensayo.
