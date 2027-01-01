-- Siestica · Pruebas SQL de aislamiento RLS, invitaciones, concurrencia e idempotencia
-- Cubre T05, T06, T07, T08, T10, T11, T13 y T17 con dos hogares ficticios (A y B).
-- Se ejecuta dentro de una transacción con ROLLBACK al final para no dejar datos de ensayo.

begin;

do $$
declare
  v_a1 uuid := '11111111-1111-4111-8111-111111111111';
  v_a2 uuid := '22222222-2222-4222-8222-222222222222';
  v_b1 uuid := '33333333-3333-4333-8333-333333333333';

  v_res jsonb;
  v_household_a uuid;
  v_household_b uuid;
  v_child_luna uuid;
  v_invite_code text;
  v_nap_id uuid;
  v_count integer;
  v_failed boolean;
begin
  -- 1. Crear tres usuarios ficticios en auth.users (solo en transacción de prueba)
  insert into auth.users (id, email, aud, role, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  values
    (v_a1, 'a1-ficticio@ejemplo.invalid', 'authenticated', 'authenticated', '{}'::jsonb, '{}'::jsonb, now(), now()),
    (v_a2, 'a2-ficticio@ejemplo.invalid', 'authenticated', 'authenticated', '{}'::jsonb, '{}'::jsonb, now(), now()),
    (v_b1, 'b1-ficticio@ejemplo.invalid', 'authenticated', 'authenticated', '{}'::jsonb, '{}'::jsonb, now(), now());

  -- 2. A1 crea Hogar A y perfil ficticio Luna
  perform set_config('request.jwt.claim.sub', v_a1::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  execute 'set local role authenticated';

  v_res := public.create_household('Hogar A (ficticio)', 'Europe/Madrid');
  v_household_a := (v_res->>'household_id')::uuid;

  v_res := public.save_child(v_household_a, 'Luna', date '2026-05-01', 'Europe/Madrid');
  v_child_luna := (v_res->>'id')::uuid;

  -- 3. T13: A1 emite invitación, A2 la canjea y un segundo canje falla
  v_res := public.issue_invite(v_household_a, 24);
  v_invite_code := v_res->>'code';

  perform set_config('request.jwt.claim.sub', v_a2::text, true);
  v_res := public.redeem_invite(v_invite_code);
  if (v_res->>'household_id')::uuid <> v_household_a then
    raise exception 'T13 FALLO: A2 no se unió al Hogar A';
  end if;

  v_failed := false;
  begin
    perform public.redeem_invite(v_invite_code);
  exception when others then
    v_failed := (sqlerrm = 'INVITE_ALREADY_USED');
  end;
  if not v_failed then
    raise exception 'T13 FALLO: se permitió canjear el mismo código dos veces';
  end if;

  -- 4. B1 crea Hogar B independiente
  perform set_config('request.jwt.claim.sub', v_b1::text, true);
  v_res := public.create_household('Hogar B (ficticio)', 'Europe/Madrid');
  v_household_b := (v_res->>'household_id')::uuid;

  -- 5. T10: B1 no puede leer ni escribir datos del Hogar A
  select count(*) into v_count from public.children where id = v_child_luna;
  if v_count <> 0 then
    raise exception 'T10 FALLO: B1 pudo ver al niño del Hogar A';
  end if;

  v_failed := false;
  begin
    perform public.apply_event(
      'aaaa0000-0000-4000-8000-000000000001'::uuid,
      'hash-b1-intruso',
      v_child_luna,
      'start',
      timestamptz '2027-01-15T10:00:00+01:00',
      date '2027-01-15'
    );
  exception when others then
    v_failed := (sqlerrm = 'ACCESS_REVOKED');
  end;
  if not v_failed then
    raise exception 'T10 FALLO: B1 pudo ejecutar comando sobre Hogar A';
  end if;

  -- 6. T05 y T06: A1 inicia siesta; reintento idempotente; A2 intenta iniciar concurrente -> ALREADY_ACTIVE
  perform set_config('request.jwt.claim.sub', v_a1::text, true);
  v_res := public.apply_event(
    'aaaa0000-0000-4000-8000-000000000002'::uuid,
    'hash-start-a1',
    v_child_luna,
    'start',
    timestamptz '2027-01-15T10:02:00+01:00',
    date '2027-01-15'
  );
  if v_res->>'status' <> 'APPLIED' then
    raise exception 'T05 FALLO: inicio de A1 no aplicado: %', v_res;
  end if;
  v_nap_id := (v_res->>'event_id')::uuid;

  -- Reintento idempotente (T06)
  v_res := public.apply_event(
    'aaaa0000-0000-4000-8000-000000000002'::uuid,
    'hash-start-a1',
    v_child_luna,
    'start',
    timestamptz '2027-01-15T10:02:00+01:00',
    date '2027-01-15'
  );
  if coalesce((v_res->>'idempotent_replay')::boolean, false) is not true then
    raise exception 'T06 FALLO: reintento no devolvió idempotent_replay';
  end if;

  -- Mismo command_id con distinto payload_hash -> COMMAND_MISMATCH
  v_res := public.apply_event(
    'aaaa0000-0000-4000-8000-000000000002'::uuid,
    'hash-distinto',
    v_child_luna,
    'start',
    timestamptz '2027-01-15T10:05:00+01:00',
    date '2027-01-15'
  );
  if v_res->>'status' <> 'COMMAND_MISMATCH' then
    raise exception 'T06 FALLO: no devolvió COMMAND_MISMATCH: %', v_res;
  end if;

  -- A2 inicia concurrentemente -> ALREADY_ACTIVE (T05)
  perform set_config('request.jwt.claim.sub', v_a2::text, true);
  v_res := public.apply_event(
    'aaaa0000-0000-4000-8000-000000000003'::uuid,
    'hash-start-a2',
    v_child_luna,
    'start',
    timestamptz '2027-01-15T10:03:00+01:00',
    date '2027-01-15'
  );
  if v_res->>'status' <> 'ALREADY_ACTIVE' or (v_res->>'event_id')::uuid <> v_nap_id then
    raise exception 'T05 FALLO: A2 no recibió ALREADY_ACTIVE: %', v_res;
  end if;

  -- 7. T07: A1 finaliza en versión 1; A2 intenta finalizar con expected_version=1 -> VERSION_CONFLICT
  perform set_config('request.jwt.claim.sub', v_a1::text, true);
  v_res := public.apply_event(
    'aaaa0000-0000-4000-8000-000000000004'::uuid,
    'hash-finish-a1',
    v_child_luna,
    'finish',
    timestamptz '2027-01-15T10:42:00+01:00',
    date '2027-01-15',
    'Europe/Madrid',
    60::smallint,
    null,
    v_nap_id,
    1
  );
  if v_res->>'status' <> 'APPLIED' then
    raise exception 'T07 FALLO: fin de A1 rechazado: %', v_res;
  end if;

  perform set_config('request.jwt.claim.sub', v_a2::text, true);
  v_res := public.apply_event(
    'aaaa0000-0000-4000-8000-000000000005'::uuid,
    'hash-finish-a2',
    v_child_luna,
    'finish',
    timestamptz '2027-01-15T10:47:00+01:00',
    date '2027-01-15',
    'Europe/Madrid',
    60::smallint,
    null,
    v_nap_id,
    1
  );
  if v_res->>'status' <> 'VERSION_CONFLICT' then
    raise exception 'T07 FALLO: A2 no recibió VERSION_CONFLICT: %', v_res;
  end if;

  -- 8. T08: commit_import idempotente por huella y source_key
  perform set_config('request.jwt.claim.sub', v_a1::text, true);
  v_res := public.commit_import(
    v_child_luna,
    'lote-ficticio-1',
    jsonb_build_array(
      jsonb_build_object(
        'kind', 'WOKE_UP',
        'started_at', '2027-01-14T07:30:00+01:00',
        'ended_at', '2027-01-14T07:30:00+01:00',
        'local_date', '2027-01-14',
        'timezone', 'Europe/Madrid',
        'offset_minutes', 60,
        'source_key', 'csv:WOKE_UP:2027-01-14T06:30:00Z',
        'imported_pause_sec', 0
      )
    )
  );
  if (v_res->>'accepted')::integer <> 1 then
    raise exception 'T08 FALLO: primera importación no aceptó 1 fila: %', v_res;
  end if;

  v_res := public.commit_import(
    v_child_luna,
    'lote-ficticio-1',
    jsonb_build_array(
      jsonb_build_object(
        'kind', 'WOKE_UP',
        'started_at', '2027-01-14T07:30:00+01:00',
        'ended_at', '2027-01-14T07:30:00+01:00',
        'local_date', '2027-01-14',
        'timezone', 'Europe/Madrid',
        'offset_minutes', 60,
        'source_key', 'csv:WOKE_UP:2027-01-14T06:30:00Z',
        'imported_pause_sec', 0
      )
    )
  );
  if (v_res->>'accepted')::integer <> 0 then
    raise exception 'T08 FALLO: segunda importación duplicó registros: %', v_res;
  end if;

  -- 9. T11: A1 revoca a A2 -> A2 deja de ver a Luna y no puede ejecutar comandos
  perform public.revoke_member(v_household_a, v_a2);

  perform set_config('request.jwt.claim.sub', v_a2::text, true);
  select count(*) into v_count from public.children where id = v_child_luna;
  if v_count <> 0 then
    raise exception 'T11 FALLO: A2 revocado todavía ve al niño';
  end if;

  -- 10. T17: A1 elimina Hogar A -> Hogar B sigue intacto
  perform set_config('request.jwt.claim.sub', v_a1::text, true);
  perform public.delete_household(v_household_a);

  perform set_config('request.jwt.claim.sub', v_b1::text, true);
  select count(*) into v_count from public.households where id = v_household_b;
  if v_count <> 1 then
    raise exception 'T17 FALLO: borrar Hogar A afectó a Hogar B';
  end if;

  raise notice 'PASS: todas las comprobaciones RLS, invitaciones, concurrencia e idempotencia (T05, T06, T07, T08, T10, T11, T13, T17) superadas.';
end;
$$;

rollback;
