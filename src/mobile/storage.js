import {createReminderStore,reminderSchema,reminderColumns,validateReminder,mapReminder} from '../reminders/model.js';
import {profileSchema,profileColumns,validateProfile,emptyProfile} from '../profile/model.js';
import { Capacitor } from '@capacitor/core';
import { Filesystem, Directory, Encoding } from '@capacitor/filesystem';
import { CapacitorSQLite, SQLiteConnection } from '@capacitor-community/sqlite';
import {startupStep,errorMessage} from './startup.js';

let connection, opening, tail = Promise.resolve();
let whatsappStatus={status:'disconnected',qr:null,error:null,job:null};
window.addEventListener('elo-whatsapp',event=>{whatsappStatus=event.detail;});
const mediaUris = new Map();
const mediaLookups = new Map();
const SCHEMA_REVISION='elo-schema-v3';
const now = () => Date.now();
const uuid = () => crypto.randomUUID();
const text = (v, max = 1000000) => typeof v === 'string' && v.length <= max;
const fail = message => { throw new Error(message); };
const fold = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const mapNote = n => n ? { ...n, tags: JSON.parse(n.tags || '[]'), favorite: !!n.favorite, archived: !!n.archived, deleted: !!n.deleted } : null;
const schema = `
CREATE TABLE IF NOT EXISTS notebooks(id TEXT PRIMARY KEY,name TEXT NOT NULL,color TEXT NOT NULL,created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS chats(id TEXT PRIMARY KEY,name TEXT NOT NULL,is_group INTEGER NOT NULL DEFAULT 1,updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS notes(id TEXT PRIMARY KEY,notebook_id TEXT NOT NULL REFERENCES notebooks(id),title TEXT NOT NULL,content TEXT NOT NULL DEFAULT '',kind TEXT NOT NULL DEFAULT 'text',color TEXT NOT NULL DEFAULT 'white',tags TEXT NOT NULL DEFAULT '[]',favorite INTEGER NOT NULL DEFAULT 0,archived INTEGER NOT NULL DEFAULT 0,deleted INTEGER NOT NULL DEFAULT 0,source_chat_id TEXT REFERENCES chats(id),created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,search_text TEXT NOT NULL DEFAULT '');
CREATE INDEX IF NOT EXISTS notes_notebook_status ON notes(notebook_id,deleted,archived,updated_at DESC);
CREATE INDEX IF NOT EXISTS notes_status ON notes(deleted,archived,favorite,updated_at DESC);
CREATE TABLE IF NOT EXISTS messages(id TEXT PRIMARY KEY,chat_id TEXT NOT NULL REFERENCES chats(id),sender TEXT NOT NULL,body TEXT NOT NULL DEFAULT '',type TEXT NOT NULL DEFAULT 'chat',from_me INTEGER NOT NULL DEFAULT 0,sent_at INTEGER NOT NULL,media_path TEXT,media_name TEXT,media_mime TEXT,created_at INTEGER NOT NULL,search_text TEXT NOT NULL DEFAULT '');
CREATE INDEX IF NOT EXISTS messages_chat_time ON messages(chat_id,sent_at DESC,id DESC);
CREATE INDEX IF NOT EXISTS messages_time ON messages(sent_at DESC,id DESC);
CREATE TABLE IF NOT EXISTS note_messages(note_id TEXT NOT NULL REFERENCES notes(id),message_id TEXT NOT NULL REFERENCES messages(id),PRIMARY KEY(note_id,message_id));
CREATE INDEX IF NOT EXISTS note_messages_message ON note_messages(message_id);
CREATE TABLE IF NOT EXISTS dismissed_messages(message_id TEXT PRIMARY KEY REFERENCES messages(id));
CREATE TABLE IF NOT EXISTS attachments(id TEXT PRIMARY KEY,note_id TEXT NOT NULL REFERENCES notes(id),name TEXT NOT NULL,mime TEXT NOT NULL,size INTEGER NOT NULL,created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS attachments_note ON attachments(note_id);
CREATE TABLE IF NOT EXISTS rules(chat_id TEXT PRIMARY KEY REFERENCES chats(id),notebook_id TEXT NOT NULL REFERENCES notebooks(id),own_only INTEGER NOT NULL DEFAULT 0,include_media INTEGER NOT NULL DEFAULT 0,enabled INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT NOT NULL);
`;
const q = async (sql, values = []) => (await connection.query(sql, values)).values || [];
const one = async (sql, values = []) => (await q(sql, values))[0];
const run = (statement, values = []) => connection.run(statement, values, false);
const serial = fn => { const result = tail.catch(() => {}).then(async () => { await initMobileStorage(); return fn(); }); tail = result; return result; };
const changed = () => {window.dispatchEvent(new CustomEvent('elo-mobile-changed'));window.dispatchEvent(new CustomEvent('elo-data-changed'));};
async function atomic(fn) {
  await connection.beginTransaction();
  try { const result = await fn(); await connection.commitTransaction(); return result; }
  catch (error) { await connection.rollbackTransaction(); throw error; }
}
export async function initMobileStorage() {
  if (opening) return opening;
  opening = (async () => {
    if (!Capacitor.isNativePlatform()) throw new Error('O armazenamento móvel requer o aplicativo Android ou iOS.');
    const sqlite = new SQLiteConnection(CapacitorSQLite);
    await startupStep('Verificando o armazenamento local',()=>sqlite.checkConnectionsConsistency());
    connection = await startupStep('Conectando ao banco de notas',async()=>(await sqlite.isConnection('elo', false)).result ? sqlite.retrieveConnection('elo', false) : sqlite.createConnection('elo', false, 'no-encryption', 1, false));
    await startupStep('Abrindo suas notas',()=>connection.open());
    // Android execSQL rejects statements that return rows, including these PRAGMAs.
    await startupStep('Preparando o banco local',async()=>{
    await connection.execute('PRAGMA foreign_keys=ON;', false);
    await connection.query('PRAGMA journal_mode=WAL;');
    await connection.query('PRAGMA busy_timeout=5000;');
    const hasSettings=await one("SELECT name FROM sqlite_master WHERE type='table' AND name='settings'");
    const revision=hasSettings?await one('SELECT value FROM settings WHERE key=?',['schema_revision']):null;
    if(revision?.value!==SCHEMA_REVISION){
      await connection.execute(schema+reminderSchema+profileSchema, false);
      await run('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',['schema_revision',SCHEMA_REVISION]);
    }
    if (!(await one('SELECT id FROM notebooks LIMIT 1'))) {
      await atomic(async () => {
        for (const [id, name, color] of [['personal','Pessoal','purple'],['work','Trabalho','blue'],['ideas','Ideias & inspirações','slate'],['learning','Estudos','green']]) await run('INSERT INTO notebooks VALUES(?,?,?,?)', [id,name,color,now()]);
      });
    }
    });
    return connection;
  })().catch(error=>{
    // Never wait for a stalled native close, or open a second connection over
    // an operation that may still be running. The recovery action reloads.
    if(error?.code!=='ELO_STARTUP_TIMEOUT')Promise.resolve().then(()=>connection?.close()).catch(()=>{});
    throw Object.assign(new Error(errorMessage(error)),{code:error?.code});
  });
  return opening;
}
export async function getMobileDb() { await initMobileStorage(); return connection; }
export async function mobileMediaUrl(id) {
  if(typeof id!=='string'||!/^[a-zA-Z0-9_-]{1,100}$/.test(id))return '';
  if(mediaUris.has(id))return mediaUris.get(id);
  if(mediaLookups.has(id))return mediaLookups.get(id);
  const lookup=(async()=>{try{await Filesystem.stat({directory:Directory.Data,path:'media/'+id});const file=await Filesystem.getUri({directory:Directory.Data,path:'media/'+id});const url=Capacitor.convertFileSrc(file.uri);mediaUris.set(id,url);return url;}catch{return '';}finally{mediaLookups.delete(id);}})();
  mediaLookups.set(id,lookup);return lookup;
}
export async function persistMobileMedia(id, {base64}) {
  if (!/^[a-zA-Z0-9_-]{1,100}$/.test(id)) fail('Identificador de anexo inválido.');
  const data = base64?.replace(/^data:[^,]+,/, '');
  if (!text(data, 28 * 1024 * 1024) || !/^[A-Za-z0-9+/]*={0,2}$/.test(data)) fail('Anexo inválido ou maior que 20 MB.');
  await Filesystem.writeFile({directory:Directory.Data,path:'media/'+id,data,recursive:true});
  const uri = await Filesystem.getUri({directory:Directory.Data,path:'media/'+id});
  mediaUris.set(id,Capacitor.convertFileSrc(uri.uri));
  return id;
}
async function fileBase64(file) { return new Promise((resolve,reject)=>{const reader=new FileReader();reader.onerror=()=>reject(new Error('Não foi possível ler o arquivo.'));reader.onload=()=>resolve(String(reader.result).split(',')[1]);reader.readAsDataURL(file);}); }
async function noteById(id) { const n=mapNote(await one('SELECT * FROM notes WHERE id=?',[id]));if(!n)fail('Nota não encontrada.');return n; }
async function checkBook(id) { if(!await one('SELECT id FROM notebooks WHERE id=?',[id]))fail('Escolha um caderno válido.'); }
function validateNote(n) {
  if(!text(n.title,200)||!text(n.content)||!['text','checklist','chat'].includes(n.kind)||!text(n.color,100))fail('Conteúdo de nota inválido.');
  if(!Array.isArray(n.tags)||n.tags.length>20||n.tags.some(t=>!text(t,40)))fail('Etiquetas inválidas.');
  if(n.kind==='checklist'){let items;try{items=JSON.parse(n.content);}catch{fail('Lista de tarefas inválida.');}if(!Array.isArray(items)||items.some(i=>!i||!text(i.text,10000)||typeof i.done!=='boolean'))fail('Lista de tarefas inválida.');}
}
async function createNote(data) {
  await checkBook(data.notebook_id);
  const n={id:uuid(),notebook_id:data.notebook_id,title:data.title?.trim()||'Nota sem título',content:data.content||'',kind:data.kind||'text',color:data.color||'white',tags:data.tags||[],favorite:!!data.favorite,created_at:now(),updated_at:now()};validateNote(n);
  await run('INSERT INTO notes(id,notebook_id,title,content,kind,color,tags,favorite,created_at,updated_at,search_text) VALUES(?,?,?,?,?,?,?,?,?,?,?)',[n.id,n.notebook_id,n.title,n.content,n.kind,n.color,JSON.stringify(n.tags),n.favorite?1:0,n.created_at,n.updated_at,fold(n.title+' '+n.content+' '+n.tags.join(' '))]);
  return noteById(n.id);
}
const pendingClause = 'NOT EXISTS(SELECT 1 FROM note_messages nm WHERE nm.message_id=m.id) AND NOT EXISTS(SELECT 1 FROM dismissed_messages d WHERE d.message_id=m.id)';
function searchClauses(value,column,clauses,values) { for(const word of fold(value).match(/[\p{L}\p{N}_]+/gu)?.slice(0,20)||[]) { clauses.push(column+" LIKE ? ESCAPE '\\'");values.push('%'+word.replace(/[\\%_]/g,c=>'\\'+c)+'%'); } }
function cursor(params,clauses,values) { if(params.has('before')) { const before=Number(params.get('before'));if(!Number.isFinite(before))fail('Cursor inválido.');clauses.push('(m.sent_at<? OR(m.sent_at=? AND m.id<?))');values.push(before,before,params.get('beforeId')||params.get('before_id')||''); } }
export async function mobileApi(path, options = {}) {
  if(path.startsWith('/whatsapp/')){const {remoteApi}=await import('./sync.js');const result=await remoteApi(path,options);if(result?.status){whatsappStatus=result;changed();}return result;}
  return serial(async () => {
    const u=new URL(path,'https://elo.local'),p=u.pathname,params=u.searchParams,method=(options.method||'GET').toUpperCase();
    let body={};if(options.body&&!(options.body instanceof FormData)){try{body=typeof options.body==='string'?JSON.parse(options.body):options.body;}catch{fail('Dados inválidos.');}}
    const result=await route(p,params,method,body,options.body);
    if(method!=='GET')changed();return result;
  });
}
async function route(p,params,method,b,raw) {
 if(p==='/profile'){
  if(method==='GET')return await one("SELECT * FROM user_profile WHERE id='local'")||emptyProfile();
  if(method!=='PATCH')fail('Operação de perfil inválida.');
  const old=await one("SELECT * FROM user_profile WHERE id='local'")||emptyProfile();
  const fields=Object.fromEntries(Object.entries(b||{}).filter(([key])=>['name','nickname','email','photo'].includes(key)));
  const p=validateProfile({...old,...fields});
  await run("INSERT INTO user_profile VALUES('local',?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,nickname=excluded.nickname,email=excluded.email,photo=excluded.photo,updated_at=excluded.updated_at",[p.name,p.nickname,p.email,p.photo,now()]);
  return one("SELECT * FROM user_profile WHERE id='local'");
 }

  if(p==='/reminders'||p.startsWith('/reminders/')){
    const store=createReminderStore({query:q,run,atomic,uuid});let result;
    if(p==='/reminders'&&method==='GET')return store.list(Object.fromEntries(params));
    if(p==='/reminders'&&method==='POST')result=await store.create(b);
    else if(p==='/reminders/due'&&method==='GET')return store.due();
    else{const match=p.match(/^\/reminders\/([^/]+)(?:\/(complete|notified|snooze))?$/);if(!match)fail('Lembrete inválido.');const id=decodeURIComponent(match[1]),action=match[2];
      if(method==='GET')return store.get(id);
      if(method==='PATCH')result=await store.update(id,b);
      else if(method==='DELETE')result=await store.remove(id);
      else if(method==='POST'&&action)result=await store[action](id,...(action==='snooze'?[b.minutes??10,b.due_at]:[b.due_at]));
      else fail('Operação inválida.');
    }
    scheduleReminders();return result;
  }
  if(p==='/state') {
    const notebooks=await q('SELECT b.*,COUNT(n.id) AS count FROM notebooks b LEFT JOIN notes n ON n.notebook_id=b.id AND n.deleted=0 AND n.archived=0 GROUP BY b.id ORDER BY b.created_at');
    const counts=await one('SELECT SUM(CASE WHEN deleted=0 AND archived=0 THEN 1 ELSE 0 END) AS all_notes,SUM(CASE WHEN deleted=0 AND archived=0 AND favorite=1 THEN 1 ELSE 0 END) AS favorites,SUM(CASE WHEN deleted=0 AND archived=1 THEN 1 ELSE 0 END) AS archived,SUM(deleted) AS trash FROM notes');for(const key in counts)counts[key] ||= 0;
    const pending=(await one('SELECT COUNT(*) AS n FROM messages m WHERE '+pendingClause)).n;
    const rules=await q('SELECT r.*,c.name FROM rules r JOIN chats c ON c.id=r.chat_id');
    return {notebooks,counts,pending,rules,whatsapp:whatsappStatus,desktop:false,mobile:true};
  }
  if(p==='/notebooks'&&method==='POST') {if(!text(b.name,60)||!b.name.trim())fail('Dê um nome ao caderno.');const id=uuid();await run('INSERT INTO notebooks VALUES(?,?,?,?)',[id,b.name.trim(),['purple','blue','green','slate'].includes(b.color)?b.color:'purple',now()]);return{id};}
  const nb=p.match(/^\/notebooks\/([^/]+)$/);if(nb&&method==='PATCH'){if(!text(b.name,60)||!b.name.trim())fail('Nome inválido.');await run('UPDATE notebooks SET name=? WHERE id=?',[b.name.trim(),nb[1]]);return{ok:true};}
  if(p==='/notes'&&method==='POST')return createNote(b);
  if(p==='/notes'&&method==='GET') {
    const view=params.get('view')||'all',where=['n.deleted='+(view==='trash'?1:0)],values=[];
    if(view!=='trash')where.push('n.archived='+(view==='archived'?1:0));if(view==='favorites')where.push('n.favorite=1');
    if(params.get('notebook')){where.push('n.notebook_id=?');values.push(params.get('notebook'));}
    if(params.get('tag')){where.push('EXISTS(SELECT 1 FROM json_each(n.tags) WHERE value=?)');values.push(params.get('tag'));}
    const words=fold(params.get('q')).match(/[\p{L}\p{N}_]+/gu)?.slice(0,20)||[];
    for(const w of words){where.push('(n.search_text LIKE ? OR EXISTS(SELECT 1 FROM note_messages nm JOIN messages m ON m.id=nm.message_id WHERE nm.note_id=n.id AND m.search_text LIKE ?))');values.push('%'+w+'%','%'+w+'%');}
    const filter=where.join(' AND '),total=(await one('SELECT COUNT(*) AS n FROM notes n WHERE '+filter,values)).n;
    const order=params.get('sort')==='title'?'n.title COLLATE NOCASE':'n.updated_at DESC';const offset=Math.max(0,Math.floor(Number(params.get('offset'))||0));
    const notes=(await q('SELECT n.*,(SELECT COUNT(*) FROM note_messages nm WHERE nm.note_id=n.id) AS message_count,(SELECT COUNT(*) FROM attachments a WHERE a.note_id=n.id) AS attachment_count FROM notes n WHERE '+filter+' ORDER BY '+order+',n.id LIMIT 60 OFFSET ?',[...values,offset])).map(mapNote);return{notes,total};
  }
  const nmatch=p.match(/^\/notes\/([^/]+)(?:\/(attachments|export))?$/);
  if(nmatch){const id=decodeURIComponent(nmatch[1]),sub=nmatch[2],n=await noteById(id);
    if(sub==='attachments'&&method==='POST'){
      const files=raw instanceof FormData?raw.getAll('files'):[];if(!files.length||files.length>10)fail('Selecione até 10 arquivos.');
      for(const file of files)if(file.size>20*1024*1024||!/^(image\/(jpeg|png|webp|gif|avif|heic)|audio\/[\w.+-]+|video\/[\w.+-]+|application\/pdf|text\/plain)$/.test(file.type))fail('Use imagens, áudio, vídeo, PDF ou texto de até 20 MB por arquivo no celular.');
      const created=[];try{for(const file of files){const aid=uuid();await persistMobileMedia(aid,{base64:await fileBase64(file)});created.push({aid,file});}await atomic(async()=>{for(const {aid,file}of created)await run('INSERT INTO attachments VALUES(?,?,?,?,?,?)',[aid,id,file.name.slice(0,250),file.type,file.size,now()]);await run('UPDATE notes SET updated_at=? WHERE id=?',[now(),id]);});}catch(error){for(const {aid}of created){try{await Filesystem.deleteFile({directory:Directory.Data,path:'media/'+aid});}catch{}mediaUris.delete(aid);}throw error;}return{ok:true};
    }
    if(sub==='export'){const messages=await q('SELECT m.* FROM messages m JOIN note_messages nm ON nm.message_id=m.id WHERE nm.note_id=? ORDER BY m.sent_at,m.id',[id]);let content=n.kind==='checklist'?JSON.parse(n.content).map(c=>'- ['+(c.done?'x':' ')+'] '+c.text).join('\n'):n.kind==='chat'?'':n.content;for(const m of messages)content+='\n\n**'+m.sender+'** · '+new Date(m.sent_at).toLocaleString('pt-BR')+'\n\n'+m.body+(m.media_name?'\n[Anexo: '+m.media_name+']':'');return{text:'# '+n.title+'\n\n'+content+'\n\n'+n.tags.map(t=>'#'+t).join(' '),filename:n.title.replace(/[\\/:*?"<>|]/g,'-')+'.md',mime:'text/markdown'};}
    if(method==='PATCH'){const updated={...n,...Object.fromEntries(Object.entries(b).filter(([k])=>['title','content','kind','color','tags','favorite','archived','deleted','notebook_id'].includes(k)))};validateNote(updated);await checkBook(updated.notebook_id);await run('UPDATE notes SET notebook_id=?,title=?,content=?,kind=?,color=?,tags=?,favorite=?,archived=?,deleted=?,updated_at=?,search_text=? WHERE id=?',[updated.notebook_id,updated.title,updated.content,updated.kind,updated.color,JSON.stringify(updated.tags),updated.favorite?1:0,updated.archived?1:0,updated.deleted?1:0,now(),fold(updated.title+' '+updated.content+' '+updated.tags.join(' ')),id]);return noteById(id);}
    const clauses=['nm.note_id=?'],values=[id];cursor(params,clauses,values);const messages=(await q('SELECT m.* FROM messages m JOIN note_messages nm ON nm.message_id=m.id WHERE '+clauses.join(' AND ')+' ORDER BY m.sent_at DESC,m.id DESC LIMIT 100',values)).reverse();return{...n,messages,total_messages:(await one('SELECT COUNT(*) AS n FROM note_messages WHERE note_id=?',[id])).n,attachments:await q('SELECT * FROM attachments WHERE note_id=? ORDER BY created_at',[id])};
  }
  if(p==='/messages'&&method==='GET'){const clauses=[],values=[];if(params.get('pending')!=='false')clauses.push(pendingClause);if(params.get('chat')){clauses.push('m.chat_id=?');values.push(params.get('chat'));}cursor(params,clauses,values);searchClauses(params.get('q'),'m.search_text',clauses,values);const where=clauses.length?' WHERE '+clauses.join(' AND '):'';return{messages:await q('SELECT m.*,c.name AS chat_name,EXISTS(SELECT 1 FROM note_messages nm WHERE nm.message_id=m.id) AS saved FROM messages m JOIN chats c ON c.id=m.chat_id'+where+' ORDER BY m.sent_at DESC,m.id DESC LIMIT 50',values),total:(await one('SELECT COUNT(*) AS n FROM messages m'+where,values)).n};}
  if(p==='/messages/save'&&method==='POST'){if(!Array.isArray(b.ids)||!b.ids.length||b.ids.length>500)fail('Selecione de 1 a 500 mensagens.');await checkBook(b.notebook_id);return atomic(async()=>{const messages=[];for(const id of b.ids){const m=await one('SELECT * FROM messages WHERE id=?',[id]);if(!m)fail('Mensagem não encontrada.');messages.push(m);}const n=b.note_id?await noteById(b.note_id):await createNote({notebook_id:b.notebook_id,title:b.title||'Mensagens do WhatsApp',kind:'chat',color:'blue',tags:['whatsapp']});if(n.deleted||n.kind!=='chat'||n.notebook_id!==b.notebook_id)fail('Escolha uma nota de mensagens neste caderno.');for(const m of messages){await run('INSERT OR IGNORE INTO note_messages VALUES(?,?)',[n.id,m.id]);await run('DELETE FROM dismissed_messages WHERE message_id=?',[m.id]);}await run('UPDATE notes SET content=?,search_text=?,updated_at=? WHERE id=?',[messages.at(-1).body,fold(n.title+' '+messages.map(m=>m.body).join(' ')+' '+n.tags.join(' ')),now(),n.id]);return noteById(n.id);});}
  if(p==='/messages/dismiss'&&method==='POST'){if(!Array.isArray(b.ids)||b.ids.length>500)fail('Seleção inválida.');await atomic(async()=>{for(const id of b.ids)await run('INSERT OR IGNORE INTO dismissed_messages VALUES(?)',[id]);});return{ok:true};}
  if(p==='/import/text'&&method==='POST')return importText(b);
  if(p==='/storage'){const pages=(await one('PRAGMA page_count')).page_count,size=(await one('PRAGMA page_size')).page_size;return{bytes:pages*size,messages:(await one('SELECT COUNT(*) AS n FROM messages')).n,notes:(await one('SELECT COUNT(*) AS n FROM notes')).n,integrity:(await one('PRAGMA quick_check')).quick_check,location:'Armazenamento privado do aplicativo'};}
  if(p==='/backup'&&method==='GET')return backupData();
  if(p==='/backup/restore'&&method==='POST'){let data=b;if(raw instanceof FormData){const file=raw.get('file');if(!file||file.size>90*1024*1024)fail('Use um backup móvel de até 90 MB.');try{data=JSON.parse(await file.text());}catch{fail('Este arquivo não é um backup móvel JSON. O .elo ZIP do Windows deve ser aberto no computador.');}}return restoreData(data);}
  if(p==='/whatsapp/status')return{status:'disconnected',qr:null,error:null,job:null};
  if(p==='/whatsapp/disconnect')return{status:'disconnected',qr:null,error:null,job:null};
  if(p.startsWith('/whatsapp/'))fail('Para receber mensagens no celular, vincule o serviço de sincronização do Elo no computador. Você já pode importar conversas .txt e usar suas notas offline.');
  fail('Esta função ainda não está disponível no aplicativo móvel.');
}
async function digest(value){const buffer=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value));return [...new Uint8Array(buffer)].map(n=>n.toString(16).padStart(2,'0')).join('');}
async function importText(b){
  if(!text(b.text,20000000)||!text(b.name,100)||!b.name.trim())fail('Arquivo ou nome de grupo inválido.');await checkBook(b.notebook_id);
  const chatId='import-'+b.name.trim(),messages=[];let current=null;
  const pattern=/^\[?(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{2,4}),?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM|am|pm)?\]?\s*(?:-\s*)?(.*)$/;
  for(const line of b.text.replace(/[\u200e\u200f\u202a-\u202e]/g,'').replace(/\r\n/g,'\n').split('\n')){
    const match=line.match(pattern);if(!match){if(current)current.body+='\n'+line;continue;}
    const[,a,c,y,h,min,sec,period,rest]=match,separator=rest.indexOf(': ');if(separator<0){current=null;continue;}
    const year=Number(y)<100?2000+Number(y):Number(y),month=Number(b.dateOrder==='mdy'?a:c),day=Number(b.dateOrder==='mdy'?c:a);let hour=Number(h);if(period)hour=hour%12+(period.toLowerCase()==='pm'?12:0);
    const d=new Date(year,month-1,day,hour,Number(min),Number(sec||0));
    if(d.getFullYear()!==year||d.getMonth()!==month-1||d.getDate()!==day||hour>23||Number(min)>59||Number(sec||0)>59){current=null;continue;}
    current={chat_id:chatId,sender:rest.slice(0,separator),body:rest.slice(separator+2),sent_at:d.getTime(),from_me:false,type:'chat'};messages.push(current);
  }
  if(!messages.length)fail('Nenhuma mensagem reconhecida. Use uma conversa exportada do WhatsApp em .txt.');
  const occurrences=new Map();for(const m of messages){m.body=m.body.trimEnd();const key=chatId+'|'+m.sent_at+'|'+m.sender+'|'+m.body,c=occurrences.get(key)||0;occurrences.set(key,c+1);m.id='txt-'+await digest(key+'|'+c);}
  let added=0;await atomic(async()=>{await run('INSERT INTO chats VALUES(?,?,1,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,updated_at=excluded.updated_at',[chatId,b.name.trim(),now()]);for(const m of messages){const result=await insertMessage(m);added+=result.changes?.changes||0;}});return{added,total:messages.length};
}
async function insertMessage(m){
  if(!text(m.id,500)||!text(m.chat_id,500)||!text(m.sender||'Contato',500)||!text(m.body||'',1000000)||!Number.isFinite(Number(m.sent_at)))fail('Mensagem inválida.');
  const path=m.media_path&&/^[a-zA-Z0-9_-]{1,100}$/.test(m.media_path)?m.media_path:null;
  return run('INSERT OR IGNORE INTO messages(id,chat_id,sender,body,type,from_me,sent_at,media_path,media_name,media_mime,created_at,search_text) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',[m.id,m.chat_id,m.sender||'Contato',m.body||'',m.type||'chat',m.from_me?1:0,Number(m.sent_at),path,m.media_name||null,m.media_mime||null,m.created_at||now(),fold((m.sender||'')+' '+(m.body||''))]);
}
const tableColumns={
  user_profile:profileColumns,
  notebooks:['id','name','color','created_at'],chats:['id','name','is_group','updated_at'],
  notes:['id','notebook_id','title','content','kind','color','tags','favorite','archived','deleted','source_chat_id','created_at','updated_at','search_text'],
  messages:['id','chat_id','sender','body','type','from_me','sent_at','media_path','media_name','media_mime','created_at','search_text'],
  note_messages:['note_id','message_id'],dismissed_messages:['message_id'],reminders:reminderColumns,attachments:['id','note_id','name','mime','size','created_at']
};
async function backupData(){
  const tables={};for(const table of Object.keys(tableColumns))tables[table]=await q('SELECT '+tableColumns[table].join(',')+' FROM '+table);
  const fileIds=[...new Set([...tables.attachments.map(a=>a.id),...tables.messages.map(m=>m.media_path).filter(Boolean)])];
  let total=0;const existingIds=[];for(const id of fileIds){let stat;try{stat=await Filesystem.stat({directory:Directory.Data,path:'media/'+id});}catch{continue;}total+=stat.size;existingIds.push(id);if(total>64*1024*1024)fail('O backup móvel inclui no máximo 64 MB de anexos. Exporte arquivos separadamente ou use o backup no computador.');}
  const media=[];for(const id of existingIds){const file=await Filesystem.readFile({directory:Directory.Data,path:'media/'+id});media.push({id,base64:typeof file.data==='string'?file.data:await fileBase64(file.data)});}
  return{format:'elo-mobile',version:1,created_at:now(),tables,media};
}
async function restoreData(data){
  if(data?.format!=='elo-mobile'||data.version!==1||!data.tables||!Array.isArray(data.media))fail('Use um backup Elo móvel versão 1. Backups ZIP do computador devem ser importados no computador.');
  if(!data.tables.reminders)data.tables.reminders=[];
  let rows=0;for(const table of Object.keys(tableColumns)){if(table==='user_profile'&&!data.tables[table]){data.tables[table]=[];}if(!Array.isArray(data.tables[table]))fail('Backup incompleto: '+table);rows+=data.tables[table].length;}if(rows>200000)fail('Backup grande demais para importação móvel.');
  let size=0;const ids=new Set();for(const file of data.media){if(!file||!text(file.id,100)||!/^[a-zA-Z0-9_-]+$/.test(file.id)||!text(file.base64,28*1024*1024)||!/^([A-Za-z0-9+/]*={0,2})$/.test(file.base64)||ids.has(file.id))fail('Anexo inválido no backup.');ids.add(file.id);size+=file.base64.length*0.75;}if(size>64*1024*1024)fail('Backup excede o limite móvel de 64 MB de anexos.');
  const created=[];
  try{
    for(const file of data.media){if(!await mobileMediaUrl(file.id)){await persistMobileMedia(file.id,{base64:file.base64});created.push(file.id);}}
    await atomic(async()=>{
      for(const[table,columns]of Object.entries(tableColumns)){
        // Attachment references are inserted after notes and messages, preserving FK integrity.
        for(const original of data.tables[table]){
          const row={...original};if(table==='user_profile')validateProfile(row);if(table==='reminders')validateReminder(mapReminder(row));if(table==='notes'){const n=mapNote(row);validateNote(n);row.search_text=fold(n.title+' '+n.content+' '+n.tags.join(' '));}
          if(table==='messages'){if(row.media_path&&!/^[a-zA-Z0-9_-]{1,100}$/.test(row.media_path))fail('Anexo inválido no backup.');row.search_text=fold(row.sender+' '+row.body);}
          if(table==='attachments'&&(!/^[a-zA-Z0-9_-]{1,100}$/.test(row.id)||!text(row.mime,100)||!text(row.name,250)))fail('Anexo inválido no backup.');
          if(columns.some(c=>row[c]===undefined))fail('Registro incompleto no backup.');
          await run('INSERT OR IGNORE INTO '+table+'('+columns.join(',')+') VALUES('+columns.map(()=>'?').join(',')+')',columns.map(c=>row[c]));
        }
      }
    });scheduleReminders();return{ok:true};
  }catch(error){for(const id of created){try{await Filesystem.deleteFile({directory:Directory.Data,path:'media/'+id});}catch{}mediaUris.delete(id);}throw error;}
}
export async function getSyncSettings(){return serial(async()=>{const row=await one('SELECT value FROM settings WHERE key=?',['sync']);try{return row?JSON.parse(row.value):{};}catch{return{};}});}
export async function saveSyncSettings(values){return serial(async()=>{const row=await one('SELECT value FROM settings WHERE key=?',['sync']);let previous={};try{previous=JSON.parse(row?.value||'{}');}catch{}const settings={...previous,...values};await run('INSERT INTO settings VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',['sync',JSON.stringify(settings)]);return settings;});}
export async function applySyncPage(page){return serial(async()=>{
  if(!page||!Array.isArray(page.messages)||!Array.isArray(page.authorized_chat_ids))fail('Resposta de sincronização inválida.');
  const allowed=new Set(page.authorized_chat_ids);let added=0;
  await atomic(async()=>{
    for(const b of page.notebooks||[]){if(!text(b.id,100)||!text(b.name,60))fail('Caderno remoto inválido.');await run('INSERT OR IGNORE INTO notebooks VALUES(?,?,?,?)',[b.id,b.name,b.color||'purple',b.created_at||now()]);}
    await run('UPDATE rules SET enabled=0');
    const chats=new Map((page.chats||[]).map(c=>[c.chat_id||c.id,c]));
    for(const m of page.messages){if(allowed.has(m.chat_id)&&!chats.has(m.chat_id))chats.set(m.chat_id,{chat_id:m.chat_id,name:m.chat_name||'Grupo do WhatsApp',notebook_id:m.notebook_id||'personal'});}
    for(const[id,c]of chats){if(!allowed.has(id))continue;await run('INSERT INTO chats VALUES(?,?,1,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,updated_at=excluded.updated_at',[id,c.name||'Grupo do WhatsApp',now()]);await checkBook(c.notebook_id||'personal');await run('INSERT INTO rules VALUES(?,?,?,?,1) ON CONFLICT(chat_id) DO UPDATE SET notebook_id=excluded.notebook_id,own_only=excluded.own_only,include_media=excluded.include_media,enabled=1',[id,c.notebook_id||'personal',c.own_only?1:0,c.include_media?1:0]);}
    for(const m of page.messages){if(!allowed.has(m.chat_id))continue;const rule=chats.get(m.chat_id);if(rule?.own_only&&!m.from_me)continue;const r=await insertMessage(m);added+=r.changes?.changes||0;}
    if(page.cursor!==undefined){const row=await one('SELECT value FROM settings WHERE key=?',['sync']);let settings={};try{settings=JSON.parse(row?.value||'{}');}catch{}settings.cursor=page.cursor;await run('INSERT INTO settings VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',['sync',JSON.stringify(settings)]);}
  });changed();return{added};
});}

function scheduleReminders(){q('SELECT * FROM reminders WHERE deleted=0 AND completed=0 AND alarm=1 ORDER BY due_at LIMIT 2000').then(rows=>import('../reminders/native.js').then(m=>m.syncReminderNotifications(rows.map(mapReminder)))).catch(error=>window.dispatchEvent(new CustomEvent('elo-reminder-warning',{detail:error.message})));}
export async function refreshMobileReminderNotifications(){
  const rows=await serial(()=>q('SELECT * FROM reminders WHERE deleted=0 AND completed=0 AND alarm=1 ORDER BY due_at LIMIT 2000'));
  // Only the DB read belongs to the DB queue. Native permission/scheduling
  // calls must never prevent notes or the startup state from being read.
  const m=await import('../reminders/native.js');
  return m.syncReminderNotifications(rows.map(mapReminder));
}
