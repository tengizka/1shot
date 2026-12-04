-- A missing calendar row is not proof of failure. Keep uncertain outcomes visible to both audiences.
set local lock_timeout='3s';
create table public.club_booking_reviews (
 id uuid primary key references public.club_native_bookings(id),
 assignee text,
 reason text not null,
 evidence jsonb not null default '{}'::jsonb,
 history jsonb not null default '[]'::jsonb,
 updated_at timestamptz not null default now(),
 resolved_at timestamptz,
 resolution text
);
alter table public.club_booking_reviews enable row level security;
revoke all on public.club_booking_reviews from public,anon,authenticated,service_role;

create function public.club_booking_review_track() returns trigger
 language plpgsql security definer set search_path=public as $$
declare disputed boolean; outcome text; memo text;
begin
 disputed:=new.status='review' and (new.remote_phase is null or new.remote_phase in ('login_unknown','remove_unknown'));
 if disputed then
  memo:=coalesce(new.message,'Результат операции не подтверждён');
  insert into club_booking_reviews(id,reason,history) values(new.id,memo,jsonb_build_array(
    jsonb_build_object('action','opened','at',now(),'detail',memo)))
  on conflict (id) do update set reason=excluded.reason,updated_at=now(),resolved_at=null,resolution=null,
   evidence=case when club_booking_reviews.resolved_at is not null then '{}'::jsonb else club_booking_reviews.evidence end,
   history=club_booking_reviews.history||jsonb_build_array(jsonb_build_object('action','reopened','at',now(),'detail',excluded.reason))
   where club_booking_reviews.resolved_at is not null or club_booking_reviews.reason is distinct from excluded.reason;
 end if;
 if tg_op='UPDATE' and old.status='review' and new.status<>'review' then
  -- Previous worker sweeps used a timer to mark uncertain remote operations completed.
  -- No elapsed-time-only closure: retain the original evidence/operation phase for staff.
  if new.status='completed' and new.ends_at<=now() and (new.remote_phase is distinct from 'done')
      and coalesce(new.message,'') in ('','Время брони закончилось')
      and not exists(select from club_booking_reviews where id=new.id and resolved_at is not null) then
   insert into club_booking_reviews(id,reason,history)
   values(old.id,coalesce(old.message,'Результат операции не подтверждён'),
    jsonb_build_array(jsonb_build_object('action','opened','at',now(),'detail','Истёк интервал; итог операции неизвестен')))
   on conflict (id) do nothing;
   return null;
  end if;
  outcome:=new.status;
  update club_booking_reviews set resolved_at=now(),resolution=outcome,updated_at=now(),
    history=history||jsonb_build_array(jsonb_build_object('action','resolved','at',now(),'detail',outcome))
    where id=new.id and resolved_at is null;
 end if;
 return new;
end $$;
revoke all on function public.club_booking_review_track() from public,anon,authenticated,service_role;
create trigger club_booking_review_track before insert or update on public.club_native_bookings
 for each row execute function public.club_booking_review_track();
-- The AFTER constraint is deferred so the BEFORE INSERT detail can reference NEW.id.
alter table public.club_booking_reviews alter constraint club_booking_reviews_id_fkey deferrable initially deferred;

insert into public.club_booking_reviews(id,reason,history)
 select id,coalesce(message,'Результат операции не подтверждён'),
  jsonb_build_array(jsonb_build_object('action','opened','at',changed_at,'detail',coalesce(message,'Требуется сверка')))
 from public.club_native_bookings where status='review'
   and (remote_phase is null or remote_phase in ('login_unknown','remove_unknown'))
 on conflict do nothing;

create function public.club_booking_review(p_worker uuid,p_id uuid,p_action text,p_data jsonb)
returns jsonb language plpgsql security definer set search_path=public as $$
declare b club_native_bookings; rv club_booking_reviews; result jsonb; proof text;
 next_status text; staff_note text; assignee_name text; action_evidence jsonb; observed_id integer;
