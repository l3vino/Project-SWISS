/* fit.js — how a tube meets the ground (Stage 5.17c; 5.17d; 5.17e).
 *
 * His words (on 5.17b): "the terrain sometimes still has holes where you see
 * through the world. you can also see that the terrain in this case is not
 * supposed to be a road, so just keep terrain without generating road."
 * On 5.17c: "the system seems to not understand sottopassaggi and the
 * terrain. any type of road should be priority, base of tunnel must be base
 * of road in front of it (nearest one). it breaks things around".
 * On 5.17d: "tunnels should be aligned with road starts, height musst also
 * be aligned, otherwise there are floating tunnels like in Locarno. if there
 * is a road or something above the tunnel, it should not be obstructed in
 * any way, that's also the point of a tunnel, be underground, so it
 * shouldn't go above ground and obstruct things."
 *
 * The tunnel lines say where a tunnel runs, not how the ground lies over it;
 * the terrain does. The ground is sampled (tunnels.js, from the finest
 * terrain tiles) along each portal's axis and along the whole tube, and held
 * against the tube's floor:
 *   - each portal's floor is the road right in front of it (tunnels.js
 *     #portalFloor), and the tube starts there, at the mapped portal (5.17d
 *     started it where the hillside's face was, up to 10 m further in: the
 *     road and the tube did not meet), or runs on out of it to where its
 *     floor meets the ground (5.18u: one mapped inside the hillside has its
 *     hole there; nothing is dug in front of a portal any more, and what of
 *     a tube would stand in the open is not drawn: clips.js), along its way
 *     out or straight on, whichever lets it out better (5.22c: bestOut; the
 *     tube is then built to there: mouths.js);
 *   - a short tunnel (a whole one under SHORT metres: an underpass, a cut
 *     and cover) must fit under the ground over it, between where each
 *     portal's ground first has room for the least tunnel of its kind (short
 *     of that the tube's mouth stands in the open): under the lower share of
 *     that cover a box as high as there is room for (sections.js fitUnder);
 *     where the ground covers that one nowhere, the least box of its kind
 *     (5.17h); and where not even that is covered, nothing is built and
 *     the ground stays whole (5.17j: the way's line, a tunnel's, is not
 *     drawn there yet; 5.17h drew it as a road, and that comes back in a
 *     later step);
 *   - the floor between the portals is kept under the ground (underGround):
 *     the line between the portals' floors, but nowhere higher than leaves the collar's concrete and some soil (1 m; over
 *     a short tube the concrete it was fitted with) between its vault and the ground, past each portal's mouth; it dips
 *     no steeper than its kind climbs, eased. 5.17d ran it level from its portal, or linear between its two, under any
 *     ground: by Locarno a railway tunnel under the town stood up to 18 m out of it over 1.4 km, the road tunnel's 10 m;
 *   - at each portal: where the hillside's face is (the ground rising over
 *     the floor), and where the ground in front falls to the floor (its
 *     mouth);
 *   - the ways crossing over a portal (5.18n, crossingsOver): the tube runs
 *     on out of it under one whose level width reaches past it, and each is
 *     held over the tube's top where it crosses.
 * The terrain is cut exactly along the whole bore (cuts.js, terrain.wgsl):
 * nothing of it is left inside a tube, whatever its tiles' detail.
 * Positions are metres in from the mapped portal (d), out of it negative.
 */

import { TUBE_END, TUBE_POINT } from './groups.js';
import { outlineAt, fitUnder, leastBox, WALKS } from './sections.js';
import { boreWide } from './mesh.js';
import { WayOut } from './fronts.js';

/* Whole tunnels at most this long must fit under the ground over them; longer ones run through mountains. */
export const SHORT = 300;
/* The ground along a portal's axis (through the bore's middle), a metre apart, this far out of it and in. */
export const AXIS_OUT = 12;
const AXIS_IN = 12;
/* Metres past where a passage's stairs run in under the ground the ground over its floor is known to at first. */
const TOP_PAST = 3;
/* The ground across a tube by its portal (5.18w, entranceOf): every metre from AXIS_OUT out to ENTRANCE_IN in, from wall
 * to wall (their outer faces), ENTRANCE_ACROSS metres apart at most, ENTRANCE_COLS places at most (odd: one on its
 * middle). */
const ENTRANCE_IN = 24, ENTRANCE_ACROSS = 2.5, ENTRANCE_COLS = 9;
/* A portal's entrance (entranceOf): its lining ends on a plane RING_OUT over the slope in front of it (clips.js
 * RING_OUT), rising in at least BEVEL_LEAST (1:1.5, as earth stands: shape.c FILL_SLOPE), BEVEL_COVER of the ground
 * inside the tube's height over its middle (BEVEL_MIDDLE of its widest either side) under it, fitted to BEVEL_CELLS of
 * that ground at the least; earth filled in over the tube where the bare ground lies FILL_LEAST or more under the slope
 * (no steeper than BEVEL_LEAST from the mouth) or under its lining and SOIL over that. */
const RING_OUT = 0.5, BEVEL_LEAST = 1 / 1.5, BEVEL_COVER = 0.9, BEVEL_CELLS = 6, BEVEL_MIDDLE = 0.5;
const SOIL = 0.5, FILL_LEAST = 0.2;
/* The ground along the tube: at each of its points along a short tube (every 2 m), else every ALONG_NEAR metres within
 * NEAR_PORTAL of a portal (from the finest tiles) and every ALONG_FAR beyond (from tiles of FAR_LEVEL at the finest: a
 * long tube's middle need not load hundreds of the finest). */
const ALONG_NEAR = 4, ALONG_FAR = 8, NEAR_PORTAL = 120;
export const FAR_LEVEL = 15;
/* The face: where the ground first rises FACE_LEVEL over the floor and stays so FACE_RUN metres on; looked for up to
 * FACE_FARTHEST in. (clips.js: the slice the tube's lining ends on lies in front of where the ground has risen
 * FACE_LEVEL between its walls, and a road tunnel's floor and walkways start there.) */
export const FACE_LEVEL = 0.3;
const FACE_RUN = 3, FACE_FARTHEST = 10;
/* A railway portal's own front (5.18x, faceSlope): the ground over the tube's middle half rising within FACE_NEAR of
 * its mouth, FACE_STEEP a metre and more, FACE_TALL or more in all and FACE_SHEER on the whole, its top no more than
 * FACE_OVER over the vault's crown; the ground in front within APPROACH_LEVEL of the floor. Metres beyond the earth
 * laid over the tube its sides reach at most (shape.c SPREAD), and between the places a way beside it is looked at
 * (blockingWay). */
const FACE_NEAR = 4, FACE_STEEP = 1, FACE_TALL = 3, FACE_SHEER = 1.5, FACE_OVER = 3, APPROACH_LEVEL = 1;
const EARTH_REACH = 6, BESIDE_STEP = 0.5;
/* The mouth (5.18u): out of a portal along its axis, where the ground first lies within MOUTH_LEVEL of the floor (rising
 * as the approach does) and stays so MOUTH_RUN metres on out; the tube runs on out of its portal to there (its collar). */
const MOUTH_LEVEL = 0.3, MOUTH_RUN = 2;
/* A way that turns off its portal's own way by more than this within AXIS_OUT (radians, 5.22c): its tube may run straight
 * on out instead (bestOut). */
const OUT_TURN = Math.PI / 18;
/* What speaks against a way out of a portal (bestOut), in metres its mouth might lie further out for it: a metre of ground
 * standing in the mouth on the mean (looked at MOUTH_PLACES across it, MOUTH_FRONT metres in front of it; no place more
 * than CLOSED_MOST), or lying deeper under its floor than MOUTH_DROP (a stair by Lugano's station whose way turns off at its
 * foot came out straight on, over a drop of 1.5 m); a radian its way has turned at the mouth; a metre the way passes beyond
 * the walls of a tube that runs straight on, besides the metres it passes beside the mouth. */
const CLOSED_COST = 5, CLOSED_MOST = 3, TURN_COST = 1.5, BEYOND_COST = 2;
const MOUTH_PLACES = 9, MOUTH_FRONT = [0, 0.5, 1], MOUTH_DROP = 0.5;
/* The tube's roof under the ground (COLLAR_WIDTH thick, or under a short tube's cover as thick as the ground over it
 * leaves OVER_SHELL above it, SHELL_THINNEST at the least), and OVER_SHELL of soil over it; ground that stays over a
 * height OVER_RUN metres on stays over it. */
export const COLLAR_WIDTH = 0.8;
const OVER_SHELL = 0.2, OVER_RUN = 4, SHELL_THINNEST = 0.25;
/* The terrain's opening at a portal (5.17d's, kept since 5.17i: passes/terrain.js opens the ground round each portal,
 * not along the whole bore, which on his GPU went with the device being reset): from the tube's mouth (its collar out
 * of the portal) in until the ground stays OVER_VAULT over the vault for OVER_RUN metres, OPEN_PAST on, at least
 * OPEN_LEAST and at most OPEN_MOST deep; its middle on a curve `bend · d² / 2` right of the straight way in, no deeper
 * than the bore keeps within BEND_TOLERANCE of it. */
const OVER_VAULT = 0.3, OPEN_PAST = 1.5, OPEN_LEAST = 12, OPEN_MOST = 80, BEND_TOLERANCE = 0.25;
/* As deep as that until the ground there is known. */
const OPEN_FIRST = 20;
/* The cover a short tube must fit under: its lower share's, between where each portal's ground first has room for
 * the least tunnel of its kind, or for more where that still holds over HOLD_SHARE of that stretch (5.18n). */
const COVER_SHARE = 0.1, HOLD_SHARE = 0.5;
/* Under the ground (underGround): past a portal's mouth (where the ground over the floor first leaves room for the
 * vault and its cover, at most MOUTH_MOST in), the vault and its cover under the ground; the steepest a floor dips
 * (its kind's grade, at most DIP_MOST for a road, DIP_TRACK for a farm track and DIP_WALK, stairs, for a way on foot:
 * 5.22b; a passage under the station of Lausanne climbs 12.7 m in its last 25, and at 18% it stood out of the ground
 * between the tracks); grade changes eased over EASE metres, the floor first held EASE_MARGIN lower where the ground asks
 * it down (the easing lifts a dip's bottom by about that). */
const MOUTH_MOST = 30, DIP_MOST = 0.12, DIP_TRACK = 0.18, DIP_WALK = 0.6, EASE = 10, EASE_MARGIN = 0.3;
/* Whether there is ground over a tube at all (5.17f, his words: "make sure nothing goes above the ground"): from each
 * portal in, the first place where the ground covers its vault, its roof and OVER_SHELL of soil, and keeps covering
 * them COVER_RUN on, looked for along the whole tube (its samples are dense near its portals). Nowhere, or less than
 * TUBE_LEAST left between two such places: no tube at all (the way runs in the open: see the top; 5.17f and g dug a
 * cutting the whole way, a trench through the bank a low underpass passes under). Up to 5.18t a short tube started
 * there, the road running on into the hill in an open cutting short of it; since 5.18u every tube starts at its portal
 * and what of it would stand in the open is not drawn (clips.js). */
const COVER_RUN = 4, TUBE_LEAST = 3;
/* Metres past a short tube's walls the ground beside its middle is looked at (groundOver). */
const BESIDE_WALL = 0.3;
/* The ground over the least box of a kind: its thinnest roof and the soil over it. */
const LEAST_ROOF = SHELL_THINNEST + OVER_SHELL;
/* The ground a tube keeps over it (roofNear): from ROOF_IN metres behind its mouth, the ground coming down to it there, at
 * places at most ROOF_STEP metres apart along it, ROOF_ACROSS of its half-width from its middle. */
