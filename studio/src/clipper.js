// The clipping engine. Download/format logic is carried over from the 5 Star
// Splicer (app/web.js) -- cookie handling, stall-proof download args, H.264-first
// formats, the blurred 9:16 layout and the title overlay -- and extended with
// transcripts, clip-at-any-timestamp, and word-timed captions.
const { execSync, execFile, spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const PImage = require('pureimage');

const IS_WIN = process.platform === 'win32';
const IS_MAC = process.platform === 'darwin';

let log = () => {};
function setLogger(fn) { log = fn; }

// ---------------------------------------------------------------- tools ----
const TOOLS = { ytdlp: null, ffmpeg: null };

function works(exe, flag) {
  try { execSync('"' + exe + '" ' + flag, { stdio: 'ignore', timeout: 8000 }); return true; } catch { return false; }
}

function findExe(name) {
  const flag = name === 'ffmpeg' ? '-version' : '--version';
  if (works(name, flag)) return name;
  const candidates = [];
  if (IS_WIN) {
    const home = process.env.USERPROFILE || '';
    candidates.push('D:\\0ne\\' + name + '.exe');
    const wg = path.join(home, 'AppData', 'Local', 'Microsoft', 'WinGet', 'Packages');
    try {
      for (const d of fs.readdirSync(wg)) {
        const dp = path.join(wg, d);
        const low = d.toLowerCase();
        if (name === 'yt-dlp' && low.includes('yt-dlp') && !low.includes('ffmpeg')) candidates.push(path.join(dp, 'yt-dlp.exe'));
        if (name === 'ffmpeg' && low.includes('ffmpeg')) {
          try {
            for (const s of fs.readdirSync(dp)) candidates.push(path.join(dp, s, 'bin', 'ffmpeg.exe'));
          } catch {}
        }
      }
    } catch {}
  } else {
    candidates.push('/opt/homebrew/bin/' + name, '/usr/local/bin/' + name, '/usr/bin/' + name);
  }
  for (const p of candidates) if (fs.existsSync(p) && works(p, flag)) return p;
  return null;
}

function checkTools() {
  TOOLS.ytdlp = findExe('yt-dlp');
  TOOLS.ffmpeg = findExe('ffmpeg');
  return { ytdlp: !!TOOLS.ytdlp, ffmpeg: !!TOOLS.ffmpeg };
}

function installTools() {
  const missing = [];
  if (!TOOLS.ytdlp) missing.push(IS_WIN ? 'yt-dlp.yt-dlp' : 'yt-dlp');
  if (!TOOLS.ffmpeg) missing.push(IS_WIN ? 'Gyan.FFmpeg' : 'ffmpeg');
  for (const id of missing) {
    log('Installing ' + id + '...');
    const cmd = IS_WIN
      ? 'winget install --id ' + id + ' --accept-source-agreements --accept-package-agreements'
      : 'brew install ' + id;
    try { execSync(cmd, { stdio: 'pipe', timeout: 600000 }); log('Installed ' + id); }
    catch (e) {
      const out = String((e.stdout || '') + (e.stderr || ''));
      if (/already installed|No available upgrade/i.test(out)) log(id + ' already installed');
      else log('Could not install ' + id + (IS_WIN ? '' : ' (is Homebrew installed? https://brew.sh)'));
    }
  }
  return checkTools();
}

function requireTools() {
  if (!TOOLS.ytdlp || !TOOLS.ffmpeg) checkTools();
  if (!TOOLS.ffmpeg) throw new Error('ffmpeg is not installed. Open Settings and click "Install tools".');
}

function run(exe, args, timeout) {
  return new Promise((resolve, reject) => {
    execFile(exe, args, { timeout: timeout || 120000, maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) return reject(new Error((stderr || err.message).toString().slice(-1500)));
      resolve(stdout);
    });
  });
}

