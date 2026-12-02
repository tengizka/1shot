-- Never treat an estimated session end as availability for a new booking.
create or replace function public.club_native_create(p_user bigint,p_id uuid,p_host text,p_start timestamptz,p_end timestamptz)
 returns jsonb language plpgsql security definer set search_path=public as $$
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
end $$;
