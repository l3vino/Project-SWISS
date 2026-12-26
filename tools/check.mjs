/* check.mjs — may this state be published? The quick tests side by side, a
 * line each, only what failed in full (all they print: .scratch/check/);
 * then the numbers that may only get better, against tools/limits.json.
 *
 *   node tools/check.mjs                      # exits 1 if a test fails or a number got worse
 *   node tools/check.mjs tools/walk-test.mjs  # these tests only
 *   node tools/check.mjs --tighten            # what got better becomes the new limit (ship.mjs does this)
 *   node tools/check.mjs --accept             # so does what got worse: say why in the commit
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { read, ROOT } from './lib/files.mjs';
import { deadExports, pastDoors, QUICK_TESTS, readCode, unusedExports } from './lib/code.mjs';

const LOGS = '.scratch/check/', LIMITS = 'tools/limits.json';
const BIG = 800; // lines: a file one can still read in one go
const FIRST_NOTES = ['CLAUDE.md', 'docs/next-chat.md', 'docs/roadmap.md']; // not in the repository
const SHOWN = 12;

const seconds = (ms) => `${(ms / 1000).toFixed(1)} s`;
const named = (path) => (path === 'wasm/test.mjs' ? 'core' : path.split('/').pop().replace(/(-test)?\.mjs$/, ''));

/** One test in a process of its own; its line is printed when it is done. */
function runTest(path) {
  return new Promise((done) => {
    const start = performance.now(), child = spawn(process.execPath, [path], { cwd: ROOT });
    let out = '';
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', (text) => { out += text; });
    child.on('close', (code) => {
      const log = `${LOGS}${named(path)}.txt`, lines = out.trimEnd().split('\n');
      writeFileSync(ROOT + log, out);
      console.log(`${code ? 'FAIL ' : 'ok   '} ${named(path).padEnd(10)} ${seconds(performance.now() - start).padStart(7)}${code ? `   all of it: ${log}` : ''}`);
      if (code) {
        const wrong = lines.filter((line) => /\b(fail(ed|s)?|error|wrong|not ok)\b|✗|✘/i.test(line));
        console.log((wrong.length ? wrong.slice(0, SHOWN) : lines.slice(-SHOWN)).map((line) => `        ${line}`).join('\n'));
      }
      done(code === 0);
    });
  });
}

/** What may only get better: lists that may only lose entries, numbers that may only fall. */
function measure() {
  const code = readCode(), dead = deadExports(code);
  const numbers = {
    [`files over ${BIG} lines`]: [...code.files.values()].filter((f) => f.lines > BIG).map((f) => f.path),
    'uses past an area\'s door': pastDoors(code),
    'code nothing uses': dead,
    'exports only their own file uses': unusedExports(code).filter((name) => !dead.includes(name)),
  };
  if (FIRST_NOTES.every((path) => existsSync(ROOT + path))) {
    numbers['tokens of notes a new chat reads first'] = Math.round(FIRST_NOTES.reduce((n, path) => n + read(path).length, 0) / 360) * 100;
  }
  return numbers;
}

function checkLimits({ tighten, accept }) {
  const limits = existsSync(ROOT + LIMITS) ? JSON.parse(read(LIMITS)) : {}, now = measure();
  let well = true;
  for (const [what, value] of Object.entries(now)) {
    const limit = limits[what] ?? value, list = Array.isArray(value), count = (v) => (list ? v.length : v);
    const worse = list ? value.filter((entry) => !limit.includes(entry)) : value > limit ? [`${value}, ${limit} allowed`] : [];
    const better = list ? limit.some((entry) => !value.includes(entry)) : value < limit;
    if (worse.length && !accept) well = false;
    console.log(`${worse.length ? 'WORSE' : better ? 'better' : 'ok   '} ${what}: ${count(value)}${better ? `, ${count(limit)} before` : ''}${worse.length ? `\n        ${worse.slice(0, SHOWN).join('\n        ')}` : ''}`);
    if (accept || !(what in limits)) limits[what] = value;
    else if (tighten) limits[what] = list ? limit.filter((entry) => value.includes(entry)) : Math.min(value, limit);
  }
  if (accept || tighten) writeFileSync(ROOT + LIMITS, `${JSON.stringify(limits, null, 1)}\n`);
  return well;
}

const args = process.argv.slice(2), only = args.filter((arg) => !arg.startsWith('--')), start = performance.now();
mkdirSync(ROOT + LOGS, { recursive: true });
const passed = await Promise.all((only.length ? only : QUICK_TESTS).map(runTest));
console.log(`${passed.filter(Boolean).length} of ${passed.length} tests pass, ${seconds(performance.now() - start)}`);
const within = only.length > 0 || checkLimits({ tighten: args.includes('--tighten'), accept: args.includes('--accept') });
if (!within) console.log('A number got worse: better to mend it; if it has to be, node tools/check.mjs --accept, and why in the commit.');
process.exitCode = passed.every(Boolean) && within ? 0 : 1;
