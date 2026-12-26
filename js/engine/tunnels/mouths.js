/*
 * engine/tunnels/mouths.js: a fitted tube as it is built, from mouth to mouth (5.22c).
 *
 * A tunnel's portal is mapped where its line goes under the ground. Where that lies inside the hillside, its floor comes
 * out of the ground further out (fit.js: an end's `collar`, AXIS_OUT metres at the most), and the road, path or track may
 * bend on its way there. Up to 5.22b the tube ran straight on out of its portal, and where its way bends its mouth lay
 * beside it, in the hillside. Now the tube itself is made longer, along the ways out it was fitted along (`outs`), its
 * floor going on as its approach climbs, and has the line it is built along (line.js). What comes after (its mesh, the cut
 * along it, what is drawn of its ends, the bodies' room, the pins of the ways running into it) has a tube that starts at
 * its mouths, as any other.
 */

import { TUBE_POINT, LINE_FLOATS } from './groups.js';
import { builtLine, middleAt } from './line.js';
import { WayOut } from './fronts.js';
import { AXIS_OUT, axisAt, openingOf } from './fit.js';

/* A mouth no further out of its portal than this is the portal. */
const OUT_LEAST = 0.01;
/* Metres apart at the most its points are from such a mouth to BEND_IN metres in past the portal (twice its half-width where
 * that is more): its line may bend there as its way does. */
const FINE = 0.5, BEND_IN = 6;

const M_LAT = 111132, metresLon = (lat) => 111320 * Math.cos((lat * Math.PI) / 180);

/**
 * A fitted tube from mouth to mouth.
 * @param tube    the tube as it was fitted, from portal to portal as mapped (groups.js; or a passage's: passage-tubes.js)
 * @param fit     fitTube's or fitPassage's answer for it, with room for it
 * @param walked  whether it is a walk tunnel (line.js)
 * @returns { tube (longer by as much as its mouths lie out of its portals, along the line it is built along), fit (the same
 *          along that one; its portals' ends with `out` for `collar`, the metres their mouths lie out of the portals, and
 *          `way`, the bore's middle from there to the mouth: [lon, lat, …], the mouth alone where it is the portal), before
 *          (metres it is longer by at its first end) }
 */
export function toMouths({ outs: _, ...tube }, fit, walked = false) {
  const outs = fit.ends.map((f) => (f?.collar > OUT_LEAST ? f.collar : 0)), L = tube.length;
  const same = !(outs[0] || outs[1]), long = same ? { ...tube } : longer(tube, fit, outs);
  long.points = builtLine(long.points, fit.section, walked);
  long.ends = tube.ends.map((end, e) => endOf(end, long.points, e));
  const ground = fit.ends.map((f, e) => groundOut(f, fit.floorAt, e ? L : 0));
  // Its floor: out of a portal it goes on at its approach's rise.
  const rises = fit.ends.map((f) => f?.rise ?? 0), floorAt = same ? fit.floorAt : (s) => {
    const x = Math.min(long.length, Math.max(0, s)) - outs[0];
    return x < 0 ? fit.floorAt(0) - rises[0] * x : x > L ? fit.floorAt(L) + rises[1] * (x - L) : fit.floorAt(x);
  };
  const ends = fit.ends.map((f, e) => f && endFrom(f, outs[e], long, e, fit.section));
  if (same) return { tube: long, fit: { ...fit, ends }, before: 0 };
  const overAt = (s) => (s < outs[0] ? ground[0](outs[0] - s) : ground[1](s - outs[0] - L));
  if (long.floors) {
    long.floors = long.floors.map((_, k) => floorAt(long.points[k * TUBE_POINT + 2]));
    long.over = long.over.map((g, k) => { const s = long.points[k * TUBE_POINT + 2]; return s < outs[0] || s > outs[0] + L ? overAt(s) : g; });
  }
  return { tube: long, fit: { ...fit, floorAt, floor: fit.floor && floorFrom(fit.floor, outs, L, floorAt, overAt), ends }, before: outs[0] };
}

