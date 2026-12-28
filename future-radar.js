import {apiFetch} from './api-client.js?v=20261117-performance';
import {loadWeatherForecast} from './forecast-fallback.js?v=20261228-forecast-recovery';
export function forecastFrames(init,now=Date.now()){
 const base=Date.parse(init),start=Math.ceil(now/3600000)*3600000;
 if(!Number.isFinite(base)||base>now||now-base>6*3600000)throw Error('The forecast radar source is out of date.');
 return Array.from({length:25},(_,i)=>start+i*900000).filter(t=>t-base<=1080*60000).map(time=>({time,lead:Math.round((time-base)/60000)}));
}
export function forecastReading(station,rows,time){
 const row=rows?.find(r=>Date.parse(r.time)<=time&&time<Date.parse(r.time)+3600000);
 return {...station,temperatureF:Number.isFinite(row?.temperatureC)?row.temperatureC*1.8+32:null,windMph:Number.isFinite(row?.windSpeedMps)?row.windSpeedMps*2.23694:null,windFromDeg:row?.windDirectionDeg,windVariable:false,observedAt:row?.time||null};
}
// Shared links store an absolute valid time, never a frame offset relative to now.
export function forecastFrameSelection(frames,time){
 if(!frames?.length)return{index:0,time:null,adjusted:false};
 const requested=typeof time==='string'&&/T.*(?:Z|[+-]\d{2}:\d{2})$/.test(time)?Date.parse(time):NaN;
 let index=0;if(Number.isFinite(requested))for(let i=1;i<frames.length;i++)if(Math.abs(frames[i].time-requested)<Math.abs(frames[index].time-requested))index=i;
 return{index,time:frames[index].time,adjusted:time!=null&&(!Number.isFinite(requested)||frames[index].time!==requested)};
}
const forecastCache=new Map();
export function cachedForecast(key,load,ttl=600000){
 const hit=forecastCache.get(key);if(hit&&Date.now()-hit.at<ttl)return hit.promise;
 const promise=Promise.resolve().then(load).catch(error=>{if(forecastCache.get(key)?.promise===promise)forecastCache.delete(key);throw error;});forecastCache.set(key,{at:Date.now(),promise});while(forecastCache.size>32)forecastCache.delete(forecastCache.keys().next().value);return promise;
}
const metadata=()=>cachedForecast('hrrr',async()=>{const r=await fetch('https://mesonet.agron.iastate.edu/data/gis/images/4326/hrrr/refd_1080.json',{signal:AbortSignal.timeout(6500),cache:'no-cache',credentials:'omit',redirect:'error'});if(!r.ok)throw Error('Forecast radar unavailable.');const init=(await r.json()).model_init_utc;forecastFrames(init);return init;},180000);
const stationForecast=station=>cachedForecast([station.id,station.lat,station.lng].join('/'),async()=>{const result=await loadWeatherForecast(station.lat,station.lng,{loadPrimary:async({signal})=>{const r=await apiFetch('/api/layers/weather?lat='+station.lat+'&lng='+station.lng,{signal});if(!r.ok)throw Error('Station forecast unavailable');return r.json();}});return result.weather.hourly;},300000);
// Coalesce pointer scrubbing without starting a tile request for every pixel.
// The displayed frame remains separately labeled until its replacement loads.
export function createRadarScrubber({request,onSeek=()=>{},delay=100,setTimer=setTimeout,clearTimer=clearTimeout}){
 let timer=null,pending=null;
 const cancel=()=>{if(timer!==null)clearTimer(timer);timer=null;pending=null;};
 const commit=value=>{const next=value??pending;cancel();if(next!==null&&next!==undefined)request(next);};
 return{cancel,commit,seek(value){cancel();pending=value;onSeek(value);timer=setTimer(()=>commit(),delay);}};
}
// A tile layer survives viewport changes. Its readiness does not: when Leaflet
// requests tiles for a newly exposed area, callers await that load cycle while
// the already decoded overlapping tiles stay in place.
export function trackRadarTiles(layer,{timeoutMs=18000,setTimer=setTimeout,clearTimer=clearTimeout}={}){
 let promise,resolve,reject,timer,settled=false,ready=false,failed=false,cancelled=false;
 const finish=error=>{if(settled)return;settled=true;clearTimer(timer);if(error)reject(error);else{ready=true;resolve();}};
 const begin=()=>{if(cancelled)return;failed=false;if(!promise||settled){settled=false;ready=false;promise=new Promise((yes,no)=>{resolve=yes;reject=no;});promise.catch(()=>{});}clearTimer(timer);timer=setTimer(()=>finish(Error('Radar tiles took too long. Try Play again.')),timeoutMs);};
 const loading=()=>begin(),error=()=>{failed=true;},loaded=()=>finish(failed?Error('Radar unavailable. Try Play again.'):null);
 begin();layer.on('loading',loading);layer.on('tileerror',error);layer.on('load',loaded);
 return{layer,get promise(){return promise;},get ready(){return ready;},get failed(){return settled&&!ready;},cancel(){if(cancelled)return;cancelled=true;finish(Error('Cancelled'));clearTimer(timer);layer.off?.('loading',loading);layer.off?.('tileerror',error);layer.off?.('load',loaded);}};
}
export function createFutureRadar(map,{weatherReadings,onStart,onClose,onLaunch,onPast}){
 const shell=map.getContainer().parentElement,launch=document.createElement('button');launch.className='radar-launch';launch.textContent='▶';launch.title=onLaunch?'Play weather radar':'Play forecast radar';launch.setAttribute('aria-label',launch.title);shell.append(launch);
 const panel=document.createElement('section');panel.className='future-radar';panel.hidden=true;panel.setAttribute('aria-label','Forecast radar playback');
 panel.innerHTML='<div class="radar-heading"><strong>Forecast radar</strong><button type="button" aria-label="Close forecast radar">×</button></div><div class="radar-controls"><button type="button" aria-label="Play forecast">▶</button><input type="range" min="0" max="24" value="0" aria-label="Forecast time"><output></output></div><small class="radar-status" role="status"></small><small>HRRR precipitation · NWS hourly wind & temperature</small>';
 shell.append(panel);const [close,play]=panel.querySelectorAll('button'),slider=panel.querySelector('input'),output=panel.querySelector('output'),status=panel.querySelector('.radar-status');
 let active=false,playing=false,timer,viewportFrame=0,frames=[],init='',series=[],index=0,displayed=-1,generation=0,session=0,metadataReady=false,restoreNotice='',cache=new Map();
 const ahead=2,tileDeadline=7000,maxConsecutiveGaps=3;
 const clockFormat=new Intl.DateTimeFormat('en-US',{timeZone:'America/Chicago',month:'short',day:'numeric',hour:'numeric',minute:'2-digit',timeZoneName:'short'}),clock=t=>clockFormat.format(new Date(t));
 const scrubber=createRadarScrubber({request:i=>{if(active)show(i);},onSeek:i=>{generation++;const time=clock(frames[i].time);status.textContent='Seeking '+time+'…';slider.setAttribute('aria-valuetext','Selected '+time+(displayed>=0?'; showing '+clock(frames[displayed].time):''));}});
 function pause(){scrubber.cancel();playing=false;clearTimeout(timer);play.textContent='▶';play.setAttribute('aria-label','Play forecast');}
 function clearFrames(){for(const entry of cache.values()){entry.cancel();entry.layer.remove();}cache.clear();}
 function stop(){metadataReady=false;restoreNotice='';session++;generation++;pause();cancelAnimationFrame(viewportFrame);viewportFrame=0;active=false;clearFrames();displayed=-1;panel.hidden=true;launch.hidden=false;document.body.classList.remove('forecast-playing');onClose();launch.focus({preventScroll:true});}
 function trim(keep){for(const [key,entry] of cache)if(!keep.includes(key)){entry.cancel();entry.layer.remove();cache.delete(key);}}
 function frame(i){
  if(cache.has(i))return cache.get(i);const f=frames[i],stamp=new Date(init).toISOString().replace(/\D/g,'').slice(0,12);
  const layer=L.tileLayer('https://mesonet.agron.iastate.edu/cache/tile.py/1.0.0/hrrr::REFD-F'+String(f.lead).padStart(4,'0')+'-'+stamp+'/{z}/{x}/{y}.png',{pane:'weather-overlay',opacity:0,maxNativeZoom:9,maxZoom:18,keepBuffer:0,updateWhenIdle:true,updateWhenZooming:false});
  const entry=trackRadarTiles(layer,{timeoutMs:tileDeadline});cache.set(i,entry);layer.addTo(map);return entry;
 }
 function updateCards(){if(active&&displayed>=0)weatherReadings.forecast(series.map(s=>forecastReading(s.station,s.rows,frames[displayed].time)));}
 function prepareStations(reuse=false){
  const key=station=>[station.id,station.lat,station.lng].join('/'),previous=new Map(reuse?series.map(item=>[key(item.station),item.rows]):[]),stations=weatherReadings.getReadings();
  series=stations.map(station=>({station,rows:previous.get(key(station))||[]}));
  return Promise.all(series.map(item=>stationForecast(item.station).then(rows=>{item.rows=rows;if(series.includes(item))updateCards();}).catch(()=>{})));
 }
 // Observations can arrive after a shared radar overlay has already opened.
 // Reconcile its station cards without seeking, restarting playback or changing the frame.
 function refreshStations(){if(!active)return Promise.resolve();const pending=prepareStations(true);updateCards();return pending;}
 function buffer(i){return Array.from({length:ahead},(_,offset)=>i+offset+1).filter(j=>frames[j]);}
 function prefetch(i){if(active&&playing)for(const j of buffer(i))frame(j);}
 function nextPlaybackFrame(i){if(i===frames.length-1){pause();return;}show(i+1);}
 async function show(i,gaps=0){
  if(!active||!frames[i])return;clearTimeout(timer);const g=++generation;index=i;slider.value=String(i);
  const target=clock(frames[i].time),last=displayed>=0?clock(frames[displayed].time):'';
  status.textContent='Loading '+target+'…'+(last&&last!==target?' Still showing '+last+'.':'');
  slider.setAttribute('aria-valuetext','Selected '+target+(last&&last!==target?'; showing '+last:''));
  trim([displayed,i,...(playing?buffer(i):[])]);const entry=frame(i);
  if(playing){if(displayed>=0)prefetch(i);else if(frames[i+1])frame(i+1);}
  try{
   await entry.promise;if(g!==generation||!active)return;
   for(const [key,e] of cache)e.layer.setOpacity(key===i?.65:0);
   displayed=i;output.textContent=target;slider.setAttribute('aria-valuetext',target);
   status.textContent=(restoreNotice?restoreNotice+' ':'')+(gaps?'Skipped '+gaps+' unavailable forecast '+(gaps===1?'frame. ':'frames. '):'')+'Model run '+clock(Date.parse(init))+' · forecasts, not observations';
   updateCards();trim([i,...(playing?buffer(i):[])]);prefetch(i);
   if(playing)timer=setTimeout(()=>nextPlaybackFrame(i),1000);
  }catch(e){
   if(g!==generation||!active)return;
   // A failed request is never assigned the visible frame's timestamp. If a
   // viewport extension failed, leave that existing layer underneath to retain
   // the already decoded geography until another complete frame replaces it.
   if(displayed!==i){entry.cancel();entry.layer.remove();cache.delete(i);}
   if(playing&&gaps+1<(displayed>=0?maxConsecutiveGaps:2)&&i+1<frames.length){await show(i+1,gaps+1);return;}
   pause();trim([displayed]);status.textContent='Forecast radar unavailable for '+target+'.'+(last?' Still showing '+last+'.':'')+' Tap Play to retry.';
  }
 }
 async function prepare(expectedSession=session){const nextInit=await metadata();if(expectedSession!==session)return false;const nextFrames=forecastFrames(nextInit);if(!nextFrames.length)throw Error('No future frames available.');if(init!==nextInit||frames[0]?.time!==nextFrames[0].time)clearFrames();init=nextInit;frames=nextFrames;return true;}
 async function warm(){if(active||document.hidden||navigator.connection?.saveData)return;try{await metadata();}catch{}}
 async function activate({time=null,autoplay=true,restoring=false}={}){
  const wasActive=active;metadataReady=false;pause();generation++;if(wasActive)clearFrames();restoreNotice='';active=true;const s=++session;if(!wasActive)onStart();document.body.classList.add('forecast-playing');panel.hidden=false;launch.hidden=true;status.textContent='Loading forecast radar…';slider.disabled=play.disabled=true;output.textContent='';displayed=-1;const started=performance.now();performance.mark('andymap-radar-start');
  prepareStations();weatherReadings.forecast(series.map(s=>forecastReading(s.station,[],0)));
  try{await prepare(s);if(s!==session||!active)return;const selected=forecastFrameSelection(frames,time);if(restoring&&selected.adjusted)restoreNotice='Shared forecast time is unavailable; showing '+clock(selected.time)+' from the current forecast.';metadataReady=true;slider.max=String(frames.length-1);slider.disabled=play.disabled=false;playing=autoplay;play.textContent=playing?'Ⅱ':'▶';play.setAttribute('aria-label',playing?'Pause forecast':'Play forecast');await show(selected.index);if(s===session&&active&&displayed>=0){panel.dataset.firstFrameMs=String(Math.round(performance.now()-started));performance.mark('andymap-radar-visible');performance.measure('andymap-radar-first-frame','andymap-radar-start','andymap-radar-visible');}}
  catch(e){if(s===session&&active){pause();play.disabled=false;status.textContent=(restoring?'Shared forecast could not be restored. ':'')+(e.message||'Forecast source unavailable.')+' Tap Play to retry.';}}
 }
 function discardFailed(i,{includeDisplayed=false}={}){const entry=cache.get(i);if(!entry?.failed||displayed===i&&!includeDisplayed)return;entry.cancel();entry.layer.remove();cache.delete(i);if(displayed===i){displayed=-1;output.textContent='';}}
 function start(){if(!active)return activate();}
 function getState(){const time=active&&displayed>=0?frames[displayed]?.time:null;return{active,time:Number.isFinite(time)?new Date(time).toISOString():null,playing:active&&playing};}
 function restoreState(state){if(!state||state.active!==true){if(active)stop();return Promise.resolve();}return activate({time:state.time,autoplay:false,restoring:true});}
 launch.onclick=onLaunch||start;if(!onLaunch){launch.addEventListener('pointerenter',warm,{once:true});launch.addEventListener('focus',warm,{once:true});}if(onPast){const past=document.createElement('button');past.type='button';past.textContent='Past hour';past.className='radar-switch';past.onclick=onPast;panel.querySelector('.radar-heading').insertBefore(past,close);}close.onclick=stop;play.onclick=()=>{restoreNotice='';scrubber.cancel();if(playing){pause();return;}if(!metadataReady){activate();return;}index=Number(slider.value);
  // A failed extension of the visible layer keeps its pixels but must issue a
  // new request on a manual retry instead of reusing the rejected promise.
  discardFailed(index,{includeDisplayed:true});
  playing=true;play.textContent='Ⅱ';play.setAttribute('aria-label','Pause forecast');show(index===frames.length-1&&displayed===index?0:index);};
 slider.oninput=()=>{restoreNotice='';pause();scrubber.seek(Number(slider.value));};slider.onchange=()=>{restoreNotice='';pause();scrubber.commit(Number(slider.value));};document.addEventListener('visibilitychange',()=>{if(document.hidden){pause();if(!active)clearFrames();}});
 map.on('movestart',()=>{if(active){generation++;pause();}});map.on('moveend',()=>{cancelAnimationFrame(viewportFrame);viewportFrame=0;if(active&&!slider.disabled){viewportFrame=requestAnimationFrame(()=>{viewportFrame=0;if(active){discardFailed(index);show(index);}});}else if(!active&&cache.size)clearFrames();});
 return{start,stop,warm,getState,restoreState,refreshStations,get active(){return active;}};
}
