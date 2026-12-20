/* The native calendar uses absolute UTC instants and displays all times in Moscow. */
window.createNativeBooking = ({sheet, call, open, refresh, showMine, describeSeat, startInstant, isBusy, setBusy}) => {
 const $ = id => document.getElementById(id);
 const minute = 60000, slot = 30 * minute, day = 24 * 60 * minute;
 const msk = new Intl.DateTimeFormat('ru-RU', {timeZone:'Europe/Moscow', day:'numeric', month:'short', hour:'2-digit', minute:'2-digit'});
 const clock = new Intl.DateTimeFormat('ru-RU', {timeZone:'Europe/Moscow', hour:'2-digit', minute:'2-digit'});
 const date = new Intl.DateTimeFormat('ru-RU', {timeZone:'Europe/Moscow', day:'numeric', month:'short'});
 const display = t => msk.format(t);
 const slotFloor = t => Math.floor(t/slot)*slot;
 const slotCeil = t => Math.ceil(t/slot)*slot;
 const ms = Date.parse;
 const container = document.createElement('section');
 container.id = 'gizmo-booking';
 container.hidden = true;
 container.innerHTML = `
 <div class="gizmo-book-scroll">
  <header class="bk-hero native-hero">
   <h2 id="gizmo-seat"></h2><span class="bk-room" id="gizmo-room"></span><p class="bk-specs" id="gizmo-specs"></p>
  </header>
  <button type="button" id="gizmo-instant" class="bk-now" hidden><span><b>Войти сейчас</b><small>Уже в клубе?<br>Аккаунт откроется на ПК.</small></span><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14m-6-6 6 6-6 6"/></svg></button>
  <p id="gizmo-info" role="status"></p>
  <div class="gizmo-times" id="gizmo-times">
   <div class="native-slot-heading"><h3>Забронировать</h3><button type="button" id="gizmo-expand" aria-label="Все слоты" aria-expanded="false"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8"/><path d="M12 7v5l3 2"/></svg></button></div>
   <fieldset id="gizmo-from"><legend>С</legend><div class="bk-slots" id="gizmo-start" role="group" aria-label="Начало брони"></div></fieldset>
   <fieldset id="gizmo-until" disabled hidden><legend>До</legend><div class="bk-slots" id="gizmo-end" role="group" aria-label="Конец брони"></div></fieldset>
  </div>
  <p id="gizmo-conflict" role="status"></p>
  <button type="button" id="gizmo-shorten" class="club-cancel" hidden></button>
  <button type="button" id="gizmo-other" class="club-cancel" hidden>Другой ПК</button>
 </div>
 <footer class="gizmo-book-actions" id="gizmo-actions">
  <p id="gizmo-pay-note" hidden>Оплата в клубе</p>
  <button type="button" id="gizmo-submit" class="btn-main"></button>
 </footer>`;
 $('club-mine').before(container);

 let backend = 'desk', seat = null, start = 0, end = 0, selected = null;
 let sample = null, pending = null, request = null, instantRequest = null;
 const today = () => sample ? sample.server + performance.now() - sample.received : Date.now();
 const fresh = () => sample && sample.expires > performance.now();
 const valid = (from, to) => from%slot===0 && to%slot===0 && from > today() + minute && from <= today() + day && to >= from + 30 * minute && to <= from + 360 * minute;
 const matches = (r, from, to) => ms(r.starts_at) < to && ms(r.ends_at) > from;
 const intervals = id => (sample?.intervals.get(id) || []);
 const bookings = id => intervals(id).filter(r => ms(r.ends_at) > today());
 const playing = id => fresh() && sample.hosts.get(id)?.status === 'busy' ||
  liveHostStatus(hostsData[id]) === 'busy';

 function availability(id, from, to) {
  if (!fresh()) return 'unknown';
  if (playing(id)) return 'busy';
  const h = sample.hosts.get(id);
  if (h?.status !== 'free') return 'broken';
  if (bookings(id).some(r => matches(r, from, to))) return 'reserved';
  return 'free';
 }

 const writesAllowed=()=>!window.deskAvailability?.blocked&&!window.clubBookingReadOnly?.();
 const canEnter = () => backend==='gizmo' && !!seat && fresh() && sample.instantLogin && writesAllowed() &&
  availability(seat, today(), today()+60*minute)==='free';

 function paint() {
  if (container.hidden) return;
  paintSlots();
  const occupied = playing(seat);
  $('gizmo-info').textContent = backend==='drain' ? 'Новые брони на паузе' :
   !fresh() ? (pending ? 'Загружаем расписание…' : 'Расписание недоступно') :
   occupied ? 'ПК занят' : '';
  const status = seat && availability(seat, start, end);
  const clash = fresh() && valid(start,end) && bookings(seat).find(r => matches(r,start,end));
  const canShorten = clash && valid(start,slotFloor(ms(clash.starts_at))) &&
   availability(seat,start,slotFloor(ms(clash.starts_at))) === 'free';
  $('gizmo-conflict').textContent = !seat || !fresh() || backend!=='gizmo' ? '' :
   occupied ? '' :
   !start || !end ? '' :
   !valid(start,end) ? 'Выберите актуальный интервал.' :
   status === 'reserved' ? 'Интервал занят' :
   status !== 'free' ? 'ПК недоступен для брони.' : '';
  $('gizmo-shorten').hidden = !canShorten || backend!=='gizmo';
  if (canShorten) $('gizmo-shorten').textContent = 'До ' + display(slotFloor(ms(clash.starts_at))) + ' на этом ПК';
  $('gizmo-other').hidden = !seat || !valid(start,end) || !fresh() || status==='free' || backend!=='gizmo';
  $('gizmo-until').hidden = !start;
  $('gizmo-instant').hidden = !canEnter();
  $('gizmo-instant').disabled = isBusy();
  const submit = $('gizmo-submit');
  $('gizmo-times').hidden = fresh() && occupied;
  submit.hidden = fresh() && occupied;
  submit.disabled = isBusy() || backend!=='gizmo' || !writesAllowed() || (!fresh() ? !!pending : !valid(start,end) || !!seat && status!=='free');
  const chosen=valid(start,end);
  $('gizmo-actions').hidden=submit.hidden;
  $('gizmo-pay-note').hidden=!chosen||!fresh();
  submit.textContent = !fresh() ? 'Повторить' : chosen ? 'Забронировать · '+clock.format(start)+'–'+clock.format(end) : 'Забронировать';
  if(chosen&&fresh())submit.setAttribute('aria-label','Забронировать · '+display(start)+' → '+display(end)+' МСК');
  else submit.removeAttribute('aria-label');
  for (const id of ['gizmo-from','gizmo-shorten','gizmo-other','gizmo-expand']) $(id).disabled = isBusy();
  $('gizmo-until').disabled = isBusy() || !start;
 }

 function paintSlots() {
  const hasSchedule = fresh();
  const occupiedIntervals = hasSchedule && seat ? bookings(seat) : [];
  for (const [id, choice] of [['gizmo-start',start],['gizmo-end',end]]) {
   const isStart = id === 'gizmo-start';
   for (const button of $(id).querySelectorAll('button[data-time]')) {
    const time = Number(button.dataset.time);
    const from = isStart ? time : start, to = isStart ? time + slot : time;
    const overlaps = rows => rows.some(r => matches(r, from, to));
    const blocked = hasSchedule && overlaps(occupiedIntervals);
    const chosen = time === choice;
    button.classList.toggle('is-taken', blocked);
    button.classList.toggle('in-range', isStart && start < time && time < end && !blocked);
    button.setAttribute('aria-pressed', String(chosen));
    button.setAttribute('aria-selected', String(chosen));
    button.setAttribute('aria-label', display(time) + (blocked ? ', занято' : ''));
   }
  }
 }

 function setOptions() {
  const now=today();
  const options = (el,first,last,empty) => {
   const key = first + ':' + last;
   if (el.dataset.options === key) return;
   el.dataset.options = key;
   const slots = [];
   for (let t=first; t && t<=last; t+=slot) {
    const label = date.format(t)===date.format(now) ? 'сегодня' : date.format(t);
    slots.push(`<button type="button" data-time="${t}" aria-pressed="false"><b>${clock.format(t)}</b><small>${label}</small></button>`);
   }
   el.innerHTML = slots.join('') || '<p class="club-note">'+empty+'</p>';
  };
  options($('gizmo-start'),slotCeil(now+2*minute),now+day,'Время недоступно');
  options($('gizmo-end'),start ? start+slot : 0,start+360*minute,'Сначала выберите начало');
 }

 function readCalendar(data,sent){
  const received = performance.now(), server = ms(data?.server_time);
  if (backend === 'desk' || !data?.ready || !Number.isFinite(server)||!Number.isFinite(data.valid_for_ms)||
      !Array.isArray(data.hosts)||!Array.isArray(data.reservations)) {sample = null;return;}
  const intervals = new Map(),seen = new Set();
  for (const r of data.reservations) {
   const key = JSON.stringify([r.host_id,ms(r.starts_at),ms(r.ends_at)]);
   if (seen.has(key)) continue;
   seen.add(key);
   if (!intervals.has(r.host_id)) intervals.set(r.host_id,[]);
   intervals.get(r.host_id).push(r);
  }
  for (const rows of intervals.values()) rows.sort((a,b)=>ms(a.starts_at)-ms(b.starts_at));
  sample = {server:server + received - sent, received, expires:sent + Math.min(30000,data.valid_for_ms),
   observed:ms(data.observed_at), intervals, hosts:new Map(data.hosts.map(h=>[h.host_id,h])),
   instantLogin:data.instant_login===true, cancelStarted:data.cancel_started===true,
   selfCancelStarted:data.self_cancel_started===true,
   remoteStartHosts:new Set(Array.isArray(data.remote_start_hosts)?data.remote_start_hosts:[])};
 }
 function repaintCalendar(){
  if (backend==='gizmo' && !container.hidden) setOptions();
  paint();renderHall();document.dispatchEvent(new Event('club:calendar'));
 }
 async function updateSchedule() {
  if (backend === 'desk' || pending) return pending;
  if(window.guestSnapshotReady&&profile&&!isBusy())return window.getClubState();
  const sent=performance.now();
  pending = call('native_schedule').then(data=>readCalendar(data,sent)).catch(()=>{sample=null}).finally(()=>{
   pending=null;repaintCalendar();
  });
  paint();return pending;
 }

 function startPicking(id) {
  if (!id||!writesAllowed()) return;
  if (!profile || !tg?.initData) {toast('Сначала войди в аккаунт','err');return}
  if (isBusy()) return;
  seat = id;
  [start,end] = selected && valid(...selected) ? selected : [0,0];
  $('club-create').hidden = $('club-mine').hidden = true;
  $('club-pc').textContent = 'БРОНЬ';
  $('club-error').textContent = '';
  const [room, specs, kind] = describeSeat(id);
  $('gizmo-seat').textContent = hostName(id);
  $('gizmo-room').dataset.room = kind;
  $('gizmo-room').textContent = room;
  $('gizmo-specs').textContent = specs;
  container.hidden = false;
  toggleExpanded(false);
  $('gizmo-start').scrollLeft=0;
  $('gizmo-end').scrollLeft=0;
  setOptions();
  open(id && document.querySelector(`#floor-map [data-hid="${CSS.escape(id)}"]`));
  if (start) $('gizmo-start').querySelector('[data-time="'+start+'"]')?.scrollIntoView({block:'nearest'});
  paint();
  updateSchedule();
 }
 function toggleExpanded(open) {
  $('gizmo-expand').setAttribute('aria-expanded',String(open));
  $('gizmo-times').classList.toggle('is-expanded',open);
 }
 $('gizmo-expand').onclick=()=>toggleExpanded($('gizmo-expand').getAttribute('aria-expanded')!=='true');
 $('gizmo-start').onclick = e => {
  const button=e.target.closest('button[data-time]');
  if (!button || isBusy()) return;
  start=Number(button.dataset.time);
  if (end < start+slot || end > start+360*minute) end=0;
  window.haptic?.('select');setOptions();paint();
 };
 $('gizmo-end').onclick = e => {
  const button=e.target.closest('button[data-time]');
  if (!button || !start || isBusy()) return;
  end=Number(button.dataset.time);
  window.haptic?.('select');paint();
 };
 $('gizmo-shorten').onclick = () => {
  const clash = bookings(seat).find(r=>matches(r,start,end));
  if (!clash) return;
  end = slotFloor(ms(clash.starts_at));
  setOptions();paint();
 };
 const showMap = () => {
  selected = [start,end];
  sheet.close();
  window.guestHall?.applyAlternative(start,end);
  paint();renderHall();
 };
 $('gizmo-other').onclick = showMap;
 $('gizmo-instant').onclick = async () => {
  if (isBusy() || !canEnter()) return;
  const id = seat, key = JSON.stringify([profile.gizmo_user_id,id]);
  if (instantRequest?.key!==key) instantRequest={key,id:crypto.randomUUID()};
  setBusy(true);paint();$('club-error').textContent='';
  try {
   await call('create_v2',{for_friend:false,host_id:id,mode:'instant',
    duration_kind:'hour',client_request_id:instantRequest.id});
   instantRequest=null;
   await refresh();
   startInstant(id);
  } catch (error) {
   if (sheet.open) $('club-error').textContent=clubText(error.message)||'Не удалось войти на ПК';
   await updateSchedule();
  } finally {setBusy(false);paint()}
 };
 $('gizmo-submit').onclick = async () => {
  if (isBusy() || backend!=='gizmo'||!writesAllowed()) return;
  if (!fresh()) {await updateSchedule();return}
  if (!valid(start,end)) {setOptions();paint();return}
  if (availability(seat,start,end)!=='free') {paint();return}
  const id = seat, key = JSON.stringify([profile.gizmo_user_id,id,start,end]);
  if (request?.key!==key) request={key,id:crypto.randomUUID()};
  setBusy(true);paint();$('club-error').textContent='';
  try {
   const booking={id:request.id,host_id:id,starts_at:new Date(start).toISOString(),ends_at:new Date(end).toISOString()};
   const result=await call('native_create',booking);
   request=null;
   showMine({...booking,status:result.status});
   await refresh();
   updateSchedule();
  } catch (error) {
   if (sheet.open) $('club-error').textContent=clubText(error.message)||'Не удалось отправить заявку. Проверьте «Мои брони».';
   await refresh();
   await updateSchedule();
  } finally {setBusy(false);paint()}
 };
 sheet.addEventListener('close',()=>{container.hidden=true});
 document.addEventListener('visibilitychange',()=>{
  if (!document.hidden && backend!=='desk') {sample=null;paint();updateSchedule()}
 });

 return {
  setBackend(value) {
   if (value===backend) return;
   backend=value;
   if (value!=='gizmo') {sample=null;selected=null}
   paint();renderHall();
  },
  get enabled() {return backend!=='desk'},
  get filtered() {return !!selected && valid(...selected)},
  isPlaying(id) {return playing(id)},
  remoteStartStatus(id, startsAt, endsAt) {
   if (!fresh()) return 'unknown';
   if (backend!=='gizmo' || !sample.remoteStartHosts.has(id)) return 'unsupported';
   if (!Number.isFinite(ms(endsAt)) || ms(endsAt)<=today()) return 'expired';
   const now = today(), from = ms(startsAt);
   if (!Number.isFinite(from)) return 'unknown';
   const seat = sample.hosts.get(id), legacy = hostsData[id];
   if (seat?.status==='busy' || ['playing','restarting','busy'].includes(seat?.availability_state)) return 'busy';
   if (seat?.status!=='free' || seat.availability_state && seat.availability_state!=='free') return 'unavailable';
   // Independently polled hall status may still be busy for the preceding session.
   const old = liveHostStatus(legacy);
   if (['busy','broken'].includes(old) && (!Number.isFinite(sample.observed)||ms(legacy.updated_at)>=sample.observed))
    return old==='busy'?'busy':'unavailable';
   // An earlier handoff or a pending reservation also blocks the lead-in to this booking.
   if (now < from && intervals(id).some(r => matches(r, now, from))) return 'reserved';
   return 'free';
  },
  canCancelStarted(id) {
   return !!(fresh() && (sample.selfCancelStarted ||
    sample.cancelStarted && ['free','unavailable'].includes(sample.hosts.get(id)?.status) && !playing(id)));
  },
  canFindAnother(from,to) {return backend==='gizmo' && valid(slotCeil(ms(from)),slotFloor(ms(to)))},
  findAnother(from,to) {
   [start,end]=[slotCeil(ms(from)),slotFloor(ms(to))];
   showMap();
   updateSchedule();
  },
  get calendarReady(){return backend==='gizmo'&&!!fresh()},
  get selection(){return selected&&valid(...selected)?[...selected]:null},
  setSelection(from,to){
   selected=valid(from,to)?[from,to]:null;
   paint();renderHall();
  },
  intervalsFor(id,from,to){return backend==='gizmo'&&valid(from,to)?availability(id,from,to):'unknown'},
  canEnterNow(id){return backend==='gizmo'&&fresh()&&sample.instantLogin&&availability(id,today(),today()+60*minute)==='free'},
  now(){return today()},
  slots(){
   const now=today(),out=[];
   for(let t=slotCeil(now+2*minute);t<=now+day;t+=slot)out.push([t,display(t)]);
   return out;
  },
  openingTimeLabel:display,
  canQueueCancel(){return !!(fresh()&&sample.selfCancelStarted)},
  acceptSchedule(data,sent){readCalendar(data,sent);repaintCalendar()},
  open: startPicking, hide:()=>{container.hidden=true},
  poll() {paint();if (backend!=='desk') return updateSchedule()},
  status(id, live) {
   if (selected && valid(...selected)) return availability(id,...selected);
   if (backend==='gizmo' && fresh()) return availability(id,today(),today()+1);
   return live;
  },
  upcoming(id) {
   const row = fresh() && bookings(id).find(r=>ms(r.starts_at)>today());
   return row ? 'Бронь с ' + display(ms(row.starts_at)) : '';
  },
 };
};
