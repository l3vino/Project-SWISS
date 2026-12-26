/* portals.js — what the tunnels' portals ask of the terrain under the roads (wasm/src/shape.c), as bridges.js has
 * it where roads come off decks.
 *
 * Nothing is dug into the hillside round a portal and nothing is built up in front of it (5.18u, his words on 5.18t:
 * "don't ever do ANY walls, NEVER. just put the whole in", "A tunnel is just essentially air that goes through a
 * mountain", and on the hillside round a portal staying as it is: "Yes, no cut"). Up to 5.18t the road out of a portal
 * was pinned to the tunnel's floor and its level cut carved down to it, widened to the tube's width, with a landing in
 * front and an open cutting in to where the tube started: the faces of those cuts stood round the mouth like walls.
 * Now the tube is the hole: it is built on out of its portal to where its floor meets the ground (tunnels/fit.js,
 * mouths.js), the terrain is opened along it (tunnels/cuts.js) and what of it would stand in the open is not drawn
 * (tunnels/clips.js); the road in front keeps its own level.
 *
 * What is left here, per detail tile, from the portals' floors the tunnels placed:
 *   - the road or railway out of a portal meets its floor at the tube's mouth (5.18v, his words: "make sure that rails
 *     and everything connects as it should"; on 5.17c: "base of tunnel must be base of road in front of it"): a pin there
 *     as a bridge's deck has one (the ground beyond it: eased onto the way's own height over a ramp, not met where it
 *     lies more than PIN_MOST off it, shape.c), its level ending square there (MOUTH_PIN, 5.18x's fifth fix: rounded, it
 *     dug 4 m and more into the hillside over the tube, and the lining's end followed it). The mouth is where the floor
 *     meets the ground (fit.js, 5.18u), so it moves the way by the step there, a few decimetres (5.18u left 0.3 to 2.9 m
 *     at 6 of 14 portals by the Ceneri north portal); up to 5.18t a portal's pin was always met, at the portal as mapped,
 *     with square ends, and a portal mapped inside the hill had its road cut metres down to its floor. Each way is pinned
 *     where its own line comes out of the tube (comesOut, 5.22c: up to 5.22b straight out of the portal, the pin of one
 *     that bends beside it, its level ending askew);
 *   - a road's metres inside a tube (out of a portal to where it comes out of its tube, and a road's stretch under another
 *     way built as a tunnel, runs.js `implied`): left out of its level cut (pieces.js `inside`), so the hillside over
 *     the tube stays as it is;
 *   - a way crossing over a tube by its portal held at least over the tube's top (a floor pin, side 4: shape.c; 5.18n,
 *     his words: "the terrain is messed up and roads are not really aligned": the elevation model leaves out what
 *     bridges a short tube, and a road over an underpass's mouth by the Ceneri north portal dipped 5.6 m into it);
 *   - the ground filled in over a short tube where the bare ground has none over it (tunnels/fit.js fillOver, 5.18o:
 *     over that underpass the elevation model reads the floor the whole 40 m): lines of their own at the height the
 *     tube was fitted under, of the least priority (every way over the tube keeps its own level);
 *   - the earth over a tube by its portal where it would stand out of the ground (5.18w, his words: "make it like real
 *     tunnel entrances": fit.js entranceOf), up to the slope its lining ends on and its lining and soil over it, laid
 *     the same way. Both only ever raise the ground (shape.c): nothing is dug;
 *   - the way out of a mouth kept clear (clearWay, 5.22c): the ground in front of it no higher than the way itself, laid
 *     the same way too, only ever lowering what the other rules raised there.
 */

import { PIN_FLOATS, PIN_BELOW } from './bridges.js';
import { WayOut, FRONT_AT } from '../tunnels/fronts.js';
import { BRANCH_LEAST } from '../tunnels/groups.js';

/* Metres a run's end may be from a portal the tunnels placed and be it (or from its bore's walls, where it is wide), and
 * the least its way out agrees with that portal's then (the cosine between them, both as mapped: at one place, where two
 * tunnels may meet at a corner; elsewhere in a wide one). */
