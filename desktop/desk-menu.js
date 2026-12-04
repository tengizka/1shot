/* Quick actions next to a PC on the hall plan.
   Free PC: Вход · Бронь · Блок · Аренда. Busy PC: who plays, balance and time left (tap a value to copy) + Аренда.
   No system dialogs and no confirmations for routine actions. */
(()=>{
 const ICON={login:'<path d="M10 17l5-5-5-5M15 12H3M14 3h7v18h-7"/>',book:'<rect x="3" y="5" width="18" height="16"/><path d="M3 10h18M8 2v5M16 2v5"/>',lock:'<rect x="5" y="11" width="14" height="10"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',unlock:'<rect x="5" y="11" width="14" height="10"/><path d="M8 11V7a4 4 0 0 1 7.6-1.8"/>',rent:'<rect x="7" y="2" width="10" height="20" rx="5"/><path d="M12 2v7M7 9h10"/>',back:'<path d="M19 12H5m6-6-6 6 6 6"/>',logout:'<path d="M14 3h7v18h-7M10 17l-5-5 5-5M5 12h12"/>',close:'<path d="m6 6 12 12M6 18 18 6"/>'};
 const svg=name=>`<svg viewBox="0 0 24 24" aria-hidden="true">${ICON[name==='cancel-review'?'close':name]}</svg>`;
 const menu=document.createElement('div');menu.id='host-menu';menu.className='host-menu';menu.hidden=true;menu.setAttribute('role','dialog');document.body.append(menu);
 const flash=document.createElement('div');flash.id='desk-flash';flash.setAttribute('role','status');document.body.append(flash);
 let groupReq={},host=null,group=[],view='main',info=null,infoSeq=0,requestId=null,slot=null,working=false,context=false,bookingGuest=null,completedHosts=new Set(),loginPending=null,groupTargets=null,bookingDuration=30;
 const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 function say(text){flash.textContent=text;flash.classList.remove('show');void flash.offsetWidth;flash.classList.add('show');clearTimeout(say.t);say.t=setTimeout(()=>flash.classList.remove('show'),2600)}
 window.deskFlash=say;
 const fresh=()=>current?.last_sync&&Date.now()/1000-current.last_sync<30;
 const statusOf=id=>fresh()?(current.hosts||[]).find(h=>h.host_id===id)?.status||'unknown':'unknown';
 const availability=id=>fresh()?(current.hosts||[]).find(h=>String(h.host_id)===id)?.availability_state:null;
 const activeBooking=id=>(current?.rows||[]).find(b=>b.host_id===id&&!['cancelled','expired','completed'].includes(b.status));
 const ownHold=id=>(current?.rows||[]).find(b=>b.admin_created&&!b.instant&&b.host_id===id&&b.status==='holding');
 const hostButton=id=>document.querySelector(`#desk-map [data-host-id="${CSS.escape(id)}"]`);
 const duration=sec=>{if(!Number.isFinite(sec)||sec<0)return '';const m=Math.round(sec/60);return m>=60?Math.floor(m/60)+' ч '+String(m%60).padStart(2,'0')+' мин':m+' мин'};

 function place(){
  if(context)return;
  const btn=hostButton(host);if(!btn||menu.hidden)return;
  const r=btn.getBoundingClientRect(),board=$('desk-map').getBoundingClientRect(),w=menu.offsetWidth,h=menu.offsetHeight;
  const right=r.left+r.width/2<board.left+board.width/2;
  let x=right?r.right+12:r.left-12-w;x=Math.max(8,Math.min(innerWidth-w-8,x));
  let y=r.top+r.height/2-h/2;y=Math.max(48,Math.min(innerHeight-h-8,y));
  menu.style.left=x+'px';menu.style.top=y+'px';menu.dataset.side=right?'right':'left';
 }
 function tile(action,label,extra=''){return `<button type="button" class="menu-tile ${extra}" data-action="${action}">${ICON[action]||action==='cancel-review'?svg(action):''}<span>${label}</span></button>`}
 function header(title,back){
  const st=statusOf(host),label=view==='multi'||view==='group'?'':availability(host)==='restarting'?'Перезагрузка':availability(host)==='held'?'Поставлен блок':HOST_LABELS[st]||'';  // several PCs: no single state
  return `<div class="menu-head">${back?`<button type="button" class="icon-btn" data-action="back" aria-label="Назад">${svg('back')}</button>`:''}<strong>${esc(title||hostName(host))}</strong><span class="menu-state ${st}">${esc(label)}</span><button type="button" class="icon-btn" data-action="close" aria-label="Закрыть">${svg('close')}</button></div>`;
 }
 function infoRows(){
  if(!info)return '<p class="menu-loading">Загружаем данные гостя…</p>';
  if(info.error)return `<p class="menu-error">${esc(info.error)}</p>`;
  if(info.free)return '';
  const rows=[['Ник',info.username],['Имя',[info.first_name,info.last_name].filter(Boolean).join(' ')],['Телефон',info.phone],['Баланс',Number.isFinite(info.balance)?info.balance.toLocaleString('ru-RU',{maximumFractionDigits:2})+' ₽':''],['Осталось',duration(info.available_time)],['До',Number.isFinite(info.available_time)?fmt(Date.now()+info.available_time*1000)+' МСК':''],['В игре',duration(info.span)],['Группа',info.group],['Gizmo ID',info.user_id]].filter(r=>r[1]!==''&&r[1]!=null);
  return `<div class="menu-info">${rows.map(([k,v])=>`<button type="button" class="info-row" data-copy="${esc(v)}"><small>${esc(k)}</small><b>${esc(v)}</b></button>`).join('')}</div>`;
 }
 // A booking ahead can go on a busy PC too: Desk locks it once the guest playing now leaves.
 const bookable=id=>id!=='1'&&availability(id)!=='restarting'&&['free','busy'].includes(statusOf(id));
 function render(){
  if(!host)return;const st=statusOf(host),booking=activeBooking(host);let html='';
  if(view==='main'){
   html=header();
   if(context){
    const hall=host==='1'?'PS5':Number(host)<20?'VIP 1':Number(host)<30?'VIP 2':'Стандарт · зона '+host[0]+'00';
    const native=gizmoBookings(current||{});
    const bookings=[...native,...(current?.rows||[]).filter(b=>!b.instant&&!['in_session','cancelled','completed','expired'].includes(b.status))].filter(b=>String(b.host_id)===host);
    const next=bookings.filter(b=>Date.parse(b.starts_at)>Date.now()).sort((a,b)=>Date.parse(a.starts_at)-Date.parse(b.starts_at))[0];
    const currentBooking=bookings.find(b=>Date.parse(b.starts_at)<=Date.now());
    html+=`<p class="context-zone">${esc(hall)}</p><p class="context-next">${esc(next?'Следующая бронь: '+deskBookingRange(next):'Следующая бронь: нет')}${next?' · '+esc(next.guest_username||next.username||next.guest_name||'Гость'):''}</p>`;
    if(currentBooking)html+=`<p class="context-current">Бронь сейчас: ${esc(currentBooking.guest_username||currentBooking.username||currentBooking.guest_name||'Гость')}</p>`;
    const primary=st==='busy'?tile('session','Открыть сессию','primary'):st==='free'&&availability(host)!=='restarting'||ownHold(host)?tile('login','Посадить гостя','primary'):currentBooking||next?tile('bookings','Открыть бронь','primary'):tile('check-link','Проверить связь','primary');
    const others=[];
    if(st==='free'&&host!=='1')others.push(tile('lock','Поставить блок'));
    if(st==='reserved'&&!booking&&!currentBooking)others.push(tile('unlock','Снять блок'));
    if(bookable(host))others.push(tile('book','Новая бронь'));
    if(st==='busy'&&info?.user_id)others.push(tile('logout','Завершить сессию','danger'));
    if(booking?.status==='attention'&&!booking.instant)others.push(tile('cancel-review','Снять старую бронь','danger'));
    html+=`<div class="context-actions">${primary}${tile('rent','Аренда')}${tile('bookings','Список броней')}</div>`+(others.length?`<details class="context-more"><summary>Действия</summary><div class="menu-tiles">${others.join('')}</div></details>`:'');
    if(st==='busy')html+=infoRows();
    if(availability(host)==='restarting')html+='<p class="note">ПК ещё перезагружается. Для посадки выберите готовый ПК на карте.</p>';
   }else if(st==='busy')html+=infoRows()+`<div class="menu-tiles">${tile('book','Бронь')}${tile('rent','Аренда')}${info&&info.user_id?tile('logout','Выйти','danger'):''}</div>`;
   else if(host==='1'){if(st==='free')html+=`<div class="menu-tiles">${tile('login','Вход')}</div>`}
   else{
    const tiles=[];
    if(st==='free'){tiles.push(tile('login','Вход'),tile('book','Бронь'),tile('lock','Блок'))}
    else if(st==='reserved'){if(ownHold(host))tiles.push(tile('login','Вход'));if(!booking)tiles.push(tile('unlock','Разблок'))}
    tiles.push(tile('rent','Аренда'));
    html+=`<div class="menu-tiles">${tiles.join('')}</div>`;
   }
   if(!context&&booking?.status==='attention'&&!booking.instant){
    html+=`<div class="menu-tiles">${tile('cancel-review','Снять старую бронь','danger')}</div>`;
   }
  }else if(view==='multi'){
   // Several PCs picked: block / unblock them together or book them for one guest.
   const free=group.filter(id=>bookable(id)),locked=group.filter(id=>statusOf(id)==='reserved'&&!activeBooking(id));
   html=header('Выбрано · '+group.length+' ПК')+`<p class="menu-group">${group.map(id=>`<span>${esc(id)}</span>`).join('')}</p>`;
   const tiles=[];if(free.length)tiles.push(tile('book','Бронь'));if(group.some(id=>statusOf(id)==='free'&&id!=='1'))tiles.push(tile('lock','Блок'));if(locked.length)tiles.push(tile('unlock','Разблок'));
   html+=tiles.length?`<div class="menu-tiles">${tiles.join('')}</div>`:'<p class="menu-loading">Среди выбранных нет свободных ПК</p>';
  }else if(view==='login'){
   html=header('Вход · '+hostName(host),true)+`<input id="menu-login-search" placeholder="Ник, телефон или имя" autocomplete="off" maxlength="80"><div id="menu-login-options" class="account-options menu-options"></div>`;
  }else if(view==='book'||view==='group'){
   const isGroup=view==='group',free=isGroup?group.filter(id=>bookable(id)):[host];
   const times=slotTimes();if(!times.some(t=>t===slot))slot=times[0];let day='';
   const cells=times.map(t=>{const d=new Date(t+3*3600000),label=d.toISOString().slice(11,16),key=d.toISOString().slice(0,10);let head='';if(key!==day){head=`<span class="slot-day">${day?'Завтра':'Сегодня'}</span>`;day=key}return head+`<button type="button" data-at="${t}" aria-pressed="${t===slot}">${label}</button>`}).join('');
   html=header(isGroup?'Бронь · '+free.length+' ПК':'Бронь · '+hostName(host),true)
    +(isGroup?`<p class="menu-group">${free.map(id=>`<span>${esc(id)}</span>`).join('')}${free.length<group.length?`<small>Не войдут: ${group.filter(id=>!bookable(id)).map(hostName).map(esc).join(', ')}</small>`:''}</p>`:'')
    +(free.some(id=>statusOf(id)==='busy')?`<p class="menu-hint">Сейчас за ПК играют. Desk заблокирует его, когда гость выйдет</p>`:'')
    +`<div class="menu-slots">${cells}</div><label>Длительность <select id="menu-book-duration">${Array.from({length:12},(_,i)=>(i+1)*30).map(m=>`<option value="${m}" ${m===bookingDuration?'selected':''}>${duration(m*60)}</option>`).join('')}</select></label><label>На кого бронь <input id="menu-book-name" maxlength="60" placeholder="Имя или ник" autocomplete="off"></label><label>Телефон (необязательно) <input id="menu-book-phone" type="tel" maxlength="24" autocomplete="off"></label><details><summary>Привязать к аккаунту Gizmo</summary><input id="menu-book-search" aria-label="Поиск аккаунта" placeholder="Ник, телефон или имя" autocomplete="off"><div id="menu-book-options" class="account-options menu-options"></div></details><p id="menu-book-guest" class="note"></p>${isGroup?'<p class="note">Аккаунт Gizmo привяжется только к первому ПК. На остальных сохранятся имя и телефон для связи.</p>':''}<button type="button" class="menu-primary" data-action="book-go" ${free.length?'':'disabled'}>Забронировать${isGroup?' '+free.length+' ПК':''} · <span id="menu-book-at"></span></button>`;

  }else if(view==='rent'){
   const items=current?.rental_items||{};
   const rentals=(current?.rentals||[]).filter(r=>String(r.host)===host);
   html=header('Аренда · '+hostName(host),true)+`<div class="menu-tiles rent-tiles">${Object.entries(items).map(([id,name])=>`<button type="button" class="menu-tile rent-item" data-item="${id}">${window.rentalIcon?.(id)||''}<span>${esc(name)}</span></button>`).join('')}</div>`+(rentals.length?'<h3>На ПК выдано</h3>'+rentals.map(r=>`<button type="button" class="context-return" data-return="${esc(r.id)}">Вернули · ${esc(items[r.item]||r.item)}</button>`).join(''):'<p class="note">На этом ПК нет открытых аренд</p>');
  }
  menu.innerHTML=html+'<p class="menu-operation" role="status"></p>';menu.dataset.view=view;
  if(view==='login')setupLogin();
  if(view==='book'||view==='group'){
   updateBookTime();
   window.accountPicker($('menu-book-search'),$('menu-book-options'),user=>{
    bookingGuest=user;requestId=null;completedHosts.clear();$('menu-book-name').dispatchEvent(new Event('input',{bubbles:true}));setDeskText($('menu-book-guest'),'Привязан аккаунт '+user.username+' · № '+user.id);
    $('menu-book-name').value=user.username;
   },()=>{bookingGuest=null;requestId=null;setDeskText($('menu-book-guest'),'')});
  }
  place();
 }
 async function loadInfo(){const seq=++infoSeq,id=host;info=null;const r=await invoke('host_info',id);if(seq!==infoSeq||host!==id)return;info=r||{error:'Нет связи с Desk'};if(view==='main')render()}
 window.openHostMenu=(id,start='main',hosts=[],dock=false,options={})=>{
  if(working)return;
  host=String(id);group=hosts.map(String);view=start;requestId=null;info=null;slot=options.at||null;bookingGuest=null;completedHosts=new Set();loginPending=null;groupTargets=null;bookingDuration=options.duration||30;context=dock;
  const panel=$('desk-host-context');panel.hidden=!context;$('desk-bookings-workspace').hidden=context;menu.classList.toggle('is-docked',context);
  if(context){panel.append(menu);menu.style.left=menu.style.top='';menu.setAttribute('role','region');menu.setAttribute('aria-label','Карточка '+hostName(host))}
  else{document.body.append(menu);menu.setAttribute('role','dialog');menu.setAttribute('aria-label','Действия · '+hostName(host))}
  menu.hidden=false;render();if(statusOf(host)==='busy')loadInfo();if(start==='login')$('menu-login-search')?.focus()
 };
 window.closeHostMenu=()=>{menu.hidden=true;host=null;infoSeq++;context=false;$('desk-host-context').hidden=true;$('desk-bookings-workspace').hidden=false};
 const report=text=>{setDeskText(menu.querySelector('.menu-operation'),text)};

 window.renderHostMenu=()=>{
  if(!host||menu.hidden||working)return;
  if(loginPending&&Date.now()-loginPending.at>40000){loginPending=null;report('Вход ещё не подтверждён. Проверьте ПК в Gizmo перед повтором.');menu.querySelector('.menu-primary')?.removeAttribute('disabled')}
  if(loginPending&&statusOf(host)==='busy'&&!loginPending.checking){
   const req=loginPending;req.checking=true;
   invoke('host_info',host).then(info=>{
    if(loginPending!==req)return;req.checking=false;
    if(info?.user_id===req.userId){loginPending=null;report('Gizmo подтвердил: сессия началась')}
    else if(info?.user_id){loginPending=null;report('За ПК играет другой гость. Выберите другой ПК.')}
   });
  }
  if(view==='main'){const b=activeBooking(host),key=JSON.stringify([statusOf(host),b?.id,b?.status,!!ownHold(host)]);if(menu.dataset.key!==key){menu.dataset.key=key;render();if(statusOf(host)==='busy'&&!info)loadInfo()}}};
 // Account search and host details arrive after the initial placement.
 new ResizeObserver(place).observe(menu);
 addEventListener('resize',place);

 function slotTimes(){const step=1800000,first=Math.ceil((Date.now()+5*60000)/step)*step,out=[];for(let t=first;t<Date.now()+86400000;t+=step)out.push(t);return out}
 function bookStart(){return slot?new Date(slot):null}
 function updateBookTime(){const at=bookStart(),end=at&&new Date(+at+Number($('menu-book-duration')?.value||30)*60000);if($('menu-book-at'))setDeskText($('menu-book-at'),at?deskBookingRange({starts_at:at,ends_at:end}):'—');menu.querySelector('[data-action="book-go"]').disabled=!at}
 function setupLogin(){
  const input=$('menu-login-search'),box=$('menu-login-options');
  const chosen=user=>{box.replaceChildren();const btn=document.createElement('button');btn.type='button';btn.className='menu-primary';btn.textContent=user.requires_privileged_confirmation?'Служебный аккаунт · войти':'Войти · '+user.username;
   const who=document.createElement('p');who.className='menu-who';who.textContent=[user.username,[user.firstName,user.lastName].filter(Boolean).join(' '),user.mobilePhone||user.phone].filter(Boolean).join(' · ');
   btn.onclick=()=>{if(working||loginPending)return;
    const id=host,label=hostName(id)+' · '+user.username+(user.requires_privileged_confirmation?' · служебный аккаунт':'');
    deskConfirm('Посадить гостя',label,async()=>{
     working=true;btn.disabled=true;requestId ||= crypto.randomUUID();report('Отправляем запрос входа…');
     const r=await invoke('login_account',id,user.id,user.username,requestId,ownHold(id)?.id||null,true,!!user.requires_privileged_confirmation);
     working=false;if(r?.ok){loginPending={userId:Number(user.id),at:Date.now(),checking:false};report('Запрос входа отправлен · '+hostName(id)+'. Ждём подтверждения Gizmo.')}
     else{btn.disabled=false;report(r?.error||'Нет ответа. Проверьте сессию перед повтором.')}
    })
   };

   box.append(who,btn);btn.focus()};
  window.accountPicker(input,box,chosen,()=>{requestId=null;if(!input.value.trim())suggest()});
  // «Недавно пополнялись»: the last 3 guests who paid in Gizmo and are not playing yet. One tap and they are picked.
  async function suggest(){
   const opened=host;const r=await invoke('recent_payers');
   if(opened!==host||view!=='login'||input.value.trim()||!r?.users?.length)return;
   const wrap=document.createElement('div');wrap.className='recent-payers';
   const title=document.createElement('small');title.textContent='Недавно пополнялись';wrap.append(title);
   for(const u of r.users){
    const b=document.createElement('button');b.type='button';b.className='account-option recent-payer';
    const nick=document.createElement('strong');nick.textContent=u.username||'Без ника';
    const at=new Date(u.at);const mins=Math.max(0,Math.round((Date.now()-at)/60000));
    const detail=document.createElement('span');detail.textContent=[[u.firstName,u.lastName].filter(Boolean).join(' '),Math.round(u.amount).toLocaleString('ru-RU')+' ₽',mins<1?'только что':mins<60?mins+' мин назад':Math.floor(mins/60)+' ч назад'].filter(Boolean).join(' · ');
    b.append(nick,detail);
    b.onclick=async()=>{box.textContent='Проверяем аккаунт…';const res=await invoke('select_account',u.user_id);if(res?.user)chosen(res.user);else box.textContent=res?.error||'Аккаунт недоступен'};
    wrap.append(b);
   }
   box.replaceChildren(wrap);
  }
  suggest();
 }
 menu.addEventListener('click',async e=>{
  const t=e.target.closest('button,input');if(!t||working)return;
  const action=t.dataset.action;
  if(action==='close'){const id=host;closeHostMenu();selectHosts([],false);hostButton(id)?.focus({preventScroll:true});return}
  if(action==='bookings'){closeHostMenu();window.applyDeskBookingFilter?.();markSelected(true);return}
  if(action==='check-link'){await refresh();report(fresh()?'Связь с Gizmo есть. Статус ПК: '+(HOST_LABELS[statusOf(host)]||'неизвестен'):'Gizmo не обновлялся. Проверьте связь в настройках.');return}
  if(action==='session'){if(info?.user_id)window.openGuestProfile?.({userId:info.user_id});else report('Данные сессии проверяются. Попробуйте ещё раз.');return}
  if(t.dataset.return){working=true;const r=await invoke('return_rental',t.dataset.return);working=false;if(r?.ok){render();report('Возврат записан')}else report(r?.error||'Не удалось записать возврат');return}
  if(action==='back'){view=view==='group'?'multi':'main';return render()}
  if(t.dataset.copy!==undefined){if(await deskCopy(t.dataset.copy)){t.classList.add('copied');setTimeout(()=>t.classList.remove('copied'),900);say('Скопировано')}else say('Не удалось скопировать');return}
  if(action==='logout'){deskConfirm('Завершить сессию',hostName(host)+' · '+(info?.username||'гость')+'. Игра закроется.',async()=>{working=true;const id=host;const r=await invoke('logout_host',id,info.user_id);working=false;report(r?.ok?'Выход подтверждён: '+hostName(id):r?.error||'Нет ответа. Проверьте Gizmo.');if(r?.ok)loadInfo()});return}
  if(action==='cancel-review'){
   const booking=activeBooking(host);
   if(booking?.status!=='attention'||booking.instant)return;
   deskConfirm('Снять старую бронь',hostName(host)+' · '+deskBookingRange(booking),async()=>{
    working=true;const result=await invoke('cancel_booking',booking.id);working=false;
    report(result?.ok?'Отмена отправлена':result?.error||'Не удалось снять бронь');
   });
   return;
  }
  if(view==='multi'&&action==='book'){view='group';render();$('menu-book-name')?.focus();return}
  if(view==='multi'&&(action==='lock'||action==='unlock')){
   const ids=group.filter(id=>action==='lock'?statusOf(id)==='free'&&id!=='1':statusOf(id)==='reserved'&&!activeBooking(id));
   deskConfirm(action==='lock'?'Поставить блок':'Снять блок',ids.map(hostName).join(', '),async()=>{
    working=true;t.disabled=true;const r=await invoke('lock_hosts',ids,action==='lock');working=false;t.disabled=false;
    report(r?.ok?'Подтверждено · '+ids.length+' ПК':'Не получилось: '+(r?.failed||ids).map(hostName).join(', '));
   });
   return;
  }
  if(['login','book','rent'].includes(action)){view=action;render();if(action==='login')$('menu-login-search')?.focus();return}
  if(action==='lock'||action==='unlock'){working=true;t.disabled=true;const id=host;const r=await invoke('lock_host',id,action==='lock');working=false;say(r?.ok?hostName(id)+(action==='lock'?' заблокирован':' разблокирован'):r?.error||'Нет ответа');if(r?.ok)closeHostMenu();else t.disabled=false;return}
  if(t.dataset.at){completedHosts.clear();groupTargets=null;slot=Number(t.dataset.at);menu.querySelectorAll('[data-at]').forEach(b=>b.setAttribute('aria-pressed',String(b===t)));requestId=null;return updateBookTime()}
  if(action==='book-go'){
   const at=bookStart();if(!at)return;
   const targets=(view==='group'?groupTargets||group.filter(bookable):bookable(host)?[host]:[]).filter(Boolean);
   if(!targets.length)return report('Нет подходящих ПК на это время.');
   if(!requestId&&view==='group')groupTargets=targets;
   const end=new Date(+at+Number($('menu-book-duration').value)*60000);
   const name=$('menu-book-name').value.trim(),phone=$('menu-book-phone').value.trim();
   const userId=Number.isSafeInteger(Number(bookingGuest?.id))&&Number(bookingGuest?.id)>0?Number(bookingGuest.id):null;
   if(!requestId){requestId=crypto.randomUUID();groupReq={}}
   const iso=at.toISOString(),ids=Object.fromEntries(targets.map(id=>[id,groupReq[id] ||= crypto.randomUUID()]));
   deskConfirm('Создать бронь',targets.map(hostName).join(', ')+' · '+deskBookingRange({starts_at:iso,ends_at:end.toISOString()})+(name?' · '+name:''),async()=>{
    working=true;t.disabled=true;report('Проверяем и создаём бронь…');
    try{
     const r=await (view==='group'
      ?invoke('create_group_booking',targets,iso,name,ids,end.toISOString(),userId,phone||null)
      :invoke('create_manual_booking',targets[0],iso,name,requestId,end.toISOString(),userId,phone||null));
     const made=(r?.succeeded||[]).map(hostName).join(', ');
     const failed=(r?.failed||[]).map(f=>hostName(f.host)+': '+f.error).join(' · ');
     report([made?'Создано: '+made:r?.ok?'Бронь подтверждена в Gizmo':'',failed,r?.error].filter(Boolean).join(' · ')||'Нет подтверждения. Проверьте статус перед повтором.');
     for(const id of r?.succeeded||[])completedHosts.add(String(id));if(r?.ok)for(const id of targets)completedHosts.add(id);
     if(view==='group'&&!r?.ok){
      menu.querySelectorAll('input,select,[data-at],.account-option').forEach(el=>el.disabled=true);
      t.textContent='Повторить ту же заявку'; // Preserve host order, interval, identity and receipts.
     }
    }finally{working=false;t.disabled=targets.every(id=>completedHosts.has(id))}
   });
   return;
  }
  if(t.dataset.item){working=true;const id=host;const r=await invoke('add_rental',t.dataset.item,id,info?.username||'',Number.isInteger(info?.user_id)?info.user_id:null);working=false;if(r?.ok){closeHostMenu();say((current?.rental_items?.[t.dataset.item]||'Вещь')+' · '+hostName(id))}else say(r?.error||'Нет ответа')}
 });
 menu.addEventListener('input',e=>{if(['menu-book-name','menu-book-phone','menu-book-duration'].includes(e.target.id)){requestId=null;completedHosts.clear();groupTargets=null;menu.querySelector('[data-action=book-go]').disabled=false}if(e.target.id==='menu-book-duration'){bookingDuration=Number(e.target.value)||30;updateBookTime()}});
 document.addEventListener('mousedown',e=>{if(context||working||menu.hidden||e.target.closest('dialog[open]')||menu.contains(e.target)||e.target.closest('#desk-map [data-host-id]'))return;closeHostMenu()});
 document.addEventListener('keydown',e=>{if(e.key==='Escape'&&!working&&!menu.hidden&&!document.querySelector('dialog[open]')){const id=host,wasDocked=context;closeHostMenu();if(wasDocked){selectHosts([],false);hostButton(id)?.focus({preventScroll:true})}}});
})();
