-- Siestica · Pruebas SQL de la matriz de avisos T12 (docs/08-avisos.md)
-- Verifica: 3 etapas (prepare/due/followup), reprogramación conservando sent,
-- cancelación al iniciar siesta, cambio a BED_TIME, reserva única y revocación.
-- Se ejecuta dentro de BEGIN ... ROLLBACK sin dejar datos de ensayo.

begin;

do $$
declare
  v_a1 uuid := '44444444-4444-4444-8444-444444444444';
  v_a2 uuid := '55555555-5555-4555-8555-555555555555';
  v_res jsonb;
  v_household uuid;
  v_child uuid;
  v_invite text;
  v_wake_id uuid;
  v_dev_a1 uuid;
  v_dev_a2 uuid;
  v_t timestamptz := now() + interval '2 hours';
  v_pending integer;
  v_sent integer;
  v_due_prepare timestamptz;
  v_due_main timestamptz;
  v_claim_count integer;
begin
  insert into auth.users (id, email, aud, role, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  values
    (v_a1, 't12-a1@ejemplo.invalid', 'authenticated', 'authenticated', '{}'::jsonb, '{}'::jsonb, now(), now()),
    (v_a2, 't12-a2@ejemplo.invalid', 'authenticated', 'authenticated', '{}'::jsonb, '{}'::jsonb, now(), now());

  -- A1 crea hogar, niño, despertar y registra dispositivo con avisos habilitados
  perform set_config('request.jwt.claim.sub', v_a1::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  execute 'set local role authenticated';

  v_res := public.create_household('Hogar T12', 'Europe/Madrid');
  v_household := (v_res->>'household_id')::uuid;
  v_res := public.save_child(v_household, 'Luna', null, 'Europe/Madrid');
  v_child := (v_res->>'id')::uuid;

  v_res := public.issue_invite(v_household, 24);
  v_invite := v_res->>'code';

  v_res := public.register_device('https://push.ejemplo.invalid/dev-a1', 'p256dh-clave-a1', 'auth-secreto-a1');
  v_dev_a1 := (v_res->>'device_id')::uuid;
  perform public.set_reminders(v_dev_a1, v_child, true, 30::smallint, 30::smallint, false);

  -- A2 se une y registra su dispositivo
  perform set_config('request.jwt.claim.sub', v_a2::text, true);
  perform public.redeem_invite(v_invite);
  v_res := public.register_device('https://push.ejemplo.invalid/dev-a2', 'p256dh-clave-a2', 'auth-secreto-a2');
  v_dev_a2 := (v_res->>'device_id')::uuid;
  perform public.set_reminders(v_dev_a2, v_child, true, 30::smallint, 30::smallint, false);

  -- A1 registra despertar (ancla) y publica previsión NAP para T = now + 2h
  perform set_config('request.jwt.claim.sub', v_a1::text, true);
  v_res := public.apply_event(
    'bbbb0000-0000-4000-8000-000000000001'::uuid,
    'hash-t12-wake',
    v_child,
    'instant',
    now() - interval '30 minutes',
    current_date,
    'Europe/Madrid',
    60::smallint,
    'WOKE_UP'
  );
  v_wake_id := (v_res->>'event_id')::uuid;

  v_res := public.publish_forecast(
    v_child, v_wake_id, (v_res->>'child_revision')::bigint, 'v0.2-fase5', 'NAP', v_t
  );
  if v_res->>'status' <> 'ACCEPTED' then
    raise exception 'T12 FALLO: previsión no aceptada: %', v_res;
  end if;

  -- Caso 1: 3 etapas pendientes por cada uno de los 2 dispositivos = 6 filas pending
  execute 'reset role';
  select count(*) into v_pending from private.deliveries where child_id = v_child and status = 'pending';
  if v_pending <> 6 then
    raise exception 'T12 FALLO caso 1: esperadas 6 entregas pending, obtenidas %', v_pending;
  end if;

  -- Caso 2: marcar prepare de A1 como sent, mover T +20 min -> prepare sigue sent, due/followup se actualizan
  update private.deliveries
  set status = 'sent'
  where device_id = v_dev_a1 and anchor_id = v_wake_id and stage = 'prepare';

  execute 'set local role authenticated';
  perform set_config('request.jwt.claim.sub', v_a1::text, true);
  v_res := public.publish_forecast(
    v_child, v_wake_id, 3, 'v0.2-fase5', 'NAP', v_t + interval '20 minutes'
  );

  execute 'reset role';
  select count(*) into v_sent from private.deliveries where device_id = v_dev_a1 and stage = 'prepare' and status = 'sent';
  select due_at into v_due_main from private.deliveries where device_id = v_dev_a1 and stage = 'due';
  if v_sent <> 1 or v_due_main <> v_t + interval '20 minutes' then
    raise exception 'T12 FALLO caso 2: reprogramación no conservó sent o no movió due';
  end if;

  -- Caso 3: dos ejecuciones concurrentes de claim_due_deliveries solo reservan una vez
  select count(*) into v_claim_count from private.claim_due_deliveries(10, v_t + interval '25 minutes');
  if v_claim_count = 0 then
    raise exception 'T12 FALLO caso 3: primera reserva no devolvió entregas vencidas';
  end if;
  select count(*) into v_claim_count from private.claim_due_deliveries(10, v_t + interval '25 minutes');
  if v_claim_count <> 0 then
    raise exception 'T12 FALLO caso 3: segunda reserva duplicó entregas ya alquiladas (%)', v_claim_count;
  end if;

  -- Caso 4: revocar a A2 cancela inmediatamente sus entregas pendientes
  execute 'set local role authenticated';
  perform set_config('request.jwt.claim.sub', v_a1::text, true);
  perform public.revoke_member(v_household, v_a2);

  execute 'reset role';
  select count(*) into v_pending from private.deliveries where device_id = v_dev_a2 and status = 'pending';
  if v_pending <> 0 then
    raise exception 'T12 FALLO caso 4: A2 revocado aún tiene % entregas pending', v_pending;
  end if;

  -- Caso 5: previsión pasa a BED_TIME -> cancela pendientes restantes de A1
  execute 'set local role authenticated';
  perform set_config('request.jwt.claim.sub', v_a1::text, true);
  v_res := public.publish_forecast(
    v_child, v_wake_id, 4, 'v0.2-fase5', 'BED_TIME', v_t + interval '1 hour'
  );

  execute 'reset role';
  select count(*) into v_pending from private.deliveries where child_id = v_child and status = 'pending';
  if v_pending <> 0 then
    raise exception 'T12 FALLO caso 5: cambio a BED_TIME dejó % entregas pending', v_pending;
  end if;

  -- Caso 6: nueva previsión NAP y luego iniciar siesta -> cancela todas las pendientes
  execute 'set local role authenticated';
  perform set_config('request.jwt.claim.sub', v_a1::text, true);
  perform public.publish_forecast(v_child, v_wake_id, 5, 'v0.2-fase5', 'NAP', v_t + interval '30 minutes');
  perform public.apply_event(
    'bbbb0000-0000-4000-8000-000000000002'::uuid,
    'hash-t12-start',
    v_child,
    'start',
    now(),
    current_date
  );

  execute 'reset role';
  select count(*) into v_pending from private.deliveries where child_id = v_child and status = 'pending';
  if v_pending <> 0 then
    raise exception 'T12 FALLO caso 6: iniciar siesta dejó % entregas pending', v_pending;
  end if;
end;
$$;

select 'PASS: matriz de avisos T12 superada en Supabase' as resultado;

rollback;
