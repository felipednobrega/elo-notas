import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';

const root = resolve('.');
const data = resolve('test-results', 'integration-' + randomUUID());
mkdirSync(data, { recursive: true });
let child, base;
function start() {
  return new Promise((resolveStart, reject) => {
    child = spawn(process.execPath, ['server/index.js', '--production'], { cwd: root, env: { ...process.env, PORT: '0', ELO_DATA_DIR: data }, windowsHide: true, stdio: ['ignore','pipe','pipe'] });
    let out = '', errors = '';
    const timer = setTimeout(() => reject(new Error('Timeout iniciando backend: ' + errors)), 15000);
    child.stdout.on('data', bytes => { out += bytes; const m = out.match(/ELO_READY:(\d+)/); if (m) { clearTimeout(timer); base = 'http://127.0.0.1:' + m[1]; resolveStart(); } });
    child.stderr.on('data', bytes => { errors += bytes; });
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('exit', code => { if (!out.includes('ELO_READY')) { clearTimeout(timer); reject(new Error('Backend saiu: ' + code + ' ' + errors)); } });
  });
}
function stop() { return new Promise(resolveStop => { if (!child || child.exitCode !== null) return resolveStop(); child.once('exit', resolveStop); child.kill(); }); }
async function request(path, body, method = body === undefined ? 'GET' : 'POST') {
  const response = await fetch(base + path, { method, headers: body instanceof FormData ? {} : { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : body instanceof FormData ? body : JSON.stringify(body) });
  const contentType = response.headers.get('content-type') || '';
  const value = contentType.includes('application/json') ? await response.json() : await response.text();
  return { response, value };
}
after(stop);
test('Fluxo completo offline: notas, importação, seleção, anexos, backup e reabertura', async t => {
  await start();
  const state = (await request('/api/state')).value;
  assert.equal(state.whatsapp.status, 'disconnected');
  assert.equal(state.pending, 0);
  assert.ok(state.notebooks.length >= 1);
  const notebook = state.notebooks[0].id;
  let noteId, chatNoteId, savedMessageId, attachmentId, backupBytes;
  await t.test('criar, editar e buscar nota com acentos', async () => {
    let r = await request('/api/notes', { notebook_id: notebook, title: 'Verificação persistente', content: 'Anotação única para verificar o banco', tags: ['pesquisa'] });
    assert.equal(r.response.status, 201); noteId = r.value.id;
    r = await request('/api/notes/' + noteId, { content: 'Organização exclusiva de conteúdo offline' }, 'PATCH');
    assert.equal(r.response.status, 200);
    r = await request('/api/notes?q=organizacao');
    assert.ok(r.value.notes.some(n => n.id === noteId));
    r = await request('/api/notes?q=%22%20OR%20%2A%20--');
    assert.equal(r.response.status, 200);
  });
  await t.test('importar texto Android e iOS, repetir sem duplicar', async () => {
    const text = '18/12/2026, 10:00 - Maria: Ideia importante para o projeto\nUma segunda linha.\n18/12/2026, 10:01 - João: Link https://example.com\n[18/12/2026, 10:02:03] Você: Lembrete final';
    let r = await request('/api/import/text', { text, name: 'Grupo de teste isolado', notebook_id: notebook, dateOrder: 'dmy' });
    assert.equal(r.response.status, 200); assert.equal(r.value.added, 3);
    r = await request('/api/import/text', { text, name: 'Grupo de teste isolado', notebook_id: notebook, dateOrder: 'dmy' });
    assert.equal(r.value.added, 0);
    r = await request('/api/messages');
    assert.equal(r.value.messages.length, 3);
    assert.ok(r.value.messages.find(m => m.body.includes('segunda linha')));
    savedMessageId = r.value.messages[0].id;
  });
  await t.test('guardar só uma mensagem e consultar offline', async () => {
    let r = await request('/api/messages/save', { ids: [savedMessageId], notebook_id: notebook, title: 'Uma mensagem escolhida' });
    assert.equal(r.response.status, 200); chatNoteId = r.value.id;
    r = await request('/api/notes/' + chatNoteId); assert.equal(r.value.messages.length, 1); assert.equal(r.value.messages[0].id, savedMessageId);
    r = await request('/api/messages'); assert.equal(r.value.messages.length, 2);
    r = await request('/api/messages/save', { ids: [savedMessageId], notebook_id: notebook, note_id: chatNoteId }); assert.equal(r.response.status, 200);
    r = await request('/api/notes/' + chatNoteId); assert.equal(r.value.messages.length, 1);
    r = await request('/api/notes?q=Lembrete'); assert.ok(r.value.notes.some(n => n.id === chatNoteId));
  });
  await t.test('anexar arquivo, exportar texto e gerar documento de impressão seguro', async () => {
    const form = new FormData(); form.append('files', new Blob(['Anexo local para teste'], { type: 'text/plain' }), 'anexo.txt');
    let r = await request('/api/notes/' + noteId + '/attachments', form); assert.equal(r.response.status, 200);
    r = await request('/api/notes/' + noteId); assert.equal(r.value.attachments.length, 1); attachmentId = r.value.attachments[0].id;
    r = await request('/api/media/' + attachmentId); assert.equal(r.value, 'Anexo local para teste');
    r = await request('/api/notes/' + noteId + '/export'); assert.ok(r.value.includes('Organização exclusiva'));
    await request('/api/notes/' + noteId, { title: '<script>alert(1)</script>' }, 'PATCH');
    r = await request('/print/' + noteId); assert.ok(r.value.includes('&lt;script&gt;')); assert.ok(!r.value.includes('<script>alert(1)</script>'));
  });
  await t.test('backup e restauração idempotente com anexo', async () => {
    const r = await fetch(base + '/api/backup'); assert.equal(r.status, 200); backupBytes = new Uint8Array(await r.arrayBuffer()); assert.ok(backupBytes.length > 1000);
    const form = new FormData(); form.append('file', new Blob([backupBytes]), 'teste.elo');
    const restored = await request('/api/backup/restore', form); assert.equal(restored.response.status, 200, JSON.stringify(restored.value));
    const a = await request('/api/media/' + attachmentId); assert.equal(a.value, 'Anexo local para teste');
    const messages = await request('/api/messages?pending=false'); assert.equal(messages.value.messages.length, 3);
  });
  await t.test('reabrir banco e preservar conteúdo e integridade', async () => {
    await stop(); await start();
    let r = await request('/api/notes/' + chatNoteId); assert.equal(r.value.messages.length, 1);
    r = await request('/api/media/' + attachmentId); assert.equal(r.value, 'Anexo local para teste');
    r = await request('/api/storage'); assert.equal(r.value.integrity, 'ok'); assert.equal(r.value.messages, 3);
    r = await request('/api/state'); assert.equal(r.value.pending, 2);
  });
  await t.test('origem externa bloqueada', async () => {
    const r = await fetch(base + '/api/notes', { method: 'POST', headers: { Origin: 'https://site-externo.example', 'Content-Type': 'application/json' }, body: JSON.stringify({ notebook_id: notebook, title: 'Não criar' }) });
    assert.equal(r.status, 403);
  });
});
