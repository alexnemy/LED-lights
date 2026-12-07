'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const html = fs.readFileSync(require.resolve('../index.html'),'utf8');
const source = html.match(/<script>([\s\S]*?)<\/script>/)[1];
const helper = fs.readFileSync(require.resolve('../bluetooth.js'),'utf8');
const settle=()=>new Promise(resolve=>setImmediate(resolve));
function harness(t, {search='', session={}, saved={}, requestDevice, getDevices, fetch:fetchOverride}={}) {
  const elements=new Map(), writes=[], requests=[], redirects=[], chooserCalls=[];
  const windowEvents={},documentEvents={};
  const listen=(events,type,listener)=>(events[type]??=[]).push(listener);
  const dispatch=(events,type,event={})=>{for(const listener of events[type]||[])listener(event);};
  const storage = (seed={}) => {const data=new Map(Object.entries(seed));return {getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,String(v)),removeItem:k=>data.delete(k)};};
  const element = id => {
    if(!elements.has(id))elements.set(id,{value:'',checked:false,disabled:false,textContent:'',style:{},classList:{toggle(){}},
      attributes:{},setAttribute(k,v){this.attributes[k]=v;},getAttribute(k){return this.attributes[k];},toggleAttribute(k,force){if(force)this.setAttribute(k,'');else this.removeAttribute(k);},removeAttribute(k){delete this.attributes[k];delete this[k];},focus(){this.focused=true;},showModal(){this.open=true;},close(){this.open=false;this.onclose?.();},
      children:[],replaceChildren(){this.children=[];this.value='';},append(opt){this.children.push(opt);},select(){}});
    return elements.get(id);
  };
  const c={uuid:'0000ffe1-0000-1000-8000-00805f9b34fb',properties:{writeWithoutResponse:true},async writeValueWithoutResponse(frame){writes.push([...frame]);}};
  const listeners=new Set();
  const device={id:'mock',name:'AP-mock',addEventListener:(n,f)=>listeners.add(f),removeEventListener:(n,f)=>listeners.delete(f),
    gatt:{connected:false,async connect(){this.connected=true;return this;},disconnect(){this.connected=false;for(const f of listeners)f();},
      async getPrimaryServices(){return [{uuid:'0000ffe0-0000-1000-8000-00805f9b34fb',async getCharacteristics(){return [c];}}];},
      async getPrimaryService(){return {uuid:'0000ffe0-0000-1000-8000-00805f9b34fb',async getCharacteristic(){return c;}};}}};
  const sandbox={console,DOMException,URLSearchParams,URL,TextEncoder,Uint8Array,Date,Math,performance:{now:()=>Date.now()},crypto:globalThis.crypto,
    btoa:s=>Buffer.from(s,'binary').toString('base64'),setTimeout,clearTimeout,
    addEventListener:(type,listener)=>listen(windowEvents,type,listener),
    document:{getElementById:element,createElement:()=>({}),querySelectorAll:()=>[],addEventListener:(type,listener)=>listen(documentEvents,type,listener),hidden:false},
    localStorage:storage(saved),sessionStorage:storage(session),
    navigator:{bluetooth:{requestDevice:(...args)=>{chooserCalls.push(args);return requestDevice?requestDevice(...args):Promise.resolve(device);},...(getDevices?{getDevices:()=>getDevices(device)}:{})}},
    location:{origin:'https://cosmic-snickerdoodle-3a661b.netlify.app',pathname:'/',protocol:'https:',search,assign:url=>redirects.push(url)},
    history:{replaceState(){}},
    fetch:fetchOverride|| (async(url,options)=>{requests.push({url,options});return {ok:true,status:204,headers:{get:()=>null}};})};
  const context=vm.createContext(sandbox);
  vm.runInContext(helper,context);vm.runInContext(source,context);
  const run=code=>vm.runInContext(code,context);
  run('bluetooth.writeGap=0');
  t.after(()=>run("$('nowPlayingView').close();btDisconnect()"));
  return {context,run,element,writes,requests,redirects,device,c,chooserCalls,
    dispatchWindow:(type,event)=>dispatch(windowEvents,type,event),dispatchDocument:(type,event)=>dispatch(documentEvents,type,event),
    async connect(){await run('pickBluetooth()');}};
}

test('production scripts parse and page loads with the same HTTPS redirect and configurable Client ID', t=>{
  const h=harness(t);
  assert.equal(h.element('redirect').value,'https://cosmic-snickerdoodle-3a661b.netlify.app/');
  assert.equal(h.element('clientId').value,'');
  assert.equal(h.element('testBtn').disabled,true);
});

test('RGB tests and brightness still use original color frame with RGB scaling', async t=>{
  const h=harness(t);await h.connect();
  await h.run('testColor(255,0,0)');
  assert.deepEqual(h.writes[0],[0x78,255,0,0,0,0xf0,0xee]);
  h.run('setLedBrightness(50); clearTimeout(brightnessTimer); brightnessTimer=null');
  await h.run('testColor(0,255,0)');
  await h.run('testColor(0,0,255)');
  assert.deepEqual(h.writes.slice(-2),[[0x78,0,128,0,0,0xf0,0xee],[0x78,0,0,128,0,0xf0,0xee]]);
  assert.equal(h.context.localStorage.getItem('albumglow_brightness'),'50');
});

test('power defaults to on and restores the last successful command after reconnect and reload', async t=>{
  const key='albumglow_power_v1:mock';
  const h=harness(t), power=h.element('ledPowerBtn');
  assert.equal(power.disabled,true);
  await h.connect();
  assert.equal(power.disabled,false);
  assert.equal(power.textContent,'Turn LEDs off');
  assert.deepEqual(h.writes,[]);

  await power.onclick();
  assert.deepEqual(h.writes,[[0xcc,0x24,0x33]]);
  assert.equal(power.textContent,'Turn LEDs on');
  assert.equal(h.context.localStorage.getItem(key),'off');
  h.device.gatt.disconnect();
  assert.equal(power.disabled,true);
  await h.run('clearTimeout(bluetooth.session.retryTimer);bluetooth.session.retryTimer=null;bluetooth.connect(bluetooth.session)');
  assert.equal(power.disabled,false);
  assert.equal(power.textContent,'Turn LEDs on');
  assert.equal(h.writes.length,1);

  const saved={[key]:h.context.localStorage.getItem(key)};
  const reloaded=harness(t,{saved});
  await reloaded.connect();
  assert.equal(reloaded.element('ledPowerBtn').textContent,'Turn LEDs on');
  await reloaded.run('sendLedRgb(255,0,0)');
  assert.deepEqual(reloaded.writes,[]);
  await reloaded.element('ledPowerBtn').onclick();
  assert.deepEqual(reloaded.writes,[[0xcc,0x23,0x33],[0x78,255,0,0,0,0xf0,0xee]]);
  assert.equal(reloaded.context.localStorage.getItem(key),'on');

  const other=harness(t,{saved});
  other.device.id='another-controller';
  await other.connect();
  assert.equal(other.element('ledPowerBtn').textContent,'Turn LEDs off');
  assert.deepEqual(other.writes,[]);
});

test('a failed LED power write leaves the last saved power state intact', async t=>{
  const key='albumglow_power_v1:mock';
  const h=harness(t,{saved:{[key]:'off'}});
  await h.connect();
  h.run('bluetooth.write=async()=>{throw Error("write failed")}');
  await h.element('ledPowerBtn').onclick();
  assert.equal(h.context.localStorage.getItem(key),'off');
  assert.equal(h.element('ledPowerBtn').textContent,'Turn LEDs on');
  assert.match(h.element('alert').textContent,/write failed/);
});

test('power preserves original unverified bytes; colors stay suppressed while off and restore on power on', async t=>{
  const h=harness(t);await h.connect();await h.run('testColor(255,0,0)');
  await h.run('setLedPower(false)');
  assert.deepEqual(h.writes.at(-1),[0xcc,0x24,0x33]);
  const count=h.writes.length;await h.run('sendLedRgb(0,0,255)');assert.equal(h.writes.length,count);
  await h.run('setLedPower(true)');
  assert.deepEqual(h.writes.slice(-2),[[0xcc,0x23,0x33],[0x78,0,0,255,0,0xf0,0xee]]);
  assert.equal(h.element('ledControlsStatus').textContent,'');
  assert.match(h.element('log').textContent,/LED power ON command sent/);
  assert.match(h.element('log').textContent,/LED power OFF command sent/);
});

test('a power-off intent cancels queued old colors rather than relighting the strip', async t=>{
  const h=harness(t);await h.connect();
  let finish;h.c.writeValueWithoutResponse=frame=>{h.writes.push([...frame]);return new Promise(resolve=>{finish=resolve;});};
  const first=assert.rejects(h.run('sendLedRgb(255,0,0)'),{name:'AbortError'});await settle();
  const old=h.run('sendLedRgb(0,255,0)');const cancelled=assert.rejects(old,{name:'AbortError'});
  const off=h.run('setLedPower(false)');
  finish();await first;await cancelled;await settle();finish();await off;
  assert.deepEqual(h.writes,[[0x78,255,0,0,0,0xf0,0xee],[0xcc,0x24,0x33]]);
});

test('selecting any characteristic clears optional verification and stops sync', async t=>{
  const h=harness(t);await h.connect();await h.run('testColor(255,0,0)');
  h.element('confirmed').checked=true;h.element('confirmed').onchange();
  assert.ok(h.context.localStorage.getItem('albumglow_ble_endpoint_v1'));
  h.run('spotifyToken={access:"mock",expires:Date.now()+100000};startSync()');
  h.element('characteristic').value='0';h.element('characteristic').onchange();
  assert.equal(h.element('confirmed').checked,false);assert.equal(h.run('syncing'),false);
});

