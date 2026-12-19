import {test,after} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdirSync} from 'node:fs';
import {resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
const root=resolve('.'),primary=resolve('test-results','reminder-api-'+randomUUID()),restored=resolve('test-results','reminder-restored-'+randomUUID());
let child,base;
function start(data){mkdirSync(data,{recursive:true});return new Promise((yes,no)=>{let out='',err='';child=spawn(process.execPath,['server/index.js','--production'],{cwd:root,env:{...process.env,PORT:'0',ELO_DATA_DIR:data,ELO_SYNC_HOST:''},windowsHide:true,stdio:['ignore','pipe','pipe']});let timer=setTimeout(()=>no(Error('Backend timeout '+err)),15000);child.stdout.on('data',b=>{out+=b;const m=out.match(/ELO_READY:(\d+)/);if(m){clearTimeout(timer);base='http://127.0.0.1:'+m[1];yes();}});child.stderr.on('data',b=>err+=b);child.once('error',e=>{clearTimeout(timer);no(e);});child.once('exit',code=>{if(!out.includes('ELO_READY')){clearTimeout(timer);no(Error('Exit '+code+' '+err));}});});}
function stop(){return new Promise(yes=>{if(!child||child.exitCode!==null)return yes();child.once('exit',yes);child.kill();});}
async function request(path,body,method=body===undefined?'GET':'POST'){let r=await fetch(base+'/api'+path,{method,headers:body instanceof FormData?{}:{'Content-Type':'application/json'},body:body===undefined?undefined:body instanceof FormData?body:JSON.stringify(body)});return{status:r.status,value:await r.json()};}
after(stop);
test('agenda HTTP: linked notes, calendar, actions, backups and reopen offline',async t=>{
 await start(primary);let note,reminder,daily,copy,backupBytes;const tomorrow=Date.now()+86400000;
 await t.test('create event with note and steps; edit and filter actual calendar',async()=>{
  let r=await request('/notes',{notebook_id:'personal',title:'Pauta agenda',content:'Funciona offline'});assert.equal(r.status,201);note=r.value;
  r=await request('/reminders',{title:'Reunião offline',kind:'event',due_at:tomorrow,end_at:tomorrow+3600000,note_id:note.id,steps:[{text:'Levar pauta',done:false}],alarm:false});assert.equal(r.status,201);reminder=r.value;
  r=await request('/reminders/'+reminder.id,{title:'Reunião revisada',steps:[{text:'Levar pauta',done:true}]},'PATCH');assert.equal(r.status,200);assert.equal(r.value.steps[0].done,true);
  r=await request('/reminders?from='+(tomorrow-1)+'&to='+(tomorrow+7200000));assert.ok(r.value.reminders.some(x=>x.id===reminder.id));assert.ok(r.value.occurrences.some(x=>x.id===reminder.id&&x.occurrence_at===tomorrow));
  r=await request('/reminders?from='+(tomorrow+7200000)+'&to='+(tomorrow+86400000));assert.ok(!r.value.reminders.some(x=>x.id===reminder.id));
 });
 await t.test('validate invalid payloads as 400 rather than corrupting data',async()=>{
  for(const body of [{title:null},{title:42},{title:'Bad date',due_at:'invalid'},{title:'Bad note',note_id:'does-not-exist'},{title:'Bad steps',steps:[1]}])assert.equal((await request('/reminders',body)).status,400,JSON.stringify(body));
 });
 await t.test('notify recurring then complete once; snooze fired occurrence preserves series',async()=>{
  let r=await request('/reminders',{title:'Recorrente',due_at:Date.now()-60000,repeat:'daily',alarm:true});assert.equal(r.status,201);daily=r.value;
  r=await request('/reminders/due');assert.ok(r.value.reminders.some(x=>x.id===daily.id));
  r=await request('/reminders/'+daily.id+'/notified',{due_at:daily.due_at});const next=r.value.due_at;assert.ok(next>Date.now());
  r=await request('/reminders/'+daily.id+'/complete',{due_at:daily.due_at});assert.equal(r.value.due_at,next);
  r=await request('/reminders/'+daily.id+'/snooze',{minutes:10,due_at:daily.due_at});copy=r.value;assert.equal(r.status,200);assert.notEqual(copy.id,daily.id);assert.equal(copy.repeat,'none');assert.ok(Math.abs(copy.due_at-Date.now()-600000)<3000);
  r=await request('/reminders/'+daily.id);assert.equal(r.value.due_at,next);
 });
 await t.test('stale delivery does not acknowledge a user edited reminder',async()=>{
  let r=await request('/reminders',{title:'Editável',due_at:Date.now()-1000,alarm:true}),old=r.value;
  await request('/reminders/'+old.id,{due_at:Date.now()+120000},'PATCH');
  r=await request('/reminders/'+old.id+'/notified',{due_at:old.due_at});assert.equal(r.value.notified_at,null);
  r=await request('/reminders/'+old.id+'/complete',{due_at:old.due_at});assert.equal(r.status,409);
 });
 await t.test('monthly projection clamps February and recovers March 31',async()=>{
  const jan=Date.UTC(2028,0,31,15),feb=Date.UTC(2028,1,29,15),mar=Date.UTC(2028,2,31,15);
  let r=await request('/reminders',{title:'Mensal31',due_at:jan,repeat:'monthly',timezone:'America/Fortaleza'});assert.equal(r.status,201);const id=r.value.id;
  r=await request('/reminders?from='+jan+'&to='+Date.UTC(2028,3,1));const dates=r.value.occurrences.filter(x=>x.id===id).map(x=>x.occurrence_at);assert.deepEqual(dates,[jan,feb,mar]);
 });
 await t.test('backup contains reminders, then restart preserves them',async()=>{
  let r=await fetch(base+'/api/backup');assert.equal(r.status,200);backupBytes=new Uint8Array(await r.arrayBuffer());assert.ok(backupBytes.length>1000);
  await stop();await start(primary);let item=await request('/reminders/'+reminder.id);assert.equal(item.value.title,'Reunião revisada');assert.equal(item.value.note_id,note.id);assert.equal(item.value.steps[0].done,true);
  assert.equal((await request('/storage')).value.integrity,'ok');
 });
 await t.test('restore into a second database retains note FK and reminder without duplication',async()=>{
  await stop();await start(restored);
  for(let i=0;i<2;i++){const form=new FormData();form.append('file',new Blob([backupBytes]),'agenda.elo');let r=await request('/backup/restore',form);assert.equal(r.status,200,JSON.stringify(r.value));}
  let r=await request('/reminders/'+reminder.id);assert.equal(r.value.note_id,note.id);assert.equal(r.value.title,'Reunião revisada');
  r=await request('/reminders');assert.equal(r.value.reminders.filter(x=>x.id===reminder.id).length,1);assert.ok(r.value.reminders.some(x=>x.id===copy.id));
 });
 await t.test('complete and delete take item out of pending and calendar lists',async()=>{
  let r=await request('/reminders/'+reminder.id+'/complete',{due_at:reminder.due_at});assert.equal(r.value.completed,true);
  r=await request('/reminders?status=pending');assert.ok(!r.value.reminders.some(x=>x.id===reminder.id));
  r=await request('/reminders/'+reminder.id,undefined,'DELETE');assert.equal(r.status,200);
  assert.equal((await request('/reminders/'+reminder.id)).status,404);
 });
});
