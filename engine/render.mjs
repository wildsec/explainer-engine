// explainer-engine renderer: <project>/film.html → <project>/out/<name>.mp4 (1080×1920, narration muxed in).
//   node engine/render.mjs <project dir> [--stills] [--cover <s>] [--frames <s,s,…>] [--fps 30] [--blur 6]
//                          [--from s] [--to s] [--look terminal] [--name x] [--workers 6] [--mount name=dir]
// The film must expose window.seek(t), window.DURATION and set window.READY. Each output frame averages
// <blur> sub-frames over a 180° shutter (real motion blur); --blur 1 for fast drafts.
// A project can live anywhere: the film's folder is served at /, the engine at /engine/ and /node_modules/.
// Extra folders can be mounted at /<name>/ (shared kits): `"mounts": {"kit": "../kit"}` in script.json (paths relative
// to the project) or --mount kit=/path. Frames are independent, so the final render runs on --workers pages in parallel.
// puppeteer-core from this repo's node_modules (./setup.sh), system Chromium (CHROME=/path to override).
import { createRequire } from 'node:module';
import { readFileSync, existsSync, mkdirSync, statSync, writeFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { spawn, execFileSync } from 'node:child_process';
import http from 'node:http';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const engineRoot = path.resolve(here, '..');                      // repo root (engine/, node_modules/)
const require = createRequire(path.join(engineRoot, 'package.json'));
const puppeteer = require('puppeteer-core');
const args = process.argv.slice(2);
const VALUED = new Set(['cover', 'frames', 'fps', 'blur', 'from', 'to', 'look', 'name', 'workers', 'mount']);
const opt = (k, d) => { const i = args.indexOf('--' + k); return i >= 0 ? args[i + 1] : d; };
const proj = path.resolve(args.find((a, i) => !a.startsWith('--') && !(args[i - 1]?.startsWith('--') && VALUED.has(args[i - 1].slice(2)))) || '.');
if (!existsSync(path.join(proj, 'film.html'))) { console.error(`no film.html in ${proj}`); process.exit(1); }
const FPS = +opt('fps', 30), K = +opt('blur', 6), look = opt('look', ''), name = opt('name', path.basename(proj) + (look ? '-' + look : ''));
const out = path.join(proj, 'out'); mkdirSync(out, { recursive: true });

// HTTP mounts: /engine/* and /node_modules/* from the engine, /<name>/* from mounted kits, everything else from the project.
const mounts = { engine: path.join(engineRoot, 'engine'), node_modules: path.join(engineRoot, 'node_modules') };
const spec = existsSync(path.join(proj, 'script.json')) ? JSON.parse(readFileSync(path.join(proj, 'script.json'), 'utf8')) : {};
for (const [k, v] of Object.entries(spec.mounts || {})) mounts[k] = path.resolve(proj, v);
args.forEach((a, i) => { if (a === '--mount') { const [k, v] = args[i + 1].split('='); mounts[k] = path.resolve(v); } });
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.wav': 'audio/wav' };
const resolve = p => {
  const seg = p.split('/')[1];
  const [base, rest] = mounts[seg] ? [mounts[seg], p.slice(seg.length + 1)] : [proj, p];
  const f = path.join(base, rest), rel = path.relative(base, f);
  return rel.startsWith('..') || path.isAbsolute(rel) ? null : f;           // never serve outside the mount
};
const server = http.createServer((req, res) => {
  const f = resolve(decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (!f || !existsSync(f) || !statSync(f).isFile()) { res.writeHead(404).end(); return; }
  res.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream' }).end(readFileSync(f));
});
await new Promise(r => server.listen(0, '127.0.0.1', r));                   // local only
const url = `http://127.0.0.1:${server.address().port}/film.html${look ? '?look=' + look : ''}`;

let failed = '';
const launch = () => puppeteer.launch({ executablePath: process.env.CHROME || '/usr/bin/chromium',
  args: ['--no-sandbox', '--hide-scrollbars', '--font-render-hinting=none', '--force-color-profile=srgb', '--enable-unsafe-swiftshader'] });
const browsers = [await launch()];               // one browser per worker: Chromium does not screenshot background tabs
async function openPage(browser) {
  const page = await browser.newPage();
  page.on('pageerror', e => { failed ||= e.message; console.error('pageerror:', e.message); });
  await page.setViewport({ width: 1080, height: 1920 });
  await page.goto(url, { waitUntil: 'load' });
  await page.waitForFunction('window.READY === true', { timeout: 30000 });
  await page.evaluate(() => document.fonts.ready);                           // no layout before the fonts are in
  return page;
}
const check = () => { if (failed) throw new Error('film threw an error: ' + failed); };
const seek = (page, t) => page.evaluate(t => window.seek(t), t);
const page = await openPage(browsers[0]);
const dur = await page.evaluate('window.DURATION');
const from = +opt('from', 0), to = Math.min(+opt('to', dur), dur);
const run = argv => new Promise((ok, no) => spawn('ffmpeg', ['-v', 'error', '-y', ...argv], { stdio: 'inherit' })
  .on('close', c => c === 0 ? ok() : no(new Error(`ffmpeg exited with ${c}`))));
const pipeTo = argv => {
  const ff = spawn('ffmpeg', ['-v', 'error', '-y', '-f', 'image2pipe', ...argv], { stdio: ['pipe', 'inherit', 'inherit'] });
  ff.closed = new Promise((ok, no) => ff.on('close', c => c === 0 ? ok() : no(new Error(`ffmpeg exited with ${c}`))));
  return ff;
};
const write = async (ff, buf) => { if (!ff.stdin.write(buf)) await new Promise(r => ff.stdin.once('drain', r)); };
const done = ff => { ff.stdin.end(); return ff.closed; };

try {
  if (opt('cover')) {                                // one PNG still at time <s> (platform cover)
    await seek(page, +opt('cover')); check();
    await page.screenshot({ path: path.join(out, name + '-cover.png'), type: 'png' });
    console.log('cover', path.join(out, name + '-cover.png'));
  } else if (opt('frames')) {                        // exact PNG frames at given times (golden-frame checks)
    for (const t of opt('frames').split(',').map(Number)) {
      await seek(page, t); check();
      const f = path.join(out, `${name}-f${t.toFixed(2)}.png`);
      await page.screenshot({ path: f, type: 'png' });
      console.log('frame', f);
    }
  } else if (args.includes('--stills')) {           // review sheet: 24 moments on one image
    const n = 24, ts = Array.from({ length: n }, (_, i) => +(from + (i + .5) * (to - from) / n).toFixed(2));
    const ff = pipeTo(['-c:v', 'mjpeg', '-i', '-', '-vf', 'scale=270:480,tile=8x3', '-frames:v', '1', path.join(out, name + '-sheet.jpg')]);
    for (const t of ts) { await seek(page, t); check(); await write(ff, await page.screenshot({ type: 'jpeg', quality: 80 })); }
    await done(ff); console.log('sheet', path.join(out, name + '-sheet.jpg'), '\n', ts.join(' '));
  } else {
    // Frames are a pure function of t, so worker browsers render them in parallel (frame i on worker i % W) while one
    // encoder takes them in order: the output is bit-identical to a serial render, only faster.
    const n = Math.round((to - from) * FPS), shutter = .5 / FPS, t0 = Date.now();
    const W = Math.max(1, Math.min(+opt('workers', 6), n));
    browsers.push(...await Promise.all(Array.from({ length: W - 1 }, launch)));
    const pages = [page, ...await Promise.all(browsers.slice(1).map(openPage))];
    const silent = path.join(out, name + '.silent.mp4');
    const ff = pipeTo(['-framerate', String(FPS * K), '-c:v', 'mjpeg', '-i', '-',
      '-vf', (K > 1 ? `tmix=frames=${K},select='not(mod(n+1\\,${K}))',` : '') + `setpts=N/(${FPS}*TB)`, '-r', String(FPS),
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '18', '-preset', 'medium', silent]);
    const ready = new Map(), waiters = new Map();
    let next = 0;                                                     // next frame the encoder needs
    const handOver = (i, shots) => { ready.set(i, shots); waiters.get(i)?.(); };
    const wait = i => ready.has(i) ? null : new Promise(r => waiters.set(i, r));
    const slack = async i => { while (i - next > 2 * W) await new Promise(r => setTimeout(r, 5)); };  // bounded memory
    const workers = pages.map(async (pg, w) => {
      for (let i = w; i < n; i += W) {
        await slack(i);
        const shots = [];
        for (let k = 0; k < K; k++) {
          const t = from + i / FPS + (K > 1 ? (k / (K - 1) - .5) * shutter : 0);
          await seek(pg, Math.max(0, t)); check();
          shots.push(await pg.screenshot({ type: 'jpeg', quality: 92 }));
        }
        handOver(i, shots);
      }
    });
    const writer = (async () => {
      for (; next < n; next++) {
        await wait(next);
        for (const buf of ready.get(next)) await write(ff, buf);
        ready.delete(next); waiters.delete(next);
        if (next % 150 === 0) console.log(`frame ${next}/${n}  ${((Date.now() - t0) / 1000).toFixed(0)}s`);
      }
    })();
    await Promise.all([...workers, writer]);
    await done(ff);
    const wav = path.join(out, 'narration.wav'), mp4 = path.join(out, name + '.mp4');
    await run(existsSync(wav)
      ? ['-i', silent, '-ss', String(from), '-t', String(to - from), '-i', wav, '-map', '0:v', '-map', '1:a', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-shortest', '-movflags', '+faststart', mp4]
      : ['-i', silent, '-c', 'copy', '-movflags', '+faststart', mp4]);
    unlinkSync(silent);
    // verify: the file plays, has the expected length, and has audio when there is narration
    const probe = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type', '-of', 'json', mp4]).toString();
    const p = JSON.parse(probe), len = +p.format.duration, audio = p.streams.some(s => s.codec_type === 'audio');
    if (Math.abs(len - (to - from)) > .2 || (existsSync(wav) && !audio)) throw new Error(`bad output: ${len.toFixed(2)} s, audio ${audio}`);
    console.log('video', mp4, `${len.toFixed(2)} s, ${W} workers, ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  }
} catch (e) {
  console.error(e.message); process.exitCode = 1;
}
await Promise.all(browsers.map(b => b.close())); server.close();
