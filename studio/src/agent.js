// The assistant you talk to. It runs on the Claude API with a small set of
// tools wired to the clipper and TikTok, and loops until the job is done.
const fs = require('fs');
const path = require('path');
const settings = require('./settings');
const clipper = require('./clipper');
const tiktok = require('./tiktok');

const SYSTEM = `You are the assistant inside 5 Star Studio, a desktop app that turns long videos into short vertical clips and posts them to TikTok for the 5 Star Links brand.

How you work:
- When the user gives a video (YouTube link or local file path), call get_video first, then find_best_moments, then make_clips with the moments you picked.
- Default to the user's preferred clip length unless they say otherwise. Good TikTok clips start on a strong hook, stand alone without context, and end on a payoff.
- Titles go on screen in big letters: keep them under 8 words, punchy, no hashtags, no emojis.
- TikTok captions (for posting) should be one short hook line plus 3-5 relevant hashtags.
- Only call post_clip when the user asked you to post (e.g. "post them", "clip and post the best 3"). The app may ask the user to confirm each post; if they decline, accept it and move on.
- Clips are rendered on this computer; rendering takes a while for long clips, so don't make more than the user asked for.
- Keep replies short and plain. After making clips, list them with their titles and timestamps. Don't paste file paths unless asked.`;

const TOOLS = [
  {
    name: 'get_video',
    description: 'Look up a video (YouTube/TikTok/other URL or a local file path): title, channel, duration, and whether a transcript is available. Always call this before finding moments.',
    input_schema: { type: 'object', properties: { source: { type: 'string', description: 'URL or absolute file path' } }, required: ['source'] },
  },
  {
    name: 'find_best_moments',
    description: 'Read the transcript and pick the most viral-worthy moments. Returns start/end seconds, an on-screen title, a TikTok caption and why each was picked. Falls back to evenly spaced segments if there is no transcript.',
    input_schema: {
      type: 'object',
      properties: {
        source: { type: 'string' },
        count: { type: 'integer', description: 'How many moments (1-10)' },
        clip_seconds: { type: 'integer', description: 'Target length of each clip in seconds (15-180)' },
        focus: { type: 'string', description: 'Optional: what kind of moments to look for, e.g. "funny", "money advice", "heated arguments"' },
      },
      required: ['source', 'count'],
    },
  },
  {
    name: 'make_clips',
    description: 'Download the video (if needed) and render vertical 9:16 TikTok clips for the given moments, with the title on top and word-by-word captions. Returns clip ids.',
    input_schema: {
      type: 'object',
      properties: {
        source: { type: 'string' },
        moments: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              start: { type: 'number' }, end: { type: 'number' },
              title: { type: 'string', description: 'On-screen title' },
              caption: { type: 'string', description: 'TikTok post caption with hashtags' },
            },
            required: ['start', 'end', 'title'],
          },
        },
        captions: { type: 'boolean', description: 'Burn in word captions (default: user setting)' },
        part_numbers: { type: 'boolean', description: 'Show "PART i/N" under the title' },
      },
      required: ['source', 'moments'],
    },
  },
  {
    name: 'list_clips',
    description: 'List clips in the library with their ids, titles, captions and whether they were posted.',
    input_schema: { type: 'object', properties: { only_unposted: { type: 'boolean' } } },
  },
  {
    name: 'post_clip',
    description: 'Post a clip to the connected TikTok account. mode "draft" sends it to the TikTok inbox to publish from the phone; "direct" publishes it immediately. Omit mode to use the user setting.',
    input_schema: {
      type: 'object',
      properties: { clip_id: { type: 'string' }, caption: { type: 'string' }, mode: { type: 'string', enum: ['draft', 'direct'] } },
      required: ['clip_id'],
    },
  },
  {
    name: 'open_clips_folder',
    description: 'Open the folder where clips are saved.',
    input_schema: { type: 'object', properties: {} },
  },
];

