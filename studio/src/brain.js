// The "automatic thinker": decides where to cut, which moments are worth
// posting, and which video to grab. Rules first (YouTube's most-replayed graph,
// speech energy, hype words, natural pauses); the local AI, when it's running,
// re-ranks the rules' shortlist and writes titles/captions.
const llm = require('./llm');
const { fmt } = require('./clipper');

const HYPE = /\b(no way|bro|what|yo+|oh my god|omg|crazy|insane|wtf|let'?s go+|bruh|dude|holy|hell no|chat|clip (that|it)|wait|stop|run|w+ha+t|nah|deadass|fr)\b/gi;
const REACTION = /\[(laughter|laughs|applause|cheering|screaming|music)\]/gi;

// ------------------------------------------------------------- boundaries --
// Cut points land in the silence between sentences, never mid-word.
function boundaries(words) {
  const out = [];
  for (let i = 1; i < words.length; i++) {
    const gap = words[i].s - words[i - 1].e;
    const sentence = /[.?!]$/.test(words[i - 1].w);
    out.push({ i, gap, sentence, startAt: words[i].s, endAt: words[i - 1].e });
  }
  return out;
}

// key = 'startAt' to choose where a clip begins, 'endAt' to choose where it ends.
function bestBoundary(bounds, lo, hi, target, key) {
  key = key || 'startAt';
  let best = null, bestScore = -Infinity;
  for (const b of bounds) {
    const at = b[key];
    if (at < lo || at > hi) continue;
    const score = Math.min(b.gap, 2) * 2 + (b.sentence ? 1.2 : 0) - Math.abs(at - target) * 0.05;
    if (score > bestScore) { bestScore = score; best = b; }
  }
  return best;
}

function snapStart(bounds, t) {
  const b = bestBoundary(bounds, t - 10, t + 4, t, 'startAt');
  return b ? Math.max(0, b.startAt - 0.15) : t;
}
function snapEnd(bounds, t, minEnd, maxEnd) {
  const lo = Math.max(minEnd, t - 10), hi = Math.min(maxEnd - 0.35, t + 10);
  const b = bestBoundary(bounds, lo, hi, t, 'endAt');
  return b ? b.endAt + 0.35 : Math.min(maxEnd, Math.max(t, minEnd));
}

// ---------------------------------------------------------------- scoring --
function heatAt(heatmap, s, e) {
  if (!heatmap || !heatmap.length) return 0;
  let sum = 0, n = 0;
  for (const h of heatmap) {
    const overlap = Math.min(e, h.e) - Math.max(s, h.s);
    if (overlap > 0) { sum += h.v * overlap; n += overlap; }
  }
  return n ? sum / n : 0;
}

function scoreWindow(info, words, s, e, avgRate, focusRe) {
  const inside = words.filter(w => w.s >= s && w.s < e);
  const text = inside.map(w => w.w).join(' ');
  const mins = (e - s) / 60;
  const rate = inside.length / (e - s);
  const hype = ((text.match(HYPE) || []).length + (text.match(/!/g) || []).length + 2 * (text.match(REACTION) || []).length) / mins;
  const focus = focusRe ? (text.match(focusRe) || []).length / mins : 0;
  let score = 3 * heatAt(info.heatmap, s, e)
    + Math.min(2, avgRate ? rate / avgRate : 0)
    + 0.75 * Math.min(2, hype / 15)
    + Math.min(3, focus);
  if (s < 25 && info.duration > 600) score -= 1;   // skip intros on long videos
  if (info.duration - e < 20 && info.duration > 600) score -= 0.5; // and outros
  return { score, text };
}

function focusRegex(focus) {
  if (!focus) return null;
  const terms = focus.toLowerCase().split(/[^a-z0-9']+/).filter(w => w.length > 2 && !STOP.has(w));
  return terms.length ? new RegExp('\\b(' + terms.map(t => t.replace(/[^a-z0-9']/g, '')).join('|') + ')', 'gi') : null;
}

// ---------------------------------------------------------------- moments --
function shortTitle(t) {
  return String(t || 'Clip').replace(/\[[^\]]*\]|\([^)]*\)|#\S+|[|].*$/g, '').replace(/[^\p{L}\p{N}\s'!?.,-]/gu, '').replace(/\s+/g, ' ').trim()
    .split(' ').slice(0, 8).join(' ') || 'Clip';
}
function hashtagsFor(info) {
  const ch = String(info.channel || '').replace(/[^a-z0-9]/gi, '').toLowerCase();
  return ['#fyp', '#clips', ch && '#' + ch, '#viral'].filter(Boolean).join(' ');
}

/**
 * Pick the best `count` moments of about `len` seconds (never shorter than minLen).
 */
async function findMoments(info, words, { count = 3, len = 90, minLen = 61, focus = '' } = {}) {
  const D = info.duration || 0;
  len = Math.max(minLen, len);
  if (D <= len + 5) return [{ start: 0, end: D, title: shortTitle(info.title), caption: shortTitle(info.title) + ' ' + hashtagsFor(info), why: 'whole video' }];
  const bounds = boundaries(words);
  const avgRate = words.length / D;
  const fre = focusRegex(focus);
  const haveSignal = words.length > 20 || (info.heatmap && info.heatmap.length);

  let picked;
  if (!haveSignal) {
    picked = evenlySpaced(D, count, len).map(m => ({ ...m, score: 0, text: '' }));
  } else {
    // Find separate "events": score short 20s stretches, then take the peaks and
    // build each clip around one, starting a bit before it so the clip opens
    // on the build-up and lands the payoff. (Scoring whole 90s windows tends to
    // pick one window straddling two events and lose both.)
    const STEP = 5, HALF = 10;
    const bins = [];
    for (let t = 0; t < D; t += STEP) bins.push({ t, score: scoreWindow(info, words, Math.max(0, t - HALF), Math.min(D, t + HALF), avgRate, fre).score });
    const used = new Array(bins.length).fill(false);
    const shortlist = [];
    while (shortlist.length < count * 3) {
      let bi = -1;
      for (let i = 0; i < bins.length; i++) if (!used[i] && (bi < 0 || bins[i].score > bins[bi].score)) bi = i;
      if (bi < 0) break;
      const peak = bins[bi].t;
      const start = Math.max(0, Math.min(D - len, peak - len * 0.35));
      const end = Math.min(D, start + len);
      // Suppress everything this clip covers so the next pick is a different event.
      for (let i = 0; i < bins.length; i++) if (bins[i].t >= start - 5 && bins[i].t <= end + 5) used[i] = true;
      if (shortlist.some(p => start < p.end - 10 && end > p.start + 10)) continue;
      shortlist.push({ start, end, ...scoreWindow(info, words, start, end, avgRate, fre) });
    }
    picked = (await aiPick(info, shortlist, count, focus)) || shortlist.slice(0, count);
  }

  return picked.map(m => {
    const start = words.length ? snapStart(bounds, m.start) : m.start;
    const end = words.length ? snapEnd(bounds, start + len, start + minLen, Math.min(D, start + len + 20)) : Math.min(D, start + len);
    return {
      start: +start.toFixed(2), end: +end.toFixed(2),
      title: m.title || shortTitle(info.title),
      caption: m.caption || shortTitle(info.title) + ' ' + hashtagsFor(info),
      why: m.why || (m.score ? 'score ' + m.score.toFixed(2) : 'evenly spaced'),
    };
  }).sort((a, b) => a.start - b.start);
}

async function aiPick(info, shortlist, count, focus) {
  if (!shortlist.length) return null;
  const list = shortlist.map((c, i) => `#${i} [${fmt(c.start)}-${fmt(c.end)}] ${c.text.slice(0, 600)}`).join('\n\n');
  const r = await llm.json(
    `Video: "${info.title}" by ${info.channel || 'unknown'}.
These are candidate clips (transcript excerpts). Pick the ${count} that would do best as standalone TikTok clips${focus ? ' about: ' + focus : ''}: strong hook, funny/shocking/emotional, makes sense without context.

${list}

Reply as JSON: {"picks":[{"id":number,"title":"on-screen title, max 7 words, no hashtags or emojis","caption":"TikTok caption: one hook line then 3-5 hashtags"}]}`,
    { system: 'You are a TikTok clip editor. Reply with JSON only.' });
  if (!r || !Array.isArray(r.picks)) return null;
  const out = [];
  for (const p of r.picks) {
    const c = shortlist[+p.id];
    if (c && !out.includes(c)) out.push({ ...c, title: shortTitle(p.title) || null, caption: p.caption ? String(p.caption).slice(0, 300) : null, why: 'AI pick' });
    if (out.length >= count) break;
  }
  // Top up from the rule ranking if the model returned fewer.
  for (const c of shortlist) { if (out.length >= count) break; if (!out.includes(c)) out.push(c); }
  return out.length ? out : null;
}

function evenlySpaced(D, count, len) {
  const n = Math.max(1, Math.min(count, Math.floor(D / len) || 1));
  const gap = D / n;
  return Array.from({ length: n }, (_, i) => ({ start: Math.floor(i * gap + Math.max(0, (gap - len) / 2)), end: 0 }))
    .map(m => ({ ...m, end: Math.min(D, m.start + len) }));
}

/**
 * Split a whole video into back-to-back parts of about `len` seconds, each cut
 * at a pause. Short leftovers are merged into the last part.
 */
function splitParts(info, words, { len = 90, minLen = 61, maxParts = 30 } = {}) {
  const D = info.duration || 0;
  const bounds = boundaries(words);
  const parts = [];
  let s = 0;
  while (s < D - 1 && parts.length < maxParts) {
    const left = D - s;
    let e;
    if (left <= len * 1.35 || left < 2 * minLen) e = D;                                 // last part takes the rest
    else if (left - len < minLen) {                                  // don't leave a too-short tail: split the rest in two
      const half = s + left / 2;
      e = words.length ? snapEnd(bounds, half, s + minLen, D - minLen) : half;
    } else e = words.length ? snapEnd(bounds, s + len, s + minLen, Math.min(D - minLen, s + len + 15)) : s + len;
    parts.push({ start: +s.toFixed(2), end: +e.toFixed(2) });
    s = e;
  }
  const t = shortTitle(info.title);
  return parts.map((p, i) => ({ ...p, title: t, part: i + 1, caption: t + ' part ' + (i + 1) + ' ' + hashtagsFor(info) }));
}

// ------------------------------------------------------------ video finder --
async function searchQueries(ask, topics) {
  ask = String(ask || '').trim();
  if (!ask) return topics.length ? [topics[Math.floor(Math.random() * topics.length)]] : ['streamer funny moments'];
  const r = await llm.json(
    `Turn this request into 2 YouTube search queries that find long videos with lots of clippable moments (streams, podcasts, VODs, highlights). Request: "${ask}"\nReply as JSON: {"queries":["...","..."]}`,
    { system: 'Reply with JSON only.', timeoutMs: 60000 });
  if (r && Array.isArray(r.queries) && r.queries.length) return r.queries.slice(0, 3).map(String);
  const cleaned = ask.replace(/^(go |please )?(find|search|look for|get)( me)?( an?| some)?/i, '').replace(/\b(and )?(then )?(clip|post|cut|make)\b.*$/i, '').trim();
  return [cleaned || ask];
}

function scoreVideo(v) {
  const mins = v.duration / 60;
  const lengthBonus = mins >= 15 && mins <= 240 ? 1 : mins >= 6 ? 0.4 : -2;
  return Math.log10((v.views || 0) + 10) + lengthBonus;
}

async function pickVideo(results, used, ask) {
  const ok = results.filter(v => !v.live && v.duration >= 360 && v.duration <= 6 * 3600 && !used.includes(v.id));
  if (!ok.length) return null;
  ok.sort((a, b) => scoreVideo(b) - scoreVideo(a));
  const top = ok.slice(0, 8);
  const r = await llm.json(
    `Which of these YouTube videos will give the best viral TikTok clips${ask ? ' for the request "' + ask + '"' : ''}?\n` +
    top.map((v, i) => `#${i} "${v.title}" by ${v.channel} (${Math.round(v.duration / 60)} min, ${v.views} views)`).join('\n') +
    '\nReply as JSON: {"id":number}',
    { system: 'Reply with JSON only.', timeoutMs: 60000 });
  return (r && top[+r.id]) || top[0];
}

// --------------------------------------------------------------- commands --
// Turns what you type in the command bar into an action.
async function parseCommand(text) {
  const t = String(text || '').trim();
  const url = (t.match(/https?:\/\/\S+/) || [])[0] || null;
  const file = !url ? (t.match(/(?:[A-Za-z]:\\|\/)[^\n"]+\.(?:mp4|mov|mkv|webm|m4v|avi)/i) || [])[0] || null : null;
  const rule = ruleCommand(t, url || file);
  if (url || file) return rule; // links are unambiguous; don't let the model guess
  const r = await llm.json(
    `Classify this request for a TikTok clipping app and pull out details.
Request: "${t}"
Actions: "find" (search for a video and clip it), "edit" (make a music edit: a show/character + a song, lyrics on screen), "post" (post clips that haven't been posted), "help".
Reply as JSON: {"action":"find|edit|post|help","query":"search words for find","theme":"show or character for edit","song":"song name and artist for edit","count":number or null,"seconds":number or null,"post":true/false}`,
    { system: 'Reply with JSON only.', timeoutMs: 60000 });
  if (r && ['find', 'edit', 'post', 'help'].includes(r.action)) {
    return {
      action: r.action, query: r.query || rule.query, theme: r.theme || rule.theme, song: r.song || rule.song,
      count: +r.count || rule.count, seconds: +r.seconds || rule.seconds, post: !!r.post || rule.post,
    };
  }
  return rule;
}

function ruleCommand(t, source) {
  const low = t.toLowerCase();
  const count = +((low.match(/(\d+)\s*(?:best|clips?|moments?|parts?|videos?)/) || [])[1]) || null;
  let seconds = +((low.match(/(\d+)\s*(?:s\b|sec|second)/) || [])[1]) || null;
  if (/minute and (a half|thirty|30)|1:30|90 ?s/.test(low)) seconds = 90;
  else if (/(\d+) ?min/.test(low)) seconds = +low.match(/(\d+) ?min/)[1] * 60;
  const post = /\bpost\b|upload/.test(low) && !/don'?t post/.test(low);
  if (source) return { action: 'clip', source, count, seconds, post, mode: /split|parts|whole|entire|series/.test(low) ? 'parts' : 'moments' };
  if (/\bedit\b/.test(low)) {
    const m = t.match(/(?:make|do|create)?\s*(?:an?\s+)?(.+?)\s+edit\b(?:.*?\b(?:to|with|using|on|for)\s+(.+))?/i) || [];
    return { action: 'edit', theme: (m[1] || '').trim(), song: (m[2] || '').replace(/^(the )?song\s*/i, '').trim(), count, seconds, post };
  }
  if (/^\s*post\b/.test(low) && !/find|search/.test(low)) return { action: 'post', post: true };
  if (/find|search|look for|get me|grab/.test(low) || t.length > 3) return { action: 'find', query: t, count, seconds, post };
  return { action: 'help' };
}

const STOP = new Set('the a an and or but of to in on at for with from by is are was were be been am i im i\'m you your my me we our they them it its this that these those so just like oh yeah gonna wanna got get go going do does did dont don\'t not no all up down out into over through when where what who how why there here then than now'.split(' '));

module.exports = { findMoments, splitParts, searchQueries, pickVideo, parseCommand, shortTitle, hashtagsFor, STOP, _test: { boundaries, snapEnd, snapStart, ruleCommand } };
