/* Operator workspace: overview, quick navigation, reconciliations, shift handoff. */
(()=>{
 const node=(tag,text,cl)=>{const n=document.createElement(tag);if(text!=null)n.textContent=text;if(cl)n.className=cl;return n};
 const btn=(text,action,cl)=>{const b=node('button',text,cl);b.type='button';b.onclick=action;return b};
 const go=id=>document.querySelector(`nav [data-panel="${id}"]`)?.click();
 const pane=id=>document.querySelector(`.settings-pane[data-settings="${id}"]`);
 const setting=id=>document.querySelector(`.settings-tabs [data-settings="${id}"]`);
 const addPage=(id,title)=>{
  const page=node('section');page.id='panel-'+id;page.hidden=true;
  const heading=node('div',null,'page-head');heading.append(node('h2',title));page.append(heading);document.querySelector('main').append(page);
  const tab=btn(title,()=>panel(id),'tab');tab.dataset.panel=id;document.querySelector('nav').insertBefore(tab,document.querySelector('nav .exit'));return {page,tab};
 };
 const ask=node('dialog',null,'desk-dialog');ask.id='desk-confirm';ask.setAttribute('aria-labelledby','desk-confirm-title');
 ask.innerHTML='<form method="dialog"><h2 id="desk-confirm-title"></h2><p></p><div class="desk-dialog-actions"><button value="cancel" autofocus>Назад</button><button value="confirm" class="danger">Подтвердить</button></div></form>';
 document.body.append(ask);
 let decision=null;
 window.deskConfirm=(title,detail,action)=>{
  if(ask.open)return;
  setDeskText(ask.querySelector('h2'),title+'?');setDeskText(ask.querySelector('p'),detail);
  setDeskText(ask.querySelector('[value=confirm]'),title);decision=action;ask.returnValue='';ask.showModal();
 };
 ask.addEventListener('close',()=>{const act=decision;decision=null;if(ask.returnValue==='confirm')act?.()});

 const search=node('dialog',null,'desk-dialog');search.id='desk-command';search.setAttribute('aria-labelledby','desk-command-title');
 search.innerHTML='<h2 id="desk-command-title">Найти ПК или гостя</h2><label>Номер ПК, ник, имя или телефон<input id="desk-command-query" type="search" autocomplete="off" autofocus></label><div id="desk-command-results"></div><div class="desk-dialog-actions"><button type="button" id="desk-command-close">Закрыть</button></div>';
 document.body.append(search);
 const input=$('desk-command-query'),result=$('desk-command-results');let generation=0,timer;
 const cards=()=>[...$('desk-map').querySelectorAll('[data-host-id]')];
 function openPc(id){
  if(search.open)search.close();selectHosts([id],false);window.openHostMenu?.(id,'main',[],true);document.querySelector(`#desk-map [data-host-id="${CSS.escape(id)}"]`)?.focus({preventScroll:true});
 }
 function matches(q){
  const n=q.toLocaleLowerCase('ru').replace(/^пк\s*/,'').trim();
  const found=cards().filter(b=>n===b.dataset.hostId||n==='ps5'&&b.dataset.hostId==='1'||n&&b.dataset.hostId.startsWith(n)).slice(0,7);
  found.sort((a,b)=>Number(b.dataset.hostId===n)-Number(a.dataset.hostId===n));return found.map(b=>btn(b.getAttribute('aria-label')||hostName(b.dataset.hostId),()=>openPc(b.dataset.hostId)));
 }
 function commandResults(){
  const q=input.value.trim(),seq=++generation;clearTimeout(timer);
  const pc=matches(q);result.replaceChildren(...pc);
  if(q.length<2){if(!pc.length)result.append(node('p','Введите номер ПК или хотя бы две буквы.', 'dim'));return}
  if(pc.some(b=>b.textContent===hostName(q)||b.textContent.startsWith(hostName(q)+':')))return; // exact PC lookup stays local
  const hint=node('p','Ищем гостя…','dim');result.append(hint);
  timer=setTimeout(async()=>{
   const r=await invoke('search_accounts',q);if(seq!==generation||!search.open)return;hint.remove();
   const users=(r?.users||[]).slice(0,8).map(u=>btn([u.username||'Без ника',u.firstName,u.lastName,'№ '+u.id].filter(Boolean).join(' · '),()=>{
    search.close();window.openGuestProfile?.({userId:u.id});
   }));
   if(users.length)result.append(...users);else if(!pc.length)result.append(node('p',r?.error||'Ничего не найдено. Проверьте номер или ник.', 'dim'));
  },220);
 }
 function openSearch(){if(!search.open){search.showModal();input.focus();commandResults()}}
 $('desk-quick-search').onclick=openSearch;$('desk-command-close').onclick=()=>search.close();
 input.oninput=commandResults;
 search.onkeydown=e=>{
  const choices=[...result.querySelectorAll('button')],i=choices.indexOf(document.activeElement);
  if(['ArrowDown','ArrowUp'].includes(e.key)&&choices.length){e.preventDefault();choices[i<0?(e.key==='ArrowDown'?0:choices.length-1):(i+(e.key==='ArrowDown'?1:-1)+choices.length)%choices.length]?.focus()}
  if(e.key==='Enter'&&e.target===input&&choices.length){e.preventDefault();choices[0].click()}
 };
 document.addEventListener('keydown',e=>{if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='k'&&!ask.open&&!e.repeat){e.preventDefault();openSearch()}});
 search.addEventListener('close',()=>{generation++;clearTimeout(timer)});

 const reservation=node('dialog',null,'desk-dialog');reservation.id='desk-reservation-picker';
 reservation.setAttribute('aria-labelledby','desk-reservation-title');
 reservation.innerHTML=`<h2 id="desk-reservation-title">Новая бронь</h2><p class="note">Выберите интервал, затем один или несколько подходящих ПК.</p>
 <div class="reservation-fields"><label>Начало · МСК<select id="reservation-from"></select></label>
 <label>Длительность<select id="reservation-length">${Array.from({length:12},(_,i)=>(i+1)*30).map(m=>`<option value="${m}">${m} мин</option>`).join('')}</select></label></div>
 <p id="reservation-status" role="status"></p><div id="reservation-hosts" aria-label="Подходящие ПК"></div>
 <div class="desk-dialog-actions"><button type="button" id="reservation-close">Назад</button><button type="button" id="reservation-continue" disabled>Далее: гость</button></div>`;
 document.body.append(reservation);
 const from=$('reservation-from'),length=$('reservation-length'),hosts=$('reservation-hosts'),reserveStatus=$('reservation-status'),cont=$('reservation-continue');
 const reserveChosen=new Set();
 const canReserve=()=>{
  const at=Number(from.value),end=at+Number(length.value)*60000;
  if(!current?.last_sync||Date.now()/1000-current.last_sync>=30||at<=Date.now())return null;
  if(current.gizmo_bookings_at&&Date.now()-Date.parse(current.gizmo_bookings_at)>30000)return null;
  const overlaps=b=>{const start=Date.parse(b.starts_at),finish=Date.parse(b.ends_at||b.hold_until);return start<end&&finish>at};
  const reservations=[...gizmoBookings(current),...(current.rows||[]).filter(b=>!b.instant&&!['cancelled','expired','completed','in_session'].includes(b.status))];
  return (current.hosts||[]).filter(h=>h.host_id!=='1'&&['free','busy'].includes(h.status)&&h.availability_state!=='restarting'&&
   !reservations.some(b=>String(b.host_id)===String(h.host_id)&&overlaps(b))).map(h=>String(h.host_id)).filter(id=>id in PLAN_SEATS);
 };
 function slotsForReservation(){
  const available=canReserve(),ids=available||[];
  for(const id of reserveChosen)if(!ids.includes(id))reserveChosen.delete(id);
  const old=new Map([...hosts.children].map(c=>[c.dataset.hostId,c]));
  const buttons=ids.map(id=>{
   const b=old.get(id)||btn(hostName(id),()=>{reserveChosen.has(id)?reserveChosen.delete(id):reserveChosen.add(id);slotsForReservation()});
   b.dataset.hostId=id;b.setAttribute('aria-pressed',String(reserveChosen.has(id)));return b;
  });
  reconcileDeskChildren(hosts,buttons);
  setDeskText(reserveStatus,!available?'Нет свежего расписания. Дождитесь связи с Gizmo.':!ids.length?'Нет подходящих ПК. Измените время или длительность.':
    (reserveChosen.size?'Выбрано ПК: '+reserveChosen.size:ids.length+' ПК подходят')+' · окончание '+fmt(Number(from.value)+Number(length.value)*60000)+' МСК');
  cont.disabled=!reserveChosen.size||!available;
 }
 window.openDeskReservationPicker=()=>{
  reserveChosen.clear();
  const step=1800000,first=Math.ceil((Date.now()+5*60000)/step)*step;
  from.replaceChildren(...Array.from({length:48},(_,i)=>{
   const at=first+i*step,o=node('option',gizmoDate.format(at)+' · '+fmt(at));o.value=at;return o;
  }));
  slotsForReservation();reservation.showModal();from.focus();
 };
 $('reservation-close').onclick=()=>reservation.close();
 from.onchange=length.onchange=slotsForReservation;
 cont.onclick=()=>{
  if(!canReserve()||!reserveChosen.size)return;
  const ids=[...reserveChosen],group=ids.length>1,opts={at:Number(from.value),duration:Number(length.value)};
  reservation.close();selectHosts(ids,false);window.openHostMenu?.(ids.at(-1),group?'group':'book',ids,true,opts);$('menu-book-name')?.focus();
 };
 let bookingFilter='all';
 window.applyDeskBookingFilter=()=>{
  const grid=$('grid'),rows=[...grid.children].filter(x=>!x.classList.contains('empty'));
  for(const n of rows)n.hidden=bookingFilter!=='all'&&n.dataset.phase!==bookingFilter&&n.dataset.phase!=='urgent';
  const empty=grid.querySelector('.empty');if(empty){empty.hidden=rows.some(x=>!x.hidden);setDeskText(empty,bookingFilter==='all'?'Броней пока нет':'На это время броней нет')}
 };
 $('desk-booking-filters').onclick=e=>{
  const b=e.target.closest('[data-booking-filter]');if(!b)return;bookingFilter=b.dataset.bookingFilter;
  for(const option of $('desk-booking-filters').children)option.setAttribute('aria-pressed',String(option===b));
  window.applyDeskBookingFilter();
 };
 const shift=addPage('handoff','Передача смены'),reviews=addPage('reviews','Нужны действия'),stock=addPage('stock','Товары'),owner=addPage('owner','Для Тенгиза');
 stock.page.append(pane('stock'));stock.tab.addEventListener('click',()=>{setting('stock').click();pane('stock').hidden=false});
 const reports=node('div',null,'owner-reports');
 for(const el of [document.querySelector('.stats-club-head'),$('stats-message'),$('stats-body')].filter(Boolean))reports.append(el);

 const guestSummary=node('section',null,'surface stat-block');guestSummary.id='shift-newcomers';
 const heading=node('h3','Новые гости'),stamp=node('p','','note'),summaryBody=node('div');
 const reload=btn('Обновить сводку',()=>readSummary());guestSummary.append(heading,stamp,reload,summaryBody);
 let lastRead=0,loadingSummary=false;
 const shortDate=v=>v?new Date(v+'T12:00:00+03:00').toLocaleDateString('ru-RU',{timeZone:'Europe/Moscow',day:'numeric',month:'short'}):'';
 async function readSummary(){
  if(loadingSummary||!current||view!=='owner')return;
  loadingSummary=true;reload.disabled=true;lastRead=Date.now();
  try{
   const r=await invoke('desk_newcomers_state'),st=r?.summary;
   summaryBody.replaceChildren();stamp.textContent='';
   if(!st){summaryBody.append(node('p',r?'Сводки пока нет. Desk собирает её автоматически, пока открыт на стойке.':'Не удалось прочитать сводку с этого ПК.','note'));return}
   if(st.at)stamp.textContent='Данные на '+new Date(st.at).toLocaleString('ru-RU',{timeZone:'Europe/Moscow',day:'numeric',month:'long',hour:'2-digit',minute:'2-digit'})+' МСК';
   const table=node('div',null,'stat-table');table.style.setProperty('--cols',4);
   for(const label of ['Период','Новые','Все гости','Доля новых'])table.append(node('span',label,'head'));
   const row=(label,x)=>{if(x)for(const v of [label,x.new,x.active??'—',x.share==null?'—':x.share.toLocaleString('ru-RU')+'%'])table.append(node('span',v))};
   row('С '+shortDate(st.after.from)+' по '+shortDate(st.after.to),st.after);
   row('До старта: '+shortDate(st.before.from)+' – '+shortDate(st.before.to),st.before);
   for(const m of [...st.months].reverse()){
    const label=new Date(m.month+'-01T12:00:00+03:00').toLocaleDateString('ru-RU',{timeZone:'Europe/Moscow',month:'long',year:'numeric'});
    row(label,m);
   }
   summaryBody.append(table,node('p','Новые — гости с первой игровой сессией в доступной истории Gizmo. Доля — от всех уникальных игравших за период. Граница сравнения: 13 ноября, 09:00 МСК. Источник прихода не определяется.','note'));
   if(st.after.active==null)summaryBody.append(node('p','Полная разбивка появится после следующего пересчёта Desk.','note'));
   if(st.partial)summaryBody.append(node('p','Gizmo не отдал часть сессий. Цифры предварительные.','note'));
  }finally{loadingSummary=false;reload.disabled=false}
 }
 const ownerBar=node('div',null,'owner-nav');
 const ownerGate=node('p','Подробные отчёты, экспорт и операции доступны владельцу.','surface note owner-gate');
 ownerGate.setAttribute('role','status');
 owner.page.append(guestSummary,ownerGate,ownerBar,reports);
 let activeOwnerKey=null;
 const ownerBody=[['reports','Отчёты',reports],['regulars','Постоянники',pane('regulars')],['export','Экспорт',pane('export')],['tests','Тестовые операции',pane('tests')]];
 const ownerTab=(key)=>{
  if(current?.owner_tools_available!==true)return;
  activeOwnerKey=key;
  for(const [id,,body] of ownerBody){body.hidden=id!==key;if(id===key&&id!=='reports')setting(id)?.click()}
  ownerBar.querySelectorAll('button').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.owner===key)));
  if(key==='reports')window.loadDeskReports?.();
 };
 for(const [key,title,body] of ownerBody){
  const b=btn(title,()=>ownerTab(key));b.dataset.owner=key;ownerBar.append(b);owner.page.append(body)
 }
 function showOwnerAccess(allowed){
  window.updateKudrikReport?.(allowed);
  window.updateKudrikNotes?.(allowed);
  guestSummary.hidden=allowed;
  if(!allowed&&view==='owner'&&Date.now()-lastRead>30000)readSummary();
  ownerGate.hidden=allowed;
  ownerBar.hidden=!allowed;
  if(!allowed){
   activeOwnerKey=null;
   for(const [,,body] of ownerBody)body.hidden=true;
  }else if(view==='owner'&&!activeOwnerKey)ownerTab('reports');
 }
 owner.tab.classList.add('owner-tab');
 showOwnerAccess(false);
 owner.tab.onclick=()=>{panel('owner');lastRead=0;activeOwnerKey=null;showOwnerAccess(current?.owner_tools_available===true)};
 for(const id of ['regulars','tests','export','stock'])setting(id).hidden=true;
 if(pane('tests'))pane('tests').prepend(node('p','Тестовый час и тестовый заказ создают реальные операции в Gizmo и могут затронуть депозит. Используйте отдельный тестовый аккаунт.', 'note'));
 if(pane('export'))pane('export').prepend(node('p','Выгрузка включает гостей, визиты, продажи и остатки. Получатель: подключённый сервер клуба. Не запускайте выгрузку на общей смене.', 'note'));
 const headline=node('div',null,'shift-overview');
 const summary=(name,id,page)=>{
  const b=btn('',()=>go(page),'shift-item');b.append(node('span',name),Object.assign(node('b','—'),{id}));headline.append(b);
 };
 summary('Открытые аренды','handoff-rent','rentals');summary('Ближайшие брони','handoff-booking','hall');
 summary('Заявки гостей','handoff-guest','accounts');summary('Требуют сверки','handoff-review','reviews');
 const shiftPreview=node('div',null,'shift-overview');
 function preview(title,id){
  const block=node('section',null,'surface shift-preview');block.append(node('h3',title));
  const rows=node('ul',null,'shift-list');rows.id=id;block.append(rows);shiftPreview.append(block);
 }
 preview('Что выдано','handoff-rent-list');preview('Ближайшие брони','handoff-booking-list');
 shift.page.append(headline,shiftPreview,btn('Открыть заметки и записать, что передать',()=>go('notes'),'shift-note-link'));
 function renderPreview(id,values,empty){
  const list=$(id),shown=values.slice(0,5),text=shown.length?shown:[empty];
  if(values.length>5)text.push('И ещё '+(values.length-5));
  const key=JSON.stringify(text);if(list.dataset.key===key)return;
  list.dataset.key=key;list.replaceChildren(...text.map(line=>node('li',line)));
 }
 const queue=node('div',null,'desk-review-list'),reviewStatus=node('p','', 'note');reviewStatus.setAttribute('role','status');reviews.page.append(reviewStatus,node('p','Только подтверждённые в Gizmo сведения. Не повторяйте операцию, пока не проверили её результат.', 'note'),queue);
 const renderReview=(row,old)=>{
  const el=old||node('details',null,'desk-review');el.dataset.id=row.id;
  if(!old)el.innerHTML='<summary></summary><dl></dl><ol></ol><div class="actions"></div><p role="status"></p>';
  const open=el.querySelector('summary'),detail=el.querySelector('dl'),history=el.querySelector('ol'),actions=el.querySelector('.actions'),notice=el.querySelector('[role=status]');
  setDeskText(open,hostName(row.host_id)+' · '+(row.status==='resolved'?'Сверено':'Требуется сверка')+(row.updated_at?' · '+fmt(row.updated_at):''));
  const key=JSON.stringify(row);
  if(el.renderKey===key)return el;
  el.renderKey=key;detail.replaceChildren();
  for(const [title,value] of [['Время',deskBookingRange(row)],['Что известно',row.reason],['Проверка',Array.isArray(row.evidence)?row.evidence.join(' · '):row.evidence],['Ответственный',row.assignee]]){
   if(typeof value==='string'&&value)detail.append(node('dt',title),node('dd',value));
  }
  history.replaceChildren(...(Array.isArray(row.history)?row.history:[]).slice(-5).map(x=>node('li',typeof x==='string'?x:[x.at&&fmt(x.at),x.comment||x.action].filter(Boolean).join(' · '))));
  const field=actions.querySelector('.review-owner')||node('input');field.className='review-owner';field.placeholder='Кому передать';field.setAttribute('aria-label','Ответственный');field.maxLength=60;
  const comment=actions.querySelector('.review-comment')||node('input');comment.className='review-comment';comment.placeholder='Что подтвердилось';comment.setAttribute('aria-label','Результат сверки');comment.maxLength=160;
  const send=async action=>{
   if(action==='assign'&&!field.value.trim()){field.focus();return}
   if(action==='resolve'&&!comment.value.trim()){comment.focus();return}
   setDeskText(notice,'Проверяем…');
   [...actions.querySelectorAll('button')].forEach(b=>b.disabled=true);
   try{const response=await invoke('booking_review_action',row.id,action,field.value.trim(),comment.value.trim());
    setDeskText(notice,response?.message||response?.error||(response?.ok?'Записано в журнал':'Нет ответа. Проверьте связь.'));
   }finally{[...actions.querySelectorAll('button')].forEach(b=>b.disabled=false)}
  };
  if(!old)actions.append(field,btn('Передать',()=>send('assign')),btn('Сверить с Gizmo',()=>send('check')),comment,btn('Завершить сверку',()=>send('resolve'),'review-close'));
  const ready=!!row.assignee&&!!row.evidence_at;
  comment.hidden=!ready;actions.querySelector('.review-close').hidden=!ready;
  actions.hidden=row.status==='resolved';return el;
 };
 $('desk-review-jump').onclick=()=>go('reviews');
 window.renderDeskWorkspace=s=>{
  if(reservation.open)slotsForReservation();
  const native=gizmoBookings(s),rows=(s.rows||[]).filter(b=>!b.instant&&!['cancelled','expired','completed','in_session'].includes(b.status));
  const pending=(s.booking_reviews||[]).filter(b=>b.status!=='resolved');
  const late=rows.filter(b=>b.status==='attention');
  const t=Date.now(),next=[...rows,...native].filter(b=>Date.parse(b.starts_at)>t).sort((a,b)=>Date.parse(a.starts_at)-Date.parse(b.starts_at));
  const reviewCount=pending.length+late.filter(b=>!pending.some(q=>String(q.host_id)===String(b.host_id))).length;
  setDeskText($('desk-review-count'),reviewCount);
  setDeskText(reviewStatus,s.booking_reviews_error||(s.booking_reviews_at?'Последняя сверка: '+fmt(s.booking_reviews_at)+' МСК':''));
  setDeskText($('desk-hall-next'),'Следующая бронь: '+(next[0]?fmt(next[0].starts_at)+' · '+hostName(next[0].host_id):'—'));
  const at=s.last_sync?new Date(s.last_sync*1000):null;setDeskText($('desk-hall-updated'),at?'Gizmo: '+fmt(at)+' МСК':'Gizmo: нет данных');
  setDeskText($('handoff-rent'),s.rentals?.length||0);setDeskText($('handoff-booking'),next.length);
  renderPreview('handoff-rent-list',(s.rentals||[]).map(r=>(s.rental_items?.[r.item]||r.item)+(r.host?' · '+hostName(r.host):'')+(r.at?' · с '+fmt(r.at*1000):'')),'Ничего не выдано');
  renderPreview('handoff-booking-list',next.map(b=>hostName(b.host_id)+' · '+deskBookingRange(b)),'Нет будущих броней');
  setDeskText($('handoff-guest'),(s.password_requests?.length||0)+(s.registrations?.filter(r=>r.status==='pending').length||0));setDeskText($('handoff-review'),reviewCount);
  showOwnerAccess(s.owner_tools_available===true);
  const existing=new Map([...queue.children].map(d=>[d.dataset.id,d]));
  const cards=(s.booking_reviews||[]).map(r=>renderReview(r,existing.get(String(r.id))));
  for(const b of late)if(!pending.some(q=>String(q.host_id)===String(b.host_id))){
   const id='old-'+b.id,entry=existing.get(id)||btn(hostName(b.host_id)+' · Открыть старую бронь',()=>openPc(String(b.host_id)));entry.dataset.id=id;cards.push(entry);
  }
  if(!cards.length){const empty=existing.get('none')||node('p','Открытых сверок нет','empty');empty.dataset.id='none';cards.push(empty)}
  reconcileDeskChildren(queue,cards);
 };
})();
