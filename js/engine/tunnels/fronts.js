/*
 * engine/tunnels/fronts.js: the floor at a tunnel's portal, from the ground in front of it.
 *
 * His words on 5.17c: "base of tunnel must be base of road in front of it (nearest one)". The ground is read along the
 * way out of the portal (alongApproach), right in front (NEAR) and on beyond, and gives the floor's height there and how
 * the way rises (floorInFront). What may lie on the way: the hillside's face over a portal mapped a little inside it, a
 * wall, a pier, a spike in the terrain. (Out of tunnels.js, 5.22b.)
 */

/* Metres out of the portal the ground is read at: right in front of it, the road the floor is at, and on beyond, its
 * line. */
const NEAR = [0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4], BEYOND = [5, 7, 9, 11, 13, 15, 18, 21, 24];
export const FRONT_AT = [...NEAR, ...BEYOND];

/* Metres out the way's rise out of the portal is taken to, and metres the ground right in front may stand over the line
 * of the ground on beyond, at the portal: more, and most of it is the hillside's face. */
const RISE_REACH = 9, FACE_OVER = 1.5;

/* The steepest an approach rises: a railway's, a street's (5.17r); steps, a path or a funicular as steeply as their kind
 * does (5.22b: held to 5%, the funicular's upper portal at Lugano stood 2.8 m under its track). */
const RAIL_RISE = 0.05, ROAD_RISE = 0.15;

/**
 * The points FRONT_AT metres out along a portal's approach.
 * @param end   the portal: { lon, lat, dirX, dirY } (its own way out: east, north)
 * @param line  its approach's line from the portal out (Float64Array lon, lat, …), or null
 * @returns {Float64Array} lon, lat, …: along the line, then straight on along its last piece (with none, along the
 *   portal's own way out)
 */
export function alongApproach(end, line) {
  const m = 111320 * Math.cos((end.lat * Math.PI) / 180);
  const xs = [0], ys = [0];
  if (line) for (let i = 0; i < line.length; i += 2) { xs.push((line[i] - end.lon) * m); ys.push((line[i + 1] - end.lat) * 111132); }
  const out = new Float64Array(FRONT_AT.length * 2);
  let seg = 0, at = 0;
  FRONT_AT.forEach((d, i) => {
    while (seg + 1 < xs.length) {
      const l = Math.hypot(xs[seg + 1] - xs[seg], ys[seg + 1] - ys[seg]);
      if (at + l >= d && l > 1e-6) break;
      at += l;
      seg++;
    }
    let x, y;
    if (seg + 1 < xs.length) {
      const l = Math.hypot(xs[seg + 1] - xs[seg], ys[seg + 1] - ys[seg]), f = (d - at) / l;
      x = xs[seg] + (xs[seg + 1] - xs[seg]) * f;
      y = ys[seg] + (ys[seg + 1] - ys[seg]) * f;
    } else {
      const last = xs.length - 1;
      let dx = last ? xs[last] - xs[last - 1] : end.dirX, dy = last ? ys[last] - ys[last - 1] : end.dirY;
      const l = Math.hypot(dx, dy);
      if (l > 1e-6) { dx /= l; dy /= l; } else { dx = end.dirX; dy = end.dirY; }
      x = xs[last] + dx * (d - at);
      y = ys[last] + dy * (d - at);
    }
    out[2 * i] = end.lon + x / m;
    out[2 * i + 1] = end.lat + y / 111132;
  });
  return out;
}

/**
 * The floor at a portal: the ground right in front of it taken back to the portal at the way's rise out of it (to
 * RISE_REACH), its median; a street's or a path's by the nearest of it (nearestFloor); unless that stands on the
 * hillside's face over the line through the ground on beyond, then that line's height.
 * @param heights  the ground at FRONT_AT (metres; NaN where there is none)
 * @param rail     a railway's portal
 * @param grade    the steepest its way's kind climbs (rise a metre; 0 where that is not known)
 * @returns {{ height: number, slope: number, run: number, near: number, line: number }} the floor (NaN: no ground at
 *   all), the way's rise a metre out of the portal, its rise from the ground beyond NEAR on, and what the ground right in
 *   front and the line of that on beyond give for the floor
 */