test('Spotify PKCE authorization keeps exact production redirect, scope, S256 and state', async t=>{
  const h=harness(t);h.element('clientId').value='a'.repeat(32);
  await h.run('spotifyConnect()');
  const url=new URL(h.redirects[0]);
  assert.equal(url.origin,'https://accounts.spotify.com');
  assert.equal(url.searchParams.get('redirect_uri'),'https://cosmic-snickerdoodle-3a661b.netlify.app/');
  assert.equal(url.searchParams.get('code_challenge_method'),'S256');
  assert.equal(url.searchParams.get('response_type'),'code');
  assert.equal(url.searchParams.get('scope'),'user-read-currently-playing user-read-playback-state');
  assert.equal(url.searchParams.get('state'),h.context.sessionStorage.getItem('ag_state'));
  assert.ok(h.context.sessionStorage.getItem('ag_verifier').length>=43);
});

test('Spotify refresh retains refresh token without putting tokens in logs', async t=>{
  const h=harness(t);h.element('clientId').value='a'.repeat(32);
  h.context.fetch=async(url,options)=>{
    h.requests.push({url,options});return {ok:true,json:async()=>({access_token:'sensitive-new-access',expires_in:3600})};};
  h.run('spotifyToken={access:"expired",refresh:"sensitive-refresh",expires:0}');
  assert.equal(await h.run('spotifyAccess()'),'sensitive-new-access');
  const body=h.requests[0].options.body;
  assert.equal(body.get('grant_type'),'refresh_token');assert.equal(body.get('refresh_token'),'sensitive-refresh');
  assert.equal(h.run('spotifyToken.refresh'),'sensitive-refresh');
  assert.doesNotMatch(h.element('log').textContent,/sensitive-/);
});

test('HTTP 429 respects Retry-After, and overlapping playback polls stay suppressed', async t=>{
  const h=harness(t);h.run('spotifyToken={access:"mock",expires:Date.now()+100000}');
  let finish;h.context.fetch=()=>new Promise(resolve=>{finish=resolve;});
  const first=h.run('checkSpotify()');await settle();await h.run('checkSpotify()');
  finish({ok:false,status:429,headers:{get:()=> '7'}});await first;
  assert.ok(h.run('rateLimitUntil-Date.now()')>=7000);
  assert.match(h.element('syncStatus').textContent,/Waiting 7s/);
  let count=0;h.context.fetch=async()=>{count++;};await h.run('checkSpotify()');assert.equal(count,0);
  h.run('rateLimitUntil=Date.now()-1');
  h.context.fetch=async()=>({ok:true,status:204});
  await h.run('checkSpotify()');
  assert.equal(h.run('rateLimitCount'),0);
  assert.equal(h.element('syncStatus').textContent,'No active Spotify playback');
  h.context.fetch=async()=>({ok:true,status:200,json:async()=>({})});
  await h.run('checkSpotify()');
  assert.equal(h.element('syncStatus').textContent,'No active Spotify track');
});

test('Spotify cooldown survives reload even when sync changes during the limited request', async t=>{
  t.mock.timers.enable({apis:['setTimeout','Date'],now:0});
  const first=harness(t,{saved:savedSpotify()});
  let respond;
  first.context.fetch=()=>new Promise(resolve=>{respond=resolve;});
  const pending=first.run('checkSpotify()');
  await settle();
  first.run('stopSync()');
  respond({status:429,headers:{get:()=> '7'}});
  await pending;

  const key='albumglow_spotify_cooldown_until';
  const deadline=first.context.localStorage.getItem(key);
  assert.equal(deadline,'7500');
  const reloaded=harness(t,{saved:{...savedSpotify(),[key]:deadline}});
  reloaded.element('nowPlayingBtn').onclick();
  t.mock.timers.tick(7499);
  await settle();
  assert.equal(reloaded.requests.length,0);
  t.mock.timers.tick(1);
  await settle();
  assert.equal(reloaded.requests.length,1);
  assert.equal(reloaded.context.localStorage.getItem(key),null);
});

test('disconnect clears page references but preserves automatic sync intent until user stops', async t=>{
  const h=harness(t);await h.connect();
  h.run('syncing=true');h.device.gatt.disconnect();
  assert.equal(h.run('char'),null);assert.equal(h.element('characteristic').children.length,0);
  assert.equal(h.run('syncing'),true);assert.equal(h.element('testBtn').disabled,true);
  h.run('btDisconnect()');assert.equal(h.run('syncing'),false);
});

test('playback fetched for an old Bluetooth session is ignored after a disconnect', async t=>{
  const h=harness(t);await h.connect();h.run('syncing=true;spotifyToken={access:"mock",expires:Date.now()+100000}');
  let finish;h.context.fetch=()=>new Promise(resolve=>{finish=resolve;});
  const poll=h.run('checkSpotify()');await settle();h.device.gatt.disconnect();
  finish({ok:true,status:200,headers:{get:()=>null},json:async()=>({item:{name:'Stale',album:{id:'stale'}}})});await poll;
  assert.notEqual(h.element('song').textContent,'Stale');assert.equal(h.writes.length,0);
});

test('vivid color mode preserves saturated red behavior and can be disabled', t=>{
  const h=harness(t), original=harness(t,{saved:{albumglow_vivid:'false'}});
  const vivid=Array.from(h.run('vividColor([232,40,56])'));assert.deepEqual(vivid,[232,0,0]);
  assert.deepEqual(Array.from(original.run('vividColor([232,40,56])')),[232,40,56]);
});


test('recovery resumes an enabled sync without reopening the device chooser', async t=>{
  let choosers=0;
  const h=harness(t);const original=h.context.navigator.bluetooth.requestDevice;
  h.context.navigator.bluetooth.requestDevice=async()=>{choosers++;return original();};
  await h.connect();await h.run('testColor(255,0,0)');
  h.element('confirmed').checked=true;h.element('confirmed').onchange();
  h.run('spotifyToken={access:"mock",expires:Date.now()+100000};startSync();clearTimeout(syncTimer);syncTimer=null');
  h.device.gatt.disconnect();
  await h.run('clearTimeout(bluetooth.session.retryTimer);bluetooth.session.retryTimer=null;bluetooth.connect(bluetooth.session)');
  await new Promise(resolve=>setTimeout(resolve,10));
  assert.equal(choosers,1);assert.equal(h.run('syncing'),true);
  assert.ok(h.requests.some(r=>r.url.includes('currently-playing')));
});

test('Disconnect while the chooser is open prevents its late result reconnecting', async t=>{
  let finish;const h=harness(t,{requestDevice:()=>new Promise(resolve=>{finish=resolve;})});
  const pick=h.run('pickBluetooth()');h.run('btDisconnect()');finish(h.device);await pick;
  assert.equal(h.device.gatt.connected,false);assert.equal(h.run('bluetooth.session'),null);
});

const savedSpotify=()=>({albumglow_client:'a'.repeat(32),albumglow_tokens:JSON.stringify({access:'mock',expires:Date.now()+100000})});

test('one-click startup reconnects previously permitted lights and starts sync without color confirmation', async t=>{
  const h=harness(t,{saved:{...savedSpotify(),albumglow_device:'mock'},getDevices:device=>Promise.resolve([device])});
  await settle();await h.run('startAlbumGlow()');
  assert.equal(h.chooserCalls.length,0);assert.equal(h.device.gatt.connected,true);
  assert.equal(h.run('syncing'),true);assert.equal(h.element('confirmed').checked,false);
  assert.equal(h.element('settingsDialog').open,undefined);
  assert.equal(h.element('startupBtn').disabled,false);
  await new Promise(resolve=>setTimeout(resolve,10));assert.equal(h.requests.length,1);
});

test('Start Album Glow turns remembered-off lights on before Spotify checks playback', async t=>{
  const h=harness(t,{saved:{...savedSpotify(),'albumglow_power_v1:mock':'off'}});
  let finishPower;
  h.c.writeValueWithoutResponse=frame=>{
    h.writes.push([...frame]);
    return new Promise(resolve=>{finishPower=resolve;});
  };
  const startup=h.element('startupBtn').onclick();
  await settle();
  assert.deepEqual(h.writes,[[0xcc,0x23,0x33]]);
  assert.equal(h.run('syncing'),false);
  assert.equal(h.requests.length,0);
  finishPower();
  await startup;
  assert.equal(h.run('syncing'),true);
  assert.equal(h.element('ledPowerBtn').textContent,'Turn LEDs off');
  assert.equal(h.context.localStorage.getItem('albumglow_power_v1:mock'),'on');
});

test('a failed startup power command keeps sync stopped and leaves Start available', async t=>{
  const h=harness(t,{saved:savedSpotify()});
  h.c.writeValueWithoutResponse=async()=>{throw Error('power write failed');};
  await h.element('startupBtn').onclick();
  assert.equal(h.run('syncing'),false);
  assert.equal(h.element('startupBtn').disabled,false);
  assert.match(h.element('startupStatus').textContent,/Click Start Album Glow to retry/);
  assert.match(h.element('alert').textContent,/power write failed/);
});

test('startup uses the chooser immediately when saved-device support is absent', async t=>{
  const h=harness(t,{saved:savedSpotify()});
  const startup=h.run('startAlbumGlow()');
  assert.equal(h.chooserCalls.length,1); // Called before the async function yields.
  await startup;assert.equal(h.run('syncing'),true);
});

test('revoked saved-device access falls back to a chooser from the next user click', async t=>{
  const h=harness(t,{saved:{...savedSpotify(),albumglow_device:'mock'},getDevices:()=>Promise.reject(new Error('not allowed'))});
  await settle();await h.run('startAlbumGlow()');
  assert.equal(h.chooserCalls.length,1);assert.equal(h.run('syncing'),true);
});

