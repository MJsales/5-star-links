const $ = s => document.querySelector(s);
const $$ = s => document.querySelectorAll(s);
const api = window.studio;

const state = { settings: {}, clips: [], tools: {}, ai: {}, busy: null, mode: 'moments', tab: 'clipper', autopilot: {} };

// ------------------------------------------------------------- rendering --
function esc(s) { return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

function md(text) {
  const inline = s => esc(s)
    .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank">$1</a>');
  const out = [];
  let list = null;
  for (const line of String(text).split('\n')) {
    const m = /^\s*(?:[-*•]|(\d+)\.)\s+(.*)$/.exec(line);
    if (m) {
      const tag = m[1] ? 'ol' : 'ul';
      if (!list || list.tag !== tag) { if (list) out.push('</' + list.tag + '>'); list = { tag }; out.push('<' + tag + '>'); }
      out.push('<li>' + inline(m[2]) + '</li>');
    } else {
      if (list) { out.push('</' + list.tag + '>'); list = null; }
      if (line.trim()) out.push('<p>' + inline(line) + '</p>');
    }
  }
  if (list) out.push('</' + list.tag + '>');
  return out.join('');
}

function addMsg(role, text) {
  $('#empty')?.remove();
  const el = document.createElement('div');
  el.className = 'msg ' + role;
  if (role === 'user') el.textContent = text; else el.innerHTML = md(text);
  const feed = $('#feed');
  const working = feed.querySelector('.thinking');
  feed.insertBefore(el, working || null);
  feed.scrollTop = feed.scrollHeight;
}

function fmt(sec) { sec = Math.floor(sec || 0); return Math.floor(sec / 60) + ':' + String(sec % 60).padStart(2, '0'); }
function fileUrl(p) { return 'file:///' + p.replace(/\\/g, '/').replace(/^\/+/, '').split('/').map(encodeURIComponent).join('/'); }
function when(t) { return new Date(t).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' }); }

function renderClips() {
  const f = $('#clipFilter').value;
  let list = state.clips.slice().reverse();
  if (f === 'clip') list = list.filter(c => c.kind !== 'edit');
  if (f === 'edit') list = list.filter(c => c.kind === 'edit');
  if (f === 'unposted') list = list.filter(c => !c.posted);
  $('#clipCount').textContent = state.clips.length;
  const box = $('#clips');
  if (!list.length) {
    box.innerHTML = '<div class="none">' + (state.clips.length ? 'Nothing here.' : 'Your clips and edits show up here.') + '</div>';
    return;
  }
  box.innerHTML = list.map(c => `
    <div class="clip" data-id="${esc(c.id)}">
      <video src="${fileUrl(c.path)}#t=1" preload="metadata" muted loop playsinline></video>
      <div class="meta">
        <span class="kind">${c.kind === 'edit' ? 'Edit' : 'Clip'} · ${fmt(c.end - c.start)}</span>
        <div class="clip-title">${esc(c.title)}</div>
        <div class="sub">${esc(c.sourceTitle || '')}</div>
        <span class="badge ${c.posted ? 'posted' : ''}">${c.posted ? (c.posted.mode === 'direct' ? 'Posted' : 'In TikTok drafts') : 'Not posted'}</span>
        <div class="actions">
          <button class="post" data-act="post">${c.posted ? 'Repost' : 'Post'}</button>
          <button data-act="show" title="Show in folder">Folder</button>
          <button data-act="delete" title="Delete">Delete</button>
        </div>
      </div>
    </div>`).join('');
}

function renderStatus() {
  const s = state.settings;
  const chip = $('#tiktokChip');
  chip.textContent = s.tiktokAccount ? 'TikTok: ' + s.tiktokAccount : 'TikTok: not connected';
  chip.className = 'chip ' + (s.tiktokAccount ? 'on' : 'off');

  const ai = state.ai;
  const aiChip = $('#aiChip');
  if (!ai.enabled) { aiChip.textContent = 'AI: off (rules)'; aiChip.className = 'chip off'; }
  else if (ai.running && ai.hasModel) { aiChip.textContent = 'AI: ' + ai.model; aiChip.className = 'chip on'; }
  else { aiChip.textContent = ai.running ? 'AI: model missing' : 'AI: Ollama not running'; aiChip.className = 'chip off'; }

  const banner = $('#setupBanner');
  if (!state.tools.ffmpeg || !state.tools.ytdlp) {
    banner.innerHTML = '<span>ffmpeg and yt-dlp are needed to download and cut videos.</span><button class="ghost" id="bannerBtn">Install them</button>';
    banner.classList.remove('hidden');
    $('#bannerBtn').onclick = openSettings;
  } else banner.classList.add('hidden');
}

function renderAutopilot() {
  const s = state.settings, ap = state.autopilot;
  $('#apOn').checked = !!s.autopilot;
  $('#apOnLabel').textContent = s.autopilot ? 'On' : 'Off';
  $('#apDot').classList.toggle('on', !!s.autopilot);
  let st = s.autopilot ? (ap.next ? 'Next run ' + when(ap.next) : 'On') : 'Off';
  if (s.autopilotLastRun) st += ' · last run ' + when(s.autopilotLastRun);
  $('#apStatus').textContent = st;
}

function fillAutopilotForm() {
  const s = state.settings;
  $('#apTopics').value = s.autopilotTopics || '';
  $('#apEvery').value = String(s.autopilotEveryHours || 6);
  $('#apClips').value = s.autopilotClips || 3;
  $('#apPost').value = String(!!s.autopilotPost);
  renderAutopilot();
}

// ---------------------------------------------------------------- tabs ----
function showTab(tab) {
  state.tab = tab;
  $$('.tabs button').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
  $('#tab-edits').classList.toggle('hidden', tab !== 'edits');
  $('#tab-autopilot').classList.toggle('hidden', tab !== 'autopilot');
  $('#empty')?.classList.toggle('hidden', tab !== 'clipper');
  if (tab === 'autopilot') fillAutopilotForm();
  if (tab === 'edits') $('#eTheme').focus();
}

// ------------------------------------------------------------- actions ----
function defaults() {
  return { count: +$('#oCount').value, seconds: +$('#oLen').value, mode: state.mode, post: $('#oPost').checked };
}

async function go(text) {
  text = text.trim();
  if (!text || state.busy) return;
  addMsg('user', text);
  $('#input').value = ''; autosize();
  await api.command(text, defaults());
}

function setBusy(label) {
  state.busy = label;
  $('#sendBtn').classList.toggle('hidden', !!label);
  $('#stopBtn').classList.toggle('hidden', !label);
  $('#editBtn').disabled = !!label;
  $('#apRunNow').disabled = !!label;
  const feed = $('#feed');
  feed.querySelector('.thinking')?.remove();
  if (label) {
    const t = document.createElement('div');
    t.className = 'thinking';
    t.textContent = label;
    feed.appendChild(t);
    feed.scrollTop = feed.scrollHeight;
  }
}

function autosize() { const t = $('#input'); t.style.height = 'auto'; t.style.height = Math.min(160, t.scrollHeight) + 'px'; }
function insertSource(p) {
  const t = $('#input');
  t.value = (t.value.trim() ? t.value.trim() + ' ' : '') + p;
  autosize(); t.focus();
  showTab('clipper');
}

// ------------------------------------------------------------- settings ---
async function openSettings() {
  const s = state.settings;
  $('#sUseAI').checked = !!s.useAI;
  $('#sModel').value = s.ollamaModel || '';
  $('#sOllama').value = s.ollamaUrl || '';
  $('#sLength').value = s.defaultClipLength;
  $('#sCaptions').checked = !!s.captions;
  $('#sRewards').checked = !!s.creatorRewards;
  $('#sOutputDir').value = s.outputDir || '';
  $('#sClientKey').value = s.tiktokClientKey || '';
  $('#sClientSecret').value = '';
  $('#secretState').textContent = s.hasTiktokSecret ? '· saved' : '';
  $('#sPostMode').value = s.postMode;
  $('#sAsk').checked = !!s.askBeforePosting;
  $('#sPort').value = s.tiktokRedirectPort;
  $('#redirectUri').textContent = state.redirectUri;
  $('#tiktokState').textContent = s.tiktokAccount ? 'Connected as ' + s.tiktokAccount : 'Not connected';
  $('#connectBtn').textContent = s.tiktokAccount ? 'Reconnect' : 'Connect TikTok';
  $('#disconnectBtn').classList.toggle('hidden', !s.tiktokAccount);
  const t = state.tools;
  $('#toolsState').innerHTML = 'ffmpeg ' + (t.ffmpeg ? '✓' : '✗') + ' &nbsp; yt-dlp ' + (t.ytdlp ? '✓' : '✗');
  $('#installToolsBtn').classList.toggle('hidden', t.ffmpeg && t.ytdlp);
  $('#saveMsg').textContent = '';
  renderAiState();
  $('#settingsModal').classList.remove('hidden');
}

function renderAiState() {
  const ai = state.ai;
  let txt;
  if (!ai.enabled) txt = 'Off. Using built-in rules.';
  else if (!ai.running) txt = 'Ollama isn\'t running. Using built-in rules until it is.';
  else if (!ai.hasModel) txt = 'Ollama is running, but ' + ai.model + ' isn\'t downloaded yet.';
  else txt = 'Ready: ' + ai.model;
  $('#aiState').textContent = txt;
  $('#pullBtn').classList.toggle('hidden', !(ai.enabled && ai.running && !ai.hasModel));
}

async function saveSettings() {
  const r = await api.saveSettings({
    useAI: $('#sUseAI').checked,
    ollamaModel: $('#sModel').value.trim() || 'qwen2.5:7b',
    ollamaUrl: $('#sOllama').value.trim() || 'http://127.0.0.1:11434',
    defaultClipLength: Math.max(15, Math.min(600, +$('#sLength').value || 90)),
    captions: $('#sCaptions').checked,
    creatorRewards: $('#sRewards').checked,
    outputDir: $('#sOutputDir').value,
    tiktokClientKey: $('#sClientKey').value.trim(),
    tiktokClientSecret: $('#sClientSecret').value.trim(),
    postMode: $('#sPostMode').value,
    askBeforePosting: $('#sAsk').checked,
    tiktokRedirectPort: +$('#sPort').value || 3455,
  });
  state.settings = r.settings;
  state.redirectUri = r.redirectUri;
  state.ai = await api.aiStatus();
  renderStatus();
}

// --------------------------------------------------------------- events ---
api.on((event, data) => {
  switch (event) {
    case 'say': addMsg(data.error ? 'error' : 'assistant', data.text); break;
    case 'busy': setBusy(data); break;
    case 'log': {
      const line = document.createElement('div');
      line.textContent = new Date(data.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) + '  ' + data.msg;
      $('#log').appendChild(line);
      $('#log').scrollTop = $('#log').scrollHeight;
      $('#activityLast').textContent = data.msg.length > 60 ? data.msg.slice(0, 60) + '…' : data.msg;
      const t = $('#feed .thinking');
      if (t) t.textContent = data.msg.length > 90 ? data.msg.slice(0, 90) + '…' : data.msg;
      break;
    }
    case 'clips': state.clips = data; renderClips(); break;
    case 'progress': {
      const p = $('#progress');
      if (!data) { p.classList.add('hidden'); break; }
      p.classList.remove('hidden');
      p.querySelector('i').style.width = Math.round(data.pct * 100) + '%';
      p.querySelector('span').textContent = data.label;
      break;
    }
    case 'autopilot': state.autopilot = data; renderAutopilot(); break;
    case 'ai-pull': $('#aiState').textContent = 'Downloading: ' + data; break;
    case 'confirm-post': {
      $('#confirmVideo').src = fileUrl(data.clip.path);
      $('#confirmClipTitle').textContent = data.clip.title;
      $('#confirmCaption').value = data.caption;
      $('#confirmMode').textContent = data.mode === 'direct'
        ? 'This publishes to your profile right away.'
        : 'This goes to your TikTok drafts. Open TikTok on your phone to publish it.';
      $('#confirmModal').dataset.id = data.id;
      $('#confirmModal').classList.remove('hidden');
      break;
    }
  }
});

function closeConfirm(ok) {
  const m = $('#confirmModal');
  m.classList.add('hidden');
  $('#confirmVideo').pause();
  api.confirmReply(m.dataset.id, ok);
}
$('#confirmYes').onclick = () => closeConfirm(true);
$('#confirmNo').onclick = () => closeConfirm(false);

// Clipper
$('#composer').addEventListener('submit', e => { e.preventDefault(); go($('#input').value); });
$('#input').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); go($('#input').value); } });
$('#input').addEventListener('input', autosize);
$('#stopBtn').onclick = () => api.stop();
$('#attachBtn').onclick = async () => { const p = await api.pickVideo(); if (p) insertSource(p); };
$$('.seg button').forEach(b => b.onclick = () => {
  state.mode = b.dataset.mode;
  $$('.seg button').forEach(x => x.classList.toggle('on', x === b));
  $('#oCount').disabled = state.mode === 'parts';
});
$$('.suggestions button').forEach(b => b.onclick = () => {
  if (b.dataset.tabGo) return showTab(b.dataset.tabGo);
  if (b.dataset.send) return go(b.dataset.send);
  $('#input').value = b.dataset.fill; autosize(); $('#input').focus();
});
$$('.tabs button').forEach(b => b.onclick = () => showTab(b.dataset.tab));

