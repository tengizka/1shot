do $migration$
declare
  source text := pg_get_functiondef('public.club_native_worker(uuid,text,jsonb)'::regprocedure);
  before_change text := $before$  if booking.status<>'confirmed' or booking.starts_at<=now() then
   return jsonb_build_object('error','Бронь уже началась или требует сверки. Откройте её в Gizmo Manager');
  end if;$before$;
  after_change text := $after$  if booking.status<>'confirmed' or booking.ends_at<=now() then
   return jsonb_build_object('error','Время брони закончилось или бронь требует сверки');
  end if;
  if booking.starts_at<=now() then
   if public.club_native_cancel(booking.telegram_id, booking.id) then
    return jsonb_build_object('ok',true);
   end if;
   return jsonb_build_object('error','Отмена недоступна: на ПК идёт игра или расписание не подтверждено');
  end if;$after$;
begin
  if strpos(source, before_change)=0 then
    raise exception 'Unexpected club_native_worker definition';
  end if;
  execute replace(source, before_change, after_change);
end
$migration$;
