/*
 * engine/tunnels/line.js: the one line a tube is built along (5.22c).
 *
 * groups.js finds a tube's line on the map: from node to node, with a kink where two pieces meet and a corner where a way
 * turns one. Built just so, a bore's inner wall would run back over itself wherever its line turns tighter than the bore is
 * wide. So the line is made ready once, as the tube is built (mouths.js), and everything goes by it from there on: the mesh,
 * the cut through the ground, the grids of the ends, the room bodies walk in, the pins of the ways that run into it. (Up to
 * 5.22b2 the mesh smoothed the line for itself, and bodies went by the one found: 210 of 729 tubes in 20 towns were drawn 0.2
 * to 2.3 m beside where one walked in them.)
 *   - A road's or a railway's line is smoothed: its kinks are rounded over SMOOTH_LEAST metres either side or more.
 *   - A walk tunnel's stays as mapped: an underpass has straight walls and corners.
 *   - Where a wall would still run back over itself, the line gives way as a stiff wire does: the bend in towards the line
 *     between its neighbours, those out of it. A corner is rounded just enough, and the two legs of a hairpin come as far
 *     apart as the bore is wide. The ends stay where they are.
 */

import { TUBE_POINT } from './groups.js';
import { boreWide } from './mesh.js';

/* Metres a road's or a railway's line is smoothed over either side of a place at the least. */
const SMOOTH_LEAST = 8;
/* A line bends round no less than TIGHTEST times what its inner wall lies off it (SLACK times tighter is let be),
 * looked for in GOES goes at the most: a hairpin with legs shorter than its bore is wide has no room for it. SPACING:
 * how much of the way back to where it lay between its neighbours each point is moved along the line a go. */
const TIGHTEST = 1.1, SLACK = 1.02, GOES = 300, SPACING = 0.2;

const M_LAT = 111132, metresLon = (lat) => 111320 * Math.cos((lat * Math.PI) / 180);

/**
 * The line a tube is built along.
 * @param points   its line as found (TUBE_POINT doubles a point: groups.js)
 * @param section  its cross-section (sections.js: `half`, `low`)
 * @param walked   whether it is a walk tunnel
 * @returns as `points`, each of them moved aside to where it is built
 */
export function builtLine(points, { half, low = null }, walked = false) {
  const line = walked ? Float64Array.from(points) : smoothed(points, half);
  giveWay(line, half, low);
  return line;
}

/** The bore's middle `s` metres along a line: [lon, lat], its own offset right of the line. */
export function middleAt(line, s) {
  const last = line.length - TUBE_POINT;
  let a = 0;
  while (a + TUBE_POINT < last && line[a + TUBE_POINT + 2] < s) a += TUBE_POINT;
  const b = Math.min(last, a + TUBE_POINT), span = line[b + 2] - line[a + 2], t = span > 1e-9 ? Math.min(1, Math.max(0, (s - line[a + 2]) / span)) : 0;
  const lon = line[a] + (line[b] - line[a]) * t, lat = line[a + 1] + (line[b + 1] - line[a + 1]) * t, off = line[a + 3] + (line[b + 3] - line[a + 3]) * t;
  const m = metresLon(lat), dx = (line[b] - line[a]) * m, dy = (line[b + 1] - line[a + 1]) * M_LAT, l = Math.hypot(dx, dy) || 1;
  return [lon + (off * dy) / l / m, lat - (off * dx) / l / M_LAT];
}

/* A line smoothed over a stretch as long as its bore is wide there and at least SMOOTH_LEAST (a tent either side), narrower
 * towards its ends, which stay. By the metres between its points, however they lie. */
