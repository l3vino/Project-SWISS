/* mesh.js — a tube's points made ready for its mesh, and the mesh made
 * (wasm/src/tunnel.c, on a decode thread).
 *
 * A tube built has its line (line.js, a point every 2 m or less), its floor
 * along it (fit.js: kept under the ground) and its cross-section; the
 * mesh needs a ring only where something changes: the way turns, the floor
 * bends, the bore widens or its middle moves. `meshPoints` keeps a spine
 * point where the way has turned by TURN since the last one kept, the floor
 * strayed BEND from the grade it had there, the width or the middle moved by
 * SHIFT, or KEEP_MOST metres have passed (tunnel.c adds rings every
 * ringStep between them), and where the floor or the line would else be drawn
 * more than FLOOR_OFF or LINE_OFF off; it gives each its floor height, its Web Mercator
 * position (reference pixels at `zoom` from the mesh's origin, for the roads
 * painted on the floor) and how wide the bore is there against one line.
 */

import { TUBE_POINT, LINE_FLOATS, LINE_MOST } from './groups.js';
import { mercX, mercY, worldPixels } from '../imagery/mercator.js';

export const POINT_DOUBLES = 16;
/* How each end of a mesh is finished (tunnel.c END_*, its lower two bits). One up at the ground (TOP, 5.22c: a wall, its
 * third bit set) has a stone face across it: what of that stands over the ground is not drawn (clips.js), what is left is
 * the last step of its stairs, however high the ground as drawn lies there. */
export const MESH_END = { JOIN: 0, PORTAL: 1, WALL: 2, DARK: 3, TOP: 6 };

const TURN = 0.012;        // radians
const SHIFT = 0.08;        // metres
const BEND = 0.08;         // metres the floor strays from its grade at the last point kept
const SHARP = 0.02;        // and no more than this at the sample before: it bends right there (a stair starts), kept too
const KEEP_MOST = 40;      // metres
/* Metres the floor and the line as drawn, straight from one point kept to the next, lie off the tube's own at most: a body
 * walks on that floor and stops at those walls (placed.js). (5.22c. By the rules above alone the floor drawn lay 5 cm and
 * more off it in 61 of 214 tubes of four towns, 0.8 m at most, and the level foot of a ramp by Lugano's station was drawn
 * as part of its slope, a wedge lying in the passage it opens into.) */
const FLOOR_OFF = 0.01, LINE_OFF = 0.02;
/* Metres a junction cavern's end wall takes (5.18m): where the bore's width steps from one sample to the next, a point
 * this far from the wider one carries the narrower one's bore, so the wall is a plane at the wider sample, not a slope
 * over the samples' spacing (2 m) across the branch's tube that starts there (its walls inside the slope were left
 * out, tunnel.wgsl fsMeet: openings in them, the sky through their tops, by the Ceneri base tunnel's north junction). */
const WALL_THIN = 0.02;
/* Metres an end opening into another tube runs along the way that one runs there (meshPoints `facing`, 5.18m): its end,
 * its cap past it and its room's end lie in that one's cavern wall, not turned across it (the Ceneri viaduct track's
 * tube met the junction cavern's end wall 3.8° turned: the wall stood 0.26 m past its end at one side, a slab across the
 * way in, and a wedge open between the two at the other). */
export const FACE_STEP = 0.05;
/* Metres a track's middle stays in from the edge of the floor (tunnel.c TRACK_EDGE: half a sleeper and some). Lines
 * more than WALK_WIDE wider than one (tunnel.c walkway_at) have their walkways gone, smoothly from one line. */
const TRACK_EDGE = 1.5, WALK_WIDE = 0.12;
const EQUATOR = 2 * Math.PI * 6378137, M_LAT = 111132;
const metresLon = (lat) => 111320 * Math.cos((lat * Math.PI) / 180);

