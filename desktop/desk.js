const $=id=>document.getElementById(id);
document.title=DESK_BUILD.title;$('window-title').textContent='1SHOT / CLUB DESK';$('build-author').textContent=DESK_BUILD.author;$('build-version').textContent='CLUB DESK / v'+DESK_BUILD.version;
const labels={requested:'Ожидает обработки',waiting:'ПК занят · ждём',holding:'Ждёт гостя',checkin_pending:'Подтверждаем вход',in_session:'Гость играет',attention:'Требует проверки',cancel_requested:'Снимаем бронь',release_requested:'Разблокируем для друга'};
const fmt=v=>new Date(v).toLocaleTimeString('ru-RU',{timeZone:'Europe/Moscow',hour:'2-digit',minute:'2-digit'});
const hostName=id=>String(id)==='1'?'PS5':'ПК '+id;
let current=null,selectedHost=null,foundAccount=null,inFlight=false,soundLoaded=false,selectedResetRequest=null,view='hall';

function panel(name){
 view=name;window.closeHostMenu?.();
 document.querySelectorAll('main>section[id^=panel-]').forEach(e=>e.hidden=e.id!=='panel-'+name);
 document.body.dataset.view=name;
 document.querySelectorAll('[data-panel]').forEach(e=>e.classList.toggle('active',e.dataset.panel===name));
}
document.querySelectorAll('[data-panel]').forEach(e=>e.onclick=()=>panel(e.dataset.panel));
async function invoke(method,...args){try{const result=await window.pywebview.api[method](...args);if(!['booking_guest','find_account','search_accounts','select_account','account_profile','notes','desk_newcomers_state','club_stats_state','tbank_status','recent_payers','promo_notes_state','product_stock','start_data_export','data_export_state','check_update','download_update'].includes(method))await refresh();return result}catch{$('error').textContent='Не удалось выполнить команду. Проверьте связь с агентом';return null}}
/* The list always shows every booking; a picked PC only highlights its own and owns the «+». */
let picked=new Set();
// Left click picks a PC, Ctrl+click or a drag frame picks several (company booking); right click opens actions.
function selectHosts(ids,scroll=true){
 picked=new Set(ids.map(String));selectedHost=picked.size?[...picked].at(-1):null;if(view!=='hall')panel('hall');
 document.querySelectorAll('#desk-map [data-host-id]').forEach(b=>b.classList.toggle('selected',picked.has(b.dataset.hostId)));
 markSelected(scroll);
}
function selectHost(id){selectHosts(id==null?[]:[id])}
function markSelected(scroll=false){
 setDeskText($('add-booking-label'),picked.size>1?'Бронь · '+picked.size+' ПК':selectedHost?'Бронь · '+hostName(selectedHost):'Новая бронь');
 let first=null;for(const card of $('grid').querySelectorAll('.card[data-booking-id]')){const on=picked.has(card.booking?.host_id);card.classList.toggle('focus',on);if(on&&!first)first=card}
 if(scroll&&first)first.scrollIntoView({block:'nearest',behavior:'smooth'});
}
// Second tap confirms: no system dialogs anywhere in Desk.
function armTap(btn,armed,action){
 if(btn.dataset.armed){clearTimeout(btn.armTimer);delete btn.dataset.armed;btn.textContent=btn.dataset.label;action();return}
 btn.dataset.label=btn.textContent;btn.dataset.armed='1';btn.textContent=armed;
 btn.armTimer=setTimeout(()=>{if(btn.dataset.armed){delete btn.dataset.armed;btn.textContent=btn.dataset.label}},3000);
}
// Keep stable nodes: polling must not collapse details, steal focus or reset selection.
function setDeskText(node,value){const text=String(value??'');if(node.textContent!==text)node.textContent=text}
function reconcileDeskChildren(parent,nodes){
 const wanted=new Set(nodes);for(const child of [...parent.children])if(!wanted.has(child))child.remove();
 nodes.forEach((node,i)=>{if(parent.children[i]!==node)parent.insertBefore(node,parent.children[i]||null)});
}
// Clipboard: Windows itself through Desk first (the web view's own clipboard can hang silently), then the browser ways.
async function deskCopy(value){
 const text=String(value);
 try{const r=await window.pywebview?.api?.copy_text?.(text);if(r?.ok)return true}catch{}
 try{const area=document.createElement('textarea');area.value=text;area.style.cssText='position:fixed;opacity:0;left:-999px';document.body.append(area);area.select();const ok=document.execCommand('copy');area.remove();if(ok)return true}catch{}
 try{await Promise.race([navigator.clipboard.writeText(text),new Promise((_,no)=>setTimeout(no,800))]);return true}catch{return false}
}
async function copyDeskText(value,status){
 setDeskText(status,await deskCopy(value)?'Скопировано':'Не удалось скопировать. Выделите текст и нажмите Ctrl+C');
}

