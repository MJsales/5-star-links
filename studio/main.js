// 5 Star Studio -- desktop window, wiring between the UI and the engine.
const { app, BrowserWindow, ipcMain, shell, dialog, safeStorage } = require('electron');
const path = require('path');
const fs = require('fs');
const settings = require('./src/settings');
const clipper = require('./src/clipper');
const tiktok = require('./src/tiktok');
const { Agent } = require('./src/agent');

let win = null;
let agent = null;
let busy = false;
const pendingConfirms = new Map();

function send(event, data) { if (win && !win.isDestroyed()) win.webContents.send('studio', { event, data }); }
function log(msg) { send('log', { msg, time: Date.now() }); }

function createWindow() {
  win = new BrowserWindow({
    width: 1280, height: 820, minWidth: 900, minHeight: 600,
    backgroundColor: '#050208',
    title: '5 Star Studio',
    autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false },
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  // Links in chat open in the real browser, never inside the app window.
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
}

app.whenReady().then(() => {
  const workDir = path.join(app.getPath('userData'), 'work');
  fs.mkdirSync(workDir, { recursive: true });
  settings.init(app.getPath('userData'), safeStorage, path.join(app.getPath('videos'), '5 Star Clips'));
  clipper.setLogger(log);
  tiktok.setLogger(log);

  agent = new Agent({
    log, workDir,
    emit: send,
    openFolder: dir => { fs.mkdirSync(dir, { recursive: true }); shell.openPath(dir); },
    confirmPost: (clip, caption, mode) => new Promise(resolve => {
      const id = Math.random().toString(36).slice(2);
      pendingConfirms.set(id, resolve);
      send('confirm-post', { id, clip, caption, mode });
    }),
  });

  ipcMain.handle('init', () => ({
    settings: settings.publicView(),
    clips: settings.clips().filter(c => fs.existsSync(c.path)),
    tools: clipper.checkTools(),
    redirectUri: tiktok.redirectUri(),
    platform: process.platform,
  }));

  ipcMain.handle('chat', async (_e, text) => {
    if (busy) return { error: 'Still working on the last request. Hit Stop first if you want to cancel it.' };
    busy = true;
    send('busy', true);
    try { await agent.send(text); return { ok: true }; }
    catch (e) { return { error: e.message }; }
    finally { busy = false; send('busy', false); send('progress', null); }
  });
  ipcMain.handle('stop', () => { agent.stop(); return true; });
  ipcMain.handle('new-chat', () => { agent.reset(); return true; });

  ipcMain.handle('confirm-reply', (_e, { id, ok }) => {
    const r = pendingConfirms.get(id);
    if (r) { pendingConfirms.delete(id); r(!!ok); }
    return true;
  });

  ipcMain.handle('save-settings', (_e, patch) => {
    const allowed = ['anthropicKey', 'model', 'tiktokClientKey', 'tiktokClientSecret', 'tiktokRedirectPort',
      'postMode', 'askBeforePosting', 'captions', 'defaultClipLength', 'outputDir'];
    const clean = {};
    for (const k of allowed) if (patch[k] !== undefined && !(['anthropicKey', 'tiktokClientSecret'].includes(k) && patch[k] === '')) clean[k] = patch[k];
    settings.set(clean);
    return { settings: settings.publicView(), redirectUri: tiktok.redirectUri() };
  });

  ipcMain.handle('pick-folder', async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'] });
    return r.canceled ? null : r.filePaths[0];
  });
  ipcMain.handle('pick-video', async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: [{ name: 'Video', extensions: ['mp4', 'mov', 'mkv', 'webm', 'm4v', 'avi'] }] });
    return r.canceled ? null : r.filePaths[0];
  });

  ipcMain.handle('install-tools', () => clipper.installTools());
  ipcMain.handle('tiktok-connect', async () => {
    try { return { account: await tiktok.connect(url => shell.openExternal(url)) }; }
    catch (e) { return { error: e.message }; }
  });
  ipcMain.handle('tiktok-disconnect', () => { tiktok.disconnect(); return true; });

  ipcMain.handle('open-clip', (_e, id) => {
    const c = settings.clips().find(x => x.id === id);
    if (c) shell.showItemInFolder(c.path);
  });
  ipcMain.handle('delete-clip', (_e, id) => {
    const c = settings.clips().find(x => x.id === id);
    if (c) { try { fs.unlinkSync(c.path); } catch {} settings.removeClip(id); }
    return settings.clips().filter(x => fs.existsSync(x.path));
  });
  ipcMain.handle('post-clip', async (_e, { id, caption, mode }) => {
    const c = settings.clips().find(x => x.id === id);
    if (!c) return { error: 'Clip not found' };
    try {
      log('Posting "' + c.title + '" to TikTok...');
      const r = await tiktok.post(c.path, caption || c.caption, mode || settings.get().postMode);
      settings.updateClip(id, { posted: { ...r, at: Date.now() }, caption: caption || c.caption });
      log(r.mode === 'direct' ? 'Posted to TikTok.' : 'Sent to your TikTok inbox. Open TikTok on your phone to publish it.');
      send('clips', settings.clips());
      return { ok: true, status: r.status };
    } catch (e) { log('Error: ' + e.message); return { error: e.message }; }
  });

  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
