/* cut-at.mjs — js/engine/shaders/cut.wgsl in JavaScript, for the tests: whether a point lies in a piece of a tunnel's
 * bore (cuts.js: CUT_FLOATS a piece, as cutsInFrame and meetsInFrame give them); and tunnel.wgsl fsMeet's rules for what a
 * passage leaves out where others open into it, or it into them. Line by line what the shaders do: change one with the other.
 * Never loaded by the app.
 */
import fs from 'fs';
import { CUT_FLOATS, STAYS } from '../js/engine/tunnels/cuts.js';

const shader = (name) => fs.readFileSync(new URL(`../js/engine/shaders/${name}.wgsl`, import.meta.url), 'utf8');
const constsOf = (text, names) => names.map((name) => Number(new RegExp(`const ${name}\\b[^=]*= ([\\d.]+)`).exec(text)[1]));
const [ROOF_IN, STAYS_STEP] = constsOf(shader('cut'), ['ROOF_IN', 'STAYS_STEP']);
const [MEET_SNUG, MEET_TIE, MEET_HEAD, MEET_FIT, MEET_FITTING, MEET_EDGE, MEET_HAIR, MEET_LAP] =
  constsOf(shader('tunnel'), ['MEET_SNUG', 'MEET_TIE', 'MEET_HEAD', 'MEET_FIT', 'MEET_FITTING', 'MEET_EDGE', 'MEET_HAIR', 'MEET_LAP']);
const mix = (a, b, t) => a + (b - a) * t;
const staysOf = (d, k) => Math.floor(d[k * CUT_FLOATS + 19] / STAYS_STEP);

/**
 * @param d      the pieces' floats; piece `k` of them
 * @param p      the point, metres in the pieces' frame
 * @returns { h: its height over the piece's floor, over: over what it stands on there, in: whether it is within it, roof:
 *          over the top of its walls, side: metres in from them, way: the piece's, [x, y] }, or null where it does not lie
 *          along it
 */
export function cutAt(d, k, [x, y, z], { grow = 0, fit = 1, solid = false } = {}) {
  const o = k * CUT_FLOATS, f = (i) => d[o + i];
  const dx = f(4) - f(0), dy = f(5) - f(1), len = Math.max(Math.hypot(dx, dy), 1e-3), wx = dx / len, wy = dy / len;
  const along = (x - f(0)) * wx + (y - f(1)) * wy, right = (x - f(0)) * wy - (y - f(1)) * wx;
  const start = -f(22) * right, stop = len + f(23) * right;
  if (along < start - f(20) || along > stop + f(21)) return null;
  const t = Math.min(1, Math.max(0, (along - start) / Math.max(stop - start, 1e-3))), h = z - mix(f(2), f(6), t), across = Math.abs(right);
  const [top, archY, archA, archH] = [0, 1, 2, 3].map((i) => mix(f(8 + i), f(12 + i), t));
  const over = h - (across > mix(f(16), f(17), t) + grow ? f(18) : 0), half = mix(f(3), f(7), t), at = { h, over, roof: h - top, side: half - across, way: [wx, wy] };
  if (h <= top + Math.max(grow, archA > 0 ? 0 : -ROOF_IN) && across <= half + grow) return { ...at, in: true };
  const lowR = f(19) - STAYS_STEP * staysOf(d, k);
  if ((h <= top && !(solid && lowR > 0)) || archA <= 0) return { ...at, in: false };
  const ex = across / Math.max(archA * fit + grow, 0.01), ey = (h - archY) / Math.max((h < archY && lowR > 0 ? lowR : archH) * fit + grow, 0.01);
  return { ...at, in: ex * ex + ey * ey <= 1 };
}

/* tunnel.wgsl inStaying. */
function inStaying(d, x, y) {
  for (let k = 0; k * CUT_FLOATS < d.length; k++) if (staysOf(d, k) === STAYS.BORE && cutAt(d, k, [x, y, 0])?.side >= MEET_LAP) return true;
  return false;
}

/**
 * Whether a passage's mesh leaves a point of its own out (tunnel.wgsl fsMeet, givesWay, inMeets).
 * @param d      the pieces of the others in its slot (cuts.js meetsInFrame)
 * @param p      the point, metres in the pieces' frame
 * @param part   what lies there: 'floor', 'ceiling', 'lamp', 'fixture', 'wall', 'cap'
 * @param own    metres over its own floor
 * @param height the passage's
 */
export function meetsLeaveOut(d, p, part, own, height) {
  const n = d.length / CUT_FLOATS, ceiling = part === 'ceiling';
  if (ceiling || part === 'floor') {
    for (let k = 0; k < n; k++) {
      const r = staysOf(d, k) === STAYS.BORE ? cutAt(d, k, p) : null;
      if (!r || !(ceiling ? r.roof > -MEET_TIE && r.roof < 0.5 * MEET_SNUG : r.h > -MEET_SNUG && r.h < MEET_TIE)) continue;
      const edge = (ceiling ? r.roof : -r.h) > MEET_HAIR ? MEET_EDGE : MEET_LAP, [ex, ey] = r.way.map((v) => v * edge);
      if (r.side >= edge && inStaying(d, p[0] + ex, p[1] + ey) && inStaying(d, p[0] - ex, p[1] - ey)) return true;
    }
    if (!ceiling) return false;
  }
  const grow = part === 'fixture' ? MEET_FITTING : part === 'cap' ? 0 : -MEET_SNUG, hung = ceiling || part === 'lamp' || (part === 'fixture' && own > 0.5 * height);
  const lift = part === 'wall' && own > 0.5 * height ? -MEET_SNUG - (own > height - MEET_HAIR ? MEET_HAIR : 0) : 0;
  for (let k = 0; k < n; k++) {
    const up = lift + (hung && staysOf(d, k) === STAYS.MESH ? MEET_HEAD + Math.max(grow, 0) : 0), r = cutAt(d, k, [p[0], p[1], p[2] + up], { grow, fit: MEET_FIT });
    if (r?.in && r.over - Math.max(up, 0) >= 0) return true;
  }
  return false;
}

/** Whether a point lies in any of the pieces, from `under` metres under the floor up. */
export function inPieces(d, p, { under = 0.3, ...how } = {}) {
  for (let k = 0; k * CUT_FLOATS < d.length; k++) {
    const r = cutAt(d, k, p, how);
    if (r?.in && r.h >= -under) return true;
  }
  return false;
}