export function floorInFront(heights, rail, grade) {
  const known = FRONT_AT.map((d, i) => [d, heights[i]]).filter(([, h]) => Number.isFinite(h));
  const near = known.filter(([d]) => d < BEYOND[0]), beyond = known.filter(([d]) => d >= BEYOND[0]), rising = known.filter(([d]) => d <= RISE_REACH);
  const steepest = Math.max(rail ? RAIL_RISE : ROAD_RISE, grade);
  const line = beyond.length >= 3 ? approachLine(beyond, steepest) : { height: beyond.length ? beyond[0][1] : NaN, slope: 0 };
  const rise = rising.length >= 3 ? approachLine(rising, steepest).slope : line.slope;
  const front = near.length >= 3 ? median(near.map(([d, h]) => h - rise * d)) : NaN;
  const onFace = Number.isFinite(line.height) && front > line.height + FACE_OVER;
  const right = rail || !Number.isFinite(front) ? front : nearestFloor(front, rise, near);
  return { height: Number.isFinite(front) && !onFace ? right : line.height, slope: onFace ? line.slope : rise, run: line.slope, near: right, line: line.height };
}

/* The line through an approach's ground (points [metres out, height]): its height at the portal and its rise a metre
 * out. Siegel's repeated median (each point's median slope to the others, the median of those; then the median height
 * left): half the points may be wrong (a pier, a wall, a spike in the terrain beside the road) where Theil and Sen's
 * median of all slopes gives way at under a third; the slope held to `steepest`. */
function approachLine(points, steepest) {
  const each = [];
  for (const [d, h] of points) {
    const slopes = points.filter(([o]) => o !== d).map(([o, g]) => (g - h) / (o - d));
    if (slopes.length) each.push(median(slopes));
  }
  const slope = Math.max(-steepest, Math.min(steepest, each.length ? median(each) : 0));
  // (5.17r) The line the way runs on, not the hillside's face over its first metres: of the heights carried back at
  // that slope the lower quarter's (by the 441 m tube's portal by Giubiasco the face fell 8 m from 6 to 15 m out;
  // the median, carried back at the 30% the face gave, stood the floor 8 m over the tracks going on).
  const back = points.map(([d, h]) => h - slope * d).sort((a, b) => a - b);
  return { height: back[Math.floor((back.length - 1) * 0.25)], slope };
}

/* The floor at a portal by the ground nearest to it (points [metres out, height]; `front`: all of it taken back at the
 * way's `rise`). A railway climbs steadily; steps start where they like (5.22b: by Bellinzona a path runs 2 m level out of
 * its underpass, then up steps: taken back at their slope, the floor lay 0.5 m under it). So where the way climbs out,
 * the floor is no lower than its lowest ground there, taken back at its own rise over the next metre (what lies nearer
 * and higher is the hillside's foot); where it falls away, no higher than its highest ground there, taken back so where
 * that is the nearest. */
function nearestFloor(front, rise, points) {
  if (!rise) return front;
  const up = rise > 0;
  let k = 0;
  for (let i = 1; i < points.length; i++) if (up ? points[i][1] < points[k][1] : points[i][1] > points[k][1]) k = i;
  let n = k;
  while (n + 1 < points.length && points[n][0] < points[k][0] + 1) n++;
  const own = n > k && (up || k === 0) ? (points[n][1] - points[k][1]) / (points[n][0] - points[k][0]) : 0;
  const floor = points[k][1] - points[k][0] * (up ? Math.max(0, Math.min(rise, own)) : Math.min(0, Math.max(rise, own)));
  return up ? Math.max(front, floor) : Math.min(front, floor);
}

/* The median of numbers (sorts them). */
function median(v) {
  v.sort((a, b) => a - b);
  const h = v.length >> 1;
  return v.length % 2 ? v[h] : 0.5 * (v[h - 1] + v[h]);
}
