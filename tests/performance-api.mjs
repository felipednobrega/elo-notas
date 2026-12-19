import {spawn} from 'node:child_process';
import {readdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {performance} from 'node:perf_hooks';
const root=process.cwd();const dir=join(root,'test-results',readdirSync('test-results').filter(n=>n.startsWith('performance-')).sort().at(-1));
const child=spawn(process.execPath,['server/index.js','--production'],{cwd:root,env:{...process.env,PORT:'0',ELO_DATA_DIR:dir},windowsHide:true,stdio:['ignore','pipe','pipe']});let stderr='';child.stderr.on('data',b=>stderr+=b.toString());
const origin=await new Promise((resolve,reject)=>{let out='';const t=setTimeout(()=>reject(Error('start timeout')),15000);child.stdout.on('data',b=>{out+=b.toString();const m=out.match(/ELO_READY:(\d+)/);if(m){clearTimeout(t);resolve('http://127.0.0.1:'+m[1]);}});child.once('error',reject);child.once('exit',c=>{if(!out.includes('ELO_READY'))reject(Error(stderr||'exit '+c));});});
const result={scope:'API local com 25.000 mensagens e 3.006 notas sintéticas',paths:{}};
try{
for(const path of ['/api/state','/api/messages?pending=false','/api/messages?pending=false&q=agendamentoextra','/api/notes','/api/notes?q=planejamento']){
let times=[];for(let i=0;i<15;i++){let t=performance.now();let r=await fetch(origin+path);let data=await r.json();if(!r.ok)throw Error(JSON.stringify(data));times.push(performance.now()-t);}times.sort((a,b)=>a-b);result.paths[path]={medianMs:+times[7].toFixed(2),p95Ms:+times[14].toFixed(2)};
}
const body={text:Array.from({length:25000},(_,i)=>'18/12/2026, 11:00 - Ana: teste importado '+i).join('\n'),name:'Carga TXT 25000',notebook_id:'personal'};let importStart=performance.now();let importPromise=fetch(origin+'/api/import/text',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}).then(async r=>{if(!r.ok)throw Error(await r.text());return r.json();});
await new Promise(r=>setTimeout(r,25));const responsivenessStart=performance.now();let state=await fetch(origin+'/api/state');if(!state.ok)throw Error('state '+state.status);await state.json();result.stateDuringImportMs=+(performance.now()-responsivenessStart).toFixed(2);result.importResult=await importPromise;result.import25000TxtHttpMs=+(performance.now()-importStart).toFixed(2);
result.stderr=stderr;console.log(JSON.stringify(result,null,2));writeFileSync(join(dir,'api-report.json'),JSON.stringify(result,null,2));
}finally{child.kill();}