const SAME_PORTAL = 1, SAME_WAY = -0.5, BESIDE_WAY = 0.5;
/* The rise a metre out of a portal its way is pinned to at most, either way (steps', 5.22c: 0.3 up to 5.22b). */
const RISE_MOST = 0.6;
/* Floats a piece of a line of ground filled in over a tube (pieces.js): its ends (the block's units), the metres along
 * its line at each, half-width, grade, priority, line; the steepest its profile may climb and its priority (under every
 * kind's). Floats a point of such a line (fit.js fillOver): lon, lat, height, metres in, its rise. Metres beyond its
 * width a tile still lays it (shape.c's faces beside it reach about as far). */
export const FILL_FLOATS = 10;
const FILL_GRADE = 1, FILL_PRIORITY = 1, FILL_POINT = 5, FILL_MARGIN = 40;
/* Metres either side of a tube's walls' outer faces the ground filled in over it reaches. */
const FILL_PAST = 0.3;
/* The way kept clear in front of a mouth (clearWay), over the earth's priority, under every kind's (shape.c
 * CLEAR_PRIORITY): metres out along it, and how far over the way the ground may stand there: a hair by the mouth, then as
 * a ramp one can walk or drive up, last as earth stands, so it is not dug far from the mouth. */
const CLEAR_PRIORITY = 2;
const CLEAR = [[0, 0.1], [1, 0.1], [2, 0.1], [3, 0.1], [5, 0.6], [8, 1.35], [10, 3.35], [12, 5.35]];
/* Metres in front of the mouth's plane its points lie at the least; metres it goes on, straight, where its way is known for
 * less (a passage that ends at a street's side, the bare ground there the pit its steps come up from). */
const AHEAD = 0.2, CLEAR_BLIND = 5;
/* It keeps off the earth over other tubes (roomFor): its level that far from where the ground has to stand higher that the
 * face up to it (CLEAR_FACE a metre, as far out as CLEAR_SIDE: shape.c) comes by CLEAR_ROOM under it. For what lies beside
 * its first CLEAR_NEAR metres it is narrower, half its width at the least (LEAST_WIDE metres); before what would take more
 * of it farther out it ends. */
const CLEAR_FACE = 4, CLEAR_SIDE = 2, CLEAR_ROOM = 0.2, CLEAR_NEAR = 3, LEAST_WIDE = 1;
/** Metres from a mouth's middle other tubes may lie for that, for a way `half` metres wide either side. */
export const clearReach = (half) => CLEAR[CLEAR.length - 1][0] + 2 * half + CLEAR_SIDE;
/* Floats a stretch of a line inside a tube (the block's `inside`, pieces.js): its line, the metres along it where it
 * starts and ends. A floor pin's side (shape.c FLOOR_SIDE), and metres a crossing (fit.js) may lie off a way's line
 * and be on it. */
export const INSIDE_FLOATS = 3;
const FLOOR_PIN = 4, ON_WAY = 1.5;
/* A mouth's pin's side, either way along its line (shape.c MOUTH_SIDE). */
const MOUTH_PIN = 1.25;
/* A way is out of a portal's tube past the mouth, or BESIDE metres past its walls: looked for every OUT_STEP metres along
 * it, OUT_PAST metres and the tube's half-width past the mouth at the most, there to OUT_NEAR (comesOut). */
const BESIDE = 0.3, OUT_STEP = 0.25, OUT_PAST = 3, OUT_NEAR = 1e-3;
const M_LAT = 111132, metresLon = (lat) => 111320 * Math.cos((lat * Math.PI) / 180);

/**
 * Whether a portal's floor lies within `metres` of a detail tile (its z, x, y, extent and metres per unit): a tile
 * whose pins it may change (vector/tiles.js setPortalFloors).
 */
export function floorNear(f, tile, metres = PORTAL_NEAR) {
  const n = 2 ** tile.z, E = tile.extent, m = metres / (tile.mpu || 1);
  if (!(E > 0)) return true;
  const x = (mercX(f.lon) * n - tile.x) * E, y = (mercY(f.lat) * n - tile.y) * E;
  return x >= -m && x < E + m && y >= -m && y < E + m;
}
export const PORTAL_NEAR = 200;

/** The height the way out of a portal is pinned to `d` metres out of it: a hair under its floor, at its rise. */
export function pinnedRoadAt(floor, rise, d) {
  return floor - PIN_BELOW + Math.max(-RISE_MOST, Math.min(RISE_MOST, rise)) * d;
}