const ROOF_IN = 1, ROOF_STEP = 1, ROOF_ACROSS = [-1, -0.5, 0, 0.5, 1];
/* Ways crossing over a portal (5.18n, his words: "the terrain is messed up and roads are not really aligned"): another
 * line passing over the tube's mouth without meeting its road (runs.js `over`), the bare ground under it having the
 * tube's cut (the elevation model leaves out what bridges it: by the Ceneri north portal a road over the underpass's
 * mouth dipped 5.6 m into it). It is over the tube where its ground beyond the tube's walls (the most of SHOULDERS
 * metres out on each side) stands OVER_LEAST of the tube's height or more over the floor (a street crossing the road
 * in front on the level does not), crossing at SIN_LEAST (30°) or more. Where its level width reaches out past the
 * portal as mapped (and lies no more than COLLAR_GAP out of it), the tube runs on under it to COLLAR_PAST beyond that
 * (its collar), COLLAR_MOST at most; and it is held at least as high as the ground the tube was fitted under (its
 * concrete and OVER_SHELL of soil: a railway's embankment over it is that high already) where it crosses, over the
 * stretch of its line over the tube's width and HOLD_PAST more either way (shape.c's floors, vector/portals.js). */
const SHOULDERS = [3, 6, 9, 12], OVER_LEAST = 0.5, SIN_LEAST = 0.5;
const COLLAR_GAP = 2, COLLAR_PAST = 0.5, COLLAR_MOST = 12, HOLD_PAST = 1;

/** What a tube's fitPoints go by, as the name of the ground read there: the tube as it is built (its whole line: made again
 *  wider by a way beside it, it was fitted to the narrow one's ground up to 5.22b), whether it is short, how wide its
 *  section is, and the ways over its portals (`overs`: their names). */
export function fitKey(tube, short, { half, low }, overs) {
  return [tube.key, lineSig(tube.points), short ? 1 : 0, ...[half, low?.half, low?.inner, low?.full].map((v) => (v ?? 0).toFixed(2)), overs].join('|');
}

/* A line's points as a number to know them by. */
const SIGS = new WeakMap();
function lineSig(points) {
  if (!SIGS.has(points)) {
    let h = 2166136261;
    points.forEach((v, i) => { h = Math.imul(h ^ Math.round(v * (i % TUBE_POINT < 2 ? 1e7 : 1e3)), 16777619); });
    SIGS.set(points, h >>> 0);
  }
  return SIGS.get(points);
}

/**
 * Where the ground is wanted for a tube's fit: along each portal's axis (from AXIS_OUT out to AXIS_IN in, a metre
 * apart, through the bore's middle), along the whole tube (the bore's middle: each point of a short one, else
 * every ALONG_NEAR metres near a portal and ALONG_FAR beyond, with its ends), and along each way that may cross over a
 * portal beyond the tube's walls (with its section: SHOULDERS either side, 5.18n).
 * @param tube     the near tube (groups.js), `outs` with it: per end the way out of its portal (fronts.js WayOut; straight
 *                 on out of it where none is given)
 * @param short    whether its whole tunnel is short (it must fit under the ground)
 * @param section  its cross-section (sections.js), or null: no ways crossing over it looked at
 * @param overs    per end, the ways that may cross over it (runs.js `over`), or null
 * @returns { lonlat: Float64Array [lon, lat, …], axes: [each end's first sample along its axis; -1 none], first (the
 *            tube points' first sample), ks: Int32Array (the tube point of each of those), beside (a short one's, with its
 *            section: the first sample of those at its left wall at each of them, those at its right one after them; else
 *            -1), overs: per end [{ way, at
 *            (its first sample: SHOULDERS either side, left first) }], ways: per end all the ways given (`overs`: those
 *            beside it too, faceSlope), across: per end null or { at (its first sample), rows (a metre apart from
 *            AXIS_OUT out), cols, W (metres from the bore's middle to its outer ones: right of the way in positive), row
 *            by row }, straight: per end null, or where its way out turns off the portal's own (OUT_TURN) what `axes`,
 *            `across` and `overs` have along it, straight on out of it: { way, axis, across, overs } (bestOut), under: per
 *            sample the level its ground tile is under (Infinity: the finest), open: [[from, to (past it)], …] the samples
 *            on its own ways out of its portals, in the open }
 */
export function fitPoints(tube, short = false, section = null, overs = null) {
  const p = tube.points, n = p.length / TUBE_POINT, L = tube.length;
  const out = [], under = [], ways = [0, 1].map((e) => overs?.[e] ?? []);
  const add = (lon, lat, level = Infinity) => { out.push(lon, lat); under.push(level); };
  // What is asked for at portal e with the way out of it `way`: along its axis, across it (entranceOf), and along the ways
  // that may cross over it there (beyond its walls, as wide as their concrete may be: COLLAR_WIDTH).
  const atPortal = (e, way) => {
    const on = { ...tube, outs: [way, way] }, axis = out.length / 2;
    for (let d = -AXIS_OUT; d <= AXIS_IN; d++) add(...frameOut(on, e, -d).slice(0, 2));
    if (!section) return { way, axis, across: null, overs: [] };
    const W = sideOf(outlineAt(section, wideOf(section, p[(e ? n - 1 : 0) * TUBE_POINT + 4]))) + COLLAR_WIDTH;
    const across = { at: out.length / 2, rows: AXIS_OUT + ENTRANCE_IN + 1, cols: Math.min(ENTRANCE_COLS, 2 * Math.ceil(W / ENTRANCE_ACROSS) + 1), W };
    for (let i = 0; i < across.rows; i++) {
      const [lon, lat, rx, ry] = frameIn(on, e, i - AXIS_OUT), m = metresLon(lat);
      for (let j = 0; j < across.cols; j++) { const c = -W + (2 * W * j) / (across.cols - 1); add(lon + (rx * c) / m, lat + (ry * c) / M_LAT); }
    }
    const crossing = [];
    for (const over of ways[e]) {
      const c = crossingOf(on, e, over, W);
      if (!c || c.shoulders.some((v) => !Number.isFinite(v))) continue;
      crossing.push({ way: over, at: out.length / 2 });
      for (let j = 0; j < c.shoulders.length; j += 2) add(c.shoulders[j], c.shoulders[j + 1]);
    }
    return { way, axis, across, overs: crossing };
  };
  const portals = [0, 1].map((e) => {
    if (tube.ends[e].type !== TUBE_END.PORTAL) return null;
    const way = outOf(tube, e);
    return { own: atPortal(e, way), straight: way.turned(AXIS_OUT) > OUT_TURN ? atPortal(e, new WayOut(tube.ends[e])) : null };
  });
  const first = out.length / 2, ks = [];
  const portalA = tube.ends[0].type === TUBE_END.PORTAL, portalB = tube.ends[1].type === TUBE_END.PORTAL;
  let last = -Infinity;
  for (let k = 0; k < n; k++) {
    const s = p[k * TUBE_POINT + 2];
    const near = (portalA && s <= NEAR_PORTAL) || (portalB && L - s <= NEAR_PORTAL);
    if (!short && k !== 0 && k !== n - 1 && s - last < (near ? ALONG_NEAR : ALONG_FAR) - 1e-6) continue;
    last = s;
    const m = middleOf(p, n, k);
    add(m[0], m[1], near || short ? Infinity : FAR_LEVEL + 1);
    ks.push(k);
  }
  const beside = short && section ? out.length / 2 : -1;
  for (const side of beside < 0 ? [] : [-1, 1]) {
    for (const k of ks) {
      const [lon, lat, rx, ry] = middleOf(p, n, k), w = side * (sideOf(outlineAt(section, wideOf(section, p[k * TUBE_POINT + 4]))) + BESIDE_WALL);
      add(lon + (rx * w) / metresLon(lat), lat + (ry * w) / M_LAT);
    }
  }
  // (What `atPortal` asks for out of the portal comes first, AXIS_OUT metres of it.)
  const open = portals.flatMap((q) => (q ? [[q.own.axis, q.own.axis + AXIS_OUT], ...(q.own.across ? [[q.own.across.at, q.own.across.at + AXIS_OUT * q.own.across.cols]] : [])] : []));
  return { lonlat: Float64Array.from(out), axes: portals.map((q) => q?.own.axis ?? -1), first, ks: Int32Array.from(ks), beside, open,
    overs: portals.map((q) => q?.own.overs ?? []), ways, across: portals.map((q) => q?.own.across ?? null), straight: portals.map((q) => q?.straight ?? null), under };
}

/* The ground over a tube at its i-th sample along it: a short one's the lowest over its middle and its walls (5.22b: up to
 * 5.22a over its middle alone, and where the ground slopes across it one side of its vault stood out of it); NaN where
 * that over its middle is not known. */
function groundOver(pts, heights, i) {
  const g = heights[pts.first + i];
  if (!(pts.beside >= 0)) return g;
  const l = heights[pts.beside + i], r = heights[pts.beside + pts.ks.length + i];
  return Math.min(g, Number.isFinite(l) ? l : g, Number.isFinite(r) ? r : g);
}

/* The way out of each portal a tube is fitted along (5.22c): its own, the road's, path's or track's; or, where that turns
 * (fitPoints' `straight`), straight on out of the portal, if that costs less (costOut). Up to 5.22b every tube ran straight
 * on, and where its way bends its mouth lay beside it, in the hillside. But a path that turns right at its portal and runs
 * along the foot of the bank is out of the ground a metre straight on, and along it only where the bank ends. The tube and
 * its points with those: { tube, pts }. */
function bestOut(tube, pts, heights, floorAt, section, slopes) {
  if (!heights || !pts?.straight.some(Boolean)) return { tube, pts };
  const outs = [...tube.outs], axes = [...pts.axes], across = [...pts.across], overs = [...pts.overs];
  pts.straight.forEach((straight, e) => {
    if (!straight) return;
    const p = tube.points, L = tube.length, sAt = (d) => (e ? L - d : d), floorOut = floorAt(sAt(0)), slope = slopes[e] ?? 0;
    const floorIn = (d) => (d < 0 ? floorOut - slope * d : floorAt(sAt(Math.min(d, L))));
    const outline = outlineAt(section, wideOf(section, p[(e ? p.length - TUBE_POINT : 0) + 4]));
    const cost = (look) => costOut(tube, e, look, outs[e], heights, floorIn, outline);
    if (cost(straight) >= cost({ way: outs[e], axis: axes[e], across: across[e], overs: overs[e] })) return;
    outs[e] = straight.way; axes[e] = straight.axis; across[e] = straight.across; overs[e] = straight.overs;
  });
  return { tube: { ...tube, outs }, pts: { ...pts, axes, across, overs } };
}

/* What a way out of portal e costs a tube, in metres (`look`: what fitPoints has along it; `own`: the road's, path's or
 * track's own way): how far out its mouth lies, where the floor meets the ground (mouthOut) or past a way crossing over it
 * (crossingsOver), and what speaks against it there (CLOSED_COST ...). */
function costOut(tube, e, { way, axis, across, overs }, own, heights, floorIn, outline) {
  const half = sideOf(outline), cs = Array.from({ length: AXIS_OUT + 1 }, (_, i) => heights[axis + i] - floorIn(i - AXIS_OUT));
  const { collar } = crossingsOver({ ...tube, outs: [way, way] }, e, { overs: [overs, overs] }, heights, half + COLLAR_WIDTH, outline, floorIn, 0);
  const out = Math.max(mouthOut(cs), collar);
  let closed = 0, known = 0;
  for (const d of across ? MOUTH_FRONT : []) {
    for (let q = 0; q < MOUTH_PLACES; q++) {
      const over = groundAcross(across, heights, -out - d, half * ((2 * q) / (MOUTH_PLACES - 1) - 1)) - floorIn(-out - d);
      if (Number.isFinite(over)) { closed += Math.min(CLOSED_MOST, Math.max(0, over - MOUTH_LEVEL, -over - MOUTH_DROP)); known++; }
    }
  }
  const [lon, lat, x, y] = way.at(out), [ownLon, ownLat] = own.at(out), [, , x0, y0] = way.at(0);
  const turned = Math.acos(Math.max(-1, Math.min(1, x * x0 + y * y0))), aside = Math.hypot((lon - ownLon) * metresLon(lat), (lat - ownLat) * M_LAT);
  return out + CLOSED_COST * (known ? closed / known : 0) + TURN_COST * turned + aside + BEYOND_COST * Math.max(0, aside - half);
}

