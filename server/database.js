import { DatabaseSync } from 'node:sqlite';
import { randomUUID, createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export function openDatabase(filename, { seed = true } = {}) {
  if (filename !== ':memory:') mkdirSync(dirname(filename), { recursive: true });
  const db = new DatabaseSync(filename);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA synchronous = NORMAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS notebooks (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, color TEXT NOT NULL DEFAULT 'purple', created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS chats (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, is_group INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS notes (
      id TEXT PRIMARY KEY, notebook_id TEXT NOT NULL REFERENCES notebooks(id), title TEXT NOT NULL,
      content TEXT NOT NULL DEFAULT '', kind TEXT NOT NULL DEFAULT 'text' CHECK(kind IN ('text','checklist','chat')),
      color TEXT NOT NULL DEFAULT 'white', tags TEXT NOT NULL DEFAULT '[]',
      favorite INTEGER NOT NULL DEFAULT 0 CHECK(favorite IN (0,1)), archived INTEGER NOT NULL DEFAULT 0 CHECK(archived IN (0,1)),
      deleted INTEGER NOT NULL DEFAULT 0 CHECK(deleted IN (0,1)), source_chat_id TEXT REFERENCES chats(id),
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS notes_notebook_updated ON notes(notebook_id, deleted, archived, updated_at DESC);
    CREATE INDEX IF NOT EXISTS notes_status_updated ON notes(deleted, archived, favorite, updated_at DESC);
    CREATE UNIQUE INDEX IF NOT EXISTS one_chat_note ON notes(source_chat_id, notebook_id) WHERE source_chat_id IS NOT NULL AND deleted = 0;
    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY, chat_id TEXT NOT NULL REFERENCES chats(id), sender TEXT NOT NULL, body TEXT NOT NULL,
      type TEXT NOT NULL DEFAULT 'chat', from_me INTEGER NOT NULL DEFAULT 0, sent_at INTEGER NOT NULL,
      media_path TEXT, media_name TEXT, media_mime TEXT, created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS messages_chat_time ON messages(chat_id, sent_at DESC, id);
    CREATE INDEX IF NOT EXISTS messages_time ON messages(sent_at DESC);
    CREATE TABLE IF NOT EXISTS rules (
      chat_id TEXT PRIMARY KEY REFERENCES chats(id), notebook_id TEXT NOT NULL REFERENCES notebooks(id),
      own_only INTEGER NOT NULL DEFAULT 0, include_media INTEGER NOT NULL DEFAULT 0, enabled INTEGER NOT NULL DEFAULT 1
    );
    CREATE VIRTUAL TABLE IF NOT EXISTS notes_fts USING fts5(title, content, tags, content='notes', content_rowid='rowid', tokenize='unicode61 remove_diacritics 2');
    CREATE TRIGGER IF NOT EXISTS notes_ai AFTER INSERT ON notes BEGIN
      INSERT INTO notes_fts(rowid,title,content,tags) VALUES(new.rowid,new.title,new.content,new.tags); END;
    CREATE TRIGGER IF NOT EXISTS notes_ad AFTER DELETE ON notes BEGIN
      INSERT INTO notes_fts(notes_fts,rowid,title,content,tags) VALUES('delete',old.rowid,old.title,old.content,old.tags); END;
    CREATE TRIGGER IF NOT EXISTS notes_au AFTER UPDATE ON notes BEGIN
      INSERT INTO notes_fts(notes_fts,rowid,title,content,tags) VALUES('delete',old.rowid,old.title,old.content,old.tags);
      INSERT INTO notes_fts(rowid,title,content,tags) VALUES(new.rowid,new.title,new.content,new.tags); END;
    CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(body, sender, content='messages', content_rowid='rowid', tokenize='unicode61 remove_diacritics 2');
    CREATE TRIGGER IF NOT EXISTS messages_ai AFTER INSERT ON messages BEGIN
      INSERT INTO messages_fts(rowid,body,sender) VALUES(new.rowid,new.body,new.sender); END;
    CREATE TRIGGER IF NOT EXISTS messages_ad AFTER DELETE ON messages BEGIN
      INSERT INTO messages_fts(messages_fts,rowid,body,sender) VALUES('delete',old.rowid,old.body,old.sender); END;
    CREATE TRIGGER IF NOT EXISTS messages_au AFTER UPDATE ON messages BEGIN
      INSERT INTO messages_fts(messages_fts,rowid,body,sender) VALUES('delete',old.rowid,old.body,old.sender);
      INSERT INTO messages_fts(rowid,body,sender) VALUES(new.rowid,new.body,new.sender); END;
    PRAGMA user_version = 1;
  `);
  if (seed && !db.prepare('SELECT id FROM notebooks LIMIT 1').get()) seedDatabase(db);
  return db;
}

export function transaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try { const result = fn(); db.exec('COMMIT'); return result; }
  catch (error) { db.exec('ROLLBACK'); throw error; }
}

export function mapNote(row) {
  return row ? { ...row, tags: JSON.parse(row.tags), favorite: !!row.favorite, archived: !!row.archived, deleted: !!row.deleted } : null;
}

export function createNote(db, data = {}) {
  const now = Date.now();
  const note = {
    id: randomUUID(), notebook_id: data.notebook_id || 'personal', title: data.title?.trim() || 'Nota sem título',
    content: data.content || '', kind: data.kind || 'text', color: data.color || 'white',
    tags: JSON.stringify(data.tags || []), favorite: data.favorite ? 1 : 0,
    source_chat_id: data.source_chat_id || null, created_at: now, updated_at: now,
  };
  db.prepare(`INSERT INTO notes(id,notebook_id,title,content,kind,color,tags,favorite,source_chat_id,created_at,updated_at)
    VALUES(:id,:notebook_id,:title,:content,:kind,:color,:tags,:favorite,:source_chat_id,:created_at,:updated_at)`).run(note);
  return mapNote(db.prepare('SELECT * FROM notes WHERE id = ?').get(note.id));
}

export function upsertChat(db, chat) {
  db.prepare(`INSERT INTO chats(id,name,is_group,updated_at) VALUES(?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET name=excluded.name,is_group=excluded.is_group,updated_at=excluded.updated_at`)
    .run(chat.id, chat.name, chat.is_group ? 1 : 0, Date.now());
}

export function ensureChatNote(db, chatId, notebookId) {
  const existing = db.prepare('SELECT * FROM notes WHERE source_chat_id=? AND notebook_id=? AND deleted=0').get(chatId, notebookId);
  if (existing) return mapNote(existing);
  const chat = db.prepare('SELECT * FROM chats WHERE id=?').get(chatId);
  if (!chat) throw new Error('Conversa não encontrada.');
  return createNote(db, { title: chat.name, notebook_id: notebookId, source_chat_id: chatId, kind: 'chat', tags: ['whatsapp'], color: 'green' });
}

export function saveMessages(db, messages) {
  const statement = db.prepare(`INSERT OR IGNORE INTO messages(id,chat_id,sender,body,type,from_me,sent_at,media_path,media_name,media_mime,created_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)`);
  return transaction(db, () => {
    let added = 0;
    for (const m of messages) added += Number(statement.run(m.id, m.chat_id, m.sender || 'Contato', m.body || '', m.type || 'chat', m.from_me ? 1 : 0,
      m.sent_at || Date.now(), m.media_path || null, m.media_name || null, m.media_mime || null, Date.now()).changes);
    const chatIds = [...new Set(messages.map(m => m.chat_id))];
    for (const chatId of chatIds) {
      const last = db.prepare('SELECT body,type FROM messages WHERE chat_id=? ORDER BY sent_at DESC LIMIT 1').get(chatId);
      if (last) db.prepare('UPDATE notes SET content=?,updated_at=? WHERE source_chat_id=?').run(last.body || `[${last.type}]`, Date.now(), chatId);
    }
    return added;
  });
}

export function searchQuery(value) {
  return String(value).normalize('NFC').match(/[\p{L}\p{N}_]+/gu)?.slice(0, 20).map(word => `"${word}"*`).join(' AND ') || null;
}

export function parseWhatsAppText(text, { chatId, dateOrder = 'dmy' }) {
  const messages = [];
  let current = null;
  const clean = text.replace(/^\uFEFF/, '').replace(/[\u200e\u200f\u202a-\u202e]/g, '').replace(/\r\n/g, '\n');
  const pattern = /^\[?(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{2,4}),?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM|am|pm)?\]?\s*(?:-\s*)?(.*)$/;
  for (const line of clean.split('\n')) {
    const match = line.match(pattern);
    if (match) {
      const [, a, b, y, h, min, sec, period, rest] = match;
      const separator = rest.indexOf(': ');
      if (separator < 0) { current = null; continue; }
      let hour = Number(h);
      if (period) hour = hour % 12 + (period.toLowerCase() === 'pm' ? 12 : 0);
      const year = Number(y) < 100 ? 2000 + Number(y) : Number(y);
      const date = new Date(year, Number(dateOrder === 'mdy' ? a : b) - 1, Number(dateOrder === 'mdy' ? b : a), hour, Number(min), Number(sec || 0));
      const month = Number(dateOrder === 'mdy' ? a : b);
      const day = Number(dateOrder === 'mdy' ? b : a);
      if (Number.isNaN(date.getTime()) || hour < 0 || hour > 23 || Number(min) > 59 || Number(sec || 0) > 59 || date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day || (period && (Number(h) < 1 || Number(h) > 12))) { current = null; continue; }
      current = { chat_id: chatId, sender: rest.slice(0, separator), body: rest.slice(separator + 2), sent_at: date.getTime(), from_me: false };
      messages.push(current);
    } else if (current) current.body += '\n' + line;
  }
  const occurrences = new Map();
  return messages.map(m => {
    const key = `${chatId}|${m.sent_at}|${m.sender}|${m.body.trimEnd()}`;
    const count = occurrences.get(key) || 0; occurrences.set(key, count + 1);
    return { ...m, body: m.body.trimEnd(), id: `txt-${createHash('sha256').update(key + '|' + count).digest('hex')}` };
  });
}

function seedDatabase(db) {
  const now = Date.now();
  for (const [id, name, color] of [['personal', 'Pessoal', 'purple'], ['work', 'Trabalho', 'blue'], ['ideas', 'Ideias & inspirações', 'amber'], ['learning', 'Estudos', 'green']]) {
    db.prepare('INSERT INTO notebooks VALUES(?,?,?,?)').run(id, name, color, now);
  }
  const notes = [
    { notebook_id: 'ideas', title: 'Pequenas ideias, grandes começos', content: 'Um lugar para guardar aquelas ideias que aparecem no meio do dia. Sem filtro, sem pressa. Só deixar fluir.\n\nE se a próxima grande ideia já estiver nas suas conversas?', tags: ['inspiração', 'ideias'], color: 'purple', favorite: true },
    { notebook_id: 'work', title: 'Um plano para tirar do papel', kind: 'checklist', content: JSON.stringify([{text:'Definir o objetivo do projeto',done:true},{text:'Reunir referências e inspirações',done:true},{text:'Organizar as primeiras entregas',done:false},{text:'Reservar tempo para criar',done:false}]), tags: ['planejamento'], color: 'white', favorite: true },
    { notebook_id: 'personal', title: 'Mais espaço para o que importa', content: 'Menos abas abertas. Mais ideias no lugar certo.\n\nAnotar é abrir espaço na cabeça para viver o resto.', tags: ['vida', 'reflexões'], color: 'peach' },
    { notebook_id: 'learning', title: 'Aprender um pouco, todos os dias', content: '→ Ler 10 páginas de um bom livro\n→ Experimentar algo pela primeira vez\n→ Anotar uma coisa que aprendi\n\nO progresso mora na constância.', tags: ['aprendizado', 'rotina'], color: 'green' },
    { notebook_id: 'ideas', title: 'Um respiro entre as ideias', content: 'Sair para caminhar. Observar as cores. Encontrar inspiração nas coisas mais simples.\n\nCriatividade também é saber fazer uma pausa.', tags: ['criatividade'], color: 'landscape' },
    { notebook_id: 'personal', title: 'Sua próxima ideia começa aqui', content: 'Pode ser uma frase, uma lista, um plano ou só um pensamento solto. Esse espaço é seu.\n\nDica: conecte o WhatsApp para trazer suas conversas para cá.', tags: ['bem-vindo'], color: 'yellow' },
  ];
  notes.forEach((note, i) => {
    const created = createNote(db, note);
    db.prepare('UPDATE notes SET updated_at=? WHERE id=?').run(now - i * 3600000, created.id);
  });
}
