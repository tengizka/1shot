const {chromium}=require('playwright-core'),binary=require('@sparticuz/chromium').default,fs=require('fs'),assert=require('assert/strict');
(async()=>{
 const browser=await chromium.launch({executablePath:await binary.executablePath(),args:binary.args,headless:true});
 try{
  const page=await browser.newPage({viewport:{width:390,height:844}});const errors=[],requests=[];let rows=[],session=null,passwordRequest=null;const commands=[];
  page.on('pageerror',e=>errors.push(e.message));page.on('dialog',d=>d.accept());
  await page.addInitScript(()=>{window.Telegram={WebApp:{initData:'test-signed',initDataUnsafe:{user:{id:123}},ready(){},expand(){},enableClosingConfirmation(){},setHeaderColor(){},setBackgroundColor(){}}};localStorage.setItem('1shot_v2_profile',JSON.stringify({telegram_id:123,username:'guest',gizmo_user_id:7}))});
  await page.route('**/*',route=>{
   const url=new URL(route.request().url());
   if(url.host==='club.test'){
    if(url.pathname==='/avatar.svg')return route.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><circle cx="32" cy="32" r="30" fill="white"/></svg>'});
    const rawPath=url.pathname==='/'?'index.html':url.pathname.slice(1);const file=fs.existsSync('miniapp/'+rawPath)?'miniapp/'+rawPath:rawPath;if(fs.existsSync(file))return route.fulfill({contentType:file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':file.endsWith('.woff2')?'font/woff2':'text/html',body:fs.readFileSync(file)});
   }
   if(url.pathname.endsWith('/hosts'))return route.fulfill({contentType:'application/json',body:JSON.stringify({hosts:[11,12,13,14,15,21,22,23,24,25].map(id=>({host_id:String(id),status:'free',updated_at:new Date().toISOString()}))})});
   if(url.pathname.endsWith('/club-bookings')){
    if(route.request().method()==='OPTIONS')return route.fulfill({status:204,headers:{'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'*'}});
    const b=route.request().postDataJSON();requests.push(b);let result={ok:true};
    if(b.action==='capabilities')result={desk:{online:true,valid_for_ms:30000},enabled:true,protocol:2};
    if(b.action==='list')result={bookings:rows};
    if(b.action==='account')result={account:{data:{username:'guest',firstName:'Андрей',lastName:'Тест',birthDate:'2000-01-02',balance:321.5,available_time:5400,session},updated_at:new Date().toISOString()},commands,password_request:passwordRequest,telegram:{first_name:'Андрей',photo_url:'https://club.test/avatar.svg'}};
    if(b.action==='create_v2'){const now=new Date().toISOString();rows.push({id:'b'+rows.length,host_id:b.host_id,mode:b.mode==='instant'?'arrival':b.mode,protocol:2,instant:b.mode==='instant',for_friend:b.for_friend,duration_kind:b.duration_kind,starts_at:now,ends_at:new Date(Date.now()+3600000).toISOString(),hold_until:new Date(Date.now()+3600000).toISOString(),status:b.mode==='instant'?'in_session':'holding'});if(b.mode==='instant')session={key:'session-1',host_id:b.host_id,last_login:now};result={booking_id:rows.at(-1).id}}
    if(b.action==='enter'){const row=rows.find(x=>x.id===b.id);row.status='in_session';session={key:'session-2',host_id:row.host_id,last_login:new Date().toISOString()}}if(b.action==='cancel')rows.find(x=>x.id===b.id).status='cancelled';if(b.action==='command'&&['lock','logout'].includes(b.kind)){result={id:'cmd-'+b.kind+'-'+commands.length};commands.unshift({id:result.id,kind:b.kind,status:'done',message:''})}
    if(b.action==='command'&&['session_lock','session_unlock'].includes(b.kind)){
     result={id:'cmd-'+b.kind};const cmd={id:result.id,kind:b.kind,status:'queued'};commands.unshift(cmd);
     setTimeout(()=>{session.guest_input_lock=b.kind==='session_lock'?'locked':'unlocked';cmd.status='done'},650);
    }
    return route.fulfill({contentType:'application/json',body:JSON.stringify(result)});
   }
   return route.abort();
  });
  await page.goto('https://club.test/');await page.waitForSelector('#splash',{state:'hidden'});await page.waitForSelector('.map-pc.free');await page.waitForFunction(()=>window.clubV2);await page.evaluate(()=>switchZone('vip'));await page.waitForTimeout(500);
  await page.locator('[data-hid="11"]').click();await page.waitForSelector('#instant-mode:not([hidden])');assert.equal(await page.locator('[data-kind="hour"]').count(),0);
  assert.equal(await page.locator('#bk-room').textContent(),'VIP 1');assert.equal(await page.locator('[data-hid="11"]').evaluate(e=>e.classList.contains('picked')),true,'tapped PC stays highlighted');
  await page.waitForTimeout(400);await page.locator('#instant-mode').click();await page.waitForSelector('#oneshot-overlay.open');assert.equal(requests.find(b=>b.action==='create_v2').mode,'instant');
  assert.equal(await page.locator('#club-booking').evaluate(d=>d.open),false,'sheet closes while the logo loader runs');
  await page.waitForSelector('#session-screen:not([hidden])');await page.waitForSelector('#oneshot-overlay',{state:'hidden'});
  assert.equal(await page.locator('#session-screen .session-scene').isVisible(),true,'mascot at the PC');assert.match(await page.locator('#session-screen .session-time').innerText(),/1 ч 30 мин|1 ч 29 мин/);
  assert.equal(await page.locator('#btn-session-manage').count(),0,'no «Управление сессией»');if(process.env.SHOTS)await page.screenshot({path:process.env.SHOTS+'/session.png'});
  const lock=page.locator('#btn-input-lock-own-pc');
  assert.equal(await lock.isVisible(),false,'capability is opt-in');
  session.guest_input_lock='unlocked';
  await page.evaluate(()=>dispatchEvent(new Event('club:resume')));
  await lock.waitFor();assert.equal(await lock.textContent(),'Заблокировать ПК');
  for(const [command,label] of [['session_lock','Разблокировать ПК'],['session_unlock','Заблокировать ПК']]){
   await lock.click();await page.locator('#ui-confirm .ok').click();
   await page.waitForFunction(()=>document.querySelector('#btn-input-lock-own-pc').textContent==='Подтверждаем…');
   await page.waitForFunction(label=>document.querySelector('#btn-input-lock-own-pc').textContent===label,label);
   assert.deepEqual(requests.find(r=>r.kind===command).payload,{session_key:'session-1'});
  }
  await page.locator('#session-screen .sq-rent').click();await page.waitForSelector('#ov-food.open');assert.equal(await page.evaluate(()=>foodScreen.state.section),'rent','«Аренда» opens the rental tab');await page.evaluate(()=>navTo('hall'));await page.waitForSelector('#session-screen:not([hidden])');
  await page.locator('#my-session-banner').evaluate(b=>b.click());await page.waitForSelector('.current-session');assert.equal(await page.locator('.club-reservation input').count(),0);
  assert.equal(await page.locator('#friend-option').count(),0);assert.equal(await page.getByRole('button',{name:'Забронировать для друга',exact:true}).count(),0);
  await page.getByRole('button',{name:'Завершить мою сессию',exact:true}).click();await page.locator('#ui-confirm .ok').click();await page.waitForSelector('#oneshot-overlay.open');await page.waitForFunction(()=>/Сеанс завершён/.test(document.querySelector('#toasts')?.textContent||''));assert.doesNotMatch(await page.locator('body').innerText(),/подтвержд/i);
  const logout=requests.find(b=>b.action==='command'&&b.kind==='logout');assert.equal(logout.payload.session_key,'session-1');assert.ok(!('gizmo_user_id' in logout));
  await page.waitForSelector('#oneshot-overlay',{state:'hidden'});await page.locator('#nav-profile').click();await page.waitForSelector('.prof-ava img');
  assert.equal(await page.locator('#prof-name').textContent(),'Андрей');assert.match(await page.locator('#prof-balance').textContent(),/321/);assert.equal(await page.locator('#account-birthday').inputValue(),'2000-01-02');assert.equal(await page.locator('#account-birthday').getAttribute('readonly'),'');assert.equal(await page.locator('.profile-booking').count(),0);assert.equal(await page.locator('#ov-profile #club-my-bookings').count(),0);
  if(await page.locator('#account-toggle').isVisible())await page.locator('#account-toggle').click();
  assert.equal(await page.locator('#edit-account [name=username]').count(),0,'the nickname is the phone, not editable');
  assert.equal(await page.locator('#edit-account input:not([disabled]):visible').count(),0,'the guest edits nothing here');assert.equal(await page.locator('#edit-account .btn-main').isVisible(),false,'no empty save button');
  assert.match(await page.locator('#edit-account .club-note').textContent(),/Ник для входа — твой номер телефона/);
  await page.locator('#request-password').click();await page.locator('#ui-confirm .ok').click();assert.ok(requests.some(b=>b.kind==='password_request'));
  rows.push({id:'scheduled-own',ends_at:new Date(Date.now()+1800000).toISOString(),host_id:'21',status:'holding',mode:'scheduled',protocol:2,starts_at:new Date().toISOString(),hold_until:new Date(Date.now()+1800000).toISOString()});
  for(const status of ['done','rejected']){
   passwordRequest={kind:'password_request',status,message:status==='done'?'Услуга предоставлена: пароль проверен в Gizmo':'Закрыта без выполнения'};await page.waitForFunction(s=>document.querySelector('#password-result')?.dataset.status===s,status);await page.evaluate(()=>navTo('hall'));await page.waitForSelector('#session-screen:not([hidden])');
   assert.equal(await page.locator('#club-booking[open]').count(),0,'session must not force a popup');
   assert.equal(await page.locator('#btn-lock-own-pc').count(),0,'one-way lock is no longer offered');
   await page.locator('#my-session-banner').evaluate(b=>b.click());await page.waitForSelector('.current-session');assert.match(await page.locator('.current-session').innerText(),/ПК 11/);await page.locator('#club-close').click();
   await page.locator('#nav-profile').click();await page.waitForFunction(s=>document.querySelector('#password-result')?.dataset.status===s,status);assert.match(await page.locator('#password-result').innerText(),status==='done'?/Услуга предоставлена/:/без выполнения/);
   assert.equal(await page.locator('#club-my-bookings').count(),0);assert.doesNotMatch(await page.locator('#ov-profile').innerText(),/gizmo/i);await page.evaluate(()=>navTo('hall'));
  }
  assert.equal(await page.locator('#hall-area').isVisible(),false);assert.equal(await page.locator('#session-screen').isVisible(),true);
  session=null;await page.evaluate(()=>dispatchEvent(new Event('club:resume')));await page.waitForFunction(()=>!document.getElementById('app').classList.contains('session-mode'));
  const waiting=page.locator('#booking-wait');await waiting.waitFor();
  assert.match(await waiting.innerText(),/ПК 21/);assert.equal(await page.locator('#hall-area').isVisible(),false);
  await waiting.getByRole('button',{name:'Отменить бронь',exact:true}).click();
  await page.locator('#ui-confirm .ok').click();await waiting.waitFor({state:'hidden'});
  assert.ok(requests.some(b=>b.action==='cancel'&&b.id==='scheduled-own'));
  await page.locator('[data-hid="23"]').click();await page.locator('#club-submit').click();await waiting.waitFor();
  assert.match(await waiting.innerText(),/ПК 23/);assert.equal(await page.locator('#booking-bar').isVisible(),false);
  if(process.env.SHOTS)await page.screenshot({path:process.env.SHOTS+'/bk-wait.png'});
  await waiting.getByRole('button',{name:'Запустить',exact:true}).click();
  await page.locator('#ui-confirm .ok').click();await page.waitForSelector('#session-screen:not([hidden])');
  assert.ok(requests.some(b=>b.action==='enter'&&b.id===rows.at(-1).id));
  assert.equal(await waiting.isVisible(),false);
  assert.deepEqual(errors,[]);
  console.log('v2 UI passed: direct entry, no code, friend flow removed, current session/logout, real cached balance, avatar, profile edit, immutable birthday and admin password request.');
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exit(1)});
