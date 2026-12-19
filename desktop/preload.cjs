const { contextBridge, ipcRenderer } = require('electron');
const closeHandlers = new Set();
ipcRenderer.on('prepare-close', async () => { try { for(const handler of closeHandlers) await handler(); ipcRenderer.send('close-ready',true); } catch { ipcRenderer.send('close-ready',false); } });
contextBridge.exposeInMainWorld('eloDesktop', {
  onReminder: handler => { const listener = (_event, value) => handler(value); ipcRenderer.on('reminder', listener); return () => ipcRenderer.removeListener('reminder', listener); },
  exportPdf: id => ipcRenderer.invoke('export-pdf', id),
  openDataFolder: () => ipcRenderer.invoke('open-data-folder'),
  onBeforeClose: handler => { closeHandlers.add(handler); return () => closeHandlers.delete(handler); }
});
