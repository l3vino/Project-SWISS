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
 * point) and the way the mesh faces there, the mesh's own points (mesh.js
 * meshPoints: straight between them, as the mesh is), run on CUT_PAST out of
 * each mouth (a wall the portal stands in; the terrain to MOUTH_PAST: the road
 * in front of the portal is its own). From a
 * point to the next lies a piece, ending on the planes the mesh's rings stand
 * in there (5.22a: where the bore turns, two pieces meet on one plane, no wedge
 * of ground between them). Each tile drawn (passes/terrain.js, the terrain at
 * every level; passes/buildings.js) gets the pieces of it that reach its box,
 * in its own frame (cutsInFrame): the terrain's in a slot of its own
 * (bore.wgsl, 5.17k), the buildings' in a storage buffer shared by every tile;
 * its fragments inside the bore (cut.wgsl: one test for all) are not drawn
 * (terrain.wgsl, buildings.wgsl fsCut). Where the ground stands DEEP metres
 * over the vault (a mountain over a tunnel), no tile reaches the bore and
 * nothing is cut.
 * Where bores run into each other (5.17m, boreMeets), each tube's mesh is cut
 * the same way along the others (tunnel.wgsl fsMeet). Like Unity's terrain
 * holes, the room counts for the bodies too (placed.js boreAt, roomAt):
 * inside a bore the tunnel's floor holds them, not the terrain over it, and
 * the solids of what is built there are left alone.
 */

import { geodeticToEcef } from '../../core/math.js';
import { outlineAt } from './sections.js';
import { POINT_DOUBLES, FACE_STEP, MESH_END } from './mesh.js';

/* Doubles a cut point: its middle at the floor (earth-centred, metres), then its outline: the walls' half-width and
 * top, the arch's middle up, half-width and half-height (sections.js outlineAt; archA 0 a flat roof), the floor's
 * half-width between the walkways; then the way the mesh faces there, east and north (wayAt). The outline's are those
 * from OUTLINE_AT up to WAY_AT. */
export const CUT_DOUBLES = 11;
const OUTLINE_AT = 3, WAY_AT = 9;
/* Metres the cut of what is built runs on beyond a mouth (placed.js roomAt: the controllers leave the solids alone
 * there too), and the terrain's (5.18p: past the step a line of ground ending square there makes, over
 * shape.c's END_SHARP: by a box starting 0.1 m in from its portal, the ground filled in over it stood across its mouth
 * from 0 to 0.1 m, seen from both sides). */
export const CUT_PAST = 1.25, MOUTH_PAST = 0.4;
/* Floats a piece in a tile's frame (cut.wgsl Cut): its ends at the floor and their half-widths, then each end's outline
 * (top, archY, archA, archH), the floor's half-width between the walkways at each end, the walkways' height and the
 * arch's lower half-height (outlineAt inner, kerb, lowR), and how its ends lie: the metres it runs on before the one and
 * past the other, then how much further for each metre right of its way (pushPiece; LEAN_AT on). */
export const CUT_FLOATS = 24;
const LEAN_AT = 22;
/* Whose floor and ceiling stay whole where the rooms of a mesh and of a bore in its slot meet (meetOf): neither's, the
 * bore's, the mesh's. STAYS_STEP times that is added to the piece's lowR (cut.wgsl staysOf). */
export const STAYS = { NEITHER: 0, BORE: 1, MESH: 2 };
const STAYS_STEP = 100;
/* A slot of pieces (bore.wgsl CutSlot, bound with a dynamic offset: passes/terrain.js a tile's, passes/tunnels.js a
 * tube's): a 16-float header (its frame, how many, how far they reach) and CUT_MOST pieces, padded to the 256 bytes
 * dynamic offsets go by (WebGPU minUniformBufferOffsetAlignment). (31 up to 5.18y: a tile 53 m wide by Lugano's station
 * needed 37, and ground stood in the tubes the last of them were for.) */
export const CUT_MOST = 63, CUT_HEADER = 16;
export const CUT_SLOT_FLOATS = Math.ceil((CUT_HEADER + CUT_MOST * CUT_FLOATS) / 64) * 64, CUT_SLOT_BYTES = CUT_SLOT_FLOATS * 4;
/* Metres a piece runs on into the next: both end on one plane, so only a rounding error could stand between them (a
 * quarter metre up to 5.18y, when they ended square). One no longer than two of them run on over it is left out
 * (pushPiece): a junction cavern's end wall (mesh.js WALL_THIN), where the bore steps aside and in from one ring to the
 * next. */
