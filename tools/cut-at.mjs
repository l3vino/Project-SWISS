/* cut-at.mjs — js/engine/shaders/cut.wgsl in JavaScript, for the tests: whether a point lies in a piece of a tunnel's
 * bore (cuts.js: CUT_FLOATS a piece, as cutsInFrame and meetsInFrame give them). Line by line what the shader does:
 * change one with the other. Never loaded by the app.
 */
import { CUT_FLOATS } from '../js/engine/tunnels/cuts.js';

const ROOF_IN = 0.05;
const mix = (a, b, t) => a + (b - a) * t;

/**
 * @param d      the pieces' floats; piece `k` of them
 * @param p      the point, metres in the pieces' frame
 * @returns { h: its height over the piece's floor, over: over what it stands on there, in: whether it is within it }, or
 *          null where it does not lie along it
 */
export function cutAt(d, k, [x, y, z], { grow = 0, fit = 1, solid = false } = {}) {
  const o = k * CUT_FLOATS, f = (i) => d[o + i];
  const dx = f(4) - f(0), dy = f(5) - f(1), len = Math.max(Math.hypot(dx, dy), 1e-3), wx = dx / len, wy = dy / len;
  const along = (x - f(0)) * wx + (y - f(1)) * wy, right = (x - f(0)) * wy - (y - f(1)) * wx;
  const start = -f(22) * right, stop = len + f(23) * right;
  if (along < start - f(20) || along > stop + f(21)) return null;
  const t = Math.min(1, Math.max(0, (along - start) / Math.max(stop - start, 1e-3))), h = z - mix(f(2), f(6), t), across = Math.abs(right);
  const [top, archY, archA, archH] = [0, 1, 2, 3].map((i) => mix(f(8 + i), f(12 + i), t));
  const over = h - (across > mix(f(16), f(17), t) + grow ? f(18) : 0);
  if (h <= top + Math.max(grow, archA > 0 ? 0 : -ROOF_IN) && across <= mix(f(3), f(7), t) + grow) return { h, over, in: true };
  const lowR = f(19) < 0 ? -1 - f(19) : f(19);
  if ((h <= top && !(solid && lowR > 0)) || archA <= 0) return { h, over, in: false };
  const ex = across / Math.max(archA * fit + grow, 0.01), ey = (h - archY) / Math.max((h < archY && lowR > 0 ? lowR : archH) * fit + grow, 0.01);
  return { h, over, in: ex * ex + ey * ey <= 1 };
}

/** Whether a point lies in any of the pieces, from `under` metres under the floor up. */
export function inPieces(d, p, { under = 0.3, ...how } = {}) {
  for (let k = 0; k * CUT_FLOATS < d.length; k++) {
    const r = cutAt(d, k, p, how);
    if (r?.in && r.h >= -under) return true;
  }
  return false;
}
