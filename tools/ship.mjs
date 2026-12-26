/* ship.mjs — publishes this folder: all that lies between "it works here"
 * and "the live site runs it", stopping at the first thing that is wrong.
 *
 *   node tools/ship.mjs message.txt --dry    # everything but the commit and the push
 *   node tools/ship.mjs message.txt          # the commit's message is in the file
 *
 * In this order: the branch, and what would be sent; a new build number if
 * the app itself changed; files.json (manifest.mjs); a search of what is
 * sent for personal details, because the repository is public; check.mjs; the
 * commit; `git push origin main`, again while the network is away; then the
 * live site, until it serves these very files. Run again after a push that
 * failed, it sends the commit that is waiting.
 *
 * The words to look for are in docs/private-words.txt, a line each, which
 * git ignores; addresses and user folders of any kind are found without it.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { buildNumber, read, ROOT } from './lib/files.mjs';

const LIVE = 'https://l3vino.github.io/Project-SWISS/', WORDS = 'docs/private-words.txt';
const SENT = /^(js|css|wasm|vendor|tools)\/|^(index\.html|files\.json|\.gitignore|\.gitattributes)$/;
const APP = /^(js|css|vendor)\/|^index\.html$|^wasm\/[^/]+\.wasm$/;
const PERSONAL = [/[\w.+-]+@(?!anthropic\.com|users\.noreply\.github\.com)[\w-]+\.[a-z]{2,}/gi, /[a-z]:[\\/]+users[\\/]+[\w.-]+/gi, /\/(?:home|users)\/[\w.-]+/gi];
const NO_NETWORK = /could not resolve|timed out|connection (?:reset|refused|closed)|network is unreachable|temporary failure/i;
const PUSH_TRIES = 6, PUSH_WAIT = 20_000, LIVE_TRIES = 60, LIVE_WAIT = 10_000;

const git = (...args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 28 });
const step = (text) => console.log(`- ${text}`);
function stop(why) { console.error(`STOPPED: ${why}`); process.exit(1); }
function run(script, ...args) {
  if (spawnSync(process.execPath, [script, ...args], { cwd: ROOT, stdio: 'inherit' }).status !== 0) stop(`${script} is not content`);
}

/** What differs from the last commit: [{ path, isNew, gone }]. */
const changes = () => git('status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames').split('\0').filter(Boolean)
  .map((entry) => ({ path: entry.slice(3), isNew: entry.startsWith('??'), gone: entry.slice(0, 2).includes('D') }));

/** The lines a change adds; a binary file is one line. */
function added({ path, isNew, gone }) {
  if (gone) return [];
  if (path.endsWith('.wasm')) return [readFileSync(ROOT + path, 'latin1')];
  if (isNew) return read(path).split('\n');
  return git('diff', 'HEAD', '-U0', '--no-color', '--no-ext-diff', '--', path).split('\n').filter((line) => /^\+(?!\+\+ )/.test(line)).map((line) => line.slice(1));
}

function personalDetails(sent, message) {
  if (!existsSync(ROOT + WORDS)) stop(`${WORDS} is missing: the words to look for, a line each`);
  const words = read(WORDS).split(/\r?\n/).map((word) => word.trim()).filter((word) => word && !word.startsWith('#'));
  const patterns = [...PERSONAL, ...words.map((word) => new RegExp(`(?<!\\p{L})${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?!\\p{L})`, 'giu'))];
  return [{ path: 'the message', lines: message.split('\n') }, ...sent.map((change) => ({ path: change.path, lines: [change.path, ...added(change)] }))]
    .flatMap(({ path, lines }) => lines.flatMap((line) => patterns.flatMap((pattern) => [...line.matchAll(pattern)].map((m) => `${path}: "${m[0]}" in: ${line.trim().slice(0, 120)}`))));
}

