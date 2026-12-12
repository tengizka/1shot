/* Private data never enters this view: only a fixed, numeric aggregate allowlist. */
(()=>{
 'use strict';
 const make=(tag,txt,cls)=>{const e=document.createElement(tag);if(txt!=null)e.textContent=txt;if(cls)e.className=cls;return e};
 const fmt=new Intl.NumberFormat('ru-RU',{maximumFractionDigits:1});
 const good=v=>typeof v==='number'&&Number.isFinite(v)&&v>=0;
 const num=v=>good(v)?fmt.format(v):'—';
 const hours=v=>good(v)?fmt.format(v/60)+' ч':'Не определено';
 const dateMSK=s=>{const d=new Date(s);return s&&Number.isFinite(d.getTime())?d.toLocaleString('ru-RU',{timeZone:'Europe/Moscow',day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit'})+' МСК':'—'};
 const isoDay=s=>typeof s==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(s)?s:'';
 const dateLabel=(s,back=0)=>{if(!isoDay(s))return '—';const d=new Date(s+'T12:00:00+03:00');d.setUTCDate(d.getUTCDate()-back);return d.toLocaleDateString('ru-RU',{timeZone:'Europe/Moscow',day:'numeric',month:'long',year:'numeric'})};
 const monthLabel=s=>/^\d{4}-\d{2}$/.test(s)?new Date(s+'-01T12:00:00+03:00').toLocaleDateString('ru-RU',{timeZone:'Europe/Moscow',month:'long',year:'numeric'}):'—';
 const pkgHalls={standard:'Standard',vip:'VIP',unknown:'Зал не определён'},pkgDur={ '1h':'1 час','3h':'3 часа','5h':'5 часов','12h':'12 часов',morning:'Утро',night:'Ночь',other:'Другой тариф'};
 const pkgLabel=s=>{const [hall,dur]=String(s||'').split('_');return pkgHalls[hall]&&pkgDur[dur]?pkgHalls[hall]+' · '+pkgDur[dur]:null};
 const money=v=>typeof v==='number'&&Number.isFinite(v)?fmt.format(v)+' ₽':'Нет данных';
 const mins=v=>good(v)?fmt.format(v)+' мин':'Нет данных';
 const known=v=>good(v)?num(v):'Нет данных';
 const reasons={deposit:'За пополнение',review:'За отзыв',telegram:'За Telegram',referral:'За приглашение',promo_code:'По промокоду',gift:'Подарок',compensation:'Компенсация',lottery:'Приз',other_grant:'Другая выдача',other_note:'Заметки без выдачи',ambiguous:'Не распознано'};
 const sum=(rows,key)=>rows.length&&rows.every(r=>good(r[key]))?rows.reduce((n,r)=>n+r[key],0):null;
 const btn=t=>{const e=make('button',t);e.type='button';return e};
 function setup(){
  const page=document.getElementById('panel-owner');if(!page)return;
  const front=make('section',null,'kr-report surface');front.id='kudrik-analytics';
  const actions=make('div',null,'kr-actions'),prepare=btn('Собрать отчёт'),send=btn('Отправить Кудрику'),cancel=btn('Остановить сбор');
  prepare.id='kr-prepare';send.id='kr-send';cancel.id='kr-cancel';send.className='kr-primary';actions.append(prepare,send,cancel);
  const title=make('div',null,'kr-heading'),titles=make('div'),scope=make('p','С 1 апреля 2026 · по завершённым дням МСК','note');
  titles.append(make('p','АНАЛИТИКА КЛУБА','kr-kicker'),make('h3','Игра и начисления'),scope);title.append(titles,actions);
  const status=make('p','','kr-status'),receipt=make('p','','kr-receipt'),privacy=make('p','Сбор локальный. Кудрику отправятся только итоги по месяцам и причинам, без текстов заметок, имён и контактов.','note');status.setAttribute('role','status');receipt.setAttribute('role','status');
  const results=make('div',null,'kr-results'),select=make('select'),picker=make('label','Период','kr-filter');select.id='kr-month';picker.htmlFor=select.id;picker.append(select);
  const metrics=make('div',null,'kr-metrics'),defs=make('p','«Без источника» — отыгранное время, для которого Gizmo не подтвердил способ оплаты. Начисленные и проданные минуты не означают, что гость их использовал.','note');
  const playedTable=make('section',null,'kr-section'),packagesTable=make('section',null,'kr-section');
  const detail=make('details',null,'kr-detail'),summary=make('summary','Ручные начисления'),breakdown=make('div'),coverage=make('div',null,'kr-coverage');detail.open=true;detail.append(summary,breakdown,coverage);
  results.append(picker,metrics,playedTable,defs,packagesTable,detail);
  front.append(title,status,receipt,privacy,results);page.querySelector('.page-head').after(front);
  let state=null,reportKey='',lastRead=0,inflight=false,working=false,actionMessage='',epoch=0;
  let allow=false,activeReport=null,models=[];
  const setText=(el,value)=>{if(el.textContent!==value)el.textContent=value};
  const visible=()=>document.body.dataset.view==='owner'&&!page.hidden;
  function paintMetrics(){
   const rr=select.value==='all'?models:models.filter(x=>x.month===select.value);
   const fields=[['Всего сыграно','played_minutes',hours],['Начислено по заметкам','grant_minutes',hours],['Госте-дни','visit_days',num],['Выручка · отчёт Gizmo','gizmo_revenue_rub',money],['Продажи товаров · Gizmo','products_sales_rub',money],['Продажи пакетов · Gizmo','fixed_time_sales_rub',money],['Прочитано заметок за период','notes',known]];
   metrics.replaceChildren(...fields.map(([label,key,format])=>{const v=sum(rr,key),box=make('div',null,'kr-card');box.append(make('small',label),make('strong',format(v)));if(v==null)box.classList.add('kr-unknown');return box}));
   const table=(heads,label)=>{const t=make('table',null,'kr-table');t.setAttribute('aria-label',label);const hr=t.createTHead().insertRow();for(const h of heads){const th=make('th',h);th.scope='col';hr.append(th)}return [t,t.createTBody()]};
   const addRow=(body,values)=>{const x=body.insertRow(),th=make('th',values[0]);th.scope='row';x.append(th,...values.slice(1).map(v=>make('td',v)));return x};
   const [play,playBody]=table(['Месяц','Играли, ч','Платно, ч','Бесплатно, ч','Неясно, ч'],'Игровое время по месяцам');
   const hh=v=>good(v)?num(v/60):'Нет данных';
   for(const m of rr.slice().reverse())addRow(playBody,[monthLabel(m.month),...['played_minutes','paid_played_minutes','free_played_minutes','unknown_played_minutes'].map(k=>hh(m[k]))]);
   playedTable.replaceChildren(make('h4','Игровое время'),play);
   const pdesc=make('p','Только операции по пакетам. Платно / бесплатно — способ выдачи. Разверните строку, чтобы увидеть номинал, использование и отмены.','note');
   const [pt,pb]=table(['Пакет','Платно, шт.','Бесплатно, шт.','Неясно, шт.','Нетто, ₽'],'Тарифы и пакеты');
   const groups=new Map();
   for(const m of rr)for(const p of (Array.isArray(m.packages)?m.packages:[])){if(!pkgLabel(p.tariff))continue;const list=groups.get(p.tariff)||[];list.push(p);groups.set(p.tariff,list)}
   for(const [tariff,items] of [...groups].sort(([a],[b])=>a.localeCompare(b))){
    const agg=k=>sum(items,k),fullMoney=k=>items.every(v=>Number.isFinite(v[k]))?items.reduce((a,v)=>a+v[k],0):null;
    const row=addRow(pb,['',known(agg('paid_units')),known(agg('free_units')),known(agg('unknown_units')),money(fullMoney('net_rub'))]),expand=btn(pkgLabel(tariff));
    expand.className='kr-expand';expand.setAttribute('aria-expanded','false');row.firstElementChild.append(expand);
    const more=pb.insertRow();more.hidden=true;const td=more.insertCell();td.colSpan=5;
    expand.onclick=()=>{more.hidden=!more.hidden;expand.setAttribute('aria-expanded',String(!more.hidden))};
    const use=(key)=>agg('usage_rows')>0?mins(agg(key)):'Нет данных';
    const extra=[['Номинал выданных пакетов',mins(agg('face_minutes'))],['Отменено, шт.',known(agg('void_units'))],['Возвраты',money(fullMoney('refund_rub'))],['Использовано по платным пакетам',use('used_paid_minutes')],['Использовано по бесплатным пакетам',use('used_free_minutes')],['Использовано по пакетам без источника',use('used_unknown_minutes')]];
    const dl=make('dl',null,'kr-pkg-details');for(const [k,v] of extra)dl.append(make('dt',k),make('dd',v));
    td.append(dl,make('p','Использование относится к пакетам, выданным в выбранный период, а не к месяцу игры. Это не прибавка к общему времени.','note'));
   }
   packagesTable.replaceChildren(make('h4','Тарифы и пакеты'),pdesc,...(groups.size?[pt]:[make('p','В выбранном периоде нет подтверждённых строк пакетов. Это не означает нулевые продажи.','note')]),make('p','Продано поминутно вне таблицы пакетов: '+hours(sum(rr,'sold_metered_minutes'))+'.','note'));
   const tbl=make('table',null,'kr-table'),head=tbl.createTHead(),row=head.insertRow();
   for(const name of ['Причина','Заметки','Минуты выдач']){const c=make('th',name);c.scope='col';row.append(c)}
   const tbody=tbl.createTBody();let found=false;
   for(const [key,name] of Object.entries(reasons)){
    let count=0,min=0;
    for(const m of rr){const val=m.categories?.[key];if(val&&good(val.notes))count+=val.notes;if(val&&good(val.minutes))min+=val.minutes}
    if(!count&&!min)continue;found=true;const tr=tbody.insertRow();tr.append(make('th',name),make('td',num(count)),make('td',['other_note','ambiguous'].includes(key)?'—':num(min)));
   }
   breakdown.replaceChildren(make('h4','Причины по заметкам Gizmo'),make('p','Ручные или без метки: '+known(sum(rr,'manual_or_unmarked_notes'))+'. Автоматические записи Desk: '+known(sum(rr,'auto_notes'))+'. Есть выдача, но не указана длительность: '+known(sum(rr,'unquantified_grants'))+'.','note'),...(found?[tbl]:[make('p','В выбранном срезе нет классифицированных записей. Сверьте охват ниже.','note')]));
   const c=activeReport?.coverage||{};
   packagesTable.append(make('p','Оплата с депозита или смешанным способом без доказуемого источника относится к «Неясно». Продажи товаров и пакетов в сводке — показатели отчётов Gizmo, их не суммируют с выручкой обзора.','note'));
   const scan=make('p','Охват всей выгрузки: прочитаны карточки '+num(c.accounts_read)+' из '+num(c.accounts_total)+'.');
   const issue=make('p','Ошибки карточек: '+num(c.accounts_failed)+'. Неполные месяцы по продажам: '+num(c.sale_months_failed)+', по игре: '+num(c.session_months_failed)+'.');
   const extraCoverage=make('p','Не прочитано списков карточек: '+num(c.account_sets_failed)+'. Карточек сверх лимита: '+num(c.accounts_excluded_by_cap)+'. Строк пакетов без связи с использованием: '+num(c.package_rows_unmatched)+'.');
   const billing=make('p','Неполные месяцы по счетам: '+num(c.invoice_months_failed)+'. Ошибки чтения времени по карточкам: '+num(c.time_accounts_failed)+'.');
   const excluded=make('p','Исключены: без даты или с ошибкой '+num(c.notes_invalid)+', удалённые '+num(c.notes_deleted)+', дубли '+num(c.duplicate_notes)+', вне периода '+num(c.notes_outside)+'. Без ключа: '+num(c.notes_unkeyed)+'.');
   coverage.replaceChildren(make('h4','Полнота данных'),scan,issue,billing,extraCoverage,excluded,make('p','При неполном охвате значения относятся только к прочитанной части; причины и минуты определяются там, где запись однозначна.','note'));
  }
  select.onchange=paintMetrics;
  function draw(){
   const s=state||{},busy=!!s.busy||s.phase==='collecting'||s.phase==='sending',r=s.report,can=allow&&s.owner===true;
   const until=isoDay(r?.period_until),from=isoDay(r?.period_from);
   setText(scope,until&&from?'С '+dateLabel(from)+' по '+dateLabel(until,1)+' включительно · МСК':'С 1 апреля 2026 · по завершённым дням МСК');
   prepare.hidden=!can;send.hidden=!can;cancel.hidden=!can||s.phase!=='collecting';prepare.disabled=busy||working;send.disabled=!r||busy||working||!['ready','sent','send_error'].includes(s.phase);cancel.disabled=working;
   const phases={send_error:'База не подтвердила приём. Сводка осталась на этом ПК. Можно повторить отправку.',collecting:'Читаем Gizmo на этом ПК…'+(good(s.total)&&s.total>0?' '+num(s.done)+' из '+num(s.total):''),sending:'Отправляем сводку в базу клуба…',error:'Не удалось завершить. Проверьте подключения Desk и соберите отчёт повторно.',cancelled:'Сбор остановлен.'};
   const base=phases[s.phase]||(r?'Сводка собрана: '+dateMSK(r.as_of)+'.':'Сводка ещё не собрана.');
   setText(status,actionMessage||base+(!can?' Сбор и отправка доступны в рабочем профиле владельца.':''));
   setText(receipt,s.receipt?.at?'Последняя подтверждённая отправка: '+dateMSK(s.receipt.at):'');receipt.hidden=!receipt.textContent;
   results.hidden=!r;
   const key=JSON.stringify(r||null);
   if(reportKey!==key){reportKey=key;activeReport=r||null;models=(Array.isArray(r?.months)?r.months:[]).filter(x=>typeof x?.month==='string'&&/^\d{4}-\d{2}$/.test(x.month)).sort((a,b)=>a.month.localeCompare(b.month));
    const prior=select.value;select.replaceChildren(new Option('Весь период','all'),...models.slice().reverse().map(x=>new Option(monthLabel(x.month),x.month)));
    select.value=models.some(x=>x.month===prior)?prior:'all';if(r)paintMetrics();
   }
  }
  async function bridge(method,...args){const api=window.pywebview?.api;if(typeof api?.[method]!=='function')return null;try{return await api[method](...args)}catch{return null}}
  async function read(force=false){
   if(!visible()||inflight||working)return;
   const interval=state?.busy||['collecting','sending'].includes(state?.phase)?1000:30000;
   if(!force&&Date.now()-lastRead<interval)return;
   lastRead=Date.now();inflight=true;const n=epoch;
   try{const s=await bridge('kudrik_state');if(n!==epoch)return;
    if(s&&typeof s==='object'){state=s;actionMessage=''}else if(!state)actionMessage='Нет ответа от отчёта Desk. Убедитесь, что приложение обновлено.';
   }finally{inflight=false;draw()}
  }
  async function act(method,...args){
   if(working||!allow||state?.owner!==true)return;
   epoch++;working=true;actionMessage='';draw();
   try{const r=await bridge(method,...args);if(!r||r.error&&!r.phase)actionMessage='Команда не подтверждена. Проверьте связь и попробуйте снова.';if(r?.phase)state=r;}
   finally{working=false;lastRead=0;draw();if(!actionMessage)read(true)}
  }
  prepare.onclick=()=>act('kudrik_prepare');cancel.onclick=()=>act('kudrik_cancel');
  send.onclick=()=>{if(!allow||!state?.report||send.disabled)return;
   const id=state.report.as_of;
   window.deskConfirm('Отправить Кудрику','В подключённую базу клуба уйдёт текущая сводка: часы, продажи и итоги заметок по месяцам. Личные данные не передаются.',()=>{
    if(allow&&state?.owner===true&&!send.disabled&&state?.report?.as_of===id)act('kudrik_send',true);
   });
  };
  window.updateKudrikReport=(owner)=>{if(allow!==owner){allow=owner;lastRead=0;draw()}if(visible())read()};
  new MutationObserver(()=>{if(visible())read(true)}).observe(page,{attributes:true,attributeFilter:['hidden']});
  setInterval(()=>{if(visible()&&(state?.busy||['collecting','sending'].includes(state?.phase)))read()},1100);
  draw();
 }
 setup();
})();