const RUN_ON = 0.02;
/* How far a piece's end leans at most, metres along for each across (pushPiece), and how far off the way the mesh faces at a
 * point a coarser chain's line may leave it (its cosine; thin()): a line that starts with a metre's spur back takes no
 * ground 10 m beside its bore. */
const LEAN_MOST = 2, LEAVES = 0.7;
/* Metres round a piece its bore may reach past its outline (cutsReach), and under its floor (an approach's ground is
 * looked at APRON_TOP under it). */
const CUT_REACH = 0.5, REACH_UNDER = 1.1;
/* Metres of ground over the vault from which on nothing reaches into the bore. */
const DEEP = 30;
/* Point flags: deep under the ground; beyond a portal (CUT_PAST out of its mouth); a tube's mouth, and an end
 * opening into another with its last stretch, kept (thin); where the terrain's bore runs on MOUTH_PAST past the tube's
 * mouth (5.18v: that piece of it cuts the ground only from STRIP_FROM over the floor up, cutsInFrame); open to the sky
 * (5.22c: a passage's stairs from their top to where its roof begins, and OPEN_ON metres on). */
const FLAG_DEEP = 1, FLAG_BEYOND = 2, FLAG_END = 4, FLAG_MOUTH = 8, FLAG_OPEN = 16;
const OPEN_ON = 1;
/* Metres over the floor from which the bore's piece MOUTH_PAST past a tube's mouth cuts the ground (5.18v: it cut from
 * under the floor, and between the tube's floor and the way out of it lay a slit 0.4 m long with nothing in it, the
 * open track left out over it too; the step it is for, a line of ground ending square, stands over the floor). */
export const STRIP_FROM = 0.3;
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
 * @param ends     per end: { type (MESH_END), rise (its floor's there, a metre out), deck (whether its way goes on as a
 *                 bridge) } (both only for a portal), open (up at the ground: metres in from it its roof begins)
 * @param coverAt  (s along the tube) => metres of ground over its vault there (NaN not known), or null
 * @param fine     its points to the centimetre (FINE_OFF): a passage's, whose rooms meet in sharp corners
 * @returns { points: Float64Array (CUT_DOUBLES each), flags: Uint8Array, count, centre: [x, y, z], radius (a
 *          bounding sphere round it), widest (metres to either side of its middle), kerb, lowR (outlineAt's: the same
 *          all along), joins, decks (per end whether it opens into another, whether its way goes on as a bridge) }
 */
