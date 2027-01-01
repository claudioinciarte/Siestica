-- T14/T17: ejecutar únicamente en una base de ensayo con migraciones 001–008.
begin;
do $$
declare a uuid:=gen_random_uuid(); b uuid:=gen_random_uuid(); h uuid; c uuid; h2 uuid; x jsonb; backup jsonb; n integer;
begin
  insert into auth.users(id,email,aud,role,raw_app_meta_data,raw_user_meta_data,created_at,updated_at) values
   (a,'a-'||a||'@example.invalid','authenticated','authenticated','{}','{}',now(),now()),
   (b,'b-'||b||'@example.invalid','authenticated','authenticated','{}','{}',now(),now());
  perform set_config('request.jwt.claim.sub',a::text,true); perform set_config('request.jwt.claim.role','authenticated',true); execute 'set local role authenticated';
  h := (public.create_household('Ensayo A','Europe/Madrid')->>'household_id')::uuid;
  c := (public.save_child(h,'Ejemplo',null,'Europe/Madrid')->>'id')::uuid;
  x := public.apply_event(gen_random_uuid(),'fixture',c,'upsert','2027-01-15T10:00:00+01:00','2027-01-15','Europe/Madrid',60::smallint,'NAP',null,null,'2027-01-15T11:00:00+01:00','ensayo','[{"started_at":"2027-01-15T10:20:00+01:00","ended_at":"2027-01-15T10:25:00+01:00"}]');
  if x->>'status' <> 'APPLIED' then raise exception 'Fixture failed'; end if;
  backup := public.export_household(h);
  h2 := (public.restore_household(backup)->>'household_id')::uuid;
  x := public.restore_household(backup);
  if x->>'status' <> 'ALREADY_RESTORED' or (x->>'household_id')::uuid <> h2 then raise exception 'Rollback/idempotence failed'; end if;
  select count(*) into n from public.events e join public.children c on c.id=e.child_id where c.household_id=h2;
  if n <> 1 then raise exception 'Event count incorrect'; end if;
  select count(*) into n from public.pauses p join public.children c on c.id=p.child_id where c.household_id=h2 and extract(epoch from p.ended_at-p.started_at)=300;
  if n<>1 then raise exception 'Pause incorrect'; end if;
  perform set_config('request.jwt.claim.sub',b::text,true);
  begin perform public.export_household(h); raise exception 'Unauthorized export'; exception when others then if sqlerrm<>'ACCESS_DENIED' then raise; end if; end;
  begin perform public.delete_household(h); raise exception 'Unauthorized deletion'; exception when others then if sqlerrm<>'ACCESS_DENIED' then raise; end if; end;
  perform set_config('request.jwt.claim.sub',a::text,true);
  perform public.delete_household(h2);
  begin perform public.restore_household(backup); raise exception 'Deleted backup restored'; exception when others then if sqlerrm<>'BACKUP_ALREADY_USED' then raise; end if; end;
  raise notice 'PASS T14/T17';
end $$;
rollback;
