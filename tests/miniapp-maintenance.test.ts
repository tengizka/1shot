import assert from 'node:assert/strict';
import {createHash,createHmac} from 'node:crypto';
import {PGlite} from 'npm:@electric-sql/pglite@0.3.14';

Deno.test('maintenance setting defaults open, ignores old commands, and is service-only',async()=>{
 const db=new PGlite();
 try{
  await db.exec('create role anon;create role authenticated;create role service_role;create table club_settings(id boolean primary key);insert into club_settings values(true)');
  await db.exec(await Deno.readTextFile('supabase/migrations/202611280001_miniapp_maintenance.sql'));
  const mode=async(sql:string)=>(await db.query<{mode:boolean}>(sql)).rows[0].mode;
  assert.equal(await mode('select app_maintenance as mode from club_settings'),false);
  assert.equal(await mode('select club_set_app_maintenance(true,7,11) as mode'),true);
  assert.equal(await mode('select club_set_app_maintenance(false,7,12) as mode'),false);
  assert.equal(await mode('select club_set_app_maintenance(true,7,11) as mode'),false);
  await db.exec('set role anon');
  await assert.rejects(db.query('select club_set_app_maintenance(true,7,13)'),/permission denied/);
 }finally{await db.close()}
});

Deno.test('only signed Telegram owner can control or bypass maintenance',async()=>{
 type Handler=(req:Request)=>Response|Promise<Response>;
 const values={SUPABASE_URL:'https://database.example',SUPABASE_SERVICE_ROLE_KEY:'test-service-key',
  TELEGRAM_BOT_TOKEN:'fixture-token',MINIAPP_OWNER_TELEGRAM_ID:'7'};
 const old=Object.keys(values).map(k=>[k,Deno.env.get(k)] as const);
 for(const [k,v] of Object.entries(values))Deno.env.set(k,v);
 const originalServe=Deno.serve,originalFetch=globalThis.fetch;
 let handler:Handler=()=>{throw Error('Missing handler')};
 Deno.serve=((cb:Handler)=>{handler=cb}) as unknown as typeof Deno.serve;
 let enabled=false;
 let writes=0;
 const replies:{chat_id:number;text:string}[]=[];
 const reply=(body:unknown,status=200)=>Response.json(body,{status});
 globalThis.fetch=async(input,init)=>{
  const url=new URL(input instanceof Request?input.url:String(input));
  if(url.hostname==='api.telegram.org'&&url.pathname.endsWith('/sendMessage')){
   replies.push(JSON.parse(String(init?.body)));return reply({ok:true});
  }
  if(url.pathname==='/rest/v1/rpc/club_set_app_maintenance'){
   const data=JSON.parse(String(init?.body));
   assert.equal(data.p_actor,7);assert.ok(data.p_message_id>0);
   enabled=data.p_enabled;writes++;return reply(enabled);
  }
  if(url.pathname==='/rest/v1/club_settings'){
   return reply(url.searchParams.get('select')==='app_maintenance'&&url.searchParams.get('id')==='eq.true'
    && new Headers(init?.headers).get('Accept')!=='application/vnd.pgrst.object+json'
    ?[{app_maintenance:enabled}]:{app_maintenance:enabled,enabled:true,flow_version:2});
  }
  if(url.pathname==='/rest/v1/club_worker')return reply([{protocol:2,lease_until:new Date(Date.now()+10000).toISOString()}]);
  throw Error('Unexpected fixture request: '+url.pathname);
 };
 const token=values.TELEGRAM_BOT_TOKEN;
 const webhook=createHash('sha256').update('1shot-bot:'+token).digest('hex').slice(0,48);
 const signatureKey=createHmac('sha256','WebAppData').update(token).digest();
 const signed=(id:number,username:string)=>{
  const data=new URLSearchParams({auth_date:String(Math.floor(Date.now()/1000)),user:JSON.stringify({id,username})});
  const hash=createHmac('sha256',signatureKey).update([...data].map(([k,v])=>k+'='+v).join('\n')).digest('hex');
  data.set('hash',hash);return data.toString();
 };
 const request=(body:unknown,headers:HeadersInit={})=>new Request('https://edge.example/',{
  method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(body)});
 try{
  await import('../supabase/functions/club-bot/index.ts');
  const bot=handler;
  await import('../supabase/functions/club-bookings/index.ts');
  const booking=handler;
  await import('../supabase/functions/club-auth/index.ts');
  const auth=handler;
  await import('../supabase/functions/reservations/index.ts');
  const legacy=handler;
  const command=(id:number,text:string,secret=webhook,type='private')=>bot(request({message:{
   message_id:writes+1,text,from:{id,username:'teng1zka'},chat:{id,type},
  }},{'x-telegram-bot-api-secret-token':secret}));
  assert.equal((await command(7,'/tech_on','wrong-secret')).status,403);
  await command(7,'/tech_on',webhook,'group');
  await command(8,'/tech_on');assert.equal(writes,0);
  await command(7,'/my_id');assert.match(replies.at(-1)!.text,/^Твой Telegram ID: 7$/);
  await command(7,'/tech_on@oneshotagent');assert.equal(writes,1);assert.equal(enabled,true);
  await command(7,'/tech_status');assert.match(replies.at(-1)!.text,/включены/);assert.equal(writes,1);

  const caps=async(initData:unknown,extra={})=>(await booking(request({action:'capabilities',initData,...extra}))).json();
  assert.equal((await caps(signed(8,'teng1zka'))).maintenance,true);
  assert.equal((await caps('',{telegram_id:7})).maintenance,true);
  const owner=await caps(signed(7,'changed_username'));
  assert.equal(owner.maintenance,false);
  assert.equal(owner.desk.online,true);
  const blocked=await booking(request({action:'state',initData:signed(8,'teng1zka')}));
  assert.equal((await blocked.json()).maintenance,true);
  assert.equal((await booking(request({action:'native_create',initData:signed(8,'teng1zka')}))).status,503);
  assert.equal((await auth(request({action:'app_login'}))).status,503);
  assert.equal((await auth(request({action:'app_logout'}))).status,200);
  assert.equal((await legacy(request({initData:signed(8,'teng1zka'),host_id:'104'}))).status,503);

  await command(7,'/tech_off');assert.equal(enabled,false);
  assert.equal((await caps(signed(8,'teng1zka'))).maintenance,false);
 }finally{
  Deno.serve=originalServe;globalThis.fetch=originalFetch;
  for(const [k,v] of old)if(v===undefined)Deno.env.delete(k);else Deno.env.set(k,v);
 }
});