// Edits
$('#editBtn').onclick = async () => {
  const theme = $('#eTheme').value.trim(), song = $('#eSong').value.trim();
  if (!theme || !song) { (theme ? $('#eSong') : $('#eTheme')).focus(); return; }
  addMsg('user', 'Make a ' + theme + ' edit to ' + song);
  await api.edit({ theme, song, seconds: +$('#eLength').value, post: $('#ePost').checked });
};

// Autopilot
async function saveAutopilot(extra) {
  const r = await api.saveSettings({
    autopilotTopics: $('#apTopics').value,
    autopilotEveryHours: +$('#apEvery').value,
    autopilotClips: Math.max(1, Math.min(10, +$('#apClips').value || 3)),
    autopilotPost: $('#apPost').value === 'true',
    ...extra,
  });
  state.settings = r.settings;
  renderAutopilot();
}
$('#apOn').onchange = () => saveAutopilot({ autopilot: $('#apOn').checked });
$('#apSave').onclick = async () => { await saveAutopilot({}); $('#apStatus').textContent = 'Saved · ' + $('#apStatus').textContent; };
$('#apRunNow').onclick = async () => {
  await saveAutopilot({});
  const r = await api.autopilotRunNow();
  if (r.error) addMsg('error', r.error);
};

// Settings
$('#settingsBtn').onclick = openSettings;
$('#tiktokChip').onclick = openSettings;
$('#aiChip').onclick = openSettings;
$$('[data-close]').forEach(b => b.onclick = () => b.closest('.modal').classList.add('hidden'));
document.addEventListener('keydown', e => { if (e.key === 'Escape') $('#settingsModal').classList.add('hidden'); });
$('#saveSettingsBtn').onclick = async () => { await saveSettings(); await openSettings(); $('#saveMsg').textContent = 'Saved'; };
$('#pickFolderBtn').onclick = async () => { const p = await api.pickFolder(); if (p) $('#sOutputDir').value = p; };
$('#pullBtn').onclick = async () => {
  $('#pullBtn').disabled = true;
  const r = await api.aiPull();
  $('#pullBtn').disabled = false;
  if (r.error) $('#aiState').textContent = r.error;
  else { state.ai = r.status; renderAiState(); renderStatus(); }
};
$('#installToolsBtn').onclick = async () => {
  $('#installToolsBtn').disabled = true;
  $('#toolsState').textContent = 'Installing… this can take a few minutes';
  state.tools = await api.installTools();
  $('#installToolsBtn').disabled = false;
  openSettings(); renderStatus();
};
$('#connectBtn').onclick = async () => {
  await saveSettings();
  $('#tiktokState').textContent = 'Finish signing in in your browser…';
  const r = await api.tiktokConnect();
  if (r.error) $('#tiktokState').textContent = r.error;
  else { state.settings.tiktokAccount = r.account; openSettings(); renderStatus(); }
};
$('#disconnectBtn').onclick = async () => { await api.tiktokDisconnect(); state.settings.tiktokAccount = null; openSettings(); renderStatus(); };

