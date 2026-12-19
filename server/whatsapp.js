import { existsSync, mkdirSync, writeFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import QRCode from 'qrcode';
import { upsertChat, saveMessages } from './database.js';

export class WhatsAppService {
  constructor(db, dataDir, emit) {
    this.db = db; this.dataDir = dataDir; this.emit = emit;
    this.state = { status: 'disconnected', qr: null, error: null };
    this.client = null; this.job = null; this.chats = []; this.receiving = new Set(); this.connectionId = 0;
  }
  status() { return { ...this.state, job: this.job }; }
  update(values) { Object.assign(this.state, values); this.emit('whatsapp', this.status()); }
  async connect() {
    if (this.client || ['starting','qr','authenticated','connected'].includes(this.state.status)) return;
    const connectionId=++this.connectionId;
    this.update({ status: 'starting', error: null, qr: null });
    try {
      const { default: pkg } = await import('whatsapp-web.js');
      const { Client, LocalAuth } = pkg;
      if(connectionId!==this.connectionId)return;
      const executablePath = process.env.CHROME_PATH || [
        'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
        'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
        '/usr/bin/google-chrome','/usr/bin/chromium','/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
      ].find(p => existsSync(p));
      if (!executablePath) throw new Error('Para conectar, instale o Google Chrome ou Microsoft Edge. Suas notas continuam disponíveis offline.');
      const client = new Client({ authStrategy: new LocalAuth({ dataPath: join(this.dataDir, 'whatsapp-session') }),
        puppeteer: { headless: true, executablePath, args: ['--disable-dev-shm-usage','--disable-gpu'], timeout: 60000 },
        authTimeoutMs: 120000 });
      this.client = client;
      client.on('qr', async qr => { const image=await QRCode.toDataURL(qr,{width:260,margin:2});if(this.client===client)this.update({status:'qr',qr:image,error:null}); });
      client.on('authenticated', () => {if(this.client===client)this.update({ status: 'authenticated', qr: null });});
      client.on('ready', () => {if(this.client===client)this.update({ status: 'connected', qr: null, error: null });});
      client.on('auth_failure', () => {if(this.client===client)this.fail('Não foi possível autenticar. Tente conectar novamente.');});
      client.on('disconnected', () => {if(this.client===client)this.fail('WhatsApp desconectado. As mensagens salvas continuam disponíveis.');});
      client.on('message_create', message => {if(this.client===client)this.receive(message).catch(error => this.emit('sync-error', { message: error.message }));});
      await client.initialize();
    } catch (error) { if(connectionId===this.connectionId)await this.fail(error.message); }
  }
  async fail(message) {
    const old = this.client; this.client = null;
    this.update({ status: 'error', error: message, qr: null });
    try { await old?.destroy(); } catch {}
  }
  async disconnect() {
    this.connectionId++;
    const old = this.client; this.client = null;
    this.update({ status: 'disconnected', qr: null, error: null });
    try { await old?.logout(); } catch {}
    try { await old?.destroy(); } catch {}
  }
  async listGroups() {
    if (this.state.status !== 'connected') throw new Error('Conecte o WhatsApp primeiro.');
    // Only group names are presented. Direct conversations are never imported.
    this.chats = (await this.client.getChats()).filter(c => c.isGroup).map(c => ({ id: c.id._serialized, name: c.name, is_group: true, timestamp: c.timestamp }));
    return this.chats.sort((a,b) => a.name.localeCompare(b.name, 'pt-BR'));
  }
  async normalize(message, chatId, includeMedia) {
    const row = { id: message.id._serialized, chat_id: chatId, sender: message.fromMe ? 'Você' : (message._data?.notifyName || message.author || 'Participante'),
      body: message.body || '', type: message.type || 'chat', from_me: !!message.fromMe, sent_at: message.timestamp * 1000 };
    if (message.hasMedia && includeMedia && (!message._data?.size || message._data.size <= 20 * 1024 * 1024)) {
      try {
        const media = await message.downloadMedia();
        if (media?.data && media.data.length <= 28 * 1024 * 1024) {
          const buffer = Buffer.from(media.data, 'base64');
          if (buffer.length <= 20 * 1024 * 1024) {
            const dir = join(this.dataDir, 'media'); mkdirSync(dir, { recursive: true });
            row.media_path = randomUUID(); row.media_name = media.filename || `Anexo ${message.type}`; row.media_mime = media.mimetype || 'application/octet-stream';
            writeFileSync(join(dir, row.media_path), buffer);
          }
        }
      } catch { row.body += '\n[Anexo indisponível para download]'; }
    }
    return row;
  }
  persistAllowed(rows) {
    const keep=[];
    for(const row of rows){
      const rule=this.db.prepare('SELECT * FROM rules WHERE chat_id=? AND enabled=1').get(row.chat_id);
      const exists=this.db.prepare('SELECT id FROM messages WHERE id=?').get(row.id);
      if(!rule || (rule.own_only&&!row.from_me) || exists){
        if(row.media_path)try{unlinkSync(join(this.dataDir,'media',row.media_path));}catch{}
      }else keep.push(row);
    }
    return keep.length?saveMessages(this.db,keep):0;
  }
  async receive(message) {
    const chatId = message.fromMe ? message.to : message.from;
    // This check happens before content normalization or media download.
    const rule = this.db.prepare('SELECT * FROM rules WHERE chat_id=? AND enabled=1').get(chatId);
    if (!rule || (rule.own_only && !message.fromMe) || ['e2e_notification','notification_template','revoked','protocol'].includes(message.type)) return;
    const id=message.id._serialized;
    if(this.receiving.has(id)||this.db.prepare('SELECT id FROM messages WHERE id=?').get(id))return;
    this.receiving.add(id);
    try{
      const row=await this.normalize(message,chatId,!!rule.include_media);
      if(this.persistAllowed([row]))this.emit('changed',{reason:'message'});
    }finally{this.receiving.delete(id);}
  }
  async importHistory(ids) {
    if (this.state.status !== 'connected') throw new Error('Conecte o WhatsApp primeiro.');
    if (this.job?.status === 'running') throw new Error('Uma importação já está em andamento.');
    const rules = [...new Set(ids)].map(id => this.db.prepare('SELECT * FROM rules WHERE chat_id=? AND enabled=1').get(id));
    if (rules.some(r => !r)) throw new Error('Selecione somente grupos autorizados.');
    this.job = { id: randomUUID(), status: 'running', total: rules.length, completed: 0, added: 0, current: '', errors: [] };
    this.emit('whatsapp', this.status());
    setImmediate(async () => {
      for (const rule of rules) {
        try {
          const allowed = this.db.prepare('SELECT * FROM rules WHERE chat_id=? AND enabled=1').get(rule.chat_id);
          if (!allowed) {this.job.completed++;continue;}
          const chat = await this.client.getChatById(rule.chat_id);
          this.job.current = chat.name; this.emit('whatsapp', this.status());
          try { await chat.syncHistory(); } catch {}
          const fetched = await chat.fetchMessages({ limit: Infinity, ...(rule.own_only ? { fromMe: true } : {}) });
          let batch = [];
          for (const message of fetched) {
            if (!this.db.prepare('SELECT enabled FROM rules WHERE chat_id=? AND enabled=1').get(rule.chat_id)) break;
            if (this.db.prepare('SELECT id FROM messages WHERE id=?').get(message.id._serialized)) continue;
            if (rule.own_only && !message.fromMe) continue;
            batch.push(await this.normalize(message, rule.chat_id, !!rule.include_media));
            if (batch.length >= 100) { this.job.added += this.persistAllowed(batch); batch = []; this.emit('changed', {}); await new Promise(resolve => setImmediate(resolve)); }
          }
          if (batch.length) this.job.added += saveMessages(this.db, batch);
        } catch (error) { this.job.errors.push(error.message); }
        this.job.completed++; this.emit('whatsapp', this.status()); this.emit('changed', {});
      }
      this.job.status = this.job.errors.length ? 'partial' : 'done'; this.job.current = ''; this.emit('whatsapp', this.status());
    });
    return this.job;
  }
  async shutdown() { try { await this.client?.destroy(); } catch {} }
}