/* The ground `d` metres in from a portal (out of it negative) and `c` right of the bore's middle, between its samples across
 * the tube there (fitPoints' `across`; past those the outermost). */
function groundAcross(A, heights, d, c) {
  const r = Math.min(A.rows - 1, Math.max(0, d + AXIS_OUT)), q = Math.min(A.cols - 1, Math.max(0, ((c + A.W) / (2 * A.W)) * (A.cols - 1)));
  const i = Math.min(A.rows - 2, Math.floor(r)), j = Math.min(A.cols - 2, Math.floor(q));
  const row = (k) => { const o = A.at + k * A.cols + j; return heights[o] + (heights[o + 1] - heights[o]) * (q - j); };
  return row(i) + (row(i + 1) - row(i)) * (r - i);
}

/**
 * The tube fitted to the ground.
 *   tube       the near tube (its `outs` as fitPoints had them)
 *   floorAt    (s along it) => its floor by its portals (the line between them; sections.js floorProfile)
 *   section    its cross-section by the rules (sections.js sectionFor)
 *   clearance  the least it needs inside (sections.js clearanceFor)
 *   kind       its kind (the schema's: its grade and id)
 *   short      whether its whole tunnel is short
 *   slopes     per end: its portal's approach's rise a metre out
 *   pts        fitPoints' answer for it; heights: the ground at each (NaN not known; null: none known); bare: the bare
 *              ground at each, where `heights` has more in it (a railway's embankment as shaped: tunnels.js #underRails)
 *   beds       a short tube's: the level of the railway bed over each of its points (fitPoints' ks), NaN where none, or
 *              null (rail-profiles.js bedAt)
 *   spine      its line as it is built (line.js), for each portal's opening's curve
 * @returns { section (null: no room for it or no ground over it, not built: the way runs in the open), cover (a short
 *          tube's, metres; NaN none), collarWidth (its roof's thickness under the ground, metres), floorAt (s => the
 *          floor kept under the ground), floor: { ss, zs, dipped (metres the floor went under the line between the
 *          portals at most), out (metres of the tube whose vault stands out of the ground past its mouths) }, ends: per
 *          end null (not a portal) or { face, own (0: by its own ground the tube starts at the mapped portal; else metres
 *          it runs on out of it: to where its floor meets the ground, 5.18u, under a way crossing over its mouth, 5.18n,
 *          or under the earth laid to its front, 5.18x), collar (metres it is built out: `own`, or further, beside
 *          another tunnel's mouth that lies further out, 5.22c: beside.js), rise, offset, outline, opening, over (the
 *          ways crossing over it to hold over its top: crossingsOver, or null), slope (faceSlope, or none), bevel
 *          (entranceOf), fill (the ground filled in over its half from this portal: a short tube's, fillOver, else its
 *          entrance's, entranceOf; or null), axis (the ground over the floor along its axis, a metre apart from AXIS_OUT
 *          out; NaN not known), covered (metres in from it where the ground first covers the tube: coverStart) }, outs:
 *          per end the way out of its portal it was fitted along (bestOut), as the tube's; null where that has none }.
 *          Its metres are those from its portals as mapped: mouths.js makes the tube as long as it is built
 */
export function fitTube({ tube: given, floorAt, section, clearance, kind = null, short, slopes = [0, 0], pts: read, heights, bare = null, beds = null, spine = null }) {
  const { tube, pts } = bestOut(given, read, heights, floorAt, section, slopes), p = tube.points, L = tube.length;
  const none = (cover) => ({ section: null, cover, collarWidth: COLLAR_WIDTH, ends: [null, null] });
  // The ground along the tube, in order: metres along, the ground, how wide the bore is there.
  const ss = [], gs = [], wides = [];
  if (heights && pts) {
    for (let i = 0; i < pts.ks.length; i++) {
      const o = pts.ks[i] * TUBE_POINT;
      ss.push(p[o + 2]);
      gs.push(groundOver(pts, heights, i));
      wides.push(wideOf(section, p[o + 4]));
    }
  }
  let cover = NaN, sec = section, lower = null;
  if (short && ss.length) {
    const cs = ss.map((s, i) => gs[i] - floorAt(s)), known = [];
    for (let i = 0; i < cs.length; i++) if (Number.isFinite(cs[i])) known.push(i);
    if (known.length) {
      const kss = known.map((i) => ss[i]), kcs = known.map((i) => cs[i]), n = kcs.length;
      // From each portal in, where the ground first has room over the least tunnel of its kind (its clearance, its
      // thinnest roof and the soil over it) and keeps it: short of that the portal's mouth stands in the open; between,
      // the ground must hold it.
      const least = clearance + LEAST_ROOF, full = outlineAt(section).crown + LEAST_ROOF;
      const reach = (k0, step, need) => {
        for (let k = k0; k >= 0 && k < n; k += step) {
          if (!(kcs[k] >= need)) continue;
          let ok = true;
          for (let j = k + step; j >= 0 && j < n && Math.abs(kss[j] - kss[k]) <= OVER_RUN; j += step) if (!(kcs[j] >= need)) { ok = false; break; }
          if (ok) return k;
        }
        return -1;
      };
      const span = (need) => [tube.ends[0].type === TUBE_END.PORTAL ? reach(0, 1, need) : 0, tube.ends[1].type === TUBE_END.PORTAL ? reach(n - 1, -1, need) : n - 1];
      const [a, b] = span(least);
      if (a < 0 || b < 0 || a > b) return none(Math.max(...kcs));
      // Its cover over the stretch with room for the most it may need (up to its full section) that still holds over
      // HOLD_SHARE of the stretch with room for the least (5.18n: under a railway's embankment, its sides falling
      // 1:1.5, the stretch with room for the least held the thin shoulders: a 2.5 m box under 5.8 m of embankment;
      // a berm on a bank still gives way to the bank under it).
      let [ca, cb] = [a, b];
      const needs = [...new Set(kcs.filter((c) => c > least && c <= full))].sort((x, y) => y - x);
      for (const need of needs) {
        const [fa, fb] = span(need);
        if (fa >= 0 && fb >= 0 && fa <= fb && kss[fb] - kss[fa] >= HOLD_SHARE * (kss[b] - kss[a])) { [ca, cb] = [fa, fb]; break; }
      }
      const middle = kcs.slice(ca, cb + 1).sort((x, y) => x - y);
      cover = middle[Math.floor(COVER_SHARE * (middle.length - 1))];
      // Nor more than under the lowest railway bed over it (5.22a): a track keeps its level, no earth is laid over the tube
      // there (fillOver). By Lugano's station a passage falls 1 in 5 from the square and was 6.4 m high, the first tracks
      // 24 m in and 1.3 m under its vault: a hole in it 5 m long. (The least tunnel under one that leaves its clearance but
      // not its roof as well; one lower still crosses in front of its mouth.)
      for (const i of known) {
        const room = (beds?.[i] ?? NaN) - floorAt(ss[i]);
        if (room >= clearance) cover = Math.min(cover, Math.max(room, least));
      }
      // As high as there is room for under that; the least box of its kind where not, and to fall back on where the
      // ground turns out to cover the higher one nowhere.
      const low = { sec: leastBox(section, clearance), cover: least };
      sec = fitUnder(section, cover, clearance);
      if (!sec) ({ sec, cover } = low);
      else if (low.sec.height < sec.height - 0.05) lower = low;
    }
  }
  let placed = place(sec, cover);
  if (!placed && lower) placed = place(lower.sec, lower.cover);
  return placed ?? none(cover);

  /* The tube with a section under `cover` (NaN: not a short one's), or null: no ground over it for TUBE_LEAST. */
  function place(sec, cover) {
  // A short tube's roof: under the ground over it (a road over an underpass stays whole).
  const crown = outlineAt(sec).crown;
  const collarWidth = Number.isFinite(cover) ? Math.min(COLLAR_WIDTH, Math.max(SHELL_THINNEST, cover - crown - OVER_SHELL)) : COLLAR_WIDTH;
  // The floor under the ground.
  const fixed = [tube.ends[0].type === TUBE_END.PORTAL, tube.ends[1].type === TUBE_END.PORTAL];
  const dipMost = tube.family === 2 ? 1 : WALKS.has(kind?.id) ? DIP_WALK : kind?.id === 'track' ? DIP_TRACK : DIP_MOST;
  const grade = Math.max(0.01, Math.min(kind?.grade ?? 0.06, dipMost));
  const floor = ss.length >= 2
    ? underGround({ ss, gs, base: ss.map(floorAt), crowns: wides.map((w) => outlineAt(sec, w).crown), fixed, grade,
      cover: collarWidth + (Number.isFinite(cover) ? 0 : OVER_SHELL), length: L })
    : null;
  // (The floor by its portals less how far each sample lies under that: its level places and its bends between two samples
  // are as they were, 5.22c.)
  const under = floor && profileOf(floor.ss, floor.ss.map((s, i) => floorAt(s) - floor.zs[i])), fitted = under ? (s) => floorAt(s) - under(s) : floorAt;
  const ends = [0, 1].map((e) => (tube.ends[e].type === TUBE_END.PORTAL
    ? portalFit(tube, e, fitted, sec, slopes[e] ?? 0, collarWidth, pts, heights, spine) : null));
  // A railway portal whose face in the elevation model is its own concrete front runs on out under earth laid to that
  // front's top (5.18x: faceSlope; a short tube has its own ground filled in, fillOver), unless a way would be buried.
  for (let e = 0; e < 2; e++) {
    if (!ends[e] || Number.isFinite(cover) || tube.family !== 2) continue;
    const slope = faceSlope(tube, e, ends[e], fitted, pts, bare ?? heights);
    if (slope?.blocked) ends[e].blocked = slope.blocked;
    else if (slope) Object.assign(ends[e], { slope, own: Math.max(ends[e].own, -slope.from), collar: Math.max(ends[e].collar, -slope.from) });
  }
  // Where the ground first covers each portal's tube (see the top): none left between two portals, no tube. (A tube
  // with one portal here goes on beyond what is loaded.)
  const crownTop = (s) => outlineAt(sec, wideAt(ss, wides, s)).crown + collarWidth + OVER_SHELL;
  const covered = [0, 1].map((e) => (ends[e] ? coverStart(tube, e, fitted, crownTop, ss, gs, pts, heights) : 0));
  if (ends[0] && ends[1] && covered[0] + covered[1] > L - TUBE_LEAST) return null;
  ends.forEach((f, e) => { if (f) f.covered = covered[e]; });
  // A short tube's ground filled in over it where the bare ground has none (5.18o: fillOver).
  if (Number.isFinite(cover)) {
    const fills = fillOver({ tube, ends, floorAt: fitted, crownAt: (s) => outlineAt(sec, wideAt(ss, wides, s)).crown, over: collarWidth + OVER_SHELL, pts, bare: bare ?? heights });
    for (const e of [0, 1]) if (ends[e]) ends[e].fill = fills[e];
  }
  // Its entrances (5.18w: entranceOf): the plane each portal's lining ends on, and the earth filled in over the tube
  // there (a long one's: a short tube is fitted under its ground and has its own fill, fillOver).
  for (let e = 0; e < 2; e++) {
    if (!ends[e]) continue;
    const { bevel, fill } = entranceOf(tube, e, ends[e], fitted, collarWidth, pts, bare ?? heights);
    ends[e].bevel = bevel;
    if (!Number.isFinite(cover) && fill) ends[e].fill = fill;
  }
  return { section: sec, cover, collarWidth, floorAt: fitted, floor, ends, outs: tube.outs ?? null };
  }
}