async function push() {
  for (let tries = 1; ; tries++) {
    const { status, stderr } = spawnSync('git', ['push', 'origin', 'main'], { cwd: ROOT, encoding: 'utf8' });
    if (status === 0) return;
    if (!NO_NETWORK.test(stderr) || tries === PUSH_TRIES) stop(`the push failed; the commit is made, run this again to send it\n${stderr}`);
    step(`no network, again in ${PUSH_WAIT / 1000} s (${tries + 1} of ${PUSH_TRIES})`);
    await sleep(PUSH_WAIT);
  }
}

/** Waits until the live site serves `paths` as the last commit has them. */
async function live(paths) {
  const waiting = new Set(paths);
  for (let tries = 0; tries < LIVE_TRIES && waiting.size; tries++) {
    if (tries) await sleep(LIVE_WAIT);
    for (const path of waiting) {
      const answer = await fetch(`${LIVE}${path}?${Date.now()}`, { cache: 'no-store' }).catch(() => null);
      const here = execFileSync('git', ['show', `HEAD:${path}`], { cwd: ROOT, maxBuffer: 1 << 28 });
      if (!answer?.ok || !here.equals(Buffer.from(await answer.arrayBuffer()))) break; // the site changes as a whole: ask again later
      waiting.delete(path);
    }
  }
  if (waiting.size) stop(`pushed, but the live site does not serve ${[...waiting].slice(0, 5).join(', ')} yet`);
}

const start = Date.now(), dry = process.argv.includes('--dry'), messageFile = process.argv.slice(2).find((arg) => !arg.startsWith('--'));
if (git('branch', '--show-current').trim() !== 'main') stop('this is not the branch main');
let sent = changes();
if (sent.length) {
  if (!messageFile || !existsSync(messageFile)) stop('the commit needs a message: node tools/ship.mjs message.txt');
  const message = readFileSync(messageFile, 'utf8');
  const strange = sent.filter(({ path }) => !SENT.test(path));
  if (strange.length) stop(`these do not belong in the repository: ${strange.map((c) => c.path).join(', ')}`);
  const before = buildNumber(git('show', 'HEAD:js/build.js')), appChanged = sent.some(({ path }) => APP.test(path));
  if (appChanged && buildNumber() === before) stop(`the app changed, its build number did not: raise BUILD ${before} in js/build.js`);
  if (sent.some((c) => /^wasm\/src\//.test(c.path)) && !sent.some((c) => c.path === 'wasm/core.wasm')) step('wasm/src changed, wasm/core.wasm did not: is it built? (bash wasm/build.sh)');
  run('tools/manifest.mjs');
  const found = personalDetails(sent = changes(), message);
  if (found.length) stop(`personal details in what would be sent:\n  ${found.slice(0, 20).join('\n  ')}`);
  run('tools/check.mjs', ...(dry ? [] : ['--tighten']));
  sent = changes(); // the limits may have followed
  step(`no personal details; ${sent.length} files: ${sent.map((c) => (c.isNew ? '+' : c.gone ? '-' : '') + c.path).join(', ')}`);
  if (dry) { step(`dry run: nothing sent. "${message.split('\n')[0].slice(0, 100)}"`); process.exit(0); }
  git('add', '--', ...sent.map((c) => c.path));
  git('commit', '-F', messageFile);
} else if (!Number(git('rev-list', '--count', 'origin/main..HEAD'))) stop('nothing to send');
const paths = git('diff', '--name-only', '--diff-filter=d', 'origin/main', 'HEAD').split('\n').filter((path) => APP.test(path) || path === 'files.json');
if (dry) { step('dry run: a commit is waiting to be pushed'); process.exit(0); }
await push();
step(`pushed ${git('log', '-1', '--format=%h %s').trim().slice(0, 90)}`);
if (paths.length) { await live(paths); step(`the live site serves build ${buildNumber()}, ${paths.length} changed files compared: ${LIVE}`); }
step(`done in ${Math.round((Date.now() - start) / 1000)} s`);
