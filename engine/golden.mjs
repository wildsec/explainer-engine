// Golden-frame check: proves that an engine, browser or dependency change did not change how a film looks.
//   node engine/golden.mjs <project dir> [--update] [--times 1,5.5,12]
// --update (or no golden.json yet) renders exact PNG frames and stores their md5 in <project>/golden.json.
// Without it, the same frames are rendered again and compared byte for byte. Rendering is deterministic on one
// machine, so any mismatch means the look changed: inspect the frames in <project>/out/ before accepting it.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = k => { const i = args.indexOf('--' + k); return i >= 0 ? args[i + 1] : undefined; };
const proj = path.resolve(args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--times') || '.');
const gfile = path.join(proj, 'golden.json');
const chrome = process.env.CHROME || '/usr/bin/chromium';
const browser = execFileSync(chrome, ['--version']).toString().trim();
const engine = (() => { try { return execFileSync('git', ['-C', here, 'rev-parse', '--short', 'HEAD']).toString().trim(); } catch { return 'unknown'; } })();
const old = existsSync(gfile) ? JSON.parse(readFileSync(gfile, 'utf8')) : null;
const update = args.includes('--update') || !old;

let times = opt('times')?.split(',').map(Number) || old?.frames.map(f => f.t);
if (!times) {                                    // default: 8 moments spread over the film (needs out/timing.json)
  const total = JSON.parse(readFileSync(path.join(proj, 'out/timing.json'), 'utf8')).total;
  times = Array.from({ length: 8 }, (_, i) => +((i + .5) * total / 8).toFixed(2));
}
const name = path.basename(proj);
execFileSync('node', [path.join(here, 'render.mjs'), proj, '--frames', times.join(','), '--name', name], { stdio: ['ignore', 'ignore', 'inherit'] });
const frames = times.map(t => {
  const buf = readFileSync(path.join(proj, 'out', `${name}-f${t.toFixed(2)}.png`));
  return { t, md5: createHash('md5').update(buf).digest('hex') };
});

if (update) {
  writeFileSync(gfile, JSON.stringify({ browser, engine, frames }, null, 1) + '\n');
  console.log(`golden.json written: ${frames.length} frames (${browser}, engine ${engine})`);
} else {
  const bad = frames.filter((f, i) => f.md5 !== old.frames[i].md5);
  if (old.browser !== browser) console.log(`note: browser changed: ${old.browser} -> ${browser}`);
  if (bad.length) {
    console.error(`LOOK CHANGED at t = ${bad.map(f => f.t).join(', ')} (frames in ${path.join(proj, 'out')})`);
    process.exit(1);
  }
  console.log(`golden OK: ${frames.length} frames identical`);
}
