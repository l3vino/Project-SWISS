/* cuts.js — the room a tube takes, as the terrain and what is built are cut
 * away from it (Stage 5.17d; the terrain 5.17e).
 *
 * His words (on 5.17c): "it should be able to traverse building walls (like
 * the underground castle wall)"; on 5.17d: "there is weird terrain
 * triangles/Parts inside the tunnel (so that tunnel is not cutting
 * cleanly)", "tunnels kind of disappear at certain view angles". Neither
 * the terrain nor the building layers know anything of the tunnels: the
 * ground over a shallow tube dips into it wherever its tiles are coarser or
 * its fit left it thin, and a castle's wall modelled down into the hill
 * stands across the railway's tunnel under it. So each tube's bore is a
 * chain of points along its middle at its floor, each with its outline
 * there (sections.js outlineAt: as wide as the mesh makes the bore at that
 * point), the mesh's own points (mesh.js meshPoints: straight between them,
 * as the mesh is), run on out of each portal to its collar and CUT_PAST
 * beyond (a wall the portal stands in; the terrain to the collar only: the
 * road in front of the portal is its own). Each tile drawn (passes/terrain.js, the
 * terrain at every level; passes/buildings.js) gets the segments of it that
 * reach its box, in its own frame (cutsInFrame): the terrain's in a slot of
 * its own (bore.wgsl, 5.17k), the buildings' in a storage buffer shared by
 * every tile; its fragments inside the bore are not drawn (terrain.wgsl,
 * buildings.wgsl fsCut). Where the ground stands DEEP metres over the vault
 * (a mountain over a tunnel), no tile reaches the bore and nothing is cut.
 * Where bores run into each other (5.17m, boreMeets), each tube's mesh is cut
 * the same way along the others (tunnel.wgsl fsMeet). Like Unity's terrain
 * holes, the room counts for the bodies too (tunnels.js boreAt, roomAt):
 * inside a bore the tunnel's floor holds them, not the terrain over it, and
 * the solids of what is built there are left alone.
 */

import { geodeticToEcef } from '../../core/math.js';
import { outlineAt } from './sections.js';
import { POINT_DOUBLES, MESH_END } from './mesh.js';

/* Doubles a cut point: its middle at the floor (earth-centred, metres), then its outline: the walls' half-width and
 * top, the arch's middle up, half-width and half-height (sections.js outlineAt; archA 0 a flat roof), the floor's
 * half-width between the walkways. */
export const CUT_DOUBLES = 9;
/* Metres the cut of what is built runs on beyond a portal's collar (tunnels.js roomAt: the controllers leave the
 * solids alone there too), and the terrain's (5.18p: past the step a line of ground ending square there makes, over
 * shape.c's END_SHARP: by a box starting 0.1 m in from its portal, the ground filled in over it stood across its mouth
 * from 0 to 0.1 m, seen from both sides). */
export const CUT_PAST = 1, MOUTH_PAST = 0.4;
/* Floats a segment in a tile's frame (bore.wgsl and buildings.wgsl Cut): its ends at the floor and their
 * half-widths, then each end's outline (top, archY, archA, archH), then the floor's half-width between the walkways
 * at each end, the walkways' height and the arch's lower half-height (outlineAt inner, kerb, lowR). A negative top:
 * the bore ends there (not run on a little past it, as where two segments meet). */
export const CUT_FLOATS = 20;
/* A slot of pieces (bore.wgsl CutSlot, bound with a dynamic offset: passes/terrain.js a tile's, passes/tunnels.js a
 * tube's): a 16-float header (its frame, how many, how far they reach) and CUT_MOST pieces, padded to the 256 bytes
 * dynamic offsets go by (WebGPU minUniformBufferOffsetAlignment). */
export const CUT_MOST = 31, CUT_HEADER = 16;
export const CUT_SLOT_FLOATS = Math.ceil((CUT_HEADER + CUT_MOST * CUT_FLOATS) / 64) * 64, CUT_SLOT_BYTES = CUT_SLOT_FLOATS * 4;
/* Metres round a piece's ends its bore may reach past its outline (cutsReach). */
const CUT_REACH = 0.5;
/* Metres of ground over the vault from which on nothing reaches into the bore. */
const DEEP = 30;
/* Point flags: deep under the ground; beyond a portal (the collar and CUT_PAST out of it); the end of a portal's first
 * piece, kept (thin); where the terrain's bore runs on MOUTH_PAST past the tube's mouth (5.18v: that piece of it cuts
 * the ground only from STRIP_FROM over the floor up, cutsInFrame). */
const FLAG_DEEP = 1, FLAG_BEYOND = 2, FLAG_END = 4, FLAG_MOUTH = 8;
/* Metres over the floor from which the bore's piece MOUTH_PAST past a tube's mouth cuts the ground (5.18v: it cut from
 * under the floor, and between the tube's floor and the way out of it lay a slit 0.4 m long with nothing in it, the
 * open track left out over it too; the step it is for, a line of ground ending square, stands over the floor). */
export const STRIP_FROM = 0.3;
/* Metres a portal's first piece runs in, the way the mesh's first ring there faces (along its line's first stretch,
 * tunnel.c): the terrain's bore ends on the portal's own plane (5.18m: the first piece ran 14 m in along the bore's
 * middle, which drifts right there, turned 0.78° against it; at the Ceneri base tunnel's north portal the cut began
 * 0.17 m inside the mouth at its left wall, where the ground steps up 3.4 m, and that sliver of the step stood in it). */
