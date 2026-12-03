// TikTok sign-in (Login Kit for Desktop, PKCE) and posting (Content Posting API).
//
// Setup, once: create an app at developers.tiktok.com, add Login Kit and
// Content Posting API, add the redirect URI  http://localhost:3455/callback/
// and the scopes user.info.basic, video.upload (and video.publish for direct
// posting). Paste the Client key + Client secret into Settings.
//
// Until TikTok audits the app, direct posts are forced to "only me" -- which is
// why the default mode is 'draft': the clip lands in your TikTok inbox and you
// tap publish from the phone.
const http = require('http');
const fs = require('fs');
const crypto = require('crypto');
const settings = require('./settings');

const API = 'https://open.tiktokapis.com';
let log = () => {};
function setLogger(fn) { log = fn; }

function redirectUri() {
  return 'http://localhost:' + (settings.get().tiktokRedirectPort || 3455) + '/callback/';
}

// ---------------------------------------------------------------- sign in --
function connect(openExternal) {
  const s = settings.get();
  if (!s.tiktokClientKey || !s.tiktokClientSecret) {
    return Promise.reject(new Error('Add your TikTok Client key and Client secret in Settings first.'));
  }
  const verifier = crypto.randomBytes(48).toString('base64url').slice(0, 64);
  const challenge = crypto.createHash('sha256').update(verifier).digest('hex'); // TikTok desktop wants hex
  const state = crypto.randomBytes(16).toString('hex');
  const port = s.tiktokRedirectPort || 3455;

  return new Promise((resolve, reject) => {
    const server = http.createServer(async (req, res) => {
      const u = new URL(req.url, 'http://localhost');
      if (!u.pathname.startsWith('/callback')) { res.writeHead(404); return res.end(); }
      const done = (ok, msg) => {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end('<body style="background:#050208;color:#fff;font-family:system-ui;display:grid;place-items:center;height:100vh">' +
          '<div style="text-align:center"><h2 style="color:' + (ok ? '#a855f7' : '#ef4444') + '">' + msg +
          '</h2><p>You can close this tab and go back to 5 Star Studio.</p></div></body>');
        clearTimeout(timer);
        server.close();
      };
      if (u.searchParams.get('state') !== state) { done(false, 'Sign-in check failed'); return reject(new Error('State mismatch')); }
      if (u.searchParams.get('error')) {
        done(false, 'TikTok said no');
        return reject(new Error(u.searchParams.get('error_description') || u.searchParams.get('error')));
      }
      try {
        const tok = await tokenRequest({
          client_key: s.tiktokClientKey, client_secret: s.tiktokClientSecret,
          code: u.searchParams.get('code'), grant_type: 'authorization_code',
          redirect_uri: redirectUri(), code_verifier: verifier,
        });
        const account = await saveToken(tok);
        done(true, 'Connected to TikTok');
        resolve(account);
      } catch (e) { done(false, 'Could not finish sign-in'); reject(e); }
    });
    const timer = setTimeout(() => { server.close(); reject(new Error('TikTok sign-in timed out.')); }, 5 * 60000);
    server.on('error', e => reject(new Error('Port ' + port + ' is busy (' + e.code + '). Change the port in Settings and in your TikTok app.')));
    server.listen(port, '127.0.0.1', () => {
      const q = new URLSearchParams({
        client_key: s.tiktokClientKey,
        scope: 'user.info.basic,video.upload,video.publish',
        response_type: 'code',
        redirect_uri: redirectUri(),
        state, code_challenge: challenge, code_challenge_method: 'S256',
      });
      openExternal('https://www.tiktok.com/v2/auth/authorize/?' + q);
    });
  });
}

async function tokenRequest(params) {
  const r = await fetch(API + '/v2/oauth/token/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params),
  });
  const j = await r.json();
  if (!j.access_token) throw new Error('TikTok token error: ' + (j.error_description || j.error || JSON.stringify(j)));
  return j;
}

async function saveToken(tok) {
  const t = {
    access_token: tok.access_token,
    refresh_token: tok.refresh_token,
    open_id: tok.open_id,
    expires_at: Date.now() + (tok.expires_in || 86400) * 1000,
    refresh_expires_at: Date.now() + (tok.refresh_expires_in || 31536000) * 1000,
    display_name: (settings.get().tiktok || {}).display_name || null,
  };
  settings.set({ tiktok: t });
  try {
    const me = await api('GET', '/v2/user/info/?fields=open_id,display_name,avatar_url');
    t.display_name = me.data.user.display_name;
    settings.set({ tiktok: t });
  } catch {}
  return t.display_name || 'Connected';
}

function disconnect() { settings.set({ tiktok: null }); }

