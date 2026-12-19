/**
 * Opt-in device bridge. Never mount its pairing manager on the network router.
 *
 * const manager = createSyncRouter(db, dataDir, emit);
 * // Only the existing desktop localhost API may call this:
 * app.post('/api/sync/pair', (_req,res) => res.json(manager.createPairing()));
 * const listener = await startSyncService(manager);
 *
 * Native clients: POST /pair/exchange {code,name} => {token,device,...}.
 * Subsequent GET /sync?cursor=<opaque>&limit=100 and GET /media/:uuid require
 * Authorization: Bearer <token>. Treat cursor as opaque; replace local group
 * scope when reset=true and remove data not in authorized_chat_ids. Messages
 * are an inbox to review, not an instruction to automatically save a note.
 */
import express from 'express';
import { randomBytes, randomInt, randomUUID, createHash } from 'node:crypto';
import { createServer as createHttpServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { transaction, upsertChat } from './database.js';

const hash = value => createHash('sha256').update(value).digest('hex');
const isLoopback = address => ['127.0.0.1','::1','::ffff:127.0.0.1','localhost'].includes(address);
const error = (message,status=400) => Object.assign(new Error(message),{status});
const validId = value => typeof value==='string' && /^[a-f0-9-]{36}$/.test(value);
const cleanName = value => typeof value==='string' ? value.trim().replace(/[\u0000-\u001f\u007f]/g,'').slice(0,80) : '';

export function createSyncRouter(db,dataDir,emit=()=>{},options={}) {
  const now = options.now || Date.now;
  const origins = new Set(options.origins || (process.env.ELO_SYNC_ORIGINS || '').split(',').map(s=>s.trim()).filter(Boolean));
  const router = express.Router();
  const buckets = new Map();
  let pairing = null;
  let disposed = false;
  let whatsapp = null;
  db.exec(`CREATE TABLE IF NOT EXISTS sync_devices(
    id TEXT PRIMARY KEY,name TEXT NOT NULL,token_hash TEXT NOT NULL UNIQUE,
    created_at INTEGER NOT NULL,last_seen_at INTEGER NOT NULL,revoked_at INTEGER);
    CREATE INDEX IF NOT EXISTS sync_messages_cursor ON messages(created_at,id);`);

  function rate(key,max,period) {
    const time=now(); let bucket=buckets.get(key);
    if(!bucket||bucket.until<=time){bucket={count:0,until:time+period};buckets.set(key,bucket);}
    bucket.count++;
    if(buckets.size>4096){for(const [k,b] of buckets){if(b.until<=time)buckets.delete(k);}if(buckets.size>4096)buckets.delete(buckets.keys().next().value);}
    return bucket.count<=max;
  }
  function emitChanged(){emit('sync-devices',{});}
  function createPairing(input={}) {
    if(disposed)throw error('Serviço encerrado.',503);
    const code=String(randomInt(10000000,100000000));
    pairing={hash:hash(code),expires_at:now()+5*60*1000,name:cleanName(input.name)};
    return {code,expiresAt:pairing.expires_at,expires_at:pairing.expires_at,ttl_seconds:300};
  }
  function listDevices(){return db.prepare('SELECT id,name,created_at,last_seen_at,revoked_at FROM sync_devices ORDER BY created_at DESC').all();}
  function revokeDevice(id){if(!validId(id))throw error('Dispositivo inválido.');const result=db.prepare('UPDATE sync_devices SET revoked_at=? WHERE id=? AND revoked_at IS NULL').run(now(),id);emitChanged();return {revoked:Number(result.changes)>0};}
  function status(){return {protocol:1,devices:db.prepare('SELECT COUNT(*) AS n FROM sync_devices WHERE revoked_at IS NULL').get().n,pairing_active:!!pairing&&pairing.expires_at>now()};}

  router.use((req,res,next)=>{
    res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Content-Security-Policy',"default-src 'none'; frame-ancestors 'none'");
    if(disposed)return res.status(503).json({error:'Serviço encerrado.'});
    // Never trust X-Forwarded-Proto from a caller. TLS terminates here, or the
    // socket is loopback behind an explicitly configured HTTPS reverse proxy.
    if(!req.socket.encrypted&&!isLoopback(req.socket.remoteAddress))return res.status(426).json({error:'Conexão HTTPS obrigatória.'});
    const origin=req.headers.origin;
    if(origin){
      if(!origins.has(origin))return res.status(403).json({error:'Origem não autorizada.'});
      res.setHeader('Access-Control-Allow-Origin',origin);res.setHeader('Vary','Origin');
      res.setHeader('Access-Control-Allow-Headers','Authorization, Content-Type');res.setHeader('Access-Control-Allow-Methods','GET, POST, OPTIONS');
    }
    if(!rate('ip:'+req.socket.remoteAddress,600,60000))return res.status(429).json({error:'Muitas solicitações. Aguarde um minuto.'});
    if(req.method==='OPTIONS')return res.sendStatus(204);
    next();
  });
  router.use(express.json({limit:'8kb',strict:true}));
  router.get('/health',(_req,res)=>res.json({service:'elo-sync',protocol:1}));
  router.post('/pair/exchange',(req,res)=>{
    const remote=req.socket.remoteAddress;
    if(!rate('enroll:'+remote,10,5*60000)||!rate('enroll-global',60,5*60000))return res.status(429).json({error:'Muitas tentativas. Gere um novo código depois de alguns minutos.'});
    const {code,name}=req.body||{};
    if(typeof code!=='string'||!/^\d{8}$/.test(code)||!pairing||pairing.expires_at<=now()||hash(code)!==pairing.hash)return res.status(401).json({error:'Código inválido ou expirado.'});
    const deviceName=cleanName(name)||pairing.name||'Meu dispositivo';
    const token='elo_'+randomBytes(32).toString('base64url');
    const device={id:randomUUID(),name:deviceName,created_at:now(),last_seen_at:now()};
    db.prepare('INSERT INTO sync_devices(id,name,token_hash,created_at,last_seen_at) VALUES(?,?,?,?,?)').run(device.id,device.name,hash(token),device.created_at,device.last_seen_at);
    pairing=null;emitChanged();res.status(201).json({token,device,protocol:1});
  });
  router.use((req,res,next)=>{
    const authorization=req.headers.authorization;
    const match=typeof authorization==='string'&&authorization.match(/^Bearer (elo_[A-Za-z0-9_-]{43})$/);
    if(!match)return res.status(401).json({error:'Dispositivo não autenticado.'});
    const device=db.prepare('SELECT id,last_seen_at FROM sync_devices WHERE token_hash=? AND revoked_at IS NULL').get(hash(match[1]));
    if(!device)return res.status(401).json({error:'Dispositivo revogado ou token inválido.'});
    if(!rate('device:'+device.id,300,60000))return res.status(429).json({error:'Limite de sincronização atingido. Aguarde um minuto.'});
    if(device.last_seen_at<now()-60000)db.prepare('UPDATE sync_devices SET last_seen_at=? WHERE id=?').run(now(),device.id);
    req.syncDevice=device;next();
  });
  function getWhatsApp(){if(!whatsapp)throw error('WhatsApp indisponível nesta ponte.',503);return whatsapp;}
  router.get('/whatsapp/status',(_req,res)=>res.json(getWhatsApp().status()));
  router.post('/whatsapp/connect',(_req,res)=>{const wa=getWhatsApp();Promise.resolve(wa.connect()).catch(()=>{});res.json(wa.status());});
  router.post('/whatsapp/disconnect',async(_req,res)=>{const wa=getWhatsApp();await wa.disconnect();res.json(wa.status());});
  router.get('/whatsapp/groups',async(_req,res)=>res.json({groups:await getWhatsApp().listGroups()}));
  router.put('/whatsapp/rules',(req,res)=>{
    const wa=getWhatsApp(),body=req.body||{},groups=body.groups,notebookId=body.notebook_id||'personal';
    if(!Array.isArray(groups)||groups.length>200||typeof notebookId!=='string'||!db.prepare('SELECT id FROM notebooks WHERE id=?').get(notebookId))throw error('Selecione grupos e um caderno válido.');
    if(wa.status().status!=='connected')throw error('Conecte o WhatsApp primeiro.',409);
    const chosen=new Map();
    for(const group of groups){
      const id=typeof group==='string'?group:group?.id;
      const cached=typeof id==='string'&&wa.chats.find(c=>c.id===id&&c.is_group===true);
      if(!cached)throw error('Grupo não autorizado. Atualize a lista de grupos.');
      chosen.set(id,cached);
    }
    transaction(db,()=>{
      db.prepare('UPDATE rules SET enabled=0').run();
      for(const group of chosen.values()){
        upsertChat(db,group);
        db.prepare('INSERT INTO rules VALUES(?,?,?,?,1) ON CONFLICT(chat_id) DO UPDATE SET notebook_id=excluded.notebook_id,own_only=excluded.own_only,include_media=excluded.include_media,enabled=1').run(group.id,notebookId,body.own_only?1:0,body.include_media?1:0);
      }
    });emit('changed',{});res.json({ok:true});
  });
  router.post('/whatsapp/import',async(req,res)=>{
    const ids=req.body?.ids;
    if(!Array.isArray(ids)||!ids.length||ids.length>200||ids.some(id=>typeof id!=='string'||!db.prepare('SELECT r.chat_id FROM rules r JOIN chats c ON c.id=r.chat_id WHERE r.chat_id=? AND r.enabled=1 AND c.is_group=1').get(id)))throw error('Selecione somente grupos autorizados.');
    res.json(await getWhatsApp().importHistory([...new Set(ids)]));
  });
  function authorizedScope(){
    return db.prepare(`SELECT r.chat_id,r.notebook_id,r.own_only,r.include_media,c.name FROM rules r JOIN chats c ON c.id=r.chat_id WHERE r.enabled=1 AND c.is_group=1 ORDER BY r.chat_id`).all();
  }
  router.get('/sync',(req,res)=>{
    const rawLimit=req.query.limit??'100';
    if(typeof rawLimit!=='string'||!/^\d{1,3}$/.test(rawLimit)||Number(rawLimit)<1||Number(rawLimit)>200)throw error('O lote deve conter entre 1 e 200 mensagens.');
    const limit=Number(rawLimit),scope=authorizedScope();
    const scopeId=hash(JSON.stringify(scope));
    let cursor={v:1,scope:scopeId,at:0,id:''},reset=false;
    if(req.query.cursor){
      if(typeof req.query.cursor!=='string'||req.query.cursor.length>2048||!/^[A-Za-z0-9_-]+$/.test(req.query.cursor))throw error('Cursor inválido.');
      try{const decoded=JSON.parse(Buffer.from(req.query.cursor,'base64url').toString('utf8'));
        if(decoded.v!==1||typeof decoded.scope!=='string'||!Number.isSafeInteger(decoded.at)||decoded.at<0||typeof decoded.id!=='string'||decoded.id.length>500)throw Error();
        if(decoded.scope===scopeId)cursor=decoded;else reset=true;
      }catch{throw error('Cursor inválido.');}
    }else reset=true;
    const rows=db.prepare(`SELECT m.id,m.chat_id,m.sender,m.body,m.type,m.from_me,m.sent_at,m.created_at,
      CASE WHEN r.include_media=1 THEN m.media_path ELSE NULL END AS media_path,
      CASE WHEN r.include_media=1 THEN m.media_name ELSE NULL END AS media_name,
      CASE WHEN r.include_media=1 THEN m.media_mime ELSE NULL END AS media_mime,
      c.name AS chat_name,r.notebook_id
      FROM messages m JOIN rules r ON r.chat_id=m.chat_id JOIN chats c ON c.id=m.chat_id
      WHERE r.enabled=1 AND c.is_group=1 AND (r.own_only=0 OR m.from_me=1)
      AND (m.created_at>? OR (m.created_at=? AND m.id>?)) ORDER BY m.created_at,m.id LIMIT ?`).all(cursor.at,cursor.at,cursor.id,limit+1);
    const more=rows.length>limit;const messages=rows.slice(0,limit);const last=messages.at(-1);
    const next=Buffer.from(JSON.stringify({v:1,scope:scopeId,at:last?.created_at??cursor.at,id:last?.id??cursor.id})).toString('base64url');
    const notebooks=db.prepare(`SELECT DISTINCT n.id,n.name,n.color,n.created_at FROM notebooks n JOIN rules r ON r.notebook_id=n.id JOIN chats c ON c.id=r.chat_id WHERE r.enabled=1 AND c.is_group=1 ORDER BY n.created_at,n.id`).all();
    res.json({protocol:1,server_time:now(),messages,notebooks,chats:scope,authorized_chat_ids:scope.map(g=>g.chat_id),reset,cursor:next,has_more:more});
  });
  router.get('/media/:id',(req,res)=>{
    if(!validId(req.params.id))throw error('Anexo não encontrado.',404);
    const media=db.prepare(`SELECT m.media_name,m.media_mime FROM messages m JOIN rules r ON r.chat_id=m.chat_id JOIN chats c ON c.id=m.chat_id WHERE m.media_path=? AND r.enabled=1 AND r.include_media=1 AND c.is_group=1 AND (r.own_only=0 OR m.from_me=1) LIMIT 1`).get(req.params.id);
    if(!media)throw error('Anexo não autorizado ou indisponível.',404);
    const path=join(dataDir,'media',req.params.id);
    try{if(!statSync(path).isFile())throw Error();}catch{throw error('Anexo indisponível.',404);}
    // Attachment delivery requires the same Bearer header on every range request.
    res.type(media.media_mime||'application/octet-stream');res.attachment(media.media_name||'Anexo');res.sendFile(path);
  });
  router.use((_req,res)=>res.status(404).json({error:'Recurso não encontrado.'}));
  router.use((err,_req,res,next)=>{if(res.headersSent)return next(err);res.status(err.status||500).json({error:err.status?err.message:'Não foi possível concluir a sincronização.'});});
  return {router,createPairing,listDevices,revokeDevice,status,bindWhatsApp(wa){whatsapp=wa;},close(){disposed=true;pairing=null;buckets.clear();}};
}

/**
 * No listener unless ELO_SYNC_HOST is explicitly set. Loopback may run HTTP
 * behind an HTTPS reverse proxy. A non-loopback bind always requires native
 * TLS: ELO_SYNC_TLS_CERT and ELO_SYNC_TLS_KEY are PEM file paths. Never exposes
 * desktop /api/*, session files, generic file paths or pairing creation.
 */
export async function startSyncService(manager,{env=process.env}={}) {
  const host=env.ELO_SYNC_HOST;
  if(!host)return {enabled:false,close:async()=>{}};
  if(typeof host!=='string'||host.length>253||/[\s/\\]/.test(host))throw error('ELO_SYNC_HOST inválido.');
  const port=Number(env.ELO_SYNC_PORT??3443);
  if(!Number.isInteger(port)||port<0||port>65535)throw error('ELO_SYNC_PORT inválido.');
  const tls=!!env.ELO_SYNC_TLS_CERT&&!!env.ELO_SYNC_TLS_KEY;
  if(!isLoopback(host)&&!tls)throw error('Para expor a ponte na rede configure ELO_SYNC_TLS_CERT e ELO_SYNC_TLS_KEY. HTTP só é permitido em loopback.');
  const app=express();app.disable('x-powered-by');app.use(manager.router);
  const server=tls?createHttpsServer({cert:readFileSync(env.ELO_SYNC_TLS_CERT),key:readFileSync(env.ELO_SYNC_TLS_KEY),minVersion:'TLSv1.2'},app):createHttpServer(app);
  server.requestTimeout=30000;server.headersTimeout=15000;server.keepAliveTimeout=5000;
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,host,()=>{server.removeListener('error',reject);resolve();});});
  const actualPort=server.address().port;
  return {enabled:true,server,url:(tls?'https':'http')+'://'+(host.includes(':')?'['+host+']':host)+':'+actualPort,close:()=>new Promise(resolve=>{server.close(resolve);server.closeIdleConnections();})};
}