const END_PIECE = 1;
/* Metres a JOIN end's room runs on past it, along its last stretch (5.18m): to where its cap stands (tunnel.c
 * JOIN_CAP_OUT), over the 2 cm of the junction cavern's end wall it ends on (mesh.js WALL_THIN), which is left out of
 * the wall inside its room; its end and that last stretch kept as they are (thin: FLAG_END), facing as the mesh's end
 * does (mesh.js FACE_STEP). Ending exactly at its end, the room let the wall stand a hair past it in spots. */
const JOIN_PAST = 0.05;

const M_LAT = 111132;
const metresLon = (lat) => 111320 * Math.cos((lat * Math.PI) / 180);

/**
 * A tube's cut.
 * @param mp       mesh.js meshPoints' answer (points: lon, lat, floor, s, …, the bore's middle right of the line, how wide)
 * @param sec      its cross-section (sections.js)
 * @param ends     per end: { type (MESH_END), dirX, dirY (out of it, east and north), collar, rise, open (metres of
 *                 open approach from the collar to the portal as mapped), deck (whether its way goes on as a bridge) }
 *                 (collar, rise, open and deck only for a portal)
 * @param coverAt  (s along the tube) => metres of ground over its vault there (NaN not known), or null
 * @returns { points: Float64Array (CUT_DOUBLES each), flags: Uint8Array, count, centre: [x, y, z], radius (a
 *          bounding sphere round it), kerb, lowR (outlineAt's: the same all along), joins, decks (per end whether it
 *          opens into another, whether its way goes on as a bridge) }
 */
export function boreCut(mp, sec, ends, coverAt = null) {
  const p = mp.points, n = mp.count, out = [], flags = [];
  const put = (lon, lat, h, wide, flag) => {
    const e = geodeticToEcef(lon, lat, h), o = outlineAt(sec, wide);
    out.push(e[0], e[1], e[2], o.half, o.top, o.archY, o.archA, o.archH, o.inner);
    flags.push(flag);
  };
  const middle = (k) => middleOf(p, n, k);
  // Out of a portal: along its way out to the collar and CUT_PAST on, the floor rising as the approach does. The
  // terrain's bore runs on to MOUTH_PAST past the collar, a point of its own, kept (5.18o: it stopped at the portal as
  // mapped, and where the tube runs on out of it under a way crossing over its mouth, fit.js, the ground stood in the
  // tube's last 4 m by the Ceneri north portal, seen through the mouth and walked through; 5.18p: and past the mouth,
  // over the step the ground filled in over a short tube ends in), and one at the mouth itself, so that piece is its
  // own (STRIP_FROM). `first`: end 0's (the points run from it in).
  const beyond = (k, end, first) => {
    if (end.type !== MESH_END.PORTAL) return;
    const o = k * POINT_DOUBLES, [lon, lat] = middle(k), collar = Math.max(0, end.collar ?? 0);
    const at = (d, flag) => put(lon + (end.dirX * d) / metresLon(lat), lat + (end.dirY * d) / M_LAT, p[o + 2] + (end.rise ?? 0) * d, p[o + 8], flag);
    if (!first) { if (collar > 0.01) at(collar, FLAG_END); at(collar + MOUTH_PAST, FLAG_END | FLAG_MOUTH); }
    at(collar + CUT_PAST, FLAG_BEYOND);
    if (first) { at(collar + MOUTH_PAST, FLAG_END | FLAG_MOUTH); if (collar > 0.01) at(collar, FLAG_END); }
  };
  // A portal's first piece: END_PIECE in from its middle along its line's first stretch, its floor and width as the
  // mesh has them there.
  const inward = (k, j, end) => {
    if (end?.type !== MESH_END.PORTAL || n < 2) return;
    const o = k * POINT_DOUBLES, q = j * POINT_DOUBLES, m = metresLon(p[o + 1]);
    const dx = (p[q] - p[o]) * m, dy = (p[q + 1] - p[o + 1]) * M_LAT, l = Math.hypot(dx, dy);
    const d = Math.min(END_PIECE, l / 2);
    if (!(d > 0.1)) return;
    const [lon, lat] = middle(k), f = d / l;
    put(lon + (dx * f) / m, lat + (dy * f) / M_LAT, p[o + 2] + (p[q + 2] - p[o + 2]) * f, p[o + 8] + (p[q + 8] - p[o + 8]) * f, FLAG_END);
  };
  const covered = (k) => (coverAt ? coverAt(p[k * POINT_DOUBLES + 3]) : NaN);
  // A JOIN end's room JOIN_PAST on past it, along the stretch to it from the point before.
  const joined = [ends[0]?.type === MESH_END.JOIN && n >= 2, ends[1]?.type === MESH_END.JOIN && n >= 2];
  const past = (k, j) => {
    const o = k * POINT_DOUBLES, q = j * POINT_DOUBLES, m = metresLon(p[o + 1]);
    const dx = (p[o] - p[q]) * m, dy = (p[o + 1] - p[q + 1]) * M_LAT, l = Math.hypot(dx, dy);
    if (!(l > 1e-6)) return;
    const [lon, lat] = middle(k), f = JOIN_PAST / l;
    put(lon + (dx * f) / m, lat + (dy * f) / M_LAT, p[o + 2], p[o + 8], FLAG_END);
  };
  const flagOf = (k) => ((joined[0] && k <= 1) || (joined[1] && k >= n - 2) ? FLAG_END : covered(k) > DEEP ? FLAG_DEEP : 0);
  if (joined[0]) past(0, 1);
  beyond(0, ends[0], true);
  for (let k = 0; k < n; k++) {
    const [lon, lat] = middle(k), o = k * POINT_DOUBLES;
    // (The last portal's first piece before its own point.)
    if (k === n - 1 && k > 0) inward(k, k - 1, ends[1]);
    put(lon, lat, p[o + 2], p[o + 8], flagOf(k));
    if (k === 0) inward(0, 1, ends[0]);
  }
  beyond(n - 1, ends[1], false);
  if (joined[1]) past(n - 1, n - 2);
  const thinned = thin(out, flags);
  const points = Float64Array.from(thinned.points), count = points.length / CUT_DOUBLES;
  flags.length = 0;
  flags.push(...thinned.flags);
  const centre = [0, 0, 0];
  for (let i = 0; i < count; i++) for (let j = 0; j < 3; j++) centre[j] += points[i * CUT_DOUBLES + j] / count;
  let radius = 0, reach = 0;
  for (let i = 0; i < count; i++) {
    const o = i * CUT_DOUBLES;
    radius = Math.max(radius, Math.hypot(points[o] - centre[0], points[o + 1] - centre[1], points[o + 2] - centre[2]));
    reach = Math.max(reach, points[o + 3], points[o + 4], points[o + 5] + points[o + 7], points[o + 6]);
  }
  const o = outlineAt(sec, 1);
  return { points, flags: Uint8Array.from(flags), count, centre, radius: radius + reach, kerb: o.kerb, lowR: o.lowR,
    joins: [ends[0]?.type === MESH_END.JOIN, ends[1]?.type === MESH_END.JOIN], decks: [ends[0]?.deck === true, ends[1]?.deck === true] };
}

