/* clips.js — what of a tube near its portals would stand in the open, from the ground as drawn (5.18u: on the render
 * thread, which has that ground; passes/tunnels.js hands it to tunnel.wgsl, tOverGround).
 *
 * His words on 5.18t: "don't ever do ANY walls, NEVER. just put the whole in", "A tunnel is just essentially air that
 * goes through a mountain"; asked whether the hillside round a portal should stay as it is, with just the hole: "Yes,
 * no cut". So a tube is the hole: the terrain is opened along it (cuts.js), nothing is dug in front of it, and where
 * the hillside over its mouth is lower than its vault (a portal mapped where the slope is thin over it, a mouth run out
 * to where the floor meets the ground: fit.js), what of the tube stands over the ground is not drawn: the hole's own
 * sides, under the ground, are all of it that shows there. (5.18t took away the collar's concrete over such a vault and
 * left the vault itself standing in the open, a grey dome through which its inside showed.)
 *
 * Per portal, the ground as drawn over the floor on a grid in the tube's own terms: rows CLIP_STEP metres apart along
 * it, from just past its mouth in until the ground stays over its vault (CLIP_CLEAR over its crown at every column for
 * CLIP_RUN rows), CLIP_ROWS at most (and no further than past its middle: the other portal's grid has the rest);
 * columns across it, metres right of the bore's middle as the tube runs (as the mesh's `ah` less its `bore` has it),
 * out past its widest, CLIP_ACROSS apart or CLIP_COLS at most. The shader reads a pixel's ground between the grid's
 * four nearest (bilinear) and leaves the pixel out where it stands over that.
 *
 * As the portals' checks: every LIFT_EVERY frames, CLIP_MS at a time, the tubes drawn in turn; a portal's grid is made
 * again only once the ground drawn under it has changed (the tiles drawn at its corners and middle, as indexed: the
 * view's detail, a tile cut again) or its tube was placed again (a new copy). Where the ground drawn there is not all
 * indexed yet (or lies too far from the camera to be), its tiles are asked for, and the grid it had stays meanwhile:
 * at first one made from the bare ground along its axis as its fit found it (axisGrid).
 */

import { TUBE_END, TUBE_POINT } from './groups.js';
import { spineOf } from './mesh.js';
import { AXIS_OUT } from './fit.js';

/* Rows: metres apart, at most so many; metres out past the mouth the first lies. Columns: metres apart at most, at most
 * so many (odd: one over the middle), metres past the tube's widest the outer ones lie. The ground stays over the
 * vault where it is CLIP_CLEAR over its crown at every column for CLIP_RUN rows. */
export const CLIP_STEP = 0.5, CLIP_ROWS = 64, CLIP_COLS = 17, CLIP_FLOATS = CLIP_ROWS * CLIP_COLS;
const CLIP_OUT = 0.5, CLIP_ACROSS = 0.75, CLIP_PAST = 0.5, CLIP_CLEAR = 1, CLIP_RUN = 3;
/* Milliseconds a run may take; metres in the places a grid is stamped by reach. */
const CLIP_MS = 2, CLIP_STAMP_IN = 12;

/**
 * Portal e's grid of the ground over the floor of a placed tube (placed.js PlacedTube): { d0 (metres in from the
 * portal of its first row: out of it negative), step, rows, c0 (metres right of the bore's middle of its first column),
 * cStep, cols, values: Float32Array (rows × cols, row by row: the ground less the floor, metres) }, or null where the
 * ground at one of its places is not known (that place handed to `missing`).
 * @param groundAt  (lon, lat) => the ground as drawn there, or null
 * @param missing   (lon, lat) => told the first place whose ground is not known, or null
 */
export function clipGrid(t, e, groundAt, missing = null) {
  const end = t.ends[e], f = t.fit[e], L = t.length;
  const spine = t.spine ??= spineOf(t, t.section.half), n = spine.length / TUBE_POINT, at = { k: e ? n - 2 : 0 };
  const W = (f.side || f.half) + CLIP_PAST;
  const cols = Math.min(CLIP_COLS, 2 * Math.ceil(W / CLIP_ACROSS) + 1), c0 = -W, cStep = (2 * W) / (cols - 1);
  const d0 = -(f.collar + CLIP_OUT), most = Math.min(CLIP_ROWS, Math.floor((L / 2 + 1 - d0) / CLIP_STEP) + 1);
  // Out of the portal: from the bore's middle at its end along its way out, the floor rising as its approach does.
  const sEnd = e ? L : 0, mouth = frameOf(spine, n, sEnd, { k: at.k }), floorEnd = t.floorAt(sEnd);
  const outX = end.dirX, outY = end.dirY, rX = e ? end.dirY : -end.dirY, rY = e ? -end.dirX : end.dirX;
  const values = new Float32Array(most * cols), top = f.crown + CLIP_CLEAR;
  let rows = 0, over = 0;
  for (let i = 0; i < most; i++) {
    const d = d0 + i * CLIP_STEP, s = e ? L - d : d;
    const floor = d < 0 ? floorEnd - f.rise * d : t.floorAt(s);
    // The row's middle and the way right there: [lon, lat, metres a degree of longitude, right east, right north].
    const q = d < 0 ? [mouth[0] - (outX * d) / mouth[2], mouth[1] - (outY * d) / 111132, mouth[2], rX, rY] : frameOf(spine, n, s, at);
    let all = true;
    for (let j = 0; j < cols; j++) {
      const c = c0 + j * cStep, lon = q[0] + (q[3] * c) / q[2], lat = q[1] + (q[4] * c) / 111132;
      const g = groundAt(lon, lat);
      if (g === null || !Number.isFinite(g)) { missing?.(lon, lat); return null; }
      values[i * cols + j] = g - floor;
      if (g - floor < top) all = false;
    }
    rows = i + 1;
    over = all && d >= 0 ? over + 1 : 0;
    if (over >= CLIP_RUN && rows >= 2) break;
  }
  if (rows < 2) return null;
  return { d0, step: CLIP_STEP, rows, c0, cStep, cols, values: rows < most ? values.slice(0, rows * cols) : values };
}

