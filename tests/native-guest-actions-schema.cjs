/* Isolated PostgreSQL fixtures; never contacts Supabase or a real club. */
const {PGlite}=require('@electric-sql/pglite');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {randomUUID}=require('node:crypto');
async function main(){
 const db=new PGlite();
 try{
  await db.exec(`create role anon;create role authenticated;create role service_role;
   create table profiles(telegram_id bigint primary key,gizmo_user_id integer);
   create table hosts_cache(host_id text primary key,status text,updated_at timestamptz,zone text);
   create table reservations(id uuid primary key default gen_random_uuid(),telegram_id bigint,host_id text,duration_hours numeric,price numeric,status text default 'pending',created_at timestamptz default now());
   insert into profiles values(101,77),(102,78);
  `);
  for(const name of [
   '202609250006_club_desk_beta','202609250007_club_sessions','202611270001_native_bookings',
   '202611280001_miniapp_maintenance','20261202014800_miniapp_cancel_started_reservation',
   ...(fs.existsSync('supabase/migrations/20261204004836_desk_104_arrival_and_input_lock_pilot.sql')?
    ['20261204004836_desk_104_arrival_and_input_lock_pilot']:['20261204002400_desk_arrival','20261204003000_guest_input_lock_pilot']),
   '20261204030000_native_guest_start_cancel','20261204040000_native_remote_start_hall',
  ])await db.exec(fs.readFileSync('supabase/migrations/'+name+'.sql','utf8'));
  const q=async(sql,p=[])=> (await db.query(sql,p)).rows[0]?.r;
  const worker=randomUUID(),id=randomUUID(),other=randomUUID(), instant=new Date().getTime();
  const t=min=>new Date(instant+min*60000).toISOString();
  const from=t(60),to=t(120), prior={host_id:'104',gizmo_id:51,starts_at:t(1),ends_at:t(40)};
  let seat='free', list=[{host_id:'104',gizmo_id:52,starts_at:from,ends_at:to}];
  const w=(op,data={},wid=worker)=>q('select club_native_worker($1,$2,$3) r',[wid,op,JSON.stringify(data)]);
  const sync=(pilot=true)=>w('sync',{cancel_started:true,self_cancel_version:2,
   ...(pilot==='all'?{remote_start_version:2}:pilot?{remote_start_pc:'104',arrival_protocol:1}:{}),
   observed_at:new Date(Date.now()-100).toISOString(),
   hosts:[{host_id:'104',status:seat},{host_id:'105',status:'free'},{host_id:'15',status:'free'},{host_id:'1',status:'free'},{host_id:'900',status:'free'}],reservations:list});
  const start=(u=101,uuid=id)=>q('select club_native_start($1,$2) r',[u,uuid]);
  const cancel=(u=101,uuid=id)=>q('select club_native_cancel($1,$2) r',[u,uuid]);
  const cal=()=>q('select club_native_public_schedule() r');
  const lookup=(column,uuid=id)=>q('select '+column+' r from club_native_bookings where id=$1',[uuid]);
  await q('select club_worker_lease($1) r',[worker]);
  await db.exec("update club_settings set enabled=true,flow_version=2,booking_backend='drain';update club_worker set protocol=2,lease_until=now()+interval '10 minutes'");
  await sync();await db.exec("update club_settings set booking_backend='gizmo'");
  await db.query("insert into club_native_bookings(id,telegram_id,gizmo_user_id,host_id,starts_at,ends_at,status,gizmo_id) values($1,101,77,'104',$2,$3,'confirmed',52)",[id,from,to]);
  await assert.rejects(start(102),/не найдена/);assert.equal(await cancel(102),false);
  await sync(false);assert.deepEqual((await cal()).remote_start_hosts,[]);await assert.rejects(start(),/запустить нельзя/);
  list.push(prior);await sync();await assert.rejects(start(),/запустить нельзя/);list.pop();
  seat='busy';await sync();await assert.rejects(start(),/запустить нельзя/);seat='free';await sync();
  await db.exec("update club_native_schedule set observed_at=now()-interval '31 seconds'");await assert.rejects(start(),/запустить нельзя/);
  await sync();assert.deepEqual((await cal()).remote_start_hosts,['104']);
  assert.equal((await start()).status,'start_queued');assert.equal((await start()).status,'start_queued');
  assert.equal(await lookup('status'),'review');assert.equal(await cancel(),false);
  const mid=await cal();assert(mid.reservations.some(r=>r.host_id==='104'&&Date.parse(r.starts_at)<Date.now()+1000&&Date.parse(r.ends_at)===Date.parse(from)));
  let current=(await sync()).remote_jobs[0], receipt={id,token:current.token};
  assert.equal((await w('remote_login_permit',{id,token:randomUUID()})).ok,false);
  // A relink between the guest tap and processing cannot start the previous identity.
  await db.exec('update profiles set gizmo_user_id=99 where telegram_id=101');
  assert.equal((await w('remote_login_permit',receipt)).ok,false);
  await db.exec('update profiles set gizmo_user_id=77 where telegram_id=101');
  assert.equal((await w('remote_login_permit',receipt)).ok,true);
  assert.equal((await w('remote_login_permit',receipt)).ok,false);
  assert.equal((await w('remote_remove_permit',receipt)).ok,false);
  assert.equal((await w('remote_done',receipt)).ok,false);
  seat='busy';assert.equal((await sync()).remote_jobs[0].phase,'login_sent');
  assert.equal((await w('remote_remove_permit',receipt)).ok,true);
  assert.equal((await w('remote_remove_permit',receipt)).ok,false);
  assert.equal((await w('remote_done',receipt)).ok,true);
  assert.equal((await start()).status,'attended');assert.equal(await lookup('status'),'completed');

  // A started native reservation on a busy seat can be cancelled by its owner, but not another.
  const cf=t(-5),ct=t(60);
  await db.query("insert into club_native_bookings(id,telegram_id,gizmo_user_id,host_id,starts_at,ends_at,status,gizmo_id) values($1,101,77,'104',$2,$3,'confirmed',83)",[other,cf,ct]);
  list=[{host_id:'104',gizmo_id:83,starts_at:cf,ends_at:ct}];await sync();
  assert.equal((await cal()).self_cancel_started,true);assert.equal(await cancel(102,other),false);
  assert.equal(await cancel(101,other),true);assert.equal(await cancel(101,other),true);
  assert.equal((await w('claim')).job.id,other);const cRef={id:other,gizmo_id:83};
  assert.equal((await w('self_cancel_permit',cRef)).ok,true);assert.equal((await w('self_cancel_permit',cRef)).ok,false);
  await w('finish',{id:other,status:'review'});assert.equal((await sync()).cancel_probes[0].id,other);
  assert.equal((await w('self_cancel_done',cRef)).ok,true);assert.equal(await lookup('status',other),'cancelled');
  // Cancel accepted while create is inflight: finish queues cancellation atomically, no success notice.
  const third=randomUUID();await db.query("insert into club_native_bookings(id,telegram_id,gizmo_user_id,host_id,starts_at,ends_at,status,claimed_by) values($1,101,77,'104',$2,$3,'creating',$4)",[third,from,to,worker]);
  assert.equal(await cancel(101,third),true);
  assert.equal((await w('finish',{id:third,gizmo_id:67,status:'confirmed'})).notify,undefined);
  assert.equal(await lookup('status',third),'cancel_queued');
  // A new physical seat needs no 104 flags; an older Desk does not accept a job for that seat.
  const fourth=randomUUID();
  await db.query("insert into club_native_bookings(id,telegram_id,gizmo_user_id,host_id,starts_at,ends_at,status,gizmo_id) values($1,102,78,'105',$2,$3,'confirmed',1052)",[fourth,from,to]);
  list=[{host_id:'105',gizmo_id:1052,starts_at:from,ends_at:to}];
  await sync();await assert.rejects(start(102,fourth),/запустить нельзя/);
  await sync('all');assert.deepEqual((await cal()).remote_start_hosts,['104','105','15']);
  await assert.rejects(start(101,fourth),/не найдена/);
  assert.equal((await start(102,fourth)).status,'start_queued');
  assert.equal((await sync('all')).remote_jobs[0].host_id,'105');
  assert.deepEqual((await sync()).remote_jobs,[]);
  await sync('all');
  const job=(await sync('all')).remote_jobs[0];
  const proof={id:fourth,token:job.token};
  await db.exec('update club_settings set native_remote_start_enabled=false where id');
  assert.deepEqual((await cal()).remote_start_hosts,[]);
  assert.equal((await w('remote_login_permit',proof)).ok,false);
  await db.exec('update club_settings set native_remote_start_enabled=true where id');
  assert.equal((await w('remote_login_permit',proof)).ok,true);
  await db.exec('set role anon');await assert.rejects(start(),/permission denied/);await assert.rejects(cal(),/permission denied/);
  console.log('Native guest SQL PASS: verified owner, rolling rollout and worker lease, stale/conflicting data, no replay, silent writer failure, occupied-before-removal, self-cancel and safe in-flight cancellation.');
 }finally{await db.close()}
}
main().catch(e=>{console.error(e.message,e.detail||'',e.where||'');process.exitCode=1});
