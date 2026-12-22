/* placed.js — the tubes as placed, as the render thread keeps them for the bodies (5.19a).
 *
 * The tunnels are worked out on their own thread (workers/tunnels.js runs engine/tunnels/tunnels.js). Each tube
 * placed comes back with its mesh and a compact copy of what touching it needs (placedCopy, made there): its line,
 * its ends, its section and its floor sampled every FLOOR_STEP metres. Physics asks about it
 * every step (TubeQuery: inside a tunnel the floor is the tube's, its walls and vault hold the body in; controllers/),
 * and the portals' checks against the ground as drawn look at it every few frames (portal-checks.js); neither waits on
 * the tunnels' thread, and nothing here makes garbage per question.
 */

import { TUBE_END, TUBE_POINT } from './groups.js';
import { placeOn } from './trace.js';
import { CUT_PAST } from './cuts.js';
import { openAt } from './clips.js';
import { vaultUp, clearanceFor } from './sections.js';

/* Metres between the floor's samples (a long tube's at most FLOOR_MOST of them; linear between: a dip under a crossing
 * tube is tens of metres long, so the error is well under a millimetre). */
export const FLOOR_STEP = 1;
const FLOOR_MOST = 65536;
/* Metres inside a bore's walls the nearest place inside it is (boreNear). */
const BORE_HOLD_IN = 0.8;
/* Metres under a tube's floor, and over its vault, a body in it may be pushed in a step and still be in it (boreAt); under
 * its floor the feet of one standing in front of it may be (a step's height and some: in its room, roomAt, mouthOn). */
const BORE_DEEP = 2, BORE_OVER = 0.5, FLOOR_STEP_UP = 0.6;
/* mouthOn: metres round a portal a move is looked at; the places along it looked at for where the tube stands open behind its
 * mouth, metres apart, and so many at most; metres in front of the mouth the ground is asked for. */
const MOUTH_ROUND = 48, OPEN_STEP = 0.25, OPEN_STEPS = 64, MOUTH_FRONT = 0.3;
/* Metres from a tube's end along it that count as its end (locate). */
const AT_END = 1e-6;
const M_LAT = 111132, metresLon = (lat) => 111320 * Math.cos((lat * Math.PI) / 180);

/**
 * The copy of a placed tube sent with its mesh (plain data and typed arrays, cloned once).
 * @param r         the tube's record (tunnels.js): its tube, signature, fit, section and floor
 * @param box       the box round its mesh, degrees [west, south, east, north]
 * @param portals   per end, what the portals' checks need: { key, lift, tries } or null (not a portal)
 * @param ceiling   where its ventilation ceiling runs, metres along [from, to] (sections.js ceilingSpan), or null (none)
 * @param road      whether it is a road tunnel (sections.js LOOK.ROAD: it starts where its hillside does, clips.js frontOf)
 */