/* The middle of a bore at point k of meshPoints' points: its offset right of the line (as the line runs there). */
function middleOf(p, n, k) {
  const a = Math.max(0, k - 1) * POINT_DOUBLES, b = Math.min(n - 1, k + 1) * POINT_DOUBLES, o = k * POINT_DOUBLES;
  const m = metresLon(p[o + 1]);
  const dx = (p[b] - p[a]) * m, dy = (p[b + 1] - p[a + 1]) * M_LAT, l = Math.hypot(dx, dy) || 1, off = p[o + 7];
  return [p[o] + (off * dy) / l / m, p[o + 1] - (off * dx) / l / M_LAT];
}

/* Metres over the floor of an open approach the terrain is drawn as its floor up to (and as far under it). */
export const APRON_TOP = 0.6;
/* A railway's approach (apronPoints): the metres out of its portal as mapped it runs (5.17r); the metres in from there
 * it starts (5.18x8: the tube's lining starts where the ground has risen FACE_LEVEL over its floor, clips.js, at the
 * Ceneri base tunnel's north portal up to 2 m in, at the edges of its bore; ending at the portal, the approach left
 * the ground between uncovered, and the photo's shadow of the real portal's left wall showed there, a dark patch at the
 * foot of the tube's left wall); and the metres it reaches past the bore's widest either side (5.18x8: where the real
 * portal's walls and their shadows lie in the photo; at the Ceneri the left wall's shadow ran 0.5 m past it, by the
 * 292 m tube's portal at Bellinzona the dark ground under the cliff beside the track 2.5 m). */
export const APRON_OUT = 20, APRON_IN = 3, APRON_BESIDE = 2.5;

/**
 * A railway's approach in front of a portal (5.17r; addAprons draws it): from APRON_IN in from the portal as mapped to
 * APRON_OUT out, on the floor's slope there, about the bore's middle. In meshPoints' layout: a middle lies right of the
 * way the points run, and these run out of the portal, so at a tube's first end (the tube running in) it is turned (up
 * to 5.18x7 it was not: the Ceneri base tunnel's approach lay 6.1 m left of its bore, whose middle is 3.05 m right of
 * the line there).
 * @param end     the tube's end: lon, lat, and dirX, dirY (east, north) the way out of it
 * @param first   whether it is the tube's first end
 * @param floor   the floor's height at the portal, metres above the ellipsoid
 * @param rise    metres the approach rises for each metre out
 * @param at      metres along the tube the portal is (0 or the tube's length)
 * @param middle  metres right of the line (as the tube runs) the bore's middle is there
 * @param wide    how wide the bore is there against one line (meshPoints)
 * @returns meshPoints' answer, two points
 */
export function apronPoints(end, first, floor, rise, at, middle, wide) {
  const points = new Float64Array(2 * POINT_DOUBLES), m = metresLon(end.lat);
  for (let k = 0; k < 2; k++) {
    const d = k ? APRON_OUT : -APRON_IN, o = k * POINT_DOUBLES;
    points[o] = end.lon + (end.dirX * d) / m; points[o + 1] = end.lat + (end.dirY * d) / M_LAT; points[o + 2] = floor + rise * d;
    points[o + 3] = first ? -d : at + d; points[o + 7] = first ? -middle : middle; points[o + 8] = wide || 1; points[o + 9] = 1;
  }
  return { points, count: 2 };
}