/**
 * A passage's tube fitted at its ends (5.22c, passage-tubes.js: its floor is given and the ground over it, nothing of it is
 * moved): one in a hillside as any short tube's portal, the ground filled in over it from there; one up at the ground (its
 * stairs, its ramp) stands open from there in to where the ground lies over its ceiling.
 *   tube, section, slopes, pts, heights, bare, spine   as fitTube's (none of the last four where no end is a portal)
 *   floorAt   its floor
 * @returns as fitTube's; an end up at the ground { top: true, open (metres in to where the ground is its roof; nowhere: its
 *          length), collar (0: it starts there), rise, offset, outline, axis (the ground over its floor, a metre apart from
 *          that end in, to TOP_PAST past there) }; `fill`: the ground filled in over one with no portal (an end's `fill`)
 */
export function fitPassage({ tube: given, floorAt, section, slopes = [0, 0], pts: read = null, heights = null, bare = null, spine = null }) {
  const { tube, pts } = bestOut(given, read, heights, floorAt, section, slopes);
  const p = tube.points, n = p.length / TUBE_POINT, L = tube.length, collarWidth = SHELL_THINNEST;
  const ss = Float64Array.from({ length: n }, (_, k) => p[k * TUBE_POINT + 2]), zs = ss.map(floorAt);
  const outlines = Array.from(ss, (_, k) => outlineAt(section, wideOf(section, p[k * TUBE_POINT + 4]))), crowns = Float64Array.from(outlines, (o) => o.crown);
  const groundAt = profileOf(ss, tube.over);
  // Metres in from end e to where the ground first lies over its ceiling.
  const openFrom = (e) => {
    const k = (i) => (e ? n - 1 - i : i), over = (i) => tube.over[k(i)] - zs[k(i)] - crowns[k(i)], in_ = (i) => (e ? L - ss[k(i)] : ss[i]);
    let i = 0;
    while (i < n && !(over(i) >= 0)) i++;
    return i === 0 ? 0 : i === n ? L : in_(i - 1) + ((in_(i) - in_(i - 1)) * -over(i - 1)) / (over(i) - over(i - 1));
  };
  const ends = tube.ends.map(({ type }, e) => {
    if (type === TUBE_END.TOP) {
      const open = openFrom(e), at = (d) => (e ? L - d : d);
      return { top: true, open, collar: 0, rise: 0, offset: 0, outline: outlines[e ? n - 1 : 0],
        axis: Float32Array.from({ length: Math.floor(Math.min(L, open + TOP_PAST)) + 1 }, (_, d) => groundAt(at(d)) - floorAt(at(d))) };
    }
    if (type !== TUBE_END.PORTAL) return null;
    const f = portalFit(tube, e, floorAt, section, slopes[e] ?? 0, collarWidth, pts, heights, spine);
    f.bevel = entranceOf(tube, e, f, floorAt, collarWidth, pts, bare ?? heights).bevel;
    return f;
  });
  // (No ground is filled in where its stairs stand open.)
  const within = [ends[0]?.top ? ends[0].open : -Infinity, ends[1]?.top ? L - ends[1].open : Infinity], portals = ends.map((f) => (f?.top ? null : f));
  const fills = fillOver({ tube, ends: portals, floorAt, crownAt: profileOf(ss, crowns), over: collarWidth + OVER_SHELL, pts, bare: bare ?? heights, within, along: { ss, gs: tube.over } });
  portals.forEach((f, e) => { if (f && fills[e]) f.fill = fills[e]; });
  return { section, cover: NaN, collarWidth, floorAt, floor: { ss, zs, gs: tube.over, crowns, dipped: 0, out: 0 }, ends, outs: tube.outs ?? null,
    fill: portals[0] || portals[1] ? null : fills[0] };
}

/**
 * The part of a tube that is under the ground, where one of its ends is closed and it runs out of the ground before that
 * (5.22b): its line's data goes on marked a tunnel under a building to the end of it (the funicular's lower tunnel at
 * Lugano comes out of the hill 38 m short of its station, in a house's courtyard). From each closed end its floor is
 * known at (`known`, by end; at any other it goes down with the ground, fitTube) in, the first of its points from which
 * the ground covers the least tunnel of its kind (`clearance` inside), and keeps covering it COVER_RUN on. Its samples
 * [from, to], or null where it is covered to its ends, or nowhere.
 */
export function coveredPart(tube, pts, heights, floorAt, clearance, known) {
  const p = tube.points, span = [0, p.length / TUBE_POINT - 1], n = pts.ks.length, s = (i) => p[pts.ks[i] * TUBE_POINT + 2];
  const covered = (i) => !(heights[pts.first + i] - floorAt(s(i)) < clearance + LEAST_ROOF);
  let cut = false;
  for (const e of [0, 1]) {
    if (tube.ends[e].type !== TUBE_END.CLOSED || !known[e]) continue;
    const step = e ? -1 : 1;
    let i = e ? n - 1 : 0;
    const keeps = () => { for (let j = i; j >= 0 && j < n && Math.abs(s(j) - s(i)) <= COVER_RUN; j += step) if (!covered(j)) return false; return true; };
    while (i >= 0 && i < n && !keeps()) i += step;
    if (i < 0 || i >= n) return null;
    if (i !== (e ? n - 1 : 0)) { span[e] = pts.ks[i]; cut = true; }
  }
  return cut && p[span[1] * TUBE_POINT + 2] - p[span[0] * TUBE_POINT + 2] >= TUBE_LEAST ? span : null;
}

/* The ground filled in over a short tube where the bare ground has none (5.18o, his words: "a tunnel is digging through
 * the ground, not removing the one on top and sides"): by the Ceneri north portal the elevation model has the railway's
 * bridges over an underpass left out, its ground at the floor the whole 40 m, and the box's concrete stood grey between
 * the tracks. Along the tube from its portals (and out of one along the collar under a way crossing over its mouth; not
 * out to where its floor meets the ground, 5.18u: the ground falls away there, nothing is built up), wherever
 * the bare ground over its middle (fitPoints; out to such a collar along the portal's axis) lies FILL_SHORT or more under
 * its vault (`crownAt(s)`, metres over the floor), its concrete and OVER_SHELL of soil (`over`), and on from there, as far
 * as the ground is known, until it covers the vault itself (5.22a: it ended where it was less than FILL_SHORT short, and
 * past that the vault still stood out of the ground, not drawn there: a hole 5 m long in a passage at Lugano's station,
 * its floor falling 1 in 4). Not for a tube's end alone: there the ground comes down to its mouth. Those stretches merged
 * over gaps up to FILL_GAP and run on to a mouth that near: lines of ground at that height along the bore's middle, a
 * point every FILL_STEP metres, each portal its half (vector/portals.js lays them, of the least priority: every way over
 * the tube keeps its own level). Nowhere else (5.18q: in Locarno the square over its underpasses lay 0.1 to 0.6 m under
 * that height, lower still beside the boxes, and ground filled in at it stood in strips over the square), nor outside
 * `within`, metres along the tube (a passage's stairs stand open: fitPassage). A passage lies under the ground but for the
 * holes in it (passages.js withoutHoles): those are filled wherever the ground over it, known all `along` it ({ ss, gs }),
 * does not cover its ceiling. Per end (one with no portal: all of it by its first) null or
 * [{ points: Float64Array [lon, lat, height, metres in, rise, …] from the portal in, mouth: whether it starts at the
 * mouth }, …].
 */
const FILL_SHORT = 1, FILL_GAP = 3, FILL_STEP = 2;
function fillOver({ tube, ends, floorAt, crownAt, over, pts, bare, within = [-Infinity, Infinity], along = null }) {
  const p = tube.points, n = p.length / TUBE_POINT, L = tube.length;
  if (!along && (!bare || !pts)) return [null, null];
  // The floor out of a portal (to its collar) rises as its approach does.
  const floorOf = (s) => (s < 0 ? floorAt(0) - (ends[0]?.rise ?? 0) * s : s > L ? floorAt(L) + (ends[1]?.rise ?? 0) * (s - L) : floorAt(s));
  const heightOf = (s) => floorOf(s) + crownAt(Math.min(L, Math.max(0, s))) + over;
  const out = ends.map((f) => (f?.over || f?.collar > f?.own ? f.collar : 0));
  const from = Math.max(-out[0], within[0]), to = Math.min(L + out[1], within[1]);
  // How far the ground is short of it: over the middle, and out to such a collar along the portal's axis.
  const places = [];
  const look = (s, g) => { if (s >= from - 1e-6 && s <= to + 1e-6 && Number.isFinite(g)) places.push({ s, short: heightOf(s) - g }); };
  if (along) along.ss.forEach((s, i) => look(s, along.gs[i]));
  else for (let i = 0; i < pts.ks.length; i++) look(p[pts.ks[i] * TUBE_POINT + 2], groundOver(pts, bare, i));
  for (let e = 0; e < 2; e++) {
    if (out[e] > 0 && pts.axes[e] >= 0) for (let d = -Math.ceil(out[e]); d < 0; d++) look(e ? L - d : d, bare[pts.axes[e] + d + AXIS_OUT]);
  }
  places.sort((a, b) => a.s - b.s);
  // The stretches: from each place that far short, on either way to the first one that covers the vault (or the last whose
  // ground is known). A tube's end alone is its mouth: the ground comes down to it there.
  const low = (i) => places[i]?.short > (along ? over : FILL_SHORT), end = places.length - 1, runs = [];
  const toCovered = (i, step) => {
    while (places[i].short > over && Math.abs((places[i + step]?.s ?? Infinity) - places[i].s) <= FILL_GAP) i += step;
    return i;
  };
  for (let i = 0; i <= end; i++) {
    if (!low(i) || (i === 0 && !low(1)) || (i === end && !low(end - 1))) continue;
    const a = places[toCovered(i, -1)].s, last = runs[runs.length - 1];
    i = toCovered(i, 1);
    if (last && a - last[1] <= FILL_GAP) last[1] = places[i].s; else runs.push([a, places[i].s]);
  }
  for (const r of runs) { if (r[0] - from <= FILL_GAP) r[0] = from; if (to - r[1] <= FILL_GAP) r[1] = to; }
  // The bore's middle at s (out past an end along its way out).
  const midAt = (s) => (s > L ? axisAt(tube, 1, L - s) : axisAt(tube, 0, s));
  // Each portal its half, from the portal in (a tube's only one the whole of it: 5.22a; the half by an end opening into
  // another tube had none, and by Olten's station the vault of a 13 m one stood out of the ground there).
  const own = [Boolean(ends[0] || !ends[1]), Boolean(ends[1])], middle = own[0] && own[1] ? L / 2 : own[0] ? Infinity : -Infinity;
  return own.map((has, e) => {
    if (!has) return null;
    const lines = [];
    for (const [a, b] of runs) {
      const lo = e ? Math.max(a, middle) : a, hi = e ? b : Math.min(b, middle);
      if (hi - lo < 0.5) continue;
      const ss = [];
      for (let s = lo; s < hi; s += FILL_STEP) ss.push(s);
      ss.push(hi);
      if (e) ss.reverse();
      const out = [];
      for (const s of ss) {
        const [lon, lat] = midAt(s), d = e ? L - s : s;
        out.push(lon, lat, heightOf(s), d, (heightOf(e ? s - 1 : s + 1) - heightOf(e ? s + 1 : s - 1)) / 2);
      }
      lines.push({ points: Float64Array.from(out), mouth: (e ? hi : lo) === (e ? to : from) });
    }
    return lines.length ? lines : null;
  });
}

/* The bare ground across a tube by portal e (fitPoints' `across`), metres over its floor there: { A, mouth (metres in:
 * out of the portal negative, its collar), dOf (row i's metres in), cOf (column j's metres right of the bore's middle),
 * groundAt (i, j), floorIn (d), middle (j: whether over the tube's middle half) }, or null. */