test('missing Spotify setup opens Settings without a Bluetooth chooser or OAuth redirect', async t=>{
  const h=harness(t);await h.run('startAlbumGlow()');
  assert.equal(h.element('settingsDialog').open,true);assert.equal(h.element('spotifySetup').open,true);assert.equal(h.element('clientId').focused,true);
  assert.equal(h.chooserCalls.length,0);assert.equal(h.redirects.length,0);
  assert.equal(h.device.gatt.connected,false);
});

test('Client ID and custom service save once; invalid ID does not replace an existing saved ID', t=>{
  const h=harness(t,{saved:{albumglow_client:'b'.repeat(32)}});
  assert.equal(h.element('clientId').value,'b'.repeat(32));
  h.element('clientId').value='c'.repeat(32);h.element('customService').value='ffd5';h.run('saveSettings()');
  assert.equal(h.context.localStorage.getItem('albumglow_client'),'c'.repeat(32));
  assert.equal(h.context.localStorage.getItem('albumglow_custom_service'),'ffd5');
  h.element('clientId').value='invalid';h.run('saveSettings()');
  assert.equal(h.context.localStorage.getItem('albumglow_client'),'c'.repeat(32));
  assert.match(h.element('settingsStatus').textContent,/32-character/);
});

test('first-time startup signs into Spotify before attempting Bluetooth and keeps exact redirect', async t=>{
  const h=harness(t,{saved:{albumglow_client:'a'.repeat(32)}});await h.run('startAlbumGlow()');
  assert.equal(h.chooserCalls.length,0);assert.equal(h.redirects.length,1);
  assert.equal(new URL(h.redirects[0]).searchParams.get('redirect_uri'),'https://cosmic-snickerdoodle-3a661b.netlify.app/');
  assert.equal(h.context.sessionStorage.getItem('ag_start_after_login'),'1');
});

test('OAuth startup callback stores tokens and offers a user-gesture continuation without a chooser', async t=>{
  const h=harness(t,{saved:{albumglow_client:'a'.repeat(32)},search:'?code=callback-code&state=state123',
    session:{ag_verifier:'test-verifier',ag_state:'state123',ag_start_after_login:'1'},
    fetch:async()=>({ok:true,json:async()=>({access_token:'test-access',refresh_token:'test-refresh',expires_in:3600})})});
  await settle();assert.equal(h.run('spotifyToken.access'),'test-access');
  assert.match(h.element('startupStatus').textContent,/Click Start Album Glow/);
  assert.equal(h.context.sessionStorage.getItem('ag_start_after_login'),null);
  assert.equal(h.chooserCalls.length,0);
});

test('duplicate startup clicks issue only one chooser', async t=>{
  let finish;const h=harness(t,{saved:savedSpotify(),requestDevice:()=>new Promise(resolve=>{finish=resolve;})});
  const first=h.run('startAlbumGlow()');await h.run('startAlbumGlow()');
  assert.equal(h.chooserCalls.length,1);finish(h.device);await first;
  assert.equal(h.run('syncing'),true);
});

test('cancelled chooser releases startup button and does not connect or sync', async t=>{
  const h=harness(t,{saved:savedSpotify(),requestDevice:async()=>{throw new DOMException('cancelled','NotFoundError');}});
  await h.run('startAlbumGlow()');
  assert.equal(h.element('startupBtn').disabled,false);assert.equal(h.run('startupRequest'),null);
  assert.equal(h.run('syncing'),false);assert.equal(h.device.gatt.connected,false);
});

test('startup resumes after an automatic connection retry, without a second click', async t=>{
  const h=harness(t,{saved:savedSpotify()});const connect=h.device.gatt.connect;let attempts=0;
  h.device.gatt.connect=async function(){if(++attempts===1)throw new DOMException('lost','NetworkError');return connect.call(this);};
  await h.run('startAlbumGlow()');assert.equal(h.run('syncing'),false);
  assert.equal(h.element('startupBtn').disabled,true);
  await h.run('clearTimeout(bluetooth.session.retryTimer);bluetooth.session.retryTimer=null;bluetooth.connect(bluetooth.session)');
  await h.run('startupRequest?.completion');
  assert.equal(h.run('syncing'),true);assert.equal(h.element('startupBtn').disabled,false);
  assert.equal(h.chooserCalls.length,1);
});

test('Cancelling sync during pending startup prevents a late chooser result from starting it', async t=>{
  let finish;const h=harness(t,{saved:savedSpotify(),requestDevice:()=>new Promise(resolve=>{finish=resolve;})});
  const startup=h.run('startAlbumGlow()');h.run('stopSync()');finish(h.device);await startup;
  assert.equal(h.run('syncing'),false);assert.equal(h.run('startupRequest'),null);
});

test('manual hex colors send exact RGB without Spotify, even when vivid mode is enabled', async t=>{
  const h=harness(t);await h.connect();
  await h.run('applyManualColor("#E82838")');
  assert.deepEqual(h.writes.at(-1),[0x78,232,40,56,0,0xf0,0xee]);
  assert.equal(h.run('syncing'),false);assert.equal(h.requests.length,0);
  assert.equal(h.context.localStorage.getItem('albumglow_manual_color'),'#E82838');
});

test('manual color cancels a pending startup and is applied when Bluetooth becomes ready', async t=>{
  let finish;const h=harness(t,{saved:savedSpotify(),requestDevice:()=>new Promise(resolve=>{finish=resolve;})});
  const startup=h.run('startAlbumGlow()');await h.run('applyManualColor("#0000FF")');finish(h.device);await startup;await settle();
  assert.equal(h.run('syncing'),false);assert.equal(h.requests.length,0);
  assert.deepEqual(h.writes.at(-1),[0x78,0,0,255,0,0xf0,0xee]);
});

test('manual shorthand hex honors saved brightness and pauses Spotify', async t=>{
  const h=harness(t,{saved:{...savedSpotify(),albumglow_brightness:'50'}});await h.connect();
  h.run('startSync()');await h.run('applyManualColor("0f8")');
  assert.equal(h.run('syncing'),false);assert.equal(h.run('syncTimer'),null);
  assert.deepEqual(h.writes.at(-1),[0x78,0,128,68,0,0xf0,0xee]);
  assert.equal(h.element('manualHex').value,'#00FF88');
});

test('invalid hex does not send a command or stop an active Spotify sync', async t=>{
  const h=harness(t,{saved:savedSpotify()});await h.connect();h.run('startSync()');
  await h.run('applyManualColor("#GG0000")');
  assert.equal(h.run('syncing'),true);assert.equal(h.writes.length,0);
  assert.equal(h.element('manualHex').getAttribute('aria-invalid'),'true');
});

test('picker edits update LEDs without an Apply button and keep the hex field in sync', async t=>{
  const h=harness(t);await h.connect();
  h.element('manualPicker').oninput({target:{value:'#124578'}});
  assert.equal(h.element('manualHex').value,'#124578');
  await h.run('flushManualColorInput()');
  assert.deepEqual(h.writes.at(-1),[0x78,18,69,120,0,0xf0,0xee]);
});

test('manual color selected while off is restored on power-on without a Spotify request', async t=>{
  const h=harness(t);await h.connect();await h.run('setLedPower(false)');const count=h.writes.length;
  await h.run('applyManualColor("#112233")');assert.equal(h.writes.length,count);
  assert.match(h.element('manualStatus').textContent,/saved for when/);
  await h.run('setLedPower(true)');
  assert.deepEqual(h.writes.at(-1),[0x78,17,34,51,0,0xf0,0xee]);assert.equal(h.requests.length,0);
});

test('manual color can be picked before connecting Bluetooth and applies on connection', async t=>{
  const h=harness(t);await h.run('applyManualColor("#FFCC88")');
  assert.equal(h.writes.length,0);assert.match(h.element('manualStatus').textContent,/connect Bluetooth/);
  await h.connect();await settle();
  assert.deepEqual(h.writes.at(-1),[0x78,255,204,136,0,0xf0,0xee]);
});

test('manual mode ignores stale Spotify playback response and prevents LED override', async t=>{
  const h=harness(t,{saved:savedSpotify()});await h.connect();h.run('syncing=true');
  let finish;h.context.fetch=()=>new Promise(resolve=>{finish=resolve;});
  const poll=h.run('checkSpotify()');await settle();await h.run('applyManualColor("#0000FF")');
  finish({status:204,ok:true,headers:{get:()=>null}});await poll;
  assert.equal(h.element('syncStatus').textContent,'');
  assert.equal(h.element('startupStatus').textContent,'');
  assert.deepEqual(h.writes,[[0x78,0,0,255,0,0xf0,0xee]]);
});

test('manual mode cancels an already queued Spotify color', async t=>{
  const h=harness(t,{saved:savedSpotify()});await h.connect();h.run('syncing=true');
  let release;h.c.writeValueWithoutResponse=frame=>{h.writes.push([...frame]);return new Promise(resolve=>{release=resolve;});};
  const first=h.run('bluetooth.write(new Uint8Array([1]))');await settle();
  const old=h.run('sendLedRgb(255,0,0,{valid:()=>syncing})');const cancelled=assert.rejects(old,{name:'AbortError'});
  const manual=h.run('applyManualColor("#00FF00")');release();await first;await cancelled;await settle();release();await manual;
  assert.deepEqual(h.writes,[[1],[0x78,0,255,0,0,0xf0,0xee]]);
});

test('resume Spotify after a manual color starts a fresh album update without mandatory testing', async t=>{
  const h=harness(t,{saved:savedSpotify()});await h.connect();await h.run('applyManualColor("#FF0000")');
  h.run('currentAlbum="old";startSync()');
  assert.equal(h.run('syncing'),true);assert.equal(h.run('currentAlbum'),'');
  assert.equal(h.run('manualRequested'),false);assert.equal(h.element('confirmed').checked,false);
});

