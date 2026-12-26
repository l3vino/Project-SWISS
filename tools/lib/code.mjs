/* code.mjs — the app's code as a graph: each file with what it is for, its
 * lines and exports, the files that use it, the threads that load it and the
 * quick tests that reach it. Read from the files each time, so it is never
 * out of date; map.mjs prints it, check.mjs counts with it.
 *
 * A file's purpose is the first sentence of the comment it begins with
 * ("name — purpose."). JavaScript is linked by its imports, C by the names
 * of its functions, shaders by the passes that name them.
 */
import { posix } from 'node:path';
import { listFiles, read } from './files.mjs';

/* The tests every build passes; the others in tools/ need a browser. */
export const QUICK_TESTS = ['wasm/test.mjs',
  ...['walk', 'flight', 'plane', 'autoscale', 'tunnel', 'mouth', 'grouping'].map((name) => `tools/${name}-test.mjs`)];

const PAGE = 'js/main.js', SHADERS = 'js/engine/shaders.js';

/* The areas of the app: the folder of each, its door (the one file the others
 * should use it through), files in it that are for everybody, and the files
 * elsewhere that belong to it and may reach in. */
const AREAS = [
  { folder: 'js/engine/tunnels/', door: 'tunnels.js', also: ['js/engine/passes/tunnels.js', 'js/workers/tunnels.js', 'js/workers/jobs/tunnels.js'] },
  { folder: 'js/engine/terrain/', door: 'terrain.js', also: ['js/engine/passes/terrain.js', 'js/workers/jobs/ground.js'] },
  { folder: 'js/engine/vector/', door: 'tiles.js' },
  { folder: 'js/engine/features/', door: 'tileset.js', also: ['js/engine/passes/buildings.js'] },
  { folder: 'js/engine/flight/', door: 'flight.js' },
  { folder: 'js/engine/imagery/', door: 'clipmap.js', open: ['mercator.js'] },
  { folder: 'js/adapters/', door: 'index.js', open: ['adapter.js'] },
];

/** The code without its comments; strings, templates and regular expressions stay whole. */
function withoutComments(text) {
  const token = /\/\*[\s\S]*?\*\/|\/\/[^\n]*|'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\[\s\S]|[^`\\])*`|(?<=[(,=:[!&|?{};\n]\s*)\/(?![/*])(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n])+\//g;
  return text.replace(token, (t) => (t.startsWith('/*') || t.startsWith('//') ? ' ' : t));
}

/** The first paragraph of the comment a file begins with, without its name. */
function headerOf(text) {
  const comment = /^\s*(?:\/\*([\s\S]*?)\*\/|((?:\/\/[^\n]*\n)+))/.exec(text);
  if (!comment) return '';
  const lines = (comment[1] ?? comment[2]).split('\n').map((line) => line.replace(/^\s*(?:\*|\/\/)? ?/, '').trimEnd());
  const end = lines.findIndex((line, i) => i > 0 && !line);
  return lines.slice(0, end < 0 ? undefined : end).join(' ').replace(/^\s*[\w.-]+\s+—\s+/, '').replace(/\s+/g, ' ').trim();
}