function acrossOf(tube, e, f, floorAt, pts, ground) {
  const A = pts?.across?.[e];
  if (!A || !ground || !f?.outline) return null;
  const L = tube.length, sAt = (d) => (e ? L - d : d), floorOut = floorAt(sAt(0)), half = BEVEL_MIDDLE * sideOf(f.outline);
  const floorIn = (d) => (d < 0 ? floorOut - (f.rise ?? 0) * d : floorAt(sAt(Math.min(d, L))));
  const cOf = (j) => -A.W + (2 * A.W * j) / (A.cols - 1), dOf = (i) => i - AXIS_OUT;
  return { A, mouth: -Math.max(0, f.collar ?? 0), dOf, cOf, floorIn, middle: (j) => Math.abs(cOf(j)) <= half,
    groundAt: (i, j) => ground[A.at + i * A.cols + j] - floorIn(dOf(i)) };
}

/* A railway portal whose face in the elevation model is its own front (5.18x, his words on 5.18w: "the terrain on top
 * cuts off in a really non natural way"): the model keeps a portal's concrete front, as the ground rising sheer from the
 * floor to a little over the vault (by the Ceneri base tunnel's north portal 9.1 m over 2 m, its crown 7.1 m up), and
 * that stood over the lining's end, its top wavy. A real portal without a front is the tube run on out of the hill under
 * earth laid over it (the end of a cut and cover), cut on that earth's slope; so here: from the front's top down to the
 * floor at BEVEL_LEAST (1:1.5, as earth stands), the tube running on out of the portal to where that slope meets its
 * floor (its collar, AXIS_OUT at most: the ground across it is known that far), the earth laid on it and its lining cut
 * flush on it (entranceOf), the front buried. Only where the ground over the tube's middle half rises FACE_TALL or
 * more within FACE_NEAR of its mouth, FACE_STEEP a metre and more and FACE_SHEER on the whole, its top FACE_OVER or less
 * over the crown (higher, it is a cliff the tube is bored into: Solduno's 12.4 m); the ground in front over the middle
 * half within APPROACH_LEVEL of the floor (the tracks running out level); no way over its mouth; and none the earth
 * would bury (blockingWay: a way crossing in front, or beside it within the reach of the earth's sides; the tube's own
 * tracks, running in front of it along it and on in it, do not count). { from (metres in where the slope meets the
 * floor: its new mouth), top (the front's top, metres over the floor), at (metres in where that is) }, { blocked: the
 * way that would be buried (blockingWay) }, or null.
 */
function faceSlope(tube, e, f, floorAt, pts, ground) {
  const X = acrossOf(tube, e, f, floorAt, pts, ground);
  if (!X || f.over) return null;
  const { A, mouth, dOf, groundAt, middle } = X;
  // The ground over the tube's middle half, row by row (its median).
  const gm = [];
  for (let i = 0; i < A.rows; i++) {
    const v = [];
    for (let j = 0; j < A.cols; j++) if (middle(j)) { const g = groundAt(i, j); if (Number.isFinite(g)) v.push(g); }
    v.sort((x, y) => x - y);
    gm.push(v.length ? v[v.length >> 1] : NaN);
  }
  let iFoot = -1;
  for (let i = 1; i < A.rows && dOf(i) <= mouth + FACE_NEAR; i++) if (dOf(i) >= mouth && gm[i] >= FACE_LEVEL) { iFoot = i; break; }
  if (iFoot < 0) return null;
  let iTop = iFoot;
  while (iTop + 1 < A.rows && gm[iTop + 1] - gm[iTop] >= FACE_STEEP) iTop++;
  const base = gm[iFoot - 1], top = gm[iTop], rise = top - base;
  if (!(rise >= FACE_TALL) || rise / (iTop - iFoot + 1) < FACE_SHEER || !(top <= f.outline.crown + FACE_OVER)) return null;
  const from = Math.max(-AXIS_OUT, dOf(iTop) - top / BEVEL_LEAST);
  if (from >= mouth) return null;
  for (let i = 0; i < A.rows && dOf(i) < mouth; i++) if (dOf(i) >= from - 1 && !(Math.abs(gm[i]) <= APPROACH_LEVEL)) return null;
  const blocked = blockingWay(tube, e, pts.ways?.[e] ?? [], from - COLLAR_PAST, mouth + COLLAR_PAST, sideOf(f.outline), A.W,
    A.W + ENTRANCE_PAST + EARTH_REACH);
  return blocked ? { blocked } : { from, top, at: dOf(iTop) };
}

/* The first of the ways near portal e (fitPoints' `ways`) that earth laid over its tube between d0 and d1 metres in
 * (out of the portal negative) would bury (faceSlope): one crossing the tube's width (`band` metres either side of the
 * bore's middle) there at SIN_LEAST or more (crossingOf), or one beside it, its line outside the tube's walls (`walls`
 * either side: the tube's own tracks run on in it) with its level width within `reach` of the bore's middle (the earth's
 * sides). { line, crossing } or null. */
function blockingWay(tube, e, ways, d0, d1, walls, band, reach) {
  const seen = seenFrom(tube, e);
  for (const way of ways) {
    const c = crossingOf(tube, e, way, band);
    if (c && c.sin >= SIN_LEAST && c.dIn >= d0 && c.dOut <= d1) return { line: way.line, crossing: true };
    const P = way.points, n = P.length / 3, hw = way.half ?? 0, dv = (i) => seen(P[3 * i], P[3 * i + 1]);
    for (let i = 0; i + 1 < n; i++) {
      const [da, va] = dv(i), [db, vb] = dv(i + 1), steps = Math.max(1, Math.ceil(Math.hypot(db - da, vb - va) / BESIDE_STEP));
      for (let k = 0; k <= steps; k++) {
        const d = da + ((db - da) * k) / steps, v = Math.abs(va + ((vb - va) * k) / steps);
        if (d >= d0 && d <= d1 && v > walls && v - hw < reach) return { line: way.line, crossing: false };
      }
    }
  }
  return null;
}

/* A portal's entrance (5.18w, his words: "make it like real tunnel entrances"). Real ones: the tube by its portal built
 * in a cut and covered with earth (the Ceneri base tunnel's north portal is the end of 170 m so built), its end cut on
 * the slope in front of it (the entrances at Erstfeld "enter the slope at an angle"; a tube end crossing an embankment
 * lies in the plane of its slope), so what shows is the earth's slope with the lining's end round the opening; no face,
 * no wing walls. From the bare ground across the tube by the portal (acrossOf), metres over its floor:
 *   foot: where its lining's end starts, the ground over the tube's middle half first risen FACE_LEVEL over the floor
 *     (and staying so a metre on) within FACE_FARTHEST of its mouth, else its mouth: in front of it the floor runs on in
 *     the open (5.18x, his words: "in locarno there is this weird 'floating' piece at the entrance": Solduno's portal is
 *     mapped 4.5 m in front of the cliff the tube runs into, and its lining stood on the flat road from there, a slice of
 *     its vault and its ring standing loose before the cliff); a portal run on out under earth laid to its front
 *     (faceSlope) at its mouth;
 *   bevel: the plane its lining ends on, a + b d metres over the floor at d metres in (out of the portal negative),
 *     level across, from its foot (`from`): RING_OUT over the floor there, rising over the ground lying FACE_LEVEL and
 *     more over the floor inside the tube's height from there in (RING_OUT over it: its lining's end standing that far
 *     out of the slope, clips.js), steep enough for BEVEL_COVER of it over the tube's middle to lie under it and
 *     BEVEL_LEAST at least (5.18x: the flat ground before a cliff counted, Solduno's rose 1.1 in 1 and stood 4.9 m high
 *     at the cliff's foot); null where under BEVEL_CELLS of the ground lies so (a mouth in a cliff: the lining whole from
 *     its foot in); under earth laid to a front, the earth's slope (BEVEL_LEAST);
 *   fill: the earth filled in over the tube from its foot in, wherever the bare ground across it lies FILL_LEAST or more
 *     under the slope (the plane less RING_OUT, no steeper than BEVEL_LEAST from the foot: where the plane rises more
 *     steeply the lining's end stands out over the earth) or under its lining and SOIL over that (or up to a front's top,
 *     to bury it); in a cliff (no plane) only where the bare ground lies FILL_LEAST under its lining itself, from where
 *     the cliff has risen half as high all across the tube, none in front of it (5.18x's fifth fix: before the Gotthard
 *     road tunnel's north portal earth stood 8.9 m high from 3 m in beside its two roads and between them, what the bore
 *     left of it hanging over its arch, and behind the cliff 0.5 m over ground covering the tube): one line along the
 *     bore's middle a point a metre, from there (square, the slope's foot at the floor) to the last place needing any, as
 *     high as the place across needing the most (shape.c raises the ground only, and makes its sides fall 1:1.5); as
 *     fillOver's lines, its half-width to the tube's walls' outer faces and ENTRANCE_PAST: [{ points, mouth: true, half
 *     }] or null.
 */
