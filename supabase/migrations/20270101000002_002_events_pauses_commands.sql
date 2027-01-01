-- Siestica · Migración 002
-- Eventos, pausas, importaciones, registro de comandos idempotentes y RPC transaccionales.
-- Referencias: docs/04-datos.md y docs/06-sincronizacion.md.

-- ---------------------------------------------------------------------------
-- Tablas
-- ---------------------------------------------------------------------------

create table public.events (
  id uuid primary key default gen_random_uuid(),
  child_id uuid not null references public.children(id) on delete cascade,
  kind text not null check (kind in ('WOKE_UP', 'NAP', 'BED_TIME', 'NIGHT_WAKING')),
  started_at timestamptz not null,
  ended_at timestamptz null,
  local_date date not null,
  timezone text not null default 'Europe/Madrid' check (char_length(btrim(timezone)) > 0),
  offset_minutes smallint not null default 60,
  source text not null default 'manual' check (source in ('manual', 'csv')),
  source_key text null,
  imported_pause_sec integer not null default 0 check (imported_pause_sec >= 0),
  note text null,
  created_by uuid null references auth.users(id) on delete set null,
  updated_by uuid null references auth.users(id) on delete set null,
  version integer not null default 1 check (version > 0),
  deleted_at timestamptz null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, child_id),
  -- Integridad temporal básica por tipo
  check (ended_at is null or ended_at >= started_at),
  check (
    (kind in ('WOKE_UP', 'BED_TIME') and ended_at = started_at)
    or (kind in ('NAP', 'NIGHT_WAKING'))
  ),
  check (
    kind <> 'NAP'
    or ended_at is null
    or extract(epoch from (ended_at - started_at)) > imported_pause_sec
  )
);

create table public.pauses (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null,
  child_id uuid not null,
  started_at timestamptz not null,
  ended_at timestamptz null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (ended_at is null or ended_at >= started_at),
  foreign key (event_id, child_id) references public.events(id, child_id) on delete cascade
);

create table public.imports (
  id uuid primary key default gen_random_uuid(),
  child_id uuid not null references public.children(id) on delete cascade,
  actor_id uuid not null references auth.users(id) on delete restrict,
  fingerprint text not null,
  status text not null default 'completed' check (status in ('completed', 'failed')),
  accepted integer not null default 0 check (accepted >= 0),
  duplicates integer not null default 0 check (duplicates >= 0),
  rejected integer not null default 0 check (rejected >= 0),
  created_at timestamptz not null default now(),
  unique (child_id, fingerprint)
);

create table public.commands (
  actor_id uuid not null references auth.users(id) on delete cascade,
  command_id uuid not null,
  child_id uuid not null references public.children(id) on delete cascade,
  payload_hash text not null,
  status text not null check (status in ('APPLIED', 'ALREADY_ACTIVE')),
  result_event_id uuid null,
  result_event_version integer null,
  result_revision bigint not null,
  created_at timestamptz not null default now(),
  primary key (actor_id, command_id)
);

-- ---------------------------------------------------------------------------
-- Índices (incluye invariantes de concurrencia y dedup)
-- ---------------------------------------------------------------------------

-- Máximo una siesta activa (abierta y no borrada) por niño (T05)
create unique index idx_events_one_active_nap_per_child
  on public.events (child_id)
  where kind = 'NAP' and ended_at is null and deleted_at is null;

-- Clave de origen única por niño para importaciones CSV (T08)
create unique index idx_events_source_key_per_child
  on public.events (child_id, source_key)
  where source_key is not null and deleted_at is null;

-- Lectura cronológica del día e historial por niño
create index idx_events_child_date_started
  on public.events (child_id, local_date, started_at)
  where deleted_at is null;

-- Máximo una pausa abierta por evento
create unique index idx_pauses_one_open_per_event
  on public.pauses (event_id)
  where ended_at is null;

create index idx_pauses_event_started
  on public.pauses (event_id, started_at);

create index idx_commands_child_created
  on public.commands (child_id, created_at desc);

-- ---------------------------------------------------------------------------
-- Privilegios y RLS
-- ---------------------------------------------------------------------------

alter table public.events enable row level security;
alter table public.pauses enable row level security;
alter table public.imports enable row level security;
alter table public.commands enable row level security;

revoke all on public.events from anon, authenticated;
revoke all on public.pauses from anon, authenticated;
revoke all on public.imports from anon, authenticated;
revoke all on public.commands from anon, authenticated;

