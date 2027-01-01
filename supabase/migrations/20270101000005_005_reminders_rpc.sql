-- Siestica · Migración 005
-- Etapa F: registro de dispositivos push, preferencias por niño/dispositivo,
-- programación/reprogramación/cancelación compartida de entregas y reserva segura (T12).
-- Referencias: docs/04-datos.md, docs/08-avisos.md y PRD.md §3.1.

-- ---------------------------------------------------------------------------
-- Helper privado: sincroniza entregas pendientes para una previsión NAP activa
-- ---------------------------------------------------------------------------

create or replace function private.sync_deliveries_for_forecast(
  p_forecast_id uuid,
  p_now timestamptz default now()
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_fc public.forecasts%rowtype;
  v_pref record;
  v_stage text;
  v_due timestamptz;
  v_changed integer := 0;
begin
  select * into v_fc
  from public.forecasts
  where id = p_forecast_id;

  if not found then
    return 0;
  end if;

  -- Si no es NAP activa, cancelar cualquier entrega pendiente de ese niño
  if v_fc.status <> 'active' or v_fc.predicted_kind <> 'NAP' then
    update private.deliveries
    set status = 'cancelled', updated_at = p_now
    where child_id = v_fc.child_id
      and status = 'pending';
    get diagnostics v_changed = row_count;
    return v_changed;
  end if;

  -- Si ya hay una siesta activa para este niño, cancelar pendientes y no programar nuevas
  if exists (
    select 1
    from public.events e
    where e.child_id = v_fc.child_id
      and e.kind = 'NAP'
      and e.ended_at is null
      and e.deleted_at is null
  ) then
    update private.deliveries
    set status = 'cancelled', updated_at = p_now
    where child_id = v_fc.child_id
      and status = 'pending';
    get diagnostics v_changed = row_count;
    return v_changed;
  end if;

  -- Cancelar entregas pendientes de anclas anteriores
  update private.deliveries
  set status = 'cancelled', updated_at = p_now
  where child_id = v_fc.child_id
    and status = 'pending'
    and anchor_id <> v_fc.anchor_id;

  -- Programar o reprogramar etapas pendientes por dispositivo habilitado y miembro activo
  for v_pref in
    select pr.device_id, pr.lead_min, pr.late_min
    from public.preferences pr
    join private.devices d
      on d.id = pr.device_id
     and d.user_id = pr.user_id
     and d.enabled = true
    join public.children c
      on c.id = pr.child_id
    join public.memberships m
      on m.household_id = c.household_id
     and m.user_id = pr.user_id
     and m.revoked_at is null
    where pr.child_id = v_fc.child_id
      and pr.enabled = true
  loop
    foreach v_stage in array array['prepare', 'due', 'followup']
    loop
      v_due := case v_stage
        when 'prepare' then v_fc.target_at - make_interval(mins => v_pref.lead_min)
        when 'due' then v_fc.target_at
        else v_fc.target_at + make_interval(mins => v_pref.late_min)
      end;

      -- Una etapa ya vencida al programar se omite (docs/08-avisos.md)
      if v_due <= p_now then
        update private.deliveries
        set status = 'expired', updated_at = p_now
        where device_id = v_pref.device_id
          and anchor_id = v_fc.anchor_id
          and stage = v_stage
          and status = 'pending';
        continue;
      end if;

      -- Insertar o actualizar únicamente si sigue pendiente (conservar sent/cancelled)
      insert into private.deliveries (
        forecast_id, device_id, child_id, anchor_id, stage, due_at, status
      ) values (
        v_fc.id, v_pref.device_id, v_fc.child_id, v_fc.anchor_id, v_stage, v_due, 'pending'
      )
      on conflict (device_id, anchor_id, stage) do update
        set forecast_id = excluded.forecast_id,
            due_at = excluded.due_at,
            updated_at = p_now
        where private.deliveries.status = 'pending';

      v_changed := v_changed + 1;
    end loop;
  end loop;

  return v_changed;
end;
$$;

revoke all on function private.sync_deliveries_for_forecast(uuid, timestamptz) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Cancelación automática al iniciar siesta (trigger sobre public.events)
-- y al revocar miembro (trigger sobre public.memberships)
-- ---------------------------------------------------------------------------

create or replace function private.cancel_deliveries_on_nap_start()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.kind = 'NAP' and new.ended_at is null and new.deleted_at is null then
    update private.deliveries
    set status = 'cancelled', updated_at = now()
    where child_id = new.child_id
      and status = 'pending';
  end if;
  return new;
end;
$$;

create or replace function private.cancel_deliveries_on_member_revoke()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.revoked_at is null and new.revoked_at is not null then
    update private.deliveries d
    set status = 'cancelled', updated_at = now()
    from private.devices dev, public.children c
    where d.device_id = dev.id
      and d.child_id = c.id
      and dev.user_id = new.user_id
      and c.household_id = new.household_id
      and d.status = 'pending';
  end if;
  return new;
end;
$$;

revoke all on function private.cancel_deliveries_on_nap_start() from public, anon, authenticated;
revoke all on function private.cancel_deliveries_on_member_revoke() from public, anon, authenticated;

drop trigger if exists trg_events_cancel_deliveries_on_nap_start on public.events;
create trigger trg_events_cancel_deliveries_on_nap_start
  after insert on public.events
  for each row execute function private.cancel_deliveries_on_nap_start();

drop trigger if exists trg_memberships_cancel_deliveries_on_revoke on public.memberships;
create trigger trg_memberships_cancel_deliveries_on_revoke
  after update of revoked_at on public.memberships
  for each row execute function private.cancel_deliveries_on_member_revoke();

-- ---------------------------------------------------------------------------
-- Actualizar publish_forecast para programar entregas en la misma transacción
-- ---------------------------------------------------------------------------

create or replace function public.publish_forecast(
  p_child_id uuid,
  p_anchor_id uuid,
  p_revision bigint,
  p_model_version text,
  p_predicted_kind text,
  p_target_at timestamptz,
  p_gap_minutes double precision default null,
  p_neighbor_count integer default null,
  p_probability_bedtime double precision default null,
  p_uncertain boolean default false,
  p_alternative_kind text default null,
  p_alternative_target_at timestamptz default null,
  p_alternative_gap_minutes double precision default null,
  p_reason_code text default 'similares'
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select auth.uid());
  v_child public.children%rowtype;
  v_existing public.forecasts%rowtype;
  v_forecast public.forecasts%rowtype;
  v_scheduled integer := 0;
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

  if p_revision < v_child.revision then
    return jsonb_build_object(
      'status', 'STALE_FORECAST',
      'current_revision', v_child.revision
    );
  end if;

  select * into v_existing
  from public.forecasts
  where child_id = p_child_id
    and revision = p_revision
    and model_version = p_model_version;

  if found then
    return jsonb_build_object(
      'status', 'ALREADY_EXISTS',
      'forecast_id', v_existing.id,
      'revision', v_existing.revision
    );
  end if;

  update public.forecasts
  set status = 'superseded'
  where child_id = p_child_id
    and status = 'active';

  insert into public.forecasts (
    child_id, anchor_id, revision, model_version, predicted_kind, target_at,
    gap_minutes, neighbor_count, probability_bedtime, uncertain,
    alternative_kind, alternative_target_at, alternative_gap_minutes,
    reason_code, status, created_by
  ) values (
    p_child_id, p_anchor_id, p_revision, p_model_version, p_predicted_kind, p_target_at,
    p_gap_minutes, p_neighbor_count, p_probability_bedtime, coalesce(p_uncertain, false),
    p_alternative_kind, p_alternative_target_at, p_alternative_gap_minutes,
    coalesce(nullif(p_reason_code, ''), 'similares'), 'active', v_actor
  )
  returning * into v_forecast;

  v_scheduled := private.sync_deliveries_for_forecast(v_forecast.id, now());

  return jsonb_build_object(
    'status', 'ACCEPTED',
    'forecast_id', v_forecast.id,
    'revision', v_forecast.revision,
    'deliveries_updated', v_scheduled
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- RPC de dispositivo y preferencias por usuario (sin exponer secretos push)
-- ---------------------------------------------------------------------------

create or replace function public.register_device(
  p_endpoint text,
  p_p256dh text,
  p_auth_secret text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select auth.uid());
  v_device_id uuid;
begin
  if v_actor is null then
    raise exception 'AUTH_REQUIRED';
  end if;
  if char_length(btrim(coalesce(p_endpoint, ''))) < 10
     or char_length(btrim(coalesce(p_p256dh, ''))) < 8
     or char_length(btrim(coalesce(p_auth_secret, ''))) < 8 then
    raise exception 'INVALID_PUSH_SUBSCRIPTION';
  end if;

  insert into private.devices (user_id, endpoint, p256dh, auth_secret, enabled, last_seen_at)
  values (v_actor, btrim(p_endpoint), btrim(p_p256dh), btrim(p_auth_secret), true, now())
  on conflict (endpoint) do update
    set user_id = v_actor,
        p256dh = excluded.p256dh,
        auth_secret = excluded.auth_secret,
        enabled = true,
        last_seen_at = now(),
        updated_at = now()
  returning id into v_device_id;

  return jsonb_build_object('device_id', v_device_id, 'enabled', true);
end;
$$;

create or replace function public.unregister_device(p_endpoint text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select auth.uid());
  v_device_id uuid;
begin
  if v_actor is null then
    raise exception 'AUTH_REQUIRED';
  end if;

  update private.devices
  set enabled = false, updated_at = now()
  where endpoint = btrim(coalesce(p_endpoint, ''))
    and user_id = v_actor
  returning id into v_device_id;

  if v_device_id is not null then
    update private.deliveries
    set status = 'cancelled', updated_at = now()
    where device_id = v_device_id
      and status = 'pending';
  end if;

  return jsonb_build_object('status', 'unregistered', 'device_id', v_device_id);
end;
$$;

create or replace function public.set_reminders(
  p_device_id uuid,
  p_child_id uuid,
  p_enabled boolean,
  p_lead_min smallint default 30,
  p_late_min smallint default 30,
  p_show_name boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select auth.uid());
  v_fc_id uuid;
begin
  if v_actor is null then
    raise exception 'AUTH_REQUIRED';
  end if;
  if not private.can_access_child(p_child_id, v_actor) then
    raise exception 'ACCESS_DENIED';
  end if;
  if not exists (
    select 1 from private.devices d
    where d.id = p_device_id and d.user_id = v_actor and d.enabled = true
  ) then
    raise exception 'DEVICE_NOT_FOUND';
  end if;

  insert into public.preferences (
    device_id, child_id, user_id, lead_min, late_min, show_name, enabled
  ) values (
    p_device_id, p_child_id, v_actor, p_lead_min, p_late_min, coalesce(p_show_name, false), coalesce(p_enabled, false)
  )
  on conflict (device_id, child_id) do update
    set lead_min = excluded.lead_min,
        late_min = excluded.late_min,
        show_name = excluded.show_name,
        enabled = excluded.enabled,
        updated_at = now();

  if not coalesce(p_enabled, false) then
    update private.deliveries
    set status = 'cancelled', updated_at = now()
    where device_id = p_device_id
      and child_id = p_child_id
      and status = 'pending';
  else
    select id into v_fc_id
    from public.forecasts
    where child_id = p_child_id and status = 'active'
    order by revision desc
    limit 1;

    if v_fc_id is not null then
      perform private.sync_deliveries_for_forecast(v_fc_id, now());
    end if;
  end if;

  return jsonb_build_object(
    'device_id', p_device_id,
    'child_id', p_child_id,
    'enabled', coalesce(p_enabled, false),
    'lead_min', p_lead_min,
    'late_min', p_late_min,
    'show_name', coalesce(p_show_name, false)
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- Reserva privada de lotes vencidos para el worker/Edge Function (SKIP LOCKED)
-- Solo accesible desde el servidor (service_role / postgres), nunca desde clientes.
-- ---------------------------------------------------------------------------

create or replace function private.claim_due_deliveries(
  p_limit integer default 20,
  p_now timestamptz default now()
)
returns table (
  delivery_id uuid,
  child_id uuid,
  stage text,
  due_at timestamptz,
  endpoint text,
  p256dh text,
  auth_secret text,
  show_name boolean,
  child_alias text
)
language plpgsql
security definer
set search_path = ''
as $$
begin
  return query
  with candidates as (
    select d.id
    from private.deliveries d
    join private.devices dev on dev.id = d.device_id and dev.enabled = true
    join public.preferences pr on pr.device_id = d.device_id and pr.child_id = d.child_id and pr.enabled = true
    join public.forecasts f on f.id = d.forecast_id and f.status = 'active' and f.predicted_kind = 'NAP'
    join public.children c on c.id = d.child_id
    join public.memberships m on m.household_id = c.household_id and m.user_id = dev.user_id and m.revoked_at is null
    where d.status = 'pending'
      and d.due_at <= p_now
      and (d.lease_until is null or d.lease_until <= p_now)
      and not exists (
        select 1 from public.events e
        where e.child_id = d.child_id and e.kind = 'NAP' and e.ended_at is null and e.deleted_at is null
      )
    order by d.due_at asc
    limit greatest(1, least(p_limit, 100))
    for update of d skip locked
  ),
  leased as (
    update private.deliveries d
    set lease_until = p_now + interval '5 minutes',
        attempts = d.attempts + 1,
        updated_at = p_now
    from candidates cand
    where d.id = cand.id
    returning d.*
  )
  select
    l.id as delivery_id,
    l.child_id,
    l.stage,
    l.due_at,
    dev.endpoint,
    dev.p256dh,
    dev.auth_secret,
    pr.show_name,
    case when pr.show_name then c.alias else null end as child_alias
  from leased l
  join private.devices dev on dev.id = l.device_id
  join public.preferences pr on pr.device_id = l.device_id and pr.child_id = l.child_id
  join public.children c on c.id = l.child_id;
end;
$$;

revoke all on function private.claim_due_deliveries(integer, timestamptz) from public, anon, authenticated;

revoke all on function public.register_device(text, text, text) from public, anon;
revoke all on function public.unregister_device(text) from public, anon;
revoke all on function public.set_reminders(uuid, uuid, boolean, smallint, smallint, boolean) from public, anon;

grant execute on function public.register_device(text, text, text) to authenticated;
grant execute on function public.unregister_device(text) to authenticated;
grant execute on function public.set_reminders(uuid, uuid, boolean, smallint, smallint, boolean) to authenticated;