export function boreCut(mp, sec, ends, coverAt = null, fine = false) {
  const p = mp.points, n = mp.count, out = [], flags = [], joined = [ends[0]?.type === MESH_END.JOIN, ends[1]?.type === MESH_END.JOIN];
  const sAt = (k) => p[k * POINT_DOUBLES + 3], open = ends.map((e) => (e?.type === MESH_END.TOP ? (e.open ?? 0) + OPEN_ON : -1));
  // The mesh's point k as a cut point, or one `d` metres on from it the way the mesh faces there, its floor `dh` higher.
  const put = (k, flag, d = 0, dh = 0) => {
    const o = k * POINT_DOUBLES, way = wayAt(p, n, k, joined), [lon, lat] = middleOf(p, k, way), w = outlineAt(sec, p[o + 8]);
    const e = geodeticToEcef(lon + (way[0] * d) / metresLon(lat), lat + (way[1] * d) / M_LAT, p[o + 2] + dh);
    out.push(e[0], e[1], e[2], w.half, w.top, w.archY, w.archA, w.archH, w.inner, way[0], way[1]);
    flags.push(flag);
  };
  // Its points out of end e, outwards, where its room runs on there: [metres, flag]. An end opening into another:
  // JOIN_PAST on. A portal: CUT_PAST on from its mouth, the floor rising as the approach does; the terrain's bore to
  // MOUTH_PAST, a point of its own, kept (5.18p: over the step the ground filled in over a short tube ends in), so that
  // piece is its own (STRIP_FROM).
  const beyond = (e) => (joined[e] ? [[JOIN_PAST, FLAG_END]] : ends[e]?.type === MESH_END.PORTAL ? [[MOUTH_PAST, FLAG_END | FLAG_MOUTH], [CUT_PAST, FLAG_BEYOND]] : []);
  const covered = (k) => (coverAt ? coverAt(sAt(k)) : NaN), toSky = (k) => sAt(k) - sAt(0) <= open[0] || sAt(n - 1) - sAt(k) <= open[1];
  const flagOf = (k) => ((joined[0] && k <= 1) || (joined[1] && k >= n - 2) ? FLAG_END : covered(k) > DEEP ? FLAG_DEEP : 0) | (toSky(k) ? FLAG_OPEN : 0);
  for (const [d, flag] of beyond(0).reverse()) put(0, flag, -d, (ends[0].rise ?? 0) * d);
  for (let k = 0; k < n; k++) put(k, flagOf(k));
  for (const [d, flag] of beyond(1)) put(n - 1, flag, d, (ends[1].rise ?? 0) * d);
  const thinned = fine ? thin(out, flags, FINE_OFF, FINE_OFF) : thin(out, flags);
  const points = Float64Array.from(thinned.points), count = points.length / CUT_DOUBLES;
  flags.length = 0;
  flags.push(...thinned.flags);
  const centre = [0, 0, 0];
  for (let i = 0; i < count; i++) for (let j = 0; j < 3; j++) centre[j] += points[i * CUT_DOUBLES + j] / count;
  let radius = 0, widest = 0, highest = 0;
  for (let i = 0; i < count; i++) {
    const o = i * CUT_DOUBLES;
    radius = Math.max(radius, Math.hypot(points[o] - centre[0], points[o + 1] - centre[1], points[o + 2] - centre[2]));
    widest = Math.max(widest, points[o + 3], points[o + 6]);
    highest = Math.max(highest, points[o + 4], points[o + 5] + points[o + 7]);
  }
  const o = outlineAt(sec, 1);
  return { points, flags: Uint8Array.from(flags), count, centre, radius: radius + Math.max(widest, highest), widest, kerb: o.kerb, lowR: o.lowR,
    joins: joined, decks: [ends[0]?.deck === true, ends[1]?.deck === true] };
}

/* The way a tube's mesh faces at point k of meshPoints' `n` points, east and north: the mean of the ways to it and on
 * from it (tunnel.c: its ring there stands square to that); a point right by an end opening into another tube (`joined`:
 * per end) as that end does (mesh.js FACE_STEP, tunnel.c FACE_NEAR). */
function wayAt(p, n, k, joined = [false, false]) {
  const m = metresLon(p[k * POINT_DOUBLES + 1]), near = (i) => p[(i + 1) * POINT_DOUBLES + 3] - p[i * POINT_DOUBLES + 3] < 2 * FACE_STEP;
  let x = 0, y = 0, first = Math.max(0, k - 1), last = Math.min(k, n - 2);
  if (joined[0] && k === 1 && near(0)) last = 0;
  else if (joined[1] && k === n - 2 && near(k)) first = k;
  for (let i = first; i <= last; i++) {
    const a = i * POINT_DOUBLES, b = a + POINT_DOUBLES, dx = (p[b] - p[a]) * m, dy = (p[b + 1] - p[a + 1]) * M_LAT, l = Math.hypot(dx, dy);
    if (l > 1e-9) { x += dx / l; y += dy / l; }
  }
  const l = Math.hypot(x, y);
  return l > 1e-9 ? [x / l, y / l] : [0, 1];
}

/* The middle of its bore there: its offset right of the line, as the mesh faces (`way`: wayAt). */
function middleOf(p, k, way) {
  const o = k * POINT_DOUBLES, off = p[o + 7];
  return [p[o] + (off * way[1]) / metresLon(p[o + 1]), p[o + 1] - (off * way[0]) / M_LAT];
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
      const way = wayAt(p, n, k), [lon, lat] = middleOf(p, k, way), o = k * POINT_DOUBLES, e = geodeticToEcef(lon, lat, p[o + 2]), w = outlineAt(sec, p[o + 8]);
      const half = Math.max(w.half, w.archA) + APRON_BESIDE;
      out.push(e[0], e[1], e[2], half, APRON_TOP, 0, 0, 0, half, way[0], way[1]);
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
/* Whether a piece's kerb field is a front's: its archA is then metres in from the mouth, no width. */
const isFront = (kerb) => kerb < FRONT_KIND;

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
 * @param fronts  per end null (no road tunnel's portal) or { ways (1 or 2), length (the tube's) }
 */