const density=$('compact-bookings');
function setCompact(on){density.setAttribute('aria-pressed',String(on));$('grid').classList.toggle('is-compact',on)}
try{setCompact(localStorage.getItem('desk.compactBookings')!=='0')}catch{setCompact(true)}
density.onclick=()=>{const on=density.getAttribute('aria-pressed')!=='true';setCompact(on);try{localStorage.setItem('desk.compactBookings',on?'1':'0')}catch{}};
// Leave every existing action independent; only linked accounts navigate.
function linkBookingGuest(card,button,getId){
 const open=()=>{const userId=Number(getId());if(Number.isSafeInteger(userId)&&userId>0)window.openGuestProfile({userId})};
 button.type='button';button.onclick=open;

}
const maskDeskPhone=value=>String(value||'').replace(/\D/g,'').replace(/^.*?(?=\d{4}$)/,'••• ');
function linkBookingSeat(card,button){
 const show=()=>{const id=card.booking?.host_id;if(id){selectHosts([id],false);window.openHostMenu?.(id,'main',[],true)}};
 button.type='button';button.title='Открыть карточку ПК';button.onclick=show;
 card.addEventListener('click',e=>{if(!e.target.closest('button,details,summary,input,textarea,a')&&!window.getSelection()?.toString())show()});
}
function deskBookingRange(b){
 const start=Date.parse(b.starts_at),end=Date.parse(b.ends_at);
 if(!Number.isFinite(start))return 'Время не указано';
 const sd=gizmoDate.format(start),ed=Number.isFinite(end)?gizmoDate.format(end):'';
 return sd+' '+fmt(start)+(ed?' – '+(ed===sd?'':ed+' ')+fmt(end):'')+' МСК';
}
/* Compact booking row: PC, guest, time and status on two lines; guest data folds out. */
function makeBookingCard(){
 const card=document.createElement('article'),fields={};
 const el=(parent,key,tag,cl)=>{const node=document.createElement(tag);if(cl)node.className=cl;if(key)fields[key]=node;parent.append(node);return node};
 const top=el(card,null,'div','card-top');el(el(top,null,'h2'),'host','button','booking-host');linkBookingSeat(card,fields.host);el(top,'tag','span','tag');el(top,'time','p','time');
 const mid=el(card,null,'div','card-mid');el(mid,'guest','button','guest booking-guest');linkBookingGuest(card,fields.guest,()=>card.booking.gizmo_user_id);el(mid,'status','p','status-pill');el(card,'phoneMask','p','compact-phone');
 el(card,'codeLabel','small','code-label');setDeskText(fields.codeLabel,'Код старой брони');el(card,'code','strong','code');el(card,'message','p','dim');
 const details=el(card,'details','details','guest-details'),heading=document.createElement('summary');heading.textContent='Гость и контакт';details.append(heading);
 const info=document.createElement('div');info.className='guest-info';details.append(info);
 const detailRows=['Имя','Никнейм','Телефон','Gizmo ID','Telegram ID'].map(label=>{const p=document.createElement('p');info.append(p);return {p,label}});
 const phone=document.createElement('button');phone.type='button';phone.textContent='Копировать телефон';details.append(phone);
 const detailStatus=document.createElement('p');detailStatus.setAttribute('role','status');details.append(detailStatus);
 el(details,'id','small','booking-id');
 function guestInfo(values){values.forEach((value,i)=>setDeskText(detailRows[i].p,detailRows[i].label+': '+(value||'Нет данных')));card.phone=values[2]||'';phone.disabled=!card.phone}
 phone.onclick=()=>copyDeskText(card.phone,detailStatus);
 details.addEventListener('toggle',async()=>{
  if(!details.open||details.dataset.loaded||details.dataset.loading)return;
  details.dataset.loading='1';const identity=card.identity;const r=await invoke('booking_guest',card.booking.id);delete details.dataset.loading;
  if(!card.isConnected||identity!==card.identity)return;
  if(r?.user){details.dataset.loaded='1';guestInfo([[r.user.firstName,r.user.lastName].filter(Boolean).join(' '),r.user.username,r.user.mobilePhone||r.user.phone,r.gizmo_user_id,r.telegram_id]);setDeskText(detailStatus,'')}
  else setDeskText(detailStatus,r?.error||'Нет связи с Gizmo');
 });
 const actions=el(card,'actions','div','actions');actions.append(details);
 // A note on the booking (who called, what they asked for): written now or later, saved on the server.
 const noteBtn=document.createElement('button');noteBtn.type='button';noteBtn.className='btn-note';noteBtn.textContent='Заметка';actions.append(noteBtn);
 const noteText=el(card,'note','p','booking-note');
 const noteEdit=document.createElement('div');noteEdit.className='booking-note-edit';noteEdit.hidden=true;
 const noteInput=document.createElement('textarea');noteInput.maxLength=300;noteInput.rows=2;noteInput.placeholder='Например: придут втроём, нужен руль';noteInput.setAttribute('enterkeyhint','done');
 const noteSave=document.createElement('button');noteSave.type='button';noteSave.className='btn-note-save';noteSave.textContent='Сохранить';
 noteEdit.append(noteInput,noteSave);card.insertBefore(noteEdit,actions);card.insertBefore(noteText,noteEdit);
 noteInput.addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();noteInput.blur()}});
 noteBtn.onclick=()=>{noteEdit.hidden=!noteEdit.hidden;if(!noteEdit.hidden){noteInput.value=card.booking.admin_note||'';noteInput.focus()}};
 noteSave.onclick=async()=>{noteSave.disabled=true;const text=noteInput.value.trim();const r=await invoke('booking_note',card.booking.id,text);noteSave.disabled=false;
  if(r?.ok){card.booking.admin_note=text;setDeskText(noteText,text);noteText.hidden=!text;noteEdit.hidden=true;}else setDeskText(copyStatus,r?.error||'Заметка не сохранилась')};
 const copy=document.createElement('button');copy.type='button';copy.className='icon-btn';copy.innerHTML='<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><rect x="8" y="8" width="13" height="13"/><path d="M16 8V3H3v13h5"/></svg>';copy.setAttribute('aria-label','Копировать номер брони');copy.title='Копировать номер брони';actions.append(copy);
 const cancel=document.createElement('button');cancel.type='button';cancel.className='btn-cancel';cancel.textContent='Отменить';cancel.setAttribute('aria-label','Отменить бронь');actions.append(cancel);
 const copyStatus=el(card,'copyStatus','p','note');copyStatus.setAttribute('role','status');copy.onclick=()=>copyDeskText(card.booking.id,copyStatus);
 cancel.onclick=()=>deskConfirm('Отменить бронь',hostName(card.booking.host_id)+' · '+deskBookingRange(card.booking),async()=>{const b=card.booking;cancel.disabled=true;setDeskText(copyStatus,'Отправляем отмену…');try{const r=await invoke('cancel_booking',b.id);setDeskText(copyStatus,r?.ok?'Отмена отправлена':r?.error||'Нет ответа. Проверьте бронь перед повтором.')}finally{cancel.disabled=false}});
 card.update=b=>{
  card.booking=b;card.dataset.bookingId=b.id;const cl='card '+b.status+(card.classList.contains('leaving')?' leaving':'');if(card.className!==cl)card.className=cl;
  const identity=JSON.stringify([b.gizmo_user_id,b.telegram_id]);if(identity!==card.identity){card.identity=identity;delete details.dataset.loaded;setDeskText(detailStatus,'')}
  setDeskText(fields.tag,b.admin_created?'ОТ АДМИНА':b.mode==='arrival'?'В ТЕЧЕНИЕ ЧАСА':'КО ВРЕМЕНИ');setDeskText(fields.host,hostName(b.host_id));
  fields.guest.disabled=!(Number(b.gizmo_user_id)>0);setDeskText(fields.guest,(b.username||b.guest_name||'Гость')+(b.for_friend?' · для друга':''));setDeskText(fields.status,labels[b.status]||b.status);
  setDeskText(fields.time,deskBookingRange(b));setDeskText(fields.phoneMask,maskDeskPhone(b.mobile_phone));fields.phoneMask.hidden=!b.mobile_phone;
  if(!details.dataset.loaded)guestInfo([[b.first_name,b.last_name].filter(Boolean).join(' '),b.username,b.mobile_phone,b.gizmo_user_id,b.telegram_id]);
  fields.codeLabel.hidden=fields.code.hidden=!b.code;setDeskText(fields.code,b.code);setDeskText(fields.message,b.message||'');setDeskText(fields.id,'Бронь '+b.id);
  setDeskText(fields.note,b.admin_note||'');fields.note.hidden=!b.admin_note;noteBtn.classList.toggle('has-note',!!b.admin_note);
  cancel.hidden=!['requested','waiting','holding','attention','checkin_pending','release_requested','in_session'].includes(b.status);
 };
 return card;
}
// Company bookings: admin bookings with the same start and name are shown as one block.
const groupKey=b=>b.admin_created&&b.guest_name?b.starts_at+'|'+b.guest_name:null;
function makeGroup(key){
 const box=document.createElement('section');box.className='booking-group';box.dataset.key=key;
 box.innerHTML='<div class="group-head"><span class="tag">Группа</span><h3></h3><p class="time"></p></div><p class="group-pcs"></p><div class="group-body"></div><div class="actions"><button type="button" class="btn-cancel group-cancel" aria-label="Отменить бронь компании">Отменить всех</button></div>';
 box.querySelector('.group-cancel').onclick=e=>{
  const button=e.currentTarget,cards=[...box.querySelectorAll('.card[data-booking-id]')],ids=cards.map(c=>c.booking.id);
  deskConfirm('Отменить бронь компании',cards.map(c=>hostName(c.booking.host_id)).join(', ')+' · '+deskBookingRange(cards[0].booking),async()=>{
   button.disabled=true;const r=await invoke('cancel_bookings',ids);button.disabled=false;
   const status=box.querySelector('[role=status]');setDeskText(status,r?.ok?'Отменено · '+ids.length+' ПК':r?.error||'Не все брони отменились. Проверьте каждое место.');
  });
 };
 const status=document.createElement('p');status.className='note';status.setAttribute('role','status');box.append(status);
 return box;
}
const gizmoDate=new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Moscow',day:'numeric',month:'short'});
const gizmoClock=new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Moscow',hour:'2-digit',minute:'2-digit'});
function gizmoBookings(s){
 const now=Date.now();
 return (s.gizmo_bookings||[]).filter(b=>Date.parse(b.ends_at)>now).sort((a,b)=>Date.parse(a.starts_at)-Date.parse(b.starts_at));
}
function gizmoCard(b,stale){
 const card=document.createElement('article');
 card.className='card gizmo-reservation';card.dataset.bookingId='gizmo-'+b.gizmo_id+'-'+b.host_id;card.booking=b;
 const add=(parent,tag,cls,value)=>{const node=document.createElement(tag);node.className=cls;node.textContent=value;parent.append(node);return node};
 const header=add(card,'div','native-card-head','');
 linkBookingSeat(card,add(header,'button','native-card-pc booking-host',hostName(b.host_id)));
 add(header,'span','native-card-source'+(b.from_app?' from-app':''),b.from_app?'Мини-апп':b.desk_manual?'От администратора':'Gizmo Manager');
 const guest=add(card,'div','native-card-guest','');
 const title=add(guest,'h3','native-card-name','');
 const name=b.guest_name||(b.account_id?'Гость № '+b.account_id:'Гость без имени');
 if(b.account_id>0){const profile=add(title,'button','booking-guest',name);linkBookingGuest(card,profile,()=>b.account_id);profile.title='Открыть профиль гостя'}else title.textContent=name;
 const contacts=[b.guest_username!==name?b.guest_username:'',maskDeskPhone(b.guest_phone)].filter(Boolean).join(' · ');
 if(contacts)add(guest,'p','native-card-contacts',contacts);
 if(b.guest_phone){
  const details=add(guest,'details','guest-details','');add(details,'summary','','Гость и контакт');
  add(details,'p','',b.guest_phone);
  const copy=add(details,'button','','Копировать телефон');copy.type='button';
  const notice=add(details,'p','note','');notice.setAttribute('role','status');copy.onclick=()=>copyDeskText(b.guest_phone,notice);
 }
 const start=new Date(b.starts_at),end=new Date(b.ends_at),startDate=gizmoDate.format(start),endDate=gizmoDate.format(end);
 const timing=add(card,'div','native-card-timing','');
 const range=startDate===endDate
  ? gizmoClock.format(start)+' – '+gizmoClock.format(end)
  : startDate+' '+gizmoClock.format(start)+' – '+endDate+' '+gizmoClock.format(end);
 add(timing,'strong','native-card-hours',range);
 add(timing,'span','native-card-day',(startDate===endDate?startDate+' · ':'')+'МСК');
 add(card,'p',stale?'native-card-meta is-stale':'native-card-meta',stale?'Расписание не обновлено':'Бронь № '+b.gizmo_id);
 if(stale)return card;
 if(['cancel_queued','cancelling'].includes(b.desk_status)){
  add(card,'p','native-card-meta','Отменяем в Gizmo…');
 }else if(b.desk_status==='confirmed'&&Date.parse(b.ends_at)>Date.now()
    &&(Date.parse(b.starts_at)>Date.now()||b.can_cancel_started)){
  const actions=add(card,'div','actions native-card-actions','');
  const cancel=add(actions,'button','btn-cancel','Отменить бронь');cancel.type='button';
  const notice=add(actions,'p','note','');notice.setAttribute('role','status');
  cancel.onclick=()=>deskConfirm('Отменить бронь',hostName(b.host_id)+' · '+deskBookingRange(b),async()=>{
   setDeskText(notice,'Отправляем отмену…');
   cancel.disabled=true;
   const result=await invoke('cancel_gizmo_booking',b.gizmo_id,b.host_id,b.starts_at,b.ends_at);
   if(result?.ok){setDeskText(cancel,'Отменяем в Gizmo…');return}
   cancel.disabled=false;setDeskText(notice,result?.error||'Нет ответа. Проверьте статус перед повтором.');
  });
 }else{
  add(card,'p','native-card-meta',Date.parse(b.starts_at)<=Date.now()?'Бронь началась · управление в Gizmo Manager':'Управление в Gizmo Manager');
 }
 return card;
}
function bookings(s){
 const grid=$('grid');
 // A guest who already sat down is a session, not a booking: the card leaves the list at once.
 const rows=s.rows.filter(b=>!b.instant&&!['attention','in_session','cancelled','expired','completed'].includes(b.status)).sort((a,b)=>Date.parse(a.starts_at)-Date.parse(b.starts_at)||Number(a.host_id)-Number(b.host_id));
 const native=gizmoBookings(s);
 setDeskText($('booking-total'),rows.length+native.length||'');
 const existing=new Map([...grid.querySelectorAll('.card[data-booking-id]')].map(card=>[card.dataset.bookingId,card]));
 const groups=new Map([...grid.querySelectorAll('.booking-group')].map(g=>[g.dataset.key,g]));
 const count={};rows.forEach(b=>{const k=groupKey(b);if(k)count[k]=(count[k]||0)+1});
 const nodes=[],members=new Map();
 for(const b of rows){
  const card=existing.get(String(b.id))||makeBookingCard();card.update(b);
  const k=groupKey(b);
  if(k&&count[k]>1){let g=groups.get(k);if(!g){g=makeGroup(k);groups.set(k,g)}if(!members.has(k)){members.set(k,[]);nodes.push(g)}members.get(k).push(card)}
  else nodes.push(card);
  card.dataset.phase=b.status==='attention'?'urgent':Date.parse(b.starts_at)>Date.now()?'next':'now';
 }
 for(const [k,cards] of members){const g=groups.get(k),b=cards[0].booking;setDeskText(g.querySelector('h3'),b.guest_name);setDeskText(g.querySelector('.time'),clubArrivalLabel(b.starts_at));setDeskText(g.querySelector('.group-pcs'),cards.length+' ПК · '+cards.map(c=>c.booking.host_id).join(' · '));reconcileDeskChildren(g.querySelector('.group-body'),cards)}
 const observed=Date.parse(s.gizmo_bookings_at),stale=!Number.isFinite(observed)||Date.now()-observed>30000;
 for(const b of native){
  const previous=existing.get('gizmo-'+b.gizmo_id+'-'+b.host_id),key=JSON.stringify([b,stale,Date.parse(b.starts_at)>Date.now()]);
  const node=previous?.renderKey===key?previous:gizmoCard(b,stale);node.renderKey=key;
  node.dataset.phase=['review','cancel_queued','cancelling'].includes(b.desk_status)?'urgent':Date.parse(b.starts_at)>Date.now()?'next':'now';
  nodes.push(node);
 }
 const first=n=>n.booking||n.querySelector('.card')?.booking||{};
 for(const n of nodes)if(n.classList.contains('booking-group'))n.dataset.phase=n.querySelector('.card')?.dataset.phase||'now';
 nodes.sort((a,b)=>Number(b.dataset.phase==='urgent')-Number(a.dataset.phase==='urgent')||Date.parse(first(a).starts_at)-Date.parse(first(b).starts_at)||Number(first(a).host_id)-Number(first(b).host_id));
 const empty=grid.querySelector('.empty')||document.createElement('div');empty.className='empty';empty.hidden=nodes.length>0;
 setDeskText(empty,'Броней пока нет');nodes.push(empty);
 reconcileDeskChildren(grid,nodes);window.applyDeskBookingFilter?.();markSelected();
}

