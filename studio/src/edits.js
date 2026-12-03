// Song edits: pick a song, a show/character (e.g. "SpongeBob"), and the app
// builds a vertical edit -- the catchiest part of the song, a matching scene for
// each lyric line ("walking through the fire" -> SpongeBob + fire), and the
// lyrics on screen in time with the music.
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawn } = require('child_process');
const c = require('./clipper');
const llm = require('./llm');
const { STOP } = require('./brain');

let log = () => {};
function setLogger(fn) { log = fn; }

// ------------------------------------------------------------------ lyrics --
function parseLrc(lrc) {
  const lines = [];
  for (const raw of String(lrc || '').split('\n')) {
    const m = raw.match(/^\[(\d+):(\d+(?:\.\d+)?)\]\s*(.*)$/);
    if (m) lines.push({ s: +m[1] * 60 + +m[2], text: m[3].trim() });
  }
  lines.sort((a, b) => a.s - b.s);
  for (let i = 0; i < lines.length; i++) lines[i].e = i + 1 < lines.length ? Math.min(lines[i + 1].s, lines[i].s + 7) : lines[i].s + 5;
  return lines.filter(l => l.text);
}

// Synced lyrics from lrclib.net (free, no key).
async function findLyrics(song) {
  try {
    const r = await fetch('https://lrclib.net/api/search?q=' + encodeURIComponent(song), {
      headers: { 'User-Agent': '5StarStudio/0.2 (https://5starlinks.xyz)' }, signal: AbortSignal.timeout(20000),
    });
    const list = await r.json();
    const hit = (list || []).find(x => x.syncedLyrics);
    if (!hit) return null;
    return { track: hit.trackName, artist: hit.artistName, duration: hit.duration, lines: parseLrc(hit.syncedLyrics) };
  } catch { return null; }
}

// Lines from YouTube captions when lrclib doesn't have the song.
function wordsToLines(words) {
  const lines = [];
  let cur = null;
  for (const w of words) {
    if (/^\[.*\]$/.test(w.w) || w.w === '♪') continue;
    if (!cur || w.s - cur.e > 0.8 || cur.words.length >= 7) { cur = { s: w.s, e: w.e, words: [] }; lines.push(cur); }
    cur.words.push(w.w.replace(/♪/g, '')); cur.e = w.e;
  }
  return lines.map(l => ({ s: l.s, e: l.e + 0.3, text: l.words.join(' ').trim() })).filter(l => l.text);
}

// The catchiest stretch: where repeated (chorus) lines and the most-replayed
// part of the song's video line up.
function pickSection(lines, seconds, heatmap) {
  const norm = t => t.toLowerCase().replace(/[^a-z0-9 ]/g, '').trim();
  const counts = {};
  lines.forEach(l => { const k = norm(l.text); counts[k] = (counts[k] || 0) + 1; });
  let best = null;
  for (let i = 0; i < lines.length; i++) {
    const s = lines[i].s;
    const inside = [];
    for (let j = i; j < lines.length && lines[j].e <= s + seconds + 2; j++) inside.push(lines[j]);
    if (inside.length < 2) continue;
    let heat = 0;
    if (heatmap && heatmap.length) {
      const hs = heatmap.filter(h => h.e > s && h.s < s + seconds);
      heat = hs.length ? hs.reduce((a, h) => a + h.v, 0) / hs.length : 0;
    }
    const chorus = inside.reduce((a, l) => a + (counts[norm(l.text)] > 1 ? 1 : 0), 0) / inside.length;
    const score = chorus * 2 + heat * 3 + Math.min(1, inside.length / 6) - (s < 8 ? 0.5 : 0);
    if (!best || score > best.score) best = { score, start: s, end: inside[inside.length - 1].e, lines: inside };
  }
  if (!best) return null;
  return {
    start: best.start, end: best.end,
    lines: best.lines.map(l => ({ text: l.text, s: l.s - best.start, e: l.e - best.start })),
  };
}

// Too many cuts look chaotic: merge short lines until each shot is >= ~1.6s.
function shotsFrom(lines, maxShots) {
  const shots = [];
  for (const l of lines) {
    const last = shots[shots.length - 1];
    if (last && (last.e - last.s < 1.6 || shots.length >= maxShots)) { last.e = l.e; last.text += ' / ' + l.text; }
    else shots.push({ ...l });
  }
  // No gaps: each shot runs until the next begins.
  for (let i = 0; i < shots.length; i++) {
    if (i === 0) shots[i].s = 0;
    if (i + 1 < shots.length) shots[i].e = shots[i + 1].s;
  }
  return shots;
}

