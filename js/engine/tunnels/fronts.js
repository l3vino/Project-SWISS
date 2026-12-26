/*
 * engine/tunnels/fronts.js: the way out of a tunnel's portal, and the floor there, from the ground in front of it.
 *
 * His words on 5.17c: "base of tunnel must be base of road in front of it (nearest one)". The ground is read along the
 * way out of the portal (alongApproach), right in front (NEAR) and on beyond, and gives the floor's height there and how
 * the way rises (floorInFront). What may lie on the way: the hillside's face over a portal mapped a little inside it, a
 * wall, a pier, a spike in the terrain. (Out of tunnels.js, 5.22b.)
 */

/* Metres out of the portal the ground is read at: right in front of it, the road the floor is at, and on beyond, its
 * line; and the metres of the way each of them stands for. */
const NEAR = [0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4], BEYOND = [5, 7, 9, 11, 13, 15, 18, 21, 24];
export const FRONT_AT = [...NEAR, ...BEYOND];
const FRONT_LONG = FRONT_AT.map((d, i) => ((FRONT_AT[i + 1] ?? 2 * d - FRONT_AT[i - 1]) - (FRONT_AT[i - 1] ?? 0)) / 2);

/* Metres out the way's rise out of the portal is taken to; metres its ground lies off the line it runs on at the most;
 * and metres the ground right in front may stand over that line: more, and it is the hillside's face. */
const RISE_REACH = 9, LINE_OFF = 0.3, FACE_OVER = 1.5;

/* The steepest an approach rises: a railway's, a street's (5.17r); steps, a path or a funicular as steeply as their kind
 * does (5.22b: held to 5%, the funicular's upper portal at Lugano stood 2.8 m under its track). */
const RAIL_RISE = 0.05, ROAD_RISE = 0.15;

const M_LAT = 111132;

/**
 * The line a portal's way runs on out of it (5.22c): its approach's, then straight on along its last piece; with none known
 * straight out of the portal, its own way; and in the tunnel straight back in. A place on it is given by the metres out of
 * the portal (`d`; in the tunnel less than 0).
 */
export class WayOut {
  /**
   * @param end   the portal: { lon, lat, dirX, dirY } (its own way out: east, north)
   * @param line  its approach's line from the portal out (lon, lat, …; not the portal itself), or null
   */
  constructor({ lon, lat, dirX, dirY }, line = null) {
    this.lon = lon; this.lat = lat;
    this.mLon = 111320 * Math.cos((lat * Math.PI) / 180);
    // Its pieces, the one in the tunnel first: where each starts (metres out, and east and north of the portal), its way.
    this.pieces = [{ d: 0, x: 0, y: 0, dirX, dirY }];
    let d = 0, x = 0, y = 0;
    for (let i = 0; i < (line?.length ?? 0); i += 2) {
      const toX = (line[i] - lon) * this.mLon, toY = (line[i + 1] - lat) * M_LAT, l = Math.hypot(toX - x, toY - y);
      if (!(l > 1e-3)) continue;
      this.pieces.push({ d, x, y, dirX: (toX - x) / l, dirY: (toY - y) / l });
      d += l; x = toX; y = toY;
    }
    if (this.pieces.length === 1) this.pieces.push({ ...this.pieces[0] });
    /** Metres of it its approach is known over (0: none). */
    this.long = d;
  }

  /* The piece `d` metres out. */
  #pieceAt(d) {
    let i = 0;
    if (d > 0) for (i = 1; i + 1 < this.pieces.length && this.pieces[i + 1].d < d;) i++;
    return this.pieces[i];
  }

  /** The place `d` metres out, and the way out there: [lon, lat, east, north]. */
  at(d) {
    const p = this.#pieceAt(d), l = d - p.d;
    return [this.lon + (p.x + p.dirX * l) / this.mLon, this.lat + (p.y + p.dirY * l) / M_LAT, p.dirX, p.dirY];
  }

  /** Where a place lies by it: [metres out, metres right of it as one goes out], by the nearest of it. */
  of(lon, lat) {
    const X = (lon - this.lon) * this.mLon, Y = (lat - this.lat) * M_LAT, { pieces } = this;
    let out = 0, right = 0, least = Infinity;
    pieces.forEach((p, i) => {
      const x = X - p.x, y = Y - p.y, along = x * p.dirX + y * p.dirY;
      const l = Math.max(i ? 0 : -Infinity, Math.min(i === 0 ? 0 : i + 1 < pieces.length ? pieces[i + 1].d - p.d : Infinity, along));
      const off = Math.hypot(x - p.dirX * l, y - p.dirY * l);
      if (off < least) { least = off; out = p.d + l; right = Math.sign(x * p.dirY - y * p.dirX) * off; }
    });
    return [out, right];
  }

  /** What tells it from another as far as `d` metres out. */
  keyTo(d) {
    return this.pieces.filter((p) => p.d < d).map((p) => [p.x.toFixed(2), p.y.toFixed(2), p.dirX.toFixed(3), p.dirY.toFixed(3)].join()).join(';');
  }

  /** The most it turns off the portal's own way within `d` metres, radians. */
  turned(d) {
    const [own, ...rest] = this.pieces;
    return Math.max(...rest.filter((p) => p.d < d).map((p) => Math.acos(Math.max(-1, Math.min(1, own.dirX * p.dirX + own.dirY * p.dirY)))));
  }
}

