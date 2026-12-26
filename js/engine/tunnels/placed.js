/* placed.js — the tubes as placed, as the render thread keeps them for the bodies (5.19a).
 *
 * The tunnels are worked out on their own thread (workers/tunnels.js runs engine/tunnels/tunnels.js). Each tube
 * placed comes back with its mesh and a compact copy of what touching it needs (placedCopy, made there): its line,
 * its ends, its section and its floor sampled every FLOOR_STEP metres. Physics asks about it
 * every step (TubeQuery: inside a tunnel the floor is the tube's, its walls and vault hold the body in; controllers/),
 * and the portals' checks against the ground as drawn look at it every few frames (portal-checks.js); neither waits on
 * the tunnels' thread, and nothing here makes garbage per question.
 */

import { TUBE_END, TUBE_POINT, widestExtra } from './groups.js';
import { placeFrom } from './trace.js';
import { CUT_PAST } from './cuts.js';
import { openAt, groundOver } from './clips.js';
import { vaultUp, clearanceFor, WALKS } from './sections.js';
import { walkwayAt } from './mesh.js';

/* Metres between the floor's samples (a long tube's at most FLOOR_MOST of them; linear between: a dip under a crossing
 * tube is tens of metres long, so the error is well under a millimetre), and between a walked one's, whose stairs start
 * from one place to the next (within 4 cm). */
export const FLOOR_STEP = 1;
const STAIRS_STEP = 0.25;
const FLOOR_MOST = 65536;
/* Metres inside a bore's walls the nearest place inside it is (boreNear). */
const BORE_HOLD_IN = 0.8;
/* Metres under a tube's floor, and over its vault, a body in it may be pushed in a step and still be in it (boreAt); under
 * its floor the feet of one standing in front of it may be (a step's height and some: in its room, roomAt, mouthOn). */
const BORE_DEEP = 2, BORE_OVER = 0.5, FLOOR_STEP_UP = 0.6;
/* Metres over the feet a room is a body's to stand in (boreAt). */
const STAND = 1.5;
/* mouthOn: metres round a portal a move is looked at; the places along it looked at for where the tube stands open behind its
 * mouth, metres apart, and so many at most; metres in front of the mouth the ground is asked for. */
const MOUTH_ROUND = 48, OPEN_STEP = 0.25, OPEN_STEPS = 64, MOUTH_FRONT = 0.3;
/* Where a passage is open to the sky (skyOver): metres over the ground beside it, as its grid has it, that feet still
 * count as down in it; within RIM metres under it they step over its edge, its walls hold them only from there down. */
const SKY_OVER = 0.1, RIM = 0.4;
/* Metres from a tube's end along it that count as its end (locate). */
const AT_END = 1e-6;
/* Pieces of a tube's spine either side of the one a body was last by among which it is looked for first (pieceBy). */
const PIECES_ROUND = 24;
const M_LAT = 111132, metresLon = (lat) => 111320 * Math.cos((lat * Math.PI) / 180);

/* Where along a tube it is roofed over, for its light: from each of its mouths in; from where a passage's stairs or
 * ramp up at the ground run in under it (fit.js: `open`); ±1e9 at an end the tube goes on at, or closed. Open all
 * along: nowhere, about its middle. */
function roofedSpan(ends, length) {
  const from = ends[0] ? ends[0].open ?? 0 : -1e9, to = ends[1] ? length - (ends[1].open ?? 0) : 1e9;
  return from < to ? [from, to] : [length / 2 + 0.1, length / 2 - 0.1];
}

/**
 * The copy of a placed tube sent with its mesh (plain data and typed arrays, cloned once).
 * @param r         the tube's record (tunnels.js): its tube, signature, fit, section and floor
 * @param box       the box round its mesh, degrees [west, south, east, north]
 * @param portals   per end, what the portals' checks need: { key, lift, tries } or null (not a portal)
 * @param ceiling   where its ventilation ceiling runs, metres along [from, to] (sections.js ceilingSpan), or null (none)
 * @param road      whether it is a road tunnel (sections.js LOOK.ROAD: it starts where its hillside does, clips.js frontOf)
 */
