/* Exercise the actual Смена → Для Тенгиза entrypoint; fake bridge, no club, no network. */
const {chromium}=require('playwright-core'),fs=require('fs'),assert=require('node:assert/strict');
(async()=>{
 const portable=process.env.CHROMIUM_PATH;
 const binary=portable?null:require('@sparticuz/chromium').default;
 const browser=await chromium.launch({executablePath:portable||await binary.executablePath(),args:portable?['--no-sandbox','--disable-dev-shm-usage']:binary.args,headless:true});
 try {
 const page=await browser.newPage({viewport:{width:980,height:700}}),errors=[];
 page.on('pageerror',err=>errors.push(err.message));
 await page.route('**/*',r=>{const url=new URL(r.request().url()),path='desktop/'+(url.pathname==='/'?'index.html':url.pathname.slice(1));if(url.hostname!=='desk.test'||!fs.existsSync(path))return r.abort();return r.fulfill({path,contentType:path.endsWith('.js')?'application/javascript':path.endsWith('.css')?'text/css':path.endsWith('.html')?'text/html':undefined})});
 await page.addInitScript(()=>{
  window.calls=[];window.owner=false;window.state={phase:'idle',busy:false,report:null};
  const empty={online:true,last_sync:Date.now()/1000,protocol_ready:true,rows:[],hosts:[],gizmo_bookings:[],notifications:[],alerts:0,error:'',sync_error:'',sound:{}};
  const api={snapshot:async()=>({...empty,owner_tools_available:window.owner}),desk_newcomers_state:async()=>({summary:null}),club_stats_state:async()=>({stats:null}),
   kudrik_state:async()=>({...state,owner}),kudrik_prepare:async()=>{calls.push('prepare');state.phase='collecting';state.busy=true;return {...state,owner}},
   kudrik_cancel:async()=>{calls.push('cancel');state={phase:'cancelled',busy:false,report:null};return {...state,owner}},
   kudrik_send:async confirmed=>{calls.push(confirmed===true?'send':'invalid');if(window.failSend)return {error:'failed'};state.receipt={at:'2026-12-10T10:00:00Z',kind:'kudrik_analytics'};state.phase='sent';return {...state,owner}}};
  window.pywebview={api};
  window.finish=()=>{state={phase:'ready',busy:false,report:{period_from:'2026-04-01',period_until:'2026-12-10',as_of:'2026-12-10T09:00:00Z',
   coverage:{accounts_total:42,accounts_read:40,accounts_failed:2,notes_invalid:1,notes_deleted:1,duplicate_notes:2,notes_outside:3,notes_unkeyed:1,sale_months_failed:0,session_months_failed:1,invoice_months_failed:1,time_accounts_failed:2},
   months:[{month:'2026-11',visit_days:28,played_minutes:1500,paid_played_minutes:null,free_played_minutes:null,unknown_played_minutes:1500,sold_metered_minutes:400,notes:6,grant_mentions:3,grant_minutes:150,
   categories:{review:{notes:1,minutes:60},unknown_fixture:{notes:1,minutes:34},ambiguous:{notes:2,minutes:0}},
   packages:[{tariff:'standard_3h',paid_units:2,free_units:1,unknown_units:1,void_units:0,face_minutes:720,net_rub:null,refund_rub:null,usage_rows:2,used_paid_minutes:18,used_free_minutes:12,used_unknown_minutes:null}]}]}}};
  document.addEventListener('DOMContentLoaded',()=>window.dispatchEvent(new Event('pywebviewready')));
 });
 await page.goto('http://desk.test/');await page.locator('#desk-splash').waitFor({state:'detached'});
 await page.locator('nav [data-group=shift]').click();await page.locator('#panel-handoff .subnav [data-page=owner]').click();
 const pane=page.locator('#kudrik-analytics');
 await pane.getByText('Игра и начисления',{exact:true}).waitFor();await pane.getByText(/Сбор и отправка доступны/).waitFor();
 assert(await pane.locator('#kr-send').isHidden());assert.deepEqual(await page.evaluate(()=>calls),[]);
 await page.evaluate(async()=>{window.owner=true;await refresh()});await pane.locator('#kr-prepare').waitFor();
 assert(await pane.locator('#kr-send').isDisabled());await pane.locator('#kr-prepare').click();
 await pane.locator('#kr-cancel').waitFor();await pane.locator('#kr-cancel').click();await pane.getByText(/Сбор остановлен/).waitFor();
 await pane.locator('#kr-prepare').click();await page.evaluate(()=>finish());
 await pane.getByRole('table',{name:'Игровое время по месяцам'}).waitFor();await pane.getByRole('button',{name:'Standard · 3 часа'}).click();
 const pTable=pane.getByRole('table',{name:'Тарифы и пакеты'});assert.match(await pTable.innerText(),/18 мин/);assert.match(await pTable.innerText(),/Нет данных/);
 assert.equal(await pane.locator('table').count(),3);assert(!(await pane.innerText()).includes('unknown_fixture'));
 assert.match(await pane.innerText(),/9 декабря 2026/);assert.match(await pane.innerText(),/40 из 42/);await pane.getByLabel('Период').selectOption('2026-11');
 await pane.locator('#kr-send').click();await page.locator('#desk-confirm [value=cancel]').click();assert(!(await page.evaluate(()=>calls)).includes('send'));
 await page.evaluate(()=>{window.failSend=true});await pane.locator('#kr-send').click();await page.locator('#desk-confirm [value=confirm]').click();await pane.getByText(/Команда не подтверждена/).waitFor();
 await page.evaluate(()=>{window.failSend=false});await pane.locator('#kr-send').click();await page.locator('#desk-confirm [value=confirm]').click();await pane.getByText(/Последняя подтверждённая отправка/).waitFor();assert.deepEqual(await page.evaluate(()=>calls),['prepare','cancel','prepare','send','send']);
 await page.setViewportSize({width:840,height:640});assert(await pane.evaluate(n=>n.scrollWidth<=n.clientWidth+1));await page.evaluate(async()=>{owner=false;await refresh()});assert(await pane.locator('#kr-send').isHidden());assert.deepEqual(errors,[]);
 console.log('Кудрик: aggregate report, package details, role gate, explicit send, error/retry and receipt passed');
 }finally{await browser.close()}
})().catch(err=>{console.error(err);process.exit(1)});
