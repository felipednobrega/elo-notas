import express from 'express';
import multer from 'multer';
import archiver from 'archiver';
import unzipper from 'unzipper';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { mkdirSync, existsSync, statSync, writeFileSync, readFileSync, unlinkSync, createReadStream, createWriteStream } from 'node:fs';
import { join, dirname, resolve, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pipeline } from 'node:stream/promises';
import { openDatabase, createNote, mapNote, transaction, upsertChat, saveMessages, parseWhatsAppText, searchQuery } from './database.js';
import { WhatsAppService } from './whatsapp.js';
import {installProfileRoutes} from './profile-store.js';
import {profileColumns,validateProfile} from '../src/profile/model.js';
import { installReminderRoutes, reminderColumns, validateReminder, mapReminder } from './reminder-store.js';
import { createSyncRouter, startSyncService } from './sync-service.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = process.env.ELO_DATA_DIR || join(root, 'data');
for (const dir of ['media','temp']) mkdirSync(join(dataDir, dir), { recursive: true });
const db = openDatabase(join(dataDir, 'elo.sqlite'));
db.exec(`CREATE TABLE IF NOT EXISTS note_messages(note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,PRIMARY KEY(note_id,message_id));
CREATE INDEX IF NOT EXISTS note_messages_message ON note_messages(message_id);
CREATE TABLE IF NOT EXISTS dismissed_messages(message_id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS attachments(id TEXT PRIMARY KEY,note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,name TEXT NOT NULL,mime TEXT NOT NULL,size INTEGER NOT NULL,created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS attachments_note ON attachments(note_id);`);
const app = express();
app.disable('x-powered-by');
let server;
app.use((req, res, next) => {
  if (!['127.0.0.1','localhost','[::1]'].includes(req.hostname)) return res.status(403).json({ error: 'Acesso somente neste computador.' });
  if (req.headers.origin && ![`http://127.0.0.1:${server?.address()?.port}`,`http://localhost:${server?.address()?.port}`].includes(req.headers.origin)) return res.status(403).json({ error: 'Origem não autorizada.' });
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Referrer-Policy','no-referrer');
  next();
});
app.use(express.json({ limit: '25mb' }));
const clients = new Set();
function emit(event, value) { for (const client of clients) client.write(`event: ${event}\ndata: ${JSON.stringify(value)}\n\n`); }
const reminderStore=installReminderRoutes(app,db,emit);
installProfileRoutes(app,db,emit);
const wa = new WhatsAppService(db, dataDir, emit);
const syncManager = createSyncRouter(db,dataDir,emit,{origins:['capacitor://localhost','https://localhost',...(process.env.ELO_SYNC_ORIGINS||'').split(',').filter(Boolean)]});
syncManager.bindWhatsApp(wa);
let syncListener={enabled:false,close:async()=>{}},syncError=null;
try{syncListener=await startSyncService(syncManager);}catch(error){syncError=error.message;console.error('Sincronização desativada: '+syncError);}
const syncStatus=()=>({enabled:syncListener.enabled,url:process.env.ELO_SYNC_PUBLIC_URL||null,error:syncError,...syncManager.status()});
app.get('/api/sync/status',(_req,res)=>res.json(syncStatus()));
app.post('/api/sync/pair',(req,res)=>{
 if(!syncListener.enabled)return res.status(409).json({error:'O serviço vinculado ainda não foi configurado. Configure um endereço HTTPS e inicie a ponte de sincronização.'});
 const url=process.env.ELO_SYNC_PUBLIC_URL;
 if(!url||!url.startsWith('https://'))return res.status(409).json({error:'Configure ELO_SYNC_PUBLIC_URL com o endereço HTTPS acessível pelo celular.'});
 res.json({...syncManager.createPairing({name:req.body?.name}),enabled:true,url});
});
app.get('/api/sync/devices',(_req,res)=>res.json({devices:syncManager.listDevices()}));
app.delete('/api/sync/devices/:id',(req,res)=>res.json(syncManager.revokeDevice(req.params.id)));
const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const string = (s, max = 500) => typeof s === 'string' && s.length <= max;
function validateChecklist(kind, content) {
  if (kind !== 'checklist') return;
  let list; try { list = JSON.parse(content || '[]'); } catch { throw fail('Lista de tarefas inválida.'); }
  if (!Array.isArray(list) || list.length > 10000 || list.some(item => !item || !string(item.text,10000) || typeof item.done !== 'boolean')) throw fail('Lista de tarefas inválida.');
}
const uuid = value => typeof value === 'string' && /^[a-f0-9-]{36}$/.test(value);
const notebookExists = id => !!db.prepare('SELECT id FROM notebooks WHERE id=?').get(id);
const getNote = id => { const n = mapNote(db.prepare('SELECT * FROM notes WHERE id=?').get(id)); if (!n) throw fail('Nota não encontrada.',404); return n; };
const notify = () => emit('changed', {});
const upload = multer({ dest: join(dataDir, 'temp'), limits: { fileSize: 300 * 1024 * 1024, files: 10 } });
const safeUnlink = p => { try { unlinkSync(p); } catch {} };

