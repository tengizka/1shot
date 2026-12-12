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