test('song-row Spotify sync toggle follows connection, manual mode, and pause/resume', async t=>{
  fakeTime(t);
  const h=harness(t,{saved:savedSpotify()});
  const button=h.element('spotifySyncToggle');
  assert.equal(button.disabled,true);
  await h.connect();
  assert.equal(button.disabled,false);
  assert.equal(button.textContent,'Resume Spotify sync');

  button.onclick();
  assert.equal(h.run('syncing'),true);
  assert.equal(button.textContent,'Pause Spotify sync');
  button.onclick();
  assert.equal(h.run('syncing'),false);
  assert.equal(h.run('syncTimer'),null);
  assert.equal(h.device.gatt.connected,true);
  assert.equal(button.textContent,'Resume Spotify sync');

  h.run('startSync()');
  await h.run('applyManualColor("#FF0000")');
  assert.equal(button.textContent,'Resume Spotify sync');
  button.onclick();
  assert.equal(h.run('syncing'),true);
  h.element('logoutSpotifyBtn').onclick();
  assert.equal(button.textContent,'Resume Spotify sync');
  assert.equal(button.disabled,true);
});

test('retry exhaustion releases one-click startup rather than leaving its button stuck', async t=>{
  const h=harness(t,{saved:savedSpotify()});
  h.device.gatt.connect=async()=>{throw new DOMException('not available','NetworkError');};
  await h.run('startAlbumGlow()');
  await h.run('clearTimeout(bluetooth.session.retryTimer);bluetooth.session.retryTimer=null;bluetooth.session.attempts=4;bluetooth.connect(bluetooth.session)');
  assert.equal(h.element('startupBtn').disabled,false);assert.equal(h.run('startupRequest'),null);
  assert.equal(h.run('syncing'),false);assert.match(h.element('startupStatus').textContent,/Automatic retries stopped/);
});

function mockGovee(h, spotify){
  const commands=[];
  h.context.fetch=async(url,options)=>{
    if(url!=='/api/govee')return spotify(url);
    if(options.method==='POST'){
      commands.push(JSON.parse(options.body));
      return {ok:true,json:async()=>({ok:true})};
    }
    return {ok:true,json:async()=>({name:'Ceiling',brightness:{min:1,max:100},temperature:{min:2700,max:6500}})};
  };
  return commands;
}

test('local ceiling control uses its own key and falls back to the cloud when unavailable', async t=>{
  const h=harness(t);
  h.context.AbortSignal=AbortSignal;
  const calls=[];
  const localKey='local-test-key'.repeat(3);
  let localOnline=true;
  h.context.fetch=async(url,options)=>{
    calls.push([url,options.headers.Authorization]);
    if(url.startsWith('http://127.0.0.1')){
      if(!localOnline)throw new TypeError('Failed to fetch');
      return {ok:true,json:async()=>({ok:true})};
    }
    return {ok:true,json:async()=>({name:'Ceiling',brightness:{min:1,max:100},temperature:{min:2700,max:6500}})};
  };
  await h.run('connectGovee("cloud-pairing")');
  h.element('ceilingLocalKey').value=localKey;
  await h.element('ceilingLocalConnect').onclick();
  assert.equal(h.context.localStorage.getItem('albumglow_ceiling_local_key'),localKey);
  h.run('selectLightTarget("govee")');
  await h.run('applyManualColor("#0000FF")');
  await settle();
  localOnline=false;
  await h.run('applyManualColor("#FF0000")');
  await settle();
  assert.deepEqual(calls,[
    ['/api/govee','Bearer cloud-pairing'],
    ...Array.from({length:3},()=>['http://127.0.0.1:18741/ceiling-light','Bearer '+localKey]),
    ['/api/govee','Bearer cloud-pairing']
  ]);
  h.element('ceilingLocalDisable').onclick();
  assert.equal(h.context.localStorage.getItem('albumglow_ceiling_local_key'),null);
});

test('an obsolete local color cannot fall back to the cloud after unsyncing', async t=>{
  const h=harness(t,{saved:{albumglow_ceiling_local_key:'test-local-key'}});
  h.context.AbortSignal=AbortSignal;
  const commands=[];
  let failLocal;
  h.context.fetch=async(url,options)=>{
    if(url.startsWith('http://127.0.0.1'))return new Promise((_,reject)=>{failLocal=reject});
    if(options.method==='POST')commands.push(JSON.parse(options.body));
    return {ok:true,json:async()=>({name:'Ceiling',brightness:{min:1,max:100},temperature:{min:2700,max:6500}})};
  };
  await h.run('connectGovee("cloud-pairing")');
  h.run('selectLightTarget("govee")');
  await h.run('applyManualColor("#0000FF")');
  h.element('goveeSyncToggle').onclick();
  failLocal(new TypeError('Failed to fetch'));
  await settle();
  assert.deepEqual(commands,[{on:true,mode:'white',value:4000,brightness:100}]);
});

test('manual colors support Apollo, Govee or both and send only changed Govee settings', async t=>{
  const h=harness(t);
  await h.connect();
  const commands=mockGovee(h,()=>assert.fail('Manual colors must not check Spotify'));
  await h.run('connectGovee("test-pairing")');
  assert.equal(h.element('lightTargets').hidden,false);
  assert.equal(h.element('apolloControls').hidden,false);
  assert.equal(h.element('goveeControls').hidden,true);
  assert.equal(h.element('apolloBrightnessLabel').textContent,'Brightness');
  assert.equal(h.element('lightsHeading').textContent,'LED lights');
  await h.run('applyManualColor("#ff0000")');
  assert.equal(h.writes.length,1);
  assert.deepEqual(commands,[]);
  h.element('singleLight').onchange({target:{value:'both'}});
  assert.equal(h.element('apolloControls').hidden,false);
  assert.equal(h.element('goveeControls').hidden,false);
  assert.equal(h.element('apolloBrightnessLabel').textContent,'LED Lights brightness');
  assert.equal(h.element('lightsHeading').textContent,'Lights');
  await h.run('applyManualColor("#00ff00")');
  await settle();
  assert.equal(h.writes.length,2);
  assert.deepEqual(commands,[{on:true,mode:'color',value:0x00ff00,brightness:100}]);
  h.element('singleLight').onchange({target:{value:'govee'}});
  assert.equal(h.element('apolloControls').hidden,true);
  assert.equal(h.element('lightsHeading').textContent,'Ceiling Light');
  assert.equal(h.element('goveeControls').hidden,false);
  await h.run('applyManualColor("#0000ff")');
  await h.run('applyManualColor("#0000ff")');
  await settle();
  assert.equal(h.writes.length,2);
  assert.deepEqual(commands[1],{mode:'color',value:0x0000ff});
  assert.equal(commands.length,2);
  await h.run('applyManualColor("#000000")');
  assert.equal(commands.length,2);
  assert.match(h.element('goveeStatus').textContent,/non-black/);
  h.element('goveeBrightness').onchange({target:{value:'5'}});
  await settle();
  assert.deepEqual(commands[2],{brightness:5});
  h.element('goveeDisconnect').onclick();
  assert.equal(h.element('lightTargets').hidden,true);
  assert.equal(h.element('apolloControls').hidden,false);
  assert.equal(h.element('goveeControls').hidden,true);
  await h.run('applyManualColor("#ff0000")');
  assert.equal(h.writes.length,3);
  assert.equal(commands.length,3);
});

test('manual selections leave white mode intact until Govee colors are resumed', async t=>{
  const h=harness(t);
  const commands=mockGovee(h,()=>assert.fail('Manual colors must not check Spotify'));
  await h.run('connectGovee("test-pairing");');
  h.run('selectLightTarget("govee")');
  const toggle=h.element('goveeSyncToggle');
  assert.equal(toggle.textContent,'Unsync Ceiling Light');
  toggle.onclick();
  assert.equal(toggle.textContent,'Sync Ceiling Light');
  await settle();
  await h.run('applyManualColor("#0000ff")');
  assert.equal(commands.length,1);
  h.element('goveeSyncToggle').onclick();
  await settle();
  assert.deepEqual(commands[1],{on:true,mode:'color',value:0x0000ff});
  assert.equal(toggle.textContent,'Unsync Ceiling Light');
  assert.equal(h.element('goveeStatus').textContent,'');
});

test('the Both Lights button powers the LEDs and switches the ceiling light between color and white', async t=>{
  const h=harness(t);
  const commands=mockGovee(h,()=>assert.fail('Manual controls must not check Spotify'));
  await h.run('connectGovee("test-pairing")');
  await h.connect();
  h.run('selectLightTarget("govee")');
  await h.run('applyManualColor("#FF0000")');
  await settle();
  h.run('selectLightTarget("apollo")');
  await h.run('applyManualColor("#0000FF")');
  h.run('selectLightTarget("both")');
  const power=h.element('ledPowerBtn');
  assert.equal(h.element('goveeSyncToggle').hidden,true);
  assert.equal(power.textContent,'Turn LEDs off / Unsync Ceiling Light');
  await power.onclick();
  await settle();
  assert.equal(h.run('ledIsOn'),false);
  assert.deepEqual(commands[1],{on:true,mode:'white',value:4000});
  assert.equal(power.textContent,'Turn LEDs on / Sync Ceiling Light');
  await power.onclick();
  await settle();
  assert.equal(h.run('ledIsOn'),true);
  assert.deepEqual(commands[2],{on:true,mode:'color',value:0x0000ff});
  assert.equal(power.textContent,'Turn LEDs off / Unsync Ceiling Light');
  h.run('selectLightTarget("govee")');
  assert.equal(h.element('goveeSyncToggle').hidden,false);
});