/** A portal's floor as a string, for telling which changed (every field the pins are made from). */
export function floorKey(q) {
  return `${q.lon.toFixed(6)},${q.lat.toFixed(6)},${(q.height ?? 0).toFixed(2)},${(q.rise ?? 0).toFixed(3)},${(q.outX ?? 0).toFixed(3)},` +
    `${(q.outY ?? 0).toFixed(3)},${[q.mapX, q.mapY].map((v) => (v ?? 0).toFixed(2)).join('/')}${q.implied ? 'i' : ''},${(q.way ?? []).map((v) => v.toFixed(7)).join('/')},` +
    `${(q.over ?? []).map((c) => `${c.lon.toFixed(6)}/${c.lat.toFixed(6)}/${c.hold.toFixed(1)}/${c.z.toFixed(2)}`).join(';')},` +
    `${(q.side ?? 0).toFixed(2)},` +
    `${(q.fill ?? []).map((l) => `${l.points.length}:${l.points[2].toFixed(2)}:${l.points[l.points.length - 2].toFixed(1)}:${l.mouth ? 1 : 0}:${(l.half ?? 0).toFixed(2)}${l.clear ? clearKey(l) : ''}`).join(';')}`;
}
/* (A way kept clear by where it starts too, and every height of it.) */
const clearKey = ({ points: p, shut }) => `:${shut ? 1 : 0}:${p[0].toFixed(7)}:${p[1].toFixed(7)}:${Array.from(p.filter((_, i) => i % FILL_POINT === 2), (h) => h.toFixed(2)).join('/')}`;

/* The tube of a portal's floor from the portal as mapped out (portalPinsFor `floors`): the line of its bore's middle
 * (WayOut), and the metres along it to its mouth. */
function tubeOut({ way: p, outX = 0, outY = 0 }) {
  const x = p.length > 2 ? (p[2] - p[0]) * metresLon(p[1]) : outX, y = p.length > 2 ? (p[3] - p[1]) * M_LAT : outY, l = Math.hypot(x, y) || 1;
  const line = new WayOut({ lon: p[0], lat: p[1], dirX: x / l, dirY: y / l }, p.slice(2));
  return { line, long: line.of(p[p.length - 2], p[p.length - 1])[0] };
}

/* Where a way comes out of a tube (tubeOut) `side` metres wide to its walls either side of its bore's middle: { at: metres
 * along its own line from its end by the portal (0: it starts there in front of the mouth), past: metres past the mouth
 * there (under 0: out by the tube's side before it) }. */
function comesOut(way, { line, long }, side) {
  const seen = (d) => { const [lon, lat] = way.at(d), [out, right] = line.of(lon, lat); return { past: out - long, out: out >= long || Math.abs(right) > side + BESIDE }; };
  const most = long + side + OUT_PAST;
  let at = 0;
  while (at < most && !seen(at).out) at += OUT_STEP;
  for (let from = at - OUT_STEP; at > 0 && at - from > OUT_NEAR;) {
    const mid = (from + at) / 2;
    if (seen(mid).out) at = mid; else from = mid;
  }
  return { at, past: seen(at).past };
}

/**
 * The way out of a portal's mouth kept clear (5.22c), as a line to lay with the ground filled in (a floor's `fill`: see
 * portalPinsFor): from the mouth's middle, square with it, on along the way's own line as far as that is known (straight on
 * for CLEAR_BLIND metres at the least).
 *
 * What stands over it is other ways' doing: a street beside it metres higher, its level as wide as the stairs up from an
 * underpass; the earth over a tube beside it; a tram's line, which nothing is cut for; a road fitted to what lies over the
 * tube, along a tile's edge. In 20 towns the ground as drawn stood 1 m or more over the floor within 3 m of 91 of 974
 * mouths, the bare ground there open at most of them. So it may stand no higher there than the floor goes on out of the
 * mouth, or than the bare ground where that is higher (nothing is dug into a hillside for it).
 *
 * As wide as the bore, as far as the earth over other tubes lets it (roomFor); the way itself on all the way beside those,
 * as wide as its own level is anyway: on a bridge nothing else holds the earth off it (Luzern's motorway comes out onto
 * one over the Reuss by four mouths, each beside another tube: earth 6 to 7 m high stood on the deck in front of two).
 * @param floor   the portal's floor as portalPinsFor has it ({ way, height, rise, outX, outY, side })
 * @param way     its approach's line from the portal as mapped (fronts.js WayOut)
 * @param ground  the bare ground along that, FRONT_AT metres out (NaN where there is none)
 * @param bore    { half: the bore's half-width at the mouth, offset: its middle right of the way out, own: half the width
 *                of the way itself (0: nothing is cut for it) }
 * @param roofs   the heights the ground has to keep over other tubes round there ([lon, lat, height, …], fit.js roofNear)
 * @returns [{ points, half, mouth, clear, shut (whether it ends square, before another tube) }]: the bore's, and the way's
 *          own where that is cut short; none where its way ends right there, or turns back beside the tube
 */