/** The points FRONT_AT metres out along a portal's approach (WayOut's `end` and `line`): lon, lat, …. */
export function alongApproach(end, line) {
  const way = new WayOut(end, line);
  return Float64Array.from(FRONT_AT.flatMap((d) => way.at(d).slice(0, 2)));
}

/**
 * The floor at a portal: the ground right in front of it taken back to the portal at the way's rise out of it (to
 * RISE_REACH), its median; a street's or a path's by the nearest of it (nearestFloor); unless that stands on the
 * hillside's face over the line the way runs on (wayLine), then that line's height.
 * @param heights  the ground at FRONT_AT (metres; NaN where there is none)
 * @param rail     a railway's portal
 * @param grade    the steepest its way's kind climbs (rise a metre; 0 where that is not known)
 * @returns {{ height: number, slope: number, run: number, near: number, line: number }} the floor (NaN: no ground at
 *   all), the way's rise a metre out of the portal, its rise from the ground beyond NEAR on, and what the ground right in
 *   front and the line the way runs on give for the floor
 */
export function floorInFront(heights, rail, grade) {
  const known = FRONT_AT.map((d, i) => [d, heights[i], FRONT_LONG[i]]).filter(([, h]) => Number.isFinite(h));
  const near = known.filter(([d]) => d < BEYOND[0]), beyond = known.filter(([d]) => d >= BEYOND[0]), rising = known.filter(([d]) => d <= RISE_REACH);
  const held = rail ? RAIL_RISE : ROAD_RISE, steepest = Math.max(held, grade);
  const run = beyond.length >= 3 ? riseOf(beyond, steepest) : 0, rise = rising.length >= 3 ? riseOf(rising, steepest) : run;
  const front = near.length >= 3 ? median(near.map(([d, h]) => h - rise * d)) : NaN;
  const right = rail || !Number.isFinite(front) ? front : nearestFloor(front, rise, near);
  let line = wayLine(known, steepest);
  // (A way that climbs away from the portal lies lower there than right in front of it with no hillside about. And what
  // steps or a path do behind such a face is not known: their line there is a street's.)
  const onFace = right > line.height + Math.max(0, line.slope) * RISE_REACH + FACE_OVER;
  if (onFace && !rail) line = wayLine(known, held);
  return { height: Number.isFinite(right) && !onFace ? right : line.height, slope: onFace ? line.slope : rise, run, near: right, line: line.height };
}

/* The line an approach runs on: the one most metres of its ground (points [metres out, height, metres it stands for]) lie
 * on within LINE_OFF, no steeper than `steepest`: its height at the portal and its rise a metre out. What lies off it has
 * no say: the hillside's face over a portal mapped a little inside it (5.17r: by Giubiasco it fell 8 m from 6 to 15 m
 * out), a wall, a bank further on, a street crossing lower down. (Up to 5.22b the ground beyond NEAR carried back at its
 * median slope, the lower quarter of it: a bank 13 m out had Lausanne's metro 3 to 5 m under its tracks, a wall there a
 * street in Bern 5 m under itself; 40 of 1,327 portals in 20 towns stood 0.3 to 6 m off.) */
function wayLine(points, steepest) {
  if (points.length < 3) return { height: points.length ? points[0][1] : NaN, slope: 0 };
  const onIt = ([d, h], slope) => points.filter(([o, g]) => Math.abs(g - h - slope * (o - d)) <= LINE_OFF);
  let best = null;
  for (const p of points) {
    for (const q of points) {
      if (p === q) continue;
      const slope = Math.max(-steepest, Math.min(steepest, (q[1] - p[1]) / (q[0] - p[0]))), on = onIt(p, slope);
      const long = on.reduce((sum, o) => sum + o[2], 0), off = on.reduce((sum, o) => sum + o[2] * Math.abs(o[1] - p[1] - slope * (o[0] - p[0])), 0);
      if (!best || long > best.long + 1e-9 || (long > best.long - 1e-9 && off < best.off)) best = { long, off, slope, on };
    }
  }
  return { height: median(best.on.map(([d, h]) => h - best.slope * d)), slope: best.slope };
}

/* The rise a metre out of an approach's ground (points [metres out, height, …]), held to `steepest`. Siegel's repeated
 * median (each point's median slope to the others, the median of those): half the points may be wrong (a pier, a wall, a
 * spike in the terrain beside the road) where Theil and Sen's median of all slopes gives way at under a third. */
function riseOf(points, steepest) {
  const each = points.map(([d, h]) => median(points.filter(([o]) => o !== d).map(([o, g]) => (g - h) / (o - d))));
  return Math.max(-steepest, Math.min(steepest, median(each)));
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
