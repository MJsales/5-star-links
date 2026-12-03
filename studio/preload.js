const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('studio', {
  init: () => ipcRenderer.invoke('init'),
  chat: text => ipcRenderer.invoke('chat', text),
  stop: () => ipcRenderer.invoke('stop'),
  newChat: () => ipcRenderer.invoke('new-chat'),
  confirmReply: (id, ok) => ipcRenderer.invoke('confirm-reply', { id, ok }),
  saveSettings: patch => ipcRenderer.invoke('save-settings', patch),
  pickFolder: () => ipcRenderer.invoke('pick-folder'),
  pickVideo: () => ipcRenderer.invoke('pick-video'),
  installTools: () => ipcRenderer.invoke('install-tools'),
  tiktokConnect: () => ipcRenderer.invoke('tiktok-connect'),
  tiktokDisconnect: () => ipcRenderer.invoke('tiktok-disconnect'),
  openClip: id => ipcRenderer.invoke('open-clip', id),
  deleteClip: id => ipcRenderer.invoke('delete-clip', id),
  postClip: (id, caption, mode) => ipcRenderer.invoke('post-clip', { id, caption, mode }),
  // Drag-and-drop gives File objects; this turns one into its path on disk.
  pathForFile: f => { try { return webUtils.getPathForFile(f); } catch { return f.path || ''; } },
  on: fn => ipcRenderer.on('studio', (_e, msg) => fn(msg.event, msg.data)),
});