export function addFronts(cut, fronts) {
  const D = CUT_DOUBLES, p = cut.points;
  cut.fronts = [];
  fronts.forEach((q, e) => {
    if (!q) return;
    const step = e ? -1 : 1, to = Math.min(FRONT_IN, q.length / 2), most = e ? q.length : to;
    const shift = FRONT_REPEAT * Math.ceil((most + 1) / FRONT_REPEAT), out = [];
    // The point `f` of the way from point o to point i, d metres in from the mouth.
    const put = (o, i, f, d) => {
      const at = (k) => p[o * D + k] + (p[i * D + k] - p[o * D + k]) * f;
      out.push(at(0), at(1), at(2), at(3), FRONT_TOP, (e ? q.length - d : d) - shift, 0, -d, at(8), at(WAY_AT), at(WAY_AT + 1));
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
 * MERGE_OUT of that line's, with the same flags as both, and the two no further apart than MERGE_LONG. The mesh has a
 * ring every couple of metres, and a tile's pixels look at each piece that reaches it (passes/terrain.js: at most
 * CUT_MOST a tile, the nearest first; 1686 pieces over 14 tiles where his GPU was reset in 5.17h): now a few a tube
 * where it runs straight. FINE_OFF: both of a passage's (5.22c: tunnel.wgsl MEET_SNUG goes by them); OPEN_OFF: where it is
 * open to the sky, the ground ending right at its walls. */
const MERGE_OFF = 0.05, MERGE_OUT = 0.02, MERGE_LONG = 150, FINE_OFF = 0.01, OPEN_OFF = 0.003;

function thin(pts, flags, off = MERGE_OFF, outline = MERGE_OUT) {
  const n = flags.length, D = CUT_DOUBLES, keep = [0];
  if (n < 3) return { points: pts, flags: [...flags] };
  const straight = (i, j) => {
    const a = i * D, b = j * D;
    const dx = pts[b] - pts[a], dy = pts[b + 1] - pts[a + 1], dz = pts[b + 2] - pts[a + 2], l2 = dx * dx + dy * dy + dz * dz;
    if (l2 > MERGE_LONG * MERGE_LONG || flags[j] !== flags[i]) return false;
    const most = flags[i] & FLAG_OPEN ? Math.min(off, OPEN_OFF) : off;
    if (Math.min(Math.abs(alongWay(pts, a, dx, dy, dz)), Math.abs(alongWay(pts, b, dx, dy, dz))) < LEAVES * Math.sqrt(l2)) return false;
    for (let k = i + 1; k < j; k++) {
      if (flags[k] !== flags[i]) return false;
      const o = k * D;
      const t = l2 > 1e-9 ? ((pts[o] - pts[a]) * dx + (pts[o + 1] - pts[a + 1]) * dy + (pts[o + 2] - pts[a + 2]) * dz) / l2 : 0;
      if (t < 0 || t > 1) return false;
      if (Math.hypot(pts[o] - pts[a] - dx * t, pts[o + 1] - pts[a + 1] - dy * t, pts[o + 2] - pts[a + 2] - dz * t) > most) return false;
      for (let q = OUTLINE_AT; q < WAY_AT; q++) if (Math.abs(pts[o + q] - (pts[a + q] + (pts[b + q] - pts[a + q]) * t)) > outline) return false;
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

/* How far a line (earth-centred metres) runs along the way the mesh faces at the cut point at `o`, whose east and north
 * are those of its own place. */
function alongWay(pts, o, dx, dy, dz) {
  const x = pts[o], y = pts[o + 1], z = pts[o + 2], r = Math.hypot(x, y) || 1, east = (x * dy - y * dx) / r;
  const north = (r * dz - (z * (x * dx + y * dy)) / r) / Math.hypot(r, z);
  return east * pts[o + WAY_AT] + north * pts[o + WAY_AT + 1];
}

/* (5.22a) A far tile's ground is cut along a coarser chain of its bore's points: those within `tolerance` of the line
 * between the points kept either side, their outline within that of the line's (thin). The terrain pass gives a quarter of
 * the tile's own error (terrain.js geometricError: 0.29 m at level 16, 0.59 at 15, 1.18 at 14), so a piece stands off the
 * bore by less than the tile's ground does off the real ground; from level 17 on, the exact chain. Up to 5.18y every tile
 * had that: in a bend a piece every 10 m or so, a level-14 tile 4 km south-east of Lugano's station 203 pieces for its 63
 * places, a level-15 one 3 km north of it 89, the farthest dropped and the ground standing in those tubes. Only its deep
 * stretches and its ends past the terrain's stay apart: a mouth's own piece (STRIP_FROM's 0.4 m) is less than a pixel
 * there, and with those a town's short passages alone took more places than a tile has. The chain is what the
 * bore's points are, so it is made once for them and a tolerance. */
const coarseChains = new WeakMap(), COARSE_FLAGS = FLAG_DEEP | FLAG_BEYOND;

function coarseChain(cut, tolerance) {
  if (!(tolerance > MERGE_OFF) || cut.count < 3) return cut;
  let made = coarseChains.get(cut.points);
  if (!made) coarseChains.set(cut.points, (made = new Map()));
  let chain = made.get(tolerance);
  if (!chain) {
    // (An approach's or a front's chain has no flags.)
    const t = thin(cut.points, cut.flags?.map((f) => f & COARSE_FLAGS) ?? new Uint8Array(cut.count), tolerance, tolerance);
    chain = { points: Float64Array.from(t.points), flags: Uint8Array.from(t.flags), count: t.flags.length, kerb: cut.kerb, lowR: cut.lowR };
    made.set(tolerance, chain);
  }
  return chain;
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
 * The pieces of the bores that reach a box, in its frame (CUT_FLOATS each), appended to `out` (an array).
 * @param cuts    boreCut answers (those near it: cutsNear)
 * @param frame   { origin: [x, y, z] earth-centred, east, north, up: unit vectors }: the tile's
 * @param lo, size  the box in that frame (metres: its least corner and its size)
 * @param terrain  true: the terrain's (the bore to MOUTH_PAST out of its portals, and what lies in front of them); false:
 *                 what is built's
 * @param tolerance  metres the terrain's pieces may stand off the bore (coarseChain); 0: not more than MERGE_OFF
 * @returns out
 */
export function cutsInFrame(cuts, frame, lo, size, terrain, out = [], tolerance = 0) {
  const box = { lo, size };
  for (const cut of cuts) {
    // (The terrain's along a coarser chain on a far tile: coarseChain.)
    const chain = terrain ? coarseChain(cut, tolerance) : cut, f = chain.flags;
    // The first and last points it runs between: the terrain's not those beyond the portals; what is built's none past
    // a mouth whose way goes on as a bridge (5.18x: the last 1.25 m of the deck were cut away in front of it with the
    // walls it is for, a ditch across the road at the Mappo-Morettina tunnel's end by the lake, nothing to walk on).
    const past = cut.decks.map((deck) => (terrain ? FLAG_BEYOND : deck ? FLAG_BEYOND | FLAG_MOUTH : 0));
    let first = 0, last = chain.count - 1;
    while (first < last && f[first] & past[0]) first++;
    while (last > first && f[last] & past[1]) last--;
    // The piece past a mouth, the terrain's: from its tube's end to MOUTH_PAST on. The tube's own piece next to it ends
    // exactly at the mouth, as at the bore's ends: running on into it, it cut the ground there from under the floor and
    // left out the open track, a slot across every track at the Ceneri north portal (5.18v's fix).
    const stripAt = (i) => terrain && i > first && i <= last && ((f[i - 1] | f[i]) & FLAG_MOUTH) !== 0;
    for (let i = first + 1; i <= last; i++) {
      if (f[i - 1] & f[i] & FLAG_DEEP) continue;
      const strip = stripAt(i), ends = [i - 1 === first || (!strip && stripAt(i - 1)), i === last || (!strip && stripAt(i + 1))];
      // The terrain's pieces carry the headroom the tube needs where the others carry its walkways' height (terrain.wgsl
      // inBore: ground lying gently over the tube that high stays as its roof, 5.18u), and where the floor's half-widths
      // between the walkways go (unused there), the height they cut the ground from: STRIP_FROM for the piece past a
      // mouth (5.18v), else 0 (from under the floor); and 1 where the bore is open to the sky (5.22c: cut to its walls).
      const sky = (f[i - 1] | f[i]) & FLAG_OPEN ? 1 : 0;
      pushPiece(out, chain, i - 1, frame, ends, terrain ? { box, kerb: cut.clear ?? 0, inner: [strip ? STRIP_FROM : 0, sky] } : { box });
    }
    // Its open approaches' floors and the ground in front of a road tunnel's (the terrain's only).
    for (const whole of terrain ? [...(cut.aprons ?? []), ...(cut.fronts ?? [])] : []) {
      const ap = coarseChain(whole, tolerance);
      for (let i = 1; i < ap.count; i++) pushPiece(out, ap, i - 1, frame, [i === 1, i === ap.count - 1], { box });
    }
  }
  return out;
}

/* Metres round a box a piece still counts as reaching it. */
const MARGIN = 0.5;

/* A point of a cut (its first doubles at `i`) in a frame, metres east, north and up of its origin. */
function inFrame(p, i, { origin: o, east: e, north: n, up: u }) {
  const dx = p[i] - o[0], dy = p[i + 1] - o[1], dz = p[i + 2] - o[2];
  return [dx * e[0] + dy * e[1] + dz * e[2], dx * n[0] + dy * n[1] + dz * n[2], dx * u[0] + dy * u[1] + dz * u[2]];
}

/* The piece (cut.wgsl Cut) from point k of a chain of cut points to the next (`chain`: a cut, or one of its aprons or
 * fronts: points, kerb, lowR), in a frame, appended to `out` unless it does not reach `box` ({ lo, size } in that
 * frame). Each end lies in the plane the mesh's ring stands in there, square to the way the mesh faces (wayAt), not to
 * the piece's own way: how much further it runs for each metre right of that is the plane's slope against it (5.22a),
 * the tangent of half the turn where the bore bends, its middle's drift where that moves aside, LEAN_MOST at most. Its
 * half-widths lie along those planes too, and square to its own way it is that much narrower at each end (`slimA`,
 * `slimB`: the cosine of what the ring there stands aslant to it: a ring in a bend is no wider than elsewhere, so the
 * walls between two of them stand that much nearer). `ends`: whether the bore ends there, else it runs on RUN_ON into the
 * next. `kerb` and `inner`: in place of the walkways' height and the floor's half-width between them at each end, where
 * given (the terrain's). `stays`: whose floor and ceiling stay whole, its bore's or the mesh's (STAYS). */
function pushPiece(out, chain, k, frame, ends, { box = null, kerb = chain.kerb, inner = null, stays = STAYS.NEITHER } = {}) {
  const p = chain.points, i = k * CUT_DOUBLES, j = i + CUT_DOUBLES, a = inFrame(p, i, frame), b = inFrame(p, j, frame);
  const dx = b[0] - a[0], dy = b[1] - a[1], ex = p[i + WAY_AT], ey = p[i + WAY_AT + 1], fx = p[j + WAY_AT], fy = p[j + WAY_AT + 1];
  // How far it runs along the ways the mesh faces at its ends (a front's chain runs against them).
  const alongA = dx * ex + dy * ey, alongB = dx * fx + dy * fy;
  if (!(Math.min(Math.abs(alongA), Math.abs(alongB)) > 2 * RUN_ON)) return;
  const lean = (v) => Math.max(-LEAN_MOST, Math.min(LEAN_MOST, v)), leanA = lean((dy * ex - dx * ey) / alongA), leanB = lean((dx * fy - dy * fx) / alongB);
  // (As wide as elsewhere, a piece 0.3 m long and 0.2 m aside of an 18 m wide underpass by Lugano took the ground up to
  // 18 m beside it; as wide as a bend's rings are square to them, a stair's room by Lausanne up to 0.5 m of the ground
  // beside its walls.)
  const l = Math.hypot(dx, dy), slimA = Math.min(1, Math.abs(alongA) / l), slimB = Math.min(1, Math.abs(alongB) / l), front = isFront(chain.kerb);
  const halfA = p[i + 3] * slimA, halfB = p[j + 3] * slimB, archA = p[i + 6] * (front ? 1 : slimA), archB = p[j + 6] * (front ? 1 : slimB);
  if (box) {
    const { lo, size } = box, side = Math.max(halfA, halfB, front ? 0 : Math.max(archA, archB)) + MARGIN;
    const top = Math.max(p[i + 4], p[i + 5] + p[i + 7], p[j + 4], p[j + 5] + p[j + 7]) + MARGIN;
    if (Math.min(a[2], b[2]) - REACH_UNDER > lo[2] + size[2] || Math.max(a[2], b[2]) + top < lo[2]) return;
    const long = l / 2 + side * Math.max(Math.abs(leanA), Math.abs(leanB)) + MARGIN;
    if (!crosses((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, dx / l, dy / l, long, side, lo, size)) return;
  }
  out.push(a[0], a[1], a[2], halfA, b[0], b[1], b[2], halfB,
    p[i + 4], p[i + 5], archA, p[i + 7], p[j + 4], p[j + 5], archB, p[j + 7],
    inner ? inner[0] : p[i + 8] * slimA, inner ? inner[1] : p[j + 8] * slimB, kerb, chain.lowR + STAYS_STEP * stays,
    ends[0] ? 0 : RUN_ON, ends[1] ? 0 : RUN_ON, leanA, leanB);
}

/* Whether a rectangle on the level (its middle x, y; `long` either way of it along ux, uy, `wide` across) and a box's (lo,
 * size) have a place in common: no line along a side of either parts them. */
function crosses(x, y, ux, uy, long, wide, lo, size) {
  const hx = size[0] / 2, hy = size[1] / 2, dx = x - lo[0] - hx, dy = y - lo[1] - hy, ax = Math.abs(ux), ay = Math.abs(uy);
  return Math.abs(dx) <= hx + ax * long + ay * wide && Math.abs(dy) <= hy + ay * long + ax * wide &&
    Math.abs(dx * ux + dy * uy) <= long + ax * hx + ay * hy && Math.abs(dx * uy - dy * ux) <= wide + ay * hx + ax * hy;
}

/* Whether bore A opens into bore B: one of A's JOIN ends lies within B's reach (its pieces' half-width and a metre of
 * its floor line), so A is a branch of B (5.17q). */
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

/* The least a bore may look wide, in pixels, and still show. */
const SHOWN_PIXELS = 0.75;

/**
 * Whether a bore shows at all from so far: else the ground is not cut along it (passes/terrain.js) and its tube not
 * drawn (passes/tunnels.js; 5.22a: up to 5.18y a town's, visited before and 100 km behind, took the places of those here).
 * @param widest     metres to either side of its middle (boreCut, cutsReach)
 * @param away       metres to it
 * @param perRadian  pixels a radian (view.js)
 */
export function boreShows(widest, away, perRadian) {
  return 2 * widest * perRadian >= SHOWN_PIXELS * away;
}

/* How far a slot's pieces reach (their frame): { widest, top, box: [least east, north, most east, north] }: round each
 * end as far as its corners lie, further out where it leans. */
export function cutsReach(out) {
  let widest = 0, top = -Infinity;
  const box = [Infinity, Infinity, -Infinity, -Infinity];
  for (let k = 0; k < out.length; k += CUT_FLOATS) {
    const front = isFront(out[k + 18]);
    for (let e = 0; e < 2; e++) {
      const p = k + 4 * e, o = k + 8 + 4 * e, half = front ? out[p + 3] : Math.max(out[p + 3], out[o + 2]);
      const r = half * Math.hypot(1, out[k + LEAN_AT + e]) + CUT_REACH;
      widest = Math.max(widest, half);
      box[0] = Math.min(box[0], out[p] - r); box[1] = Math.min(box[1], out[p + 1] - r);
      box[2] = Math.max(box[2], out[p] + r); box[3] = Math.max(box[3], out[p + 1] + r);
      top = Math.max(top, out[p + 2] + Math.max(out[o], out[o + 1] + out[o + 3]) + CUT_REACH);
    }
  }
  return { widest, top, box: Float32Array.from(box) };
}

/* A slot's pieces, the nearest the camera first (in place): each by its own nearest place (a long one's middle may lie far
 * off where it runs by). f: their frame (origin, east, north). */
export function nearestFirst(out, f, camera) {
  const dx = camera[0] - f.origin[0], dy = camera[1] - f.origin[1], dz = camera[2] - f.origin[2];
  const cx = dx * f.east[0] + dy * f.east[1] + dz * f.east[2], cy = dx * f.north[0] + dy * f.north[1] + dz * f.north[2];
  const n = out.length / CUT_FLOATS, order = [];
  for (let i = 0; i < n; i++) {
    const k = i * CUT_FLOATS, ax = out[k] - cx, ay = out[k + 1] - cy, lx = out[k + 4] - out[k], ly = out[k + 5] - out[k + 1];
    const t = clamp01(-(ax * lx + ay * ly) / Math.max(1e-9, lx * lx + ly * ly));
    order.push([Math.hypot(ax + lx * t, ay + ly * t), i]);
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
  for (let i = 0; i < cuts.length; i++) {
    for (let j = i + 1; j < cuts.length; j++) {
      const A = cuts[i], B = cuts[j];
      if (Math.hypot(A.centre[0] - B.centre[0], A.centre[1] - B.centre[1], A.centre[2] - B.centre[2]) > A.radius + B.radius) continue;
      const [ofB, ofA] = meetOf(A, B);
      if (ofB) out[i].push({ other: j, ...ofB });
      if (ofA) out[j].push({ other: i, ...ofA });
    }
  }
  return out;
}

/* What two cuts take of each other: [B's pieces reaching into A, A's into B], each { pieces, stays } or null (none).
 * `stays`: a branch's floor and ceiling give way to those of the tube it opens into, of two meeting end to end the one's to
 * the other's (STAYS, marked in the pieces; a passage's do, tunnel.wgsl givesWay). Kept as long as both cuts are (a tube
 * placed anew has a new one), asked either way round: one tube comes or goes at a time, and up to 5.18y every pair was gone
 * through again at each, piece by piece: with 638 tubes, after six towns, a second a time and seven tenths of what the
 * tunnels' thread did, the tubes minutes behind the camera. */
const met = new WeakMap();
function meetOf(A, B) {
  const kept = met.get(A)?.get(B);
  if (kept) return kept;
  const reachA = pieceReach(A), reachB = pieceReach(B), inA = new Set(), inB = new Set();
  for (let a = 0; a + 1 < A.count; a++) {
    for (let b = 0; b + 1 < B.count; b++) {
      if (segmentGap(A.points, a, B.points, b) > reachA[a] + reachB[b] + MEET_MARGIN) continue;
      inA.add(a);
      inB.add(b);
    }
  }
  const taken = (pieces, stays) => (pieces.size ? { pieces: [...pieces].sort((x, y) => x - y), stays } : null);
  const { NEITHER, BORE, MESH } = STAYS, [toA, toB] = opensInto(A, B) ? [BORE, MESH] : opensInto(B, A) ? [MESH, BORE] : [NEITHER, NEITHER];
  const ofB = taken(inB, toA), ofA = taken(inA, toB), made = [ofB, ofA];
  for (const [one, other, answer] of [[A, B, made], [B, A, [ofA, ofB]]]) {
    if (!met.has(one)) met.set(one, new WeakMap());
    met.get(one).set(other, answer);
  }
  return made;
}

/**
 * The pieces of the other bores that reach into one (boreMeets), in its mesh's frame (CUT_FLOATS each), appended to
 * `out`. Each bore ends at its own first and last points (a JOIN end opens into the other).
 * @param cuts   boreCut answers
 * @param meets  boreMeets(cuts)[i]: those reaching into bore i
 * @param frame  { origin: [x, y, z] earth-centred, east, north, up }: its mesh's
 */
export function meetsInFrame(cuts, meets, frame, out = []) {
  for (const { other, pieces, stays } of meets) {
    const c = cuts[other];
    for (const k of pieces) pushPiece(out, c, k, frame, [k === 0, k + 1 === c.count - 1], { stays });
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
