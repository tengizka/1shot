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
  if new.instant and not new.admin_created and not new.for_friend and new.mode='arrival'
    and new.protocol=2 and new.telegram_id is not null and new.gizmo_user_id>0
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

CREATE OR REPLACE FUNCTION public.club_create_v2(p_user bigint, p_host text, p_mode text, p_kind text, p_start timestamp with time zone, p_end timestamp with time zone, p_request uuid, p_friend boolean)
 RETURNS club_bookings
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare b club_bookings; gid integer; backend text;
begin
 perform pg_advisory_xact_lock(15837812);
 if not exists(select 1 from club_settings where enabled and flow_version=2) or not exists(select 1 from club_worker where protocol>=2 and lease_until>now()) then raise exception 'Обновлённая панель клуба пока не готова'; end if;
 select * into b from club_bookings where telegram_id=p_user and client_request_id=p_request;
 if found then
  if b.instant then
   if p_mode is distinct from 'instant' or b.host_id is distinct from p_host
      or not exists(select from profiles where telegram_id=p_user and gizmo_user_id=b.gizmo_user_id) then
    raise exception 'Этот запрос уже использован';
   end if;
   delete from club_events where booking_id=b.id and kind='created';
  end if;
  return b;
 end if;
 if p_friend then raise exception 'Бронирование для друга больше недоступно'; end if;
 if p_mode not in ('arrival','scheduled','instant') or p_mode='instant' and p_friend then raise exception 'Некорректный режим входа'; end if;
 if p_mode='instant' then
  select booking_backend into backend from club_settings where id for update;
  if backend='gizmo' then
   if p_friend is distinct from false or p_request is null or p_host is null or not club_native_hall_pc(p_host) then
    raise exception 'Выберите свободный компьютер';
   end if;
   select gizmo_user_id into gid from profiles where telegram_id=p_user for share;
   if gid is null or gid<=0 then raise exception 'Войдите в аккаунт клуба'; end if;
   if not exists(select from hosts_cache where host_id=p_host and status='free'
      and updated_at between now()-interval '30 seconds' and now()+interval '30 seconds') then
    raise exception 'ПК сейчас недоступен. Выберите другой компьютер';
   end if;
   if exists(select from club_bookings where (host_id=p_host or gizmo_user_id=gid)
      and status not in ('cancelled','expired','completed')
      and (not instant or hold_until>now() or status in ('in_session','attention'))) then
    raise exception 'Уже есть активная заявка или игровая сессия';
   end if;
   insert into club_bookings(telegram_id,gizmo_user_id,host_id,mode,duration_kind,starts_at,ends_at,
     hold_until,client_request_id,protocol,instant)
   values(p_user,gid,p_host,'arrival','hour',now(),now()+interval '1 hour',now()+interval '5 minutes',
     p_request,2,true) returning * into b;
   return b;
  end if;
 end if;
 if p_mode='scheduled' then
  if p_start is null or extract(minute from p_start at time zone 'Europe/Moscow')::integer%5<>0 or extract(second from p_start)<>0 then raise exception 'Выберите время с шагом 5 минут'; end if;
  p_kind:='range';p_end:=p_start+interval '30 minutes';
 end if;
 b:=club_create_booking(p_user,p_host,case when p_mode='instant' then 'arrival' else p_mode end,p_kind,p_start,p_end,p_request);
 update club_bookings set protocol=2,for_friend=p_friend,instant=(p_mode='instant'),hold_until=case when p_mode='instant' then starts_at+interval '5 minutes' else hold_until end where id=b.id returning * into b;
 if b.instant then delete from club_events where booking_id=b.id and kind='created'; end if;
 return b;
end $function$;

