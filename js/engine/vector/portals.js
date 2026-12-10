/* portals.js — what the tunnels' portals ask of the terrain under the roads (wasm/src/shape.c), as bridges.js has
 * it where roads come off decks.
 *
 * Nothing is dug into the hillside round a portal and nothing is built up in front of it (5.18u, his words on 5.18t:
 * "don't ever do ANY walls, NEVER. just put the whole in", "A tunnel is just essentially air that goes through a
 * mountain", and on the hillside round a portal staying as it is: "Yes, no cut"). Up to 5.18t the road out of a portal
 * was pinned to the tunnel's floor and its level cut carved down to it, widened to the tube's width, with a landing in
 * front and an open cutting in to where the tube started: the faces of those cuts stood round the mouth like walls.
 * Now the tube is the hole: it runs on out of its portal to where its floor meets the ground (tunnels/fit.js, its
 * `collar`), the terrain is opened along it (tunnels/cuts.js) and what of it would stand in the open is not drawn
 * (tunnels/clips.js); the road in front keeps its own level.
 *
 * What is left here, per detail tile, from the portals' floors the tunnels placed:
 *   - the road or railway out of a portal meets its floor at the tube's mouth (5.18v, his words: "make sure that rails
 *     and everything connects as it should"; on 5.17c: "base of tunnel must be base of road in front of it"): a pin
 *     there as a bridge's deck has one (the ground beyond it: eased onto the way's own height over a ramp, not met where
 *     it lies more than PIN_MOST off it, shape.c), its level ending square there (MOUTH_PIN, 5.18x's fifth fix: rounded,
 *     it dug 4 m and more into the hillside over the tube, and the lining's end followed it). The mouth is where the floor meets the ground (fit.js,
 *     5.18u), so it moves the way by the step there, a few decimetres (5.18u left 0.3 to 2.9 m at 6 of 14 portals by
 *     the Ceneri north portal); up to 5.18t a portal's pin was always met, at the portal as mapped, with square ends,
 *     and a portal mapped inside the hill had its road cut metres down to its floor;
 *   - a road's metres inside a tube (out of a portal to where its tube runs on to, and a road's stretch under another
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
 *     the same way. Both only ever raise the ground (shape.c): nothing is dug.
 */

import { PIN_FLOATS, PIN_BELOW } from './bridges.js';

/* Metres a run's end may be from a portal the tunnels placed and be it (or from its tube's walls, where it is wide). */
const SAME_PORTAL = 1;
/* The rise a metre out of a portal its way is pinned to at most, either way. */
const RISE_MOST = 0.3;
/* Floats a piece of a line of ground filled in over a tube (pieces.js): its ends (the block's units), the metres along
 * its line at each, half-width, grade, priority, line; the steepest its profile may climb and its priority (under every
 * kind's). Floats a point of such a line (fit.js fillOver): lon, lat, height, metres in, its rise. Metres beyond its
 * width a tile still lays it (shape.c's faces beside it reach about as far). */
export const FILL_FLOATS = 10;
const FILL_GRADE = 1, FILL_PRIORITY = 1, FILL_POINT = 5, FILL_MARGIN = 40;
/* Metres either side of a tube's walls' outer faces the ground filled in over it reaches. */
const FILL_PAST = 0.3;
/* Floats a stretch of a line inside a tube (the block's `inside`, pieces.js): its line, the metres along it where it
 * starts and ends. A floor pin's side (shape.c FLOOR_SIDE), and metres a crossing (fit.js) may lie off a way's line
 * and be on it. */
export const INSIDE_FLOATS = 3;
const FLOOR_PIN = 4, ON_WAY = 1.5;
/* A mouth's pin's side, either way along its line (shape.c MOUTH_SIDE). */
const MOUTH_PIN = 1.25;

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
    `${(q.outY ?? 0).toFixed(3)},${q.half.toFixed(2)},${(q.collar ?? 0).toFixed(2)},` +
    `${(q.over ?? []).map((c) => `${c.lon.toFixed(6)}/${c.lat.toFixed(6)}/${c.hold.toFixed(1)}/${c.z.toFixed(2)}`).join(';')},` +
    `${(q.side ?? 0).toFixed(2)},` +
    `${(q.fill ?? []).map((l) => `${l.points.length}:${l.points[2].toFixed(2)}:${l.points[l.points.length - 2].toFixed(1)}:${l.mouth ? 1 : 0}:${(l.half ?? 0).toFixed(2)}`).join(';')}`;
}

