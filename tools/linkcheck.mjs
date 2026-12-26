/* linkcheck.mjs — every module under js/ imported in Node (5.19a): one that imports a name another no longer
 * exports fails to link (a SyntaxError), and the thread it runs on never starts (in the browser: "could not start:
 * its script failed to load"). What a module does when it runs needs the browser, and its errors are not counted.
 * Usage: node tools/linkcheck.mjs   (wasm/test.mjs runs it)
 */
import { pathToFileURL } from 'node:url';
import { listFiles, ROOT } from './lib/files.mjs';

const files = listFiles('js', ['.js']);
// Thread modules talk to `self` as they load.
globalThis.self ??= globalThis;
globalThis.postMessage ??= () => {};
const broken = [];
for (const file of files) {
  try {
    await import(pathToFileURL(ROOT + file).href);
  } catch (err) {
    if (err instanceof SyntaxError || /does not provide an export|ERR_MODULE_NOT_FOUND|Cannot find module/.test(String(err?.message))) {
      broken.push(`${file}: ${err.message}`);
    }
  }
}
console.log(broken.length ? `${broken.length} of ${files.length} modules do not link:\n${broken.join('\n')}` : `all ${files.length} modules link`);
process.exit(broken.length ? 1 : 0);