function smoothed(points, half) {
  const n = points.length / TUBE_POINT, out = Float64Array.from(points);
  if (n < 3) return out;
  const at = (k) => points[k * TUBE_POINT + 2], from = at(0), to = at(n - 1), first = at(1) - from, last = to - at(n - 2);
  const step = Math.max(0.1, (to - from) / (n - 1));
  for (let k = 1; k + 1 < n; k++) {
    const o = k * TUBE_POINT, s = at(k), reach = Math.max(SMOOTH_LEAST, 1.5 * (half + points[o + 4]) + Math.abs(points[o + 3]));
    // The tent: as wide either side as to the nearer end at the most (which has the last weight in it), a point in it
    // weighing as it lies near and as long as the line is that it stands for.
    const wide = Math.min((Math.round(reach / step) + 1) * step, s - from + first, to - s + last);
    let sw = 0, sx = 0, sy = 0, ss = 0;
    const add = (j) => {
      const w = (wide - Math.abs(at(j) - s)) * (j === 0 ? first : j === n - 1 ? last : (at(j + 1) - at(j - 1)) / 2), q = j * TUBE_POINT;
      if (!(w > 0)) return false;
      sw += w; sx += w * points[q]; sy += w * points[q + 1]; ss += w * at(j);
      return true;
    };
    add(k);
    for (let j = k - 1; j >= 0 && add(j);) j--;
    for (let j = k + 1; j < n && add(j);) j++;
    // (Their middle lies a little off along the line where they do not lie evenly: taken back along it.)
    const a = o - TUBE_POINT, b = o + TUBE_POINT, back = (s - ss / sw) / Math.max(1e-9, points[b + 2] - points[a + 2]);
    out[o] = sx / sw + (points[b] - points[a]) * back; out[o + 1] = sy / sw + (points[b + 1] - points[a + 1]) * back;
  }
  return out;
}

/* A line's points moved, where it bends tighter than its inner wall allows, till it does not (the top; TIGHTEST). */
function giveWay(line, half, low) {
  const n = line.length / TUBE_POINT;
  if (n < 3) return;
  // In metres from its first point, with what its walls lie off it to the left and to the right.
  const m = metresLon(line[1]), x = new Float64Array(n), y = new Float64Array(n), left = new Float64Array(n), right = new Float64Array(n);
  for (let k = 0, o = 0; k < n; k++, o += TUBE_POINT) {
    const wide = half * boreWide(half, line[o + 4], low);
    x[k] = (line[o] - line[0]) * m; y[k] = (line[o + 1] - line[1]) * M_LAT;
    left[k] = wide - line[o + 3]; right[k] = wide + line[o + 3];
  }
  const moved = new Uint8Array(n);
  const move = (k, dx, dy) => { x[k] += dx; y[k] += dy; moved[k] = 1; };
  // Each go only where the last one moved something.
  for (let go = 0, from = 1, to = n - 2; go < GOES && from <= to; go++) {
    let first = n, last = 0;
    // (Along it and back by turns: neither leg of a hairpin leads.)
    for (let i = from; i <= to; i++) {
      const k = go % 2 ? from + to - i : i, ax = x[k] - x[k - 1], ay = y[k] - y[k - 1], bx = x[k + 1] - x[k], by = y[k + 1] - y[k];
      const la = Math.hypot(ax, ay), lb = Math.hypot(bx, by), turn = Math.atan2(ax * by - ay * bx, ax * bx + ay * by);
      const most = (la + lb) / 2 / (TIGHTEST * (turn > 0 ? left[k] : right[k]));
      if (!(Math.abs(turn) > SLACK * most)) continue;
      // What it bends too much, taken out of it and shared with its neighbours, which go the other way (not an end).
      const v = lb / (la + lb), u = 1 - v, before = k > 1, after = k + 2 < n;
      const share = (1 - most / Math.abs(turn)) / (1 + (before ? v * v : 0) + (after ? u * u : 0));
      const dx = (x[k - 1] * v + x[k + 1] * u - x[k]) * share, dy = (y[k - 1] * v + y[k + 1] * u - y[k]) * share;
      move(k, dx, dy);
      if (before) move(k - 1, -v * dx, -v * dy);
      if (after) move(k + 1, -u * dx, -u * dy);
      first = Math.min(first, k - 2); last = Math.max(last, k + 2);
    }
    from = Math.max(1, first); to = Math.min(n - 2, last);
    // Its points back towards where they lay between their neighbours, along it: they crowd in a corner otherwise.
    for (let k = from, o = from * TUBE_POINT + 2; k <= to; k++, o += TUBE_POINT) {
      const la = Math.hypot(x[k] - x[k - 1], y[k] - y[k - 1]), lb = Math.hypot(x[k + 1] - x[k], y[k + 1] - y[k]);
      const off = ((la + lb) * (line[o] - line[o - TUBE_POINT])) / (line[o + TUBE_POINT] - line[o - TUBE_POINT]) - la;
      const cx = x[k + 1] - x[k - 1], cy = y[k + 1] - y[k - 1], by = (SPACING * off) / (Math.hypot(cx, cy) || 1);
      move(k, cx * by, cy * by);
    }
  }
  for (let k = 1, o = TUBE_POINT; k + 1 < n; k++, o += TUBE_POINT) if (moved[k]) { line[o] = line[0] + x[k] / m; line[o + 1] = line[1] + y[k] / M_LAT; }
}
