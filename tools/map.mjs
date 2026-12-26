/* map.mjs — the map of the code: what each file is for, who uses it and what
 * to test after changing it, so that nobody has to read all of it.
 *
 *   node tools/map.mjs                       # writes docs/code-map.md, a line a file
 *   node tools/map.mjs shape.c groups.js     # prints these files' parts in full
 *
 * Made from the files themselves (lib/code.mjs): never edit the map.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { buildNumber, ROOT } from './lib/files.mjs';
import { QUICK_TESTS, readCode, unusedExports } from './lib/code.mjs';

const MAP = 'docs/code-map.md', PURPOSE = 130, USERS = 5;
const base = (path) => path.split('/').pop();
const cut = (text, max) => (text.length <= max ? text : `${text.slice(0, text.lastIndexOf(' ', max))} …`);
const some = (list, max) => (list.length <= max ? list.join(', ') : `${list.slice(0, max).join(', ')} +${list.length - max}`);

/** The file's tests, those that use it themselves first. */
const testsOf = (file) => [...file.tests].sort((a, b) => b[1] - a[1]).map(([name, direct]) => (direct ? `${name}*` : name));
const command = (name) => `node ${QUICK_TESTS.find((path) => path.includes(name === 'core' ? 'wasm/' : `/${name}-test`))}`;

function line(file) {
  const users = [...file.users].map(base);
  return `- **${file.name}** ${file.lines} · ${cut(file.purpose, PURPOSE)}${users.length ? ` ← ${some(users, USERS)}` : ''}`
    + ` [${[...file.threads].join(' ') || 'no thread'}] ${testsOf(file).join(' ') || 'no test'}`;
}

function wholeMap(code) {
  const files = [...code.files.values()], folders = Map.groupBy(files, (f) => f.folder);
  const head = `# Map of the code, build ${buildNumber()}\n\nMade by \`node tools/map.mjs\`: never edit it. ${files.length} files, ${files.reduce((n, f) => n + f.lines, 0).toLocaleString('en')} lines.\n`
    + 'Each line: file, lines · what it is for ← who uses it [the threads that load it] the quick tests that reach it (* = uses it itself).\n'
    + 'One file in full, with what to test after changing it: `node tools/map.mjs shape.c`.\n';
  return head + [...folders].map(([folder, list]) => `\n## ${folder}\n${list.map(line).join('\n')}\n`).join('');
}

function part(file, code) {
  const unused = new Set(unusedExports(code)), all = [...code.files.values(), ...code.tests];
  const inC = (u) => /\.[ch]$/.test(u.path), shared = new Set(file.shared); // a C function not exported is C's own
  const usersOf = (name) => all.filter((u) => u !== file && (file.path.endsWith('.js')
    ? u.needs.some((n) => n.path === file.path && (!n.names || n.names.includes(name)))
    : u.words.has(name) && (inC(u) || (!shared.has(name) && !u.path.endsWith('.wgsl'))))).map((u) => u.name);
  const exported = [...file.exports, ...file.shared].map((name) => `    ${name} ← ${unused.has(`${file.path}: ${name}`) ? 'nobody' : usersOf(name).join(', ') || 'its own file'}`);
  const tests = [...file.tests].sort((a, b) => b[1] - a[1]).map(([name, direct]) => `    ${command(name)}${direct ? '   (uses it itself)' : ''}`);
  return [`${file.path}   ${file.lines} lines, threads: ${[...file.threads].join(', ') || 'none'}`, `  ${file.header}`,
    `  Needs: ${[...new Set(file.needs.map((n) => base(n.path)))].join(', ') || 'nothing'}`, `  Used by: ${[...file.users].join(', ') || 'nobody'}`,
    ...(exported.length ? ['  What it gives, and to whom:', ...exported] : []),
    ...(tests.length ? ['  After a change run:', ...tests] : ['  No quick test reaches it: look at it in the app.'])].join('\n');
}

const code = readCode(), wanted = process.argv.slice(2);
if (!wanted.length) {
  const map = wholeMap(code);
  mkdirSync(`${ROOT}docs`, { recursive: true });
  writeFileSync(ROOT + MAP, map);
  console.log(`${MAP}: ${code.files.size} files on ${map.split('\n').length} lines, ${(map.length / 3600).toFixed(1)} thousand tokens`);
}
for (const name of wanted) {
  const found = [...code.files.values()].filter((f) => f.path.endsWith(name.replaceAll('\\', '/')));
  console.log(found.length ? found.map((file) => part(file, code)).join('\n\n') : `no file of the app is called ${name}`);
  if (!found.length) process.exitCode = 1;
}
