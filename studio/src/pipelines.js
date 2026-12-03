// The jobs the app runs: clip a link, find-a-video-and-clip-it, song edits,
// posting, and Autopilot (all of that on a timer, hands-off).
const fs = require('fs');
const settings = require('./settings');
const clipper = require('./clipper');
const brain = require('./brain');
const edits = require('./edits');
const tiktok = require('./tiktok');

class Jobs {
  constructor(h) {
    // h: { log, emit(event,data), say(text), confirmPost(clip, caption, mode) => Promise<bool>, workDir }
    this.h = h;
    this.busy = false;
    this.cancelled = false;
    this.timer = null;
  }

  check() { if (this.cancelled) throw new Error('Stopped.'); }
  stop() { this.cancelled = true; }

  async run(label, fn) {
    if (this.busy) throw new Error('Already working on something. Hit Stop first, or wait for it to finish.');
    this.busy = true; this.cancelled = false;
    this.h.emit('busy', label);
    try { return await fn(); }
    finally { this.busy = false; this.h.emit('busy', null); this.h.emit('progress', null); }
  }

  opts(o) {
    const s = settings.get();
    const seconds = Math.max(15, Math.min(600, +o.seconds || s.defaultClipLength));
    const minLen = s.creatorRewards ? Math.max(61, Math.min(seconds, 61)) : Math.min(15, seconds);
    return { s, seconds: s.creatorRewards ? Math.max(61, seconds) : seconds, minLen, count: Math.max(1, Math.min(20, +o.count || 3)) };
  }

  // ---------------------------------------------------------------- clip ---
  async clipSource(o) {
    const { s, seconds, minLen, count } = this.opts(o);
    const source = String(o.source).trim().replace(/^"|"$/g, '');
    this.h.log('Looking up the video...');
    const info = await clipper.getInfo(source);
    this.check();
    this.h.say('Got **' + info.title + '**' + (info.channel ? ' by ' + info.channel : '') + ' (' + clipper.fmt(info.duration) + ').');
    this.h.log('Getting the transcript...');
    const words = await clipper.getTranscript(source, this.h.workDir);
    this.check();

    let moments;
    if (o.mode === 'parts') {
      moments = brain.splitParts(info, words, { len: seconds, minLen });
      moments.forEach(m => { m.partLabel = 'PART ' + m.part + '/' + moments.length; });
    } else {
      this.h.log('Finding the best moments' + (words.length ? '' : ' (no transcript, using the replay graph)') + '...');
      moments = await brain.findMoments(info, words, { count, len: seconds, minLen, focus: o.focus });
    }
    this.check();

    const videoPath = await clipper.download(source, this.h.workDir);
    this.check();
    const made = [];
    for (let i = 0; i < moments.length; i++) {
      this.check();
      const m = moments[i];
      this.h.emit('progress', { label: 'Clip ' + (i + 1) + ' of ' + moments.length, pct: i / moments.length });
      const r = await clipper.renderClip({
        videoPath, start: m.start, end: m.end, title: m.title, part: m.partLabel || '',
        words, captions: s.captions, outDir: s.outputDir,
      });
      const clip = {
        id: r.id, path: r.path, kind: 'clip', title: m.title, caption: m.caption, source,
        sourceTitle: info.title, sourceId: info.id, start: m.start, end: m.end, createdAt: Date.now(), posted: null,
      };
      settings.addClips([clip]);
      this.h.emit('clips', settings.clips());
      made.push(clip);
    }
    if (info.id) this.markUsed(info.id);
    this.h.say('Made ' + made.length + ' clip' + (made.length === 1 ? '' : 's') + ':\n' +
      made.map((c, i) => (i + 1) + '. **' + c.title + '** (' + clipper.fmt(c.start) + '–' + clipper.fmt(c.end) + ', ' + Math.round(c.end - c.start) + 's)').join('\n'));
    if (o.post) await this.postMany(made, o.unattended);
    return made;
  }

  markUsed(id) {
    const used = settings.get().usedVideos || [];
    if (!used.includes(id)) settings.set({ usedVideos: used.concat(id).slice(-500) });
  }

  // ---------------------------------------------------------------- find ---
  async findAndClip(o) {
    const s = settings.get();
    const topics = (s.autopilotTopics || '').split('\n').map(t => t.trim()).filter(Boolean);
    const queries = await brain.searchQueries(o.query, topics);
    this.h.log('Searching YouTube: ' + queries.map(q => '"' + q + '"').join(', '));
    let results = [];
    for (const q of queries) {
      this.check();
      try { results = results.concat(await clipper.search(q, 12)); } catch (e) { this.h.log('Search failed: ' + e.message); }
      try { results = results.concat(await clipper.search(q, 8, true)); } catch {}
    }
    const seen = new Set();
    results = results.filter(v => !seen.has(v.id) && seen.add(v.id));
    const pick = await brain.pickVideo(results, s.usedVideos || [], o.query);
    if (!pick) throw new Error('Couldn\'t find a long enough video for that. Try different words.');
    this.h.say('Picked **' + pick.title + '** by ' + pick.channel + ' (' + Math.round(pick.duration / 60) + ' min, ' + (pick.views || 0).toLocaleString() + ' views).');
    return this.clipSource({ ...o, source: pick.url, mode: 'moments' });
  }