function entranceOf(tube, e, f, floorAt, collarWidth, pts, ground) {
  const X = acrossOf(tube, e, f, floorAt, pts, ground);
  if (!X) return { bevel: null, fill: null };
  const { A, mouth, dOf, cOf, groundAt, floorIn, middle } = X;
  const L = tube.length, o = f.outline;
  let foot = mouth;
  if (!f.slope) {
    found: for (let i = 0; i + 1 < A.rows; i++) {
      const d = dOf(i);
      if (d < mouth) continue;
      if (d > mouth + FACE_FARTHEST || d > L) break;
      for (let j = 0; j < A.cols; j++) if (middle(j) && groundAt(i, j) >= FACE_LEVEL && groundAt(i + 1, j) >= FACE_LEVEL) { foot = d; break found; }
    }
  }
  let bevel = null;
  if (f.slope) bevel = { a: RING_OUT - BEVEL_LEAST * foot, b: BEVEL_LEAST, from: foot };
  else {
    // The ground risen over the floor inside the tube's height from its foot in: where the slope crosses it.
    const face = [];
    for (let i = 0; i < A.rows; i++) {
      const d = dOf(i);
      if (d < foot || d > L) continue;
      for (let j = 0; j < A.cols; j++) {
        const c = cOf(j), top = outlineTop(o, c), g = groundAt(i, j);
        if (top > 0 && Number.isFinite(g) && g >= FACE_LEVEL && g <= top) face.push([d, c, g]);
      }
    }
    if (face.length >= BEVEL_CELLS) {
      // Level across, rising in steeply enough that BEVEL_COVER of the slope over the tube's middle half lies under it
      // (over all of it where too little of it is there), BEVEL_LEAST at least. (Raised instead of steepened, by the
      // Ceneri base tunnel's north portal it stood 4.1 m over the floor at the mouth, the earth filled in as high there;
      // tilted across as the slope there, the earth over the tube, level across, stood 1 m high at the mouth on its low
      // side; steepened for the hillside right beside its mouth, it rose 4.3 m a metre.)
      const mid = face.filter(([, c]) => Math.abs(c) <= BEVEL_MIDDLE * sideOf(o)), over = mid.length >= BEVEL_CELLS ? mid : face;
      const slopes = over.filter(([d]) => d - foot >= 1).map(([d, , g]) => g / (d - foot)).sort((x, y) => x - y);
      const b = Math.max(BEVEL_LEAST, slopes.length ? slopes[Math.min(slopes.length - 1, Math.floor(BEVEL_COVER * (slopes.length - 1)))] : 0);
      bevel = { a: RING_OUT - b * foot, b, from: foot };
    }
  }
  // What covers the tube at each place across it (0 beside it), and where the earth starts: at its foot, in a cliff
  // where that has risen half as high at the last place across it (those it does not rise at within FACE_FARTHEST, the
  // tube standing out of its side there, left aside).
  const covers = Array.from({ length: A.cols }, (_, j) => { const top = outlineTop(o, cOf(j)); return top > 0 ? Math.max(top + collarWidth + SOIL, f.slope ? f.slope.top : 0) : 0; });
  let start = foot;
  for (let j = 0; !bevel && j < A.cols; j++) {
    for (let i = 0; covers[j] > 0 && i < A.rows && dOf(i) <= Math.min(L, foot + FACE_FARTHEST); i++) {
      if (dOf(i) >= foot && groundAt(i, j) >= covers[j] / 2) { start = Math.max(start, dOf(i)); break; }
    }
  }
  // Per metre in from there: the height the place across needing the most needs, or null.
  const rows = [];
  for (let i = 0; i < A.rows; i++) {
    const d = dOf(i);
    if (d < start || d > L) continue;
    let need = -Infinity;
    for (let j = 0; j < A.cols; j++) {
      const g = groundAt(i, j);
      if (!(covers[j] > 0) || !Number.isFinite(g)) continue;
      // (Its front no steeper than earth stands, rising from the foot: where the plane rises more steeply, the
      // lining's end stands out over it, its outer side showing, as a real portal's tube does.)
      const slope = bevel ? Math.min(bevel.a + bevel.b * d - RING_OUT, BEVEL_LEAST * (d - foot)) : Infinity;
      const want = Math.min(slope, covers[j]);
      if ((bevel ? want : want - SOIL) >= g + FILL_LEAST) need = Math.max(need, want);
    }
    rows.push([d, need > -Infinity ? need : null]);
  }
  // One line along the bore's middle, from its start (square there: the earth ends on the plane its lining starts on,
  // nothing of it in front over the way out; rounded, its slopes spread out over the open track) to the last place
  // needing any: before the first such place the slope from the foot (at the floor there), between two of them their
  // heights' line. (Raising the ground only, it changes nothing where that lies higher.)
  let first = -1, last = -1;
  for (let k = 0; k < rows.length; k++) if (rows[k][1] !== null) { if (first < 0) first = k; last = k; }
  if (first < 0 || last < 1) return { bevel, fill: null };
  const hs = [];
  for (let k = 0; k <= last; k++) {
    if (rows[k][1] !== null) { hs.push(rows[k][1]); continue; }
    if (k < first) {
      const lead = bevel ? Math.min(bevel.a + bevel.b * rows[k][0] - RING_OUT, BEVEL_LEAST * (rows[k][0] - foot)) : 0;
      hs.push(Math.max(0, Math.min(lead, rows[first][1])));
      continue;
    }
    let a = k - 1, b = k + 1;
    while (rows[a][1] === null) a--;
    while (rows[b][1] === null) b++;
    hs.push(rows[a][1] + ((rows[b][1] - rows[a][1]) * (k - a)) / (b - a));
  }
  // (Its heights over the ellipsoid, and each point's rise along it: as fillOver's.)
  const H = hs.map((h, k) => floorIn(rows[k][0]) + h), out = [];
  for (let k = 0; k <= last; k++) {
    const k0 = Math.max(0, k - 1), k1 = Math.min(last, k + 1), [lon, lat] = axisAt(tube, e, rows[k][0]);
    out.push(lon, lat, H[k], rows[k][0], (H[k1] - H[k0]) / Math.max(1e-6, rows[k1][0] - rows[k0][0]));
  }
  return { bevel, fill: [{ points: Float64Array.from(out), mouth: true, half: A.W + ENTRANCE_PAST }] };
}
/* Metres the earth over a tube by its portal reaches past its walls' outer faces (as vector/portals.js FILL_PAST). */
const ENTRANCE_PAST = 0.3;

/* An outline's (sections.js outlineAt) top `c` metres from its middle: its arch over it there, else its walls' top; 0
 * past its widest. */
function outlineTop(o, c) {
  const a = Math.abs(c);
  if (a > sideOf(o)) return 0;
  const walls = a <= o.half ? o.top : 0, x = o.archA > 0 ? a / o.archA : 2;
  return x < 1 ? Math.max(walls, o.archY + o.archH * Math.sqrt(1 - x * x)) : walls;
}

/**
 * What the ground has to keep over a tube near a place for its lining to stay under it: its top there, with its thinnest
 * roof and soil over that (5.22c: for the ways kept clear in front of other tubes' mouths, vector/portals.js clearWay).
 * Not by its mouths (ROOF_IN), nor where a passage's stairs lie open (by the ground known over it, passage-tubes.js `over`).
 * @param tube, section, floorAt  the tube as it is built, its cross-section, its floor `s` metres along it
 * @param place  { lon, lat }
 * @param reach  metres round it
 * @returns [lon, lat, height, …]
 */
export function roofNear({ tube, section, floorAt }, { lon, lat }, reach) {
  const p = tube.points, n = p.length / TUBE_POINT, L = tube.length, m = metresLon(lat), out = [];
  const from = tube.ends[0].type === TUBE_END.PORTAL ? ROOF_IN : 0, to = L - (tube.ends[1].type === TUBE_END.PORTAL ? ROOF_IN : 0);
  for (let k = 0; k + 1 < n; k++) {
    const a = k * TUBE_POINT, b = a + TUBE_POINT, s0 = p[a + 2], s1 = p[b + 2], far = reach + (s1 - s0);
    if (Math.hypot((p[a] - lon) * m, (p[a + 1] - lat) * M_LAT) > far) continue;
    const [lon0, lat0, x, y] = middleOf(p, n, k), [lon1, lat1] = middleOf(p, n, k + 1), steps = Math.max(1, Math.ceil((s1 - s0) / ROOF_STEP));
    const o = outlineAt(section, wideOf(section, Math.max(p[a + 4], p[b + 4]))), half = sideOf(o);
    for (let i = 0; i < steps + (k + 2 === n ? 1 : 0); i++) {
      const f = i / steps, s = s0 + (s1 - s0) * f;
      if (s < from || s > to) continue;
      const z = floorAt(s) + LEAST_ROOF;
      if (tube.over && tube.over[k] + (tube.over[k + 1] - tube.over[k]) * f < z - LEAST_ROOF + o.crown) continue;
      for (const c of ROOF_ACROSS) {
        const w = c * (half + BESIDE_WALL);
        out.push(lon0 + (lon1 - lon0) * f + (x * w) / m, lat0 + (lat1 - lat0) * f + (y * w) / M_LAT, z + outlineTop(o, c * half));
      }
    }
  }
  return out;
}

/* The way out of a tube's portal e (fronts.js WayOut): the one that came with the tube, else straight on out of it. */
function outOf(tube, e) {
  return tube.outs?.[e] ?? new WayOut(tube.ends[e]);
}

/* The bore's middle d metres out of portal e along its way out (in the tube less than 0: straight back in), and the way
 * right of the way in there (east, north): [lon, lat, right east, right north]. */
function frameOut(tube, e, d) {
  const p = tube.points, offset = e ? -p[p.length - TUBE_POINT + 3] : p[3], [lon, lat, x, y] = outOf(tube, e).at(d);
  return [lon - (y * offset) / metresLon(lat), lat + (x * offset) / M_LAT, -y, x];
}

/** The bore's middle d metres in from portal e (out of it negative), along its way out and along its points in it: [lon,
 *  lat]. */
export function axisAt(tube, e, d) {
  if (d <= 0) return frameOut(tube, e, -d).slice(0, 2);
  const p = tube.points, n = p.length / TUBE_POINT, L = tube.length, s = e ? Math.max(0, L - d) : Math.min(L, d);
  let k = 0;
  while (k + 2 < n && p[(k + 1) * TUBE_POINT + 2] < s) k++;
  const a = middleOf(p, n, k), b = middleOf(p, n, k + 1), s0 = p[k * TUBE_POINT + 2], s1 = p[(k + 1) * TUBE_POINT + 2];
  const f = s1 > s0 ? Math.min(1, Math.max(0, (s - s0) / (s1 - s0))) : 0;
  return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
}

/* The bore's middle d metres in from portal e (axisAt) and the way right of the way in there (east, north): [lon, lat,
 * right east, right north]. */
function frameIn(tube, e, d) {
  if (d <= 0) return frameOut(tube, e, -d);
  const [lon, lat] = axisAt(tube, e, d);
  const p = tube.points, n = p.length / TUBE_POINT, L = tube.length, s = e ? Math.max(0, L - d) : Math.min(L, d);
  let k = 0;
  while (k + 2 < n && p[(k + 1) * TUBE_POINT + 2] < s) k++;
  const a = k * TUBE_POINT, b = (k + 1) * TUBE_POINT, m = metresLon(p[a + 1]);
  const sign = e ? -1 : 1, dx = (p[b] - p[a]) * m * sign, dy = (p[b + 1] - p[a + 1]) * M_LAT * sign, l = Math.hypot(dx, dy) || 1;
  return [lon, lat, dy / l, -dx / l];
}

/* How wide the bore is at s (the samples' ratios, the nearest; 1 where none). */
function wideAt(ss, wides, s) {
  if (!ss.length) return 1;
  let best = 0;
  for (let i = 1; i < ss.length; i++) if (Math.abs(ss[i] - s) < Math.abs(ss[best] - s)) best = i;
  return wides[best];
}

/* Metres from portal e in where the ground first covers the tube (crownTop(s): the height over the floor it must
 * reach there) and keeps covering it COVER_RUN on (ground not known counts as covering it); its length where it
 * covers it nowhere. The portal's axis samples (every metre AXIS_IN in), then those along the tube. */
function coverStart(tube, e, floorAt, crownTop, ss, gs, pts, heights) {
  const L = tube.length, list = [];
  const at = (d) => (e ? L - d : d);
  if (pts && heights && pts.axes[e] >= 0) {
    for (let d = 0; d <= AXIS_IN; d++) list.push([d, heights[pts.axes[e] + AXIS_OUT + d]]);
  }
  for (let i = 0; i < ss.length; i++) {
    const d = e ? L - ss[i] : ss[i];
    if (d > AXIS_IN) list.push([d, gs[i]]);
  }
  list.sort((a, b) => a[0] - b[0]);
  // How far the ground stands over what it must cover (NaN: not known, taken as covered).
  const margin = (k) => list[k][1] - floorAt(at(list[k][0])) - crownTop(at(list[k][0]));
  const covered = (k) => !(margin(k) < 0);
  for (let k = 0; k < list.length; k++) {
    if (!covered(k)) continue;
    let keeps = true;
    for (let j = k + 1; j < list.length && list[j][0] - list[k][0] <= COVER_RUN; j++) if (!covered(j)) { keeps = false; break; }
    if (!keeps) continue;
    if (k === 0) return list[0][0];
    // Where the ground rises through it between the last sample short of it and this one, and half a metre on (the
    // ground between two samples may lie lower than the line between them).
    const a = margin(k - 1), b = margin(k), d0 = list[k - 1][0], d1 = list[k][0];
    const cross = Number.isFinite(a) && Number.isFinite(b) && b > a ? d0 + ((d1 - d0) * -a) / (b - a) : d1;
    return Math.min(d1, cross + 0.5);
  }
  return list.length ? L : 0;
}

/**
 * A floor kept under the ground (see the top). Exported for the tests.
 *   ss, gs     metres along the tube of its samples (in order, the first at 0 and the last at its length) and the ground
 *              there (NaN: not known)
 *   base       the floor by its portals there
 *   crowns     the vault's height over the floor there
 *   fixed      per end: whether it is a portal (its floor stays; another end's floor may go lower)
 *   grade      the steepest the floor may dip, rise a metre
 *   cover      metres of ground the vault keeps over it
 * @returns { ss, zs: Float64Array (the floor at each sample), gs, crowns (as given), dipped (metres it went under the
 *          line between the portals at most), out (metres of it whose vault stays out of the ground past the mouths) }
 */
