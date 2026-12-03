// Local 3-minute video + .srt through the real job runner, rules only (no AI running).
const fs = require('fs'), path = require('path'), os = require('os');
const { execSync } = require('child_process');
const settings = require('../src/settings');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pipe-'));
settings.init(path.join(dir, 'data'), null, path.join(dir, 'out'));
settings.set({ ollamaUrl: 'http://127.0.0.1:9' });
const { Jobs } = require('../src/pipelines');
const vid = path.join(dir, 'stream.mp4');
execSync(`ffmpeg -v error -f lavfi -i testsrc2=size=640x360:rate=24 -f lavfi -i sine -t 180 -c:v libx264 -preset ultrafast -c:a aac -y "${vid}"`);
let srt = '', n = 1;
for (let t = 0; t < 178; t += 4) {
  const hype = t >= 100 && t < 140;
  const f = s => new Date(s * 1000).toISOString().substr(11, 12).replace('.', ',');
  srt += `${n++}\n${f(t)} --> ${f(t + 3)}\n${hype ? 'no way bro that is crazy!' : 'and then we went back home.'}\n\n`;
}
fs.writeFileSync(path.join(dir, 'stream.srt'), srt);
const said = [];
const jobs = new Jobs({ log: () => {}, emit: () => {}, say: t => said.push(t), confirmPost: async () => false, workDir: dir });
(async () => {
  await jobs.command('clip ' + vid + ' 1 clip', { count: 3, seconds: 90, mode: 'moments', post: false });
  await jobs.run('t', () => jobs.clipSource({ source: vid, mode: 'parts', seconds: 61 }));
  said.forEach(s => console.log('>', s.replace(/\n/g, ' | ')));
  const clips = settings.clips();
  console.log(clips.map(c => [c.title, c.start, c.end, +(c.end - c.start).toFixed(1), fs.existsSync(c.path)]));
})().catch(e => { console.error('FAIL', e); process.exit(1); });