/**
 * Portal e's grid from the ground along its axis as its fit found it (placed.js: the bare ground over its middle, a
 * metre apart from AXIS_OUT out; one column, the whole width), until the ground as drawn there is known; null where
 * it has none. Ground not known stands over everything.
 */
export function axisGrid(t, e) {
  const f = t.fit[e], a = f?.axis;
  if (!a || a.length < 2) return null;
  const W = (f.side || f.half) + CLIP_PAST, rows = a.length, values = new Float32Array(rows * 2);
  for (let i = 0; i < rows; i++) values[2 * i] = values[2 * i + 1] = Number.isFinite(a[i]) ? a[i] : 1e4;
  return { d0: -AXIS_OUT, step: 1, rows, c0: -W, cStep: 2 * W, cols: 2, values, coarse: true };
}

/* The bore's middle at s along a spine (TUBE_POINT doubles a point) and the way right of it there: [lon, lat, metres a
 * degree of longitude, right east, right north] (as mesh.js middleAt). `at.k`: the piece last found, moved from. */
function frameOf(p, n, s, at) {
  let k = Math.max(0, Math.min(at.k, n - 2));
  while (k + 2 < n && p[(k + 1) * TUBE_POINT + 2] < s) k++;
  while (k > 0 && p[k * TUBE_POINT + 2] > s) k--;
  at.k = k;
  const a = k * TUBE_POINT, b = Math.min(n - 1, k + 1) * TUBE_POINT, span = p[b + 2] - p[a + 2];
  const u = span > 1e-9 ? Math.min(1, Math.max(0, (s - p[a + 2]) / span)) : 0;
  const lon = p[a] + (p[b] - p[a]) * u, lat = p[a + 1] + (p[b + 1] - p[a + 1]) * u, off = p[a + 3] + (p[b + 3] - p[a + 3]) * u;
  const m = 111320 * Math.cos((lat * Math.PI) / 180), dx = (p[b] - p[a]) * m, dy = (p[b + 1] - p[a + 1]) * 111132, l = Math.hypot(dx, dy) || 1;
  const rX = dy / l, rY = -dx / l;
  return [lon + (off * rX) / m, lat + (off * rY) / 111132, m, rX, rY];
}

/* The places a portal's grid is stamped by (the ground drawn there): its corners at the mouth and CLIP_STAMP_IN metres
 * in, and its middle half-way. */
function stampPlaces(t, e) {
  const end = t.ends[e], f = t.fit[e], L = t.length, spine = t.spine ??= spineOf(t, t.section.half), n = spine.length / TUBE_POINT;
  const W = (f.side || f.half) + CLIP_PAST, din = Math.min(CLIP_STAMP_IN, L / 2), at = { k: e ? n - 2 : 0 };
  const rX = e ? end.dirY : -end.dirY, rY = e ? -end.dirX : end.dirX;
  const place = (q, c, out = 0) => [q[0] + (end.dirX * out + rX * c) / q[2], q[1] + (end.dirY * out + rY * c) / 111132];
  const mouth = frameOf(spine, n, e ? L : 0, at), inner = frameOf(spine, n, e ? L - din : din, at), half = frameOf(spine, n, e ? L - din / 2 : din / 2, at);
  return [place(mouth, -W, f.collar), place(mouth, W, f.collar), place(inner, -W), place(inner, W), place(half, 0)];
}

export class TubeClips {
  /**
   * The tubes' grids made again where the ground drawn under them changed (into each tube's `clips`: per end a grid
   * or null).
   * @param tubes        the placed tubes drawn (placed.js PlacedTube)
   * @param drawnGround  (lon, lat) => the ground as drawn there, or null where the tile drawn there is not indexed
   * @param drawnEntry   (lon, lat) => the ground's index of the tile drawn there (terrain/ground.js), or null
   * @param wantDrawn    (lon, lat) => the tile drawn there asked to be indexed
   */
  run(tubes, { drawnGround, drawnEntry, wantDrawn }) {
    const start = performance.now(), n = tubes.length;
    for (let k = 0; k < n; k++) {
      const t = tubes[((this.next ?? 0) + k) % n];
      t.clips ??= [null, null];
      t.clipStamp ??= [null, null];
      for (let e = 0; e < 2; e++) {
        if (t.ends[e].type !== TUBE_END.PORTAL || !t.fit[e]) continue;
        // (From its fit's ground along its axis until the ground as drawn is known.)
        t.clips[e] ??= axisGrid(t, e);
        const places = (t.clipPlaces ??= [null, null])[e] ??= stampPlaces(t, e);
        const stamp = places.map(([lon, lat]) => drawnEntry(lon, lat));
        const was = t.clipStamp[e];
        if (was && was.every((x, i) => x === stamp[i])) continue;
        const grid = stamp.every(Boolean) ? clipGrid(t, e, drawnGround, wantDrawn) : null;
        if (!grid) { for (const [lon, lat] of places) wantDrawn(lon, lat); continue; }
        t.clips[e] = grid;
        t.clipStamp[e] = stamp;
      }
      if (performance.now() - start > CLIP_MS) { this.next = ((this.next ?? 0) + k + 1) % n; return; }
    }
  }
}
