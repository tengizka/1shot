import assert from 'node:assert/strict';
import {PGlite} from 'npm:@electric-sql/pglite@0.3.14';
Deno.test('real Desk login RPC and verified attendance obey Gizmo mode/lease/availability',async()=>{
 const db=new PGlite(),worker=crypto.randomUUID();const check=(v:unknown)=>{if(!v)throw Error('assertion failed')};const fail=async(f:()=>Promise<unknown>)=>{try{await f()}catch{return}throw Error('expected rejection')};
 try{
  await db.exec(`create role anon;create role authenticated;create role service_role;
  create table profiles(telegram_id bigint primary key,gizmo_user_id integer,username text,first_name text,last_name text);
  create table hosts_cache(host_id text primary key,status text,updated_at timestamptz,zone text,gizmo_host_id integer);
  create table reservations(id uuid primary key default gen_random_uuid(),telegram_id bigint,host_id text,duration_hours numeric,price numeric,status text default 'pending',created_at timestamptz default now());
  insert into profiles values(100,7,'guest','','');insert into hosts_cache values('104','free',now(),'100',50),('102','free',now(),'100',51),('103','busy',now(),'100',52),('1','free',now(),'ps5',1);`);
  for(const name of ['202609250006_club_desk_beta.sql','202609250007_club_sessions.sql','202609250008_strict_booking.sql','202609250009_auth_v2.sql','202609250010_arrival_time.sql','202609250011_economy_poll.sql','202609250012_admin_tools.sql'])await db.exec(await Deno.readTextFile('supabase/migrations/'+name));
  for (const migration of ['202611140048_booking_arrived_notes.sql','202611270001_native_bookings.sql',
    '202611290001_native_bookings_free_hosts.sql','20261202005009_gizmo_instant_entry.sql',
    '20261202014800_miniapp_cancel_started_reservation.sql','20261202023554_desk_cancel_started_reservation.sql',
    '20261204002343_desk_instant_entry.sql','20261204002400_desk_arrival.sql']) await db.exec(await Deno.readTextFile('supabase/migrations/'+migration));
  await db.exec('update club_settings set enabled=true,flow_version=2');await db.query('select club_worker_lease($1)',[worker]);await db.exec('update club_worker set protocol=2');
  const q = async(sql:string,args:unknown[]=[]) => (await db.query<{r:any}>(sql,args)).rows[0]?.r;
  const rpc=(action:string,data:object={},w=worker)=>q('select club_native_worker($1,$2,$3) r',[w,action,JSON.stringify(data)]);
  await db.exec("update club_settings set booking_backend='drain'");
  const slots:any[]=[]; const sync=(state='free')=>rpc('sync',{arrival_protocol:1,cancel_started:true,observed_at:new Date(Date.now()-10).toISOString(),
    hosts:[{host_id:'104',status:state},{host_id:'102',status:'free'},{host_id:'103',status:'busy'}],reservations:slots});
  await sync();await db.exec("update club_settings set booking_backend='gizmo'");
  const request=crypto.randomUUID();
  const login=(host:string,id=request,w=worker)=>q("select club_admin_booking($1,'login',$2,null,'guest',$3,7) r",[w,host,id]);
  const id=await login('104');assert.equal(await login('104'),id);
  await assert.rejects(login('102',crypto.randomUUID(),crypto.randomUUID()),/не готова/);
  const fields=await q("select to_jsonb(b) r from club_bookings b where id=$1",[id]);
  check(fields.instant && fields.admin_created && fields.telegram_id===null && fields.gizmo_user_id===7);
  assert.equal(await q("select club_worker_transition($1,$2,$3,'checkin_pending',null,null,null) r",[worker,id,fields.status]),true);
  await assert.rejects(login('103',crypto.randomUUID()),/свободный/);
  await db.exec("update club_bookings set status='completed';update club_worker set lease_until=now()+interval '5 minutes'");
  await db.exec("update club_native_schedule set observed_at=now()-interval '31 seconds'");
  await assert.rejects(login('102',crypto.randomUUID()),/проверить расписание/);
  const arrival=crypto.randomUUID(),ref={id:arrival,gizmo_id:74};
  slots.push({host_id:'104',gizmo_id:74,starts_at:new Date(Date.now()-3600000).toISOString(),
    ends_at:new Date(Date.now()+3600000).toISOString()});
  await db.query("insert into club_native_bookings(id,gizmo_id,telegram_id,gizmo_user_id,host_id,starts_at,ends_at,status) values($1,74,100,7,'104',$2,$3,'confirmed')",[arrival,slots[0].starts_at,slots[0].ends_at]);
  assert.equal((await sync()).arrival_jobs[0].id,arrival);
  await assert.rejects(login('104',crypto.randomUUID()),/скоро бронь/);
  assert.equal((await rpc('arrival_claim',ref)).ok,false);
  await sync('busy');
  await assert.rejects(rpc('arrival_claim',ref,crypto.randomUUID()),/lease_expired/);
  assert.equal((await rpc('arrival_claim',ref)).ok,true);
  assert.equal((await rpc('arrival_claim',ref)).ok,false);
  slots.pop();
  assert.equal((await sync('busy')).arrival_jobs[0].seat_release_requested,true);
  assert.equal((await rpc('arrival_done',ref)).ok,true);
  assert.equal((await rpc('arrival_done',ref)).ok,true);
  assert.equal(await q('select status r from club_native_bookings where id=$1',[arrival]),'completed');
  await db.query("update club_native_bookings set status='review',starts_at=now()-interval '2 hours',ends_at=now()-interval '1 minute' where id=$1",[arrival]);
  await sync('busy');
  assert.equal(await q('select status r from club_native_bookings where id=$1',[arrival]),'completed');
  const start = Math.ceil((Date.now()+360000)/300000)*300000;
  const reserve=()=>q("select club_native_create(100,$1,'104',$2,$3) r",[crypto.randomUUID(),
    new Date(start).toISOString(),new Date(start+1800000).toISOString()]);
  await assert.rejects(reserve(),/занят/); await sync('free'); assert.equal((await reserve()).status,'queued');
  await assert.rejects(db.exec("insert into reservations(host_id,status) values('102','pending')"),/оформляются в Gizmo/);
  for (const role of ['anon','authenticated','service_role']) assert.equal(await q(
    "select has_function_privilege($1,'club_native_worker_before_arrival(uuid,text,jsonb)','execute') r",[role]),false);
 }finally{await db.close()}
});