grant select on public.events to authenticated;
grant select on public.pauses to authenticated;
grant select on public.imports to authenticated;
grant select on public.commands to authenticated;

create policy "events_select_member"
  on public.events for select
  to authenticated
  using (private.can_access_child(child_id, (select auth.uid())));

create policy "pauses_select_member"
  on public.pauses for select
  to authenticated
  using (private.can_access_child(child_id, (select auth.uid())));

create policy "imports_select_member"
  on public.imports for select
  to authenticated
  using (private.can_access_child(child_id, (select auth.uid())));

create policy "commands_select_own"
  on public.commands for select
  to authenticated
  using (
    actor_id = (select auth.uid())
    and private.can_access_child(child_id, (select auth.uid()))
  );

-- ---------------------------------------------------------------------------
-- RPC de lectura diaria y aplicación transaccional de comandos
-- ---------------------------------------------------------------------------

create or replace function public.get_day(
  p_child_id uuid,
  p_local_date date
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_actor uuid := (select auth.uid());
  v_revision bigint;
  v_events jsonb;
begin
  if v_actor is null then
    raise exception 'AUTH_REQUIRED';
  end if;
  if not private.can_access_child(p_child_id, v_actor) then
    raise exception 'ACCESS_DENIED';
  end if;

  select c.revision into v_revision
  from public.children c
  where c.id = p_child_id;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'id', e.id,
        'child_id', e.child_id,
        'kind', e.kind,
        'started_at', e.started_at,
        'ended_at', e.ended_at,
        'local_date', e.local_date,
        'timezone', e.timezone,
        'offset_minutes', e.offset_minutes,
        'source', e.source,
        'source_key', e.source_key,
        'imported_pause_sec', e.imported_pause_sec,
        'note', e.note,
        'version', e.version,
        'created_by', e.created_by,
        'updated_by', e.updated_by,
        'pauses', coalesce((
          select jsonb_agg(
            jsonb_build_object(
              'id', p.id,
              'started_at', p.started_at,
              'ended_at', p.ended_at
            ) order by p.started_at asc
          )
          from public.pauses p
          where p.event_id = e.id
        ), '[]'::jsonb)
      ) order by e.started_at asc
    ),
    '[]'::jsonb
  )
  into v_events
  from public.events e
  where e.child_id = p_child_id
    and e.local_date = p_local_date
    and e.deleted_at is null;

  return jsonb_build_object(
    'child_id', p_child_id,
    'local_date', p_local_date,
    'revision', v_revision,
    'events', v_events
  );
end;
$$;

create or replace function public.apply_event(
  p_command_id uuid,
  p_payload_hash text,
  p_child_id uuid,
  p_action text,
  p_at timestamptz default null,
  p_local_date date default null,
  p_timezone text default 'Europe/Madrid',
  p_offset_minutes smallint default 60,
  p_kind text default null,
  p_event_id uuid default null,
  p_expected_version integer default null,
  p_ended_at timestamptz default null,
  p_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select auth.uid());
  v_child public.children%rowtype;
  v_prev_cmd public.commands%rowtype;
  v_event public.events%rowtype;
  v_active public.events%rowtype;
  v_open_pause public.pauses%rowtype;
  v_pause_sec double precision := 0;
  v_net_sec integer := 0;
  v_new_revision bigint;
  v_target_id uuid;
