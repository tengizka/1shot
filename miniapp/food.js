/* «Еда»: the bar menu from Gizmo, an order goes to the reception as the usual «Сделать заказ» call.
   No money moves here: the admin rings it up in Gizmo. The guest sees sent → accepted → closed. */
(()=>{
 const body=document.querySelector('#ov-food .ov-body');if(!body)return;
 const PAY=[['card','Картой','при получении'],['cash','Наличными','при получении'],['deposit','С депозита','спишет администратор']];
 // Only deposit for now: the order lands in Gizmo, the admin rings it up there as usual.
 const STEPS=[['sent','Отправлен'],['accepted','Принят'],['closed','Закрыт']];
 const TITLES={new:'Отправлен',sent:'Отправлен',accepted:'Подтверждён клубом',closed:'Закрыт'};
 const state={section:'food',menu:null,version:null,seat:null,account:false,desk:false,orders:[],cart:new Map(),group:null,payment:'deposit',view:'menu',busy:false,request:null,error:''};
 let timer=null,open=false,loading=false,shown='';
 const rub=n=>Number(n).toLocaleString('ru-RU',{maximumFractionDigits:2})+' ₽';
 const el=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text!=null)e.textContent=text;return e};
 const tap=k=>{try{haptic(k)}catch{}};
 const total=()=>[...state.cart].reduce((s,[id,q])=>s+(item(id)?.price||0)*q,0);
 const count=()=>[...state.cart.values()].reduce((s,q)=>s+q,0);
 // Goods the club does not want in the market (old till cards with a white background).
 const HIDE=[/hqd.*pinq.*bubble\s*gum/i];
 const item=id=>state.menu?.find(m=>m.id===id);

 async function call(action,data={}){
  return apiFetch(`${SUPA}/club-bookings`,{method:'POST',body:JSON.stringify({action,initData:tg?.initData||'',...data})});
 }
 async function load(){
  if(loading||!open)return;loading=true;
  const owner=profile?.gizmo_user_id||null;
  try{
   if(!tg?.initData){state.error='Меню не удалось загрузить без аккаунта.';return}
   let s=await call('food_state',{menu:!state.menu});
   if(state.menu&&s.menu_version!==state.version)s=await call('food_state',{menu:true});
   if(owner!==(profile?.gizmo_user_id||null))return;
   if(Array.isArray(s.menu)){state.menu=s.menu.filter(m=>!HIDE.some(r=>r.test(m.name||'')));state.version=s.menu_version;for(const id of [...state.cart.keys()])if(!item(id))state.cart.delete(id)}
   Object.assign(state,{seat:s.seat,account:s.account,desk:s.desk,orders:s.orders||[],error:''});
  }catch(e){state.error=e.message||'Нет связи с клубом'}
  finally{
   loading=false;
   // Polling every 5 s re-draws only when something changed, so scrolling and taps are not interrupted.
   const now=JSON.stringify([state.menu?.length,state.version,state.seat,state.account,state.desk,state.orders,state.error]);
   if(now!==shown){shown=now;render()}
  }
 }
 function active(){
  const o=state.orders[0];if(!o)return null;
  return o.status!=='closed'||Date.now()-Date.parse(o.updated_at)<10*60000?o:null;
 }
 // Showcase only while the club sorts out taxes: the menu is visible, ordering is off.
 const PAUSED=!window.ONESHOT_SELLING;  // tests switch selling on
 function blocker(){
  if(PAUSED)return 'Заказать можно на ресепшене. Онлайн-заказы выключены.';
  if(window.deskAvailability?.blocked)return 'Нет связи с клубом. Оформление недоступно.';
  if(state.error)return 'Не удалось обновить наличие. Оформление недоступно.';
  if(!state.account)return 'Войдите в аккаунт клуба, чтобы заказать';
  if(!state.desk)return 'Заказы сейчас не принимаются. Позовите администратора с ПК';
  if(!state.seat)return 'Заказать можно, когда сидишь за ПК в клубе';
  const o=active();if(o&&['new','sent'].includes(o.status))return 'Прошлый заказ ещё у администратора';
  return '';
 }

 function orderCard(o){
  const card=el('section','food-order');card.dataset.status=o.status;
  const head=el('div','food-order-head');head.append(el('span','smm-tag','Заказ · ПК '+o.host_id),el('span','food-order-total',rub(o.total)));
  const title=el('h2','smm-title food-order-title',TITLES[o.status]||'Закрыт');
  const steps=el('ol','food-steps');const at=o.status==='new'?0:STEPS.findIndex(s=>s[0]===o.status);
  STEPS.forEach(([,label],i)=>{const li=el('li',i<=at?'on':'',label);steps.append(li)});
  const list=el('p','food-order-items',o.items.map(i=>i.name+' ×'+i.qty).join(', '));
  card.append(head,title,steps,list);
  if(o.status==='closed'&&o.message)card.append(el('p','smm-note',o.message));
  else if(o.status!=='closed')card.append(el('p','smm-note','Оплата: '+(PAY.find(p=>p[0]===o.payment)||['','—'])[1].toLowerCase()+'. Списание подтверждается отдельно.'));
  return card;
 }

 function stepper(id,q){
  const box=el('div','food-qty');
  const minus=el('button','','−'),plus=el('button','','+');minus.type=plus.type='button';
  const max=isRent(item(id))||isPack(item(id))?1:5;  // one of each rental item and package
  minus.setAttribute('aria-label','Убрать');plus.setAttribute('aria-label','Добавить');plus.disabled=q>=max;
  minus.onclick=()=>{q>1?state.cart.set(id,q-1):state.cart.delete(id);tap('select');render()};
  plus.onclick=()=>{if(q<max){state.cart.set(id,q+1);tap('select');render()}};
  box.append(minus,el('b','',String(q)),plus);return box;
 }
 function product(m){
  const card=el('article','food-card');
  const pic=el('div','food-pic');
  if(typeof m.image==='string'&&m.image.startsWith('data:image/')){const img=el('img');img.src=m.image;img.alt='';img.loading='lazy';pic.append(img)}
  else pic.append(el('span','food-pic-letter',m.name.trim()[0]||'·'));
  const q=state.cart.get(m.id)||0;
  const add=el('button','food-add',q?null:'+ '+rub(m.price));add.type='button';
  card.append(pic,el('h3','',m.name));
  if(PAUSED)card.append(el('span','food-price',rub(m.price)));
  else if(q)card.append(el('span','food-price',rub(m.price)),stepper(m.id,q));
  else{add.onclick=()=>{state.cart.set(m.id,1);tap('select');render()};card.append(add)}
  return card;
 }

 // Rentals come from Gizmo's «Аренда» group and live in their own tab.
 function isRent(m){return !!m&&String(m.group||'').trim().toLowerCase()==='аренда'}
 // Hour packages come from Gizmo's Standart and VIP groups; morning and night ones only sell in their hours (MSK).
 const PACKS=[['standart','STANDART'],['vip','VIP']];
 function isPack(m){return !!m&&PACKS.some(([g])=>String(m.group||'').trim().toLowerCase()===g)}
 function packWindow(m){const n=String(m.name).toLowerCase();return n.includes('утро')?[8,13]:n.includes('ночь')?[22,8]:null}
 function packOpen(m){const w=packWindow(m);if(!w)return true;const h=new Date(Date.now()+3*3600000).getUTCHours();return w[0]<w[1]?h>=w[0]&&h<w[1]:h>=w[0]||h<w[1]}
 function menuView(){
  const frag=document.createDocumentFragment();
  const o=active();if(o)frag.append(orderCard(o));
  const why=blocker();if(why)frag.append(el('p','guest-copy market-note',why));
  if(!state.menu){
   if(state.error){frag.append(el('p','food-empty',tg?.initData?'Меню временно недоступно. Уточни наличие в клубе.':'Меню загружается после входа. Цены на игровые пакеты есть в тарифах.'));return frag}

   // Loading: a bouncing cup in the middle, no caption.
   const wait=el('div','food-loading');wait.setAttribute('role','status');wait.setAttribute('aria-label','Загрузка меню');
   wait.innerHTML='<svg viewBox="0 0 48 48" aria-hidden="true"><path d="M12 16h24l-3 26H15Z"/><path d="M10 16h28M24 16V8h8"/></svg>';
   frag.append(wait);return frag;
  }
  const rent=state.section==='rent',list=state.menu.filter(m=>!isPack(m)&&isRent(m)===rent);
  if(!list.length){frag.append(el('p','food-empty',rent?'Нет свободных вещей':'Меню пока недоступно'));return frag}
  const groups=[...new Set(list.map(m=>m.group))];
  if(!groups.includes(state.group))state.group=groups[0];
  if(!rent&&groups.length>1){
   const tabs=el('div','food-groups');tabs.setAttribute('role','tablist');
   for(const g of groups){const b=el('button','',g);b.type='button';b.setAttribute('aria-selected',String(g===state.group));b.onclick=()=>{state.group=g;tap('select');render();body.scrollTop=0};tabs.append(b)}
   // The strip keeps its scroll across re-renders; the picked group only slides into view if it is cut off.
   tabs.onscroll=()=>{state.tabsLeft=tabs.scrollLeft};
   requestAnimationFrame(()=>{tabs.scrollLeft=state.tabsLeft||0;tabs.querySelector('[aria-selected="true"]')?.scrollIntoView({block:'nearest',inline:'nearest'})});
   frag.append(tabs);
  }
  const grid=el('div','food-grid');list.filter(m=>rent||m.group===state.group).forEach(m=>grid.append(product(m)));frag.append(grid);
  if(count()){
   const bar=el('div','food-bar');const go=el('button','btn-main',why?why:'Оформить · '+rub(total()));go.type='button';go.disabled=!!why;
   go.onclick=()=>{state.view='checkout';state.request=state.request||crypto.randomUUID();tap('select');render();body.scrollTop=0};
   bar.append(el('span','food-bar-count',count()+' шт.'),go);frag.append(bar);
  }
  return frag;
 }

 function checkoutView(){
  const frag=document.createDocumentFragment();
  const back=el('button','food-back','← Меню');back.type='button';back.onclick=()=>{state.view='menu';render()};
  frag.append(back,el('span','smm-tag','ПК '+(state.seat||'—')),el('h2','smm-title','Твой заказ'));
  const list=el('div','food-lines');
  for(const [id,q] of state.cart){const m=item(id);if(!m)continue;const row=el('div','food-line');row.append(el('span','',m.name),stepper(id,q),el('b','',rub(m.price*q)));list.append(row)}
  frag.append(list,el('div','food-sum'));frag.lastChild.append(el('span','','Итого'),el('b','',rub(total())));
  const pay=el('div','food-pay-one');pay.append(el('span','','Оплата'),el('b','','С депозита'));frag.append(pay);
  frag.append(el('p','guest-copy','Отправка заказа не означает оплату. Клуб проверит наличие и подтвердит заказ.'));
  const why=blocker()||(!count()?'Корзина пустая':'');
  const send=el('button','btn-main',state.busy?'Отправляем…':why||'Отправить на ресепшен');send.type='button';send.disabled=!!why||state.busy;send.onclick=submit;
  frag.append(send);
  return frag;
 }

 async function submit(){
  if(PAUSED||state.busy||blocker()||!count())return;state.busy=true;render();
  try{
   const items=[...state.cart].map(([id,qty])=>({id,qty}));
   const r=await call('food_order',{request_id:state.request,items,payment:state.payment});
   state.orders=[r.order,...state.orders.filter(o=>o.id!==r.order.id)];
   state.cart.clear();state.request=null;state.view='menu';tap('ok');toast('Заказ отправлен на ресепшен','ok');
  }catch(e){
   const text=String(e.message||'Не получилось отправить').replace(/^HTTP \d+: /,'');
   // A refused order is not created: a new attempt gets a new id; a lost answer keeps it so a retry is not a second order.
   if(/HTTP 4\d\d/.test(e.message||''))state.request=crypto.randomUUID();
   toast(text,'err');
  }finally{state.busy=false;render();load()}
 }

 function render(){
  if(state.view==='checkout'&&!count())state.view='menu';
  body.classList.remove('food-soon');body.classList.add('food');
  const tabs=el('div','market-tabs');tabs.setAttribute('role','tablist');
  for(const [key,label] of [['food','Еда'],['rent','Аренда'],['packs','Пакеты часов']]){const b=el('button','',label);b.type='button';b.setAttribute('aria-selected',String(state.section===key));b.onclick=()=>{if(state.section===key)return;state.section=key;state.view='menu';tap('select');render();body.scrollTop=0};tabs.append(b)}
  body.replaceChildren(tabs,state.view==='checkout'?checkoutView():state.section==='packs'?packsView():menuView());
 }
 function tariffsLink(){
  const link=el('button','guest-secondary','Открыть тарифы');link.type='button';link.onclick=()=>navTo('tariffs');return link;
 }
 function packsView(){
  const frag=document.createDocumentFragment();const o=active();if(o)frag.append(orderCard(o));
  if(state.error&&!state.menu){frag.append(el('p','food-empty','Пакеты можно посмотреть в тарифах.'), tariffsLink());return frag;}
  if(PAUSED)frag.append(el('p','guest-copy','Выбрать и оплатить пакет можно в клубе.'),tariffsLink());
  if(!state.menu){const wait=el('div','food-loading');wait.setAttribute('role','status');wait.innerHTML='<svg viewBox="0 0 48 48" aria-hidden="true"><path d="M12 16h24l-3 26H15Z"/><path d="M10 16h28M24 16V8h8"/></svg>';frag.append(wait);return frag}
  const packs=state.menu.filter(isPack);
  if(!packs.length){frag.append(el('p','food-empty','Нет доступных пакетов'));return frag}
  for(const [g,label] of PACKS){
   const list=packs.filter(m=>String(m.group).trim().toLowerCase()===g);if(!list.length)continue;
   frag.append(el('p','pack-section pack-'+g,label));
   const grid=el('div','food-grid');list.forEach(m=>grid.append(packCard(m)));frag.append(grid);
  }
  if(count()){const why=blocker();const bar=el('div','food-bar');const go=el('button','btn-main',why?why:'Оформить · '+rub(total()));go.type='button';go.disabled=!!why;go.onclick=()=>{state.view='checkout';state.request=state.request||crypto.randomUUID();tap('select');render();body.scrollTop=0};bar.append(el('span','food-bar-count',count()+' шт.'),go);frag.append(bar)}
  return frag;
 }
 function packCard(m){
  const card=product(m),w=packWindow(m);card.classList.add('pack-card');
  if(w){const hm=h=>String(h).padStart(2,'0')+':00';card.querySelector('h3').after(el('span','pack-window',hm(w[0])+'–'+hm(w[1])));
   if(!packOpen(m)){const add=card.querySelector('.food-add');if(add){add.disabled=true;add.textContent='С '+hm(w[0])}state.cart.delete(m.id)}}
  return card;
 }
 function start(){if(open)return;open=true;shown='';render();load();clearInterval(timer);timer=setInterval(()=>{if(!document.hidden)load()},5000)}
 function stop(){open=false;clearInterval(timer)}
 document.addEventListener('club:availability',()=>{if(open)render()});
 const nav=window.navTo;
 window.navTo=tab=>{nav(tab);tab==='food'?start():stop()};
 window.foodScreen={start,stop,state};
})();
