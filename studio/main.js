// 5 Star Studio -- desktop window, wiring between the UI and the engine.
const { app, BrowserWindow, ipcMain, shell, dialog, safeStorage } = require('electron');
const path = require('path');
const fs = require('fs');
const settings = require('./src/settings');
const clipper = require('./src/clipper');
const tiktok = require('./src/tiktok');
const edits = require('./src/edits');
const llm = require('./src/llm');
const { Jobs } = require('./src/pipelines');

let win = null;
let jobs = null;
const pendingConfirms = new Map();

function send(event, data) { if (win && !win.isDestroyed()) win.webContents.send('studio', { event, data }); }
function log(msg) { send('log', { msg, time: Date.now() }); }

function createWindow() {
  win = new BrowserWindow({
    width: 1320, height: 860, minWidth: 960, minHeight: 620,
    backgroundColor: '#050208',
    title: '5 Star Studio',
    autoHideMenuBar: true,
    icon: path.join(__dirname, process.platform === 'win32' ? 'icon.ico' : 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false },
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('did-finish-load', () => jobs && jobs.schedule());
}

// Runs a job and turns any error into a message in the feed.
async function guarded(fn) {
  try { await fn(); return { ok: true }; }
  catch (e) { send('say', { text: e.message, error: true }); return { error: e.message }; }
}

app.whenReady().then(() => {
  const workDir = path.join(app.getPath('userData'), 'work');
  fs.mkdirSync(workDir, { recursive: true });
  settings.init(app.getPath('userData'), safeStorage, path.join(app.getPath('videos'), '5 Star Clips'));
  clipper.setLogger(log);
  tiktok.setLogger(log);
  edits.setLogger(log);

  jobs = new Jobs({
    log, workDir,
    emit: send,
    say: text => send('say', { text }),
    confirmPost: (clip, caption, mode) => new Promise(resolve => {
      const id = Math.random().toString(36).slice(2);
      pendingConfirms.set(id, resolve);
      send('confirm-post', { id, clip, caption, mode });
    }),
  });

  ipcMain.handle('init', async () => ({
    settings: settings.publicView(),
    clips: settings.clips().filter(c => fs.existsSync(c.path)),
    tools: clipper.checkTools(),
    ai: await llm.status(),
    redirectUri: tiktok.redirectUri(),
  }));

  ipcMain.handle('command', (_e, { text, defaults }) => guarded(() => jobs.command(text, defaults)));
  ipcMain.handle('edit', (_e, o) => guarded(() => jobs.run('Making an edit', () => jobs.makeEdit(o))));
  ipcMain.handle('stop', () => { jobs.stop(); return true; });
  ipcMain.handle('confirm-reply', (_e, { id, ok }) => {
    const r = pendingConfirms.get(id);
    if (r) { pendingConfirms.delete(id); r(!!ok); }
    return true;
  });

  ipcMain.handle('save-settings', (_e, patch) => {
    const allowed = ['useAI', 'ollamaUrl', 'ollamaModel', 'creatorRewards', 'editLength', 'autopilot', 'autopilotTopics',
      'autopilotEveryHours', 'autopilotClips', 'autopilotPost', 'tiktokClientKey', 'tiktokClientSecret', 'tiktokRedirectPort',
      'postMode', 'askBeforePosting', 'captions', 'defaultClipLength', 'outputDir'];
    const clean = {};
    for (const k of allowed) if (patch[k] !== undefined && !(k === 'tiktokClientSecret' && patch[k] === '')) clean[k] = patch[k];
    settings.set(clean);
    if ('autopilot' in clean || 'autopilotEveryHours' in clean) jobs.schedule();
    return { settings: settings.publicView(), redirectUri: tiktok.redirectUri() };
  });

  ipcMain.handle('ai-status', () => llm.status());
  ipcMain.handle('ai-pull', async () => {
    try { await llm.pull(p => send('ai-pull', p)); return { status: await llm.status() }; }
    catch (e) { return { error: /fetch failed|ECONNREFUSED/.test(e.message) ? 'Ollama isn\'t running. Install it from ollama.com and open it first.' : e.message }; }
  });
  ipcMain.handle('autopilot-run-now', () => {
    if (jobs.busy) return { error: 'Busy with another job right now.' };
    jobs.autopilotRun();
    return { ok: true };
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
  ipcMain.handle('post-clip', async (_e, { id, caption }) => {
    const c = settings.clips().find(x => x.id === id);
    if (!c) return { error: 'Clip not found' };
    try {
      const mode = settings.get().postMode;
      await jobs.postOne(c, caption, mode);
      send('say', { text: mode === 'direct' ? 'Posted **' + c.title + '** to TikTok.' : 'Sent **' + c.title + '** to your TikTok drafts. Open TikTok on your phone to publish it.' });
      return { ok: true };
    } catch (e) { return { error: e.message }; }
  });

  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