export function placedCopy(r, box, portals, ceiling = null, road = false) {
  const t = r.tube, L = t.length, count = Math.min(FLOOR_MOST, Math.max(2, Math.ceil(L / (WALKS.has(r.kind?.id) ? STAIRS_STEP : FLOOR_STEP)) + 1));
  const step = L / (count - 1), floor = new Float32Array(count);
  for (let i = 0; i < count; i++) floor[i] = r.floorAt(Math.min(L, i * step));
  const s = r.section, ends = r.fit?.ends ?? [null, null];
  return {
    key: t.key, family: t.family, length: L, sig: r.sig, box, road,
    points: Float64Array.from(t.points),
    ends: t.ends.map((e) => ({ type: e.type, lon: e.lon, lat: e.lat, dirX: e.dirX, dirY: e.dirY })),
    // Per portal: the floor's rise out of its mouth, its outline there (the walls' half-width, the widest, the crown),
    // whether a way crosses over it (fit.js crossingsOver), the ground over
    // the floor along its axis as the fit found it (clips.js, till the ground as drawn is known there), the plane its
    // lining ends on (5.18w: fit.js entranceOf, { a, b }: a + b d over the floor d metres in) or null, whether its way
    // goes on as a bridge. Per end up at the ground (`top`, 5.22c) the same, and its walls' half-width at its widest.
    fit: ends.map((f) => f && {
      ...(f.top ? { top: true, wide: s.half + widestExtra(t.points) } : null),
      rise: f.rise ?? 0, half: f.outline?.half ?? 0, crown: f.outline?.crown ?? 0,
      side: f.outline ? (f.outline.lowR > 0 ? f.outline.archA : f.outline.half) : 0, crossed: Boolean(f.over?.length),
      axis: f.axis ?? null, bevel: f.bevel ?? null, deck: f.deck === true }),
    collarWidth: r.fit?.collarWidth ?? 0,
    // Metres along it is roofed over, from and to.
    roofed: roofedSpan(ends, L),
    // (The headroom its kind needs and its cross-section's points, and whether its walkways give way where the bore is
    // stretched, a railway's: its lining's end round its mouths, clips.js.)
    clear: clearanceFor(t, r.kind),
    section: { half: s.half, spring: s.spring, ceiling: s.ceiling ?? 0, ceilingRuns: ceiling, kerb: s.kerb ?? 0, walkway: s.walkway ?? 0, rail: s.rail === true,
      low: { top: s.low.top, half: s.low.half, inner: s.low.inner ?? s.low.half, full: s.low.full ?? s.low.half, free: s.low.free === true },
      arch: s.arch ? { r: s.arch.r, y: s.arch.y } : null,
      points: s.points ? Float32Array.from(s.points) : null },
    floor, floorStep: step,
    portals,
  };
}

/** A placed tube on the render thread (placedCopy's fields), with its floor between the samples. */
export class PlacedTube {
  constructor(copy) {
    Object.assign(this, copy);
    this.lastK = -1;          // the piece of its spine the last point asked about lay by (pieceBy); -1: none yet
    this.at = {};             // placeFrom's answer, kept
    this.mesh = null;         // its mesh as drawn (view.js)
  }

  /** Its floor (metres above the ellipsoid) `s` metres along it, within its length. */
  floorAt(s) {
    const f = this.floor, x = Math.min(Math.max(s, 0), this.length) / this.floorStep;
    const i = Math.min(f.length - 2, Math.floor(x)), u = x - i;
    return f[i] + (f[i + 1] - f[i]) * u;
  }
}

function emptyBore() {
  return { record: null, s: 0, floor: 0, ground: 0, top: 0, across: 0, half: 0, wallHalf: 0, wallTop: 0, archY: 0, archA: 0, archH: 0,
    rightX: 1, rightY: 0 };
}

function emptyPlace() {
  return { s: 0, across: 0, extra: 0, rightX: 1, rightY: 0, half: 0, wide: 1, floor: 0, top: 0, wallTop: 0, archY: 0, archA: 0, archH: 0 };
}

/* The piece of a tube's spine, of those from `from` to `to`, nearest a place at a height: its floor there counts as the way
 * aside does. */
