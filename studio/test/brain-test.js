// Rule-based cutting/picking with no AI running.
const fs = require('fs'), path = require('path'), os = require('os');
const settings = require('../src/settings');
settings.init(fs.mkdtempSync(path.join(os.tmpdir(), 'brain-')), null, '/tmp');
settings.set({ useAI: true, ollamaUrl: 'http://127.0.0.1:9' }); // nothing listening -> falls back to rules
const brain = require('../src/brain');
const assert = require('assert');

// 10 min of speech: a sentence every ~4s, a 1.2s pause after each sentence; hype at 5:00-6:30.
const words = [];
for (let t = 0; t < 600; t += 4) {
  const hype = t >= 300 && t < 390;
  const ws = hype ? ['no', 'way', 'bro', 'that', 'is', 'crazy!'] : ['so', 'we', 'went', 'to', 'the', 'store.'];
  ws.forEach((w, i) => words.push({ w, s: t + i * 0.45, e: t + i * 0.45 + 0.4 }));
}
const info = { title: 'Kai Cenat Stream #482 (FULL VOD) | crazy night', channel: 'Kai Cenat', duration: 600, heatmap: [{ s: 420, e: 480, v: 1 }, { s: 0, e: 420, v: 0.1 }, { s: 480, e: 600, v: 0.1 }] };

(async () => {
  const parts = brain.splitParts(info, words, { len: 90, minLen: 61 });
  console.log('parts', parts.map(p => [p.start, p.end, +(p.end - p.start).toFixed(1)]));
  assert(parts.every(p => p.end - p.start >= 61), 'every part >= 61s');
  assert.equal(parts[parts.length - 1].end, 600);
  // cuts land right after a sentence end (word ending with '.' or '!')
  for (const p of parts.slice(0, -1)) {
    const last = words.filter(w => w.e <= p.end + 0.01).pop();
    assert(/[.!]$/.test(last.w), 'cut after sentence at ' + p.end + ' (' + last.w + ')');
  }
  const m = await brain.findMoments(info, words, { count: 2, len: 90, minLen: 61 });
  console.log('moments', m.map(x => [x.start, x.end, x.title, x.why]));
  assert(m.length === 2 && m.every(x => x.end - x.start >= 61));
  assert(m.some(x => x.start <= 420 && x.end >= 440), 'picked the replay peak');
  const cover = (a, b) => m.reduce((n, x) => n + Math.max(0, Math.min(b, x.end) - Math.max(a, x.start)), 0);
  assert(cover(300, 390) >= 50, 'covers most of the hype section: ' + cover(300, 390));
  const cmds = ['https://youtu.be/abc split it into parts', 'find a kai cenat stream and clip the 3 best moments and post them',
    'make a SpongeBob edit to Through the Fire and Flames', 'post my clips', 'clip https://youtube.com/watch?v=x 5 clips 1 minute and 30 seconds'];
  for (const c of cmds) console.log('cmd', JSON.stringify(await brain.parseCommand(c)));
  console.log('OK');
})().catch(e => { console.error('FAIL', e.message); process.exit(1); });
