// Settings + clip library, stored as JSON in the app's user-data folder.
// API keys and TikTok tokens are encrypted with the OS keychain (Electron
// safeStorage) when it is available, so they never sit in plain text on disk.
const fs = require('fs');
const path = require('path');

let dir = null;
let safe = null;

const DEFAULTS = {
  useAI: true,                // local AI via Ollama; rules take over when it's off or not running
  ollamaUrl: 'http://127.0.0.1:11434',
  ollamaModel: 'qwen2.5:7b',
  tiktokClientKey: '',
  tiktokClientSecret: '',
  tiktokRedirectPort: 3455,
  postMode: 'draft',          // 'draft' = lands in TikTok inbox, you tap publish; 'direct' = posts straight away
  askBeforePosting: true,
  captions: true,
  defaultClipLength: 90,
  creatorRewards: true,       // never cut a clip under 61s (TikTok pays only for videos over 1 minute)
  editLength: 25,
  autopilot: false,
  autopilotTopics: 'streamer funny moments\nkai cenat stream highlights\nispeed stream best moments\npodcast heated moments',
  autopilotEveryHours: 6,
  autopilotClips: 3,
  autopilotPost: false,
  autopilotLastRun: 0,
  usedVideos: [],
  outputDir: '',
  tiktok: null,               // { access_token, refresh_token, expires_at, open_id, display_name }
};
const SECRET_FIELDS = ['tiktokClientSecret', 'tiktok'];

function init(userDataDir, safeStorage, defaultOutputDir) {
  dir = userDataDir;
  safe = safeStorage && safeStorage.isEncryptionAvailable() ? safeStorage : null;
  DEFAULTS.outputDir = defaultOutputDir;
  fs.mkdirSync(dir, { recursive: true });
}

function file(name) { return path.join(dir, name); }

function readJSON(name, fallback) {
  try { return JSON.parse(fs.readFileSync(file(name), 'utf8')); } catch { return fallback; }
}
function writeJSON(name, data) {
  const tmp = file(name + '.tmp');
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file(name));
}

function encode(v) {
  if (v === '' || v == null) return v;
  const raw = JSON.stringify(v);
  return safe ? { enc: safe.encryptString(raw).toString('base64') } : { plain: raw };
}
function decode(v) {
  if (!v || typeof v !== 'object') return v;
  try {
    if (v.enc && safe) return JSON.parse(safe.decryptString(Buffer.from(v.enc, 'base64')));
    if (v.plain) return JSON.parse(v.plain);
  } catch {}
  return null;
}

function get() {
  const stored = readJSON('settings.json', {});
  const out = { ...DEFAULTS };
  for (const [k, v] of Object.entries(stored)) out[k] = SECRET_FIELDS.includes(k) ? decode(v) : v;
  if (!out.outputDir) out.outputDir = DEFAULTS.outputDir;
  return out;
}

function set(patch) {
  const next = { ...get(), ...patch };
  const stored = {};
  for (const [k, v] of Object.entries(next)) stored[k] = SECRET_FIELDS.includes(k) ? encode(v) : v;
  writeJSON('settings.json', stored);
  return next;
}

// What the window is allowed to see: never the raw keys or tokens.
function publicView() {
  const s = get();
  return {
    useAI: s.useAI,
    ollamaUrl: s.ollamaUrl,
    ollamaModel: s.ollamaModel,
    creatorRewards: s.creatorRewards,
    editLength: s.editLength,
    autopilot: s.autopilot,
    autopilotTopics: s.autopilotTopics,
    autopilotEveryHours: s.autopilotEveryHours,
    autopilotClips: s.autopilotClips,
    autopilotPost: s.autopilotPost,
    autopilotLastRun: s.autopilotLastRun,
    tiktokClientKey: s.tiktokClientKey,
    tiktokRedirectPort: s.tiktokRedirectPort,
    postMode: s.postMode,
    askBeforePosting: s.askBeforePosting,
    captions: s.captions,
    defaultClipLength: s.defaultClipLength,
    outputDir: s.outputDir,
    hasTiktokSecret: !!s.tiktokClientSecret,
    tiktokAccount: s.tiktok ? (s.tiktok.display_name || 'Connected') : null,
  };
}

// ---- Clip library ----
function clips() { return readJSON('clips.json', []); }
function saveClips(list) { writeJSON('clips.json', list); }
function addClips(newOnes) { const all = clips().concat(newOnes); saveClips(all); return all; }
function updateClip(id, patch) {
  const all = clips();
  const c = all.find(x => x.id === id);
  if (c) Object.assign(c, patch);
  saveClips(all);
  return c;
}
function removeClip(id) {
  saveClips(clips().filter(x => x.id !== id));
}

module.exports = { init, get, set, publicView, clips, addClips, updateClip, removeClip };
