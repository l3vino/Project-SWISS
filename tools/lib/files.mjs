/* files.mjs — the project's files, for the tools: paths from its root, with
 * forward slashes, always in the same order. */
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const ROOT = fileURLToPath(new URL('../..', import.meta.url));

export const read = (path) => readFileSync(ROOT + path, 'utf8');

/** The files under `dir` that end in one of `ext`; those of its folders too, unless `flat`. */
export function listFiles(dir, ext, flat = false) {
  const out = [];
  for (const entry of readdirSync(ROOT + dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const path = `${dir}/${entry.name}`;
    if (!entry.isDirectory()) { if (ext.some((e) => path.endsWith(e))) out.push(path); }
    else if (!flat) out.push(...listFiles(path, ext));
  }
  return out;
}

/** The build number in js/build.js, or in the `text` of another version of it. */
export function buildNumber(text = read('js/build.js')) {
  const build = /BUILD\s*=\s*'([^']+)'/.exec(text)?.[1];
  if (!build) throw new Error('js/build.js has no BUILD');
  return build;
}
