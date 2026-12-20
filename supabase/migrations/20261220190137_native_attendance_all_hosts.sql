-- Only the existing authenticated Desk worker, never the public guest client, can attest attendance.
-- Legacy clients retain their original semantics. No backfill and no commands on migration.
set local lock_timeout='3s';
alter table public.club_native_bookings
 add column attend_claimed_by uuid, add column attend_played_at timestamptz, add column attend_done_at timestamptz;
alter function public.club_native_worker(uuid,text,jsonb) rename to club_native_worker_pre_attendance_v2;
revoke all on function public.club_native_worker_pre_attendance_v2(uuid,text,jsonb) from public,anon,authenticated,service_role;

create function public.club_native_worker(p_worker uuid,p_action text,p_data jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare ret jsonb; jobs jsonb; b public.club_native_bookings; played timestamptz;
begin
 if p_action not in ('attend_claim','attend_done','attend_unsent') then
  ret:=public.club_native_worker_pre_attendance_v2(p_worker,p_action,p_data);
  if p_action='sync' and ret->>'ok'='true' and p_data->>'attendance_version'='2'
     and exists(select from public.club_settings where id and enabled and booking_backend='gizmo' and not app_maintenance)
     and exists(select from public.club_native_schedule where id and worker_id=p_worker
      and observed_at=(p_data->>'observed_at')::timestamptz) then
   select coalesce(jsonb_agg(to_jsonb(j)),'[]') into jobs from (
    select n.id,n.host_id,n.gizmo_id,n.gizmo_user_id,n.starts_at,n.ends_at,(n.attend_claimed_by is not null) as pending
    from public.club_native_bookings n
    where n.gizmo_id is not null and n.attend_done_at is null and public.club_native_hall_pc(n.host_id)
     and ((n.attend_claimed_by is not null and n.ends_at>now()-interval '1 day')
      or (n.starts_at<=now() and n.remote_phase is null and not n.cancel_probe and not n.seat_release_requested
       and ((n.status='confirmed' and n.ends_at>now() and exists(select from jsonb_array_elements(p_data->'reservations') r
         where r->>'host_id'=n.host_id and (r->>'gizmo_id')::int=n.gizmo_id))
        or (n.status='completed' and n.ends_at between now()-interval '1 day' and now()
         and (p_data->'recent_app_ids') @> jsonb_build_array(n.gizmo_id)))))
    order by (n.attend_claimed_by is not null) desc,n.starts_at desc limit 128) j;
   ret:=ret||jsonb_build_object('attendance_jobs',jobs);
  end if;
  return ret;
 end if;
 perform 1 from public.club_settings where id and enabled and booking_backend='gizmo' and not app_maintenance for update;
 if not found or not exists(select from public.club_native_schedule s join public.club_worker w on s.worker_id=w.worker_id
      where s.id and w.worker_id=p_worker and w.lease_until>now()+interval '10 seconds'
       and s.observed_at between now()-interval '25 seconds' and now()) then return jsonb_build_object('ok',false); end if;
 select * into b from public.club_native_bookings where id=(p_data->>'id')::uuid and gizmo_id=(p_data->>'gizmo_id')::integer for update;
 if not found or not public.club_native_hall_pc(b.host_id) then return jsonb_build_object('ok',false); end if;
 if p_action='attend_done' then
  if b.attend_done_at is not null then return jsonb_build_object('ok',true); end if;
  update public.club_native_bookings set status='completed',attend_done_at=now(),changed_at=now(),message='Посещение подтверждено Gizmo'
   where id=b.id and attend_claimed_by is not null and status in('review','completed') and remote_phase is null;
  return jsonb_build_object('ok',found);
 end if;
 if p_action='attend_unsent' then
  update public.club_native_bookings set attend_claimed_by=null,attend_played_at=null,
   status=case when ends_at>now() then 'confirmed' else 'completed' end,changed_at=now(),message='Снятие не отправлено'
   where id=b.id and attend_claimed_by=p_worker and attend_done_at is null and status in('review','completed');
  return jsonb_build_object('ok',found);
 end if;
 played:=(p_data->>'played_at')::timestamptz;
 if b.attend_claimed_by is not null or b.remote_phase is not null or b.seat_release_requested or b.cancel_probe
  or b.status not in('confirmed','completed') or b.ends_at<=now()-interval '1 day'
  or played is null or played<b.starts_at or played>=b.ends_at or played>now()
  or not exists(select from public.profiles p where p.telegram_id=b.telegram_id and p.gizmo_user_id=b.gizmo_user_id)
  or (b.ends_at>now() and not exists(select from public.club_native_schedule s, jsonb_array_elements(s.reservations) r
    where s.id and s.worker_id=p_worker and r->>'host_id'=b.host_id and (r->>'gizmo_id')::int=b.gizmo_id
    and (r->>'starts_at')::timestamptz=b.starts_at and (r->>'ends_at')::timestamptz=b.ends_at))
  then return jsonb_build_object('ok',false); end if;
 update public.club_native_bookings set attend_claimed_by=p_worker,attend_played_at=played,
  status=case when status='completed' then 'completed' else 'review' end,changed_at=now(),message='Подтверждаем снятие брони в Gizmo' where id=b.id;
 return jsonb_build_object('ok',true);
end $$;
revoke all on function public.club_native_worker(uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.club_native_worker(uuid,text,jsonb) to service_role;
notify pgrst,'reload schema';
