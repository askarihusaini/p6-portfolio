// Render a logged simulation run to MP4, frame by frame (deterministic, not screen capture).
//
//   node render.js p3                    -> docs/assets/video/p3-rx200-sim.mp4 (+ poster .jpg)
//   node render.js p3 --still 12.5       -> a single PNG at t = 12.5 s, for checking a frame
//
// Serves the portfolio folder over HTTP, opens scene.html in headless Chromium
// (WebGL via SwiftShader), steps window.renderAt(t) at 30 fps, and pipes JPEG
// screenshots into ffmpeg (H.264, yuv420p, faststart).

const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { chromium } = require('playwright-core');
const ffmpegPath = require('ffmpeg-static');

const ROOT = path.resolve(__dirname, '..', '..', '..');
const OUT = path.join(ROOT, 'docs', 'assets', 'video');
const NAMES = { p1: 'p1-mbot-sim', p3: 'p3-rx200-sim', p4: 'p4-rx200-ik-sim' };
const POSTER_AT = { p1: 0.42, p3: 0.32, p4: 0.6 };   // fraction of the run
const FPS = 30;
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json',
                '.jsonl': 'text/plain', '.urdf': 'text/xml', '.stl': 'application/octet-stream',
                '.glb': 'model/gltf-binary', '.log': 'text/plain' };

function serve() {
  const server = http.createServer((req, res) => {
    const file = path.join(ROOT, decodeURIComponent(new URL(req.url, 'http://x').pathname));
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404); res.end(); return;
    }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

(async () => {
  const run = process.argv[2];
  if (!NAMES[run]) throw new Error('usage: node render.js p1|p3|p4 [--still T]');
  const stillIdx = process.argv.indexOf('--still');
  const still = stillIdx > 0 ? Number(process.argv[stillIdx + 1]) : null;

  const server = await serve();
  const browser = await chromium.launch({
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
  page.on('console', (m) => { if (m.type() === 'error') console.error('page:', m.text()); });
  page.on('pageerror', (e) => console.error('page error:', e.message));
  await page.goto(`http://127.0.0.1:${server.address().port}/tools/sim/render/scene.html?run=${run}`);
  await page.waitForFunction('window.sceneReady === true || window.sceneError', null, { timeout: 180000 });
  const err = await page.evaluate('window.sceneError');
  if (err) throw new Error(err);
  await page.evaluate('document.fonts.ready');
  const duration = await page.evaluate('window.duration');

  fs.mkdirSync(OUT, { recursive: true });
  if (still !== null) {
    await page.evaluate((t) => window.renderAt(t), still);
    const file = path.join(process.env.STILL_DIR || OUT, `${run}-still-${still}.png`);
    await page.screenshot({ path: file });
    console.log(`${file} (run is ${duration.toFixed(1)} s)`);
  } else {
    const mp4 = path.join(OUT, `${NAMES[run]}.mp4`);
    const ff = spawn(ffmpegPath, ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', String(FPS),
      '-c:v', 'mjpeg', '-i', '-', '-c:v', 'libx264', '-preset', 'slow', '-crf', '23', '-pix_fmt', 'yuv420p',
      '-movflags', '+faststart', mp4], { stdio: ['pipe', 'inherit', 'inherit'] });
    const frames = Math.ceil(duration * FPS);
    const started = Date.now();
    for (let f = 0; f < frames; f++) {
      await page.evaluate((t) => window.renderAt(t), f / FPS);
      const jpg = await page.screenshot({ type: 'jpeg', quality: 93 });
      if (!ff.stdin.write(jpg)) await new Promise((r) => ff.stdin.once('drain', r));
      if (f % 150 === 0) console.log(`${run}: frame ${f}/${frames} (${((Date.now() - started) / 1000).toFixed(0)} s)`);
    }
    ff.stdin.end();
    await new Promise((r) => ff.on('close', r));
    await page.evaluate((t) => window.renderAt(t), duration * POSTER_AT[run]);
    await page.screenshot({ path: path.join(OUT, `${NAMES[run]}.jpg`), type: 'jpeg', quality: 86 });
    console.log(`${mp4}: ${frames} frames, ${duration.toFixed(1)} s`);
  }
  await browser.close();
  server.close();
})().catch((e) => { console.error(e); process.exit(1); });
