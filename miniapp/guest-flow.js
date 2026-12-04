/* Time-first visitor flow, scoped to the public hall. No owner or price data is inferred. */
(() => {
 const $=id=>document.getElementById(id);
 const planner=$('hall-planner'),list=$('guest-seat-list'),floor=document.querySelector('.floor-shell');
 const minute=60000,storage='1shot.guestFlow';
 let mode='now',view='map',onlyFree=false,begin=0,length=60,painted='',resumeSeat=null;
 const button=(label,kind='guest-secondary')=>{const b=document.createElement('button');b.type='button';b.className=kind;b.textContent=label;return b};
 const text=(tag,value,cls)=>{const e=document.createElement(tag);e.className=cls||'';e.textContent=value;return e};
 const seatName=id=>id==='1'?'PS5':'ПК '+id;
 const dayPrice=()=>[...document.querySelectorAll('.price-row')].find(row=>row.firstElementChild.textContent.trim()==='1 час');
 const clock=new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Moscow',hour:'2-digit',minute:'2-digit'});
 const readableDate=new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Moscow',day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'});
 const native=()=>window.nativeBooking;
 const currentId=()=>document.querySelector('.zone-tabs [aria-pressed="true"]')?.dataset.zone||'all';
 const canBrowse=()=>!!window.deskAvailability?.blocked||!!window.clubBookingReadOnly?.();
 const fromStorage=()=>{try{return JSON.parse(sessionStorage.getItem(storage)||'null')}catch{return null}};
 const saveStorage=item=>{try{sessionStorage.setItem(storage,JSON.stringify(item))}catch{}};
 const condition=(id,start=begin)=>mode==='later'&&start
  ? native()?.intervalsFor(id,start,start+length*minute)||'unknown'
  : native()?.status(id,liveHostStatus(hostsData[id]))||liveHostStatus(hostsData[id]);
 const group=pc=>pc.group==='vip'?'VIP '+(Number(pc.id)<20?1:2):'Зона '+pc.zone;
 const stateCopy={free:'Свободен',busy:'Занят',reserved:'Забронирован',broken:'Недоступен',unknown:'Нет свежих данных',connecting:'Подключается'};
 const visibleSeats=()=>HALL_LAYOUT.filter(pc=>PLAN_SEATS[pc.id]&&(currentId()==='all'||planZoneOf(pc.id)===currentId()));
 const available=(start=begin)=>visibleSeats().filter(pc=>condition(pc.id,start)==='free');
 const statusTime=()=>native()?.now()||Date.now();
 function press(b,on){b.setAttribute('aria-pressed',String(on))}
 function remember(next={}){
  saveStorage({mode,view,onlyFree,begin,length,zone:currentId(),section:next.section||'hall',host:next.host||null,until:Date.now()+30*minute});
 }
 function resume(next){
  const data=fromStorage();
  if(!data||data.until<Date.now()){
   if(next?.section)navTo(next.section);
   return;
  }
  mode=data.mode==='later'?'later':'now';
  view=data.view==='list'?'list':'map';
  onlyFree=!!data.onlyFree;
  begin=Number(data.begin)||0;length=[30,60,90,120,180,240,300,360].includes(data.length)?data.length:60;
  if(begin<statusTime()+minute){begin=0;mode=data.mode==='later'?'later':'now'}
  if(PLAN_ZONES[data.zone])switchZone(data.zone);
  applyWindow();
  navTo(next?.section||data.section||'hall');
  const id=String(next?.host||data.host||'');
  resumeSeat=PLAN_SEATS[id]?id:null;
  try{sessionStorage.removeItem(storage)}catch{}
  refresh();
 }

 planner.innerHTML=`
 <div class="guest-planner-row">
  <div class="guest-switch" role="group" aria-label="Когда хочешь играть">
   <button type="button" id="guest-now" aria-pressed="true">Сейчас</button><button type="button" id="guest-later" aria-pressed="false">На потом</button>
  </div>
  <button type="button" class="guest-secondary" id="guest-prices">Тарифы</button>
  <button type="button" class="guest-secondary" id="guest-view" aria-pressed="false">Список</button>
 </div>
 <div class="guest-time" id="guest-time" hidden>
  <label>Начало · МСК<select id="guest-begin" aria-label="Начало брони по Москве"></select></label>
  <label>Длительность<select id="guest-length" aria-label="Длительность брони">
   <option value="30">30 мин</option><option value="60" selected>1 час</option><option value="90">1 ч 30 мин</option>
   <option value="120">2 часа</option><option value="180">3 часа</option><option value="240">4 часа</option><option value="300">5 часов</option><option value="360">6 часов</option>
  </select></label>
 </div>
 <div class="guest-planner-note"><p id="guest-hall-status" role="status"></p><button class="guest-secondary" type="button" id="guest-free">Свободные</button></div>
 <div class="guest-alternatives" id="guest-alternatives" hidden></div>`;
 const set=(el,value)=>{if(el.textContent!==value)el.textContent=value};
 const setList=(next)=>{view=next;refresh();if(!floor.hidden)requestAnimationFrame(()=>setPlanView(activeZone,false))};
 const applyWindow=()=>{native()?.setSelection(mode==='later'?begin:0,mode==='later'?begin+length*minute:0)};
 function applyAlternative(from,to){
  if(Number.isFinite(from)&&to>from){
   mode='later';begin=from;length=(to-from)/minute;applyWindow();refresh();
  }
 }
 function chooseMode(next){
  if(mode===next)return;
  mode=next;onlyFree=false;
  if(mode==='later')view='list';
  applyWindow();refresh();
 }
 $('guest-now').onclick=()=>chooseMode('now');
 $('guest-later').onclick=()=>chooseMode('later');
 $('guest-prices').onclick=()=>navTo('tariffs');
 $('guest-view').onclick=()=>{onlyFree=false;setList(view==='map'?'list':'map')};
 $('guest-free').onclick=()=>{
  onlyFree=!onlyFree;setList('list');
 };
 $('guest-begin').onchange=e=>{begin=Number(e.target.value)||0;applyWindow();refresh()};
 $('guest-length').onchange=e=>{length=Number(e.target.value);applyWindow();refresh()};
 function choose(id){
  const pc=HALL_LAYOUT.find(p=>p.id===id);
  if(!pc)return;
  if(id==='1'){openClubContact();return;}
  if(window.openOwnBooking?.(id))return;
  if(canBrowse()){
   if(window.clubMyState?.().booking||window.clubMyState?.().session)toast('Сейчас зал доступен только для просмотра','inf');
   else toast('Подтверждение недоступно, пока проверяем связь с клубом','inf');
   return;
  }
  if(mode==='later'){
   if(!begin){$('guest-begin').focus();return;}
   if(condition(id)!=='free'){
    toast('Этот ПК недоступен на выбранное время','inf');return;
   }
  }
  if(!profile){beginGuestAuth({section:'hall',host:id,login:true});return;}
  pickSeat(id);
  openBooking(id,pc.zone,pc.group==='vip');
 }
 function select(id){
  if(window.openOwnBooking?.(id))return true;
  if(canBrowse()){
   if(activeZone!==planZoneOf(id)){switchZone(planZoneOf(id));return true}
   return true;
  }
  // With no picked time the map still offers the known live PC card / occupancy details.
  if(profile&&mode==='now')return false;
  if(mode==='later'&&native()?.isPlaying(id)&&window.showOccupied){window.showOccupied(id);return true;}
  choose(id);return true;
 }
 function slots(){
  const given=native()?.slots()||[];
  if(given.length)return given;
  const now=statusTime(),step=30*minute,start=Math.ceil((now+2*minute)/step)*step;
  return Array.from({length:48},(_,i)=>{const ms=start+i*step;return [ms,readableDate.format(ms)]});
 }
 function buildAlternatives(ready,locked){
  const box=$('guest-alternatives');
  const nearby=ready&&!locked&&mode==='later'&&begin&&!available().length
   ? slots().filter(([t])=>t!==begin&&available(t).length).sort((a,b)=>Math.abs(a[0]-begin)-Math.abs(b[0]-begin)).slice(0,3):[];
  const otherZone=ready&&!locked&&mode==='now'&&currentId()!=='all'&&!available().length
   &&HALL_LAYOUT.some(pc=>pc.id!=='1'&&condition(pc.id)==='free');
  const key=nearby.map(x=>x[0]).join('|')+':'+otherZone;
  // A later booking needs an available PC; we never promise somebody's estimated logout.
  if(box.dataset.key===key)return;
  box.dataset.key=key;box.replaceChildren();box.hidden=!nearby.length&&!otherZone;
  if(otherZone){
   const b=button('Свободные в другом зале');b.onclick=()=>{onlyFree=true;switchZone('all');setList('list')};box.append(b);
  }else if(nearby.length){
   box.append(text('span','Другие окна:','guest-copy'));
   for(const [t,label] of nearby){
    const b=button(label);b.onclick=()=>{begin=t;applyWindow();refresh()};box.append(b);
   }
  }
 }
 function paintList(ready,pcItems){
  const key=JSON.stringify([mode,begin,length,ready,canBrowse(),pcItems.map(p=>[p.id,condition(p.id),!!native()?.canEnterNow(p.id),!!window.ownBookingIds?.has(p.id)]),currentId()]);
  if(key===painted)return;painted=key;
  const active=list.contains(document.activeElement)?document.activeElement.dataset.guestSeat:null;
  list.replaceChildren();
  const options=pcItems.filter(pc=>condition(pc.id)==='free');
  if(mode==='later'&&begin&&options.length&&!canBrowse()){
   const any=button(currentId()==='all'?'Любой свободный ПК':'Любой свободный в этом зале','btn-main');
   any.onclick=()=>{const pc=available().sort((a,b)=>Number(a.id)-Number(b.id))[0];if(pc)choose(pc.id)};
   list.append(any);
  }
  if(!pcItems.length){
   const p=text('p',!ready?'Пока нет свежих данных для подбора. Можно проверить другой зал или время.':
    mode==='later'&&!begin?'Укажи начало и длительность.':mode==='later'?'На это время нет свободных ПК в этом зале.':'Сейчас свободных ПК в этом зале нет.','guest-copy');
   list.append(p);
  }
  const ul=document.createElement('ul');
  for(const pc of pcItems){
   const li=document.createElement('li'),status=condition(pc.id);
   const b=button('', 'guest-seat-row');b.dataset.guestSeat=pc.id;b.dataset.state=status;
   const pcName=text('b',seatName(pc.id)),zone=text('small',group(pc));
   const summary=text('span',window.ownBookingIds?.has(pc.id)?'Твоя бронь':stateCopy[status]||stateCopy.unknown,'guest-seat-status');
   const label=document.createElement('span');label.append(pcName,zone);
   b.append(label,summary);
   if(mode==='now'&&status==='free'&&native()?.canEnterNow(pc.id)&&!canBrowse())b.append(text('span','Сесть сейчас','guest-seat-action'));
   b.onclick=()=>choose(pc.id);
   if(canBrowse())b.setAttribute('aria-disabled','true');
   li.append(b);ul.append(li);
   if(active===pc.id)requestAnimationFrame(()=>b.focus({preventScroll:true}));
  }
  if(pcItems.length)list.append(ul);
  if(currentId()==='all'&&mode==='now'){
   const ps5=button('Позвонить и забронировать PS5');ps5.onclick=()=>openClubContact();list.append(ps5);
  }
 }
 function refresh(){
  const read=window.clubMyState?.(),calendar=!!native()?.calendarReady,locked=canBrowse();
  if($('app').dataset.view!=='hall')return;
  if(resumeSeat&&!locked&&profile){
   const id=resumeSeat;resumeSeat=null;
   // Re-check the saved selection without posting or reopening a no-longer-applicable offer.
   queueMicrotask(()=>{if($('app').dataset.view==='hall'&&!canBrowse())choose(id)});
  }else if(resumeSeat&&(read?.session||read?.booking)){resumeSeat=null;}
  press($('guest-now'),mode==='now');press($('guest-later'),mode==='later');press($('guest-view'),view==='list');press($('guest-free'),onlyFree);
  set($('guest-view'),view==='map'?'Список':'Карта');
  $('guest-time').hidden=mode!=='later';
  $('guest-free').hidden=mode!=='now';
  if(mode==='later'){
   const nodes=$('guest-begin'),times=slots(),key=times.map(a=>a[0]).join('|')+':'+begin;
   if(nodes.dataset.key!==key){
    nodes.dataset.key=key;
    const clone=[new Option('Выбери время','0'),...times.map(([t,label])=>new Option(label,String(t)))];
    if(begin&&!times.some(([t])=>t===begin))clone.splice(1,0,new Option(readableDate.format(begin)+' · обнови время',String(begin)));
    nodes.replaceChildren(...clone);nodes.value=String(begin);
   }
   $('guest-length').value=String(length);
  }
  const prices=[...(dayPrice()?.querySelectorAll('b')||[])].map(b=>b.textContent.trim());
  const hourly=prices.length===2?'1 час: Стандарт '+prices[0]+' · VIP '+prices[1]:'Цены в тарифах';
  const hint=read?.booking||read?.session?'Режим просмотра · твоё место в «'+(read.session?'Мой ПК':'Моя бронь')+'».':
   mode==='later'?(begin?(calendar?clock.format(begin)+'–'+clock.format(begin+length*minute)+' МСК · '+available().length+' ПК':'Проверяем расписание. До подтверждения место не обещаем.'):'Выбери время, затем компьютер.'):
   hourly;
  set($('guest-hall-status'),hint);
  list.hidden=view!=='list';floor.hidden=view==='list';
  buildAlternatives(calendar,locked);
  if(view==='list'){
   const pcs=visibleSeats().filter(pc=>mode==='later'?!!begin&&condition(pc.id)==='free':!onlyFree||condition(pc.id)==='free');
   paintList(mode==='later'?!begin||calendar:pcs.some(pc=>condition(pc.id)!=='unknown')||calendar,pcs);
  }
 }

 const help=document.createElement('dialog');help.className='contact-dialog guest-pc-help';help.setAttribute('aria-labelledby','guest-pc-help-title');
 help.innerHTML='<h2 id="guest-pc-help-title">Как войти на ПК</h2><p></p><form method="dialog"><button class="btn-main">Понятно</button></form>';
 document.body.append(help);
 function showPcHelp(host){
  help.querySelector('p').textContent='Подойди к '+host+' и войди в аккаунт на самом компьютере. Если экран не пускает, попроси администратора. Бронь останется на месте.';
  if(!help.open)help.showModal();
 }
 const history=document.createElement('details');history.className='guest-panel guest-history';history.hidden=true;
 history.append(text('summary','Последние брони'));
 const historyRows=document.createElement('ul');history.append(historyRows);
 $('balance-note').after(history);
 function renderHistory(rows){
  const publicRows=rows.filter(b=>Number.isFinite(Date.parse(b.starts_at)));
  history.hidden=!publicRows.length;
  const key=JSON.stringify(publicRows.map(b=>[b.id,b.status]));
  if(history.dataset.key===key)return;
  history.dataset.key=key;
  const labels={cancelled:'Отменена',completed:'Завершена',attended:'Гость вошёл',expired:'Время вышло',failed:'Не подтверждена'};
  historyRows.replaceChildren(...publicRows.map(b=>text('li',seatName(b.host_id)+' · '+readableDate.format(Date.parse(b.starts_at))+' МСК · '+(labels[b.status]||'Завершена'))));
 }
 window.guestHall={remember,resume,refresh,select,applyAlternative,showPcHelp,renderHistory};
 document.addEventListener('club:calendar',refresh);
 document.addEventListener('club:availability',refresh);
 refresh();
})();