begin
 if not exists(select from club_worker where worker_id=p_worker and protocol>=2 and lease_until>now()) then
  raise exception 'lease_expired'; end if;
 if p_action='list' then
  select coalesce(jsonb_agg(to_jsonb(items) order by items.resolved_at nulls first,items.updated_at desc),'[]'::jsonb) into result from (
   select r.id,nb.host_id,nb.starts_at,nb.ends_at,nb.status,r.reason,r.evidence,r.updated_at,r.assignee,r.history,r.resolved_at,r.resolution
   from club_booking_reviews r join club_native_bookings nb using(id)
   where r.resolved_at is null
   union all
   (select r.id,nb.host_id,nb.starts_at,nb.ends_at,nb.status,r.reason,r.evidence,r.updated_at,r.assignee,r.history,r.resolved_at,r.resolution
    from club_booking_reviews r join club_native_bookings nb using(id) where r.resolved_at is not null order by r.resolved_at desc limit 25)
  ) items;
  return jsonb_build_object('reviews',result,'observed_at',now());
 end if;
 select * into b from club_native_bookings where id=p_id for update;
 if not found or b.status<>'review' then raise exception 'Сверка уже закрыта или недоступна'; end if;
 select * into rv from club_booking_reviews where id=p_id and resolved_at is null for update;
 if not found then raise exception 'Сверка ещё не создана или уже закрыта'; end if;
 if p_action='inspect' then
  return jsonb_build_object('id',b.id,'host_id',b.host_id,'starts_at',b.starts_at,'ends_at',b.ends_at,
    'gizmo_id',b.gizmo_id,'gizmo_user_id',b.gizmo_user_id,'version',b.changed_at);
 end if;
 if p_action='assign' then
  assignee_name:=nullif(left(btrim(p_data->>'assignee'),60),'');
  if assignee_name is null then raise exception 'Укажите ответственного'; end if;
  update club_booking_reviews set assignee=assignee_name,updated_at=now(),
    history=history||jsonb_build_array(jsonb_build_object('action','assigned','at',now(),'detail',assignee_name))
    where id=p_id;
 elsif p_action='evidence' then
  if (p_data->>'version')::timestamptz is distinct from b.changed_at then
   raise exception 'Запись изменилась. Сверьте её заново'; end if;
  proof:=p_data->>'proof';
  if proof is null or proof not in ('active','inactive','detached','different','not_found','unavailable','ambiguous') then
   raise exception 'Недопустимый результат проверки'; end if;
  observed_id:=coalesce(b.gizmo_id,case when proof='active' then (p_data->>'observed_gizmo_id')::integer end);
  if proof='active' and (observed_id is null or observed_id<=0) then
   raise exception 'Не указан подтверждённый номер брони Gizmo'; end if;
  action_evidence:=jsonb_build_object('kind',proof,'at',now(),'version',b.changed_at,'gizmo_id',observed_id);
  update club_booking_reviews set evidence=action_evidence,updated_at=now(),
   history=history||jsonb_build_array(jsonb_build_object('action','checked','at',now(),'detail',proof))
   where id=p_id;
 elsif p_action='resolve' then
  staff_note:=nullif(left(btrim(p_data->>'comment'),240),'');
  proof:=rv.evidence->>'kind';
  if staff_note is null or rv.assignee is null then raise exception 'Укажите ответственного и итог проверки'; end if;
  if coalesce((rv.evidence->>'at')::timestamptz,'-infinity')<now()-interval '2 minutes' or proof is null
     or (rv.evidence->>'version')::timestamptz is distinct from b.changed_at then
   raise exception 'Сначала заново сверьте бронь с Gizmo'; end if;
  -- Evidence changes only the app record. No retry, host unlock, refund, or replay.
  if proof='inactive' then next_status:='cancelled';
  elsif proof='detached' and (b.seat_release_requested or b.remote_phase in ('remove_sent','remove_unknown')) then
   next_status:='completed';
  elsif proof='active' and b.ends_at<=now() then next_status:='completed';
  elsif proof='active' and b.remote_phase is null and not b.seat_release_requested and not b.cancel_probe then
   next_status:='confirmed';
  elsif proof in ('not_found','different','ambiguous') and b.ends_at<=now() then
   -- Explicit manager verification after the slot, never a timer or inferred attendance/cancellation.
   next_status:='failed';
  else raise exception 'Gizmo не подтвердил итог. Оставьте заявку на сверке';
  end if;
  update club_booking_reviews set resolved_at=now(),resolution=next_status,updated_at=now(),
   history=history||jsonb_build_array(jsonb_build_object('action','resolved','at',now(),'detail',staff_note,'outcome',next_status))
   where id=p_id;
  update club_native_bookings set status=next_status,
   gizmo_id=case when proof='active' then (rv.evidence->>'gizmo_id')::int else gizmo_id end,remote_phase=case when next_status='completed'
    and proof='detached' and remote_phase is not null then 'done' else null end,remote_token=null,
   cancel_probe=false,cancel_when_created=false,seat_release_requested=false,claimed_by=null,changed_at=now(),
   message=case when next_status='failed' then 'Клуб завершил сверку без подтверждения брони' else null end
   where id=p_id;
 else raise exception 'Неизвестная операция'; end if;
 return jsonb_build_object('ok',true);
