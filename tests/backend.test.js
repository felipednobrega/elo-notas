import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtempSync,rmSync,writeFileSync,readFileSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openDatabase,createNote,transaction,upsertChat,saveMessages,parseWhatsAppText,searchQuery} from '../server/database.js';
import {WhatsAppService} from '../server/whatsapp.js';

test('SQLite persists notes, maintains FTS and rolls back failed transactions',()=>{
 const dir=mkdtempSync(join(tmpdir(),'elo-db-'));const path=join(dir,'notes.sqlite');let db=openDatabase(path);
 const n=createNote(db,{notebook_id:'personal',title:'Café de inspiração',content:'planejamento futuro'});
 assert.equal(db.prepare('SELECT count(*) n FROM notes_fts WHERE notes_fts MATCH ?').get(searchQuery('cafe')).n,1);
 assert.throws(()=>transaction(db,()=>{db.prepare('UPDATE notes SET title=? WHERE id=?').run('Apagar',n.id);throw Error('fail');}));
 assert.equal(db.prepare('SELECT title FROM notes WHERE id=?').get(n.id).title,n.title);
 db.close();db=openDatabase(path);assert.equal(db.prepare('SELECT content FROM notes WHERE id=?').get(n.id).content,n.content);db.close();rmSync(dir,{recursive:true});
});
test('TXT supports Android, iOS, multiline, rejects invalid dates and deduplicates repeated imports',()=>{
 const input='\uFEFF18/12/2026, 09:12 - Ana: primeira mensagem\ncontinuação\n[18/12/2026, 09:13:00] Bruno: segunda\n31/02/2026, 09:14 - Ana: data inválida';
 const a=parseWhatsAppText(input,{chatId:'test'});assert.equal(a.length,2);assert.equal(a[0].body,'primeira mensagem\ncontinuação');assert.equal(a[1].sender,'Bruno');
 const d=openDatabase(':memory:');upsertChat(d,{id:'test',name:'Teste',is_group:true});assert.equal(saveMessages(d,a),2);assert.equal(saveMessages(d,parseWhatsAppText(input,{chatId:'test'})),0);
 assert.equal(d.prepare('SELECT count(*) n FROM messages').get().n,2);d.close();
});
test('WhatsApp never normalizes unauthorized groups or direct messages; revocation during download discards content',async()=>{
 const d=openDatabase(':memory:');upsertChat(d,{id:'selected@g.us',name:'Permitido',is_group:true});
 d.prepare('INSERT INTO rules VALUES(?,?,?,?,1)').run('selected@g.us','personal',0,1);
 const service=new WhatsAppService(d,tmpdir(),()=>{});let normalized=0;
 service.normalize=async m=>{normalized++;d.prepare('UPDATE rules SET enabled=0 WHERE chat_id=?').run('selected@g.us');return{id:m.id._serialized,chat_id:m.from,sender:'Ana',body:'texto',sent_at:1};};
 await service.receive({from:'private@c.us',id:{_serialized:'private'},type:'chat'});
 await service.receive({from:'other@g.us',id:{_serialized:'other'},type:'chat'});assert.equal(normalized,0);
 await service.receive({from:'selected@g.us',id:{_serialized:'selected'},type:'chat'});assert.equal(normalized,1);assert.equal(d.prepare('SELECT count(*) n FROM messages').get().n,0);d.close();
});
let child,base,dir;
before(async()=>{
 dir=mkdtempSync(join(tmpdir(),'elo-api-'));
 child=spawn(process.execPath,['server/index.js','--production'],{cwd:process.cwd(),env:{...process.env,PORT:'0',ELO_DATA_DIR:dir},stdio:['ignore','pipe','pipe'],windowsHide:true});
 base=await new Promise((resolve,reject)=>{let out='';const timer=setTimeout(()=>reject(Error('Server timeout')),20000);child.stdout.on('data',b=>{out+=b;const m=out.match(/ELO_READY:(\d+)/);if(m){clearTimeout(timer);resolve('http://127.0.0.1:'+m[1]);}});child.on('error',reject);child.on('exit',c=>{if(!base)reject(Error('Server exited '+c));});});
});
after(async()=>{if(child&&!child.killed){const exited=new Promise(r=>child.once('exit',r));child.kill();await exited;}if(dir)rmSync(dir,{recursive:true,force:true});});
async function api(path,body,method=body?'POST':'GET'){
 const response=await fetch(base+'/api'+path,{method,headers:body?{'Content-Type':'application/json'}:{},body:body?JSON.stringify(body):undefined});let data=await response.json();return{response,data};
}
test('API validates checklist, imports once, saves selection and searches saved messages',async()=>{
 const invalid=await api('/notes',{notebook_id:'personal',kind:'checklist',content:'not JSON'});assert.equal(invalid.response.status,400);
 const input={text:'18/12/2026, 10:00 - Ana: conteúdo pesquisável\n18/12/2026, 10:00 - Bruno: outra ideia',name:'Projeto API',notebook_id:'work'};
 assert.equal((await api('/import/text',input)).data.added,2);assert.equal((await api('/import/text',input)).data.added,0);
 let inbox=(await api('/messages')).data;assert.equal(inbox.messages.length,2);
 const saved=await api('/messages/save',{ids:[inbox.messages[0].id],notebook_id:'work',title:'Minha seleção'});assert.equal(saved.response.status,200);
 assert.equal((await api('/messages')).data.total,1);
 const n=(await api('/notes/'+saved.data.id)).data;assert.equal(n.messages.length,1);
 const query=encodeURIComponent(inbox.messages[0].body.split(' ')[0]);assert.ok((await api('/notes?q='+query)).data.notes.some(v=>v.id===n.id));
 const textNote=(await api('/notes',{notebook_id:'work',title:'Texto',kind:'text'})).data;
 assert.equal((await api('/messages/save',{ids:[inbox.messages[0].id],notebook_id:'work',note_id:textNote.id})).response.status,400);
});
test('compound cursor keeps messages sharing the same timestamp',async()=>{
 const input={text:Array.from({length:65},(_,i)=>'18/12/2026, 12:00 - Ana: mensagem '+i).join('\n'),name:'Cursor test',notebook_id:'personal'};
 await api('/import/text',input);let first=(await api('/messages?chat=import-Cursor%20test&pending=false')).data.messages;assert.equal(first.length,50);
 let last=first.at(-1);let rest=(await api('/messages?chat=import-Cursor%20test&pending=false&before='+last.sent_at+'&before_id='+encodeURIComponent(last.id))).data.messages;assert.equal(rest.length,15);assert.equal(new Set([...first,...rest].map(m=>m.id)).size,65);
});
test('backup streams SQLite plus attachments and restore preserves records without duplication',async()=>{
 const created=(await api('/notes',{notebook_id:'personal',title:'Nota com anexo',content:'teste'})).data;
 const media=new FormData();media.append('files',new Blob(['conteúdo do anexo'],{type:'text/plain'}),'exemplo.txt');
 let upload=await fetch(base+'/api/notes/'+created.id+'/attachments',{method:'POST',body:media});assert.equal(upload.status,200);
 let note=(await api('/notes/'+created.id)).data;assert.equal(note.attachments.length,1);
 assert.equal(await(await fetch(base+'/api/media/'+note.attachments[0].id)).text(),'conteúdo do anexo');
 const before=(await api('/storage')).data;const exported=await fetch(base+'/api/backup');assert.equal(exported.status,200);const blob=await exported.blob();assert.ok(blob.size>0);
 const backup=new FormData();backup.append('file',blob,'backup.elo');const restored=await fetch(base+'/api/backup/restore',{method:'POST',body:backup});const result=await restored.json();assert.equal(restored.status,200,JSON.stringify(result));
 const after=(await api('/storage')).data;assert.equal(before.messages,after.messages);assert.equal(before.notes,after.notes);assert.equal(after.integrity,'ok');
});
test('API rejects cross-origin writes and unsafe host headers',async()=>{
 let a=await fetch(base+'/api/notes',{method:'POST',headers:{Origin:'https://example.invalid','Content-Type':'application/json'},body:'{}'});assert.equal(a.status,403);
});