const firstSentence = (text) => /^.*?[^.\d]\.(?=\s+[A-Z`"]|$)/.exec(text)?.[0] ?? text;
const names = (list) => (list ?? '').split(',').map((n) => n.trim().split(/\s+as\s+/)[0]).filter(Boolean);
const matches = (text, pattern) => [...text.matchAll(pattern)];

/** Names declared by `export const a = 1, b = 2;` from the first one on. */
function declared(code, from) {
  const out = [];
  let depth = 0, expect = true;
  for (const [t] of code.slice(from).matchAll(/'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\[\s\S]|[^`\\])*`|[\w$]+|[^\s\w$]/g)) {
    if (depth === 0 && t === ';') break;
    if ('([{'.includes(t)) depth++; else if (')]}'.includes(t)) depth--;
    else if (depth === 0 && t === ',') { expect = true; continue; }
    if (expect && /^[A-Za-z_$]/.test(t)) out.push(t);
    expect = false;
  }
  return out;
}

function parseScript(file) {
  const { code } = file, at = (relative) => posix.join(posix.dirname(file.path), relative);
  const use = (relative, list) => file.needs.push({ path: at(relative), names: list });
  for (const [, main, all, list, from] of matches(code, /\bimport\s+(?:([\w$]+)\s*,?\s*)?(?:\*\s+as\s+([\w$]+)|\{([^}]*)\})?\s*from\s*['"](\.[^'"]+)['"]/g)) {
    use(from, all ? matches(code, new RegExp(`\\b${all}\\.([\\w$]+)`, 'g')).map((m) => m[1]) : [...names(list), ...(main ? ['default'] : [])]);
  }
  for (const [, list, from] of matches(code, /\bexport\s+(?:\*|\{([^}]*)\})\s*from\s*['"](\.[^'"]+)['"]/g)) use(from, list ? names(list) : null);
  for (const [, from] of matches(code, /\bimport\(\s*(?:new URL\(\s*)?['"](\.[^'"]+)['"]/g)) use(from, null);
  file.starts = matches(code, /(?<!import\(\s*)new URL\(\s*['"](\.[^'"]+\.js)['"]\s*,\s*import\.meta\.url/g).map((m) => at(m[1]));
  for (const m of matches(code, /\bexport\s+(?:async\s+)?(?:function\*?|class)\s+([\w$]+)/g)) file.exports.push(m[1]);
  for (const m of matches(code, /\bexport\s+(?:const|let|var)\s+(?=[\w$])/g)) file.exports.push(...declared(code, m.index + m[0].length));
  for (const [, list] of matches(code, /\bexport\s*\{([^}]*)\}(?!\s*from)/g)) file.exports.push(...names(list));
}

function parseC(file) {
  for (const [, exported, name] of matches(file.code, /^(?!static|INLINE|typedef|return|else)(EXPORT\s+)?(?:[\w]+[\s*]+)+(\w+)\s*\([^;{)]*\)\s*\{/gm)) {
    (exported ? file.exports : file.shared).push(name);
  }
  for (const [, from] of matches(file.code, /#include\s+"([^"]+)"/g)) file.needs.push({ path: posix.join(posix.dirname(file.path), from), names: null });
}

function parse(path) {
  const text = read(path), header = headerOf(text), code = withoutComments(text);
  const file = { path, name: posix.basename(path), folder: posix.dirname(path), lines: text.split('\n').length, header, purpose: firstSentence(header),
    code, words: new Set(code.match(/[A-Za-z_$][\w$]*/g)), exports: [], shared: [], needs: [], starts: [],
    users: new Set(), threads: new Set(), tests: new Map() };
  if (/\.m?js$/.test(path)) parseScript(file); else if (/\.[ch]$/.test(path)) parseC(file);
  return file;
}

/** Every file reached from `file` by what it needs. */
function reach(file, files, seen = new Set()) {
  for (const { path } of file.needs) if (files.has(path) && !seen.has(path)) { seen.add(path); reach(files.get(path), files, seen); }
  return seen;
}

/** The app's files by path, linked, and the quick tests. */
export function readCode() {
  const files = new Map([...listFiles('js', ['.js', '.wgsl']), ...listFiles('wasm/src', ['.c', '.h'])].map((path) => [path, parse(path)]));
  const tests = QUICK_TESTS.map(parse), all = [...files.values()], scripts = all.filter((f) => f.path.endsWith('.js'));
  for (const file of all) for (const { path } of file.needs) files.get(path)?.users.add(file.path);
  // C and shaders have no imports: by the names of their functions, and by their own names.
  const uses = (user, file) => (file.path.endsWith('.wgsl')
    ? user.needs.some((n) => n.path === SHADERS) && new RegExp(`['"/]${file.name.replace('.wgsl', '')}(?:\\.wgsl)?['"]`).test(user.code)
    : file.exports.some((name) => user.words.has(name)));
  const native = all.filter((f) => !f.path.endsWith('.js'));
  for (const file of native) {
    for (const user of scripts) if (uses(user, file)) file.users.add(user.path);
    for (const user of native) if (user !== file && user.path.endsWith('.c') && file.shared.some((name) => user.words.has(name))) file.users.add(user.path);
  }
  for (const entry of new Set([PAGE, ...scripts.flatMap((f) => f.starts)])) {
    const thread = entry === PAGE ? 'page' : posix.basename(entry, '.js');
    for (const path of [entry, ...reach(files.get(entry), files)]) files.get(path).threads.add(thread);
  }
  for (const test of tests) {
    const name = test.path === 'wasm/test.mjs' ? 'core' : test.name.replace('-test.mjs', '');
    const direct = new Set(test.needs.map((n) => n.path)), through = reach(test, files);
    for (const path of test.starts) if (files.has(path)) { direct.add(path); through.add(path); reach(files.get(path), files, through); }
    for (const path of through) files.get(path).tests.set(name, direct.has(path));
    for (const file of native) if (uses(test, file)) file.tests.set(name, true);
  }
  for (let known = -1, now = 0; now !== known;) { // C is used by C that is used by JavaScript
    known = now; now = 0;
    for (const file of native) {
      for (const user of file.users) {
        for (const thread of files.get(user).threads) file.threads.add(thread);
        for (const [name] of files.get(user).tests) if (!file.tests.has(name)) file.tests.set(name, false);
      }
      now += file.threads.size + file.tests.size;
    }
  }
  return { files, tests };
}

/** Exports no other file of the app nor a test imports, as "path: name". */
export function unusedExports({ files, tests }) {
  const used = new Map([...files.keys()].map((path) => [path, new Set()])), whole = new Set();
  for (const user of [...files.values(), ...tests]) for (const { path, names: list } of user.needs) {
    if (!list) whole.add(path); else for (const name of list) used.get(path)?.add(name);
  }
  const users = [...files.values()].filter((f) => f.path.endsWith('.js')).concat(tests);
  return [...files.values()].filter((f) => !f.path.endsWith('.h') && !whole.has(f.path)).flatMap((f) => f.exports
    .filter((name) => (f.path.endsWith('.c') ? !users.some((u) => u.words.has(name)) : !used.get(f.path).has(name)))
    .map((name) => `${f.path}: ${name}`));
}

/** Exports nothing uses, not even their own file: code that can go. */
export function deadExports(code) {
  const native = [...code.files.values()].filter((f) => /\.[ch]$/.test(f.path)).map((f) => f.code).join('\n');
  return unusedExports(code).filter((entry) => {
    const [path, name] = entry.split(': ');
    return (path.endsWith('.c') ? native : code.files.get(path).code).split(new RegExp(`\\b${name}\\b`)).length <= 2;
  });
}

/** Uses of an area's files from outside it that go past its door, as "user > file". */
export function pastDoors({ files }) {
  return AREAS.flatMap(({ folder, door, open = [], also = [] }) => [...files.values()]
    .filter((file) => file.path.startsWith(folder) && file.name !== door && !open.includes(file.name))
    .flatMap((file) => [...file.users].filter((user) => !user.startsWith(folder) && !also.includes(user)).map((user) => `${user} > ${file.path}`))).sort();
}
