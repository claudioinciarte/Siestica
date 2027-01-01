-- Siestica · Migración 003
-- Previsiones (incluye campos v0.2-fase5), preferencias de aviso y esquema privado de entregas Web Push.
-- Referencias: docs/04-datos.md, docs/08-avisos.md y FASE5_H028.md.

-- ---------------------------------------------------------------------------
-- Previsiones (public)
-- ---------------------------------------------------------------------------

create table public.forecasts (
  id uuid primary key default gen_random_uuid(),
  child_id uuid not null references public.children(id) on delete cascade,
  anchor_id uuid not null,
  revision bigint not null check (revision > 0),
  model_version text not null check (char_length(btrim(model_version)) > 0),
  predicted_kind text not null check (predicted_kind in ('NAP', 'BED_TIME')),
  target_at timestamptz not null,
  gap_minutes double precision null,
  neighbor_count integer null check (neighbor_count is null or neighbor_count >= 0),
  -- Campos v0.2-fase5 (H028): probabilidad nocturna y segunda franja en zona de duda
  probability_bedtime double precision null check (probability_bedtime is null or (probability_bedtime >= 0 and probability_bedtime <= 1)),
  uncertain boolean not null default false,
  alternative_kind text null check (alternative_kind is null or alternative_kind in ('NAP', 'BED_TIME')),
  alternative_target_at timestamptz null,
  alternative_gap_minutes double precision null,
  reason_code text not null default 'similares',
  status text not null default 'active' check (status in ('active', 'superseded', 'cancelled')),
  created_by uuid null references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (child_id, revision, model_version),
  -- Garantiza que el ancla pertenece al mismo niño
  foreign key (anchor_id, child_id) references public.events(id, child_id) on delete cascade
);

create index idx_forecasts_child_revision
  on public.forecasts (child_id, revision desc);

create index idx_forecasts_child_active
  on public.forecasts (child_id)
  where status = 'active';

-- ---------------------------------------------------------------------------
-- Dispositivos y cola de entregas en esquema privado (nunca expuestos a REST)
-- ---------------------------------------------------------------------------

create table private.devices (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  endpoint text not null unique,
  p256dh text not null,
  auth_secret text not null,
  enabled boolean not null default true,
  last_seen_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index idx_private_devices_user
  on private.devices (user_id)
  where enabled = true;

create table public.preferences (
  device_id uuid not null references private.devices(id) on delete cascade,
  child_id uuid not null references public.children(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  lead_min smallint not null default 30 check (lead_min between 5 and 90),
  late_min smallint not null default 30 check (late_min between 5 and 90),
  show_name boolean not null default false,
  enabled boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (device_id, child_id)
);

create index idx_preferences_user_child
  on public.preferences (user_id, child_id);

create table private.deliveries (
  id uuid primary key default gen_random_uuid(),
  forecast_id uuid not null references public.forecasts(id) on delete cascade,
  device_id uuid not null references private.devices(id) on delete cascade,
  child_id uuid not null references public.children(id) on delete cascade,
  anchor_id uuid not null,
  stage text not null check (stage in ('prepare', 'due', 'followup')),
  due_at timestamptz not null,
  status text not null default 'pending' check (status in ('pending', 'sent', 'cancelled', 'expired', 'failed')),
  attempts smallint not null default 0 check (attempts >= 0),
  lease_until timestamptz null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (device_id, anchor_id, stage),
  foreign key (anchor_id, child_id) references public.events(id, child_id) on delete cascade
);

create index idx_private_deliveries_due_pending
  on private.deliveries (due_at)
  where status = 'pending';

-- ---------------------------------------------------------------------------
-- Privilegios y RLS (defensa en profundidad también en esquema privado)
-- ---------------------------------------------------------------------------

alter table public.forecasts enable row level security;
alter table public.preferences enable row level security;
alter table private.devices enable row level security;
alter table private.deliveries enable row level security;

revoke all on public.forecasts from anon, authenticated;
revoke all on public.preferences from anon, authenticated;
revoke all on private.devices from public, anon, authenticated;
revoke all on private.deliveries from public, anon, authenticated;

grant select on public.forecasts to authenticated;
grant select on public.preferences to authenticated;

create policy "forecasts_select_member"
  on public.forecasts for select
  to authenticated
  using (private.can_access_child(child_id, (select auth.uid())));

create policy "preferences_select_own"
  on public.preferences for select
  to authenticated
  using (
    user_id = (select auth.uid())
    and private.can_access_child(child_id, (select auth.uid()))
  );

-- ---------------------------------------------------------------------------
-- RPC de publicación de previsiones (reprograma sin duplicar)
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

  -- Sustituir previsiones activas anteriores y cancelar entregas pendientes obsoletas
  update public.forecasts
  set status = 'superseded'
  where child_id = p_child_id
    and status = 'active';

  update private.deliveries
  set status = 'cancelled', updated_at = now()
  where child_id = p_child_id
    and status = 'pending'
    and (p_predicted_kind <> 'NAP' or anchor_id <> p_anchor_id);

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

  return jsonb_build_object(
    'status', 'ACCEPTED',
    'forecast_id', v_forecast.id,
    'revision', v_forecast.revision
  );
end;
$$;

revoke all on function public.publish_forecast(
  uuid, uuid, bigint, text, text, timestamptz, double precision, integer,
  double precision, boolean, text, timestamptz, double precision, text
) from public, anon;

grant execute on function public.publish_forecast(
  uuid, uuid, bigint, text, text, timestamptz, double precision, integer,
  double precision, boolean, text, timestamptz, double precision, text
) to authenticated;