begin
  if v_actor is null then
    raise exception 'AUTH_REQUIRED';
  end if;
  if not private.can_access_child(p_child_id, v_actor) then
    raise exception 'ACCESS_REVOKED';
  end if;

  -- Serializar todas las mutaciones del niño
  select * into v_child
  from public.children
  where id = p_child_id
  for update;

  if not found then
    raise exception 'CHILD_NOT_FOUND';
  end if;

  -- Comprobación de idempotencia del comando tras verificar autorización
  select * into v_prev_cmd
  from public.commands
  where actor_id = v_actor
    and command_id = p_command_id;

  if found then
    if v_prev_cmd.payload_hash <> p_payload_hash then
      return jsonb_build_object(
        'status', 'COMMAND_MISMATCH',
        'error', 'El mismo identificador de comando se reutilizó con datos distintos.'
      );
    end if;
    return jsonb_build_object(
      'status', v_prev_cmd.status,
      'event_id', v_prev_cmd.result_event_id,
      'event_version', v_prev_cmd.result_event_version,
      'child_revision', v_prev_cmd.result_revision,
      'idempotent_replay', true
    );
  end if;

  -- Acciones permitidas: start, pause, resume, finish, instant, delete
  if p_action = 'start' then
    if p_at is null or p_local_date is null then
      return jsonb_build_object('status', 'INVALID_INTERVAL', 'error', 'Faltan hora o fecha local.');
    end if;

    select * into v_active
    from public.events
    where child_id = p_child_id
      and kind = 'NAP'
      and ended_at is null
      and deleted_at is null
    limit 1;

    if found then
      insert into public.commands (
        actor_id, command_id, child_id, payload_hash, status,
        result_event_id, result_event_version, result_revision
      ) values (
        v_actor, p_command_id, p_child_id, p_payload_hash, 'ALREADY_ACTIVE',
        v_active.id, v_active.version, v_child.revision
      );
      return jsonb_build_object(
        'status', 'ALREADY_ACTIVE',
        'event_id', v_active.id,
        'event_version', v_active.version,
        'started_at', v_active.started_at,
        'child_revision', v_child.revision
      );
    end if;

    v_target_id := coalesce(p_event_id, gen_random_uuid());
    insert into public.events (
      id, child_id, kind, started_at, ended_at, local_date,
      timezone, offset_minutes, source, note, created_by, updated_by
    ) values (
      v_target_id, p_child_id, 'NAP', p_at, null, p_local_date,
      coalesce(nullif(p_timezone, ''), v_child.timezone), p_offset_minutes,
      'manual', p_note, v_actor, v_actor
    )
    returning * into v_event;

  elsif p_action = 'pause' then
    if p_at is null then
      return jsonb_build_object('status', 'INVALID_INTERVAL', 'error', 'Falta hora de pausa.');
    end if;

    select * into v_event
    from public.events
    where child_id = p_child_id
      and kind = 'NAP'
      and ended_at is null
      and deleted_at is null
      and (p_event_id is null or id = p_event_id)
    for update;

    if not found then
      return jsonb_build_object('status', 'INVALID_INTERVAL', 'error', 'No hay una siesta activa para pausar.');
    end if;
    if p_at < v_event.started_at then
      return jsonb_build_object('status', 'INVALID_INTERVAL', 'error', 'La pausa no puede ser anterior al inicio.');
    end if;
    if exists (select 1 from public.pauses where event_id = v_event.id and ended_at is null) then
      return jsonb_build_object('status', 'INVALID_INTERVAL', 'error', 'La siesta ya está en pausa.');
    end if;

    insert into public.pauses (event_id, child_id, started_at, ended_at)
    values (v_event.id, p_child_id, p_at, null);

    update public.events
    set version = version + 1, updated_by = v_actor, updated_at = now()
    where id = v_event.id
    returning * into v_event;

  elsif p_action = 'resume' then
    if p_at is null then
      return jsonb_build_object('status', 'INVALID_INTERVAL', 'error', 'Falta hora de reanudación.');
    end if;

    select * into v_event
    from public.events
    where child_id = p_child_id
      and kind = 'NAP'
      and ended_at is null
      and deleted_at is null
      and (p_event_id is null or id = p_event_id)
    for update;

    if not found then
      return jsonb_build_object('status', 'INVALID_INTERVAL', 'error', 'No hay una siesta activa.');
    end if;

    select * into v_open_pause
    from public.pauses
    where event_id = v_event.id and ended_at is null
    for update;

    if not found then
      return jsonb_build_object('status', 'INVALID_INTERVAL', 'error', 'La siesta no está en pausa.');
    end if;
    if p_at <= v_open_pause.started_at then
      return jsonb_build_object('status', 'INVALID_INTERVAL', 'error', 'La reanudación debe ser posterior al inicio de la pausa.');
    end if;

    update public.pauses
    set ended_at = p_at, updated_at = now()
    where id = v_open_pause.id;

    update public.events
    set version = version + 1, updated_by = v_actor, updated_at = now()
    where id = v_event.id
    returning * into v_event;

  elsif p_action = 'finish' then
    if p_at is null then
      return jsonb_build_object('status', 'INVALID_INTERVAL', 'error', 'Falta hora de fin.');
    end if;

    select * into v_event
    from public.events
    where child_id = p_child_id
      and kind = 'NAP'
      and deleted_at is null
      and (
        (p_event_id is not null and id = p_event_id)
        or (p_event_id is null and ended_at is null)
      )
    for update;

    if not found then
      return jsonb_build_object('status', 'INVALID_INTERVAL', 'error', 'No se encontró la siesta a finalizar.');
    end if;

    -- Conflicto de versión o fin ya cerrado por otro cuidador con distinta hora (T07)
    if p_expected_version is not null and v_event.version <> p_expected_version then
      return jsonb_build_object(
        'status', 'VERSION_CONFLICT',
        'event_id', v_event.id,
        'current_version', v_event.version,
        'current_ended_at', v_event.ended_at,
        'proposed_ended_at', p_at
      );
    end if;

    if p_at <= v_event.started_at then
      return jsonb_build_object('status', 'INVALID_INTERVAL', 'error', 'El fin debe ser posterior al inicio.');
    end if;

    -- Cerrar pausa abierta si existiera
    update public.pauses
    set ended_at = p_at, updated_at = now()
    where event_id = v_event.id and ended_at is null and started_at <= p_at;

    if exists (select 1 from public.pauses where event_id = v_event.id and (started_at > p_at or ended_at > p_at)) then
      return jsonb_build_object('status', 'INVALID_INTERVAL', 'error', 'Hay pausas posteriores a la hora de fin.');
    end if;

    select coalesce(sum(extract(epoch from (coalesce(ended_at, p_at) - started_at))), 0)
    into v_pause_sec
    from public.pauses
    where event_id = v_event.id;

    v_net_sec := floor(extract(epoch from (p_at - v_event.started_at)) - v_pause_sec);
    if v_net_sec <= 0 then
      return jsonb_build_object('status', 'INVALID_INTERVAL', 'error', 'La duración neta de la siesta debe ser positiva.');
    end if;

    update public.events
    set ended_at = p_at,
        version = version + 1,
        updated_by = v_actor,
        updated_at = now()
    where id = v_event.id
    returning * into v_event;

  elsif p_action = 'instant' then
    if p_at is null or p_local_date is null or p_kind not in ('WOKE_UP', 'BED_TIME', 'NIGHT_WAKING') then
      return jsonb_build_object('status', 'INVALID_INTERVAL', 'error', 'Datos de registro puntual incompletos.');
    end if;

    v_target_id := coalesce(p_event_id, gen_random_uuid());
    insert into public.events (
      id, child_id, kind, started_at, ended_at, local_date,
      timezone, offset_minutes, source, note, created_by, updated_by
    ) values (
      v_target_id, p_child_id, p_kind, p_at,
      case when p_kind = 'NIGHT_WAKING' then coalesce(p_ended_at, p_at) else p_at end,
      p_local_date,
      coalesce(nullif(p_timezone, ''), v_child.timezone), p_offset_minutes,
      'manual', p_note, v_actor, v_actor
    )
    returning * into v_event;

  elsif p_action = 'delete' then
    if p_event_id is null then
      return jsonb_build_object('status', 'INVALID_INTERVAL', 'error', 'Falta el evento a eliminar.');
    end if;

    select * into v_event
    from public.events
    where id = p_event_id
      and child_id = p_child_id
      and deleted_at is null
    for update;

    if not found then
      return jsonb_build_object('status', 'INVALID_INTERVAL', 'error', 'El evento ya no existe.');
    end if;
    if p_expected_version is not null and v_event.version <> p_expected_version then
      return jsonb_build_object(
        'status', 'VERSION_CONFLICT',
        'event_id', v_event.id,
        'current_version', v_event.version
      );
    end if;

    update public.events
    set deleted_at = now(),
        version = version + 1,
        updated_by = v_actor,
        updated_at = now()
    where id = v_event.id
    returning * into v_event;

  else
    return jsonb_build_object('status', 'INVALID_INTERVAL', 'error', 'Acción no reconocida.');
  end if;

  update public.children
  set revision = revision + 1,
      updated_at = now()
  where id = p_child_id
  returning revision into v_new_revision;

  insert into public.commands (
    actor_id, command_id, child_id, payload_hash, status,
    result_event_id, result_event_version, result_revision
  ) values (
    v_actor, p_command_id, p_child_id, p_payload_hash, 'APPLIED',
    v_event.id, v_event.version, v_new_revision
  );

  return jsonb_build_object(
    'status', 'APPLIED',
    'event_id', v_event.id,
    'event_version', v_event.version,
    'child_revision', v_new_revision,
    'net_seconds', v_net_sec
  );
