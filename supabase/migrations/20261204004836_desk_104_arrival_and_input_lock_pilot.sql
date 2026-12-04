SET LOCAL lock_timeout='2s';
-- A durable, one-shot seat-detachment intent. A crash can delay confirmation, never replay the write.
alter table public.club_native_bookings add column seat_release_requested boolean not null default false;
alter function public.club_native_worker(uuid,text,jsonb) rename to club_native_worker_before_arrival;
revoke all on function public.club_native_worker_before_arrival(uuid,text,jsonb) from public,anon,authenticated,service_role;

create function public.club_native_worker(p_worker uuid,p_action text,p_data jsonb)
returns jsonb language plpgsql security definer set search_path=public as $$
declare ret jsonb; jobs jsonb; b club_native_bookings;
begin
 if p_action not in ('arrival_claim','arrival_done') then
  ret:=club_native_worker_before_arrival(p_worker,p_action,p_data);
  if p_action='sync' and ret->>'ok'='true' and p_data->>'arrival_protocol'='1' then
   -- After the real end time the historical reservation is spent regardless of an uncertain
   -- detach. Do not leave an attended guest blocked from creating future reservations.
   update club_native_bookings set status='completed',changed_at=now(),message=null
    where host_id='104' and status='review' and seat_release_requested and ends_at<=now();
   select coalesce(jsonb_agg(jsonb_build_object('id',id,'host_id',host_id,'gizmo_id',gizmo_id,
    'gizmo_user_id',gizmo_user_id,'starts_at',starts_at,'ends_at',ends_at,
    'seat_release_requested',seat_release_requested)),'[]'::jsonb) into jobs
   from club_native_bookings where host_id='104' and ((status='confirmed' and starts_at<=now() and ends_at>now())
     or (status='review' and seat_release_requested and ends_at>now()));
   ret:=ret||jsonb_build_object('arrival_jobs',jobs);
  end if;
  return ret;
 end if;
 perform 1 from club_settings where id and booking_backend='gizmo' for update;
 if not found or not exists(select from club_worker where worker_id=p_worker and lease_until>now()+interval '10 seconds') then
  raise exception 'lease_expired'; end if;
 select * into b from club_native_bookings where host_id='104' and id=(p_data->>'id')::uuid and gizmo_id=(p_data->>'gizmo_id')::integer for update;
 if not found then return jsonb_build_object('ok',false); end if;
 if p_action='arrival_done' then
  if b.status='completed' and b.seat_release_requested then return jsonb_build_object('ok',true); end if;
  update club_native_bookings set status='completed',changed_at=now(),message=null
    where id=b.id and status='review' and seat_release_requested;
  return jsonb_build_object('ok',found);
 end if;
 if b.status<>'confirmed' or b.seat_release_requested or b.starts_at>now() or b.ends_at<=now() or not exists(
  select from club_native_schedule s where s.id and s.worker_id=p_worker and s.observed_at between now()-interval '20 seconds' and now()
  and exists(select from jsonb_array_elements(s.hosts) h where h->>'host_id'=b.host_id and h->>'status' in ('busy','unavailable'))
  and exists(select from jsonb_array_elements(s.reservations) r where r->>'host_id'=b.host_id and (r->>'gizmo_id')::integer=b.gizmo_id
    and (r->>'starts_at')::timestamptz=b.starts_at and (r->>'ends_at')::timestamptz=b.ends_at)
 ) then return jsonb_build_object('ok',false); end if;
 update club_native_bookings set status='review',seat_release_requested=true,changed_at=now(),
    message='Посадка гостя: подтвердите снятие места в Gizmo' where id=b.id;
 return jsonb_build_object('ok',true);
end $$;
revoke all on function public.club_native_worker(uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.club_native_worker(uuid,text,jsonb) to service_role;
-- Opt-in worker advertises the capability only for one configured test computer.
alter table public.club_commands drop constraint club_commands_kind_check;
alter table public.club_commands add constraint club_commands_kind_check
  check(kind in ('profile_edit','logout','password_request','lock','topup','session_lock','session_unlock'));
alter function public.club_command(bigint,text,jsonb,uuid) rename to club_command_before_input_lock;
revoke all on function public.club_command_before_input_lock(bigint,text,jsonb,uuid) from public,anon,authenticated,service_role;

create function public.club_command(p_user bigint,p_kind text,p_payload jsonb,p_request uuid)
returns uuid language plpgsql security definer set search_path=public as $$
declare gid integer; current_session jsonb; cid uuid;
begin
 if p_kind not in ('session_lock','session_unlock') then
  return club_command_before_input_lock(p_user,p_kind,p_payload,p_request);
 end if;
 perform pg_advisory_xact_lock(p_user);
 select gizmo_user_id into gid from profiles where telegram_id=p_user;
 if gid is null then raise exception 'Профиль не найден'; end if;
 if p_request is not null then
  select id into cid from club_commands where telegram_id=p_user and request_id=p_request;
  if found then return cid; end if;
 end if;
 select data->'session' into current_session from club_accounts
  where telegram_id=p_user and gizmo_user_id=gid and updated_at>now()-interval '30 seconds';
 if current_session->>'host_id' is distinct from '104' or current_session->>'key' is null or current_session->>'key' is distinct from p_payload->>'session_key'
    or current_session->>'guest_input_lock' is distinct from (case p_kind when 'session_lock' then 'unlocked' else 'locked' end)
 then raise exception 'Состояние ПК изменилось. Обновите профиль'; end if;
 update club_commands set status='rejected',message='Команда устарела',updated_at=now(),payload='{}'
  where telegram_id=p_user and kind in ('session_lock','session_unlock') and status='queued'
   and created_at<now()-interval '45 seconds';
 if exists(select from club_commands where telegram_id=p_user and kind in ('session_lock','session_unlock','lock','logout')
           and status in ('queued','running')) then raise exception 'Предыдущий запрос ещё обрабатывается'; end if;
 if (select count(*) from club_commands where telegram_id=p_user and kind in ('session_lock','session_unlock')
     and created_at>now()-interval '1 minute')>=4 then raise exception 'Слишком много попыток. Попробуйте через минуту'; end if;
 insert into club_commands(telegram_id,gizmo_user_id,kind,payload,request_id,status)
  values(p_user,gid,p_kind,current_session,p_request,'queued') returning id into cid;
 return cid;
end $$;
revoke all on function public.club_command(bigint,text,jsonb,uuid) from public,anon,authenticated;
grant execute on function public.club_command(bigint,text,jsonb,uuid) to service_role;
notify pgrst,'reload schema';
