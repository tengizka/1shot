/* Integration regression in disposable PGlite; no live bookings, accounts or operations. */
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
   '202609250006_club_desk_beta','202609250007_club_sessions','202609250011_economy_poll','202611270001_native_bookings',
   '202611280001_miniapp_maintenance','20261202014800_miniapp_cancel_started_reservation',
   '20261204004836_desk_104_arrival_and_input_lock_pilot',
   '20261204030000_native_guest_start_cancel','20261204040000_native_remote_start_hall',
   '20261204060000_booking_recovery',
  ])await db.exec(fs.readFileSync('supabase/migrations/'+name+'.sql','utf8'));
  const q=async(sql,p=[])=> (await db.query(sql,p)).rows[0]?.r;
  const worker=randomUUID(),id=randomUUID(),oldLock=randomUUID(),draft=randomUUID(),clean=randomUUID(), instant=Date.now();
  const t=min=>new Date(instant+min*60000).toISOString();
  const w=(op,data={})=>q('select club_native_worker($1,$2,$3) r',[worker,op,JSON.stringify(data)]);
  const review=(op,data={},rid=id,wid=worker)=>q('select club_booking_review($1,$2,$3,$4) r',[wid,rid,op,JSON.stringify(data)]);
  const prove=async(proof,rid=id)=>review('evidence',{proof,version:(await review('inspect',{},rid)).version},rid);
  const list=u=>q('select club_guest_native_list($1) r',[u]);
  const state=u=>q('select club_guest_snapshot($1) r',[u]);
  const row=uuid=>q('select status r from club_native_bookings where id=$1',[uuid]);
  const insert=(uuid,status,remote=null,started=-60,end=-10)=>db.query(
   'insert into club_native_bookings(id,telegram_id,gizmo_user_id,host_id,starts_at,ends_at,status,gizmo_id,remote_phase) values($1,101,77,\'104\',$2,$3,$4,$5,$6)',
   [uuid,t(started),t(end),status,uuid===id?4:uuid===draft?5:6,remote]);
  await q('select club_worker_lease($1) r',[worker]);
  await db.exec("update club_settings set enabled=true,flow_version=2,booking_backend='drain';update club_worker set protocol=2,lease_until=now()+interval '10 minutes'");
  await w('sync',{cancel_started:true,self_cancel_version:2,remote_start_version:2,observed_at:new Date(Date.now()-100).toISOString(),
    hosts:[{host_id:'104',status:'free'}],reservations:[]});
  await db.exec("update club_settings set booking_backend='gizmo'");
  await w('sync',{cancel_started:true,self_cancel_version:2,remote_start_version:2,observed_at:new Date(Date.now()-10).toISOString(),
    hosts:[{host_id:'104',status:'busy',availability_state:'restarting',userId:12345,phone:'private-synthetic'}],reservations:[]});
  const restart=(await q('select club_native_public_schedule() r')).hosts[0];
  assert.equal(restart.availability_state,'restarting');assert.equal(restart.status,'busy');
  assert.equal(restart.userId,undefined);assert.equal(restart.phone,undefined);
  await insert(id,'review','remove_unknown');
  await w('sync',{cancel_started:true,self_cancel_version:2,remote_start_version:2,observed_at:new Date(Date.now()-10).toISOString(),
    hosts:[{host_id:'104',status:'free'}],reservations:[]});
  assert.equal(await row(id),'review');assert.equal((await review('list',{},null)).reviews.length,1);
  assert.equal((await list(101))[0].id,id);assert.deepEqual(await list(102),[]);
  assert.equal((await state(101)).native_bookings[0].id,id);
  await assert.rejects(review('assign',{assignee:'Смена А'},id,randomUUID()),/lease_expired/);
  await assert.rejects(review('resolve',{comment:'Нет доказательств'}),/ответственного/);
  await review('assign',{assignee:'Смена А'});
  await assert.rejects(review('resolve',{comment:'Проверено'}),/сверьте/);
  await prove('unavailable');
  await assert.rejects(review('resolve',{comment:'Нет доступа'}),/не подтвердил/);
  const staleVersion=(await review('inspect')).version;
  await db.query('update club_native_bookings set changed_at=now() where id=$1',[id]);
  await assert.rejects(review('evidence',{proof:'detached',version:staleVersion}),/изменилась/);
  await prove('detached');
  assert.equal((await review('resolve',{comment:'Обнаружена запись с подтверждённым снятием места'})).ok,true);
  assert.equal(await row(id),'completed');assert.equal((await list(101))[0].status,'attended');
  assert.equal((await review('list',{},null)).reviews[0].resolution,'completed');
  await insert(draft,'review',null,-5,40);
  await review('assign',{assignee:'Смена Б'},draft);await prove('not_found',draft);
  await assert.rejects(review('resolve',{comment:'Запись не найдена'},draft),/не подтвердил/);
  await prove('inactive',draft);
  await review('resolve',{comment:'Точная запись отменена'},draft);
  assert.equal(await row(draft),'cancelled');
  const orphan=randomUUID();
  await db.query("insert into club_native_bookings(id,telegram_id,gizmo_user_id,host_id,starts_at,ends_at,status) values($1,101,77,'104',$2,$3,'review')",[orphan,t(10),t(30)]);
  await review('assign',{assignee:'Смена Б'},orphan);
  await review('evidence',{proof:'active',observed_gizmo_id:1010,version:(await review('inspect',{},orphan)).version},orphan);
  await review('resolve',{comment:'Найден точный идентификатор заявки в записи Gizmo'},orphan);
  assert.equal(await q('select gizmo_id r from club_native_bookings where id=$1',[orphan]),1010);
  assert.equal(await row(orphan),'confirmed');
  await insert(clean,'review','queued',-10,20);
  assert.equal((await review('list',{},null)).reviews.filter(r=>!r.resolved_at).length,0);
  assert((await list(101)).some(r=>r.id===clean&&r.status==='start_queued'));
  await db.query("insert into club_commands(id,telegram_id,gizmo_user_id,kind,payload,status,request_id) values($1,101,78,'logout','{}','queued',gen_random_uuid())",[oldLock]);
  assert.deepEqual((await state(101)).commands,[]);
  await assert.rejects(q("select club_command(101,'lock','{}',gen_random_uuid()) r"),/больше недоступна/);
  // Public APIs cannot invoke RPCs directly, or view the staff's notes.
  await db.exec('set role anon');
  await assert.rejects(state(101),/permission denied/);await assert.rejects(review('list',{},null),/permission denied/);
  await assert.rejects(db.exec('select * from club_booking_reviews'),/permission denied/);
  console.log('Booking recovery SQL PASS: expiry does not resolve uncertainty; private recovery, attributed evidence, no blind replay, active guest snapshot, no legacy lock');
 }finally{await db.close()}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
