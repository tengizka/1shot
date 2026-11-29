alter table public.club_settings
 add column app_maintenance boolean not null default false,
 add column app_maintenance_actor bigint,
 add column app_maintenance_message_id bigint not null default 0;

-- The bot authenticates the owner before calling this. Ignore replayed or
-- delayed commands from the same private chat.
create function public.club_set_app_maintenance(p_enabled boolean,p_actor bigint,p_message_id bigint)
 returns boolean language plpgsql set search_path=public as $$
begin
 if p_enabled is null or p_actor is null or p_actor<=0 or p_message_id is null or p_message_id<=0 then
  raise exception 'invalid_maintenance_command';
 end if;
 update club_settings
 set app_maintenance=p_enabled,app_maintenance_actor=p_actor,app_maintenance_message_id=p_message_id
 where id and (app_maintenance_actor is distinct from p_actor or app_maintenance_message_id<p_message_id);
 return (select app_maintenance from club_settings where id);
end $$;
revoke all on function public.club_set_app_maintenance(boolean,bigint,bigint) from public,anon,authenticated;
grant execute on function public.club_set_app_maintenance(boolean,bigint,bigint) to service_role;