/**
 * The approaches in front of a tube drawn as its floor (5.17n; since 5.18u only a railway's, apronPoints: up to 5.18t
 * also the open cutting in front of a short tube, from its portal as mapped to where it started): where the ground lies
 * near the floor there, the photo shows the real portal's shadow and walls (his words on 5.17m: "there is still terrain
 * on the track"). Their floors, as wide as the bore at its widest and APRON_BESIDE more either side (5.18x8; up to then
 * as its floor between the walkways, at the Ceneri 5.23 m of its 9.49 m, its wall leaning out over the ground there),
 * are drawn as the tube's (terrain.wgsl: the tunnel's own roads and tracks on them), pieces of the terrain's slot marked
 * by a negative kerb; nothing is cut there. Kept on the cut (`aprons`), its sphere grown round them.
 * @param cut     boreCut's answer
 * @param aprons  meshPoints' answers, one an approach (their floors as the approach runs)
 * @param sec     the tube's section
 */
export function addAprons(cut, aprons, sec) {
  cut.aprons = aprons.filter((mp) => mp.count >= 2).map((mp) => {
    const p = mp.points, n = mp.count, out = [];
    for (let k = 0; k < n; k++) {
      const [lon, lat] = middleOf(p, n, k), o = k * POINT_DOUBLES, e = geodeticToEcef(lon, lat, p[o + 2]), w = outlineAt(sec, p[o + 8]);
      const half = Math.max(w.half, w.archA) + APRON_BESIDE;
      out.push(e[0], e[1], e[2], half, APRON_TOP, 0, 0, 0, half);
      cut.radius = Math.max(cut.radius, Math.hypot(e[0] - cut.centre[0], e[1] - cut.centre[1], e[2] - cut.centre[2]) + half + APRON_TOP);
    }
    return { points: Float64Array.from(out), count: n, kerb: -1, lowR: 0 };
  });
  return cut;
}

/* The ground in front of a road tunnel (addFronts): metres in from its mouth it is looked for at most (clips.js frontOf
 * starts its walkways before that); how high over the floor its pieces reach; their kerb field less their ways
 * (terrain.wgsl tells them by it); the metres along after which its markings repeat (vector.wgsl vtRoadMarks). */
export const FRONT_IN = 16;
const FRONT_TOP = 0.6, FRONT_KIND = -2, FRONT_REPEAT = 18;

/**
 * The ground in front of where a road tunnel's hillside starts, which stays (5.18x's third fix, his words on 5.18x: "in
 * locarno there is this weird 'floating' piece at the entrance": the terrain was cut from the portal as mapped in, 4 to
 * 5.5 m in front of the cliff at Solduno, and the tube's floor and kerbs lay there instead): pieces of the terrain's
 * slot along the bore from its mouth FRONT_IN in (half its tube at most), as wide as its walls. Pixel by pixel
 * terrain.wgsl keeps there what lies at the floor's height, drawn as the road, and under the kerbs' top beside it: only
 * ground with nothing over it (it is one surface) ever does. A piece's outline fields carry what that road is drawn
 * from: archY the metres along the tube (whole FRONT_REPEATs less, under 0), archH the metres in from the mouth (under
 * 0 too: how far a piece reaches up is reckoned from the two, cutsReach), archA how far in from the mouth that ground
 * is its road however it slopes (withFrontFlat; 0 until its tube's grid there is made), its kerb field FRONT_KIND less
 * the road's ways, its lowR field the walkways' height. Kept on the cut (`fronts`, each with its `end`).
 * @param cut     boreCut's answer
 * @param fronts  per end null (no road tunnel's portal) or { ways (1 or 2), length (the tube's), collar (metres it runs on
 *                out of the portal) }
 */
export function addFronts(cut, fronts) {
  const D = CUT_DOUBLES, p = cut.points;
  cut.fronts = [];
  fronts.forEach((q, e) => {
    if (!q) return;
    const step = e ? -1 : 1, to = Math.min(FRONT_IN, q.collar + q.length / 2), most = e ? q.length + q.collar : to - q.collar;
    const shift = FRONT_REPEAT * Math.ceil((most + 1) / FRONT_REPEAT), out = [];
    // The point `f` of the way from point o to point i, d metres in from the mouth.
    const put = (o, i, f, d) => {
      const at = (k) => p[o * D + k] + (p[i * D + k] - p[o * D + k]) * f;
      out.push(at(0), at(1), at(2), at(3), FRONT_TOP, (e ? q.length + q.collar - d : d - q.collar) - shift, 0, -d, at(8));
    };
    // From the mouth in (past the points out in front of it).
    let i = e ? cut.count - 1 : 0, d = 0;
    while (i >= 0 && i < cut.count && cut.flags[i] & (FLAG_BEYOND | FLAG_MOUTH)) i += step;
    if (i < 0 || i >= cut.count) return;
    put(i, i, 0, 0);
    for (let o = i; d < to - 0.01 && o + step >= 0 && o + step < cut.count; o += step) {
      const j = o + step, l = Math.hypot(p[j * D] - p[o * D], p[j * D + 1] - p[o * D + 1], p[j * D + 2] - p[o * D + 2]);
      if (!(l > 1e-6)) continue;
      const f = Math.min(1, (to - d) / l);
      d += l * f;
      put(o, j, f, d);
    }
    const chain = thin(out, new Uint8Array(out.length / D)), count = chain.points.length / D;
    if (count >= 2) cut.fronts.push({ points: Float64Array.from(chain.points), count, kerb: FRONT_KIND - q.ways, lowR: cut.kerb, end: e });
  });
  return cut;
}