export function clearWay(floor, way, ground, { half, offset, own = 0 }, roofs = []) {
  const { at, past } = comesOut(way, tubeOut(floor), floor.side), [lonM, latM] = floor.way.slice(-2), m = metresLon(latM);
  const known = FRONT_AT.map((d, i) => [d, ground[i]]).filter(([, h]) => Number.isFinite(h));
  // Its height `d` metres on.
  const heightAt = (d, over) => Math.max(pinnedRoadAt(floor.height, floor.rise, past + d), along(known, at + d) || -Infinity) + over;
  // Its points `aside` right of the bore's middle: metres east and north of the mouth, along it, and its height.
  const lineOf = (aside) => {
    const line = [{ x: floor.outY * aside, y: -floor.outX * aside, s: 0, h: heightAt(0, CLEAR[0][1]) }];
    for (const [d, over] of CLEAR) {
      if (!d || (at + d > way.long && d > CLEAR_BLIND)) continue;
      const [lon, lat, dirX, dirY] = way.at(at + d), x = (lon - lonM) * m + dirY * (offset + aside), y = (lat - latM) * M_LAT - dirX * (offset + aside);
      // (Nothing behind the mouth: its way may turn back beside the tube.)
      if (x * floor.outX + y * floor.outY < AHEAD) continue;
      const last = line[line.length - 1];
      line.push({ x, y, s: last.s + Math.hypot(x - last.x, y - last.y), h: heightAt(d, over) });
    }
    return line;
  };
  const over = [];
  for (let i = 0; i < roofs.length; i += 3) {
    const x = (roofs[i] - lonM) * m, y = (roofs[i + 1] - latM) * M_LAT;
    if (x * floor.outX + y * floor.outY >= AHEAD) over.push([x, y, roofs[i + 2]]);
  }
  // Round a middle `aside` of the bore's, `wide` metres to either side, as far as there is room; `firm`: no narrower.
  const clear = (aside, wide, firm) => {
    let line = lineOf(aside);
    const { left, right, count, shut } = roomFor(line, wide, over, firm);
    if (left < wide || right < wide) line = lineOf(aside + (right - left) / 2);
    line.length = Math.min(line.length, count);
    return { points: Float64Array.from(line.flatMap(({ x, y, s, h }) => [lonM + x / m, latM + y / M_LAT, h, s, 0])), half: (left + right) / 2, mouth: true, clear: true, shut };
  };
  const all = clear(0, half, false);
  return [all, own && (all.shut || all.half < half) ? clear(-offset, Math.min(own, half), true) : null].filter((l) => l && l.points.length > FILL_POINT);
}

/* The room a way kept clear (its `line`: { x, y, s, h } a point), `half` metres to either side, has beside and before the
 * places the ground has to stand higher at (`over`: [x, y, height]): how far it may reach left and right of its middle, how
 * many of its points it keeps, and whether it is to end square there, nothing of it round its end. A `firm` one is as wide
 * as it is, past what lies beside it: only what lies right on its middle ends it. */
function roomFor(line, half, over, firm) {
  let left = half, right = half;
  const least = Math.max(LEAST_WIDE, half);
  for (let k = 1; k < line.length; k++) {
    const a = line[k - 1], b = line[k], len = b.s - a.s, ux = (b.x - a.x) / len, uy = (b.y - a.y) / len, end = k + 1 === line.length;
    let l = left, r = right, round = false;
    for (const [x, y, h] of over) {
      const s = (x - a.x) * ux + (y - a.y) * uy, across = (x - a.x) * uy - (y - a.y) * ux, up = h - a.h - (b.h - a.h) * Math.max(0, Math.min(1, s / len));
      if (up <= 0 || s < -LEAST_WIDE) continue;
      const off = Math.min(CLEAR_SIDE, up / CLEAR_FACE) + CLEAR_ROOM;
      if (s > len + LEAST_WIDE) {
        if (end && Math.hypot(s - len, across) < half + off) round = true;
      } else if (firm) {
        if (Math.abs(across) < LEAST_WIDE) return { left, right, count: k, shut: true };
      } else if (across >= 0) r = Math.min(r, across - off);
      else l = Math.min(l, -across - off);
    }
    if (l + r < least || (b.s > CLEAR_NEAR && (l < left || r < right))) return { left, right, count: k, shut: true };
    left = l; right = r;
    if (round) return { left, right, count: k + 1, shut: true };
  }
  return { left, right, count: line.length, shut: false };
}