test('pausing Spotify sync preserves the ceiling color until explicitly unsynced', async t=>{
  fakeTime(t);
  const h=harness(t,{saved:savedSpotify()});
  const commands=mockGovee(h,()=>({ok:true,status:204}));
  await h.run('connectGovee("test-pairing")');
  h.run('selectLightTarget("govee");startSync()');
  const toggle=h.element('spotifySyncToggle');
  toggle.onclick();
  await settle();
  assert.deepEqual(commands,[]);
  assert.equal(h.run('syncing'),false);
  assert.equal(h.run('goveeWhiteHeld()'),false);
  assert.equal(toggle.disabled,false);
  toggle.onclick();
  assert.equal(h.run('syncing'),true);
  assert.equal(h.run('goveeWhiteHeld()'),false);
  h.element('goveeSyncToggle').onclick();
  await settle();
  assert.deepEqual(commands,[{on:true,mode:'white',value:4000,brightness:100}]);
});

test('white holds Govee out of the shared Spotify sync while Apollo follows songs', async t=>{
  fakeTime(t);
  const h=harness(t,{saved:savedSpotify()});
  let checks=0, album='first';
  const commands=mockGovee(h,url=>{
    assert.match(url,/currently-playing$/);
    checks++;
    return {ok:true,status:200,json:async()=>({
      is_playing:true,item:{name:album,album:{id:album,name:album,images:[{url:'https://i.scdn.co/image/example'}]}}
    })};
  });
  await h.run('connectGovee("test-pairing")');
  await h.connect();
  h.run('selectLightTarget("both"); coverLoad=async()=>({}); extractColor=()=>[255,0,0]; startSync()');
  t.mock.timers.tick(0);
  await settle();
  assert.equal(checks,1);
  assert.equal(h.writes.length,1);
  assert.deepEqual(commands[0],{on:true,mode:'color',value:0xff0000,brightness:100});
  h.element('goveeSyncToggle').onclick();
  await settle();
  assert.deepEqual(commands[1],{on:true,mode:'white',value:4000});
  assert.equal(h.run('goveeWhiteHeld()'),true);

  album='second';
  h.run('extractColor=()=>[0,255,0]');
  t.mock.timers.tick(2000);
  await settle();
  assert.equal(checks,2);
  assert.equal(h.writes.length,2);
  assert.equal(commands.length,2);
  h.element('goveeSyncToggle').onclick();
  t.mock.timers.tick(2000);
  await settle();
  assert.equal(checks,3);
  assert.deepEqual(commands[2],{on:true,mode:'color',value:0x00ff00});
  assert.equal(h.run('goveeWhiteHeld()'),false);
});

test('Govee-only Spotify sync needs no Bluetooth and Govee errors leave Apollo usable', async t=>{
  fakeTime(t);
  const h=harness(t,{saved:savedSpotify()});
  let checks=0;
  const commands=mockGovee(h,url=>{
    assert.match(url,/currently-playing$/);
    checks++;
    return {ok:true,status:200,json:async()=>({
      is_playing:true,item:{album:{id:'album',images:[{url:'https://i.scdn.co/image/example'}]}}
    })};
  });
  await h.run('connectGovee("test-pairing");');
  h.run('selectLightTarget("govee"); coverLoad=async()=>({}); extractColor=()=>[255,0,0]');
  h.run('setGoveeWhite()');
  await settle();
  assert.equal(commands[0].mode,'white');
  await h.run('startAlbumGlow()');
  t.mock.timers.tick(0);
  await settle();
  assert.equal(checks,1);
  assert.equal(h.chooserCalls.length,0);
  assert.equal(h.run('goveeWhiteHeld()'),false);
  assert.equal(commands.length,2);
  assert.equal(commands[1].mode,'color');
  await h.connect();
  h.run('selectLightTarget("both")');
  h.context.fetch=async()=>({ok:false,status:502,json:async()=>({error:'Fixture unavailable'})});
  await h.run('applyManualColor("#00ff00")');
  await settle();
  assert.match(h.element('goveeStatus').textContent,/Fixture unavailable/);
  assert.deepEqual(h.writes.at(-1),[0x78,0,255,0,0,0xf0,0xee]);
});

test('Choose different lights bypasses the stored grant and requests fresh permission', async t=>{
  const h=harness(t,{saved:{albumglow_device:'mock'},getDevices:device=>Promise.resolve([device])});
  await settle();await h.connect();assert.equal(h.chooserCalls.length,0);
  await h.run('pickBluetooth({forceChooser:true})');assert.equal(h.chooserCalls.length,1);
});

test('choosing the already-ready controller keeps its session, characteristics, and Spotify sync', async t=>{
  fakeTime(t);const h=harness(t,{saved:savedSpotify()});await h.connect();
  h.run('startSync()');h.element('confirmed').checked=true;
  const session=h.run('bluetooth.session'),characteristic=h.run('char');
  let connects=0,disconnects=0;
  h.device.gatt.connect=async()=>{connects++;throw Error('Existing connection must be reused');};
  const disconnect=h.device.gatt.disconnect;
  h.device.gatt.disconnect=function(){disconnects++;return disconnect.call(this);};
  // Chrome may return another wrapper for the same permitted device ID.
  const picked={...h.device,gatt:{connected:false,connect:()=>{throw Error('Do not replace the ready wrapper');}}};
  h.context.navigator.bluetooth.requestDevice=async()=>picked;
  assert.equal(await h.run('pickBluetooth({forceChooser:true})'),true);
  assert.equal(h.run('bluetooth.session'),session);assert.equal(h.run('device'),h.device);
  assert.equal(h.run('char'),characteristic);assert.equal(h.run('syncing'),true);
  assert.equal(h.element('confirmed').checked,true);assert.equal(connects,0);assert.equal(disconnects,0);
});

test('an old-session recovery during a pending chooser completes startup without reconnecting again', async t=>{
  fakeTime(t);const h=harness(t,{saved:savedSpotify()});await h.connect();
  const session=h.run('bluetooth.session');let connects=0,finish;
  const connect=h.device.gatt.connect;
  h.device.gatt.connect=function(){connects++;return connect.call(this);};
  h.device.gatt.disconnect();
  h.context.navigator.bluetooth.requestDevice=()=>new Promise(resolve=>{finish=resolve;});
  h.run('startupRequest={deviceId:null}');
  const pick=h.run('pickBluetooth({startup:startupRequest,forceChooser:true})');
  await h.run('clearTimeout(bluetooth.session.retryTimer);bluetooth.session.retryTimer=null;bluetooth.connect(bluetooth.session)');
  assert.notEqual(h.run('startupRequest'),null);
  finish(h.device);assert.equal(await pick,true);
  assert.equal(h.run('bluetooth.session'),session);assert.equal(connects,1);
  assert.equal(h.run('startupRequest'),null);assert.equal(h.run('syncing'),true);
});

test('choosing a different controller still replaces the old session and stops its Spotify sync', async t=>{
  fakeTime(t);const h=harness(t,{saved:savedSpotify()});await h.connect();h.run('startSync()');
  const oldSession=h.run('bluetooth.session');h.element('confirmed').checked=true;
  const picked={...h.device,id:'second-controller',gatt:{...h.device.gatt,connected:false}};
  h.context.navigator.bluetooth.requestDevice=async()=>picked;
  assert.equal(await h.run('pickBluetooth({forceChooser:true})'),true);
  assert.notEqual(h.run('bluetooth.session'),oldSession);assert.equal(h.run('device'),picked);
  assert.equal(h.device.gatt.connected,false);assert.equal(picked.gatt.connected,true);
  assert.equal(h.run('syncing'),false);assert.equal(h.element('confirmed').checked,false);
});

test('a late saved-device preload preserves newer chooser grants and device objects', async t=>{
  let finish;const h=harness(t,{getDevices:()=>new Promise(resolve=>{finish=resolve;})});
  await h.connect();assert.equal(h.chooserCalls.length,1);
  const olderWrapper={...h.device,gatt:{connected:false}};
  finish([olderWrapper,{id:'another-approved-device'}]);await settle();
  assert.equal(h.run('grantedDevices.get("mock")'),h.device);
  assert.equal(h.run('grantedDevices.size'),2);
  h.run('btDisconnect()');await h.connect();
  assert.equal(h.chooserCalls.length,1);assert.equal(h.device.gatt.connected,true);
});

test('leaving the page cancels pending startup and ignores a late chooser result', async t=>{
  let finish;const h=harness(t,{saved:savedSpotify(),requestDevice:()=>new Promise(resolve=>{finish=resolve;})});
  const startup=h.run('startAlbumGlow()');assert.notEqual(h.run('startupRequest'),null);
  h.dispatchWindow('pagehide',{persisted:true});
  assert.equal(h.run('startupRequest'),null);assert.equal(h.run('syncing'),false);
  finish(h.device);await startup;
  assert.equal(h.device.gatt.connected,false);assert.equal(h.run('bluetooth.session'),null);
});

test('leaving a connected page cancels live color and brightness timers without retrying', async t=>{
  fakeTime(t);const h=harness(t);await h.connect();
  h.run('setLedBrightness(40);queueManualColor("#00FF00")');
  assert.notEqual(h.run('brightnessTimer'),null);assert.notEqual(h.run('manualInputTimer'),null);
  h.dispatchWindow('pagehide');t.mock.timers.tick(60000);await settle();
  assert.equal(h.run('brightnessTimer'),null);assert.equal(h.run('manualInputTimer'),null);
  assert.equal(h.run('pendingManualInput'),null);assert.equal(h.run('char'),null);
  assert.equal(h.run('bluetooth.session'),null);assert.equal(h.device.gatt.connected,false);
  assert.equal(h.writes.length,0);
});

