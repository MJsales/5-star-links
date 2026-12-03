// Full song edit with YouTube/lrclib faked by local generated media.
const fs = require('fs'), path = require('path'), os = require('os');
const { execSync } = require('child_process');
const settings = require('../src/settings');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'edit-'));
settings.init(path.join(dir, 'data'), null, path.join(dir, 'out'));
settings.set({ ollamaUrl: 'http://127.0.0.1:9' });
const c = require('../src/clipper');
const edits = require('../src/edits');
edits.setLogger(m => console.log('  ' + m));
c.checkTools();

// Song: 60s tone. Scenes: three colored "episodes".
const song = path.join(dir, 'song.m4a');
execSync(`ffmpeg -v error -f lavfi -i "sine=frequency=330:duration=60" -c:a aac -y "${song}"`);
const colors = { fire: 'orange', walk: 'blue', sea: 'teal', best: 'purple' };
const vids = {};
for (const [k, col] of Object.entries(colors)) {
  vids[k] = path.join(dir, k + '.mp4');
  execSync(`ffmpeg -v error -f lavfi -i "color=c=${col}:s=640x480:r=24:d=40" -f lavfi -i testsrc2=s=200x150:r=24:d=40 -filter_complex "[0][1]overlay=220:160" -c:v libx264 -y "${vids[k]}"`);
}
const lrc = ['[00:05.00] Intro line here', '[00:10.00] So far away we wait for the day', '[00:14.00] For the lives all so wasted and gone',
  '[00:18.00] We feel the pain of a lifetime lost', '[00:22.00] Through the fire and the flames we carry on', '[00:26.50] Walking through the fire',
  '[00:30.00] Through the fire and the flames we carry on', '[00:34.00] Walking through the fire', '[00:38.00] Outro under the sea'].join('\n');

global.fetch = async url => ({ json: async () => [{ trackName: 'Through the Fire and Flames', artistName: 'DragonForce', duration: 60, syncedLyrics: lrc }] });
const searches = [];
c.search = async (q) => {
  searches.push(q);
  if (/audio/.test(q)) return [{ id: 'song1', url: 'yt:song1', title: 'TTFAF audio', duration: 60, views: 1 }];
  const k = /fire|flame/.test(q) ? 'fire' : /walk/.test(q) ? 'walk' : /sea/.test(q) ? 'sea' : 'best';
  return [1, 2, 3].map(i => ({ id: k + i, url: 'yt:' + k + i, title: k + ' scene ' + i, duration: 40, views: 5 }));
};
c.downloadAudio = async () => song;
c.download = async url => vids[url.replace('yt:', '').replace(/\d+$/, '')];
c.getInfo = async url => ({ duration: url === 'yt:song1' ? 60 : 40, heatmap: url === 'yt:song1' ? [{ s: 20, e: 35, v: 1 }] : [] });
c.getTranscript = async () => [];

edits.makeEdit({ theme: 'SpongeBob', song: 'through the fire and flames', seconds: 15, outDir: path.join(dir, 'out'), cacheDir: dir })
  .then(r => {
    console.log('result', { ...r, path: path.basename(r.path) });
    console.log('searches', searches);
    console.log(execSync(`ffprobe -v error -show_entries stream=codec_type,width,height -show_entries format=duration -of compact "${r.path}"`).toString());
    for (const t of [1, 6]) execSync(`ffmpeg -v error -ss ${t} -i "${r.path}" -frames:v 1 -y "${dir}/edit_${t}.png"`);
    console.log('frames', dir);
  }).catch(e => { console.error('FAIL', e); process.exit(1); });
