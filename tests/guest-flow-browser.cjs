const {chromium}=require('playwright-core');
const binary=require('@sparticuz/chromium').default;
const fs=require('node:fs');
const assert=require('node:assert/strict');

(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM || await binary.executablePath(),args:process.env.CHROMIUM?['--no-sandbox','--disable-dev-shm-usage']:binary.args,headless:true});
 try {
  const page=await browser.newPage({viewport:{width:340,height:581},timezoneId:'America/New_York',reducedMotion:'reduce'});
  page.setDefaultTimeout(7500);
  const base=Date.UTC(2026,11,4,20),at=m=>new Date(base+m*60000).toISOString();
  await page.clock.install({time:base});
  let online=true,owns=false,attendance=null,schedule=[],rows=[],viewer=777,accountWhen=at(0),accountReady=true;
  const hosts=['104','105','106','11'].map(host_id=>({host_id,updated_at:at(0),status:host_id==='106'?'busy':'free'}));
  const readActions=[],writes=[],errors=[];
  page.on('pageerror',e=>errors.push(String(e.message)));
  await page.addInitScript(()=>{
   window.Telegram={WebApp:{initData:'fixture',initDataUnsafe:{user:{id:123}},ready(){},expand(){},enableClosingConfirmation(){},setHeaderColor(){},setBackgroundColor(){}}};
  });
  const calendar=()=>({ready:online,instant_login:true,server_time:at(0),valid_for_ms:30000,
   cancel_started:true,self_cancel_started:true,remote_start_hosts:['104'],observed_at:at(0),hosts:hosts.map(h=>h.host_id==='104'?{...h,status:'free'}:h),reservations:schedule});
  const desk=()=>({online,valid_for_ms:online?30000:0});
  await page.route('**/*',async r=>{
   const u=new URL(r.request().url());
   if(u.host==='club.test'){
    const name=u.pathname==='/'?'index.html':u.pathname.slice(1);
    const file=fs.existsSync('miniapp/'+name)?'miniapp/'+name:name;
    return fs.existsSync(file)&&fs.statSync(file).isFile()?r.fulfill({path:file}):r.fulfill({status:404});
   }
   if(u.host==='telegram.org')return r.fulfill({body:'',contentType:'text/javascript'});
   if(r.request().method()==='OPTIONS')return r.fulfill({status:204,headers:{'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'*'}});
   if(u.pathname.endsWith('/hosts'))return r.fulfill({json:{hosts}});
   if(!/\/club-(bookings|auth)$/.test(u.pathname))return r.abort();
   const body=r.request().postDataJSON();readActions.push(body.action);
   if(u.pathname.endsWith('/club-auth')){
    if(body.action!=='login')return r.fulfill({status:400,json:{error:'No login action'}});
    assert.equal(body.username,'7cool-agent','login keeps a nickname, including numeric prefix');
    owns=true;return r.fulfill({json:{status:'already_logged_in',gizmo_user_id:777,username:'7cool-agent'}});
   }
   switch(body.action){
    case 'capabilities': return r.fulfill({json:{booking_backend:'gizmo',enabled:true,protocol:2,poll_bundle:1,guest_snapshot:1,desk:desk()}});
    case 'native_schedule':return r.fulfill({json:calendar()});
    case 'guest_snapshot':{
     if(!owns)return r.fulfill({status:403,json:{error:'Требуется вход'}});
     const me={data:{username:'7cool-agent',balance:935,available_time:4500,session:attendance},updated_at:accountWhen};
     return r.fulfill({json:{booking_backend:'gizmo',hosts,desk:desk(),server_time:at(0),bookings:[],native_bookings:rows,
      viewer:{telegram_id:123,gizmo_user_id:viewer},ready:{account:online&&accountReady,schedule:online},schedule:calendar(),account:me,commands:[]}});
    }
    case 'native_create':
     writes.push(body);
     rows=[{...body,status:'confirmed',changed_at:at(0)}];return r.fulfill({status:202,json:{id:body.id,status:'confirmed'}});
    case 'native_start':
     writes.push(body);rows=rows.map(b=>({...b,status:'start_queued'}));return r.fulfill({status:202,json:{id:body.id,status:'start_queued'}});
    case 'native_cancel':
     writes.push(body);rows=rows.map(b=>({...b,status:'cancel_queued'}));return r.fulfill({status:202,json:{ok:true}});
    case 'food_state':return r.fulfill({json:{menu_version:'1',menu:body.menu?[{id:1,name:'Морс',group:'Напитки',price:120}]:null,account:owns,desk:online,seat:attendance?.host_id||null,orders:[]}});
    default:return r.fulfill({status:400,json:{error:'Неожиданный вызов: '+body.action}});
   }
  });
  const refresh=async()=>{
   const snapshot=owns?page.waitForResponse(r=>r.request().method()==='POST'&&r.url().endsWith('/club-bookings')&&r.request().postDataJSON().action==='guest_snapshot'):null;
   await page.evaluate(()=>dispatchEvent(new Event('club:resume')));
   if(snapshot){await (await snapshot).finished();await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))))}
  };
  await page.goto('https://club.test/');
  await page.locator('#app.active').waitFor();
  await page.waitForFunction(()=>window.nativeBooking?.calendarReady===true);
  assert.deepEqual(await page.locator('.bottom-nav .nav-btn').allInnerTexts(),['Зал','Моя бронь','Маркет','Профиль']);
  assert.equal(await page.locator('#auth').isHidden(),true,'no mandatory login for public browsing');
  assert.match(await page.locator('#guest-hall-status').innerText(),/189 ₽.*229 ₽/);
  await page.locator('#guest-prices').click();
  await page.getByText('Тарифы и акции',{exact:true}).waitFor();
  assert.equal(await page.locator('#ov-tariffs').getByText('1 час',{exact:true}).first().isVisible(),true);
  await page.locator('#nav-hall').click();
  assert.equal(await page.locator('#ps5-seat').getAttribute('aria-label'),'Позвонить и забронировать PS5');
  await page.locator('#ps5-seat').click();
  await page.locator('#club-contact[open]').waitFor();await page.locator('#club-contact .contact-close').click();
  // Public future booking starts with time and duration, not a PC.
  await page.locator('#guest-later').click();await page.locator('[data-zone="z1"].ztab').click();
  assert.equal(await page.locator('#guest-seat-list [data-guest-seat]').count(),0);
  schedule=[{host_id:'105',starts_at:at(30),ends_at:at(210)}];await refresh();
  await page.locator('#guest-begin').selectOption(String(base+30*60000));
  await page.locator('#guest-length').selectOption('180');
  await page.locator('#guest-seat-list [data-guest-seat="104"]').waitFor();
  assert.equal(await page.locator('#guest-seat-list [data-guest-seat="105"]').count(),0,'conflicting PC is not promised');
  await page.locator('#guest-seat-list').getByRole('button',{name:'Любой свободный в этом зале'}).click();
  await page.getByLabel('Телефон или ник').fill('7cool-agent');
  await page.locator('#btn-login').click();await page.getByLabel('Пароль',{exact:true}).fill('club-fixture');
  await page.locator('#btn-login').click();
  await page.locator('#club-booking[open]').waitFor();
  assert.match(await page.locator('#gizmo-seat').innerText(),/104/);
  const reserve=page.locator('#gizmo-submit');
  assert.match(await reserve.getAttribute('aria-label'),/23:30.*02:30.*МСК/s);
  assert.equal(await page.locator('#gizmo-summary').count(),0,'no bulky quote panel');
  assert.match(await page.locator('#gizmo-pay-note').innerText(),/Оплата в клубе/);
  const originalViewport=page.viewportSize();
  for(const [width,height] of [[340,576],[390,844]]){
   await page.setViewportSize({width,height});
   await page.evaluate(()=>document.querySelector('.gizmo-book-scroll').scrollTop=0);
   const fit=await reserve.evaluate(e=>{const box=e.getBoundingClientRect();const hit=document.elementFromPoint(box.x+box.width/2,box.y+box.height/2);return box.top>=0&&box.bottom<=innerHeight&&e.contains(hit)});
   assert.equal(fit,true,'reserve action is already on screen before scrolling at '+width+'×'+height);
  }
  await page.setViewportSize(originalViewport);
  assert.equal(await page.evaluate(()=>JSON.stringify(sessionStorage).includes('club-fixture')),false,'do not persist password with guest intent');
  assert.equal(writes.length,0,'login and selected offer do not create a booking');
  await page.locator('#gizmo-submit').click();
  const waiting=page.locator('#booking-wait');
  await waiting.getByText('Бронь подтверждена',{exact:true}).waitFor();
  assert.equal(writes[0].host_id,'104');
  assert.equal(writes[0].starts_at,at(30));assert.equal(writes[0].ends_at,at(210));
  assert.equal(await page.locator('#hall-area').isHidden(),true);
  await waiting.getByRole('button',{name:'Посмотреть зал',exact:true}).click();
  await page.locator('#hall-area').waitFor();
  assert.match(await page.locator('#guest-hall-status').innerText(),/Режим просмотра/);
  await page.locator('#guest-now').click();
  const seat105=page.locator('[data-guest-seat="105"]');
  await seat105.waitFor();assert.equal(await seat105.getAttribute('aria-disabled'),'true');
  await seat105.evaluate(b=>b.click());
  assert.equal(await page.locator('#club-booking[open]').count(),0);
  assert.equal(writes.length,1,'no second booking through read-only hall');
  await page.locator('#nav-my').click();
  await waiting.getByText('ПК 104',{exact:true}).waitFor();
  online=false;await refresh();
  await page.locator('#club-health:not([hidden])').waitFor();
  assert.match(await page.locator('#club-health').innerText(),/Обновлено в/);
  assert.equal(await page.locator('#wait-cancel').isDisabled(),true);
  assert.equal(await page.locator('#wait-start').isDisabled(),true);
  assert.equal(await page.evaluate(async()=>{try{await apiFetch(SUPA+'/club-bookings',{method:'POST',body:JSON.stringify({action:'native_cancel',id:'fixture'})});return false}catch{return true}}),true);
  assert.equal(writes.length,1,'offline runtime gate blocks direct stale cancel');
  await page.locator('#nav-hall').click();await page.locator('#guest-prices').click();
  assert.equal(await page.locator('#ov-tariffs.open').isVisible(),true,'offline tariffs not blocked by a modal');
  await page.locator('#nav-my').click();
  assert.equal(await waiting.isVisible(),true,'last-known owner booking is readable offline');
  online=true;await page.locator('.da-retry').click();
  await page.locator('#club-health').waitFor({state:'hidden'});
  attendance={key:'ended',host_id:'105'};accountWhen=at(-4);accountReady=false;
  hosts[0].status='busy';hosts[0].updated_at=at(-0.15); // newer authoritative schedule says free
  await refresh();
  await page.waitForFunction(()=>window.clubMyState().session===null&&!document.getElementById('wait-start').disabled);
  assert.match(await waiting.innerText(),/Пришёл раньше/);
  schedule.push({host_id:'104',starts_at:at(3),ends_at:at(20)});
  await refresh();
  await page.waitForFunction(()=>document.getElementById('wait-start').disabled);
  assert.equal(writes.length,1,'an intervening booking blocks early handoff');
  schedule.pop();hosts[0].updated_at=at(0);await refresh();
  await page.waitForFunction(()=>window.nativeBooking.remoteStartStatus('104',new Date(Date.now()+1800000).toISOString(),new Date(Date.now()+3600000).toISOString())==='busy');
  assert.equal(writes.length,1,'same-time conflicting live status remains blocked');
  hosts[0].updated_at=at(-0.15);accountReady=true;accountWhen=at(0);await refresh();
  await page.locator('#session-screen').getByText('ПК 105',{exact:true}).waitFor();
  assert.equal(await waiting.isHidden(),true,'confirmed session elsewhere cannot be displaced');
  accountReady=false;accountWhen=at(-4);await refresh();
  await waiting.getByRole('button',{name:'Запустить',exact:true}).waitFor();
  await page.locator('#wait-start').click();await page.locator('#ui-confirm .ok').click();
  await waiting.getByText('Запрос на вход отправлен',{exact:true}).waitFor();
  assert.equal(writes.at(-1).action,'native_start');
  assert.equal(writes.at(-1).id,rows[0].id);
  rows=rows.map(b=>({...b,status:'attended',changed_at:at(0)}));
  accountReady=true;accountWhen=at(0);hosts[0].status='free';
  attendance={key:'session-104',host_id:'104'};
  await refresh();
  await page.locator('#session-screen').getByText('ПК 104',{exact:true}).waitFor();
  assert.equal(await page.locator('#nav-my').innerText(),'Мой ПК');
  assert.match(await page.locator('#session-screen').innerText(),/Зона 100|STANDART/i);
  assert.equal(await page.locator('#btn-input-lock-own-pc').isVisible(),false,'ordinary PC does not get a lock capability');
  await page.locator('#nav-food').click();
  const market=page.locator('#ov-food');
  await market.getByText('Морс',{exact:true}).waitFor();
  assert.match(await market.innerText(),/Онлайн-заказы выключены/);
  assert.equal(await market.locator('.food-add').count(),0,'production read-only market does not pretend to sell');
  await page.locator('#nav-profile').click();
  await page.getByText(/Баланс клуба · обновлён/).waitFor();
  assert.equal(await page.locator('#ov-profile .bal-topup').count(),0,'paused top-up not offered');
  // A review outlives the scheduled interval and continues disabling new bookings.
  attendance=null;rows=[{...rows[0],status:'review',starts_at:at(-90),ends_at:at(-30),message:'Ждём сверку с клубом',review_reference:'ABC-123'}];
  await page.locator('#nav-my').click();await refresh();
  await waiting.getByText('Уточняем статус',{exact:true}).waitFor();
  assert.match(await waiting.innerText(),/ABC-123/);
  assert.equal(await page.locator('#wait-cancel').isDisabled(),true);
  assert.equal(await waiting.getByRole('button',{name:'Связаться с клубом'}).isVisible(),true);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  assert.equal(readActions.includes('guest_snapshot'),true);
  assert.equal(readActions.includes('native_list'),false,'bundled account and native list drive a consistent guest view');
  viewer=888;await refresh();
  await page.locator('#auth.active #l-user').waitFor();
  assert.equal(await waiting.isVisible(),false,'account remap never displays previous booking');
  assert.equal(await page.evaluate(()=>localStorage.getItem('1shot.waitingBooking')),null);
  assert.deepEqual(errors,[]);
  console.log('Guest flow PASS: sign-in optional, PS5 phone only, signed retained time through midnight, compatible list, owner-only read mode, stale read/view, atomic session state, paused payment and durable review.');
 } finally {await browser.close()}
})().catch(err=>{console.error(err);process.exit(1)});