/**
 * A cut whose ground in front of its road tunnel's portal e is its road however it slopes up to `flat` metres in from
 * the mouth (clips.js frontOf: where its hillside starts; terrain.wgsl keeps it there up to FRONT_LEVEL over the floor,
 * steep or not: at Solduno a 10 cm step in that ground was cut as a hillside's foot, a hole in the road at the mouth): a
 * new cut, so the slots holding it are made again, or this one where its pieces carry that already.
 */
export function withFrontFlat(cut, e, flat) {
  const k = cut.fronts ? cut.fronts.findIndex((f) => f.end === e) : -1, f = k >= 0 ? cut.fronts[k] : null;
  if (!f || Math.abs(f.points[6] - flat) < 0.01) return cut;
  const points = Float64Array.from(f.points), fronts = cut.fronts.slice();
  for (let i = 0; i < f.count; i++) points[i * CUT_DOUBLES + 6] = flat;
  fronts[k] = { ...f, points };
  return { ...cut, fronts };
}

/* A bore's points without those it runs straight through (5.17k): a point goes where it lies within MERGE_OFF of the
 * line between the points kept either side of it (5 cm: the terrain is cut within that of the bore), its outline within
 * MERGE_OUT of that line's, with the same flags as
 * both, and the two no further apart than MERGE_LONG. The mesh has a ring every couple of metres, and a tile's pixels
 * look at each piece that reaches it (passes/terrain.js: at most CUT_MOST a tile, the nearest first; 1686 pieces over
 * 14 tiles where his GPU was reset in 5.17h): now a few a tube where it runs straight. */
const MERGE_OFF = 0.05, MERGE_OUT = 0.02, MERGE_LONG = 150;

function thin(pts, flags) {
  const n = flags.length, D = CUT_DOUBLES, keep = [0];
  if (n < 3) return { points: pts, flags: [...flags] };
  const straight = (i, j) => {
    const a = i * D, b = j * D;
    const dx = pts[b] - pts[a], dy = pts[b + 1] - pts[a + 1], dz = pts[b + 2] - pts[a + 2], l2 = dx * dx + dy * dy + dz * dz;
    if (l2 > MERGE_LONG * MERGE_LONG || flags[j] !== flags[i]) return false;
    for (let k = i + 1; k < j; k++) {
      if (flags[k] !== flags[i]) return false;
      const o = k * D;
      const t = l2 > 1e-9 ? ((pts[o] - pts[a]) * dx + (pts[o + 1] - pts[a + 1]) * dy + (pts[o + 2] - pts[a + 2]) * dz) / l2 : 0;
      if (t < 0 || t > 1) return false;
      if (Math.hypot(pts[o] - pts[a] - dx * t, pts[o + 1] - pts[a + 1] - dy * t, pts[o + 2] - pts[a + 2] - dz * t) > MERGE_OFF) return false;
      for (let q = 3; q < D; q++) if (Math.abs(pts[o + q] - (pts[a + q] + (pts[b + q] - pts[a + q]) * t)) > MERGE_OUT) return false;
    }
    return true;
  };
  for (let i = 0; i < n - 1;) {
    let j = i + 1;
    while (j + 1 < n && straight(i, j + 1)) j++;
    keep.push(j);
    i = j;
  }
  const points = [], kept = [];
  for (const k of keep) { for (let q = 0; q < D; q++) points.push(pts[k * D + q]); kept.push(flags[k]); }
  return { points, flags: kept };
}

/**
 * The cuts whose bounding spheres reach a box in a frame (as cutsInFrame tests them first), into `out`: a tile's cut
 * data depends on these alone, so where they are the same cuts as before (the tubes changed elsewhere) it is kept
 * (5.19a: up to 5.18b every tile drawn made its data again whenever any tube anywhere changed).
 */
export function cutsNear(cuts, frame, lo, size, out = []) {
  out.length = 0;
  const o = frame.origin, e = frame.east, n = frame.north, u = frame.up;
  const cx = lo[0] + size[0] / 2, cy = lo[1] + size[1] / 2, cz = lo[2] + size[2] / 2;
  const mx = o[0] + e[0] * cx + n[0] * cy + u[0] * cz, my = o[1] + e[1] * cx + n[1] * cy + u[1] * cz, mz = o[2] + e[2] * cx + n[2] * cy + u[2] * cz;
  const reach = Math.hypot(size[0], size[1], size[2]) / 2 + MARGIN;
  for (const cut of cuts) {
    if (Math.hypot(cut.centre[0] - mx, cut.centre[1] - my, cut.centre[2] - mz) <= cut.radius + reach) out.push(cut);
  }
  return out;
}

