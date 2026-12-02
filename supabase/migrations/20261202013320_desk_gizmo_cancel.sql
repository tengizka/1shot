CREATE OR REPLACE FUNCTION public.club_native_worker(p_worker uuid, p_action text, p_data jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
 backend text;
 booking club_native_bookings;
 next_status text;
 observed timestamptz;
 changed jsonb;
begin
 select booking_backend into backend from club_settings where id for update;
 if not exists(select from club_worker where worker_id=p_worker and lease_until>now()) then raise exception 'lease_expired'; end if;
 if backend='desk' then return jsonb_build_object('enabled',false); end if;
 if p_action='mode' then return jsonb_build_object('enabled',true); end if;
 if p_action='desk_cancel' then
  select b.* into booking from club_native_bookings b
   where b.gizmo_id=(p_data->>'gizmo_id')::integer and b.host_id=p_data->>'host_id'
     and b.starts_at=(p_data->>'starts_at')::timestamptz and b.ends_at=(p_data->>'ends_at')::timestamptz
   for update;
  if not found then return jsonb_build_object('error','Бронь создана в Gizmo Manager или изменилась. Откройте её в Gizmo Manager'); end if;
  if booking.status in ('cancel_queued','cancelling','cancelled') then return jsonb_build_object('ok',true); end if;
  if booking.status<>'confirmed' or booking.starts_at<=now() then
   return jsonb_build_object('error','Бронь уже началась или требует сверки. Откройте её в Gizmo Manager');
  end if;
  update club_native_bookings set status='cancel_queued',changed_at=now(),message=null where id=booking.id;
  return jsonb_build_object('ok',true);
 end if;
 if p_action='sync' then
  observed:=(p_data->>'observed_at')::timestamptz;
  if observed is null or observed>now() or observed<now()-interval '25 seconds'
    or jsonb_typeof(p_data->'hosts') is distinct from 'array'
    or jsonb_typeof(p_data->'reservations') is distinct from 'array' or octet_length(p_data::text)>500000 then
   raise exception 'invalid_schedule';
  end if;
  insert into club_native_schedule(id,observed_at,worker_id,hosts,reservations)
   values(true,observed,p_worker,p_data->'hosts',p_data->'reservations')
   on conflict(id) do update set observed_at=excluded.observed_at,worker_id=excluded.worker_id,
     hosts=excluded.hosts,reservations=excluded.reservations
   where club_native_schedule.observed_at<=excluded.observed_at;
  -- A crash or lost response after a claim is never permission to send it again.
  update club_native_bookings set status='review',changed_at=now(),message='Проверьте бронь у администратора клуба'
   where status in ('creating','cancelling') and changed_at<now()-interval '90 seconds';
  update club_native_bookings set status='completed',changed_at=now()
   where status in ('confirmed','cancel_queued') and ends_at<=now();
  update club_native_bookings set status='failed',changed_at=now(),
   message=case when starts_at<=now() then 'Время начала уже прошло' else 'Время обработки заявки истекло' end
   where status='queued' and (starts_at<=now() or created_at<=now()-interval '2 minutes');
  -- At this point the batch describes all active Gizmo reservations, including manual changes.
  with missing as (
   update club_native_bookings b set status='review',changed_at=now(),message='Расписание изменилось. Уточните бронь у администратора'
    where b.status='confirmed' and b.changed_at<observed and b.ends_at>now()
     and not exists(select from jsonb_array_elements(p_data->'reservations') r where (r->>'gizmo_id')::integer=b.gizmo_id
        and r->>'host_id'=b.host_id and (r->>'starts_at')::timestamptz=b.starts_at
        and (r->>'ends_at')::timestamptz=b.ends_at)
    returning id,gizmo_id
  )
  select coalesce(jsonb_agg(to_jsonb(missing)),'[]'::jsonb) into changed from missing;
  return jsonb_build_object('ok',true,'changed',changed,
    'review_count',(select count(*) from club_native_bookings where status='review'),
    'desk_statuses',coalesce((
     select jsonb_object_agg(b.gizmo_id,b.status) from club_native_bookings b
     where b.gizmo_id is not null and b.ends_at>now() and b.status in ('confirmed','cancel_queued','cancelling','review')
    ),'{}'::jsonb));
 end if;
 if p_action='manual_cancelled' then
  update club_native_bookings set status='cancelled',changed_at=now(),message=null
   where id=(p_data->>'id')::uuid and gizmo_id=(p_data->>'gizmo_id')::integer and status='review';
  return jsonb_build_object('ok',found);
 end if;
 if p_action='claim' then
  select * into booking from club_native_bookings
   where (status='queued' and backend='gizmo' and starts_at>now() and created_at>now()-interval '2 minutes')
      or status='cancel_queued'
   order by (status='cancel_queued') desc,created_at limit 1 for update;
  if not found then return jsonb_build_object('job',null); end if;
  update club_native_bookings set status=case when booking.status='queued' then 'creating' else 'cancelling' end,
   claimed_by=p_worker,changed_at=now() where id=booking.id returning * into booking;
  return jsonb_build_object('job',to_jsonb(booking));
 end if;
 if p_action='permit' then
  select * into booking from club_native_bookings where id=(p_data->>'id')::uuid;
  if not found or booking.claimed_by is distinct from p_worker
    or booking.status not in ('creating','cancelling')
    or not exists(select from club_worker where worker_id=p_worker and lease_until>now()+interval '10 seconds')
    or (booking.status='creating' and p_data->>'linking' is distinct from 'true'
        and (backend<>'gizmo' or booking.starts_at<=now())) then
   raise exception 'job_lease_expired';
  end if;
  return jsonb_build_object('ok',true);
 end if;
 if p_action='finish' then
  next_status:=p_data->>'status';
  select * into booking from club_native_bookings where id=(p_data->>'id')::uuid for update;
  if not found or booking.claimed_by is distinct from p_worker then return jsonb_build_object('ok',false); end if;
  if booking.status=next_status then return jsonb_build_object('ok',true); end if;
  if (booking.status='creating' and next_status in ('confirmed','failed','review'))
    or (booking.status='cancelling' and next_status in ('cancelled','confirmed','review')) then
   update club_native_bookings set status=next_status,
    gizmo_id=coalesce((p_data->>'gizmo_id')::integer,gizmo_id),
    message=left(p_data->>'message',160),changed_at=now() where id=booking.id;
   return jsonb_build_object('ok',true,'notify',case when booking.status='creating' and next_status='confirmed'
      then jsonb_build_object('user_id',booking.telegram_id,'host_id',booking.host_id,'starts_at',booking.starts_at) end);
  end if;
  return jsonb_build_object('ok',false);
 end if;
 raise exception 'unknown_action';
end $function$;
