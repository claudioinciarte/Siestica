-- H039: portabilidad transaccional. No exportar miembros, claves, invitaciones ni UUID originales.
create table private.restored_backups (
  owner_id uuid not null references auth.users(id) on delete cascade,
  backup_id uuid not null,
  household_id uuid references public.households(id) on delete set null,
  primary key (owner_id, backup_id)
);
alter table private.restored_backups enable row level security;
revoke all on private.restored_backups from public, anon, authenticated;

create or replace function public.export_household(p_household_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_result jsonb;
begin
  if not exists (select 1 from public.memberships where household_id=p_household_id and user_id=auth.uid() and role='owner' and revoked_at is null) then raise exception 'ACCESS_DENIED'; end if;
  select jsonb_build_object('format','siestica-backup-v1','backup_id',gen_random_uuid(),'name',h.name,'timezone',h.timezone,
    'children',coalesce((select jsonb_agg(jsonb_build_object('alias',c.alias,'birth_date',c.birth_date,'timezone',c.timezone,
      'events',coalesce((select jsonb_agg(jsonb_build_object('kind',e.kind,'started_at',e.started_at,'ended_at',e.ended_at,'local_date',e.local_date,'timezone',e.timezone,'offset_minutes',e.offset_minutes,'source',e.source,'source_key',e.source_key,'imported_pause_sec',e.imported_pause_sec,'note',e.note,
        'pauses',coalesce((select jsonb_agg(jsonb_build_object('started_at',p.started_at,'ended_at',p.ended_at) order by p.started_at) from public.pauses p where p.event_id=e.id),'[]'::jsonb)) order by e.started_at,e.id) from public.events e where e.child_id=c.id and e.deleted_at is null),'[]'::jsonb)) order by c.created_at,c.id) from public.children c where c.household_id=h.id),'[]'::jsonb))
  into v_result from public.households h where h.id=p_household_id;
  return v_result;
end $$;

-- Restaurar siempre a un hogar nuevo y privado. Repetir el mismo backup no duplica.
create or replace function public.restore_household(p_backup jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := auth.uid(); v_backup uuid; v_home uuid; v_child uuid; v_event uuid;
  c jsonb; e jsonb; p jsonb; v_start timestamptz; v_end timestamptz; v_ps timestamptz; v_pe timestamptz;
  v_last timestamptz; v_open boolean; v_pause_sec numeric; v_count integer := 0;
begin
  if v_actor is null then raise exception 'AUTH_REQUIRED'; end if;
  if p_backup->>'format' is distinct from 'siestica-backup-v1' or jsonb_typeof(p_backup->'children') is distinct from 'array' or octet_length(p_backup::text)>10000000 then raise exception 'INVALID_BACKUP'; end if;
  v_backup := (p_backup->>'backup_id')::uuid;
  if v_backup is null then raise exception 'INVALID_BACKUP'; end if;
  perform pg_advisory_xact_lock(hashtextextended(v_actor::text || '/' || v_backup::text,0));
  select household_id into v_home from private.restored_backups where owner_id=v_actor and backup_id=v_backup;
  if found then
    if v_home is null or not exists(select 1 from public.memberships where household_id=v_home and user_id=v_actor and role='owner' and revoked_at is null) then raise exception 'BACKUP_ALREADY_USED'; end if;
    return jsonb_build_object('status','ALREADY_RESTORED','household_id',v_home);
  end if;
  insert into public.households(name,timezone) values (left(p_backup->>'name',65)||' (restaurado)',p_backup->>'timezone') returning id into v_home;
  insert into public.memberships(household_id,user_id,role) values(v_home,v_actor,'owner');
  for c in select value from jsonb_array_elements(p_backup->'children') loop
    if jsonb_typeof(c->'events') is distinct from 'array' then raise exception 'INVALID_BACKUP'; end if;
    insert into public.children(household_id,alias,birth_date,timezone) values(v_home,c->>'alias',(c->>'birth_date')::date,c->>'timezone') returning id into v_child;
    for e in select value from jsonb_array_elements(c->'events') loop
      if jsonb_typeof(e->'pauses') is distinct from 'array' then raise exception 'INVALID_BACKUP'; end if;
      v_start := (e->>'started_at')::timestamptz; v_end := (e->>'ended_at')::timestamptz;
      if e->>'kind' <> 'NAP' and jsonb_array_length(e->'pauses')>0 then raise exception 'INVALID_BACKUP_PAUSES'; end if;
      insert into public.events(child_id,kind,started_at,ended_at,local_date,timezone,offset_minutes,source,source_key,imported_pause_sec,note,created_by,updated_by)
      values(v_child,e->>'kind',v_start,v_end,(e->>'local_date')::date,e->>'timezone',(e->>'offset_minutes')::smallint,e->>'source',e->>'source_key',coalesce((e->>'imported_pause_sec')::integer,0),e->>'note',v_actor,v_actor) returning id into v_event;
      v_last := v_start; v_open := false; v_pause_sec := case when jsonb_array_length(e->'pauses')>0 then 0 else coalesce((e->>'imported_pause_sec')::integer,0) end;
      for p in select value from jsonb_array_elements(e->'pauses') order by (value->>'started_at')::timestamptz loop
        v_ps := (p->>'started_at')::timestamptz; v_pe := (p->>'ended_at')::timestamptz;
        if v_open or v_ps < v_last or (v_pe is not null and v_pe < v_ps) or (v_end is not null and (v_pe is null or v_pe > v_end)) then raise exception 'INVALID_BACKUP_PAUSES'; end if;
        insert into public.pauses(event_id,child_id,started_at,ended_at) values(v_event,v_child,v_ps,v_pe);
        v_open := v_pe is null; v_last := v_pe; v_pause_sec := v_pause_sec + coalesce(extract(epoch from v_pe-v_ps),0);
      end loop;
      if e->>'kind'='NAP' and v_end is not null and extract(epoch from v_end-v_start)<=v_pause_sec then raise exception 'INVALID_BACKUP_PAUSES'; end if;
      v_count := v_count+1;
    end loop;
  end loop;
  insert into private.restored_backups(owner_id,backup_id,household_id) values(v_actor,v_backup,v_home);
  return jsonb_build_object('status','RESTORED','household_id',v_home,'events',v_count);
end $$;
revoke all on function public.export_household(uuid), public.restore_household(jsonb) from public, anon;
grant execute on function public.export_household(uuid), public.restore_household(jsonb) to authenticated;