/* The height at `d` of [metres, height] pairs in order: straight between two, the nearest's past them (NaN of none). */
function along(pairs, d) {
  const i = pairs.findIndex(([at]) => at >= d);
  if (i <= 0) return (pairs[i] ?? pairs[pairs.length - 1])?.[1] ?? NaN;
  const [a, h] = pairs[i - 1], [b, g] = pairs[i];
  return h + ((g - h) * (d - a)) / (b - a);
}

/* The placed portal a run's end is: the nearest its line comes out of, within SAME_PORTAL of it as mapped or, in a wide
 * one, between its bore's walls (as the other tracks into the Ceneri base tunnel's north portal, 5.17q), up to
 * BRANCH_LEAST before its end or past it (groups.js: any further it has a bore of its own); null for none. It
 * runs out the way that tube does: up to 5.22b the nearest in any direction, as far off as the bore reaches from its line
 * to its farther wall, and one end in twenty in 20 towns was given another's (an underpass by Winterthur's station was
 * pinned to the floor of the road tunnel 20 m beside it, 2 m under its own; a road going on from its tunnel's portal under
 * a bridge counted as lying in that tunnel, and was not levelled there). And a road's stretch under another way that is no
 * tunnel in the data (runs.js `implied`) only ever is one of a tube made of such, a tunnel's never. */
function portalOf({ points: p, implied }, e, floors) {
  const k = e ? p.length - 2 : 0, j = e ? k - 2 : 2, lon = p[k], lat = p[k + 1], m = metresLon(lat);
  let x = (lon - p[j]) * m, y = (lat - p[j + 1]) * M_LAT, best = null, gap = Infinity;
  const l = Math.hypot(x, y) || 1;
  x /= l; y /= l;
  for (const f of floors) {
    if (f.earth || !f.implied !== !implied) continue;
    const d = Math.hypot((lon - f.lon) * m, (lat - f.lat) * M_LAT), same = x * f.mapX + y * f.mapY;
    if (d >= gap) continue;
    if (d > SAME_PORTAL) {   // (between its walls: from its bore's middle there, f.way's first point)
      const dx = (lon - f.way[0]) * m, dy = (lat - f.way[1]) * M_LAT, reach = f.side + SAME_PORTAL, along = Math.abs(dx * f.mapX + dy * f.mapY);
      if (same < BESIDE_WAY || Math.abs(dx * f.mapY - dy * f.mapX) > reach || along > Math.max(reach, BRANCH_LEAST)) continue;
    } else if (same < SAME_WAY) continue;
    gap = d; best = f;
  }
  return best;
}

/**
 * What a detail tile's tunnel portals ask of the terrain, from the floors placed now (see the top): { pins:
 * Float32Array (PIN_FLOATS each: the mouths' pins, the floor pins and the fill lines' points) or null, fills:
 * Float32Array (FILL_FLOATS each: the fill lines' pieces) or null, inside: Float32Array (INSIDE_FLOATS each) or null,
 * sig: a number that changes when they do (0 none) }.
 * @param runs    the tile's tunnel runs (tunnels/runs.js), each end with its `pin` (where its line runs out of the
 *                portal: its place in the block's units, the line, the metres along it there, which way it runs out, and
 *                the `legs` it runs on along where that line ends), its
 *                `approach` (that line on from there) and the ways `over` it
 * @param floors  [{ lon, lat, mapX, mapY, implied, way, height, rise, outX, outY, over, side, fill }] (tunnels.js: each
 *                placed portal as mapped, with the way out there (east and north) and whether its tube is made of implied
 *                runs, its bore's middle from there to its mouth ([lon, lat, …]; the mouth alone where it is the portal),
 *                its floor at the mouth and that floor's rise a metre out, the way out there, the ways crossing over it
 *                to hold ([{ lon, lat, hold, z }], fit.js), the half-width to its walls' outer faces about the bore's
 *                middle, and the ground filled in over a short tube from it (fit.js fillOver), with the way out of it kept
 *                clear (clearWay)); one that is `earth` is no portal: the ground filled in over a passage that has none
 *                (5.22c)
 * @param tile    the block's tile { z, x, y, extent, mpu (metres a unit) }: its units
 */
