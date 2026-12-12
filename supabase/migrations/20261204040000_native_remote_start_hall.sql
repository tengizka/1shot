-- Adopt current authorized hall seats only from a fresh, leased Desk snapshot.
-- Old workers remain limited to their explicitly enabled 104 pilot.
set local lock_timeout='2s';
alter table public.club_settings add column native_remote_start_enabled boolean not null default true;
alter table public.club_native_schedule add column remote_start_all boolean not null default false;

create function public.club_native_worker_can_start(s public.club_native_schedule,p_host text)
returns boolean language sql stable security definer set search_path=public as $$
 select club_native_hall_pc(p_host)
 and (s.remote_start_all or (s.remote_start_104 and p_host='104'))
 and exists(select from club_settings where id and enabled and flow_version>=2
     and not app_maintenance and booking_backend='gizmo' and native_remote_start_enabled)
 and exists(select from jsonb_array_elements(s.hosts) h where h->>'host_id'=p_host);
$$;
revoke all on function public.club_native_worker_can_start(public.club_native_schedule,text) from public,anon,authenticated,service_role;

create or replace function public.club_native_public_schedule() returns jsonb language sql stable security definer set search_path=public as $$
 select cal || jsonb_build_object(
   'self_cancel_started',coalesce((cal->>'ready')::boolean and s.self_cancel_started,false),
   'remote_start_hosts',case when (cal->>'ready')::boolean then coalesce((
      select jsonb_agg(host order by host) from (
        select distinct h->>'host_id' as host from jsonb_array_elements(s.hosts) h
        where club_native_worker_can_start(s,h->>'host_id')
      ) allowed
   ),'[]'::jsonb) else '[]'::jsonb end,
   'reservations',(cal->'reservations') || coalesce((
      select jsonb_agg(jsonb_build_object('host_id',b.host_id,'starts_at',b.remote_at,'ends_at',b.starts_at))
       from club_native_bookings b where b.status='review' and b.remote_phase is not null and b.remote_at<b.starts_at and b.starts_at>now()
   ),'[]'::jsonb))
 from (select club_native_schedule_before_guest_start() cal) q left join club_native_schedule s on s.id;
$$;
revoke all on function public.club_native_public_schedule() from public,anon,authenticated;
grant execute on function public.club_native_public_schedule() to service_role;

-- Called under the same settings row lock as native_create and admin instant entry. Read-only,
-- deliberately private. A native Gizmo row and our accepted owner mapping must agree.
create or replace function public.club_native_guest_ready(b club_native_bookings,p_worker uuid default null)
returns boolean language sql stable security definer set search_path=public as $$
 select b.ends_at>now()
 and exists(select from profiles p where p.telegram_id=b.telegram_id and p.gizmo_user_id=b.gizmo_user_id and p.gizmo_user_id>0)
 and exists(select from club_settings where id and enabled and flow_version>=2 and not app_maintenance and booking_backend='gizmo')
 and exists(select from club_native_schedule s join club_worker w on w.worker_id=s.worker_id
    where s.id and club_native_worker_can_start(s,b.host_id) and (p_worker is null or w.worker_id=p_worker) and w.protocol>=2
    and s.observed_at between now()-interval '25 seconds' and now() and w.lease_until>now()+interval '10 seconds'
    and exists(select from jsonb_array_elements(s.hosts) h where h->>'host_id'=b.host_id and h->>'status'='free')
    and exists(select from jsonb_array_elements(s.reservations) r where r->>'host_id'=b.host_id and (r->>'gizmo_id')::integer=b.gizmo_id
       and (r->>'starts_at')::timestamptz=b.starts_at and (r->>'ends_at')::timestamptz=b.ends_at)
    and not exists(select from jsonb_array_elements(s.reservations) r where r->>'host_id'=b.host_id and (r->>'gizmo_id')::int is distinct from b.gizmo_id
       and (r->>'starts_at')::timestamptz<b.ends_at and (r->>'ends_at')::timestamptz>now()))
 and not exists(select from club_native_bookings x where x.id<>b.id and (x.host_id=b.host_id or x.gizmo_user_id=b.gizmo_user_id)
     and x.status in('queued','creating','confirmed','cancel_queued','cancelling','review') and x.starts_at<b.ends_at and x.ends_at>now())
 and not exists(select from club_bookings x where (x.host_id=b.host_id or x.gizmo_user_id=b.gizmo_user_id)
     and x.status not in('expired','cancelled','completed') and (not x.instant or x.hold_until>now() or x.status in('attention','in_session')));