/* A tube's end where the line it is built along ends, facing as that does there. */
function endOf({ past: _, beside: __, ...end }, p, e) {
  const last = p.length - TUBE_POINT, o = e ? last : 0, q = e ? last - TUBE_POINT : TUBE_POINT;
  const x = (p[o] - p[q]) * metresLon(p[o + 1]), y = (p[o + 1] - p[q + 1]) * M_LAT, l = Math.hypot(x, y) || 1;
  return { ...end, lon: p[o], lat: p[o + 1], dirX: x / l, dirY: y / l };
}

/* A tube with its line gone on by `outs` metres at each end along its way out there (fit.js: the fit's `outs`): its points
 * FINE apart at the most there and by that portal, its bore and its lines as they are at it. */
function longer(tube, fit, outs) {
  const ways = tube.ends.map((end, e) => fit.outs?.[e] ?? new WayOut(end));
  for (const e of [0, 1]) if (outs[e]) tube = finer(tube, e, Math.max(BEND_IN, 2 * fit.section.half));
  const p = tube.points, n = p.length / TUBE_POINT, L = tube.length;
  // Metres out of each portal of its new points, from the mouth in.
  const far = outs.map((out, e) => {
    const own = e ? L - p[(n - 2) * TUBE_POINT + 2] : p[TUBE_POINT + 2], m = out ? Math.max(1, Math.ceil(out / own - 1e-6)) : 0;
    return Array.from({ length: m }, (_, i) => out * (1 - i / m));
  });
  const a = far[0].length, b = a + n, count = b + far[1].length;
  const spread = (from, width) => {
    const to = new from.constructor(count * width);
    to.set(from, a * width);
    for (let k = 0; k < count; k++) if (k < a || k >= b) to.set(from.subarray(k < a ? 0 : (n - 1) * width, k < a ? width : n * width), k * width);
    return to;
  };
  const points = spread(p, TUBE_POINT);
  for (let k = 0; k < count; k++) {
    const o = k * TUBE_POINT, e = k < a ? 0 : k >= b ? 1 : -1;
    if (e < 0) { points[o + 2] += outs[0]; continue; }
    const d = far[e][e ? count - 1 - k : k];
    [points[o], points[o + 1]] = ways[e].at(d);
    points[o + 2] = e ? outs[0] + L + d : outs[0] - d;
  }
  return { ...tube, points, length: outs[0] + L + outs[1], ...perSample(tube, spread) };
}

/* What else a tube has at each of its points, made by `make` (from, how many of them a point) for one with others: its
 * lines, and a passage's floor and the ground over it. */
function perSample(tube, make) {
  return { ...(tube.lines && { lines: make(tube.lines, LINE_FLOATS) }), ...(tube.floors && { floors: make(tube.floors, 1), over: make(tube.over, 1) }) };
}

/* A tube with more points on its line within `reach` metres of its end e, FINE apart at the most, each with the bore and the
 * lines of the nearer of its own two either side. */
function finer(tube, e, reach) {
  const p = tube.points, n = p.length / TUBE_POINT, places = [];
  for (let k = 0; k < n; k++) {
    places.push([k, 0]);
    if (k + 1 === n) break;
    const from = p[k * TUBE_POINT + 2], to = p[(k + 1) * TUBE_POINT + 2];
    const parts = (e ? tube.length - to : from) < reach ? Math.ceil((to - from) / FINE - 1e-6) : 1;
    for (let i = 1; i < parts; i++) places.push([k, i / parts]);
  }
  // (Its first `between` numbers of a point lie between those either side, as its place does.)
  const at = (between) => (from, width) => {
    const to = new from.constructor(places.length * width);
    places.forEach(([k, f], i) => {
      for (let j = 0; j < width; j++) {
        const u = from[k * width + j], v = f ? from[(k + 1) * width + j] : u;
        to[i * width + j] = j < between ? u + (v - u) * f : f < 0.5 ? u : v;
      }
    });
    return to;
  };
  return { ...tube, points: at(3)(p, TUBE_POINT), ...perSample(tube, (from, width) => at(width === 1 ? 1 : 0)(from, width)) };
}

