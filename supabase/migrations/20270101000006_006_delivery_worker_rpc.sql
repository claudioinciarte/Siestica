-- Siestica · Migración 006
-- RPC exclusivas de service_role para que la Edge Function dispatch-nap-reminders
-- reserve lotes vencidos y marque entregas sent/failed (inhabilitando suscripciones 404/410).
-- Referencias: docs/08-avisos.md.

create or replace function public.worker_claim_due_deliveries(p_limit integer default 20)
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
language sql
security definer
set search_path = ''
as $$
  select * from private.claim_due_deliveries(p_limit, now());
$$;

create or replace function public.worker_complete_delivery(
  p_delivery_id uuid,
  p_status text,
  p_disable_device boolean default false
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_device_id uuid;
begin
  if p_status not in ('sent', 'failed', 'expired', 'cancelled') then
    raise exception 'INVALID_DELIVERY_STATUS';
  end if;

  update private.deliveries
  set status = p_status,
      lease_until = null,
      updated_at = now()
  where id = p_delivery_id
  returning device_id into v_device_id;

  if p_disable_device and v_device_id is not null then
    update private.devices
    set enabled = false, updated_at = now()
    where id = v_device_id;

    update private.deliveries
    set status = 'cancelled', updated_at = now()
    where device_id = v_device_id
      and status = 'pending';
  end if;
end;
$$;

-- Revocar de todos los roles públicos/autenticados: solo service_role puede invocarlas
revoke all on function public.worker_claim_due_deliveries(integer) from public, anon, authenticated;
revoke all on function public.worker_complete_delivery(uuid, text, boolean) from public, anon, authenticated;

grant execute on function public.worker_claim_due_deliveries(integer) to service_role;
grant execute on function public.worker_complete_delivery(uuid, text, boolean) to service_role;
