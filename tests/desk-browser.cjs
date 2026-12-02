const {chromium}=require('playwright-core'),binary=require('@sparticuz/chromium').default,fs=require('fs'),assert=require('assert/strict');
(async()=>{
 const browser=await chromium.launch({executablePath:await binary.executablePath(),args:binary.args,headless:true});
 try{
  const page=await browser.newPage({viewport:{width:1120,height:760}});const errors=[];page.on('pageerror',e=>errors.push(e.message));page.on('dialog',d=>{errors.push('native dialog: '+d.message());d.accept()});
  await page.addInitScript(()=>{
   const gizmoStart=Date.now()+3600000;
   window.calls=[];window.resets=[{id:'r1',gizmo_user_id:7,telegram_id:123},{id:'r2',gizmo_user_id:8,telegram_id:124},{id:'r3',gizmo_user_id:9,telegram_id:125}];let rows=[{id:'b1',username:'guest',host_id:'14',mode:'arrival',duration_kind:'hour',status:'holding',protocol:2,starts_at:'2026-09-25T12:00:00Z',ends_at:'2026-09-25T13:00:00Z',hold_until:'2026-09-25T13:00:00Z'},{id:'b2',guest_name:'Звонок',host_id:'21',mode:'scheduled',duration_kind:'range',status:'holding',protocol:2,admin_created:true,gizmo_user_id:null,admin_note:'Придут втроём',starts_at:'2026-09-25T15:00:00Z',ends_at:'2026-09-25T15:30:00Z',hold_until:'2026-09-25T15:30:00Z'}];
   rows.push({...rows[0],id:'old-direct',host_id:'106',status:'attention',instant:true,message:'Gizmo: превышено время ожидания ответа'},
    {...rows[0],id:'old-review',host_id:'105',status:'attention',message:'Gizmo: превышено время ожидания ответа'});
   window.pywebview={api:{snapshot:async()=>({online:true,last_sync:Date.now()/1000,protocol_ready:true,rows,gizmo_bookings_at:new Date().toISOString(),gizmo_bookings:[{gizmo_id:9,host_id:'15',account_id:77,guest_name:'Анна Иванова',starts_at:new Date(gizmoStart).toISOString(),ends_at:new Date(gizmoStart+3600000).toISOString()}],alerts:1,notifications:[{id:1,kind:'created',created_at:'2026-10-08T09:00:00Z'}],error:'',sync_error:'',hosts:[{host_id:'14',status:'reserved'}],password_requests:resets,password_ready:true,password_grants:[],sound:{preset:'soft',volume:50,repeat:20,enabled:true}}),booking_note:async(id,note)=>{calls.push(['note',id,note]);return {ok:true}},cancel_booking:async id=>{calls.push(['cancel',id]);if(id==='b1')rows[0].status='cancel_requested';else rows=rows.filter(r=>r.id!==id);return {ok:true}},sound_settings:async s=>{calls.push(['sound',s]);return s},test_sound:async()=>calls.push(['test_sound']),preview_sound:async p=>{calls.push(['preview',p]);return {ok:true}},host_info:async()=>({free:true}),booking_guest:async id=>({user:{username:'guest',firstName:'Андрей',mobilePhone:'+79991234567'},gizmo_user_id:7,telegram_id:123}),prepare_password_request:async id=>{calls.push(['prepare',id]);return {user:{id:7,username:'request_guest'}}},authorize_guest_password:async(...args)=>{calls.push(['authorize',...args]);resets=resets.filter(r=>r.id!==args[1]);return {ok:true}},resolve_password_request:async(id,outcome,confirmed)=>{calls.push(['resolve',id,outcome,confirmed]);resets=resets.filter(r=>r.id!==id);return {ok:true,synced:true}},search_accounts:async query=>({users:[{id:7,username:'guest',firstName:'Андрей',mobilePhone:'+79991234567',group_name:'Клиенты'}]}),select_account:async id=>({user:{id,username:'guest',firstName:'Андрей',group_name:'Клиенты'}}),find_account:async username=>({user:{id:7,username,firstName:'Андрей'}}),reset_password:async(id,username,password)=>{calls.push(['reset',id,username,password.length]);return {ok:true}},close:async()=>calls.push(['close']),minimize:async()=>{},maximize:async()=>{},quit:async()=>{},acknowledge:async()=>{}}};
   document.addEventListener('DOMContentLoaded',()=>window.dispatchEvent(new Event('pywebviewready')));
  });
  await page.route('**/*',route=>{const url=new URL(route.request().url());if(url.host==='desk.test'){const file='desktop/'+(url.pathname==='/'?'index.html':url.pathname.slice(1));if(fs.existsSync(file))return route.fulfill({contentType:file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':file.endsWith('.woff2')?'font/woff2':file.endsWith('.svg')?'image/svg+xml':file.endsWith('.png')?'image/png':'text/html',body:fs.readFileSync(file)})}return route.abort()});
  await page.goto('https://desk.test/');await page.waitForSelector('.desk-pc');assert.equal(await page.locator('.desk-pc').count(),30);
  // Locked for a booking: green lock on the PC, hover shows who booked.
  const pc14=page.locator('#desk-map [data-host-id="14"]');await page.waitForFunction(()=>document.querySelector('#desk-map [data-host-id="14"]')?.dataset.who);
  assert.equal(await pc14.locator('.booking-lock').isVisible(),true,'green lock on the booked PC');assert.match(await pc14.getAttribute('data-who'),/guest/);
  assert.equal(await page.locator('#desk-map [data-host-id="15"] .booking-lock').isVisible(),false);
  await pc14.hover();if(process.env.SHOTS)await page.screenshot({path:process.env.SHOTS+'/desk-lock.png'});await page.mouse.move(0,0);
  assert.equal(await page.locator('#sound-presets button').count(),5);assert.equal(await page.locator('#mute,#sound-repeat,#sound-preset,[data-panel="bookings"],#reminder-editors,#club-management-gate').count(),0);assert.equal(await page.getByRole('button',{name:'Увидел',exact:true}).count(),0);assert.equal(await page.locator('.notice-card,#alert,#reminder-history').count(),0,'club events are on-screen notices, not panels');
  assert.deepEqual(await page.locator('#grid .booking-section').allTextContents(),['Из мини-аппа · 1','От админа · 1','Gizmo · 1'],'mini-app and admin bookings are two lists');
  const nextTime=await page.evaluate(()=>new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Moscow',hour:'2-digit',minute:'2-digit'}).format(Date.parse(current.gizmo_bookings[0].starts_at)));
  assert.equal(await page.locator('[data-host-id="15"] .future-booking-mark').textContent(),'В '+nextTime);
  const gizmoCard=page.locator('[data-booking-id="gizmo-9-15"]');
  assert.equal(await gizmoCard.locator('.native-card-name').innerText(),'Анна Иванова');
  assert.match(await gizmoCard.innerText(),/Gizmo Manager.*Бронь № 9/s);
  assert.doesNotMatch(await gizmoCard.innerText(),/Аккаунт Gizmo/);
  const b2=page.locator('[data-booking-id="b2"]');assert.match(await b2.locator('.booking-note').textContent(),/Придут втроём/);
  assert.equal(await page.locator('#grid .btn-seat').count(),0);
  assert.equal(await page.locator('#grid [data-booking-id="old-direct"],#grid [data-booking-id="old-review"],#desk-map .attention').count(),0);
  assert.doesNotMatch(await page.locator('#grid').innerText(),/превышено время ожидания/);
  await page.locator('#desk-map [data-host-id="105"]').click({button:'right'});
  await page.evaluate(()=>renderHostMenu());
  const removeOld=page.locator('#host-menu [data-action="cancel-review"]');
  await removeOld.click();
  await removeOld.click();
  await page.waitForFunction(()=>calls.some(c=>c[0]==='cancel'&&c[1]==='old-review'));
  await b2.locator('.btn-note').click();await b2.locator('.booking-note-edit textarea').fill('Придут вчетвером');await b2.locator('.booking-note-edit button').click();await page.waitForFunction(()=>calls.some(c=>c[0]==='note'));assert.deepEqual(await page.evaluate(()=>calls.find(c=>c[0]==='note')),['note','b2','Придут вчетвером']);
  if(process.env.SHOTS)await page.screenshot({path:process.env.SHOTS+'/bookings.png'});
  await b2.getByRole('button',{name:'Отменить бронь',exact:true}).click();
  await b2.getByRole('button',{name:'Отменить бронь',exact:true}).click();
  await page.waitForSelector('[data-booking-id="b2"]',{state:'detached'});
  await page.evaluate(()=>calls=calls.filter(c=>c[0]!=='cancel'));
  await page.waitForSelector('#desk-splash',{state:'detached'});await page.evaluate(()=>document.fonts.ready);assert.ok(await page.evaluate(()=>[...document.fonts].some(f=>f.family==='Unbounded'&&f.status==='loaded')));
  await page.setViewportSize({width:900,height:600});assert.ok(await page.evaluate(()=>document.documentElement.scrollHeight<=innerHeight));assert.equal(await page.locator('footer').count(),0);await page.locator('.desk-pc.reserved').click();assert.equal(await page.locator('#host-menu').isVisible(),false,'left click only picks the PC');assert.match(await page.locator('[data-booking-id="b1"]').getAttribute('class'),/focus/);await page.locator('.desk-pc.reserved').click({button:'right'});assert.equal(await page.locator('#host-menu').isVisible(),true,'right click opens quick actions');await page.keyboard.press('Escape');await page.locator('.guest-details summary').click();await page.waitForFunction(()=>document.querySelector('.guest-details').textContent.includes('+79991234567'));await page.getByRole('button',{name:'Отменить бронь',exact:true}).click();assert.equal(await page.evaluate(()=>calls.some(c=>c[0]==='cancel')),false,'first tap only arms');await page.getByRole('button',{name:'Отменить бронь',exact:true}).click();assert.deepEqual(await page.evaluate(()=>calls.find(c=>c[0]==='cancel')),['cancel','b1']);
  await page.locator('[data-panel="sound"]').click();await page.locator('#sound-volume').fill('25');await page.locator('#sound-volume').dispatchEvent('change');await page.locator('[data-preset="bell"]').click();await page.waitForFunction(()=>calls.filter(c=>c[0]==='sound').length>=2);assert.deepEqual(await page.evaluate(()=>calls.filter(c=>c[0]==='sound').at(-1)[1]),{preset:'bell',volume:25,enabled:true});assert.ok(await page.evaluate(()=>calls.some(c=>c[0]==='preview'&&c[1]==='bell')));
  for(let i=0;i<5;i++)await page.locator('.arcade-egg').click();await page.waitForSelector('#arcade:not([hidden]) .arcade-tile');assert.equal(await page.locator('.arcade-tile').count(),5,'five mascot games');
  for(let i=0;i<5;i++){await page.locator('.arcade-tile').nth(i).click();await page.keyboard.down(' ');await page.waitForTimeout(250);await page.keyboard.up(' ');await page.locator('#arcade canvas').click({position:{x:300,y:200}});await page.waitForTimeout(250);if(process.env.SHOTS)await page.screenshot({path:process.env.SHOTS+'/arcade-'+i+'.png'});await page.locator('.arcade-back').click()}
  await page.keyboard.press('Escape');assert.equal(await page.locator('#arcade').isHidden(),true,'Esc closes the arcade');
  await page.locator('.group-tab[data-group="guests"]').click();await page.locator('section:not([hidden]) .subnav button[data-page="accounts"]').click();await page.locator('#account-search').fill('guest');await page.getByRole('button',{name:'Найти',exact:true}).click();await page.locator('#account-options button').first().click();await page.waitForSelector('#reset-user:not([hidden])');await page.locator('#new-password').fill('test-password');await page.locator('#identity-checked').check();await page.locator('#reset-user').getByRole('button',{name:'Сменить пароль',exact:true}).click();await page.waitForFunction(()=>document.querySelector('#account-message').textContent.includes('Новый пароль'));assert.equal(await page.locator('#new-password').inputValue(),'');
  await page.locator('#password-requests [data-request-id="r1"]').getByRole('button',{name:'Проверить аккаунт и разрешить'}).click();
  assert.equal(await page.locator('#identity-checked').isChecked(),false);
  assert.equal(await page.locator('#new-password').isVisible(),false);
  await page.locator('#identity-checked').check();
  await page.getByRole('button',{name:'Разрешить ввод пароля на телефоне'}).click();
  await page.waitForFunction(()=>calls.some(c=>c[0]==='authorize'));
  assert.deepEqual(await page.evaluate(()=>calls.find(c=>c[0]==='authorize')),['authorize','password_request','r1',7,'request_guest',true,false]);
  for(const id of ['r2','r3']){
   await page.locator('#password-requests [data-request-id="'+id+'"]').getByRole('button',{name:'Закрыть без выполнения'}).click();
  }
  assert.deepEqual(await page.evaluate(()=>calls.filter(c=>c[0]==='resolve')),[['resolve','r2','rejected',true],['resolve','r3','rejected',true]]);
  await page.waitForSelector('#password-requests .reset-request',{state:'detached'});
  await page.locator('[aria-label="Скрыть в трей"]').click();assert.ok(await page.evaluate(()=>calls.some(c=>c[0]==='close')));assert.deepEqual(errors,[]);
  console.log('Desk UI passed: local Unbounded, 30-PC map, admin cancellation, sound settings, verified account reset UI, custom window controls.');
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exit(1)});