test('leaving a syncing page clears its poll while visibility changes keep Bluetooth connected', async t=>{
  fakeTime(t);const h=harness(t,{saved:savedSpotify()});await h.connect();h.run('startSync()');
  const characteristic=h.run('char');
  h.context.document.hidden=true;h.dispatchDocument('visibilitychange');
  h.context.document.hidden=false;h.dispatchDocument('visibilitychange');
  assert.equal(h.device.gatt.connected,true);assert.equal(h.run('char'),characteristic);
  assert.equal(h.run('syncing'),true);assert.notEqual(h.run('syncTimer'),null);
  h.dispatchWindow('pagehide');
  assert.equal(h.run('syncing'),false);assert.equal(h.run('syncTimer'),null);
  assert.equal(h.device.gatt.connected,false);
});

test('stale JSON decoding cannot mark manual mode as Spotify syncing', async t=>{
  const h=harness(t,{saved:savedSpotify()});await h.connect();h.run('syncing=true');
  let finish;h.context.fetch=async()=>({status:200,ok:true,headers:{get:()=>null},json:()=>new Promise(resolve=>{finish=resolve;})});
  const poll=h.run('checkSpotify()');await settle();await h.run('applyManualColor("#00FF00")');finish({});await poll;
  assert.equal(h.element('syncStatus').textContent,'');assert.equal(h.run('syncing'),false);
});

test('repeated first-time startup clicks cannot race OAuth state and PKCE verifier storage', async t=>{
  const h=harness(t,{saved:{albumglow_client:'a'.repeat(32)}});
  const first=h.run('startAlbumGlow()');await h.run('startAlbumGlow()');await h.run('spotifyConnect()');await first;
  assert.equal(h.redirects.length,1);assert.equal(h.chooserCalls.length,0);
  const params=new URL(h.redirects[0]).searchParams;
  assert.equal(params.get('state'),h.context.sessionStorage.getItem('ag_state'));
  assert.equal(h.element('startupBtn').disabled,true);assert.equal(h.element('spotifyBtn').disabled,true);
});

test('a blocked frame permissions policy prevents Bluetooth selection and gives direct-tab guidance', async t=>{
  const h=harness(t,{saved:savedSpotify()});
  h.context.document.permissionsPolicy={allowsFeature:feature=>feature!=='bluetooth'};
  await h.run('startAlbumGlow()');
  assert.equal(h.chooserCalls.length,0);assert.equal(h.device.gatt.connected,false);
  assert.match(h.element('alert').textContent,/own Chrome tab/);
  assert.equal(h.element('startupBtn').disabled,false);
});

test('Chrome featurePolicy fallback detects a blocked Bluetooth context', async t=>{
  const h=harness(t);h.context.document.featurePolicy={allowsFeature:()=>false};
  await h.connect();assert.equal(h.chooserCalls.length,0);
  assert.match(h.element('alert').textContent,/Embedded previews/);
});

test('an unrecognized policy feature does not produce a false Bluetooth-blocked message', async t=>{
  const h=harness(t);h.context.document.featurePolicy={features:()=>['camera'],allowsFeature:()=>false};
  await h.connect();assert.equal(h.chooserCalls.length,1);assert.equal(h.device.gatt.connected,true);
});

function fakeTime(t){t.mock.timers.enable({apis:['setTimeout','Date'],now:0});}

test('brightness uses the unscaled color remembered for this controller after a reload', async t=>{
  fakeTime(t);
  const h=harness(t,{saved:{albumglow_last_rgb_v1:JSON.stringify({deviceId:'mock',rgb:[18,170,238]}),albumglow_brightness:'50'}});
  await h.connect();assert.equal(h.writes.length,0); // No unsolicited initialization color.
  h.run('setLedBrightness(25)');t.mock.timers.tick(250);await settle();
  assert.deepEqual(h.writes.at(-1),[0x78,5,43,60,0,0xf0,0xee]);
  assert.deepEqual(JSON.parse(h.context.localStorage.getItem('albumglow_last_rgb_v1')).rgb,[18,170,238]);
});

test('brightness migrates the previous preview manual color without selecting it again', async t=>{
  fakeTime(t);
  const h=harness(t,{saved:{albumglow_device:'mock',albumglow_manual_color:'#12AAEE'}});await h.connect();
  h.run('setLedBrightness(50)');t.mock.timers.tick(250);await settle();
  assert.deepEqual(h.writes.at(-1),[0x78,9,85,119,0,0xf0,0xee]);
});

test('all successful website RGB commands remember raw color, not brightness-scaled bytes', async t=>{
  const h=harness(t,{saved:{albumglow_brightness:'50'}});await h.connect();await h.run('sendLedRgb(200,100,50)');
  assert.deepEqual(h.writes.at(-1),[0x78,100,50,25,0,0xf0,0xee]);
  assert.deepEqual(JSON.parse(h.context.localStorage.getItem('albumglow_last_rgb_v1')),{deviceId:'mock',rgb:[200,100,50]});
});

test('a cancelled RGB write cannot replace the remembered color', async t=>{
  const h=harness(t);await h.connect();await h.run('sendLedRgb(0,0,255)');
  await assert.rejects(h.run('sendLedRgb(255,0,0,{valid:()=>false})'),{name:'AbortError'});
  assert.deepEqual(JSON.parse(h.context.localStorage.getItem('albumglow_last_rgb_v1')).rgb,[0,0,255]);
});