  // ---------------------------------------------------------------- edit ---
  async makeEdit(o) {
    const s = settings.get();
    const r = await edits.makeEdit({
      theme: o.theme, song: o.song, seconds: o.seconds || s.editLength,
      outDir: s.outputDir, cacheDir: this.h.workDir,
      onProgress: p => { this.check(); this.h.emit('progress', p); },
    });
    const clip = {
      id: require('crypto').randomBytes(5).toString('hex'), path: r.path, kind: 'edit', title: r.title, caption: r.caption,
      source: o.song, sourceTitle: r.track + (r.artist ? ' – ' + r.artist : ''), start: r.start, end: r.end, createdAt: Date.now(), posted: null,
    };
    settings.addClips([clip]);
    this.h.emit('clips', settings.clips());
    this.h.say('Your **' + r.title + '** edit is ready (' + Math.round(r.duration) + 's).');
    if (o.post) await this.postMany([clip], o.unattended);
    return clip;
  }

  // ---------------------------------------------------------------- post ---
  async postMany(list, unattended) {
    const s = settings.get();
    if (!s.tiktok) { this.h.say('TikTok isn\'t connected, so I didn\'t post. Connect it in Settings.'); return; }
    let n = 0;
    for (const clip of list) {
      this.check();
      if (s.askBeforePosting && !unattended) {
        const ok = await this.h.confirmPost(clip, clip.caption, s.postMode);
        if (!ok) continue;
      }
      try {
        await this.postOne(clip, clip.caption, s.postMode);
        n++;
      } catch (e) { this.h.say('Couldn\'t post **' + clip.title + '**: ' + e.message); }
    }
    if (n) this.h.say(s.postMode === 'direct' ? 'Posted ' + n + ' to TikTok.' : 'Sent ' + n + ' to your TikTok drafts. Open TikTok on your phone to publish.');
  }

  async postOne(clip, caption, mode) {
    this.h.log('Posting "' + clip.title + '" to TikTok...');
    const r = await tiktok.post(clip.path, caption || clip.caption, mode);
    settings.updateClip(clip.id, { posted: { ...r, at: Date.now() }, caption: caption || clip.caption });
    this.h.emit('clips', settings.clips());
    return r;
  }

  // ------------------------------------------------------------- command ---
  async command(text, defaults) {
    const parsed = await brain.parseCommand(text);
    const cmd = { ...(defaults || {}) };
    for (const [k, v] of Object.entries(parsed)) if (v !== null && v !== undefined && v !== '' && !(k === 'post' && v === false)) cmd[k] = v;
    if (parsed.action === 'clip' && parsed.mode === 'parts') cmd.mode = 'parts';
    this.h.log('Understood as: ' + cmd.action + (cmd.query ? ' "' + cmd.query + '"' : ''));
    switch (cmd.action) {
      case 'clip': return this.run('Clipping', () => this.clipSource(cmd));
      case 'find': return this.run('Finding a video', () => this.findAndClip(cmd));
      case 'edit':
        if (!cmd.theme || !cmd.song) {
          this.h.say('For an edit I need a show/character and a song, like: "make a SpongeBob edit to Through the Fire and Flames". Or use the Edits tab.');
          return;
        }
        return this.run('Making an edit', () => this.makeEdit(cmd));
      case 'post': {
        const unposted = settings.clips().filter(c => !c.posted && fs.existsSync(c.path));
        if (!unposted.length) { this.h.say('Everything\'s already posted.'); return; }
        return this.run('Posting', () => this.postMany(unposted));
      }
      default:
        this.h.say('Try:\n- paste a YouTube link (add "split it into parts" for back-to-back parts)\n- "find a Kai Cenat stream and clip the 3 best moments"\n- "make a SpongeBob edit to Through the Fire and Flames"\n- "post my unposted clips"');
    }
  }

  // ----------------------------------------------------------- autopilot ---
  schedule() {
    clearTimeout(this.timer);
    const s = settings.get();
    if (!s.autopilot) { this.h.emit('autopilot', { on: false }); return; }
    const every = Math.max(1, +s.autopilotEveryHours || 6) * 3600000;
    const next = Math.max(Date.now() + 30000, (s.autopilotLastRun || 0) + every);
    this.timer = setTimeout(() => this.autopilotRun(), next - Date.now());
    this.h.emit('autopilot', { on: true, next, last: s.autopilotLastRun || null });
  }

  async autopilotRun() {
    const s = settings.get();
    if (this.busy) { this.timer = setTimeout(() => this.autopilotRun(), 10 * 60000); return; }
    settings.set({ autopilotLastRun: Date.now() });
    const topics = (s.autopilotTopics || '').split('\n').map(t => t.trim()).filter(Boolean);
    const query = topics.length ? topics[Math.floor(Math.random() * topics.length)] : '';
    this.h.say('Autopilot: looking for a new video' + (query ? ' ("' + query + '")' : '') + '...');
    try {
      await this.run('Autopilot', () => this.findAndClip({ query, count: s.autopilotClips, post: s.autopilotPost, unattended: true }));
    } catch (e) { this.h.say('Autopilot hit a problem: ' + e.message); }
    this.schedule();
  }
}

module.exports = { Jobs };