/* The ground `d` metres out of a portal along the way the tube was fitted along (its end's `axis`: over its floor there), as
 * a function of d; NaN where it is not known. */
function groundOut(f, floorAt, s) {
  return (d) => (f?.axis ? between(f.axis, AXIS_OUT - d) + floorAt(s) + f.rise * d : NaN);
}

/* A list's value at place x, between its two nearest (its first or last past them). */
function between(list, x) {
  const at = Math.min(list.length - 1, Math.max(0, x)), i = Math.min(list.length - 2, Math.floor(at));
  return list[i] + (list[i + 1] - list[i]) * (at - i);
}

/* An end's fit as the longer tube's: `c` metres further out than its portal (0: its mouth is its portal). */
function endFrom({ collar: _, ...f }, c, tube, e, section) {
  if (f.top) return { ...f, out: 0 };
  const line = tube.points, n = line.length / TUBE_POINT, at = (d) => middleAt(line, e ? tube.length - d : d), way = c ? at(c) : [];
  for (let i = n - 1; c && i > 0; i--) {
    const s = line[(e ? n - 1 - i : i) * TUBE_POINT + 2], d = e ? tube.length - s : s;
    if (d < c - 1e-3) way.push(...at(d));
  }
  way.push(...at(0));
  if (!c) return { ...f, out: 0, way };
  const { bevel, slope, axis, fill, opening } = f;
  return { ...f, out: c, way, face: f.face + c, ...(f.covered >= 0 && { covered: f.covered + c }),
    bevel: bevel && { a: bevel.a - bevel.b * c, b: bevel.b, from: bevel.from + c },
    ...(slope && { slope: { ...slope, from: slope.from + c, at: slope.at + c } }),
    axis: axis && Float32Array.from({ length: Math.min(axis.length + Math.floor(c), 2 * AXIS_OUT + 1) }, (_, i) => between(axis, i - c)),
    fill: fill && fill.map((line) => ({ ...line, points: fillFrom(line.points, c, tube, e) })),
    opening: openingOf(tube, e, line, section, { covered: opening.covered + c, face: opening.face + c, rise: f.rise }) };
}

/* A line of ground filled in over a tube (fit.js fillOver: lon, lat, height, metres in, rise a point), along the longer
 * one. */
function fillFrom(points, c, tube, e) {
  const out = Float64Array.from(points);
  for (let k = 0; k < out.length; k += 5) { out[k + 3] += c; [out[k], out[k + 1]] = axisAt(tube, e, out[k + 3]); }
  return out;
}

/* A tube's floor by its samples (fit.js: `floor`) along the longer one: a sample a metre out of each portal, and one at each
 * mouth. */
function floorFrom(floor, outs, L, floorAt, overAt) {
  const far = outs.map((out) => (out ? [out, ...Array.from({ length: Math.ceil(out) - 1 }, (_, i) => Math.ceil(out) - 1 - i)] : []));
  const ss = [...far[0].map((d) => outs[0] - d), ...Array.from(floor.ss, (s) => s + outs[0]), ...far[1].map((d) => outs[0] + L + d).reverse()];
  const a = far[0].length, n = floor.ss.length, own = (list, k) => list[Math.min(n - 1, Math.max(0, k - a))], added = (k) => k < a || k >= a + n;
  return { ...floor, ss: Float64Array.from(ss), zs: Float64Array.from(ss, (s, k) => (added(k) ? floorAt(s) : own(floor.zs, k))),
    gs: Float64Array.from(ss, (s, k) => (added(k) ? overAt(s) : own(floor.gs, k))), crowns: Float64Array.from(ss, (_, k) => own(floor.crowns, k)) };
}
