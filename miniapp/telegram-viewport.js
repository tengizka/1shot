/* One entry path for Telegram, with no scroll-position hacks or window-wide gesture interception. */
window.configureTelegramViewport = (() => {
 const started = new WeakSet();
 const mobile = new Set(['ios','android','android_x']);
 const native = new Set([...mobile,'tdesktop','macos']);
 function setIfSupported(client,key,...args) {
  try {
   if (typeof client[key] !== 'function') return false;
   client[key](...args);
   return true;
  } catch {return false;}
 }
 return client => {
  if (!client || !client.initData || started.has(client)) return;
  started.add(client);
  const root = document.documentElement;
  const platform = String(client.platform||'').toLowerCase();
  root.classList.add('tg-mini-app');
  if (mobile.has(platform)) root.classList.add('tg-mobile');
  const fullscreenState = () => root.classList.toggle('tg-fullscreen',client.isFullscreen===true);
  const expand = () => {if (!client.isFullscreen && !client.isExpanded) setIfSupported(client,'expand');};
  const noSwipe = () => {if (mobile.has(platform)) setIfSupported(client,'disableVerticalSwipes');};
  const resume = () => {fullscreenState();expand();noSwipe();};
  const change = () => fullscreenState();
  const fail = () => {fullscreenState();expand();};
  setIfSupported(client,'onEvent','fullscreenChanged',change);
  setIfSupported(client,'onEvent','fullscreenFailed',fail);
  setIfSupported(client,'onEvent','activated',resume);
  setIfSupported(client,'onEvent','viewportChanged',e=>{if(e?.isStateStable){fullscreenState();expand();}});
  setIfSupported(client,'setHeaderColor','#000000');
  setIfSupported(client,'setBackgroundColor','#000000');
  setIfSupported(client,'enableClosingConfirmation');
  setIfSupported(client,'ready');
  resume();
  let fullscreen = false;
  try {fullscreen = native.has(platform) && client.isVersionAtLeast?.('8.0')===true;} catch {}
  if (fullscreen && !client.isFullscreen) setIfSupported(client,'requestFullscreen');
 };
})();