export function underGround({ ss, gs, base, crowns, fixed, grade, cover, length }) {
  const n = ss.length, zs = Float64Array.from(base);
  // The highest the floor may be: past each portal's mouth, its vault `cover` under the ground.
  const upper = new Float64Array(n).fill(Infinity);
  for (let i = 0; i < n; i++) if (Number.isFinite(gs[i])) upper[i] = gs[i] - crowns[i] - cover;
  for (let e = 0; e < 2; e++) {
    if (!fixed[e]) continue;
    // The mouth: from the portal in while the ground over the floor has not room for the vault and its cover yet, where
    // it has within MOUTH_MOST (the hill covers the tube). Where it has not, the ground lies too low for the floor as it
    // is, and that goes down from the portal on (5.22b: a passage from a street 9 m over a station's tracks was held at
    // the street's height for 30 m, out in the open between the tracks).
    const mouth = [];
    let covered = false;
    for (let j = 0; j < n && !covered; j++) {
      const i = e ? n - 1 - j : j, d = e ? length - ss[i] : ss[i];
      if (d > MOUTH_MOST) break;
      if (!Number.isFinite(upper[i])) continue;
      if (upper[i] < base[i]) mouth.push(i); else covered = true;
    }
    if (covered) for (const i of mouth) upper[i] = Infinity;
  }
  // How far under the line between the portals each floor must be (held EASE_MARGIN lower for the easing; a portal's
  // own floor stays), and the least that is, a taut string under those (their lower convex hull: straight stretches
  // of steady grade, as a tunnel is built, not a floor following every rise and fall of the ground over it; the
  // line's own shape, a table's culmination, kept).
  const need = new Float64Array(n);
  for (let i = 0; i < n; i++) need[i] = upper[i] < base[i] ? upper[i] - base[i] - EASE_MARGIN : 0;
  if (fixed[0]) need[0] = 0;
  if (fixed[1]) need[n - 1] = 0;
  const dip = lowerHull(ss, need);
  // Never further under the line between the portals than it can dip away from it at the grade from the nearer portal
  // (the floor goes where it can; a vault left out of the ground there is covered by the collar's concrete).
  const lowest = new Float64Array(n).fill(-Infinity);
  for (let i = 0; i < n; i++) {
    const d = Math.min(fixed[0] ? ss[i] - ss[0] : Infinity, fixed[1] ? ss[n - 1] - ss[i] : Infinity);
    if (Number.isFinite(d)) lowest[i] = base[i] - grade * d;
  }
  let dipped = 0;
  for (let i = 0; i < n; i++) dipped = Math.max(dipped, -dip[i]);
  if (dipped > 1e-3) {
    // Eased where its grade changes: a moving average over EASE (twice: a tent), its window shorter towards the
    // ends, which stay.
    for (let pass = 0; pass < 2; pass++) {
      const src = Float64Array.from(dip);
      let a = 0, b = 0, sum = 0;
      for (let i = 1; i < n - 1; i++) {
        const half = Math.min(EASE / 2, ss[i] - ss[0], ss[n - 1] - ss[i]);
        while (b < n && ss[b] <= ss[i] + half + 1e-9) sum += src[b++];
        while (a < b && ss[a] < ss[i] - half - 1e-9) sum -= src[a++];
        if (b > a) dip[i] = sum / (b - a);
      }
    }
  }
  for (let i = 0; i < n; i++) {
    // Over the lowest a portal lets it dip to, and nowhere over its bound where it can be under it.
    zs[i] = Math.max(base[i] + dip[i], lowest[i]);
    zs[i] = Math.min(zs[i], base[i], Math.max(upper[i], lowest[i]));
  }
  let out = 0;
  for (let i = 1; i < n; i++) {
    const over = Number.isFinite(upper[i]) && zs[i] > upper[i] + 1e-6;
    if (over) out += ss[i] - ss[i - 1];
  }
  return { ss: Float64Array.from(ss), zs, gs: Float64Array.from(gs), crowns: Float64Array.from(crowns), dipped, out };
}

/* The lower convex hull of points (xs ascending, ys) taken at each x: the highest convex function under them all. */
function lowerHull(xs, ys) {
  const n = xs.length, hull = [];
  for (let i = 0; i < n; i++) {
    while (hull.length >= 2) {
      const a = hull[hull.length - 2], b = hull[hull.length - 1];
      // Not turning up (left) at b: b is over the line from a to i.
      if ((xs[b] - xs[a]) * (ys[i] - ys[a]) - (ys[b] - ys[a]) * (xs[i] - xs[a]) <= 0) hull.pop();
      else break;
    }
    hull.push(i);
  }
  const out = new Float64Array(n);
  let h = 0;
  for (let i = 0; i < n; i++) {
    while (h + 1 < hull.length - 1 && xs[hull[h + 1]] <= xs[i]) h++;
    const a = hull[h], b = hull[Math.min(h + 1, hull.length - 1)];
    out[i] = b === a || xs[b] - xs[a] < 1e-9 ? ys[a] : ys[a] + ((ys[b] - ys[a]) * (xs[i] - xs[a])) / (xs[b] - xs[a]);
  }
  return out;
}

/** A floor along a tube from its samples (metres along, heights): linear between them, level beyond. */
export function profileOf(ss, zs) {
  const n = ss.length;
  let k = 0;
  return (s) => {
    if (!(n > 1)) return zs[0];
    if (s <= ss[0]) return zs[0];
    if (s >= ss[n - 1]) return zs[n - 1];
    // Most calls ask near the last one (the mesh's points in order, a body walking along).
    if (!(ss[k] <= s && s <= ss[k + 1])) {
      let lo = 0, hi = n - 1;
      while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (ss[mid] <= s) lo = mid; else hi = mid; }
      k = lo;
    }
    const span = ss[k + 1] - ss[k];
    return span > 1e-9 ? zs[k] + ((zs[k + 1] - zs[k]) * (s - ss[k])) / span : zs[k];
  };
}

/* One portal's fit (see the top). */
function portalFit(tube, e, floorAt, sec, slope, collarWidth, pts, heights, spine) {
  const p = tube.points, n = p.length / TUBE_POINT, L = tube.length, o = e ? (n - 1) * TUBE_POINT : 0;
  const way = wayIn(tube, e);
  const outline = outlineAt(sec, wideOf(sec, p[o + 4]));
  const crown = outline.crown;
  // Until the ground there is known: its mouth out at least as far as a line beside its spine comes out of the hill
  // (groups.js `past`).
  const past = tube.ends[e].past ?? 0, first = { covered: OPEN_FIRST - OPEN_PAST, face: 0, rise: slope };
  const beside = tube.ends[e].beside ?? 0;
  const fallback = { face: 0, own: past, collar: Math.max(past, beside), rise: slope, offset: way.offset, outline, opening: openingOf(tube, e, null, sec, first) };
  if (!heights || pts.axes[e] < 0) return fallback;

  // The cover (ground over the floor) along the axis and on along the tube; out of the portal, the ground over the
  // approach's line.
  const sAt = (d) => (e ? L - d : d), floorOut = floorAt(sAt(0));
  const ds = [], cs = [];
  for (let i = 0; i <= AXIS_OUT + AXIS_IN; i++) {
    const d = i - AXIS_OUT;
    if (d > L) break;
    ds.push(d);
    cs.push(heights[pts.axes[e] + i] - (d < 0 ? floorOut - slope * d : floorAt(sAt(d))));
  }
  const along = [];
  for (let i = 0; i < pts.ks.length; i++) {
    const s = p[pts.ks[i] * TUBE_POINT + 2], d = e ? L - s : s;
    if (d > AXIS_IN) along.push([d, heights[pts.first + i] - floorAt(s)]);
  }
  along.sort((a, b) => a[0] - b[0]);
  for (const [d, c] of along) { ds.push(d); cs.push(c); }
  if (!cs.some(Number.isFinite)) return fallback;

  // The face: from the portal in, where the ground rises FACE_LEVEL over the floor and stays so.
  let face = FACE_FARTHEST;
  for (let i = AXIS_OUT; i + FACE_RUN - 1 < ds.length && ds[i] <= FACE_FARTHEST; i++) {
    let over = true;
    for (let j = i; j < i + FACE_RUN; j++) if (!(cs[j] > FACE_LEVEL)) { over = false; break; }
    if (over) { face = ds[i]; break; }
  }
  // Where the ground first stays over a height for OVER_RUN metres, from the portal in (Infinity: nowhere). (Over a
  // fitted box the ground at its cover is exactly its roof's buried top: a micrometre's leeway.)
  const stays = (height) => {
    const level = height - 1e-6;
    for (let i = 0; i < ds.length; i++) {
      if (ds[i] < 0 || !(cs[i] >= level)) continue;
      let ok = true;
      for (let j = i + 1; j < ds.length && ds[j] <= ds[i] + OVER_RUN; j++) if (!(cs[j] >= level)) { ok = false; break; }
      if (ok) return ds[i];
    }
    return Infinity;
  };
  // Its mouth (5.18u, his words on 5.18t: "just put the whole in", and on the hillside round a portal staying as it is:
  // "Yes, no cut"): a portal mapped inside the hillside, the ground over its floor there and the road in front
  // climbing the hillside's face, has its tube run on out of it to where its floor meets the ground (MOUTH_LEVEL of it,
  // and MOUTH_RUN on out), its hole there; nothing is dug in front of it any more (up to 5.18t the road out of it was
  // pinned to the floor and cut down to it: the faces of that cut stood round the mouth). Where it lies nowhere
  // within AXIS_OUT, where the ground in front is lowest.
  const mouth = mouthOut(cs);

  const opening = openingOf(tube, e, spine, sec, { covered: stays(crown + OVER_VAULT), face, rise: slope });
  const { collar, over } = crossingsOver(tube, e, pts, heights, sideOf(outline) + collarWidth, outline,
    (d) => (d < 0 ? floorOut - slope * d : floorAt(sAt(Math.min(d, L)))), crown + collarWidth + OVER_SHELL);
  // (The ground over the floor along its axis, a metre apart from AXIS_OUT out: what of the tube stands in the open
  // until the ground as drawn is known there, clips.js.)
  const axis = Float32Array.from(cs.slice(0, Math.min(cs.length, AXIS_OUT + AXIS_IN + 1)));
  const own = Math.max(collar, mouth, past);
  return { face, own, collar: Math.max(own, beside), rise: slope, offset: way.offset, outline, opening, over, axis };
}

/**
 * The terrain's opening at portal e (see OVER_VAULT): as deep as the ground takes to cover the vault (`covered` metres in
 * from where it stays so, `face` where the hillside's face is), its middle curved as the bore runs on in along its `spine`
 * (line.js; null: straight), its floor rising `rise` a metre out.
 */
export function openingOf(tube, e, spine, sec, { covered, face, rise }) {
  const p = tube.points, L = tube.length, way = wayIn(tube, e), curve = spine ? curveIn(tube, e, spine, way, Math.min(L, OPEN_MOST), sec) : [];
  let depth = Math.min(Math.max(covered + OPEN_PAST, OPEN_LEAST), OPEN_MOST, L), bend = 0;
  for (let round = 0; round < 4; round++) {
    let sw = 0, sx = 0;
    for (const [d, lat] of curve) if (d >= 1 && d <= depth) { sw += d ** 4; sx += lat * d * d; }
    bend = sw > 0 ? (2 * sx) / sw : 0;
    const off = curve.find(([d, lat]) => d <= depth && Math.abs(lat - 0.5 * bend * d * d) > BEND_TOLERANCE);
    if (!off) break;
    depth = Math.max(face, off[0] - 0.5);
  }
  // Where the bore narrows within it, the opening is as narrow (no ground left out beside the tube).
  let wide = wideOf(sec, p[(e ? p.length - TUBE_POINT : 0) + 4]), slack = 0;
  for (const [d, lat, w] of curve) if (d <= depth) { wide = Math.min(wide, w); slack = Math.max(slack, Math.abs(lat - 0.5 * bend * d * d)); }
  return { depth: Math.min(L, Math.max(depth, OPEN_LEAST)), bend, slack, rise, offset: way.offset, outline: outlineAt(sec, wide), covered, face };
}

