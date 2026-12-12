// Render the pitch video, write the read-along script, and add a voice track.
//
//   node tools/pitch/render_pitch.js                 render docs/assets/video/pitch-captioned.mp4 (silent)
//                                                    + poster, captions (.vtt) and PITCH_SCRIPT.md
//   node tools/pitch/render_pitch.js --script        only rewrite PITCH_SCRIPT.md and the .vtt
//   node tools/pitch/render_pitch.js --still 30      one PNG at t = 30 s
//   node tools/pitch/render_pitch.js --mux voice.webm [--offset 0.25]
//                                                    -> docs/assets/video/pitch.mp4 with your voice
//
// Uses the playwright-core and ffmpeg-static installed for the simulation renderer
// (cd tools/sim/render && npm install).

const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const MODS = path.join(__dirname, '..', 'sim', 'render', 'node_modules');
const { chromium } = require(path.join(MODS, 'playwright-core'));
const ffmpeg = require(path.join(MODS, 'ffmpeg-static'));

const ROOT = path.resolve(__dirname, '..', '..');
const OUT = path.join(ROOT, 'docs', 'assets', 'video');
const FPS = 30;

const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : null; };
const stamp = (t, sep = '.') => {
  const m = Math.floor(t / 60), s = t - m * 60;
  return `${String(m).padStart(2, '0')}:${s.toFixed(3).padStart(6, '0').replace('.', sep)}`;
};

function serve() {
  const server = http.createServer((req, res) => {
    const file = path.join(ROOT, decodeURIComponent(new URL(req.url, 'http://x').pathname));
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': { '.html': 'text/html', '.js': 'text/javascript' }[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r(server)));
}

function writeScript(tl) {
  const vtt = ['WEBVTT', ''];
  tl.lines.forEach((l, i) => vtt.push(String(i + 1), `00:${stamp(l.start)} --> 00:${stamp(l.end)}`, l.text, ''));
  fs.writeFileSync(path.join(OUT, 'pitch.vtt'), vtt.join('\n'));

  const md = [
    '# Pitch script: Lantern',
    '',
    `About ${Math.round(tl.duration)} seconds. Each line below is one caption in the video. The time is when that`,
    'caption appears, so say the line while it is on screen. The pace is about 150 words a minute.',
    '',
    '## Recording, so the audio lines up by itself',
    '',
    '1. Open `tools/pitch/pitch.html?record` in Chrome or Edge. Opening the file directly works:',
    '   in Windows, it is at `\\\\wsl$\\<distro>\\home\\<you>\\eecs367\\p6-portfolio\\tools\\pitch\\pitch.html`.',
    '   Add `?record` to the end of the address.',
    '2. Click the button, allow the microphone, and read each caption as it appears. The grey line',
    '   under the video shows the next line. Recording starts at the end of the 3-2-1 countdown, which is t = 0.',
    '3. When it finishes, the browser saves `pitch-voice.webm`. Then run:',
    '',
    '   ```bash',
    '   node tools/pitch/render_pitch.js --mux ~/Downloads/pitch-voice.webm',
    '   ```',
    '',
    '   This writes `docs/assets/video/pitch.mp4`. If your voice is consistently early or late, add',
    '   `--offset 0.3` (delays the voice 0.3 s) or `--offset -0.3`.',
    '',
    'To rehearse without recording, use `pitch.html?play`. To change any words, edit `LINES` in',
    '`tools/pitch/pitch.js` and re-render; the timings, this script and the captions all update.',
    '',
    '## Script',
    '',
  ];
  let scene = null;
  for (const l of tl.lines) {
    if (l.scene !== scene) { md.push('', `**${l.scene}**`, ''); scene = l.scene; }
    md.push(`- \`${stamp(l.start).slice(0, 5)}\` ${l.text}`);
  }
  md.push('');
  fs.writeFileSync(path.join(ROOT, 'PITCH_SCRIPT.md'), md.join('\n'));
}

function mux(voice, offset) {
  const video = path.join(OUT, 'pitch-captioned.mp4');
  const out = path.join(OUT, 'pitch.mp4');
  // The video's length, so the voice track is padded or cut to exactly that.
  const probe = spawnSync(ffmpeg, ['-i', video], { encoding: 'utf8' }).stderr;
  const [, h, m, sec] = probe.match(/Duration: (\d+):(\d+):([\d.]+)/);
  const dur = String(Number(h) * 3600 + Number(m) * 60 + Number(sec));
  const input = offset >= 0 ? ['-itsoffset', String(offset), '-i', voice] : ['-ss', String(-offset), '-i', voice];
  const r = spawnSync(ffmpeg, ['-y', '-loglevel', 'error', '-i', video, ...input, '-map', '0:v', '-map', '1:a',
    '-c:v', 'copy', '-af', 'loudnorm=I=-16:TP=-1.5:LRA=11,apad', '-c:a', 'aac', '-b:a', '160k', '-ar', '48000', '-t', dur,
    '-movflags', '+faststart', out], { stdio: 'inherit' });
  if (r.status !== 0) throw new Error('ffmpeg failed');
  console.log(`${out} (voice offset ${offset} s, loudness normalised)`);
}

(async () => {
  const voice = arg('--mux');
  if (voice) { mux(voice, Number(arg('--offset') || 0)); return; }

  const server = await serve();
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1.5 });
  page.on('pageerror', (e) => console.error('page error:', e.message));
  await page.goto(`http://127.0.0.1:${server.address().port}/tools/pitch/pitch.html`);
  await page.waitForFunction('window.pitchReady === true');
  await page.evaluate('document.fonts.ready');
  const tl = await page.evaluate('window.TIMELINE');
  fs.mkdirSync(OUT, { recursive: true });
  writeScript(tl);
  console.log(`PITCH_SCRIPT.md and pitch.vtt: ${tl.lines.length} lines, ${tl.duration.toFixed(1)} s`);

  const still = arg('--still');
  const stage = await page.$('#stage');
  if (still !== null) {
    await page.evaluate((t) => window.renderAt(t), Number(still));
    const file = path.join(process.env.STILL_DIR || OUT, `pitch-still-${still}.png`);
    await stage.screenshot({ path: file });
    console.log(file);
  } else if (!process.argv.includes('--script')) {
    const mp4 = path.join(OUT, 'pitch-captioned.mp4');
    const ff = spawn(ffmpeg, ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', String(FPS), '-c:v', 'mjpeg', '-i', '-',
      '-c:v', 'libx264', '-preset', 'slow', '-crf', '22', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', mp4],
      { stdio: ['pipe', 'inherit', 'inherit'] });
    const frames = Math.ceil(tl.duration * FPS);
    for (let f = 0; f < frames; f++) {
      await page.evaluate((t) => window.renderAt(t), f / FPS);
      const jpg = await stage.screenshot({ type: 'jpeg', quality: 92 });
      if (!ff.stdin.write(jpg)) await new Promise((r) => ff.stdin.once('drain', r));
      if (f % 600 === 0) console.log(`frame ${f}/${frames}`);
    }
    ff.stdin.end();
    await new Promise((r) => ff.on('close', r));
    await page.evaluate((t) => window.renderAt(t), tl.lines[1].end - 0.3);
    await stage.screenshot({ path: path.join(OUT, 'pitch.jpg'), type: 'jpeg', quality: 88 });
    console.log(`${mp4}: ${frames} frames`);
  }
  await browser.close();
  server.close();
})().catch((e) => { console.error(e); process.exit(1); });