class Agent {
  constructor(hooks) {
    // hooks: { log, emit(event, data), confirmPost(clip, caption, mode) => Promise<bool>, openFolder(dir), workDir }
    this.h = hooks;
    this.messages = [];
    this.cache = new Map(); // source -> { info, words }
    this.abort = null;
  }

  reset() { this.messages = []; }
  stop() { if (this.abort) this.abort.abort(); }

  async claude(body) {
    const s = settings.get();
    if (!s.anthropicKey) throw new Error('Add your Claude API key in Settings first (console.anthropic.com → API keys).');
    this.abort = new AbortController();
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      signal: this.abort.signal,
      headers: { 'x-api-key': s.anthropicKey, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({ model: s.model, max_tokens: 4096, ...body }),
    });
    const j = await r.json();
    if (!r.ok) throw new Error('Claude API: ' + ((j.error && j.error.message) || r.status));
    return j;
  }

  async send(text) {
    this.messages.push({ role: 'user', content: text });
    try {
      for (let turn = 0; turn < 25; turn++) {
        const res = await this.claude({ system: SYSTEM, tools: TOOLS, messages: this.messages });
        this.messages.push({ role: 'assistant', content: res.content });
        const said = res.content.filter(b => b.type === 'text').map(b => b.text).join('\n').trim();
        if (said) this.h.emit('assistant', said);
        const calls = res.content.filter(b => b.type === 'tool_use');
        if (res.stop_reason !== 'tool_use' || !calls.length) return;
        const results = [];
        for (const c of calls) {
          this.h.emit('tool', { name: c.name, input: c.input, state: 'start' });
          let out, isError = false;
          try { out = await this.runTool(c.name, c.input || {}); }
          catch (e) { out = { error: e.message }; isError = true; this.h.log('Error: ' + e.message); }
          this.h.emit('tool', { name: c.name, state: isError ? 'error' : 'done' });
          results.push({ type: 'tool_result', tool_use_id: c.id, content: JSON.stringify(out).slice(0, 60000), is_error: isError });
        }
        this.messages.push({ role: 'user', content: results });
      }
    } catch (e) {
      // Leave the history in a valid state (every tool_use answered) so the chat can continue.
      const last = this.messages[this.messages.length - 1];
      if (last && last.role === 'assistant' && Array.isArray(last.content) && last.content.some(b => b.type === 'tool_use')) this.messages.pop();
      if (last && last.role === 'user' && last.content === text) this.messages.pop();
      throw e.name === 'AbortError' ? new Error('Stopped.') : e;
    }
  }

  async load(source) {
    source = String(source).trim().replace(/^"|"$/g, '');
    if (this.cache.has(source)) return { source, ...this.cache.get(source) };
    this.h.log('Looking up ' + (clipper.isUrl(source) ? 'video' : path.basename(source)) + '...');
    const info = await clipper.getInfo(source);
    this.h.log('Getting transcript...');
    const words = await clipper.getTranscript(source, this.h.workDir);
    this.cache.set(source, { info, words });
    return { source, info, words };
  }

  async runTool(name, input) {
    const s = settings.get();
    switch (name) {
      case 'get_video': {
        const { info, words } = await this.load(input.source);
        return { ...info, duration_text: clipper.fmt(info.duration || 0), has_transcript: words.length > 0, transcript_words: words.length };
      }

      case 'find_best_moments': {
        const { info, words } = await this.load(input.source);
        const count = Math.max(1, Math.min(10, input.count || 3));
        const len = Math.max(15, Math.min(180, input.clip_seconds || s.defaultClipLength));
        if (!words.length) {
          return { note: 'No transcript, so these are evenly spaced. Tell the user.', moments: clipper.evenMoments(info.duration, count, len) };
        }
        this.h.log('Reading the transcript for the best moments...');
        let t = clipper.transcriptForAI(words);
        if (t.length > 300000) t = t.slice(0, 300000) + '\n[transcript cut off]';
        const res = await this.claude({
          system: 'You are a short-form video editor who finds viral TikTok moments. Reply with JSON only.',
          messages: [{
            role: 'user',
            content: `Video: "${info.title}" by ${info.channel || 'unknown'} (${clipper.fmt(info.duration)}).
Pick the ${count} best moments for TikTok, each about ${len} seconds (allowed ${Math.round(len * 0.6)}-${Math.round(len * 1.4)}s).${input.focus ? ' Focus: ' + input.focus + '.' : ''}
Each must start right on a hook (no slow intro), make sense alone, and end after the payoff. No overlaps.

Transcript ([m:ss] text):
${t}

Return: {"moments":[{"start":seconds,"end":seconds,"title":"on-screen title under 8 words","caption":"TikTok caption: hook line + 3-5 hashtags","why":"one sentence"}]}`,
          }],
        });
        const raw = res.content.filter(b => b.type === 'text').map(b => b.text).join('');
        const m = raw.match(/\{[\s\S]*\}/);
        const parsed = JSON.parse(m ? m[0] : raw);
        const moments = (parsed.moments || []).map(x => ({
          ...x,
          start: Math.max(0, +x.start),
          end: Math.min(info.duration || 1e9, +x.end),
          range: clipper.fmt(x.start) + '–' + clipper.fmt(x.end),
        })).filter(x => x.end > x.start);
        return { moments };
      }

      case 'make_clips': {
        const { source, info, words } = await this.load(input.source);
        const moments = (input.moments || []).slice(0, 10);
        if (!moments.length) throw new Error('No moments given.');
        const videoPath = await clipper.download(source, this.h.workDir);
        const outDir = s.outputDir;
        const made = [];
        for (let i = 0; i < moments.length; i++) {
          const mo = moments[i];
          this.h.emit('progress', { label: 'Clip ' + (i + 1) + ' of ' + moments.length, pct: i / moments.length });
          const r = await clipper.renderClip({
            videoPath, start: mo.start, end: mo.end, title: mo.title,
            part: input.part_numbers ? 'PART ' + (i + 1) + '/' + moments.length : '',
            words, captions: input.captions !== undefined ? input.captions : s.captions, outDir,
          });
          const clip = {
            id: r.id, path: r.path, title: mo.title, caption: mo.caption || mo.title,
            source, sourceTitle: info.title, start: mo.start, end: mo.end,
            createdAt: Date.now(), posted: null,
          };
          settings.addClips([clip]);
          this.h.emit('clips', settings.clips());
          made.push({ clip_id: clip.id, title: clip.title, range: clipper.fmt(mo.start) + '–' + clipper.fmt(mo.end) });
        }
        this.h.emit('progress', null);
        return { made };
      }

      case 'list_clips': {
        let all = settings.clips().filter(c => fs.existsSync(c.path));
        if (input.only_unposted) all = all.filter(c => !c.posted);
        return all.slice(-40).map(c => ({ clip_id: c.id, title: c.title, caption: c.caption, from: c.sourceTitle, posted: c.posted ? c.posted.status : false }));
      }

      case 'post_clip': {
        const clip = settings.clips().find(c => c.id === input.clip_id);
        if (!clip) throw new Error('No clip with id ' + input.clip_id);
        const caption = input.caption || clip.caption || clip.title;
        const mode = input.mode || s.postMode;
        if (s.askBeforePosting) {
          const ok = await this.h.confirmPost(clip, caption, mode);
          if (!ok) return { posted: false, reason: 'The user declined this post.' };
        }
        this.h.log('Posting "' + clip.title + '" to TikTok (' + (mode === 'direct' ? 'publish now' : 'send to drafts') + ')...');
        const r = await tiktok.post(clip.path, caption, mode);
        settings.updateClip(clip.id, { posted: { ...r, at: Date.now() }, caption });
        this.h.emit('clips', settings.clips());
        return { posted: true, status: r.status, mode };
      }

      case 'open_clips_folder':
        this.h.openFolder(s.outputDir);
        return { opened: true };

      default:
        throw new Error('Unknown tool ' + name);
    }
  }
}

module.exports = { Agent };
