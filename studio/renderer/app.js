const $ = s => document.querySelector(s);
const api = window.studio;

const state = { settings: {}, clips: [], tools: {}, busy: false, toolChips: {}, thinkingEl: null };

const TOOL_LABELS = {
  get_video: 'Looking up the video',
  find_best_moments: 'Finding the best moments',
  make_clips: 'Rendering clips',
  list_clips: 'Checking your clips',
  post_clip: 'Posting to TikTok',
  open_clips_folder: 'Opening clips folder',
};

// ------------------------------------------------------------- rendering --
function esc(s) { return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

// Small markdown: paragraphs, bullet/numbered lists, **bold**, `code`, links.
function md(text) {
  const inline = s => esc(s)
    .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank">$1</a>');
  const out = [];
  let list = null;
  for (const line of text.split('\n')) {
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
  clearThinking();
  const el = document.createElement('div');
  el.className = 'msg ' + role;
  if (role === 'assistant') el.innerHTML = md(text); else el.textContent = text;
  $('#chat').appendChild(el);
  scrollChat();
  return el;
}

function showThinking() {
  clearThinking();
  state.thinkingEl = document.createElement('div');
  state.thinkingEl.className = 'thinking';
  state.thinkingEl.textContent = 'Working';
  $('#chat').appendChild(state.thinkingEl);
  scrollChat();
}
function clearThinking() { if (state.thinkingEl) { state.thinkingEl.remove(); state.thinkingEl = null; } }
function scrollChat() { const c = $('#chat'); c.scrollTop = c.scrollHeight; }

function toolChip(d) {
  if (d.state === 'start') {
    clearThinking();
    const el = document.createElement('div');
    el.className = 'toolchip';
    el.innerHTML = '<span class="dot"></span>' + esc(TOOL_LABELS[d.name] || d.name) +
      (d.input && d.input.moments ? ' (' + d.input.moments.length + ')' : '');
    $('#chat').appendChild(el);
    state.toolChips[d.name] = el;
    scrollChat();
  } else {
    const el = state.toolChips[d.name];
    if (el) el.classList.add(d.state);
    if (state.busy) showThinking();
  }
}

function fmt(sec) { sec = Math.floor(sec || 0); return Math.floor(sec / 60) + ':' + String(sec % 60).padStart(2, '0'); }
function fileUrl(p) { return 'file:///' + p.replace(/\\/g, '/').replace(/^\/+/, '').split('/').map(encodeURIComponent).join('/'); }

function renderClips() {
  const filter = $('#clipFilter').value;
  let list = state.clips.slice().reverse();
  if (filter === 'posted') list = list.filter(c => c.posted);
  if (filter === 'unposted') list = list.filter(c => !c.posted);
  $('#clipCount').textContent = state.clips.length;
  const box = $('#clips');
  if (!list.length) {
    box.innerHTML = '<div class="none">' + (state.clips.length ? 'Nothing here.' : 'Your clips show up here.<br>Ask the assistant to clip a video to get started.') + '</div>';
    return;
  }
  box.innerHTML = list.map(c => `
    <div class="clip" data-id="${esc(c.id)}">
      <video src="${fileUrl(c.path)}#t=1" preload="metadata" muted loop playsinline></video>
      <div class="meta">
        <div class="clip-title">${esc(c.title)}</div>
        <div class="sub">${esc(c.sourceTitle || '')} · ${fmt(c.start)}–${fmt(c.end)}</div>
        <span class="badge ${c.posted ? 'posted' : ''}">${c.posted ? (c.posted.mode === 'direct' ? 'Posted' : 'In TikTok drafts') : 'Not posted'}</span>
        <div class="actions">
          <button class="post" data-act="post">${c.posted ? 'Repost' : 'Post'}</button>
          <button data-act="show" title="Show in folder">Folder</button>
          <button data-act="delete" title="Delete clip">Delete</button>
        </div>
      </div>
    </div>`).join('');
}

function renderSettingsState() {
  const s = state.settings;
  const chip = $('#tiktokChip');
  chip.textContent = s.tiktokAccount ? 'TikTok: ' + s.tiktokAccount : 'TikTok: not connected';
  chip.className = 'chip ' + (s.tiktokAccount ? 'on' : 'off');

  const banner = $('#setupBanner');
  const missing = [];
  if (!s.hasAnthropicKey) missing.push('add your Claude API key');
  if (!state.tools.ffmpeg || !state.tools.ytdlp) missing.push('install ffmpeg and yt-dlp');
  if (missing.length) {
    banner.innerHTML = '<span>To get started, ' + missing.join(' and ') + '.</span><button class="ghost" id="bannerBtn">Open settings</button>';
    banner.classList.remove('hidden');
    $('#bannerBtn').onclick = openSettings;
  } else banner.classList.add('hidden');
}

// ---------------------------------------------------------------- chat ----
async function sendText(text) {
  text = text.trim();
  if (!text || state.busy) return;
  addMsg('user', text);
  $('#input').value = '';
  autosize();
  showThinking();
  const r = await api.chat(text);
  clearThinking();
  if (r && r.error) addMsg('error', r.error);
}

function setBusy(b) {
  state.busy = b;
  $('#sendBtn').classList.toggle('hidden', b);
  $('#stopBtn').classList.toggle('hidden', !b);
  if (!b) clearThinking();
}

function autosize() { const t = $('#input'); t.style.height = 'auto'; t.style.height = Math.min(160, t.scrollHeight) + 'px'; }

function insertSource(p) {
  const t = $('#input');
  const val = t.value.trim();
  t.value = val ? val + ' ' + p : 'Clip the 3 best moments from ' + p;
  autosize();
  t.focus();
}

// ------------------------------------------------------------- settings ---
function openSettings() {
  const s = state.settings;
  $('#sAnthropicKey').value = '';
  $('#keyState').textContent = s.hasAnthropicKey ? '· saved' : '';
  $('#sModel').value = s.model || '';
  $('#sLength').value = s.defaultClipLength;
  $('#sCaptions').checked = !!s.captions;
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
  $('#settingsModal').classList.remove('hidden');
}

async function saveSettings() {
  const r = await api.saveSettings({
    anthropicKey: $('#sAnthropicKey').value.trim(),
    model: $('#sModel').value.trim() || 'claude-sonnet-5-5',
    defaultClipLength: Math.max(15, Math.min(180, +$('#sLength').value || 45)),
    captions: $('#sCaptions').checked,
    outputDir: $('#sOutputDir').value,
    tiktokClientKey: $('#sClientKey').value.trim(),
    tiktokClientSecret: $('#sClientSecret').value.trim(),
    postMode: $('#sPostMode').value,
    askBeforePosting: $('#sAsk').checked,
    tiktokRedirectPort: +$('#sPort').value || 3455,
  });
  state.settings = r.settings;
  state.redirectUri = r.redirectUri;
  renderSettingsState();
  return r;
}

// --------------------------------------------------------------- events ---
api.on((event, data) => {
  switch (event) {
    case 'assistant': addMsg('assistant', data); if (state.busy) showThinking(); break;
    case 'tool': toolChip(data); break;
    case 'busy': setBusy(data); break;
    case 'log': {
      const line = document.createElement('div');
      line.textContent = new Date(data.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) + '  ' + data.msg;
      $('#log').appendChild(line);
      $('#log').scrollTop = $('#log').scrollHeight;
      $('#activityLast').textContent = data.msg.length > 70 ? data.msg.slice(0, 70) + '…' : data.msg;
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
    case 'confirm-post': {
      $('#confirmVideo').src = fileUrl(data.clip.path);
      $('#confirmClipTitle').textContent = data.clip.title;
      $('#confirmCaption').value = data.caption;
      $('#confirmMode').textContent = data.mode === 'direct'
        ? 'This publishes to your profile right away.'
        : 'This goes to your TikTok inbox. Open TikTok on your phone to publish it.';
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

$('#composer').addEventListener('submit', e => { e.preventDefault(); sendText($('#input').value); });
$('#input').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendText($('#input').value); } });
$('#input').addEventListener('input', autosize);
$('#stopBtn').onclick = () => api.stop();
$('#attachBtn').onclick = async () => { const p = await api.pickVideo(); if (p) insertSource(p); };
$('#newChatBtn').onclick = async () => {
  if (state.busy) return;
  await api.newChat();
  location.reload();
};
document.querySelectorAll('.suggestions button').forEach(b => b.onclick = () => {
  if (b.dataset.send) return sendText(b.dataset.send);
  $('#input').value = b.dataset.fill; autosize(); $('#input').focus();
});

$('#settingsBtn').onclick = openSettings;
$('#tiktokChip').onclick = openSettings;
document.querySelectorAll('[data-close]').forEach(b => b.onclick = () => b.closest('.modal').classList.add('hidden'));
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && !$('#settingsModal').classList.contains('hidden')) $('#settingsModal').classList.add('hidden');
});
$('#saveSettingsBtn').onclick = async () => { await saveSettings(); $('#saveMsg').textContent = 'Saved'; openSettings(); $('#saveMsg').textContent = 'Saved'; };
$('#pickFolderBtn').onclick = async () => { const p = await api.pickFolder(); if (p) $('#sOutputDir').value = p; };
$('#installToolsBtn').onclick = async () => {
  $('#installToolsBtn').disabled = true;
  $('#toolsState').textContent = 'Installing… this can take a few minutes';
  state.tools = await api.installTools();
  $('#installToolsBtn').disabled = false;
  openSettings(); renderSettingsState();
};
$('#connectBtn').onclick = async () => {
  await saveSettings();
  $('#tiktokState').textContent = 'Finish signing in in your browser…';
  const r = await api.tiktokConnect();
  if (r.error) $('#tiktokState').textContent = r.error;
  else { state.settings.tiktokAccount = r.account; openSettings(); renderSettingsState(); }
};
$('#disconnectBtn').onclick = async () => { await api.tiktokDisconnect(); state.settings.tiktokAccount = null; openSettings(); renderSettingsState(); };

$('#clipFilter').onchange = renderClips;
$('#clips').addEventListener('mouseover', e => { const v = e.target.closest('video'); if (v) v.play().catch(() => {}); });
$('#clips').addEventListener('mouseout', e => { const v = e.target.closest('video'); if (v) v.pause(); });
$('#clips').addEventListener('click', async e => {
  const b = e.target.closest('button[data-act]');
  if (!b) return;
  const id = b.closest('.clip').dataset.id;
  const clip = state.clips.find(c => c.id === id);
  if (b.dataset.act === 'show') api.openClip(id);
  if (b.dataset.act === 'delete') { if (confirm('Delete "' + clip.title + '"?')) { state.clips = await api.deleteClip(id); renderClips(); } }
  if (b.dataset.act === 'post') {
    if (!state.settings.tiktokAccount) { openSettings(); return; }
    b.disabled = true; b.textContent = 'Posting…';
    const r = await api.postClip(id, clip.caption, state.settings.postMode);
    b.disabled = false;
    if (r.error) { b.textContent = 'Post'; alert(r.error); }
  }
});

// Drag a video file anywhere onto the window.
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
  state.settings = d.settings;
  state.clips = d.clips;
  state.tools = d.tools;
  state.redirectUri = d.redirectUri;
  renderSettingsState();
  renderClips();
  $('#input').focus();
})();
