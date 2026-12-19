const { app, BrowserWindow, ipcMain, dialog, shell, Notification } = require('electron');
const { spawn } = require('node:child_process');
const { join } = require('node:path');
const { randomUUID } = require('node:crypto');
const { startReminderScheduler } = require('./reminder-scheduler.cjs');
let reminderScheduler;
const liveNotifications = new Set();
const shutdownToken = randomUUID();
let allowClose = false, shutdownStarted = false;
const { writeFile, appendFile, mkdir } = require('node:fs/promises');
let mainWindow, backend, origin, quitting = false;
app.setName('Elo');
if(process.platform === 'win32') app.setAppUserModelId('com.elo.notas');
if (!app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', () => { if (mainWindow) { if (mainWindow.isMinimized()) mainWindow.restore(); mainWindow.focus(); } });
app.on('window-all-closed', () => app.quit());
app.on('before-quit', event => {
  if (quitting) return;
  event.preventDefault();
  if (mainWindow && !mainWindow.isDestroyed() && !allowClose) { mainWindow.webContents.send('prepare-close'); return; }
  if (shutdownStarted) return;
  shutdownStarted = true;
  reminderScheduler?.stop();
  (async () => {
    try { if (origin) await fetch(origin + '/api/shutdown', { method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify({token: shutdownToken}), signal: AbortSignal.timeout(6000) }); } catch {}
    await new Promise(resolve => { if (!backend || backend.exitCode !== null) return resolve(); backend.once('exit',resolve); setTimeout(resolve,6000).unref(); });
    quitting = true; backend?.kill(); app.quit();
  })();
});
app.whenReady().then(async () => {
  const dataDir = app.getPath('userData');
  await mkdir(dataDir, { recursive: true });
  const node = app.isPackaged ? join(process.resourcesPath, 'runtime', process.platform === 'win32' ? 'node.exe' : 'node') : process.env.ELO_NODE_PATH;
  if (!node) { dialog.showErrorBox('Elo', 'Execute o aplicativo com pnpm desktop.'); return app.quit(); }
  const root = app.isPackaged ? app.getAppPath() : join(__dirname, '..');
  backend = spawn(node, [join(root, 'server', 'index.js'), '--production'], {
    cwd: root, env: { ...process.env, ELO_DATA_DIR: dataDir, ELO_DESKTOP: '1', ELO_SHUTDOWN_TOKEN: shutdownToken, PORT: '0', NODE_ENV: 'production' }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']
  });
  let buffer = '';
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('O aplicativo demorou para iniciar. Consulte elo.log na pasta de dados.')), 45000);
    backend.stdout.on('data', chunk => { buffer += chunk.toString(); const match = buffer.match(/ELO_READY:(\d+)/); if (match) { clearTimeout(timer); resolve(`http://127.0.0.1:${match[1]}`); } });
    backend.once('error', error => { clearTimeout(timer); reject(error); });
    backend.once('exit', code => { if (!origin) { clearTimeout(timer); reject(new Error(`Não foi possível iniciar o banco local (${code}).`)); } });
  });
  backend.stderr.on('data', chunk => appendFile(join(dataDir, 'elo.log'), chunk).catch(() => {}));
  try { origin = await ready; }
  catch (error) { dialog.showErrorBox('Não foi possível abrir o Elo', error.message); return app.quit(); }
  backend.on('exit', () => { if (!quitting && !shutdownStarted) { dialog.showErrorBox('Elo', 'O serviço local foi encerrado. Reabra o aplicativo.'); app.quit(); } });
  mainWindow = new BrowserWindow({ width: 1440, height: 940, minWidth: 840, minHeight: 600, backgroundColor: '#f8f9fb', title: 'Elo — seu espaço de ideias', autoHideMenuBar: true,
    webPreferences: { preload: join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true } });
  mainWindow.webContents.setWindowOpenHandler(({ url }) => { if (/^https:\/\//.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  mainWindow.webContents.on('will-navigate', (event, url) => { if (!url.startsWith(origin + '/')) event.preventDefault(); });
  mainWindow.webContents.session.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
  mainWindow.webContents.session.on('will-download', (_event, item) => item.setSaveDialogOptions({ title: 'Salvar arquivo do Elo' }));
  mainWindow.on('close', event => { if (!allowClose && !quitting) { event.preventDefault(); mainWindow.webContents.send('prepare-close'); } });
  await mainWindow.loadURL(origin);
  mainWindow.show();
  reminderScheduler = startReminderScheduler({origin,deliver:async reminder=>{
    if(!mainWindow || mainWindow.isDestroyed()) throw new Error('A janela do Elo não está disponível.');
    mainWindow.webContents.send('reminder', {reminder,event:'due'});
    if(Notification.isSupported()) {
      const notification = new Notification({title:reminder.kind==='event'?'Elo · compromisso':'Elo · lembrete',body:reminder.title+(reminder.description?'\n'+reminder.description.slice(0,150):''),silent:!reminder.alarm});
      liveNotifications.add(notification);
      notification.on('click',()=>{if(mainWindow&&!mainWindow.isDestroyed()){if(mainWindow.isMinimized())mainWindow.restore();mainWindow.show();mainWindow.focus();mainWindow.webContents.send('reminder',{reminder,event:'open'});}});
      notification.on('close',()=>liveNotifications.delete(notification));
      notification.on('failed',()=>liveNotifications.delete(notification));
      try{notification.show();}catch{liveNotifications.delete(notification);}
    }
  },onError:error=>appendFile(join(dataDir,'elo.log'),'Lembretes: '+error.message+'\n').catch(()=>{})});
});
ipcMain.handle('export-pdf', async (event, id) => {
  if (event.sender !== mainWindow?.webContents || !/^[a-f0-9-]{36}$/.test(id)) throw new Error('Nota inválida.');
  const result = await dialog.showSaveDialog(mainWindow, { title: 'Exportar nota como PDF', defaultPath: 'Nota Elo.pdf', filters: [{ name: 'PDF', extensions: ['pdf'] }] });
  if (result.canceled) return { canceled: true };
  const printWindow = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
  try {
    await printWindow.loadURL(`${origin}/print/${id}`);
    const pdf = await printWindow.webContents.printToPDF({ printBackground: true, pageSize: 'A4', preferCSSPageSize: true });
    await writeFile(result.filePath, pdf);
    return { success: true };
  } finally { printWindow.destroy(); }
});
ipcMain.handle('open-data-folder', async event => { if (event.sender === mainWindow?.webContents) await shell.openPath(app.getPath('userData')); });

ipcMain.on('close-ready', (event, ready) => { if(event.sender !== mainWindow?.webContents) return; if(ready) { allowClose = true; mainWindow.close(); } else dialog.showMessageBox(mainWindow, {type:'info',title:'Conclua suas alterações',message:'Salve ou cancele o formulário aberto e aguarde qualquer arquivo terminar de salvar antes de fechar. Seus dados permanecem abertos.'}); });
