/* Local PostgreSQL WASM fixture. npm install @electric-sql/pglite@0.3.15 in an isolated path. */
const {PGlite}=require('@electric-sql/pglite'), fs=require('node:fs'), assert=require('node:assert/strict');
(async()=>{
 const db=new PGlite(),W='00000000-0000-4000-8000-000000000033',B='00000000-0000-4000-8000-000000000022';
 const fixture=`
 create role anon; create role authenticated; create role service_role;
 create table club_settings(id boolean primary key, enabled boolean, booking_backend text,app_maintenance boolean);
 create table club_worker(worker_id uuid primary key,lease_until timestamptz);
 create table club_native_schedule(id boolean,worker_id uuid, observed_at timestamptz,reservations jsonb);
 create table profiles(telegram_id bigint,gizmo_user_id int);
 create table club_native_bookings(id uuid primary key,host_id text,gizmo_id int,gizmo_user_id int,telegram_id bigint,
 starts_at timestamptz,ends_at timestamptz,status text,remote_phase text,cancel_probe boolean default false,seat_release_requested boolean default false,changed_at timestamptz,message text);
 create function club_native_hall_pc(text) returns boolean language sql as $$select $1 in('15','25','104')$$;
 create function club_native_worker(uuid,text,jsonb) returns jsonb language sql as $$select '{"ok":true}'::jsonb$$;
 insert into club_settings values(true,true,'gizmo',false);
 insert into club_worker values('${W}',now()+interval '10 min');
 insert into club_native_schedule values(true,'${W}',now(),'[]');
 insert into profiles values(2,44);
 insert into club_native_bookings(id,host_id,gizmo_id,gizmo_user_id,telegram_id,starts_at,ends_at,status)
 values('${B}','15',7,44,2,now()-interval '10min',now()+interval '30min','confirmed');
 update club_native_schedule set reservations=(select jsonb_agg(jsonb_build_object('gizmo_id',gizmo_id,'host_id',host_id,'starts_at',starts_at,'ends_at',ends_at)) from club_native_bookings);
 `; await db.exec(fixture);
 const filename='supabase/migrations/20261220190137_native_attendance_all_hosts.sql';
 await db.exec('begin;'+fs.readFileSync(filename,'utf8')+';commit;');
 const {rows:[data]}=await db.query("select jsonb_build_object('observed_at',observed_at,'reservations',reservations,'recent_app_ids','[]'::jsonb) d from club_native_schedule"),
    rpc=async(op,p,w=W)=>(await db.query('select public.club_native_worker($1::uuid,$2::text,$3::jsonb) as r',[w,op,JSON.stringify(p)])).rows[0].r;
 const ref={id:B,gizmo_id:7},entered=(await db.query("select (now()-interval '1min')::text as t")).rows[0].t,payload={...ref,played_at:entered};
 assert.equal((await rpc('sync',data.d)).attendance_jobs,undefined);
 const sync=await rpc('sync',{...data.d,attendance_version:2});assert.equal(sync.attendance_jobs.length,1);assert.equal(sync.attendance_jobs[0].host_id,'15');
 assert.equal((await rpc('attend_claim',{...payload,gizmo_id:8})).ok,false);
 assert.equal((await rpc('attend_claim',{...payload,played_at:'2000-01-01T10:00:00Z'})).ok,false);
 assert.equal((await rpc('attend_claim',payload,'00000000-0000-4000-8000-000000000044')).ok,false);
 assert.equal((await rpc('attend_done',ref)).ok,false);
 await db.exec('update club_native_bookings set cancel_probe=true');assert.equal((await rpc('attend_claim',payload)).ok,false);
 await db.exec("update club_native_bookings set cancel_probe=false,remote_phase='queued'");assert.equal((await rpc('attend_claim',payload)).ok,false);
 await db.exec("update club_native_bookings set remote_phase=null; update profiles set gizmo_user_id=45");assert.equal((await rpc('attend_claim',payload)).ok,false);
 await db.exec("update profiles set gizmo_user_id=44");assert.equal((await rpc('attend_claim',payload)).ok,true);
 assert.equal((await rpc('attend_claim',payload)).ok,false);
 assert.equal((await rpc('attend_unsent',ref)).ok,true);assert.equal((await rpc('attend_claim',payload)).ok,true);
 assert.equal((await rpc('attend_done',ref)).ok,true);assert.equal((await rpc('attend_done',ref)).ok,true);
 assert.equal((await rpc('attend_unsent',ref)).ok,false);const done=(await db.query('select status,attend_done_at is not null as done from club_native_bookings')).rows[0];
 assert.deepEqual(done,{status:'completed',done:true});assert.equal((await rpc('sync',{...data.d,attendance_version:2})).attendance_jobs.length,0);
 const grants=(await db.query("select has_function_privilege('anon','club_native_worker(uuid,text,jsonb)','execute') a,has_function_privilege('authenticated','club_native_worker(uuid,text,jsonb)','execute') b,has_function_privilege('service_role','club_native_worker(uuid,text,jsonb)','execute') c")).rows[0];assert.deepEqual(grants,{a:false,b:false,c:true});
 await db.close();console.log('PASS PostgreSQL: migration, permissions, legacy sync, exact reference/lease/identity/time, racing intents, unsent, idempotent finalization.');
})().catch(e=>{console.error(e);process.exit(1)});