/**
 * The mesh's points from a stretch of a tube.
 * @param tube     the tube as built (mouths.js; points: lon, lat, s, offset, extra)
 * @param floorAt  (s along this tube) => floor height, metres above the ellipsoid
 * @param half     one line's half-width of the cross-section (sections.js), metres
 * @param zoom     the imagery reference zoom the Mercator positions are in
 * @param from, to metres along the tube the mesh covers
 * @param low      the section's floor (sections.js `low`: its half-widths between the kerbs and where the walkways have
 *                 given way): the bore stretched for lines beside it is made as wide as its floor needs to hold their
 *                 outermost tracks (boreWide; null: as the walls need only)
 * @param facing   per end null or [east, north]: the way (as this tube runs) its last FACE_STEP there faces (tunnels.js
 *                 #joinFacing: an end opening into another, along that one)
 * @returns { points: Float64Array (POINT_DOUBLES each), count, origin: { lon, lat, h, mx, my } }
 */
export function meshPoints(tube, floorAt, half, zoom, from = 0, to = Infinity, low = null, facing = null) {
  const p = Float64Array.from(tube.points), n = p.length / TUBE_POINT, world = worldPixels(zoom);
  const dirAt = (k) => {
    const a = Math.max(0, k - 1) * TUBE_POINT, b = Math.min(n - 1, k + 1) * TUBE_POINT;
    const m = Math.cos((p[a + 1] * Math.PI) / 180);
    const dx = (p[b] - p[a]) * m, dy = p[b + 1] - p[a + 1], l = Math.hypot(dx, dy) || 1;
    return [dx / l, dy / l];
  };
  // The samples covering from..to: the last at or before `from`, the first at or after `to`; moved to exactly there
  // (a tube that starts inside its portal, fit.js).
  let k0 = 0, k1 = n - 1;
  while (k0 + 1 < n && p[(k0 + 1) * TUBE_POINT + 2] <= from) k0++;
  while (k1 - 1 > k0 && p[(k1 - 1) * TUBE_POINT + 2] >= to) k1--;
  // Sample k moved towards sample j to where the tube is `s` along.
  const moveTo = (k, j, s) => {
    const a = k * TUBE_POINT, b = j * TUBE_POINT, span = p[b + 2] - p[a + 2];
    if (!(Math.abs(span) > 1e-9)) return;
    const f = (s - p[a + 2]) / span;
    if (!(f > 1e-6 && f < 1 - 1e-6)) return;
    for (let i = 0; i < TUBE_POINT; i++) p[a + i] += (p[b + i] - p[a + i]) * f;
  };
  // Where its lines are (groups.js `lines`, 5.17o), moved with the samples.
  const L = tube.lines?.length === n * LINE_FLOATS ? Float64Array.from(tube.lines) : null;
  const moveLines = (k, j, s) => {
    const a = k * TUBE_POINT, b = j * TUBE_POINT, span = p[b + 2] - p[a + 2];
    if (!L || !(Math.abs(span) > 1e-9)) return;
    const f = (s - p[a + 2]) / span;
    if (!(f > 1e-6 && f < 1 - 1e-6)) return;
    // (Each track moved with it where it runs at both, 5.17q.)
    for (let i = 1; i < LINE_FLOATS; i++) {
      const a = L[k * LINE_FLOATS + i], b = L[j * LINE_FLOATS + i];
      if (!Number.isNaN(a) && !Number.isNaN(b)) L[k * LINE_FLOATS + i] = a + (b - a) * f;
    }
  };
  if (k0 + 1 < n) { moveLines(k0, k0 + 1, from); moveTo(k0, k0 + 1, from); }
  if (k1 > 0 && k1 - 1 >= k0) { moveLines(k1, k1 - 1, to); moveTo(k1, k1 - 1, to); }
  const keep = [k0];
  // Whether sample k steps from the one before: a line comes or goes, or the bore's middle or width jumps (5.18l).
  const stepAt = (k) => {
    const o = k * TUBE_POINT, q = o - TUBE_POINT;
    if (Math.abs(p[o + 3] - p[q + 3]) > SHIFT || Math.abs(p[o + 4] - p[q + 4]) > SHIFT) return true;
    if (L === null) return false;
    if (L[k * LINE_FLOATS] !== L[(k - 1) * LINE_FLOATS]) return true;
    for (let i = 1; i < LINE_FLOATS; i++) if (Number.isNaN(L[k * LINE_FLOATS + i]) !== Number.isNaN(L[(k - 1) * LINE_FLOATS + i])) return true;
    return false;
  };
  // Where the bore's width steps from sample k − 1 to k: a point WALL_THIN from the wider one towards the other, with the
  // other's bore and lines (its position from `at` towards `toward`, its bore from `bore`); else null.
  const wallAt = (k) => {
    const o = k * TUBE_POINT, q = o - TUBE_POINT, span = p[o + 2] - p[q + 2];
    if (!(Math.abs(p[o + 4] - p[q + 4]) > SHIFT) || !(span > 2 * WALL_THIN)) return null;
    return p[o + 4] < p[q + 4] ? { at: k - 1, toward: k, f: WALL_THIN / span, bore: k } : { at: k, toward: k - 1, f: WALL_THIN / span, bore: k - 1 };
  };
  // The floor's grade on from a kept point (a floor kept under the ground bends: fit.js).
  const gradeAt = (s) => (floorAt(s + 2) - floorAt(s)) / 2;
  let last = k0, lastDir = dirAt(k0), lastFloor = floorAt(p[k0 * TUBE_POINT + 2]), lastGrade = gradeAt(p[k0 * TUBE_POINT + 2]);
  for (let k = k0 + 1; k < k1; k++) {
    const d = dirAt(k), turned = Math.acos(Math.min(1, d[0] * lastDir[0] + d[1] * lastDir[1]));
    const o = k * TUBE_POINT, l = last * TUBE_POINT, s = p[o + 2], stray = (at) => Math.abs(floorAt(at) - (lastFloor + lastGrade * (at - p[l + 2])));
    const bent = stray(s) > BEND;
    // (Where a stair starts, the last sample before it is where the floor bends: up to 5.22b the one after it, half a
    // metre on, and the drawn floor ran 0.28 m over it.)
    if (bent && k - 1 > last && stray(p[o - TUBE_POINT + 2]) < SHARP) {
      const s1 = p[o - TUBE_POINT + 2];
      keep.push(k - 1); last = k - 1; lastDir = dirAt(k - 1); lastFloor = floorAt(s1); lastGrade = (floorAt(s) - lastFloor) / (s - s1);
      k--;
      continue;
    }
    // (And where the count of its lines changes, or one of them moves: its tracks, 5.17o; each, 5.17q.)
    let linesMoved = L !== null && L[k * LINE_FLOATS] !== L[last * LINE_FLOATS];
    for (let i = 1; L !== null && !linesMoved && i < LINE_FLOATS; i++) {
      const a = L[k * LINE_FLOATS + i], b = L[last * LINE_FLOATS + i];
      linesMoved = Number.isNaN(a) !== Number.isNaN(b) || Math.abs(a - b) > SHIFT;
    }
    if (turned > TURN || bent || linesMoved || Math.abs(p[o + 3] - p[l + 3]) > SHIFT || Math.abs(p[o + 4] - p[l + 4]) > SHIFT || s - p[l + 2] >= KEEP_MOST) {
      // (A step from the sample before, a line coming or going there or the bore widening at once: that sample too, so
      // it stays a step, not drawn out back to the last point kept: 5.18l, a junction cavern's end wall (groups.js
      // wallOf) became a slope up to KEEP_MOST long, across the branch's tube. And where the width steps, the wall a
      // plane at the wider sample: wallAt.)
      if (stepAt(k)) {
        if (k - 1 > last) keep.push(k - 1);
        const wall = wallAt(k);
        if (wall) keep.push(wall);
      }
      keep.push(k); last = k; lastDir = d; lastFloor = floorAt(s); lastGrade = gradeAt(s);
    }
  }
  if (k1 > k0) keep.push(k1);
  // And between two of them the sample furthest off the straight way from one to the other, until none is too far off.
  const sampleOf = (e) => (typeof e === 'number' ? e : e.at);
  for (let i = 0; i + 1 < keep.length;) {
    const k = furthestOff(p, floorAt, sampleOf(keep[i]), sampleOf(keep[i + 1]));
    if (k < 0) i++; else keep.splice(i + 1, 0, k);
  }
  // An end's last FACE_STEP along `facing`: a point that far in from it that way, with its bore and lines (tunnel.c: a
  // ring faces along the stretch from it), so the end ring, its cap past it and its room's end (cuts.js) face there.
  const sOf = (e) => (typeof e === 'number' ? p[e * TUBE_POINT + 2] : e.shift ? p[e.at * TUBE_POINT + 2] + e.ds
    : p[e.at * TUBE_POINT + 2] + (p[e.toward * TUBE_POINT + 2] - p[e.at * TUBE_POINT + 2]) * e.f);
  for (const end of [0, 1]) {
    const f = facing?.[end], k = end ? keep[keep.length - 1] : keep[0], next = end ? keep[keep.length - 2] : keep[1];
    if (!f || typeof k !== 'number' || next === undefined || !(Math.abs(sOf(next) - p[k * TUBE_POINT + 2]) > 2 * FACE_STEP)) continue;
    const step = end ? -FACE_STEP : FACE_STEP;
    keep.splice(end ? keep.length - 1 : 1, 0, { at: k, shift: [f[0] * step, f[1] * step], ds: step, bore: k });
  }
  const m0 = keep[Math.floor(keep.length / 2)], mid = (typeof m0 === 'number' ? m0 : m0.at) * TUBE_POINT;
  const origin = { lon: p[mid], lat: p[mid + 1], h: floorAt(p[mid + 2]) };
  origin.mx = mercX(origin.lon) * world;
  origin.my = mercY(origin.lat) * world;
  const out = new Float64Array(keep.length * POINT_DOUBLES);
  keep.forEach((e, i) => {
    // (A wall's point: where it is from its two samples, its bore and lines from one: wallAt. An end's facing point:
    // shifted from it, metres east and north.)
    const made = typeof e === 'object', k = made ? e.bore : e, o = k * TUBE_POINT, w = i * POINT_DOUBLES;
    let lon, lat, s;
    if (made && e.shift) {
      const a = e.at * TUBE_POINT;
      lon = p[a] + e.shift[0] / metresLon(p[a + 1]); lat = p[a + 1] + e.shift[1] / M_LAT; s = sOf(e);
    } else {
      const a = (made ? e.at : e) * TUBE_POINT, b = (made ? e.toward : e) * TUBE_POINT, f = made ? e.f : 0;
      lon = p[a] + (p[b] - p[a]) * f; lat = p[a + 1] + (p[b + 1] - p[a + 1]) * f; s = p[a + 2] + (p[b + 2] - p[a + 2]) * f;
    }
    out[w] = lon; out[w + 1] = lat; out[w + 2] = floorAt(s); out[w + 3] = s;
    out[w + 4] = mercX(lon) * world - origin.mx;
    out[w + 5] = mercY(lat) * world - origin.my;
    out[w + 6] = world / (EQUATOR * Math.cos((lat * Math.PI) / 180));
    out[w + 7] = p[o + 3];
    // How wide against one line: as its walls need to reach round its lines (groups.js: half their span either side of
    // the bore's middle), and as its floor needs to hold the outermost tracks TRACK_EDGE in from its edge (5.18g: a round
    // tube stretched only as wide as the walls need kept the Ceneri base tunnel's outer tracks 1.7 m in from their
    // lines, tunnel.c tracks_at: the east one a hand's width from the main one, rail by rail).
    out[w + 8] = boreWide(half, p[o + 4], low);
    // Its lines: how many, and each, metres right of the spine in order (one, the spine's, where none are known).
    out[w + 9] = L ? L[k * LINE_FLOATS] : 1;
    for (let i = 0; i < LINE_MOST; i++) out[w + 10 + i] = L ? L[k * LINE_FLOATS + 1 + i] : 0;
  });
  return { points: out, count: keep.length, origin };
}

