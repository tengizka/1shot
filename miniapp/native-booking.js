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
  <header class="gizmo-card-head">
   <div><p id="gizmo-room" hidden></p><h2 id="gizmo-seat"></h2><p id="gizmo-specs" hidden></p></div>
   <span id="gizmo-clock">МСК</span>
  </header>
  <p id="gizmo-info" class="club-note" role="status"></p>
  <button type="button" id="gizmo-instant" hidden>Войти сейчас</button>
  <div class="gizmo-times" id="gizmo-times">
   <fieldset id="gizmo-from"><legend>С <output id="gizmo-from-value"></output></legend><div class="gizmo-slots" id="gizmo-start" role="group" aria-label="Начало брони"></div></fieldset>
   <fieldset id="gizmo-until" disabled><legend>До <output id="gizmo-until-value"></output></legend><div class="gizmo-slots" id="gizmo-end" role="group" aria-label="Конец брони"></div></fieldset>
   <p class="gizmo-key" id="gizmo-key" hidden>Занято</p>
  </div>
  <p id="gizmo-conflict" role="status"></p>
  <button type="button" id="gizmo-shorten" class="club-cancel" hidden></button>
  <button type="button" id="gizmo-other" class="club-cancel" hidden>Другой ПК на это время</button>
  <button type="button" id="gizmo-reset" class="club-cancel" hidden>Показать зал сейчас</button>
  <button type="button" id="gizmo-submit" class="btn-main"></button>`;
 $('club-mine').before(container);

 const filter = document.createElement('button');
 filter.type = 'button';
 filter.id = 'gizmo-filter';
 filter.hidden = true;
 filter.textContent = 'Выбрать время';
 document.querySelector('.hall-heading').after(filter);
 filter.onclick = () => startPicking(null);

 let backend = 'desk', seat = null, start = 0, end = 0, selected = null;
 let sample = null, pending = null, request = null, instantRequest = null;
 const today = () => sample ? sample.server + performance.now() - sample.received : Date.now();
 const fresh = () => sample && sample.expires > performance.now();
 const valid = (from, to) => from%slot===0 && to%slot===0 && from > today() + minute && from <= today() + day && to >= from + 30 * minute && to <= from + 360 * minute;
 const matches = (r, from, to) => ms(r.starts_at) < to && ms(r.ends_at) > from;
 const intervals = id => (sample?.intervals.get(id) || []);
 const bookings = id => intervals(id).filter(r => ms(r.ends_at) > today());
 const fmtRange = (from, to) => display(from) + ' → ' + display(to);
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

 const canEnter = () => backend==='gizmo' && !!seat && fresh() && sample.instantLogin &&
  availability(seat, today(), today()+60*minute)==='free';

 function paint() {
  filter.hidden = backend === 'desk';
  filter.textContent = selected && valid(...selected) ? fmtRange(...selected) + ' · МСК' : 'Выбрать время';
  if (container.hidden) return;
  paintSlots();
  const h = fresh() && sample.hosts.get(seat);
  const occupied = !!seat && playing(seat);
  const next = fresh() && bookings(seat)[0];
  const messages = [];
  if (backend === 'drain') messages.push('Новые брони временно недоступны.');
  else if (!fresh()) messages.push(pending ? 'Проверяем расписание клуба…' : 'Расписание недоступно. Повторите проверку.');
  else if (seat) {
   if (occupied) messages.push('ПК занят. Забронировать его можно после освобождения.');
   if (next) {
    const since = ms(next.starts_at);
    if (!occupied && h?.status === 'free' && since > today()) messages.push('Свободен до ' + display(since) + '.');
    messages.push((since > today() ? 'Ближайшая бронь ' : 'Забронирован ') + fmtRange(since, ms(next.ends_at)) + '.');
   }
  }
  $('gizmo-info').textContent = messages.join(' ');
  const status = seat && availability(seat, start, end);
  const clash = fresh() && valid(start,end) && bookings(seat).find(r => matches(r,start,end));
  const canShorten = clash && valid(start,slotFloor(ms(clash.starts_at))) &&
   availability(seat,start,slotFloor(ms(clash.starts_at))) === 'free';
  $('gizmo-conflict').textContent = !seat || !fresh() || backend!=='gizmo' ? '' :
   occupied ? '' :
   !start || !end ? 'Выберите время начала и окончания.' :
   !valid(start,end) ? 'Выберите актуальный интервал.' :
   status === 'reserved' ? 'Часть выбранного времени забронирована.' :
   status !== 'free' ? 'ПК недоступен для брони.' : '';
  $('gizmo-shorten').hidden = !canShorten || backend!=='gizmo';
  if (canShorten) $('gizmo-shorten').textContent = 'До ' + display(slotFloor(ms(clash.starts_at))) + ' на этом ПК';
  $('gizmo-other').hidden = !seat || !valid(start,end) || !fresh() || status==='free' || backend!=='gizmo';
  $('gizmo-reset').hidden = !!seat || !selected;
  $('gizmo-instant').hidden = !canEnter();
  $('gizmo-instant').disabled = isBusy();
  const submit = $('gizmo-submit');
  $('gizmo-times').hidden = fresh() && occupied;
  submit.hidden = fresh() && occupied;
  submit.disabled = isBusy() || backend!=='gizmo' || (!fresh() ? !!pending : !valid(start,end) || !!seat && status!=='free');
  submit.textContent = !fresh() ? 'Обновить расписание' : !seat ? 'Показать свободные ПК' : 'Забронировать';
  for (const id of ['gizmo-from','gizmo-reset','gizmo-shorten','gizmo-other']) $(id).disabled = isBusy();
  $('gizmo-until').disabled = isBusy() || !start;
 }

 function paintSlots() {
  const hasSchedule = fresh();
  const occupiedIntervals = hasSchedule && seat ? bookings(seat) : [];
  const freeHosts = hasSchedule && !seat ? [...sample.hosts]
   .filter(([id, host]) => host.status === 'free' && !playing(id))
   .map(([id]) => bookings(id)) : [];
  let blockedSlots = false;
  for (const [id, choice] of [['gizmo-start',start],['gizmo-end',end]]) {
   const isStart = id === 'gizmo-start';
   $(isStart ? 'gizmo-from-value' : 'gizmo-until-value').textContent = choice ? clock.format(choice) : '';
   for (const button of $(id).querySelectorAll('button[data-time]')) {
    const time = Number(button.dataset.time);
    const from = isStart ? time : start, to = isStart ? time + slot : time;
    const overlaps = rows => rows.some(r => matches(r, from, to));
    const blocked = hasSchedule && (seat ? overlaps(occupiedIntervals) :
     freeHosts.length > 0 && freeHosts.every(overlaps));
    const chosen = time === choice;
    blockedSlots ||= blocked;
    button.classList.toggle('is-taken', blocked);
    button.classList.toggle('in-range', isStart && start < time && time < end && !blocked);
    button.setAttribute('aria-pressed', String(chosen));
    button.setAttribute('aria-label', display(time) + (blocked ? ', занято' : ''));
   }
  }
  $('gizmo-key').hidden = !blockedSlots;
 }

 function setOptions() {
  const now=today();
  const options = (el,first,last,empty) => {
   const key = first + ':' + last;
   if (el.dataset.options === key) return;
   el.dataset.options = key;
   const groups = new Map();
   for (let t=first; t && t<=last; t+=slot) {
    const label = date.format(t);
    groups.set(label, (groups.get(label) || '') +
     `<button type="button" data-time="${t}" aria-pressed="false"><b>${clock.format(t)}</b><small class="sr-repair">${label}</small></button>`);
   }
   el.innerHTML = [...groups].map(([label, slots]) => `<p class="gizmo-date">${label}</p><div class="gizmo-grid">${slots}</div>`).join('') ||
    '<p class="club-note">'+empty+'</p>';
  };
  options($('gizmo-start'),slotCeil(now+2*minute),now+day,'Время недоступно');
  options($('gizmo-end'),start ? start+slot : 0,start+360*minute,'Сначала выберите начало');
 }

 async function updateSchedule() {
  if (backend !== 'gizmo' || !profile || pending) return pending;
  const sent = performance.now();
  pending = call('native_schedule').then(data=>{
   const received = performance.now(), server = ms(data.server_time);
   if (backend !== 'gizmo' || !data.ready || !Number.isFinite(server) || !Number.isFinite(data.valid_for_ms)) {
    sample = null;return;
   }
   const intervals = new Map();
   const seen = new Set();
   for (const r of data.reservations) {
    const key = JSON.stringify([r.host_id,ms(r.starts_at),ms(r.ends_at)]);
    if (seen.has(key)) continue;
    seen.add(key);
    if (!intervals.has(r.host_id)) intervals.set(r.host_id,[]);
    intervals.get(r.host_id).push(r);
   }
   for (const rows of intervals.values()) rows.sort((a,b)=>ms(a.starts_at)-ms(b.starts_at));
   sample = {server:server + received - sent, received, expires:sent + Math.min(30000,data.valid_for_ms),
    intervals, hosts:new Map(data.hosts.map(h=>[h.host_id,h])),
    instantLogin:data.instant_login===true};
  }).catch(()=>{sample=null}).finally(()=>{
   pending=null;
   if (backend==='gizmo' && !container.hidden) setOptions();
   paint();
   renderHall();
  });
  paint();
  return pending;
 }

 function startPicking(id) {
  if (!profile || !tg?.initData) {toast('Сначала войди в аккаунт','err');return}
  if (isBusy()) return;
  seat = id;
  [start,end] = selected && valid(...selected) ? selected : [0,0];
  $('club-create').hidden = $('club-mine').hidden = true;
  $('club-pc').textContent = 'БРОНЬ';
  $('club-error').textContent = '';
  const [room, specs] = id ? describeSeat(id) : ['', ''];
  $('gizmo-seat').textContent = id ? hostName(id) : 'Когда играем?';
  $('gizmo-room').hidden = $('gizmo-specs').hidden = !id;
  $('gizmo-room').textContent = room;
  $('gizmo-specs').textContent = specs;
  container.hidden = false;
  setOptions();
  open(id && document.querySelector(`#floor-map [data-hid="${CSS.escape(id)}"]`));
  if (start) $('gizmo-start').querySelector('[data-time="'+start+'"]')?.scrollIntoView({block:'nearest'});
  paint();
  updateSchedule();
 }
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
  paint();
  renderHall();
  switchZone('all');
 };
 $('gizmo-other').onclick = showMap;
 $('gizmo-reset').onclick = () => {selected=null;sheet.close();paint();renderHall()};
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
  if (isBusy() || backend!=='gizmo') return;
  if (!fresh()) {await updateSchedule();return}
  if (!valid(start,end)) {setOptions();paint();return}
  if (!seat) {showMap();return}
  if (availability(seat,start,end)!=='free') {paint();return}
  const id = seat, key = JSON.stringify([profile.gizmo_user_id,id,start,end]);
  if (request?.key!==key) request={key,id:crypto.randomUUID()};
  setBusy(true);paint();$('club-error').textContent='';
  try {
   const booking={id:request.id,host_id:id,starts_at:new Date(start).toISOString(),ends_at:new Date(end).toISOString()};
   const result=await call('native_create',booking);
   request=null;
   await refresh();
   if (sheet.open) showMine({...booking,status:result.status});
   updateSchedule();
  } catch (error) {
   if (sheet.open) $('club-error').textContent=clubText(error.message)||'Не удалось отправить заявку. Проверьте «Мои брони».';
   await refresh();
   await updateSchedule();
  } finally {setBusy(false);paint()}
 };
 sheet.addEventListener('close',()=>{container.hidden=true});
 document.addEventListener('visibilitychange',()=>{
  if (!document.hidden && backend==='gizmo') {sample=null;paint();updateSchedule()}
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
  canFindAnother(from,to) {return backend==='gizmo' && valid(slotCeil(ms(from)),slotFloor(ms(to)))},
  findAnother(from,to) {
   [start,end]=[slotCeil(ms(from)),slotFloor(ms(to))];
   showMap();
   updateSchedule();
  },
  open: startPicking, hide:()=>{container.hidden=true},
  poll() {paint();if (backend==='gizmo') return updateSchedule()},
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
