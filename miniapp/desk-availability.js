/* A stale heartbeat disables changes, not browsing. The server still enforces the lease. */
(() => {
 const panel=document.createElement('aside');
 panel.id='club-health';
 panel.hidden=true;
 panel.innerHTML='<div class="da-message" role="status"><strong id="club-health-title"></strong><p id="club-health-copy"></p></div><div class="da-actions"><button type="button" class="guest-secondary da-retry">Повторить</button><button type="button" class="guest-secondary da-call">Позвонить</button></div>';
 document.querySelector('.app-header').after(panel);
 const title=panel.querySelector('strong'),copy=panel.querySelector('p');
 const clock=new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Moscow',hour:'2-digit',minute:'2-digit'});
 let blocked=true,manual=false,deadline=0,expiry=null,lastSample=-Infinity,lastGood=null,reason='checking';
 let previous='';
 const set=(el,text)=>{if(el.textContent!==text)el.textContent=text};
 function render(){
  const state=manual?'manual':reason;
  panel.dataset.state=state;
  panel.hidden=!blocked&&!manual;
  panel.querySelector('.da-retry').disabled=state==='checking';
  set(title,state==='checking'?'Проверяем связь с клубом':state==='manual'?'Ведутся техработы':'Клуб пока не отвечает');
  set(copy,(lastGood?'Обновлено в '+clock.format(lastGood)+' МСК. ':'')+
   (state==='checking'?'Можно посмотреть зал и тарифы.':'Просмотр доступен. Изменения подождут связи.'));
  const current=(blocked||manual)+':'+state;
  if(current!==previous){previous=current;document.dispatchEvent(new Event('club:availability'));}
 }
 function block(next){blocked=true;reason=next;render();}
 function expire(){clearTimeout(expiry);expiry=null;deadline=0;block('network');}
 panel.querySelector('.da-retry').onclick=()=>{
  panel.querySelector('.da-retry').disabled=true;
  window.dispatchEvent(new Event('club:resume'));
  setTimeout(()=>{if(panel.dataset.state!=='checking')panel.querySelector('.da-retry').disabled=false},900);
 };
 panel.querySelector('.da-call').onclick=()=>openClubContact();
 window.deskAvailability={
  get blocked(){if(!blocked&&performance.now()>=deadline)expire();return blocked||manual;},
  get manual(){return manual;},
  accept(desk,started,maintenance=false){
   if(started<lastSample)return;lastSample=started;
   clearTimeout(expiry);expiry=null;
   manual=maintenance===true;
   if(manual){deadline=0;block('manual');return;}
   if(!desk||typeof desk.online!=='boolean'||!Number.isFinite(desk.valid_for_ms)){
    deadline=0;block('network');return;
   }
   const left=Math.min(30000,Math.max(0,desk.valid_for_ms))-(performance.now()-started);
   if(!desk.online||left<=0){expire();return;}
   deadline=performance.now()+left;lastGood=Date.now();blocked=false;reason='online';render();expiry=setTimeout(expire,left);
  },
  failure(){if(performance.now()>=deadline){deadline=0;block(manual?'manual':'network');}},
  guard(url,opts){
   if(!this.blocked||String(opts.method||'GET').toUpperCase()==='GET')return;
   let action;try{action=JSON.parse(opts.body||'{}').action}catch{/* Malformed writes stay blocked. */}
   const path=new URL(url,location.href).pathname;
   if(path.endsWith('/club-bookings')&&['capabilities','state','guest_snapshot','list','account','native_schedule','native_list','food_state'].includes(action))return;
   if(path.endsWith('/club-auth')&&action==='status')return;
   throw Error('Клуб пока не отвечает. Изменения недоступны до восстановления связи.');
  }
 };
 document.addEventListener('visibilitychange',()=>{
  if(!document.hidden){clearTimeout(expiry);deadline=0;lastSample=performance.now();block('checking');}
 });
 window.addEventListener('offline',()=>{clearTimeout(expiry);deadline=0;lastSample=performance.now();block('network');});
 window.addEventListener('online',()=>{if(!document.hidden)window.dispatchEvent(new Event('club:resume'));});
 render();
})();