test('a different device color is not treated as the current controller state', async t=>{
  fakeTime(t);
  const h=harness(t,{saved:{albumglow_last_rgb_v1:JSON.stringify({deviceId:'other-device',rgb:[0,0,255]})}});await h.connect();
  h.run('setLedBrightness(20)');assert.match(h.element('ledControlsStatus').textContent,/selected #FF0000/);
  t.mock.timers.tick(250);await settle();assert.deepEqual(h.writes.at(-1),[0x78,51,0,0,0,0xf0,0xee]);
});

test('brightness chosen while disconnected applies the remembered RGB when connecting', async t=>{
  fakeTime(t);
  const h=harness(t,{saved:{albumglow_last_rgb_v1:JSON.stringify({deviceId:'mock',rgb:[0,200,100]})}});
  h.run('setLedBrightness(50)');assert.equal(h.writes.length,0);
  await h.connect();t.mock.timers.tick(250);await settle();
  assert.deepEqual(h.writes.at(-1),[0x78,0,100,50,0,0xf0,0xee]);
});

test('brightness while software-off preserves color for power-on without sending an RGB command', async t=>{
  fakeTime(t);
  const h=harness(t,{saved:{albumglow_last_rgb_v1:JSON.stringify({deviceId:'mock',rgb:[100,200,50]})}});await h.connect();
  await h.run('setLedPower(false)');const count=h.writes.length;
  h.run('setLedBrightness(50)');t.mock.timers.tick(250);await settle();assert.equal(h.writes.length,count);
  await h.run('setLedPower(true)');assert.deepEqual(h.writes.at(-1),[0x78,50,100,25,0,0xf0,0xee]);
});

test('malformed saved RGB cannot generate invalid color bytes', async t=>{
  fakeTime(t);
  const h=harness(t,{saved:{albumglow_last_rgb_v1:JSON.stringify({deviceId:'mock',rgb:[256,-1,'blue']})}});await h.connect();
  assert.equal(h.run('lastLedRgb'),null);
  h.run('setLedBrightness(50)');t.mock.timers.tick(250);await settle();
  assert.deepEqual(h.writes.at(-1),[0x78,128,0,0,0,0xf0,0xee]);
});

test('live picker changes are paced and coalesce to the latest value during a drag', async t=>{
  fakeTime(t);const h=harness(t);await h.connect();
  const at=[];const original=h.c.writeValueWithoutResponse;
  h.c.writeValueWithoutResponse=async function(frame){at.push(Date.now());return original.call(this,frame);};
  h.element('manualPicker').oninput({target:{value:'#FF0000'}});t.mock.timers.tick(0);await settle();
  for(const color of ['#FF8800','#00FF00','#0000FF']){
    t.mock.timers.tick(50);h.element('manualPicker').oninput({target:{value:color}});
  }
  t.mock.timers.tick(49);await settle();assert.equal(h.writes.length,1);
  t.mock.timers.tick(1);await settle();
  assert.deepEqual(at,[0,200]);assert.deepEqual(h.writes.at(-1),[0x78,0,0,255,0,0xf0,0xee]);
});

test('typing six-digit hex preserves the field and applies the final RGB automatically', async t=>{
  fakeTime(t);const h=harness(t);await h.connect();
  for(const value of ['#','#1','#12','#123','#1234','#12345','#123456']){
    h.element('manualHex').value=value;h.element('manualHex').oninput({target:h.element('manualHex')});
    assert.equal(h.element('manualHex').value,value);
  }
  t.mock.timers.tick(0);await settle();
  assert.deepEqual(h.writes,[[0x78,18,52,86,0,0xf0,0xee]]);
  assert.equal(h.element('manualPicker').value,'#123456');
});

test('invalid partial hex cancels unsent input without sending black or malformed bytes', async t=>{
  fakeTime(t);const h=harness(t);await h.connect();
  await h.run('applyManualColor("#0000FF")');
  h.element('manualHex').value='#123';h.element('manualHex').oninput({target:h.element('manualHex')});
  h.element('manualHex').value='#1234';h.element('manualHex').oninput({target:h.element('manualHex')});
  t.mock.timers.tick(500);await settle();assert.equal(h.writes.length,1);
  assert.equal(h.element('manualHex').getAttribute('aria-invalid'),'true');
});

test('picker change/hex blur does not resend a color already applied by input', async t=>{
  fakeTime(t);const h=harness(t);await h.connect();
  h.element('manualPicker').oninput({target:{value:'#12ABEF'}});t.mock.timers.tick(0);await settle();
  h.element('manualPicker').onchange({target:{value:'#12ABEF'}});t.mock.timers.tick(500);await settle();
  assert.equal(h.writes.length,1);
});

test('resuming Spotify cancels a pending live manual color', async t=>{
  fakeTime(t);const h=harness(t,{saved:savedSpotify()});await h.connect();
  h.element('manualPicker').oninput({target:{value:'#FF0000'}});
  h.run('startSync()');t.mock.timers.tick(500);await settle();
  assert.equal(h.run('syncing'),true);assert.equal(h.writes.length,0);
});

test('a preset cancels a pending picker value so it cannot overwrite the preset later', async t=>{
  fakeTime(t);const h=harness(t);await h.connect();
  h.element('manualPicker').oninput({target:{value:'#FF0000'}});
  await h.run('applyManualColor("#00FF00")');t.mock.timers.tick(500);await settle();
  assert.deepEqual(h.writes,[[0x78,0,255,0,0,0xf0,0xee]]);
});

test('Copy log copies the complete current text, including entries outside the visible scroll area', async t=>{
  const h=harness(t);h.run('for(let i=0;i<240;i++)log("Line "+i)');
  const expected=h.element('log').textContent;let copied;
  h.context.navigator.clipboard={writeText:async text=>{copied=text;}};
  await h.element('copyLogBtn').onclick();
  assert.equal(copied,expected);assert.match(copied,/Line 0/);assert.match(copied,/Line 239/);
  assert.match(h.element('logCopyStatus').textContent,/Log copied/);
  assert.equal(h.element('copyLogBtn').disabled,false);
});

test('Copy log exposes a selected manual fallback when browser clipboard access fails', async t=>{
  const h=harness(t);h.context.navigator.clipboard={writeText:async()=>{throw new Error('blocked');}};
  h.context.document.execCommand=()=>false;
  await h.run('copyConnectionLog()');
  assert.equal(h.element('logCopyFallback').hidden,false);
  assert.equal(h.element('logCopyText').value,h.element('log').textContent);
  assert.equal(h.element('logCopyText').focused,true);
  assert.match(h.element('logCopyStatus').textContent,/Ctrl\+C/);
  assert.equal(h.element('copyLogBtn').disabled,false);
});

test('Copy log falls back to browser selection copy when Clipboard API is unavailable', async t=>{
  const h=harness(t);h.context.document.execCommand=command=>command==='copy';
  await h.run('copyConnectionLog()');
  assert.equal(h.element('logCopyFallback').hidden,true);assert.match(h.element('logCopyStatus').textContent,/Log copied/);
});

test('Now Playing polls without Bluetooth and renders skips, pauses, and missing or broken artwork', async t=>{
  const h=harness(t);
  const art='https://i.scdn.co/image/example';
  const song={name:'First song',artists:[{name:'The Artist'}],album:{id:'album',images:[{url:art}]}};
  let payload={item:song,is_playing:true};
  let firstPoll;
  const called=new Promise(resolve=>{firstPoll=resolve;});
  h.context.fetch=async()=>({ok:true,status:200,json:async()=>{firstPoll();return payload;}});
  h.run('spotifyToken={access:"mock",expires:Date.now()+100000}');
  h.element('nowPlayingBtn').onclick();
  await called;await settle();
  assert.equal(h.device.gatt.connected,false);
  assert.equal(h.element('displayTitle').textContent,'First song');
  assert.equal(h.element('displayArtist').textContent,'The Artist');
  assert.equal(h.element('displayStateLabel').textContent,'Playing');
  assert.equal(h.element('playingBars').hidden,false);
  assert.equal(h.element('displayCover').src,art);
  h.element('displayCover').onload();
  assert.equal(h.element('displayCover').hidden,false);
  h.element('displayCover').onerror();
  assert.equal(h.element('displayCover').hidden,true);
  payload={item:{...song,name:'Second song'},is_playing:false};
  await h.run('checkSpotify()');
  assert.equal(h.element('displayTitle').textContent,'Second song');
  assert.equal(h.element('displayStateLabel').textContent,'Paused');
  assert.equal(h.element('playingBars').hidden,false);
  assert.equal(h.element('playingBars').getAttribute('data-paused'),'');
  payload={item:{...song,album:{id:'no-cover',images:[]}},is_playing:true};
  await h.run('checkSpotify()');
  assert.equal(h.element('playingBars').getAttribute('data-paused'),undefined);
  assert.equal(h.element('displayCover').src,undefined);
  assert.equal(h.element('displayCover').hidden,true);
  assert.deepEqual(h.writes,[]);
  h.element('closeNowPlayingBtn').onclick();
  assert.equal(h.run('syncTimer'),null);
});

test('Now Playing shares the LED poll and keeps checking after Bluetooth disconnects', async t=>{
  const h=harness(t);
  await h.connect();
  h.run('spotifyToken={access:"mock",expires:Date.now()+100000};startSync()');
  h.element('nowPlayingBtn').onclick();
  h.run('clearTimeout(syncTimer);syncTimer=null; coverLoad=async()=>({});extractColor=()=>[255,0,0]');
  const setSong=name=>{h.context.fetch=async()=>({ok:true,status:200,json:async()=>({
    is_playing:true,item:{name,album:{id:'album',name:'Album',images:[{url:'https://i.scdn.co/image/example'}]}}
  })});};
  setSong('With lights');
  await h.run('checkSpotify()');
  assert.equal(h.element('displayTitle').textContent,'With lights');
  assert.equal(h.writes.length,1);
  h.element('closeNowPlayingBtn').onclick();
  assert.equal(h.run('syncing'),true);
  h.element('nowPlayingBtn').onclick();
  h.run('btDisconnect()');
  assert.equal(h.run('syncing'),false);
  assert.notEqual(h.run('syncTimer'),null);
  setSong('Without lights');
  await h.run('checkSpotify()');
  assert.equal(h.element('displayTitle').textContent,'Without lights');
  assert.equal(h.writes.length,1);
  h.context.fetch=async()=>({ok:false,status:401});
  await h.run('checkSpotify()');
  assert.equal(h.element('displayStateLabel').textContent,'Waiting for Spotify');
  assert.equal(h.element('playingBars').hidden,true);
  assert.match(h.element('displayArtist').textContent,/reconnect Spotify/);
  h.run('spotifyLogout()');
  assert.equal(h.element('displayTitle').textContent,'Connect Spotify');
  assert.equal(h.run('syncTimer'),null);
});

test('only the Now Playing dialog controls are revealed by pointer activity', t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const h=harness(t);
  const view=h.element('nowPlayingView'), openButton=h.element('nowPlayingBtn');
  const isRevealed=control=>control.getAttribute('data-pointer-active')==='';
  h.dispatchDocument('pointermove');
  assert.equal(isRevealed(view),false);
  h.element('nowPlayingBtn').onclick();
  h.dispatchDocument('pointermove');
  assert.equal(isRevealed(view),true);
  assert.equal(isRevealed(openButton),false);
  t.mock.timers.tick(2000);
  h.dispatchDocument('pointermove');
  t.mock.timers.tick(2000);
  assert.equal(isRevealed(view),true);
  t.mock.timers.tick(500);
  assert.equal(isRevealed(view),false);
  h.dispatchDocument('pointerdown',{pointerType:'touch'});
  assert.equal(isRevealed(view),true);
  h.element('closeNowPlayingBtn').onclick();
  assert.equal(isRevealed(view),false);
});

test('Active Spotify playback checks every two seconds even with an older saved interval', async t=>{
  t.mock.timers.enable({apis:['setTimeout','Date'],now:0});
  const h=harness(t,{saved:{...savedSpotify(),albumglow_interval:'15000'}});
  h.context.fetch=async url=>{
    h.requests.push({url});
    return {ok:true,status:200,json:async()=>({item:{id:'song'},is_playing:true})};
  };
  h.element('nowPlayingBtn').onclick();
  t.mock.timers.tick(0);
  await settle();
  assert.equal(h.requests.length,1);
  t.mock.timers.tick(1000);
  h.dispatchDocument('visibilitychange');
  t.mock.timers.tick(999);
  await settle();
  assert.equal(h.requests.length,1);
  t.mock.timers.tick(1);
  await settle();
  assert.equal(h.requests.length,2);
});

test('Tab returns, reopening Now Playing, and reconnecting LEDs respect the paused Spotify interval', async t=>{
  t.mock.timers.enable({apis:['setTimeout','Date'],now:0});
  const h=harness(t,{saved:savedSpotify()});
  const checks=[];
  h.context.fetch=async ()=>{
    checks.push(Date.now());
    return {ok:true,status:200,json:async()=>({item:{id:'paused'},is_playing:false})};
  };
  await h.connect();
  h.element('nowPlayingBtn').onclick();
  t.mock.timers.tick(0);
  await settle();

  t.mock.timers.tick(1000);
  h.dispatchDocument('visibilitychange');
  t.mock.timers.tick(0);
  await settle();
  assert.deepEqual(checks,[0]);

  t.mock.timers.tick(1000);
  h.element('closeNowPlayingBtn').onclick();
  h.element('nowPlayingBtn').onclick();
  t.mock.timers.tick(0);
  await settle();
  assert.deepEqual(checks,[0]);

  t.mock.timers.tick(1000);
  h.run('startSync()');
  t.mock.timers.tick(0);
  await settle();
  assert.deepEqual(checks,[0]);

  h.device.gatt.disconnect();
  await h.run('clearTimeout(bluetooth.session.retryTimer);bluetooth.session.retryTimer=null;bluetooth.connect(bluetooth.session)');
  assert.equal(h.device.gatt.connected,true);
  assert.equal(h.run('syncing'),true);
  t.mock.timers.tick(1999);
  await settle();
  assert.deepEqual(checks,[0]);
  t.mock.timers.tick(1);
  await settle();
  assert.deepEqual(checks,[0,5000]);
});

