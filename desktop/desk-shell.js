/* Desk 3 shell: settings sections, the self-update box and icons for tabs added by modules. */
(()=>{
 // Settings: one section at a time instead of a long page.
 const tabs=[...document.querySelectorAll('.settings-tabs [data-settings]')];
 tabs.forEach(tab=>tab.onclick=()=>{
  tabs.forEach(t=>t.setAttribute('aria-selected',String(t===tab)));
  document.querySelectorAll('.settings-pane').forEach(p=>{const on=p.dataset.settings===tab.dataset.settings;p.hidden=!on;if(on){p.classList.remove('pane-in');void p.offsetWidth;p.classList.add('pane-in')}});
 });

 // Load stock only when staff open the page or refresh it.
 const stockTab=tabs.find(tab=>tab.dataset.settings==='stock');
 const stockSearch=$('stock-search'),stockRefresh=$('stock-refresh'),stockStatus=$('stock-status');
 const stockTable=$('stock-table'),stockRows=$('stock-rows');
 const quantityFormat=new Intl.NumberFormat('ru-RU',{maximumFractionDigits:6});
 let stockItems=null,stockError='',stockUpdated='';
 function renderStock(){
  const query=stockSearch.value.trim().toLocaleLowerCase('ru');
  const filter=$('stock-filter').value;
  const matching=(stockItems||[]).filter(item=>[item.name,item.group].some(text=>text.toLocaleLowerCase('ru').includes(query))&&(filter==='all'||filter==='low'&&item.low&&item.quantity>0||filter==='out'&&item.quantity!==null&&item.quantity<=0));
  const rows=matching.map(item=>{
   const row=document.createElement('tr');
   const state=item.quantity===null?'Нет данных':item.quantity<=0?'Нет в наличии':item.low?'Мало':'В наличии';
   for(const value of [item.name,item.group,item.quantity===null?'—':quantityFormat.format(item.quantity),state]){
    const cell=row.insertCell();cell.textContent=value;
   }
   return row;
  });
  stockRows.replaceChildren(...rows);stockTable.hidden=!rows.length;
  stockStatus.classList.toggle('error',Boolean(stockError));
  stockStatus.textContent=stockError||(stockItems===null?'':matching.length
   ?'Позиций: '+matching.length+' · обновлено в '+stockUpdated
   :query?'По этому запросу ничего нет.':'В Gizmo нет товаров с учётом остатков.');
 }
 async function loadStock(){
  if(stockRefresh.disabled)return;
  stockRefresh.disabled=true;stockStatus.classList.remove('error');stockStatus.textContent='Загружаем данные из Gizmo…';
  try{
   const result=await invoke('product_stock');
   if(Array.isArray(result?.items)){
    stockItems=result.items;stockError='';
    stockUpdated=new Date().toLocaleTimeString('ru-RU',{hour:'2-digit',minute:'2-digit'});
   }else{
    stockError=(result?.error||'Не удалось загрузить остатки.')+(stockItems?' Показаны данные на '+stockUpdated+'.':'');
   }
   renderStock();
  }finally{stockRefresh.disabled=false}
 }
 stockTab.addEventListener('click',()=>{if(stockItems===null)loadStock()});
 stockRefresh.onclick=loadStock;
 stockSearch.oninput=$('stock-filter').onchange=()=>{if(!stockRefresh.disabled)renderStock()};
 stockSearch.onkeydown=event=>{if(event.key==='Enter'){event.preventDefault();stockSearch.blur()}};

 const exportRun=$('data-export-run'),exportStatus=$('data-export-status');
 async function showDataExport(state){
  exportRun.disabled=Boolean(state?.busy);
  exportStatus.classList.toggle('error',Boolean(state?.error));
  if(state?.busy){
   exportStatus.textContent='Отправляем данные · '+state.step;
   setTimeout(async()=>showDataExport(await invoke('data_export_state')),1500);
  }else if(state?.completed){
   const counts=state.totals;
   exportStatus.textContent='Готово. Гостей '+counts.guests+' · визитов '+counts.sessions+' · операций '+counts.sales+' · остатков '+counts.stock;
  }else if(state?.error){
   exportStatus.textContent=state.error;
  }else{
   exportStatus.textContent='Не удалось запустить выгрузку. Повторите попытку.';
  }
 }
 exportRun.onclick=async()=>{
  exportRun.disabled=true;
  exportStatus.textContent='Запускаем выгрузку…';
  await showDataExport(await invoke('start_data_export'));
 };

 // Tabs injected later (e.g. «Анкеты») get the same icon + label layout as the rest of the sidebar.
 const icons={registrations:'<path d="M6 3h9l4 4v14H6Z"/><path d="M14 3v5h5M9 13h7M9 17h5"/>',notes:'<path d="M4 4h16v12l-4 4H4Z"/><path d="M16 20v-4h4M8 9h8M8 13h5"/>',stats:'<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>'};
 for(const [name,path] of Object.entries(icons)){
  const tab=document.querySelector(`nav .tab[data-panel="${name}"]`);if(!tab||tab.querySelector('svg'))continue;
  const label=document.createElement('span');label.textContent=tab.textContent;tab.replaceChildren();
  tab.insertAdjacentHTML('afterbegin',`<svg viewBox="0 0 24 24" aria-hidden="true">${path}</svg>`);tab.append(label);
 }

 // Self-update: check → download (verified) → install; Desk restarts by itself.
 const msg=$('update-message'),run=$('update-run'),check=$('update-check'),bar=$('update-progress');
 const texts={idle:'',checking:'Проверяем обновления…',latest:'У вас последняя версия.',available:'Есть новая версия.',downloading:'Скачиваем обновление…',ready:'Обновление скачано.',installing:'Устанавливаем…'};
 window.renderUpdate=s=>{
  const u=s.update;if(!u)return;
  setDeskText($('update-current'),'v'+(u.current||s.version||DESK_BUILD.version)+(DESK_BUILD.build?' · сборка '+DESK_BUILD.build:''));setDeskText($('update-latest'),u.latest?'v'+u.latest:'—');
  setDeskText(msg,u.phase==='error'?u.error:texts[u.phase]||'');msg.classList.toggle('error',u.phase==='error');
  bar.hidden=u.phase!=='downloading';bar.firstElementChild.style.width=(u.progress||0)+'%';
  run.hidden=!['available','ready'].includes(u.phase);setDeskText(run,u.phase==='ready'?'Установить и перезапустить':'Скачать обновление');
  check.disabled=['checking','downloading','installing'].includes(u.phase);run.disabled=['downloading','installing'].includes(u.phase);
  const dot=document.querySelector('nav .tab[data-panel="sound"]');dot?.classList.toggle('has-update',['available','ready'].includes(u.phase));
 };
 check.onclick=async()=>{check.disabled=true;setDeskText(msg,texts.checking);await invoke('check_update');await refresh()};
 run.onclick=async()=>{
  const phase=current?.update?.phase;
  if(phase==='available'){await invoke('download_update');return}
  if(phase==='ready'){const r=await invoke('install_update');if(r?.error)setDeskText(msg,r.error)}
 };
})();