CREATE OR REPLACE FUNCTION public.club_native_create(p_user bigint, p_id uuid, p_host text, p_start timestamp with time zone, p_end timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
 gid integer;
 booking club_native_bookings;
 schedule jsonb;
 host jsonb;
 backend text;
begin
 -- Serialize our submissions and worker snapshot replacement. Gizmo itself still owns manual writes.
 select booking_backend into backend from club_settings where id for update;
 select gizmo_user_id into gid from profiles where telegram_id=p_user for share;
 if gid is null or gid<=0 then raise exception 'Войдите в аккаунт клуба'; end if;
 select * into booking from club_native_bookings where id=p_id;
 if found then
  if booking.telegram_id<>p_user or booking.gizmo_user_id<>gid or booking.host_id is distinct from p_host
     or booking.starts_at is distinct from p_start or booking.ends_at is distinct from p_end then
   raise exception 'Этот запрос уже использован';
  end if;
  return jsonb_build_object('id',booking.id,'status',booking.status);
 end if;
 if backend<>'gizmo' then raise exception 'Новые брони временно недоступны'; end if;
 if p_id is null or p_host is null or not club_native_hall_pc(p_host) or p_start is null or p_end is null
    or p_start<=now()+interval '1 minute' or p_start>now()+interval '24 hours'
    or p_end<p_start+interval '30 minutes' or p_end>p_start+interval '6 hours'
    or extract(second from p_start)<>0 or extract(minute from p_start)::integer%5<>0
    or extract(second from p_end)<>0 then
  raise exception 'Выберите начало в ближайшие 24 часа и длительность от 30 минут до 6 часов';
 end if;
 schedule:=club_native_public_schedule();
 if not (schedule->>'ready')::boolean then raise exception 'Не удалось проверить расписание клуба'; end if;
 select h into host from jsonb_array_elements(schedule->'hosts') h where h->>'host_id'=p_host;
 if host->>'status'='busy' then
  raise exception 'ПК сейчас занят. Выберите другой компьютер';
 end if;
 if host->>'status' is distinct from 'free' then
  raise exception 'ПК недоступен на выбранное время';
 end if;
 if exists(select from club_bookings where host_id=p_host and instant
    and (status='in_session' or status in ('requested','waiting','checkin_pending') and hold_until>now())) then
  raise exception 'На этом ПК сейчас начинают игру. Выберите другой компьютер';
 end if;
 if exists(select from club_native_bookings where gizmo_user_id=gid
   and status in ('queued','creating','confirmed','cancel_queued','cancelling','review')
   and (status<>'queued' or created_at>now()-interval '2 minutes')
   and (ends_at>now() or status='review')) then
  raise exception 'У вас уже есть бронь. Откройте «Мои брони»';
 end if;
 if exists(select from jsonb_array_elements(schedule->'reservations') r where r->>'host_id'=p_host
   and (r->>'starts_at')::timestamptz<p_end and (r->>'ends_at')::timestamptz>p_start) then
  raise exception 'Время уже занято. Выберите другой ПК или интервал';
 end if;
 insert into club_native_bookings(id,telegram_id,gizmo_user_id,host_id,starts_at,ends_at)
 values(p_id,p_user,gid,p_host,p_start,p_end) returning * into booking;
 return jsonb_build_object('id',booking.id,'status',booking.status);
end $function$;

CREATE OR REPLACE FUNCTION public.club_worker_transition(p_worker uuid, p_id uuid, p_from text, p_to text, p_message text, p_hash text DEFAULT NULL::text, p_code_expiry timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare pending_host text; pending_end timestamptz; schedule jsonb; backend text;
begin
 if not exists(select 1 from club_worker where worker_id=p_worker and lease_until>now()) then return false; end if;
 if p_to not in ('waiting','holding','checkin_pending','in_session','attention','cancelled','expired','completed') then return false; end if;
 if p_to='checkin_pending' then
  select host_id,ends_at into pending_host,pending_end from club_bookings
   where id=p_id and status=p_from and instant;
  if found then
   select booking_backend into backend from club_settings where id for update;
   if backend='drain' then raise exception 'Вход на ПК временно недоступен'; end if;
   if backend='gizmo' then
    schedule:=club_native_public_schedule();
    if (schedule->>'ready')::boolean is distinct from true
       or not exists(select from jsonb_array_elements(schedule->'hosts') h
        where h->>'host_id'=pending_host and h->>'status'='free')
       or exists(select from jsonb_array_elements(schedule->'reservations') r
        where r->>'host_id'=pending_host and (r->>'starts_at')::timestamptz<pending_end) then
     raise exception 'Расписание изменилось. Выберите другой компьютер';
    end if;
   end if;
  end if;
 end if;
 update club_bookings set status=p_to,message=left(p_message,500),code_hash=p_hash,code_expires_at=p_code_expiry,code_attempts=case when p_hash is not null then 0 else code_attempts end,updated_at=now()
 where id=p_id and status=p_from;
 if not found then return false; end if;
 if p_to in ('attention','waiting') and p_to<>p_from then insert into club_events(booking_id,kind) values(p_id,p_to); end if;
 return true;
end $function$;

CREATE OR REPLACE FUNCTION public.club_native_public_schedule()
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
 select coalesce((
  select jsonb_build_object('ready',true,'server_time',now(),
    'instant_login',w.protocol>=2 and exists(select from club_settings where id and enabled and flow_version=2 and booking_backend='gizmo'),
    'valid_for_ms',
    greatest(0, floor(extract(epoch from least(s.observed_at+interval '30 seconds',w.lease_until)-now())*1000)),
    'hosts',coalesce((select jsonb_agg(jsonb_build_object(
     'host_id',h->'host_id','status',h->'status','free_at',h->'free_at'))
     from jsonb_array_elements(s.hosts) h where club_native_hall_pc(h->>'host_id')),'[]'::jsonb),'reservations',coalesce((
     select jsonb_agg(jsonb_build_object('host_id',r->'host_id','starts_at',r->'starts_at','ends_at',r->'ends_at'))
     from jsonb_array_elements(s.reservations) r
     where club_native_hall_pc(r->>'host_id') and (r->>'ends_at')::timestamptz>now()
       and (r->>'starts_at')::timestamptz<now()+interval '30 hours'
    ),'[]'::jsonb) || coalesce((
     select jsonb_agg(jsonb_build_object('host_id',b.host_id,'starts_at',b.starts_at,'ends_at',b.ends_at))
     from club_native_bookings b
     where b.status in ('queued','creating','confirmed','cancel_queued','cancelling','review') and b.ends_at>now()
       and (b.status<>'queued' or b.created_at>now()-interval '2 minutes')
    ),'[]'::jsonb))
  from club_native_schedule s join club_worker w on w.worker_id=s.worker_id
  where s.id and w.lease_until>now() and s.observed_at>now()-interval '30 seconds'
 ),jsonb_build_object('ready',false,'server_time',now(),'valid_for_ms',0,'hosts','[]'::jsonb,'reservations','[]'::jsonb));
$function$;
