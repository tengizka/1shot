import {maintenanceBlocks,maintenanceEnabled,maintenanceError} from '../_shared/maintenance.ts';
import {cors,json,db,who,sha256hex} from '../_shared/club.ts';
import {createHash,createCipheriv,randomBytes} from 'node:crypto';
Deno.serve(async req=>{
 if(req.method==='OPTIONS')return new Response(null,{headers:cors});
 if(req.method!=='POST')return json({error:'method_not_allowed'},405);
 try{
  const b=await req.json(),client=db();
  if(['claim','finish'].includes(b.action)){
   const secret=Deno.env.get('AGENT_SECRET');
   if(!secret||req.headers.get('x-agent-secret')!==secret)return json({error:'Unauthorized'},403);
   if(typeof b.worker_id!=='string')return json({error:'worker_required'},400);
   if(b.action==='claim'){
    const {data,error}=await client.rpc('club_auth_claim',{p_worker:b.worker_id});if(error)throw error;return json({requests:data});
   }
   if(!['done','failed','invalid_credentials','username_taken'].includes(b.status))return json({error:'invalid_status'},400);
   // Successful authentication is written to profiles by the trusted Desk only.
   const {error}=await client.from('club_auth_requests').update({status:b.status,gizmo_user_id:b.gizmo_user_id||null,cipher:null}).eq('id',b.id).eq('worker_id',b.worker_id).eq('status','running');if(error)throw error;return json({ok:true});
  }
  if(b.action!=='app_logout'&&maintenanceBlocks(await maintenanceEnabled(client),b.initData)){
   return json(maintenanceError,503);
  }
  // The app outside Telegram: sign in with the club nick and password; the app keeps its own random key.
  if(['app_login','app_status','app_logout'].includes(b.action)){
   const keyOk=(v:unknown)=>typeof v==='string'&&/^[A-Za-z0-9_-]{40,100}$/.test(v);
   if(b.action==='app_logout'){if(keyOk(b.appToken))await client.rpc('club_app_logout',{p_token_hash:await sha256hex(b.appToken)});return json({ok:true})}
   if(!keyOk(b.secret))return json({error:'Обновите приложение'},400);
   if(b.action==='app_status'){
    if(typeof b.request_id!=='string')return json({error:'Запрос не найден'},400);
    const {data,error}=await client.rpc('club_app_login_status',{p_id:b.request_id,p_secret_hash:await sha256hex(b.secret)});if(error)throw error;return json(data);
   }
   if(typeof b.username!=='string'||!b.username.trim()||b.username.length>254||typeof b.password!=='string'||!b.password.trim()||b.password.length>64)return json({error:'Заполните никнейм / телефон и пароль (1–64 символа)'},400);
   const secret=Deno.env.get('AGENT_SECRET');if(!secret)throw Error('not_configured');
   const id=crypto.randomUUID(),iv=randomBytes(12),key=createHash('sha256').update('1shot-auth-v2:'+secret).digest();
   const cipher=createCipheriv('aes-256-gcm',key,iv);cipher.setAAD(new TextEncoder().encode(id));
   const encrypted=cipher.update(JSON.stringify({action:'login',username:b.username.trim(),password:b.password}),'utf8');const tail=cipher.final();
   const encoded=btoa(String.fromCharCode(...new Uint8Array([...iv,...encrypted,...tail,...cipher.getAuthTag()])));
   const {error}=await client.rpc('club_app_login',{p_id:id,p_cipher:encoded,p_secret_hash:await sha256hex(b.secret),p_key:await sha256hex(b.username.trim().toLowerCase())});if(error)throw error;
   return json({request_id:id});
  }
  let user:number;try{user=await who(b,client)}catch{return json({error:'Войдите в аккаунт заново'},403)}
  if(b.action==='password_help'){
   const {data,error}=await client.rpc('club_command',{p_user:user,p_kind:'password_request',p_payload:{},p_request:b.request_id});if(error)throw error;
   return json({request_id:data});
  }
  if(b.action==='password_submit'){
   const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
   if(typeof b.grant_id!=='string'||!uuid.test(b.grant_id)||typeof b.request_id!=='string'||!uuid.test(b.request_id)||typeof b.password!=='string'||!b.password.trim()||Array.from(b.password).length>64)return json({error:'Проверьте разрешение и пароль'},400);
   b.grant_id=b.grant_id.toLowerCase();b.request_id=b.request_id.toLowerCase();
   const secret=Deno.env.get('AGENT_SECRET');if(!secret)throw Error('not_configured');
   const iv=randomBytes(12),key=createHash('sha256').update('1shot-password-v1:'+secret).digest(),cipher=createCipheriv('aes-256-gcm',key,iv);
   cipher.setAAD(new TextEncoder().encode(b.grant_id+':'+b.request_id));
   const body=cipher.update(JSON.stringify({password:b.password}),'utf8'),tail=cipher.final();
   const encoded=btoa(String.fromCharCode(...new Uint8Array([...iv,...body,...tail,...cipher.getAuthTag()])));
   const {data,error}=await client.rpc('club_password_submit',{p_id:b.grant_id,p_user:user,p_request:b.request_id,p_cipher:encoded,p_length:Array.from(b.password).length});if(error)throw error;
   return json({status:data});
  }
  if(b.action==='register')return json({error:'Регистрация теперь только после очного подтверждения администратора'},409);
  if(b.action==='registration_status'){
   const {data,error}=await client.rpc('club_registration_status',{p_user:user});if(error)throw error;return json({registration:data});
  }
  if(b.action==='registration_cancel'){
   const {error}=await client.rpc('club_registration_cancel',{p_user:user});if(error)throw error;return json({ok:true});
  }
  if(b.action==='status'){
   const {data,error}=await client.from('club_auth_requests').select('status,created_at,gizmo_user_id').eq('id',b.request_id).eq('telegram_id',user).single();if(error)throw error;
   if(['pending','running'].includes(data.status)&&Date.now()-Date.parse(data.created_at)>180000)return json({status:'failed'});
   if(data.status!=='done')return json({status:data.status==='running'?'pending':data.status});
   const {data:profile,error:pe}=await client.from('profiles').select('telegram_id,gizmo_user_id,username,first_name,last_name').eq('telegram_id',user).eq('gizmo_user_id',data.gizmo_user_id).single();if(pe)throw pe;
   return json({status:'done',profile});
  }
  if(!['login','register_application'].includes(b.action))return json({error:'invalid_action'},400);
  if(typeof b.username!=='string'||!b.username.trim()||b.username.length>254||typeof b.password!=='string'||b.password.length<1||!b.password.trim()||b.password.length>64)return json({error:'Заполните никнейм / телефон и пароль (1–64 символа)'},400);
  const payload:Record<string,unknown>={action:b.action,username:b.username.trim(),password:b.password};
  if(b.action==='register_application'){
   if(!/^[\p{L}\p{N}_.-]{3,30}$/u.test(b.username)||!['first_name','last_name'].every(k=>typeof b[k]==='string'&&b[k].trim()&&b[k].length<=45)||typeof b.mobile_phone!=='string'||!/^\+?[0-9 ()-]{7,20}$/.test(b.mobile_phone)||![1,2].includes(b.sex)||typeof b.birth_date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(b.birth_date))return json({error:'Заполните все поля регистрации корректно'},400);
   const birth=new Date(b.birth_date+'T00:00:00Z');if(!Number.isFinite(birth.getTime())||birth.toISOString().slice(0,10)!==b.birth_date||birth.getTime()>Date.now()||Date.now()-birth.getTime()>111*366*86400000)return json({error:'Проверьте дату рождения'},400);
   for(const key of ['first_name','last_name','mobile_phone','sex','birth_date'])payload[key]=b[key];
   if(b.promo_code!==undefined&&b.promo_code!==null&&b.promo_code!==''){
    if(typeof b.promo_code!=='string'||!/^[A-Za-z0-9_-]{2,32}$/.test(b.promo_code.trim()))return json({error:'Промокод: латинские буквы, цифры, _ или -'},400);
    payload.promo_code=b.promo_code.trim().toUpperCase();
   }
  }
  const secret=Deno.env.get('AGENT_SECRET');if(!secret)throw Error('not_configured');
  const id=crypto.randomUUID(),iv=randomBytes(12),key=createHash('sha256').update('1shot-auth-v2:'+secret).digest();
  const cipher=createCipheriv('aes-256-gcm',key,iv);cipher.setAAD(new TextEncoder().encode(id));
  const encrypted=cipher.update(JSON.stringify(payload),'utf8');const tail=cipher.final();
  const bytes=new Uint8Array([...iv,...encrypted,...tail,...cipher.getAuthTag()]);
  const encoded=btoa(String.fromCharCode(...bytes));
  if(b.action==='register_application'){
   const {password:_password,action:_action,...summary}=payload;
   const {data,error}=await client.rpc('club_registration_submit',{p_id:id,p_user:user,p_data:summary,p_cipher:encoded});if(error)throw error;
   return json({request_id:data,status:'awaiting_admin'});
  }
  const {error}=await client.rpc('club_auth_enqueue',{p_id:id,p_user:user,p_cipher:encoded});if(error)throw error;
  return json({request_id:id});
 }catch(e){const error=e as {code?:string,message?:string};return json({error:error.code==='P0001'?error.message:'Обновлённый сервис входа недоступен. Обратитесь в клуб'},error.code==='P0001'?429:503)}
});