/* The sample between samples a and b of a tube (TUBE_POINT numbers each) furthest off the straight way from the one to the
 * other, its floor against FLOOR_OFF, its place against LINE_OFF; -1 where all lie within them. */
function furthestOff(p, floorAt, a, b) {
  const at = (k, i) => p[k * TUBE_POINT + i], span = at(b, 2) - at(a, 2), m = metresLon(at(a, 1));
  if (b - a < 2 || !(span > 1e-6)) return -1;
  const dx = (at(b, 0) - at(a, 0)) * m, dy = (at(b, 1) - at(a, 1)) * M_LAT, l = Math.hypot(dx, dy) || 1, from = floorAt(at(a, 2)), rise = floorAt(at(b, 2)) - from;
  let most = 1, worst = -1;
  for (let k = a + 1; k < b; k++) {
    const x = (at(k, 0) - at(a, 0)) * m, y = (at(k, 1) - at(a, 1)) * M_LAT;
    const off = Math.max(Math.abs(floorAt(at(k, 2)) - from - (rise * (at(k, 2) - at(a, 2))) / span) / FLOOR_OFF, Math.abs(x * dy - y * dx) / l / LINE_OFF);
    if (off > most) { most = off; worst = k; }
  }
  return worst;
}

/** How wide a bore is against one line (its walls scaled out, sections.js outlineAt), where its lines spread `spread`
 *  metres either side of its middle: as its walls need round them, and as its floor (`low`: sections.js, one line's:
 *  `inner` between its kerbs, `full` where its walkways have given way; null: the walls only) needs to hold the
 *  outermost tracks TRACK_EDGE in from its edge, as tunnel.c tracks_at keeps them: from the kerbs while the walkways
 *  stand, from the walls where they are gone (5.18x: from the kerbs everywhere, the Ceneri base tunnel's bore at its
 *  north portal was 25.6 m wide where its tracks need 19 m, its sides over the ground beside them). A passage's
 *  (`low.free`, 5.22c) as its walls need only. */
