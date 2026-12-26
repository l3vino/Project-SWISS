/* test.mjs — checks the native core against double-precision references.
 *
 *   node wasm/test.mjs
 *
 * Builds a synthetic quantized-mesh tile, decodes it, and compares every
 * vertex against the same computation done in JavaScript doubles. Then builds
 * the ground index over an irregular tile and checks every lookup against a
 * brute-force search over all of its triangles. Then places and packs a
 * building mesh the way 3D Tiles content arrives, against a double-precision
 * reference, and checks that hidden buildings' triangles are dropped; then
 * collision, wall facings, building measures and cable cars (a mock one and
 * a real tile), and vector tiles of roads and rails (a stand-in and a real
 * one). Last, two pure JavaScript parts the decode threads run: tileset
 * files as indexes, and what a service's answer means.
 */
import fs from 'fs';
import { geodeticToEcef } from '../js/core/math.js';

const mod = new WebAssembly.Module(fs.readFileSync(new URL('./core.wasm', import.meta.url)));
const ex = new WebAssembly.Instance(mod, {}).exports;
ex.arena_init();
console.log('selftest', ex.core_selftest(), '| result size', ex.qm_result_size(), '| stride', ex.qm_vertex_stride());

/* ---- 1. trig kernels against the reference ---- */
let maxSin = 0, maxCos = 0, maxAtan = 0;
for (let i = 0; i <= 200000; i++) {
  const x = -Math.PI + (2 * Math.PI * i) / 200000;
  maxSin = Math.max(maxSin, Math.abs(ex.math_sin(x) - Math.sin(x)));
  maxCos = Math.max(maxCos, Math.abs(ex.math_cos(x) - Math.cos(x)));
  if (i) maxAtan = Math.max(maxAtan, Math.abs(ex.math_atan2(7 * Math.sin(x), 7 * Math.cos(x)) - Math.atan2(7 * Math.sin(x), 7 * Math.cos(x))));
}
for (const [y, x] of [[0, 0], [0, 1], [0, -1], [2, 0], [-2, 0]]) maxAtan = Math.max(maxAtan, Math.abs(ex.math_atan2(y, x) - Math.atan2(y, x)));
console.log('max |sin err|', maxSin.toExponential(2), ' max |cos err|', maxCos.toExponential(2), ' max |atan2 err|', maxAtan.toExponential(2));
if (maxAtan > 1e-15) { console.log('WRONG: atan2'); process.exitCode = 1; }

/* ---- 2. build a synthetic quantized-mesh tile ---- */
const N = 5;                                   // N x N vertex grid
const west = 8.6132812500, south = 46.0664062500;
const east = 8.7890625000, north = 46.2421875000;
const minH = 200, maxH = 2400;
const QMAX = 32767;

const uq = [], vq = [], hq = [];
for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
  uq.push(Math.round((i / (N - 1)) * QMAX));
  vq.push(Math.round((j / (N - 1)) * QMAX));
  hq.push(Math.round(((i * 7 + j * 13) % 11 / 10) * QMAX));
}
// Counter-clockwise seen from above, as real tiles are wound.
const tris = [];
for (let j = 0; j < N - 1; j++) for (let i = 0; i < N - 1; i++) {
  const a = j * N + i, b = a + 1, c = a + N, d = c + 1;
  tris.push(a, b, c, b, d, c);
}
const centre = geodeticToEcef((west + east) / 2, (south + north) / 2, (minH + maxH) / 2);

const zig = (arr) => { let prev = 0; return arr.map(v => { const d = v - prev; prev = v; return ((d << 1) ^ (d >> 31)) & 0xffff; }); };
const highWater = (idx) => { let hi = 0; return idx.map(v => { const code = hi - v; if (code === 0) hi++; return code; }); };

const edges = {
  west:  [...uq.keys()].filter(k => uq[k] === 0),
  south: [...uq.keys()].filter(k => vq[k] === 0),
  east:  [...uq.keys()].filter(k => uq[k] === QMAX),
  north: [...uq.keys()].filter(k => vq[k] === QMAX),
};

/* Optional extensions, appended the way a server does: oct normals as bytes
 * (a fixed, recognisable direction per vertex) and a metadata JSON. */
const serverOct = uq.map((_, k) => [(k * 37 + 11) % 256, (k * 91 + 200) % 256]);
const metadataJson = JSON.stringify({ available: [[{ startX: 1, startY: 2, endX: 3, endY: 4 }]] });

function encodeTile({ normals = false, metadata = false } = {}) {
  const size = 88 + 4 + N * N * 6 + 4 + tris.length * 2
    + Object.values(edges).reduce((s, e) => s + 4 + e.length * 2, 0)
    + (normals ? 5 + N * N * 2 : 0) + (metadata ? 5 + 4 + metadataJson.length : 0);
  const buf = new ArrayBuffer(size + 8);
  const dv = new DataView(buf);
  let o = 0;
  const f64 = v => { dv.setFloat64(o, v, true); o += 8; };
  const f32 = v => { dv.setFloat32(o, v, true); o += 4; };
  const u32 = v => { dv.setUint32(o, v, true); o += 4; };
  const u16 = v => { dv.setUint16(o, v, true); o += 2; };
  const u8 = v => { dv.setUint8(o, v); o += 1; };

  f64(centre[0]); f64(centre[1]); f64(centre[2]);      // centre
  f32(minH); f32(maxH);
  f64(centre[0]); f64(centre[1]); f64(centre[2]);      // bounding sphere centre
  f64(9000);                                            // radius
  f64(0); f64(0); f64(1);                               // horizon occlusion point
  u32(N * N);
  for (const a of [zig(uq), zig(vq), zig(hq)]) for (const v of a) u16(v);
  u32(tris.length / 3);
  for (const v of highWater(tris)) u16(v);
  for (const e of [edges.west, edges.south, edges.east, edges.north]) { u32(e.length); for (const v of e) u16(v); }
  if (normals) { u8(1); u32(N * N * 2); for (const [x, y] of serverOct) { u8(x); u8(y); } }
  if (metadata) {
    u8(4); u32(4 + metadataJson.length); u32(metadataJson.length);
    for (let i = 0; i < metadataJson.length; i++) u8(metadataJson.charCodeAt(i));
  }
  return new Uint8Array(buf, 0, o);
}

function decode(bytes, skirt = 0) {
  ex.arena_reset();
  const src = ex.arena_alloc(bytes.length);
  new Uint8Array(ex.memory.buffer).set(bytes, src);
  const res = ex.arena_alloc(ex.qm_result_size());
  const status = ex.qm_decode(src, bytes.length, west, south, east, north, skirt, 0, 0, 0, res);
  return { status, res, mem: ex.memory.buffer };
}

/* ---- 3. decode ---- */
const { status, res, mem } = decode(encodeTile());
console.log('decode status', status, '(0 = ok)');

const R = new DataView(mem, res, ex.qm_result_size());
const origin = [R.getFloat64(0, true), R.getFloat64(8, true), R.getFloat64(16, true)];
const vCount = R.getUint32(64, true), iCount = R.getUint32(68, true);
const vOff = R.getUint32(72, true), iOff = R.getUint32(76, true), wide = R.getUint32(80, true);
console.log(`vertices ${vCount} (mesh ${N * N} + skirt ${vCount - N * N}), indices ${iCount}, u32 indices: ${!!wide}`);

/* ---- 4. positions against a double-precision reference ---- */
let maxErr = 0;
const vb = new DataView(mem, vOff, vCount * 24);
for (let k = 0; k < N * N; k++) {
  const lon = west + (uq[k] / QMAX) * (east - west);
  const lat = south + (vq[k] / QMAX) * (north - south);
  const h = minH + (hq[k] / QMAX) * (maxH - minH);
  const want = geodeticToEcef(lon, lat, h);
  const got = [vb.getFloat32(k * 24, true), vb.getFloat32(k * 24 + 4, true), vb.getFloat32(k * 24 + 8, true)];
  maxErr = Math.max(maxErr, Math.hypot(...got.map((g, i) => g + origin[i] - want[i])));
}
console.log('max position error', maxErr.toFixed(6), 'm  (float32 spacing at this radius is ~0.5 m)');

/* ---- 5. normals and skirts ---- */
let minLen = 2, maxLen = 0, skirtOk = true;
for (let k = 0; k < vCount; k++) {
  let ox = vb.getInt16(k * 24 + 12, true) / 32767, oy = vb.getInt16(k * 24 + 14, true) / 32767;
  let z = 1 - Math.abs(ox) - Math.abs(oy);
  if (z < 0) { const t = ox; ox = (1 - Math.abs(oy)) * Math.sign(t); oy = (1 - Math.abs(t)) * Math.sign(oy); }
  const len = Math.hypot(ox, oy, z);
  minLen = Math.min(minLen, len); maxLen = Math.max(maxLen, len);
}
for (let k = N * N; k < vCount; k++) {
  const r = Math.hypot(vb.getFloat32(k * 24, true) + origin[0],
                       vb.getFloat32(k * 24 + 4, true) + origin[1],
                       vb.getFloat32(k * 24 + 8, true) + origin[2]);
  const flag = vb.getUint16(k * 24 + 22, true);
  if (flag !== 65535 || r > Math.hypot(...origin) + maxH) skirtOk = false;
}
console.log('oct normal length range', minLen.toFixed(4), '-', maxLen.toFixed(4), '(before renormalising)');
console.log('skirt vertices flagged and below the surface:', skirtOk);

/* ---- 6. indices in range ---- */
const idx = wide ? new Uint32Array(mem, iOff, iCount) : new Uint16Array(mem, iOff, iCount);
let bad = 0;
for (const v of idx) if (v >= vCount) bad++;
console.log('out-of-range indices:', bad);
console.log('arena used', (ex.arena_used() / 1024).toFixed(1), 'KB for a', N * N, 'vertex tile');

/* ---- 6b. winding: the surface faces up and every curtain faces outward,
 * which is what lets the renderer cull back faces ---- */
{
  const P = (k) => [0, 1, 2].map((i) => vb.getFloat32(k * 24 + i * 4, true) + origin[i]);
  const up = origin.map((c) => c / Math.hypot(...origin));
  let surfaceDown = 0, curtainsIn = 0, curtains = 0;
  for (let t = 0; t < iCount; t += 3) {
    const [a, b, c] = [idx[t], idx[t + 1], idx[t + 2]].map(P);
    const e1 = b.map((v, i) => v - a[i]), e2 = c.map((v, i) => v - a[i]);
    const n = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    const isCurtain = [idx[t], idx[t + 1], idx[t + 2]].some((k) => k >= N * N);
    if (!isCurtain) { if (n[0] * up[0] + n[1] * up[1] + n[2] * up[2] <= 0) surfaceDown++; continue; }
    curtains++;
    // Outward: away from the tile's centre line, measured horizontally.
    const mid = [0, 1, 2].map((i) => (a[i] + b[i] + c[i]) / 3 - origin[i]);
    const along = mid[0] * up[0] + mid[1] * up[1] + mid[2] * up[2];
    const flat = mid.map((v, i) => v - along * up[i]);
    if (n[0] * flat[0] + n[1] * flat[1] + n[2] * flat[2] <= 0) curtainsIn++;
  }
  console.log(`winding: ${surfaceDown} surface triangles face down, ${curtainsIn} of ${curtains} curtain triangles face inward`);
}

/* ---- 6c. extensions: the tile's own normals and its metadata ---- */
{
  const { status: st, res: r, mem: m } = decode(encodeTile({ normals: true, metadata: true }), 7.5);
  const D = new DataView(m, r, ex.qm_result_size());
  const vOff2 = D.getUint32(72, true), n2 = D.getUint32(64, true);
  const metaOff = D.getUint32(88, true), metaLen = D.getUint32(92, true), server = D.getUint32(96, true);
  const vb2 = new DataView(m, vOff2, n2 * 24);

  // Reference: the specification's decode of the byte pair, against ours of
  // the signed 16-bit pair the C side wrote.
  const octDecode = (x, y) => {
    let z = 1 - Math.abs(x) - Math.abs(y);
    if (z < 0) { const t = x; x = (1 - Math.abs(y)) * (t >= 0 ? 1 : -1); y = (1 - Math.abs(t)) * (y >= 0 ? 1 : -1); }
    const l = Math.hypot(x, y, z); return [x / l, y / l, z / l];
  };
  let worst = 0;
  for (let k = 0; k < N * N; k++) {
    const want = octDecode(serverOct[k][0] / 255 * 2 - 1, serverOct[k][1] / 255 * 2 - 1);
    const got = octDecode(vb2.getInt16(k * 24 + 12, true) / 32767, vb2.getInt16(k * 24 + 14, true) / 32767);
    worst = Math.max(worst, Math.acos(Math.min(1, want[0] * got[0] + want[1] * got[1] + want[2] * got[2])));
  }
  const text = new TextDecoder().decode(new Uint8Array(m, metaOff, metaLen));
  console.log(`extensions: status ${st}, server normals ${server === 1}, worst normal error ${(worst * 180 / Math.PI).toFixed(4)}°, ` +
    `metadata ${text === metadataJson ? 'read back exactly' : 'WRONG: ' + text}`);

  // A skirt asked for 7.5 m hangs exactly 7.5 m below its edge vertex.
  const o2 = [D.getFloat64(0, true), D.getFloat64(8, true), D.getFloat64(16, true)];
  const radius = (k) => Math.hypot(...[0, 1, 2].map((i) => vb2.getFloat32(k * 24 + i * 4, true) + o2[i]));
  const w0 = edges.west[0];
  console.log(`skirt drop: ${(radius(w0) - radius(N * N)).toFixed(3)} m (asked for 7.500)`);
}

/* ---- 7. ground index: the grid must find exactly what brute force finds ---- */
{
  const { groundEntry, sampleEntry } = await import('../js/engine/terrain/ground.js');

  // An irregular network: a 41 x 41 grid with interior vertices jittered, so
  // triangles have uneven sizes and orientations like a real tile.
  const G = 41;
  let seed = 7;
  const rand = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296);
  const gu = [], gv = [], gh = [];
  const step = QMAX / (G - 1);
  for (let j = 0; j < G; j++) for (let i = 0; i < G; i++) {
    const interior = i > 0 && j > 0 && i < G - 1 && j < G - 1;
    gu.push(Math.round(i * step + (interior ? (rand() - 0.5) * 0.6 * step : 0)));
    gv.push(Math.round(j * step + (interior ? (rand() - 0.5) * 0.6 * step : 0)));
    gh.push(Math.round(QMAX * (0.5 + 0.5 * Math.sin(i * 0.37) * Math.cos(j * 0.23))));
  }
  const gt = [];
  for (let j = 0; j < G - 1; j++) for (let i = 0; i < G - 1; i++) {
    const a = j * G + i, b = a + 1, c = a + G, d = c + 1;
    gt.push(a, c, b, b, c, d);
  }
  const bytes2 = new Uint8Array(88 + 4 + G * G * 6 + 4 + gt.length * 2 + 16);
  const d2 = new DataView(bytes2.buffer);
  let q = 0;
  d2.setFloat32(24, 300, true); d2.setFloat32(28, 3300, true);    // height range
  q = 88;
  d2.setUint32(q, G * G, true); q += 4;
  for (const a of [zig(gu), zig(gv), zig(gh)]) for (const v of a) { d2.setUint16(q, v, true); q += 2; }
  d2.setUint32(q, gt.length / 3, true); q += 4;
  for (const v of highWater(gt)) { d2.setUint16(q, v, true); q += 2; }

  ex.arena_reset();
  const s2 = ex.arena_alloc(bytes2.length);
  new Uint8Array(ex.memory.buffer).set(bytes2, s2);
  const r2 = ex.arena_alloc(ex.qm_ground_size());
  const st = ex.qm_ground(s2, bytes2.length, west, south, east, north, 0, 0, r2);
  const R2 = new DataView(ex.memory.buffer, r2, 64);
  const n = R2.getUint32(8, true), tc = R2.getUint32(12, true), grid = R2.getUint32(28, true);
  const wide = R2.getUint32(24, true) === 1;
  const copy = (off, len) => ex.memory.buffer.slice(off, off + len);
  const data = {
    minHeight: R2.getFloat32(0, true), maxHeight: R2.getFloat32(4, true),
    vertexCount: n, indexIsU32: wide, grid,
    uvh: copy(R2.getUint32(16, true), n * 6),
    indices: copy(R2.getUint32(20, true), tc * 3 * (wide ? 4 : 2)),
    cellStart: copy(R2.getUint32(32, true), (grid * grid + 1) * 4),
    cellTris: copy(R2.getUint32(36, true), R2.getUint32(40, true) * 4),
  };
  console.log(`ground status ${st} | ${n} vertices, ${tc} triangles, ${grid}x${grid} grid, ` +
    `${R2.getUint32(40, true)} cell entries, ${(ex.arena_used() / 1024).toFixed(0)} KB arena`);

  const rect = { west, south, east, north };
  const entry = groundEntry(data, rect);

  // Brute force over every triangle, from the original, un-encoded arrays.
  const heightAt = (lon, lat) => {
    const pu = ((lon - west) / (east - west)) * QMAX, pv = ((lat - south) / (north - south)) * QMAX;
    for (let t = 0; t < gt.length; t += 3) {
      const [a, b, c] = [gt[t], gt[t + 1], gt[t + 2]];
      const dd = (gv[b] - gv[c]) * (gu[a] - gu[c]) + (gu[c] - gu[b]) * (gv[a] - gv[c]);
      const w0 = ((gv[b] - gv[c]) * (pu - gu[c]) + (gu[c] - gu[b]) * (pv - gv[c])) / dd;
      const w1 = ((gv[c] - gv[a]) * (pu - gu[c]) + (gu[a] - gu[c]) * (pv - gv[c])) / dd;
      const w2 = 1 - w0 - w1;
      if (w0 >= -1e-9 && w1 >= -1e-9 && w2 >= -1e-9) {
        return 300 + (w0 * gh[a] + w1 * gh[b] + w2 * gh[c]) * (3000 / QMAX);
      }
    }
    return NaN;
  };

  const out = {};
  let worst = 0, misses = 0;
  for (let k = 0; k < 20000; k++) {
    const lon = west + rand() * (east - west), lat = south + rand() * (north - south);
    if (!sampleEntry(entry, lon, lat, out)) { misses++; continue; }
    worst = Math.max(worst, Math.abs(out.height - heightAt(lon, lat)));
  }
  // Exactly on vertices, where the rounding of shared edges is hardest.
  for (let k = 0; k < gu.length; k += 7) {
    const lon = west + (gu[k] / QMAX) * (east - west), lat = south + (gv[k] / QMAX) * (north - south);
    if (!sampleEntry(entry, lon, lat, out)) { misses++; continue; }
    worst = Math.max(worst, Math.abs(out.height - (300 + gh[k] * (3000 / QMAX))));
  }
  console.log(`ground lookups: worst difference from brute force ${worst.toExponential(2)} m, misses ${misses}`);

  // A walking camera asks from nearly the same spot every frame.
  let lon = west + 0.3 * (east - west), lat = south + 0.4 * (north - south);
  const t0 = performance.now();
  for (let k = 0; k < 200000; k++) { lon += 1e-7; sampleEntry(entry, lon, lat, out); }
  console.log(`walking lookup cost: ${((performance.now() - t0) * 1000 / 200000).toFixed(3)} µs per query`);

  // Slope sanity: a tilted plane must report its own gradient.
  const plane = groundEntry({ ...data }, rect);
  plane.h = plane.u.map((u) => Math.round(u * 0.5)).map((x) => x);   // rises eastward only
  sampleEntry(plane, west + 0.5 * (east - west), south + 0.5 * (north - south), out);
  const expected = (0.5 * plane.heightScale) / plane.metresPerU;
  console.log(`plane slope: east ${out.gradE.toFixed(5)} (expected ${expected.toFixed(5)}), north ${out.gradN.toFixed(5)} (expected 0)`);
}

/* ---- 8. building meshes (mesh.c): placement, 12-byte packing, hidden kinds ---- */
{
  const { mat4d, Y_UP_TO_Z_UP, enuBasis: enu } = await import('../js/core/math.js');
  // A model in glTF's y-up frame around an earth-centred centre near Locarno,
  // as a b3dm with an RTC centre holds it: random points in a 400 m block.
  const centre = geodeticToEcef(8.79, 46.17, 300);
  let seed = 11;
  const rand = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296);
  const count = 3000;
  const model = new Float32Array(count * 3);
  for (let i = 0; i < count * 3; i++) model[i] = (rand() - 0.5) * 400;
  const placement = mat4d.multiply(mat4d.translation(centre[0], centre[1], centre[2]), Y_UP_TO_Z_UP);
  const frame = { lon: 8.79, lat: 46.17, height: 250 };
  const origin = geodeticToEcef(frame.lon, frame.lat, frame.height);
  const { east: e, north: n, up: u } = enu(frame.lon, frame.lat);

  ex.arena_reset();
  const mem = () => ex.memory.buffer;
  const put = (typed) => { const off = ex.arena_alloc(typed.byteLength); new Uint8Array(mem()).set(new Uint8Array(typed.buffer, typed.byteOffset, typed.byteLength), off); return off; };
  const frameOff = put(Float64Array.from([...origin, ...e, ...n, ...u]));
  const boundsOff = put(Float32Array.of(Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity));
  const matOff = put(placement);
  const posOff = put(model);
  const localOff = ex.arena_alloc(count * 12);
  ex.mesh_transform(posOff, count, matOff, frameOff, localOff, boundsOff);

  // Reference in doubles: model -> earth-centred -> local east, north, up.
  let worst = 0;
  const local = new Float32Array(mem(), localOff, count * 3).slice();
  for (let i = 0; i < count; i++) {
    const p = mat4d.transformPoint(placement, model[i * 3], model[i * 3 + 1], model[i * 3 + 2]);
    const d = [p[0] - origin[0], p[1] - origin[1], p[2] - origin[2]];
    const want = [e, n, u].map((a) => d[0] * a[0] + d[1] * a[1] + d[2] * a[2]);
    worst = Math.max(worst, Math.hypot(...want.map((w, k) => w - local[i * 3 + k])));
  }

  // Pack: features alternate between three buildings; building 2 is hidden.
  const features = Uint32Array.from({ length: count }, (_, i) => i % 3);
  const kinds = Uint8Array.of(0, 1, 15);                          // building 2 is hidden
  const featOff = put(features), kindsOff = put(kinds);
  const lowestOff = ex.arena_alloc(3 * 4);
  const outOff = ex.arena_alloc(count * 12);
  ex.mesh_quantize(localOff, count, boundsOff, featOff, 3, lowestOff, outOff);
  const b = new Float32Array(mem(), boundsOff, 6).slice();
  const packed = new Uint16Array(mem(), outOff, count * 6).slice();
  let worstPacked = 0, infoOk = true;
  for (let i = 0; i < count; i++) {
    for (let k = 0; k < 3; k++) {
      const back = b[k] + (packed[i * 6 + k] / 65535) * (b[k + 3] - b[k]);
      worstPacked = Math.max(worstPacked, Math.abs(back - local[i * 3 + k]));
    }
    if (packed[i * 6 + 4] !== features[i]) infoOk = false;
  }

  // Triangles: every one of building 2 is dropped, the rest kept, narrowed.
  // Triangle t starts on vertex t, so it belongs to building t % 3.
  const tris = Uint32Array.from({ length: 900 }, (_, k) => (Math.floor(k / 3) + (k % 3) * 3) % count);
  const idxOff = put(tris);
  const idxOutOff = ex.arena_alloc(900 * 2);
  const kept = ex.mesh_indices(idxOff, 900, featOff, 3, kindsOff, 1 << 15, idxOutOff, 1);
  const out16 = new Uint16Array(mem(), idxOutOff, kept);
  let hiddenLeft = 0;
  for (let t = 0; t < kept; t += 3) if (features[out16[t]] === 2) hiddenLeft++;
  const expectKept = [...Array(300).keys()].filter((t) => features[tris[t * 3]] !== 2).length * 3;
  console.log(`building mesh: placement error ${worst.toExponential(2)} m, packing error ${(worstPacked * 1000).toFixed(1)} mm ` +
    `over a ${(b[3] - b[0]).toFixed(0)} m box, building numbers ${infoOk ? 'intact' : 'WRONG'}, ` +
    `${kept} of 900 indices kept (want ${expectKept}), hidden left ${hiddenLeft}`);
}

/* ---- 9. collision (solid.c and features/solid.js): a house and a bridge deck ---- */
{
  const { SolidWorld } = await import('../js/engine/features/solid.js');
  const { enuBasis: enu } = await import('../js/core/math.js');
  const frame = { lon: 8.79, lat: 46.17, height: 250 };
  const origin = geodeticToEcef(frame.lon, frame.lat, frame.height);
  const { east: e, north: n, up: u } = enu(frame.lon, frame.lat);

  // Closed boxes as triangles in the tile's local metres: a 12 x 10 m house
  // with walls and a flat roof at 6.5 m (no floor, like the stand-in town),
  // and a bridge deck from 8 to 9.2 m over x 20..60.
  const box = (x0, x1, y0, y1, z0, z1, faces) => {
    const c = (i) => [i & 1 ? x1 : x0, i & 2 ? y1 : y0, i & 4 ? z1 : z0];
    const all = { bottom: [0, 1, 3, 2], top: [4, 6, 7, 5], south: [0, 4, 5, 1], north: [2, 3, 7, 6], west: [0, 2, 6, 4], east: [1, 5, 7, 3] };
    return faces.flatMap((f) => { const [a, b, cc, d] = all[f]; return [c(a), c(b), c(cc), c(a), c(cc), c(d)]; });
  };
  // A closed tube of radius 0.5 m, as swissTLM3D models a cable car's rope:
  // twelve sides, each one long triangle pair from end to end, and flat caps.
  const tube = (p0, p1, r, sides) => {
    const d = p1.map((v, k) => v - p0[k]), len = Math.hypot(...d), a = d.map((v) => v / len);
    const h = Math.hypot(a[0], a[1]), u = [-a[1] / h, a[0] / h, 0];
    const v = [a[1] * u[2] - a[2] * u[1], a[2] * u[0] - a[0] * u[2], a[0] * u[1] - a[1] * u[0]];
    const ring = (p, k) => { const t = (2 * Math.PI * k) / sides;
      return [0, 1, 2].map((j) => p[j] + r * (Math.cos(t) * u[j] + Math.sin(t) * v[j])); };
    const out = [];
    for (let k = 0; k < sides; k++) {
      const a0 = ring(p0, k), a1 = ring(p0, k + 1), b0 = ring(p1, k), b1 = ring(p1, k + 1);
      out.push(a0, b0, b1, a0, b1, a1);
      if (k > 0 && k < sides - 1) out.push(ring(p0, 0), ring(p0, k + 1), ring(p0, k), ring(p1, 0), ring(p1, k), ring(p1, k + 1));
    }
    return out;
  };
  const ROPE = { from: [-40, 30, 3], to: [40, 30, 63] };   // 37° up over 80 m
  const tris = [
    ...box(-6, 6, -5, 5, 0, 6.5, ['top', 'south', 'north', 'west', 'east']),
    ...box(20, 60, -3, 3, 8, 9.2, ['bottom', 'top', 'south', 'north', 'west', 'east']),
    ...tube(ROPE.from, ROPE.to, 0.5, 12),
  ];
  const count = tris.length;
  ex.arena_reset();
  const mem = () => ex.memory.buffer;
  const put = (typed) => { const off = ex.arena_alloc(typed.byteLength); new Uint8Array(mem()).set(new Uint8Array(typed.buffer, typed.byteOffset, typed.byteLength), off); return off; };
  const localOff = put(Float32Array.from(tris.flat()));
  const lo = [0, 1, 2].map((k) => Math.min(...tris.map((p) => p[k])));
  const hi = [0, 1, 2].map((k) => Math.max(...tris.map((p) => p[k])));
  const boundsOff = put(Float32Array.from([...lo, ...hi]));
  const featOff = put(new Uint32Array(count)), kindsOff = put(Uint8Array.of(0));
  const lowestOff = ex.arena_alloc(4);
  const vertexOff = ex.arena_alloc(count * 12);
  ex.mesh_quantize(localOff, count, boundsOff, featOff, 1, lowestOff, vertexOff);
  const idxOff = put(Uint32Array.from({ length: count }, (_, i) => i));
  const idxOutOff = ex.arena_alloc(count * 2);
  const kept = ex.mesh_indices(idxOff, count, featOff, 1, kindsOff, 1 << 15, idxOutOff, 1);
  const headerOff = ex.arena_alloc(ex.mesh_solid_size());
  const status = ex.mesh_solid(vertexOff, count, idxOutOff, kept, 1, headerOff);
  const [cells, startOff, trisOff, refs, triangleCount] = new Uint32Array(mem(), headerOff, 5);
  const vertices = new Uint16Array(mem().slice(vertexOff, vertexOff + count * 12));
  const indices = new Uint16Array(mem().slice(idxOutOff, idxOutOff + kept * 2));
  const cellStart = new Uint32Array(mem().slice(startOff, startOff + (cells * cells + 1) * 4));
  const cellTris = new Uint32Array(mem().slice(trisOff, trisOff + refs * 4));

  // The grid must list, for every cell, exactly the triangles whose
  // footprint (seen from above, edges included) touches it: separating axes
  // in exact integer arithmetic, the cell's own square against each edge.
  const shift = 16 - Math.log2(cells);
  const separates = (p, q, r, x0, y0, x1, y1) => {
    const nx = p[1] - q[1], ny = q[0] - p[0];
    if (nx === 0 && ny === 0) return false;
    const e = nx * p[0] + ny * p[1], side = nx * r[0] + ny * r[1] - e;
    const lo = nx * (nx > 0 ? x0 : x1) + ny * (ny > 0 ? y0 : y1) - e;
    const hi = nx * (nx > 0 ? x1 : x0) + ny * (ny > 0 ? y1 : y0) - e;
    return hi < Math.min(0, side) || lo > Math.max(0, side);
  };
  let gridErrors = 0, boxCells = 0;
  for (let cy = 0; cy < cells; cy++) {
    for (let cx = 0; cx < cells; cx++) {
      const listed = new Set(cellTris.subarray(cellStart[cy * cells + cx], cellStart[cy * cells + cx + 1]));
      for (let t = 0; t < triangleCount; t++) {
        const c = [0, 1, 2].map((j) => { const o = indices[t * 3 + j] * 6; return [vertices[o], vertices[o + 1]]; });
        const x0 = Math.min(...c.map((p) => p[0])) >> shift, x1 = Math.max(...c.map((p) => p[0])) >> shift;
        const y0 = Math.min(...c.map((p) => p[1])) >> shift, y1 = Math.max(...c.map((p) => p[1])) >> shift;
        const inBox = cx >= x0 && cx <= x1 && cy >= y0 && cy <= y1;
        if (inBox) boxCells++;
        const sx0 = cx * 2 ** shift, sy0 = cy * 2 ** shift, sx1 = sx0 + 2 ** shift, sy1 = sy0 + 2 ** shift;
        const touches = inBox && ((x0 === x1 && y0 === y1) ||
          (!separates(c[0], c[1], c[2], sx0, sy0, sx1, sy1) && !separates(c[1], c[2], c[0], sx0, sy0, sx1, sy1) &&
           !separates(c[2], c[0], c[1], sx0, sy0, sx1, sy1)));
        if (touches !== listed.has(t)) gridErrors++;
      }
    }
  }

  // A tileset node as the streamer keeps one, and a world gathered at the
  // tile's own origin, so local metres are the tile's.
  const node = {
    gpu: { origin: Array.from(origin), east: Array.from(e), north: Array.from(n), up: Array.from(u),
      boxMin: lo, boxSize: hi.map((h, k) => h - lo[k]) },
    solid: { vertices, indices, triangles: triangleCount, cells, shift, cellStart, cellTris, stamps: null },
  };
  const world = new SolidWorld([{ enabled: true, focusNodes: [node] }]);
  world.prepare(frame.lon, frame.lat, frame.height, 80);
  const near = (a, b, tol = 0.01) => Math.abs(a - b) < tol;
  const results = [];
  const expect = (name, ok) => results.push(`${ok ? 'ok' : 'FAIL'} ${name}`);
  expect('roof is the floor over the house', near(world.floor(0, 0, 10), 6.5));
  expect('nothing to stand on under the roof', world.floor(0, 0, 5) === -Infinity);
  expect('deck top is the floor over the bridge', near(world.floor(30, 0, 12), 9.2));
  expect('roof is the ceiling inside', near(world.ceiling(0, 0, 1.75), 6.5));
  const p = { x: 0, y: -5.1 };
  world.resolve(p, 0.3, 0.4, 1.75, null);
  expect('pushed out of the wall to a radius away', near(p.y, -5.3, 0.002) && near(p.x, 0, 1e-6));
  const q = { x: 0, y: -5.1 };
  world.resolve(q, 0.3, 7, 8.35, null);
  expect('walls below the step do not push', q.y === -5.1);
  const goal = { x: 0, y: 0 };
  world.sweep({ x: 0, y: -8 }, goal, 0.3, 0.4, 1.75, null);
  expect('a sweep stops at the wall', near(goal.y, -5.3, 0.002));
  const slide = { x: 4, y: -2 };
  world.sweep({ x: 0, y: -6 }, slide, 0.3, 0.4, 1.75, null);
  expect('a sweep into the wall at an angle slides along it', near(slide.y, -5.3, 0.002) && slide.x > 3.9);
  expect('inside the house is not clear', !world.clearAt(0, 0, 0, 0.55, 1.75));
  expect('the street is clear', world.clearAt(0, -8, 0, 0.55, 1.75));
  expect('under the bridge is clear', world.clearAt(30, 0, 0, 0.55, 1.75));
  expect('against the wall is not clear', !world.clearAt(0, -5.3, 0, 0.55, 1.75));
  const spot = world.nearestClear(0, 0, 0.55, 1.75, 20, () => 0);
  const outside = spot && (Math.abs(spot.x) >= 6.55 || Math.abs(spot.y) >= 5.55);
  expect('the nearest clear spot is just outside', outside && Math.hypot(spot.x, spot.y) < 7);
  // The rope: its axis is 33 m up at x = 0. Under it and over it, nothing;
  // beside it at its own height, a wall a body's radius off its surface.
  const ropeAt = (x) => ROPE.from[2] + ((x - ROPE.from[0]) / (ROPE.to[0] - ROPE.from[0])) * (ROPE.to[2] - ROPE.from[2]);
  const under = { x: 0, y: 30 };
  world.resolve(under, 0.3, 5.4, 6.75, null);
  expect('a body far under the rope is not stopped by it', under.x === 0 && under.y === 30);
  const over = { x: 0, y: 30 };
  world.resolve(over, 0.3, ropeAt(0) + 3, ropeAt(0) + 4.35, null);
  expect('nor one well over it', over.x === 0 && over.y === 30);
  const beside = { x: 0, y: 29.4 };
  world.resolve(beside, 0.3, ropeAt(0) - 1, ropeAt(0) + 0.35, null);
  expect('one beside it at its height is pushed off it', beside.y < 30 - 0.5 - 0.29 && beside.y > 30 - 0.5 - 0.35);
  expect('under the rope is clear', world.clearAt(0, 30, 5, 0.55, 1.75));
  // Every world marks what it gathers in the tile's one stamps array: a
  // flight's start and its landing search gathering the same tile after the
  // physics each still see all of it (until Stage 5.13b the second world's
  // first stamp equalled the first one's, and it gathered nothing).
  const start = new SolidWorld([{ enabled: true, focusNodes: [node] }]);
  const landing = new SolidWorld([{ enabled: true, focusNodes: [node] }]);
  start.prepare(frame.lon, frame.lat, frame.height, 80);
  landing.prepare(frame.lon, frame.lat, frame.height, 80);
  world.prepare(frame.lon, frame.lat, frame.height, 80);
  expect(`worlds sharing a tile each gather all of it (${start.count}, ${landing.count}, ${world.count})`,
    start.count === triangleCount && landing.count === triangleCount && world.count === triangleCount &&
    !landing.clearAt(0, 0, 0, 0.55, 1.75));
  console.log(`collision: status ${status}, ${triangleCount} triangles in a ${cells}x${cells} grid, ` +
    `${gridErrors} grid errors, ${refs} cell entries (${boxCells} with footprint boxes), gathered ${world.count}; ${results.join('; ')}`);
  if (status !== 0 || gridErrors || results.some((r) => r.startsWith('FAIL'))) process.exitCode = 1;
}

/* ---- 10. wall facings (mesh_facets): exact, per triangle, shared corners split ---- */
{
  // A 12 x 10 m box with a flat roof whose eight corners are shared by every
  // face, as an indexed mesh without normals would have it.
  const corners = [];
  for (let i = 0; i < 8; i++) corners.push([i & 1 ? 6 : -6, i & 2 ? 5 : -5, i & 4 ? 6.5 : 0]);
  const quads = { south: [0, 4, 5, 1], north: [2, 3, 7, 6], west: [0, 2, 6, 4], east: [1, 5, 7, 3], top: [4, 6, 7, 5] };
  const tri = [];
  for (const [a, b, c, d] of Object.values(quads)) tri.push(a, b, c, a, c, d);
  ex.arena_reset();
  const mem = () => ex.memory.buffer;
  const put = (typed) => { const off = ex.arena_alloc(typed.byteLength); new Uint8Array(mem()).set(new Uint8Array(typed.buffer, typed.byteOffset, typed.byteLength), off); return off; };
  const localOff = put(Float32Array.from(corners.flat()));
  const boundsOff = put(Float32Array.of(-6, -5, 0, 6, 5, 6.5));
  const featOff = put(new Uint32Array(8));
  const lowestOff = ex.arena_alloc(4);
  const capacity = 8 + tri.length;
  const vertexOff = ex.arena_alloc(capacity * 12);
  ex.mesh_quantize(localOff, 8, boundsOff, featOff, 1, lowestOff, vertexOff);
  const idxOff = put(Uint32Array.from(tri));
  const claimedOff = ex.arena_alloc(capacity);
  const n = ex.mesh_facets(localOff, vertexOff, 8, capacity, idxOff, tri.length, claimedOff);
  const v = new Uint16Array(mem(), vertexOff, n * 6);
  const idx = new Uint32Array(mem(), idxOff, tri.length);
  // Decode like the shader, fold, and compare with each wall's true facing.
  const decode = (code) => {
    const d = (code * 4) / 65536;
    const x = 1 - d, y = d < 1 ? d : 2 - d;
    const l = Math.hypot(x, y);
    return [x / l, y / l];
  };
  const want = { south: [0, 1], north: [0, 1], west: [1, 0], east: [1, 0] };   // folded to y > 0 or +x
  let worst = 0, walls = 0, windingKept = true;
  Object.entries(quads).forEach(([name, q], f) => {
    if (name === 'top') return;
    for (let k = 0; k < 2; k++) {
      const t = (f * 2 + k) * 3;
      const [x, y] = decode(v[idx[t] * 6 + 5]);
      const [wx, wy] = want[name];
      worst = Math.max(worst, Math.acos(Math.min(1, Math.abs(x * wx + y * wy))));
      walls++;
      // Same triangle, same winding: a rotation of the original corners.
      const rotations = [0, 1, 2].map((r) => [0, 1, 2].map((j) => tri[t + (j + r) % 3]).join());
      const base = [...idx.slice(t, t + 3)].map((i) => (i < 8 ? i : -1));
      if (base.includes(-1)) {
        // A duplicated corner: its position must equal the corner it copies.
        const dup = idx[t];
        const src = rotations.map((r) => r.split(',').map(Number)).find((r) => r[1] === idx[t + 1] && r[2] === idx[t + 2]);
        if (!src || [0, 1, 2, 3].some((c) => v[dup * 6 + c] !== v[src[0] * 6 + c])) windingKept = false;
      } else if (!rotations.includes(base.join())) windingKept = false;
    }
  });
  console.log(`wall facings: ${walls} wall triangles, worst facing error ${(worst * 180 / Math.PI).toFixed(4)}°, ` +
    `${n - 8} corners split for ${Object.keys(quads).length - 1} walls sharing 8 corners, winding ${windingKept ? 'kept' : 'BROKEN'}`);
}

/* ---- 11. what each building is like (mesh_features): eaves, footprint, pitch ---- */
{
  // Building 0: a 10 x 8 m house, walls 6 m to the eaves, a gable roof 4 m
  // high along x, on ground 2 m below the frame. Building 1: a 3 x 6 m
  // garage with a flat roof 2.5 m up. Each has its floor.
  const houseZ = -2;
  const v = [
    // house: floor corners 0-3, eaves corners 4-7, ridge 8-9
    [0, 0, houseZ], [10, 0, houseZ], [10, 8, houseZ], [0, 8, houseZ],
    [0, 0, houseZ + 6], [10, 0, houseZ + 6], [10, 8, houseZ + 6], [0, 8, houseZ + 6],
    [0, 4, houseZ + 10], [10, 4, houseZ + 10],
    // garage: floor 10-13, roof 14-17
    [20, 0, 0], [23, 0, 0], [23, 6, 0], [20, 6, 0],
    [20, 0, 2.5], [23, 0, 2.5], [23, 6, 2.5], [20, 6, 2.5],
  ];
  const quad = (a, b, c, d) => [a, b, c, a, c, d];
  const tri = [
    ...quad(0, 1, 2, 3),                                    // floor
    ...quad(0, 1, 5, 4), ...quad(1, 2, 6, 5), ...quad(2, 3, 7, 6), ...quad(3, 0, 4, 7),   // walls
    4, 5, 9, 4, 9, 8, 7, 6, 9, 7, 9, 8,                     // the two roof planes
    4, 8, 7, 5, 6, 9,                                       // gables
    ...quad(10, 11, 12, 13), ...quad(14, 15, 16, 17),       // garage floor and roof
    ...quad(10, 11, 15, 14), ...quad(11, 12, 16, 15), ...quad(12, 13, 17, 16), ...quad(13, 10, 14, 17),
  ];
  ex.arena_reset();
  const mem = () => ex.memory.buffer;
  const put = (typed) => { const off = ex.arena_alloc(typed.byteLength); new Uint8Array(mem()).set(new Uint8Array(typed.buffer, typed.byteOffset, typed.byteLength), off); return off; };
  const localOff = put(Float32Array.from(v.flat()));
  const featOff = put(Uint32Array.from(v.map((_, i) => (i < 10 ? 0 : 1))));
  const idxOff = put(Uint32Array.from(tri));
  const outOff = ex.arena_alloc(2 * 9 * 4);
  ex.mesh_features(localOff, v.length, idxOff, tri.length, featOff, 2, outOff);
  const [h, g] = [0, 1].map((k) => Array.from(new Float32Array(mem(), outOff + k * 36, 9)));
  const near = (a, b) => Math.abs(a - b) < 1e-3;
  const ok = near(h[0], -2) && near(h[1], 4) && near(h[2], 8) && near(h[3], 80) && near(h[4], 80)
    && near(g[0], 0) && near(g[1], 2.5) && near(g[2], 2.5) && near(g[3], 18) && near(g[4], 0)
    && near(h[5], 0) && near(h[8], 8) && near(g[5], 20) && near(g[7], 23);
  console.log(`building measures: house eaves ${(h[1] - h[0]).toFixed(2)} m of ${(h[2] - h[0]).toFixed(2)}, ` +
    `roof ${h[3].toFixed(1)} m² (${h[4].toFixed(1)} pitched); garage eaves ${(g[1] - g[0]).toFixed(2)} m, ` +
    `roof ${g[3].toFixed(1)} m² (${g[4].toFixed(1)} pitched) — ${ok ? 'as built' : 'WRONG'}`);
  if (!ok) process.exitCode = 1;
}

/* ---- 12. lines modelled as tubes (formats/lines.js, through tile-content.js):
 * the stand-in cable car, a tube with a ball at its mast, comes out as a rope
 * through the mast top, sagging between, a pylon at the mast, and no mesh. */
{
  const { serveStructures, STRUCTURES_PATH, CABLE, expectedCable } = await import('../tools/mock-buildings.mjs');
  const { STRUCTURE_LINES } = await import('../js/adapters/swisstopo-buildings.js');
  const { decodeFeatureTile } = await import('../js/formats/tile-content.js');
  const { instantiateCore } = await import('../js/core/wasm.js');
  const core = instantiateCore(mod);
  const body = serveStructures(`${STRUCTURES_PATH}cable.b3dm`).body;
  const buffer = body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength);
  const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  const r = await decodeFeatureTile(core, buffer, {
    transform: identity, upAxis: 'Y', frame: { lon: CABLE.start.lon, lat: CABLE.start.lat, height: CABLE.base },
    attributes: { type: 'OBJEKTART', lines: STRUCTURE_LINES }, solid: true,
  });
  const want = expectedCable();
  const ropes = r.cables ? r.cables.ropes.length / 8 : 0, pylons = r.cables ? r.cables.pylons.length / 8 : 0;
  const R = r.cables?.ropes ?? new Float32Array(16), P = r.cables?.pylons ?? new Float32Array(8);
  // The rope runs from the start through the mast top; the pylon stands at
  // the mast top; half way along the first span the rope hangs 3.5% of the
  // span below the straight line.
  const mastZ = CABLE.at(CABLE.mast) - CABLE.base;
  const startOff = Math.hypot(R[0], R[1], R[2]);
  const pylonOff = Math.hypot(P[0] - CABLE.mast, P[1], P[2] - mastZ);
  const pieces1 = Math.min(64, Math.max(4, Math.ceil(Math.hypot(CABLE.mast, mastZ) / 8)));
  const mid = Math.floor(pieces1 / 2) * 8;          // a piece starting half way along, for an even count
  const u = Math.floor(pieces1 / 2) / pieces1;
  const sagWant = 4 * 0.035 * Math.hypot(CABLE.mast, mastZ) * u * (1 - u);
  const sagGot = u * mastZ - R[mid + 2];
  const ok = r.indexCount === 0 && !r.solid && ropes === want.ropes && pylons === want.pylons &&
    startOff < 0.05 && pylonOff < 0.05 && Math.abs(sagGot - sagWant) < 0.05;
  console.log(`cable car: ${r.indexCount / 3} tube triangles left, ${ropes} rope pieces and ${pylons} pylons ` +
    `(${want.ropes} and ${want.pylons} expected); rope starts ${startOff.toFixed(3)} m from the end, pylon ` +
    `${pylonOff.toFixed(3)} m from the mast top, sag ${sagGot.toFixed(2)} m (${sagWant.toFixed(2)} wanted), ` +
    `${r.solid ? 'solid' : 'not solid'} — ${ok ? 'as built' : 'WRONG'}`);
  if (!ok) process.exitCode = 1;
}

/* ---- 13. a real cable car: swissTLM3D's tile (Draco) holding the material
 * ropeway near Gorduno of the user's screenshot (OBJEKTART 3, BufferRadius
 * 0.5) and 62 pieces of bridges, saved 2026-09-30 as tools/fixtures/
 * tlm-gorduno.b3dm. The ropeway comes out as one rope through its six
 * corners (masts at 493.6, 642.3, 645.3 and 858.7 m, measured from the
 * tube) and four pylons; the bridges stay a mesh. */
{
  const { decodeFeatureTile } = await import('../js/formats/tile-content.js');
  const { instantiateCore } = await import('../js/core/wasm.js');
  const { STRUCTURE_APPEARANCE, STRUCTURE_LINES } = await import('../js/adapters/swisstopo-buildings.js');
  // The Draco decoder is fetched from vendor/, and its Emscripten wrapper
  // takes itself for Node's whenever `process` exists: files read directly,
  // and `process` out of sight while the decoder loads.
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => (String(url).startsWith('file:')
    ? new Response(fs.readFileSync(new URL(String(url)))) : realFetch(url));
  const { loadDraco } = await import('../js/formats/draco.js');
  const hidden = globalThis.process;
  globalThis.process = undefined;
  try { await loadDraco(); } finally { globalThis.process = hidden; }
  const body = fs.readFileSync(new URL('../tools/fixtures/tlm-gorduno.b3dm', import.meta.url));
  const buffer = body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength);
  const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  const r = await decodeFeatureTile(instantiateCore(mod), buffer, {
    transform: identity, upAxis: 'Y', frame: { lon: 9.0064, lat: 46.2849, height: 0 },
    attributes: { type: 'OBJEKTART', appearance: STRUCTURE_APPEARANCE, lines: STRUCTURE_LINES },
  });
  globalThis.fetch = realFetch;
  const ropes = r.cables ? r.cables.ropes.length / 8 : 0, P = r.cables?.pylons ?? new Float32Array(0);
  const masts = Array.from({ length: P.length / 8 }, (_, i) => P[i * 8 + 2]).sort((a, b) => a - b);
  const want = [493.6, 642.3, 645.3, 858.7];
  // Rope pieces: about 8 m each, 4 to 64 a span, over spans of 93, 235, 9, 559 and 19 m.
  const ok = ropes === 114 && masts.length === 4 && masts.every((z, i) => Math.abs(z - want[i]) < 0.6) && r.indexCount > 0;
  console.log(`real cable car (swissTLM3D near Gorduno): ${ropes} rope pieces (114 expected), pylons at ` +
    `${masts.map((z) => z.toFixed(1)).join(', ')} m (${want.join(', ')} expected), bridges kept as ` +
    `${r.indexCount / 3} triangles — ${ok ? 'as built' : 'WRONG'}`);
  if (!ok) process.exitCode = 1;
}

/* ---- 14. tileset files as indexes (formats/tileset-index.js): breadth-first
 * order, inheritance, transforms, volumes and their spheres, content URIs;
 * and the bound used for regions (engine/bounds.js regionBound), which must
 * contain every point of the region. */
{
  const { buildIndex, indexBuffers, VOLUME, CONTENT, ADD } = await import('../js/formats/tileset-index.js');
  const { regionBound } = await import('../js/engine/bounds.js');
  const DEGR = Math.PI / 180;
  const reg = (w, s, e, n, lo, hi) => ({ region: [w * DEGR, s * DEGR, e * DEGR, n * DEGR, lo, hi] });
  const json = {
    asset: { version: '1.0', gltfUpAxis: 'Z' },
    root: {
      boundingVolume: reg(8.7, 46.1, 8.9, 46.3, 200, 900), geometricError: 400, refine: 'add',
      children: [
        { boundingVolume: reg(8.7, 46.1, 8.8, 46.2, 200, 600), geometricError: 50,
          content: { uri: 'a/tileset.json' } },
        { boundingVolume: { box: [10, 0, 0, 5, 0, 0, 0, 4, 0, 0, 0, 3] }, transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 100, 200, 300, 1],
          content: { url: 'b/1.b3dm' }, refine: 'REPLACE',
          children: [{ boundingVolume: { sphere: [1, 2, 3, 7] }, content: { uri: 'b/ä 2.b3dm?x=1' } }] },
        { boundingVolume: reg(8.8, 46.2, 8.9, 46.3, 300, 900), geometricError: 20 },
      ],
    },
  };
  const ix = buildIndex(json, { transform: null });
  const uri = (i) => new TextDecoder().decode(ix.strings.subarray(ix.uriAt[i], ix.uriAt[i + 1]));
  const problems = [];
  if (ix.tiles !== 5) problems.push(`tiles ${ix.tiles}`);
  if (ix.first[0] !== 1 || ix.count[0] !== 3 || ix.first[2] !== 4 || ix.count[2] !== 1) problems.push('children ranges');
  if ((ix.kind[0] & ADD) === 0 || (ix.kind[1] & ADD) === 0 || (ix.kind[2] & ADD) !== 0 || (ix.kind[4] & ADD) !== 0) problems.push('refine inheritance');
  if (ix.error[2] !== 400 || ix.error[4] !== 400 || ix.error[3] !== 20) problems.push(`error inheritance ${Array.from(ix.error)}`);
  if (((ix.kind[1] >> 2) & 3) !== CONTENT.TILESET || ((ix.kind[2] >> 2) & 3) !== CONTENT.TILE || ((ix.kind[3] >> 2) & 3) !== CONTENT.NONE) problems.push('content kinds');
  if (uri(1) !== 'a/tileset.json' || uri(2) !== 'b/1.b3dm' || uri(4) !== 'b/ä 2.b3dm?x=1' || uri(3) !== '') problems.push('uris');
  if ((ix.kind[2] & 3) !== VOLUME.BOX || ix.volumes[ix.volumeAt[2]] !== 110 || ix.volumes[ix.volumeAt[2] + 1] !== 200) problems.push('box through its transform');
  if ((ix.kind[4] & 3) !== VOLUME.SPHERE || ix.sphere[16] !== 101 || ix.sphere[17] !== 202 || ix.sphere[19] !== 7) problems.push('inherited transform on a child');
  if (ix.transformAt[0] !== -1 || ix.transformAt[2] !== 0 || ix.transformAt[4] !== 0) problems.push('transform slots');
  // An external file under a transformed tile continues its transform.
  const ext = buildIndex({ root: { boundingVolume: { sphere: [0, 0, 0, 1] } } }, { transform: [2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 2, 0, 5, 5, 5, 1], refine: 'ADD', geometricError: 9 });
  if (ext.sphere[0] !== 5 || ext.sphere[3] !== 2 || !(ext.kind[0] & ADD) || ext.error[0] !== 9) problems.push('external root inherits');
  if (indexBuffers(ix).length !== 11) problems.push('buffers');
  // regionBound against points of random regions, everywhere on the earth.
  let outside = 0, looser = 0;
  const c = new Float64Array(3), p = new Float64Array(3);
  const { regionSphere } = await import('../js/engine/bounds.js');
  const c2 = new Float64Array(3);
  for (let k = 0; k < 4000; k++) {
    const lat = -85 + ((k * 7919) % 1700) / 10, lon = -180 + ((k * 104729) % 3590) / 10;
    const w = 10 ** (-4 + ((k * 31) % 42) / 10), h = 10 ** (-4 + ((k * 17) % 42) / 10);
    const rect = { west: lon, east: lon + w, south: lat, north: Math.min(89.9, lat + h) };
    const lo = -400 + (k % 9) * 300, hi = lo + (k % 5) * 700;
    const r = regionBound(rect, lo, hi, c);
    looser = Math.max(looser, r / regionSphere(rect, lo, hi, c2));
    for (let i = 0; i <= 4; i++) for (let j = 0; j <= 4; j++) for (const z of [lo, hi]) {
      geodeticToEcef(rect.west + (i / 4) * w, rect.south + (j / 4) * (rect.north - rect.south), z, p);
      outside = Math.max(outside, Math.hypot(p[0] - c[0], p[1] - c[1], p[2] - c[2]) - r);
    }
  }
  if (outside > 0) problems.push(`region bound misses a point by ${outside.toFixed(3)} m`);
  console.log(`tileset index: ${ix.tiles} tiles, ${ix.bytes} B; region bound at most ${((looser - 1) * 100).toFixed(1)}% looser ` +
    `than the 18-point sphere, every point inside — ${problems.length ? `WRONG: ${problems.join('; ')}` : 'as built'}`);
  if (problems.length) process.exitCode = 1;
}

/* ---- 15. what an answer means (core/net.js) and the retry spacing
 * (core/scheduler.js), against a local server. */
{
  const http = await import('node:http');
  const { fetchFile, fetchBytes, retryAfterSeconds } = await import('../js/core/net.js');
  const { retryDelay, hostOf } = await import('../js/core/scheduler.js');
  const server = http.createServer((req, res) => {
    const code = Number(req.url.slice(1)) || 200;
    if (code === 429) res.setHeader('retry-after', '3');
    res.statusCode = code;
    res.end(code === 200 ? 'tile' : '');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}/`;
  const problems = [];
  for (const code of [204, 400, 403, 404, 410]) if ((await fetchFile(base + code)) !== null) problems.push(`${code} not absent`);
  for (const code of [408, 429, 500, 503]) {
    try { await fetchFile(base + code); problems.push(`${code} not an error`); }
    catch (err) { if (!err.retry || err.status !== code) problems.push(`${code}: ${err.message}`); if (code === 429 && err.retryAfter !== 3) problems.push('Retry-After lost'); }
  }
  const body = await fetchBytes(base + '200');
  if (new TextDecoder().decode(body) !== 'tile') problems.push('body');
  try { await fetchFile('http://127.0.0.1:1/'); problems.push('refused connection not an error'); }
  catch (err) { if (!err.retry) problems.push('refused connection not retryable'); }
  const ctl = new AbortController();
  ctl.abort();
  try { await fetchFile(base + '200', { signal: ctl.signal }); problems.push('abort ignored'); }
  catch (err) { if (err.name !== 'AbortError') problems.push(`abort: ${err.name}`); }
  server.close();
  const d = [1, 2, 3].map((a) => retryDelay(a));
  if (!(d[0] >= 500 && d[0] <= 1000 && d[1] >= 1000 && d[1] <= 2000 && d[2] >= 2000 && d[2] <= 4000)) problems.push(`delays ${d}`);
  if (retryDelay(1, 2) !== 2000 || retryDelay(2, 999) !== 60000) problems.push('Retry-After not honoured or not capped');
  if (retryAfterSeconds('7') !== 7 || retryAfterSeconds('nonsense') !== undefined) problems.push('Retry-After parsing');
  if (hostOf('https://wmts.geo.admin.ch/1.0.0/x.jpeg') !== 'wmts.geo.admin.ch') problems.push('hostOf');
  console.log(`answers: 204/400/403/404/410 absent, 408/429/5xx and network failures worth retrying (429's Retry-After kept), ` +
    `aborts recognised; retries after ${d.map((x) => (x / 1000).toFixed(2)).join(', ')} s — ${problems.length ? `WRONG: ${problems.join('; ')}` : 'as built'}`);
  if (problems.length) process.exitCode = 1;
}

/* ---- 16. buffers that go round (core/buffer-pool.js): sizes, reuse, the
 * limit, copies, and a round trip through a real thread with transfers. */
{
  const { BufferPool, Returns } = await import('../js/core/buffer-pool.js');
  const problems = [];
  const pool = new BufferPool(1 << 20);
  const a = pool.take(5000);
  if (a.byteLength !== 8192) problems.push(`5000 bytes came in ${a.byteLength}`);
  if (pool.take(10).byteLength !== 4096) problems.push('smallest class not 4 KB');
  pool.give(a);
  if (pool.take(8000) !== a) problems.push('a spare buffer was not reused');
  pool.give(new ArrayBuffer(5000));      // not one of its sizes
  if (pool.kept !== 0) problems.push('kept a buffer of a size it does not hand out');
  for (let i = 0; i < 4; i++) pool.give(new ArrayBuffer(1 << 19));
  if (pool.kept > 1 << 20) problems.push(`kept ${pool.kept} bytes past its limit`);
  const source = new Float32Array([1, 2, 3, 4.5]);
  const copy = pool.copy(source);
  if (!(copy instanceof Float32Array) || copy.length !== 4 || copy[3] !== 4.5 || copy.buffer.byteLength !== 4096) problems.push('copy');
  // A round trip: filled there, used here, given back, filled again there.
  const { Worker } = await import('node:worker_threads');
  const worker = new Worker(`
    const { parentPort } = require('node:worker_threads');
    import(${JSON.stringify(new URL('../js/core/buffer-pool.js', import.meta.url).href)}).then(({ BufferPool }) => {
      const pool = new BufferPool();
      parentPort.on('message', (m) => {
        if (m.recycle) { for (const b of m.recycle) pool.give(b); return; }
        const v = pool.copy(new Uint8Array(30000).fill(m.fill));
        parentPort.postMessage({ v, reused: pool.stats.reused }, [v.buffer]);
      });
    });`, { eval: true });
  const ask = (fill) => new Promise((r) => { worker.once('message', r); worker.postMessage({ fill }); });
  const returns = new Returns((buffers) => worker.postMessage({ recycle: buffers }, buffers));
  const first = await ask(7);
  if (first.v.length !== 30000 || first.v[29999] !== 7) problems.push('first result');
  returns.give(first.v, first.v);        // twice: sent once
  returns.flush();
  if (first.v.buffer.byteLength !== 0) problems.push('a returned buffer stayed usable here');
  const second = await ask(9);
  if (second.reused !== 1 || second.v[0] !== 9) problems.push(`not filled again there (reused ${second.reused})`);
  await worker.terminate();
  console.log(`buffer pool: 4 KB to 64 MB in powers of two, spares reused and capped, typed copies, ` +
    `a round trip through a thread reuses the buffer — ${problems.length ? `WRONG: ${problems.join('; ')}` : 'as built'}`);
  if (problems.length) process.exitCode = 1;
}

/* ---- 17. the scheduler's staleness check (core/scheduler.js): a job for
 * no tile in particular (a layer's root file, a photo fetched ahead) is
 * never judged, a stale job is called off, and a client whose check throws
 * does not stop the frame. */
{
  const { Scheduler, VIEW, PRELOAD } = await import('../js/core/scheduler.js');
  const problems = [];
  const pending = [];
  const pool = {
    size: 2,
    run(type, payload, { signal } = {}) {
      return new Promise((resolve, reject) => {
        pending.push(resolve);
        signal?.addEventListener('abort', () => reject(Object.assign(new Error('cancelled'), { name: 'AbortError' })), { once: true });
      });
    },
  };
  const scheduler = new Scheduler(pool);
  const judged = [];
  const layer = scheduler.client('layer', { pick: () => false, stale: (item) => { judged.push(item); return item.gone; } });
  const broken = scheduler.client('broken', { pick: () => false, stale: (item) => item.missing.field });
  const realWarn = console.warn, warnings = [];
  console.warn = (...a) => warnings.push(a.join(' '));
  const root = layer.run('tileset-index', {}, { cls: VIEW }).catch((e) => e);
  const ahead = layer.run('prefetch', {}, { cls: PRELOAD }).catch((e) => e);
  const tile = { gone: false };
  const kept = layer.run('feature-tile', {}, { item: tile }).catch((e) => e);
  const old = { gone: true };
  const dropped = layer.run('feature-tile', {}, { item: old }).catch((e) => e);
  broken.run('imagery-tile', {}, { item: {} }).catch(() => {});
  try {
    let t = 1000;
    for (let i = 0; i < 3; i++, t += 150) scheduler.dispatch(t);
  } catch (err) {
    problems.push(`dispatch threw: ${err.message}`);
  }
  console.warn = realWarn;
  if (judged.some((item) => item == null)) problems.push('a job without an item was judged');
  if (!judged.includes(tile)) problems.push('a tile job was not judged');
  await new Promise((r) => setTimeout(r, 0));
  if ((await Promise.race([dropped, 'pending']))?.name !== 'AbortError') problems.push('a stale job was not called off');
  if (warnings.length !== 1) problems.push(`${warnings.length} warnings for the broken check (one wanted)`);
  for (const resolve of pending) resolve({});
  if ((await root)?.name === 'AbortError' || (await ahead)?.name === 'AbortError' || (await kept)?.name === 'AbortError') problems.push('a wanted job was called off');
  console.log(`scheduler staleness: jobs without a tile never judged, stale ones called off, a failing check reported once — ` +
    `${problems.length ? `WRONG: ${problems.join('; ')}` : 'as built'}`);
  if (problems.length) process.exitCode = 1;
}

/* ---- 19. highest points (qm.c, qm_tops): each cell of the grid laid on a
 * tile holds the highest corner of every triangle whose footprint reaches
 * it, so no point of the surface over a cell is above it (what a flight
 * keeps clear of, engine/flight). A jittered tile with a peak, checked
 * against the same rule in JavaScript and against points scattered over
 * every triangle. */
{
  const G = 9, side = ex.qm_tops_size();
  let seed = 11;
  const rand = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296);
  const tu = [], tv = [], th = [];
  const step = QMAX / (G - 1);
  for (let j = 0; j < G; j++) for (let i = 0; i < G; i++) {
    const interior = i > 0 && j > 0 && i < G - 1 && j < G - 1;
    tu.push(Math.round(i * step + (interior ? (rand() - 0.5) * 0.7 * step : 0)));
    tv.push(Math.round(j * step + (interior ? (rand() - 0.5) * 0.7 * step : 0)));
    // A peak off the middle, on slopes.
    const r = Math.hypot(i - 5.3, j - 3.1);
    th.push(Math.round(QMAX * Math.max(0.05, 1 - r / 6) * (0.9 + 0.1 * rand())));
  }
  const tt = [];
  for (let j = 0; j < G - 1; j++) for (let i = 0; i < G - 1; i++) {
    const a = j * G + i, b = a + 1, c = a + G, d = c + 1;
    tt.push(a, b, c, b, d, c);
  }
  const ring = { west: [], south: [], east: [], north: [] };
  tu.forEach((u, k) => {
    if (u === 0) ring.west.push(k);
    if (tv[k] === 0) ring.south.push(k);
    if (u === QMAX) ring.east.push(k);
    if (tv[k] === QMAX) ring.north.push(k);
  });
  const lo = 400, hi = 2900;
  const size = 88 + 4 + G * G * 6 + 4 + tt.length * 2 + Object.values(ring).reduce((sum, e) => sum + 4 + e.length * 2, 0);
  const bytes = new Uint8Array(size + 8), dv = new DataView(bytes.buffer);
  const mid = geodeticToEcef((west + east) / 2, (south + north) / 2, (lo + hi) / 2);
  let o = 0;
  for (const v of mid) { dv.setFloat64(o, v, true); o += 8; }
  dv.setFloat32(24, lo, true); dv.setFloat32(28, hi, true);
  o = 32;
  for (const v of mid) { dv.setFloat64(o, v, true); o += 8; }
  dv.setFloat64(o, 9000, true); o += 8;
  o = 88;
  dv.setUint32(o, G * G, true); o += 4;
  for (const a of [zig(tu), zig(tv), zig(th)]) for (const v of a) { dv.setUint16(o, v, true); o += 2; }
  dv.setUint32(o, tt.length / 3, true); o += 4;
  for (const v of highWater(tt)) { dv.setUint16(o, v, true); o += 2; }
  for (const e of [ring.west, ring.south, ring.east, ring.north]) {
    dv.setUint32(o, e.length, true); o += 4;
    for (const v of e) { dv.setUint16(o, v, true); o += 2; }
  }
  ex.arena_reset();
  const src = ex.arena_alloc(o);
  new Uint8Array(ex.memory.buffer).set(bytes.subarray(0, o), src);
  const resAt = ex.arena_alloc(ex.qm_result_size());
  const status = ex.qm_decode(src, o, west, south, east, north, 0, 0, 0, 0, resAt);
  const problems = [];
  if (status !== 0) problems.push(`decode status ${status}`);
  const R2 = new DataView(ex.memory.buffer, resAt, ex.qm_result_size());
  const tops = new Uint16Array(ex.memory.buffer, R2.getUint32(100, true), side * side).slice();
  // The same rule, in JavaScript.
  const want = new Uint16Array(side * side);
  const cellOf = (q) => Math.min(side - 1, Math.floor((q * side) / (QMAX + 1)));
  for (let t = 0; t < tt.length; t += 3) {
    const k = [tt[t], tt[t + 1], tt[t + 2]], top = Math.max(...k.map((v) => th[v]));
    const i0 = cellOf(Math.min(...k.map((v) => tu[v]))), i1 = cellOf(Math.max(...k.map((v) => tu[v])));
    const j0 = cellOf(Math.min(...k.map((v) => tv[v]))), j1 = cellOf(Math.max(...k.map((v) => tv[v])));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) want[j * side + i] = Math.max(want[j * side + i], top);
  }
  let differ = 0;
  for (let k = 0; k < side * side; k++) if (tops[k] !== want[k]) differ++;
  if (differ) problems.push(`${differ} cells differ from the rule`);
  // Points over every triangle, read the way the terrain reads the grid
  // (a share of the tile's width, sixteenths of it per cell).
  let above = 0, points = 0, slack = Infinity;
  for (let t = 0; t < tt.length; t += 3) {
    const [a, b, c] = [tt[t], tt[t + 1], tt[t + 2]];
    for (let s = 0; s < 40; s++) {
      let p = rand(), q = rand();
      if (p + q > 1) { p = 1 - p; q = 1 - q; }
      const u = tu[a] + (tu[b] - tu[a]) * p + (tu[c] - tu[a]) * q;
      const v = tv[a] + (tv[b] - tv[a]) * p + (tv[c] - tv[a]) * q;
      const h = th[a] + (th[b] - th[a]) * p + (th[c] - th[a]) * q;
      const i = Math.min(side - 1, Math.floor((u / QMAX) * side)), j = Math.min(side - 1, Math.floor((v / QMAX) * side));
      points++;
      if (h > tops[j * side + i] + 1e-9) above++;
      slack = Math.min(slack, tops[j * side + i] - h);
    }
  }
  if (above) problems.push(`${above} of ${points} points above their cell`);
  if (Math.max(...tops) !== Math.max(...th)) problems.push('the highest cell is not the highest vertex');
  console.log(`highest points: ${side}x${side} cells, ${points} points over ${tt.length / 3} triangles all at or under their cell ` +
    `(closest ${(slack / QMAX * (hi - lo)).toFixed(2)} m under), the rule matched in every cell — ` +
    `${problems.length ? `WRONG: ${problems.join('; ')}` : 'as built'}`);
  if (problems.length) process.exitCode = 1;
}

/* ---- 20. vector tiles (mvt.c, formats/vector-tile.js): the made-up town of
 * the stand-in tiles (tools/mock-vector.mjs) and a real tile, the Gotthard
 * portals at Göschenen (tools/fixtures, trimmed to the layers used). Every
 * grid cell lists every segment whose widest drawing reaches it, lowest
 * priority first; pieces cut at junctions are joined into lines; the length
 * along a line is its length, within the stretch that keeps the dashes in
 * step across tiles, and the two sides of a tile edge agree on it; the
 * attributes come through; a tile with no lines has no block; and broken
 * bytes are refused, not read past. */
{
  const { Core } = await import('../js/core/wasm.js');
  const { decodeVectorTile, BLOCK, ATTR, LINK, schemaTables } = await import('../js/formats/vector-tile.js');
  const { TRANSPORT } = await import('../js/adapters/swisstopo-transport.js');
  const { encodeVectorTile } = await import('../tools/mock-vector.mjs');
  const core = new Core(new WebAssembly.Instance(mod, {}));
  const kinds = schemaTables(TRANSPORT).kinds;
  const PERIOD = 18, MARGIN = 2;
  const problems = [];
  const decodeAt = (bytes, z, x, y) => decodeVectorTile(core, bytes, { z, x, y, schema: TRANSPORT, margin: MARGIN });
  const words = (r) => {
    const u32 = new Uint32Array(r.block.buffer, r.block.byteOffset, r.size / 4);
    return { u32, f32: new Float32Array(u32.buffer, u32.byteOffset, u32.length), u16: new Uint16Array(u32.buffer, u32.byteOffset, u32.length * 2) };
  };
  const segmentsOf = (r) => {
    const { u32, f32 } = words(r), s0 = u32[BLOCK.segmentsOff] / 4, out = [];
    for (let i = 0; i < u32[BLOCK.segmentCount]; i++) {
      const o = s0 + i * 8;
      out.push({ ax: f32[o], ay: f32[o + 1], bx: f32[o + 2], by: f32[o + 3], s0: f32[o + 4], s1: f32[o + 5], attr: u32[o + 6], link: u32[o + 7] });
    }
    return out;
  };
  const near2 = (px, py, g) => {
    const dx = g.bx - g.ax, dy = g.by - g.ay, l2 = dx * dx + dy * dy;
    const t = l2 > 0 ? Math.max(0, Math.min(1, ((px - g.ax) * dx + (py - g.ay) * dy) / l2)) : 0;
    return (g.ax + dx * t - px) ** 2 + (g.ay + dy * t - py) ** 2;
  };
  let seed = 7;
  const rand = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296);
  // The grid, the order, the lengths along: what every block must hold to.
  const checkBlock = (name, r) => {
    const { u32, f32, u16 } = words(r), segs = segmentsOf(r);
    const grid = u32[BLOCK.grid], E = u32[BLOCK.extent], mpu = f32[BLOCK.metresPerUnit], cell = E / grid;
    const c0 = u32[BLOCK.cellsOff] / 4, r0 = u32[BLOCK.refsOff] / 2;
    let missed = 0, pairs = 0, disorder = 0, worstStretch = 0;
    for (let t = 0; t < 3000; t++) {
      const px = rand() * E, py = rand() * E;
      const w = u32[c0 + Math.min(grid - 1, Math.floor(py / cell)) * grid + Math.min(grid - 1, Math.floor(px / cell))];
      const listed = new Set();
      for (let k = 0; k < (w & 255); k++) listed.add(u16[r0 + (w >>> 8) + k]);
      segs.forEach((g, i) => {
        const reach = (kinds[ATTR.kind(g.attr)].half + MARGIN) / mpu;
        if (near2(px, py, g) > reach * reach) return;
        pairs++;
        if (!listed.has(i)) missed++;
      });
    }
    for (let c = 0; c < grid * grid; c++) {
      const w = u32[c0 + c];
      for (let k = 1; k < (w & 255); k++) {
        const a = segs[u16[r0 + (w >>> 8) + k - 1]], b = segs[u16[r0 + (w >>> 8) + k]];
        if (kinds[ATTR.kind(a.attr)].priority > kinds[ATTR.kind(b.attr)].priority) disorder++;
      }
    }
    for (const g of segs) {
      const len = Math.hypot(g.bx - g.ax, g.by - g.ay) * mpu;
      if (len > 1) worstStretch = Math.max(worstStretch, Math.abs((g.s1 - g.s0) / len - 1));
    }
    if (missed) problems.push(`${name}: ${missed} of ${pairs} segments within reach of a point not listed in its cell`);
    if (disorder) problems.push(`${name}: ${disorder} cells out of priority order`);
    if (worstStretch > 0.08) problems.push(`${name}: a length along stretched ${(worstStretch * 100).toFixed(1)}%`);
    return { segs, pairs, worstStretch, mpu, E };
  };

  // The stand-in town and its eastern neighbour.
  const A = encodeVectorTile(14, 8592, 5817), B = encodeVectorTile(14, 8593, 5817);
  const ra = decodeAt(A.bytes, 14, 8592, 5817), rb = decodeAt(B.bytes, 14, 8593, 5817);
  const ca = checkBlock('stand-in', ra), cb = checkBlock('stand-in east', rb);
  const tally = {};
  for (const g of ca.segs) { const id = kinds[ATTR.kind(g.attr)].id; tally[id] = (tally[id] || 0) + 1; }
  if (!tally.minor || !tally.primary || !tally.tram) problems.push(`stand-in kinds ${JSON.stringify(tally)}`);
  // One line per street: pieces cut at every junction are joined across it.
  if (ra.stats.lines * 10 > ra.stats.features) problems.push(`${ra.stats.features} pieces made ${ra.stats.lines} lines`);
  // Across the shared edge: the same crossings, the dashes in step.
  const crossings = (r, edge) => segmentsOf(r).filter((g) => (edge === 'east' ? g.link & (1 << 23) && Math.abs(g.bx - ca.E) < 0.01 : g.link & (1 << 22) && Math.abs(g.ax) < 0.01))
    .map((g) => ({ y: edge === 'east' ? g.by : g.ay, s: edge === 'east' ? g.s1 : g.s0, kind: ATTR.kind(g.attr) }));
  const east = crossings(ra, 'east'), west = crossings(rb, 'west');
  let matched = 0, worstPhase = 0;
  for (const c of east) {
    const o = west.find((w) => Math.abs(w.y - c.y) < 1 && w.kind === c.kind);
    if (!o) continue;
    matched++;
    const d = Math.abs(((c.s - o.s) % PERIOD + PERIOD * 1.5) % PERIOD - PERIOD / 2);
    worstPhase = Math.max(worstPhase, d);
  }
  if (!east.length || matched < east.length) problems.push(`${matched} of ${east.length} crossings of the shared edge found on both sides`);
  if (worstPhase > 0.3) problems.push(`dashes out of step across the edge by ${worstPhase.toFixed(2)} m`);

  // The real tile: Göschenen, where the Gotthard's rail and road tunnels begin.
  const real = fs.readFileSync(new URL('../tools/fixtures/vt-goeschenen-14-8582-5785.pbf', import.meta.url));
  const rr = decodeAt(real, 14, 8582, 5785);
  const cr = checkBlock('Göschenen', rr);
  const metres = {};
  for (const g of cr.segs) {
    const k = `${kinds[ATTR.kind(g.attr)].id}${['', ' bridge', ' tunnel', ' ford'][ATTR.brunnel(g.attr)]}`;
    metres[k] = (metres[k] || 0) + Math.hypot(g.bx - g.ax, g.by - g.ay) * cr.mpu;
  }
  const tunnelLayers = new Set(cr.segs.filter((g) => ATTR.brunnel(g.attr) === 2).map((g) => ATTR.layer(g.attr)));
  if (!(metres['rail tunnel'] > 3000) || !(metres['trunk tunnel'] > 1000) || !(metres['rack tunnel'] > 300)) {
    problems.push(`Göschenen tunnels: ${JSON.stringify(Object.fromEntries(Object.entries(metres).map(([k, v]) => [k, Math.round(v)])))}`);
  }
  if (!tunnelLayers.has(-2) || !tunnelLayers.has(-3)) problems.push(`tunnel layers ${[...tunnelLayers]}`);
  // (5.18x's fifth fix) Where a way goes into a tunnel its piece there is marked (LINK intoA, intoB: its paint ends
  // straight across there, vector.wgsl): only pieces not in one, each next to a piece of its line in one, or at its
  // line's end (a tunnel starting there).
  const inTunnel = (g) => ATTR.brunnel(g.attr) === 2;
  let intos = 0, wrongInto = 0;
  cr.segs.forEach((g, i) => {
    for (const [into, end, next] of [[LINK.intoA, LINK.endA(g.link) || LINK.cutA(g.link), cr.segs[i - 1]], [LINK.intoB, LINK.endB(g.link) || LINK.cutB(g.link), cr.segs[i + 1]]]) {
      if (!into(g.link)) continue;
      intos++;
      if (inTunnel(g) || !(end || (next && LINK.line(next.link) === LINK.line(g.link) && inTunnel(next)))) wrongInto++;
    }
  });
  if (!(intos >= 4 && wrongInto === 0)) problems.push(`Göschenen: ${intos} ways marked going into a tunnel, ${wrongInto} wrongly`);
  const town = cr.segs.filter((g) => ATTR.town(g.attr)).length;

  // Nothing there: no block. Broken bytes: refused.
  const empty = decodeAt(encodeVectorTile(14, 8583, 5802).bytes, 14, 8583, 5802);
  if (empty.block !== null || empty.size !== 0) problems.push('an empty tile has a block');
  let refused = 0;
  for (const bad of [real.subarray(0, real.length >> 1), Uint8Array.from({ length: 4000 }, () => (rand() * 256) | 0)]) {
    try { decodeAt(bad, 14, 8582, 5785); } catch (err) { if (/malformed/.test(err.message)) refused++; }
  }
  if (refused < 1) problems.push('broken bytes were read as a tile');

  console.log(`vector tiles: stand-in ${ra.stats.features} pieces → ${ra.stats.lines} lines, ${ra.stats.segments} segments in ${ra.stats.ms.toFixed(1)} ms; ` +
    `${ca.pairs + cb.pairs + cr.pairs} point-segment pairs all listed; ${matched} edge crossings in step (worst ${worstPhase.toFixed(2)} m); ` +
    `Göschenen ${rr.stats.segments} segments in ${rr.stats.ms.toFixed(1)} ms, rail tunnel ${Math.round(metres['rail tunnel'] || 0)} m, ` +
    `road tunnel ${Math.round(metres['trunk tunnel'] || 0)} m, rack ${Math.round(metres['rack tunnel'] || 0)} m, ${town} segments in town; ` +
    `${refused} of 2 broken tiles refused — ${problems.length ? `WRONG: ${problems.join('; ')}` : 'as built'}`);
  if (problems.length) process.exitCode = 1;
}

/* ---- 20b. railway switches (switches.c, turnouts.c): a yard made up where
 * real turnouts' tracks run, its points rounded to tile units as the data's
 * are. Each branch leaves its track along it, turns at most half a degree at
 * a point and passes the data's points closely; a crossover does so at both
 * its ends. A switch on a bridge, a tram's, one at the tile's edge and those
 * of a zoom seen only from far keep the data's points. */
{
  const { Core } = await import('../js/core/wasm.js');
  const { decodeVectorTile, BLOCK } = await import('../js/formats/vector-tile.js');
  const { TRANSPORT } = await import('../js/adapters/swisstopo-transport.js');
  const { encodeLines } = await import('../tools/mock-vector.mjs');
  const core = new Core(new WebAssembly.Instance(mod, {}));
  const problems = [], RAIL = { class: 'rail', subclass: 'rail' };
  // A tile of these lines decoded: its lines' points in metres.
  const decode = (features, z = 14) => {
    const vt = decodeVectorTile(core, encodeLines(features), { z, x: 8601 >> (14 - z), y: 5817 >> (14 - z), schema: TRANSPORT });
    const u = new Uint32Array(vt.block.buffer, vt.block.byteOffset, vt.size / 4), f = new Float32Array(u.buffer, u.byteOffset, u.length);
    const m = f[BLOCK.metresPerUnit], lines = [];
    for (let l = 0; l < u[BLOCK.lineCount]; l++) {
      const first = u[BLOCK.segmentsOff] / 4 + u[u[BLOCK.linesOff] / 4 + l * 4] * 8, count = u[u[BLOCK.linesOff] / 4 + l * 4 + 1];
      const pts = [[f[first] * m, f[first + 1] * m]];
      for (let i = 0; i < count; i++) pts.push([f[first + i * 8 + 2] * m, f[first + i * 8 + 3] * m]);
      lines.push(pts);
    }
    return { stats: vt.stats, lines, m };
  };
  const M = decode([{ points: [[0, 0], [100, 0]], tags: RAIL }]).m;
  // A track east along y, its pieces ending at each of xs; a branch off it at x with the way of a turnout of radius R and
  // angle a (its side 1 up, -1 down); a crossover of two such turnouts up to a track 11 units on, and where it ends.
  const track = (y, xs, tags = RAIL) => xs.slice(1).map((x, i) => ({ points: [[xs[i], y], [x, y]], tags }));
  const along = (x, y, R, a, side, s) => {
    const h = Math.min(s / R, a), on = s - h * R;
    return [Math.round(x + (R * Math.sin(h) + on * Math.cos(h)) / M), Math.round(y - side * (R * (1 - Math.cos(h)) + on * Math.sin(h)) / M)];
  };
  const branch = (x, y, R, a, side, tags = RAIL) => ({ points: [0, 22, 45, 80, 200].map((s) => along(x, y, R, a, side, s)), tags });
  const R9 = 300, A9 = Math.atan(1 / 9), gap = 11 * M, straight = (gap - 2 * R9 * (1 - Math.cos(A9))) / Math.sin(A9);
  const across = Math.round((2 * R9 * Math.sin(A9) + straight * Math.cos(A9)) / M);
  const crossover = (x, y) => ({ points: [[x, y], along(x, y, R9, A9, 1, 25), along(x, y, R9, A9, 1, R9 * A9 + straight), [x + across, y - 11]], tags: RAIL });
  const branches = [branch(700, 1000, R9, A9, 1), branch(1700, 1000, 500, Math.atan(1 / 12), -1), branch(2700, 1000, 185, Math.atan(1 / 8), 1), crossover(1000, 2000)];
  const yard = [...track(1000, [200, 700, 1700, 2700, 3800]), ...track(2000, [200, 1000, 3800]), ...track(1989, [200, 1000 + across, 3800]), ...branches];
  const { stats, lines } = decode(yard);
  if (stats.switches !== 5 || stats.turnouts !== 5) problems.push(`${stats.turnouts} of ${stats.switches} switches laid (5 of 5 expected)`);
  const heading = (a, b) => Math.atan2(b[1] - a[1], b[0] - a[0]), turned = (a) => Math.abs(Math.atan(Math.tan(a))) * 180 / Math.PI;
  const off = (q, pts) => Math.min(...pts.slice(1).map((b, i) => {
    const a = pts[i], dx = b[0] - a[0], dy = b[1] - a[1], t = Math.max(0, Math.min(1, ((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / (dx * dx + dy * dy)));
    return Math.hypot(a[0] + t * dx - q[0], a[1] + t * dy - q[1]);
  }));
  const onTrack = (p) => [1000, 2000, 1989].some((y) => Math.abs(p[1] - y * M) < 0.01);
  let leaves = 0, bends = 0, strays = 0;
  for (const b of branches) {
    const data = b.points.map(([x, y]) => [x * M, y * M]);
    const line = lines.find((pts) => pts.some((p) => Math.abs(p[1] - pts[0][1]) > 1) && data.every((q) => off(q, pts) < 3));
    if (!line) { problems.push(`the branch at ${b.points[0]} is not near its data`); continue; }
    for (const [p, q] of [[line[0], line[1]], [line.at(-1), line.at(-2)]]) if (onTrack(p)) leaves = Math.max(leaves, turned(heading(p, q)));
    for (let i = 1; i + 1 < line.length; i++) bends = Math.max(bends, turned(heading(line[i], line[i + 1]) - heading(line[i - 1], line[i])));
    strays = Math.max(strays, ...data.filter((q) => !onTrack(q)).map((q) => off(q, line)));   // its toe may slide back along the track
  }
  if (!(leaves > 0 && leaves < 0.3)) problems.push(`a branch leaves its track at ${leaves.toFixed(2)} degrees`);
  if (!(bends < 0.7)) problems.push(`a branch bends ${bends.toFixed(2)} degrees at a point`);
  if (!(strays < 0.75)) problems.push(`a branch passes its data ${strays.toFixed(2)} m off`);
  // Left as the data has them: on a bridge, a tram's, at the tile's edge; and all of them at zoom 13.
  const TRAM = { class: 'transit', subclass: 'tram' };
  const kept = [
    ['on a bridge', 1, [...track(1000, [200, 700, 3800]), branch(700, 1000, R9, A9, 1, { ...RAIL, brunnel: 'bridge', layer: 1 })]],
    ['of a tram', 0, [...track(1000, [200, 700, 3800], TRAM), branch(700, 1000, R9, A9, 1, TRAM)]],
    ['at the edge', 0, [...track(4080, [200, 700, 3800]), branch(700, 4080, R9, A9, 1)]],
  ];
  for (const [name, found, features] of kept) {
    const t = decode(features), want = features.at(-1).points;
    if (t.stats.switches !== found || t.stats.turnouts !== 0) problems.push(`a switch ${name}: ${t.stats.turnouts} of ${t.stats.switches} laid`);
    if (!t.lines.some((pts) => pts.length === want.length && want.every(([x, y], i) => Math.hypot(pts[i][0] - x * M, pts[i][1] - y * M) < 1e-3))) problems.push(`a switch ${name} lost its data's points`);
  }
  const far = decode(yard, 13).stats;
  if (far.turnouts) problems.push(`${far.turnouts} turnouts at zoom 13`);
  console.log(`railway switches: ${stats.turnouts} of ${stats.switches} laid as turnouts, leaving their tracks at ${leaves.toFixed(2)} degrees at most, ` +
    `bending ${bends.toFixed(2)} at a point, ${strays.toFixed(2)} m off the data's points; on a bridge, a tram's, at the tile's edge and at zoom 13 left alone — ` +
    `${problems.length ? `WRONG: ${problems.join('; ')}` : 'as built'}`);
  if (problems.length) process.exitCode = 1;
}

/* ---- 21. roads cut into the terrain (shape.c, engine/vector/pieces.js):
 * a stand-in hillside of 30% with a road along it, and a real tile under
 * Göschenen with the real roads over it (tools/fixtures). Across the road
 * the ground is level after; along it, it keeps its height; the surface
 * stays closed (every edge inside it shared by two triangles, or by a
 * corner lying on it at its height); and physics' index (qm_ground) has
 * exactly the triangles the drawn tile has (qm_decode). */
{
  const { Core } = await import('../js/core/wasm.js');
  const { decodeVectorTile, schemaTables } = await import('../js/formats/vector-tile.js');
  const { TRANSPORT } = await import('../js/adapters/swisstopo-transport.js');
  const { piecesFor, PIECE_FLOATS } = await import('../js/engine/vector/pieces.js');
  const core = new Core(new WebAssembly.Instance(mod, {}));
  const problems = [];
  const Qm = 32767;
  // A tile's shaped mesh through qm_ground (u, v, h, triangles), and the
  // triangle count qm_decode draws with the same pieces.
  const shapeOf = (bytes, rect, pieces, profiles = null) => {
    core.reset();
    const src = core.write(bytes);
    const roads = pieces ? core.write(new Uint8Array(pieces.buffer, pieces.byteOffset, pieces.byteLength)) : 0;
    const given = profiles ? core.write(new Uint8Array(profiles.buffer, profiles.byteOffset, profiles.byteLength)) : 0;
    const res = core.alloc(core.exports.qm_ground_size());
    const status = core.exports.qm_ground(src, bytes.byteLength, rect.west, rect.south, rect.east, rect.north, roads, pieces ? pieces.length / PIECE_FLOATS : 0, res,
      given, profiles ? profiles.length / 3 : 0);
    core.sync();
    const r = new DataView(core.buffer, res, 64);
    const n = r.getUint32(8, true), tc = r.getUint32(12, true), uvh = r.getUint32(16, true), io = r.getUint32(20, true), wide = r.getUint32(24, true);
    const q = new Uint16Array(core.buffer.slice(uvh, uvh + n * 6));
    const idx = wide ? new Uint32Array(core.buffer.slice(io, io + tc * 12)) : new Uint16Array(core.buffer.slice(io, io + tc * 6));
    return { status, n, tc, u: q.subarray(0, n), v: q.subarray(n, 2 * n), h: q.subarray(2 * n), idx, minH: r.getFloat32(0, true), maxH: r.getFloat32(4, true) };
  };
  const drawnTriangles = (bytes, rect, pieces) => {
    core.reset();
    const src = core.write(bytes);
    const roads = pieces ? core.write(new Uint8Array(pieces.buffer, pieces.byteOffset, pieces.byteLength)) : 0;
    const res = core.alloc(core.exports.qm_result_size());
    core.exports.qm_decode(src, bytes.byteLength, rect.west, rect.south, rect.east, rect.north, 0, roads, pieces ? pieces.length / PIECE_FLOATS : 0, 0, res);
    core.sync();
    const r = new DataView(core.buffer, res, core.exports.qm_result_size());
    return { triangles: r.getUint32(104 + 4 * 5, true) + r.getUint32(104 + 4 * 7, true), added: r.getUint32(104 + 4 * 7, true), used: r.getUint32(104 + 8, true) };
  };
  const heightAt = (m, x, y) => {
    for (let k = 0; k < m.idx.length; k += 3) {
      const a = m.idx[k], b = m.idx[k + 1], c = m.idx[k + 2];
      const d = (m.v[b] - m.v[c]) * (m.u[a] - m.u[c]) + (m.u[c] - m.u[b]) * (m.v[a] - m.v[c]);
      if (d === 0) continue;
      const l1 = ((m.v[b] - m.v[c]) * (x - m.u[c]) + (m.u[c] - m.u[b]) * (y - m.v[c])) / d;
      const l2 = ((m.v[c] - m.v[a]) * (x - m.u[c]) + (m.u[a] - m.u[c]) * (y - m.v[c])) / d;
      if (l1 < -1e-7 || l2 < -1e-7 || 1 - l1 - l2 < -1e-7) continue;
      return m.minH + ((l1 * m.h[a] + l2 * m.h[b] + (1 - l1 - l2) * m.h[c]) / Qm) * (m.maxH - m.minH);
    }
    return NaN;
  };
  // Edges inside the tile used once, and the worst height step where a corner lies on one.
  const openings = (m) => {
    const edges = new Map();
    for (let k = 0; k < m.idx.length; k += 3) for (let e = 0; e < 3; e++) {
      const a = m.idx[k + e], b = m.idx[k + (e + 1) % 3], key = a < b ? a * 1e6 + b : b * 1e6 + a;
      edges.set(key, (edges.get(key) || 0) + 1);
    }
    let open = 0, step = 0;
    for (const [key, count] of edges) {
      if (count !== 1) continue;
      const a = Math.floor(key / 1e6), b = key % 1e6;
      if ((m.u[a] === 0 && m.u[b] === 0) || (m.u[a] === Qm && m.u[b] === Qm) || (m.v[a] === 0 && m.v[b] === 0) || (m.v[a] === Qm && m.v[b] === Qm)) continue;
      open++;
      const ex = m.u[b] - m.u[a], ey = m.v[b] - m.v[a], l2 = ex * ex + ey * ey;
      for (let c = 0; c < m.n; c++) {
        const t = ((m.u[c] - m.u[a]) * ex + (m.v[c] - m.v[a]) * ey) / l2;
        if (c === a || c === b || t <= 0 || t >= 1 || Math.abs((m.u[c] - m.u[a]) * ey - (m.v[c] - m.v[a]) * ex) / Math.sqrt(l2) > 0.6) continue;
        step = Math.max(step, Math.abs(m.h[c] - (m.h[a] + (m.h[b] - m.h[a]) * t)) * (m.maxH - m.minH) / Qm);
      }
    }
    return { open, step };
  };
  const kinds = schemaTables(TRANSPORT).kinds.map((k) => (k.shape ? { shape: true, half: k.width / 2, bench: k.bench, grade: k.grade, priority: k.priority } : null));
  const halfWidths = TRANSPORT.widthClasses.widths.map((w) => w / 2);

  // (a) The stand-in hillside: 30% up to the north, a road along it.
  const hw = 8.60, hs = 46.60, size = 0.0027466;
  const hrect = { west: hw, south: hs, east: hw + size, north: hs + size };
  const mLat = 111132 * size, mLon = 111320 * Math.cos(hs * Math.PI / 180) * size;
  const N = 33, us = [], vs = [], hq = [];
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) { us.push(Math.round(i / (N - 1) * Qm)); vs.push(Math.round(j / (N - 1) * Qm)); hq.push(Math.round(j / (N - 1) * Qm)); }
  const ht = [];
  for (let j = 0; j < N - 1; j++) for (let i = 0; i < N - 1; i++) { const a = j * N + i; ht.push(a, a + 1, a + N + 1, a, a + N + 1, a + N); }
  const order = [], map = new Map();
  const ren = ht.map((t) => { if (!map.has(t)) { map.set(t, order.length); order.push(t); } return map.get(t); });
  const zz = (arr) => { let prev = 0; return arr.map((x) => { const d = x - prev; prev = x; return ((d << 1) ^ (d >> 31)) & 0xffff; }); };
  let hwm = 0; const codes = ren.map((x) => { const c = hwm - x; if (c === 0) hwm++; return c; });
  const nv = order.length, side = (pred) => order.map((k, i) => (pred(us[k], vs[k]) ? i : -1)).filter((i) => i >= 0);
  const edges4 = [side((u) => u === 0), side((u, v) => v === 0), side((u) => u === Qm), side((u, v) => v === Qm)];
  // The tile with these heights (0..Qm a grid point) between `low` and `high` metres.
  const tileOf = (heights, low, high) => {
    const bytes = new Uint8Array(88 + 4 + nv * 6 + 2 + 4 + codes.length * 2 + edges4.reduce((a, e) => a + 4 + e.length * 2, 0)), d = new DataView(bytes.buffer);
    d.setFloat32(24, low, true); d.setFloat32(28, high, true);
    let o = 88;
    d.setUint32(o, nv, true); o += 4;
    for (const arr of [zz(order.map((k) => us[k])), zz(order.map((k) => vs[k])), zz(order.map((k) => heights[k]))]) for (const x of arr) { d.setUint16(o, x, true); o += 2; }
    if (o % 2) o++;
    d.setUint32(o, codes.length / 3, true); o += 4;
    for (const c of codes) { d.setUint16(o, c, true); o += 2; }
    for (const e of edges4) { d.setUint32(o, e.length, true); o += 4; for (const x of e) { d.setUint16(o, x, true); o += 2; } }
    return bytes.subarray(0, o);
  };
  const hillBytes = tileOf(hq, 1000, 1000 + 0.3 * mLat);
  const road = new Float32Array([-1000, 0.45 * Qm, Qm + 1000, 0.55 * Qm, 0, mLon * 1.06, 3.0, 0.12, 40, 0]);
  const before = shapeOf(hillBytes.slice(), hrect, null), after = shapeOf(hillBytes.slice(), hrect, road);
  // Across the road (square to it) 2.4 m either side of its middle, along all of it.
  const rdx = (road[2] - road[0]) / Qm * mLon, rdy = (road[3] - road[1]) / Qm * mLat, rl = Math.hypot(rdx, rdy);
  const pu = (-rdy / rl) * 2.4 / mLon * Qm, pv = (rdx / rl) * 2.4 / mLat * Qm;
  let worstTilt = 0, worstAlong = 0;
  for (let f = 0.05; f < 0.96; f += 0.05) {
    const cx = f * Qm, cy = road[1] + (road[3] - road[1]) * ((cx - road[0]) / (road[2] - road[0]));
    const tilt = Math.abs(heightAt(after, cx + pu, cy + pv) - heightAt(after, cx - pu, cy - pv)) / 4.8;
    worstTilt = Math.max(worstTilt, tilt);
    worstAlong = Math.max(worstAlong, Math.abs(heightAt(after, cx, cy) - heightAt(before, cx, cy)));
  }
  const hillOpen = openings(after);
  // (a2) The faces beside it marked for the shader (qm.c: the vertices' last
  // channel, 0.25 none, above a cut, below a fill): both kinds, on the
  // hillside's two sides.
  let cutMarks = 0, fillMarks = 0;
  {
    core.reset();
    const src = core.write(hillBytes.slice());
    const roads = core.write(new Uint8Array(road.buffer, road.byteOffset, road.byteLength));
    const res = core.alloc(core.exports.qm_result_size());
    core.exports.qm_decode(src, hillBytes.byteLength, hrect.west, hrect.south, hrect.east, hrect.north, 0, roads, 1, 0, res);
    core.sync();
    const r = new DataView(core.buffer, res, core.exports.qm_result_size());
    const vc = r.getUint32(64, true), vo = r.getUint32(72, true);
    for (let i = 0; i < vc; i++) {
      const w = new DataView(core.buffer, vo + i * 24 + 22, 2).getUint16(0, true);
      if (w >= 32768) continue;              // a skirt
      if (w > 16384 + 2048) cutMarks++;
      else if (w < 16384 - 2048) fillMarks++;
    }
  }
  if (!(cutMarks > 0 && fillMarks > 0)) problems.push(`faces marked: ${cutMarks} cut, ${fillMarks} fill`);
  /* A pin as engine/vector/pieces.js hands it over: a piece of priority -1, with the stretch of its line it has a say
   * over (all of it here) where a piece has its second end. */
  const pinAt = (u, v, s, z, side, grade, { line = 0, from = -1e9, to = 1e9 } = {}) => [u, v, from, to, s, z, side, grade, -1, line];
  // (a3) A pin (a bridge's deck, engine/vector/bridges.js): 2 m above the
  // road's own height at its middle; the road takes it there and eases back
  // onto its own profile within the ramp: as fast as its kind may climb
  // (5.22c: this road's 12%, 17 m), a railway at 6% all the same (33 m), and
  // steps, however steep, over 12 m at least.
  const sMid = road[5] / 2;
  const pinZ = heightAt(after, Qm / 2, road[1] + (road[3] - road[1]) * ((Qm / 2 - road[0]) / (road[2] - road[0]))) + 2;
  const pinnedAs = (grade) => shapeOf(hillBytes.slice(), hrect, new Float32Array([...road.map((v, k) => (k === 7 ? grade : v)), ...pinAt(Qm / 2, Qm / 2, sMid, pinZ, 0, 0)]));
  const pinned = pinnedAs(road[7]);
  const along = (m, ds) => {
    const f = (sMid + ds) / road[5], cx = road[0] + (road[2] - road[0]) * f, cy = road[1] + (road[3] - road[1]) * f;
    return heightAt(m, cx, cy);
  };
  const atPin = along(pinned, 0) - pinZ;
  if (!(Math.abs(atPin) < 0.05)) problems.push(`the pinned road is ${atPin.toFixed(2)} m off the pin`);
  const ramps = [[road[7], 2 / road[7]], [0.04, 2 / 0.06], [1, 12]].map(([grade, long]) => {
    const g = grade === road[7] ? pinned : pinnedAs(grade), up = (d) => along(g, d) - along(after, d), half = up(long / 2), past = Math.max(...[1, 6, 12].map((d) => Math.abs(up(long + d))));
    if (!(half > 0.5 && half < 1.5 && past < 0.05)) problems.push(`a pin on a road of a kind climbing ${grade}: raised ${half.toFixed(2)} m half its ramp of ${long.toFixed(0)} m on, ${past.toFixed(2)} m past it`);
    return `${half.toFixed(2)} m ${(long / 2).toFixed(0)} m on and ${past.toFixed(3)} past ${long.toFixed(0)} m (climbing ${(100 * grade).toFixed(0)}%)`;
  });
  // (a4) A tunnel's portal (engine/vector/portals.js: its side ±2) 7 m under the road's own height there: met all
  // the same (the road cut down to the floor); a deck as far off is not.
  const deep = pinZ - 9;
  const portal = shapeOf(hillBytes.slice(), hrect, new Float32Array([...road, ...pinAt(Qm / 2, Qm / 2, sMid, deep, 2, 0)]));
  const deck = shapeOf(hillBytes.slice(), hrect, new Float32Array([...road, ...pinAt(Qm / 2, Qm / 2, sMid, deep, 1, 0)]));
  const atPortal = along(portal, 0) - deep, deckLeft = along(deck, 0) - along(after, 0);
  if (!(Math.abs(atPortal) < 0.05)) problems.push(`the road is ${atPortal.toFixed(2)} m off a portal's floor 7 m under it`);
  if (!(Math.abs(deckLeft) < 0.05)) problems.push(`a deck 7 m under the road moved it ${deckLeft.toFixed(2)} m`);
  // (a4b) A floor (5.18n: a way crossing over a tunnel's tube, side 4, its grade field its hold) 3 m over the road's own
  // height at its middle, held 5 m either way: the road at it there and 4 m off, its own again past the hold and its
  // ramp (5 + 25 m); one 2 m under the road moves nothing (a floor only lifts).
  const floorPin = (dz) => shapeOf(hillBytes.slice(), hrect, new Float32Array([...road, ...pinAt(Qm / 2, Qm / 2, sMid, along(after, 0) + dz, 4, 5)]));
  const lifted = floorPin(3), lowFloor = floorPin(-2);
  const atFloor = Math.max(...[-4, 0, 4].map((ds) => Math.abs(along(lifted, ds) - (along(after, 0) + 3))));
  const pastFloor = Math.abs(along(lifted, 32) - along(after, 32)), floorHalf = along(lifted, 17) - along(after, 17);
  const underMoved = Math.max(...[-10, 0, 10].map((ds) => Math.abs(along(lowFloor, ds) - along(after, ds))));
  if (!(atFloor < 0.05 && pastFloor < 0.05 && floorHalf > 1 && floorHalf < 2 && underMoved < 0.01))
    problems.push(`a floor 3 m over the road: ${JSON.stringify({ atFloor, floorHalf, pastFloor, underMoved })}`);
  const floorLine = `a floor 3 m up held to ${atFloor.toFixed(3)} m over its hold, ${floorHalf.toFixed(2)} m 17 m on, ${pastFloor.toFixed(3)} m 32 m on, one under the road moving it ${underMoved.toFixed(3)} m`;
  // (a4c) Earth filled in over a tube (5.18w: a line of the least priority, vector/portals.js FILL_PRIORITY, pinned at
  // its height at both ends and its middle): across the 30% hillside, 3 m either side held, at the ground's height under
  // its middle: the low side raised to it, the high side left where it is (nothing dug), the ground nowhere lowered.
  const fillAt = heightAt(before, Qm / 2, Qm / 2), fillLen = 0.4 * mLon;
  const earth = shapeOf(hillBytes.slice(), hrect, new Float32Array([0.3 * Qm, Qm / 2, 0.7 * Qm, Qm / 2, 0, fillLen, 3, 1, 1, 9,
    ...[0.3, 0.5, 0.7].flatMap((f, k) => pinAt(f * Qm, Qm / 2, (fillLen * k) / 2, fillAt, 3, 0, { line: 9 }))]));
  let lowered = 0;
  for (let u = 0.2; u <= 0.8; u += 0.02) for (let v = 0.4; v <= 0.6; v += 0.005) lowered = Math.max(lowered, heightAt(before, u * Qm, v * Qm) - heightAt(earth, u * Qm, v * Qm));
  const southOff = (2 / mLat) * Qm, raised = heightAt(earth, Qm / 2, Qm / 2 - southOff) - heightAt(before, Qm / 2, Qm / 2 - southOff);
  const lowAt = heightAt(earth, Qm / 2, Qm / 2 - southOff) - fillAt, highKept = heightAt(earth, Qm / 2, Qm / 2 + southOff) - heightAt(before, Qm / 2, Qm / 2 + southOff);
  const earthLine = `earth filled in across it: the low side 2 m off raised ${raised.toFixed(2)} m (to ${lowAt.toFixed(3)} m of the line), the high side moved ${highKept.toFixed(3)} m, the ground lowered ${lowered.toFixed(3)} m at most`;
  if (!(raised > 0.4 && Math.abs(lowAt) < 0.05 && Math.abs(highKept) < 0.005 && lowered < 0.005)) problems.push(earthLine);
  // (a4d) A road straight up the 30% hillside into a tunnel at the tile's middle, its floor there 1 m under the ground:
  // pinned to it at the mouth and its level ending square there (5.18x's fifth fix: side ±1.25), nothing of the hillside
  // dug from half a metre behind it on; a bridge's pin (side ±1) there leaves the level's round end, dug into it.
  const mouthAt = heightAt(before, Qm / 2, Qm / 2) - 1, upHill = 0.2 * mLat, north = (m) => Qm / 2 + (m / mLat) * Qm;
  const intoHill = (side) => shapeOf(hillBytes.slice(), hrect, new Float32Array([Qm / 2, 0.3 * Qm, Qm / 2, Qm / 2, 0, upHill, 3, 0.4, 40, 0,
    ...pinAt(Qm / 2, Qm / 2, upHill, mouthAt, side, 0.3)]));
  const dugBy = (m) => Math.max(...[-2.5, 0, 2.5].flatMap((c) => [0.5, 1, 2, 3, 4].map((d) => {
    const u = Qm / 2 + (c / mLon) * Qm; return heightAt(before, u, north(d)) - heightAt(m, u, north(d)); })));
  const squareEnd = intoHill(-1.25), roundEnd = intoHill(-1), atMouth = heightAt(squareEnd, Qm / 2, north(-0.1)) - mouthAt;
  const mouthLine = `a road up it into a tunnel 1 m under the ground ${atMouth.toFixed(2)} m off its floor at the mouth, the hillside behind that dug ${dugBy(squareEnd).toFixed(2)} m (${dugBy(roundEnd).toFixed(2)} m with a round end)`;
  if (!(squareEnd.status === 0 && Math.abs(atMouth) < 0.1 && dugBy(squareEnd) < 0.01 && dugBy(roundEnd) > 0.5)) problems.push(mouthLine);
  // (a4e) Along a tile's edge (5.22a). A road crossing it pinned 2 m under its own height there: held to the pin on the
  // edge too (up to 5.22a the floors' rule undid every pin that lowers a road). And earth over a tube beside the edge of
  // a smaller tile, 4 m of it from the foot of a cliff 5 m high, at the height of the ground over the cliff: nothing
  // stands over that ground (its height fitted to the cliff along the edge, it climbed on past its end, 2 m and more).
  const crossing = new Float32Array([-1000, Qm / 2, Qm / 2, Qm / 2, 0, (0.5 + 1000 / Qm) * mLon, 3, 0.12, 40, 0]), sEdge = (1000 / Qm) * mLon;
  const loweredTo = heightAt(before, 0, Qm / 2) - 2;
  const lowEdge = heightAt(shapeOf(hillBytes.slice(), hrect, new Float32Array([...crossing, ...pinAt(0, Qm / 2, sEdge, loweredTo, 1, 0)])), 0, Qm / 2) - loweredTo;
  const small = { west: hw, south: hs, east: hw + size / 4, north: hs + size / 4 }, unitsE = (4 * Qm) / mLon, unitsN = (4 * Qm) / mLat;   // units a metre
  const cliff = tileOf(vs.map((v) => Math.round(Qm * Math.max(0, Math.min(1, ((v / Qm - 0.5) * (N - 1)) / 2)))), 1000, 1005);
  const earthAt = [0, 2, 4].map((m) => Qm / 2 + (m - 1) * unitsN), u0 = 0.5 * unitsE;
  const byCliff = shapeOf(cliff.slice(), small, new Float32Array([u0, earthAt[0], u0, earthAt[1], 0, 2, 3, 1, 1, 9, u0, earthAt[1], u0, earthAt[2], 2, 4, 3, 1, 1, 9,
    ...earthAt.flatMap((v, k) => pinAt(u0, v, 2 * k, 1005, k ? 3 : 2, 0, { line: 9 }))]));
  let pastCliff = -Infinity;
  for (let m = 0; m < 16; m += 0.25) for (const x of [0, u0, 4 * u0]) pastCliff = Math.max(pastCliff, heightAt(byCliff, x, earthAt[0] + m * unitsN) - 1005);
  const edgePinLine = `on a tile's edge a pin 2 m under the road held to ${lowEdge.toFixed(3)} m, earth into a cliff beside it ${pastCliff.toFixed(2)} m over the ground there at most`;
  if (!(Math.abs(lowEdge) < 0.02 && pastCliff < 0.05)) problems.push(edgePinLine);
  // (a4f) A track on level ground, left as it is there, and earth 0.4 m high filled in across it over a passage's tube
  // (5.22b): the track's bed stays where it is, 2.4 m either side of its middle, the earth beside it stands.
  const level = tileOf(vs.map(() => 0), 1000, 1001), acrossIt = [-10, 0, 10].map((m) => Qm / 2 + (m / mLat) * Qm), offTrack = (m) => Qm / 2 + (m / mLat) * Qm;
  const underTrack = shapeOf(level.slice(), hrect, new Float32Array([0.3 * Qm, Qm / 2, 0.7 * Qm, Qm / 2, 0, 0.4 * mLon, 2.6, 0.04, 60, 0,
    Qm / 2, acrossIt[0], Qm / 2, acrossIt[1], 0, 10, 3, 1, 1, 9, Qm / 2, acrossIt[1], Qm / 2, acrossIt[2], 10, 20, 3, 1, 1, 9,
    ...acrossIt.flatMap((v, k) => pinAt(Qm / 2, v, 10 * k, 1000.4, 3, 0, { line: 9 }))]));
  const bump = Math.max(...[-2.4, 0, 2.4].map((m) => heightAt(underTrack, Qm / 2, offTrack(m)) - 1000)), besideIt = heightAt(underTrack, Qm / 2, offTrack(9.5)) - 1000;
  const bumpLine = `a level track with earth 0.4 m high laid across it raised ${bump.toFixed(3)} m, the earth beside it ${besideIt.toFixed(2)} m high`;
  if (!(bump < 0.01 && besideIt > 0.3)) problems.push(bumpLine);
  // (a4g) By tunnels' mouths and along tiles' edges (5.22c), on tiles as wide as those the roads are cut into (52 by 76 m)
  // of a land given in metres: its height over 1,000 m at metres east and north of the tile's corner, the tile's or the
  // one east of it. Its ways: points in metres, a line each; `at` the ground as shaped, in metres over 1,000; `given`: a
  // railway's profile, [line, metres along it, height] each.
  const wideE = mLon / 4, wideN = mLat / 4, byMouths = [];
  const shapedLand = (land, ways, pins = [], tile = 0, given = null) => {
    const g = us.map((u, i) => land((u / Qm + tile) * wideE, (vs[i] / Qm) * wideN)), low = Math.min(...g), high = Math.max(low + 1, ...g);
    const unit = ([e, n]) => [(e / wideE - tile) * Qm, (n / wideN) * Qm], pieces = [];
    for (const { points, half, grade = 0.15, priority, line, from = 0 } of ways) {
      for (let k = 1, s = from; k < points.length; k++) {
        const long = Math.hypot(points[k][0] - points[k - 1][0], points[k][1] - points[k - 1][1]);
        pieces.push(...unit(points[k - 1]), ...unit(points[k]), s, s + long, half, grade, priority, line);
        s += long;
      }
    }
    for (const { at, s, z, side, rise = 0, ...of } of pins) pieces.push(...pinAt(...unit(at), s, 1000 + z, side, rise, of));
    const rect = { west: hw + (tile * size) / 4, south: hs, east: hw + ((tile + 1) * size) / 4, north: hs + size / 4 };
    const profiles = given && new Float32Array(given.flatMap(([line, s, z]) => [line, s, 1000 + z]));
    const m = shapeOf(tileOf(g.map((h) => Math.round(((h - low) / (high - low)) * Qm)), 1000 + low, 1000 + high), rect, new Float32Array(pieces), profiles);
    return (e, n) => heightAt(m, ...unit([e, n])) - 1000;
  };
  const most = (from, to, step, f) => { let out = -Infinity; for (let x = from; x <= to + 1e-9; x += step) out = Math.max(out, f(x)); return out; };
  const byMouth = (name, ok, line) => { byMouths.push(line); if (!ok) problems.push(`${name}: ${line}`); };
  const STREET = { half: 3, priority: 40, line: 0 };
  // How far apart the two tiles' heights lie on the edge between them (but for its last row of the ground at either end:
  // there the edges across have a say too, which the tile beyond has none of).
  const edgesApart = (west, east) => most(3, wideN - 3, 0.5, (n) => Math.abs(west(wideE, n) - east(wideE, n)));
  const tilesApart = (land, ways, pins, given) => edgesApart(...[0, 1].map((tile) => shapedLand(land, ways, pins, tile, given)));
  // A street straight up a cliff, over the tile's edge at a slant 50 m on and 15 m up: its foot, 4 to 6 m from the edge, on
  // its own ground, and the edge beside it (Baden: a ridge 4.9 m high in front of an underpass's mouth).
  const upCliff = (e, n) => Math.max(0, Math.min(20, n - 40)), slanted = [{ points: [[wideE - 6, 5], [wideE + 3, 80]], ...STREET }];
  const footOf = shapedLand(upCliff, slanted), overFoot = most(5, 17, 1, (n) => Math.max(...[wideE - 6 + ((n - 5) * 9) / 75, wideE].map((e) => Math.abs(footOf(e, n)))));
  const apartThere = edgesApart(footOf, shapedLand(upCliff, slanted, [], 1));
  byMouth('a street over an edge up a cliff', overFoot < 0.1 && apartThere < 0.01, `up a cliff over a tile's edge a street's foot, and the edge beside it, ${overFoot.toFixed(2)} m off their ground at most, the two tiles ${apartThere.toFixed(3)} m apart on it`);
  // A motorway 4 m beside an edge, a verge 1 m high along that: its middle at its own height.
  const verge = (e) => Math.max(0, Math.min(1, (e - wideE + 2.5) / 1.5)), beside = [{ points: [[wideE - 4, -20], [wideE - 4, wideN + 20]], half: 5.5, grade: 0.08, priority: 50, line: 0 }];
  const byVerge = shapedLand(verge, beside), pastVerge = shapedLand(verge, beside, [], 1), offRoad = most(5, wideN - 5, 1, (n) => Math.abs(byVerge(wideE - 4, n)));
  const apartVerge = edgesApart(byVerge, pastVerge);
  byMouth('a motorway along an edge', offRoad < 0.1 && apartVerge < 0.01, `beside a tile's edge a motorway's middle ${offRoad.toFixed(2)} m off its ground, the two ${apartVerge.toFixed(3)} m apart`);
  // A path 4 m beside a street's middle: on a terrace 2 m over it, at its own height (Lugano's steps by the funicular);
  // 0.4 m over it, at the street's.
  const terrace = (h) => shapedLand((e) => (e > 22.5 ? h : 0), [{ points: [[20, -20], [20, wideN + 20]], ...STREET }, { points: [[24, -20], [24, wideN + 20]], half: 1, grade: 0.6, priority: 26, line: 1 }]);
  const [ownWay, streets] = [2, 0.4].map((h) => { const at = terrace(h); return [15, 30, 45, 60].reduce((a, n) => a + at(24, n) / 4, 0); });
  byMouth('a path beside a street', Math.abs(ownWay - 2) < 0.05 && Math.abs(streets) < 0.05, `a path beside a street on ground 2 m over it at ${ownWay.toFixed(2)} m, 0.4 m over it at ${streets.toFixed(2)} m`);
  // A street of two stretches with a bridge between, a deck's pin 2 m over the farther one's end: nothing on this side of
  // the bridge moves (the pin's stretch of the line, pieces.js pinReach; with a say over all of it, this side does).
  const twoRuns = [{ points: [[8, 38], [20, 38]], ...STREET }, { points: [[30, 38], [50, 38]], ...STREET, from: 22 }];
  const farPin = (of) => { const at = shapedLand(() => 0, twoRuns, [{ at: [30, 38], s: 22, z: 2, side: 1, ...of }]); return [at(19, 38), at(31, 38)]; };
  const [[near, far], [nearAll]] = [farPin({ from: 22, to: 1e9 }), farPin({})];
  byMouth('a pin past a bridge', Math.abs(near) < 0.02 && far > 1.5 && nearAll > 0.1, `a deck's pin 2 m up past a bridge moves this side of it ${near.toFixed(2)} m (${nearAll.toFixed(2)} m with a say over the whole line), its own ${far.toFixed(2)} m`);
  // A mouth 7 m under the ground right by a tile's edge, its street over that edge: met, on the edge too, a deck so far
  // off not.
  const toEdge = [{ points: [[20, 38], [wideE + 30, 38]], ...STREET }], pinned7 = (side) => shapedLand(() => 7, toEdge, [{ at: [wideE - 1, 38], s: wideE - 21, z: 0, side }])(wideE, 38);
  const [met, unmet] = [pinned7(1.25), pinned7(1)];
  byMouth("a mouth by a tile's edge", Math.abs(met) < 0.1 && unmet > 6.5, `a mouth 7 m down beside a tile's edge met to ${met.toFixed(2)} m on it (a deck there ${unmet.toFixed(1)} m)`);
  // The way out of a mouth kept clear (portals.js clearWay: priority 2, its pins its heights): 3 m wide, 12 m on, 2 m under
  // the ground, over the tile's edge: nothing over it, 4 in 1 up beside it, nothing raised, the same in both tiles.
  const clearLine = [[wideE - 7, 38], [wideE - 1, 38], [wideE + 5, 38]], bumpy = (e, n) => 2 + 0.3 * Math.sin(e / 3) * Math.cos(n / 4);
  const kept = [{ points: clearLine, half: 1.5, grade: 1, priority: 2, line: 7 }], keptPins = clearLine.map((at, k) => ({ at, s: 6 * k, z: 0.1, side: k ? 3 : 2, line: 7 }));
  const [open, openE] = [0, 1].map((t) => shapedLand(bumpy, kept, keptPins, t)), bare = shapedLand(bumpy, []);
  const overIt = most(wideE - 6.5, wideE - 0.1, 0.4, (e) => most(36.6, 39.4, 0.2, (n) => open(e, n))), openBeside = open(wideE - 4, 38 + 1.5 + 0.35);
  const raisedBy = most(1, wideE, 1, (e) => most(20, 56, 0.5, (n) => open(e, n) - bare(e, n))), openApart = edgesApart(open, openE);
  byMouth('a way kept clear', overIt < 0.15 && openBeside < 1.8 && raisedBy < 0.02 && openApart < 0.01, `a way kept clear 2 m down: at most ${overIt.toFixed(2)} m over its floor, ${openBeside.toFixed(2)} m 0.35 m beside it, the ground raised ${raisedBy.toFixed(3)} m, the edges ${openApart.toFixed(3)} m apart`);
  // ... one along a tile's edge, all of it in the one tile, under a bank 5 m high; and one that leaves its mouth at a slant over
  // the edge, the hill 8 m high behind it: the tile beyond is cut alike. (It did not know of the first, 4.5 m apart; it had the
  // later pieces only of the second, and cut the hill behind its mouth, 4.0 m.)
  const OUT = [0, 1, 2, 3, 5, 8, 10, 12], OVER = [0.1, 0.1, 0.1, 0.1, 0.6, 1.35, 3.35, 5.35];
  const wayOut = (at, half) => { const points = OUT.map(at); return [[{ points, half, grade: 1, priority: 2, line: 7 }], points.map((p, k) => ({ at: p, s: OUT[k], z: OVER[k], side: k ? 3 : 2, line: 7 }))]; };
  const alongEdge = Math.max(...[1.6, 2, 2.5, 3].map((off) => tilesApart(() => 5, ...wayOut((d) => [wideE - off, 30 + d], 1.5))));
  const slant = Math.max(...[[80, 5.2], [70, 5.4], [45, 4]].map(([degrees, back]) => {
    const e = Math.cos(degrees * Math.PI / 180), n = Math.sin(degrees * Math.PI / 180);
    return tilesApart((x, y) => ((x - wideE + back) * e + (y - 38) * n < 0 ? 8 : 0), ...wayOut((d) => [wideE - back + e * d, 38 + n * d], 5));
  }));
  byMouth("a way kept clear by a tile's edge", alongEdge < 0.02 && slant < 0.02, `one along an edge ${alongEdge.toFixed(3)} m apart in the two tiles, one leaving its mouth over it ${slant.toFixed(3)}`);
  // ... one that turns 3 m on, by 30 to 90 degrees, 6 m under the ground: clear out to the outer corner of its bend (up to
  // 1.2 m of ground stood in that).
  const inBend = Math.max(...[1.5, 3].flatMap((half) => [30, 60, 90].map((degrees) => {
    const a = degrees * Math.PI / 180, line = [[20, 30], [23, 30], [23 + 9 * Math.cos(a), 30 + 9 * Math.sin(a)]];
    const cut = shapedLand((e) => 6 + 0.001 * e, [{ points: line, half, grade: 1, priority: 2, line: 7 }], line.map((at, k) => ({ at, s: [0, 3, 12][k], z: 0, side: k ? 3 : 2, line: 7 })));
    return most(0.2, 3 + half * Math.tan(a / 2) - 0.1, 0.2, (d) => cut(20 + d, 30 - half + 0.1));
  })));
  byMouth('a way kept clear round a bend', inBend < 0.05, `${inBend.toFixed(2)} m of ground at the most in its outer corner`);
  // A mouth less than a metre from a road tile's border, its street going on in the next tile's data, a line of its own that
  // starts there: the hill 6 m high over the tube behind the mouth stays (it was cut 5.3 m down). And a street that turns off
  // into a mouth outside the terrain tile, its last metre across it: none of the street is taken for lying past that mouth.
  const atBorder = shapedLand((e) => (e < 30 ? 6 : 0), [{ points: [[30, 38], [30.4, 38]], ...STREET }, { points: [[30.4, 38], [70, 38]], ...STREET, line: 1 }], [{ at: [30, 38], s: 0, z: 0, side: -2 }, { at: [30, 38], s: -0.4, z: 0, side: -2, line: 1 }]);
  const behind = -most(1, 8, 0.5, (d) => most(-2.5, 2.5, 0.5, (n) => -atBorder(30 - d, 38 + n)));
  const turning = [[20, -20], [20, 70], [17.7, 80], [16.7, 79.8]], long = turning.reduce((s, p, k) => s + (k ? Math.hypot(p[0] - turning[k - 1][0], p[1] - turning[k - 1][1]) : 0), 0);
  const street = shapedLand((e) => (e < 20 ? 5 : 0), [{ points: turning, ...STREET }], [{ at: turning[3], s: long, z: 2, side: 2 }]), across = most(40, 66, 2, (n) => Math.abs(street(17.5, n) - street(20, n)));
  byMouth("a mouth by a road tile's border", behind > 5.9 && across < 0.1, `the hill over the tube behind it ${behind.toFixed(2)} m high at the least; a street that turns into a mouth outside the tile ${across.toFixed(2)} m uneven across`);
  // A railway over an edge at a slant, earth filled in over a tube right beside it: where the border of its level bed meets the
  // edge, a vertex of both tiles lies on that border to a hair, in the bed by the one's sums and under the earth by the
  // other's (4.9 m apart; 3.3 by Lugano's station).
  const bedApart = Math.max(...[20, 50, 80].flatMap((degrees) => [0, 0.37, 0.71].map((x) => {
    const e = Math.sin(degrees * Math.PI / 180), n = Math.cos(degrees * Math.PI / 180), at = (s, right = 0) => [wideE + x + e * s + n * right, wideN / 2 + x + n * s - e * right];
    const tube = [at(-12, 4.2), at(12, 4.2)], ways = [{ points: [at(-45), at(0), at(45)], half: 3.2, grade: 0.04, priority: 60, line: 0 }, { points: tube, half: 3, grade: 1, priority: 1, line: 3 }];
    return tilesApart(() => 1, ways, tube.map((p, k) => ({ at: p, s: 24 * k, z: 5, side: k ? 3 : 2, line: 3 })), [[0, 0, 0], [0, 45, 0], [0, 90, 0]]);
  })));
  byMouth("a railway's bed over a tile's edge", bedApart < 0.02, `a railway's bed over an edge, earth beside it, ${bedApart.toFixed(3)} m apart`);
  if (after.status !== 0) problems.push(`hillside status ${after.status}`);
  if (!(worstTilt < 0.01)) problems.push(`the road on the hillside tilts ${(worstTilt * 100).toFixed(1)}% across`);
  if (!(worstAlong < 0.5)) problems.push(`the road's middle moved ${worstAlong.toFixed(2)} m`);
  if (hillOpen.open && hillOpen.step > 0.05) problems.push(`the hillside opened (${hillOpen.open} edges, step ${hillOpen.step.toFixed(2)} m)`);
  // (a5) The railway's track over it (5.18b: track.c): a track along the road's line (its own road piece, line 0)
  // and a road crossing it on the level at the tile's middle (line 5). Every index within the vertices; the one
  // crossing found; the bed's top 0.30 m over the shaped ground and the rails 0.172 m high away from it, and at it
  // the rails' heads 12 mm over the ground (within the ground's fall across a head: the road there follows the
  // hillside) and the bed under it.
  let trackLine = '';
  const { ecefToGeodetic } = await import('../js/core/math.js');
  const { TRACK_FLOATS } = await import('../js/engine/vector/pieces.js');
  // The track track.c builds over the stand-in hillside shaped with `pieces` (PIECE_FLOATS each) from `tracks`
  // (TRACK_FLOATS each): its counts, its vertices (28 bytes each) and each vertex's place (lon, lat, height).
  const trackOver = (pieces, tracks) => {
    // (The stand-in tile has no bounding sphere: its middle, for the track's vertices to be measured from.)
    const hb = hillBytes.slice(), mid = geodeticToEcef(hw + size / 2, hs + size / 2, 1000);
    for (let k = 0; k < 3; k++) new DataView(hb.buffer, hb.byteOffset).setFloat64(32 + 8 * k, mid[k], true);
    core.reset();
    const src = core.write(hb);
    const roadsAt = core.write(new Uint8Array(pieces.buffer, pieces.byteOffset, pieces.byteLength));
    const tracksAt = core.write(new Uint8Array(tracks.buffer, tracks.byteOffset, tracks.byteLength));
    const res = core.alloc(core.exports.qm_result_size());
    const st = core.exports.qm_decode(src, hillBytes.byteLength, hrect.west, hrect.south, hrect.east, hrect.north, 0, roadsAt,
      pieces.length / PIECE_FLOATS, 0, res, tracksAt, tracks.length / TRACK_FLOATS);
    core.sync();
    const r = new DataView(core.buffer, res, core.exports.qm_result_size());
    const origin = [r.getFloat64(0, true), r.getFloat64(8, true), r.getFloat64(16, true)];
    const nv = r.getUint32(168, true), ni = r.getUint32(172, true), vo = r.getUint32(176, true), io = r.getUint32(180, true);
    const wide = r.getUint32(184, true) === 1, sections = r.getUint32(188, true), crossings = r.getUint32(192, true);
    const idx = wide ? new Uint32Array(core.buffer.slice(io, io + ni * 4)) : new Uint16Array(core.buffer.slice(io, io + ni * 2));
    const V = new DataView(core.buffer.slice(vo, vo + nv * 28));
    let outside = 0;
    for (const k of idx) if (k >= nv) outside++;
    const at = (i) => ecefToGeodetic([V.getFloat32(i * 28, true) + origin[0], V.getFloat32(i * 28 + 4, true) + origin[1], V.getFloat32(i * 28 + 8, true) + origin[2]]);
    return { st, nv, ni, sections, crossings, outside, V, at };
  };
  // Metres apart two places are across the ground.
  const apart = (a, b) => Math.hypot((b.lon - a.lon) * 111320 * Math.cos(a.lat * Math.PI / 180), (b.lat - a.lat) * 111132);
  {
    const both = new Float32Array([...road, Qm / 2, 0.2 * Qm, Qm / 2, 0.8 * Qm, 0, 0.6 * mLat, 3.0, 0.12, 30, 5]);
    const track = new Float32Array([road[0], road[1], road[2], road[3], road[4], road[5], 0.7175, 0, 0, NaN, NaN]);
    const shaped = shapeOf(hillBytes.slice(), hrect, both);
    const { st, nv, ni, sections, crossings, outside, V, at } = trackOver(both, track);
    const groundUnder = (g) => heightAt(shaped, ((g.lon - hrect.west) / size) * Qm, ((g.lat - hrect.south) / size) * Qm);
    // Over the ground under each shoulder, where the track is not at the crossing: never under 0.30 (where the bench
    // is not quite level, beside the tile's edge, it stands over its highest), and 0.30 on the level stretches.
    const overs = [];
    let worstRail = 0, flushHead = 0, flushTop = -Infinity, flushed = 0;
    for (let k = 0; k + 12 <= nv; k += 12) {
      const flush = V.getUint8(k * 28 + 25), left = at(k + 1), right = at(k + 2), foot = at(k + 4), head = at(k + 5), head2 = at(k + 9);
      if (![left, right, head, head2].every((g) => Number.isFinite(groundUnder(g)))) continue;   // past the tile's edge
      if (flush === 0) {
        overs.push(left.height - groundUnder(left), right.height - groundUnder(right));
        worstRail = Math.max(worstRail, Math.abs(head.height - foot.height - 0.172));
      } else if (flush === 255) {
        flushed++;
        for (const h of [head, head2]) flushHead = Math.max(flushHead, Math.abs(h.height - groundUnder(h) - 0.012));
        flushTop = Math.max(flushTop, left.height - groundUnder(left), right.height - groundUnder(right));
      }
    }
    overs.sort((a, b) => a - b);
    const least = overs[0], middle = overs[overs.length >> 1];
    trackLine = `track: ${sections} sections, ${nv} vertices, ${ni / 3} triangles, ${crossings} crossing, the bed's top ${least.toFixed(3)} m ` +
      `over the ground at least (${middle.toFixed(3)} m typically), rails ${worstRail.toFixed(3)} m off 0.172 m high; at the crossing ` +
      `(${flushed} sections) the heads within ${flushHead.toFixed(3)} m of 12 mm over the road, the bed ${(-flushTop).toFixed(3)} m under it`;
    if (st !== 0 || !nv || outside) problems.push(`track: status ${st}, ${nv} vertices, ${outside} indices outside`);
    if (crossings !== 1) problems.push(`track: ${crossings} level crossings found, not 1`);
    // (The same line as earth filled in over a tube, and as a way kept clear in front of one, is no road: no crossing.)
    const roadless = [1, 2].map((priority) => trackOver(both.map((v, k) => (k === PIECE_FLOATS + 8 ? priority : v)), track).crossings);
    if (roadless.some(Boolean)) problems.push(`track: ${roadless} level crossings by earth over a tube and a way kept clear`);
    if (!(least > 0.295 && Math.abs(middle - 0.30) < 0.005)) problems.push(`track: the bed's top ${least.toFixed(3)} m over the ground at least, ${middle.toFixed(3)} typically`);
    if (!(worstRail < 0.002)) problems.push(`track: the rails ${worstRail.toFixed(3)} m off 0.172 high`);
    if (!(flushed > 0 && flushHead < 0.011 && flushTop < -0.02)) problems.push(`track: at the crossing the rails' heads ${flushHead.toFixed(3)} m off 12 mm over the road, the bed ${flushTop.toFixed(3)} m over it`);
  }
  // (a6) Two tracks 3.8 m apart either side of the road's line, on one bench (5.18c: track.c, one bed): each one's
  // side towards the other runs level out to the line midway (its top's edge within a centimetre of it, 0.30 m over
  // the bench, as the other's), its lip 5 cm on past it and a centimetre down, under the other's top; nothing farther.
  {
    const ex = (road[2] - road[0]) * mLon / Qm, ey = (road[3] - road[1]) * mLat / Qm, el = Math.hypot(ex, ey);
    const ru = (ey / el) * Qm / mLon, rv = (-ex / el) * Qm / mLat;   // a metre to the right, in the tile's units
    const off = (d) => [road[0] + ru * d, road[1] + rv * d, road[2] + ru * d, road[3] + rv * d];
    const bench = Float32Array.from(road);
    bench[6] = 5.0;   // one bench wide enough for both
    const tracks = new Float32Array([...off(-1.9), road[4], road[5], 0.7175, 0, 1, NaN, NaN, ...off(1.9), road[4], road[5], 0.7175, 0, 2, NaN, NaN]);
    const benched = shapeOf(hillBytes.slice(), hrect, bench);
    const b = trackOver(bench, tracks);
    // Metres right of the road's line (the line midway between the two), and over the bench, of a vertex.
    const sideOf = (g) => {
      const x = (g.lon - hrect.west) / size * mLon - road[0] * mLon / Qm, y = (g.lat - hrect.south) / size * mLat - road[1] * mLat / Qm;
      return x * (ey / el) - y * (ex / el);
    };
    const over = (g) => g.height - heightAt(benched, ((g.lon - hrect.west) / size) * Qm, ((g.lat - hrect.south) / size) * Qm);
    // (Sections more than 3 m in from the tile's edges: at an edge the other track's piece, clipped a little further
    // along, may not have begun yet.)
    const margin = (3 / mLon) * Qm;
    let edgeOff = 0, lipOff = [Infinity, -Infinity], lipDrop = 0;
    const heights = [];
    for (let k = 0; k + 12 <= b.nv; k += 12) {
      const r1 = b.at(k + 5), r2 = b.at(k + 10), mid = { lon: (r1.lon + r2.lon) / 2, lat: (r1.lat + r2.lat) / 2, height: 0 };
      const mu = ((mid.lon - hrect.west) / size) * Qm;
      if (mu < margin || mu > Qm - margin) continue;
      const middle = sideOf(mid);
      const edge = b.at(middle < 0 ? k + 2 : k + 1), lip = b.at(middle < 0 ? k + 3 : k);
      edgeOff = Math.max(edgeOff, Math.abs(sideOf(edge)));
      const l = sideOf(lip) * Math.sign(-middle);   // how far past the middle line, towards the other track
      lipOff = [Math.min(lipOff[0], l), Math.max(lipOff[1], l)];
      lipDrop = Math.max(lipDrop, Math.abs(edge.height - lip.height - 0.01));
      heights.push(over(edge));
    }
    heights.sort((a, b2) => a - b2);
    const sections = heights.length, low = heights[0], typical = heights[sections >> 1];
    trackLine += `; two tracks 3.8 m apart: ${sections} sections, one bed, the sides towards each other within ${(edgeOff * 100).toFixed(1)} cm of the ` +
      `line midway, ${low?.toFixed(3)} m over the bench at least (${typical?.toFixed(3)} typically), their lips ${lipOff[0].toFixed(3)}..${lipOff[1].toFixed(3)} m past it`;
    if (b.st !== 0 || !sections || b.outside) problems.push(`two tracks: status ${b.st}, ${sections} sections, ${b.outside} indices outside`);
    else if (!(edgeOff < 0.01 && low > 0.295 && Math.abs(typical - 0.3015) < 0.0035 && lipOff[0] > 0.045 && lipOff[1] < 0.055 && lipDrop < 0.002)) {
      problems.push(`two tracks: the sides ${edgeOff.toFixed(3)} m off the line midway, ${low.toFixed(3)} (${typical.toFixed(3)}) m over the bench, lips ${lipOff.map((x) => x.toFixed(3))} past it, ${lipDrop.toFixed(3)} m off a centimetre down`);
    }
  }
  // (a7) Over a bridge's deck (5.18c): a piece from a quarter to three quarters across the tile along the road's line,
  // the deck's top under it rising from 1100 to 1102 m: the bed's top 0.25 m over the deck everywhere along it (the
  // ground at a deck's end is pinned 5 cm under its top, the bed 0.30 m over that; and its line's 0..3 mm), the rails
  // 0.172 m high on it, its toes 0.35 m under its top, in the deck.
  {
    const along = (u) => road[1] + (road[3] - road[1]) * ((u - road[0]) / (road[2] - road[0]));
    const u0 = 0.25 * Qm, u1 = 0.75 * Qm, v0 = along(u0), v1 = along(u1);
    const len = Math.hypot((u1 - u0) * mLon / Qm, (v1 - v0) * mLat / Qm);
    const d = trackOver(road, new Float32Array([u0, v0, u1, v1, 0, len, 0.7175, 0, 7, 1100, 1102]));
    let worstTop = 0, worstRail = 0, worstToe = 0, n = 0;
    for (let k = 0; k + 12 <= d.nv; k += 12) {
      const deck = 1100 + (2 * d.V.getFloat32(k * 28 + 16, true)) / len;
      const top = d.at(k + 1).height;
      n++;
      worstTop = Math.max(worstTop, Math.abs(top - deck - 0.2515), Math.abs(d.at(k + 2).height - deck - 0.2515));
      worstRail = Math.max(worstRail, Math.abs(d.at(k + 5).height - d.at(k + 4).height - 0.172));
      worstToe = Math.max(worstToe, Math.abs(top - d.at(k).height - 0.35));
    }
    trackLine += `; over a deck: ${n} sections, the bed's top within ${(worstTop * 1000).toFixed(1)} mm of 0.2515 m over it, rails within ` +
      `${(worstRail * 1000).toFixed(1)} mm of 0.172 m, toes within ${(worstToe * 1000).toFixed(1)} mm of 0.35 m under the top`;
    if (d.st !== 0 || !n || d.outside || d.crossings) problems.push(`deck track: status ${d.st}, ${n} sections, ${d.outside} indices outside, ${d.crossings} crossings`);
    if (!(worstTop < 0.002 && worstRail < 0.002 && worstToe < 0.002)) problems.push(`deck track: top ${worstTop.toFixed(4)}, rails ${worstRail.toFixed(4)}, toes ${worstToe.toFixed(4)} m off`);
  }
  // (a7a) A track passing over another at a few degrees (5.18x's fix: by Giubiasco a viaduct's over a line 12 m under
  // it, that one's bed pulled up to it on one side, a slab of ballast on edge): one along the road's line, one on a deck
  // 11 m over it crossing it at the tile's middle, 5 m either side of it at its ends. No bed shared: both beds' tops
  // level across and 3.4 m wide everywhere, the lower one's toes at most a metre under its top.
  {
    const vAt = (u) => road[1] + (road[3] - road[1]) * ((u - road[0]) / (road[2] - road[0]));
    const u0 = 0.3 * Qm, u1 = 0.7 * Qm, dv = (5 / mLat) * Qm, v0 = vAt(u0) - dv, v1 = vAt(u1) + dv;
    const len = Math.hypot((u1 - u0) * mLon / Qm, (v1 - v0) * mLat / Qm);
    const degrees = ((Math.atan2((v1 - v0) * mLat, (u1 - u0) * mLon) - Math.atan2((road[3] - road[1]) * mLat, (road[2] - road[0]) * mLon)) * 180) / Math.PI;
    const deck = heightAt(after, Qm / 2, vAt(Qm / 2)) + 11;
    const c = trackOver(road, new Float32Array([road[0], road[1], road[2], road[3], road[4], road[5], 0.7175, 0, 0, NaN, NaN,
      u0, v0, u1, v1, 0, len, 0.7175, 0, 7, deck, deck]));
    let tilt = 0, narrow = Infinity, toe = 0, above = 0, below = 0;
    for (let k = 0; k + 12 <= c.nv; k += 12) {
      const left = c.at(k + 1), right = c.at(k + 2), high = Math.abs(Math.max(left.height, right.height) - deck) < 0.5 && Math.abs(c.at(k + 5).height - deck) < 0.5;
      if (high) above++; else below++;
      tilt = Math.max(tilt, Math.abs(left.height - right.height));
      narrow = Math.min(narrow, apart(left, right));
      if (!high) toe = Math.max(toe, left.height - c.at(k).height, right.height - c.at(k + 3).height);
    }
    trackLine += `; one 11 m over another, crossing it at ${degrees.toFixed(1)} degrees: ${below} and ${above} sections, their beds' tops level within ` +
      `${(tilt * 1000).toFixed(1)} mm and ${narrow.toFixed(2)} m wide at least, the lower one's toes ${toe.toFixed(2)} m under its top at most`;
    if (c.st !== 0 || c.outside || !above || !below || !(degrees < 14 && tilt < 0.002 && narrow > 3.38 && toe < 1.01)) {
      problems.push(`a track over another: status ${c.st}, ${below} and ${above} sections at ${degrees.toFixed(1)} degrees, tilt ${tilt.toFixed(3)} m, ${narrow.toFixed(3)} m wide, toes ${toe.toFixed(2)} m down`);
    }
  }
  // (a7b) A track ending at a pin of its line (5.18v's fix: a tunnel's mouth, the ground pinned 5 cm under the tube's
  // floor; portals.js): on a bench 1 m either side of the road's line, so its shoulders 1.7 m out stand on the hillside
  // rising 1 in 3.3 across it (as one did by the Ceneri base tunnel's north portal, its rails 8.6 cm over the tube's), a
  // pin 0.4 m under the road's own height at the tile's middle (the bench cut down to it there) and the track from a
  // fifth of the way across to it: the bed's top at its end 0.30 m over the pin exactly (where the tube's bed meets it),
  // and 20 m back (past the easing) 0.30 m over the ground under its higher shoulder again.
  {
    const narrow = Float32Array.from(road);
    narrow[6] = 1.0;
    const vAt = (u) => road[1] + (road[3] - road[1]) * ((u - road[0]) / (road[2] - road[0]));
    const sAt = (u) => road[4] + (road[5] - road[4]) * ((u - road[0]) / (road[2] - road[0]));
    const u0 = 0.2 * Qm, u1 = 0.5 * Qm, own = shapeOf(hillBytes.slice(), hrect, narrow);
    const zPin = heightAt(own, u1, vAt(u1)) - 0.4;
    const pieces = new Float32Array([...narrow, ...pinAt(u1, vAt(u1), sAt(u1), zPin, 1, 0)]);
    const pinnedGround = shapeOf(hillBytes.slice(), hrect, pieces);
    const p = trackOver(pieces, new Float32Array([u0, vAt(u0), u1, vAt(u1), sAt(u0), sAt(u1), 0.7175, 0, 0, NaN, NaN]));
    const under = (g) => heightAt(pinnedGround, ((g.lon - hrect.west) / size) * Qm, ((g.lat - hrect.south) / size) * Qm);
    let endTop = NaN, endAlong = -Infinity, farOver = NaN, farAlong = -Infinity;
    for (let k = 0; k + 12 <= p.nv; k += 12) {
      const a = p.V.getFloat32(k * 28 + 16, true), left = p.at(k + 1), right = p.at(k + 2);
      if (a > endAlong) { endAlong = a; endTop = left.height; }
      if (a <= sAt(u1) - 20.5 && a > farAlong) { farAlong = a; farOver = left.height - Math.max(under(left), under(right)); }
    }
    trackLine += `; ending at a pin 0.4 m down with its shoulders on the hillside: its bed's top there ${((endTop - zPin) * 1000).toFixed(1)} mm over the pin, ` +
      `${(farOver * 1000).toFixed(1)} mm over its higher shoulder's ground ${(sAt(u1) - farAlong).toFixed(1)} m back`;
    if (p.st !== 0 || p.outside || !(Math.abs(endTop - zPin - 0.30) < 0.001 && farOver > 0.299 && farOver < 0.304)) {
      problems.push(`track at a pin: status ${p.st}, the end's top ${(endTop - zPin).toFixed(4)} m over the pin, ${farOver.toFixed(4)} m over the ground 20 m back`);
    }
  }
  // (a8) A railway's profile from readings along it (5.18d: wasm/src/profile.c rail_profile): 400 m of readings every
  // 2 m on a 3% grade with ±0.1 m of noise and one reading 4 m off (a wall): a few tens of points, within 0.12 m of the
  // grade everywhere, the spike gone; on the Uetlibergbahn's 7.9% the same, its grade kept (no cap).
  {
    const profileOf = (zAt) => {
      const n = 201, s = new Float64Array(n), z = new Float64Array(n);
      for (let i = 0; i < n; i++) { s[i] = 2 * i; z[i] = zAt(s[i], i); }
      core.reset();
      const sOff = core.write(new Uint8Array(s.buffer)), zOff = core.write(new Uint8Array(z.buffer)), out = core.alloc(n * 8);
      const count = core.exports.rail_profile(sOff, zOff, n, out);
      core.sync();
      return new Float32Array(core.buffer.slice(out, out + count * 8));
    };
    const at = (p, s) => {
      for (let k = 0; k + 3 < p.length; k += 2) if (s <= p[k + 2]) return p[k + 1] + ((p[k + 3] - p[k + 1]) * (s - p[k])) / (p[k + 2] - p[k]);
      return p[p.length - 1];
    };
    const worst = (p, line) => { let w = 0; for (let s = 0; s <= 400; s += 1) w = Math.max(w, Math.abs(at(p, s) - line(s))); return w; };
    const noisy = profileOf((s, i) => 1000 + 0.03 * s + 0.1 * Math.sin(i * 2.3) + (i === 100 ? 4 : 0));
    const steep = profileOf((s) => 1000 + 0.079 * s);
    const wNoisy = worst(noisy, (s) => 1000 + 0.03 * s), wSteep = worst(steep, (s) => 1000 + 0.079 * s);
    trackLine += `; a railway's profile from 201 readings: ${noisy.length / 2} points, within ${wNoisy.toFixed(3)} m of its 3% grade through noise and a 4 m spike` +
      ` (at 7.9%: ${steep.length / 2} points, within ${wSteep.toFixed(3)} m)`;
    if (!(noisy.length / 2 >= 2 && noisy.length / 2 <= 60 && wNoisy < 0.12 && steep.length / 2 <= 12 && wSteep < 0.02)) {
      problems.push(`rail profile: ${noisy.length / 2} points within ${wNoisy.toFixed(3)} m; at 7.9% ${steep.length / 2} within ${wSteep.toFixed(3)} m`);
    }
    // (5.18n) A dip under the line's bridge, which the bare ground has (span_dips): on a 1% grade a notch 24 m across
    // and 5.8 m deep (the road under the three tracks by the Ceneri base tunnel's north portal) spanned, the profile on
    // the grade across it; a sag of 0.5 m over 60 m kept (the line's own), and a valley 100 m wide at its floor, 5 m
    // deep (wider than 60 m: not a bridge's gap) kept.
    const grade = (s) => 1000 + 0.01 * s;
    const notch = profileOf((s) => grade(s) - (Math.abs(s - 200) < 12 ? 5.8 * (1 - Math.abs(s - 200) / 12) : 0));
    const sag = profileOf((s) => grade(s) - (Math.abs(s - 200) < 30 ? 0.25 * (1 + Math.cos((Math.PI * (s - 200)) / 30)) : 0));
    const valley = profileOf((s) => grade(s) - Math.min(5, Math.max(0, 55 - Math.abs(s - 200))));
    const wNotch = worst(notch, grade), sagDepth = grade(200) - at(sag, 200), valleyDepth = grade(200) - at(valley, 200);
    trackLine += `; a 24 m × 5.8 m dip spanned within ${wNotch.toFixed(3)} m of the grade, a 0.5 m sag kept ${sagDepth.toFixed(2)} m deep, a 100 m valley kept ${valleyDepth.toFixed(2)} m deep`;
    if (!(wNotch < 0.05 && sagDepth > 0.4 && valleyDepth > 4.9)) problems.push(`rail profile dips: notch ${wNotch.toFixed(3)} m off, sag ${sagDepth.toFixed(2)} m, valley ${valleyDepth.toFixed(2)} m`);
  }
  // (a9) A railway line with a given profile (5.18d: shape.c): along the road's line, its profile a metre over the
  // hillside's own ground. The level width follows the profile to a centimetre all along the line through the tile,
  // over its last 8 m at both edges too (there the edge rule fits to the profile, not to the ground on the edge, so a
  // tile of any level next to it gives the edge the same height).
  {
    const rail = Float32Array.from(road);
    rail[6] = 2.5; rail[7] = 0.04; rail[8] = 60;   // a railway's level width, grade and priority
    const groundAt = (v) => 1000 + 0.3 * mLat * (v / Qm);
    const vOf = (s) => road[1] + (road[3] - road[1]) * (s / road[5]);
    const points = [];
    for (let s = 0; s <= road[5] + 1e-6; s += 10) points.push(0, s, groundAt(vOf(s)) + 1.0);
    const given = Float32Array.from(points);
    const shaped = shapeOf(hillBytes.slice(), hrect, rail, given);
    let worstIn = 0, worstEdge = 0, n = 0;
    for (let k = 0; k <= 200; k++) {
      const u = (k / 200) * Qm, f = (u - road[0]) / (road[2] - road[0]), v = road[1] + (road[3] - road[1]) * f;
      const h = heightAt(shaped, u, v);
      if (!Number.isFinite(h)) continue;
      const off = Math.abs(h - (groundAt(v) + 1.0)), edge = Math.min(u, Qm - u) * (mLon / Qm) < 8;
      if (edge) worstEdge = Math.max(worstEdge, off); else worstIn = Math.max(worstIn, off);
      n++;
    }
    trackLine += `; a railway with a given profile 1 m over the ground: its middle within ${(worstIn * 100).toFixed(1)} cm of it along the tile ` +
      `(${n} points), ${(worstEdge * 100).toFixed(1)} cm over the last 8 m at the edges`;
    if (shaped.status !== 0 || !(n > 150 && worstIn < 0.01 && worstEdge < 0.01)) {
      problems.push(`given profile: status ${shaped.status}, ${n} points, ${worstIn.toFixed(3)} m off inside, ${worstEdge.toFixed(3)} m at the edges`);
    }
  }

  // (b) Göschenen: the real tile, the real roads.
  const vt = decodeVectorTile(core, new Uint8Array(fs.readFileSync(new URL('../tools/fixtures/vt-goeschenen-14-8582-5785.pbf', import.meta.url))), { z: 14, x: 8582, y: 5785, schema: TRANSPORT });
  const block = { block: vt.block.slice(), z: 14, x: 8582, y: 5785, id: 0 };
  const terrain = new Uint8Array(fs.readFileSync(new URL('../tools/fixtures/terrain-goeschenen-16-68663-49757.terrain', import.meta.url)));
  const ts = 180 / 2 ** 16, grect = { west: 68663 * ts - 180, south: 49757 * ts - 90, east: 68664 * ts - 180, north: 49758 * ts - 90 };
  // (b0) A road tile's lines run on 32 units into each neighbour's square (the vector tiles' buffer). With all its
  // neighbours cut into the same terrain tile too (5.18c: pieces.js `owners`), those parts are theirs: over the whole
  // road tile and 1% round it, every piece then ends within its own square (to a centimetre); alone, some reach past it.
  {
    const n = 2 ** 14, lonOf = (x) => (x / n) * 360 - 180, latOfY = (y) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * 180) / Math.PI;
    const tile = { west: lonOf(8582), east: lonOf(8583), north: latOfY(5785), south: latOfY(5786) };
    const padLon = (tile.east - tile.west) * 0.01, padLat = (tile.north - tile.south) * 0.01;
    const wide = { west: tile.west - padLon, east: tile.east + padLon, south: tile.south - padLat, north: tile.north + padLat };
    const mLon2 = 111320 * Math.cos(((tile.south + tile.north) / 2) * Math.PI / 180);
    const reach = (owners) => {
      const o = piecesFor([{ ...block, owners, seen: undefined, stamp: undefined }], wide, kinds, halfWidths);
      const du = Qm / (wide.east - wide.west), dv = Qm / (wide.north - wide.south);
      let most = 0, length = 0;
      for (let i = 0; i < o.count; i++) {
        const p = o.data.subarray(i * PIECE_FLOATS, (i + 1) * PIECE_FLOATS);
        length += p[5] - p[4];
        for (let e = 0; e < 4; e += 2) {
          const lon = wide.west + p[e] / du, lat = wide.south + p[e + 1] / dv;
          most = Math.max(most, Math.max(tile.west - lon, lon - tile.east, 0) * mLon2, Math.max(tile.south - lat, lat - tile.north, 0) * 111132);
        }
      }
      return { count: o.count, most, length };
    };
    const alone = reach(0), owned = reach(0b111101111);
    trackLine += `; a road tile's pieces alone ${alone.count} (${(alone.length / 1000).toFixed(2)} km, reaching ${alone.most.toFixed(1)} m past its square), ` +
      `with its eight neighbours cut in too ${owned.count} (${(owned.length / 1000).toFixed(2)} km, ${(owned.most * 100).toFixed(2)} cm past it)`;
    if (!(alone.most > 1 && owned.most < 0.01 && owned.length < alone.length)) {
      problems.push(`a road tile's pieces reach ${alone.most.toFixed(2)} m past its square alone, ${owned.most.toFixed(3)} m with its neighbours (${alone.length.toFixed(0)} → ${owned.length.toFixed(0)} m)`);
    }
    // (b1) Its railway lines for their profiles (5.18d: rails.js): each a stretch or more on the ground, rising along
    // it; one given a profile (two stretches, a break between): its points come out with the pieces, once, under the
    // pieces' own line number.
    const { railLines } = await import('../js/engine/vector/rails.js');
    const { PROFILE_FLOATS } = await import('../js/engine/vector/pieces.js');
    const railKinds = schemaTables(TRANSPORT).kinds.map((k) => (k.shape ? { shape: true, half: k.width / 2, bench: k.bench, grade: k.grade, priority: k.priority, gauge: (k.gauge ?? 0) / 2 } : null));
    const rl = railLines({ block: block.block, z: 14, x: 8582, y: 5785 }, railKinds);
    let stretches = 0, falling = 0;
    for (const { stretches: st } of rl) for (const p of st) { stretches++; for (let i = 5; i < p.length; i += 3) if (p[i] < p[i - 3]) falling++; }
    const prof = new Float32Array([0, 1100, 50, 1101, 60, NaN, 70, 1102, 200, 1103]);
    const acc = { data: new Float32Array(8 * PROFILE_FLOATS), count: 0 };
    if (rl.length) piecesFor([{ ...block, profiles: new Map([[rl[0].line, prof]]), seen: undefined, stamp: undefined }], wide, railKinds, halfWidths, undefined, null, acc);
    const got = acc.data.slice(0, acc.count * PROFILE_FLOATS);
    const same = got.length === 15 && [...prof].every((v, k) => (Number.isNaN(v) ? Number.isNaN(got[(k >> 1) * 3 + 1 + (k & 1)]) : got[(k >> 1) * 3 + 1 + (k & 1)] === v))
      && [0, 3, 6, 9, 12].every((k) => got[k] === rl[0].line);
    trackLine += `; its railway lines ${rl.length} (${stretches} stretches on the ground), a given profile's ${acc.count} points with the pieces`;
    if (!(rl.length >= 5 && !falling && same)) problems.push(`railway lines: ${rl.length}, ${falling} falling back along a stretch, the profile's points ${[...got].map((v) => v.toFixed(0))}`);
  }
  const out = piecesFor([block], grect, kinds, halfWidths);
  const pieces = out.data.slice(0, out.count * PIECE_FLOATS);
  const g0 = shapeOf(terrain.slice(), grect, null), g1 = shapeOf(terrain.slice(), grect, pieces);
  const drawn = drawnTriangles(terrain.slice(), grect, pieces);
  const gmu = 111320 * Math.cos(((grect.south + grect.north) / 2) * Math.PI / 180) * ts / Qm, gmv = 111132 * ts / Qm;
  let steep = 0, worstAfter = 0;
  for (let i = 0; i < out.count; i++) {
    const q = pieces.subarray(i * PIECE_FLOATS, (i + 1) * PIECE_FLOATS);
    const mx = (q[0] + q[2]) / 2, my = (q[1] + q[3]) / 2, dx = (q[2] - q[0]) * gmu, dy = (q[3] - q[1]) * gmv, len = Math.hypot(dx, dy);
    if (len < 2) continue;
    const w = q[6] * 0.8, nx = (-dy / len) * w / gmu, ny = (dx / len) * w / gmv;
    if (mx - Math.abs(nx) < 0 || my - Math.abs(ny) < 0 || mx + Math.abs(nx) > Qm || my + Math.abs(ny) > Qm) continue;
    const tilt = (m) => Math.abs(heightAt(m, mx + nx, my + ny) - heightAt(m, mx - nx, my - ny)) / (2 * w);
    if (!(tilt(g0) > 0.1)) continue;
    steep++;
    worstAfter = Math.max(worstAfter, tilt(g1));
  }
  // (c) Distances along the lines (formats/vector-tile.js segmentArcs): the
  // dash pattern's lengths start again wherever a line crosses its tile's
  // edge, so the pieces carry the true distance, rising along every line,
  // and no two pieces of one line share a stretch of it.
  const { segmentArcs, BLOCK } = await import('../js/formats/vector-tile.js');
  let restarts = 0, arcBad = 0, overlaps = 0;
  {
    const b = vt.block, w32 = new Uint32Array(b.buffer, b.byteOffset, b.byteLength >>> 2), f32 = new Float32Array(b.buffer, b.byteOffset, b.byteLength >>> 2);
    const segs = w32[BLOCK.segmentsOff] / 4, lines = w32[BLOCK.linesOff] / 4, arcs = segmentArcs(b), mpu = f32[BLOCK.metresPerUnit];
    for (let l = 0; l < w32[BLOCK.lineCount]; l++) {
      const first = w32[lines + l * 4], count = w32[lines + l * 4 + 1];
      let restarted = false;
      for (let k = first; k < first + count; k++) {
        const o = segs + k * 8, len = Math.hypot(f32[o + 2] - f32[o], f32[o + 3] - f32[o + 1]) * mpu;
        if (k > first && f32[o + 4] < f32[o - 8 + 5] - 0.01) restarted = true;
        if (k + 1 < first + count && Math.abs(arcs[k + 1] - (arcs[k] + len)) > 1e-3) arcBad++;
      }
      if (restarted) restarts++;
    }
    const byLine = new Map();
    for (let i = 0; i < out.count; i++) {
      const q = pieces.subarray(i * PIECE_FLOATS, (i + 1) * PIECE_FLOATS);
      if (!(q[5] >= q[4])) arcBad++;
      (byLine.get(q[9]) ?? byLine.set(q[9], []).get(q[9])).push([q[4], q[5]]);
    }
    for (const list of byLine.values()) {
      list.sort((a, b) => a[0] - b[0]);
      for (let k = 1; k < list.length; k++) if (list[k][0] < list[k - 1][1] - 1e-3) overlaps++;
    }
  }
  // (c) A portal asks little of the ground (portals.js, 5.18u, his words: "don't ever do ANY walls, NEVER. just put
  // the whole in", and on the hillside round a portal staying as it is: "Yes, no cut"): no widening, no landing in
  // front, no open cutting. Its place alone gives nothing; where its tube runs on 4 m out of it (to where its floor
  // meets the ground: fit.js, mouths.js), the road out of it is left out of its level cut over those 4 m (`inside`): the
  // line covered as before but for them; and (5.18v, "make sure that rails and everything connects as it should") pinned
  // to its floor at the mouth, as at a bridge's deck (the ground beyond it, eased, not met past 5 m: shape.c), its level
  // ending square there (side 1.25), a hair under it (500.08 − 0.05 m). (5.22c) A tube following its road 60° round 2 m
  // out of its portal, its mouth 5 m along: the road pinned on its own line there, 5 m along it and round the bend (up to
  // 5.22b straight out of the portal, 2.6 m beside it); a second one going straight on comes out by the tube's side, 0.3 m
  // past its walls: 2 + 2.3 / sin 60° = 4.656 m along, 1.672 m short of the mouth, at its floor there, 0.02 a metre lower.
  let portalLine = '';
  {
    const { portalPinsFor, INSIDE_FLOATS } = await import('../js/engine/vector/portals.js');
    const byLine = new Map();
    for (let i = 0; i < out.count; i++) {
      const q = pieces.subarray(i * PIECE_FLOATS, (i + 1) * PIECE_FLOATS);
      (byLine.get(q[9]) ?? byLine.set(q[9], []).get(q[9])).push([q[4], q[5], q[6]]);
    }
    let line = -1, best = 0;
    for (const [id, list] of byLine) { const len = list.reduce((t, a) => t + a[1] - a[0], 0); if (len > best) { best = len; line = id; } }
    const list = byLine.get(line).sort((a, b) => a[0] - b[0]), sp = list[0][0] + 0.25 * (list[list.length - 1][1] - list[0][0]);
    const hb = block.block, hu = new Uint32Array(hb.buffer, hb.byteOffset, 16), hf = new Float32Array(hb.buffer, hb.byteOffset, 16);
    const tile = { z: block.z, x: block.x, y: block.y, extent: hu[BLOCK.extent], mpu: hf[BLOCK.metresPerUnit] };
    const lon = (grect.west + grect.east) / 2, lat = (grect.south + grect.north) / 2;
    const m2 = 111320 * Math.cos((lat * Math.PI) / 180), placeAt = (x, y) => [lon + x / m2, lat + y / 111132];
    const floorOf = (out, height, way = [lon, lat, ...placeAt(out, 0)], outX = 1, outY = 0, of = {}) => ({ lon, lat, mapX: 1, mapY: 0, way: out ? way : [lon, lat], height, rise: 0.02, outX, outY, over: null, side: 2, fill: null, ...of });
    const run = { points: [lon, lat, lon - 1e-4, lat], implied: false, ends: [{ pin: { x: 0, y: 0, s: sp, dir: 1, line: line % 65536 }, over: null }, { pin: null, over: null }] };
    const alone = portalPinsFor([run], [floorOf(0)], tile), out4 = portalPinsFor([run], [floorOf(4, 500.08)], tile), mouthPin = out4.pins ? [...out4.pins] : [];
    // (5.18x7) A second road out of the same tube whose portal lies 0.15 m further out (as at the Gotthard road tunnel's
    // north portal, the tube ending at the first's): pinned on the same mouth line, 4 m out of the tube's portal, the
    // 3.85 m up to there in the tube.
    const run2 = { points: [lon + 0.15 / m2, lat, lon - 2e-4, lat], implied: false,
      ends: [{ pin: { x: 0.15 / tile.mpu, y: 0, s: sp + 10, dir: 1, line: (line + 1) % 65536 }, over: null }, { pin: null, over: null }] };
    const two = portalPinsFor([run, run2], [floorOf(4, 500.08)], tile), TP = two.pins ? [...two.pins] : [], TI = two.inside ? [...two.inside] : [];
    const twoOut = [0, 7].map((k) => (TP.length > k ? TP[k] * tile.mpu : NaN)), twoIn = TI.length === 2 * INSIDE_FLOATS ? TI[INSIDE_FLOATS + 2] - TI[INSIDE_FLOATS + 1] : NaN;
    // (5.22c) Whose portal an end is: of a wide one, its bore's middle 10 m to the right of its line on the way out and its
    // walls 12 m either side, a way coming out 16 m to the right is one, one 16 m to the left is none, nor one running in
    // there; a road's stretch under another way that is no tunnel in the data is only ever one of a tube made of such (at
    // a tunnel's portal under a bridge, its road goes on in the open); of two tunnels meeting end to end each run takes
    // its own floor.
    const wide = floorOf(4, 500.08, [...placeAt(0, -10), ...placeAt(4, -10)], 1, 0, { side: 12 });
    const beside = (north, back = 1, more = {}) => ({ ...run, points: [lon, lat + north / 111132, lon - back * 1e-4, lat + north / 111132], ...more });
    const pinnedAt = (r, floors) => { const got = portalPinsFor([r], floors, tile); return got.pins ? got.pins[3].toFixed(2) : got.inside ? 'inside' : 'none'; };
    const whose = [beside(-16), beside(16), beside(-16, -1), beside(0, 1, { implied: {} })].map((r) => pinnedAt(r, [wide]));
    const under = pinnedAt(beside(0, 1, { implied: {} }), [{ ...wide, implied: true }]), notUnder = pinnedAt(beside(0), [{ ...wide, implied: true }]);
    const meeting = [floorOf(0, 500.08), floorOf(0, 480.08, undefined, -1, 0, { mapX: -1 })];
    const own = [beside(0), beside(0, -1)].map((r) => [meeting, [...meeting].reverse()].map((f) => pinnedAt(r, f)).join('/'));
    const whoseLine = `by a portal reaching 2 m to the left and 22 to the right a way 16 m to the right pinned at ${whose[0]} m, one 16 m to the left ${whose[1]}, ` +
      `one running in there ${whose[2]}, a stretch under a bridge there ${whose[3]}, by such a tube's portal ${under}, a tunnel there ${notUnder}; of two tunnels meeting each its own floor, ${own.join(' and ')} m`;
    if (whose.join() !== '500.03,none,none,none' || under !== '500.03' || notUnder !== 'none' || own.join() !== '500.03/500.03,480.03/480.03') problems.push(whoseLine);
    const C60 = 0.5, S60 = Math.sin(Math.PI / 3), corner = placeAt(2, 0), bent = [...corner, ...placeAt(2 + 3 * C60, 3 * S60)], round = [...corner, ...placeAt(2 + 20 * C60, 20 * S60)];
    const onWay = (approach, on) => ({ ...run, ends: [{ ...run.ends[0], approach, pin: { ...run.ends[0].pin, line: on } }, run.ends[1]] });
    const turned = portalPinsFor([onWay(round, 7), onWay(placeAt(20, 0), 8)], [floorOf(5, 500.08, [lon, lat, ...bent], C60, S60)], tile);
    const TU = turned.pins ? [...turned.pins] : [], TN = turned.inside ? [...turned.inside] : [];
    const bentOff = [0, 7].map((o) => (o ? Math.hypot(TU[o] * tile.mpu - (TU[o + 2] - sp), TU[o + 1] * tile.mpu) : Math.hypot(TU[o] * tile.mpu - 2 - 3 * C60, TU[o + 1] * tile.mpu + 3 * S60)));
    const bentLine = `a road following its tube 60° round pinned ${(TU[2] - sp).toFixed(2)} m along it at ${TU[3]?.toFixed(3)} m, ${bentOff[0].toFixed(3)} m off the mouth, one going straight on ` +
      `${(TU[9] - sp).toFixed(2)} m along at ${TU[10]?.toFixed(3)} m, ${bentOff[1].toFixed(3)} m off its line, ${[0, INSIDE_FLOATS].map((o) => (TN[o + 2] - TN[o + 1]).toFixed(2)).join(' and ')} m of them in the tube`;
    if (!(TU.length === 14 && TN.length === 2 * INSIDE_FLOATS && Math.abs(TU[2] - sp - 5) < 2e-3 && Math.abs(TU[3] - 500.03) < 1e-3 && bentOff[0] < 3e-3 && Math.abs(TU[4] - 0.02) < 1e-6 &&
          Math.abs(TU[9] - sp - 4.6558) < 2e-3 && Math.abs(TU[10] - (500.03 - 0.02 * 1.6721)) < 1e-3 && bentOff[1] < 1e-3 && Math.abs(TN[2] - TN[1] - 5) < 2e-3 && Math.abs(TN[INSIDE_FLOATS + 2] - TN[INSIDE_FLOATS + 1] - 4.6558) < 2e-3)) problems.push(bentLine);
    const ib = { ...block, block: hb, arcs: undefined, seen: undefined, stamp: undefined, inside: out4.inside };
    const w = piecesFor([ib], grect, kinds, halfWidths);
    let covered = 0, inTube = 0;
    for (let i = 0; i < w.count; i++) {
      const q = w.data.subarray(i * PIECE_FLOATS, (i + 1) * PIECE_FLOATS);
      if (q[9] !== line) continue;
      covered += q[5] - q[4];
      inTube += Math.max(0, Math.min(q[5], sp + 4) - Math.max(q[4], sp));
    }
    if (!(alone.pins === null && alone.fills === null && alone.inside === null && out4.fills === null &&
          mouthPin.length === 7 && Math.abs(mouthPin[2] - sp - 4) < 1e-3 && Math.abs(mouthPin[3] - 500.03) < 1e-3 && Math.abs(mouthPin[4] - 0.02) < 1e-6 &&
          mouthPin[5] === line % 65536 && mouthPin[6] === 1.25 &&
          out4.inside?.length === INSIDE_FLOATS && Math.abs(out4.inside[1] - sp) < 1e-3 && Math.abs(out4.inside[2] - sp - 4) < 1e-3 &&
          inTube < 1e-3 && Math.abs(covered - (best - 4)) < 1e-2 &&
          TP.length === 14 && Math.abs(twoOut[0] - 4) < 2e-3 && Math.abs(twoOut[1] - 4) < 2e-3 && Math.abs(TP[9] - (sp + 13.85)) < 2e-3 && Math.abs(twoIn - 3.85) < 2e-3))
      problems.push(`a portal's asks: ${JSON.stringify({ alone, out4: { pins: mouthPin, fills: out4.fills, inside: out4.inside && [...out4.inside] }, covered, best, inTube, two: { pins: TP, inside: TI } })}`);
    portalLine = `a portal's place alone asks nothing of the ground (${alone.pins ? 'pins' : 'no pins'}); one whose tube runs on 4 m out of it leaves ` +
      `${(best - covered).toFixed(2)} m of its road out of the level cut (${inTube.toFixed(2)} m of it left in the tube) and pins it to its floor at the mouth ` +
      `(${mouthPin.length ? `${mouthPin[3].toFixed(2)} m, side ${mouthPin[6]}, ${(mouthPin[2] - sp).toFixed(1)} m out` : 'none'}); a second road whose portal lies 0.15 m further out ` +
      `pinned ${twoOut[1].toFixed(2)} m out of the tube's portal as the first (${twoOut[0].toFixed(2)}), ${twoIn.toFixed(2)} m of it in the tube; ${bentLine}; ${whoseLine}`;
  }
  if (arcBad) problems.push(`${arcBad} distances along lines out of step`);
  if (overlaps) problems.push(`${overlaps} pieces share a stretch of their line with another`);
  const gOpen = openings(g1);
  if (g1.status !== 0) problems.push(`Göschenen status ${g1.status}`);
  if (steep < 10) problems.push(`only ${steep} steep road pieces found to test`);
  if (!(worstAfter < 0.04)) problems.push(`a road tilted ${(worstAfter * 100).toFixed(1)}% across after`);
  if (gOpen.open && gOpen.step > 0.05) problems.push(`Göschenen opened (${gOpen.open} edges, step ${gOpen.step.toFixed(2)} m)`);
  if (drawn.triangles !== g1.tc) problems.push(`physics stands on ${g1.tc} triangles, ${drawn.triangles} are drawn`);
  console.log(`terrain under roads: a 30% hillside's road ${(worstTilt * 100).toFixed(2)}% across (its middle within ${worstAlong.toFixed(2)} m), ` +
    `closed ${hillOpen.open ? `but for ${hillOpen.open} edges with corners on them (≤ ${hillOpen.step.toFixed(3)} m)` : 'everywhere'}, ` +
    `${cutMarks} vertices marked cut and ${fillMarks} fill; a pin 2 m up held to ${atPin.toFixed(3)} m, ${ramps.join(', ')}; a portal 7 m under it held to ${atPortal.toFixed(3)} m, a deck as low left alone (${deckLeft.toFixed(3)} m); ${floorLine}; ${earthLine}; ${mouthLine}; ${edgePinLine}; ${bumpLine}; ${byMouths.join('; ')}; ` +
    `Göschenen ${out.count} pieces (${drawn.used} cut in), ` +
    `triangles ${g0.tc} → ${g1.tc}, ${steep} pieces over 10% across before, at most ${(worstAfter * 100).toFixed(1)}% after, closed ` +
    `${gOpen.open ? `but for ${gOpen.open} edges with corners on them (≤ ${gOpen.step.toFixed(3)} m)` : 'everywhere'}; ` +
    `${restarts} lines whose dash lengths start again at the tile's edge, the pieces' distances along every line in step and apart; ${portalLine}; ${trackLine} — ${problems.length ? `WRONG: ${problems.join('; ')}` : 'as built'}`);
  if (problems.length) process.exitCode = 1;
}

/* ---- 22. each road's own width (formats/road-widths.js): Göschenen's tile
 * and swisstopo's identify answer for it, saved (tools/fixtures). One
 * rectangle is planned for a village; the answer's roads are read once
 * each; nearly every road segment takes the width class of the landscape
 * model's road beside it, and the classes are the ones measured there:
 * the secondary road (the Gotthardstrasse) 6 m, the footways 1 m, most of
 * the village lanes (base.vt's 'minor') the 2 m class. */
{
  const { Core } = await import('../js/core/wasm.js');
  const { decodeVectorTile, schemaTables } = await import('../js/formats/vector-tile.js');
  const { TRANSPORT } = await import('../js/adapters/swisstopo-transport.js');
  const { blockSegments, planBoxes, readAnswer, matchWidths, segmentsHash } = await import('../js/formats/road-widths.js');
  const core = new Core(new WebAssembly.Instance(mod, {}));
  const problems = [];
  const vt = decodeVectorTile(core, new Uint8Array(fs.readFileSync(new URL('../tools/fixtures/vt-goeschenen-14-8582-5785.pbf', import.meta.url))), { z: 14, x: 8582, y: 5785, schema: TRANSPORT });
  const seg = blockSegments(vt.block);
  const tile = { z: 14, x: 8582, y: 5785, ...seg, words: seg.words.slice() };
  const kinds = schemaTables(TRANSPORT).kinds;
  const matchable = new Uint8Array(64), widest = new Float32Array(64), widths = new Float32Array(16);
  kinds.forEach((k, i) => { if (k.material) { matchable[i] = 1; widest[i] = 2 * k.half + 0.5; } });
  TRANSPORT.widthClasses.widths.forEach((w, i) => { widths[i] = w; });
  const rules = { matchable, widest, widths, classes: TRANSPORT.widthClasses.objektart };
  const boxes = planBoxes(tile, matchable);
  if (boxes.length !== 1) problems.push(`${boxes.length} rectangles planned for a village`);
  const answer = JSON.parse(fs.readFileSync(new URL('../tools/fixtures/identify-goeschenen-14-8582-5785.json', import.meta.url), 'utf8'));
  const roads = new Map();
  const rows = readAnswer(answer, { field: 'objektart' }, rules.classes, roads);
  readAnswer(answer, { field: 'objektart' }, rules.classes, roads);   // a second answer with the same roads adds none
  const m = matchWidths(tile, roads, rules);
  // By kind: the share of its length matched, and the class most of it took.
  const f32 = new Float32Array(tile.words.buffer, tile.words.byteOffset, tile.words.length);
  const per = {};
  for (let i = 0; i < tile.count; i++) {
    const attr = tile.words[i * 8 + 6], k = attr & 63;
    if (!matchable[k] || (attr >>> 6) & 3) continue;
    const len = Math.hypot(f32[i * 8 + 2] - f32[i * 8], f32[i * 8 + 3] - f32[i * 8 + 1]) * tile.metres;
    const e = per[kinds[k].id] ??= { len: 0, matched: 0, by: {} };
    e.len += len;
    if (m.codes[i]) { e.matched += len; e.by[widths[m.codes[i]]] = (e.by[widths[m.codes[i]]] || 0) + len; }
  }
  const top = (id) => { const e = per[id]; if (!e) return [0, 0]; const [w, l] = Object.entries(e.by).sort((a, b) => b[1] - a[1])[0] ?? [0, 0]; return [Number(w), l / e.matched]; };
  const share = m.matched / m.asked;
  if (rows !== 89 || roads.size !== 89) problems.push(`read ${rows} rows into ${roads.size} roads (89 expected)`);
  if (!(share > 0.95)) problems.push(`only ${(share * 100).toFixed(0)}% of the segments matched`);
  const [sw] = top('secondary'), [fw] = top('footway'), [mw, ms] = top('minor');
  if (Math.abs(sw - 7.2) > 0.01) problems.push(`the secondary road took ${sw} m`);
  if (Math.abs(fw - 1.2) > 0.01) problems.push(`the footways took ${fw} m`);
  if (Math.abs(mw - 2.3) > 0.01 || !(ms > 0.6)) problems.push(`the lanes took ${mw} m for ${(ms * 100).toFixed(0)}%`);
  const h1 = segmentsHash(tile.words), copy = tile.words.slice();
  copy[6] = (copy[6] & 0x0fffffff) | (5 << 28);
  if (segmentsHash(copy) !== h1) problems.push('a width written in changes what the tile is kept under');
  console.log(`exact widths: Göschenen ${boxes.length} rectangle, ${roads.size} roads, ${m.matched} of ${m.asked} segments matched ` +
    `(${(share * 100).toFixed(0)}%); the secondary road ${sw.toFixed(1)} m, footways ${fw.toFixed(1)} m, lanes ${mw.toFixed(1)} m for ${(ms * 100).toFixed(0)}% — ${problems.length ? `WRONG: ${problems.join('; ')}` : 'as built'}`);
  if (problems.length) process.exitCode = 1;
}

/* ---- 23. tunnels (engine/tunnels, wasm/src/tunnel.c): the stand-in
 * railway's tunnel (tools/mock-vector.mjs RAIL) and Göschenen's real tile
 * found as runs and made into tubes (both tracks one bore, both ends
 * portals; the Gotthard rail tunnel's tracks running in at the station's
 * portal), the cross-sections closed loops turning the right way, the
 * Gotthard road tunnel's floor through its culmination, and a mesh: every
 * triangle facing inwards (collars outwards), the floor at its height, the
 * caps and collars there. */
{
  const { Core } = await import('../js/core/wasm.js');
  const { decodeVectorTile, schemaTables } = await import('../js/formats/vector-tile.js');
  const { TRANSPORT } = await import('../js/adapters/swisstopo-transport.js');
  const { encodeVectorTile, RAIL } = await import('../tools/mock-vector.mjs');
  const { TOWN } = await import('../tools/mock-data.mjs');
  const { tunnelRuns, END } = await import('../js/engine/tunnels/runs.js');
  const { tubesFrom, TUBE_END } = await import('../js/engine/tunnels/groups.js');
  const { horseshoe, circle, box, floorProfile, tableEntry, sectionFor, TUNNEL_TABLE, ceilingSpan } = await import('../js/engine/tunnels/sections.js');
  const { meshPoints, buildTunnelMesh, MESH_END } = await import('../js/engine/tunnels/mesh.js');
  const { ecefToGeodetic } = await import('../js/core/math.js');
  const core = new Core(new WebAssembly.Instance(mod, {}));
  const kinds = schemaTables(TRANSPORT).kinds;
  const problems = [];
  // (a) The stand-in railway's tunnel, over the tiles it crosses.
  const M_LAT = 111132, M_LON = 111320 * Math.cos((46.17 * Math.PI) / 180);
  const at = (e, n) => [TOWN.west + e / M_LON, TOWN.south + n / M_LAT];
  const n14 = 2 ** 14, tx = (lon) => Math.floor(((lon + 180) / 360) * n14);
  const ty = (lat) => Math.floor(((1 - Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) / Math.PI) / 2) * n14);
  const [w0, s0] = at(RAIL.tunnel[0] - 300, RAIL.north - 200), [e0, n0] = at(RAIL.tunnel[1] + 300, RAIL.north + 200);
  const runs = [];
  for (let X = tx(w0); X <= tx(e0); X++) for (let Y = ty(n0); Y <= ty(s0); Y++) {
    const r = decodeVectorTile(core, encodeVectorTile(14, X, Y).bytes, { z: 14, x: X, y: Y, schema: TRANSPORT });
    if (r.block) runs.push(...tunnelRuns(r.block, 14, X, Y, kinds));
  }
  const tubes = tubesFrom(runs);
  const rail = tubes.filter((t) => t.family === 2);
  const t0 = rail[0];
  if (rail.length !== 1) problems.push(`stand-in: ${rail.length} railway tubes (1 expected)`);
  else {
    if (t0.tracks !== 2) problems.push(`stand-in: ${t0.tracks} tracks`);
    if (!t0.ends.every((e) => e.type === TUBE_END.PORTAL)) problems.push(`stand-in ends ${t0.ends.map((e) => e.type)}`);
    if (Math.abs(t0.length - (RAIL.tunnel[1] - RAIL.tunnel[0])) > 5) problems.push(`stand-in ${t0.length.toFixed(0)} m long`);
  }
  // (b) Göschenen: the rail tunnel's tracks run in at the station's portal, the road tunnel and the rack railway's are there.
  const vt = decodeVectorTile(core, new Uint8Array(fs.readFileSync(new URL('../tools/fixtures/vt-goeschenen-14-8582-5785.pbf', import.meta.url))), { z: 14, x: 8582, y: 5785, schema: TRANSPORT });
  const gRuns = tunnelRuns(vt.block, 14, 8582, 5785, kinds);
  const portalAt = (lon, lat, kind) => gRuns.some((r) => r.kind === kind && r.ends.some((e, i) => {
    if (e.type !== END.PORTAL) return false;
    const p = r.points, k = i ? p.length - 2 : 0;
    return Math.hypot((p[k] - lon) * 76500, (p[k + 1] - lat) * 111132) < 25;
  }));
  if (!portalAt(8.58876, 46.66282, 'rail')) problems.push('Göschenen: no rail portal at the station');
  if (!gRuns.some((r) => r.kind === 'trunk')) problems.push('Göschenen: no road tunnel');
  if (!gRuns.some((r) => r.kind === 'rack')) problems.push('Göschenen: no rack railway tunnel');
  // (5.18p) The ways passing under others with no tunnel in the data (runs.js impliedOf): at Göschenen a path crosses
  // under the rack railway's bridge with no point the two share, an implied run over it, its ground read at the
  // crossing and either side; a road crossing the rack line where that runs lower (its layer -1) is not one. Kept where
  // the bare ground at the crossing stands a way's clearance and 1.5 m over the line between its lowest either side
  // (runs.js impliedHolds: 6.0 m over a road by Bellinzona); and once built, the road's stretch in it left out of the
  // ground (vector/portals.js `inside`).
  const { impliedHolds } = await import('../js/engine/tunnels/runs.js');
  const { portalPinsFor: pinsForPortals } = await import('../js/engine/vector/portals.js');
  const gImplied = tunnelRuns(vt.block, 14, 8582, 5785, kinds, { crossings: true }).filter((r) => r.implied);
  const nearRun = (lon, lat) => gImplied.find((r) => {
    for (let i = 0; i < r.implied.crossings; i++) if (Math.hypot((r.implied.probe[3 * i] - lon) * 76500, (r.implied.probe[3 * i + 1] - lat) * 111132) < 3) return true;
    return false;
  });
  const pathBelow = nearRun(8.587964, 46.662226), roadOver = nearRun(8.587773, 46.661904);
  const runLength = (r) => r ? Math.abs(r.ends[1].pin.s - r.ends[0].pin.s) : 0;
  const humpOf = (h, sideH) => {
    const probe = [8.6, 46.5, 50, 8.6, 46.5, 30, 8.6, 46.5, 70, 8.6, 46.5, 26, 8.6, 46.5, 74];
    return impliedHolds({ implied: { probe: Float64Array.from(probe), crossings: 1, lo: 45, hi: 55 } }, Float64Array.of(500 + h, sideH[0], sideH[1], 501, 501), 2.5);
  };
  const humpHolds = humpOf(6.0, [500, 500.5]), lowHolds = humpOf(3.0, [500, 500.5]), slopeHolds = humpOf(6.0, [497, 503]);
  const runI = pathBelow ?? { ends: [{ pin: { x: 100, y: 100, s: 10, dir: -1, line: 7 } }, { pin: { x: 200, y: 100, s: 60, dir: 1, line: 7 } }], points: Float64Array.of(8.58, 46.66, 8.581, 46.66), implied: {} };
  const k0 = 0, endLon = runI.points[k0], endLat = runI.points[k0 + 1];
  const inLon = (endLon - runI.points[2]) * 76500, inLat = (endLat - runI.points[3]) * 111132, inLong = Math.hypot(inLon, inLat);
  const insideI = pinsForPortals([runI], [{ lon: endLon, lat: endLat, mapX: inLon / inLong, mapY: inLat / inLong, implied: true, way: [endLon, endLat], over: null, side: 2, fill: null }],
    { z: 14, x: 8582, y: 5785, extent: 4096, mpu: 0.4 }).inside;
  const impliedLine = `ways passing under others with no tunnel in the data at Göschenen: ${gImplied.length} found, the path under the rack bridge ` +
    `${pathBelow ? `${runLength(pathBelow).toFixed(1)} m (${pathBelow.implied.crossings} crossing, ${pathBelow.implied.probe.length / 3} points read)` : 'not found'}, ` +
    `the road over the lower rack line ${roadOver ? 'taken' : 'not taken'}; a 6 m hump over a road ${humpHolds ? 'kept' : 'dropped'}, 3 m ${lowHolds ? 'kept' : 'dropped'}, ` +
    `6 m on a slope rising 6 m across it ${slopeHolds ? 'kept' : 'dropped'}; built, ${insideI ? `${(insideI[2] - insideI[1]).toFixed(1)} m of its road` : 'none'} left out of the ground`;
  if (!(pathBelow && !roadOver && runLength(pathBelow) >= 8 && humpHolds && !lowHolds && slopeHolds && insideI &&
        Math.abs(insideI[2] - insideI[1] - runLength(pathBelow)) < 0.01)) problems.push(impliedLine);
  const gTubes = tubesFrom(gRuns);
  const gRail = gTubes.filter((t) => t.family === 2).sort((a, b) => b.length - a.length)[0];
  if (!gRail || gRail.tracks < 2 || gRail.ends[0].type !== TUBE_END.PORTAL && gRail.ends[1].type !== TUBE_END.PORTAL) problems.push(`Göschenen rail tube ${JSON.stringify(gRail?.ends)}`);
  // (c) Cross-sections: closed, counter-clockwise.
  for (const [name, sec] of [['road', horseshoe({ width: 10.5, height: 7, spring: 3, walkway: 1, kerb: 0.25, ceiling: 5 })],
    ['rail', horseshoe({ width: 5, height: 6.2, spring: 3, walkway: 0.6, kerb: 0.35 })], ['tube', circle({ diameter: 7.8, floor: 2.9, walkway: 1.1, kerb: 0.45 })],
    ['box', box({ width: 6, height: 5.5, walkway: 0.8, kerb: 0.2 })]]) {
    let area = 0;
    for (let i = 0; i < sec.count; i++) { const j = (i + 1) % sec.count; area += sec.points[i * 4] * sec.points[j * 4 + 1] - sec.points[j * 4] * sec.points[i * 4 + 1]; }
    if (!(area > 0)) problems.push(`${name} section turns the wrong way (${area})`);
  }
  // (d) The Gotthard road tunnel's floor through its culmination, from Göschenen.
  const road = TUNNEL_TABLE.find((e) => e.name === 'Gotthard Road Tunnel');
  const fl = floorProfile(road.length, 1080, 1146, road, 46.67, 46.53);
  if (Math.abs(fl(8000) - 1175) > 0.5 || Math.abs(fl(0) - 1080) > 0.01 || Math.abs(fl(road.length) - 1146) > 0.01) problems.push(`Gotthard road floor ${fl(0)}, ${fl(8000)}, ${fl(road.length)}`);
  if (tableEntry({ family: 2, length: 15008, points: Float64Array.of(8.589, 46.663, 0, 0, 0, 8.596, 46.596, 7500, 0, 0, 8.603, 46.528, 15008, 0, 0) })?.name !== 'Gotthard Rail Tunnel') problems.push('the Gotthard rail tunnel is not found in the table');
  // (e) The stand-in tube as a mesh.
  let meshLine = 'no mesh', meshCap = 'no cap', railLine = '', cutLine = '';
  if (t0) {
    const sec = sectionFor(t0, kinds.find((k) => k?.id === t0.kind), null);
    const floor = (s) => 500 + s * 0.01;
    const mp = meshPoints(t0, floor, sec.half, 20);
    const o = mp.origin, origin = geodeticToEcef(o.lon, o.lat, o.h);
    const m = buildTunnelMesh(core, { origin: [...origin], ends: [MESH_END.PORTAL, MESH_END.WALL], spring: sec.spring, ringStep: 25, collar: 0.8, collarDepth: 6 }, mp.points, sec.points);
    const f32 = new Float32Array(m.vertices.buffer, m.vertices.byteOffset, m.vertices.byteLength / 4);
    const i16 = new Int16Array(m.vertices.buffer, m.vertices.byteOffset, m.vertices.byteLength / 2);
    const idx = new Uint32Array(m.indices.buffer, m.indices.byteOffset, m.indexCount);
    const P = (v) => [f32[v * 13], f32[v * 13 + 1], f32[v * 13 + 2]];
    let wrong = 0, floorOff = 0, collars = 0, walls = 0;
    for (let t = 0; t < m.indexCount; t += 3) {
      const a = P(idx[t]), b = P(idx[t + 1]), c = P(idx[t + 2]);
      const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
      const nx = u[1] * v[2] - u[2] * v[1], ny = u[2] * v[0] - u[0] * v[2], nz = u[0] * v[1] - u[1] * v[0];
      const k = idx[t] * 26;
      if (nx * i16[k + 6] + ny * i16[k + 7] + nz * i16[k + 8] <= 0) wrong++;
      const mat = i16[k + 9];
      if (mat === 5) collars++;
      if (mat === 3 && i16[k + 6] !== 0) walls++;
    }
    for (let v = 0; v < m.vertexCount; v++) {
      // The floor (up 0) along the tube; out of the hillside beyond a portal it runs on level.
      if (i16[v * 26 + 9] !== 1 || Math.abs(f32[v * 13 + 7]) > 1e-4 || f32[v * 13 + 5] < 0 || f32[v * 13 + 5] > t0.length) continue;
      const p = P(v), g = ecefToGeodetic([p[0] + origin[0], p[1] + origin[1], p[2] + origin[2]]);
      floorOff = Math.max(floorOff, Math.abs(g.height - floor(f32[v * 13 + 5])));
    }
    if (wrong) problems.push(`${wrong} triangles face the wrong way`);
    if (floorOff > 0.02) problems.push(`the floor is ${floorOff.toFixed(3)} m off`);
    if (!collars) problems.push('no collar at the portal');
    // (5.17p) An end opening into another tube (JOIN): closed by a cap 5 cm past it, facing in (fsMeet leaves out what of
    // it lies in the other's room: live by Giubiasco the room under the main's walkway open to the distance past the
    // branch's end). Of its own material since 5.18m (tunnel.c MAT_CAP, 14: left out wherever it lies in that room). Its
    // lining runs on to it since 5.22c (a slit 5 cm wide all round between the two before).
    {
      const mj = buildTunnelMesh(core, { origin: [...origin], ends: [MESH_END.JOIN, MESH_END.WALL], spring: sec.spring, ringStep: 25, collar: 0.8, collarDepth: 6 }, mp.points, sec.points);
      const g32 = new Float32Array(mj.vertices.buffer, mj.vertices.byteOffset, mj.vertices.byteLength / 4);
      const g16 = new Int16Array(mj.vertices.buffer, mj.vertices.byteOffset, mj.vertices.byteLength / 2);
      const gi = new Uint32Array(mj.indices.buffer, mj.indices.byteOffset, mj.indexCount);
      let s0 = Infinity;
      for (let v = 0; v < mj.vertexCount; v++) s0 = Math.min(s0, g32[v * 13 + 5]);
      const capV = new Set();
      let capTris = 0, capWrong = 0;
      for (let t = 0; t < mj.indexCount; t += 3) {
        const vs = [gi[t], gi[t + 1], gi[t + 2]];
        if (!vs.every((v) => g16[v * 26 + 9] === 14 && Math.abs(g32[v * 13 + 5] - s0) < 1e-4)) continue;
        capTris++;
        vs.forEach((v) => capV.add(v));
        const a = vs.map((v) => [g32[v * 13], g32[v * 13 + 1], g32[v * 13 + 2]]);
        const u = [a[1][0] - a[0][0], a[1][1] - a[0][1], a[1][2] - a[0][2]], w = [a[2][0] - a[0][0], a[2][1] - a[0][1], a[2][2] - a[0][2]];
        const k = vs[0] * 26;
        if ((u[1] * w[2] - u[2] * w[1]) * g16[k + 6] + (u[2] * w[0] - u[0] * w[2]) * g16[k + 7] + (u[0] * w[1] - u[1] * w[0]) * g16[k + 8] <= 0) capWrong++;
      }
      // Its rim on the lining's last vertices, 5 cm past the end.
      let gap = null;
      for (const v of capV) {
        for (let q = 0; q < mj.vertexCount; q++) {
          if (capV.has(q) || Math.abs(g32[q * 13 + 5] - s0) > 1e-4 || Math.abs(g32[q * 13 + 6] - g32[v * 13 + 6]) > 1e-4 || Math.abs(g32[q * 13 + 7] - g32[v * 13 + 7]) > 1e-4) continue;
          gap = Math.hypot(g32[q * 13] - g32[v * 13], g32[q * 13 + 1] - g32[v * 13 + 1], g32[q * 13 + 2] - g32[v * 13 + 2]);
          break;
        }
        if (gap !== null) break;
      }
      meshCap = `a JOIN end's cap ${capTris} triangles, ${(-s0).toFixed(3)} m past it, ${gap?.toFixed(3)} m from its lining`;
      if (!capTris || capWrong || !(gap < 1e-3) || Math.abs(s0 + 0.05) > 1e-3) problems.push(`a JOIN end's cap: ${capTris} triangles, ${capWrong} facing out, ${-s0} m past the end, ${gap} m from its lining`);
    }
    // A road section with a ventilation ceiling: the slab faces down, everything else as before. From 18 m in (5.18x's
    // fix, sections.js ceilingSpan: from the portal, its end hung in the open in front of the cliff at Solduno), with
    // lamps every 12 m: the first hangs from the vault, the others under the slab.
    const road = horseshoe({ width: 10.5, height: 7, spring: 3, walkway: 1, kerb: 0.25, ceiling: 5 });
    const spans = [[{ covered: 9 }, null], [{ covered: 20 }, { covered: 9 }], [{ covered: 5500 }, { covered: 5500 }]].map((e) => ceilingSpan(e, 5500, 12));
    if (spans[0][0] !== 18 || !(spans[0][1] > 5500) || spans[1][0] !== 30 || spans[1][1] !== 5478 || spans[2][0] < spans[2][1]) problems.push(`ceilings from and to: ${JSON.stringify(spans)}`);
    const mr = buildTunnelMesh(core, { origin: [...origin], ends: [MESH_END.PORTAL, MESH_END.DARK], spring: road.spring, ringStep: 25, collar: 0.8, collarDepth: 6, ceiling: road.ceiling,
      ceilFrom: spans[0][0], ceilTo: spans[0][1], lampStep: 12, lampA: 0.4 * road.half, lampH: road.ceiling - 0.05, lampSize: 1.2 },
      meshPoints(t0, floor, road.half, 20).points, road.points);
    const rf = new Float32Array(mr.vertices.buffer, mr.vertices.byteOffset, mr.vertices.byteLength / 4);
    const ri = new Int16Array(mr.vertices.buffer, mr.vertices.byteOffset, mr.vertices.byteLength / 2);
    const rx = new Uint32Array(mr.indices.buffer, mr.indices.byteOffset, mr.indexCount);
    // (5.17n) Its top 0.3 m over it faces up (the duct's floor), and a bulkhead over the slab closes the duct where it
    // starts, facing out of the portal.
    let slab = 0, slabTop = 0, slabWrong = 0, bulkhead = 0, slabFrom = Infinity;
    for (let t = 0; t < mr.indexCount; t += 3) {
      const k = rx[t] * 26, mat = ri[k + 9];
      const a = [rf[rx[t] * 13], rf[rx[t] * 13 + 1], rf[rx[t] * 13 + 2]], b = [rf[rx[t + 1] * 13], rf[rx[t + 1] * 13 + 1], rf[rx[t + 1] * 13 + 2]], c = [rf[rx[t + 2] * 13], rf[rx[t + 2] * 13 + 1], rf[rx[t + 2] * 13 + 2]];
      const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
      const nx = u[1] * v[2] - u[2] * v[1], ny = u[2] * v[0] - u[0] * v[2], nz = u[0] * v[1] - u[1] * v[0];
      const h = [rx[t], rx[t + 1], rx[t + 2]].map((q) => rf[q * 13 + 7]);
      if (mat !== 7) continue;
      const s = [rx[t], rx[t + 1], rx[t + 2]].map((q) => rf[q * 13 + 5]);
      slabFrom = Math.min(slabFrom, ...s);
      if (s.every((x) => x === spans[0][0])) {
        // (Against its way: the vertices' along direction.)
        bulkhead++;
        if (Math.min(...h) < 5 - 1e-3 || nx * ri[k + 20] + ny * ri[k + 21] + nz * ri[k + 22] >= 0) slabWrong++;
        continue;
      }
      // Up at the origin: away from the earth's centre.
      const upward = nx * origin[0] + ny * origin[1] + nz * origin[2] > 0, top = Math.abs(h[0] - 5.3) < 1e-3;
      if (top) slabTop++; else slab++;
      if (upward !== top || nx * ri[k + 6] + ny * ri[k + 7] + nz * ri[k + 8] <= 0) slabWrong++;
      if (!top && Math.abs(h[0] - 5) > 1e-3) slabWrong++;
    }
    if (!slab || slab !== slabTop || slabWrong || !bulkhead || slabFrom !== spans[0][0]) problems.push(`ceiling slab: ${slab} triangles under it, ${slabTop} on it, ${slabWrong} wrong, ${bulkhead} of its bulkhead, from ${slabFrom} m in`);
    const hung = new Map();
    for (let v = 0; v < mr.vertexCount; v++) if (ri[v * 26 + 9] === 11) hung.set(Math.round(rf[v * 13 + 5] / 12) * 12, rf[v * 13 + 7]);
    const lampsHang = [...hung].filter(([at]) => at > 0).map(([at, h]) => (at < spans[0][0] ? h > 6 && h < 7 : Math.abs(h - 4.84) < 0.01));
    if (!(hung.get(12) > 6) || lampsHang.length < 3 || lampsHang.includes(false)) problems.push(`lamps by a ceiling's start: ${JSON.stringify([...hung].slice(0, 4))}`);
    // Per end (5.17c): out of its portal by 2 m, its floor rising 10% out there (as its approach), the collar's outer
    // side 10 m back along the tube and closed there, no wing walls; the far end's collar at the portal itself, a 3 m
    // outer side.
    const mc = buildTunnelMesh(core, { origin: [...origin], ends: [MESH_END.PORTAL, MESH_END.PORTAL], spring: sec.spring, ringStep: 25, collar: 0.8,
      collarDepth: [2, 0], shell: [10, 3], wingTop: [0, 0], rise: [0.1, 0] }, mp.points, sec.points);
    const cf = new Float32Array(mc.vertices.buffer, mc.vertices.byteOffset, mc.vertices.byteLength / 4);
    const ci = new Int16Array(mc.vertices.buffer, mc.vertices.byteOffset, mc.vertices.byteLength / 2);
    const cx = new Uint32Array(mc.indices.buffer, mc.indices.byteOffset, mc.indexCount);
    let cWrong = 0, alongLo = Infinity, alongHi = -Infinity, nearHi = Infinity, closed = 0;
    for (let t = 0; t < mc.indexCount; t += 3) {
      const a = [cf[cx[t] * 13], cf[cx[t] * 13 + 1], cf[cx[t] * 13 + 2]], b = [cf[cx[t + 1] * 13], cf[cx[t + 1] * 13 + 1], cf[cx[t + 1] * 13 + 2]], c = [cf[cx[t + 2] * 13], cf[cx[t + 2] * 13 + 1], cf[cx[t + 2] * 13 + 2]];
      const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
      const nx = u[1] * v[2] - u[2] * v[1], ny = u[2] * v[0] - u[0] * v[2], nz = u[0] * v[1] - u[1] * v[0], k = cx[t] * 26;
      if (nx * ci[k + 6] + ny * ci[k + 7] + nz * ci[k + 8] <= 0) cWrong++;
    }
    for (let v = 0; v < mc.vertexCount; v++) {
      if (ci[v * 26 + 9] !== 5) continue;
      const along = cf[v * 13 + 5];
      if (along < t0.length / 2) { alongLo = Math.min(alongLo, along); alongHi = Math.max(alongHi, along); if (Math.abs(along - 8) < 1e-3) closed++; }
      else nearHi = Math.min(nearHi, along);
    }
    // The floor 2 m out of the first portal: 0.2 m over the portal's.
    let outFloor = NaN;
    for (let v = 0; v < mc.vertexCount; v++) {
      if (ci[v * 26 + 9] !== 1 || Math.abs(cf[v * 13 + 5] + 2) > 1e-3 || Math.abs(cf[v * 13 + 7]) > 1e-4) continue;
      const q = [cf[v * 13] + origin[0], cf[v * 13 + 1] + origin[1], cf[v * 13 + 2] + origin[2]];
      outFloor = ecefToGeodetic(q).height - floor(0);
    }
    if (!(Math.abs(outFloor - 0.2) < 0.02)) problems.push(`the floor 2 m out of the portal is ${outFloor.toFixed(3)} m over the portal's (0.2 expected)`);
    if (cWrong) problems.push(`per-end collars: ${cWrong} triangles face the wrong way`);
    if (Math.abs(alongLo + 2) > 1e-3 || Math.abs(alongHi - 8) > 1e-3 || !closed) problems.push(`the first collar spans ${alongLo.toFixed(2)}..${alongHi.toFixed(2)} m along, ${closed} at its closed end (−2..8 expected, no wing walls)`);
    if (Math.abs(nearHi - (t0.length - 3)) > 0.05) problems.push(`the far collar's outer side reaches ${nearHi.toFixed(2)} m (${(t0.length - 3).toFixed(2)} expected)`);
    // (5.17n) Fittings: a railway's conductor rail over each track 5 m up (its underside, the contact wire, facing
    // down), its drop arms up to the vault; a road tube's jet fans in pairs under the crown, their undersides over the
    // road's clearance (4.6 m); what each is for (sections.js lookFor).
    const { lookFor, LOOK, LOOK_SAFETY, LOOK_SLAB } = await import('../js/engine/tunnels/sections.js');
    const fitted = (spec, section) => {
      const q = buildTunnelMesh(core, { origin: [...origin], ends: [MESH_END.PORTAL, MESH_END.PORTAL], spring: section.spring, ringStep: 25, collar: 0.8, collarDepth: 2, ...spec },
        meshPoints(t0, floor, section.half, 20).points, section.points);
      const qf = new Float32Array(q.vertices.buffer, q.vertices.byteOffset, q.vertices.byteLength / 4), qi = new Int16Array(q.vertices.buffer, q.vertices.byteOffset, q.vertices.byteLength / 2);
      let n = 0, lo = Infinity, hi = -Infinity, wire = 0;
      for (let v = 0; v < q.vertexCount; v++) {
        if (qi[v * 26 + 9] !== 8) continue;
        n++; lo = Math.min(lo, qf[v * 13 + 7]); hi = Math.max(hi, qf[v * 13 + 7]);
        const ol = Math.hypot(origin[0], origin[1], origin[2]);
        const down = -(qi[v * 26 + 6] * origin[0] + qi[v * 26 + 7] * origin[1] + qi[v * 26 + 8] * origin[2]) / (32767 * ol);
        if (down > 0.99 && Math.abs(qf[v * 13 + 7] - 5) < 1e-3) wire++;
      }
      return { n, lo, hi, wire, tris: q.indexCount / 3 };
    };
    const railSec = sectionFor({ ...t0, family: 2 }, { id: 'rail' }, null), roadSec = horseshoe({ width: 10.5, height: 7, spring: 3, walkway: 1, kerb: 0.25 });
    const railLook = lookFor({ ...t0, family: 2 }, { id: 'rail' }, railSec, null, 1500), roadLook = lookFor({ family: 1, oneway: true }, { id: 'motorway' }, roadSec, null, 1500);
    const rails = fitted({ overhead: railLook.overhead }, railSec), fans = fitted({ fanStep: roadLook.fanStep }, roadSec);
    // (5.17o) Its rails: heads 0.172 m over the floor (flush at the portal), two a track; an excavation out of each portal.
    const rq = buildTunnelMesh(core, { origin: [...origin], ends: [MESH_END.PORTAL, MESH_END.PORTAL], spring: railSec.spring, ringStep: 25, collar: 0.8,
      collarDepth: 2, gauge: railLook.gauge }, meshPoints(t0, floor, railSec.half, 20).points, railSec.points);
    const rqf = new Float32Array(rq.vertices.buffer, rq.vertices.byteOffset, rq.vertices.byteLength / 4), rqi = new Int16Array(rq.vertices.buffer, rq.vertices.byteOffset, rq.vertices.byteLength / 2);
    let railTop = 0, railFlush = 0, railVerts = 0;
    for (let v = 0; v < rq.vertexCount; v++) {
      if (rqi[v * 26 + 9] !== 9) continue;
      railVerts++;
      railTop = Math.max(railTop, rqf[v * 13 + 7]);
      if (Math.abs(rqf[v * 13 + 7] - 0.004) < 1e-4) railFlush++;
    }
    if (!(Math.abs(railTop - 0.172) < 1e-4) || !railFlush || railLook.gauge !== 0.7175) problems.push(`rails: ${railVerts} vertices, heads ${railTop.toFixed(3)} m up, ${railFlush} flush at a portal, half gauge ${railLook.gauge}`);
    // (5.17q) Each line where it runs (mesh points: how many, then each): a double track 4.2 m apart, rails and a bed
    // for both; a line 19.9 m off in a bore one line wide kept 1.5 m in from the kerbs (the floor 2.9 m either side:
    // its sleepers clear of the walkway); beds 2.8 m across, a hair over the floor, under each track.
    const railsWith = (offs, floorHalf = 0) => {
      const mp2 = meshPoints(t0, floor, railSec.half, 20);
      for (let k = 0; k < mp2.count; k++) {
        mp2.points[k * 16 + 9] = offs.length;
        for (let i = 0; i < 6; i++) mp2.points[k * 16 + 10 + i] = offs[i] ?? 0;
      }
      const q = buildTunnelMesh(core, { origin: [...origin], ends: [MESH_END.PORTAL, MESH_END.PORTAL], spring: railSec.spring, ringStep: 25, collar: 0.8,
        collarDepth: 2, gauge: railLook.gauge, floorHalf }, mp2.points, railSec.points);
      const q32 = new Float32Array(q.vertices.buffer, q.vertices.byteOffset, q.vertices.byteLength / 4);
      const qi = new Int16Array(q.vertices.buffer, q.vertices.byteOffset, q.vertices.byteLength / 2);
      let rails = 0, beds = 0, far = 0, bedLo = Infinity, bedHi = -Infinity, bedUp = Infinity, room = 0;
      const near = new Map();   // (5.17t) each bed's nearest track left and right, by where its middle is
      for (let k = 0; k < mp2.count; k++) room = Math.max(room, Math.abs(mp2.points[k * 16 + 7]) + floorHalf * mp2.points[k * 16 + 8] - 1.5);
      for (let v = 0; v < q.vertexCount; v++) {
        const m = qi[v * 26 + 9];
        if (m === 9) { rails++; far = Math.max(far, Math.abs(q32[v * 13 + 6])); }
        if (m === 12) {
          beds++; bedLo = Math.min(bedLo, q32[v * 13 + 6]); bedHi = Math.max(bedHi, q32[v * 13 + 6]); bedUp = Math.min(bedUp, q32[v * 13 + 7]);
          const mid = Math.round((q32[v * 13 + 6] - (qi[v * 26 + 23] / 32767) * 2) * 10) / 10;
          near.set(mid, `${q32[v * 13 + 8].toFixed(1)}/${q32[v * 13 + 9].toFixed(1)}`);
        }
      }
      return { rails, beds, far, bedLo, bedHi, bedUp, room, near };
    };
    const one = railsWith([0]), pair = railsWith([-2.1, 2.1]), parting = railsWith([0, 19.9], 2.9), turnout = railsWith([0, 1]);
    // (5.17t) Each bed knows the nearest track either side (none: 9 m), so the beds of tracks parting at a switch are
    // one (tunnel.wgsl tTrack): 4.2 m apart, each sees the other; at a switch's start, 1 m apart, the same.
    const nearOf = (q) => [...q.near.entries()].sort((a, b) => a[0] - b[0]).map(([m, n]) => `${m.toFixed(1)}: ${n}`).join(', ');
    railLine = `; rails for 2 lines 4.2 m apart ${pair.rails} vertices (one line's ${one.rails}), beds ${pair.beds} (${one.beds}) from ${pair.bedLo.toFixed(2)} to ${pair.bedHi.toFixed(2)} m, ${(one.bedUp * 1000).toFixed(0)} mm up, each bed's nearest tracks ${nearOf(pair)} (one line's ${nearOf(one)}; 1 m apart ${nearOf(turnout)}); a line 19.9 m off: its rails within ${parting.far.toFixed(2)} m (its track kept within ${parting.room.toFixed(2)} m, 1.5 m in from the kerbs)`;
    if (pair.rails !== 2 * one.rails || pair.beds !== 2 * one.beds || !(Math.abs(pair.bedHi - 3.5) < 1e-3) || !(one.bedUp > 0.002 && one.bedUp < 0.01) || !(parting.far <= parting.room + 0.7175 + 0.072 + 1e-3) ||
        nearOf(pair) !== '-2.1: -9.0/4.2, 2.1: -4.2/9.0' || nearOf(one) !== '0.0: -9.0/9.0' || nearOf(turnout) !== '0.0: -9.0/1.0, 1.0: -1.0/9.0') {
      problems.push(`tracks: 4.2 m apart rails ${pair.rails} (one ${one.rails}), beds ${pair.beds} (${one.beds}) to ${pair.bedHi} m, ${one.bedUp} m up, nearest ${nearOf(pair)} (${nearOf(one)}; ${nearOf(turnout)}); 19.9 m off kept within ${parting.far} m`);
    }
    // (5.18c) On a raised bed (TunnelSpec.bedTop 0.25 with the open track built in 3D, tunnels.js TRACK_BED: the open
    // track's 0.30 over the ground pinned 5 cm under the floor at a mouth): each track's rails stand right on its top
    // (heads 0.422 m over the floor, at the portals too: the open track runs in at that height), its sides 1 in 1.5
    // down to the floor (toes 2.07 m out); two lines 4.2 m apart share one bed, as the open track's do (their toes would
    // meet 0.1 m under the floor, where the open track's reach), the side of each towards the other level out to the
    // line midway, no toe on the floor between them.
    const raised = (offs) => {
      const mp2 = meshPoints(t0, floor, railSec.half, 20);
      for (let k = 0; k < mp2.count; k++) {
        mp2.points[k * 16 + 9] = offs.length;
        for (let i = 0; i < 6; i++) mp2.points[k * 16 + 10 + i] = offs[i] ?? 0;
      }
      const q = buildTunnelMesh(core, { origin: [...origin], ends: [MESH_END.PORTAL, MESH_END.PORTAL], spring: railSec.spring, ringStep: 25, collar: 0.8,
        collarDepth: 2, gauge: railLook.gauge, bedTop: 0.25 }, mp2.points, railSec.points);
      const f = new Float32Array(q.vertices.buffer, q.vertices.byteOffset, q.vertices.byteLength / 4);
      const s = new Int16Array(q.vertices.buffer, q.vertices.byteOffset, q.vertices.byteLength / 2);
      let headLo = Infinity, headHi = -Infinity, foot = Infinity, top = -Infinity, toe = 0, between = 0;
      for (let v = 0; v < q.vertexCount; v++) {
        const m = s[v * 26 + 9], a = f[v * 13 + 6], h = f[v * 13 + 7];
        if (m === 9) { if (h > 0.4) { headLo = Math.min(headLo, h); headHi = Math.max(headHi, h); } else foot = Math.min(foot, h); }
        if (m !== 12) continue;
        if (h > 0.1) top = Math.max(top, h);
        else { toe = Math.max(toe, Math.abs(a)); if (Math.abs(a) < 0.5) between++; }
      }
      return { headLo, headHi, foot, top, toe, between };
    };
    const lone = raised([0]), shared = raised([-2.1, 2.1]);
    railLine += `; on a raised bed the rails' heads ${lone.headLo.toFixed(3)}..${lone.headHi.toFixed(3)} m up (their feet ${lone.foot.toFixed(3)}), its top ` +
      `${lone.top.toFixed(3)} m, its toes ${lone.toe.toFixed(2)} m out; for 2 lines 4.2 m apart ${shared.toe.toFixed(2)} m out, ${shared.between} on the floor between them`;
    if (!(Math.abs(lone.headLo - 0.422) < 1e-3 && Math.abs(lone.headHi - 0.422) < 1e-3 && Math.abs(lone.foot - 0.25) < 1e-3 && Math.abs(lone.top - 0.25) < 1e-3 &&
          Math.abs(lone.toe - 2.07) < 0.01 && Math.abs(shared.toe - 4.17) < 0.01 && shared.between === 0)) {
      problems.push(`raised bed: heads ${lone.headLo}..${lone.headHi}, feet ${lone.foot}, top ${lone.top}, toes ${lone.toe} (2 lines: ${shared.toe}, ${shared.between} between)`);
    }
    // (5.18m) A bored tube two lines wide, its walkways given way (sections.js circle, tunnel.c walkway_at): its walls'
    // foot slid down its circle (wallRound), so its room under the arch's middle is within the outline its cut has
    // (outlineAt: the circle stretched across); lowered straight down, its floor stood 0.7 m out of it in each corner,
    // and the ground the cut leaves showed there, by the Ceneri base tunnel's north portal.
    {
      const { outlineAt, wallRound } = await import('../js/engine/tunnels/sections.js');
      const cs = circle({ diameter: 7.8, floor: 2.9, walkway: 1.1, kerb: 0.45 }), o2 = outlineAt(cs, 2);
      const mp4 = meshPoints(t0, floor, cs.half, 20);
      for (let k = 0; k < mp4.count; k++) { mp4.points[k * 16 + 7] = 0; mp4.points[k * 16 + 8] = 2; }
      const q = buildTunnelMesh(core, { origin: [...origin], ends: [MESH_END.PORTAL, MESH_END.PORTAL], spring: cs.spring, ringStep: 25, collar: 0.8,
        collarDepth: 2, floorHalf: cs.low.inner, half: cs.low.half, kerb: cs.kerb, wallY: wallRound(cs) }, mp4.points, cs.points);
      const f = new Float32Array(q.vertices.buffer, q.vertices.byteOffset, q.vertices.byteLength / 4);
      const s = new Int16Array(q.vertices.buffer, q.vertices.byteOffset, q.vertices.byteLength / 2);
      let out = 0, floorTo = 0;
      for (let v = 0; v < q.vertexCount; v++) {
        const m = s[v * 26 + 9], a = f[v * 13 + 6], h = f[v * 13 + 7];
        if (m < 1 || m > 4 || h >= o2.archY) continue;
        out = Math.max(out, Math.hypot(a / o2.archA, (h - o2.archY) / o2.lowR));
        if (h < 0.01) floorTo = Math.max(floorTo, Math.abs(a));
      }
      railLine += `; a bored tube 2 lines wide: its floor ${floorTo.toFixed(2)} m out, its room under the arch's middle within ${out.toFixed(4)} of its cut's outline`;
      if (!(wallRound(cs) > 2.6 && out <= 1.001 && floorTo > 5.7)) problems.push(`a bored tube 2 lines wide: its room ${out} of its cut's outline, its floor ${floorTo} m out`);
    }
    // (5.17t) A portal's cutting: 20 m out of the collar at the first end, its walls 4 m either side of the middle,
    // the left 5 m high falling to 0.5 m, the right 3 m with the ground beside it falling to 2 m under the floor (5.17v:
    // its foot under that), the headwall 10 m: concrete walls and headwall, the floor and the tracks out to its end (the
    // tube's rails running on into it, not flush at the collar).
    {
      const mp3 = meshPoints(t0, floor, railSec.half, 20);
      const n = 11, tops = new Float32Array(2 * n), feet = new Float32Array(2 * n).fill(-0.3), head = new Float32Array(9).fill(10);
      for (let i = 0; i < n; i++) { tops[2 * i] = 5 - (4.5 * i) / (n - 1); tops[2 * i + 1] = 3; feet[2 * i + 1] = -0.3 - (2 * i) / (n - 1); }
      const spec3 = { origin: [...origin], ends: [MESH_END.PORTAL, MESH_END.PORTAL], spring: railSec.spring, ringStep: 25, collar: 0.8, collarDepth: 2,
        gauge: railLook.gauge, cutting: [{ len: 20, half: 4, tops, feet, head }, null] };
      const q3 = buildTunnelMesh(core, spec3, mp3.points, railSec.points);
      const q0 = buildTunnelMesh(core, { ...spec3, cutting: null }, mp3.points, railSec.points);
      const s0 = mp3.points[3], floor0 = mp3.points[2];
      const look = (q) => {
        const f32 = new Float32Array(q.vertices.buffer, q.vertices.byteOffset, q.vertices.byteLength / 4);
        const i16 = new Int16Array(q.vertices.buffer, q.vertices.byteOffset, q.vertices.byteLength / 2);
        let collar = 0, top = -Infinity, low = Infinity, floorOut = Infinity, railOut = Infinity, railFlushIn = 0;
        for (let v = 0; v < q.vertexCount; v++) {
          const m = i16[v * 26 + 9], sv = f32[v * 13 + 5];
          // (5.17v: a portal's concrete is its own material, 13, its height over the floor in ah.y.)
          if (m === 13) { collar++; top = Math.max(top, f32[v * 13 + 7]); low = Math.min(low, f32[v * 13 + 7]); }
          if (m === 1) floorOut = Math.min(floorOut, sv - s0);
          if (m === 9) { railOut = Math.min(railOut, sv - s0); if (Math.abs(sv - (s0 - 2)) < 1e-3 && Math.abs(f32[v * 13 + 7] - 0.004) < 1e-4) railFlushIn++; }
        }
        return { collar, top, low, floorOut, railOut, railFlushIn };
      };
      const a3 = look(q3), a0 = look(q0);
      cutLine = `; a portal's cutting 20 m long: ${a3.collar} vertices of its wing walls and headwall (light concrete), from ${a3.low.toFixed(2)} to ${a3.top.toFixed(2)} m over the floor, its floor and tracks out to ${(-a3.floorOut).toFixed(1)} and ${(-a3.railOut).toFixed(1)} m from the tube's end (without it ${(-a0.railOut).toFixed(1)}), ${a3.railFlushIn} rails' vertices flush at its collar (without it ${a0.railFlushIn})`;
      if (!(a3.collar > 40) || a0.collar !== 0 || !(Math.abs(a3.top - 10) < 0.15) || !(Math.abs(a3.low + 2.3) < 1e-3) || !(a3.floorOut < -21.9) || !(a3.railOut < -21.9) || a3.railFlushIn !== 0 || !(a0.railFlushIn > 0)) {
        problems.push(`cutting: ${JSON.stringify(a3)} without it ${JSON.stringify(a0)}`);
      }
    }
    // (5.17p) Luminaires' housings every 12 m, their diffusers facing down; a handrail 1.35 m up along both walls.
    const lq = buildTunnelMesh(core, { origin: [...origin], ends: [MESH_END.PORTAL, MESH_END.PORTAL], spring: roadSec.spring, ringStep: 25, collar: 0.8,
      collarDepth: 2, lampStep: 12, lampA: 2, lampH: 6.5, lampSize: 1.2 }, meshPoints(t0, floor, roadSec.half, 20).points, roadSec.points);
    const hq = buildTunnelMesh(core, { origin: [...origin], ends: [MESH_END.PORTAL, MESH_END.PORTAL], spring: railSec.spring, ringStep: 25, collar: 0.8,
      collarDepth: 2, handrail: 1.35 }, meshPoints(t0, floor, railSec.half, 20).points, railSec.points);
    const count = (q, mat, test) => {
      const f = new Float32Array(q.vertices.buffer, q.vertices.byteOffset, q.vertices.byteLength / 4), i = new Int16Array(q.vertices.buffer, q.vertices.byteOffset, q.vertices.byteLength / 2);
      let n = 0;
      for (let v = 0; v < q.vertexCount; v++) if (i[v * 26 + 9] === mat && test(f, i, v)) n++;
      return n;
    };
    const ol = Math.hypot(origin[0], origin[1], origin[2]);
    const lampsDown = count(lq, 11, (f, i, v) => -(i[v * 26 + 6] * origin[0] + i[v * 26 + 7] * origin[1] + i[v * 26 + 8] * origin[2]) / (32767 * ol) > 0.99) / 4;
    const railsAt = count(hq, 8, (f) => true);
    if (!(lampsDown > 100) || !(railsAt > 0)) problems.push(`luminaires ${lampsDown}, handrail vertices ${railsAt}`);

    if (!(rails.wire > 0) || Math.abs(rails.lo - 5) > 1e-3 || !(rails.hi > 5.16 && rails.hi < 8)) problems.push(`the conductor rail: ${rails.n} vertices, ${rails.lo.toFixed(2)}..${rails.hi.toFixed(2)} m up, ${rails.wire} of its wire`);
    if (!(fans.n > 0) || !(fans.lo >= 4.6 - 1e-3)) problems.push(`jet fans: ${fans.n} vertices, from ${fans.lo.toFixed(2)} m up`);
    // (5.18t: a path's underpass is a walk tunnel, a hill path's 400 m one the bare rock, a track's underpass a small road's.)
    const walkBox = box({ width: 3, height: 2.6 });
    const looks = [lookFor({ family: 1 }, { id: 'footway' }, walkBox, null, 40).look, lookFor({ family: 1 }, { id: 'path' }, walkBox, null, 40).look,
      lookFor({ family: 1 }, { id: 'path' }, walkBox, null, 400).look, lookFor({ family: 1 }, { id: 'track' }, walkBox, null, 40).look,
      railLook.look, roadLook.look];
    if (looks.join() !== [LOOK.FOOT, LOOK.FOOT, LOOK.ROCK, LOOK.ROAD, LOOK.RAIL, LOOK.ROAD].join() || roadLook.ways !== 1 || !(roadLook.flags & LOOK_SAFETY) || railLook.flags & LOOK_SLAB) problems.push(`looks ${looks.join()}, ways ${roadLook.ways}, flags ${roadLook.flags}/${railLook.flags}`);
    const fitLineN = `fittings: a conductor rail ${rails.lo.toFixed(2)}..${rails.hi.toFixed(2)} m up (${rails.n} vertices), jet fans from ${fans.lo.toFixed(2)} m up (${fans.n / 64} pairs, every ${roadLook.fanStep} m), rails' heads ${railTop.toFixed(3)} m up (${railVerts} vertices, flush at the portals${railLine}${cutLine}), ${lampsDown} luminaires facing down, a handrail (${railsAt} vertices)`;
    meshLine = `stand-in tube ${m.rings} rings, ${m.vertexCount} vertices, ${m.indexCount / 3} triangles (${collars} of the collar and wing walls), floor within ${floorOff.toFixed(3)} m; ${fitLineN}; ` +
      `as a road tunnel with a ventilation ceiling ${mr.indexCount / 3} triangles, ${slab} of the slab facing down at 5 m, ${slabTop} up on it, from ${slabFrom} m in, a bulkhead of ${bulkhead} over it there, the lamp 12 m in ${hung.get(12)?.toFixed(2)} m up, the next ${hung.get(24)?.toFixed(2)} m; ` +
      `per-end collars ${alongLo.toFixed(1)}..${alongHi.toFixed(1)} m and from ${nearHi.toFixed(1)} m, ${mc.indexCount / 3} triangles, the floor out of the portal ${outFloor.toFixed(2)} m up; ${meshCap}`;
  }
  // (f) Fitted to the ground (fit.js): a 17 m minor road under a 5 m embankment, a stretch with no room, a long
  // tunnel's portal in a hillside rising 1 in 2 from 3.25 m in, and floors kept under the ground (5.17e).
  const { fitPoints, fitTube, underGround } = await import('../js/engine/tunnels/fit.js');
  const { clearanceFor, outlineAt } = await import('../js/engine/tunnels/sections.js');
  const M = 111320 * Math.cos((46.5 * Math.PI) / 180);
  const straight = (L, kind, family = 1, far = TUBE_END.PORTAL) => {
    const n = Math.round(L / 2) + 1, pts = new Float64Array(n * 5);
    for (let k = 0; k < n; k++) { const s = Math.min(L, 2 * k); pts[k * 5] = 8.6 + s / M; pts[k * 5 + 1] = 46.5; pts[k * 5 + 2] = s; }
    return { family, kind, length: L, points: pts, tracks: 1,
      ends: [{ type: TUBE_END.PORTAL, lon: 8.6, lat: 46.5, dirX: -1, dirY: 0 }, { type: far, lon: 8.6 + L / M, lat: 46.5, dirX: 1, dirY: 0 }] };
  };
  const fitOn = (tube, ground, short = true, floorAt = () => 500, overs = null, bareGround = null, bedsAt = null) => {
    const kind = kinds.find((k) => k?.id === tube.kind), sec = sectionFor(tube, kind, null);
    const pts = fitPoints(tube, short, sec, overs), heights = new Float64Array(pts.lonlat.length / 2);
    const at = (fn) => Float64Array.from(heights, (_, i) => 500 + fn((pts.lonlat[2 * i] - 8.6) * M, (pts.lonlat[2 * i + 1] - 46.5) * 111132));
    heights.set(at(ground));
    return fitTube({ tube, floorAt, section: sec, clearance: clearanceFor(tube, kind), kind, short, pts, heights, bare: bareGround ? at(bareGround) : null,
      beds: bedsAt ? Float64Array.from(pts.ks, (k) => 500 + bedsAt(tube.points[k * 5 + 2])) : null });
  };
  // The underpass's roof as thin as the 5 m of ground over it leaves room for (0.4 m: its top 0.2 m under the road over
  // it); from its portals as mapped (5.18u: up to 5.18t it started 2 m in, where the embankment rising from its toes
  // covered it, the road on in an open cutting short of that; what of it stands in the open is not drawn: clips.js).
  const under = fitOn(straight(17, 'minor'), (x) => -0.5 + 5.5 * Math.min(1, Math.max(0, (Math.min(x, 17 - x) - 0.5) / 1.5)));
  const u0 = under.ends[0], u1 = under.ends[1];
  // (5.18x7) The same with a second line in its bore coming out of the hill 0.15 m past its first portal (groups.js
  // `past`): its mouth reaches out that far.
  const pastTube = straight(17, 'minor');
  pastTube.ends[0].past = 0.15;
  const pastFit = fitOn(pastTube, (x) => -0.5 + 5.5 * Math.min(1, Math.max(0, (Math.min(x, 17 - x) - 0.5) / 1.5)));
  if (!(Math.abs(pastFit.ends[0].collar - 0.15) < 1e-9 && pastFit.ends[1].collar === 0))
    problems.push(`a bore whose second line comes out 0.15 m past its portal: its mouth ${pastFit.ends[0].collar} m out (0.15 expected), at its other end ${pastFit.ends[1].collar}`);
  if (!under.section || Math.abs(under.section.height - 4.4) > 0.01 || under.section.arch) problems.push(`underpass section ${JSON.stringify(under.section && { height: under.section.height, half: under.section.half })} (a box 4.4 m high expected)`);
  else if (u0.face !== 1 || u0.collar !== 0 || u1.collar !== 0 || Math.abs(under.collarWidth - 0.4) > 1e-6 || u0.axis?.length !== 25 || Math.abs(u0.axis[12] + 0.5) > 1e-6)
    problems.push(`underpass portal ${JSON.stringify({ face: u0.face, collar: [u0.collar, u1.collar], collarWidth: under.collarWidth, axis: u0.axis?.length })}`);
  const none = fitOn(straight(30, 'minor'), () => 1);
  if (none.section) problems.push('a tube with 1 m of ground over it is built');
  // A long one from its portal as mapped (5.18m: no cutting dug out of its mouth), in a hillside rising 1 in 2 from
  // 3.25 m in.
  const hill = fitOn(straight(1500, 'rail', 2), (x) => Math.max(-0.2, 0.5 * (Math.min(x, 1500 - x) - 3.25)), false);
  const h0 = hill.ends[0], crown = outlineAt(hill.section).crown;
  if (h0.face !== 4 || h0.collar !== 0 || Math.abs(crown - 6.2) > 1e-9 || hill.collarWidth !== 0.8 || hill.floor.dipped > 1e-6)
    problems.push(`hillside portal ${JSON.stringify({ face: h0.face, collar: h0.collar, crown, collarWidth: hill.collarWidth, dipped: hill.floor.dipped })}`);
  // (5.18w) Its entrance (fit.js entranceOf): the hillside rising 1 in 2, gentler than earth stands; its lining starts
  // where the ground has risen 0.3 m (4 m in: 5.18x, in front of that the floor in the open), on a plane from 0.5 m over
  // the floor there rising a little more than 1 in 1.5 (for 90% of the slope from there to lie under it), level across;
  // earth filled in over the tube from there (square: none of it in front over the way out) up to that plane less 0.5 m,
  // no steeper than 1 in 1.5, and on at its lining and 0.5 m of soil (7.5 m over the floor) till the hillside covers that
  // (17 m in). The same hillside falling away 1.2 m a metre to its left: a plane as steep (level across), the earth on
  // that side as high as over the middle, and on further in; a portal in a cliff: no plane, no earth.
  const slopeAt = (x) => Math.max(-0.2, 0.5 * (x - 3.25));
  const tilted = fitOn(straight(1500, 'rail', 2), (x, y) => slopeAt(Math.min(x, 1500 - x)) - (y > 0 ? 1.2 * y : 0), false);
  const cliff = fitOn(straight(1500, 'rail', 2), (x) => (Math.min(x, 1500 - x) > 0.5 ? 30 : -0.2), false);
  // A face rising 2 in 1 over the tube's middle and right, the ground on its left lying at the floor: the plane as
  // steep, the earth on the left rising no steeper than 1 in 1.5 from the mouth (the lining's end standing out over it).
  const steep = fitOn(straight(1500, 'rail', 2), (x, y) => (y > 1 ? -0.2 : Math.max(-0.2, 2 * (Math.min(x, 1500 - x) - 0.5))), false);
  const sb = steep.ends[0].bevel, sf = steep.ends[0].fill?.[0];
  let steepest = -Infinity;
  for (let k = 0; sf && k < sf.points.length; k += 5) steepest = Math.max(steepest, (sf.points[k + 2] - 500) - (2 / 3) * sf.points[k + 3]);
  const hb = h0.bevel, tb = tilted.ends[0].bevel, hf = h0.fill?.[0], tf = tilted.ends[0].fill?.[0];
  const fillFrom = hf ? hf.points[3] : NaN, fillTo = hf ? hf.points[hf.points.length - 2] : NaN, tiltTo = tf ? tf.points[tf.points.length - 2] : NaN;
  let fillAt10 = NaN;
  for (let k = 0; hf && k < hf.points.length; k += 5) if (Math.abs(hf.points[k + 3] - 10) < 0.5) fillAt10 = hf.points[k + 2] - 500;
  const want10 = hb ? Math.min(hb.a + hb.b * 10 - 0.5, (2 / 3) * (10 - hb.from), 6.2 + 0.8 + 0.5) : NaN;
  const entranceLine = `its entrance there: a plane from ${hb ? hb.a.toFixed(2) : '-'} m up rising ${hb ? hb.b.toFixed(3) : '-'} a metre, earth over the tube ` +
    `${hf ? `from ${fillFrom} to ${fillTo} m in, ${fillAt10.toFixed(2)} m up 10 m in (${want10.toFixed(2)} wanted), ${hf.half.toFixed(2)} m either side` : 'none'}; ` +
    `the hillside falling away to its left: a plane rising ${tb ? tb.b.toFixed(3) : '-'}, earth ${tf ? `to ${tiltTo} m in` : 'none'}; a face rising 2 in 1, ` +
    `its left low: a plane rising ${sb ? sb.b.toFixed(2) : '-'}, its earth at most ${steepest.toFixed(3)} m over 1 in 1.5 from the mouth; in a cliff: ` +
    `${cliff.ends[0].bevel ? 'a plane' : 'no plane'}, ${cliff.ends[0].fill ? 'earth' : 'no earth'}`;
  if (!(hb && hb.from === 4 && hb.b >= 2 / 3 && hb.b < 0.75 && Math.abs(hb.a - (0.5 - 4 * hb.b)) < 1e-9 && hf && hf.mouth === true && fillFrom === 4 &&
        fillTo >= 16 && fillTo <= 19 && Math.abs(fillAt10 - want10) < 0.05 && Math.abs(hf.half - (2.5 + 0.8 + 0.3)) < 1e-6 &&
        tb && tb.from === 4 && tb.b >= 2 / 3 && tb.b < 0.75 && tf && tiltTo > fillTo &&
        sb && sb.b > 1.5 && sf && steepest <= 1e-6 &&
        !cliff.ends[0].bevel && !cliff.ends[0].fill)) problems.push(entranceLine);
  // (5.18x) A railway portal whose face is its concrete front (fit.js faceSlope), the ground rising sheer 9.2 m over a
  // metre 1 m in and level at 9 m beyond (its crown 6.2 m: 2.8 m under that): the tube run on out to where 1 in 1.5 from
  // the front's top meets its floor (13.5 m out of it: 11.5 m out of the portal), its lining cut on that slope, the earth
  // laid on it from there to the front (1 m in); a cliff 30 m high keeps its mouth; a portal mapped 4.5 m in front of
  // a cliff (Solduno) too: no plane, no earth (its lining starts at the cliff's foot: clips.js).
  const frontGround = (x) => { const d = Math.min(x, 1500 - x); return d < 1 ? -0.2 : d < 2 ? -0.2 + 9.2 * (d - 1) : 9; };
  const front = fitOn(straight(1500, 'rail', 2), frontGround, false);
  const apron = fitOn(straight(1500, 'rail', 2), (x) => (Math.min(x, 1500 - x) > 4.5 ? 30 : -0.2), false);
  // (5.18x's fix) Not where the earth would bury a way (fit.js blockingWay): one crossing in front (6 m out of the
  // portal, square across) or one beside it (6.5 m off its middle, 3 m either side); the tube's own track running out
  // in front of it along it (by the Ceneri north portal the two other tracks going in counted as crossing, and it kept
  // its front) and a way beside it out of the earth's reach (14 m off) do not count.
  const wayOf = (line, half, ...xy) => ({ line, kind: 0, half,
    points: Float64Array.from(xy.flatMap(([x, y]) => [8.6 + x / M, 46.5 + y / 111132, Math.hypot(x - xy[0][0], y - xy[0][1])])) });
  const withWay = (way) => fitOn(straight(1500, 'rail', 2), frontGround, false, () => 500, [[way], []]).ends[0];
  const ownTrack = withWay(wayOf(1, 2, [-40, -1.4], [0, -1])), beside = withWay(wayOf(2, 3, [-40, 6.5], [10, 6.5]));
  const crossing = withWay(wayOf(3, 3, [-6, -20], [-6, 20])), outOfReach = withWay(wayOf(4, 3, [-40, 14], [10, 14]));
  const waysLine = `with a way: its own track out in front, run on ${ownTrack.collar.toFixed(2)} m; a road beside it ${beside.collar} m ` +
    `(${JSON.stringify(beside.blocked)}), one crossing in front ${crossing.collar} m (${JSON.stringify(crossing.blocked)}), one beside out of reach ` +
    `${outOfReach.collar.toFixed(2)} m`;
  if (!(Math.abs(ownTrack.collar - 11.5) < 1e-9 && !ownTrack.blocked && beside.collar === 0 && !beside.slope && beside.blocked?.line === 2 &&
        beside.blocked.crossing === false && crossing.collar === 0 && !crossing.slope && crossing.blocked?.line === 3 && crossing.blocked.crossing === true &&
        Math.abs(outOfReach.collar - 11.5) < 1e-9 && !outOfReach.blocked)) problems.push(waysLine);
  const fe = front.ends[0], fb = fe?.bevel, ff = fe?.fill?.[0];
  let ffAt = NaN;
  for (let k = 0; ff && k < ff.points.length; k += 5) if (Math.abs(ff.points[k + 3] + 2) < 0.5) ffAt = ff.points[k + 2] - 500;
  const frontLine = `a front 9.2 m sheer 1 m in: run on ${fe?.collar?.toFixed(2)} m out (its slope from ${fe?.slope?.from?.toFixed(2)} m, top ` +
    `${fe?.slope?.top?.toFixed(2)} m), its lining on a plane rising ${fb ? fb.b.toFixed(3) : '-'} from ${fb ? fb.from.toFixed(2) : '-'} m, earth ` +
    `${ff ? `from ${ff.points[3]} to ${ff.points[ff.points.length - 2]} m in, ${ffAt.toFixed(2)} m up 2 m out` : 'none'}; a cliff: run on ` +
    `${cliff.ends[0].collar} m; 4.5 m before a cliff: run on ${apron.ends[0].collar} m, ${apron.ends[0].bevel ? 'a plane' : 'no plane'}, ` +
    `${apron.ends[0].fill ? 'earth' : 'no earth'}`;
  if (!(fe && Math.abs(fe.collar - 11.5) < 1e-9 && Math.abs(fe.slope?.from + 11.5) < 1e-9 && Math.abs(fe.slope?.top - 9) < 1e-9 && fb &&
        Math.abs(fb.b - 2 / 3) < 1e-9 && Math.abs(fb.from + 11.5) < 1e-9 && ff && ff.points[3] === -11 && ff.points[ff.points.length - 2] === 1 &&
        Math.abs(ffAt - (2 / 3) * 9.5) < 1e-6 && cliff.ends[0].collar === 0 && !cliff.ends[0].slope &&
        apron.ends[0].collar === 0 && !apron.ends[0].slope && !apron.ends[0].bevel && !apron.ends[0].fill)) problems.push(frontLine);
  // (5.18n) A 40 m road tunnel under a railway on level ground (the bare ground has the railway's bridge left out: no
  // room over the road; by the Ceneri north portal 0.34 m), fitted under the railway's ground as shaped
  // (rail-profiles.js formationAt: the line's profile 5.8 m over the road, level 3.8 m either side, 1:1.5 beyond): a box
  // under its embankment from its mapped ends; on the bare ground alone, not built.
  const { RailProfiles } = await import('../js/engine/tunnels/rail-profiles.js');
  const rails = new RailProfiles({ scheduler: { client: () => ({}) }, ground: null, core: null, send: () => {} });
  const xr = 8.6 + 20 / M;
  // (A road tile's railway lines with their profiles made, each a straight stretch north [metres east, its length, its level].)
  const railTile = (...tracks) => {
    const made = tracks.map(([east, long, level]) => {
      const lon = 8.6 + east / M, [from, to] = [46.5 - 100 / 111132, 46.5 + (long - 100) / 111132];
      return { prof: Float32Array.of(0, level, long, level), stretches: [{ points: Float64Array.of(lon, from, 0, lon, to, long), box: [lon, from, lon, to] }] };
    });
    const boxes = made.map((m) => m.stretches[0].box), of = (i, pick) => pick(...boxes.map((b) => b[i]));
    return { key: 't', lines: [], sent: true, made, box: [of(0, Math.min), of(1, Math.min), of(2, Math.max), of(3, Math.max)] };
  };
  rails.tiles.set('t', railTile([20, 200, 505.8]));
  const onLine = rails.formationAt(xr, 46.5), off6 = rails.formationAt(xr + 6 / M, 46.5), off30 = rails.formationAt(xr + 30 / M, 46.5);
  const roadUnder = straight(40, 'minor'), underKind = kinds.find((k) => k?.id === 'minor'), underSec = sectionFor(roadUnder, underKind, null);
  const fitUnderRails = (shaped) => {
    const pts = fitPoints(roadUnder, true, underSec), heights = new Float64Array(pts.lonlat.length / 2).fill(500);
    if (shaped) for (let i = 0; i < heights.length; i++) heights[i] = Math.max(heights[i], rails.formationAt(pts.lonlat[2 * i], pts.lonlat[2 * i + 1]));
    return fitTube({ tube: roadUnder, floorAt: () => 500, section: underSec, clearance: clearanceFor(roadUnder, underKind), kind: underKind, short: true, pts, heights });
  };
  const bareFit = fitUnderRails(false), railFit = fitUnderRails(true);
  const underLine = `a road under a railway's embankment (its ground ${onLine.toFixed(2)} m on the line, ${off6.toFixed(2)} m 6 m off, ${off30} 30 m off): ` +
    `${railFit.section ? `a ${railFit.section.height.toFixed(1)} m box under ${railFit.cover.toFixed(2)} m, from ${railFit.ends[0].collar.toFixed(1)} and ${railFit.ends[1].collar.toFixed(1)} m out of its portals` : 'not built'} (on the bare ground ${bareFit.section ? 'built' : 'not built'})`;
  if (!(Math.abs(onLine - 505.8) < 1e-3 && Math.abs(off6 - (505.8 - 2.2 / 1.5)) < 1e-3 && off30 === -Infinity && !bareFit.section &&
        railFit.section && !railFit.section.arch && railFit.cover > 4.5 && railFit.ends[0].collar === 0 && railFit.ends[1].collar === 0)) problems.push(underLine);
  // (5.22a) The bed a place lies on (bedAt: a passage under it is no higher than up to that, no earth filled in over it): the
  // nearest track's within its level width: of two 4.5 m apart, at 505 and 506 m, 1 m left of the first, 1, 3, 4.5 and 12 m
  // right of it; and 2 m past the end of a stretch 200.7 m long (whose metres rounded end short of that).
  const yard = new RailProfiles({ scheduler: { client: () => ({}) }, ground: null, core: null, send: () => {} });
  yard.tiles.set('t', railTile([0, 200.7, 505], [4.5, 200.7, 506]));
  const bedsAt = [-1, 1, 3, 4.5, 12].map((east) => yard.bedAt(8.6 + east / M, 46.5)), pastEnd = yard.bedAt(8.6, 46.5 + 102.7 / 111132);
  const yardLine = `the beds of two tracks beside each other: ${bedsAt.join(' ')}, past their end ${pastEnd}`;
  if (bedsAt.join() !== '505,505,506,506,NaN' || pastEnd !== 505) problems.push(yardLine);
  // (5.18n) A road crossing square over a 40 m road tunnel's east end, its line 2 m inside the end (3 m either side
  // held level: 1 m of it out past the portal), on ground 6 m over the floor: the tube runs on 1.5 m out under it (to
  // half a metre past its level width), and it is held as high as the ground the tube was fitted under (its roof and
  // 0.2 m of soil) over the tube's width and a metre more either way (vector/portals.js: the road out of the tube's
  // 1.5 m in it left out, the crossing road's floor pin on its line at the crossing; 5.18u: the road out of the tube no
  // longer pinned to its floor). A street crossing there on the level (the ground beside the tube 0.2 m over the floor)
  // is not over it.
  const { crossingOf } = await import('../js/engine/tunnels/fit.js');
  const { portalPinsFor, INSIDE_FLOATS } = await import('../js/engine/vector/portals.js');
  const xo = 8.6 + 38 / M, overWay = { line: 5, kind: 0, half: 3, points: Float64Array.of(xo, 46.5 - 20 / 111132, 0, xo, 46.5 + 20 / 111132, 40) };
  const crossTube = straight(40, 'minor');
  const crossFit = fitOn(crossTube, () => 6, true, () => 500, [[], [overWay]]);
  const streetFit = fitOn(crossTube, (x, y) => (Math.abs(y) > 6 ? 0.2 : 6), true, () => 500, [[], [overWay]]);
  const cf = crossFit.ends[1], cw = crossFit.section ? outlineAt(crossFit.section) : null;
  const wallOut = cw ? cw.half + crossFit.collarWidth : 0, topOver = cw ? 500 + cw.crown + crossFit.collarWidth + 0.2 : 0;
  const cross = crossingOf(crossTube, 1, overWay, wallOut);
  const n14c = 2 ** 14, mercXc = (lon) => (lon + 180) / 360, mercYc = (lat) => 0.5 - Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) / (2 * Math.PI);
  const tileC = { z: 14, x: Math.floor(mercXc(8.6) * n14c), y: Math.floor(mercYc(46.5) * n14c), extent: 4096, mpu: 0.41 };
  const unitsC = (lon, lat) => [(mercXc(lon) * n14c - tileC.x) * tileC.extent, (mercYc(lat) * n14c - tileC.y) * tileC.extent];
  const [pxC, pyC] = unitsC(crossTube.ends[1].lon, 46.5);
  const runC = { points: Float64Array.of(8.6, 46.5, crossTube.ends[1].lon, 46.5),
    ends: [{ pin: null, over: null }, { pin: { x: pxC, y: pyC, s: 100, dir: 1, line: 3 }, over: [overWay] }] };
  const endC = [crossTube.ends[1].lon, 46.5];
  const floorC = { lon: endC[0], lat: endC[1], mapX: 1, mapY: 0, way: [...endC, endC[0] + (cf?.collar ?? 0) / M, 46.5], outX: 1, outY: 0, over: cf?.over ?? null, side: wallOut, fill: null };
  const pinsC = portalPinsFor([runC], [floorC], tileC), P = pinsC.pins ?? [];
  const pinOf = (side) => { for (let k = 0; k + 7 <= P.length; k += 7) if (P[k + 6] === side) return [...P.slice(k, k + 7)]; return null; };
  const roadPin = pinOf(2), floorPinC = pinOf(4);
  const crossLine = `a road crossing over a box's end on level ground: the box runs on ${cf?.collar?.toFixed(2)} m, the road held at ` +
    `${cf?.over?.[0]?.z.toFixed(2)} m (its top ${topOver.toFixed(2)}) over ${cf?.over?.[0]?.hold.toFixed(2)} m either way; ` +
    `pinned on its line at ${floorPinC?.[2].toFixed(2)} m, the road out of the box ${roadPin ? `pinned at ${roadPin[2].toFixed(2)} m` : 'not pinned'}, ${pinsC.inside ? `${(pinsC.inside[2] - pinsC.inside[1]).toFixed(2)} m of it` : 'none'} in the box; ` +
    `a street on the level ${streetFit.ends[1].collar ? 'under it' : 'not over it'}`;
  if (!(cross && Math.abs(cross.dOut + 1) < 0.01 && Math.abs(cross.dIn - 5) < 0.01 && Math.abs(cross.sin - 1) < 1e-6 &&
        Math.abs(cf?.collar - 1.5) < 0.01 && cf?.over?.length === 1 && Math.abs(cf.over[0].z - topOver) < 0.01 &&
        Math.abs(cf.over[0].hold - (wallOut + 1)) < 0.05 && !roadPin && P.length === 7 &&
        floorPinC && Math.abs(floorPinC[2] - 20) < 0.05 && floorPinC[5] === 5 && Math.abs(floorPinC[3] - topOver) < 0.01 &&
        pinsC.inside?.length === INSIDE_FLOATS && pinsC.inside[0] === 3 && Math.abs(pinsC.inside[1] - 100) < 1e-3 && Math.abs(pinsC.inside[2] - 101.5) < 2e-3 &&
        streetFit.section && !streetFit.ends[1].collar && !streetFit.ends[1].over)) problems.push(crossLine);
  // (5.18o) The same tube fitted under 6 m of embankment as shaped (tunnels.js #underRails) where the bare ground has none
  // over it (its bridges left out of the elevation model): ground filled in over it, each portal its half, a line along
  // its middle at the height it was fitted under (its roof and 0.2 m of soil over its vault), from its mouth in; on
  // ground that is there, none; laid as lines of their own as wide as the tube's walls and 0.3 m (vector/portals.js), the
  // mouth's end square.
  // (5.18q) Bare ground 0.5 m short of that height (in Locarno the square over its underpasses lay 0.1 to 0.6 m under
  // it): none either (only where the ground over its middle is 1 m short or more).
  const fillFit = fitOn(crossTube, () => 6, true, () => 500, null, () => 0), keptFit = fitOn(crossTube, () => 6, true, () => 500, null, () => 6);
  const nearFit = fitOn(crossTube, () => 6, true, () => 500, null, () => 5.5);
  const fw = fillFit.section ? outlineAt(fillFit.section) : null, fillTop = fw ? 500 + fw.crown + fillFit.collarWidth + 0.2 : 0;
  const fl0 = fillFit.ends[0].fill?.[0], fl1 = fillFit.ends[1].fill?.[0], fp = fl0?.points ?? [];
  const fillDs = [], fillZs = [];
  for (let k = 0; k + 5 <= fp.length; k += 5) { fillDs.push(fp[k + 3]); fillZs.push(fp[k + 2]); }
  const sideC = fw ? fw.half + fillFit.collarWidth : 0;
  const pinsF = portalPinsFor([runC], [{ ...floorC, way: endC, over: null, side: sideC, fill: fillFit.ends[1].fill }], tileC);
  const FP = pinsF.pins ?? [], FL = pinsF.fills ?? [];
  const fillLine = `ground filled in over a box the bare ground has none over: ${fillDs.length} points ${fillDs[0]?.toFixed(1)}..${fillDs[fillDs.length - 1]?.toFixed(1)} m in at ` +
    `${Math.min(...fillZs).toFixed(2)}..${Math.max(...fillZs).toFixed(2)} m (fitted under ${fillTop.toFixed(2)}), from its mouth ${fl0?.mouth}, the other half ${fl1 ? 'too' : 'not'}; ` +
    `with the ground there ${keptFit.ends[0].fill ? 'filled' : 'none'}, 0.5 m short ${nearFit.ends[0].fill || nearFit.ends[1].fill ? 'filled' : 'none'}; ` +
    `laid as ${FP.length / 7} pins and ${FL.length / 10} pieces ${FL.length ? `${FL[6].toFixed(2)} m either side` : ''}`;
  if (!(fl0 && fl1 && fl0.mouth && fl1.mouth && fillDs.length === 11 && Math.abs(fillDs[0]) < 1e-6 && Math.abs(fillDs[10] - 20) < 1e-6 &&
        fillZs.every((z) => Math.abs(z - fillTop) < 0.01) && !keptFit.ends[0].fill && !keptFit.ends[1].fill && nearFit.section && !nearFit.ends[0].fill && !nearFit.ends[1].fill &&
        FP.length === 11 * 7 && FL.length === 10 * 10 && Math.abs(FL[6] - (sideC + 0.3)) < 1e-3 && FP[6] === 2 && FP[13] === 3)) problems.push(fillLine);
  // (5.22a) Bare ground rising 1 in 4 along it from its floor: filled in from the mouth until the ground covers the vault
  // (it stopped 1 m short of the height it lays it at, the vault still standing out of the ground past that).
  const rising = (x) => Math.max(0, x / 4), risingFit = fitOn(crossTube, () => 6, true, () => 500, null, rising);
  const fromMouth = risingFit.ends[0].fill?.[0].points ?? [], other = risingFit.ends[1].fill?.at(-1).points ?? [];
  const fillEnd = other.length ? 40 - Math.min(...other.filter((_, i) => i % 5 === 3)) : fromMouth.at(-2);
  const overVault = fw ? rising(fillEnd) - fw.crown : NaN;
  const risingLine = `with the ground rising 1 in 4 from its floor: from its mouth to ${fillEnd?.toFixed(1)} m in, where the ground lies ${overVault.toFixed(2)} m over its vault`;
  if (!(risingFit.ends[0].fill?.[0].mouth && overVault >= 0 && overVault < 0.6)) problems.push(risingLine);
  // (A tube with one portal, its other end opening into another: filled in over the whole of it, not its half alone.)
  const oneFit = fitOn(straight(13, 'minor', 1, TUBE_END.JOIN), () => 6, true, () => 500, null, () => 0);
  const oneEnd = oneFit.ends[0].fill?.at(-1).points.at(-2), oneLine = `over a 13 m one with one portal as far as ${oneEnd?.toFixed(1)} m in`;
  if (!(oneEnd > 12.9)) problems.push(oneLine);
  // Only its ends on open ground, as at any mouth: no earth (laid there it hid the ring of a passage's mouth by Bellinzona,
  // and stood as a lid over a railway tunnel's). One place 2 m low in the middle: earth from where the ground covers the
  // vault before it to where it does after. The ground not known from 10 to 30 m in: earth as far as it is known, no further.
  const earthOf = (bare) => fitOn(crossTube, () => 6, true, () => 500, null, bare).ends
    .flatMap((f, e) => (f.fill ?? []).map((l) => [l.points[3], l.points.at(-2)].map((d) => (e ? 40 - d : d)).sort((a, b) => a - b))).sort((a, b) => a[0] - b[0]);
  const mouths = earthOf((x) => (x > 1 && x < 39 ? 6 : 0)), dent = earthOf((x) => (Math.abs(x - 14) < 1 ? 4 : 6)), gap = earthOf((x) => (x > 9 && x < 31 ? NaN : 0));
  const spans = (list) => list.map((q) => q.map((s) => s.toFixed(0)).join('..')).join(', ') || 'none';
  const earthLine = `its mouths alone in the open ${spans(mouths)}, one place 2 m low 14 m in ${spans(dent)}, not known from 10 m to 30 m ${spans(gap)}`;
  if (!(!mouths.length && spans(dent) === '12..16' && spans(gap) === '0..8, 32..40')) problems.push(earthLine);
  // (5.22a) A passage falling 18% from level ground under tracks from 24 m in on, their bed 0.3 m under it: a box low
  // enough to pass under the first of them, roof and all, its floor straight; without them the whole vault, which stood
  // out of their bed there, and no earth is laid over tracks.
  const falls = (s) => 500 - 0.18 * s, beds = (s) => (s >= 24 && s <= 60 ? -0.3 : NaN), dives = straight(100, 'minor');
  const tracked = fitOn(dives, () => 0, true, falls, null, null, beds), bareOne = fitOn(dives, () => 0, true, falls);
  let underBeds = Infinity;
  if (tracked.section) for (let s = 24; s <= 60; s += 2) underBeds = Math.min(underBeds, 500 + beds(s) - tracked.floorAt(s) - tracked.section.height);
  // Its first track 16 m in, 2.58 m over its floor there: 8 cm more than its least box, no roof's room over that: that box.
  const closer = fitOn(dives, () => 0, true, falls, null, null, (s) => (s >= 16 && s <= 60 ? -0.3 : NaN));
  const bedLine = `a passage falling 18% under tracks 24 m in: ${tracked.section?.height.toFixed(2)} m high (${bareOne.section?.height.toFixed(2)} without them), ` +
    `its ceiling ${underBeds.toFixed(2)} m under their bed at the least; 16 m in: ${closer.section?.height.toFixed(2)} m`;
  if (!(tracked.section && !tracked.section.arch && tracked.section.height >= 2.5 && underBeds >= 0.6 - 1e-6 && underBeds < 0.7 &&
        bareOne.section?.height > 6 && Math.abs(tracked.floorAt(24) - falls(24)) < 0.01 && Math.abs(closer.section?.height - 2.5) < 1e-6)) problems.push(bedLine);
  // 3 m of ground over a 60 m one: the least box of its kind (2.5 m inside, 0.25 m of roof and 0.2 m of soil over it:
  // 5.17h; 5.17f and g found no ground over their 2.8 m one and dug an open cutting the whole way). 2.7 m: no tube at
  // all, the ground stays whole there.
  const flat = fitOn(straight(60, 'minor'), () => 3, true);
  if (!flat.section || Math.abs(flat.section.height - 2.5) > 1e-6 || flat.ends[0].collar !== 0 || flat.ends[1].collar !== 0 || Math.abs(flat.collarWidth - 0.25) > 1e-6)
    problems.push(`3 m of ground over a 60 m road: ${JSON.stringify(flat.section && { height: flat.section.height, collars: flat.ends.map((f) => f.collar), collarWidth: flat.collarWidth })} (a 2.5 m box from its portals expected)`);
  const low = fitOn(straight(60, 'minor'), () => 2.7, true);
  if (low.section) problems.push('a tube with 2.7 m of ground over it is built');
  // A path under 2.6 m: its least box (2.0 m).
  const pathUnder = fitOn(straight(24, 'path'), () => 2.6, true);
  if (!pathUnder.section || Math.abs(pathUnder.section.height - 2.0) > 1e-6) problems.push(`a path under 2.6 m of ground: ${pathUnder.section ? pathUnder.section.height : 'not built'} (a 2.0 m box expected)`);
  // A portal at the back of a cut: its tube starts at the portal as mapped. One mapped 3 m inside the hillside (its face
  // rising 1 in 2 from 3 m out): its tube runs on out to where its floor meets the ground (5.18u: its hole there, no
  // cut dug in front of it; up to 5.18t the road was pinned to the floor and cut down to it, the faces of that cut
  // round the mouth).
  const cut = fitOn(straight(1500, 'rail', 2), (x, y) => (x < 3.25 ? (Math.abs(y) > 4 ? 3 : -0.2) : 2 * (Math.min(x, 1500 - x) - 3.25)), false);
  const inside = fitOn(straight(1500, 'rail', 2), (x) => Math.max(-0.2, 2 * (Math.min(x, 1500 - x) + 3)), false);
  if (cut.ends[0].collar !== 0 || inside.ends[0].collar !== 3) problems.push(`portals in a cut and inside the hill run on ${cut.ends[0].collar} and ${inside.ends[0].collar} m out (0 and 3 expected)`);
  // A long railway tunnel whose line between its portals (level, 500 m) runs 3 m under a valley's floor 600..900 m
  // in, 20 m under the hills either side: its floor dips under the valley, its vault 1 m under the ground (the
  // collar's concrete and soil) and more, in steady grades no steeper than its kind's (4%), eased; nothing stands out
  // of the ground; its portals' floors stay. 5.17d ran it level, 4.2 m out of the valley's floor.
  const valley = (x) => (x > 600 && x < 900 ? 3 : 20) * Math.min(1, Math.min(x, 1500 - x) / 10) - 0.2;
  const dip = fitOn(straight(1500, 'rail', 2), valley, false);
  let worstCover = Infinity, worstGrade = 0;
  for (let s = 0; s <= 1500; s += 2) {
    const z = dip.floorAt(s), g = 500 + valley(s);
    if (s > 30 && s < 1470) worstCover = Math.min(worstCover, g - z - 6.2);
    if (s >= 2) worstGrade = Math.max(worstGrade, Math.abs(z - dip.floorAt(s - 2)) / 2);
  }
  if (!(worstCover >= 1.0 - 1e-6) || !(worstGrade <= 0.0401) || Math.abs(dip.floorAt(0) - 500) > 1e-9 || Math.abs(dip.floorAt(1500) - 500) > 1e-9 || dip.floor.out > 0)
    problems.push(`floor under a valley: cover ${worstCover.toFixed(2)} m, grade ${(worstGrade * 100).toFixed(2)}%, portals ${dip.floorAt(0).toFixed(2)}/${dip.floorAt(1500).toFixed(2)}, ${dip.floor.out} m out`);
  // A railway into a town to a dead end underground (its far end closed): the floor goes on under the town (2 m of
  // ground over the floor's line there: down to 6.2 m vault + 1 m under it), from its one portal.
  const town = (x) => (x < 200 ? 20 * Math.min(1, x / 10) : 2) - 0.2;
  const station = fitOn(straight(800, 'narrow_gauge', 2, TUBE_END.CLOSED), town, false);
  const stCrown = outlineAt(station.section).crown, stEnd = station.floorAt(800);
  if (!(500 + 2 - 0.2 - stEnd - stCrown >= 1 - 1e-6) || Math.abs(station.floorAt(0) - 500) > 1e-9) problems.push(`floor to a dead end under a town: ${stEnd.toFixed(2)} m at its end (vault ${stCrown} m), ${station.floorAt(0).toFixed(2)} at its portal`);
  // A line with a culmination (a hump 10 m over the straight line between its portals) and nothing to keep it under:
  // left as it is (the taut string under what the ground asks bends only where it asks).
  const hump = underGround({ ss: [0, 500, 1000], gs: [NaN, 2000, NaN], base: [500, 510, 500], crowns: [6, 6, 6], fixed: [true, true], grade: 0.04, cover: 1, length: 1000 });
  if (Math.abs(hump.zs[1] - 510) > 1e-9 || hump.dipped > 0) problems.push(`a culmination flattened: ${hump.zs[1]} m (510 expected)`);
  const fitLine = `fit: underpass a ${under.section?.height.toFixed(1)} m box from its portals (run on ${u0?.collar} m; ${pastFit.ends[0].collar} m with a second line out 0.15 m past its portal), its roof ${under.collarWidth?.toFixed(2)} m thick; ` +
    `no room: ${none.section ? 'built' : 'not built'}; hillside face ${h0?.face} m in; ${entranceLine}; ${frontLine}; ${waysLine}; a portal mapped 3 m inside the hill runs on ${inside.ends[0].collar} m out, one at the back of a cut ${cut.ends[0].collar} m; 3 m of ground over a 60 m one: ${flat.section ? `a ${flat.section.height.toFixed(1)} m box` : 'not built'}, 2.7 m: ${low.section ? 'built' : 'not built'}, a path under 2.6 m: ${pathUnder.section ? `a ${pathUnder.section.height.toFixed(1)} m box` : 'not built'}; ` +
    `under a valley the floor dips ${dip.floor.dipped.toFixed(1)} m (vault ≥ ${worstCover.toFixed(2)} m under the ground, ≤ ${(worstGrade * 100).toFixed(2)}%); ` +
    `to a dead end under a town ${(500 - stEnd).toFixed(1)} m down; ${underLine}; ${crossLine}; ${fillLine}; ${risingLine}; ${oneLine}; ${earthLine}; ${bedLine}`;
  console.log(`tunnels: stand-in ${rail.length} railway tube, ${t0?.tracks} tracks, ${t0?.length.toFixed(0)} m, ends ${t0?.ends.map((e) => e.type).join('/')}; ` +
    `Göschenen ${gRuns.length} runs → ${gTubes.length} tubes; ${impliedLine}; ${meshLine}; ${fitLine} — ${problems.length ? `WRONG: ${problems.join('; ')}` : 'as built'}`);
  if (problems.length) process.exitCode = 1;
}

/* ---- 23b. what a tunnel is for, by the data (5.22b: engine/tunnels/ways.js, formats/road-widths.js roadsAlong), and a
 * line that climbs, its end closed (fit.js coveredPart, groups.js partOf): the tile of Lugano's station (its transport
 * layer) and the landscape model's answer along its ten small tunnels, all walking passages, each as wide as its class
 * and drawn as one, the one under all the station's tracks 5.2 m; a main road's and the railways' as before; out in the
 * country paths, a long one closed to traffic driven through all the same; a street with a footpath in its bore a road;
 * with no answer, one that steps run into for walking, one alone a road, and asked again. The funicular's lower tunnel
 * falling 1 in 4 from its portal: built as far as the ground covers it. The longest tunnels' table: a twin tube shorter than its entry. A portal's
 * floor by the ground in front of it (fronts.js), as the elevation model has it: a level bit, then steps. */
{
  const { instantiateCore } = await import('../js/core/wasm.js');
  const { decodeVectorTile, schemaTables } = await import('../js/formats/vector-tile.js');
  const { TRANSPORT } = await import('../js/adapters/swisstopo-transport.js');
  const { default: SWISS } = await import('../js/adapters/swisstopo.js');
  const { tunnelRuns, END } = await import('../js/engine/tunnels/runs.js');
  const { tubesFrom, partOf, TUBE_END, TUBE_POINT, LINE_FLOATS } = await import('../js/engine/tunnels/groups.js');
  const { WayAnswers, waysIn, wayLines, wayOf } = await import('../js/engine/tunnels/ways.js');
  const { identifyAlongUrl, readAnswer, roadsAlong } = await import('../js/formats/road-widths.js');
  const { sectionFor, lookFor, tableEntry, floorProfile, clearanceFor, LOOK } = await import('../js/engine/tunnels/sections.js');
  const { fitPoints, fitTube, coveredPart } = await import('../js/engine/tunnels/fit.js');
  const problems = [], core = instantiateCore(mod), kinds = schemaTables(TRANSPORT).kinds, kindOf = (id) => kinds.find((k) => k.id === id);
  const { widths, objektart } = TRANSPORT.widthClasses, spec = SWISS.vector.widths;
  const vt = decodeVectorTile(core, new Uint8Array(fs.readFileSync(new URL('../tools/fixtures/vt-lugano-14-8599-5828.pbf', import.meta.url))), { z: 14, x: 8599, y: 5828, schema: TRANSPORT });
  const runs = tunnelRuns(vt.block, 14, 8599, 5828, kinds, { crossings: true }).filter((r) => !r.implied), tubes = tubesFrom(runs, Object.fromEntries(kinds.map((k) => [k.id, k.priority])));
  const roads = new Map();
  readAnswer(JSON.parse(fs.readFileSync(new URL('../tools/fixtures/identify-lugano-tunnels.json', import.meta.url), 'utf8')), spec, objektart, roads);
  const small = tubes.filter((t) => kindOf(t.kind).passage), by = (metres) => small.find((t) => Math.abs(t.length - metres) < 0.6);
  // (a) Each asked along its own line, in one call; what for and how wide by the answer (all of them in the town: the
  // fixture is the tile's transport layer alone, its buildings, which tell that, left out; the tracks over two of them do).
  const url = new URL(identifyAlongUrl(spec, small.flatMap((t) => wayLines(t)))), asked = JSON.parse(url.searchParams.get('geometry')).paths;
  if (asked.length !== 1 || url.searchParams.get('geometryType') !== 'esriGeometryPolyline') problems.push(`asked with ${asked.length} lines`);
  const answer = (t) => waysIn(t).map((w) => roadsAlong(w.lines(), roads)), useOf = (t, ways, town = 1) => wayOf(kindOf(t.kind), ways, { length: t.length, town, kinds: t.kinds }, widths);
  const uses = small.map((t) => useOf(t, answer(t)));
  if (!(by(60).town === 1 && by(39.1).town === 0)) problems.push(`under the tracks ${by(60).town} a town, beside them ${by(39.1).town}`);
  const told = small.map((t, i) => `${t.length.toFixed(0)} m ${t.kind} → ${uses[i].id} ${uses[i].width} m`).join(', ');
  if (small.length !== 10 || uses.some((k) => k.id !== 'passage' || !k.exact)) problems.push(`Lugano's small tunnels: ${told}`);
  const sectionOf = (t, kind) => { const sec = sectionFor(t, kind, null); return { sec, look: lookFor(t, kind, sec, null).look, wide: 2 * sec.half }; };
  const main = sectionOf(by(100.1), uses[small.indexOf(by(100.1))]), narrow = sectionOf(by(51.9), uses[small.indexOf(by(51.9))]);
  if (!(main.look === LOOK.FOOT && Math.abs(main.wide - 5.9) < 0.01 && main.sec.height === 3 && narrow.look === LOOK.FOOT && Math.abs(narrow.wide - 3) < 0.01 && narrow.sec.height === 2.6))
    problems.push(`the passages ${main.wide.toFixed(1)} × ${main.sec.height} and ${narrow.wide.toFixed(1)} × ${narrow.sec.height} m, looks ${main.look}, ${narrow.look}`);
  // Out in the country: paths, and the long one, 4 m wide and closed to traffic, a road (a power station's).
  const country = small.map((t) => ({ t, id: useOf(t, answer(t), 0).id }));
  if (country.some(({ t, id }) => id !== (t.length > 100 ? 'minor' : 'path'))) problems.push(`in the country: ${country.map(({ t, id }) => `${t.length.toFixed(0)} m ${id}`).join(', ')}`);
  // (b) No answer: by what runs into it. A street nothing closes, a main road, a railway: what they are.
  const alone = by(39.1), stepped = by(51.9), silent = [alone, stepped].map((t) => useOf(t, [null]).id).join(', ');
  if (silent !== 'minor, passage') problems.push(`with no answer: ${silent}`);
  const open = [{ code: 4, closed: false, metres: 30 }, { code: 6, closed: true, metres: 12 }], footpath = [{ code: 6, closed: true, metres: 40 }];
  const street = useOf(alone, [open]), asRoad = sectionOf(alone, street);
  if (!(street.id === 'minor' && street.width === 5.2 && asRoad.look === LOOK.ROAD && Math.abs(asRoad.wide - 6.8) < 0.01)) problems.push(`a street: ${street.id}, ${asRoad.wide.toFixed(1)} m wide`);
  // A bore of two ways, the one its line runs along a footpath, the other a street beside it: each asked about by its own
  // line, and a road, as wide as the street.
  const both = { ...alone, lines: Float32Array.from({ length: (alone.points.length / TUBE_POINT) * LINE_FLOATS }, (_, i) => [2, 0, 3.5][i % LINE_FLOATS] ?? NaN) };
  const two = waysIn(both), apart = two.map((w) => w.lines()[0][3]), wide = useOf(both, [footpath, open]);
  const off = Math.hypot((apart[1]?.[0] - apart[0][0]) * 111320 * Math.cos((apart[0][1] * Math.PI) / 180), (apart[1]?.[1] - apart[0][1]) * 111132);
  if (!(two.length === 2 && Math.abs(off - 3.5) < 0.05 && wide.id === 'minor' && wide.width === 5.2 && useOf(both, [footpath, footpath]).id === 'passage')) problems.push(`a street with a footpath beside it: ${two.length} ways ${off.toFixed(2)} m apart, ${wide.id}`);
  // The service away: each line asked for twice, then no answer for now, and again a minute later; once it answers, that.
  const stats = { failed: 0 }, ways = new WayAnswers(stats), who = { asks: [] }, said = console.warn;
  ways.source = SWISS.vector.widths && { widths: spec, schema: TRANSPORT };
  let away = true, calls = 0;
  const client = { canRun: () => true, run: async (_, { tunnels }) => { calls++; if (away) throw new Error('away'); return { along: tunnels.map(() => footpath), bytes: 1 }; } };
  const turn = async (rested) => {
    if (rested) for (const a of [ways, ...ways.wanted.values()]) a.againAt = 0;
    who.asks = [];
    const got = ways.along('a line', () => wayLines(alone), who);
    if (who.asks.length) await ways.run(who, [], client);
    return got === undefined ? '?' : got === null ? 'none' : got.length;
  };
  console.warn = () => {};
  const heard = [];
  for (const rested of [false, false, true, false, true]) heard.push(await turn(rested));
  away = false;
  for (const rested of [false, true, false]) heard.push(await turn(rested));
  console.warn = said;
  if (heard.join() !== '?,?,?,none,none,none,none,1' || calls !== 4 || stats.failed !== 2) problems.push(`the service away: ${heard}, ${calls} calls, ${stats.failed} failed`);
  const others = tubes.filter((t) => !kindOf(t.kind).passage).map((t) => `${t.kind} ${lookFor(t, kindOf(t.kind), sectionFor(t, kindOf(t.kind), null), null).look === (t.family === 2 ? LOOK.RAIL : t.kind === 'path' ? LOOK.FOOT : LOOK.ROAD)}`);
  if (others.some((o) => o.endsWith('false'))) problems.push(`the others look like: ${others.join(', ')}`);
  // (c) The funicular: how steeply it may climb out of its portals; its lower tunnel, the ground over it (as the elevation
  // model has it, by the metres from the closed end, the house's courtyard at its first 26) covering 53 of its 90 m.
  const funicular = kindOf('funicular'), lower = tubes.find((t) => t.kind === 'funicular' && Math.abs(t.length - 90.4) < 0.5);
  const grades = runs.filter((r) => r.kind === 'funicular').flatMap((r) => r.ends.filter((e) => e.type === END.PORTAL).map((e) => e.grade));
  if (grades.length !== 2 || grades.some((g) => g !== 1)) problems.push(`the funicular's ways out climb ${grades}`);
  const over = [[0, 280.4], [26, 281.1], [29, 282.9], [34, 286.1], [40, 294.9], [43, 298.6], [58, 299], [61, 303.4], [87, 304.7], [120, 305]];
  const groundAt = (s) => { const i = over.findIndex(([x]) => x >= s); if (i <= 0) return over[0][1]; const [a, za] = over[i - 1], [b, zb] = over[i]; return za + ((zb - za) * (s - a)) / (b - a); };
  const m = 111320 * Math.cos((46.0047 * Math.PI) / 180), end = lower.ends[lower.ends[0].type === TUBE_END.PORTAL ? 1 : 0];
  const heightsOf = (pts) => Float64Array.from({ length: pts.lonlat.length / 2 }, (_, i) => groundAt(Math.hypot((pts.lonlat[2 * i] - end.lon) * m, (pts.lonlat[2 * i + 1] - end.lat) * 111132)));
  const sec = sectionFor(lower, funicular, null), clearance = clearanceFor(lower, funicular), floor = (s) => 301.2 - 0.25 * s;
  const pts = fitPoints(lower, true, sec), part = coveredPart(lower, pts, heightsOf(pts), floor, clearance, [true, true]);
  const cut = part ? partOf(lower, ...part) : null, cutPts = cut ? fitPoints(cut, true, sec) : null;
  const built = cut ? fitTube({ tube: cut, floorAt: floor, section: sec, clearance, kind: funicular, short: true, slopes: [0.25, 0], pts: cutPts, heights: heightsOf(cutPts) }) : null;
  const under = built?.section ? Math.min(...[0.2, 0.4, 0.6, 0.8, 1].map((f) => heightsOf({ lonlat: cut.points.slice(5 * Math.round(f * (cut.points.length / 5 - 1)), 5 * Math.round(f * (cut.points.length / 5 - 1)) + 2) })[0] - built.floorAt(f * cut.length) - built.section.height)) : NaN;
  const climbs = `the funicular's lower tunnel at Lugano, falling 1 in 4: ${cut ? cut.length.toFixed(0) : 'none'} of its ${lower.length.toFixed(0)} m built, its end ${cut?.ends[1].type === TUBE_END.CLOSED ? 'closed' : 'open'} ` +
    `${built?.section ? `under ${under.toFixed(1)} m of ground at the least` : 'not built'}`;
  if (!(cut && cut.length > 48 && cut.length < 56 && cut.ends[1].type === TUBE_END.CLOSED && cut.lines.length / 7 === cut.points.length / 5 && built?.section && under > 0.3 &&
        coveredPart(cut, cutPts, heightsOf(cutPts), floor, clearance, [true, true]) === null && coveredPart(lower, pts, heightsOf(pts), floor, clearance, [false, false]) === null)) problems.push(climbs);
  // (d) The table: the Ceneri base tunnel's west tube, from junction to junction, a kilometre shorter than the entry; one
  // two kilometres and a half shorter is another tunnel.
  const railTube = (length) => ({ family: 2, length, points: Float64Array.of(8.985, 46.15, 0, 0, 0, 8.96, 46.09, length / 2, 0, 0, 8.935, 46.03, length, 0, 0) });
  const named = [15450, 14400, 12900].map((l) => tableEntry(railTube(l))?.name ?? 'none').join(', ');
  if (named !== 'Ceneri Base Tunnel, Ceneri Base Tunnel, none') problems.push(`the table: ${named}`);
  // (e) The floor at a portal: a path 2 m level, then up steps (by Bellinzona); a landing, then steps down (the 52 m passage
  // at Lugano's station): the level bit's, not the steps' line; the funicular's: its track's line, 1 in 4 down from there.
  // The ground it lies level on, whatever comes further out: a bank (Lausanne's metro), a drop behind a wall (Bern), steps
  // going on up. On the hillside over the portal the way's own: Luzern's motorway, 11 m of it.
  const { FRONT_AT, floorInFront } = await import('../js/engine/tunnels/fronts.js');
  const fronts = [
    ['steps up', false, 1, 220.70, [220.7, 220.74, 220.77, 220.8, 220.91, 221.13, 221.35, 221.73, 222.14, 222.88, 223.46, 224.54, 224.99, 224.94, 225.05, 225.05, 225.06]],
    ['steps down', false, 1, 325.80, [325.69, 325.77, 325.85, 325.17, 325.29, 325.11, 324.78, 324.47, 324.21, 323.41, 322.47, 321.56, 321.2, 320.01, 318.79, 317.71, 316.35]],
    ['the funicular', true, kindOf('funicular').grade, 320.03, [319.98, 319.75, 319.52, 319.39, 319.38, 319.24, 319.11, 318.89, 318.68, 318.17, 317.63, 317.02, 316.45, 316.12, 315.39, 314.65, 311.2]],
    ['a metro by a bank', true, kindOf('transit_other').grade, 417.47, [417.47, 417.46, 417.47, 417.48, 417.49, 417.5, 417.5, 417.51, 417.52, 417.53, 417.82, 417.55, 423.96, 424.01, 424.08, 424.15, 424.22]],
    ['a street by a wall', false, 0.18, 548.36, [548.36, 548.36, 548.37, 548.39, 548.41, 548.43, 548.45, 548.46, 548.48, 548.5, 548.52, 548.54, 548.56, 540.02, 540.05, 540.0, 540.02]],
    ['steps further up', false, 1, 323.33, [323.43, 323.4, 323.37, 323.32, 323.36, 323.5, 323.45, 323.36, 323.3, 323.56, 324.2, 324.8, 325.5, 326.25, 327.1, 327.95, 328.8]],
    ['a hillside over a motorway', false, 0.08, 431.02, [441.7, 441.7, 441.71, 441.72, 441.72, 441.73, 441.74, 441.74, 441.8, 442.2, 442.23, 442.22, 431.1, 431.0, 430.98, 430.99, 431.0]],
  ].map(([what, rail, grade, right, heights]) => ({ what, off: floorInFront(heights, rail, grade).height - right, all: heights.length === FRONT_AT.length }));
  const floors = `portals' floors off the ground in front of them: ${fronts.map((f) => `${f.what} ${(f.off * 100).toFixed(0)} cm`).join(', ')}`;
  const steep = kinds.filter((k) => k.family === 2 && k.grade > 0.25).map((k) => k.id).join(', ');
  if (fronts.some((f) => !f.all || !(Math.abs(f.off) <= 0.06))) problems.push(floors);
  if (steep !== 'funicular') problems.push(`steeper than a rack railway: ${steep}`);
  // (f) Held against the ground as drawn, 0.6 m over its floor right in front (portal-checks.js): the floor follows it (the way
  // out lies 5 cm under it), one whose way goes on as a bridge its deck.
  const { PortalChecks } = await import('../js/engine/tunnels/portal-checks.js');
  const follow = (deck) => new PortalChecks().run([{ key: 't', sig: 's', points: Float64Array.of(8.95, 46, 0, 0, 0, 8.951, 46, 77, 0, 0), floorAt: () => 300,
    ends: [{ type: TUBE_END.PORTAL, lon: 8.95, lat: 46, dirX: -1, dirY: 0 }, { type: TUBE_END.CLOSED }], fit: [{ rise: 0, half: 2, deck }, null], portals: [{ key: 'p', lift: 0, tries: 0 }, null] }],
  { groundAt: () => 300.6, shapedAt: () => true }).map((c) => c.lift.toFixed(2)).join();
  if (follow(false) !== '0.65' || follow(true) !== '') problems.push(`a floor following the ground in front: ${follow(false)} m, a bridged one ${follow(true) || 'none'}`);
  console.log(`what tunnels are for: Lugano's ${small.length} small ones ${uses.every((k) => k.id === 'passage') ? 'all walking passages' : told}, asked in one call of ${url.href.length} characters, ` +
    `${main.wide.toFixed(1)} × ${main.sec.height} m under the tracks and ${narrow.wide.toFixed(1)} × ${narrow.sec.height} m; with no answer: ${silent}; ${climbs}; ${floors} — ${problems.length ? `WRONG: ${problems.join('; ')}` : 'as built'}`);
  if (problems.length) process.exitCode = 1;
}

/* ---- 24. tubes running into each other (engine/tunnels/cuts.js boreMeets, meetsInFrame; shaders/cut.wgsl cutAt,
 * tunnel.wgsl inMeets; 5.17m): a main tube 400 m north, a branch leaving it at 30° west from its middle (its JOIN end
 * on the main's line), a second tube 40 m east of the main, two tubes side by side 6 m apart that overlap, and a
 * branch 6 m over the floor of the tube it opens into. Only those running into each other meet; each mesh leaves out
 * what of it lies inside the other's bore: the main's wall where the branch opens, the branch's walls and vault inside
 * the main, one floor where two lie at one height; the main's far wall, anything of the tube 40 m off, and the vault
 * under the higher branch's floor (no slit between them) stay. */
{
  const { boreCut, boreMeets, meetsInFrame, CUT_FLOATS, CUT_DOUBLES, STAYS } = await import('../js/engine/tunnels/cuts.js');
  const { cutAt } = await import('../tools/cut-at.mjs');
  const { POINT_DOUBLES, MESH_END } = await import('../js/engine/tunnels/mesh.js');
  const { enuBasis } = await import('../js/core/math.js');
  const problems = [];
  const sec = { half: 4, spring: 3, height: 7, low: { top: 3, half: 4 }, arch: { r: 4, y: 3 }, ceiling: 0, walkway: 0, kerb: 0 };
  const LON = 8.9, LAT = 46.2, mx = 111320 * Math.cos(LAT * Math.PI / 180), my = 111132;
  // A straight tube from (x0, y0) metres east and north of (LON, LAT), `length` m long towards `heading` (radians from north).
  const tube = (x0, y0, heading, length, floor, endTypes, section = sec) => {
    const n = Math.round(length / 2) + 1, p = new Float64Array(n * POINT_DOUBLES);
    for (let k = 0; k < n; k++) {
      const s = (length * k) / (n - 1), o = k * POINT_DOUBLES;
      p[o] = LON + (x0 + s * Math.sin(heading)) / mx; p[o + 1] = LAT + (y0 + s * Math.cos(heading)) / my; p[o + 2] = floor;
      p[o + 3] = s; p[o + 7] = 0; p[o + 8] = 1;
    }
    return boreCut({ points: p, count: n }, section, endTypes.map((type) => ({ type, rise: 0 })));
  };
  const P = MESH_END.PORTAL, J = MESH_END.JOIN;
  const main = tube(0, 0, 0, 400, 500, [P, P]);
  const BR = -Math.PI / 6, BRANCH_HIGH = -Math.PI / 4;
  const branch = tube(0, 200, BR, 150, 500, [J, P]);                  // from the main's line at 200 m, 30° west of north
  const apart = tube(40, 0, 0, 400, 500, [P, P]);                     // a twin tube 40 m east
  const sideA = tube(100, 0, 0, 200, 600, [P, P]), sideB = tube(106, 0, 0, 200, 600.02, [P, P]);   // 6 m apart: overlap
  const low = tube(200, 0, 0, 400, 700, [P, P]), high = tube(200, 200, BRANCH_HIGH, 150, 706, [J, P]);   // 6 m higher
  // With walkways (5.17n): 1 m wide, 0.3 m high either side of a 6 m floor; a main and a branch as above, 300 m east.
  const secW = { half: 4, spring: 3, height: 7, low: { top: 3, half: 4, inner: 3 }, arch: { r: 4, y: 3 }, ceiling: 0, walkway: 1, kerb: 0.3 };
  const mainW = tube(300, 0, 0, 400, 800, [P, P], secW), branchW = tube(300, 200, BR, 150, 800, [J, P], secW);
  const cuts = [main, branch, apart, sideA, sideB, low, high, mainW, branchW];
  const meets = boreMeets(cuts);
  let meetMains = '';
  const names = ['main', 'branch', 'apart', 'sideA', 'sideB', 'low', 'high', 'mainW', 'branchW'];
  const pairs = meets.map((list, i) => list.map((q) => `${names[i]}←${names[q.other]}`)).flat();
  const want = ['main←branch', 'branch←main', 'sideA←sideB', 'sideB←sideA', 'low←high', 'high←low', 'mainW←branchW', 'branchW←mainW'];
  for (const w of want) if (!pairs.includes(w)) problems.push(`${w} not found to meet`);
  for (const q of pairs) if (!want.includes(q)) problems.push(`${q} meet (they do not)`);
  // (5.17q) A branch's slot marks the tube it opens into (its JOIN end in it): that one's floor stays; and that one's marks
  // the branch as giving way (5.22c).
  const marked = (stays) => meets.map((list, i) => list.filter((q) => q.stays === stays).map((q) => `${names[i]}→${names[q.other]}`)).flat();
  const mainsOf = marked(STAYS.BORE), givingOf = marked(STAYS.MESH);
  meetMains = mainsOf.join(', ');
  if (!mainsOf.includes('branch→main') || !mainsOf.includes('branchW→mainW') || mainsOf.some((q) => q.startsWith('main→') || q.startsWith('mainW→'))) {
    problems.push(`which tubes the branches open into: ${mainsOf.join(', ') || 'none'}`);
  }
  const turned = (list) => list.map((q) => q.split('→').reverse().join('→')).sort().join();
  if (turned(mainsOf) !== [...givingOf].sort().join()) problems.push(`which give way: ${givingOf.join(', ') || 'none'}`);
  // tunnel.wgsl inMeets, as the shader has it, over a slot's pieces in its frame: a point (x, y, z) `own` metres over its
  // own tube's floor (a floor's own pixel when onFloor, a walkway's top when flat).
  const constOf = (file, name) => Number(new RegExp(`const ${name}\\b[^=]*= ([\\d.]+)`).exec(fs.readFileSync(new URL(`../js/engine/${file}`, import.meta.url), 'utf8'))?.[1]);
  const [MEET_IN, MEET_FIT] = ['MEET_IN', 'MEET_FIT'].map((name) => constOf('shaders/tunnel.wgsl', name)), wallIn = { grow: -MEET_IN, fit: MEET_FIT };
  // (5.22a) What is left out must lie within the other as its mesh has it, or one sees out between the two: further in
  // than a piece may lie off its mesh. And no more than a hand's width stands past the other: half a metre of it showed.
  const off = constOf('tunnels/cuts.js', 'MERGE_OFF');
  if (!(MEET_IN >= 1.5 * off && MEET_IN <= 0.15)) problems.push(`the walls of tubes that meet overlap ${MEET_IN} m, their pieces up to ${off} m off`);
  const inMeets = (d, p, own, onFloor, flat = false) => {
    if (onFloor) return false;
    for (let k = 0; k * CUT_FLOATS < d.length; k++) {
      const r = cutAt(d, k, p, wallIn);
      if (!r?.in) continue;
      const under = flat ? -0.05 : Math.abs(own - r.over) <= 0.05 ? 0.08 : -0.02;
      if (r.over >= -under) return true;
    }
    return false;
  };
  // A slot for cut i in a frame at (LON, LAT, 0) (all the tubes' meshes could share it here), and a point in it: metres
  // east, north and up of the frame's origin.
  const e = new Float64Array(3), nn = new Float64Array(3), u = new Float64Array(3);
  enuBasis(LON, LAT, e, nn, u);
  const frame = { origin: geodeticToEcef(LON, LAT, 0), east: e, north: nn, up: u };
  // East, north and up at a place.
  const e0 = (lon, lat) => { const a = [new Float64Array(3), new Float64Array(3), new Float64Array(3)]; enuBasis(lon, lat, ...a); return a; };
  const slot = (i) => Float32Array.from(meetsInFrame(cuts, meets[i], frame));
  const at = (east, north, h) => {
    const lon = LON + east / mx, lat = LAT + north / my, c = geodeticToEcef(lon, lat, h), o = frame.origin;
    const d = [c[0] - o[0], c[1] - o[1], c[2] - o[2]];
    const q = [d[0] * e[0] + d[1] * e[1] + d[2] * e[2], d[0] * nn[0] + d[1] * nn[1] + d[2] * nn[2], d[0] * u[0] + d[1] * u[1] + d[2] * u[2]];
    q.h = h;
    return q;
  };
  // A wall's or the vault's pixel left out (its tube's floor `floor`), a floor's pixel left out.
  const wall = (data, q, floor = 500) => inMeets(data, q, q.h - floor, false);
  const floorOut = (data, q, floor = 500) => inMeets(data, q, q.h - floor, true);
  const sMain = slot(0), sBranch = slot(1), sApart = slot(2), sA = slot(3), sB = slot(4);
  // The main's west wall (4 m west of its line) where the branch opens (a few metres past 200 m north), and its east wall there.
  if (!wall(sMain, at(-4, 205, 502))) problems.push('the main\'s wall where the branch opens is drawn');
  if (wall(sMain, at(4, 205, 502))) problems.push('the main\'s far wall is left out');
  if (wall(sMain, at(-4, 150, 502))) problems.push('the main\'s wall 50 m short of the branch is left out');
  // The branch's west wall 3 m along it (inside the main), and 60 m along (in the rock).
  // A point s along the branch, `side` × 4 m right of its line (its walls), `h` up.
  const bw = (s, side, h) => at(s * Math.sin(BR) + side * 4 * Math.cos(BR), 200 + s * Math.cos(BR) - side * 4 * Math.sin(BR), h);
  if (!wall(sBranch, bw(3, 1, 502))) problems.push('the branch\'s wall inside the main is drawn');
  if (wall(sBranch, bw(60, 1, 502))) problems.push('the branch\'s wall 60 m along it is left out');
  // The branch's vault inside the main (6 m up, its middle, 2 m along).
  if (!wall(sBranch, bw(2, 0, 506))) problems.push('the branch\'s vault inside the main is drawn');
  // Floors stay (a bore reaches down to its floor, but its walkways stand a kerb higher: a floor left out under the
  // other's walkway left a hole): at one height inside both, and 0.3 m over the other's inside it.
  const both = bw(2, 0, 500);
  if (floorOut(sMain, both) || floorOut(sBranch, both)) problems.push('floors at one height: one left out');
  if (floorOut(sBranch, bw(2, 0, 500.3), 500.3)) problems.push('a floor 0.3 m over the other\'s, inside it, is left out');
  // Nothing of the tube 40 m off is touched.
  if (sApart.length) problems.push(`the tube 40 m off has ${sApart.length / CUT_FLOATS} pieces of others`);
  // Side by side, overlapping: A's east wall (4 m east of its line, inside B) left out, its west wall stays; B likewise.
  if (!wall(sA, at(104, 100, 602), 600) || wall(sA, at(96, 100, 602), 600)) problems.push('side by side: A\'s walls');
  if (!wall(sB, at(102, 100, 602), 600.02) || wall(sB, at(110, 100, 602), 600.02)) problems.push('side by side: B\'s walls');
  if (floorOut(sA, at(103, 100, 600), 600) || floorOut(sB, at(103, 100, 600.02), 600.02)) problems.push('side by side, floors 2 cm apart: one left out');
  // The higher branch: the low tube's vault (crown 7 m over its floor) 6.5 m up under the branch's middle 3 m along it
  // left out, 5.95 m up (under the branch's floor) kept; the branch's floor over the low tube's crown left out.
  const sLow = slot(5), sHigh = slot(6);
  const hb = (s, h) => at(200 + s * Math.sin(BRANCH_HIGH), 200 + s * Math.cos(BRANCH_HIGH), h);
  if (!wall(sLow, hb(3, 706.5), 700)) problems.push('the low tube\'s vault inside the higher branch is drawn');
  if (wall(sLow, hb(3, 705.95), 700)) problems.push('the low tube\'s vault under the higher branch\'s floor is left out (a slit)');
  // (Its floor over the low tube's crown stays; the low tube's vault opens under it.)
  // With walkways (5.17n; 5.17m's pieces claimed the room over the walkways, and a wall left out inside the other's
  // walkway opened a slit to the sky, by Giubiasco): the branch's kerb 0.2 m up where it stands inside the main's
  // walkway stays; its walkway's top over the main's floor goes, over the main's walkway (one height) stays.
  const sBranchW = slot(8);
  const bwW = (s, across, h) => at(300 + s * Math.sin(BR) + across * Math.cos(BR), 200 + s * Math.cos(BR) - across * Math.sin(BR), h);
  if (wall(sBranchW, bwW(12.2, 3, 800.2), 800)) problems.push('the branch\'s kerb inside the main\'s walkway is left out (a slit)');
  if (!inMeets(sBranchW, bwW(6, 3.5, 800.3), 0.3, false, true)) problems.push('the branch\'s walkway over the main\'s floor is drawn');
  if (inMeets(sBranchW, bwW(13, 3.5, 800.3), 0.3, false, true)) problems.push('the branch\'s walkway over the main\'s walkway is left out');
  if (!wall(sBranchW, bwW(3, 4, 802), 800)) problems.push('the branch\'s wall inside the main (with walkways) is drawn');
  // (5.17p) Its JOIN end's cap 5 cm past it (tunnel.c), in the main's room: over the main's floor left out; under the
  // main's walkway's top (where that one starts again past the branch's end) kept, closing the room under it.
  if (!wall(sBranchW, bwW(-0.05, 0, 801), 800)) problems.push('the branch\'s end cap over the main\'s floor is drawn');
  if (wall(sBranchW, bwW(-0.05, 3.7, 800.15), 800)) problems.push('the branch\'s end cap under the main\'s walkway is left out (the room under it open)');
  // A bored tube twice as wide (sections.js circle, 5.17n): its lower half is not stretched up (tunnel.c placed), a
  // point 7 m across and 1.6 m under the arch's middle is outside it (5.17m's outline, stretched there too: inside;
  // 2 m under until 5.18g capped the vault's rise at 15%).
  {
    const { circle, outlineAt } = await import('../js/engine/tunnels/sections.js');
    const cs = circle({ diameter: 7.8, floor: 2.9, walkway: 1.1, kerb: 0.45 }), o = outlineAt(cs, 2);
    const pieceOf = (q, kerb = q.kerb, lowR = q.lowR) => [0, 0, 0, q.half, 0, 10, 0, q.half, q.top, q.archY, q.archA, q.archH, q.top, q.archY, q.archA, q.archH,
      q.inner, q.inner, kerb, lowR, 0, 0, 0, 0];
    const room = wallIn, ground = { grow: 0.02, solid: true };
    const r = cutAt(pieceOf(o), 0, [7, 5, o.archY - 1.6], room), r0 = cutAt(pieceOf(o, o.kerb, 0), 0, [7, 5, o.archY - 1.6], room);
    if (!(o.lowR > 3.8) || r.in || !r0.in) problems.push(`a wide bored tube's lower half: lowR ${o.lowR}, inside ${r.in} (stretched ${r0.in})`);
    // Its walkways (5.18m): under their top beside the floor, within for the ground (terrain.wgsl inBore, solid: it
    // showed through them by the Ceneri base tunnel's mouth), not for a room (the meets); outside its circle neither.
    const one = outlineAt(cs, 1), p1 = pieceOf(one, 0);
    const walk = cutAt(p1, 0, [2.7, 5, 0.2], ground), inRoom = cutAt(p1, 0, [2.7, 5, 0.2], room), past = cutAt(p1, 0, [3.3, 5, 0.2], ground);
    if (!walk.in || inRoom.in || past.in) problems.push(`a bored tube's walkways: ground cut ${walk.in}, room ${inRoom.in}, outside its circle ${past.in}`);
    // (5.18m) A branch's cap (tunnel.c MAT_CAP) goes wherever it lies in this room (tunnel.wgsl fsMeet: grow 0), a wall
    // only from MEET_IN in: half that under its vault (the Ceneri junction's branches' crowns stand 0.12 m under their
    // caverns' vaults: their caps' tops stayed, a band across the top of the way into the cavern).
    const under = [0, 5, one.archY + one.archH * MEET_FIT - MEET_IN / 2], capOut = cutAt(p1, 0, under, { fit: MEET_FIT }), wallOut = cutAt(p1, 0, under, wallIn);
    if (!capOut.in || wallOut.in) problems.push(`${MEET_IN / 2} m under a vault: a cap left out ${capOut.in}, a wall left out ${wallOut.in}`);
    // (5.22a) What of a stair's walls and ceiling stands in the passage it meets goes at every height, from MEET_IN in: in
    // a vaulted one (its arch from 3 m up) over the floor up to near its vault, in a box up to its ceiling (a band half a
    // metre high under the arch's foot, or under the ceiling, was left hanging across the passage).
    const { box: boxOf, horseshoe } = await import('../js/engine/tunnels/sections.js');
    const leftAt = (q, across, top) => {
      const d = pieceOf(outlineAt(q, 1)), left = [];
      for (let h = 0.05; h < top; h += 0.05) if (!cutAt(d, 0, [across, 5, h], wallIn).in) left.push(Math.round(h * 100) / 100);
      return left;
    };
    const hanging = [...leftAt(horseshoe({ width: 6, height: 5.5, spring: 3 }), 1, 4.6), ...leftAt(boxOf({ width: 3, height: 2.6 }), 0.5, 2.5)];
    if (hanging.length) problems.push(`left hanging across a passage at ${hanging[0]} to ${hanging.at(-1)} m`);
  }
  // A branch leaving a railway's bore at 5° (groups.js): beside it for its first 230 m (one bore, as wide as both),
  // then a bore of its own from where it leaves. Its open end (JOIN) inside the room it opens into: its line there
  // within the bore's reach (up to 5.17l it left where the smoothed reach was 1.7 m short of it: half its end outside).
  const { tubesFrom, TUBE_END } = await import('../js/engine/tunnels/groups.js');
  const { END } = await import('../js/engine/tunnels/runs.js');
  const line = (pts, ends) => ({ points: pts.flatMap(([e, n]) => [LON + e / mx, LAT + n / my]), family: 2, layer: -1, kind: 'rail', ends: ends.map((type) => ({ type })) });
  const spinePts = [], branchPts = [];
  for (let n = 0; n <= 600; n += 10) spinePts.push([0, n]);
  for (let s = 0; s <= 500; s += 10) branchPts.push([s * Math.sin(5 * Math.PI / 180), 100 + s * Math.cos(5 * Math.PI / 180)]);
  const forked = tubesFrom([line(spinePts, [END.PORTAL, END.PORTAL]), line(branchPts, [END.NODE, END.PORTAL])]);
  const mainT = forked.find((t) => t.ends.every((q) => q.type === TUBE_END.PORTAL) && t.length > 590);
  const branchT = forked.find((t) => t.ends.some((q) => q.type === TUBE_END.JOIN));
  let joinLine = 'no branch';
  if (!mainT || !branchT) problems.push(`the fork made ${forked.length} tubes, ${mainT ? '' : 'no main '}${branchT ? '' : 'no branch with a JOIN end'}`);
  else {
    const je = branchT.ends.find((q) => q.type === TUBE_END.JOIN), jx = (je.lon - LON) * mx, jy = (je.lat - LAT) * my;
    // The main's reach (right of its line, which runs north: east) at the nearest of its samples.
    let best = Infinity, reach = 0;
    for (let k = 0; k < mainT.points.length; k += 5) {
      const y = (mainT.points[k + 1] - LAT) * my;
      if (Math.abs(y - jy) < best) { best = Math.abs(y - jy); reach = mainT.points[k + 3] + mainT.points[k + 4]; }
    }
    joinLine = `the branch's open end ${jx.toFixed(1)} m off the main's line, its reach there ${reach.toFixed(1)} m`;
    // (Since 5.18l the open end lies on the cavern's end wall, where the reach is the branch's line's: within 10 cm.)
    if (jx > reach + 0.1) problems.push(`a branch's open end outside the room it opens into: ${joinLine}`);
    // (5.17q) Where its tracks are (groups.js `lines`: how many places, then each track's offset, NaN where it does
    // not run): the branch beside the spine in a place of its own, running from the switch (within 0.5 m of the main's
    // track where it starts) without a break to where it leaves.
    const L = mainT.lines ?? [], LF = 7;
    let most = 0, off = 0, starts = 0, breaks = 0, startOff = NaN;
    for (let k = 0; k + LF <= L.length; k += LF) {
      let here = 1;
      for (let i = 2; i < LF; i++) if (!Number.isNaN(L[k + i])) { here++; off = Math.max(off, Math.abs(L[k + i])); }
      most = Math.max(most, here);
      const a = L[k + 2], b = k >= LF ? L[k - LF + 2] : NaN;
      if (!Number.isNaN(a) && Number.isNaN(b)) { starts++; if (Number.isNaN(startOff)) startOff = a; }
      if (Number.isNaN(a) && !Number.isNaN(b)) breaks++;
    }
    joinLine += `; tracks beside it ${most}, the outermost ${off.toFixed(1)} m off, the branch's from ${startOff.toFixed(2)} m (${starts} start, ${breaks} end)`;
    if (!(most >= 2 && off > 2 && starts === 1 && Math.abs(startOff) < 0.5)) problems.push(`the main's tracks: at most ${most} side by side, ${off.toFixed(1)} m off, the branch's ${starts} starts from ${startOff}`);
  }
  // (5.17q) A siding 4.5 m beside a line in one bore whose data ends inside it: its track runs on into the line's over a
  // turnout (from 4.5 m to the line's track within SWITCH_LENGTH, smoothly), then stops.
  {
    const pair = tubesFrom([line([[0, -50], [0, 400]], [END.PORTAL, END.PORTAL]), line([[4.5, -50], [4.5, 300]], [END.PORTAL, END.JOIN])]);
    const main = pair.find((t) => t.lines) ?? pair[0], L = main.lines ?? [], LF = 7;
    let endK = -1, mergeK = -1, worstStep = 0, prev = NaN, prev2 = NaN, bend = 0;
    const ds = main.length / (L.length / LF - 1);
    for (let k = 0; k + LF <= L.length; k += LF) {
      const a = L[k + 2];
      if (!Number.isNaN(a)) {
        if (!Number.isNaN(prev)) worstStep = Math.max(worstStep, Math.abs(a - prev));
        if (!Number.isNaN(prev) && !Number.isNaN(prev2)) bend = Math.max(bend, Math.abs(a - 2 * prev + prev2) / (ds * ds));
        if (Math.abs(a) > 4.4) endK = k / LF;
        if (Math.abs(a) < 0.05 && mergeK < 0 && endK >= 0) mergeK = k / LF;
      }
      prev2 = prev;
      prev = a;
    }
    // (5.18j: over to the line's track on two curves of a 1:12 turnout's 500 m, as a crossover between tracks 4.5 m
    // apart is: 2√(4.5 × 500) = 95 m in all; up to 5.18i a 55 m smoothstep, its curves down to 300 m.)
    const turnout = (mergeK - endK) * ds, radius = bend > 0 ? 1 / bend : Infinity;
    joinLine += `; a siding's data ending inside: into the line's track over ${turnout.toFixed(0)} m, its curves 500 m (tightest ${radius.toFixed(0)} m), at most ${worstStep.toFixed(2)} m across a sample`;
    if (!(mergeK > endK && turnout > 60 && turnout <= 110 && radius > 450 && worstStep < 0.5)) problems.push(`a siding's turnout: from sample ${endK} to ${mergeK} (${turnout.toFixed(1)} m), tightest ${radius.toFixed(0)} m, ${worstStep.toFixed(3)} m a sample`);
  }
  // (5.17q) A curve mapped by nodes 60 m apart on a 400 m radius: the tube follows the arc (5.17p's straight lines
  // between the nodes stood up to 1.1 m inside it, and turned only at them).
  {
    const R = 400, arcPts = [];
    for (let a = 0; a <= 0.9001; a += 60 / R) arcPts.push([R - R * Math.cos(a), R * Math.sin(a)]);
    const curved = tubesFrom([line(arcPts, [END.PORTAL, END.PORTAL])])[0];
    let off = 0, turn = 0, px = null, py = null, tx = null, ty = null;
    for (let k = 0; k < curved.points.length; k += 5) {
      const x = (curved.points[k] - LON) * mx, y = (curved.points[k + 1] - LAT) * my;
      off = Math.max(off, Math.abs(Math.hypot(x - R, y) - R));
      if (px !== null) {
        const dx = x - px, dy = y - py, l = Math.hypot(dx, dy);
        if (tx !== null) turn = Math.max(turn, Math.acos(Math.min(1, (dx * tx + dy * ty) / l)) / l);
        tx = dx / l; ty = dy / l;
      }
      px = x; py = y;
    }
    joinLine += `; a 400 m curve mapped every 60 m: the tube at most ${off.toFixed(2)} m off the arc, turning at most ${(turn * 1000).toFixed(2)} mrad a metre`;
    if (!(off < 0.05 && turn < 2 / R)) problems.push(`a curve's tube: ${off.toFixed(2)} m off the arc, ${(turn * 1000).toFixed(2)} mrad a metre at most`);
  }
  // (5.18x7) Two lines in one bore whose portals lie 0.15 m apart along it (as the Gotthard road tunnel's two roads at
  // its north portal): the bore ends at the inner one, the outer one 0.15 m past its end (`past`: fit.js reaches its
  // mouth out that far, so both roads end on one line); a line's portal 0.15 m inside the bore's end: nothing.
  {
    const pastOf = (n) => {
      const pair = tubesFrom([line([[0, -50], [0, 400]], [END.PORTAL, END.PORTAL]), line([[4.5, n], [4.5, 300]], [END.PORTAL, END.JOIN])]);
      return (pair.find((t) => t.lines) ?? pair[0]).ends.map((q) => q.past ?? 0);
    };
    const farther = pastOf(-50.15), nearer = pastOf(-49.85);
    joinLine += `; two lines' portals 0.15 m apart: the bore's end ${farther[0].toFixed(2)} m short of the outer one (at its other end ${farther[1]}), with the other line's inside it ${nearer[0]}`;
    if (!(Math.abs(farther[0] - 0.15) < 0.005 && farther[1] === 0 && nearer[0] === 0 && nearer[1] === 0)) problems.push(`two portals 0.15 m apart: past ${farther.join()} and ${nearer.join()}`);
  }
  // (5.18u) What of a tube stands over the ground as drawn near its portal (clips.js, on the render thread's copy of
  // the tube as placed; tunnel.wgsl tOverGround leaves it out): a box 6 m high and 6 m wide going north into a hillside
  // rising 1 in 2 from its portal and 0.3 m a metre to its east. Its grid of the ground over the floor: from half a
  // metre out of its mouth, rows half a metre apart, 11 columns 0.7 m apart over its 7 m; to where the ground stands a
  // metre over its crown at every column (16.5 m in) and 1 m more. (5.18x9, his words on 5.18x8: "the end should be cut
  // with one slice") The tube drawn up to one slice through it (sliceOf), as the hillside leans: 2 m in a metre up, 0.6 m
  // further out a metre east, 1 m in front of where the ground meets it (half a metre up from it, as the lining's end
  // stood out of it since 5.18v): a pixel 4 m in over its middle stands out over 2.5 m up (not at 2.5 m); 2 m east of its
  // middle over 3.1 m; none past the grid. Made again only once the ground drawn under it changes (its tiles' indexes at
  // its corners and middle); not where a place's ground is not known (its tile asked for); and till the ground as drawn
  // is known, one from the fit's ground along its axis (no lining stands out from it). In front of the slice only what
  // the way runs on: at its first row's west corner the grid's value 0.9 m under the floor.
  const { clipGrid, axisGrid, ringMesh, TubeClips } = await import('../js/engine/tunnels/clips.js');
  const { PlacedTube } = await import('../js/engine/tunnels/placed.js');
  const { box: boxSection } = await import('../js/engine/tunnels/sections.js');
  const boxPts = new Float64Array(2 * 5);
  boxPts.set([LON, LAT, 0, 0, 0, LON, LAT + 35 / my, 35, 0, 0]);
  const boxAxis = Float32Array.from({ length: 25 }, (_, i) => 0.5 * (i - 12));
  const boxSec = boxSection({ width: 6, height: 6 });
  const boxCopy = (clear = 0) => new PlacedTube({ key: 'box', family: 1, length: 35, points: boxPts, sig: 's', box: null, clear,
    ends: [{ type: TUBE_END.PORTAL, lon: LON, lat: LAT, dirX: 0, dirY: -1 }, { type: TUBE_END.PORTAL, lon: LON, lat: LAT + 35 / my, dirX: 0, dirY: 1 }],
    fit: [{ rise: 0, half: 3, crown: 6, side: 3, crossed: false, axis: boxAxis }, null], collarWidth: 0.4,
    section: { half: 3, spring: boxSec.spring, low: { half: 3, top: 6 }, points: boxSec.points },
    floor: Float32Array.of(500, 500), floorStep: 35, portals: [{ key: 'p0', lift: 0, tries: 0 }, null] });
  const hillside = (lon, lat) => 500 + 0.5 * (lat - LAT) * my + 0.3 * (lon - LON) * mx;
  const overGround = (g, d, c, h) => {
    const r = (d - g.d0) / g.step;
    if (r >= g.rows - 1) return false;
    const rr = Math.max(r, 0), cc = Math.min(Math.max((c - g.c0) / g.cStep, 0), g.cols - 1);
    const r0 = Math.min(Math.floor(rr), g.rows - 2), c0 = Math.min(Math.floor(cc), g.cols - 2), i = r0 * g.cols + c0, fc = cc - c0, v = g.values;
    const near = v[i] + (v[i + 1] - v[i]) * fc, far = v[i + g.cols] + (v[i + g.cols + 1] - v[i + g.cols]) * fc;
    return h > near + (far - near) * (rr - r0) + 0.1;
  };
  // A ring's mesh read back: its vertices, its triangles (three vertices each), how many are turned towards their normal.
  const readRing = (mesh) => {
    const dv = new DataView(mesh?.vertices ?? new ArrayBuffer(0)), I = mesh?.indices ?? [], f = (i, o) => dv.getFloat32(i * 52 + o, true), q = (i, o) => dv.getInt16(i * 52 + o, true) / 32767;
    const verts = Array.from({ length: dv.byteLength / 52 }, (_, i) => ({ p: [f(i, 0), f(i, 4), f(i, 8)], n: [q(i, 12), q(i, 14), q(i, 16)],
      material: dv.getInt16(i * 52 + 18, true), s: f(i, 20), a: f(i, 24), h: f(i, 28) }));
    const tris = Array.from({ length: I.length / 3 }, (_, k) => [verts[I[3 * k]], verts[I[3 * k + 1]], verts[I[3 * k + 2]]]);
    const facing = tris.filter(([a, b, c]) => {
      const ab = b.p.map((v, k) => v - a.p[k]), ac = c.p.map((v, k) => v - a.p[k]);
      return (ab[1] * ac[2] - ab[2] * ac[1]) * a.n[0] + (ab[2] * ac[0] - ab[0] * ac[2]) * a.n[1] + (ab[0] * ac[1] - ab[1] * ac[0]) * a.n[2] > 0;
    }).length;
    return { verts, tris, facing };
  };
  const boxTube = boxCopy(), grid = clipGrid(boxTube, 0, hillside);
  const lastIn = grid ? grid.d0 + (grid.rows - 1) * grid.step : NaN;
  const clipAt = grid ? [overGround(grid, 4, 0, 2.5), overGround(grid, 4, 0, 2.7), overGround(grid, 4, 2, 3.1), overGround(grid, 4, 2, 3.3), overGround(grid, 20, 0, 6)] : [];
  // (5.18v) Its lining's end (ringMesh): round its walls and roof, its end face on the slice (5.18x9: the roof's east
  // corner 9.2 m in, its west one 12.8 m in, its east foot at the mouth), its outer side in to where the ground is 0.3 m
  // over that (0.4 m out, its corner mitred: the east corner's 11.36 m in, and on to the next row of corners, 12 m); every face turned towards its
  // normal, out of the tube (and up). (5.18v's fix) Its points 25 cm apart round its 19 m (walls, roof and feet: at the
  // profile's own 4 points it ran straight between them while the cut curved), each inner one on the cut, within 2 cm;
  // its feet run on down to 0.5 m under the floor, and the floor's end goes down as far across the mouth. (5.18v's second
  // fix) Ground lying evenly: the cut as it was (its notches filled, of which a plane has none).
  const { geodeticToEcef: toEcef } = await import('../js/core/math.js');
  const boxOrigin = toEcef(LON, LAT, 500), ring = readRing(ringMesh(boxTube, 0, grid, boxOrigin));
  const ringTris = ring.tris.length, ringMat = ring.verts.every((v) => v.material === 5), near = (x, to) => Math.abs(x - to) < 1e-3;
  let cornerE = NaN, cornerW = NaN, outerE = -Infinity, inner = 0, offCut = 0, footE = Infinity, footW = Infinity;
  for (const { s, a, h } of ring.verts) {
    if (near(a, 3) && near(h, 6)) cornerE = s;
    if (near(a, -3) && near(h, 6)) cornerW = s;
    if (a > 3.2 && h > 6.2) outerE = Math.max(outerE, s);
    if (near(a, 3)) footE = Math.min(footE, h);
    if (near(a, -3)) footW = Math.min(footW, h);
    // An inner corner of its end face past the mouth: where the tube is drawn up to, the cut.
    const onWall = near(Math.abs(a), 3) && h > -1e-3 && h < 6 + 1e-3, onRoof = near(h, 6) && Math.abs(a) < 3 + 1e-3;
    if ((onWall || onRoof) && s > 0.05) {
      inner++;
      if (overGround(grid, s, a, h - 0.02) || !overGround(grid, s, a, h + 0.02)) offCut++;
    }
  }
  // (A face under a floor from one side of it to the other.)
  const acrossFloor = (tri, half) => tri.some((v) => near(v.a, -half)) && tri.some((v) => near(v.a, half)) && tri.every((v) => v.h < 1e-3);
  const floorEnd = ring.tris.some((tri) => acrossFloor(tri, 3));
  // (5.18v) Over flat ground 9 m over the floor past a face 2 m long (as over the Ceneri north portal, a tube needing
  // 4.6 m of headroom): the ground there is its roof (the lining goes on under it, drawn up to the ground exactly: the
  // shader's 0.1 m of slack taken back), on the face the slice (5.18x9: 4 m and more over it). (5.18w) Only where it
  // surely is the terrain's roof too (its edge worn off a cell): none half a metre on from the face's top, all of it a
  // metre on.
  const plateau = (lon, lat) => { const d = (lat - LAT) * my; return 500 + (d < 2 ? Math.max(0, 4.5 * d) : 9); };
  const flatGrid = clipGrid(boxCopy(4.6), 0, plateau);
  const roofAt = (d) => flatGrid ? flatGrid.roof[Math.round((d - flatGrid.d0) / flatGrid.step) * flatGrid.cols + 5] : -1;
  const pushAt = (d) => { if (!flatGrid) return NaN; const k = Math.round((d - flatGrid.d0) / flatGrid.step) * flatGrid.cols + 5; return flatGrid.values[k] - flatGrid.ground[k]; };
  // (5.18v's second fix) Ground lying about as high as such a roof needs, a little over in every other column and a
  // little under in the rest (0.12 m either way, 0.7 m apart, each column level): cell by cell its roof came and went,
  // the cut stepping 0.5 m at each, the lining's end in teeth; now no roof at all (a strip a column wide is none), and
  // the cut one slice level across (5.18x9): the same in every column.
  const wavy = (lon, lat) => { const d = (lat - LAT) * my, c = (lon - LON) * mx; return 500 + (d < 2 ? Math.max(0, 2.55 * d) : 5.1 + 0.12 * Math.cos((Math.PI * (c + 3.5)) / 0.7)); };
  const wavyGrid = clipGrid(boxCopy(4.6), 0, wavy);
  let wavyRoof = -Infinity, wavyStep = 0;
  for (let i = 0; wavyGrid && i < wavyGrid.rows; i++) {
    if (wavyGrid.d0 + i * wavyGrid.step < 3) continue;
    for (let j = 0; j < wavyGrid.cols; j++) {
      const k = i * wavyGrid.cols + j;
      wavyRoof = Math.max(wavyRoof, wavyGrid.roof[k]);
      if (j > 0) wavyStep = Math.max(wavyStep, Math.abs(wavyGrid.values[k] - wavyGrid.values[k - 1]));
    }
  }
  // (5.18v's second fix) A bored tube's ring (sections.js circle, as the Ceneri base tunnel's, stretched 2.44 times as
  // wide for three tracks as by its north portal: 3.28 until 5.18x), on the same hillside: its wall leans out over its
  // foot, where moved out point by point its outer edge ran back over itself (2 faces folded, a wedge standing out);
  // every face turned towards its normal (none folded), its feet down to 0.5 m under the floor. Its walkways give way
  // there, as its mesh's do (tunnel.c placed), its walls' foot slid down its circle to the floor: nothing of its end
  // stands over the floor between them (5.18x's fifth fix: the walkway's end, 0.45 m high, across the left track).
  const { circle: circleSection, vaultUp: up } = await import('../js/engine/tunnels/sections.js');
  const { boreWide: wideOf } = await import('../js/engine/tunnels/mesh.js');
  const cs = circleSection({ diameter: 7.8, floor: 2.9, walkway: 1.1, kerb: 0.45 }), spread = 5.55, csWide = wideOf(cs.half, spread, cs.low);
  const wx = Math.sqrt(3.9 ** 2 - cs.spring ** 2) * csWide, boredPts = Float64Array.from(boxPts);
  boredPts[4] = boredPts[9] = spread;
  const circleTube = new PlacedTube({ key: 'bored', family: 2, length: 35, points: boredPts, sig: 's', box: null, clear: 0,
    ends: [{ type: TUBE_END.PORTAL, lon: LON, lat: LAT, dirX: 0, dirY: -1 }, { type: TUBE_END.PORTAL, lon: LON, lat: LAT + 35 / my, dirX: 0, dirY: 1 }],
    fit: [{ rise: 0, half: cs.half * csWide, crown: cs.spring + cs.arch.r * up(csWide), side: cs.arch.r * csWide, crossed: false, axis: boxAxis }, null], collarWidth: 0.8,
    section: { half: cs.half, spring: cs.spring, kerb: cs.kerb, walkway: cs.walkway, rail: true, low: { ...cs.low }, arch: { r: cs.arch.r, y: cs.arch.y }, points: cs.points },
    floor: Float32Array.of(500, 500), floorStep: 35, portals: [{ key: 'p0', lift: 0, tries: 0 }, null] });
  // (5.18w) The box's lining ending on a plane rising 1 in 1 from 1.5 m over its floor at its portal (fit.js entranceOf),
  // the earth filled in up to it less 0.5 m over the same hillside (the ground as drawn): (5.18x9) its slice on that
  // plane, upright 1 in 1 and square (a slope as steep as that: half a metre in front of the ground, along and up), both
  // of its roof's corners 4.5 m in, every face turned towards its normal.
  const bevelTube = boxCopy(), filled = (lon, lat) => Math.max(hillside(lon, lat), 500 + 1 + (lat - LAT) * my);
  const bevelGrid = clipGrid(bevelTube, 0, filled), bevel = readRing(ringMesh(bevelTube, 0, bevelGrid, boxOrigin));
  const [bevelE, bevelW] = [3, -3].map((a) => bevel.verts.findLast((v) => near(v.a, a) && near(v.h, 6))?.s ?? NaN);
  const bored = readRing(ringMesh(circleTube, 0, clipGrid(circleTube, 0, hillside), boxOrigin));
  const boredFoot = Math.min(...bored.verts.filter((v) => near(Math.abs(v.a), Math.abs(wx))).map((v) => v.h));
  const boredOver = bored.verts.filter((v) => v.h > 0.01 && v.h < 0.6 && Math.abs(v.a) < wx - 0.05).length;
  // (5.18x's third fix, his words on 5.18x: "in locarno there is this weird 'floating' piece at the entrance") A road
  // tunnel mapped in front of its hillside, as Solduno's: 10.5 m wide, a walkway 1 m wide and 0.25 m high either side,
  // the ground 5 cm under its floor at its mouth and 14 cm over it at the foot of a cliff 12.4 m high, 4 m in at its left
  // wall and 5.5 m at its right one. The tube starts there (frontOf): the ground in front is its road (`bare`; the cells
  // of its ways carry −2 and the ground). (5.18x9) Its lining ends on one slice 0.5 to 0.9 m in front of the cliff, turned
  // as the cliff's foot is (0.14 m further in a metre right); each walkway starts where its wall does on it (3.06 and
  // 4.51 m in; the ground under it rises a row short of the cliff, 3.5 and 5 m in), a solid block closed all round and
  // underneath up to there (2 cm in from its start, the walkway lapping over it); nothing of the tube lies further out,
  // no floor's end at the mouth. As by its other end, the ground 2 m lower left of its middle up to a face 7.9 m in there
  // and 3.9 m in right of it: its floor runs on out to its mouth, its end, sides and underside closed; its slice square
  // across 3 m in (left of its middle the tube stands 4.6 m out of the hillside), its walkways from there, each closed
  // underneath up to where the ground under it rises (7.5 and 3.5 m in). Its road looks as in the open to past the
  // hillside's foot all across (5.18x's fourth fix).
  const { horseshoe } = await import('../js/engine/tunnels/sections.js');
  const hs = horseshoe({ width: 10.5, height: 7, spring: 3, walkway: 1, kerb: 0.25 });
  const roadTube = () => new PlacedTube({ key: 'road', family: 1, length: 35, points: boxPts, sig: 's', box: null, clear: 4.5, road: true,
    ends: [{ type: TUBE_END.PORTAL, lon: LON, lat: LAT, dirX: 0, dirY: -1 }, { type: TUBE_END.PORTAL, lon: LON, lat: LAT + 35 / my, dirX: 0, dirY: 1 }],
    fit: [{ rise: 0, half: 5.25, crown: 7, side: 5.25, crossed: false, axis: boxAxis }, null], collarWidth: 0.5,
    section: { half: hs.half, spring: hs.spring, kerb: hs.kerb, walkway: hs.walkway, low: { ...hs.low }, arch: { ...hs.arch }, points: hs.points },
    floor: Float32Array.of(500, 500), floorStep: 35, portals: [{ key: 'p0', lift: 0, tries: 0 }, null] });
  const roadFront = (over) => {
    const t = roadTube(), g = clipGrid(t, 0, (lon, lat) => 500 + over((lat - LAT) * my, (lon - LON) * mx)), r = readRing(ringMesh(t, 0, g, boxOrigin)), f = g?.front ?? null;
    const up = toEcef(LON, LAT, 1).map((v, k) => v - toEcef(LON, LAT, 0)[k]);
    return { g, f, tris: r.tris.length, facing: r.facing, least: Math.min(...r.verts.map((v) => v.s)),
      // Each walkway's end: its least metres in, left and right (its corners 0.25 m up, between kerb and wall).
      walks: [-1, 1].map((side) => Math.min(...r.verts.filter((v) => near(v.h, 0.25) && side * v.a > 4.2 && side * v.a < 5.3).map((v) => v.s))),
      end: r.tris.some((tri) => acrossFloor(tri, 4.25) && tri.every((v) => near(v.s, 0))),
      under: r.tris.some((tri) => acrossFloor(tri, 4.25) && tri.every((v) => v.n.reduce((sum, x, k) => sum + x * up[k], 0) < -0.99)),
      // How far in each walkway is closed underneath (its faces 0.5 m under the floor between kerb and wall, facing down).
      walkUnder: [-1, 1].map((side) => Math.max(0, ...r.tris.filter((tri) => tri.every((v) => near(v.h, -0.5) && side * v.a > 4.25 - 1e-3 && side * v.a < 5.25 + 1e-3 &&
        v.n.reduce((sum, x, k) => sum + x * up[k], 0) < -0.99)).flat().map((v) => v.s))) };
  };
  const cliff = (d, c) => { const foot = 4.75 + (0.75 * c) / 5.25; return d >= foot ? 12.4 : -0.05 + 0.19 * Math.max(0, d / foot); };
  const lake = (d, c) => (d >= (c < 0 ? 7.9 : 3.9) ? 12 : c < 0 ? -2 : 0.1);
  const solduno = roadFront(cliff), lakeEnd = roadFront(lake);
  let marks = Infinity;
  if (solduno.g?.ways) {
    const { ground: G, ways: V, cols, rows } = solduno.g;
    marks = 0;
    for (let j = 0; j < cols; j++) for (let k = j; k < rows * cols && G[k] < 0.3; k += cols) marks = Math.max(marks, Math.abs(V[k] + 2 - G[k]));
  }
  const frontLine = [['a road tunnel 4 to 5.5 m in front of its cliff', solduno], ['one over ground 2 m lower on its left', lakeEnd]].map(([name, r]) =>
    `${name}: ${r.f ? `${r.f.bare ? 'the ground its road' : 'its floor runs on'}, its slice ${r.g.slice ? `${r.g.slice.gamma.toFixed(3)} m further in a metre right, ${r.g.slice.out[0].toFixed(2)} to ${r.g.slice.out[2].toFixed(2)} m in front of the hillside` : 'none'}, ` +
      `its walkways from ${r.f.kerbs.map((v) => v.toFixed(3)).join(' and ')} m in (the ground under them rising ${r.f.rise.join(' and ')} m in, closed underneath to ${r.walkUnder.map((v) => v.toFixed(2)).join(' and ')} m), ` +
      `its road as in the open ${r.f.fade.toFixed(3)} m past them, a body in it from ${r.f.start} m, its road however it slopes ${r.f.flat} m in` : 'no front'}; ` +
    `its ends ${r.tris} triangles, ${r.facing} facing their normals, the first ${r.least.toFixed(2)} m in, the walkways' at ${r.walks.map((v) => v.toFixed(2)).join(' and ')} m, ` +
    `${r.end ? 'a' : 'no'} floor's end at its mouth, ${r.under ? 'closed' : 'open'} underneath`).join('; ') + `; its cells in front within ${(marks * 1000).toFixed(1)} mm of −2 and the ground`;
  if (!(solduno.f?.bare && solduno.g.slice && near(solduno.g.slice.gamma, 0.138) && near(solduno.g.slice.out[0], 0.5) && solduno.g.slice.out[2] < 0.95 &&
        near(solduno.f.kerbs[0], 3.0582) && near(solduno.f.kerbs[1], 4.5072) && solduno.f.rise.join() === '3.5,5' && near(solduno.walkUnder[0], 3.5) && near(solduno.walkUnder[1], 5) &&
        near(solduno.f.fade, 1.4456) && solduno.f.start === 4 && solduno.f.flat === 4 && solduno.tris > 0 && solduno.facing === solduno.tris && near(solduno.least, 2.9555) &&
        near(solduno.walks[0], 3.0582) && near(solduno.walks[1], 4.5072) && !solduno.end && !solduno.under && marks < 1e-5 &&
        lakeEnd.f && !lakeEnd.f.bare && lakeEnd.g.slice && Math.abs(lakeEnd.g.slice.gamma) < 1e-9 && near(lakeEnd.g.slice.out[0], 0.5) && near(lakeEnd.f.kerbs[0], 3.0063) && near(lakeEnd.f.kerbs[1], 3.0063) &&
        lakeEnd.f.rise.join() === '7.5,3.5' && near(lakeEnd.walkUnder[0], 7.5) && near(lakeEnd.walkUnder[1], 3.5) && near(lakeEnd.f.fade, 4.9937) && lakeEnd.f.start === 0 && lakeEnd.f.flat === 0 &&
        lakeEnd.tris > 0 && lakeEnd.facing === lakeEnd.tris && near(lakeEnd.least, 0) && near(lakeEnd.walks[0], 3.0063) && near(lakeEnd.walks[1], 3.0063) && lakeEnd.end && lakeEnd.under && grid?.front === null)) problems.push(frontLine);
  // (5.18x7) A railway's walkways where its track comes off a viaduct (by the Giubiasco side tube they ran on out over
  // the bridge to the mouth, two blocks standing out of the face): a box 9 m wide for one line, its walkways 1 m wide
  // and 0.45 m high, the ground 8 m under its floor up to a cliff 3.9 m in left of its middle and 5.9 m right of it. The
  // ground under its walkways first lies 0.3 m under the floor a row on from 3.5 and 5.5 m in (railKerbs); (5.18x9) its
  // lining ends on one slice in front of both cliffs, 0.36 m further in a metre right (0.5 m in front of the right
  // cliff, 2.1 m of the left), and its walkways start where its walls do on it (1.84 and 5.10 m in), solid blocks (2 cm
  // in from there) closed underneath up to 3.5 and 5.5 m in; its floor runs on out to its mouth, closed at its end and
  // underneath; every face turned towards its normal. On a hillside 1 in 2 and 0.25 a metre across (1.1 m under the
  // floor at its left wall): its left walkway from 1 m in, its right one from its mouth. Not a railway's, or a bored one
  // stretched for three tracks (its walkways giving way): none.
  const railSec = boxSection({ width: 9, height: 7, walkway: 1, kerb: 0.45 });
  const railEnd = (over, rail = true) => {
    const t = new PlacedTube({ key: 'rail', family: 2, length: 35, points: boxPts, sig: 's', box: null, clear: 0,
      ends: [{ type: TUBE_END.PORTAL, lon: LON, lat: LAT, dirX: 0, dirY: -1 }, { type: TUBE_END.PORTAL, lon: LON, lat: LAT + 35 / my, dirX: 0, dirY: 1 }],
      fit: [{ rise: 0, half: 4.5, crown: 7, side: 4.5, crossed: false, axis: boxAxis }, null], collarWidth: 0.5,
      section: { half: railSec.half, spring: railSec.spring, kerb: railSec.kerb, walkway: railSec.walkway, rail, low: { ...railSec.low }, points: railSec.points },
      floor: Float32Array.of(500, 500), floorStep: 35, portals: [{ key: 'p0', lift: 0, tries: 0 }, null] });
    const g = clipGrid(t, 0, (lon, lat) => 500 + over((lat - LAT) * my, (lon - LON) * mx)), r = readRing(ringMesh(t, 0, g, boxOrigin));
    const up = toEcef(LON, LAT, 1).map((v, k) => v - toEcef(LON, LAT, 0)[k]);
    return { g, r, kerbs: g?.kerbs ?? null, rise: g?.rise ?? null, tris: r.tris.length, facing: r.facing,
      walks: [-1, 1].map((side) => Math.min(...r.verts.filter((v) => near(v.h, 0.45) && side * v.a > 3.5 - 1e-3 && side * v.a < 4.5 + 1e-3).map((v) => v.s))),
      end: r.tris.some((tri) => acrossFloor(tri, 3.5) && tri.every((v) => near(v.s, 0))),
      under: r.tris.some((tri) => acrossFloor(tri, 3.5) && tri.every((v) => v.n.reduce((sum, x, k) => sum + x * up[k], 0) < -0.99)),
      walkUnder: [-1, 1].map((side) => Math.max(0, ...r.tris.filter((tri) => tri.every((v) => near(v.h, -0.5) && side * v.a > 3.5 - 1e-3 && side * v.a < 4.5 + 1e-3 &&
        v.n.reduce((sum, x, k) => sum + x * up[k], 0) < -0.99)).flat().map((v) => v.s))) };
  };
  const viaduct = railEnd((d, c) => (d >= (c < 0 ? 3.9 : 5.9) ? 12 : -8)), crossSlope = railEnd((d, c) => 0.5 * d + 0.25 * c);
  const notRail = railEnd((d) => (d >= 3.9 ? 12 : -8), false), wideKerbs = clipGrid(circleTube, 0, hillside)?.kerbs ?? null;
  const railLine = `a railway's walkways off a viaduct: its slice ${viaduct.g?.slice ? `${viaduct.g.slice.gamma.toFixed(3)} m further in a metre right` : 'none'}, ` +
    `its walkways from ${viaduct.kerbs?.map((v) => v.toFixed(3)).join(' and ')} m in (the ground under them rising ${viaduct.rise?.join(' and ')} m in, closed underneath to ${viaduct.walkUnder.map((v) => v.toFixed(2)).join(' and ')} m), ` +
    `their ends at ${viaduct.walks.map((v) => v.toFixed(3)).join(' and ')} m, ` +
    `${viaduct.end ? 'a' : 'no'} floor's end at its mouth, ${viaduct.under ? 'closed' : 'open'} underneath, ${viaduct.facing} of ${viaduct.tris} faces turned towards their normals; ` +
    `on a hillside sloping across from ${crossSlope.kerbs?.join(' and ')} m in; not a railway's ${notRail.kerbs ? 'kerbs' : 'none'}, a bored one stretched wide ${wideKerbs ? 'kerbs' : 'none'}`;
  if (!(viaduct.g?.slice && Math.abs(viaduct.g.slice.gamma - 0.363) < 0.01 && viaduct.kerbs && near(viaduct.kerbs[0], 1.836) && near(viaduct.kerbs[1], 5.103) && viaduct.rise?.join() === '3.5,5.5' &&
        near(viaduct.walkUnder[0], 3.5) && near(viaduct.walkUnder[1], 5.5) && near(viaduct.walks[0], 1.836) && near(viaduct.walks[1], 5.103) && viaduct.end && viaduct.under && viaduct.tris > 0 && viaduct.facing === viaduct.tris &&
        crossSlope.kerbs?.join() === '1,0' && crossSlope.rise?.join() === '1,0' && crossSlope.facing === crossSlope.tris && notRail.kerbs === null && !notRail.under && wideKerbs === null)) problems.push(railLine);
  // (5.18x7) Its lining's end meeting a cliff oblique to it (by the lake the Mappo-Morettina tunnel runs into a cliff
  // whose foot lies 41° from square to it, and its lining's end followed the grid's steps: the ring kinked and jagged
  // round its right side): the ground 5 cm under the floor up to the cliff's foot, 4 m in at its middle and 0.8 m
  // further in a metre right, rising 4 in 1 from there. (5.18x9) Its lining's end lies on one slice (sliceOf: leaning
  // back 0.27 m a metre up, 0.8 m further in a metre right, 0.4 to 0.6 m in front of the cliff): its end's corners on it
  // within 1 cm, inner and outer (where it is not at its mouth), nothing of its lining in front of it, every face turned
  // towards its normal. A cliff that bends (its foot 2 m in on the left, 7 m on the right): one slice in front of both,
  // 0.5 m at the least.
  const cliffAt = (foot) => (d, c) => (d < foot(c) ? -0.05 : Math.min(12, -0.05 + 4 * (d - foot(c))));
  const oblique = railEnd(cliffAt((c) => 4 + 0.8 * c)), bent = railEnd(cliffAt((c) => (c < 0 ? 2 : 7))), cl = oblique.g?.slice ?? null;
  let innerOff = 0, outerOff = 0, offFrom = Infinity, corners = 0;
  if (cl) {
    // (Over its walkways, where its slice is past its mouth: each inner corner, and the outer corners' ends, the least
    // of each such corner's, its outer side running on in from there.)
    const outerEnds = new Map();
    for (const v of oblique.r.verts) {
      const on = cl.a + cl.beta * v.h + cl.gamma * v.a, off = v.s - on;
      if (v.h < 0.5 || on < 0.05) continue;
      offFrom = Math.min(offFrom, off);
      if (near(Math.abs(v.a), 4.5) || near(v.h, 7)) { innerOff = Math.max(innerOff, Math.abs(off)); corners++; }
      else if (near(Math.abs(v.a), 5) || near(v.h, 7.5)) outerEnds.set(`${v.a.toFixed(3)},${v.h.toFixed(3)}`, Math.min(outerEnds.get(`${v.a.toFixed(3)},${v.h.toFixed(3)}`) ?? Infinity, off));
    }
    for (const off of outerEnds.values()) outerOff = Math.max(outerOff, Math.abs(off));
  }
  const bs = bent.g?.slice ?? null;
  const cliffLine = `meeting a cliff oblique to it: ${cl ? `its lining's end on a slice leaning back ${cl.beta.toFixed(3)} m a metre up, ${cl.gamma.toFixed(3)} m further in a metre right, ` +
    `${cl.out[0].toFixed(2)} to ${cl.out[2].toFixed(2)} m in front of the cliff, its ${corners} inner corners within ${(innerOff * 100).toFixed(2)} cm of it, its outer ones' ends within ${(outerOff * 100).toFixed(2)} cm, ` +
    `the least behind it ${offFrom.toFixed(3)} m` : 'no slice'}, ${oblique.facing} of ${oblique.tris} faces turned towards their normals; ` +
    `a cliff that bends: ${bs ? `one slice ${bs.out[0].toFixed(2)} to ${bs.out[2].toFixed(2)} m in front of it` : 'no slice'}, ${bent.facing} of ${bent.tris} faces turned towards their normals`;
  if (!(cl && Math.abs(cl.gamma - 0.8) < 0.01 && cl.beta > 0.2 && cl.beta < 0.35 && cl.out[0] > 0.4 && cl.out[2] < 0.7 && corners >= 30 && innerOff < 0.01 && outerOff < 0.01 && offFrom > -0.01 &&
        oblique.tris > 0 && oblique.facing === oblique.tris && bs && bs.out[0] > 0.5 - 1e-3 && bent.tris > 0 && bent.facing === bent.tris)) problems.push(cliffLine);
  const missed = [];
  const unknown = clipGrid(boxCopy(), 0, (lon, lat) => ((lat - LAT) * my > 8 ? null : hillside(lon, lat)), (lon, lat) => missed.push([lon, lat]));
  const axisOnly = axisGrid(boxTube, 0);
  // Its runs: a grid once, kept while the ground drawn under it is the same, made again once it changes.
  const clips = new TubeClips(), runTube = boxCopy();
  let entry = { id: 1 };
  const wanted = [];
  const ground = { drawnGround: hillside, drawnEntry: () => entry, wantDrawn: (lon, lat) => wanted.push([lon, lat]) };
  clips.run([runTube], ground);
  const first = runTube.clips?.[0];
  clips.run([runTube], ground);
  const kept = runTube.clips?.[0] === first;
  entry = { id: 2 };
  clips.run([runTube], ground);
  const again = runTube.clips?.[0] !== first && runTube.clips?.[0]?.rows === first?.rows;
  const clipLine = `a box going into a hillside 1 in 2 (and 0.3 to its east): its ground's grid ${grid ? `${grid.rows} rows from ${grid.d0} to ${lastIn} m in, ` +
    `${grid.cols} columns ${grid.cStep.toFixed(2)} m apart` : 'none'}; its slice ${grid?.slice ? `leaning back ${grid.slice.beta.toFixed(3)} m a metre up, ${grid.slice.gamma.toFixed(3)} m further in a metre east, ` +
    `${grid.slice.a.toFixed(3)} m in at the floor's middle, at its first row's west corner drawn to ${grid.values[0].toFixed(3)} m` : 'none'}; 4 m in over its middle 2.5 m up ${clipAt[0] ? 'left out' : 'drawn'}, 2.7 m ${clipAt[1] ? 'left out' : 'drawn'}, ` +
    `2 m east 3.1 m ${clipAt[2] ? 'left out' : 'drawn'}, 3.3 m ${clipAt[3] ? 'left out' : 'drawn'}, 20 m in ${clipAt[4] ? 'left out' : 'drawn'}; ` +
    `its lining's end ${ringTris} triangles${ringMat ? '' : ' (not all concrete)'}, ${ring.facing} facing their normals, the roof's corners ${cornerE.toFixed(2)} and ${cornerW.toFixed(2)} m in, ` +
    `the east one's outer side to ${outerE.toFixed(2)} m, ${inner} inner corners past the mouth (${offCut} off the cut), its feet down to ${footE.toFixed(2)} and ${footW.toFixed(2)} m, ` +
    `${floorEnd ? 'the floor\'s end under the mouth' : 'no floor\'s end'}; flat ground 9 m up past a 2 m face: roof ${roofAt(3).toFixed(2)} there (drawn to ${pushAt(3).toFixed(2)} m over it), ` +
    `${roofAt(2.5).toFixed(2)} half a metre on from its top, ${roofAt(0.5).toFixed(2)} on the face (drawn to ${pushAt(0.5).toFixed(2)} m over it); ground about a roof's height, every other column 0.24 m higher: ` +
    `roof ${wavyRoof.toFixed(2)} at most, the cut stepping ${wavyStep.toFixed(3)} m between columns at most; a bored tube ${csWide.toFixed(2)} times as wide: its ring ${bored.tris.length} triangles, ` +
    `${bored.facing} facing their normals, its feet down to ${boredFoot.toFixed(2)} m, ${boredOver} corners over the floor between them; ending on earth filled in up to a plane rising 1 in 1: ` +
    `its slice ${bevelGrid?.slice ? `leaning back ${bevelGrid.slice.beta.toFixed(3)}, turned ${bevelGrid.slice.gamma.toFixed(3)}` : 'none'}, its roof's corners ${bevelE.toFixed(2)} and ` +
    `${bevelW.toFixed(2)} m in, ${bevel.facing} of ${bevel.tris.length} faces turned towards their normals; ` +
    `ground not known 8 m in: ${unknown ? 'a grid' : 'none'} (${missed.length} tile asked for); from its axis till then ${axisOnly ? `${axisOnly.rows} rows` : 'none'}; ` +
    `run: ${first ? 'made' : 'none'}, ${kept ? 'kept' : 'made again'} with the same ground, ${again ? 'made again' : 'kept'} once it changed`;
  if (!(grid && grid.rows === 37 && grid.d0 === -0.5 && Math.abs(lastIn - 17.5) < 1e-9 && grid.cols === 11 && Math.abs(grid.cStep - 0.7) < 1e-9 &&
        Math.abs(grid.ground[0] - (-0.25 - 0.3 * 3.5)) < 0.01 && grid.slice && Math.abs(grid.slice.beta - 2) < 1e-9 && Math.abs(grid.slice.gamma + 0.6) < 1e-6 && Math.abs(grid.slice.a + 1) < 1e-4 &&
        Math.abs(grid.values[0] + 0.9) < 1e-4 && clipAt.join() === 'false,true,false,true,false' &&
        ringTris > 0 && ringMat && ring.facing === ringTris && Math.abs(cornerE - 9.2) < 0.01 && Math.abs(cornerW - 12.8) < 0.01 && near(outerE, 12) &&
        inner >= 60 && offCut === 0 && Math.abs(footE + 0.5) < 1e-3 && Math.abs(footW + 0.5) < 1e-3 && floorEnd &&
        roofAt(3) === 1 && Math.abs(pushAt(3) + 0.1) < 1e-4 && roofAt(2.5) === 0 && roofAt(0.5) === 0 && pushAt(0.5) >= 0.5 - 1e-6 &&
        wavyGrid && wavyRoof < 0.5 && wavyStep < 0.001 && bored.tris.length > 0 && bored.facing === bored.tris.length && Math.abs(boredFoot + 0.5) < 1e-3 && boredOver === 0 &&
        bevelGrid?.slice && Math.abs(bevelGrid.slice.beta - 1) < 0.01 && Math.abs(bevelGrid.slice.gamma) < 0.01 && Math.abs(bevelE - 4.5) < 0.01 && Math.abs(bevelW - 4.5) < 0.01 &&
        bevel.tris.length > 0 && bevel.facing === bevel.tris.length &&
        unknown === null && missed.length === 1 && axisOnly?.rows === 25 && axisOnly.cols === 2 && axisOnly.coarse && ringMesh(boxTube, 0, axisOnly, boxOrigin) === null &&
        first && !first.coarse && kept && again && !wanted.length)) problems.push(clipLine);
  // (5.22a) A portal's mouth for the shader (mouthRows; tunnel.wgsl tThrough: whether the eye looks in by it), a frame of
  // its own: in a tube turning 51° and 24° within 42 m on a floor rising 8 cm a metre, through a hillside oblique to it at
  // both ends, places by either mouth read back from its rows as they were set out: metres in, right of the middle as the
  // tube runs, up over its floor. (Until then the way at the place looked at was taken for the mouth's: by a bend the eye
  // counted as looking in from the side, and a strip of the far side's roof was left open.)
  let mouthLine = '';
  {
    const { tubeAlong, M_LAT, metresLon } = await import('../tools/tubes.mjs'), { box } = await import('../js/engine/tunnels/sections.js');
    const { mouthRows, behindSlice, NO_SLICE } = await import('../js/engine/tunnels/clips.js');
    const at = { lon: LON, lat: LAT }, corners = [[0, 0], [0, 12], [12, 22], [30, 26]], floor = (s) => 500 + 0.08 * s, mx2 = metresLon(LAT);
    // (Its points a metre or two apart, as the groups' lines have them.)
    const line = [corners[0], ...corners.slice(1).flatMap((b, i) => { const a = corners[i], n = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 2); return Array.from({ length: n }, (_, k) => [a[0] + ((b[0] - a[0]) * (k + 1)) / n, a[1] + ((b[1] - a[1]) * (k + 1)) / n]); })];
    const ends = [[corners[0], corners[1]], [corners[3], corners[2]]].map(([a, b]) => { const l = Math.hypot(b[0] - a[0], b[1] - a[1]); return { a, x: (b[0] - a[0]) / l, y: (b[1] - a[1]) / l }; });
    // Metres in from a portal's mouth and right of the way in there.
    const byEnd = (q, e, n) => [(e - q.a[0]) * q.x + (n - q.a[1]) * q.y, (e - q.a[0]) * q.y - (n - q.a[1]) * q.x];
    const groundAt = (lon, lat) => { const h = ends.map((q) => { const [d, c] = byEnd(q, (lon - LON) * mx2, (lat - LAT) * M_LAT); return (d - 2 + 0.3 * c) / 1.5; }); return 501 + Math.min(20, ...h); };
    const tube = tubeAlong(at, line, box({ width: 5, height: 3, walkway: 0, kerb: 0 }), floor, { ground: groundAt }), origin = toEcef(LON, LAT, 500), L = tube.length;
    let off = 0, places = 0, behind = 0;
    const slices = ends.map((q, e) => {
      const g = tube.clips[e], rows = mouthRows(tube, e, g, origin), v = (k) => [rows[4 * k], rows[4 * k + 1], rows[4 * k + 2]], dotted = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
      for (const d of [-0.5, 0, 1, 4]) for (const c of [-2, 0, 2]) for (const y of [0, 1.5, 3]) {
        const s = Math.max(0, d), [x, z] = [q.a[0] + q.x * d + q.y * c * (e ? -1 : 1), q.a[1] + q.y * d - q.x * c * (e ? -1 : 1)];
        const p = toEcef(LON + x / mx2, LAT + z / M_LAT, floor(e ? L - s : s) + y).map((w, k) => w - origin[k] - rows[k]);
        const read = [dotted(p, v(1)) + rows[16], dotted(p, v(2)), dotted(p, v(3)) - rows[15] * dotted(p, v(1))];
        if (d >= 0) off = Math.max(off, ...[d, c, y].map((w, k) => Math.abs(w - read[k])));
        places++;
        if ((read[0] >= rows[3] + rows[7] * read[2] + rows[11] * read[1]) !== behindSlice(g, d, c, y)) behind++;
      }
      return g.slice;
    });
    const none = mouthRows(tube, 0, { ...tube.clips[0], slice: null }, origin);
    mouthLine = `a tube's two mouths in frames of their own, ${slices.map((z) => (z ? `leaning back ${z.beta.toFixed(2)} and turned ${z.gamma.toFixed(2)}` : 'no slice')).join(' and ')}: ${places} places by them read back within ${(off * 100).toFixed(1)} cm, ` +
      `${behind} on the wrong side of the slice; one without a slice ${none[15] === NO_SLICE ? 'marked' : 'not marked'}`;
    if (!(slices.every((z) => z && Math.abs(z.gamma) > 0.1) && Math.sign(slices[0].gamma) !== Math.sign(slices[1].gamma) && off < 0.02 && behind === 0 && none[15] === NO_SLICE)) problems.push(mouthLine);
  }
  // (5.22a) The lining's end along a bend: an underpass 38 m long turning 100° within 14 m, the ground 1.2 m over its
  // floor all along the outside of the bend, 6 m elsewhere. Its outer side runs on beside the wall as far as the grids reach,
  // nothing of it inside the tube. (Up to 5.18y in four straight pieces, across the bend: a post in the open in the
  // middle of the road, as in Lugano's 39 m underpass.)
  let bendLine = '';
  {
    const { tubeAlong, M_LAT, metresLon } = await import('../tools/tubes.mjs'), { box } = await import('../js/engine/tunnels/sections.js');
    const mx2 = metresLon(LAT), turn = (100 * Math.PI) / 180, R = 14 / turn, line = Array.from({ length: 39 }, (_, s) => {
      const a = Math.min(turn, Math.max(0, (s - 12) / R)), x = R * (1 - Math.cos(a)), y = Math.min(s, 12) + R * Math.sin(a), on = Math.max(0, s - 26);
      return [x + on * Math.sin(a), y + on * Math.cos(a)];
    });
    // Where a place is along that line: metres along it, right of it, over its floor.
    const near2 = (x, z) => line.slice(1).reduce((best, b, k) => {
      const a = line[k], [dx, dy] = [b[0] - a[0], b[1] - a[1]], l = Math.hypot(dx, dy), t = Math.min(1, Math.max(0, ((x - a[0]) * dx + (z - a[1]) * dy) / (l * l))), [px, pz] = [x - a[0] - t * dx, z - a[1] - t * dy];
      const far = Math.hypot(px, pz);
      return far < best.far ? { far, s: k + t * l, c: (dy * px - dx * pz) / l } : best;
    }, { far: Infinity });
    // (Low on its left, the outside of a bend to the right.)
    const groundAt = (lon, lat) => { const q = near2((lon - LON) * mx2, (lat - LAT) * M_LAT), open = Math.min(q.s, 38 - q.s) < 1; return 500 + (open ? -0.05 : q.c < -1 ? 1.2 : 6); };
    const tube = tubeAlong({ lon: LON, lat: LAT }, line, box({ width: 8.4, height: 3.2, walkway: 0.8, kerb: 0.2 }), 500, { ground: groundAt }), origin = toEcef(LON, LAT, 500), up2 = toEcef(LON, LAT, 1).map((v, k) => v - toEcef(LON, LAT, 0)[k]);
    const east = toEcef(LON + 1 / mx2, LAT, 500).map((v, k) => v - origin[k]), north = toEcef(LON, LAT + 1 / M_LAT, 500).map((v, k) => v - origin[k]), on = (p, a) => p[0] * a[0] + p[1] * a[1] + p[2] * a[2];
    let inside = 0, longest = 0, tried = 0, turned = 0, all = 0;
    for (let e = 0; e < 2; e++) {
      const r = readRing(ringMesh(tube, e, tube.clips[e], origin));
      all += r.tris.length; turned += r.facing;
      for (const tri of r.tris) {
        longest = Math.max(longest, ...tri.map((v) => (e ? 38 - v.s : v.s)));
        // (Places all over each face.)
        for (const w of [[1, 1, 1], [4, 1, 1], [1, 4, 1], [1, 1, 4], [1, 1, 0], [0, 1, 1], [1, 0, 1]]) {
          const sum = w[0] + w[1] + w[2], p = [0, 1, 2].map((k) => (w[0] * tri[0].p[k] + w[1] * tri[1].p[k] + w[2] * tri[2].p[k]) / sum), h = on(p, up2), q = near2(on(p, east), on(p, north));
          tried++;
          if (h > 0.25 && h < 3.1 && Math.abs(q.c) < 4.1 && q.s > 0.5 && q.s < 37.5) inside++;
        }
      }
    }
    bendLine = `its lining's end along a bend of 100° beside low ground, ${longest.toFixed(1)} m in: ${inside} of ${tried} places on it inside the tube, ${turned} of ${all} faces turned towards their normals`;
    if (!(longest > 15 && inside === 0 && all > 0 && turned === all)) problems.push(bendLine);
  }
  // (5.18m) The terrain's bore ends on the portal's own plane, square to its line's first stretch, where the bore's
  // middle drifts right going in (3.05 to 3.76 m over 38 m, as by the Ceneri base tunnel's north portal): up to 5.18l its
  // end stood square to the drifting middle, 0.17 m inside the mouth at its left wall there (the ground's step stood in
  // it). Since 5.22a every piece ends on its ring's plane.
  let endLine = '', faceLine = '';
  {
    const n = 51, p = new Float64Array(n * POINT_DOUBLES);
    for (let k = 0; k < n; k++) {
      const s = 2 * k, o = k * POINT_DOUBLES;
      p[o] = LON; p[o + 1] = LAT + s / my; p[o + 2] = 500; p[o + 3] = s; p[o + 7] = 3.05 + 0.0187 * Math.min(s, 38); p[o + 8] = 3.28;
    }
    const c = boreCut({ points: p, count: n }, sec, [{ type: P }, { type: P }]);
    const { cutsInFrame } = await import('../js/engine/tunnels/cuts.js');
    const [east, north, up] = e0(LON, LAT), d = cutsInFrame([c], { origin: geodeticToEcef(LON, LAT, 500), east, north, up }, [-100, -50, -50], [200, 250, 100], true);
    // Its own first and last piece (next to those past its mouths): how far north of the one the other corner of its end lies.
    const turned = (k, e) => {
      const f = d.slice(k * CUT_FLOATS, (k + 1) * CUT_FLOATS), l = Math.hypot(f[4] - f[0], f[5] - f[1]), ux = (f[4] - f[0]) / l, uy = (f[5] - f[1]) / l;
      const [left, right] = [-f[3], f[3]].map((a) => uy * (e ? f[21] + f[23] * a : -(f[20] + f[22] * a)) - ux * a);
      return Math.abs(right - left) * 100;
    };
    const off = [turned(1, 0), turned(d.length / CUT_FLOATS - 2, 1)];
    endLine = `a tube's ends ${off.map((v) => v.toFixed(2)).join(' and ')} cm off their portals' planes across them`;
    if (!(Math.max(...off) < 0.5)) problems.push(endLine);
  }
  // (5.18m) An end opening into another along that one (tunnels.js #joinFacing), here 5° off its own line: the mesh's
  // last 5 cm face that way (mesh.js meshPoints `facing`: its end ring and cap with them), and its room runs on 5 cm
  // past it that way, its last piece kept facing so (cuts.js JOIN_PAST): its end lies in the cavern wall it ends on,
  // and the wall's cut reaches over it (the Ceneri viaduct track's tube met the junction cavern's end wall 3.8° turned).
  {
    const { meshPoints } = await import('../js/engine/tunnels/mesh.js');
    const n = 51, tp = new Float64Array(n * 5);
    for (let k = 0; k < n; k++) { tp[k * 5] = LON; tp[k * 5 + 1] = LAT + (2 * k) / my; tp[k * 5 + 2] = 2 * k; }
    const a5 = (5 * Math.PI) / 180, face = [Math.sin(a5), Math.cos(a5)];
    const mp = meshPoints({ points: tp, length: 100, family: 2 }, () => 500, 4, 20, 0, Infinity, 0, [null, face]);
    const at = (i) => [(mp.points[i * POINT_DOUBLES] - LON) * mx, (mp.points[i * POINT_DOUBLES + 1] - LAT) * my];
    const [ax, ay] = at(mp.count - 2), [bx, by] = at(mp.count - 1);
    const meshWay = Math.atan2(bx - ax, by - ay) * 180 / Math.PI, meshStep = mp.points[(mp.count - 1) * POINT_DOUBLES + 3] - mp.points[(mp.count - 2) * POINT_DOUBLES + 3];
    const c = boreCut(mp, sec, [{ type: P }, { type: J }]);
    const e3 = new Float64Array(3), n3 = new Float64Array(3), u3 = new Float64Array(3);
    enuBasis(LON, LAT, e3, n3, u3);
    const en = (d) => [d[0] * e3[0] + d[1] * e3[1] + d[2] * e3[2], d[0] * n3[0] + d[1] * n3[1] + d[2] * n3[2]];
    const endE = geodeticToEcef(mp.points[(mp.count - 1) * POINT_DOUBLES], mp.points[(mp.count - 1) * POINT_DOUBLES + 1], 500);
    const q1 = (c.count - 1) * CUT_DOUBLES, q0 = (c.count - 2) * CUT_DOUBLES;
    const [px, py] = en([c.points[q1] - endE[0], c.points[q1 + 1] - endE[1], c.points[q1 + 2] - endE[2]]);
    const [lx, ly] = en([c.points[q1] - c.points[q0], c.points[q1 + 1] - c.points[q0 + 1], c.points[q1 + 2] - c.points[q0 + 2]]);
    const pastWay = Math.atan2(px, py) * 180 / Math.PI, pieceWay = Math.atan2(lx, ly) * 180 / Math.PI, pastLong = Math.hypot(px, py);
    faceLine = `an end opening into another 5° off its line: its last ${(meshStep * 100).toFixed(0)} cm face ${meshWay.toFixed(2)}°, its room on ${(pastLong * 100).toFixed(1)} cm past it at ${pastWay.toFixed(2)}° (its last piece ${pieceWay.toFixed(2)}°)`;
    if (!(Math.abs(meshWay - 5) < 0.05 && Math.abs(meshStep - 0.05) < 1e-6 && Math.abs(pastLong - 0.05) < 0.002 && Math.abs(pastWay - 5) < 0.2 && Math.abs(pieceWay - 5) < 0.2)) problems.push(faceLine);
  }
  // (5.18p) The terrain's bore runs on 0.4 m past its north mouth, a point of its own (over the step a line of ground
  // ending square at a mouth makes), at its floor's rise there; what is built 1.25 m past it.
  let pastLine = '';
  {
    const { ecefToGeodetic } = await import('../js/core/math.js');
    const n = 21, p = new Float64Array(n * POINT_DOUBLES);
    for (let k = 0; k < n; k++) { const s = 2 * k, o = k * POINT_DOUBLES; p[o] = LON; p[o + 1] = LAT + s / my; p[o + 2] = 500; p[o + 3] = s; p[o + 8] = 1; }
    const c = boreCut({ points: p, count: n }, sec, [{ type: P }, { type: P, rise: 0.02 }]);
    const north = (i) => { const q = ecefToGeodetic(c.points.slice(i * CUT_DOUBLES, i * CUT_DOUBLES + 3)); return [(q.lat - LAT) * my - 40, q.height - 500]; };
    const [lastOut, lastUp] = north(c.count - 1), [terrainOut, terrainUp] = north(c.count - 2), [mouthOut] = north(c.count - 3);
    // (5.18v) The terrain's piece past the mouth (from the tube's end, a point of its own, to the bore's) cuts the ground
    // only from 0.3 m over the floor up (cuts.js STRIP_FROM: the ground the way runs on stays, and the open track runs
    // over it), the one before from under the floor, ending exactly at the mouth (5.18v's fix: running on into the piece
    // past it, it cut a slot there across the open track); the terrain's pieces carry the tube's headroom.
    const { cutsInFrame, addFronts, withFrontFlat, STRIP_FROM } = await import('../js/engine/tunnels/cuts.js');
    const { outlineAt } = await import('../js/engine/tunnels/sections.js');
    const { enuBasis: enu, geodeticToEcef: g2e } = await import('../js/core/math.js');
    const fe = new Float64Array(3), fn = new Float64Array(3), fu = new Float64Array(3);
    enu(LON, LAT + 40 / my, fe, fn, fu);
    c.clear = 4;
    const pieces = (terrain = true, cut = c) => cutsInFrame([cut], { origin: g2e(LON, LAT + 40 / my, 500), east: fe, north: fn, up: fu }, [-100, -100, -50], [200, 200, 100], terrain, []);
    const tp = pieces();
    // (5.18x's fourth fix) What is built is cut 1.25 m past the mouth; where its way goes on as a bridge, up to the mouth
    // exactly (the bridge's deck stays in front of it).
    const builtTo = (deck) => { c.decks[1] = deck; const b = pieces(false).slice(-CUT_FLOATS); return Math.round((b[5] + b[21]) * 100) / 100; };
    const built = [builtTo(true), builtTo(false)];
    // (5.18x's third fix) The ground in front of a road tunnel's hillside (addFronts): one piece more, from its mouth to
    // 16 m in from there, as wide as its walls, its markings' metres along it 14 to 30 under 0 (54, three of their
    // repeats, less than the tube's own), the metres in from its mouth, the floor's half-width and, its road both ways, −4.
    addFronts(c, [null, { ways: 2, length: 40 }]);
    const fp = pieces().slice(tp.length), o1 = outlineAt(sec, 1);
    const frontPiece = fp.length === CUT_FLOATS ? [fp[1], fp[5], fp[9], fp[13], fp[11], fp[15], fp[18]].map((v) => Math.round(v * 100) / 100).join() : `${fp.length / CUT_FLOATS} pieces`;
    // Up to where its hillside starts, 2.5 m in, the ground its road however it slopes (withFrontFlat): a new cut whose
    // piece carries that; the same cut where it does already, or for an end with no such piece.
    const flatCut = withFrontFlat(c, 1, 2.5), flatPiece = pieces(true, flatCut).slice(tp.length);
    const flatOk = flatCut !== c && c.fronts[0].points[6] === 0 && flatPiece[10] === 2.5 && flatPiece[14] === 2.5 &&
      withFrontFlat(flatCut, 1, 2.5) === flatCut && withFrontFlat(c, 0, 2.5) === c;
    const np = tp.length / CUT_FLOATS, lastPiece = tp.slice((np - 1) * CUT_FLOATS), beforeLast = tp.slice((np - 2) * CUT_FLOATS, (np - 1) * CUT_FLOATS);
    pastLine = `past a mouth the terrain's bore runs on ${terrainOut.toFixed(2)} m (${terrainUp.toFixed(3)} m up), what is built ${lastOut.toFixed(2)} m (from ${mouthOut.toFixed(2)} m); ` +
      `the piece past it cutting from ${lastPiece[16]} m over the floor (the one before from ${beforeLast[16]}, ` +
      `${beforeLast[21] === 0 ? 'ending at the mouth' : 'running on past the mouth'}), the headroom ${lastPiece[18]} m; a road tunnel's ground in front: ${frontPiece}, its road however it slopes ${flatPiece[10]} m in; what is built cut to ${built[1]} m out, onto a bridge ${built[0]} m`;
    if (!(c.flags[c.count - 1] & 2) || c.flags[c.count - 2] & 2 || Math.abs(terrainOut - 0.4) > 0.01 || Math.abs(terrainUp - 0.008) > 0.001 || Math.abs(lastOut - 1.25) > 0.01 ||
        Math.abs(mouthOut) > 0.01 || Math.abs(lastPiece[16] - STRIP_FROM) > 1e-6 || lastPiece[17] !== 0 || beforeLast[16] !== 0 || beforeLast[21] !== 0 ||
        built.join() !== '0,1.25' || lastPiece[18] !== 4 || !flatOk || frontPiece !== '0,-16,-14,-30,0,-16,-4' || Math.abs(fp[3] - o1.half) > 0.02 || Math.abs(fp[16] - o1.inner) > 0.02) problems.push(pastLine);
  }
  console.log(`tubes meeting: ${pairs.join(', ')} (opening into: ${meetMains}); pieces main ${sMain.length / CUT_FLOATS}, branch ${sBranch.length / CUT_FLOATS}, side by side ${sA.length / CUT_FLOATS}/${sB.length / CUT_FLOATS}; ${joinLine}; ${clipLine}; ${frontLine}; ${railLine}; ${cliffLine}; ${mouthLine}; ${bendLine}; ${endLine}; ${faceLine}; ${pastLine} — ${problems.length ? `WRONG: ${problems.join('; ')}` : 'as built'}`);
  if (problems.length) process.exitCode = 1;
}

/* ---- 24a. the ground cut along the tunnels, tile by tile (engine/tunnels/cuts.js, shaders/cut.wgsl, passes/terrain.js;
 * 5.22a): the pieces of a tube that bends and of one that widens to one side from place to place are its mesh's room
 * exactly (between its rings, tunnel.c: each square to the mean of the ways either side of it, its walls straight on to the
 * next); a tile's own pieces miss no place of a tube in it; a far tile's are fewer, along a chain no further off than a
 * quarter of its own error, as wide as the bore there; in a slot the nearest come first; where tubes run into each other is
 * the same kept as found anew, whatever their order; a tile finer ones draw part of is cut by how near its own quarters
 * lie; the shader's slot holds as many pieces as cuts.js puts in it. */
{
  const { boreCut, boreMeets, cutsInFrame, cutsReach, nearestFirst, CUT_FLOATS, CUT_MOST } = await import('../js/engine/tunnels/cuts.js');
  const { box, horseshoe, outlineAt } = await import('../js/engine/tunnels/sections.js');
  const { POINT_DOUBLES, MESH_END } = await import('../js/engine/tunnels/mesh.js');
  const { enuBasis } = await import('../js/core/math.js');
  const { inPieces } = await import('../tools/cut-at.mjs');
  const { M_LAT, metresLon } = await import('../tools/tubes.mjs');
  const problems = [], LON = 8.95, LAT = 46, P = MESH_END.PORTAL, J = MESH_END.JOIN;
  const rail = horseshoe({ width: 5, height: 6.2, spring: 3, walkway: 0.6, kerb: 0.35 }), road = box({ width: 8, height: 4.5 });
  const axes = [0, 1, 2].map(() => new Float64Array(3));
  enuBasis(LON, LAT, ...axes);
  const frame = { origin: geodeticToEcef(LON, LAT, 500), east: axes[0], north: axes[1], up: axes[2] }, all = [[-600, -600, -100], [1200, 1200, 200]];
  const solid = { grow: 0.02, solid: true };
  // A tube's cut along a line of points [metres east, north, its bore's middle right of there (0), how wide (1), its floor (500)].
  const cutOf = (line, sec = rail, ends = [P, P]) => {
    const p = new Float64Array(line.length * POINT_DOUBLES);
    let s = 0;
    line.forEach(([x, y, off = 0, wide = 1, floor = 500], k) => {
      if (k) s += Math.hypot(x - line[k - 1][0], y - line[k - 1][1]);
      const o = k * POINT_DOUBLES;
      p[o] = LON + x / metresLon(LAT); p[o + 1] = LAT + y / M_LAT; p[o + 2] = floor; p[o + 3] = s; p[o + 7] = off; p[o + 8] = wide;
    });
    return boreCut({ points: p, count: line.length }, sec, ends.map((type) => ({ type })));
  };
  const terrainPieces = (cut, tolerance = 0, [lo, size] = all) => cutsInFrame([cut], frame, lo, size, true, [], tolerance);
  const count = (d) => d.length / CUT_FLOATS;

  // Places all over the mesh between two rings, 1 cm in from its walls, in none of the pieces; and 0.3 m outside its walls, in one.
  const fitOf = (line, sec) => {
    const d = terrainPieces(cutOf(line, sec));
    const way = (i) => { const [a, b] = [line[i], line[i + 1]], l = Math.hypot(b[0] - a[0], b[1] - a[1]); return [(b[0] - a[0]) / l, (b[1] - a[1]) / l]; };
    const rings = line.map(([x, y, off = 0, wide = 1], k) => {
      const a = way(Math.max(0, k - 1)), b = way(Math.min(line.length - 2, k)), l = Math.hypot(a[0] + b[0], a[1] + b[1]), w = [(a[0] + b[0]) / l, (a[1] + b[1]) / l];
      return { x: x + off * w[1], y: y - off * w[0], rx: w[1], ry: -w[0], half: outlineAt(sec, wide).half };
    });
    let missed = 0, over = 0, looked = 0;
    for (let k = 0; k + 1 < rings.length; k++) for (let i = 0; i <= 50; i++) {
      const [A, B] = [rings[k], rings[k + 1]], t = i / 50;
      const at = (share, more = 0) => { const a = share * A.half + more, b = share * B.half + more; return [A.x + A.rx * a + (B.x + B.rx * b - A.x - A.rx * a) * t, A.y + A.ry * a + (B.y + B.ry * b - A.y - A.ry * a) * t, 1]; };
      for (let j = -20; j <= 20; j++) { looked++; if (!inPieces(d, at((j / 20) * 0.9975), solid)) missed++; }
      for (const side of [-1, 1]) if (inPieces(d, at(side, side * 0.3), solid)) over++;
    }
    return { missed, over, looked, pieces: count(d) };
  };
  // Turning 35° right and back 20° within 12 m, its middle moving 0.4 m to the right in between (up to 5.18y each piece was a
  // square box a quarter metre longer: outside the 35° bend a wedge 2 m wide was in none); and as a road's underpass by
  // Lugano does, its middle 0.2 m aside over 0.3 m, twelve times over, its right wall with it: from 8 m wide to 12.8.
  const turned = [[0, 0], [0, 30], [12 * Math.sin(35 * Math.PI / 180), 30 + 12 * Math.cos(35 * Math.PI / 180), 0.4]];
  turned.push([turned[2][0] + 25 * Math.sin(15 * Math.PI / 180), turned[2][1] + 25 * Math.cos(15 * Math.PI / 180), 0.4]);
  const widening = [[0, 0], [0, 10]];
  for (let k = 1; k <= 12; k++) for (const on of [0.3, 1.5]) widening.push([0, widening.at(-1)[1] + on, 0.2 * k, 1 + (0.2 * k) / road.half]);
  const bend = fitOf(turned, road), wider = fitOf(widening, road);
  const fitLine = `a tube turning 35° and back 20°: ${bend.missed} of ${bend.looked} places in its mesh in none of its ${bend.pieces} pieces, ${bend.over} 0.3 m outside its walls in one; ` +
    `one widening to its right twelve times: ${wider.missed} of ${wider.looked} and ${wider.over}, ${wider.pieces} pieces`;
  if (bend.missed || bend.over || wider.missed || wider.over) problems.push(fitLine);

  // A tile's own pieces, and how far they reach (cutsReach: a pixel outside that looks at none), against all of them: tubes
  // turning up to 40° every 8 m, boxes of 10 to 50 m at places along them.
  let seed = 5, missed = 0, inTube = 0, kept = 0;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  for (let t = 0; t < 200; t++) {
    const line = [[0, 0]];
    for (let k = 1, h = rnd() * 6.28; k < 12; k++) { h += (rnd() - 0.5) * 1.4; line.push([line[k - 1][0] + 8 * Math.sin(h), line[k - 1][1] + 8 * Math.cos(h)]); }
    const cut = cutOf(line), size = [10 + rnd() * 40, 10 + rnd() * 40, 1 + rnd() * 6], from = line[Math.floor(rnd() * 12)];
    const lo = [from[0] - rnd() * size[0], from[1] - rnd() * size[1], -rnd() * size[2]], whole = terrainPieces(cut), own = terrainPieces(cut, 0, [lo, size]), r = cutsReach(own);
    kept += own.length / whole.length / 200;
    for (let i = 0; i < 100; i++) {
      const q = [0, 1, 2].map((k) => lo[k] + rnd() * size[k]);
      if (!inPieces(whole, q, solid)) continue;
      inTube++;
      if (!inPieces(own, q, solid) || q[2] > r.top || q[0] < r.box[0] || q[1] < r.box[1] || q[0] > r.box[2] || q[1] > r.box[3]) missed++;
    }
  }
  const ownLine = `a tile's own pieces: ${missed} of ${inTube} places in a tube in none of them, ${(kept * 100).toFixed(0)} % of the tubes' kept`;
  if (missed || inTube < 1000 || !(kept < 0.5)) problems.push(ownLine);

  // A tube bending at a radius of 300 m for 300 m, a ring every 2 m: fewer pieces at 0.29 m (level 16) and 1.18 m (level 14),
  // every point of the exact chain within that and its 5 cm of them, from mouth to mouth (0.4 m past them) all the same; no
  // pieces of its mouths' own (cutting from 0.3 m over the floor) but exactly; a cavern in it no narrower; a passage 12 m
  // long in one piece.
  const arc = Array.from({ length: 151 }, (_, k) => [300 - 300 * Math.cos(k / 150), 300 * Math.sin(k / 150)]), curve = cutOf(arc);
  const [exact, fine, far] = [0, 0.294, 1.176].map((tolerance) => terrainPieces(curve, tolerance));
  const gapTo = (q, d, j) => {
    const w = [0, 1, 2].map((i) => d[j + 4 + i] - d[j + i]), l2 = w.reduce((n, v) => n + v * v, 0);
    const t = Math.min(1, Math.max(0, w.reduce((n, v, i) => n + v * (q[i] - d[j + i]), 0) / l2));
    return Math.hypot(...w.map((v, i) => q[i] - d[j + i] - v * t));
  };
  const offBy = (d) => {
    let most = 0;
    for (let k = 0; k < exact.length; k += CUT_FLOATS) {
      let near = Infinity;
      for (let j = 0; j < d.length; j += CUT_FLOATS) near = Math.min(near, gapTo(exact.slice(k, k + 3), d, j));
      most = Math.max(most, near);
    }
    return most;
  };
  const sameEnds = (d) => [0, 1].every((i) => Math.abs(d[i] - exact[i]) < 1e-9 && Math.abs(d.at(4 + i - CUT_FLOATS) - exact.at(4 + i - CUT_FLOATS)) < 1e-9);
  const mouths = (d) => { let n = 0; for (let k = 0; k < d.length; k += CUT_FLOATS) if (d[k + 16] > 0) n++; return n; };
  const cavern = cutOf(Array.from({ length: 41 }, (_, k) => [0, 2 * k, 0, k > 15 && k < 25 ? 3 : 1])), wide = [0, 0.294].map((tolerance) => cutsReach(terrainPieces(cavern, tolerance)).widest);
  const short = [0, 0.294].map((tolerance) => count(terrainPieces(cutOf(Array.from({ length: 7 }, (_, k) => [0, 2 * k]), road), tolerance)));
  const coarseLine = `a 300 m bend in ${count(exact)} pieces, ${count(fine)} within ${offBy(fine).toFixed(2)} m at level 16, ${count(far)} within ${offBy(far).toFixed(2)} m at 14 ` +
    `(its mouths' own: ${[exact, fine, far].map(mouths).join(', ')}); a cavern ${(2 * wide[1]).toFixed(1)} m wide there (${(2 * wide[0]).toFixed(1)}); a 12 m passage in ${short[1]} (${short[0]})`;
  if (!(count(exact) > count(fine) && count(fine) > count(far) && offBy(fine) <= 0.345 && offBy(far) <= 1.23 && sameEnds(fine) && sameEnds(far) &&
        mouths(exact) === 2 && !mouths(fine) && !mouths(far) && Math.abs(wide[1] - wide[0]) < 0.3 && short[1] === 1 && short[0] > 1)) problems.push(coarseLine);

  // The nearest first: a 140 m piece whose near end lies 1 m off (its middle 60 m on) before a short one 20 m off.
  const two = cutsInFrame([cutOf([[20, -5], [20, 5]]), cutOf([[1, -10], [1, 130]])], frame, ...all, false);
  nearestFirst(two, frame, geodeticToEcef(LON, LAT, 501));
  const place = (east, least) => { for (let k = 0; k < two.length; k += CUT_FLOATS) if (Math.abs(two[k] - east) < 0.1 && Math.hypot(two[k + 4] - two[k], two[k + 5] - two[k + 1]) > least) return k / CUT_FLOATS + 1; return 0; };
  const nearLine = `a long piece 1 m off is number ${place(1, 100)} in its slot, a short one 20 m off number ${place(20, 5)}`;
  if (place(1, 100) !== 1 || place(20, 5) < 2) problems.push(nearLine);

  // Where tubes run into each other (boreMeets), kept per pair of cuts: a main, two branches, one 6 m over it, one far off,
  // asked again, in another order, and with one of them placed anew, each time as found from cuts it never saw.
  const make = () => [cutOf([[0, -200], [0, 200]]), cutOf([[0, 0], [-60, 100]], rail, [J, P]), cutOf([[0, 50], [80, 120]], road, [J, P]),
    cutOf([[-50, 20, 0, 1, 506], [50, 20, 0, 1, 506]]), cutOf([[300, -200], [300, 200]])];
  const cuts = make(), fresh = make(), told = (list) => JSON.stringify(boreMeets(list)), first = told(cuts), order = [3, 0, 4, 2, 1];
  const again = told(cuts) === first, turnedRound = told(order.map((i) => cuts[i])) === told(order.map((i) => make()[i]));
  const anew = told([cuts[0], fresh[1], cuts[2], cuts[3], cuts[4]]) === first, pairs = JSON.parse(first).reduce((n, list) => n + list.length, 0) / 2;
  const meetLine = `${pairs} pairs of tubes meeting, the same kept as found anew: asked again ${again}, in another order ${turnedRound}, one placed anew ${anew}`;
  if (!again || !turnedRound || !anew || pairs < 3) problems.push(meetLine);

  // The terrain pass: the horizon's coarsest tiles hold the camera in their box. Three quarters of one drawn by finer tiles, its
  // own 58 km off: not cut (kind 1); that quarter round the camera its own: cut (3).
  globalThis.GPUBufferUsage ??= { UNIFORM: 1, COPY_DST: 2 };
  const { TerrainPass } = await import('../js/engine/passes/terrain.js');
  const tile = (mask) => ({ z: 3, rect: { west: 0, south: 45, east: 22.5, north: 67.5 }, origin: geodeticToEcef(11.25, 56.25, 500), minHeight: -50, maxHeight: 4800, mask, indexCount: 3, distance: 0 });
  const pass = new TerrainPass({ createBuffer: (d) => d, createBindGroup: (d) => d, queue: { writeBuffer() {} } }, {}, { terrain: { visible: [0b0001, 0b1110].map(tile) },
    imagery: { enabled: false, anchor: { x: 0, y: 0 } }, tunnels: { enabled: true, cuts: [curve], cutVersion: 1, portals: [] }, view: { pixelsPerRadian: 1300 } });
  pass.update({ camera: { lon: LON, lat: LAT, height: 505, position: geodeticToEcef(LON, LAT, 505) } });
  const kinds = [...pass.kinds.slice(0, 2)].join(), inShader = Number(/const CUT_MOST : u32 = (\d+)u;/.exec(fs.readFileSync(new URL('../js/engine/shaders/bore.wgsl', import.meta.url), 'utf8'))?.[1]);
  const passLine = `a coarse tile cut by its own quarters' distance: kinds ${kinds}; a slot holds ${CUT_MOST} pieces, in the shader ${inShader}`;
  if (kinds !== '1,3' || inShader !== CUT_MOST) problems.push(passLine);

  console.log(`the ground cut along the tunnels: ${[fitLine, ownLine, coarseLine, nearLine, meetLine, passLine].join('; ')} — ${problems.length ? `WRONG: ${problems.join('; ')}` : 'as built'}`);
  if (problems.length) process.exitCode = 1;
}

/* ---- 24b. what is drawn, each in a slot of its own of a GPU buffer (passes/slots.js), and which tubes are drawn, the
 * nearest the camera first (passes/tunnels.js; 5.22a). */
{
  const { Slots, CutSlots } = await import('../js/engine/passes/slots.js');
  const { TunnelsPass } = await import('../js/engine/passes/tunnels.js');
  const { CUT_FLOATS, CUT_MOST, CUT_HEADER, CUT_SLOT_BYTES } = await import('../js/engine/tunnels/cuts.js');
  globalThis.GPUBufferUsage ??= {};
  const problems = [], device = { written: [], createBuffer: (d) => d, createBindGroup: (d) => d, queue: { writeBuffer: (...a) => device.written.push(a) } };

  // Three slots from 1 on, four things. One keeps its slot whatever order they are drawn in, and is written once (*); a new
  // one takes that of the one drawn longest ago, never of one drawn this frame; another version of a thing is written again.
  const slots = new Slots(3, 1), [a, b, c, d] = [{}, {}, {}, {}];
  const frame = (...things) => { slots.begin(); return things.map((t) => { const s = slots.take(t, t.version); return `${s}${s >= 0 && slots.changed ? '*' : ''}`; }).join(' '); };
  const told = [frame(a, b, c), frame(c, a, b), frame(a, d), frame(b, c, d, a)], left = slots.without;
  b.version = 2;
  told.push(frame(d, b), frame(b));
  const keepLine = `three slots, four things: ${told.join(', ')}; ${left} without one`;
  if (told.join() !== '1* 2* 3*,3 1 2,1 3*,2 1* 3 -1,3 2*,2' || left !== 1) problems.push(keepLine);

  // The bores' pieces: where bore.wgsl reads them, only so many as there are, CUT_MOST at the most; the spare slot stays empty.
  const cuts = new CutSlots(device, 'test', 4, true), axes = { east: [1, 0, 0], north: [0, 1, 0], up: [0, 0, 1] };
  const list = (n, id) => ({ id, data: Float32Array.from({ length: n * CUT_FLOATS }, (_, k) => k + 1), top: 7, box: [1, 2, 3, 4] }), three = list(3, 1), many = list(CUT_MOST + 9, 2);
  cuts.begin();
  const at = [cuts.take(three, axes), cuts.take(many, axes)], sizes = device.written.map((w) => [w[1] / CUT_SLOT_BYTES, w[4]]);
  const head = [...cuts.data.slice(0, 3), cuts.words[3], ...cuts.data.slice(4, 17)].join();
  cuts.begin();
  cuts.take(many, axes); cuts.take(three, axes);
  const cutLine = `pieces in slots ${at.join()}, written ${sizes.map((s) => s.join(':')).join()} floats, once: ${device.written.length === 2}`;
  if (at.join() !== '1,2' || sizes.join() !== `1,${CUT_HEADER + 3 * CUT_FLOATS},2,${CUT_HEADER + CUT_MOST * CUT_FLOATS}` || device.written.length !== 2 ||
      head !== `1,0,0,${CUT_MOST},0,1,0,7,0,0,1,0,1,2,3,4,1` || cuts.used !== 2 || cuts.pieces !== 3 + CUT_MOST) problems.push(cutLine);

  // 300 tubes of a town 130 km behind the hills, listed first, then 300 here, the one the camera is in last: that one first, as
  // many of those here as there is room for, the nearest; their mouths' grids by nearness too, and nothing written again.
  const grid = () => ({ d0: 0, step: 0.5, c0: -3, cStep: 1, rows: 2, cols: 7, values: new Float32Array(14) });
  const tube = (x) => ({ x, center: [x, 0, 0], origin: [x, 0, 0], radius: 40, cut: { widest: 5 }, mercOrigin: [0, 0], zoom: 20, portals: [0, 60], lamp: [0, 0], lampColour: [1, 1, 1], wall: [1, 1, 1], indexCount: 3, heapIndex: -1, whole: [0, 0], through: [], tube: { clips: [grid(), grid()], length: 60 } });
  const meshes = [...Array.from({ length: 300 }, (_, i) => tube(130000 + 40 * i)), ...Array.from({ length: 300 }, (_, i) => tube(40 * (299 - i)))];
  const pass = new TunnelsPass(device, { tunnels: { enabled: true, meshes, meetsOf: () => null }, view: { sphereVisible: () => true, pixelsPerRadian: 1000 }, imagery: { enabled: false, anchor: { x: 0, y: 0 } } });
  const room = pass.nearest.capacity, grids = pass.clips.free.length, update = () => { device.written.length = 0; pass.update({ camera: { position: [0, 0, 0] } }); return device.written.length; };
  update();
  const again = update(), drawn = pass.draws.map((m) => m.x), held = [...pass.clipped.subarray(0, room)].lastIndexOf(1) + 1;
  // Too far for a mouth 10 m wide to show: 0.75 of a pixel at 13.3 km.
  pass.tunnels.meshes = meshes.slice(0, 300);
  update();
  const far = pass.draws.length;
  const tubeLine = `${drawn.length} of 300 tubes drawn, the nearest ${drawn[0]} m off, the farthest ${drawn.at(-1)}, the ${held} nearest with their mouths' grids (${grids} slots), then ${again} write a frame; of a town 130 km off ${far}`;
  if (drawn.some((x, i) => x !== 40 * i) || drawn.length !== room || pass.clips.used !== 0 || held !== Math.min(room, grids / 2) || again !== 1 || far !== 0) problems.push(tubeLine);

  // A tube's slot, where the pass writes its portals' fields and where the shader reads them (a uniform's layout: tunnel.wgsl Tube).
  const sourceOf = (file) => fs.readFileSync(new URL(`../js/engine/${file}`, import.meta.url), 'utf8').replace(/\/\/.*$/gm, '');
  const SIZES = { f32: [4, 4], u32: [4, 4], vec2f: [8, 8], vec3f: [12, 16], vec4f: [16, 16], vec4u: [16, 16] }, field = {};
  let end = 0;
  for (const [, name, many, type, count] of /struct Tube \{([^}]*)\}/.exec(sourceOf('shaders/tunnel.wgsl'))[1].matchAll(/(\w+)\s*:\s*(array<)?(\w+)(?:, (\d+)>)?,/g)) {
    const [size, align] = SIZES[type];
    field[name] = Math.ceil(end / align) * align;
    end = field[name] + size * (many ? Number(count) : 1);
  }
  const passSource = sourceOf('passes/tunnels.js'), written = (name) => Number(new RegExp(`\\b${name} = (\\d+)`).exec(passSource)?.[1]);
  const [wrote, reads] = [[...['CLIP_AT', 'KERBS_AT', 'FADES_AT', 'WHOLE_AT', 'JOINTS_AT', 'LONG_AT'].map((k) => 4 * written(k)), written('SLOT_BYTES')],
    [field.clipA, field.kerbs, field.fades, field.whole, field.joints, field.long, Math.ceil(end / 16) * 16]];
  // And in a portal's place in the storage buffer its mouth's rows after its grid, and what says it has no slice (clips.js).
  const { MOUTH_AT, NO_SLICE } = await import('../js/engine/tunnels/clips.js'), shader = sourceOf('shaders/tunnel.wgsl'), inShader = (name) => Number(new RegExp(`const ${name} : \\w+ = ([\\d.e]+)`).exec(shader)?.[1]);
  const slotLine = `a tube's slot written at ${wrote.join()}, read at ${reads.join()}; a mouth's rows ${MOUTH_AT} floats after its grid's start, read ${inShader('CLIP_MOUTH')} after it`;
  if (wrote.join() !== reads.join() || MOUTH_AT !== inShader('CLIP_MOUTH') || NO_SLICE !== inShader('NO_SLICE')) problems.push(slotLine);

  console.log(`what is drawn, in its slots: ${[keepLine, cutLine, tubeLine, slotLine].join('; ')} — ${problems.length ? `WRONG: ${problems.join('; ')}` : 'as built'}`);
  if (problems.length) process.exitCode = 1;
}

/* ---- 17a. a thread's own jobs with two clients (core/local-scheduler.js, 5.18d: the tunnels and the railways'
 * profiles on one thread): they take turns, at most `most` out at once, and each calls off only its own jobs. */
{
  const { LocalScheduler } = await import('../js/core/local-scheduler.js');
  const waits = [];
  const sched = new LocalScheduler({ wait: (n, signal) => new Promise((done, fail) => {
    waits.push(done);
    signal.addEventListener('abort', () => fail(signal.reason));
  }) }, { most: 4 });
  const started = { a: 0, b: 0 }, ended = { a: 0, b: 0, aborted: 0 };
  const clientFor = (name) => {
    const c = sched.client(name, { pick: () => {
      if (started[name] >= 3) return false;
      started[name]++;
      c.run('wait', 0).then(() => { ended[name]++; }, () => { ended.aborted++; });
      return true;
    } });
    return c;
  };
  const a = clientFor('a'), b = clientFor('b');
  sched.dispatch();
  const firstTurns = `${started.a}+${started.b}`;   // 4 out at most, by turns: 2 + 2
  a.cancelAll();
  await new Promise((done) => setTimeout(done, 0));
  for (const done of waits.splice(0)) done();
  await new Promise((done) => setTimeout(done, 10));
  for (const done of waits.splice(0)) done();
  await new Promise((done) => setTimeout(done, 10));
  // One that takes longer than it may: a failure to try again, however the job itself ends (a download: as called off).
  const { abortError } = await import('../js/core/rpc.js');
  const slow = new LocalScheduler({ get: (_, signal) => new Promise((done, fail) => { signal.addEventListener('abort', () => fail(abortError())); }) });
  const late = await slow.run('get', null, { timeout: 5 }).then(() => null, (err) => err);
  const inTime = late?.name !== 'AbortError' && late?.retry === true && slow.stats.failed === 1 && slow.stats.cancelled === 0;
  const ok = firstTurns === '2+2' && started.a === 3 && started.b === 3 && ended.aborted === 2 && ended.b === 3 && ended.a === 1 && inTime;
  console.log(`a thread's jobs for two clients: first ${firstTurns} out by turns (4 at most), all ${started.a}+${started.b} started, ` +
    `the first's ${ended.aborted} called off alone, the second's ${ended.b} done; one that took too long ${inTime ? 'a failure' : 'WRONG: called off'} — ${ok ? 'as built' : 'WRONG'}`);
  if (!ok) process.exitCode = 1;
}

/* ---- 17a2. the ground under lists of points (engine/terrain/ground-points.js) and the railways' profiles read from it
 * (engine/tunnels/rail-profiles.js; 5.22a): heights from the finest tile there is, a coarser one where the service turns
 * out to have none or it fails for good; then a station's 400 tracks, the camera gone half way through reading them,
 * another station's with new tubes coming all the while, and back: every profile comes, each tile fetched once, the
 * tiles and lists kept no more than they may be (5.18y: 841 lists and 2,124 tiles after five towns, no profile any more). */
{
  const { GroundPoints } = await import('../js/engine/terrain/ground-points.js');
  const { RailProfiles } = await import('../js/engine/tunnels/rail-profiles.js');
  const { LocalScheduler } = await import('../js/core/local-scheduler.js');
  const { instantiateCore } = await import('../js/core/wasm.js');
  const { tileAt } = await import('../js/engine/terrain/tiling.js');
  const Q = 32767, M = 111320 * Math.cos((47 * Math.PI) / 180), problems = [], pause = () => new Promise((done) => setTimeout(done, 0));
  // A flat tile, its height its own: 1000 m a level and a metre a column.
  const heightOf = (z, x) => 1000 * z + (x % 100);
  const flat = (z, x) => ({ minHeight: heightOf(z, x), maxHeight: heightOf(z, x) + 1, vertexCount: 4, triangleCount: 2, indexIsU32: false, grid: 1,
    uvh: Uint16Array.of(0, Q, 0, Q, 0, 0, Q, Q, 0, 0, 0, 0).buffer, indices: Uint16Array.of(0, 1, 3, 0, 3, 2).buffer,
    cellStart: Uint32Array.of(0, 2).buffer, cellTris: Uint32Array.of(0, 1).buffer });
  // A service of them: how often each was fetched, those it has not (`gone`) and those that fail (`broken`).
  const service = (options) => {
    const got = new Map(), gone = new Set(), broken = new Set();
    const scheduler = new LocalScheduler({ 'terrain-ground': async ({ url }) => {
      got.set(url, (got.get(url) ?? 0) + 1);
      await pause();
      if (broken.has(url)) throw new Error('broken');
      if (gone.has(url)) return { missing: true };
      const [z, x] = url.split('/').slice(-3).map(Number);
      return flat(z, x);
    } }, { most: 8, perHost: 4 });
    const urlFor = (z, x, y) => `https://ground.test/${z}/${x}/${y}`;
    const ground = new GroundPoints([{ adapter: { covers: (lon) => lon < 20 }, maxLevel: 18, accept: '', isAvailable: () => true, urlFor }], options);
    return { got, gone, broken, scheduler, ground, urlAt: (z, lon, lat) => { const { x, y } = tileAt(z, lon, lat); return urlFor(z, x, y); } };
  };
  const warn = console.warn;
  let warned = 0;
  console.warn = () => { warned++; };
  // The clock, moved on by hand.
  const clock = performance.now.bind(performance);
  let skew = 0;
  performance.now = () => clock() + skew;
  try {
    // Four points in two tiles, the first the service has not at level 17, the second broken there; one off its area; one
    // held to a level coarser.
    const a = service({ tries: 3, againMs: 1 }), step = 180 / 2 ** 17;
    const at = [8, 47, 8 + step / 4, 47, 8 + 2 * step, 47, 25, 47, 8 + 6 * step, 47];
    a.gone.add(a.urlAt(17, 8, 47));
    a.broken.add(a.urlAt(17, 8 + 2 * step, 47));
    const client = a.scheduler.client('any', { pick: () => a.ground.runAny(client) });
    const ask = () => a.ground.list('a', () => ({ lonlat: at, under: [Infinity, Infinity, Infinity, Infinity, 16] }));
    for (let i = 0; i < 400 && ask().state === 'tiles'; i++) { a.scheduler.dispatch(); await pause(); }
    const g = ask(), x = (z, i) => heightOf(z, tileAt(z, at[2 * i], 47).x), want = [x(16, 0), x(16, 1), x(16, 2), NaN, x(15, 4)];
    const off = [...g.heights].filter((h, i) => !(Number.isNaN(want[i]) ? Number.isNaN(h) : Math.abs(h - want[i]) < 0.01)).length;
    const nowhere = a.ground.list('b', () => ({ lonlat: [25, 47] })).state;
    const tried = a.got.get(a.urlAt(17, 8 + 2 * step, 47));
    if (!(g.state === 'done' && off === 0 && nowhere === 'failed' && tried === 3 && warned === 1 && [...g.levels].sort().join() === '15,16')) {
      problems.push(`heights ${[...g.heights]} for ${want}, ${g.state}, off the area ${nowhere}, a broken tile tried ${tried} times, warned ${warned}, levels ${[...g.levels]}`);
    }

    // Two stations 20 km apart, each 400 tracks of 300 m, 5 m apart, four beside each other.
    const s = service({ tilesMost: 64, listsMost: 256 });
    const core = instantiateCore(mod);
    const station = (lat0) => Array.from({ length: 400 }, (_, i) => {
      const lat = lat0 + ((i >> 2) * 5) / 111132, lon = 8 + ((i & 3) * 320) / M;
      return { line: i, stretches: [Float64Array.of(lon, lat, 0, lon + 300 / M, lat, 300)] };
    });
    const sent = new Map(), rails = new RailProfiles({ scheduler: s.scheduler, ground: s.ground, core, send: (key, lines) => sent.set(key, lines.length) });
    const any = s.scheduler.client('tubes', { pick: () => s.ground.runAny(any) });
    // A tube wants three lists in at once, over ground of its own; one more every third turn.
    const tubes = new Set();
    let next = 0, mostTiles = 0;
    const turns = async (n, eye, done) => {
      let turn = 0;
      for (; turn < n && !done(); turn++) {
        rails.tick(eye);
        if (turn % 3 === 0 && next < 60) tubes.add(next++);
        for (const i of [...tubes]) {
          let waits = false;
          for (let q = 0; q < 3; q++) if (s.ground.list(`t${i}|${q}`, () => ({ lonlat: [8.2 + i * 0.004, 47 + q * 0.004, 8.2008 + i * 0.004, 47 + q * 0.004] })).state === 'tiles') waits = true;
          if (!waits) tubes.delete(i);
        }
        s.scheduler.dispatch();
        await pause();
        mostTiles = Math.max(mostTiles, [...s.ground.tiles.values()].filter((t) => t.entry).length);
      }
      return turn;
    };
    const north = { lon: 8, lat: 47.2 }, south = { lon: 8, lat: 47 };
    rails.apply([['south', station(47)]], []);
    await turns(12, south, () => false);
    const halfWay = sent.size === 0 && s.got.size > 20;
    // (Off to the other one: the first's road tile goes, and what it waited for is nobody's.)
    rails.apply([['north', station(47.2)]], ['south']);
    skew += 3000;
    const fetched = s.got.size, long = await turns(400, north, () => sent.has('north') && next === 60 && !tubes.size);
    // (The tracks' tiles, level 18, of the station left, fetched since: none.)
    const side = (y) => Math.sign(y - tileAt(18, 8, 47.1).y), theirs = side(tileAt(18, 8, 47).y);
    const forNobody = [...s.got.keys()].slice(fetched).filter((url) => { const [z, , y] = url.split('/').slice(-3).map(Number); return z === 18 && side(y) === theirs; }).length;
    const left = [...s.ground.lists.values()].filter((g) => g.state === 'tiles').length;
    skew += 3000;
    rails.apply([['south again', station(47)]], ['north']);
    const again = await turns(400, south, () => sent.has('south again'));
    const twice = [...s.got.values()].filter((n) => n > 2).length;
    const line = `two stations of 400 tracks: ${halfWay ? 'the first left half read' : 'the first not half read'}, the second's profiles in ${long} turns ` +
      `(${sent.get('north')} lines) with 60 tubes coming, the first's again in ${again} (${sent.get('south again')}); ${s.got.size} tiles, ` +
      `${twice} fetched more than twice, ${forNobody} for nobody, ${mostTiles} kept at most, ${s.ground.lists.size} lists (${left} left waiting)`;
    if (!(halfWay && sent.get('north') === 400 && sent.get('south again') === 400 && tubes.size === 0 && twice === 0 && mostTiles <= 64 + 1 &&
          s.ground.lists.size <= 256 + 3 && forNobody === 0)) problems.push(line);
    console.log(`the ground under lists of points: a coarser tile where one is not had or fails (${tried} tries), ${line} — ${problems.length ? 'WRONG' : 'as built'}`);
  } finally {
    performance.now = clock;
    console.warn = warn;
  }
  for (const p of problems) console.log('  WRONG:', p);
  if (problems.length) process.exitCode = 1;
}

/* ---- 17c. a view as a link (core/view-link.js, 5.18e): written and read back the same to its last digit, Google
 * Earth's other fields passed over, plain coordinates a place, and anything else no view. */
{
  const { formatView, parseView } = await import('../js/core/view-link.js');
  const problems = [];
  const DEG = Math.PI / 180;
  const cams = [
    { lon: 8.9868, lat: 46.1545, height: 219.04, yaw: (174.3 - 360) * DEG, pitch: 0, mode: 'walk' },
    { lon: -0.000001, lat: -33.5, height: -12.3, yaw: 0.0001, pitch: -89 * DEG, mode: 'fly' },
    { lon: 179.9, lat: 85, height: 399999, yaw: -1e-9, pitch: 89 * DEG, mode: 'plane' },
  ];
  for (const c of cams) {
    const link = formatView(c), v = parseView(`https://l3vino.github.io/Project-SWISS/?build=518e#${link}`);
    const again = v && formatView({ ...v, mode: v.mode });
    const want = link.replace(/,walk$/, '') + (c.mode === 'walk' ? ',walk' : '');
    if (again !== want) problems.push(`${link} read back as ${again}`);
  }
  const first = formatView(cams[0]);
  if (first !== '@46.154500,8.986800,219.0a,174.3h,90.0t,walk') problems.push(`written ${first}`);
  const earth = parseView('#@46.1545,8.9868,219a,35y,174.3h,90t,0r');
  if (!earth || Math.abs(earth.yaw - 174.3 * DEG) > 1e-9 || earth.height !== 219 || earth.pitch !== 0 || earth.mode !== 'fly') problems.push('a Google Earth view not read');
  const coords = parseView(' 46.1545, 8.9868 ');
  if (!coords || coords.lat !== 46.1545 || coords.lon !== 8.9868 || coords.height !== undefined) problems.push('plain coordinates not a place');
  const spaced = parseView('46.1545 8.9868');
  if (!spaced || spaced.lon !== 8.9868) problems.push('coordinates apart by a space not read');
  for (const bad of ['', 'Bellinzona', '#@46.15', '#@91,8,100a', '#@46,181,100a', '#@46,8,abc', '#@46,8,100a,200t', '#@46,8,500000a',
    '46.1545, 8.9868, 300', '#@46,8,100x9', null]) {
    if (parseView(bad) !== null) problems.push(`"${bad}" taken for a view`);
  }
  console.log(`view links: ${cams.length} cameras written and read back, ${first}; a Google Earth view, plain coordinates and 11 ` +
    `bad ones — ${problems.length ? `WRONG: ${problems.join('; ')}` : 'as built'}`);
  if (problems.length) process.exitCode = 1;
}

/* ---- 17d. railway floors through junctions (engine/tunnels/junctions.js, 5.18h): the Ceneri base tunnel's north end
 * as measured, the east tube's portal floor 216.23 m, the west tube's 222.11 m (its viaduct), the 138 m crossover
 * between them opening into the east one 204 m in and the west one 321 m in: the 5.9 m shared out, every grade the
 * same and under AlpTransit's 1.25%, not 4.3% on the crossover alone. */
{
  const { networkFloors, stationFloor, gradeLimit, steepest } = await import('../js/engine/tunnels/junctions.js');
  const problems = [];
  const net = networkFloors([
    { key: 'east', length: 6000, fixed: [216.23, NaN] },
    { key: 'west', length: 519, fixed: [222.11, NaN] },
    { key: 'cross', length: 138, fixed: [NaN, NaN] },
  ], [{ from: 'cross', at: 0, to: 'east', s: 204 }, { from: 'cross', at: 138, to: 'west', s: 321 }]);
  const east = net.get('east'), west = net.get('west'), cross = net.get('cross');
  const j1 = east?.stations[0]?.[1], j2 = west?.stations[0]?.[1];
  const gCross = Math.abs(cross.ends[1] - cross.ends[0]) / 138, gWest = Math.abs(222.11 - j2) / 321, gEast = Math.abs(j1 - 216.23) / 204;
  if (!(Math.abs(cross.ends[0] - j1) < 1e-6 && Math.abs(cross.ends[1] - j2) < 1e-6)) problems.push('the crossover\'s ends are not the stations');
  if (!(Math.max(gCross, gWest, gEast) < 0.0125)) problems.push(`grades ${[gEast, gCross, gWest].map((g) => (g * 100).toFixed(2)).join('/')}%`);
  if (!(Math.max(gCross, gWest, gEast) - Math.min(gCross, gWest, gEast) < 0.0005)) problems.push('the grades are not even');
  // The east tube on beyond its junction, nothing fixed there: level.
  if (!(Math.abs(east.ends[1] - j1) < 0.01)) problems.push(`the east tube's far end ${east.ends[1]?.toFixed(2)} (its junction ${j1?.toFixed(2)})`);
  // A network with nothing fixed: no floors from it.
  if (networkFloors([{ key: 'a', length: 100, fixed: [NaN, NaN] }], []).size) problems.push('a network with nothing fixed was given floors');
  // The same junction grouped the other way (as one load did): the east portal's track runs on into the crossover and
  // the west tube ('one'), the east tube's tube ('rest', placed by its whole 7248 m tunnel) starts at the junction 200 m
  // in, partway along its tunnel (tunnels.js leaves the portal beyond that point to 'one'). Its junction is a station
  // of its own, as high as the other's, and the grades as even as the other way.
  const other = networkFloors([
    { key: 'one', length: 6181, fixed: [216.32, NaN] },
    { key: 'rest', length: 7248, fixed: [NaN, NaN] },
    { key: 'west', length: 322, fixed: [222.11, NaN] },
  ], [{ from: 'rest', at: 7048, to: 'one', s: 200 }, { from: 'west', at: 322, to: 'one', s: 339 }]);
  const one = other.get('one'), rest = other.get('rest');
  const jOne = one?.stations.find(([s]) => s === 200)?.[1], jRest = rest?.stations.find(([s]) => s === 7048)?.[1], k = one?.stations.find(([s]) => s === 339)?.[1];
  const gr = [(jOne - 216.32) / 200, (k - jOne) / 139, (222.11 - k) / 322];
  // The east tube's tunnel traced on to its far portal at Vezia, 15.4 km on and 114 m higher (as one load did): its
  // long climb pulled the junction to 1.41% over the 200 m from the portal; each stretch is kept to its tube's 1.25%.
  const far = networkFloors([
    { key: 'east', length: 15445, fixed: [216.23, 330.4], limit: 0.0125 },
    { key: 'west', length: 519, fixed: [222.11, NaN], limit: 0.0125 },
    { key: 'cross', length: 138, fixed: [NaN, NaN], limit: 0.0125 },
  ], [{ from: 'cross', at: 0, to: 'east', s: 200 }, { from: 'cross', at: 138, to: 'west', s: 321 }]);
  const fJ = far.get('east')?.stations[0]?.[1], fK = far.get('west')?.stations[0]?.[1];
  const fg = [(fJ - 216.23) / 200, Math.abs(fK - fJ) / 138, Math.abs(222.11 - fK) / 321];
  if (!(Math.max(...fg) <= 0.0125 + 1e-5)) problems.push(`grades with the far portal ${fg.map((g) => (g * 100).toFixed(2)).join('/')}%`);
  // Two portals too near for their heights (5.9 m over 300 m, 1.25% allowing 3.75 m): the grades either side as even.
  const tight = networkFloors([
    { key: 'a', length: 150, fixed: [216.23, NaN], limit: 0.0125 },
    { key: 'b', length: 150, fixed: [222.13, NaN], limit: 0.0125 },
  ], [{ from: 'a', at: 150, to: 'b', s: 150 }]);
  const tJ = tight.get('a')?.ends[1];
  if (!(Math.abs(tJ - 219.18) < 0.01)) problems.push(`two portals too near: their junction at ${tJ?.toFixed(2)} (219.18 even)`);
  if (!(Math.abs(jOne - jRest) < 1e-6)) problems.push(`a junction partway along a tunnel: ${jOne?.toFixed(2)} and ${jRest?.toFixed(2)}`);
  if (!(Math.max(...gr) < 0.0125 && Math.max(...gr) - Math.min(...gr) < 0.0005)) problems.push(`grades by a junction partway along a tunnel ${gr.map((g) => (g * 100).toFixed(2)).join('/')}%`);
  const floor = stationFloor(519, [222.11, NaN], west.stations);
  const steep = steepest(floor, 519, 1);
  if (!(Math.abs(floor(321) - j2) < 1e-6 && Math.abs(floor(519) - j2) < 1e-6 && steep < 0.0125)) problems.push('the west tube\'s floor through its station');
  if (gradeLimit({ id: 'rack' }, null) !== Infinity || gradeLimit({ id: 'rail' }, { section: 'tube' }) !== 0.0125 || gradeLimit({ id: 'rail' }, null) !== 0.028) problems.push('the grade limits');
  console.log(`railway floors through junctions: the Ceneri crossover's junctions at ${j1?.toFixed(2)} and ${j2?.toFixed(2)} m, grades east ${(gEast * 100).toFixed(2)}%, crossover ${(gCross * 100).toFixed(2)}%, west ${(gWest * 100).toFixed(2)}% (4.3% on the crossover alone before) — ${problems.length ? `WRONG: ${problems.join('; ')}` : 'as built'}`);
  if (problems.length) process.exitCode = 1;
}

/* ---- 17e. tubes grouped the same whatever order the tiles come in (engine/tunnels/groups.js, 5.18i): the Ceneri base
 * tunnel's north end as swisstopo maps it (tools/fixtures/runs-ceneri-north.json, made by tools/grouping-test.mjs
 * --fetch), its tiles coming in in 20 orders and its runs shuffled in 20: one grouping, the east line from its portal,
 * the line into the west tube from the junction, the viaduct's track into that. Up to 5.18h (longest first, hints from
 * the tubes before) 8 ways in 50 orders. And to the last bit the same with the tiles of two other towns there (5.22a: up
 * to then all the runs there were in one frame, a tube's length by where one had been: 1.2 % more or less with a town
 * 1.3° north of it). */
{
  const { fixtureTiles, loadInOrder, signature, seeded, shuffled } = await import('../tools/grouping-test.mjs');
  const { tubesFrom, TUBE_END, TUBE_POINT } = await import('../js/engine/tunnels/groups.js');
  const problems = [];
  const tiles = fixtureTiles();
  const seen = new Set();
  for (let i = 0; i < 20; i++) {
    seen.add(signature(loadInOrder(tiles, seeded(i + 1), tubesFrom, TUBE_END, TUBE_POINT, { hints: false })));
    seen.add(signature(tubesFrom(shuffled(tiles.flatMap((t) => t.runs), seeded(100 + i)), {}, [])));
  }
  // (Since 5.18k the branches end 3 m inside the caverns' end walls, not 20 m: the line into the west tube from the
  // junction 5965 m, the viaduct's track 304 m.)
  const want = '2|897105,4610371|898685,4615446 4/2 5970; 2|897169,4610371|898649,4615639 1/2 6180; 2|898602,4615616|898692,4615350 1/4 300';
  if (seen.size !== 1) problems.push(`${seen.size} groupings: ${[...seen].join(' | ')}`);
  else if (!seen.has(want)) problems.push(`grouped as ${[...seen][0]}`);
  const runs = tiles.flatMap((t) => t.runs);
  const town = (dLon, dLat) => runs.map((r) => ({ ...r, points: Float64Array.from(r.points, (v, i) => v + (i % 2 ? dLat : dLon)) }));
  const alone = tubesFrom(runs), among = tubesFrom([...town(-1.1, 1.3), ...runs, ...town(0.4, -0.2)]);
  const moved = alone.map((t) => {
    const q = among.find((o) => o.key === t.key);
    return !q || q.points.length !== t.points.length ? Infinity : Math.max(Math.abs(q.length - t.length), ...q.points.map((v, i) => Math.abs(v - t.points[i])));
  });
  if (among.length !== 3 * alone.length) problems.push(`${among.length} tubes in three towns of ${alone.length} each`);
  if (moved.some((d) => d !== 0)) problems.push(`with two other towns' tiles its tubes ${moved.map((d) => d.toFixed(2)).join(', ')} m or degrees otherwise`);
  console.log(`tube grouping: the Ceneri junction's tiles in 40 orders, ${seen.size} grouping${seen.size === 1 ? '' : 's'} (8 in 50 up to 5.18h), the same with two other towns' there — ${problems.length ? `WRONG: ${problems.join('; ')}` : 'as built'}`);
  if (problems.length) process.exitCode = 1;
}

/* ---- 17f. junction caverns (engine/tunnels/groups.js wallOf, 5.18k): a branch leaving a bore at 5.2°, as the Ceneri
 * junction's viaduct track: the bore stops wide where the branch leaves it within one sample (an end wall), as wide
 * there as the branch's line is far off, and the branch's tube ends within JOIN_FLUSH (3 m) of the wall, inside it.
 * Up to 5.18j the bore flared out over 16 m past the way out and the branch ran on 20 m inside it. */
{
  const { tubesFrom, TUBE_POINT, TUBE_END } = await import('../js/engine/tunnels/groups.js');
  const { END } = await import('../js/engine/tunnels/runs.js');
  const problems = [];
  const M_LAT = 111132, lat0 = 46.15, M_LON = 111320 * Math.cos((lat0 * Math.PI) / 180), lon0 = 8.98;
  const line = (pts, ends) => ({ kind: 'rail', family: 2, layer: -1, oneway: false,
    points: Float64Array.from(pts.flatMap(([x, y]) => [lon0 + x / M_LON, lat0 + y / M_LAT])), ends: ends.map((type) => ({ type, degree: 3 })) });
  const a = Math.tan((5.2 * Math.PI) / 180);
  const tubes = tubesFrom([line([[0, -500], [0, 300]], [END.PORTAL, END.PORTAL]), line([[-400 * a, -400], [0, 0]], [END.PORTAL, END.NODE])]);
  const main = tubes.find((t) => t.ends.every((e) => e.type === TUBE_END.PORTAL)), branch = tubes.find((t) => t !== main);
  const y = (lat) => (lat - lat0) * M_LAT;
  let wall = -1, before = 0, at = 0, step = 0;
  if (main) {
    const n = main.points.length / TUBE_POINT, reach = (k) => Math.abs(main.points[k * TUBE_POINT + 3]) + main.points[k * TUBE_POINT + 4];
    for (let k = 1; k < n && wall < 0; k++) if (reach(k) > 0.05) { wall = k; before = reach(k - 1); at = reach(k); step = main.points[k * TUBE_POINT + 2] - main.points[(k - 1) * TUBE_POINT + 2]; }
  }
  const wallY = main && wall >= 0 ? y(main.points[wall * TUBE_POINT + 1]) : NaN;
  const joinEnd = branch?.ends.find((e) => e.type === TUBE_END.JOIN), inside = joinEnd ? y(joinEnd.lat) - wallY : NaN;
  const off = Math.abs(wallY) * a;
  // (5.18l: the branch's tube ends on the wall, where the cavern's own track for its line begins: one track, end to end.)
  let copyFrom = -1;
  if (main) for (let k = 0; k < main.points.length / TUBE_POINT && copyFrom < 0; k++) if (Number.isFinite(main.lines[k * 7 + 2])) copyFrom = k;
  if (!(before <= 0.05 && at >= off - 0.1 && step <= 2.1)) problems.push(`the wall: ${before.toFixed(2)} → ${at.toFixed(2)} m over ${step.toFixed(1)} m (the branch ${off.toFixed(2)} m off)`);
  if (!(Math.abs(inside) <= 0.3)) problems.push(`the branch's end ${inside.toFixed(2)} m from the wall`);
  if (copyFrom !== wall) problems.push(`the cavern's track for the branch's line from sample ${copyFrom}, the wall at ${wall}`);
  // (5.18m) As meshed (mesh.js meshPoints): the wall a plane at the wider sample, the bore's width stepping within 2 cm
  // there (up to now over the samples' 2 m: a slope across the branch's tube, which starts at the wall, and its walls
  // inside the slope left out, openings in them by the Ceneri base tunnel's north junction).
  let meshStep = NaN, meshAt = NaN;
  if (main) {
    const { meshPoints } = await import('../js/engine/tunnels/mesh.js');
    const mp = meshPoints(main, () => 500, 3.9, 20, 0, Infinity, 2.149);
    for (let i = 1; i < mp.count && Number.isNaN(meshStep); i++) {
      if (Math.abs(mp.points[i * 16 + 8] - mp.points[(i - 1) * 16 + 8]) > 0.5) { meshStep = mp.points[i * 16 + 3] - mp.points[(i - 1) * 16 + 3]; meshAt = mp.points[i * 16 + 3] - main.points[wall * TUBE_POINT + 2]; }
    }
  }
  if (!(meshStep <= 0.05 && Math.abs(meshAt) <= 0.05)) problems.push(`the wall as meshed: its width steps over ${meshStep} m, ${meshAt} m from the wall's sample`);
  console.log(`junction caverns: a branch leaving at 5.2°, the bore's reach ${before.toFixed(2)} → ${at.toFixed(2)} m within ${step.toFixed(1)} m (the branch ${off.toFixed(2)} m off; as meshed within ${(meshStep * 100).toFixed(0)} cm, at its sample), its tube ending ${inside.toFixed(2)} m from the wall, the cavern's track for its line from the wall on — ${problems.length ? `WRONG: ${problems.join('; ')}` : 'as built'}`);
  if (problems.length) process.exitCode = 1;
}

/* ---- 17g. a railway's approach in front of its portals (engine/tunnels/cuts.js apronPoints, addAprons, 5.18x8): a
 * tube 400 m north whose bore's middle is 3 m right of its line, as the Ceneri base tunnel's (3.05 m), stretched 1.5
 * lines wide: at both ends its approach lies about the bore's middle, from APRON_IN in from the portal to APRON_OUT out,
 * on the floor's slope, as wide as the bore at its widest (its arch) and APRON_BESIDE more either side. Up to 5.18x7 the
 * first end's lay 6 m left of the bore's middle, started at the portal and was as wide as the floor between the
 * walkways (4.5 m either side here, of 7.5 m). */
{
  const { apronPoints, addAprons, APRON_IN, APRON_OUT, APRON_BESIDE, CUT_DOUBLES } = await import('../js/engine/tunnels/cuts.js');
  const { geodeticToEcef } = await import('../js/core/math.js');
  const problems = [];
  const LON = 8.98, LAT = 46.15, mx = 111320 * Math.cos((LAT * Math.PI) / 180), my = 111132;
  const LENGTH = 400, FLOOR = 300, RISE = 0.01, MIDDLE = 3, WIDE = 1.5;
  const sec = { half: 5, spring: 3, height: 8, low: { top: 3, half: 4, inner: 3 }, arch: { r: 5, y: 3 }, ceiling: 0, walkway: 1, kerb: 0.3 };
  const half = sec.arch.r * WIDE + APRON_BESIDE;   // (its arch, 7.5 m either side, the bore's widest)
  // The tube's ends, the way out of each; a point x m east and y m north of its first end, h m over its floor there.
  const ends = [{ lon: LON, lat: LAT, dirX: 0, dirY: -1 }, { lon: LON, lat: LAT + LENGTH / my, dirX: 0, dirY: 1 }];
  const at = (x, y, h) => geodeticToEcef(LON + x / mx, LAT + y / my, FLOOR + h);
  const want = [[[MIDDLE, APRON_IN, -RISE * APRON_IN], [MIDDLE, -APRON_OUT, RISE * APRON_OUT]],
    [[MIDDLE, LENGTH - APRON_IN, -RISE * APRON_IN], [MIDDLE, LENGTH + APRON_OUT, RISE * APRON_OUT]]];
  let worst = 0;
  for (let e = 0; e < 2; e++) {
    const cut = addAprons({ centre: at(0, LENGTH / 2, 0), radius: 0 }, [apronPoints(ends[e], e === 0, FLOOR, RISE, e ? LENGTH : 0, MIDDLE, WIDE)], sec);
    const p = cut.aprons[0]?.points;
    for (let k = 0; k < 2; k++) {
      const o = k * CUT_DOUBLES, [x, y, h] = want[e][k], q = at(x, y, h);
      const off = p ? Math.hypot(p[o] - q[0], p[o + 1] - q[1], p[o + 2] - q[2]) : Infinity;
      worst = Math.max(worst, off);
      if (!(off < 0.01)) problems.push(`end ${e}, ${k ? 'out' : 'in'}: ${off.toFixed(2)} m from the bore's middle`);
      if (p && !(Math.abs(p[o + 3] - half) < 1e-9 && Math.abs(p[o + 8] - half) < 1e-9)) problems.push(`end ${e}: ${p[o + 3].toFixed(2)} m either side, not ${half.toFixed(2)}`);
    }
  }
  console.log(`railway approaches: both ends of a tube with its bore ${MIDDLE} m right of its line, about its middle within ${(worst * 100).toFixed(1)} cm, from ${APRON_IN} m in to ${APRON_OUT} m out, ${half.toFixed(2)} m either side — ${problems.length ? `WRONG: ${problems.join('; ')}` : 'as built'}`);
  if (problems.length) process.exitCode = 1;
}

/* ---- 17b. every module links (tools/linkcheck.mjs, 5.19a): a name imported that another module no longer exports
 * stops the thread that loads it from starting. */
{
  const { execFileSync } = await import('node:child_process');
  const { fileURLToPath } = await import('node:url');   // (a path, not a URL's pathname: Windows' drive letters)
  let out = '', ok = true;
  try {
    out = execFileSync(process.execPath, [fileURLToPath(new URL('../tools/linkcheck.mjs', import.meta.url))], { encoding: 'utf8', timeout: 120000 }).trim();
  } catch (err) {
    ok = false;
    out = String(err.stdout || err.stderr || err.message).trim();
  }
  console.log(`modules: ${out} — ${ok ? 'as built' : 'WRONG'}`);
  if (!ok) process.exitCode = 1;
}

/* ---- 18. the update check (tools/manifest.mjs): files.json lists every
 * file the app loads and index.html carries the build number of js/build.js. */
{
  const { execFileSync } = await import('node:child_process');
  const { fileURLToPath } = await import('node:url');
  let out = '', ok = true;
  try {
    out = execFileSync(process.execPath, [fileURLToPath(new URL('../tools/manifest.mjs', import.meta.url)), '--check'], { encoding: 'utf8' }).trim();
  } catch (err) {
    ok = false;
    out = String(err.stderr || err.message).trim();
  }
  console.log(`update check: ${out} — ${ok ? 'as built' : 'WRONG'}`);
  if (!ok) process.exitCode = 1;
}