function nearestPiece(t, lon, lat, height, from, to) {
  const p = t.points, m = metresLon(lat), first = Math.max(0, from), last = Math.min(p.length / TUBE_POINT - 2, to);
  let least = Infinity, piece = first;
  for (let k = first; k <= last; k++) {
    const a = k * TUBE_POINT, b = a + TUBE_POINT;
    const ax = (p[a] - lon) * m, ay = (p[a + 1] - lat) * M_LAT, ux = (p[b] - p[a]) * m, uy = (p[b + 1] - p[a + 1]) * M_LAT, l2 = ux * ux + uy * uy;
    const share = l2 > 0 ? Math.max(0, Math.min(1, -(ax * ux + ay * uy) / l2)) : 0;
    const x = ax + ux * share, y = ay + uy * share, z = t.floorAt(p[a + 2] + (p[b + 2] - p[a + 2]) * share) - height;
    const off = x * x + y * y + z * z;
    if (off < least) { least = off; piece = k; }
  }
  return piece;
}

/* The piece of a tube's spine a body is by, its feet at `height`: a spiral tunnel runs over itself (5.22a: by the way aside
 * alone, a body put into its upper turn was looked for in the lower one), and stairs fold back over themselves (5.22c: one
 * on the upper flight of a stair in Bern was set on the ground over it). Looked for round the piece it was last by, all
 * along the tube where there is none, or where it may lie further on. */
function pieceBy(t, lon, lat, height) {
  const last = t.points.length / TUBE_POINT - 2, near = t.lastK, from = near - PIECES_ROUND, to = near + PIECES_ROUND;
  if (near >= 0) {
    const k = nearestPiece(t, lon, lat, height, from, to);
    if (k > from && k < to || k === 0 || k === last) return k;
  }
  return nearestPiece(t, lon, lat, height, 0, last);
}

/* Where a body lies by a tube, its feet at `height`, into `out`: metres along it (`s`; beyond its ends on straight out of
 * them), right of its bore's middle (`across`), its bore's half-width over one line's there (`extra`), which way right is.
 * (Beyond an end only where no other part of it is nearer, 5.22a: a spiral tunnel runs on past the plane its portal lies in,
 * and the half of it out there was in no bore.) */
function locate(t, lon, lat, height, out) {
  const p = t.points, last = p.length - TUBE_POINT, at = placeFrom(t, lon, lat, pieceBy(t, lon, lat, height), t.at);
  t.lastK = at.k;
  const e = at.s <= p[2] + AT_END ? 0 : at.s >= p[last + 2] - AT_END ? 1 : -1;
  if (e >= 0) {
    const end = t.ends[e], dx = (lon - end.lon) * metresLon(lat), dy = (lat - end.lat) * M_LAT, beyond = dx * end.dirX + dy * end.dirY;
    if (beyond > 0) {
      const k = e ? last : 0, way = e ? 1 : -1;
      out.s = e ? t.length + beyond : -beyond; out.extra = p[k + 4];
      out.rightX = way * end.dirY; out.rightY = -way * end.dirX;
      out.across = dx * out.rightX + dy * out.rightY - p[k + 3];
      return out;
    }
  }
  out.s = at.s; out.across = at.across - at.middle; out.extra = at.extra; out.rightX = at.dirY; out.rightY = -at.dirX;
  return out;
}

/* The tube's floor and vault at a place (locate), into it: its floor (out of a portal it runs on as the approach does), its
 * half-width, its outline as drawn (sections.js outlineAt, written out: no object a call), its vault over the point (`top`:
 * the arch where it is over it, else the walls' top, a flat roof; a ventilation ceiling at its own height where it runs). */
function shapeAt(t, q) {
  const sec = t.section, L = t.length, half = sec.half + q.extra, wide = half / sec.half, root = vaultUp(wide), arch = sec.arch;
  const out = q.s < 0 ? -q.s : q.s > L ? q.s - L : 0, f = out > 0 ? t.fit[q.s < 0 ? 0 : 1] : null;
  q.half = half; q.wide = wide;
  q.floor = t.floorAt(q.s) + (f ? f.rise * out : 0);
  q.wallTop = sec.low.top > sec.spring ? sec.spring + (sec.low.top - sec.spring) * root : sec.low.top;
  q.archA = arch ? arch.r * wide : 0; q.archH = arch ? arch.r * root : 0; q.archY = arch ? sec.spring + (arch.y - sec.spring) * root : 0;
  const xa = q.archA > 0 ? Math.abs(q.across) / q.archA : 1, runs = sec.ceilingRuns;
  const under = sec.ceiling > 0 && !(runs && (q.s < runs[0] || q.s > runs[1]));
  q.top = q.floor + (under ? sec.ceiling : xa < 1 ? Math.max(q.wallTop, q.archY + q.archH * Math.sqrt(1 - xa * xa)) : q.wallTop);
  return q;
}

