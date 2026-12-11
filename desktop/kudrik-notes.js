/* Reviewed note wording stays in local Desk. No upload or clipboard calls. */
(()=>{
 'use strict';
 const el=(tag,text='',cls='')=>{const n=document.createElement(tag);if(text)n.textContent=text;if(cls)n.className=cls;return n};
 const btn=(text,action)=>{const n=el('button',text);n.type='button';n.onclick=action;return n};
 const integer=v=>Number.isSafeInteger(v)&&v>=0;
 const num=x=>integer(x)?x.toLocaleString('ru-RU'):'—';
 const msYesterday=()=>{const p=new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/Moscow',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date(Date.now()-86400000));return ['year','month','day'].map(k=>p.find(x=>x.type===k).value).join('-')};
 const pane=document.getElementById('panel-owner'),front=document.getElementById('kudrik-analytics');if(!pane||!front)return;
 const widget=el('details','','surface kn-export');widget.id='kudrik-notes';
 const heading=el('summary','Выгрузить тексты заметок');
 const intro=el('p','Заметки гостевых карточек «Клиенты» и «18+» из Gizmo. Выбранные записи сохраняются в JSON. В базу и в чат отсюда ничего не отправляется.','note kn-note');
 const gate=el('p','Доступно только на доверенном рабочем ПК.','note kn-note');
 const body=el('div','','kn-body'),form=el('form','','kn-controls');
 const input=(title,id)=>{const field=el('input');field.type='date';field.required=true;field.id=id;field.min='2026-04-01';field.max=msYesterday();const label=el('label',title);label.htmlFor=id;label.append(field);form.append(label);return field};
 const from=input('С','kn-from'),through=input('По (включительно)','kn-through');from.value=from.min;through.value=through.max;
 const auto=el('input'),autoLabel=el('label','Включая отмеченные автозаметки','kn-check');auto.type='checkbox';auto.id='kn-auto';auto.checked=true;autoLabel.htmlFor=auto.id;autoLabel.prepend(auto);form.append(autoLabel);
 const prepare=el('button','Показать заметки'),cancel=btn('Остановить сбор',()=>act('cancel')),clear=btn('Очистить просмотр',()=>act('clear'));
 prepare.type='submit';form.append(prepare,cancel,clear);
 const status=el('p','','kn-status'),counts=el('p','','note kn-note'),missing=el('p','','kn-warning');status.setAttribute('role','status');
 const review=el('div','','kn-review');
 const guidance=el('p','Desk пытается скрыть контакты, ссылки и другие личные данные, но может не распознать, например, имя. Отмечайте только те записи, которые проверили и готовы сохранить.','note kn-note');
 const pager=el('div','','kn-controls'),pageText=el('span'),prev=btn('Назад',()=>requestPage(index-1)),next=btn('Дальше',()=>requestPage(index+1));
 pager.append(prev,pageText,next);
 const entries=el('div','','kn-entries');
 const selectPage=btn('Проверил: выбрать страницу',()=>markPage(true)),unselectPage=btn('Снять отметки на странице',()=>markPage(false));
 const selectedText=el('span','','kn-picked'),save=btn('Сохранить на ПК',saveSelected);
 const bar=el('div','','kn-controls kn-bar');bar.append(selectPage,unselectPage,selectedText,save);
 review.append(guidance,pager,entries,bar);body.append(form,status,counts,missing,review);widget.append(heading,intro,gate,body);front.after(widget);
 let allowed=false,state=null,working=false,reading=false,serial=0,index=0,loaded=-1,viewRows=[],selection=new Set(),message='';
 const inView=()=>!pane.hidden&&document.body.dataset.view==='owner'&&widget.open&&allowed;
 const call=async(method,...args)=>{try{return await window.pywebview?.api?.['kudrik_notes_'+method]?.(...args)??null}catch{return null}};
 function erasePage(){serial++;viewRows=[];loaded=-1;entries.replaceChildren()}
 function writeRows(){
  const nodes=viewRows.map(r=>{
   const label=el('label','','kn-entry'),tick=el('input');tick.type='checkbox';tick.checked=selection.has(r.index);tick.setAttribute('aria-label','Выбрать заметку №'+String(r.index+1));
   tick.onchange=()=>{if(tick.checked)selection.add(r.index);else selection.delete(r.index);draw()};
   const info=el('span','','kn-entry-info');info.append(el('small',r.date+(r.masked?' · часть скрыта':'')),el('span',r.text,'kn-entry-text'));label.append(tick,info);return label;
  });
  entries.replaceChildren(...nodes);draw();
 }
 function adopt(s){if(!s||typeof s.phase!=='string')return false;if(s.token!==state?.token){index=0;selection.clear();erasePage();message=''}state=s;return true}
 function draw(){
  const phase=state?.phase||'idle',busy=phase==='collecting',total=integer(state?.pages)?state.pages:0;
  body.hidden=!allowed;gate.hidden=allowed;
  for(const n of [prepare,from,through,auto])n.disabled=working||busy;
  cancel.hidden=!busy;cancel.disabled=working;clear.hidden=!state||phase==='idle';clear.disabled=working;
  review.hidden=phase!=='ready'||!(total>0);prev.disabled=working||index<=0;next.disabled=working||index>=total-1;
  pageText.textContent=total?'Страница '+num(index+1)+' из '+num(total):'';
  selectPage.disabled=working||!viewRows.length;unselectPage.disabled=working||!viewRows.length;save.disabled=working||!selection.size;
  selectedText.textContent='Выбрано: '+num(selection.size);
  const c=state?.coverage;
  counts.textContent=c&&phase==='ready'?'Найдено: '+num(state.count)+' · Прочитано карточек: '+num(c.accounts_read)+' из '+num(c.accounts_total)+' · Частично скрыт текст: '+num(c.notes_masked)+'.':'';
  missing.textContent=c&&phase==='ready'
     ?(state.partial?'Неполная выгрузка. Не прочитано списков: '+num(c.account_sets_failed)+', карточек: '+num(c.accounts_failed)+', пропущено из-за лимита: '+num(c.accounts_skipped+c.notes_capacity_skipped)+'. ':'')
      +'Исключены записи вне периода: '+num(c.notes_outside)+', удалённые: '+num(c.notes_deleted)+', дубли: '+num(c.notes_duplicates)+', некорректные: '+num(c.notes_invalid+c.notes_conflicting+c.notes_oversize)+', автозаметки по фильтру: '+num(c.notes_automatic_excluded)+'.'
     :'';
  const fallback={idle:'Выберите даты по Москве и нажмите «Показать заметки».',collecting:'Читаем карточки Gizmo на этом ПК: '+num(state?.done)+' из '+num(state?.total)+'…',ready:state?.count?'Период: '+state.from_date+' — '+state.through+' (МСК). Отметьте проверенные записи.':'В выбранном периоде нет доступных заметок.',error:'Чтение не завершилось.',cancelled:'Сбор остановлен. Ничего не сохранено.'};
  status.textContent=message||state?.error||fallback[phase]||'';
 }
 async function requestPage(n){
  if(!inView()||working||state?.phase!=='ready'||!integer(n)||n>=state.pages)return;
  erasePage();index=n;const order=serial,token=state.token;draw();const r=await call('page',token,n);
  if(!inView()||order!==serial||token!==state?.token)return;
  if(!r||!Array.isArray(r.rows)){message=r?.error||'Страница не загрузилась.';draw();return}
  loaded=n;viewRows=r.rows.filter(x=>integer(x?.index)&&typeof x.text==='string'&&typeof x.date==='string');writeRows();
 }
 function markPage(mark){if(working||!inView()||loaded!==index)return;for(const r of viewRows){if(mark)selection.add(r.index);else selection.delete(r.index)}writeRows()}
 async function read(){
  if(!inView()||working||reading)return;reading=true;
  try{const s=await call('state');if(!inView()||working)return;if(!adopt(s))message=s?.error||'Нет ответа от Desk. Проверьте версию приложения.';draw();if(s?.phase==='ready'&&s.pages>0&&loaded!==index)await requestPage(index)}
  finally{reading=false}
 }
 async function act(method,...args){
  if(!inView()||working)return;working=true;message='';draw();
  try{const r=await call(method,...args);if(!r||r.error)message=r?.error||'Desk не подтвердил действие. Попробуйте ещё раз.';else{const s=await call('state');adopt(s)}}
  finally{working=false;draw();if(!message)read()}
 }
 async function saveSelected(){
  if(!inView()||working||!selection.size||state?.phase!=='ready')return;
  const token=state.token,chosen=[...selection].sort((a,b)=>a-b);
  window.deskConfirm('Сохранить на ПК','Файл JSON: '+num(chosen.length)+' выбранных записей. Сохраните его в личной папке, которая не синхронизируется с общим диском. Ничего не будет отправлено.',async()=>{
   if(!inView()||working||token!==state?.token)return;working=true;message='';draw();
   try{const r=await call('save',token,chosen,true);message=r?.ok?'Файл сохранён на ПК. Записей: '+num(r.count)+'. Ничего не отправлено.':r?.cancelled?'Сохранение отменено.':r?.error||'Не удалось сохранить файл.'}
   finally{working=false;draw()}
  });
 }
 form.onsubmit=e=>{e.preventDefault();if(from.value>through.value){message='Начальная дата должна быть не позже конечной.';draw();return}act('prepare',from.value,through.value,auto.checked)};
 widget.addEventListener('toggle',()=>{if(inView())read();else erasePage()});
 const watch=new MutationObserver(()=>{if(!inView())erasePage();else if(loaded<0)read()});
 watch.observe(pane,{attributes:true,attributeFilter:['hidden']});
 window.updateKudrikNotes=owner=>{if(allowed!==owner){allowed=owner===true;if(!allowed){state=null;selection.clear();erasePage();message=''}draw();if(inView())read()}};
 setInterval(()=>{if(state?.phase==='collecting')read()},1000);
 setInterval(()=>{if(state?.phase==='ready')read()},20000);
 draw();
})();