$$;
revoke all on function public.club_native_guest_ready(club_native_bookings,uuid) from public,anon,authenticated,service_role;

create or replace function public.club_native_worker(p_worker uuid,p_action text,p_data jsonb)
returns jsonb language plpgsql security definer set search_path=public as $$
declare r jsonb; jobs jsonb; b club_native_bookings; ok boolean; current_backend text;
begin
 if p_action in('self_cancel_permit','self_cancel_done','self_cancel_unsent') then
  perform 1 from club_settings where id and booking_backend in ('gizmo','drain') for update;
  if not found or not exists(select from club_worker where worker_id=p_worker and lease_until>now()+interval '10 seconds') then
   raise exception 'lease_expired'; end if;
  select * into b from club_native_bookings where id=(p_data->>'id')::uuid and gizmo_id=(p_data->>'gizmo_id')::int for update;
  if not found or b.remote_phase is not null then return jsonb_build_object('ok',false); end if;
  if p_action='self_cancel_done' then
   if b.cancel_probe and b.status in('cancelling','review') then
    update club_native_bookings set status='cancelled',message=null,changed_at=now() where id=b.id;
    return jsonb_build_object('ok',true);
   end if;
   return jsonb_build_object('ok',b.status='cancelled');
  end if;
  if p_action='self_cancel_unsent' then
   update club_native_bookings set cancel_probe=false where id=b.id and status='cancelling' and cancel_probe and claimed_by=p_worker;
   return jsonb_build_object('ok',found);
  end if;
  if b.claimed_by is distinct from p_worker or b.status<>'cancelling' or b.cancel_probe or b.ends_at<=now()
     or not exists(select from profiles where telegram_id=b.telegram_id and gizmo_user_id=b.gizmo_user_id) then return jsonb_build_object('ok',false); end if;
  update club_native_bookings set cancel_probe=true where id=b.id;
  return jsonb_build_object('ok',true);
 end if;
 if p_action not in('remote_reject','remote_login_permit','remote_remove_permit','remote_done','remote_unsent') then
  r:=club_native_worker_before_guest_start(p_worker,p_action,p_data);
  if p_action='finish' and r->>'ok'='true' and p_data->>'status'='confirmed' then
   update club_native_bookings set status='cancel_queued',changed_at=now(),cancel_when_created=false,message=null
    where id=(p_data->>'id')::uuid and status='confirmed' and cancel_when_created;
   if found then r:=r-'notify'; end if;
  end if;
  if p_action='sync' and r->>'ok'='true' then
   update club_native_schedule set remote_start_104=coalesce(p_data->>'remote_start_pc'='104',false),
     remote_start_all=coalesce(p_data->>'remote_start_version'='2',false),
     self_cancel_started=coalesce(p_data->>'self_cancel_version'='2',false)
     where id and worker_id=p_worker and observed_at=(p_data->>'observed_at')::timestamptz;
   update club_native_bookings set status='confirmed',remote_phase=null,remote_token=null,changed_at=now(),
    message='Запуск не отправлен. Можно попробовать ещё раз'
    where status='review' and remote_phase='queued' and remote_at<now()-interval '45 seconds';
   update club_native_bookings set remote_phase=case remote_phase when 'login_sent' then 'login_unknown' else 'remove_unknown' end,
      changed_at=now(),message='Нет подтверждения от Gizmo. Повторный запуск не отправлен'
    where status='review' and remote_phase in('login_sent','remove_sent') and changed_at<now()-interval '45 seconds';
   update club_native_bookings set status='completed',remote_phase=null,remote_token=null,changed_at=now(),
      message='Время брони закончилось' where status='review' and remote_phase is not null and ends_at<=now();
   -- After a timeout, the worker ONLY reads back the inactive record and can resolve a
   -- successful cancellation automatically. Never send a second status change.
   if p_data->>'self_cancel_version'='2' then
    select coalesce(jsonb_agg(to_jsonb(p)),'[]'::jsonb) into jobs from (
     select id,gizmo_id,host_id,gizmo_user_id,starts_at,ends_at from club_native_bookings
      where cancel_probe and status in('cancelling','review') and ends_at>now() order by changed_at limit 10
    ) p;
    r:=r||jsonb_build_object('cancel_probes',jobs);
   end if;
   update club_native_bookings set status='completed',changed_at=now(),message='Время брони закончилось'
    where cancel_probe and status='review' and ends_at<=now();
   -- Ordinary queued/in-flight starts should not add false review alarms to Desk.
   r:=r||jsonb_build_object('review_count',(select count(*) from club_native_bookings where status='review'
    and (remote_phase is null or remote_phase in('login_unknown','remove_unknown'))));
   if p_data->>'remote_start_version'='2' or p_data->>'remote_start_pc'='104' then
    select coalesce(jsonb_agg(to_jsonb(job)),'[]'::jsonb) into jobs
    from (
     select nb.id,nb.gizmo_id,nb.host_id,nb.gizmo_user_id,nb.starts_at,nb.ends_at,nb.remote_phase as phase,nb.remote_token as token
     from club_native_bookings nb join club_native_schedule s on s.id and s.worker_id=p_worker
     where s.observed_at=(p_data->>'observed_at')::timestamptz and club_native_worker_can_start(s,nb.host_id)
       and nb.status='review' and nb.remote_phase is not null and nb.ends_at>now()
       and (nb.remote_phase in('queued','login_sent','remove_sent','remove_unknown')
         or (nb.remote_phase='login_unknown' and nb.remote_at>now()-interval '90 seconds'))
     order by case nb.remote_phase when 'queued' then 1 when 'remove_unknown' then 2 else 0 end,nb.remote_at,nb.id
     limit 5
    ) job;
    r:=r||jsonb_build_object('remote_jobs',jobs);
   end if;
  end if;
  return r;
 end if;
 select booking_backend into current_backend from club_settings where id for update;
 if current_backend is distinct from 'gizmo' or not exists(select from club_native_schedule s join club_worker w on s.worker_id=w.worker_id
   where s.id and w.worker_id=p_worker and w.lease_until>now()+interval '10 seconds'
     and s.observed_at between now()-interval '25 seconds' and now()) then raise exception 'lease_expired'; end if;
 select * into b from club_native_bookings where id=(p_data->>'id')::uuid and remote_token=(p_data->>'token')::uuid for update;
 if not found or b.status<>'review' or b.ends_at<=now() or not exists(
   select from club_native_schedule s where s.id and s.worker_id=p_worker and club_native_worker_can_start(s,b.host_id)
 ) then return jsonb_build_object('ok',false); end if;
 if p_action='remote_reject' or p_action='remote_unsent' then
  -- Trusted worker received the write permit but abandoned BEFORE invoking the Gizmo API.
  if b.remote_phase is distinct from (case p_action when 'remote_reject' then 'queued' else 'login_sent' end) then return jsonb_build_object('ok',false); end if;
  update club_native_bookings set status='confirmed',remote_phase=null,remote_token=null,changed_at=now(),
   message=left(coalesce(p_data->>'message','ПК недоступен. Бронь сохранена'),160) where id=b.id;
  return jsonb_build_object('ok',true);
 end if;
 if p_action='remote_login_permit' then
  ok:=b.remote_phase='queued' and b.remote_at>now()-interval '45 seconds' and club_native_guest_ready(b,p_worker);
  if ok then update club_native_bookings set remote_phase='login_sent',changed_at=now() where id=b.id; end if;
 elsif p_action='remote_remove_permit' then
  ok:=b.remote_phase in('login_sent','login_unknown') and b.remote_at>now()-interval '90 seconds'
   and exists(select from profiles where telegram_id=b.telegram_id and gizmo_user_id=b.gizmo_user_id)
   and exists(select from club_native_schedule s cross join lateral jsonb_array_elements(s.hosts) h
    where s.id and h->>'host_id'=b.host_id and h->>'status' in('busy','unavailable')
     and exists(select from jsonb_array_elements(s.reservations) v where v->>'host_id'=b.host_id and (v->>'gizmo_id')::int=b.gizmo_id
       and (v->>'starts_at')::timestamptz=b.starts_at and (v->>'ends_at')::timestamptz=b.ends_at));
  if ok then update club_native_bookings set remote_phase='remove_sent',changed_at=now() where id=b.id; end if;
 elsif p_action='remote_done' then
  ok:=b.remote_phase in('remove_sent','remove_unknown');
  if ok then update club_native_bookings set status='completed',remote_phase='done',changed_at=now(),message=null where id=b.id; end if;
 end if;
 return jsonb_build_object('ok',coalesce(ok,false));
end $$;
revoke all on function public.club_native_worker(uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.club_native_worker(uuid,text,jsonb) to service_role;
notify pgrst,'reload schema';
