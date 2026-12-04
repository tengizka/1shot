import {maintenanceBlocks,maintenanceEnabled,maintenanceError} from '../_shared/maintenance.ts';
import {notifyBooked} from '../_shared/booking-notice.ts';
import {cors,json,db,who,codeHash,publicFields} from '../_shared/club.ts';
// Public bounded lifetime only; no worker identifiers or credentials.
async function deskStatus(client: ReturnType<typeof db>) {
 const {data,error}=await client.from('club_worker').select('lease_until,protocol').eq('id',true).limit(1);
 if(error)throw error;
 const remaining=Date.parse(data?.[0]?.lease_until||'')-Date.now();
 const validFor=data?.[0]?.protocol>=2&&Number.isFinite(remaining)?Math.max(0,Math.min(30000,remaining)):0;
 return {online:validFor>0,valid_for_ms:validFor};
}
// Orders and online top-ups stay off until the club settles which tax goes on the receipts.
const SELLING=false;
Deno.serve(async req=>{
 if(req.method==='OPTIONS')return new Response(null,{headers:cors});
 if(req.method!=='POST')return json({error:'method_not_allowed'},405);
 try{
  const b=await req.json();const client=db();
  let settings;
  if(b.action==='capabilities'||b.action==='state'){
   const {data,error}=await client.from('club_settings').select('*').eq('id',true).single();
   if(error)throw error;
   settings=data;
  }
  const maintenance=settings?settings.app_maintenance===true:await maintenanceEnabled(client);
  if(maintenanceBlocks(maintenance,b.initData)){
   if(b.action==='capabilities'||b.action==='state'){
    return json({maintenance:true,desk:{online:false,valid_for_ms:0},enabled:false,hosts:[],bookings:[]});
   }
   return json(maintenanceError,503);
  }
  if(b.action==='capabilities'){
   const data=settings;
   let registration=null,password_grant=null;
   if(b.registration_pending===true){
    let user:number;try{user=await who(b,client)}catch{return json({error:'Откройте приложение заново через Telegram'},403)}
    const {data:r,error:e}=await client.rpc('club_registration_status',{p_user:user});if(e)throw e;registration=r;
   }
   if(b.recovery_pending===true){
    let user:number;try{user=await who(b,client)}catch{return json({error:'Откройте приложение заново через Telegram'},403)}
    const {data:r,error:e}=await client.rpc('club_password_status',{p_user:user});if(e)throw e;password_grant=r;
   }
   return json({maintenance:false,password_grant,registration,registration_approval:1,enabled:!!data.enabled||data.booking_backend!=='desk'&&!!data.booking_backend,booking_backend:data.booking_backend||'desk',timezone:'Europe/Moscow',protocol:data.flow_version||1,poll_bundle:1,desk:await deskStatus(client)});
  }
  let user:number;try{user=await who(b,client);}catch{return json({error:'Откройте приложение заново через Telegram'},403);}
  if(b.action==='native_schedule'){
   const {data,error}=await client.rpc('club_native_public_schedule');if(error)throw error;
   return json(data);
  }
  if(b.action==='native_list'){
   const {data:me,error:profileError}=await client.from('profiles').select('gizmo_user_id').eq('telegram_id',user).maybeSingle();
   if(profileError)throw profileError;
   if(!me?.gizmo_user_id)return json({bookings:[]});
   const {data,error}=await client.from('club_native_bookings')
    .select('id,host_id,starts_at,ends_at,status,message,created_at,changed_at,remote_phase,cancel_when_created')
    .eq('telegram_id',user).eq('gizmo_user_id',me.gizmo_user_id).order('created_at',{ascending:false}).limit(20);
   if(error)throw error;
   const now=Date.now();
   const rows=(data||[]).map(({remote_phase,cancel_when_created,...row}:{remote_phase:string|null;cancel_when_created:boolean;status:string;starts_at:string;created_at:string;changed_at:string})=>{
    if(row.status==='review'&&remote_phase){
     if(remote_phase==='queued')return {...row,status:'start_queued'};
     if(['login_sent','remove_sent'].includes(remote_phase))return {...row,status:'starting'};
    }
    if(row.status==='completed'&&remote_phase==='done')return {...row,status:'attended'};
    if(row.status==='creating'&&cancel_when_created&&Date.parse(row.changed_at)>now-90000)return {...row,status:'cancel_queued'};
    if(row.status==='queued'&&(Date.parse(row.created_at)<=now-120000||Date.parse(row.starts_at)<=now)){
     return {...row,status:'failed',message:'Время обработки заявки истекло'};
    }
    if(['creating','cancelling'].includes(row.status)&&Date.parse(row.changed_at)<=now-90000){
     return {...row,status:'review',message:'Проверьте бронь у администратора клуба'};
    }
    return row;
   });
   return json({bookings:rows});
  }
  if(b.action==='native_create'||b.action==='native_cancel'||b.action==='native_start'){
   if(typeof b.id!=='string'||!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(b.id))return json({error:'Некорректная заявка'},400);
   if(b.action==='native_start'){
    const {data,error}=await client.rpc('club_native_start',{p_user:user,p_id:b.id});
    if(error)throw error;
    return json(data,202);
   }
   if(b.action==='native_cancel'){
    const {data,error}=await client.rpc('club_native_cancel',{p_user:user,p_id:b.id});
    if(error)throw error;
    return data?json({ok:true}):json({error:'Состояние брони изменилось. Обновите «Мои брони»'},409);
   }
   const validDate=(v:unknown)=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/.test(v)&&Number.isFinite(Date.parse(v));
   if(typeof b.host_id!=='string'||!/^\d{2,4}$/.test(b.host_id)||!validDate(b.starts_at)||!validDate(b.ends_at)){
    return json({error:'Выберите ПК и время брони'},400);
   }
   const {data,error}=await client.rpc('club_native_create',{p_user:user,p_id:b.id,p_host:b.host_id,p_start:b.starts_at,p_end:b.ends_at});
   if(error)throw error;
   return json(data,202);
  }
  if(b.action==='state'){
   const {data,error}=await client.rpc('club_client_state',{p_user:user});if(error)throw error;
   const telegram=JSON.parse(new URLSearchParams(b.initData).get('user')||'{}');
   return json({...data,maintenance:false,booking_backend:settings.booking_backend||'desk',desk:await deskStatus(client),telegram:{first_name:telegram.first_name,last_name:telegram.last_name,photo_url:typeof telegram.photo_url==='string'&&telegram.photo_url.startsWith('https://')?telegram.photo_url:null}});
  }
  if(b.action==='food_state'){
   const {data,error}=await client.rpc('club_food_state',{p_user:user,p_menu:b.menu===true});if(error)throw error;return json(data);
  }
  if(b.action==='food_order'){
   if(!SELLING)return json({error:'Заказ из приложения скоро заработает'},409);
   if(typeof b.request_id!=='string'||!/^[0-9a-f-]{36}$/i.test(b.request_id)||!Array.isArray(b.items)||b.items.length>10)return json({error:'Некорректный заказ'},400);
   const items=b.items.map((x:{id?:unknown;qty?:unknown})=>({id:x?.id,qty:x?.qty}));
   const {data,error}=await client.rpc('club_food_order',{p_user:user,p_request:b.request_id,p_items:items,p_payment:b.payment});if(error)throw error;
   return json({order:data},201);
  }
  if(b.action==='list'){
   // Never let recent history push an old active/attention booking out of the list.
   const fields=publicFields+',protocol,for_friend,instant';
   // Only the bookings of the account signed in now: one Telegram may hold several accounts.
   const {data:me,error:meError}=await client.from('profiles').select('gizmo_user_id').eq('telegram_id',user).maybeSingle();if(meError)throw meError;
   const gid=me?.gizmo_user_id??-1;
   const {data:active,error}=await client.from('club_bookings').select(fields).eq('telegram_id',user).eq('gizmo_user_id',gid).not('status','in','(cancelled,expired,completed)').order('created_at',{ascending:false});
   if(error)throw error;
   const {data:history,error:historyError}=await client.from('club_bookings').select(fields).eq('telegram_id',user).eq('gizmo_user_id',gid).in('status',['cancelled','expired','completed']).order('created_at',{ascending:false}).limit(20);
   if(historyError)throw historyError;return json({bookings:[...(active||[]),...(history||[])]});
  }
  if(b.action==='create_v2'){
   if(typeof b.host_id!=='string'||b.host_id.length>100||typeof b.for_friend!=='boolean')return json({error:'Некорректная заявка'},400);
   const {data,error}=await client.rpc('club_create_v2',{p_user:user,p_host:b.host_id,p_mode:b.mode,p_kind:b.duration_kind,p_start:b.starts_at||null,p_end:b.ends_at||null,p_request:b.client_request_id,p_friend:b.for_friend});
   if(error)throw error;
   // Fresh bookings only: a retried request returns the same row and must not message twice.
   if(Date.now()-Date.parse(data.created_at)<20000)await notifyBooked(user,data).catch(()=>{});
   return json({booking_id:data.id},201);
  }
  if(['enter','release'].includes(b.action)){
   const {data,error}=await client.rpc('club_booking_action',{p_user:user,p_id:b.id,p_action:b.action});if(error)throw error;
   return data?json({ok:true}):json({error:'Состояние брони изменилось или панель не готова'},409);
  }
  // Can the bot write to this guest? sendChatAction delivers nothing visible and fails when the guest never started
  // the bot or blocked it. The mini-app asks for write access only when this says no.
  if(b.action==='bot_reach'){
   const token=Deno.env.get('TELEGRAM_BOT_TOKEN');if(!token||user<0)return json({reachable:true});
   const r=await (await fetch(`https://api.telegram.org/bot${token}/sendChatAction`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({chat_id:user,action:'typing'})})).json().catch(()=>null);
   await client.from('club_bot_reach').upsert({telegram_id:user,reachable:!!r?.ok,checked_at:new Date().toISOString()});
   return json({reachable:!!r?.ok});
  }
  // Queue for a busy PC: the database keeps it and books the PC for the guest once it has been free for 3 minutes.
  if(b.action==='queue_join'){
   if(typeof b.host_id!=='string'||!/^\d{1,4}$/.test(b.host_id))return json({error:'Некорректный ПК'},400);
   const {data,error}=await client.rpc('club_queue_join',{p_user:user,p_host:b.host_id});if(error)throw error;return json(data);
  }
  if(b.action==='queue_leave'){const {error}=await client.rpc('club_queue_leave',{p_user:user});if(error)throw error;return json({ok:true});}
  if(b.action==='account'){
   const {error}=await client.rpc('club_account_request',{p_user:user});if(error)throw error;
   const {data:account,error:readError}=await client.from('club_accounts').select('data,updated_at').eq('telegram_id',user).single();if(readError)throw readError;
   const {data:commands,error:cmdError}=await client.from('club_commands').select('id,kind,status,message,created_at').eq('telegram_id',user).order('created_at',{ascending:false}).limit(5);if(cmdError)throw cmdError;
   const {data:passwordRequests,error:passwordError}=await client.from('club_commands').select('id,status,message,created_at,updated_at').eq('telegram_id',user).eq('kind','password_request').order('created_at',{ascending:false}).limit(1);if(passwordError)throw passwordError;
   const telegram=JSON.parse(new URLSearchParams(b.initData).get('user')||'{}');
   return json({account,commands,password_request:passwordRequests?.[0]||null,telegram:{first_name:telegram.first_name,last_name:telegram.last_name,photo_url:typeof telegram.photo_url==='string'&&telegram.photo_url.startsWith('https://')?telegram.photo_url:null}});
  }
  if(b.action==='command'){
   if(!SELLING&&b.kind==='topup')return json({error:'Онлайн-пополнение скоро заработает'},409);
   const {data,error}=await client.rpc('club_command',{p_user:user,p_kind:b.kind,p_payload:b.payload||{},p_request:b.request_id});if(error)throw error;
   return json({id:data});
  }
  if(b.action==='create'){
   if(typeof b.host_id!=='string'||b.host_id.length>100||!['arrival','scheduled'].includes(b.mode)||!['hour','range','open'].includes(b.duration_kind))return json({error:'Некорректная заявка'},400);
   const {data,error}=await client.rpc('club_create_booking',{p_user:user,p_host:b.host_id,p_mode:b.mode,p_kind:b.duration_kind,p_start:b.starts_at||null,p_end:b.ends_at||null,p_request:b.client_request_id});
   if(error)throw error;return json({booking_id:data.id},201);
  }
  if(b.action==='checkin'){
   if(typeof b.id!=='string'||!/^\d{6}$/.test(b.code))return json({error:'Введите шестизначный код из клуба'},400);
   const {data,error}=await client.rpc('club_checkin',{p_user:user,p_id:b.id,p_hash:await codeHash(b.id,b.code)});
   if(error)throw error;
   const messages:Record<string,string>={invalid_code:'Неверный код',code_expired:'Код истёк. Попросите новый в клубе',too_many_attempts:'Лимит попыток. Обратитесь к администратору',not_waiting:'ПК ещё не ждёт вас или время брони истекло',not_found:'Бронь не найдена'};
   return messages[data]?json({error:messages[data]},409):json({status:data});
  }
  if(b.action==='cancel'){
   const {data,error}=await client.rpc('club_cancel',{p_user:user,p_id:b.id});if(error)throw error;
   return data?json({ok:true}):json({error:'Эту бронь сейчас нельзя отменить из приложения'},409);
  }
  return json({error:'unknown_action'},400);
 }catch(e){const err=e as {code?:string;message?:string};return json({error:err.code==='P0001'?err.message:'Сервис новых броней недоступен. Обратитесь в клуб'},err.code==='P0001'?409:500);}
});