export function boreWide(half, spread, low = null) {
  const walls = (half + spread) / half;
  if (low?.free) return walls;
  const inner = low?.inner ?? low?.half ?? 0, full = Math.max(inner, low?.full ?? low?.half ?? 0);
  if (!(inner > 0) || !(spread > 0.05)) return walls;
  const room = (w) => (inner + (full - inner) * (1 - walkwayAt(w))) * w - TRACK_EDGE;
  if (room(walls) >= spread) return walls;
  // (Its room grows with its width: halved down to a millimetre's width.)
  let lo = walls, hi = Math.max(walls, (spread + TRACK_EDGE) / inner);
  while (hi - lo > 1e-4) { const m = (lo + hi) / 2; if (room(m) >= spread) hi = m; else lo = m; }
  return hi;
}

/** How much of a tube's walkways stands where its bore is `wide` lines wide (tunnel.c walkway_at): all of it for one
 *  line, none from WALK_WIDE more, smoothly between. */
export function walkwayAt(wide) {
  const t = (wide - 1) / WALK_WIDE;
  return t <= 0 ? 1 : t >= 1 ? 0 : 1 - t * t * (3 - 2 * t);
}

/**
 * The mesh (on a decode thread).
 * @param core     the wasm core (core/wasm.js)
 * @param spec     { origin: [x, y, z] ECEF, ends: [MESH_END, MESH_END], spring, ringStep, collar, ceiling, and per end
 *                 (a pair, or one number for both): collarDepth (metres the tube runs on out of its portal to the
 *                 collar), shell (metres the collar's outer side runs back along it from the collar), wingTop
 *                 (metres up the wing walls' top at the collar, 0 none; by default the springline's and a metre),
 *                 rise (the floor's rise a metre out of the portal to the collar, its approach's; 0 by default);
 *                 overhead (metres up a railway's contact wire, its conductor rail over each track; 0 none), fanStep
 *                 (metres between a road tube's pairs of jet fans; 0 none), gauge (half a railway's gauge: its rails
 *                 over each track, 5.17o; 0 none), lampStep, lampA, lampH, lampSize (luminaires' housings, 5.17p;
 *                 lampStep 0 none), handrail (metres up a handrail runs along both walls, 5.17p; 0 none), cutting
 *                 (per end, 5.17u: null, or { len: metres out of the collar, half: metres from the bore's middle to
 *                 its walls, tops: Float32Array, its walls' tops over the floor, left and right, at as many places
 *                 evenly out to len, feet: the same of their feet (under the floor; CUT_FOOT under it by default,
 *                 5.17v), head: Float32Array(HEAD_N), its headwall's top over the floor across, wall to wall }),
 *                 bedTop (metres a railway's ballast bed stands over the floor, as the open track's, 5.18c; 0 drawn on
 *                 the floor), ceilFrom, ceilTo (metres along the tube its ventilation ceiling runs from and to,
 *                 sections.js ceilingSpan; from end to end by default), stairs (null, or { up: metres high a passage's
 *                 steps are where its floor climbs as stairs do, rail: metres over their edges a handrail runs }, 5.22c) }
 * @param points   meshPoints' points
 * @param profile  the cross-section (sections.js points)
 * @param copy     (Uint8Array) => a copy that can be handed over
 * @returns { vertices: Uint8Array, indices: Uint8Array (u32), vertexCount, indexCount, rings, stride (bytes a vertex) }
 */