/* Metres out of a portal its mouth lies (see portalFit): `cs` the ground over the floor along its axis, a metre apart
 * from AXIS_OUT out (cs[AXIS_OUT] at the portal); 0 where the ground at the portal lies within MOUTH_LEVEL of the floor
 * or is not known. */
export function mouthOut(cs) {
  if (!(cs[AXIS_OUT] > MOUTH_LEVEL)) return 0;
  let lowest = 0, least = cs[AXIS_OUT];
  for (let i = AXIS_OUT - 1; i >= 0; i--) {
    if (!Number.isFinite(cs[i])) continue;
    if (cs[i] < least) { least = cs[i]; lowest = AXIS_OUT - i; }
    if (cs[i] > MOUTH_LEVEL) continue;
    let stays = true;
    for (let j = i - 1; j >= Math.max(0, i - MOUTH_RUN); j--) if (Number.isFinite(cs[j]) && cs[j] > MOUTH_LEVEL) { stays = false; break; }
    if (stays) return AXIS_OUT - i;
  }
  return lowest;
}

/* The ways crossing over a portal (see the top: SHOULDERS ...): its collar (metres the tube runs on out of the portal
 * under them; 0 none), and each one to hold over the tube, [{ lon, lat (where its line crosses the bore's middle), hold
 * (metres of its line either way from there), z (the least height there) }]. `W`: the tube's half-width to its walls'
 * outer faces; `floorIn(d)`: its floor d metres in (out of the portal, rising as the approach does); `top`: metres from
 * the floor to the least height a way over it is held at. */
function crossingsOver(tube, e, pts, heights, W, outline, floorIn, top) {
  let collar = 0;
  const found = [];
  for (const { way, at } of pts.overs?.[e] ?? []) {
    const c = crossingOf(tube, e, way, W);
    if (!c || c.sin < SIN_LEAST || !(c.dIn > -COLLAR_GAP)) continue;
    const floor = Math.max(floorIn(c.dA), floorIn(c.dB));
    // Its ground beyond the walls: the most on each side, the lower side's.
    let ground = Infinity;
    for (let side = 0; side < 2; side++) {
      let most = -Infinity;
      for (let j = side; j < 2 * SHOULDERS.length; j += 2) { const g = heights[at + j]; if (Number.isFinite(g) && g > most) most = g; }
      ground = Math.min(ground, most);
    }
    if (!(ground - floor >= OVER_LEAST * outline.top)) continue;
    // Out past the portal as mapped: the tube runs on under it (or, past COLLAR_MOST, not over the tube at all).
    if (c.dOut < 0) {
      if (COLLAR_PAST - c.dOut > COLLAR_MOST) continue;
      collar = Math.max(collar, COLLAR_PAST - c.dOut);
    }
    found.push({ lon: c.at[0], lat: c.at[1], hold: c.hold + HOLD_PAST, z: floor + top });
  }
  return { collar, over: found.length ? found : null };
}

/**
 * A way's line near a portal (runs.js `over`: [lon, lat, s, …], `half` its level half-width) against the tube there
 * (5.18n), in metres in from the portal (d, out of it negative) and right of the bore's middle (v), the tube `W` metres
 * either side of it to its walls' outer faces: where its level width lies over the tube's width farthest out and
 * farthest in (dOut, dIn), how squarely it crosses there (sin: 1 straight across), where its line crosses the tube's
 * walls (dA, dB: metres in), where it crosses the bore's middle (at: [lon, lat]), the metres of its line from there to
 * the farther wall (hold), and the points of its line SHOULDERS metres beyond the walls either side ([lon, lat, …], the
 * left one first each time; its end pieces carried on straight where it stops short). Null where its level width is
 * nowhere over the tube's width, or it runs along it, or ends short of the bore's middle, its round end too (5.22c: a
 * motorway's slip road that ends 10 m beside a street's tube, only the edge of its width over it, was carried on 20 m to
 * the tube's middle, and held the street out of the tunnel up 5 m there).
 */
export function crossingOf(tube, e, way, W) {
  const seen = seenFrom(tube, e), P = tube.outs?.[e] ? finer(way.points) : way.points, n = P.length / 3, hw = way.half ?? 0;
  if (!(n >= 2)) return null;
  const ds = new Float64Array(n), vs = new Float64Array(n);
  for (let i = 0; i < n; i++) [ds[i], vs[i]] = seen(P[3 * i], P[3 * i + 1]);
  let dOut = Infinity, dIn = -Infinity, sin = 1;
  for (let i = 0; i + 1 < n; i++) {
    const ld = ds[i + 1] - ds[i], lv = vs[i + 1] - vs[i], l = Math.hypot(ld, lv);
    if (!(l > 1e-6)) continue;
    const nd = (-lv / l) * hw, nv = (ld / l) * hw;
    const band = clipStrip([ds[i] + nd, vs[i] + nv, ds[i + 1] + nd, vs[i + 1] + nv, ds[i + 1] - nd, vs[i + 1] - nv, ds[i] - nd, vs[i] - nv], W);
    if (!band.length) continue;
    for (let k = 0; k < band.length; k += 2) { dOut = Math.min(dOut, band[k]); dIn = Math.max(dIn, band[k]); }
    sin = Math.min(sin, Math.abs(lv) / l);
  }
  if (!(dIn >= dOut)) return null;
  // The point of its line at piece i, f along it (past its ends where f is outside 0..1).
  const pointAt = (i, f) => ({ lon: P[3 * i] + (P[3 * i + 3] - P[3 * i]) * f, lat: P[3 * i + 1] + (P[3 * i + 4] - P[3 * i + 1]) * f,
    s: P[3 * i + 2] + (P[3 * i + 5] - P[3 * i + 2]) * f, d: ds[i] + (ds[i + 1] - ds[i]) * f });
  // Where its line is v right of the bore's middle: the first such, else carried on straight past its nearer end.
  const atV = (v) => {
    for (let i = 0; i + 1 < n; i++) {
      const a = vs[i] - v, b = vs[i + 1] - v;
      if (a === b || a * b > 0) continue;
      return pointAt(i, a / (a - b));
    }
    const i = Math.abs(vs[0] - v) < Math.abs(vs[n - 1] - v) ? 0 : n - 2, lv = vs[i + 1] - vs[i];
    return Math.abs(lv) > 1e-6 ? pointAt(i, (v - vs[i]) / lv) : null;
  };
  const a = atV(-W), b = atV(W), mid = atV(0);
  if (!a || !b || !mid || mid.s < P[2] - hw || mid.s > P[3 * n - 1] + hw) return null;
  const shoulders = [];
  for (const x of SHOULDERS) for (const v of [-(W + x), W + x]) { const q = atV(v); shoulders.push(q ? q.lon : NaN, q ? q.lat : NaN); }
  return { dOut, dIn, sin, dA: a.d, dB: b.d, at: [mid.lon, mid.lat], hold: Math.max(Math.abs(a.s - mid.s), Math.abs(b.s - mid.s)), shoulders };
}

/* Where a place lies by portal e's way out, as a function of its lon and lat: [metres in (out of the portal negative), metres
 * right of the bore's middle (as the way in runs)]. */
function seenFrom(tube, e) {
  const p = tube.points, offset = e ? -p[p.length - TUBE_POINT + 3] : p[3], way = outOf(tube, e);
  return (lon, lat) => { const [out, right] = way.of(lon, lat); return [-out, -right - offset]; };
}

/* A way's points (lon, lat, s, …) with others between them, WAY_STEP metres apart at most: straight on the map it runs bent
 * by a way that bends. */
const WAY_STEP = 1;
function finer(P) {
  const out = [];
  for (let i = 0; i < P.length; i += 3) {
    const parts = i ? Math.max(1, Math.ceil(Math.abs(P[i + 2] - P[i - 1]) / WAY_STEP)) : 1;
    for (let q = 1; q <= parts; q++) for (let j = 0; j < 3; j++) out.push(q === parts ? P[i + j] : P[i - 3 + j] + ((P[i + j] - P[i - 3 + j]) * q) / parts);
  }
  return out;
}

/* A polygon ([d, v, …]) clipped to the strip |v| <= W (Sutherland and Hodgman's, against each side): [d, v, …], empty
 * where none of it lies inside. */
function clipStrip(poly, W) {
  let pts = poly;
  for (const sign of [1, -1]) {
    const out = [], n = pts.length / 2;
    for (let k = 0; k < n; k++) {
      const j = (k + 1) % n, ad = pts[2 * k], av = pts[2 * k + 1], bd = pts[2 * j], bv = pts[2 * j + 1];
      const aIn = sign * av <= W, bIn = sign * bv <= W;
      if (aIn) out.push(ad, av);
      if (aIn !== bIn) { const t = (sign * W - av) / (bv - av); out.push(ad + (bd - ad) * t, sign * W); }
    }
    pts = out;
    if (!pts.length) break;
  }
  return pts;
}

/* The bore's middle along the spine from an end, against the straight way in: [d (metres in), metres right of the
 * way in beyond the end's own, how many times one line's section the bore is wide there (wideOf)], out to `most`
 * metres in. (5.17d's.) */
function curveIn(tube, e, spine, way, most, sec) {
  const p = tube.points, n = p.length / TUBE_POINT, L = tube.length, end = tube.ends[e];
  const m = metresLon(end.lat), out = [];
  for (let i = 0; i < n; i++) {
    const k = e ? n - 1 - i : i, o = k * TUBE_POINT;
    if ((e ? L - p[o + 2] : p[o + 2]) > most + 2) break;
    const [lon, lat] = middleOf(spine, n, k);
    const x = (lon - end.lon) * m, y = (lat - end.lat) * M_LAT;
    const d = x * way.inX + y * way.inY;
    if (d <= 0) continue;
    out.push([d, x * way.rX + y * way.rY - way.offset, wideOf(sec, p[o + 4])]);
  }
  return out;
}

/* How many times one line's section the bore is wide where its lines spread `spread` metres either side of its middle:
 * as its mesh is (mesh.js boreWide: as its walls and its floor need; 5.18m: up to then the fit took a round tube only
 * as wide as its walls need, the Ceneri base tunnel's at its north portal 2.42 lines where its mesh was 3.28). */
function wideOf(sec, spread) {
  return boreWide(sec.half, spread, sec.low ?? null);
}

/** An outline's (sections.js outlineAt) half-width at its widest (a bored tube's circle, else its walls). */
export function sideOf(o) {
  return o.lowR > 0 ? o.archA : o.half;
}

/* The way in at an end (east, north), right of it, and the bore's middle there right of the line (as the way in runs). */
function wayIn(tube, e) {
  const end = tube.ends[e], p = tube.points, o = e ? p.length - TUBE_POINT : 0;
  const inX = -end.dirX, inY = -end.dirY;
  return { inX, inY, rX: inY, rY: -inX, offset: e ? -p[o + 3] : p[o + 3] };
}

/* The bore's middle at point k of a spine (TUBE_POINT doubles a point): its offset right of the line as it runs. */
function middleOf(p, n, k) {
  const a = Math.max(0, k - 1) * TUBE_POINT, b = Math.min(n - 1, k + 1) * TUBE_POINT, o = k * TUBE_POINT;
  const m = metresLon(p[o + 1]);
  const dx = (p[b] - p[a]) * m, dy = (p[b + 1] - p[a + 1]) * M_LAT, l = Math.hypot(dx, dy) || 1, off = p[o + 3];
  return [p[o] + (off * dy) / l / m, p[o + 1] - (off * dx) / l / M_LAT, dy / l, -dx / l];
}

const M_LAT = 111132;
function metresLon(lat) {
  return 111320 * Math.cos((lat * Math.PI) / 180);
}