// ------------------------------------------------------------------ scenes --
function keywords(line) {
  return line.toLowerCase().replace(/[^a-z0-9' ]/g, ' ').split(/\s+/)
    .filter(w => w.length > 2 && !STOP.has(w)).slice(0, 3).join(' ');
}

async function sceneQueries(theme, shots) {
  const r = await llm.json(
    `I'm making a "${theme}" music edit. For each lyric line, write a short YouTube search query that would find a ${theme} clip that visually matches it (literal is good: "walking through the fire" -> "${theme} fire scene").
${shots.map((s, i) => '#' + i + ': ' + s.text).join('\n')}
Reply as JSON: {"queries":["...", ...]} with exactly ${shots.length} queries, each including "${theme}".`,
    { system: 'Reply with JSON only.', timeoutMs: 90000 });
  return shots.map((s, i) => {
    const q = r && Array.isArray(r.queries) && r.queries[i];
    return q && String(q).toLowerCase().includes(theme.toLowerCase().split(' ')[0]) ? String(q) : (theme + ' ' + keywords(s.text)).trim();
  });
}

async function findScene(query, theme, used, cacheDir) {
  let results = [];
  try { results = await c.search(query, 8); } catch {}
  let pick = results.find(v => !v.live && v.duration >= 8 && v.duration <= 20 * 60 && !used.has(v.id));
  if (!pick) {
    try { results = await c.search(theme + ' best moments', 10); } catch {}
    pick = results.find(v => !v.live && v.duration >= 8 && v.duration <= 30 * 60 && !used.has(v.id)) || results[0];
  }
  if (!pick) throw new Error('Could not find any ' + theme + ' videos.');
  used.add(pick.id);
  const file = await c.download(pick.url, cacheDir);
  // Where in that video: a spoken match for the keywords, else the most
  // replayed spot, else a third of the way in.
  let at = null;
  try {
    const info = await c.getInfo(pick.url);
    const kw = keywords(query.replace(new RegExp(theme, 'ig'), '')).split(' ').filter(Boolean);
    if (kw.length) {
      const words = await c.getTranscript(pick.url, cacheDir);
      const hit = words.find(w => kw.some(k => w.w.toLowerCase().includes(k)));
      if (hit) at = Math.max(0, hit.s - 0.5);
    }
    if (at == null && info.heatmap && info.heatmap.length) at = info.heatmap.slice().sort((a, b) => b.v - a.v)[0].s;
    if (at == null) at = (info.duration || 30) / 3;
    at = Math.min(at, Math.max(0, (info.duration || 30) - 6));
  } catch { at = 3; }
  return { file, at, title: pick.title };
}

// ------------------------------------------------------------------ render --
async function renderLyric(text, outPath) {
  await c.loadFont();
  const W = 1080, H = 420;
  const img = c.PImage.make(W, H);
  const ctx = img.getContext('2d');
  ctx.clearRect(0, 0, W, H);
  if (text) {
    ctx.font = '74px StudioFont';
    const lines = c.wrap(ctx, text, W - 140).slice(0, 3);
    let y = (H - lines.length * 88) / 2 + 66;
    for (const l of lines) { c.outlined(ctx, l, (W - ctx.measureText(l).width) / 2, y, '#ffffff', 6); y += 88; }
  }
  await c.savePNG(img, outPath);
}

function ffmpeg(args) {
  return new Promise((resolve, reject) => {
    const p = spawn(c.TOOLS.ffmpeg, args);
    let err = '';
    p.stderr.on('data', d => { err = (err + d).slice(-3000); });
    p.on('close', code => code === 0 ? resolve() : reject(new Error('ffmpeg failed: ' + err.slice(-600))));
    p.on('error', reject);
  });
}

/**
 * opts: { theme, song, seconds, outDir, cacheDir }
 * Returns { path, title, caption, duration, track, artist }
 */
async function makeEdit(opts) {
  c.requireTools();
  const theme = String(opts.theme || '').trim();
  const song = String(opts.song || '').trim();
  if (!theme) throw new Error('Say what the edit is of (for example "SpongeBob").');
  if (!song) throw new Error('Say which song to use.');
  const seconds = Math.max(10, Math.min(60, +opts.seconds || 25));

  log('Looking up lyrics for "' + song + '"...');
  const lyr = await findLyrics(song);
  const track = lyr ? lyr.track : song;
  const artist = lyr ? lyr.artist : '';

  log('Finding the song...');
  const results = await c.search((artist + ' ' + track + ' audio').trim(), 8);
  let audioVid = lyr && lyr.duration ? results.find(v => Math.abs(v.duration - lyr.duration) <= 3) : null;
  if (!audioVid) audioVid = results.find(v => !v.live && v.duration > 60 && v.duration < 900);
  if (!audioVid) throw new Error('Could not find "' + song + '" on YouTube.');
  const audio = await c.downloadAudio(audioVid.url, audioVid.id, opts.cacheDir);

  let lines = lyr ? lyr.lines : [];
  let heatmap = [];
  try { heatmap = (await c.getInfo(audioVid.url)).heatmap; } catch {}
  if (!lines.length) {
    log('No synced lyrics found, trying the video captions...');
    lines = wordsToLines(await c.getTranscript(audioVid.url, opts.cacheDir));
  }
  let section = lines.length ? pickSection(lines, seconds, heatmap) : null;
  if (!section) {
    // No lyrics at all: still make the edit, just without words on screen.
    log('No lyrics available, making the edit without on-screen lyrics.');
    const peak = heatmap.length ? heatmap.slice().sort((a, b) => b.v - a.v)[0].s : 30;
    section = { start: peak, end: peak + seconds, lines: Array.from({ length: Math.ceil(seconds / 2.5) }, (_, i) => ({ text: '', s: i * 2.5, e: Math.min(seconds, (i + 1) * 2.5) })) };
  }
  const total = section.end - section.start;
  log('Using ' + c.fmt(section.start) + '–' + c.fmt(section.end) + ' of the song (' + section.lines.length + ' lines).');

  const shots = shotsFrom(section.lines, 14);
  const queries = await sceneQueries(theme, shots.map(s => ({ text: s.text || theme })));
  const work = fs.mkdtempSync(path.join(os.tmpdir(), '5star-edit-'));
  const used = new Set();
  try {
    const segFiles = [];
    for (let i = 0; i < shots.length; i++) {
      const sh = shots[i];
      const dur = Math.max(0.4, sh.e - sh.s);
      log('Scene ' + (i + 1) + '/' + shots.length + ': "' + queries[i] + '"');
      if (opts.onProgress) opts.onProgress({ label: 'Scene ' + (i + 1) + ' of ' + shots.length, pct: i / (shots.length + 1) });
      const scene = await findScene(queries[i], theme, used, opts.cacheDir);
      const seg = path.join(work, 'seg' + String(i).padStart(2, '0') + '.mp4');
      // Full-screen 9:16 with a slow push-in so still shots don't feel static.
      await ffmpeg(['-ss', String(scene.at), '-t', dur.toFixed(3), '-i', scene.file, '-an',
        '-vf', "fps=30,scale=1188:2112:force_original_aspect_ratio=increase,crop=1188:2112,zoompan=z='min(zoom+0.0008,1.08)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=1080x1920:fps=30,setsar=1",
        '-t', dur.toFixed(3), '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '19', '-pix_fmt', 'yuv420p', '-y', seg]);
      segFiles.push(seg);
    }
    const listFile = path.join(work, 'segs.txt');
    fs.writeFileSync(listFile, segFiles.map(f => "file '" + f.replace(/\\/g, '/').replace(/'/g, "'\\''") + "'").join('\n'));

    const lyricChunks = section.lines.filter(l => l.text).map(l => ({ text: l.text, s: l.s, e: Math.min(total, l.e) }));
    const inputs = ['-f', 'concat', '-safe', '0', '-i', listFile, '-ss', String(section.start), '-t', total.toFixed(3), '-i', audio];
    let filter = '[0:v]null[base]';
    if (lyricChunks.length) {
      const track = await c.buildCaptionTrack(lyricChunks, total, work, renderLyric);
      inputs.push('-f', 'concat', '-safe', '0', '-i', track);
      filter = '[2:v]format=rgba[ly];[0:v][ly]overlay=0:(H-h)/2+380:format=auto:eof_action=pass[base]';
    }
    filter += ';[1:a]afade=t=in:d=0.3,afade=t=out:st=' + Math.max(0, total - 1.2).toFixed(2) + ':d=1.2[a]';
    fs.mkdirSync(opts.outDir, { recursive: true });
    const out = path.join(opts.outDir, c.slug(theme + ' ' + track + ' edit') + '-' + crypto.randomBytes(4).toString('hex') + '.mp4');
    if (opts.onProgress) opts.onProgress({ label: 'Putting it together', pct: shots.length / (shots.length + 1) });
    log('Putting the edit together...');
    await ffmpeg([...inputs, '-filter_complex', filter, '-map', '[base]', '-map', '[a]',
      '-c:v', 'libx264', '-preset', 'fast', '-crf', '19', '-c:a', 'aac', '-b:a', '192k', '-pix_fmt', 'yuv420p',
      '-t', total.toFixed(3), '-movflags', '+faststart', '-y', out]);
    log('Edit saved: ' + path.basename(out));
    const tag = s => '#' + s.toLowerCase().replace(/[^a-z0-9]/g, '');
    return {
      path: out, duration: total, track, artist,
      title: theme + ' x ' + track,
      caption: track + (artist ? ' - ' + artist : '') + ' ' + [tag(theme), tag(theme + 'edit'), '#edit', '#fyp', tag(track)].join(' '),
      start: section.start, end: section.end,
    };
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

module.exports = { setLogger, makeEdit, _test: { parseLrc, pickSection, shotsFrom, keywords, renderLyric } };
