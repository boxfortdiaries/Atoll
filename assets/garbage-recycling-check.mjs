import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
const CHROME='/opt/meta-chromium/chrome';
const url=process.argv[2];
const profile=await mkdtemp(join(tmpdir(),'atoll-feature-'));
const chrome=spawn(CHROME,['--headless=new','--no-sandbox','--disable-dev-shm-usage','--mute-audio','--no-proxy-server','--remote-debugging-port=0','--remote-allow-origins=*','--window-size=390,844','--force-device-scale-factor=1','--use-gl=angle','--use-angle=swiftshader-webgl','--enable-unsafe-swiftshader',`--user-data-dir=${profile}`,url],{stdio:['ignore','ignore','pipe']});
let err=''; const ws=await new Promise((res,rej)=>{let done=false;const to=setTimeout(()=>rej(new Error(err)),12000);chrome.stderr.on('data',b=>{err+=b;const m=err.match(/DevTools listening on (ws:\/\/[^\s]+)/);if(m&&!done){done=true;clearTimeout(to);res(m[1])}});});
const u=new URL(ws),base=`http://${u.hostname}:${u.port}`;let target;
for(let i=0;i<80;i++){const t=await fetch(base+'/json/list').then(r=>r.json());target=t.find(x=>x.type==='page'&&x.url.startsWith(url));if(target)break;await new Promise(r=>setTimeout(r,100));}
const sock=new WebSocket(target.webSocketDebuggerUrl);let id=1,p=new Map();sock.addEventListener('message',e=>{const m=JSON.parse(String(e.data));if(m.id&&p.has(m.id)){const x=p.get(m.id);p.delete(m.id);m.error?x.reject(m.error):x.resolve(m.result)}});await new Promise((r,j)=>{sock.addEventListener('open',r,{once:true});sock.addEventListener('error',j,{once:true})});
const send=(method,params={})=>new Promise((resolve,reject)=>{const n=id++;p.set(n,{resolve,reject});sock.send(JSON.stringify({id:n,method,params}))});
await send('Runtime.enable');
const ev=async expr=>{const r=await send('Runtime.evaluate',{expression:expr,awaitPromise:true,returnByValue:true});if(r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value;};
for(let i=0;i<200;i++){if(await ev("Boolean(window.AtollTest && document.readyState==='complete')"))break;await new Promise(r=>setTimeout(r,100));}
const result=await ev(`(async()=>{const initial=window.AtollTest.garbage();const placed=window.AtollTest.setGarbageNearBoat();await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));const collected=window.AtollTest.collectGarbage();const afterPickupToast=document.getElementById('toast')?.textContent||'';const recycled=window.AtollTest.recycleGarbage();const afterRecycleToast=document.getElementById('toast')?.textContent||'';return {version:window.AtollBuildInfo.version,initial,placed,collected,afterPickupToast,recycled,afterRecycleToast,features:window.AtollBuildInfo.features.filter(x=>x.includes('garbage')||x.includes('recycl'))};})()`);
console.log(JSON.stringify(result,null,2));
sock.close();chrome.kill('SIGTERM');await new Promise(r=>setTimeout(r,150));await rm(profile,{recursive:true,force:true});