export function placedCopy(r, box, portals, ceiling = null, road = false) {
  const t = r.tube, L = t.length, count = Math.min(FLOOR_MOST, Math.max(2, Math.ceil(L / FLOOR_STEP) + 1));
  const step = L / (count - 1), floor = new Float32Array(count);
  for (let i = 0; i < count; i++) floor[i] = r.floorAt(Math.min(L, i * step));
  const s = r.section;
  return {
    key: t.key, family: t.family, length: L, sig: r.sig, box, road,
    points: Float64Array.from(t.points),
    ends: t.ends.map((e) => ({ type: e.type, lon: e.lon, lat: e.lat, dirX: e.dirX, dirY: e.dirY })),
    // Per portal: metres its tube runs on out of it, the floor's rise out there, its outline at the mouth (the walls'
    // half-width, the widest, the crown), whether a way crosses over its mouth (fit.js crossingsOver), the ground over
    // the floor along its axis as the fit found it (clips.js, till the ground as drawn is known there), the plane its
    // lining ends on (5.18w: fit.js entranceOf, { a, b }: a + b d over the floor d metres in) or null, whether its way
    // goes on as a bridge.
    fit: (r.fit?.ends ?? [null, null]).map((f) => f && {
      collar: f.collar ?? 0, rise: f.rise ?? 0, half: f.outline?.half ?? 0, crown: f.outline?.crown ?? 0,
      side: f.outline ? (f.outline.lowR > 0 ? f.outline.archA : f.outline.half) : 0, crossed: Boolean(f.over?.length),
      axis: f.axis ?? null, bevel: f.bevel ?? null, deck: f.deck === true }),
    collarWidth: r.fit?.collarWidth ?? 0,
    // (The headroom its kind needs and its cross-section's points, and whether its walkways give way where the bore is
    // stretched, a railway's: its lining's end round its mouths, clips.js.)
    clear: clearanceFor(t, r.kind),
    section: { half: s.half, spring: s.spring, ceiling: s.ceiling ?? 0, ceilingRuns: ceiling, kerb: s.kerb ?? 0, walkway: s.walkway ?? 0, rail: s.rail === true,
      low: { top: s.low.top, half: s.low.half, inner: s.low.inner ?? s.low.half, full: s.low.full ?? s.low.half },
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
    this.lastK = -1;          // the piece of its spine the last point asked about lay by (placeOn's `near`); -1: none yet
    this.at = {};             // placeOn's answer, kept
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

/* The piece of a tube's spine nearest a place at a height, its floor there counting as the way aside does: a spiral tunnel
 * runs over itself (5.22a: by the way aside alone, a body put into its upper turn was looked for in the lower one). */
function pieceBy(t, lon, lat, height) {
  const p = t.points, m = metresLon(lat);
  let least = Infinity, piece = 0;
  for (let a = 0, b = TUBE_POINT; b < p.length; a = b, b += TUBE_POINT) {
    const ax = (p[a] - lon) * m, ay = (p[a + 1] - lat) * M_LAT, ux = (p[b] - p[a]) * m, uy = (p[b + 1] - p[a + 1]) * M_LAT, l2 = ux * ux + uy * uy;
    const share = l2 > 0 ? Math.max(0, Math.min(1, -(ax * ux + ay * uy) / l2)) : 0;
    const off = Math.hypot(ax + ux * share, ay + uy * share, t.floorAt(p[a + 2] + (p[b + 2] - p[a + 2]) * share) - height);
    if (off < least) { least = off; piece = a / TUBE_POINT; }
  }
  return piece;
}

/* Where a point lies by a tube, into `out`: metres along it (`s`; beyond its ends on straight out of them), right of its
 * bore's middle (`across`), its bore's half-width over one line's there (`extra`), which way right is. (Beyond an end only
 * where no other part of it is nearer, 5.22a: a spiral tunnel runs on past the plane its portal lies in, and the half of
 * it out there was in no bore.) */
function locate(t, lon, lat, out) {
  const p = t.points, last = p.length - TUBE_POINT, at = placeOn(t, lon, lat, t.lastK, t.at);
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

/* Metres in from a tube's end e (out of it negative) to where it starts for a body: its mouth (its collar out of a portal),
 * a road tunnel's where its hillside does (clips.js frontOf); for what is built `past` metres further out, cut away from
 * there on (none of it where its way goes on as a bridge). */
function startOf(t, e, past = 0) {
  const f = t.fit[e], front = t.clips?.[e]?.front;
  return !f ? 0 : front && !past ? front.start : -f.collar - (f.deck ? 0 : past);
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
   * The tube a point is inside (from the collar out of the hillside at a portal, or where a road tunnel's hillside
   * starts behind ground that is its road: clips.js frontOf, to its far end), or null: its
   * floor there and the ground to stand on (a walkway is a kerb higher), its vault over the point, how far right of
   * the bore's middle the point is and how far it may go, which way right is, and its outline as drawn (wallHalf,
   * wallTop, archY/A/H: bore.js boreHalfAt). Flying, walking and the airplane ask it every physics step
   * (controllers/): inside a tunnel the terrain above is not the floor, the tunnel's is, and its walls and vault
   * hold the body in. Where tubes run into each other (5.17m) and the point is inside more than one, the one it is
   * furthest inside the walls of: its walls hold the body only where it would leave them all; one whose room the feet
   * are in before one they are only just over or under (5.22a: a passage crossing close beneath). `out.record` is the
   * placed tube. Where it stands open by its mouth (opens, 5.22a) there is no vault over it: `out.top` Infinity.
   * It says where a point is, not whether a body there is in the tunnel or on the ground over it: bore.js Underground.
   * @param feet  metres above the ellipsoid
   * @param own   the tube a body there is in already, { tube (its key), floor (that one's, where it was) }: a step may have
   *              pushed it past that one's walls, floor or vault; into another it goes between its walls, where the floor
   *              it comes from runs on into that one's room, however high over it. Not given: no matter which
   * @param past  metres beyond each collar it still answers for (roomAt)
   */
  boreAt(lon, lat, feet, own, out = this.bore, past = 0) {
    let best = -Infinity;
    for (const t of this.tubes) {
      const b = t.box;
      if (!b || lon < b[0] || lon > b[2] || lat < b[1] || lat > b[3]) continue;
      if (t.lastK < 0) t.lastK = pieceBy(t, lon, lat, feet);
      const q = locate(t, lon, lat, this.place), a = q.across, e = q.s < t.length / 2 ? 0 : 1, d = e ? t.length - q.s : q.s, sec = t.section;
      // Only where the tube is (startOf), between its walls and from its floor to its vault (a step's push past them).
      if (d < startOf(t, e, past) || Math.abs(a) > sec.half + q.extra + BORE_OVER) continue;
      shapeAt(t, q);
      const other = own && t.key !== own.tube, height = other ? own.floor : feet;
      if (height < q.floor - BORE_DEEP || height > q.top + (other ? 0 : BORE_OVER) || (other && Math.abs(a) > q.half)) continue;
      const inside = q.half - Math.abs(a) + (feet >= q.floor - FLOOR_STEP_UP && feet <= q.top ? 1e3 : 0);
      if (inside <= best) continue;
      best = inside;
      // The ground to stand on: a walkway's kerb higher beside the floor (from where it starts: clips.js frontOf,
      // railKerbs).
      const grid = t.clips?.[e], kerbs = grid?.front?.kerbs ?? grid?.kerbs ?? null;
      const kerbFrom = sec.kerb > 0 && sec.walkway > 0 && !(kerbs && d < kerbs[a > 0 ? 1 : 0])
        ? (sec.arch && sec.low.top < sec.spring ? sec.low.half : sec.half - sec.walkway) * q.wide : Infinity;
      out.record = t; out.s = q.s; out.floor = q.floor; out.top = opens(t, e, d, q) ? Infinity : q.top; out.across = a; out.half = q.half;
      out.ground = q.floor + (Math.abs(a) > kerbFrom ? sec.kerb : 0);
      out.wallHalf = sec.low.half * q.wide; out.wallTop = q.wallTop; out.archY = q.archY; out.archA = q.archA; out.archH = q.archH;
      out.rightX = q.rightX; out.rightY = q.rightY;
    }
    return best > -Infinity ? out : null;
  }

  /**
   * Where a body's straight move, from a place in the open, comes into a tube by its mouth: { share (of the move, 0 to 1),
   * floor (the tube's there), tube (its key) }, or null where it does not (5.22a, bore.js Underground: everywhere else the
   * ground over a tunnel holds it). By its mouth: through the plane where the tube starts (startOf), between its walls,
   * the feet between its floor (pushed down, the road in front holds them: not under it there if they were not before) and
   * its vault, the ground right in front not over that (a mouth buried is none); or anywhere into where it stands open
   * behind that (opens: its lining's end leans back along the slope, the ground there is cut away), down from over its
   * portal.
   * @param lon0, lat0, feet0  where the body is, in the open; lon1, lat1, feet1 where the move ends
   * @param ground             the ground (terrain/ground.js: sample)
   */
  mouthOn(lon0, lat0, feet0, lon1, lat1, feet1, ground) {
    const mx = metresLon(lat0), de = (lon1 - lon0) * mx, dn = (lat1 - lat0) * M_LAT, length = Math.hypot(de, dn), first = this.mouth;
    let found = false;
    for (const t of this.tubes) {
      const b = t.box;
      if (!b || Math.max(lon0, lon1) < b[0] || Math.min(lon0, lon1) > b[2] || Math.max(lat0, lat1) < b[1] || Math.min(lat0, lat1) > b[3]) continue;
      for (let e = 0; e < 2; e++) {
        const end = t.ends[e];
        if (end.type !== TUBE_END.PORTAL) continue;
        // The part of the move within MOUTH_ROUND of the portal, from and to: shares of it.
        const x = (end.lon - lon0) * mx, y = (end.lat - lat0) * M_LAT;
        const near = length > 0 ? Math.min(1, Math.max(0, (x * de + y * dn) / (length * length))) : 0;
        if (Math.hypot(x - near * de, y - near * dn) > MOUTH_ROUND) continue;
        // (None further along it than one found before.)
        const span = length > 0 ? MOUTH_ROUND / length : 1, t0 = Math.max(0, near - span), t1 = Math.min(found ? first.share : 1, near + span);
        if (!(t1 >= t0)) continue;
        const share = this.#into(t, e, lon0, lat0, feet0, lon1 - lon0, lat1 - lat0, feet1 - feet0, t0, t1, length, ground);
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
    // (Looked for along the tube from this portal on: a spiral tunnel may pass over or under its own mouth.)
    t.lastK = e ? t.points.length / TUBE_POINT - 2 : 0;
    let from = t0;
    if (d0 + dd * t0 < start) {
      // In front of the mouth: through it.
      if (d0 + dd * t1 < start) return null;
      from = (start - d0) / dd;
      const before = Math.max(0, from - MOUTH_FRONT / length);
      const held = ground.sample(lon0 + dLon * before, lat0 + dLat * before, g) && g.accurate ? g.height : -Infinity;
      if (inRoom(shapeAt(t, locate(t, lon0 + dLon * from, lat0 + dLat * from, q)), Math.max(feet0 + dUp * from, held), feet0)) return from;
    }
    // Behind it, where the tube stands open: the first place along the way on that is in it there.
    if (!t.clips?.[e]?.slice) return null;
    const steps = Math.min(OPEN_STEPS, Math.ceil(((t1 - from) * length) / OPEN_STEP));
    for (let i = 0; i <= steps; i++) {
      const share = steps ? from + ((t1 - from) * i) / steps : t1;
      shapeAt(t, locate(t, lon0 + dLon * share, lat0 + dLat * share, q));
      const d = e ? t.length - q.s : q.s;
      if (d >= start && inRoom(q, feet0 + dUp * share, feet0) && opens(t, e, d, q)) return share;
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
      const at = placeOn(t, lon, lat, pieceBy(t, lon, lat, own.floor), this.near);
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
   * its bore, or the cut's reach beyond a collar (cuts.js CUT_PAST; not onto a bridge). The controllers leave the
   * buildings' solids alone there: they are not drawn (buildings.wgsl fsCut), so they neither hold a body up nor stop it.
   */
  roomAt(lon, lat, feet) {
    const b = this.boreAt(lon, lat, feet, undefined, this.room, CUT_PAST);
    return b !== null && Math.abs(b.across) <= b.half && feet >= b.floor - FLOOR_STEP_UP && feet <= b.top;
  }
}