// Library
$('#clipFilter').onchange = renderClips;
$('#clips').addEventListener('mouseover', e => { const v = e.target.closest('video'); if (v) v.play().catch(() => {}); });
$('#clips').addEventListener('mouseout', e => { const v = e.target.closest('video'); if (v) v.pause(); });
$('#clips').addEventListener('click', async e => {
  const b = e.target.closest('button[data-act]');
  if (!b) return;
  const id = b.closest('.clip').dataset.id;
  const clip = state.clips.find(c => c.id === id);
  if (b.dataset.act === 'show') api.openClip(id);
  if (b.dataset.act === 'delete' && confirm('Delete "' + clip.title + '"?')) { state.clips = await api.deleteClip(id); renderClips(); }
  if (b.dataset.act === 'post') {
    if (!state.settings.tiktokAccount) { openSettings(); return; }
    b.disabled = true; b.textContent = 'Posting…';
    const r = await api.postClip(id, clip.caption);
    b.disabled = false;
    if (r.error) { b.textContent = 'Post'; addMsg('error', r.error); }
  }
});

// Drag a video onto the window.
let dragDepth = 0;
window.addEventListener('dragenter', e => { e.preventDefault(); dragDepth++; $('#dropzone').classList.remove('hidden'); });
window.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; $('#dropzone').classList.add('hidden'); } });
window.addEventListener('dragover', e => e.preventDefault());
window.addEventListener('drop', e => {
  e.preventDefault(); dragDepth = 0; $('#dropzone').classList.add('hidden');
  const f = e.dataTransfer.files[0];
  if (f) { const p = api.pathForFile(f); if (p) insertSource(p); return; }
  const text = e.dataTransfer.getData('text');
  if (text) insertSource(text);
});

(async () => {
  const d = await api.init();
  Object.assign(state, { settings: d.settings, clips: d.clips, tools: d.tools, ai: d.ai, redirectUri: d.redirectUri });
  $('#oLen').value = [61, 75, 90, 120, 180].includes(+d.settings.defaultClipLength) ? String(d.settings.defaultClipLength) : '90';
  renderStatus();
  renderClips();
  fillAutopilotForm();
  $('#input').focus();
  // Keep the AI chip honest if Ollama is started or stopped while the app is open.
  setInterval(async () => { state.ai = await api.aiStatus(); renderStatus(); }, 30000);
})();