export function portalPinsFor(runs, floors, tile = { z: 0, x: 0, y: 0, extent: 0, mpu: 1 }) {
  if (!floors.length) return { pins: null, fills: null, inside: null, sig: 0 };
  const out = [], fills = [], inside = [], held = new Set(), inRuns = new Set(), tubes = new Map(), mpu = tile.mpu || 1;
  let h = 2166136261, own = 0;
  const n = 2 ** tile.z, E = tile.extent;
  const unitsOf = (lon, lat) => [(mercX(lon) * n - tile.x) * E, (mercY(lat) * n - tile.y) * E];
  // Whether points (FILL_POINT floats each) come within `metres` of the tile.
  const reaches = (c, metres) => {
    if (!(E > 0)) return false;
    const m = metres / mpu;
    for (let k = 0; k < c.length; k += FILL_POINT) {
      const [x, y] = unitsOf(c[k], c[k + 1]);
      if (x >= -m && x < E + m && y >= -m && y < E + m) return true;
    }
    return false;
  };
  // A way crossing over a portal's tube (fit.js: { lon, lat, hold, z }) held at least at z over `hold` metres of its
  // line either way of that point (a floor pin: shape.c): on the one of this block's ways over the portal (runs.js
  // `over`) passing within ON_WAY of it, at the metres along it there; once a way and place.
  const holdOver = (c, ways) => {
    if (!ways) return;
    const m = metresLon(c.lat);
    let way = null, s = 0, best = ON_WAY;
    for (const w of ways) {
      const p = w.points;
      for (let i = 0; i + 5 < p.length; i += 3) {
        const ax = (c.lon - p[i]) * m, ay = (c.lat - p[i + 1]) * M_LAT, ux = (p[i + 3] - p[i]) * m, uy = (p[i + 4] - p[i + 1]) * M_LAT;
        const L2 = ux * ux + uy * uy, f = L2 > 0 ? Math.max(0, Math.min(1, (ax * ux + ay * uy) / L2)) : 0;
        const d = Math.hypot(ax - ux * f, ay - uy * f);
        if (d < best) { best = d; way = w; s = p[i + 2] + (p[i + 5] - p[i + 2]) * f; }
      }
    }
    if (!way || held.has(`${way.line}|${Math.round(s * 2)}`)) return;
    held.add(`${way.line}|${Math.round(s * 2)}`);
    const [x, y] = unitsOf(c.lon, c.lat);
    out.push(x, y, s, c.z, c.hold, way.line, FLOOR_PIN);
    h = Math.imul(h ^ (way.line * 131 + Math.round(s * 2)), 16777619);
    h = Math.imul(h ^ Math.round(c.z * 10 + c.hold * 1000), 16777619);
  };
  // A stretch of a line inside a tube.
  const inTube = (line, s0, s1) => {
    inside.push(line, Math.min(s0, s1), Math.max(s0, s1));
    h = Math.imul(h ^ (line * 31 + Math.round(s0 * 2) * 7 + Math.round(s1 * 2)), 16777619);
  };
  for (const run of runs ?? []) {
    for (let e = 0; e < 2; e++) {
      const { pin, approach } = run.ends[e];
      if (!pin) continue;
      const k = e ? run.points.length - 2 : 0, lon = run.points[k], lat = run.points[k + 1], m = metresLon(lat);
      const best = portalOf(run, e, floors);
      if (!best) continue;
      // Its metres up to where it comes out are in the tube, from wherever this line comes out of the hill (5.18x7: at the
      // Gotthard road tunnel's north portal the second road's portal lies 0.15 m further out than the first's, where the
      // tube ends, and its level ended that much out of the mouth, the hillside standing between the two roads' ends; its
      // mouth reaches that far at least, fit.js).
      if (!tubes.has(best)) tubes.set(best, tubeOut(best));
      const way = new WayOut({ lon, lat, dirX: best.outX ?? 0, dirY: best.outY ?? 0 }, approach), { at, past } = comesOut(way, tubes.get(best), best.side);
      const legs = pin.legs?.length ? pin.legs.filter((leg) => !leg.from || leg.from < at) : [{ ...pin, from: 0 }], leg = legs[legs.length - 1];
      if (at > 0) legs.forEach(({ line, s, dir, from }, i) => inTube(line, s, s + dir * (Math.min(at, legs[i + 1]?.from ?? at) - from)));
      // Its way meets the floor there (see the top): pinned there, the ground beyond it, its level ending square.
      if (Number.isFinite(best.height)) {
        const rise = Math.max(-RISE_MOST, Math.min(RISE_MOST, best.rise ?? 0)), z = pinnedRoadAt(best.height, rise, past), [lonOut, latOut] = way.at(at);
        const px = pin.x + ((lonOut - lon) * m) / mpu, py = pin.y - ((latOut - lat) * M_LAT) / mpu, ps = leg.s + leg.dir * (at - leg.from);
        out.push(px, py, ps, z, leg.dir * rise, leg.line, leg.dir * MOUTH_PIN);
        h = Math.imul(h ^ (leg.line * 31 + Math.round(ps * 2)), 16777619);
        h = Math.imul(h ^ Math.round(z * 10), 16777619);
      }
      // (A road's stretch under another way with no tunnel in the data, built as one: in its tube, 5.18p.)
      if (run.implied && !inRuns.has(run)) {
        inRuns.add(run);
        const s0 = run.ends[0].pin?.s, s1 = run.ends[1].pin?.s;
        if (Number.isFinite(s0) && Number.isFinite(s1)) inTube(pin.line, s0, s1);
      }
      if (best.over) for (const c of best.over) holdOver(c, run.ends[e].over);
    }
  }
  // The ground filled in over a short tube where the bare ground has none (5.18o: tunnels/fit.js fillOver), and the
  // earth over a tube by its portal (5.18w: fit.js entranceOf, its own half-width), from its portal in: lines of their
  // own as wide as the tube to its walls' outer faces (and FILL_PAST), their ground pinned at their height at every
  // point, square at a mouth they start at and where they are shut (side 2 there, 3 between: shape.c); of the least
  // priority (every way over the tube keeps its own level), raising the ground only (shape.c raises_only); laid by every
  // tile they come near (a terrain tile is cut with the road tiles over it only). And the ways out of the mouths kept
  // clear, lowering it only (clearWay; shape.c lowers_only).
  for (const f of floors) {
    for (const fill of f.fill ?? []) {
      const half = fill.half ?? (f.side ?? 0) + FILL_PAST;
      const c = fill.points;
      if (c.length < 2 * FILL_POINT || !(half > FILL_PAST) || !reaches(c, half + FILL_MARGIN)) continue;
      const line = 65535 - own++;
      let last = null;
      h = Math.imul(h ^ Math.round(half * 100), 16777619);
      for (let k = 0; k < c.length; k += FILL_POINT) {
        const [x, y] = unitsOf(c[k], c[k + 1]), square = (k === 0 && fill.mouth) || (fill.shut && k + FILL_POINT >= c.length);
        out.push(x, y, c[k + 3], c[k + 2], c[k + 4], line, square ? 2 : 3);
        if (last) fills.push(last[0], last[1], x, y, last[2], c[k + 3], half, FILL_GRADE, fill.clear ? CLEAR_PRIORITY : FILL_PRIORITY, line);
        last = [x, y, c[k + 3]];
        h = Math.imul(h ^ (Math.round(x * 7 + y * 13 + c[k + 2] * 10) * 2 + (square ? 1 : 0)), 16777619);
      }
    }
  }
  return out.length || inside.length
    ? { pins: out.length ? Float32Array.from(out) : null, fills: fills.length ? Float32Array.from(fills) : null,
        inside: inside.length ? Float32Array.from(inside) : null, sig: (h >>> 0) || 1 }
    : { pins: null, fills: null, inside: null, sig: 0 };
}

const mercX = (lon) => (lon + 180) / 360;
const mercY = (lat) => {
  const l = (Math.max(-85.0511, Math.min(85.0511, lat)) * Math.PI) / 180;
  return 0.5 - Math.log(Math.tan(Math.PI / 4 + l / 2)) / (2 * Math.PI);
};

/** Two tiles' pins as one array (either may be null). */
export function joinPins(a, b) {
  if (!a) return b;
  if (!b) return a;
  const out = new Float32Array(a.length + b.length);
  out.set(a);
  out.set(b, a.length);
  return out;
}

export { PIN_FLOATS };