function queueTestTrack(id){
  return {id,name:id,duration_ms:100000,album:{id,name:id,images:[{url:'https://i.scdn.co/image/'+id}]}};
}

test('prepares one queued color for both lights and applies it only after the timed playback confirmation',async t=>{
  fakeTime(t);
  const h=harness(t,{saved:savedSpotify()});
  const first=queueTestTrack('first'),next=queueTestTrack('next');
  const polls=[],covers=[];
  let queues=0;
  const commands=mockGovee(h,url=>{
    if(url.endsWith('/queue')){
      queues++;
      return {ok:true,json:async()=>({currently_playing:first,queue:[next]})};
    }
    assert.match(url,/currently-playing$/);
    const now=Date.now();
    polls.push(now);
    return {ok:true,status:200,json:async()=>({
      item:now<6500?first:next,progress_ms:now<6500?93500+now:0,is_playing:true
    })};
  });
  h.context.sampleCover=url=>{covers.push(url);return url};
  await h.run('connectGovee("test-pairing")');
  await h.connect();
  h.run(`spotifyToken.scope="user-read-playback-state";
    selectLightTarget("both");coverLoad=async url=>sampleCover(url);
    extractColor=art=>art.endsWith("/next")?[0,255,0]:[255,0,0];startSync()`);
  for(const step of [0,2000,2000,2499]){
    t.mock.timers.tick(step);
    await settle();
  }
  assert.deepEqual(polls,[0,2000,4000]);
  assert.equal(queues,1);
  assert.equal(covers.filter(url=>url.endsWith('/next')).length,1);
  assert.equal(h.writes.length,1);
  assert.equal(commands.length,1);

  t.mock.timers.tick(1);
  await settle();
  assert.deepEqual(polls,[0,2000,4000,6500]);
  assert.deepEqual(h.writes.at(-1),[0x78,0,255,0,0,0xf0,0xee]);
  assert.deepEqual(commands[1],{mode:'color',value:0x00ff00});
  assert.equal(covers.filter(url=>url.endsWith('/next')).length,1);
});

test('pause and seek reschedule the transition and an unexpected skip uses the actual artwork',async t=>{
  fakeTime(t);
  const h=harness(t,{saved:savedSpotify()});
  await h.connect();
  const first=queueTestTrack('first'),next=queueTestTrack('next'),skip=queueTestTrack('skip');
  let playback={item:first,progress_ms:97800,is_playing:true};
  let queues=0,checks=0;
  h.context.fetch=async url=>{
    if(url.endsWith('/queue')){
      queues++;
      return {ok:true,json:async()=>({currently_playing:first,queue:[next]})};
    }
    checks++;
    return {ok:true,status:200,json:async()=>playback};
  };
  h.run(`spotifyToken.scope="user-read-playback-state";coverLoad=async url=>url;
    extractColor=art=>art.endsWith("/skip")?[0,0,255]:art.endsWith("/next")?[0,255,0]:[255,0,0];startSync()`);
  t.mock.timers.tick(0);await settle();
  playback={item:first,progress_ms:10000,is_playing:false};
  t.mock.timers.tick(2200);await settle();
  t.mock.timers.tick(4999);await settle();
  assert.equal(checks,2);
  assert.equal(h.writes.length,1);
  playback={item:first,progress_ms:20000,is_playing:true};
  t.mock.timers.tick(1);await settle();
  playback={item:skip,progress_ms:0,is_playing:true};
  t.mock.timers.tick(2000);await settle();
  assert.equal(queues,1);
  assert.equal(checks,4);
  assert.deepEqual(h.writes.at(-1),[0x78,0,0,255,0,0xf0,0xee]);
});

test('queue preloading skips old permissions and shares Spotify cooldowns with playback',async t=>{
  fakeTime(t);
  const h=harness(t,{saved:savedSpotify()});
  await h.connect();
  let queues=0,checks=0;
  h.context.fetch=async url=>{
    if(url.endsWith('/queue')){
      queues++;
      return {ok:false,status:429,headers:{get:()=> '7'}};
    }
    checks++;
    return {ok:true,status:200,json:async()=>({item:queueTestTrack('first'),progress_ms:95000,is_playing:true})};
  };
  h.run('coverLoad=async()=>({});extractColor=()=>[255,0,0];startSync()');
  t.mock.timers.tick(0);await settle();
  assert.equal(queues,0);
  assert.equal(h.writes.length,1);
  h.run('spotifyToken.scope="user-read-playback-state"');
  t.mock.timers.tick(2000);await settle();
  assert.equal(queues,1);
  assert.match(h.element('syncStatus').textContent,/Waiting 7s/);
  t.mock.timers.tick(7499);await settle();
  assert.equal(checks,2);
  t.mock.timers.tick(1);await settle();
  assert.equal(checks,3);
  assert.equal(queues,1);
});

test('Bluetooth controls in Settings can connect and disconnect without Spotify', async t=>{
  const h=harness(t);
  h.element('settingsBtn').onclick();
  await h.element('btBtn').onclick();
  assert.equal(h.device.gatt.connected,true);
  assert.equal(h.element('ledPowerBtn').disabled,false);
  assert.equal(h.redirects.length,0);
  h.element('btDisconnectBtn').onclick();
  assert.equal(h.device.gatt.connected,false);
  assert.equal(h.element('ledPowerBtn').disabled,true);
  assert.equal(h.element('settingsDialog').open,true);
});

test('Bluetooth setup errors are visible inside Settings', async t=>{
  const h=harness(t);
  h.context.navigator.bluetooth.requestDevice=async()=>{throw new Error('Bluetooth unavailable');};
  h.element('settingsBtn').onclick();
  await h.element('btBtn').onclick();
  assert.match(h.element('settingsAlert').textContent,/Bluetooth unavailable/);
  assert.match(h.element('log').textContent,/Bluetooth unavailable/);
  assert.equal(h.element('alert').textContent,'');
});


test('Now Playing advances locally, corrects seeks and skips, and freezes on pause', async t=>{
  t.mock.timers.enable({apis:['setTimeout','Date'],now:0});
  const h=harness(t,{saved:savedSpotify()});
  const track={id:'first',name:'First song',duration_ms:125000};
  let playback={item:track,progress_ms:42000,is_playing:true};
  let checks=0;
  h.context.fetch=async()=>{checks++;return playback ? {ok:true,status:200,json:async()=>playback} : {ok:true,status:204};};
  const bar=h.element('displayProgress'), timing=h.element('displayTiming');
  h.element('nowPlayingBtn').onclick();
  t.mock.timers.tick(0);
  await settle();
  assert.equal(h.device.gatt.connected,false);
  assert.equal(timing.hidden,false);
  assert.equal(bar.value,42000);
  assert.equal(h.element('displayElapsed').textContent,'0:42');
  assert.equal(h.element('displayDuration').textContent,'2:05');

  t.mock.timers.tick(1000);
  await settle();
  assert.equal(bar.value,43000);
  assert.equal(checks,1);
  assert.deepEqual(h.writes,[]);

  playback={item:track,progress_ms:7000,is_playing:false};
  t.mock.timers.tick(1000);
  await settle();
  assert.equal(checks,2);
  assert.equal(bar.value,7000);
  t.mock.timers.tick(1000);
  await settle();
  assert.equal(checks,2);
  assert.equal(bar.value,7000);

  playback={item:track,progress_ms:9000,is_playing:true};
  t.mock.timers.tick(3999);
  await settle();
  assert.equal(checks,2);
  assert.equal(bar.value,7000);
  t.mock.timers.tick(1);
  await settle();
  assert.equal(checks,3);
  assert.equal(bar.value,9000);
  t.mock.timers.tick(1000);
  assert.equal(bar.value,10000);

  playback={item:{id:'second',name:'Second song',duration_ms:3000},progress_ms:2700,is_playing:true};
  t.mock.timers.tick(1000);
  await settle();
  assert.equal(h.element('displayTitle').textContent,'Second song');
  assert.equal(bar.max,3000);
  assert.equal(bar.value,2700);
  t.mock.timers.tick(1000);
  assert.equal(bar.value,3000);
  assert.equal(h.run('progressTimer'),null);

  playback={item:track,progress_ms:null,is_playing:true};
  t.mock.timers.tick(1000);
  await settle();
  assert.equal(timing.hidden,true);

  playback={item:track,progress_ms:1000,is_playing:true};
  t.mock.timers.tick(2000);
  await settle();
  assert.notEqual(h.run('progressTimer'),null);
  playback=null;
  t.mock.timers.tick(2000);
  await settle();
  assert.equal(h.element('displayTitle').textContent,'First song');
  assert.equal(h.element('displayStateLabel').textContent,'Paused');
  assert.equal(h.element('playingBars').getAttribute('data-paused'),'');
  assert.equal(h.element('displayDuration').textContent,'2:05');
  const pausedPosition=bar.value, idleChecks=checks;
  t.mock.timers.tick(4999);
  await settle();
  assert.equal(checks,idleChecks);
  t.mock.timers.tick(1);
  await settle();
  assert.equal(checks,idleChecks+1);
  assert.equal(bar.value,pausedPosition);
  assert.equal(h.run('progressTimer'),null);
  h.element('closeNowPlayingBtn').onclick();
  assert.equal(h.run('progressTimer'),null);
  assert.equal(h.run('syncTimer'),null);
});
