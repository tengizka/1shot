-- Restore instant login through the existing Desk controller while scheduled bookings stay in Gizmo.
CREATE OR REPLACE FUNCTION public.club_native_guard_legacy()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
declare backend text; schedule jsonb;
begin
 select booking_backend into backend from club_settings where id for update;
 if backend='desk' then return new; end if;
 if backend='gizmo' and tg_table_name='club_bookings' then
  if new.instant and not new.for_friend and new.mode='arrival'
    and ((new.admin_created and new.telegram_id is null)
      or (not new.admin_created and new.telegram_id is not null))
    and new.protocol=2 and new.gizmo_user_id>0
    and club_native_hall_pc(new.host_id) then
   schedule:=club_native_public_schedule();
   if (schedule->>'ready')::boolean is distinct from true then
    raise exception 'Не удалось проверить расписание клуба';
   end if;
   if not exists(select from jsonb_array_elements(schedule->'hosts') h
      where h->>'host_id'=new.host_id and h->>'status'='free') then
    raise exception 'ПК сейчас недоступен. Выберите другой компьютер';
   end if;
   if exists(select from jsonb_array_elements(schedule->'reservations') r
      where r->>'host_id'=new.host_id and (r->>'starts_at')::timestamptz<new.ends_at
       and (r->>'ends_at')::timestamptz>new.starts_at) then
    raise exception 'На этот ПК скоро бронь. Выберите другой компьютер';
   end if;
   return new;
  end if;
 end if;
 raise exception 'Брони оформляются в Gizmo. Обновите приложение или обратитесь к администратору';
end $function$;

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
    where status='review' and seat_release_requested and ends_at<=now();
   select coalesce(jsonb_agg(jsonb_build_object('id',id,'host_id',host_id,'gizmo_id',gizmo_id,
    'gizmo_user_id',gizmo_user_id,'starts_at',starts_at,'ends_at',ends_at,
    'seat_release_requested',seat_release_requested)),'[]'::jsonb) into jobs
   from club_native_bookings where (status='confirmed' and starts_at<=now() and ends_at>now())
     or (status='review' and seat_release_requested and ends_at>now());
   ret:=ret||jsonb_build_object('arrival_jobs',jobs);
  end if;
  return ret;
 end if;
 perform 1 from club_settings where id and booking_backend='gizmo' for update;
 if not found or not exists(select from club_worker where worker_id=p_worker and lease_until>now()+interval '10 seconds') then
  raise exception 'lease_expired'; end if;
 select * into b from club_native_bookings where id=(p_data->>'id')::uuid and gizmo_id=(p_data->>'gizmo_id')::integer for update;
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
