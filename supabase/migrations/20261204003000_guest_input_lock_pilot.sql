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