/* Metres in from a tube's end e (out of it negative) to where it starts for a body: its mouth, a road tunnel's where its
 * hillside does (clips.js frontOf); for what is built `past` metres further out, cut away from there on (none of it where
 * its way goes on as a bridge, or up at the ground). */
function startOf(t, e, past = 0) {
  const f = t.fit[e], front = t.clips?.[e]?.front;
  return !f || f.top ? 0 : front && !past ? front.start : f.deck ? 0 : -past;
}

/* The end whose grid has the ground over a tube `s` metres along it: the one it is roofed over from nearer (as tunnel.wgsl
 * tOverGround takes it). */
const endBy = (t, s) => (s - t.roofed[0] <= t.roofed[1] - s ? 0 : 1);

/* Where a passage is open to the sky by its end e up at the ground, its stairs' or its ramp's (5.22c): metres of ground over
 * its floor at a place (shapeAt), 0 where the ground there lies under it: the floor is there, drawn, over a hollow (one fell
 * through it onto the ground at 14 of 189 such ends in 20 towns); NaN where it has its roof over it, or no such end. */
function skyOver(t, e, q) {
  const g = t.clips?.[e];
  if (!g?.top) return NaN;
  const over = groundOver(g, e ? t.roofed[1] - q.s : q.s - t.roofed[0], q.across);
  return over < q.top - q.floor ? Math.max(over, 0) : NaN;
}

/* Whether a tube stands open over a place by its end e, `d` metres in (clips.js openAt). */
function opens(t, e, d, q) {
  const grid = t.clips?.[e];
  return Boolean(grid) && openAt(grid, d, q.across, q.top - q.floor);
}

/* Whether a body's feet are in the tube's room at a place: under its vault there, and not under its floor (`least`: the
 * height they are held at there at the least: the ground in front of a mouth holds one pushed down). */
function inRoom(q, feet, least) {
  return Math.abs(q.across) <= q.half && feet <= q.top && Math.max(feet, least) >= q.floor - FLOOR_STEP_UP;
}

/* Whether a body coming from the open, its feet at `feet` after `feet0`, is in a tube at a place by its end e (TubeQuery's
 * #first): where it stands open behind its mouth; down where a passage is open to the sky, at the ground's level there or
 * under it. */
function openBehind(t, e, q, feet, feet0) {
  const d = e ? t.length - q.s : q.s;
  return d >= startOf(t, e) && inRoom(q, feet, feet0) && opens(t, e, d, q);
}
function downInto(t, e, q, feet, feet0) {
  return q.s >= 0 && q.s <= t.length && inRoom(q, feet, feet0) && feet <= q.floor + skyOver(t, e, q) + SKY_OVER;
}

/** What the bodies ask about the tubes placed (the meshes drawn, in their order). */
export class TubeQuery {
  constructor() {
    this.tubes = [];
    this.bore = emptyBore();
    this.room = emptyBore();
    this.near = {};
    this.place = emptyPlace();
    this.ground = { height: 0, gradE: 0, gradN: 0, level: 0, accurate: false };
    this.mouth = { share: 0, floor: 0, tube: null };
  }

  /** Whether a tunnel may still come at a place (view.js knows; here all there are are placed). */
  awaited() {
    return false;
  }

  /** A body was put somewhere: the piece of each tube it was last by says nothing of where it is now (pieceBy finds that).
   *  (5.22a: put by a link into the far half of a loop tunnel from in front of its portal, it was looked for by the portal
   *  alone, and set on the hill over it.) */
  forget() {
    for (const t of this.tubes) t.lastK = -1;
  }

