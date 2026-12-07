import {PGlite} from 'npm:@electric-sql/pglite@0.3.14';
import assert from 'node:assert/strict';
Deno.test('guest lock pilot binds capability and exact own session', async () => {
 const db=new PGlite();
 try {
  await db.exec(`create role anon;create role authenticated;create role service_role;
   create table profiles(telegram_id bigint primary key,gizmo_user_id integer);
   create table club_accounts(telegram_id bigint primary key,gizmo_user_id integer,updated_at timestamptz,data jsonb);
   create table club_commands(id uuid primary key default gen_random_uuid(),telegram_id bigint,gizmo_user_id int,kind text,payload jsonb,request_id uuid,status text,created_at timestamptz default now(),updated_at timestamptz default now(),message text,constraint club_commands_kind_check check(kind in ('lock')));
   create function club_command(bigint,text,jsonb,uuid) returns uuid language sql as 'select gen_random_uuid()';
   insert into profiles values(100,7),(200,8);
   insert into club_accounts values(100,7,now(),'{"session":{"key":"own","host_id":"104","gizmo_host_id":37,"guest_input_lock":"unlocked"}}');`);
  await db.exec(await Deno.readTextFile('supabase/migrations/20261204003000_guest_input_lock_pilot.sql'));
  const r=(user:number,kind:string,key:string,req=crypto.randomUUID())=>db.query<{id:string}>('select club_command($1,$2,$3,$4) id',[user,kind,JSON.stringify({session_key:key,gizmo_host_id:82}),req]);
  await assert.rejects(r(200,'session_lock','own'));
  await assert.rejects(r(100,'session_lock','different'));
  await assert.rejects(r(100,'session_unlock','own'));
  await db.exec(`update club_accounts set data=jsonb_set(data,'{session,host_id}','"101"');`);
  await assert.rejects(r(100,'session_lock','own'));
  await db.exec(`update club_accounts set data=jsonb_set(data,'{session,host_id}','"104"');`);
  const req=crypto.randomUUID(),id=(await r(100,'session_lock','own',req)).rows[0].id;
  assert.equal((await r(100,'session_lock','own',req)).rows[0].id,id);
  const target=(await db.query<{host:string}>("select payload->>'gizmo_host_id' host from club_commands")).rows[0].host;
  assert.equal(target,'37');
  await db.exec(`update club_accounts set data=jsonb_set(data,'{session,guest_input_lock}','"locked"');`);
  await assert.rejects(r(100,'session_unlock','own'));
  await db.exec("update club_commands set status='done'");
  await r(100,'session_unlock','own');
  await db.exec("set role anon");
  await assert.rejects(r(100,'session_unlock','own'));
 } finally {await db.close()}
});
