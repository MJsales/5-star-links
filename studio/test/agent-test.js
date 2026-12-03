// Drives the assistant end to end with a fake Claude API: local file -> moments -> clips -> list.
const fs = require('fs'), path = require('path'), os = require('os');
const { execSync } = require('child_process');
const settings = require('../src/settings');
const clipper = require('../src/clipper');
const { Agent } = require('../src/agent');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-test-'));
settings.init(path.join(dir, 'data'), null, path.join(dir, 'out'));
settings.set({ anthropicKey: 'test-key' });
const vid = path.join(dir, 'talk.mp4');
execSync(`ffmpeg -v error -f lavfi -i testsrc2=size=1280x720:rate=30 -f lavfi -i sine -t 40 -c:v libx264 -c:a aac -y "${vid}"`);
fs.writeFileSync(path.join(dir, 'talk.srt'), Array.from({ length: 12 }, (_, i) =>
  `${i + 1}\n00:00:${String(i * 3).padStart(2, '0')},000 --> 00:00:${String(i * 3 + 3).padStart(2, '0')},000\nline number ${i + 1} of the talk\n`).join('\n'));

let call = 0;
global.fetch = async (url, opts) => {
  const body = JSON.parse(opts.body);
  call++;
  const reply = c => ({ ok: true, json: async () => c });
  if (body.system && body.system.startsWith('You are a short-form')) {
    if (!body.messages[0].content.includes('line number 2 of')) throw new Error('transcript missing');
    return reply({ content: [{ type: 'text', text: '{"moments":[{"start":3,"end":11,"title":"The best line ever","caption":"wait for it #fyp","why":"hook"},{"start":20,"end":28,"title":"Second banger","caption":"no way #viral","why":"payoff"}]}' }] });
  }
  const last = body.messages[body.messages.length - 1];
  const step = body.messages.filter(m => m.role === 'assistant').length;
  const tu = (name, input) => reply({ stop_reason: 'tool_use', content: [{ type: 'text', text: step === 0 ? 'On it.' : '' }, { type: 'tool_use', id: 't' + step, name, input }] });
  if (step > 0) { const r = JSON.parse(last.content[0].content); console.log('  tool result', step, JSON.stringify(r).slice(0, 220)); if (last.content[0].is_error) throw new Error('tool error ' + JSON.stringify(r)); }
  if (step === 0) return tu('get_video', { source: vid });
  if (step === 1) return tu('find_best_moments', { source: vid, count: 2, clip_seconds: 8 });
  if (step === 2) { const r = JSON.parse(last.content[0].content); return tu('make_clips', { source: vid, moments: r.moments }); }
  if (step === 3) return tu('list_clips', {});
  return reply({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'Made 2 clips.' }] });
};

const events = [];
const agent = new Agent({ log: m => console.log('  log:', m), emit: (e, d) => events.push(e), confirmPost: async () => true, openFolder: () => {}, workDir: dir });
agent.send('clip the best 2 from ' + vid).then(() => {
  const clips = settings.clips();
  console.log('clips', clips.length, clips.map(c => [c.title, c.start, c.end, fs.existsSync(c.path)]));
  console.log('events', [...new Set(events)].join(','), 'api calls', call);
  console.log('history ok', agent.messages.length);
}).catch(e => { console.error('FAIL', e); process.exit(1); });
