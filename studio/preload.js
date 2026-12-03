const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('studio', {
  init: () => ipcRenderer.invoke('init'),
  command: (text, defaults) => ipcRenderer.invoke('command', { text, defaults }),
  edit: opts => ipcRenderer.invoke('edit', opts),
  stop: () => ipcRenderer.invoke('stop'),
  confirmReply: (id, ok) => ipcRenderer.invoke('confirm-reply', { id, ok }),
  saveSettings: patch => ipcRenderer.invoke('save-settings', patch),
  aiStatus: () => ipcRenderer.invoke('ai-status'),
  aiPull: () => ipcRenderer.invoke('ai-pull'),
  autopilotRunNow: () => ipcRenderer.invoke('autopilot-run-now'),
  pickFolder: () => ipcRenderer.invoke('pick-folder'),
  pickVideo: () => ipcRenderer.invoke('pick-video'),
  installTools: () => ipcRenderer.invoke('install-tools'),
  tiktokConnect: () => ipcRenderer.invoke('tiktok-connect'),
  tiktokDisconnect: () => ipcRenderer.invoke('tiktok-disconnect'),
  openClip: id => ipcRenderer.invoke('open-clip', id),
  deleteClip: id => ipcRenderer.invoke('delete-clip', id),
  postClip: (id, caption) => ipcRenderer.invoke('post-clip', { id, caption }),
  pathForFile: f => { try { return webUtils.getPathForFile(f); } catch { return f.path || ''; } },
  on: fn => ipcRenderer.on('studio', (_e, msg) => fn(msg.event, msg.data)),
});
