import {performance,monitorEventLoopDelay} from 'node:perf_hooks';
import {mkdirSync,writeFileSync,statSync} from 'node:fs';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import {openDatabase,upsertChat,saveMessages,createNote,transaction,searchQuery,parseWhatsAppText} from '../server/database.js';
const dir=join(process.cwd(),'test-results','performance-'+Date.now());mkdirSync(dir,{recursive:true});
const file=join(dir,'elo.sqlite');let db=openDatabase(file);const count=25000,batchSize=100;
const rssBefore=process.memoryUsage().rss;const timing={};
const ms=fn=>{let start=performance.now(),value=fn();return{ms:Number((performance.now()-start).toFixed(3)),value};};
const round=n=>Number(n.toFixed(3));
for(let i=0;i<5;i++)upsertChat(db,{id:'perf-'+i+'@g.us',name:'Grupo sintético '+i,is_group:true});
let source=Array.from({length:count},(_,i)=>({id:'perf-'+String(i).padStart(7,'0'),chat_id:'perf-'+(i%5)+'@g.us',sender:'Participante '+i%12,body:'Mensagem sintética de planejamento e inspiração número '+i+' para o teste de desempenho. '+(i%100===0?'agendamentoextra ':'')+'Texto preservado offline com busca e organização.',sent_at:1766100000000+Math.floor(i/3)*1000}));
const delay=monitorEventLoopDelay({resolution:10});delay.enable();await new Promise(r=>setTimeout(r,15));let added=0,maxBatch=0;let start=performance.now();
for(let i=0;i<source.length;i+=batchSize){let t=ms(()=>saveMessages(db,source.slice(i,i+batchSize)));added+=t.value;maxBatch=Math.max(maxBatch,t.ms);await new Promise(r=>setImmediate(r));}
timing.insert25000Ms=round(performance.now()-start);timing.maxBatch100Ms=maxBatch;assert.equal(added,count);
let duplicateAdded=0;start=performance.now();for(let i=0;i<source.length;i+=batchSize){duplicateAdded+=saveMessages(db,source.slice(i,i+batchSize));await new Promise(r=>setImmediate(r));}timing.duplicate25000Ms=round(performance.now()-start);assert.equal(duplicateAdded,0);
let noteInsert=ms(()=>transaction(db,()=>{for(let i=0;i<3000;i++)createNote(db,{notebook_id:'personal',title:'Nota sintética '+i,content:'Teste de planejamento para pesquisar texto offline '+i,tags:['teste','planejamento']});}));timing.insert3000NotesMs=noteInsert.ms;
let fts=db.prepare('SELECT rowid,body FROM messages_fts WHERE messages_fts MATCH ? LIMIT 50');let samples=[];for(let i=0;i<100;i++){let t=ms(()=>fts.all(searchQuery('agendamentoextra')));assert.equal(t.value.length,50);samples.push(t.ms);}samples.sort((a,b)=>a-b);timing.ftsMessageP50Ms=samples[50];timing.ftsMessageP95Ms=samples[95];
let nf=db.prepare('SELECT rowid,title FROM notes_fts WHERE notes_fts MATCH ? LIMIT 60');samples=[];for(let i=0;i<100;i++){let t=ms(()=>nf.all(searchQuery('planejamento')));assert.equal(t.value.length,60);samples.push(t.ms);}samples.sort((a,b)=>a-b);timing.ftsNoteP95Ms=samples[95];
let page=db.prepare('SELECT * FROM messages WHERE sent_at < ? OR (sent_at=? AND id<?) ORDER BY sent_at DESC,id DESC LIMIT 50');let before=Number.MAX_SAFE_INTEGER,beforeId='\uffff',seen=new Set(),pages=0,pageMax=0;start=performance.now();
while(true){let t=ms(()=>page.all(before,before,beforeId)),rows=t.value;pageMax=Math.max(pageMax,t.ms);if(!rows.length)break;for(let m of rows){assert.ok(!seen.has(m.id));seen.add(m.id);}let last=rows.at(-1);before=last.sent_at;beforeId=last.id;pages++;}
timing.walk500PagesMs=round(performance.now()-start);timing.maxPage50Ms=pageMax;assert.equal(seen.size,count);
const text=Array.from({length:25000},(_,i)=>'18/12/2026, 10:00 - Ana: teste sintético '+i).join('\n');let parsed=ms(()=>parseWhatsAppText(text,{chatId:'perf-txt'}));timing.parse25000TxtMs=parsed.ms;assert.equal(parsed.value.length,25000);
await new Promise(r=>setTimeout(r,15));delay.disable();timing.maxEventLoopDelayMs=round(delay.max/1e6);timing.meanEventLoopDelayMs=round(delay.mean/1e6);
assert.equal(db.prepare('PRAGMA quick_check').get().quick_check,'ok');const expectedNotes=db.prepare('SELECT COUNT(*) n FROM notes').get().n;db.close();let reopen=ms(()=>openDatabase(file));db=reopen.value;timing.reopenMs=reopen.ms;assert.equal(db.prepare('SELECT COUNT(*) n FROM messages').get().n,count);assert.equal(db.prepare('SELECT COUNT(*) n FROM notes').get().n,expectedNotes);assert.equal(db.prepare('PRAGMA quick_check').get().quick_check,'ok');db.close();
const report={messages:count,notes:expectedNotes,batchSize,allAssertionsPassed:true,added,duplicateAdded,pages,timing,memory:{rssBeforeMiB:round(rssBefore/1024**2),rssAfterMiB:round(process.memoryUsage().rss/1024**2)},databaseSizeMiB:round(statSync(file).size/1024**2),scope:'Synthetic data, local Node/SQLite only; not real WhatsApp or GUI responsiveness. Includes intentionally synchronous 3000-note transaction and 25000-line TXT parse.',path:file};
writeFileSync(join(dir,'report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));