/** Whether two lists hold the same things in the same order. */
export function sameList(a, b) {
  if (!a || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/**
 * The segments of the bores that reach a box, in its frame (CUT_FLOATS each), appended to `out` (an array).
 * @param cuts    boreCut answers
 * @param frame   { origin: [x, y, z] earth-centred, east, north, up: unit vectors }: the tile's
 * @param lo, size  the box in that frame (metres: its least corner and its size)
 * @param terrain  true: the terrain's (the bore not run on beyond its portals, nor past its ends); false: what is built's
 * @returns out
 */
export function cutsInFrame(cuts, frame, lo, size, terrain, out = []) {
  const o = frame.origin, e = frame.east, n = frame.north, u = frame.up;
  // The box's middle, earth-centred, and half its diagonal.
  const cx = lo[0] + size[0] / 2, cy = lo[1] + size[1] / 2, cz = lo[2] + size[2] / 2;
  const mid = [0, 1, 2].map((k) => o[k] + e[k] * cx + n[k] * cy + u[k] * cz);
  const reach = Math.hypot(size[0], size[1], size[2]) / 2 + MARGIN;
  const a = [0, 0, 0], b = [0, 0, 0];
  const local = (p, i, q) => {
    const dx = p[i] - o[0], dy = p[i + 1] - o[1], dz = p[i + 2] - o[2];
    q[0] = dx * e[0] + dy * e[1] + dz * e[2];
    q[1] = dx * n[0] + dy * n[1] + dz * n[2];
    q[2] = dx * u[0] + dy * u[1] + dz * u[2];
  };
  for (const cut of cuts) {
    if (Math.hypot(cut.centre[0] - mid[0], cut.centre[1] - mid[1], cut.centre[2] - mid[2]) > cut.radius + reach) continue;
    const p = cut.points, f = cut.flags;
    // The first and last points it runs between: the terrain's not those beyond the portals; what is built's none past
    // a mouth whose way goes on as a bridge (5.18x: the last 1.25 m of the deck were cut away in front of it with the
    // walls it is for, a ditch across the road at the Mappo-Morettina tunnel's end by the lake, nothing to walk on).
    const past = cut.decks.map((deck) => (terrain ? FLAG_BEYOND : deck ? FLAG_BEYOND | FLAG_MOUTH : 0));
    let first = 0, last = cut.count - 1;
    while (first < last && f[first] & past[0]) first++;
    while (last > first && f[last] & past[1]) last--;
    // (The piece past a mouth, the terrain's: see below.)
    const stripAt = (i) => i > first && i <= last && ((f[i - 1] | f[i]) & FLAG_MOUTH) !== 0;
    for (let i = first + 1; i <= last; i++) {
      const pa = (i - 1) * CUT_DOUBLES, pb = i * CUT_DOUBLES;
      if (f[i - 1] & f[i] & FLAG_DEEP) continue;
      local(p, pa, a);
      local(p, pb, b);
      // The segment's box: its ends, as wide as its outline and as high as its crown.
      const side = Math.max(p[pa + 3], p[pa + 6], p[pb + 3], p[pb + 6]) + MARGIN;
      const top = Math.max(p[pa + 4], p[pa + 5] + p[pa + 7], p[pb + 4], p[pb + 5] + p[pb + 7]) + MARGIN;
      if (Math.min(a[0], b[0]) - side > lo[0] + size[0] || Math.max(a[0], b[0]) + side < lo[0]) continue;
      if (Math.min(a[1], b[1]) - side > lo[1] + size[1] || Math.max(a[1], b[1]) + side < lo[1]) continue;
      if (Math.min(a[2], b[2]) - MARGIN > lo[2] + size[2] || Math.max(a[2], b[2]) + top < lo[2]) continue;
      // The terrain's bore ends exactly at its first and last points; its pieces carry the headroom the tube needs
      // where the others carry its walkways' height (terrain.wgsl inBore: ground lying gently over the tube that high
      // stays as its roof, 5.18u), and where the floor's half-width between the walkways goes (unused there), the
      // height they cut the ground from: STRIP_FROM for the piece past a mouth (5.18v), else 0 (from under the floor).
      // The tube's own piece next to it ends exactly at the mouth, as at the bore's ends: running on a quarter metre
      // into it, as pieces do into the next (bore.wgsl cutAt), it cut the ground there from under the floor and left
      // out the open track, a slot 0.25 m wide across every track at the Ceneri north portal (5.18v's fix).
      const strip = terrain ? (stripAt(i) ? STRIP_FROM : 0) : null;
      // (What is built's ends exactly at such a mouth too.)
      const endA = terrain ? i - 1 === first || (!stripAt(i) && stripAt(i - 1)) : i - 1 === first && cut.decks[0];
      const endB = terrain ? i === last || (!stripAt(i) && stripAt(i + 1)) : i === last && cut.decks[1];
      pushPiece(out, cut, pa, pb, a, b, endA, endB, false, terrain ? cut.clear ?? 0 : cut.kerb, strip);
    }
    // Its open approaches' floors and the ground in front of a road tunnel's (the terrain's only).
    for (const ap of terrain ? [...(cut.aprons ?? []), ...(cut.fronts ?? [])] : []) {
      const q = ap.points;
      for (let i = 1; i < ap.count; i++) {
        const pa = (i - 1) * CUT_DOUBLES, pb = i * CUT_DOUBLES;
        local(q, pa, a);
        local(q, pb, b);
        const side = Math.max(q[pa + 3], q[pb + 3], q[pa + 6], q[pb + 6]) + MARGIN;
        const top = Math.max(q[pa + 4], q[pb + 4], q[pa + 5] + q[pa + 7], q[pb + 5] + q[pb + 7]) + MARGIN;
        if (Math.min(a[0], b[0]) - side > lo[0] + size[0] || Math.max(a[0], b[0]) + side < lo[0]) continue;
        if (Math.min(a[1], b[1]) - side > lo[1] + size[1] || Math.max(a[1], b[1]) + side < lo[1]) continue;
        if (Math.min(a[2], b[2]) - APRON_TOP - MARGIN > lo[2] + size[2] || Math.max(a[2], b[2]) + top < lo[2]) continue;
        pushPiece(out, ap, pa, pb, a, b, i === 1, i === ap.count - 1);
      }
    }
  }
  return out;
}

/* Metres round a box a segment still counts as reaching it. */
const MARGIN = 0.5;

/* A piece (bore.wgsl Cut) from point pa to point pb of a cut's points, its ends a and b already in the frame: their
 * outlines; endA, endB: the bore ends there (a negative top); `kerb` its kerb field (the terrain's: the headroom);
 * `inner` in place of its floor's half-width at both ends where given (the terrain's: the height it cuts from). */
function pushPiece(out, cut, pa, pb, a, b, endA, endB, main = false, kerb = cut.kerb, inner = null) {
  const p = cut.points;
  out.push(a[0], a[1], a[2], p[pa + 3], b[0], b[1], b[2], p[pb + 3],
    (endA ? -1 : 1) * p[pa + 4], p[pa + 5], p[pa + 6], p[pa + 7], (endB ? -1 : 1) * p[pb + 4], p[pb + 5], p[pb + 6], p[pb + 7],
    inner ?? p[pa + 8], inner ?? p[pb + 8], kerb, main ? -1 - cut.lowR : cut.lowR);
}

/* Whether bore A opens into bore B: one of A's JOIN ends lies within B's reach (its pieces' half-width and a metre of
 * its floor line), so A is a branch of B, whose tracks run on to the switch (tunnel.wgsl inMain, 5.17q). */
function opensInto(A, B) {
  for (const e of [0, 1]) {
    if (!A.joins?.[e]) continue;
    const o = (e ? A.count - 1 : 0) * CUT_DOUBLES;
    for (let k = 0; k + 1 < B.count; k++) {
      const pa = k * CUT_DOUBLES, pb = pa + CUT_DOUBLES, P = B.points, Q = A.points;
      const dx = P[pb] - P[pa], dy = P[pb + 1] - P[pa + 1], dz = P[pb + 2] - P[pa + 2], l2 = dx * dx + dy * dy + dz * dz;
      const t = l2 > 0 ? Math.min(1, Math.max(0, ((Q[o] - P[pa]) * dx + (Q[o + 1] - P[pa + 1]) * dy + (Q[o + 2] - P[pa + 2]) * dz) / l2)) : 0;
      const d = Math.hypot(Q[o] - P[pa] - dx * t, Q[o + 1] - P[pa + 1] - dy * t, Q[o + 2] - P[pa + 2] - dz * t);
      if (d <= Math.max(P[pa + 3], P[pb + 3]) + 1) return true;
    }
  }
  return false;
}

/* How far a slot's pieces reach (their frame): { widest, top, box: [least east, north, most east, north] }. */
export function cutsReach(out) {
  let widest = 0, top = -Infinity;
  const box = [Infinity, Infinity, -Infinity, -Infinity];
  for (let k = 0; k < out.length; k += CUT_FLOATS) {
    widest = Math.max(widest, out[k + 3], out[k + 7], out[k + 10], out[k + 14]);
    for (let e = 0; e < 2; e++) {
      const p = k + 4 * e, o = k + 8 + 4 * e, r = Math.max(out[p + 3], out[o + 2]) + CUT_REACH;
      box[0] = Math.min(box[0], out[p] - r); box[1] = Math.min(box[1], out[p + 1] - r);
      box[2] = Math.max(box[2], out[p] + r); box[3] = Math.max(box[3], out[p + 1] + r);
      top = Math.max(top, out[p + 2] + Math.max(Math.abs(out[o]), out[o + 1] + out[o + 3]) + CUT_REACH);
    }
  }
  return { widest, top, box: Float32Array.from(box) };
}

/* A slot's pieces, the nearest the camera first (in place). f: their frame (origin, east, north). */
export function nearestFirst(out, f, camera) {
  const dx = camera[0] - f.origin[0], dy = camera[1] - f.origin[1], dz = camera[2] - f.origin[2];
  const cx = dx * f.east[0] + dy * f.east[1] + dz * f.east[2], cy = dx * f.north[0] + dy * f.north[1] + dz * f.north[2];
  const n = out.length / CUT_FLOATS, order = [];
  for (let i = 0; i < n; i++) {
    const k = i * CUT_FLOATS, mx = (out[k] + out[k + 4]) / 2 - cx, my = (out[k + 1] + out[k + 5]) / 2 - cy;
    order.push([mx * mx + my * my, i]);
  }
  order.sort((a, b) => a[0] - b[0]);
  const copy = out.slice();
  order.forEach(([, i], j) => { for (let q = 0; q < CUT_FLOATS; q++) out[j * CUT_FLOATS + q] = copy[i * CUT_FLOATS + q]; });
}

/* Metres more than both pieces' reach two pieces may be apart and still count as meeting (boreMeets). */
const MEET_MARGIN = 0.5;

/**
 * Where bores run into each other (5.17m; his words on 5.17l: "count for tunnels merging, or 2 tunnels near
 * eachother and then merging"): a branch opening into its main tube, carriageways or tracks joining, two tubes side
 * by side that become one. Each tube's mesh is whole in itself, walls, floor and vault (a JOIN end is left open,
 * tunnel.c), so where two overlap each stands inside the other's room; each now leaves out what of it lies inside
 * the other's bore (tunnel.wgsl fsMeet), and what is left is one room. Here: for each cut, the pieces of the others
 * near enough to reach into it (their segments within both reaches of one of its own).
 * @param cuts  boreCut answers (one per mesh)
 * @returns per cut, the others reaching into it: [{ other: index into cuts, pieces: [segment index, …] }]
 */
export function boreMeets(cuts) {
  const out = cuts.map(() => []);
  const reach = cuts.map(pieceReach);
  for (let i = 0; i < cuts.length; i++) {
    for (let j = i + 1; j < cuts.length; j++) {
      const A = cuts[i], B = cuts[j];
      if (Math.hypot(A.centre[0] - B.centre[0], A.centre[1] - B.centre[1], A.centre[2] - B.centre[2]) > A.radius + B.radius) continue;
      const inA = new Set(), inB = new Set();
      for (let a = 1; a < A.count; a++) {
        for (let b = 1; b < B.count; b++) {
          if (segmentGap(A.points, a - 1, B.points, b - 1) > reach[i][a - 1] + reach[j][b - 1] + MEET_MARGIN) continue;
          inA.add(a - 1);
          inB.add(b - 1);
        }
      }
      if (inB.size) out[i].push({ other: j, pieces: [...inB].sort((x, y) => x - y), main: opensInto(A, B) });
      if (inA.size) out[j].push({ other: i, pieces: [...inA].sort((x, y) => x - y), main: opensInto(B, A) });
    }
  }
  return out;
}

/**
 * The pieces of the other bores that reach into one (boreMeets), in its mesh's frame (CUT_FLOATS each), appended to
 * `out`. Each bore ends at its own first and last points (a JOIN end opens into the other; no quarter metre past it).
 * @param cuts   boreCut answers
 * @param meets  boreMeets(cuts)[i]: those reaching into bore i
 * @param frame  { origin: [x, y, z] earth-centred, east, north, up }: its mesh's
 */
export function meetsInFrame(cuts, meets, frame, out = []) {
  const o = frame.origin, e = frame.east, n = frame.north, u = frame.up, a = [0, 0, 0], b = [0, 0, 0];
  const local = (p, k, q) => {
    const dx = p[k] - o[0], dy = p[k + 1] - o[1], dz = p[k + 2] - o[2];
    q[0] = dx * e[0] + dy * e[1] + dz * e[2];
    q[1] = dx * n[0] + dy * n[1] + dz * n[2];
    q[2] = dx * u[0] + dy * u[1] + dz * u[2];
  };
  for (const { other, pieces, main } of meets) {
    const c = cuts[other], p = c.points;
    for (const k of pieces) {
      const pa = k * CUT_DOUBLES, pb = (k + 1) * CUT_DOUBLES;
      local(p, pa, a);
      local(p, pb, b);
      pushPiece(out, c, pa, pb, a, b, k === 0, k + 1 === c.count - 1, main);
    }
  }
  return out;
}

/* How far each of a cut's pieces (from point k to k + 1) reaches from its floor line: its outline's widest and
 * highest, the hypotenuse of the two. */
function pieceReach(cut) {
  const p = cut.points, n = cut.count, out = new Float64Array(Math.max(0, n - 1));
  const of = (o) => Math.hypot(Math.max(p[o + 3], p[o + 6]), Math.max(p[o + 4], p[o + 5] + p[o + 7]));
  for (let k = 0; k + 1 < n; k++) out[k] = Math.max(of(k * CUT_DOUBLES), of((k + 1) * CUT_DOUBLES));
  return out;
}

/* The least distance between segment a (points a, a + 1 of P) and segment b (points b, b + 1 of Q): Ericson,
 * Real-Time Collision Detection, 5.1.9. */
function segmentGap(P, a, Q, b) {
  const p = a * CUT_DOUBLES, q = p + CUT_DOUBLES, r = b * CUT_DOUBLES, s = r + CUT_DOUBLES;
  const d1x = P[q] - P[p], d1y = P[q + 1] - P[p + 1], d1z = P[q + 2] - P[p + 2];
  const d2x = Q[s] - Q[r], d2y = Q[s + 1] - Q[r + 1], d2z = Q[s + 2] - Q[r + 2];
  const rx = P[p] - Q[r], ry = P[p + 1] - Q[r + 1], rz = P[p + 2] - Q[r + 2];
  const aa = d1x * d1x + d1y * d1y + d1z * d1z, ee = d2x * d2x + d2y * d2y + d2z * d2z, f = d2x * rx + d2y * ry + d2z * rz;
  let t1 = 0, t2 = 0;
  if (aa < 1e-9 && ee < 1e-9) { t1 = 0; t2 = 0; }
  else if (aa < 1e-9) { t2 = clamp01(f / ee); }
  else {
    const c = d1x * rx + d1y * ry + d1z * rz;
    if (ee < 1e-9) { t1 = clamp01(-c / aa); }
    else {
      const bb = d1x * d2x + d1y * d2y + d1z * d2z, den = aa * ee - bb * bb;
      t1 = den > 1e-12 ? clamp01((bb * f - c * ee) / den) : 0;
      t2 = (bb * t1 + f) / ee;
      if (t2 < 0) { t2 = 0; t1 = clamp01(-c / aa); }
      else if (t2 > 1) { t2 = 1; t1 = clamp01((bb - c) / aa); }
    }
  }
  return Math.hypot(rx + d1x * t1 - d2x * t2, ry + d1y * t1 - d2y * t2, rz + d1z * t1 - d2z * t2);
}

const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
