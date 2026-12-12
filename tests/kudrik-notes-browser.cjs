/* Actual navigation to local note review; no data from the club. */
const {chromium}=require('playwright-core'),fs=require('fs'),assert=require('node:assert/strict');
(async()=>{
 const portable=process.env.CHROMIUM_PATH;
 const binary=portable?null:require('@sparticuz/chromium').default;
 const browser=await chromium.launch({executablePath:portable||await binary.executablePath(),args:portable?['--no-sandbox','--disable-dev-shm-usage']:binary.args,headless:true});
 try {
 const page=await browser.newPage({viewport:{width:980,height:700}}),errors=[],escaped=[];
 page.on('pageerror',err=>errors.push(err.message));
 await page.clock.setFixedTime(new Date('2026-12-11T12:00:00+03:00'));
 await page.route('**/*',r=>{const url=new URL(r.request().url()),path='desktop/'+(url.pathname==='/'?'index.html':url.pathname.slice(1));if(url.hostname!=='desk.test'){escaped.push(url.hostname);return r.abort()}if(!fs.existsSync(path))return r.abort();return r.fulfill({path,contentType:path.endsWith('.js')?'application/javascript':path.endsWith('.css')?'text/css':path.endsWith('.html')?'text/html':undefined})});
 await page.addInitScript(()=>{
  window.calls=[];window.owner=false;window.state={phase:'idle',token:''};
  const empty={online:true,last_sync:Date.now()/1000,protocol_ready:true,rows:[],hosts:[],gizmo_bookings:[],notifications:[],alerts:0,error:'',sync_error:'',sound:{}};
  const cover={account_sets_failed:0,accounts_total:3,accounts_read:2,accounts_failed:1,accounts_skipped:0,notes_invalid:1,notes_deleted:1,notes_outside:3,notes_automatic_excluded:2,notes_duplicates:0,notes_conflicting:0,notes_oversize:0,notes_masked:1,notes_capacity_skipped:0};
  window.pywebview={api:{snapshot:async()=>({...empty,owner_tools_available:owner}),desk_newcomers_state:async()=>({summary:null}),club_stats_state:async()=>({stats:null}),
   kudrik_state:async()=>({owner,phase:'idle',report:null}),kudrik_send:async()=>{calls.push(['unexpected-cloud']);return {ok:true}},
   kudrik_notes_state:async()=>({...state}),
   kudrik_notes_prepare:async(from_date,through,include_auto)=>{calls.push(['prepare',from_date,through,include_auto]);state={phase:'collecting',token:'job-1',done:1,total:3,from_date,through};return {ok:true}},
   kudrik_notes_cancel:async()=>{calls.push(['cancel']);state={phase:'cancelled',token:''};return {ok:true}},
   kudrik_notes_clear:async()=>{calls.push(['clear']);state={phase:'idle',token:''};return {ok:true}},
   kudrik_notes_page:async(token,p)=>{calls.push(['page',token,p]);return {page:p,pages:2,rows:p?[{index:25,date:'2026-12-06',text:'Выдал 30 минут. «Так и записал»',masked:false}]:[
    {index:0,date:'2026-12-10',text:'+1 час; <img src="https://invalid.invalid" onerror="evil()">',masked:false},
    {index:1,date:'2026-12-09',text:'За отзыв, контакт [скрыто].',masked:true}
   ]}},
   kudrik_notes_save:async(token,indices,confirmed)=>{calls.push(['save-local',token,indices,confirmed]);return {ok:true,count:indices.length}}
  }};
  window.finish=()=>Object.assign(state,{phase:'ready',coverage:cover,partial:true,count:3,pages:2});
  document.addEventListener('DOMContentLoaded',()=>window.dispatchEvent(new Event('pywebviewready')));
 });
 await page.goto('http://desk.test/');await page.locator('#desk-splash').waitFor({state:'detached'});
 await page.locator('nav [data-group=shift]').click();await page.locator('#panel-handoff .subnav [data-page=owner]').click();
 const pane=page.locator('#kudrik-notes');await pane.locator('summary').click();
 await pane.getByText('Доступно только на доверенном рабочем ПК.').waitFor();
 assert(await pane.getByRole('button',{name:'Показать заметки'}).isHidden());
 assert.deepEqual(await page.evaluate(()=>calls),[]);
 await page.evaluate(async()=>{window.owner=true;await refresh()});
 await pane.getByRole('button',{name:'Показать заметки'}).click();await pane.getByRole('button',{name:'Остановить сбор'}).click();await pane.getByText(/Сбор остановлен/).waitFor();
 await pane.locator('#kn-from').fill('2026-11-13');await pane.locator('#kn-auto').uncheck();
 await pane.getByRole('button',{name:'Показать заметки'}).click();await pane.getByText(/Читаем карточки/).waitFor();
 await page.evaluate(()=>finish());
 await pane.getByText(/Неполная выгрузка/).waitFor();await pane.getByText("+1 час",{exact:false}).waitFor();
 assert.equal(await pane.locator('img').count(),0);
 assert(await pane.getByRole('button',{name:'Сохранить на ПК'}).isDisabled());
 await pane.getByRole('button',{name:'Проверил: выбрать страницу'}).click();await pane.getByRole('checkbox',{name:'Выбрать заметку №2'}).uncheck();
 await pane.getByRole('button',{name:'Дальше'}).click();await pane.getByText('Выдал 30 минут. «Так и записал»').waitFor();await pane.getByRole('checkbox',{name:'Выбрать заметку №26'}).check();
 await pane.getByText('Выбрано: 2',{exact:true}).waitFor();await pane.getByRole('button',{name:'Сохранить на ПК'}).click();
 const confirm=page.locator('#desk-confirm');
 await confirm.locator('[value=cancel]').click();assert(!(await page.evaluate(()=>calls)).some(c=>c[0]==='save-local'));
 await pane.getByRole('button',{name:'Сохранить на ПК'}).click();await confirm.locator('[value=confirm]').click();
 await pane.getByText(/Файл сохранён на ПК/).waitFor();assert.deepEqual((await page.evaluate(()=>calls)).filter(a=>a[0]==='save-local'),[['save-local','job-1',[0,25],true]]);
 assert((await page.evaluate(()=>calls)).some(x=>JSON.stringify(x)===JSON.stringify(['prepare','2026-11-13','2026-12-10',false])));
 await page.setViewportSize({width:840,height:640});assert(await pane.evaluate(n=>n.scrollWidth<=n.clientWidth+1));
 await pane.getByRole('button',{name:'Очистить просмотр'}).click();await pane.getByText(/Выберите даты по Москве/).waitFor();
 assert.deepEqual(escaped,[]);assert.deepEqual(errors,[]);assert(!(await page.evaluate(()=>calls)).some(c=>c[0]==='unexpected-cloud'));
 console.log('Local notes: trust gate, explicit collection, cancel, preview, inert text, selection, confirmation and no network passed.');
 }finally{await browser.close()}
})().catch(err=>{console.error(err);process.exit(1)});