/* Hall plan: the same schematic as the mini-app (360×416 units), scaled to fit the board. */
const PLAN_SEATS={11:[140,44],12:[180,44],13:[220,44],14:[260,44],15:[300,44],21:[140,132],22:[180,132],23:[220,132],24:[260,132],25:[300,132],
 402:[24,32],401:[64,32],304:[24,104],303:[64,104],302:[24,144],301:[64,144],
 204:[24,216],205:[24,256],206:[24,296],207:[24,336],208:[24,376],201:[64,296],202:[64,336],203:[64,376],
 104:[184,216],105:[184,256],106:[184,296],101:[256,216],102:[256,256],103:[256,296]};
const PLAN_ZONES=[['Зона 400',8,8,104,64,''],['Зона 300',8,80,104,104,''],['VIP 1',120,8,232,84,'vip1'],['VIP 2',120,100,232,84,'vip2'],['Зона 200',8,192,104,224,''],['Зона 100',120,192,232,152,'']];
const planRoom=id=>{const n=Number(id);return n<20?'vip1':n<30?'vip2':'std'};
function buildPlan(container,{picker=false,onPick,onMenu}={}){
 const layer=document.createElement('div');layer.className='plan-layer';
 for(const [title,x,y,w,h,room] of PLAN_ZONES){const z=document.createElement('div');z.className='plan-zone'+(room?' '+room:'');z.style.cssText=`left:${x}px;top:${y}px;width:${w}px;height:${h}px`;const t=document.createElement('span');t.textContent=title;z.append(t);layer.append(z)}
 const buttons=new Map();
 for(const [id,[x,y]] of Object.entries(PLAN_SEATS)){
  const btn=document.createElement('button');btn.type='button';btn.className='desk-pc unknown';btn.style.left=x+'px';btn.style.top=y+'px';btn.dataset.room=planRoom(id);
  if(picker){btn.textContent=id}
  else{btn.dataset.hostId=id;const number=document.createElement('b');number.textContent=id;const state=document.createElement('span');state.className='pc-state';state.setAttribute('aria-hidden','true');const phone=document.createElement('i');phone.className='miniapp-booking';phone.hidden=true;phone.setAttribute('aria-hidden','true');const queueMark=document.createElement('i');queueMark.className='queue-mark';queueMark.hidden=true;queueMark.innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 3h10M7 21h10M8 3c0 5 8 5 8 9s-8 4-8 9M16 3c0 5-8 5-8 9s8 4 8 9"/></svg>';const lock=document.createElement('i');lock.className='booking-lock';lock.hidden=true;lock.innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="11" width="14" height="10"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>';btn.append(number,state,phone,lock,queueMark)}
  btn.onclick=e=>onPick?.(id,btn,e);btn.oncontextmenu=e=>{e.preventDefault();(onMenu||onPick)?.(id,btn,e)};layer.append(btn);buttons.set(id,btn);
 }
 if(!picker){const ps5=document.createElement('button');ps5.type='button';ps5.className='desk-ps5 unknown';ps5.dataset.hostId='1';ps5.innerHTML='<svg viewBox="0 0 32 24" aria-hidden="true"><path d="M10 5h12c3 0 4 3 5 6l2 7c1 4-3 5-5 2l-3-3H11l-3 3c-2 3-6 2-5-2l2-7c1-3 2-6 5-6Z"/><path d="M9 9v6m-3-3h6"/></svg><span><strong>TV-зона PS5</strong><small class="pc-state"></small></span><i class="miniapp-booking" hidden aria-hidden="true"></i><i class="booking-lock" hidden>'+'<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="11" width="14" height="10"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>'+'</i>';ps5.onclick=e=>onPick?.('1',ps5,e);ps5.oncontextmenu=e=>{e.preventDefault();(onMenu||onPick)?.('1',ps5,e)};layer.append(ps5);buttons.set('1',ps5)}
 container.replaceChildren(layer);
 const fit=()=>{const w=container.clientWidth,h=container.clientHeight;if(!w||!h)return;const s=Math.min(w/360,h/424);layer.style.transform=`translate(${Math.max(0,(w-360*s)/2)}px,${Math.max(0,(h-424*s)/2)}px) scale(${s})`};
 new ResizeObserver(fit).observe(container);fit();
 return buttons;
}
window.buildDeskPlan=buildPlan;
const STATE_SHORT={free:'',busy:'Игра',reserved:'Блок',broken:'Рем.',unknown:'Офл.',connecting:'Вход'};
function hall(s){
 const map=$('desk-map'),fresh=s.last_sync&&Date.now()/1000-s.last_sync<30;
 if(!map.children.length){buildPlan(map,{
  onPick:(id,btn,e)=>{
   if(pickMode){selectHosts([id]);setPickMode(false);window.openHostMenu?.(id,'book');return}
   window.closeHostMenu?.();
   if(e?.ctrlKey||e?.metaKey){const next=new Set(picked);next.has(id)?next.delete(id):next.add(id);selectHosts([...next],false)}
   else{selectHosts([id],false);window.openHostMenu?.(id,'main',[],true)}
  },
  onMenu:id=>{if(picked.has(id)&&picked.size>1)window.openHostMenu?.(id,'multi',[...picked]);else{selectHosts([id],false);window.openHostMenu?.(id,'main')}}
 });setupFrameSelect(map)}
 const hosts=new Map((s.hosts||[]).map(h=>[h.host_id,h]));let free=0,busy=0,booked=0;
 const future=new Map();
 const now=Date.now();
 const calendarFresh=now-Date.parse(s.gizmo_bookings_at)<=30000;
 const scheduled=[...(calendarFresh?gizmoBookings(s):[]),...s.rows.filter(b=>!b.instant&&['requested','waiting','holding'].includes(b.status))];
 for(const b of scheduled){
  const startsAt=Date.parse(b.starts_at);
  if(startsAt>now&&(!future.has(b.host_id)||startsAt<future.get(b.host_id)))future.set(b.host_id,startsAt);
 }
 for(const btn of map.querySelectorAll('[data-host-id]')){
  const id=btn.dataset.hostId;
  const state=fresh?hosts.get(id)?.availability_state:null;
  const status=fresh?(hosts.get(id)?.status||'unknown'):'unknown';
  if(status==='free')free++;else if(status==='busy')busy++;else if(status==='reserved')booked++;
  const reservation=s.rows.find(b=>b.host_id===id&&!b.instant&&!b.admin_created&&['requested','waiting','holding','checkin_pending','cancel_requested'].includes(b.status));
  const phone=btn.querySelector('.miniapp-booking');if(phone.hidden===!!reservation)phone.hidden=!reservation;
  const queued=(s.queues||[]).find(q=>q.host_id===id);
  // Locked for a booking (2 hours ahead): green lock, hover shows who booked and when.
  const held=s.rows.find(b=>b.host_id===id&&!b.instant&&['holding','waiting'].includes(b.status));
  const lock=btn.querySelector('.booking-lock');if(lock.hidden===!!held)lock.hidden=!held;
  const who=held?(held.username||held.guest_name||'Гость')+' · '+clubArrivalLabel(held.starts_at)+(held.status==='waiting'?' · ПК ещё занят':''):'';
  if((btn.dataset.who||'')!==who){if(who)btn.dataset.who=who;else delete btn.dataset.who}
  const upcoming=future.get(id);
  let badge=btn.querySelector('.future-booking-mark');
  if(upcoming&&!badge){
   badge=document.createElement('span');badge.className='future-booking-mark';
   badge.setAttribute('aria-hidden','true');btn.append(badge);
  }else if(!upcoming)badge?.remove();
  if(upcoming)setDeskText(badge,'В '+gizmoClock.format(upcoming));
  const upcomingLabel=upcoming?' · Бронь с '+gizmoDate.format(upcoming)+' '+gizmoClock.format(upcoming)+' МСК':'';
  const availability=state==='restarting'?'Перезагрузка':state==='held'?'Поставлен блок':HOST_LABELS[status];
  const title=hostName(id)+': '+availability+(held?' · Бронь: '+who:reservation?' · Бронь из мини-приложения · '+(reservation.username||reservation.guest_name||'Гость'):'')+(queued?' · Очередь: '+queued.username:'')+upcomingLabel;
  if(btn.getAttribute('aria-label')!==title){btn.setAttribute('aria-label',title);if(held)btn.removeAttribute('title');else btn.title=title}
  // Queue from the app: an hourglass on the tile; the hover names who waits. The PC goes to them 3 minutes after it frees.
  const mark=btn.querySelector('.queue-mark');
  if(mark){if(mark.hidden===!!queued)mark.hidden=!queued;const q=queued?'Очередь: '+queued.username:'';if((btn.dataset.queue||'')!==q){if(q)btn.dataset.queue=q;else delete btn.dataset.queue}}
  btn.classList.toggle('has-rental',(s.rentals||[]).some(r=>r.host===id));
  btn.classList.toggle('selected',picked.has(id));
  if(btn.dataset.status===status&&btn.dataset.availability===(state||''))continue;
  btn.dataset.status=status;btn.dataset.availability=state||'';btn.classList.remove('free','busy','reserved','broken','unknown','connecting');btn.classList.add(status);
  setDeskText(btn.querySelector('.pc-state'),id==='1'?availability:state==='restarting'?'Рест.':STATE_SHORT[status]??'');
 }
 setDeskText($('hall-summary'),fresh?`Свободно ${free} · занято ${busy} · бронь ${booked}`:'Нет свежих данных от Gizmo');
}
async function refresh(){
 if(document.hidden||inFlight||!window.pywebview?.api)return;inFlight=true;
 try{
  const s=await window.pywebview.api.snapshot();current=s;window.renderRentals?.(s);window.renderHostMenu?.(s);window.renderRegistrations?.(s);window.renderUpdate?.(s);
  setDeskText($('connection'),(s.backend_label||'Сервер').toUpperCase()+(s.online?' · НА СВЯЗИ':' · НЕТ СВЯЗИ'));$('connection').className=s.online?'online':'offline';
  const gizmoOk=!!s.last_sync&&Date.now()/1000-s.last_sync<30;
  setDeskText($('gizmo-connection'),gizmoOk?'GIZMO · НА СВЯЗИ':'GIZMO · НЕТ СВЯЗИ');$('gizmo-connection').className=gizmoOk?'online':'offline';
  setDeskText($('error'),[s.error,s.sync_error,s.password_sync_error,!s.protocol_ready?'Сервис аккаунтов пока недоступен. Проверьте сообщение об ошибке выше.':''].filter(Boolean).join('\n'));
  const nativeKey=JSON.stringify(gizmoBookings(s).map(b=>[b,Date.parse(b.starts_at)>Date.now()]))+(Date.now()-Date.parse(s.gizmo_bookings_at)<=30000);
  const bookingKey=JSON.stringify(s.rows.map(b=>[b,Date.parse(b.starts_at)>Date.now()]))+selectedHost+nativeKey;if(refresh.bookingKey!==bookingKey){bookings(s);refresh.bookingKey=bookingKey}
  const hallKey=nativeKey+JSON.stringify(s.hosts)+gizmoOk+[...picked]+JSON.stringify((s.rentals||[]).map(r=>r.host))+JSON.stringify(s.rows.map(b=>[b.host_id,b.status,b.instant,b.admin_created,b.username,b.guest_name,b.starts_at,Date.parse(b.starts_at)>Date.now()]))+JSON.stringify(s.queues||[]);if(refresh.hallKey!==hallKey){hall(s);refresh.hallKey=hallKey}
  const requests=s.password_requests||[];setDeskText($('requests-count'),requests.length);$('requests-count').toggleAttribute('data-zero',!requests.length);
  const resetKey=JSON.stringify(requests);if(refresh.resetKey!==resetKey){renderResetRequests(requests);refresh.resetKey=resetKey}
  window.renderGuestPasswords?.(s);window.renderDeskWorkspace?.(s);
  if(!soundLoaded&&s.sound){soundLoaded=true;loadSound(s.sound)}
  $('sound-stop-global').hidden=!s.sound?.playing;
 }catch{$('connection').textContent='ПАНЕЛЬ НЕДОСТУПНА'}finally{inFlight=false}
}
// Guest profile card: every field copies on click, like the PC menu.
function renderGuestProfile(user){
 const box=$('account-result');box.replaceChildren();box.className='guest-profile';
 const rows=[['Ник',user.username],['Имя',[user.firstName,user.lastName].filter(Boolean).join(' ')],['Телефон',user.mobilePhone||user.phone],['Группа',user.group_name],['ID',user.id]];
 for(const [label,value] of rows){
  if(value===undefined||value===null||value==='')continue;
  const b=document.createElement('button'),small=document.createElement('small'),strong=document.createElement('b');
  b.type='button';b.className='info-row';b.dataset.copy=String(value);small.textContent=label;strong.textContent=String(value);b.append(small,strong);box.append(b);
 }
}
$('account-result').addEventListener('click',async e=>{
 const b=e.target.closest('[data-copy]');if(!b)return;
 if(await deskCopy(b.dataset.copy)){b.classList.add('copied');setTimeout(()=>b.classList.remove('copied'),900);window.deskFlash?.('Скопировано')}
 else window.deskFlash?.('Не удалось скопировать. Выделите текст и нажмите Ctrl+C');
});
function chooseAccount(user,requestId=null,focusPassword=true){
 foundAccount=user;selectedResetRequest=requestId;$('new-password').value='';$('identity-checked').checked=false;
 renderGuestProfile(user);
 $('account-message').textContent=requestId?'Аккаунт выбран по заявке. Проверьте личность гостя.':'';$('reset-user').hidden=false;
 if(focusPassword){$('reset-user').scrollIntoView({behavior:'smooth',block:'nearest'});$('new-password').focus({preventScroll:true})}
 else $('account-result').scrollIntoView({behavior:'smooth',block:'nearest'});
}
// Open a guest's profile from elsewhere (rental history): by Gizmo ID, or by search text for older records.
window.openGuestProfile=async({userId,query})=>{
 panel('accounts');
 if(userId){$('account-message').textContent='Открываем профиль…';const r=await invoke('select_account',userId);if(r?.user)chooseAccount(r.user,null,false);else $('account-message').textContent=r?.error||'Аккаунт недоступен';return}
 const input=$('account-search');input.value=query||'';input.focus();input.dispatchEvent(new Event('input'));
};
function renderResetRequests(requests){
 const box=$('password-requests'),existing=new Map([...$('password-requests').children].map(card=>[card.dataset.requestId,card])),nodes=[];
 for(const r of requests){
  const previous=existing.get(String(r.id));if(previous){setDeskText(previous.firstChild,'Gizmo ID '+r.gizmo_user_id+' · Telegram '+r.telegram_id);nodes.push(previous);continue}
  const card=document.createElement('section');card.className='reset-request';card.dataset.requestId=r.id;const title=document.createElement('p');title.textContent='Gizmo ID '+r.gizmo_user_id+' · Telegram '+r.telegram_id;card.append(title);
  const status=document.createElement('p');status.className='note';status.setAttribute('role','status');card.append(status);
  const actions=document.createElement('div');actions.className='request-actions';card.append(actions);
  const action=(label,callback)=>{const btn=document.createElement('button');btn.textContent=label;btn.onclick=async()=>{if(card.dataset.busy)return;card.dataset.busy='1';actions.querySelectorAll('button').forEach(e=>e.disabled=true);try{await callback(status)}finally{delete card.dataset.busy;actions.querySelectorAll('button').forEach(e=>e.disabled=false)}};actions.append(btn)};
  action('Сменить пароль',async status=>{status.textContent='Получаем аккаунт…';const result=await invoke('prepare_password_request',r.id);if(!result?.user){status.textContent=result?.error||'Нет связи';return}chooseAccount(result.user,r.id);status.textContent='Заполните форму смены пароля'});
  for(const [outcome,label,question] of [['done','Услуга предоставлена','Подтверждаете, что услуга по этой заявке уже предоставлена? Пароль этой кнопкой не меняется.'],['rejected','Закрыть без выполнения','Закрыть заявку без смены пароля? Гость увидит, что услуга не выполнена.']]){
   action(label,async status=>{const result=await invoke('resolve_password_request',r.id,outcome,true);status.textContent=result?.ok?(result.synced?'Заявка закрыта':'Результат сохранён. Ожидаем синхронизацию с мини-аппом.'):result?.error||'Нет связи';if(result?.ok&&selectedResetRequest===r.id){selectedResetRequest=null;foundAccount=null;$('new-password').value='';$('reset-user').hidden=true}});
  }
  nodes.push(card);
 }
 if(!nodes.length){const empty=box.querySelector('.empty-requests')||document.createElement('p');empty.className='empty-requests';setDeskText(empty,'Ожидающих запросов нет');nodes.push(empty)}
 reconcileDeskChildren(box,nodes);
}
/* Local front-desk notifications. Serialize settings writes, not playback stop. */
const SOUNDS=[['soft','Лайм','восходящий'],['bell','Колокол','звонкий'],['drop','Капля','нисходящий'],['chord','Аккорд','мелодичный'],['tick','Тик-тик','ритмичный']];
let soundState={preset:'soft',volume:100,duration:120,enabled:true,custom_name:''}, soundWrites=Promise.resolve();
function renderSoundPresets(){
 const box=$('sound-presets');
 if(!box.children.length)for(const [id,name,hint] of SOUNDS){
  const b=document.createElement('button');b.type='button';b.dataset.preset=id;b.setAttribute('role','radio');
  b.innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9v6h4l5 4V5L8 9Z"/><path d="M16 9a4 4 0 0 1 0 6"/></svg><strong></strong><small></small>';
  b.querySelector('strong').textContent=name;b.querySelector('small').textContent=hint;
  b.onclick=()=>selectSound(id);box.append(b);
 }
 for(const b of box.children)b.setAttribute('aria-checked',String(b.dataset.preset===soundState.preset));
 $('sound-use-custom').hidden=!soundState.custom_name;
 $('sound-use-custom').setAttribute('aria-pressed',String(soundState.preset==='custom'));
 setDeskText($('sound-file-name'),soundState.custom_name||'Локальный WAV · до 15 секунд');
 $('sound-preview').disabled=!soundState.enabled||!soundState.volume;
}
function loadSound(s){
 soundState={...soundState,...s};$('sound-volume').value=soundState.volume;
 $('volume-label').value=soundState.volume+'%';$('sound-enabled').checked=soundState.enabled;
 $('sound-duration').value=String(soundState.duration);renderSoundPresets();
}
function saveSound(){
 const config={preset:soundState.preset,volume:Number($('sound-volume').value),enabled:$('sound-enabled').checked,duration:Number($('sound-duration').value)};
 Object.assign(soundState,config);renderSoundPresets();
 soundWrites=soundWrites.catch(()=>null).then(async()=>{
  const r=await invoke('sound_settings',config);setDeskText($('sound-result'),!r||r.error?(r?.error||'Не удалось сохранить звук'):'');
  return !!r&&!r.error;
 });return soundWrites;
}
async function previewSound(){
 if(!soundState.enabled||!soundState.volume)return;
 const r=await invoke('preview_sound',soundState.preset);
 setDeskText($('sound-result'),r?.ok?'':(r?.error||'Прослушивание недоступно: проверьте, не заглушён ли Desk и не звучит ли уведомление.'));
}
async function selectSound(id){soundState.preset=id;renderSoundPresets();if(await saveSound()&&soundState.preset===id)await previewSound()}
$('sound-volume').oninput=e=>$('volume-label').value=e.target.value+'%';
$('sound-volume').onchange=$('sound-enabled').onchange=$('sound-duration').onchange=saveSound;
$('sound-preview').onclick=previewSound;
$('sound-stop').onclick=$('sound-stop-global').onclick=()=>invoke('stop_sound');
$('sound-use-custom').onclick=()=>selectSound('custom');
$('sound-file').onclick=async()=>{
 const b=$('sound-file');b.disabled=true;
 try{await soundWrites;const r=await invoke('choose_sound_file');if(r?.cancelled)return;
  if(r&&!r.error){loadSound(r);setDeskText($('sound-result'),'Свой звук выбран')}
  else setDeskText($('sound-result'),r?.error||'Не удалось загрузить WAV');
 }finally{b.disabled=false}
};
renderSoundPresets();
$('find-user').onsubmit=async e=>{e.preventDefault();foundAccount=null;selectedResetRequest=null;$('reset-user').hidden=true;$('account-message').textContent='Поиск…';const result=await invoke('find_account',$('account-search').value.trim());if(!result?.user){$('account-message').textContent=result?.error||'Нет ответа';return}chooseAccount(result.user)};
$('account-search').oninput=()=>{foundAccount=null;selectedResetRequest=null;$('new-password').value='';$('reset-user').hidden=true;$('account-result').textContent=''};
$('reset-user').onsubmit=async e=>{e.preventDefault();if(!foundAccount||!$('identity-checked').checked)return;const btn=e.target.querySelector('button');btn.disabled=true;const password=$('new-password').value;$('new-password').value='';const result=selectedResetRequest?await invoke('reset_password_request',selectedResetRequest,foundAccount.username,password,true):await invoke('reset_password',foundAccount.id,foundAccount.username,password);$('account-message').textContent=result?.ok?(result.synced===false?'Пароль изменён и проверен. Заявка ожидает синхронизации — повторять смену не нужно.':'Пароль изменён и проверен. Услуга предоставлена. Сообщите пароль гостю лично.'):result?.error||'Результат неизвестен. Проверьте аккаунт';if(result?.ok){foundAccount=null;selectedResetRequest=null;$('reset-user').hidden=true}btn.disabled=false;};
document.addEventListener('visibilitychange',()=>{if(!document.hidden)refresh()});
window.addEventListener('pywebviewready',()=>{refresh();window.initClubManagement?.();setInterval(refresh,2000)});
panel('hall');

// Splash: the 1SHOT logo fills, then the desk fades in. No club requests are made for it.
(()=>{const loader=window.oneshotLoader?.build($('splash-loader'));if(loader&&!matchMedia('(prefers-reduced-motion: reduce)').matches)loader.run(2200);else loader?.set(1)})();
setTimeout(()=>$('desk-splash').classList.add('done'),2500);setTimeout(()=>$('desk-splash').remove(),3200);

// Moscow clock in the status bar.
(()=>{const tick=()=>setDeskText($('clock-chip'),new Date().toLocaleTimeString('ru-RU',{timeZone:'Europe/Moscow',hour:'2-digit',minute:'2-digit'})+' МСК');tick();setInterval(tick,10000)})();

(()=>{const c=$('matrix-rain'),ctx=c.getContext('2d'),reduced=matchMedia('(prefers-reduced-motion: reduce)');let columns=[],w,h,raf=0,last=0;function resize(){w=innerWidth;h=innerHeight;c.width=w;c.height=h;columns=Array.from({length:Math.ceil(w/24)},()=>Math.random()*h/20)}function draw(t){if(document.hidden||reduced.matches){raf=0;return}raf=requestAnimationFrame(draw);if(t-last<90)return;last=t;ctx.fillStyle='#0002';ctx.fillRect(0,0,w,h);ctx.font='14px monospace';ctx.fillStyle='#ffffff55';const glyphs='⌁×+⟋⟍⋮⊞◇▱⊥⌜⌟≋';columns.forEach((y,i)=>{ctx.fillText(glyphs[Math.random()*glyphs.length|0],i*24,y*20);columns[i]=y*20>h&&Math.random()>.97?0:y+.4})}function start(){if(!raf&&!document.hidden&&!reduced.matches)raf=requestAnimationFrame(draw)}addEventListener('resize',resize);document.addEventListener('visibilitychange',start);reduced.addEventListener('change',start);resize();start()})();


let pickMode=false;
function setPickMode(on){pickMode=on;$('pick-hint').hidden=!on;document.body.classList.toggle('pick-mode',on)}
$('add-booking').onclick=()=>{
 if(picked.size>1){window.openHostMenu?.(selectedHost,'group',[...picked],true);return}
 if(selectedHost){window.openHostMenu?.(selectedHost,'book',[],true);return}
 if(window.openDeskReservationPicker)window.openDeskReservationPicker();else setPickMode(!pickMode)
};
// Drag on empty floor draws a frame; every PC it touches is picked (Ctrl adds to the current pick).
function setupFrameSelect(map){
 let start=null,frame=null;
 map.addEventListener('mousedown',e=>{if(e.button!==0||e.target.closest('[data-host-id]'))return;start={x:e.clientX,y:e.clientY,add:e.ctrlKey||e.metaKey};e.preventDefault()});
 addEventListener('mousemove',e=>{
  if(!start)return;const w=Math.abs(e.clientX-start.x),h=Math.abs(e.clientY-start.y);if(!frame&&w+h<6)return;
  if(!frame){frame=document.createElement('div');frame.className='sel-frame';document.body.append(frame)}
  Object.assign(frame.style,{left:Math.min(e.clientX,start.x)+'px',top:Math.min(e.clientY,start.y)+'px',width:w+'px',height:h+'px'});
 });
 addEventListener('mouseup',e=>{
  if(!start)return;const s0=start;start=null;
  if(!frame){if(!s0.add){window.closeHostMenu?.();selectHosts([],false)}return}
  const r=frame.getBoundingClientRect();frame.remove();frame=null;
  const hit=[...map.querySelectorAll('[data-host-id]')].filter(b=>{const q=b.getBoundingClientRect();return q.right>r.left&&q.left<r.right&&q.bottom>r.top&&q.top<r.bottom}).map(b=>b.dataset.hostId);
  selectHosts(s0.add?[...new Set([...picked,...hit])]:hit,false);
 });
}
document.querySelector('nav .exit').onclick=e=>armTap(e.currentTarget.querySelector('span'),'Точно выйти?',()=>invoke('quit'));