async function accessToken() {
  const s = settings.get();
  if (!s.tiktok) throw new Error('TikTok is not connected. Open Settings and click "Connect TikTok".');
  if (Date.now() < s.tiktok.expires_at - 60000) return s.tiktok.access_token;
  log('Refreshing TikTok sign-in...');
  const tok = await tokenRequest({
    client_key: s.tiktokClientKey, client_secret: s.tiktokClientSecret,
    grant_type: 'refresh_token', refresh_token: s.tiktok.refresh_token,
  });
  await saveToken(tok);
  return tok.access_token;
}

async function api(method, p, body) {
  const r = await fetch(API + p, {
    method,
    headers: { Authorization: 'Bearer ' + await accessToken(), 'Content-Type': 'application/json; charset=UTF-8' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  if (j.error && j.error.code && j.error.code !== 'ok') throw new Error('TikTok: ' + (j.error.message || j.error.code));
  if (!r.ok) throw new Error('TikTok HTTP ' + r.status);
  return j;
}

// ------------------------------------------------------------------ post ----
function chunkPlan(size) {
  const MB = 1024 * 1024;
  if (size <= 64 * MB) return { chunk_size: size, total_chunk_count: 1 };
  const chunk = 10 * MB;
  return { chunk_size: chunk, total_chunk_count: Math.floor(size / chunk) };
}

async function uploadFile(uploadUrl, file, plan) {
  const size = fs.statSync(file).size;
  const fd = fs.openSync(file, 'r');
  try {
    for (let i = 0; i < plan.total_chunk_count; i++) {
      const first = i * plan.chunk_size;
      const last = i === plan.total_chunk_count - 1 ? size - 1 : first + plan.chunk_size - 1;
      const buf = Buffer.alloc(last - first + 1);
      fs.readSync(fd, buf, 0, buf.length, first);
      let tries = 0;
      for (;;) {
        const r = await fetch(uploadUrl, {
          method: 'PUT',
          headers: { 'Content-Type': 'video/mp4', 'Content-Length': String(buf.length), 'Content-Range': `bytes ${first}-${last}/${size}` },
          body: buf,
        });
        if (r.status === 201 || r.status === 206 || r.ok) break;
        if (r.status >= 500 && ++tries < 4) { await new Promise(res => setTimeout(res, 2000 * tries)); continue; }
        throw new Error('Upload failed (HTTP ' + r.status + '): ' + (await r.text()).slice(0, 300));
      }
      log('Uploaded part ' + (i + 1) + '/' + plan.total_chunk_count);
    }
  } finally { fs.closeSync(fd); }
}

/**
 * mode 'draft'  -> lands in the creator's TikTok inbox to finish and publish in the app
 * mode 'direct' -> published straight to the profile with the caption
 */
async function post(file, caption, mode) {
  const size = fs.statSync(file).size;
  const plan = chunkPlan(size);
  const source_info = { source: 'FILE_UPLOAD', video_size: size, ...plan };
  let init;
  if (mode === 'direct') {
    const info = (await api('POST', '/v2/post/publish/creator_info/query/', {})).data;
    const opts = info.privacy_level_options || [];
    const privacy = opts.includes('PUBLIC_TO_EVERYONE') ? 'PUBLIC_TO_EVERYONE' : (opts[0] || 'SELF_ONLY');
    if (privacy !== 'PUBLIC_TO_EVERYONE') log('Heads up: TikTok only allows "' + privacy + '" for this app right now (it needs TikTok\'s audit for public posts).');
    init = await api('POST', '/v2/post/publish/video/init/', {
      post_info: {
        title: String(caption || '').slice(0, 2200),
        privacy_level: privacy,
        disable_duet: false, disable_comment: false, disable_stitch: false,
        video_cover_timestamp_ms: 1000,
      },
      source_info,
    });
  } else {
    init = await api('POST', '/v2/post/publish/inbox/video/init/', { source_info });
  }
  const { publish_id, upload_url } = init.data;
  log('Uploading to TikTok (' + (size / 1048576).toFixed(1) + ' MB)...');
  await uploadFile(upload_url, file, plan);
  const status = await waitForStatus(publish_id);
  return { publish_id, status, mode };
}

async function waitForStatus(publish_id) {
  for (let i = 0; i < 30; i++) {
    await new Promise(r => setTimeout(r, 3000));
    try {
      const s = (await api('POST', '/v2/post/publish/status/fetch/', { publish_id })).data;
      if (s.status === 'FAILED') throw new Error('TikTok rejected the video: ' + (s.fail_reason || 'unknown reason'));
      if (['SEND_TO_USER_INBOX', 'PUBLISH_COMPLETE'].includes(s.status)) return s.status;
    } catch (e) { if (/rejected/.test(e.message)) throw e; }
  }
  return 'PROCESSING';
}

module.exports = { setLogger, connect, disconnect, post, redirectUri };