  /**
   * The tube a point is inside (from its mouth, or where a road tunnel's hillside starts behind ground that is its road:
   * clips.js frontOf, to its far end), or null: its
   * floor there and the ground to stand on (a walkway is a kerb higher), its vault over the point, how far right of
   * the bore's middle the point is and how far it may go, which way right is, and its outline as drawn (wallHalf,
   * wallTop, archY/A/H: bore.js boreHalfAt). Flying, walking and the airplane ask it every physics step
   * (controllers/): inside a tunnel the terrain above is not the floor, the tunnel's is, and its walls and vault
   * hold the body in. Where tubes run into each other (5.17m) and the point is inside more than one, the one it is
   * furthest inside the walls of: its walls hold the body only where it would leave them all; one whose room the feet
   * are in before one they are only just over or under (5.22a: a passage crossing close beneath), and one with room to
   * stand over them first (5.22c). `out.record` is that placed tube. The floor is the highest the feet are on there, or a
   * step under, and the vault the highest of theirs (5.22c: stairs that climb over the passage they come out of are over
   * its floor in its own room: 36 of 139 places on such had the floor beneath). What there is to stand on is what is drawn:
   * a carriageway's floor, or a walkway's top where no other's is there, the lower of two (tunnel.wgsl fsMeet leaves the top
   * out in another's room: 0.35 m over the road beside a junction one walked on nothing). Where a tube stands open by its mouth
   * (opens, 5.22a) there is no vault over it: `out.top` Infinity; nor where a passage is open to the sky (skyOver, 5.22c),
   * whose walls run up to the ground there, feet over that in the open.
   * It says where a point is, not whether a body there is in the tunnel or on the ground over it: bore.js Underground.
   * @param feet  metres above the ellipsoid
   * @param own   the tube a body there is in already, { tube (its key), floor (that one's, where it was) }: a step may have
   *              pushed it past that one's walls, floor or vault; into another it goes between its walls, where the floor
   *              it comes from runs on into that one's room, however high over it. Not given: no matter which
   * @param past  metres beyond each mouth it still answers for (roomAt)
   */
  boreAt(lon, lat, feet, own, out = this.bore, past = 0) {
    let best = -Infinity, floor = -Infinity, stand = -Infinity, kerbTop = Infinity, vault = -Infinity;
    for (const t of this.tubes) {
      const b = t.box;
      if (!b || lon < b[0] || lon > b[2] || lat < b[1] || lat > b[3]) continue;
      const q = locate(t, lon, lat, feet, this.place), a = q.across, sec = t.section;
      // Only where the tube is (startOf), between its walls and from its floor to its vault (a step's push past them).
      if (q.s < startOf(t, 0, past) || t.length - q.s < startOf(t, 1, past) || Math.abs(a) > sec.half + q.extra + BORE_OVER) continue;
      shapeAt(t, q);
      const e = endBy(t, q.s), d = e ? t.length - q.s : q.s, sky = q.floor + skyOver(t, e, q), open = Number.isFinite(sky), rim = feet > sky - RIM;
      const other = own && t.key !== own.tube, height = other ? own.floor : feet, high = open ? sky + SKY_OVER : q.top;
      if (height < q.floor - BORE_DEEP || height > high + (other || open ? 0 : BORE_OVER) || ((other || rim) && Math.abs(a) > q.half)) continue;
      const room = feet >= q.floor - FLOOR_STEP_UP && feet <= high, top = open || opens(t, e, d, q) ? Infinity : q.top;
      // The ground to stand on: a walkway's kerb higher beside the floor (from where it starts: clips.js frontOf,
      // railKerbs).
      const grid = t.clips?.[e], kerbs = grid?.front?.kerbs ?? grid?.kerbs ?? null;
      const kerbFrom = sec.kerb > 0 && sec.walkway > 0 && !(kerbs && d < kerbs[a > 0 ? 1 : 0])
        ? (sec.arch && sec.low.top < sec.spring ? sec.low.half : sec.half - sec.walkway) * q.wide : Infinity;
      const onKerb = Math.abs(a) > kerbFrom, under = q.floor + (onKerb ? sec.kerb * (sec.rail ? walkwayAt(q.wide) : 1) : 0);
      if (room && Math.abs(a) <= q.half) {
        floor = Math.max(floor, q.floor);
        if (onKerb) kerbTop = Math.min(kerbTop, under); else stand = Math.max(stand, under);
        vault = Math.max(vault, top);
      }
      const inside = q.half - Math.abs(a) + (!room ? 0 : top - feet >= STAND ? 2e3 : 1e3);
      if (inside <= best) continue;
      best = inside;
      out.record = t; out.s = q.s; out.floor = q.floor; out.ground = under; out.top = top; out.across = a; out.half = q.half;
      out.wallHalf = rim ? Infinity : sec.low.half * q.wide; out.wallTop = open ? Infinity : q.wallTop; out.archY = q.archY; out.archA = q.archA; out.archH = q.archH;
      out.rightX = q.rightX; out.rightY = q.rightY;
    }
    if (best === -Infinity) return null;
    if (floor > -Infinity) {
      // (Its walls and its vault are counted from the floor.)
      out.wallTop += out.floor - floor; out.archY += out.floor - floor;
      out.floor = floor; out.ground = stand > -Infinity ? stand : kerbTop; out.top = vault;
    }
    return out;
  }