/**
 * What a detail tile's tunnel portals ask of the terrain, from the floors placed now (see the top): { pins:
 * Float32Array (PIN_FLOATS each: the mouths' pins, the floor pins and the fill lines' points) or null, fills:
 * Float32Array (FILL_FLOATS each: the fill lines' pieces) or null, inside: Float32Array (INSIDE_FLOATS each) or null,
 * sig: a number that changes when they do (0 none) }.
 * @param runs    the tile's tunnel runs (tunnels/runs.js), each end with its `pin` (where its line runs out of the
 *                portal: its place in the block's units, the line, the metres along it there, which way it runs out)
 *                and the ways `over` it
 * @param floors  [{ lon, lat, height, rise, outX, outY, half, collar, over, side, fill }] (tunnels.js: each placed
 *                portal, its floor and that floor's rise a metre out, its way out east and north, the tunnel's
 *                half-width there to its walls' outer faces, metres its tube runs on out of it, the ways crossing over
 *                it to hold ([{ lon, lat, hold, z }], fit.js), its walls' half-width about the bore's middle, and the
 *                ground filled in over a short tube from it (fit.js fillOver))
 * @param tile    the block's tile { z, x, y, extent, mpu (metres a unit) }: its units
 */
export function portalPinsFor(runs, floors, tile = { z: 0, x: 0, y: 0, extent: 0, mpu: 1 }) {
  if (!floors.length) return { pins: null, fills: null, inside: null, sig: 0 };
  const out = [], fills = [], inside = [], held = new Set(), inRuns = new Set(), mpu = tile.mpu || 1;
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
    const m = 111320 * Math.cos((c.lat * Math.PI) / 180);
    let way = null, s = 0, best = ON_WAY;
    for (const w of ways) {
      const p = w.points;
      for (let i = 0; i + 5 < p.length; i += 3) {
        const ax = (c.lon - p[i]) * m, ay = (c.lat - p[i + 1]) * 111132, ux = (p[i + 3] - p[i]) * m, uy = (p[i + 4] - p[i + 1]) * 111132;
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
      const pin = run.ends[e].pin;
      if (!pin) continue;
      const k = e ? run.points.length - 2 : 0, lon = run.points[k], lat = run.points[k + 1];
      const m = 111320 * Math.cos((lat * Math.PI) / 180);
      // Its portal: the nearest placed within SAME_PORTAL of it, or of the tube's walls (a line ending in a wide
      // portal beside its middle, as the other tracks into the Ceneri base tunnel's north portal, 5.17q).
      let best = null, gap = Infinity;
      for (const f of floors) {
        const d = Math.hypot((f.lon - lon) * m, (f.lat - lat) * 111132);
        if (d < gap && d <= Math.max(SAME_PORTAL, (f.half ?? 0) + SAME_PORTAL)) { gap = d; best = f; }
      }
      if (!best) continue;
      // Out of one whose tube runs on out of it (its collar: to where its floor meets the ground, or under a way
      // crossing over its mouth), the road's metres up to there are in the tube: to its mouth's line across it, from
      // wherever this line comes out of the hill (5.18x7: at the Gotthard road tunnel's north portal the second road's
      // portal lies 0.15 m further out than the first's, where the tube ends, and its level ended that much out of the
      // mouth, the hillside standing between the two roads' ends; its mouth reaches that far at least, fit.js).
      const collar = Math.max(0, best.collar ?? 0);
      const ahead = (lon - best.lon) * m * (best.outX ?? 0) + (lat - best.lat) * 111132 * (best.outY ?? 0), toMouth = Math.max(0, collar - ahead);
      if (toMouth > 0) inTube(pin.line, pin.s, pin.s + pin.dir * toMouth);
      // Its way meets the floor at the mouth (see the top): pinned there, the ground beyond it, its level ending square.
      if (Number.isFinite(best.height)) {
        const rise = Math.max(-RISE_MOST, Math.min(RISE_MOST, best.rise ?? 0)), z = pinnedRoadAt(best.height, rise, collar);
        const px = pin.x + ((best.outX ?? 0) * toMouth) / mpu, py = pin.y - ((best.outY ?? 0) * toMouth) / mpu, ps = pin.s + pin.dir * toMouth;
        out.push(px, py, ps, z, pin.dir * rise, pin.line, pin.dir * MOUTH_PIN);
        h = Math.imul(h ^ (pin.line * 31 + Math.round(ps * 2)), 16777619);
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
  // point, square at a mouth they start at (side 2 there, 3 between: shape.c); of the least priority (every way over
  // the tube keeps its own level), raising the ground only (shape.c raises_only); laid by every tile they come near (a
  // terrain tile is cut with the road tiles over it only).
  for (const f of floors) {
    for (const fill of f.fill ?? []) {
      const half = fill.half ?? (f.side ?? f.half ?? 0) + FILL_PAST;
      const c = fill.points;
      if (c.length < 2 * FILL_POINT || !(half > FILL_PAST) || !reaches(c, half + FILL_MARGIN)) continue;
      const line = 65535 - own++;
      let last = null;
      for (let k = 0; k < c.length; k += FILL_POINT) {
        const [x, y] = unitsOf(c[k], c[k + 1]);
        out.push(x, y, c[k + 3], c[k + 2], c[k + 4], line, k === 0 && fill.mouth ? 2 : 3);
        if (last) fills.push(last[0], last[1], x, y, last[2], c[k + 3], half, FILL_GRADE, FILL_PRIORITY, line);
        last = [x, y, c[k + 3]];
        h = Math.imul(h ^ Math.round(x * 7 + y * 13 + c[k + 2] * 10), 16777619);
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
