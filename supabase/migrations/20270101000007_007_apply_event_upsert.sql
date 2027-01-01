-- Siestica · Migración 007
-- Añade la acción `upsert` (con soporte de pausas `p_pauses`) a `public.apply_event`
-- para permitir registro manual y edición completa de siestas, despertares y pausas.

drop function if exists public.apply_event(
  uuid, text, uuid, text, timestamptz, date, text, smallint, text, uuid, integer, timestamptz, text
);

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
  p_note text default null,
  p_pauses jsonb default null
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
  v_pause_row jsonb;
  v_p_start timestamptz;
  v_p_end timestamptz;
  v_pause_sec double precision := 0;
  v_net_sec integer := 0;
  v_new_revision bigint;
  v_target_id uuid;
  v_effective_end timestamptz;
  v_existing public.events%rowtype;
begin
  if v_actor is null then
    raise exception 'AUTH_REQUIRED';
  end if;
  if not private.can_access_child(p_child_id, v_actor) then
    raise exception 'ACCESS_REVOKED';
  end if;

  select * into v_child
  from public.children
  where id = p_child_id
  for update;

  if not found then
    raise exception 'CHILD_NOT_FOUND';
  end if;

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

  elsif p_action = 'upsert' then
    if p_at is null or p_local_date is null or p_kind not in ('WOKE_UP', 'NAP', 'BED_TIME', 'NIGHT_WAKING') then
      return jsonb_build_object('status', 'INVALID_INTERVAL', 'error', 'Faltan datos obligatorios del registro.');
    end if;

    v_effective_end := case
      when p_kind in ('WOKE_UP', 'BED_TIME') then p_at
      when p_kind = 'NIGHT_WAKING' then coalesce(p_ended_at, p_at)
      else p_ended_at
    end;

    if v_effective_end is not null and v_effective_end < p_at then
      return jsonb_build_object('status', 'INVALID_INTERVAL', 'error', 'La hora de fin no puede ser anterior al inicio.');
    end if;

    if p_kind = 'NAP' and v_effective_end is not null and v_effective_end <= p_at then
      return jsonb_build_object('status', 'INVALID_INTERVAL', 'error', 'La siesta debe tener una duración positiva.');
    end if;

    -- Comprobar si ya existe el evento a editar
    if p_event_id is not null then
      select * into v_existing
      from public.events
      where id = p_event_id
        and child_id = p_child_id
        and deleted_at is null
      for update;
    end if;

    -- Si se guarda una siesta abierta, verificar que no haya otra activa distinta
    if p_kind = 'NAP' and v_effective_end is null then
      select * into v_active
      from public.events
      where child_id = p_child_id
        and kind = 'NAP'
        and ended_at is null
        and deleted_at is null
        and (v_existing.id is null or id <> v_existing.id)
      limit 1;

      if found then
        return jsonb_build_object(
          'status', 'ALREADY_ACTIVE',
          'event_id', v_active.id,
          'event_version', v_active.version,
          'started_at', v_active.started_at,
          'child_revision', v_child.revision
        );
      end if;
    end if;

    if v_existing.id is not null then
      if p_expected_version is not null and v_existing.version <> p_expected_version then
        return jsonb_build_object(
          'status', 'VERSION_CONFLICT',
          'event_id', v_existing.id,
          'current_version', v_existing.version,
          'current_ended_at', v_existing.ended_at,
          'proposed_ended_at', v_effective_end
        );
      end if;

      update public.events
      set kind = p_kind,
          started_at = p_at,
          ended_at = v_effective_end,
          local_date = p_local_date,
          timezone = coalesce(nullif(p_timezone, ''), v_child.timezone),
          offset_minutes = p_offset_minutes,
          note = p_note,
          version = version + 1,
          updated_by = v_actor,
          updated_at = now()
      where id = v_existing.id
      returning * into v_event;

      if p_pauses is not null then
        delete from public.pauses where event_id = v_event.id;
      end if;
    else
      v_target_id := coalesce(p_event_id, gen_random_uuid());
      insert into public.events (
        id, child_id, kind, started_at, ended_at, local_date,
        timezone, offset_minutes, source, note, created_by, updated_by
      ) values (
        v_target_id, p_child_id, p_kind, p_at, v_effective_end, p_local_date,
        coalesce(nullif(p_timezone, ''), v_child.timezone), p_offset_minutes,
        'manual', p_note, v_actor, v_actor
      )
      returning * into v_event;
    end if;

    if p_kind = 'NAP' and p_pauses is not null and jsonb_typeof(p_pauses) = 'array' then
      for v_pause_row in select * from jsonb_array_elements(p_pauses)
      loop
        v_p_start := (v_pause_row->>'started_at')::timestamptz;
        v_p_end := nullif(v_pause_row->>'ended_at', '')::timestamptz;
        if v_p_start is null or v_p_start < p_at then
          raise exception 'INVALID_PAUSE_INTERVAL';
        end if;
        if v_p_end is not null and v_p_end < v_p_start then
          raise exception 'INVALID_PAUSE_INTERVAL';
        end if;
        if v_effective_end is not null and (v_p_start > v_effective_end or (v_p_end is not null and v_p_end > v_effective_end)) then
          raise exception 'INVALID_PAUSE_INTERVAL';
        end if;
        insert into public.pauses (event_id, child_id, started_at, ended_at)
        values (v_event.id, p_child_id, v_p_start, v_p_end);
      end loop;
    end if;

    if p_kind = 'NAP' and v_effective_end is not null then
      select coalesce(sum(extract(epoch from (coalesce(ended_at, v_effective_end) - started_at))), 0)
      into v_pause_sec
      from public.pauses
      where event_id = v_event.id;

      v_net_sec := floor(extract(epoch from (v_effective_end - p_at)) - v_pause_sec);
      if v_net_sec <= 0 then
        raise exception 'INVALID_NET_DURATION';
      end if;
    end if;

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

revoke all on function public.apply_event(
  uuid, text, uuid, text, timestamptz, date, text, smallint, text, uuid, integer, timestamptz, text, jsonb
) from public, anon;

grant execute on function public.apply_event(
  uuid, text, uuid, text, timestamptz, date, text, smallint, text, uuid, integer, timestamptz, text, jsonb
) to authenticated;
