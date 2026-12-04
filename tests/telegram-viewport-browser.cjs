const {chromium}=require('playwright-core');
const binary=require('@sparticuz/chromium').default;
const fs=require('node:fs/promises');
const assert=require('node:assert/strict');

(async()=>{
 const browser=await chromium.launch({executablePath:await binary.executablePath(),args:binary.args,headless:true});
 try {
  for(const mode of ['fullscreen','unsupported','old','browser']){
   const p=await browser.newPage({viewport:{width:390,height:700},isMobile:true,hasTouch:true,deviceScaleFactor:2,reducedMotion:'reduce'});
   const errors=[];p.on('pageerror',e=>errors.push(String(e)));
   await p.addInitScript(mode=>{
    const count={},events={};
    const webapp={platform:'ios',initData:mode==='browser'?'':'signed-fixture',initDataUnsafe:{user:{id:123}},isExpanded:false,isFullscreen:false,
     isVersionAtLeast:v=>v==='8.0'&&mode!=='old',
     onEvent:(e,f)=>{events[e]=f;},
     ready(){count.ready=(count.ready||0)+1;},
     expand(){count.expand=(count.expand||0)+1;this.isExpanded=true;},
     requestFullscreen(){count.full=(count.full||0)+1;},
     disableVerticalSwipes(){count.swipe=(count.swipe||0)+1;},enableClosingConfirmation(){},
     setHeaderColor(){},setBackgroundColor(){}};
    window.Telegram={WebApp:webapp};window.viewportFixture={webapp,count,events};
   },mode);
   await p.route('**/*',async r=>{
    const u=new URL(r.request().url());
    if(u.hostname==='telegram.org')return r.fulfill({contentType:'text/javascript',body:''});
    if(u.hostname==='club.test'){
     const rel=u.pathname==='/'?'index.html':u.pathname.slice(1);
     if(rel.split('/').includes('..'))return r.abort();
     for(const file of ['miniapp/'+rel,rel]){
      try{
       const data=await fs.readFile(file);
       const type=({html:'text/html',js:'application/javascript',css:'text/css',woff2:'font/woff2',svg:'image/svg+xml'})[file.split('.').at(-1)];
       return r.fulfill({body:data,contentType:type||'application/octet-stream'});
      }catch{}
     }
    }
    const b=r.request().postDataJSON?.();
    if(r.request().method()==='OPTIONS')return r.fulfill({status:204,headers:{'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'*'}});
    if(b?.action==='capabilities')return r.fulfill({json:{enabled:true,booking_backend:'gizmo',protocol:2,desk:{online:true,valid_for_ms:30000}}});
    if(b?.action==='native_schedule')return r.fulfill({json:{ready:false,hosts:[],reservations:[]}});
    return r.fulfill({json:{hosts:[],bookings:[]}});
   });
   await p.goto('https://club.test/');
   await p.waitForSelector('#splash',{state:'hidden'});
   await p.waitForFunction(()=>typeof window.configureTelegramViewport==='function'&&document.readyState!=='loading');
   const start=await p.evaluate(()=>({c:viewportFixture.count,classes:[...document.documentElement.classList],position:scrollY,gesture:getComputedStyle(document.body).touchAction,scaleLimit:document.querySelector('meta[name=viewport]').content}));
   assert.equal(start.gesture,'manipulation');assert.doesNotMatch(start.scaleLimit,/user-scalable=no|maximum-scale=1(?:[,.\s]|$)/);
   assert.equal(start.position,0);assert.ok(!start.classes.includes('tg-sticky'));
   if(mode==='browser'){assert.deepEqual(start.c,{});continue;}
   assert.equal(start.c.expand,1);assert.equal(start.c.ready,1);assert.equal(start.c.full,mode==='old'?undefined:1);
   const actions=await p.evaluate(mode=>{
    const {events,webapp,count}=viewportFixture;
    const root=document.documentElement;
    configureTelegramViewport(webapp); // no duplicate initialization
    if(mode==='fullscreen'){
     root.style.setProperty('--tg-safe-area-inset-top','30px');root.style.setProperty('--tg-content-safe-area-inset-top','18px');
     root.style.setProperty('--tg-safe-area-inset-bottom','8px');root.style.setProperty('--tg-content-safe-area-inset-bottom','4px');
     webapp.isFullscreen=true;events.fullscreenChanged({});
    }else{
     webapp.isExpanded=false;events.fullscreenFailed({error:'UNSUPPORTED'});
    }
    events.viewportChanged({isStateStable:true});events.activated();
    const screen=document.getElementById('auth');screen.classList.add('active');
    const field=screen.querySelector('input');const nav=document.querySelector('.bottom-nav');
    const plan=document.querySelector('.seat-viewport')||document.body.appendChild(Object.assign(document.createElement('div'),{className:'seat-viewport'}));
    return {fullscreen:root.classList.contains('tg-fullscreen'),top:getComputedStyle(screen).paddingTop,
      bottom:getComputedStyle(nav).paddingBottom,font:getComputedStyle(field).fontSize,c:count,
      pan:getComputedStyle(plan).touchAction};
   },mode);
   assert.equal(actions.fullscreen,mode==='fullscreen');
   assert.equal(actions.font,'16px');
   assert.notEqual(actions.pan,'none','map can scroll while its own pinch handler stays installed');
   assert.equal(actions.c.ready,1);
   assert.equal(actions.c.full,mode==='old'?undefined:1);
   if(mode==='fullscreen'){assert.ok(parseFloat(actions.top)>=48);assert.equal(actions.bottom,'12px');}
   else assert.equal(actions.c.expand,2);
   await p.touchscreen.tap(188,310);await p.touchscreen.tap(188,310);
   assert.equal(await p.evaluate(()=>visualViewport.scale),1);
   assert.deepEqual(errors,[]);
  }
  console.log('Telegram viewport PASS: no double tap zoom, fullscreen and inset events, old/unsupported expanded fallback, normal browser untouched, input/scroll safe.');
 } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exit(1)});
