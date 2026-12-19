import {spawn}from'node:child_process';
import {readFileSync,mkdirSync,existsSync}from'node:fs';
import {createHash,randomUUID}from'node:crypto';
import {resolve,join}from'node:path';
const root=resolve('.'),pack=join(root,'release/1.1.0/win-unpacked/resources/app'),runtime=join(root,'release/1.1.0/win-unpacked/resources/runtime/node.exe'),data=join(root,'test-results/package-agenda-'+randomUUID());
mkdirSync(data,{recursive:true});
const hash=p=>createHash('sha256').update(readFileSync(p)).digest('hex');
const comparisons={};
for(const p of ['desktop/main.cjs','desktop/preload.cjs','desktop/reminder-scheduler.cjs','server/reminder-store.js','src/reminders/model.js']){const source=hash(join(root,p)),packaged=hash(join(pack,p));comparisons[p]={same:source===packaged,source,packaged};if(source!==packaged)throw Error('Packaged source is stale: '+p);}
if(!existsSync(join(pack,'src/reminders/model.js')))throw Error('Shared reminder model missing');
const env={...process.env,PORT:'0',ELO_DATA_DIR:data,ELO_SYNC_HOST:'',ELO_DESKTOP:'1'};delete env.NODE_OPTIONS;delete env.NODE_PATH;
let child,base,stderr='',out='';const started=performance.now();
try{
 await new Promise((yes,no)=>{child=spawn(runtime,[join(pack,'server/index.js'),'--production'],{cwd:pack,env,windowsHide:true,stdio:['ignore','pipe','pipe']});const timer=setTimeout(()=>no(Error('Startup timeout '+stderr)),20000);child.stdout.on('data',b=>{out+=b;const m=out.match(/ELO_READY:(\d+)/);if(m){clearTimeout(timer);base='http://127.0.0.1:'+m[1];yes();}});child.stderr.on('data',b=>stderr+=b);child.once('error',e=>{clearTimeout(timer);no(e);});child.once('exit',c=>{if(!base){clearTimeout(timer);no(Error('Startup exit '+c+' '+stderr));}});});
 const startupMs=performance.now()-started;
 const req=async(path,body,method=body===undefined?'GET':'POST')=>{const r=await fetch(base+path,{method,headers:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});const v=await r.json();if(!r.ok)throw Error(path+': '+r.status+' '+JSON.stringify(v));return v;};
 const state=await req('/api/state');if(!state.desktop)throw Error('Not desktop mode');
 const due=Date.now()-1000;
 const item=await req('/api/reminders',{title:'Package agenda verification',due_at:due,alarm:true,steps:[{text:'Verify bundle',done:false}]});
 const list=await req('/api/reminders');if(!list.reminders.some(r=>r.id===item.id))throw Error('Created reminder not listed');
 const before=await req('/api/reminders/due');if(!before.reminders.some(r=>r.id===item.id))throw Error('Due reminder missing');
 const ack=await req('/api/reminders/'+item.id+'/notified',{due_at:due});if(!ack.notified_at)throw Error('Reminder ack not persisted');
 const after=await req('/api/reminders/due');if(after.reminders.some(r=>r.id===item.id))throw Error('Ack reminder remains due');
 const storage=await req('/api/storage');if(storage.integrity!=='ok')throw Error('DB integrity failed');
 const response=await fetch(base+'/'),html=await response.text();if(response.status!==200||!html.includes('id="root"'))throw Error('Frontend not served');
 const assets=[...html.matchAll(/(?:src|href)="(\/assets\/[^\"]+)"/g)].map(m=>m[1]);
 if(!assets.length)throw Error('Frontend assets missing');
 for(const asset of assets){const r=await fetch(base+asset);if(r.status!==200)throw Error('Missing asset '+asset);}
 console.log(JSON.stringify({result:'PASS',runtime,startupMs:Math.round(startupMs),comparisons,reminderId:item.id,integrity:storage.integrity,assetCount:assets.length,assets,stderr,data},null,2));
}finally{if(child&&child.exitCode===null)await new Promise(yes=>{child.once('exit',yes);child.kill();});}