/* A portal's cutting's headwall: its top's heights at as many places across (tunnel.c HEAD_N); its walls' foot under its
 * floor where the ground beside them is no lower (tunnel.c CUT_FOOT). */
export const HEAD_N = 9, CUT_FOOT = 0.3;

export function buildTunnelMesh(core, spec, points, profile, copy = (u8) => u8.slice()) {
  core.reset();
  const specSize = core.exports.tunnel_spec_size(), resultSize = core.exports.tunnel_result_size();
  const specOff = core.alloc(specSize);
  const pointsOff = core.write(new Uint8Array(points.buffer, points.byteOffset, points.byteLength));
  // (Each portal's cutting, 5.17t: its walls' tops, two a place, their feet (5.17v) and its headwall's HEAD_N, after the
  // profile's points.)
  const cuts = [0, 1].map((e) => {
    const c = spec.cutting?.[e];
    return c && c.len > 0 && c.half > 0 && c.tops?.length >= 4 && c.head?.length === HEAD_N ? c : null;
  });
  let extra = 0;
  for (const c of cuts) if (c) extra += 2 * c.tops.length + HEAD_N;
  let prof = profile;
  if (extra) {
    prof = new Float32Array(profile.length + extra);
    prof.set(profile);
    let at = profile.length;
    for (const c of cuts) {
      if (!c) continue;
      const feet = c.feet?.length === c.tops.length ? c.feet : new Float32Array(c.tops.length).fill(-CUT_FOOT);
      prof.set(c.tops, at); prof.set(feet, at + c.tops.length); prof.set(c.head, at + 2 * c.tops.length);
      at += 2 * c.tops.length + HEAD_N;
    }
  }
  const profileOff = core.write(new Uint8Array(prof.buffer, prof.byteOffset, prof.byteLength));
  const resOff = core.alloc(resultSize);
  const dv = new DataView(core.buffer, specOff, specSize);
  // tunnel.c TunnelSpec.
  const pair = (v, fallback) => (Array.isArray(v) ? v : [v ?? fallback[0], v ?? fallback[1]]);
  const depth = pair(spec.collarDepth, [0.5, 0.5]);
  const shell = pair(spec.shell, [depth[0] + 3, depth[1] + 3]);
  const wings = pair(spec.wingTop, [spec.spring + 1, spec.spring + 1]);
  const rise = pair(spec.rise, [0, 0]);
  dv.setUint32(0, points.length / POINT_DOUBLES, true);
  dv.setUint32(4, profile.length / 4, true);
  dv.setUint32(8, (spec.ends[0] & 3) | ((spec.ends[1] & 3) << 2) | ((spec.ends[0] >> 2) << 4) | ((spec.ends[1] >> 2) << 5), true);
  dv.setFloat32(12, spec.spring, true);
  dv.setFloat64(16, spec.origin[0], true);
  dv.setFloat64(24, spec.origin[1], true);
  dv.setFloat64(32, spec.origin[2], true);
  dv.setFloat32(40, spec.ringStep ?? 25, true);
  dv.setFloat32(44, spec.collar ?? 0.8, true);
  dv.setFloat32(48, spec.ceiling ?? 0, true);
  for (let e = 0; e < 2; e++) {
    dv.setFloat32(52 + 4 * e, depth[e], true);
    dv.setFloat32(60 + 4 * e, shell[e], true);
    dv.setFloat32(68 + 4 * e, wings[e], true);
    dv.setFloat32(76 + 4 * e, rise[e], true);
  }
  dv.setFloat32(84, spec.overhead ?? 0, true);
  dv.setFloat32(88, spec.fanStep ?? 0, true);
  dv.setFloat32(92, spec.gauge ?? 0, true);
  dv.setFloat32(96, spec.lampStep ?? 0, true);
  dv.setFloat32(100, spec.lampA ?? 0, true);
  dv.setFloat32(104, spec.lampH ?? 0, true);
  dv.setFloat32(108, spec.lampSize ?? 0, true);
  dv.setFloat32(112, spec.handrail ?? 0, true);
  dv.setFloat32(116, spec.floorHalf ?? 0, true);
  dv.setFloat32(120, spec.half ?? 0, true);
  dv.setFloat32(124, spec.kerb ?? 0, true);
  for (let e = 0; e < 2; e++) {
    const c = cuts[e];
    dv.setFloat32(128 + 4 * e, c ? c.len : 0, true);
    dv.setFloat32(136 + 4 * e, c ? c.half : 0, true);
    dv.setFloat32(144 + 4 * e, c ? c.tops.length / 2 : 0, true);
  }
  dv.setFloat32(152, spec.bedTop ?? 0, true);
  dv.setFloat32(156, spec.wallY ?? 0, true);
  dv.setFloat32(160, spec.ceilFrom ?? -1e9, true);
  dv.setFloat32(164, spec.ceilTo ?? 1e9, true);
  dv.setFloat32(168, spec.stairs?.up ?? 0, true);
  dv.setFloat32(172, spec.stairs?.rail ?? 0, true);
  const status = core.exports.tunnel_mesh(specOff, pointsOff, profileOff, resOff);
  core.sync();
  if (status !== 0) throw new Error(`tunnel mesh failed (${status})`);
  const r = new DataView(core.buffer, resOff, resultSize);
  const vertexCount = r.getUint32(0, true), indexCount = r.getUint32(4, true);
  const vOff = r.getUint32(8, true), iOff = r.getUint32(12, true), rings = r.getUint32(20, true);
  const stride = core.exports.tunnel_stride();
  return {
    vertices: copy(core.u8.subarray(vOff, vOff + vertexCount * stride)),
    indices: copy(core.u8.subarray(iOff, iOff + indexCount * 4)),
    vertexCount, indexCount, rings, stride,
  };
}
