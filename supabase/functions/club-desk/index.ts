import {notifyBooked} from '../_shared/booking-notice.ts';
import {cors,json,db} from '../_shared/club.ts';
Deno.serve(async req=>{
 if(req.method==='OPTIONS')return new Response(null,{headers:cors});
 if(req.method!=='POST')return json({error:'method_not_allowed'},405);
 if(!Deno.env.get('AGENT_SECRET')||req.headers.get('x-agent-secret')!==Deno.env.get('AGENT_SECRET'))return json({error:'Unauthorized'},403);
 try{
  const b=await req.json(),client=db();
  // Read-only report for the analytics export, which runs without a Desk lease.
  if(b.action==='promo_report'){const {data,error}=await client.rpc('club_promo_report');if(error)throw error;return json(data);}
  // Per-code totals from Gizmo for the SMM dashboard (no personal data), also without a lease.
  if(b.action==='smm_club_push'){
   if(!Array.isArray(b.rows)||b.rows.length>50)return json({error:'invalid_rows'},400);
   const rows=b.rows.map((r:Record<string,unknown>)=>({code:String(r.code||''),guests:Math.max(0,Math.trunc(Number(r.guests)||0)),returned:Math.max(0,Math.trunc(Number(r.returned)||0)),revenue:Math.max(0,Math.round(Number(r.revenue)||0))}));
   const {data,error}=await client.rpc('smm_club_push',{p_rows:rows});if(error)throw error;return json({ok:true,saved:data});
  }
  const {data:worker,error}=await client.from('club_worker').select('*').eq('worker_id',b.worker_id).gt('lease_until',new Date().toISOString()).single();
  if(error||!worker)return json({error:'lease_expired'},409);
  if(b.action==='booking_review'){
   if(!['list','inspect','assign','evidence','resolve'].includes(b.operation)||
      b.operation!=='list'&&(typeof b.id!=='string'||!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(b.id)))
    return json({error:'invalid_review_request'},400);
   const {data,error}=await client.rpc('club_booking_review',{
    p_worker:b.worker_id,p_id:b.operation==='list'?null:b.id,p_action:b.operation,p_data:b.data||{}});
   if(error)throw error;return json(data);
  }
  if(b.action==='native_bookings'){
   const {data,error}=await client.rpc('club_native_worker',{p_worker:b.worker_id,p_action:b.operation,p_data:b.data||{}});
   if(error)throw error;
   if(data.notify)await notifyBooked(data.notify.user_id,data.notify).catch(()=>{});
   return json(data);
  }
  if(['password_context','password_authorize','password_claim','password_finish','password_review','password_resolve'].includes(b.action)){
   const args:Record<string,unknown>={p_worker:b.worker_id,p_id:b.id};
   if(['password_context','password_authorize'].includes(b.action))args.p_source=b.source;
   if(b.action==='password_authorize')Object.assign(args,{p_uid:b.gizmo_user_id,p_username:b.username,p_group:b.group_id,p_minimum:b.minimum_length,p_confirmed:b.confirmed===true,p_privileged:b.privileged===true});
   if(b.action==='password_finish')args.p_status=b.status;
   if(b.action==='password_resolve')Object.assign(args,{p_proof:b.proof_id,p_confirmed:b.confirmed===true});
   const {data,error}=await client.rpc('club_'+b.action,args);if(error)throw error;
   return ['password_finish','password_resolve'].includes(b.action)?json({ok:data===true}):json({data});
  }
  if(b.action==='registration_review'||b.action==='registration_reconcile'){
   const args:Record<string,unknown>={p_worker:b.worker_id,p_id:b.id};
   if(b.action==='registration_reconcile')Object.assign(args,{p_proof:b.proof_id,p_uid:b.gizmo_user_id,p_confirmed:b.confirmed===true});
   const {data,error}=await client.rpc('club_'+b.action,args);if(error)throw error;
   return b.action==='registration_review'?json(data):json({ok:data===true});
  }
  if(['registration_claim','registration_reject','registration_finish'].includes(b.action)){
   const args:Record<string,unknown>={p_worker:b.worker_id,p_id:b.id};
   if(b.action==='registration_finish'){args.p_status=b.status;args.p_uid=b.gizmo_user_id??null;}
   else args.p_confirmed=b.confirmed===true;
   const {data,error}=await client.rpc('club_'+b.action,args);if(error)throw error;
   return b.action==='registration_claim'?json({request:data}):json({ok:data===true});
  }
  if(b.action==='report'){
   const {data,error}=await client.rpc('club_desk_report',{p_worker:b.worker_id,p_kind:b.kind,p_data:b.data??null});if(error)throw error;
   return json({ok:data===true});
  }
  if(b.action==='food_sync'){
   const {data,error}=await client.rpc('club_food_sync',{p_worker:b.worker_id,p_seats:Array.isArray(b.seats)?b.seats:null,p_menu:Array.isArray(b.menu)?b.menu:null,p_updates:Array.isArray(b.updates)?b.updates.slice(0,50):[]});if(error)throw error;
   return json(data);
  }
  if(b.action==='test_accounts'){const {data,error}=await client.rpc('club_test_accounts',{p_worker:b.worker_id});if(error)throw error;return json({accounts:data});}
  if(b.action==='test_account_removed'){
   if(!Number.isInteger(b.gizmo_user_id)||b.gizmo_user_id<=0)return json({error:'invalid_account'},400);
   const {data,error}=await client.rpc('club_test_account_removed',{p_worker:b.worker_id,p_uid:b.gizmo_user_id});if(error)throw error;
   return json({ok:data===true});
  }
  if(b.action==='promo_codes'){const {data,error}=await client.rpc('club_promo_codes_active');if(error)throw error;return json({codes:data});}
  if(b.action==='promo_desk_redemption'){
   const {data,error}=await client.rpc('club_promo_desk_redemption',{p_worker:b.worker_id,p_id:b.id,p_code:b.code,p_uid:b.gizmo_user_id});if(error)throw error;
   return json({ok:data===true});
  }
  if(b.action==='promo_reward'){
   const {data,error}=await client.rpc('club_promo_reward',{p_worker:b.worker_id,p_id:b.id,p_result:b.result});if(error)throw error;
   return json({ok:data===true});
  }
  if(b.action==='poll'){

   await client.from('club_worker').update({protocol:2}).eq('worker_id',b.worker_id);
   const {data:accounts,error:e1}=await client.from('club_accounts').select('*').gt('requested_at',new Date(Date.now()-120000).toISOString()).order('updated_at',{ascending:true,nullsFirst:true}).limit(50);
   const {data:jobs,error:e2}=await client.from('club_commands').select('*').in('status',['queued','running']).order('created_at').limit(50);
   const {data:resets,error:e3}=await client.from('club_commands').select('*').eq('status','awaiting_admin').order('created_at').limit(50);
   if(e3)throw e3;const commands=[...(jobs||[]),...(resets||[])];
   if(e1||e2)throw e1||e2;return json({accounts,commands});
  }
  if(b.action==='account'){
   const {error}=await client.from('club_accounts').update({data:b.data,updated_at:new Date().toISOString()}).eq('telegram_id',b.telegram_id).eq('gizmo_user_id',b.gizmo_user_id);if(error)throw error;
   const row:Record<string,unknown>={};for(const [api,column] of [['username','username'],['firstName','first_name'],['lastName','last_name']])if(typeof b.data?.[api]==='string')row[column]=b.data[api];
   if(Object.keys(row).length){const {error}=await client.from('profiles').update(row).eq('telegram_id',b.telegram_id).eq('gizmo_user_id',b.gizmo_user_id);if(error)throw error;}
   return json({ok:true});
  }
  if(b.action==='claim'){
   const {data,error}=await client.from('club_commands').update({status:'running',updated_at:new Date().toISOString()}).eq('id',b.id).eq('status','queued').select('id');if(error)throw error;
   return json({ok:!!data?.length});
  }
  if(b.action==='finish'){
   if(!['done','attention','rejected'].includes(b.status))return json({error:'bad_status'},400);
   const {error}=await client.from('club_commands').update({status:b.status,message:String(b.message||'').slice(0,300),payload:{},updated_at:new Date().toISOString()}).eq('id',b.id).in('status',['running','awaiting_admin']);if(error)throw error;return json({ok:true});
  }
  if(b.action==='password_request'){
   const {data,error}=await client.from('club_commands').select('id,gizmo_user_id,telegram_id,status,created_at').eq('id',b.id).eq('kind','password_request').eq('status','awaiting_admin').single();
   if(error||!data)return json({error:'Заявка уже закрыта или не найдена'},409);
   return json({request:data});
  }
  if(b.action==='resolve_password'){
   if(!['done','rejected'].includes(b.outcome)||b.confirmed!==true)return json({error:'Подтвердите действие'},400);
   const message=b.outcome==='rejected'?'Заявка закрыта администратором без смены пароля':b.verified===true?'Услуга предоставлена: пароль изменён и проверен в Gizmo':'Администратор отметил услугу как предоставленную';
   const {data,error}=await client.from('club_commands').update({status:b.outcome,message,payload:{},updated_at:new Date().toISOString()}).eq('id',b.id).eq('kind','password_request').eq('status','awaiting_admin').select('id');if(error)throw error;
   if(!data?.length){
    const {data:existing,error:readError}=await client.from('club_commands').select('status').eq('id',b.id).eq('kind','password_request').single();
    if(readError)throw readError;if(existing?.status!==b.outcome)return json({ok:false,conflict:true,error:'Статус заявки уже изменился'});
   }
   return json({ok:true});
  }
  if(b.action==='admin_booking'){
   const {data,error}=await client.rpc('club_admin_booking',{p_worker:b.worker_id,p_mode:b.mode,p_host:b.host_id,p_start:b.starts_at||null,p_guest:b.guest_name||'',p_request:b.request_id,p_uid:b.gizmo_user_id||null,p_booking:b.booking_id||null});if(error)throw error;
   return json({ok:true,booking_id:data});
  }
  if(b.action==='arrived'){
   const {data,error}=await client.rpc('club_admin_arrived',{p_worker:b.worker_id,p_id:b.id});if(error)throw error;
   return data?json({ok:true}):json({error:'Бронь уже изменилась'},409);
  }
  if(b.action==='booking_note'){
   const {data,error}=await client.rpc('club_admin_booking_note',{p_worker:b.worker_id,p_id:b.id,p_note:String(b.note??'').slice(0,300)});if(error)throw error;
   return data?json({ok:true}):json({error:'Бронь уже завершена'},409);
  }
  if(b.action==='cancel'){
   const {data,error}=await client.rpc('club_admin_cancel',{p_worker:b.worker_id,p_id:b.id});if(error)throw error;
   return data?json({ok:true}):json({error:'Бронь нельзя отменить в текущем состоянии. Сессии не прерываем'},409);
  }
  return json({error:'unknown_action'},400);
 }catch(e){const error=e as {code?:string,message?:string};return json({error:error.code==='P0001'?error.message:'desk_service_error'},error.code==='P0001'?409:500);}
});