  /**
   * Where a body's straight move, from a place in the open, comes into a tube by its mouth: { share (of the move, 0 to 1),
   * floor (the tube's there), tube (its key) }, or null where it does not (5.22a, bore.js Underground: everywhere else the
   * ground over a tunnel holds it). By its mouth: through the plane where the tube starts (startOf), between its walls,
   * the feet between its floor (pushed down, the road in front holds them: not under it there if they were not before) and
   * its vault, the ground right in front not over that (a mouth buried is none); or anywhere into where it stands open
   * behind that (opens: its lining's end leans back along the slope, the ground there is cut away), down from over its
   * portal. And where a passage's stairs or ramp are open to the sky (5.22c), from their top or over an edge of them.
   * @param lon0, lat0, feet0  where the body is, in the open; lon1, lat1, feet1 where the move ends
   * @param ground             the ground (terrain/ground.js: sample)
   * @param down               whether it goes down there (bore.js Underground here)
   */
  mouthOn(lon0, lat0, feet0, lon1, lat1, feet1, ground, down = true) {
    const mx = metresLon(lat0), de = (lon1 - lon0) * mx, dn = (lat1 - lat0) * M_LAT, length = Math.hypot(de, dn), first = this.mouth;
    let found = false;
    for (const t of this.tubes) {
      const b = t.box;
      if (!b || Math.max(lon0, lon1) < b[0] || Math.min(lon0, lon1) > b[2] || Math.max(lat0, lat1) < b[1] || Math.min(lat0, lat1) > b[3]) continue;
      for (let e = 0; e < 2; e++) {
        const end = t.ends[e], top = end.type === TUBE_END.TOP;
        if (top ? !(down && t.clips?.[e]) : end.type !== TUBE_END.PORTAL) continue;
        // The part of the move within MOUTH_ROUND of the portal, or of all that is open to the sky, from and to: shares
        // of it.
        const round = MOUTH_ROUND + (top ? (e ? t.length - t.roofed[1] : t.roofed[0]) : 0), x = (end.lon - lon0) * mx, y = (end.lat - lat0) * M_LAT;
        const near = length > 0 ? Math.min(1, Math.max(0, (x * de + y * dn) / (length * length))) : 0;
        if (Math.hypot(x - near * de, y - near * dn) > round) continue;
        // (None further along it than one found before.)
        const span = length > 0 ? round / length : 1, t0 = Math.max(0, near - span), t1 = Math.min(found ? first.share : 1, near + span);
        if (!(t1 >= t0)) continue;
        // (Looked for along the tube from this end on: a spiral tunnel may pass over or under its own mouth.)
        t.lastK = e ? t.points.length / TUBE_POINT - 2 : 0;
        const share = top ? this.#first(t, e, lon0, lat0, feet0, lon1 - lon0, lat1 - lat0, feet1 - feet0, t0, t1, length, downInto)
          : this.#into(t, e, lon0, lat0, feet0, lon1 - lon0, lat1 - lat0, feet1 - feet0, t0, t1, length, ground);
        if (share !== null) { found = true; first.share = share; first.floor = this.place.floor; first.tube = t.key; }
      }
    }
    return found ? first : null;
  }