// --------------------------------------------------------------- cookies ---
const COOKIE_BROWSER = IS_MAC ? 'safari' : 'chrome';
const COOKIE_FILE = path.join(os.homedir(), '.5star_splicer', 'cookies.txt');
function cookieArgs() {
  try { if (fs.statSync(COOKIE_FILE).size > 0) return ['--cookies', COOKIE_FILE]; } catch {}
  return ['--cookies-from-browser', COOKIE_BROWSER];
}
// Try signed in first, then signed out, like the splicer does.
async function ytdlp(args, timeout) {
  if (!TOOLS.ytdlp) checkTools();
  if (!TOOLS.ytdlp) throw new Error('yt-dlp is not installed. Open Settings and click "Install tools".');
  try { return await run(TOOLS.ytdlp, cookieArgs().concat(args), timeout); }
  catch { return run(TOOLS.ytdlp, args, timeout); }
}

const isUrl = s => /^https?:\/\//i.test(String(s || '').trim());

// ---------------------------------------------------------------- info -----
async function probeDuration(file) {
  requireTools();
  const ffprobe = TOOLS.ffmpeg.replace(/ffmpeg(\.exe)?$/i, m => m.replace('ffmpeg', 'ffprobe'));
  try {
    const out = await run(ffprobe, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', file]);
    return Math.round(parseFloat(out));
  } catch {
    // No ffprobe next to ffmpeg: read it from ffmpeg's banner instead.
    return new Promise(resolve => {
      execFile(TOOLS.ffmpeg, ['-i', file], (err, so, se) => {
        const m = /Duration: (\d+):(\d+):(\d+\.?\d*)/.exec(se || '');
        resolve(m ? Math.round(+m[1] * 3600 + +m[2] * 60 + +m[3]) : 0);
      });
    });
  }
}

async function getInfo(source) {
  if (isUrl(source)) {
    const j = JSON.parse(await ytdlp(['--dump-json', '--no-download', '--no-playlist', source], 90000));
    return {
      source, title: j.title, channel: j.channel || j.uploader, duration: j.duration, thumbnail: j.thumbnail, id: j.id,
      views: j.view_count || 0, uploadDate: j.upload_date || '',
      // YouTube's "most replayed" graph: the single best free signal for where the good part is.
      heatmap: (j.heatmap || []).map(h => ({ s: h.start_time, e: h.end_time, v: h.value })),
      chapters: (j.chapters || []).map(c => ({ s: c.start_time, e: c.end_time, title: c.title })),
    };
  }
  if (!fs.existsSync(source)) throw new Error('File not found: ' + source);
  return { source, title: path.basename(source, path.extname(source)), channel: '', duration: await probeDuration(source), id: null, views: 0, heatmap: [], chapters: [] };
}

// ----------------------------------------------------------- transcript ----
// Transcript = list of words with start/end seconds, so captions can follow
// speech word by word. YouTube auto-captions (json3) carry per-word offsets;
// for manual captions or .srt/.vtt files, words are spread evenly across each cue.
function wordsFromJson3(data) {
  const words = [];
  for (const ev of data.events || []) {
    if (!ev.segs) continue;
    const t0 = (ev.tStartMs || 0) / 1000;
    const dur = (ev.dDurationMs || 2000) / 1000;
    const segs = ev.segs.filter(s => s.utf8 && s.utf8.trim());
    if (!segs.length) continue;
    const hasOffsets = segs.some(s => s.tOffsetMs);
    if (hasOffsets) {
      segs.forEach((s, i) => {
        const st = t0 + (s.tOffsetMs || 0) / 1000;
        const next = segs[i + 1];
        const en = next ? t0 + (next.tOffsetMs || 0) / 1000 : Math.min(st + 0.6, t0 + dur);
        s.utf8.trim().split(/\s+/).forEach(w => words.push({ w, s: st, e: Math.max(en, st + 0.15) }));
      });
    } else {
      const ws = segs.map(s => s.utf8).join('').trim().split(/\s+/);
      ws.forEach((w, i) => words.push({ w, s: t0 + (dur * i) / ws.length, e: t0 + (dur * (i + 1)) / ws.length }));
    }
  }
  return dedupeRolling(words);
}

// Auto-captions repeat the previous line as each new one rolls in.
function dedupeRolling(words) {
  words.sort((a, b) => a.s - b.s);
  const out = [];
  for (const w of words) {
    const last = out[out.length - 1];
    if (last && last.w === w.w && Math.abs(last.s - w.s) < 0.05) continue;
    out.push(w);
  }
  return out;
}

function parseTimestamp(t) {
  const m = /(?:(\d+):)?(\d+):(\d+)[.,](\d+)/.exec(t);
  if (!m) return 0;
  return (+m[1] || 0) * 3600 + +m[2] * 60 + +m[3] + +('0.' + m[4]);
}

function wordsFromSubtitleText(text) {
  const words = [];
  const blocks = text.replace(/\r/g, '').split(/\n\n+/);
  let lastLine = '', lastEnd = -1;
  for (const b of blocks) {
    const lines = b.split('\n');
    const ti = lines.findIndex(l => l.includes('-->'));
    if (ti < 0) continue;
    const [a, c] = lines[ti].split('-->');
    const s = parseTimestamp(a), e = parseTimestamp(c);
    const body = lines.slice(ti + 1).join(' ').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
    // Rolling captions repeat the previous cue back-to-back; real repeats (a chorus) are kept.
    if (!body || (body === lastLine && s <= lastEnd + 0.05)) continue;
    lastLine = body; lastEnd = e;
    const ws = body.split(' ');
    ws.forEach((w, i) => words.push({ w, s: s + ((e - s) * i) / ws.length, e: s + ((e - s) * (i + 1)) / ws.length }));
  }
  return dedupeRolling(words);
}

async function getTranscript(source, workDir) {
  if (isUrl(source)) {
    const base = path.join(workDir, 'subs');
    for (const f of fs.readdirSync(workDir)) if (f.startsWith('subs')) try { fs.unlinkSync(path.join(workDir, f)); } catch {}
    try {
      await ytdlp(['--skip-download', '--write-subs', '--write-auto-subs', '--sub-langs', 'en.*,en',
        '--sub-format', 'json3', '--no-playlist', '-o', base, source], 120000);
    } catch (e) { log('No captions available for this video.'); return []; }
    const files = fs.readdirSync(workDir).filter(f => f.startsWith('subs') && f.endsWith('.json3'));
    // Prefer original-language auto subs (en-orig), then plain en.
    files.sort((a, b) => score(b) - score(a));
    function score(f) { return f.includes('en-orig') ? 3 : /\.en\.json3$/.test(f) ? 2 : 1; }
    if (!files.length) return [];
    return wordsFromJson3(JSON.parse(fs.readFileSync(path.join(workDir, files[0]), 'utf8')));
  }
  // Local file: look for a .srt or .vtt with the same name next to it.
  const stem = source.replace(/\.[^.]+$/, '');
  for (const ext of ['.srt', '.vtt', '.en.srt', '.en.vtt']) {
    if (fs.existsSync(stem + ext)) return wordsFromSubtitleText(fs.readFileSync(stem + ext, 'utf8'));
  }
  return [];
}

// Compact "[mm:ss] text" lines, ~every 8s, for the AI to read.
function transcriptForAI(words) {
  const lines = [];
  let cur = null;
  for (const w of words) {
    if (!cur || w.s - cur.s > 8) { cur = { s: w.s, t: [] }; lines.push(cur); }
    cur.t.push(w.w);
  }
  return lines.map(l => '[' + fmt(l.s) + '] ' + l.t.join(' ')).join('\n');
}
function fmt(sec) {
  sec = Math.floor(sec);
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(s).padStart(2, '0');
}

// -------------------------------------------------------------- download ---
const STALL_ARGS = ['--http-chunk-size', '10M', '--socket-timeout', '30', '--retries', '10', '--fragment-retries', '10', '--continue'];
const H264_FIRST = 'bv*[vcodec^=avc1]+ba[ext=m4a]/bv*+ba[ext=m4a]/bv*+ba/b';

// Downloads are cached per video id, so asking for more clips from the same
// video later does not download it again.
async function download(source, cacheDir) {
  if (!isUrl(source)) return source;
  const info = await getInfo(source);
  const out = path.join(cacheDir, (info.id || crypto.createHash('md5').update(source).digest('hex')) + '.mp4');
  if (fs.existsSync(out) && fs.statSync(out).size > 0) { log('Using cached download.'); return out; }
  log('Downloading "' + info.title + '"...');
  const args = ['-f', H264_FIRST, '-S', 'res:1080', '--merge-output-format', 'mp4', '--no-playlist', '-o', out]
    .concat(STALL_ARGS, [source]);
  if (TOOLS.ffmpeg && TOOLS.ffmpeg !== 'ffmpeg') args.unshift('--ffmpeg-location', path.dirname(TOOLS.ffmpeg));
  await ytdlp(args, 30 * 60000);
  if (!fs.existsSync(out)) throw new Error('Download finished but the file is missing.');
  log('Download complete (' + (fs.statSync(out).size / 1048576).toFixed(1) + ' MB).');
  return out;
}

// ---------------------------------------------------------------- search ---
// YouTube search through yt-dlp (no API key). byDate = newest first.
async function search(query, count, byDate) {
  const prefix = (byDate ? 'ytsearchdate' : 'ytsearch') + (count || 10) + ':';
  const out = await ytdlp(['--flat-playlist', '--dump-single-json', prefix + query], 90000);
  const j = JSON.parse(out);
  return (j.entries || []).filter(e => e && e.id).map(e => ({
    id: e.id, url: 'https://www.youtube.com/watch?v=' + e.id, title: e.title || '',
    channel: e.channel || e.uploader || '', duration: e.duration || 0, views: e.view_count || 0,
    live: e.live_status === 'is_live' || e.live_status === 'is_upcoming',
  }));
}

// Audio only, cached by video id (for song edits).
async function downloadAudio(url, id, cacheDir) {
  const out = path.join(cacheDir, 'audio-' + id + '.m4a');
  if (fs.existsSync(out) && fs.statSync(out).size > 0) return out;
  log('Downloading the song audio...');
  const args = ['-f', 'ba[ext=m4a]/ba', '-x', '--audio-format', 'm4a', '--no-playlist', '-o', out.replace(/\.m4a$/, '.%(ext)s')].concat(STALL_ARGS, [url]);
  if (TOOLS.ffmpeg && TOOLS.ffmpeg !== 'ffmpeg') args.unshift('--ffmpeg-location', path.dirname(TOOLS.ffmpeg));
  await ytdlp(args, 10 * 60000);
  if (!fs.existsSync(out)) throw new Error('Song download finished but the file is missing.');
  return out;
}

// --------------------------------------------------------------- overlays --
let fontPromise = null;
function loadFont() {
  if (!fontPromise) {
    const candidates = IS_WIN
      ? [path.join(process.env.WINDIR || 'C:\\Windows', 'Fonts', 'arialbd.ttf')]
      : IS_MAC
        ? ['/System/Library/Fonts/Supplemental/Arial Bold.ttf', '/Library/Fonts/Arial Bold.ttf']
        : ['/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf'];
    const fp = candidates.find(f => fs.existsSync(f)) || candidates[0];
    const font = PImage.registerFont(fp, 'StudioFont');
    fontPromise = font.load().then(() => font);
  }
  return fontPromise;
}

function wrap(ctx, text, maxW) {
  const words = text.split(/\s+/).filter(Boolean);
  const lines = [];
  let line = '';
  for (const w of words) {
    const t = line ? line + ' ' + w : w;
    if (line && ctx.measureText(t).width > maxW) { lines.push(line); line = w; } else line = t;
  }
  if (line) lines.push(line);
  return lines;
}

function outlined(ctx, text, x, y, fill, thick) {
  const d = thick || 3;
  ctx.fillStyle = '#000000';
  for (let dx = -d; dx <= d; dx++) for (let dy = -d; dy <= d; dy++) {
    if (dx * dx + dy * dy <= d * d && (dx || dy)) ctx.fillText(text, x + dx, y + dy);
  }
  ctx.fillStyle = fill;
  ctx.fillText(text, x, y);
}

function savePNG(img, file) {
  return PImage.encodePNGToStream(img, fs.createWriteStream(file));
}

async function renderTitle(title, part, outPath) {
  await loadFont();
  const W = 1080, H = 320;
  const img = PImage.make(W, H);
  const ctx = img.getContext('2d');
  ctx.clearRect(0, 0, W, H);
  ctx.font = '58px StudioFont';
  let lines = wrap(ctx, String(title || '').toUpperCase(), W - 100);
  if (lines.length > 2) { lines = lines.slice(0, 2); lines[1] = lines[1].replace(/\s*\S*$/, '') + '...'; }
  let y = lines.length === 1 ? 120 : 95;
  for (const l of lines) { outlined(ctx, l, (W - ctx.measureText(l).width) / 2, y, '#ffffff', 4); y += 68; }
  if (part) {
    ctx.font = '38px StudioFont';
    outlined(ctx, part, (W - ctx.measureText(part).width) / 2, y + 16, '#a855f7', 3);
  }
  await savePNG(img, outPath);
}

const CAP_W = 1080, CAP_H = 260;
async function renderCaption(text, outPath) {
  await loadFont();
  const img = PImage.make(CAP_W, CAP_H);
  const ctx = img.getContext('2d');
  ctx.clearRect(0, 0, CAP_W, CAP_H);
  if (text) {
    ctx.font = '76px StudioFont';
    const lines = wrap(ctx, text.toUpperCase(), CAP_W - 120).slice(0, 2);
    let y = lines.length === 1 ? 150 : 110;
    for (const l of lines) { outlined(ctx, l, (CAP_W - ctx.measureText(l).width) / 2, y, '#fde047', 6); y += 86; }
  }
  await savePNG(img, outPath);
}

// Groups the words inside [start,end] into short 3-word captions, timed
// relative to the clip start.
function captionChunks(words, start, end) {
  const inside = words.filter(w => w.s >= start - 0.05 && w.s < end);
  const chunks = [];
  let cur = null;
  for (const w of inside) {
    const clean = w.w.replace(/^\[.*\]$/, '');
    if (!clean) continue;
    if (!cur || cur.words.length >= 3 || (w.s - start) - cur.e > 0.6 || /[.?!]$/.test(cur.words[cur.words.length - 1])) {
      cur = { words: [], s: w.s - start, e: w.e - start };
      chunks.push(cur);
    }
    cur.words.push(clean);
    cur.e = w.e - start;
  }
  const dur = end - start;
  return chunks.map((c, i) => ({
    text: c.words.join(' '),
    s: Math.max(0, c.s),
    e: Math.min(dur, Math.max(c.e, i + 1 < chunks.length ? Math.min(chunks[i + 1].s, c.s + 2.5) : c.e)),
  })).filter(c => c.e > c.s);
}

// Turns caption chunks into one transparent video stream via ffmpeg's concat
// demuxer (one PNG per caption, a blank PNG for gaps), so the clip needs one
// overlay no matter how many captions there are.
async function buildCaptionTrack(chunks, duration, dir, render) {
  render = render || renderCaption;
  const blank = path.join(dir, 'cap_blank.png');
  await render('', blank);
  const entries = [];
  let t = 0;
  for (let i = 0; i < chunks.length; i++) {
    const c = chunks[i];
    if (c.s > t + 0.01) { entries.push([blank, c.s - t]); t = c.s; }
    const f = path.join(dir, 'cap_' + i + '.png');
    await render(c.text, f);
    entries.push([f, c.e - t]);
    t = c.e;
  }
  if (duration > t) entries.push([blank, duration - t]);
  entries.push([blank, 0.04]);
  const list = path.join(dir, 'captions.txt');
  const esc = p => p.replace(/\\/g, '/').replace(/'/g, "'\\''");
  fs.writeFileSync(list, 'ffconcat version 1.0\n' + entries.map(([f, d]) =>
    "file '" + esc(f) + "'\nduration " + Math.max(0.04, d).toFixed(3)).join('\n') + "\nfile '" + esc(blank) + "'\n");
  return list;
}

// ------------------------------------------------------------------ render --
function slug(s) {
  return String(s || 'clip').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50) || 'clip';
}

/**
 * Cut one 9:16 clip.
 * opts: { videoPath, start, end, title, part, words, captions, outDir }
 */
async function renderClip(opts) {
  requireTools();
  const { videoPath, title, part, words, outDir } = opts;
  const start = Math.max(0, +opts.start);
  const dur = Math.max(1, +opts.end - start);
  fs.mkdirSync(outDir, { recursive: true });
  const id = crypto.randomBytes(5).toString('hex');
  const work = fs.mkdtempSync(path.join(os.tmpdir(), '5star-clip-'));
  const out = path.join(outDir, slug(title) + '-' + id + '.mp4');

  try {
    const titlePng = path.join(work, 'title.png');
    await renderTitle(title, part, titlePng);

    const chunks = opts.captions && words && words.length ? captionChunks(words, start, start + dur) : [];
    const inputs = ['-ss', String(start), '-t', String(dur), '-i', videoPath, '-i', titlePng];
    // Same layout as the splicer: blurred fill behind a 4:3-cropped foreground,
    // title on the band above it. Captions sit on the band below.
    let filter = '[0:v]split=2[bg][fg];' +
      '[bg]scale=270:480:force_original_aspect_ratio=increase,crop=270:480,boxblur=8:2,scale=1080:1920,setsar=1[bgb];' +
      '[fg]crop=min(iw\\,ih*4/3):ih,scale=1080:-2,setsar=1[fgs];' +
      '[bgb][fgs]overlay=(W-w)/2:(H-h)/2[base];' +
      '[base][1:v]overlay=0:210:format=auto';
    if (chunks.length) {
      const list = await buildCaptionTrack(chunks, dur, work);
      inputs.push('-f', 'concat', '-safe', '0', '-i', list);
      filter += '[t1];[2:v]format=rgba[caps];[t1][caps]overlay=0:1390:format=auto:eof_action=pass[outv]';
    } else {
      filter += '[outv]';
    }
    const vcodec = IS_MAC
      ? ['-c:v', 'h264_videotoolbox', '-b:v', '8M', '-allow_sw', '1']
      : ['-c:v', 'libx264', '-preset', 'fast', '-crf', '21'];

    log('Rendering "' + title + '" (' + fmt(start) + '–' + fmt(start + dur) + ')' + (chunks.length ? ' with captions' : '') + '...');
    await new Promise((resolve, reject) => {
      const p = spawn(TOOLS.ffmpeg, [...inputs, '-filter_complex', filter, '-map', '[outv]', '-map', '0:a?',
        ...vcodec, '-c:a', 'aac', '-b:a', '160k', '-pix_fmt', 'yuv420p', '-r', '30', '-t', String(dur),
        '-movflags', '+faststart', '-y', out]);
      let err = '';
      p.stderr.on('data', d => { err = (err + d).slice(-4000); });
      p.on('close', code => code === 0 ? resolve() : reject(new Error('ffmpeg failed: ' + err.slice(-800))));
      p.on('error', reject);
    });
    log('Saved ' + path.basename(out));
    return { id, path: out, duration: dur };
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

// Fallback when there is no transcript: evenly spaced segments.
function evenMoments(duration, count, len) {
  const n = Math.max(1, Math.min(count, Math.floor(duration / len) || 1));
  const gap = duration / n;
  return Array.from({ length: n }, (_, i) => {
    const s = Math.floor(i * gap);
    return { start: s, end: Math.min(duration, s + len), title: 'Part ' + (i + 1) };
  });
}

module.exports = {
  setLogger, checkTools, installTools, isUrl, getInfo, getTranscript, transcriptForAI,
  download, downloadAudio, search, renderClip, evenMoments, captionChunks, fmt,
  // shared with edits.js
  TOOLS, requireTools, buildCaptionTrack, loadFont, wrap, outlined, savePNG, slug, PImage,
  _test: { wordsFromJson3, wordsFromSubtitleText },
};