end;
$$;

create or replace function public.commit_import(
  p_child_id uuid,
  p_fingerprint text,
  p_rows jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select auth.uid());
  v_child public.children%rowtype;
  v_row jsonb;
  v_kind text;
  v_start timestamptz;
  v_end timestamptz;
  v_local_date date;
  v_tz text;
  v_offset smallint;
  v_source_key text;
  v_pause_sec integer;
  v_inserted integer := 0;
  v_duplicates integer := 0;
  v_rejected integer := 0;
  v_new_revision bigint;
begin
  if v_actor is null then
    raise exception 'AUTH_REQUIRED';
  end if;
  if not private.can_access_child(p_child_id, v_actor) then
    raise exception 'ACCESS_DENIED';
  end if;

  select * into v_child
  from public.children
  where id = p_child_id
  for update;

  if not found then
    raise exception 'CHILD_NOT_FOUND';
  end if;

  -- Lote repetido por huella: devolver resumen sin duplicar
  if exists (
    select 1 from public.imports
    where child_id = p_child_id and fingerprint = p_fingerprint
  ) then
    return jsonb_build_object(
      'status', 'ALREADY_IMPORTED',
      'accepted', 0,
      'duplicates', jsonb_array_length(coalesce(p_rows, '[]'::jsonb)),
      'rejected', 0,
      'child_revision', v_child.revision
    );
  end if;

  for v_row in select * from jsonb_array_elements(coalesce(p_rows, '[]'::jsonb))
  loop
    begin
      v_kind := v_row->>'kind';
      v_start := (v_row->>'started_at')::timestamptz;
      v_end := coalesce((v_row->>'ended_at')::timestamptz, v_start);
      v_local_date := (v_row->>'local_date')::date;
      v_tz := coalesce(nullif(v_row->>'timezone', ''), v_child.timezone);
      v_offset := coalesce((v_row->>'offset_minutes')::smallint, 60);
      v_source_key := nullif(v_row->>'source_key', '');
      v_pause_sec := greatest(0, coalesce((v_row->>'imported_pause_sec')::integer, 0));

      if v_kind not in ('WOKE_UP', 'NAP', 'BED_TIME', 'NIGHT_WAKING')
         or v_source_key is null
         or v_end < v_start then
        v_rejected := v_rejected + 1;
        continue;
      end if;

      if v_kind in ('WOKE_UP', 'BED_TIME') then
        v_end := v_start;
      end if;

      insert into public.events (
        child_id, kind, started_at, ended_at, local_date, timezone,
        offset_minutes, source, source_key, imported_pause_sec,
        created_by, updated_by
      ) values (
        p_child_id, v_kind, v_start, v_end, v_local_date, v_tz,
        v_offset, 'csv', v_source_key, v_pause_sec,
        v_actor, v_actor
      )
      on conflict (child_id, source_key) where source_key is not null and deleted_at is null
      do nothing;

      if found then
        v_inserted := v_inserted + 1;
      else
        v_duplicates := v_duplicates + 1;
      end if;
    exception when others then
      v_rejected := v_rejected + 1;
    end;
  end loop;

  insert into public.imports (child_id, actor_id, fingerprint, status, accepted, duplicates, rejected)
  values (p_child_id, v_actor, p_fingerprint, 'completed', v_inserted, v_duplicates, v_rejected);

  if v_inserted > 0 then
    update public.children
    set revision = revision + 1, updated_at = now()
    where id = p_child_id
    returning revision into v_new_revision;
  else
    v_new_revision := v_child.revision;
  end if;

  return jsonb_build_object(
    'status', 'APPLIED',
    'accepted', v_inserted,
    'duplicates', v_duplicates,
    'rejected', v_rejected,
    'child_revision', v_new_revision
  );
end;
$$;

revoke all on function public.get_day(uuid, date) from public, anon;
revoke all on function public.apply_event(uuid, text, uuid, text, timestamptz, date, text, smallint, text, uuid, integer, timestamptz, text) from public, anon;
revoke all on function public.commit_import(uuid, text, jsonb) from public, anon;

grant execute on function public.get_day(uuid, date) to authenticated;
grant execute on function public.apply_event(uuid, text, uuid, text, timestamptz, date, text, smallint, text, uuid, integer, timestamptz, text) to authenticated;
grant execute on function public.commit_import(uuid, text, jsonb) to authenticated;