  /* mouthOn for tube t's portal e: the first share between t0 and t1 of the move (dLon, dLat, dUp; `length` metres across)
   * at which it is in by that mouth, or null. */
  #into(t, e, lon0, lat0, feet0, dLon, dLat, dUp, t0, t1, length, ground) {
    const end = t.ends[e], start = startOf(t, e), q = this.place, g = this.ground, x = end.dirX * metresLon(end.lat), y = end.dirY * M_LAT;
    // Metres in from the portal, straight in: `d0` where the move begins, `dd` more over the whole of it.
    const d0 = (end.lon - lon0) * x + (end.lat - lat0) * y, dd = -(dLon * x + dLat * y);
    let from = t0;
    if (d0 + dd * t0 < start) {
      // In front of the mouth: through it.
      if (d0 + dd * t1 < start) return null;
      from = (start - d0) / dd;
      const before = Math.max(0, from - MOUTH_FRONT / length), feet = feet0 + dUp * from;
      const held = ground.sample(lon0 + dLon * before, lat0 + dLat * before, g) && g.accurate ? g.height : -Infinity;
      if (inRoom(shapeAt(t, locate(t, lon0 + dLon * from, lat0 + dLat * from, feet, q)), Math.max(feet, held), feet0)) return from;
    }
    // Behind it, where the tube stands open.
    return t.clips?.[e]?.slice ? this.#first(t, e, lon0, lat0, feet0, dLon, dLat, dUp, from, t1, length, openBehind) : null;
  }

  /* The first share of the move (as #into has it) from t0 to t1 at which the body is in tube t by its end e, as
   * `within` has it of a place on the way (openBehind, downInto), or null. */
  #first(t, e, lon0, lat0, feet0, dLon, dLat, dUp, t0, t1, length, within) {
    const q = this.place, steps = Math.min(OPEN_STEPS, Math.ceil(((t1 - t0) * length) / OPEN_STEP));
    for (let i = 0; i <= steps; i++) {
      const share = steps ? t0 + ((t1 - t0) * i) / steps : t1, feet = feet0 + dUp * share;
      shapeAt(t, locate(t, lon0 + dLon * share, lat0 + dLat * share, feet, q));
      if (within(t, e, q, feet, feet0)) return share;
    }
    return null;
  }

  /**
   * The floor of a passage open to the sky at a place (skyOver), or null: the ground there is cut away over it, and a body
   * falling on it, its feet at `feet`, falls on to that floor (controllers/walk.js).
   */
  floorBelow(lon, lat, feet) {
    for (const t of this.tubes) {
      const b = t.box;
      if (!(t.clips?.[0]?.top || t.clips?.[1]?.top) || !b || lon < b[0] || lon > b[2] || lat < b[1] || lat > b[3]) continue;
      const q = shapeAt(t, locate(t, lon, lat, feet, this.place));
      if (q.s >= 0 && q.s <= t.length && Math.abs(q.across) <= q.half && skyOver(t, endBy(t, q.s), q) > 0) return q.floor;
    }
    return null;
  }

  /**
   * The place inside a bore within `within` metres of a point for a body whose tube changed under it (5.17w: bore.js
   * follow; `own`: that one, as boreAt's): that tube's, placed anew, where it is still one of them; else the nearest, its
   * floor as far over or under that one's counting as far as aside (5.22a: by the way aside alone, whatever the height, a
   * body where a passage crosses its tunnel went into the passage). Inside a tube's own stretch only (not out of a portal),
   * BORE_HOLD_IN inside its walls.
   * @returns { lon, lat, floor, record (the placed tube) } or null
   */
  boreNear(lon, lat, within, own, out = {}) {
    let least = Infinity, found = null;
    for (const t of this.tubes) {
      const b = t.box, sec = t.section;
      if (!b || lon < b[0] || lon > b[2] || lat < b[1] || lat > b[3]) continue;
      const at = placeFrom(t, lon, lat, nearestPiece(t, lon, lat, own.floor, 0, Infinity), this.near);
      if (!(at.s > 0 && at.s < t.length)) continue;
      const half = Math.max(0, sec.half + at.extra - BORE_HOLD_IN), a = at.across - at.middle;
      const to = Math.max(-half, Math.min(half, a)), move = Math.abs(to - a), floor = t.floorAt(at.s);
      const away = t.key === own.tube ? -1 : Math.hypot(move, floor - own.floor);
      if (!(move <= within && away < least)) continue;
      least = away;
      out.lon = lon + ((to - a) * at.dirY) / metresLon(lat); out.lat = lat - ((to - a) * at.dirX) / M_LAT; out.floor = floor;
      out.record = t;
      found = out;
    }
    return found;
  }

  /**
   * Whether a body (its feet, metres above the ellipsoid) is in the room a tube takes out of what is built: inside
   * its bore, or the cut's reach beyond a mouth (cuts.js CUT_PAST; not onto a bridge). The controllers leave the
   * buildings' solids alone there: they are not drawn (buildings.wgsl fsCut), so they neither hold a body up nor stop it.
   */
  roomAt(lon, lat, feet) {
    const b = this.boreAt(lon, lat, feet, undefined, this.room, CUT_PAST);
    return b !== null && Math.abs(b.across) <= b.half && feet >= b.floor - FLOOR_STEP_UP && feet <= b.top;
  }
}
