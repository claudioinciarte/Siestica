-- Siestica · Migración 001
-- Hogares, membresías, invitaciones (solo hash) y perfiles infantiles.
-- Referencias: docs/04-datos.md y docs/05-acceso.md.

create schema if not exists private;
revoke all on schema private from public, anon, authenticated;
-- `authenticated` solo necesita USAGE para evaluar las funciones booleanas de RLS;
-- las tablas privadas (`private.devices`, `private.deliveries`) siguen sin ningún permiso.
grant usage on schema private to authenticated;

-- Extensiones necesarias en el esquema estándar de Supabase
create extension if not exists pgcrypto with schema extensions;

-- ---------------------------------------------------------------------------
-- Tablas
-- ---------------------------------------------------------------------------

create table public.households (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(btrim(name)) between 1 and 80),
  timezone text not null default 'Europe/Madrid' check (char_length(btrim(timezone)) > 0),
  version integer not null default 1 check (version > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.memberships (
  household_id uuid not null references public.households(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null check (role in ('owner', 'caregiver')),
  revoked_at timestamptz null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (household_id, user_id)
);

create table public.invitations (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  token_hash text not null unique,
  expires_at timestamptz not null,
  used_at timestamptz null,
  used_by uuid null references auth.users(id) on delete set null,
  revoked_at timestamptz null,
  created_by uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  check (expires_at > created_at)
);

create table public.children (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  alias text not null check (char_length(btrim(alias)) between 1 and 60),
  birth_date date null check (birth_date is null or birth_date <= current_date),
  timezone text not null default 'Europe/Madrid' check (char_length(btrim(timezone)) > 0),
  revision bigint not null default 1 check (revision > 0),
  version integer not null default 1 check (version > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, household_id)
);

-- ---------------------------------------------------------------------------
-- Índices
-- ---------------------------------------------------------------------------

create index idx_memberships_active_user
  on public.memberships (user_id, household_id)
  where revoked_at is null;

create index idx_memberships_active_owners
  on public.memberships (household_id)
  where role = 'owner' and revoked_at is null;

create index idx_invitations_household_active
  on public.invitations (household_id, expires_at)
  where used_at is null and revoked_at is null;

create index idx_children_household
  on public.children (household_id);

-- ---------------------------------------------------------------------------
-- Helpers internos en esquema privado (sin exponer a PostgREST)
-- ---------------------------------------------------------------------------

create or replace function private.is_household_member(p_household_id uuid, p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.memberships m
    where m.household_id = p_household_id
      and m.user_id = p_user_id
      and m.revoked_at is null
  );
$$;

create or replace function private.is_household_owner(p_household_id uuid, p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.memberships m
    where m.household_id = p_household_id
      and m.user_id = p_user_id
      and m.role = 'owner'
      and m.revoked_at is null
  );
$$;

create or replace function private.can_access_child(p_child_id uuid, p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.children c
    join public.memberships m
      on m.household_id = c.household_id
    where c.id = p_child_id
      and m.user_id = p_user_id
      and m.revoked_at is null
  );
$$;

revoke all on function private.is_household_member(uuid, uuid) from public, anon, authenticated;
revoke all on function private.is_household_owner(uuid, uuid) from public, anon, authenticated;
revoke all on function private.can_access_child(uuid, uuid) from public, anon, authenticated;

grant execute on function private.is_household_member(uuid, uuid) to authenticated;
grant execute on function private.is_household_owner(uuid, uuid) to authenticated;
grant execute on function private.can_access_child(uuid, uuid) to authenticated;

-- Garantizar que un hogar siempre conserva al menos un responsable (owner) activo
create or replace function private.guard_last_owner()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_remaining integer;
begin
  if old.role = 'owner' and old.revoked_at is null then
    if tg_op = 'DELETE'
       or new.role <> 'owner'
       or new.revoked_at is not null then
      -- Si el hogar entero se está borrando en cascada, permitirlo
      if not exists (select 1 from public.households h where h.id = old.household_id) then
        return coalesce(new, old);
      end if;

      select count(*) into v_remaining
      from public.memberships m
      where m.household_id = old.household_id
        and m.role = 'owner'
        and m.revoked_at is null
        and m.user_id <> old.user_id;

      if v_remaining = 0 then
        raise exception 'LAST_OWNER_REQUIRED';
      end if;
    end if;
  end if;
  return coalesce(new, old);
end;
$$;

revoke all on function private.guard_last_owner() from public, anon, authenticated;

create trigger trg_memberships_guard_last_owner
  before update or delete on public.memberships
  for each row execute function private.guard_last_owner();

-- ---------------------------------------------------------------------------
-- Privilegios y RLS
-- ---------------------------------------------------------------------------

alter table public.households enable row level security;
alter table public.memberships enable row level security;
alter table public.invitations enable row level security;
alter table public.children enable row level security;

-- Revocar escrituras directas: altas/ediciones críticas pasan por RPC transaccionales
revoke all on public.households from anon, authenticated;
revoke all on public.memberships from anon, authenticated;
revoke all on public.invitations from anon, authenticated;
revoke all on public.children from anon, authenticated;

grant select on public.households to authenticated;
grant select on public.memberships to authenticated;
grant select on public.invitations to authenticated;
grant select on public.children to authenticated;

create policy "households_select_member"
  on public.households for select
  to authenticated
  using (private.is_household_member(id, (select auth.uid())));

create policy "memberships_select_household"
  on public.memberships for select
  to authenticated
  using (private.is_household_member(household_id, (select auth.uid())));

-- Solo los responsables activos ven metadatos de invitaciones (nunca existe el código en claro)
create policy "invitations_select_owner"
  on public.invitations for select
  to authenticated
  using (private.is_household_owner(household_id, (select auth.uid())));

create policy "children_select_member"
  on public.children for select
  to authenticated
  using (private.is_household_member(household_id, (select auth.uid())));

-- ---------------------------------------------------------------------------
-- RPC de hogares, invitaciones y niños
-- ---------------------------------------------------------------------------

create or replace function public.create_household(
  p_name text,
  p_timezone text default 'Europe/Madrid'
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select auth.uid());
  v_household public.households%rowtype;
begin
  if v_actor is null then
    raise exception 'AUTH_REQUIRED';
  end if;

  insert into public.households (name, timezone)
  values (btrim(p_name), btrim(coalesce(nullif(p_timezone, ''), 'Europe/Madrid')))
  returning * into v_household;

  insert into public.memberships (household_id, user_id, role)
  values (v_household.id, v_actor, 'owner');

  return jsonb_build_object(
    'household_id', v_household.id,
    'name', v_household.name,
    'timezone', v_household.timezone,
    'role', 'owner'
  );
end;
$$;

create or replace function public.issue_invite(
  p_household_id uuid,
  p_ttl_hours integer default 24
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select auth.uid());
  v_code text;
  v_hash text;
  v_expires timestamptz;
  v_invite_id uuid;
begin
  if v_actor is null then
    raise exception 'AUTH_REQUIRED';
  end if;
  if not private.is_household_owner(p_household_id, v_actor) then
    raise exception 'ACCESS_DENIED';
  end if;
  if p_ttl_hours < 1 or p_ttl_hours > 168 then
    raise exception 'INVALID_TTL';
  end if;

  -- Código de 12 caracteres hexadecimales mostrado una sola vez; en BD solo se guarda SHA-256
  v_code := upper(encode(extensions.gen_random_bytes(6), 'hex'));
  v_hash := encode(extensions.digest(v_code, 'sha256'), 'hex');
  v_expires := now() + make_interval(hours => p_ttl_hours);

  insert into public.invitations (household_id, token_hash, expires_at, created_by)
  values (p_household_id, v_hash, v_expires, v_actor)
  returning id into v_invite_id;

  return jsonb_build_object(
    'invitation_id', v_invite_id,
    'code', v_code,
    'expires_at', v_expires
  );
end;
$$;

create or replace function public.redeem_invite(p_code text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select auth.uid());
  v_hash text;
  v_inv public.invitations%rowtype;
  v_household_name text;
begin
  if v_actor is null then
    raise exception 'AUTH_REQUIRED';
  end if;

  v_hash := encode(extensions.digest(upper(btrim(coalesce(p_code, ''))), 'sha256'), 'hex');

  select * into v_inv
  from public.invitations
  where token_hash = v_hash
  for update;

  if not found then
    raise exception 'INVITE_INVALID';
  end if;
  if v_inv.revoked_at is not null then
    raise exception 'INVITE_REVOKED';
  end if;
  if v_inv.used_at is not null then
    raise exception 'INVITE_ALREADY_USED';
  end if;
  if v_inv.expires_at <= now() then
    raise exception 'INVITE_EXPIRED';
  end if;

  update public.invitations
  set used_at = now(),
      used_by = v_actor
  where id = v_inv.id;

  insert into public.memberships (household_id, user_id, role, revoked_at)
  values (v_inv.household_id, v_actor, 'caregiver', null)
  on conflict (household_id, user_id) do update
    set revoked_at = null,
        updated_at = now();

  select name into v_household_name
  from public.households
  where id = v_inv.household_id;

  return jsonb_build_object(
    'household_id', v_inv.household_id,
    'household_name', v_household_name,
    'role', 'caregiver'
  );
end;
$$;

create or replace function public.revoke_member(
  p_household_id uuid,
  p_target_user_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select auth.uid());
begin
  if v_actor is null then
    raise exception 'AUTH_REQUIRED';
  end if;
  if not private.is_household_owner(p_household_id, v_actor) then
    raise exception 'ACCESS_DENIED';
  end if;

  update public.memberships
  set revoked_at = now(),
      updated_at = now()
  where household_id = p_household_id
    and user_id = p_target_user_id
    and revoked_at is null;

  if not found then
    raise exception 'MEMBER_NOT_FOUND';
  end if;

  return jsonb_build_object('status', 'revoked', 'user_id', p_target_user_id);
end;
$$;

create or replace function public.save_child(
  p_household_id uuid,
  p_alias text,
  p_birth_date date default null,
  p_timezone text default 'Europe/Madrid',
  p_child_id uuid default null,
  p_expected_version integer default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select auth.uid());
  v_child public.children%rowtype;
begin
  if v_actor is null then
    raise exception 'AUTH_REQUIRED';
  end if;
  if not private.is_household_owner(p_household_id, v_actor) then
    raise exception 'ACCESS_DENIED';
  end if;
  if p_birth_date is not null and p_birth_date > current_date then
    raise exception 'INVALID_BIRTH_DATE';
  end if;

  if p_child_id is null then
    insert into public.children (household_id, alias, birth_date, timezone)
    values (
      p_household_id,
      btrim(p_alias),
      p_birth_date,
      btrim(coalesce(nullif(p_timezone, ''), 'Europe/Madrid'))
    )
    returning * into v_child;
  else
    select * into v_child
    from public.children
    where id = p_child_id
      and household_id = p_household_id
    for update;

    if not found then
      raise exception 'CHILD_NOT_FOUND';
    end if;
    if p_expected_version is not null and v_child.version <> p_expected_version then
      raise exception 'VERSION_CONFLICT';
    end if;

    update public.children
    set alias = btrim(p_alias),
        birth_date = p_birth_date,
        timezone = btrim(coalesce(nullif(p_timezone, ''), v_child.timezone)),
        version = v_child.version + 1,
        revision = v_child.revision + 1,
        updated_at = now()
    where id = v_child.id
    returning * into v_child;
  end if;

  return jsonb_build_object(
    'id', v_child.id,
    'household_id', v_child.household_id,
    'alias', v_child.alias,
    'birth_date', v_child.birth_date,
    'timezone', v_child.timezone,
    'version', v_child.version,
    'revision', v_child.revision
  );
end;
$$;

create or replace function public.delete_household(p_household_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select auth.uid());
begin
  if v_actor is null then
    raise exception 'AUTH_REQUIRED';
  end if;
  if not private.is_household_owner(p_household_id, v_actor) then
    raise exception 'ACCESS_DENIED';
  end if;

  -- Bloqueo exclusivo de la fila del hogar y borrado en cascada
  perform 1 from public.households where id = p_household_id for update;
  delete from public.households where id = p_household_id;

  return jsonb_build_object('status', 'deleted', 'household_id', p_household_id);
end;
$$;

revoke all on function public.create_household(text, text) from public, anon;
revoke all on function public.issue_invite(uuid, integer) from public, anon;
revoke all on function public.redeem_invite(text) from public, anon;
revoke all on function public.revoke_member(uuid, uuid) from public, anon;
revoke all on function public.save_child(uuid, text, date, text, uuid, integer) from public, anon;
revoke all on function public.delete_household(uuid) from public, anon;

grant execute on function public.create_household(text, text) to authenticated;
grant execute on function public.issue_invite(uuid, integer) to authenticated;
grant execute on function public.redeem_invite(text) to authenticated;
grant execute on function public.revoke_member(uuid, uuid) to authenticated;
grant execute on function public.save_child(uuid, text, date, text, uuid, integer) to authenticated;
grant execute on function public.delete_household(uuid) to authenticated;
