/* A payment link is not a receipt. Reopen the same request after returning from the bank. */
(()=>{
 const tg=window.Telegram?.WebApp,PAUSED=!window.ONESHOT_SELLING;
 const AMOUNTS=[500,700,1000,2000,3000],MIN=100,MAX=50000;
 const CARD='<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><rect x="2" y="5" width="20" height="14" rx="2"/><path d="M2 10h20"/></svg>';
 const $=id=>document.getElementById(id);
 const rub=n=>n.toLocaleString('ru-RU')+' ₽';
 let dialog,amount=1000,busy=false,pending=null,backArmed=false;
 const storeKey='1shot.topupPending';
 const owner=()=>profile?.gizmo_user_id?String(profile.telegram_id)+':'+profile.gizmo_user_id:'';
 const clean=t=>clubText(String(t||'')).replace(/^HTTP \d+:\s*/,'');
 const balanceText=()=>{
  const text=$('ui-balance')?.textContent||'Баланс недоступен';
  return $('ui-currency')?.hidden===false?text+' ₽':text;
 };
 const call=(action,data={})=>apiFetch(`${SUPA}/club-bookings`,{method:'POST',body:JSON.stringify({action,initData:tg?.initData||'',...data})});
 const sleep=ms=>new Promise(r=>setTimeout(r,ms));
 const fileCache=()=>{try{return JSON.parse(sessionStorage.getItem(storeKey)||'null')}catch{return null}};
 function persist(){
  try{
   if(!pending)sessionStorage.removeItem(storeKey);
   else{const {link,...data}=pending;sessionStorage.setItem(storeKey,JSON.stringify(data))}
  }catch{}
 }
 function current(){
  const mine=owner(),saved=pending||fileCache();
  if(!saved||!mine||saved.owner!==mine){pending=null;persist();return null}
  return pending=saved;
 }
 const status=(text,kind='')=>{const el=dialog.querySelector('.topup-msg');el.textContent=text;el.dataset.kind=kind};
 const paymentBtn=()=>dialog.querySelector('.topup-pay');
 function approvedLink(value){
  try{
   const url=new URL(value);const host=url.hostname.toLowerCase();
   if(url.protocol==='https:'&&!url.username&&!url.password&&['tbank.ru','tinkoff.ru'].some(d=>host===d||host.endsWith('.'+d)))return url.href;
  }catch{}
  return '';
 }
 function draw(){
  const record=current(),blocked=window.deskAvailability?.blocked;
  const input=dialog.querySelector('#topup-amount');
  dialog.querySelector('.topup-now').textContent='Баланс: '+balanceText();
  input.value=(record?.amount||amount||0).toLocaleString('ru-RU');
  input.disabled=busy||!!record;
  for(const chip of dialog.querySelectorAll('[data-sum]')){
   chip.classList.toggle('on',+(chip.dataset.sum)===(record?.amount||amount));chip.disabled=input.disabled;
  }
  const b=paymentBtn();b.disabled=busy||blocked||!owner()||(!record&&amount<MIN);b.onclick=()=>begin(false);
  if(record?.link){
   b.disabled=false;b.textContent='Открыть оплату ещё раз';b.onclick=()=>openLink(record.link);
   dialog.querySelector('.topup-balance-check').hidden=false;
   status(record.opened?'Ждём зачисления. Открытая ссылка не означает, что деньги зачислены.':'Платёжная ссылка готова. Зачисление пока не подтверждено.');
  }else if(record){
   b.textContent=busy?'Проверяем платёж…':'Найти ту же оплату';
   dialog.querySelector('.topup-balance-check').hidden=true;
  }else{
   b.textContent=busy?'Готовим оплату…':amount>=MIN?'Оплатить '+rub(amount):'От '+rub(MIN);
   dialog.querySelector('.topup-balance-check').hidden=true;
  }
 }
 function close(){if(dialog?.open)dialog.close()}
 function build(){
  dialog=document.createElement('dialog');dialog.id='topup';dialog.className='topup';
  dialog.innerHTML=`<button type="button" class="topup-close" aria-label="Закрыть">×</button>
   <h2>Пополнить<br>баланс</h2><p class="topup-now"></p>
   <label class="topup-sum"><input id="topup-amount" type="text" inputmode="numeric" autocomplete="off" aria-label="Сумма пополнения"><span>₽</span></label>
   <div class="topup-chips">${AMOUNTS.map(a=>`<button type="button" data-sum="${a}">${a.toLocaleString('ru-RU')}</button>`).join('')}</div>
   <p class="guest-copy">Бонусы начисляются отдельно по условиям акции.</p><p class="topup-msg" role="status"></p>
   <button type="button" class="btn-main topup-pay"></button><button type="button" class="guest-secondary topup-balance-check" hidden>Обновить баланс</button>`;
  document.body.append(dialog);
  const input=dialog.querySelector('#topup-amount');
  input.oninput=()=>{const n=parseInt(input.value.replace(/\D/g,''),10);amount=Number.isFinite(n)?Math.min(n,MAX):0;draw()};
  dialog.querySelector('.topup-chips').onclick=e=>{const b=e.target.closest('[data-sum]');if(!b)return;amount=+b.dataset.sum;draw()};
  dialog.querySelector('.topup-close').onclick=close;
  dialog.querySelector('.topup-balance-check').onclick=()=>{
   dispatchEvent(new Event('club:resume'));status('Обновляем баланс. Результат оплаты пока не подтверждён.');
  };
  dialog.addEventListener('click',e=>{if(e.target===dialog)close()});
 }
 function open(){
  if(PAUSED||!owner())return;
  if(!dialog)build();
  status('');draw();
  if(!dialog.open)dialog.showModal();
  if(current()&&!pending.link&&!busy)begin(true);
 }
 function openLink(url){
  if(!approvedLink(url)||!current())return;
  pending.opened=true;persist();draw();
  if(tg?.openLink)tg.openLink(url);else window.open(url,'_blank','noopener');
  if(!backArmed){
   backArmed=true;
   const refresh=()=>{
    if(document.hidden)return;
    document.removeEventListener('visibilitychange',refresh);backArmed=false;
    dispatchEvent(new Event('club:resume'));if(dialog?.open)draw();
   };
   document.addEventListener('visibilitychange',refresh);
  }
 }
 async function begin(readOnly){
  const before=owner();
  if(PAUSED||busy||!before||!current()&&(readOnly||amount<MIN)||!readOnly&&window.deskAvailability?.blocked)return;
  if(!pending){pending={owner:before,request:crypto.randomUUID(),amount,id:null};persist();}
  const record=pending;
  busy=true;draw();status('Проверяем платёж…');
  let error='';
  try{
   if(!record.id&&!readOnly){
    const res=await call('command',{kind:'topup',payload:{amount:record.amount},request_id:record.request});
    if(owner()!==before||pending!==record)return;
    if(!res?.id)throw Error('Не получили номер платежа.');
    record.id=res.id;persist();
   }
   if(!record.id){error='Результат неизвестен. Кнопка найдёт ту же оплату, новую не создаст.';return;}
   const until=Date.now()+(readOnly?10000:30000);
   while(Date.now()<until){
    const snapshot=await call('account'),cmd=snapshot.commands?.find(x=>x.id===record.id);
    if(owner()!==before||pending!==record)return;
    if(cmd?.status==='done'){
     const url=approvedLink(cmd.message);
     if(!url){error='Клуб не подтвердил платёжную ссылку. Уточни статус на ресепшене.';return;}
     record.link=url;
     if(!readOnly){busy=false;openLink(url)}
     return;
    }
    if(['rejected','failed'].includes(cmd?.status)){
     pending=null;persist();error=clean(cmd.message)||'Клуб не создал оплату.';return;
    }
    if(cmd?.status==='attention'){error='Результат платежа уточняет клуб. Повторно не создаём.';return;}
    await sleep(1500);
   }
   error='Нет подтверждения от клуба. Найди ту же оплату через эту кнопку.';
  }catch(e){error=clean(e.message)||'Не удалось проверить эту оплату.'}
  finally{
   busy=false;
   if(owner()===before&&dialog?.open){draw();if(error)status(error,'err');}
  }
 }
 function syncChips(){
  for(const chip of document.querySelectorAll('.ov-balance span'))chip.textContent=balanceText();
  if(dialog?.open)dialog.querySelector('.topup-now').textContent='Баланс: '+balanceText();
 }
 function mount(){
  const balance=document.querySelector('.app-header .balance-chip');
  if(balance&&!PAUSED){
   balance.setAttribute('role','button');balance.tabIndex=0;balance.setAttribute('aria-label','Пополнить баланс');
   balance.onclick=open;balance.onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();open()}};
  }
  for(const head of document.querySelectorAll('.overlay .ov-head')){
   const b=document.createElement(PAUSED?'div':'button');b.className='balance-chip ov-balance';
   if(!PAUSED){b.type='button';b.setAttribute('aria-label','Пополнить баланс');b.onclick=open;}
   b.innerHTML=CARD+'<span></span>';head.append(b);
  }
  const card=document.querySelector('#ov-profile .bal-card');
  if(card){
   const b=document.createElement(PAUSED?'small':'button');b.className=PAUSED?'guest-copy':'bal-topup';
   b.textContent=PAUSED?'Пополнение на ресепшене':'Пополнить';
   if(!PAUSED){b.type='button';b.onclick=open;}card.append(b);
  }
  syncChips();
  const src=$('ui-balance');if(src)new MutationObserver(syncChips).observe(src,{childList:true,characterData:true,subtree:true});
  const cur=$('ui-currency');if(cur)new MutationObserver(syncChips).observe(cur,{attributes:true});
 }
 window.oneshotTopup={open,close};document.addEventListener('club:availability',()=>{if(dialog?.open)draw()});
 if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',mount);else mount();
})();
