import assert from 'node:assert/strict';
import {createFutureRadar,forecastFrames} from '../future-radar.js';
const now=Date.parse('2026-11-25T17:00:00Z'),init=new Date(now-2*3600000).toISOString(),frames=forecastFrames(init,now);
assert.equal(frames.length,25);
assert.equal(frames[0].time,now);
assert.equal(frames.at(-1).time,now+6*3600000);
assert(frames.every((frame,i)=>i===0||frame.time-frames[i-1].time===900000));
class Element{
 constructor(tag){this.tagName=tag;this.children=[];this.dataset={};this.className='';this.attributes={};this.classList={add(){},remove(){}};this.handlers={};}
 append(...nodes){this.children.push(...nodes);for(const n of nodes)n.parentElement=this;}
 setAttribute(key,value){this.attributes[key]=value;}
 addEventListener(name,handler){this.handlers[name]=handler;}
 focus(){}
 set innerHTML(value){if(value.includes('radar-controls')){const status=new Element('small');status.className='radar-status';this.append(new Element('button'),new Element('button'),new Element('input'),new Element('output'),status);}}
 querySelectorAll(s){return this.children.flatMap(n=>[...(n.tagName===s||'.'+n.className===s?[n]:[]),...n.querySelectorAll(s)]);}
 querySelector(s){return this.querySelectorAll(s)[0]||null;}
 dispatchClick(){if(!this.disabled)this.onclick();}
}
const layers=new Map(),timers=new Map(),events={};let sequence=0,metadataRequests=0,failMetadata=true,maxLayers=0,latestOptions;
const shell=new Element('main'),container=new Element('div');shell.append(container);
const map={getContainer:()=>container,getSize:()=>({x:390,y:700}),on:(name,fn)=>{events[name]=fn;}};
function gridLayer(url,options){
 latestOptions=options;
 const lead=Number(url.match(/REFD-F(\d{4})/)[1]),index=frames.findIndex(frame=>frame.lead===lead);
 return{handlers:new Map(), opacity:options.opacity,
  on(name,fn){if(!this.handlers.has(name))this.handlers.set(name,new Set());this.handlers.get(name).add(fn);},
  off(name,fn){this.handlers.get(name)?.delete(fn);},
  emit(name){for(const fn of this.handlers.get(name)||[])fn();},
  addTo(){layers.set(index,this);maxLayers=Math.max(maxLayers,layers.size);this.emit('loading');},
  setOpacity(value){this.opacity=value;},
  remove(){if(layers.get(index)===this)layers.delete(index);}
 };
}
const tick=async()=>{for(let i=0;i<12;i++)await Promise.resolve();};
function runTimer(delay){const timer=[...timers].find(([,t])=>t.ms===delay);assert(timer,'expected timer '+delay);timers.delete(timer[0]);timer[1].fn();}
Object.assign(globalThis,{document:{body:new Element('body'),hidden:false,createElement:t=>new Element(t),addEventListener(name,fn){events[name]=fn;}},L:{tileLayer:gridLayer},requestAnimationFrame:fn=>setTimeout(fn,0),cancelAnimationFrame:id=>timers.delete(id)});
globalThis.setTimeout=(fn,ms)=>{const id=++sequence;timers.set(id,{fn,ms});return id;};
globalThis.clearTimeout=id=>timers.delete(id);
Date.now=()=>now;
globalThis.fetch=async(url,{signal}={})=>{assert.match(String(url),/refd_1080\.json$/);assert(signal);metadataRequests++;if(failMetadata)throw Error('Fixture metadata outage.');return{ok:true,json:async()=>({model_init_utc:init})};};
const radar=createFutureRadar(map,{weatherReadings:{getReadings:()=>[],forecast(){}},onStart(){},onClose(){}});
const launch=shell.querySelector('.radar-launch'),panel=shell.querySelector('.future-radar'),[close,play]=panel.querySelectorAll('button'),label=panel.querySelector('output'),status=panel.querySelector('.radar-status');
launch.dispatchClick();await tick();
assert.equal(radar.getState().time,null);
assert.match(status.textContent,/Tap Play to retry/);
assert.equal(play.disabled,false,'a failed metadata request exposes a retry without closing');
assert.equal(metadataRequests,1);
failMetadata=false;play.dispatchClick();await tick();
assert.equal(metadataRequests,2);
assert.deepEqual([...layers.keys()],[0,1],'cold launch starts the first frame, plus only one lookahead');
assert.equal(latestOptions.maxNativeZoom,9);
assert.equal(label.textContent,'');
assert(radar.getState().playing);
layers.get(0).emit('load');await tick();
const firstLabel=label.textContent;
assert.match(firstLabel,/11:00 AM CST/);
assert.deepEqual([...layers.keys()],[0,1,2],'two-frame rolling buffer');
layers.get(2).emit('load');
runTimer(1000);await tick();
assert.match(status.textContent,/Loading.*11:15 AM CST.*Still showing.*11:00 AM CST/);
assert.equal(label.textContent,firstLabel);
assert.equal(layers.get(0).opacity,.65);
runTimer(7000);await tick();
assert.equal(radar.getState().time,new Date(frames[2].time).toISOString(),'stalled frame skipped, the already loaded future frame continues');
assert.match(label.textContent,/11:30 AM CST/);
assert.match(status.textContent,/Skipped 1 unavailable forecast frame/);
assert.equal(layers.get(2).opacity,.65);
runTimer(1000);await tick();
const broken=i=>{const layer=layers.get(i);assert(layer);layer.emit('tileerror');layer.emit('load');};
for(const i of [3,4,5]){broken(i);await tick();}
assert.equal(radar.getState().time,new Date(frames[2].time).toISOString());
assert.equal(radar.getState().playing,false);
assert.match(status.textContent,/11:30 AM CST.*Tap Play to retry/);
assert.equal(layers.size,1,'dead look-ahead requests removed after three consecutive gaps');
assert(maxLayers<=4,'at most displayed, in progress and two look-ahead frames');
play.dispatchClick();await tick();layers.get(5).emit('load');await tick();
assert.equal(radar.getState().time,new Date(frames[5].time).toISOString(),'manual retry makes a fresh request for the failed frame');
play.dispatchClick();assert.equal(radar.getState().playing,false);
close.dispatchClick();assert.equal(layers.size,0);assert.equal(timers.size,0);
// When both initial frames stall, they share the same 7 s window rather than
// timing out in three serial attempts. No frame or timestamp is invented.
launch.dispatchClick();await tick();
assert.deepEqual([...layers.keys()],[0,1]);
runTimer(7000);runTimer(7000);await tick();
assert.equal(radar.getState().time,null);assert.equal(label.textContent,'');assert.equal(radar.getState().playing,false);assert.equal(layers.size,0);
assert.match(status.textContent,/Tap Play to retry/);
close.dispatchClick();
launch.dispatchClick();await tick();
layers.get(0).emit('load');await tick();
runTimer(1000);await tick();const unsuccessful=layers.get(1);
events.movestart();unsuccessful.emit('tileerror');unsuccessful.emit('load');await tick();
events.moveend();runTimer(0);await tick();
assert.notEqual(layers.get(1),unsuccessful,'new viewport sends a fresh request for an already rejected target');
layers.get(1).emit('load');await tick();
assert.equal(radar.getState().time,new Date(frames[1].time).toISOString());assert.equal(radar.getState().playing,false,'panning leaves playback paused');
close.dispatchClick();assert.equal(layers.size,0);assert.equal(timers.size,0);
console.log('PASS compact launch, six-hour forecast-only range, initial metadata retry, bounded prefetch, explicit retained timestamp on timeout, skip, total-outage pause, tile retry and cleanup');