end $$;
revoke all on function public.club_booking_review(uuid,uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.club_booking_review(uuid,uuid,text,jsonb) to service_role;

-- Frequent Desk queue reads use the existing hashed agent-secret check and live lease.
-- Evidence, assignment and resolution remain on the staff-only Edge operation.
create function public.club_desk_review_snapshot(p_secret text,p_worker uuid) returns jsonb
language plpgsql security definer set search_path=public as $$
begin
 perform club_agent_check(p_secret);
 return club_booking_review(p_worker,null,'list','{}'::jsonb);
end $$;
revoke all on function public.club_desk_review_snapshot(text,uuid) from public,authenticated;
grant execute on function public.club_desk_review_snapshot(text,uuid) to anon,service_role;


-- Surface the reason independently of legacy free/busy eligibility. Permit only known
-- values; never copy worker payload fields (they can include internal metadata).
alter function public.club_native_public_schedule() rename to club_native_schedule_before_freshness;
revoke all on function public.club_native_schedule_before_freshness() from public,anon,authenticated,service_role;
create function public.club_native_public_schedule() returns jsonb
language sql stable security definer set search_path=public as $$
 select cal||jsonb_build_object('observed_at',s.observed_at,'hosts',coalesce((
  select jsonb_agg(public_host || jsonb_build_object(
   'availability_state',case when h->>'availability_state'='restarting' and public_host->>'status'='busy' then 'restarting'
    when h->>'availability_state'='playing' and public_host->>'status' in ('busy','unavailable') then 'playing'
    when public_host->>'status'='free' then 'free'
    when public_host->>'status'='busy' then 'busy'
    else 'unavailable' end))
  from jsonb_array_elements(cal->'hosts') public_host left join lateral (
   select native_host h from jsonb_array_elements(s.hosts) native_host
   where native_host->>'host_id'=public_host->>'host_id' limit 1
  ) row on true),'[]'::jsonb))
 from (select club_native_schedule_before_freshness() cal) q left join club_native_schedule s on s.id;
$$;
revoke all on function public.club_native_public_schedule() from public,anon,authenticated;
grant execute on function public.club_native_public_schedule() to service_role;

-- Return every open request, then bounded history; a missing/expired write is not a new request.
create function public.club_guest_native_list(p_user bigint) returns jsonb
language sql stable security definer set search_path=public as $$
 select coalesce(jsonb_agg(jsonb_build_object(
   'id',b.id,'host_id',b.host_id,'starts_at',b.starts_at,'ends_at',b.ends_at,'native',true,
   'status',case
    when b.status='review' and b.remote_phase='queued' then 'start_queued'
    when b.status='review' and b.remote_phase in ('login_sent','remove_sent') and b.changed_at>now()-interval '45 seconds' then 'starting'
    when b.status='completed' and b.remote_phase='done' then 'attended'
    when b.status='creating' and b.cancel_when_created and b.changed_at>now()-interval '90 seconds' then 'cancel_queued'
    when b.status='queued' and (b.created_at<=now()-interval '2 minutes' or b.starts_at<=now()) then 'failed'
    when b.status in ('creating','cancelling') and b.changed_at<=now()-interval '90 seconds' then 'review'
    else b.status end,
   'message',b.message,'created_at',b.created_at,'changed_at',b.changed_at,
   'review_reference',case when b.status='review'
    or b.status in ('creating','cancelling') and b.changed_at<=now()-interval '90 seconds' then b.id::text end
 ) order by b.created_at desc,b.id),'[]'::jsonb) from (
   select n.* from club_native_bookings n join profiles p using(telegram_id,gizmo_user_id)
   where p.telegram_id=p_user and n.status not in ('completed','cancelled','failed')
   union all
   (select n.* from club_native_bookings n join profiles p using(telegram_id,gizmo_user_id)
    where p.telegram_id=p_user and n.status in ('completed','cancelled','failed')
    order by n.created_at desc limit 20)
 ) b;
$$;

create function public.club_guest_snapshot(p_user bigint) returns jsonb
language plpgsql security definer set search_path=public as $$
declare report jsonb; native_schedule jsonb; current_gid integer; fresh_account boolean;
 sampled timestamptz;
begin
 -- Serialize with profile remapping so read responses cannot mix two linked club accounts.
 select gizmo_user_id into current_gid from profiles where telegram_id=p_user for share;
 report:=club_client_state(p_user);
 select updated_at into sampled from club_accounts
  where telegram_id=p_user and gizmo_user_id=current_gid;
 fresh_account:=coalesce(sampled between now()-interval '30 seconds' and now()+interval '3 seconds',false);
 native_schedule:=club_native_public_schedule();
 return report||jsonb_build_object('server_time',now(),'native_bookings',club_guest_native_list(p_user),
  'schedule',native_schedule,'viewer',jsonb_build_object('telegram_id',p_user,'gizmo_user_id',current_gid),
  'commands',coalesce((select jsonb_agg(to_jsonb(c) order by c.created_at desc) from (
   select id,kind,status,message,created_at from club_commands
   where telegram_id=p_user and gizmo_user_id=current_gid and kind<>'lock'
   order by (status in ('queued','running','awaiting_admin')) desc,created_at desc limit 25) c),'[]'::jsonb),
  'password_request',(select to_jsonb(c) from (
   select id,status,message,created_at,updated_at from club_commands
   where telegram_id=p_user and gizmo_user_id=current_gid and kind='password_request'
   order by created_at desc limit 1) c),
  'account_observed_at',sampled,'ready',jsonb_build_object('schedule',native_schedule->'ready','account',fresh_account));
end $$;
revoke all on function public.club_guest_native_list(bigint),public.club_guest_snapshot(bigint) from public,anon,authenticated;
grant execute on function public.club_guest_native_list(bigint),public.club_guest_snapshot(bigint) to service_role;

-- Stop issuing the retired unpaired input lock. Do not disturb the explicit paired PC 104 pilot.
alter function public.club_command(bigint,text,jsonb,uuid) rename to club_command_before_retire_legacy_lock;
revoke all on function public.club_command_before_retire_legacy_lock(bigint,text,jsonb,uuid) from public,anon,authenticated,service_role;
create function public.club_command(p_user bigint,p_kind text,p_payload jsonb,p_request uuid) returns uuid
language plpgsql security definer set search_path=public as $$
begin
 if p_kind='lock' then raise exception 'Односторонняя блокировка больше недоступна'; end if;
 return club_command_before_retire_legacy_lock(p_user,p_kind,p_payload,p_request);
end $$;
revoke all on function public.club_command(bigint,text,jsonb,uuid) from public,anon,authenticated;
grant execute on function public.club_command(bigint,text,jsonb,uuid) to service_role;
update club_commands set status='rejected',payload='{}',message='Односторонняя блокировка больше недоступна',
 updated_at=now() where kind='lock' and status='queued';
notify pgrst,'reload schema';
