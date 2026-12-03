// Fake TikTok API: checks the init body and the chunk PUT headers for draft + direct posting.
const fs = require('fs'), path = require('path'), os = require('os');
const settings = require('../src/settings');
const tiktok = require('../src/tiktok');
const c = require('../src/clipper');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-'));
settings.init(dir, null, dir);
settings.set({ tiktokClientKey: 'k', tiktokClientSecret: 's', tiktok: { access_token: 'A', refresh_token: 'R', expires_at: Date.now() + 1e7 } });
const seen = [];
global.fetch = async (url, o) => {
  seen.push([o.method, url.replace('https://open.tiktokapis.com', ''), o.headers['Content-Range'] || (o.body && typeof o.body === 'string' ? o.body.slice(0, 160) : '')]);
  const j = d => ({ ok: true, status: 200, json: async () => ({ data: d, error: { code: 'ok' } }) });
  if (url.includes('creator_info')) return j({ privacy_level_options: ['SELF_ONLY'] });
  if (url.includes('/init/')) return j({ publish_id: 'p1', upload_url: 'https://upload.example/x' });
  if (url.includes('upload.example')) return { ok: true, status: 201, text: async () => '' };
  if (url.includes('status/fetch')) return j({ status: 'SEND_TO_USER_INBOX' });
};
global.setTimeout = (f) => f();
(async () => {
  const small = path.join(dir, 's.mp4'); fs.writeFileSync(small, Buffer.alloc(3 * 1024 * 1024));
  const big = path.join(dir, 'b.mp4'); fs.writeFileSync(big, Buffer.alloc(75 * 1024 * 1024 + 123));
  console.log(await tiktok.post(small, 'hi #fyp', 'draft'));
  console.log(await tiktok.post(big, 'big one', 'direct'));
  seen.forEach(s => console.log(' ', s.join(' | ')));
  const w = c._test.wordsFromJson3({ events: [{ tStartMs: 1000, dDurationMs: 3000, segs: [{ utf8: 'hello' }, { utf8: ' there', tOffsetMs: 400 }, { utf8: ' friend', tOffsetMs: 900 }] }, { tStartMs: 4000, segs: [{ utf8: '\n' }] }] });
  console.log('json3', w);
})().catch(e => { console.error('FAIL', e); process.exit(1); });
