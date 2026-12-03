// Renders one captioned clip from a generated test video + .srt sidecar.
const path = require('path'), fs = require('fs'), os = require('os');
const { execSync } = require('child_process');
const c = require('../src/clipper');
c.setLogger(m => console.log('  ' + m));
(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-test-'));
  const vid = path.join(dir, 'sample.mp4');
  execSync(`ffmpeg -v error -f lavfi -i testsrc2=size=1280x720:rate=30 -f lavfi -i sine=frequency=440 -t 20 -c:v libx264 -c:a aac -y "${vid}"`);
  fs.writeFileSync(path.join(dir, 'sample.srt'),
    '1\n00:00:01,000 --> 00:00:04,000\nthis is the moment everybody was waiting for\n\n' +
    '2\n00:00:05,000 --> 00:00:08,500\nhe really said that on live TV\n\n' +
    '3\n00:00:09,000 --> 00:00:12,000\nno way bro that is crazy\n');
  console.log('tools', c.checkTools());
  const info = await c.getInfo(vid);
  console.log('info', info);
  const words = await c.getTranscript(vid, dir);
  console.log('words', words.length, c.captionChunks(words, 2, 12));
  const r = await c.renderClip({ videoPath: vid, start: 2, end: 12, title: 'He really said that on live TV', part: 'PART 1/3', words, captions: true, outDir: dir });
  console.log('result', r, fs.statSync(r.path).size);
  execSync(`ffmpeg -v error -ss 4 -i "${r.path}" -frames:v 1 -y "${path.join(dir,'frame.png')}"`);
  console.log('frame', path.join(dir, 'frame.png'));
  console.log(execSync(`ffprobe -v error -show_entries stream=width,height,codec_name -show_entries format=duration -of compact "${r.path}"`).toString());
})().catch(e => { console.error(e); process.exit(1); });