app.get('/api/events', (req,res) => {
  res.writeHead(200, { 'Content-Type':'text/event-stream','Cache-Control':'no-cache','Connection':'keep-alive' });
  res.write(`event: whatsapp\ndata: ${JSON.stringify(wa.status())}\n\n`); clients.add(res);
  const timer = setInterval(() => res.write(': heartbeat\n\n'),25000);
  req.on('close',() => { clients.delete(res); clearInterval(timer); });
});
app.get('/api/state', (req,res) => {
  const notebooks = db.prepare('SELECT b.*,COUNT(n.id) AS count FROM notebooks b LEFT JOIN notes n ON n.notebook_id=b.id AND n.deleted=0 AND n.archived=0 GROUP BY b.id ORDER BY b.created_at').all();
  const counts = db.prepare('SELECT COUNT(*) AS all_notes,COALESCE(SUM(favorite),0) AS favorites,COALESCE(SUM(archived),0) AS archived,COALESCE(SUM(deleted),0) AS trash FROM notes').get();
  counts.all_notes = db.prepare('SELECT COUNT(*) AS n FROM notes WHERE deleted=0 AND archived=0').get().n;
  counts.favorites = db.prepare('SELECT COUNT(*) AS n FROM notes WHERE favorite=1 AND deleted=0 AND archived=0').get().n;
  counts.archived = db.prepare('SELECT COUNT(*) AS n FROM notes WHERE archived=1 AND deleted=0').get().n;
  const pending = db.prepare('SELECT COUNT(*) AS n FROM messages m WHERE NOT EXISTS(SELECT 1 FROM note_messages nm WHERE nm.message_id=m.id) AND NOT EXISTS(SELECT 1 FROM dismissed_messages d WHERE d.message_id=m.id)').get().n;
  const rules = db.prepare('SELECT r.*,c.name FROM rules r JOIN chats c ON c.id=r.chat_id').all();
  res.json({ notebooks,counts,pending,rules,whatsapp:wa.status(), desktop: !!process.env.ELO_DESKTOP });
});
app.post('/api/notebooks', (req,res) => {
  if (!string(req.body.name,60) || !req.body.name.trim()) throw fail('Dê um nome ao caderno (até 60 caracteres).');
  const id = randomUUID();
  db.prepare('INSERT INTO notebooks VALUES(?,?,?,?)').run(id,req.body.name.trim(),['purple','blue','green','slate'].includes(req.body.color) ? req.body.color : 'purple',Date.now());
  notify();res.json({ id });
});
app.patch('/api/notebooks/:id', (req,res) => {
  if (!string(req.body.name,60) || !req.body.name.trim()) throw fail('Informe um nome válido.');
  db.prepare('UPDATE notebooks SET name=? WHERE id=?').run(req.body.name.trim(),req.params.id); notify();res.json({ok:true});
});
app.get('/api/notes', (req,res) => {
  const clauses = [], params = [];
  const view = req.query.view || 'all';
  clauses.push(view === 'trash' ? 'n.deleted=1' : 'n.deleted=0');
  if (view !== 'trash') clauses.push(view === 'archived' ? 'n.archived=1' : 'n.archived=0');
  if (view === 'favorites') clauses.push('n.favorite=1');
  if (req.query.notebook) { clauses.push('n.notebook_id=?'); params.push(req.query.notebook); }
  if (req.query.tag) { clauses.push('EXISTS(SELECT 1 FROM json_each(n.tags) WHERE value=?)'); params.push(req.query.tag); }
  const query = searchQuery(req.query.q || '');
  if (query) {
    clauses.push(`(n.rowid IN (SELECT rowid FROM notes_fts WHERE notes_fts MATCH ?) OR n.id IN (SELECT nm.note_id FROM note_messages nm JOIN messages_fts mf ON mf.rowid=(SELECT rowid FROM messages WHERE id=nm.message_id) WHERE messages_fts MATCH ?))`);
    params.push(query, query);
  }
  const offset = Math.max(0, Math.min(100000000,Math.floor(Number(req.query.offset) || 0)));
  const order = req.query.sort === 'title' ? 'n.title COLLATE NOCASE' : 'n.updated_at DESC';
  const total = db.prepare(`SELECT COUNT(*) AS n FROM notes n WHERE ${clauses.join(' AND ')}`).get(...params).n;
  const notes = db.prepare(`SELECT n.*,(SELECT COUNT(*) FROM note_messages nm WHERE nm.note_id=n.id) AS message_count,(SELECT COUNT(*) FROM attachments a WHERE a.note_id=n.id) AS attachment_count FROM notes n WHERE ${clauses.join(' AND ')} ORDER BY ${order} LIMIT 60 OFFSET ?`).all(...params,offset).map(mapNote);
  res.json({notes,total});
});
app.post('/api/notes', (req,res) => {
  const b = req.body;
  if (!notebookExists(b.notebook_id)) throw fail('Escolha um caderno.');
  if (b.kind && !['text','checklist','chat'].includes(b.kind)) throw fail('Tipo de nota inválido.');
  if (!string(b.content || '',1000000) || !string(b.title || '',200) || (b.tags && (!Array.isArray(b.tags) || b.tags.length>20 || b.tags.some(t=>!string(t,40))))) throw fail('Conteúdo inválido.');
  validateChecklist(b.kind,b.content);
  const note = createNote(db,b); notify();res.status(201).json(note);
});
app.get('/api/notes/:id', (req,res) => {
  const note = getNote(req.params.id);
  const before = Number(req.query.before) || Number.MAX_SAFE_INTEGER;
  const beforeId = req.query.before_id || req.query.beforeId || '';
  const messages = db.prepare('SELECT m.* FROM messages m JOIN note_messages nm ON nm.message_id=m.id WHERE nm.note_id=? AND (m.sent_at<? OR (m.sent_at=? AND m.id<?)) ORDER BY m.sent_at DESC,m.id DESC LIMIT 100').all(note.id,before,before,beforeId).reverse();
  const total = db.prepare('SELECT COUNT(*) AS n FROM note_messages WHERE note_id=?').get(note.id).n;
  const attachments = db.prepare('SELECT * FROM attachments WHERE note_id=? ORDER BY created_at').all(note.id);
  res.json({...note,messages,total_messages:total,attachments});
});
app.patch('/api/notes/:id', (req,res) => {
  const original = getNote(req.params.id);const b = req.body;const fields = [],values=[];
  validateChecklist(b.kind || original.kind, b.content ?? original.content);
  for (const key of ['title','content','notebook_id','color','kind','tags','favorite','archived','deleted']) {
    if (!(key in b)) continue;
    let value=b[key];
    if (['favorite','archived','deleted'].includes(key)) value=value?1:0;
    else if (key==='tags') { if (!Array.isArray(value)||value.length>20||value.some(t=>!string(t,40))) throw fail('Etiquetas inválidas.');value=JSON.stringify(value); }
    else if (!string(value,key==='content'?1000000:key==='title'?200:100)) throw fail('Conteúdo inválido.');
    if (key==='notebook_id'&&!notebookExists(value)) throw fail('Caderno não encontrado.');
    if (key==='kind'&&!['text','checklist','chat'].includes(value)) throw fail('Tipo inválido.');
    fields.push(`${key}=?`);values.push(value);
  }
  if (fields.length) db.prepare(`UPDATE notes SET ${fields.join(',')},updated_at=? WHERE id=?`).run(...values,Date.now(),req.params.id);
  notify();res.json(getNote(req.params.id));
});
app.get('/api/messages', (req,res) => {
  const conditions=[],params=[];
  if (req.query.chat) { conditions.push('m.chat_id=?'); params.push(req.query.chat); }
  if (req.query.pending!=='false') conditions.push('NOT EXISTS(SELECT 1 FROM note_messages nm WHERE nm.message_id=m.id) AND NOT EXISTS(SELECT 1 FROM dismissed_messages d WHERE d.message_id=m.id)');
  if (req.query.before) { const before=Number(req.query.before); if(!Number.isFinite(before))throw fail('Cursor inválido.'); conditions.push('(m.sent_at<? OR (m.sent_at=? AND m.id<?))'); params.push(before,before,req.query.before_id || req.query.beforeId || ''); }
  const q=searchQuery(req.query.q||'');
  if(q){conditions.push('m.rowid IN (SELECT rowid FROM messages_fts WHERE messages_fts MATCH ?)');params.push(q);}
  const where=conditions.length?'WHERE '+conditions.join(' AND '):'';
  const total=db.prepare(`SELECT COUNT(*) AS n FROM messages m ${where}`).get(...params).n;
  const messages=db.prepare(`SELECT m.*,c.name AS chat_name,EXISTS(SELECT 1 FROM note_messages nm WHERE nm.message_id=m.id) AS saved FROM messages m JOIN chats c ON c.id=m.chat_id ${where} ORDER BY m.sent_at DESC,m.id DESC LIMIT 50`).all(...params);
  res.json({messages,total});
});
app.post('/api/messages/save', (req,res) => {
  const {ids,notebook_id,note_id,title}=req.body;
  if(!Array.isArray(ids)||!ids.length||ids.length>500||ids.some(id=>!string(id,500)))throw fail('Selecione de 1 a 500 mensagens.');
  if(!notebookExists(notebook_id))throw fail('Escolha um caderno.');
  if(title !== undefined && !string(title,200))throw fail('Título inválido.');
  if(note_id !== undefined && !string(note_id,100))throw fail('Nota destino inválida.');
  const messages=ids.map(id=>db.prepare('SELECT * FROM messages WHERE id=?').get(id));
  if(messages.some(m=>!m))throw fail('Uma mensagem não foi encontrada.');
  const note=transaction(db,()=>{
    const n=note_id?getNote(note_id):createNote(db,{notebook_id,title:title||'Mensagens do WhatsApp',kind:'chat',color:'blue',tags:['whatsapp']});
    if(n.deleted)throw fail('Restaure a nota antes de adicionar mensagens.');
    if(n.kind !== 'chat' || n.notebook_id !== notebook_id)throw fail('Escolha uma nota de mensagens no caderno selecionado.');
    const insert=db.prepare('INSERT OR IGNORE INTO note_messages VALUES(?,?)');
    for(const m of messages){insert.run(n.id,m.id);db.prepare('DELETE FROM dismissed_messages WHERE message_id=?').run(m.id);}
    db.prepare('UPDATE notes SET content=?,updated_at=? WHERE id=?').run(messages.at(-1).body,Date.now(),n.id);return n;
  });
  notify();res.json(note);
});
app.post('/api/messages/dismiss', (req,res) => {
  if(!Array.isArray(req.body.ids)||req.body.ids.length>500)throw fail('Seleção inválida.');
  transaction(db,()=>{for(const id of req.body.ids)db.prepare('INSERT OR IGNORE INTO dismissed_messages VALUES(?)').run(id);});notify();res.json({ok:true});
});
app.post('/api/notes/:id/attachments',upload.array('files',10),async(req,res)=>{
  try{
    getNote(req.params.id);
    const allowed=/^(image\/(jpeg|png|webp|gif|avif|heic)|audio\/[\w.+-]+|video\/[\w.+-]+|application\/pdf|text\/plain)$/;
    for(const file of req.files||[]){
      if(!allowed.test(file.mimetype))throw fail('Use imagens, áudios, vídeos, PDF ou texto.');
    }
    for(const file of req.files||[]){
      const id=randomUUID();await pipeline(createReadStream(file.path),createWriteStream(join(dataDir,'media',id)));
      db.prepare('INSERT INTO attachments VALUES(?,?,?,?,?,?)').run(id,req.params.id,file.originalname.slice(0,250),file.mimetype,file.size,Date.now());
    }
    db.prepare('UPDATE notes SET updated_at=? WHERE id=?').run(Date.now(),req.params.id);notify();res.json({ok:true});
  }finally{for(const file of req.files||[])safeUnlink(file.path);}
});
app.get('/api/media/:id',(req,res)=>{
  if(!/^[a-f0-9-]{36}$/.test(req.params.id))throw fail('Arquivo inválido.',404);
  const a=db.prepare('SELECT name,mime FROM attachments WHERE id=?').get(req.params.id)||db.prepare('SELECT media_name AS name,media_mime AS mime FROM messages WHERE media_path=?').get(req.params.id);
  if(!a)throw fail('Arquivo não encontrado.',404);
  res.setHeader('Content-Type',a.mime);res.setHeader('Content-Security-Policy',"default-src 'none'; media-src 'self'; style-src 'unsafe-inline'; sandbox");
  if(req.query.download==='1')res.attachment(a.name);
  res.sendFile(join(dataDir,'media',req.params.id));
});
app.post('/api/shutdown',(req,res)=>{
  if(!process.env.ELO_DESKTOP || !process.env.ELO_SHUTDOWN_TOKEN || req.body?.token!==process.env.ELO_SHUTDOWN_TOKEN)throw fail('Não autorizado.',403);
  res.json({ok:true});setImmediate(shutdown);
});
app.get('/api/whatsapp/status',(req,res)=>res.json(wa.status()));
app.post('/api/whatsapp/connect',(req,res)=>{wa.connect();res.json(wa.status());});
app.post('/api/whatsapp/disconnect',async(req,res)=>{await wa.disconnect();res.json(wa.status());});
app.get('/api/whatsapp/groups',async(req,res)=>res.json({groups:await wa.listGroups()}));
app.put('/api/whatsapp/rules',(req,res)=>{
  const {groups,notebook_id,own_only,include_media}=req.body;
  if(!Array.isArray(groups)||groups.length>200||!notebookExists(notebook_id))throw fail('Selecione os grupos e um caderno.');
  for(const group of groups)if(!group || !string(group.id,200) || !wa.chats.some(c=>c.id===group.id))throw fail('Grupo não autorizado. Atualize a lista de grupos.');
  transaction(db,()=>{
    db.prepare('UPDATE rules SET enabled=0').run();
    for(const group of groups){
      upsertChat(db,{id:group.id,name:wa.chats.find(c=>c.id===group.id).name,is_group:true});
      db.prepare('INSERT INTO rules VALUES(?,?,?,?,1) ON CONFLICT(chat_id) DO UPDATE SET notebook_id=excluded.notebook_id,own_only=excluded.own_only,include_media=excluded.include_media,enabled=1').run(group.id,notebook_id,own_only?1:0,include_media?1:0);
    }
  });notify();res.json({ok:true});
});
app.post('/api/whatsapp/import',async(req,res)=>{
  if(!Array.isArray(req.body.ids)||req.body.ids.length>200)throw fail('Seleção inválida.');
  res.json(await wa.importHistory(req.body.ids));
});
app.patch('/api/whatsapp/rules/:id',(req,res)=>{db.prepare('UPDATE rules SET enabled=? WHERE chat_id=?').run(req.body.enabled?1:0,req.params.id);notify();res.json({ok:true});});
app.post('/api/import/text',async(req,res)=>{
  const {text,name,notebook_id,dateOrder}=req.body;
  if(!string(text,20000000)||!string(name,100)||!name.trim()||!notebookExists(notebook_id))throw fail('Arquivo ou caderno inválido.');
  const chatId='import-'+name.trim();
  const messages=parseWhatsAppText(text,{chatId,dateOrder:dateOrder==='mdy'?'mdy':'dmy'});
  if(!messages.length)throw fail('Nenhuma mensagem reconhecida. Exporte a conversa do WhatsApp em .txt, com data, horário e remetente.');
  upsertChat(db,{id:chatId,name:name.trim(),is_group:true});
  let added=0;
  // Commit small batches so reading notes and saving edits remain responsive during large imports.
  for(let offset=0;offset<messages.length;offset+=100){
    added+=saveMessages(db,messages.slice(offset,offset+100));
    if(offset && offset%1000===0)notify();
    await new Promise(resolve=>setImmediate(resolve));
  }
  notify();res.json({added,total:messages.length});
});
app.get('/api/storage',(req,res)=>{
  const size=db.prepare('PRAGMA page_count').get().page_count*db.prepare('PRAGMA page_size').get().page_size;
  res.json({bytes:size,messages:db.prepare('SELECT COUNT(*) AS n FROM messages').get().n,notes:db.prepare('SELECT COUNT(*) AS n FROM notes').get().n,integrity:db.prepare('PRAGMA quick_check').get().quick_check,location:dataDir});
});
app.get('/api/backup',async(req,res,next)=>{
  const snapshot=join(dataDir,'temp',randomUUID()+'.sqlite');
  try{
    db.exec(`VACUUM INTO '${snapshot.replaceAll("'","''")}'`);
    const archive=archiver('zip',{zlib:{level:3}});
    res.attachment(`Elo-backup-${new Date().toISOString().slice(0,10)}.elo`);
    archive.on('error',error=>{if(!res.headersSent)next(error);else res.destroy(error);});
    archive.pipe(res);archive.file(snapshot,{name:'elo.sqlite'});archive.directory(join(dataDir,'media'),'media');
    res.on('close',()=>safeUnlink(snapshot));await archive.finalize();
  }catch(error){safeUnlink(snapshot);next(error);}
});
app.post('/api/backup/restore',upload.single('file'),async(req,res)=>{
  const created=[];let source;let committed=false;
  try{
    if(!req.file)throw fail('Escolha um backup .elo.');
    const archive=await unzipper.Open.file(req.file.path);
    const entry=archive.files.find(f=>f.path==='elo.sqlite');
    if(!entry||entry.uncompressedSize>500*1024*1024)throw fail('Backup inválido ou muito grande.');
    const snapshot=join(dataDir,'temp',randomUUID()+'.sqlite');created.push(snapshot);
    await pipeline(entry.stream(),createWriteStream(snapshot));
    source=new DatabaseSync(snapshot,{readOnly:true});source.exec('PRAGMA trusted_schema=OFF');
    if(source.prepare('PRAGMA quick_check').get().quick_check!=='ok')throw fail('O banco do backup está danificado.');
    const version=source.prepare('PRAGMA user_version').get().user_version;
    if(version!==1)throw fail('Versão de backup não suportada.');
    const mediaEntries=archive.files.filter(f=>/^media\/[a-f0-9-]{36}$/.test(f.path)&&f.type==='File');
    let mediaSize=0;
    for(const file of mediaEntries){mediaSize+=file.uncompressedSize;if(mediaSize>2*1024**3)throw fail('O backup excede 2 GB de anexos.');}
    for(const file of mediaEntries){const dest=join(dataDir,'media',basename(file.path));if(!existsSync(dest)){await pipeline(file.stream(),createWriteStream(dest));created.push(dest);}}
    const tables={notebooks:['id','name','color','created_at'],chats:['id','name','is_group','updated_at'],notes:['id','notebook_id','title','content','kind','color','tags','favorite','archived','deleted','source_chat_id','created_at','updated_at'],messages:['id','chat_id','sender','body','type','from_me','sent_at','media_path','media_name','media_mime','created_at'],attachments:['id','note_id','name','mime','size','created_at'],note_messages:['note_id','message_id'],dismissed_messages:['message_id'],user_profile:profileColumns,reminders:reminderColumns};
    transaction(db,()=>{for(const [table,cols]of Object.entries(tables)){
      if(table==='user_profile'&&!source.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='user_profile'").get())continue;
      if(table==='reminders'&&!source.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='reminders'").get())continue;
      const insert=db.prepare(`INSERT OR IGNORE INTO ${table}(${cols.join(',')}) VALUES(${cols.map(()=>'?').join(',')})`);
      for(const row of source.prepare(`SELECT ${cols.join(',')} FROM ${table}`).iterate()){
        if(table==='user_profile')validateProfile(row);
        if(table==='reminders')validateReminder(mapReminder(row));
        if(table==='notes'){const tags=JSON.parse(row.tags);if(!Array.isArray(tags)||tags.some(t=>typeof t!=='string'))throw fail('Backup contém etiquetas inválidas.');}
        if(table==='attachments'&&(!uuid(row.id)||!string(row.mime,100)||!string(row.name,250)))throw fail('Anexo inválido no backup.');
        if(table==='notes')validateChecklist(row.kind,row.content);
        if(table==='messages'&&row.media_path&&!/^[a-f0-9-]{36}$/.test(row.media_path))throw fail('Anexo inválido no backup.');
        insert.run(...cols.map(c=>row[c]));
      }
    }});
    committed=true;source.close();source=null;safeUnlink(snapshot);notify();res.json({ok:true});
  }catch(error){throw error;}
  finally{try{source?.close();}catch{}if(!committed)for(const p of created)safeUnlink(p);if(req.file)safeUnlink(req.file.path);}
});
const escapeHtml=s=>String(s||'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function noteMarkdown(note){
  const messages=db.prepare('SELECT m.* FROM messages m JOIN note_messages nm ON nm.message_id=m.id WHERE nm.note_id=? ORDER BY m.sent_at,m.id').all(note.id);
  let body=note.kind==='checklist'?JSON.parse(note.content||'[]').map(i=>`- [${i.done?'x':' '}] ${i.text}`).join('\n'):note.kind==='chat'?'':note.content;
  for(const m of messages)body+=`\n\n**${m.sender}** · ${new Date(m.sent_at).toLocaleString('pt-BR')}\n\n${m.body}${m.media_name?'\n[Anexo: '+m.media_name+']':''}`;
  return `# ${note.title}\n\n${body}\n\n${note.tags.map(t=>'#'+t).join(' ')}`;
}
app.get('/api/notes/:id/export',(req,res)=>{const n=getNote(req.params.id);res.attachment(n.title.replace(/[\\/:*?"<>|]/g,'-')+'.md');res.type('text/markdown').send(noteMarkdown(n));});
app.get('/print/:id',(req,res)=>{
  const n=getNote(req.params.id);const notebook=db.prepare('SELECT name FROM notebooks WHERE id=?').get(n.notebook_id);
  const media=[...db.prepare('SELECT id,name,mime FROM attachments WHERE note_id=?').all(n.id),...db.prepare('SELECT m.media_path AS id,m.media_name AS name,m.media_mime AS mime FROM messages m JOIN note_messages nm ON nm.message_id=m.id WHERE nm.note_id=? AND m.media_path IS NOT NULL').all(n.id)];
  const pictures=media.map(a=>{if(a.mime?.startsWith('image/')&&existsSync(join(dataDir,'media',a.id)))return `<figure><img src="data:${escapeHtml(a.mime)};base64,${readFileSync(join(dataDir,'media',a.id)).toString('base64')}"><figcaption>${escapeHtml(a.name)}</figcaption></figure>`;return `<p class="attachment">Anexo: ${escapeHtml(a.name)} (${escapeHtml(a.mime)})</p>`;}).join('');
  res.type('html').send(`<!doctype html><html lang="pt-BR"><meta charset="utf-8"><title>${escapeHtml(n.title)}</title><style>body{font:14px/1.8 'Segoe UI',sans-serif;color:#293044;padding:30px 36px}header{color:#7560d5;font-size:15px;border-bottom:1px solid #ddd;padding-bottom:12px}h1{font-size:30px;line-height:1.3}.meta{color:#777;font-size:12px}pre{font:inherit;white-space:pre-wrap;overflow-wrap:anywhere}figure{break-inside:avoid;margin:24px 0}img{max-width:100%;max-height:600px;object-fit:contain}figcaption,.attachment{font-size:12px;color:#687086}@page{margin:15mm}</style><header>elo / ${escapeHtml(notebook?.name)}</header><h1>${escapeHtml(n.title)}</h1><p class="meta">Atualizada em ${new Date(n.updated_at).toLocaleString('pt-BR')}</p><pre>${escapeHtml(noteMarkdown(n).split('\n').slice(2).join('\n'))}</pre>${pictures}</html>`);
});
if(process.argv.includes('--production')){
  app.use((req,res,next)=>{res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; font-src 'self'; object-src 'none'; frame-ancestors 'none'");next();});
  app.use(express.static(join(root,'dist')));app.get('/{*path}',(req,res)=>res.sendFile(join(root,'dist','index.html')));
}else{
  const {createServer}=await import('vite');const vite=await createServer({root,server:{middlewareMode:true},appType:'spa'});app.use(vite.middlewares);
}
app.use((error,req,res,next)=>{
  if(res.headersSent)return next(error);
  for(const file of req.files || [])safeUnlink(file.path);
  if(req.file)safeUnlink(req.file.path);
  console.error(error.message);
  res.status(error.status|| (error.code==='LIMIT_FILE_SIZE'?413:500)).json({error:error.code==='LIMIT_FILE_SIZE'?'Arquivo maior que 300 MB.':error.message||'Não foi possível concluir. Tente novamente.'});
});
server=app.listen(Number(process.env.PORT ?? 3000),'127.0.0.1',error=>{
  if(error){console.error('Não foi possível iniciar o serviço local: '+error.message);db.close();process.exit(1);return;}
  console.log('ELO_READY:'+server.address().port);
});
let stopping=false;
async function shutdown(){
  if(stopping)return;stopping=true;
  await syncListener.close(); syncManager.close();
  await Promise.race([wa.shutdown(),new Promise(resolve=>setTimeout(resolve,4000))]);
  for(const client of clients)client.end();
  server.close();try{db.close();}catch{}process.exit(0);
}
process.on('SIGTERM',shutdown);process.on('SIGINT',shutdown);
