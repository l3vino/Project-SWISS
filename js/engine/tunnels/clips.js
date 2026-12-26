/* clips.js — what of a tube near its portals would stand in the open, from the ground as drawn (5.18u: on the render
 * thread, which has that ground; passes/tunnels.js hands it to tunnel.wgsl, tOverGround), and the lining's end standing
 * out of the hillside round its mouth (5.18v: ringMesh).
 *
 * His words on 5.18t: "don't ever do ANY walls, NEVER. just put the whole in", "A tunnel is just essentially air that
 * goes through a mountain"; asked whether the hillside round a portal should stay as it is, with just the hole: "Yes,
 * no cut". So a tube is the hole: the terrain is opened along it (cuts.js), nothing is dug in front of it, and where
 * the hillside over its mouth is lower than its vault (a portal mapped where the slope is thin over it, a mouth run out
 * to where the floor meets the ground: fit.js), what of the tube stands over the ground is not drawn. (5.18t took away
 * the collar's concrete over such a vault and left the vault itself standing in the open, a grey dome through which
 * its inside showed.) On 5.18u: "put kind of a tunnel wall that you can see when tunnel starts/ends", and asked how,
 * "ring sticking out": the tube's lining ends RING_OUT out of the ground, cut along it (the ground pushed out by that
 * here, pushGrid, which the tube is drawn up to), and its end and outer side are drawn there (ringMesh), round its walls
 * and vault: no face round it, no wing walls. On that ring, "it's still jagged": the ground's roof eased in and the cut's
 * notches filled (pushGrid), no gaps or bits of ring under a metre, its outer edge moved out edge by edge (ringPoints).
 * And "make it like real tunnel entrances" (5.18w): the lining ends on one plane along the slope in front of the portal,
 * earth filled in up to it over the tube (fit.js entranceOf), so the ring is a clean bevel and the tube stays closed.
 * A road tunnel starts where its hillside does (5.18x's third fix: frontOf): in front of that its road is the ground.
 * And on 5.18x8 (5.18x9): "the tunnel entrance is 'jagged', the front should be a smooth cut, think of a tube, the end
 * should be cut with one slice": where the ground meets the lining unevenly (at the Ceneri base tunnel's north portal
 * from 0.2 to 4.5 m in) its end followed the ground in steps. Now every portal's lining ends on one plane (sliceOf),
 * in front of where the ground meets it all round, its walls cut there and its ring standing on it; where the hillside
 * is uneven, the tube stands out of it up to where it meets its farthest part, as a real tube cut square does.
 *
 * Per portal, the ground as drawn over the floor on a grid in the tube's own terms: rows CLIP_STEP metres apart along
 * it, from just past its mouth in until the ground stays over its vault (CLIP_CLEAR over its crown at every column for
 * CLIP_RUN rows), CLIP_ROWS at most (and no further than past its middle: the other portal's grid has the rest);
 * columns across it, metres right of the bore's middle as the tube runs (as the mesh's `ah` less its `bore` has it),
 * out past its widest, CLIP_ACROSS apart or CLIP_COLS at most. The shader reads a pixel's ground between the grid's
 * four nearest (bilinear) and leaves the pixel out where it stands over that.
 *
 * A passage's end up at the ground (5.22c, its stairs or its ramp: TUBE_END.TOP) has a grid of its own (topGrid): no
 * slice, no lining's end; its walls run up to the ground as drawn, and its ceiling begins where the ground reaches it. So
 * it is a hole in the ground that runs in under it, nothing of it standing over the ground.
 *
 * As the portals' checks: every LIFT_EVERY frames, CLIP_MS at a time, the tubes drawn in turn; a portal's grid is made
 * again only once the ground drawn under it has changed (the tiles drawn at its corners and middle, as indexed: the
 * view's detail, a tile cut again) or its tube was placed again (a new copy). Where the ground drawn there is not all
 * indexed yet (or lies too far from the camera to be), its tiles are asked for, and the grid it had stays meanwhile:
 * at first one made from the bare ground along its axis as its fit found it (axisGrid: no ring from that).
 */

import { geodeticToEcef, enuBasis } from '../../core/math.js';
import { TUBE_END, TUBE_POINT } from './groups.js';
import { boreWide, walkwayAt } from './mesh.js';
import { AXIS_OUT, FACE_LEVEL } from './fit.js';
import { FRONT_IN } from './cuts.js';
import { vaultUp, wallRound, MATERIAL, ROOF_UNDER } from './sections.js';

/* Rows: metres apart, at most so many; metres out past the mouth the first lies. Columns: metres apart at most, at most
 * so many (odd: one over the middle), metres past the tube's widest the outer ones lie. The ground stays over the
 * vault where it is CLIP_CLEAR over its crown at every column for CLIP_RUN rows. */
export const CLIP_STEP = 0.5, CLIP_ROWS = 64, CLIP_COLS = 17, CLIP_FLOATS = CLIP_ROWS * CLIP_COLS;
const CLIP_OUT = 0.5, CLIP_ACROSS = 0.75, CLIP_PAST = 0.5, CLIP_CLEAR = 1, CLIP_RUN = 3;
/* An end up at the ground: metres its walls and ceiling reach over the ground there (no slit between the two), metres in
 * past where its roof begins its grid runs at the least, and metres between its rows where that leaves enough of them. */
const TOP_LAP = 0.04, TOP_IN = 3, TOP_STEP = 0.25;
/* Milliseconds a run may take; metres in the places a grid is stamped by reach. */
const CLIP_MS = 2, CLIP_STAMP_IN = 12;
/* tunnel.wgsl CLIP_SLACK: metres a pixel may stand over the grid's value and still be drawn. What a grid's cell in
 * front of where the ground rises is drawn up to where the lining has no slice (pushGrid): under the floor, so only what
 * the way runs on. A portal's slot on the GPU (passes/tunnels.js): its grid's values, then a road tunnel's `ways`. */
const CLIP_SLACK = 0.1, APRON = -1;
/* In a road tunnel's `ways` (what its floor and walkways go by: frontOf) such a cell carries FRONT (tunnel.wgsl
 * CLIP_FRONT) and the ground over the floor on it, FRONT_MOST either way at most. Metres under the floor that ground may
 * lie anywhere and still be the road all across (lower, the floor runs on over it); metres under its walkways' top the
 * ground beside the floor counts as risen; metres a walkway runs on over its own end (ringMesh: no hairline between the
 * two). */
const FRONT = -2, FRONT_MOST = 0.5, FRONT_UNDER = 0.1, KERB_UNDER = 0.05, KERB_LAP = 0.02;
/* (5.18x9) The slice the lining ends on (sliceOf): metres it leans back in a metre up at most (1 in 2, as gentle as
 * the slope it may lie along) and at least (never quite upright: the grid holds it as heights over the floor); metres
 * it turns in a metre right at most, either way (45°); the fewest places the ground meets the outline at for one; how
 * much a metre of the ring's end lying at the mouth instead (in front of the slice where that is seen: a kink) counts
 * against a metre of the tube standing in the open; how little a lean or a turn counts (so of two as good, the one
 * more upright and square); metres apart the outline's places lie. */
const SLICE_LEAN = 2, SLICE_LEAN_LEAST = 0.01, SLICE_TURN = 1, SLICE_LEAST = 3, SLICE_KINK = 10, SLICE_TIE = 1e-4, SLICE_STEP = 0.5;
/* A railway's walkways start where the ground under them first lies FLOOR_UNDER under the floor (terrain.wgsl: the
 * terrain's bore opens the ground from there up), where at least WALK_STANDS of them stands at its mouth (railKerbs). */
const FLOOR_UNDER = 0.3, WALK_STANDS = 0.5;
/* The lining's end (5.18v): metres it stands out of the ground (up from it, and out of a face along the tube: a row of
 * the grid); its thickness, the tube's roof's (fit.js collarWidth) within these; metres between the rows of corners
 * along its outer side. Where the ground over the tube is its roof (it lies the tube's headroom and ROOF_UNDER over the
 * floor and under 20°: terrain.wgsl roofOver, ROOF_STEEP), no lining stands out of it. (5.18v's fix, his words:
 * "tunnel's rings have artifacts") Its points lie RING_STEP apart at most round the outline, each where the tube is cut: at the profile's
 * own points only (1.25 to 2.3 m apart round the Ceneri base tunnel's north portal) it ran straight between them while
 * the cut lining curved, a blade standing out beside the mouth, slits into the tube behind it, flat facets. Its outer
 * side runs on in until the ground is RING_BURY over it (the terrain's own triangles lie under the grid's here and
 * there). And it is closed underneath: its foot runs on down RING_FOOT under the floor below each wall, and so does the
 * end of the floor and the walkways (the ground before the Ceneri west wall lies 7 to 12 cm under the floor: a slot
 * under the ring and under the walkway, nothing beneath it). */
export const RING_OUT = 0.5;
const RING_LEAST = 0.3, RING_MOST = 0.8, RING_ROW = 1, RING_STEP = 0.25, RING_BURY = 0.3, RING_FOOT = 0.5;
/* (5.18v's second fix, his words: "it's still jagged") Passes of the blur that fills the cut's notches and shaves the
 * ground's peaks (pushGrid); how much of the ground round a point's end must be the roof for no lining to stand out
 * there; metres round the outline a gap in the ring may be and be filled, and a piece of it must be and be kept (the
 * ring standing in teeth where the roof came and went); how many times its thickness its outer edge's corner may stand
 * out from the outline's (a mitre). */
const ROUND_PASSES = 2, ROOF_HALF = 0.5, RING_GAP = 1, RING_RUN = 1, MITRE_MOST = 2;
/* (5.18w) Metres higher and how gently the ground must lie for the grid to count it the tube's roof: surely the
 * terrain's roof too (terrain.wgsl roofOver: ROOF_UNDER over the headroom, under 20° triangle by triangle). */
const ROOF_SURE = 0.2, ROOF_SURE_SLOPE = Math.tan((15 * Math.PI) / 180);
/* Metres in from a portal its floor's grade is taken over. */
const GRADE_OVER = 10;
/* Bytes a vertex (passes/tunnels.js TUNNEL_VERTEX_LAYOUT, tunnel.c put_vertex). */
const STRIDE = 52;
/* A portal's place in the storage buffer of the tunnels' pass (tunnel.wgsl clipGround), floats: its grid's values, a road
 * tunnel's ways right after them, and from MOUTH_AT on its mouth's rows (mouthRows; NO_SLICE: none). */
export const MOUTH_AT = 2 * CLIP_FLOATS, MOUTH_FLOATS = 20, CLIP_SLOT_FLOATS = MOUTH_AT + MOUTH_FLOATS, NO_SLICE = 1e3;

/* The ground as drawn over a placed tube's floor by its end e, on a grid: rows `step` metres apart along it from `from`
 * metres in (out of a portal negative) until it stays CLIP_CLEAR over its crown for CLIP_RUN of them past `past` metres in,
 * `most` at most; columns across it out past its widest, `onWalls` one on each of its walls and one out of it. { d0: from,
 * step, rows, c0, cStep, cols, ground (rows × cols) }, or null where the ground at one of its places is not known (that
 * place handed to `missing`). */
function groundGrid(t, e, { from, step = CLIP_STEP, most, past = 0, onWalls = false }, groundAt, missing) {
  const end = t.ends[e], f = t.fit[e], L = t.length, wide = f.wide ?? (f.side || f.half);
  const spine = t.points, n = spine.length / TUBE_POINT, at = { k: e ? n - 2 : 0 };
  const side = Math.min((CLIP_COLS - 3) / 2, Math.ceil(wide / CLIP_ACROSS)), W = onWalls ? wide * (1 + 1 / side) : wide + CLIP_PAST;
  const cols = onWalls ? 2 * side + 3 : Math.min(CLIP_COLS, 2 * Math.ceil(W / CLIP_ACROSS) + 1), c0 = -W, cStep = (2 * W) / (cols - 1);
  // Out of the portal: from the bore's middle at its end along its way out, the floor rising as its approach does.
  const sEnd = e ? L : 0, mouth = frameOf(spine, n, sEnd, { k: at.k }), floorEnd = t.floorAt(sEnd);
  const outX = end.dirX, outY = end.dirY, rX = e ? end.dirY : -end.dirY, rY = e ? -end.dirX : end.dirX;
  const ground = new Float32Array(most * cols), top = f.crown + CLIP_CLEAR;
  let rows = 0, over = 0;
  for (let i = 0; i < most; i++) {
    const d = from + i * step, s = e ? L - d : d;
    const floor = d < 0 ? floorEnd - f.rise * d : t.floorAt(s);
    // The row's middle and the way right there: [lon, lat, metres a degree of longitude, right east, right north].
    const q = d < 0 ? [mouth[0] - (outX * d) / mouth[2], mouth[1] - (outY * d) / 111132, mouth[2], rX, rY] : frameOf(spine, n, s, at);
    let all = true;
    for (let j = 0; j < cols; j++) {
      const c = c0 + j * cStep, lon = q[0] + (q[3] * c) / q[2], lat = q[1] + (q[4] * c) / 111132;
      const g = groundAt(lon, lat);
      if (g === null || !Number.isFinite(g)) { missing?.(lon, lat); return null; }
      ground[i * cols + j] = g - floor;
      if (g - floor < top) all = false;
    }
    rows = i + 1;
    over = all && d >= past ? over + 1 : 0;
    if (over >= CLIP_RUN && rows >= 2) break;
  }
  return rows < 2 ? null : { d0: from, step, rows, c0, cStep, cols, ground: rows < most ? ground.slice(0, rows * cols) : ground };
}

/* Metres in from its end e to where a passage up at the ground there has it for its roof (placed.js roofedSpan). */
const roofStart = (t, e) => (e ? t.length - t.roofed[1] : t.roofed[0]);

/**
 * The grid of end e of a passage up at the ground there (5.22c), as clipGrid's: its rows from the very end in, counted
 * (`d0`) from where its roof begins, as the shader counts them; to where the other end's grid takes over (or the tube
 * ends); TOP_STEP apart, or as far as its open part takes with CLIP_ROWS; its columns on its walls, whose tops go by it
 * (beside them the ground may rise half a metre in one: a ridge by Lugano's platforms showed a slit along a stair's wall).
 * What it is drawn up to: the ground, and TOP_LAP over it. No slice, no lining's end, no road of its own (`top`).
 */
export function topGrid(t, e, groundAt, missing = null) {
  const L = t.length, start = roofStart(t, e), half = (t.roofed[0] + t.roofed[1]) / 2, to = t.fit[1 - e] ? (e ? L - half : half) : L;
  const step = Math.max(TOP_STEP, (Math.min(start, to) + TOP_IN) / (CLIP_ROWS - 1));
  const g = groundGrid(t, e, { from: 0, step, most: Math.min(CLIP_ROWS, Math.ceil(to / step) + 1), past: start + TOP_IN, onWalls: true }, groundAt, missing);
  return g && topped({ ...g, d0: -start });
}

/* A grid of the ground at an end up at it, with what its tube is drawn up to there. */
function topped(g) {
  return { ...g, values: g.ground.map((h) => h + TOP_LAP - CLIP_SLACK), top: true, roof: null, low: null, slice: null, grade: 0, ways: null, opening: null, front: null, kerbs: null, rise: null };
}

/**
 * Portal e's grid of the ground over the floor of a placed tube (placed.js PlacedTube): { d0 (metres in from the
 * portal of its first row: out of it negative), step, rows, c0 (metres right of the bore's middle of its first column),
 * cStep, cols, values: Float32Array (rows × cols, row by row: what the tube is drawn up to, metres over the floor: its
 * slice as heights, pushGrid), ground (the same of the ground itself), roof (Float32Array: how far the ground is the
 * tube's roof there, 0 to 1), low (the ground with its peaks shaved off, never over it), slice (the plane its lining ends
 * on: sliceOf, or null), grade (how much the floor rises a metre in from the portal), ways (a road tunnel's: what its
 * floor and walkways go by, pushGrid; else null), front (a road
 * tunnel's: frontOf, else null), kerbs and rise (a railway's walkways' starts, and where the ground under them rises:
 * railKerbs, else null) }, or null where the ground at one of its places is not known (that place handed to `missing`).
 * @param groundAt  (lon, lat) => the ground as drawn there, or null
 * @param missing   (lon, lat) => told the first place whose ground is not known, or null
 */
export function clipGrid(t, e, groundAt, missing = null) {
  const L = t.length;
  const g = groundGrid(t, e, { from: -CLIP_OUT, most: Math.min(CLIP_ROWS, Math.floor((L / 2 + 1 + CLIP_OUT) / CLIP_STEP) + 1) }, groundAt, missing);
  if (!g) return null;
  const { ground, ...shape } = g, opening = mouthSection(t, e);
  const slice = sliceOf(ground, shape, outlinePoints(t.section, opening.wide, 0), opening.half);
  const { values, roof, low, ways } = pushGrid(ground, shape, t.clear ?? 0, slice, Boolean(t.road));
  const back = Math.min(L, GRADE_OVER), grade = (t.floorAt(e ? L - back : back) - t.floorAt(e ? L : 0)) / back;
  const grid = { ...shape, values, ground, roof, low, slice, grade, ways, opening, front: null, kerbs: null, rise: null };
  if (t.road) grid.front = frontOf(t, e, grid);
  else Object.assign(grid, railKerbs(t, e, grid));
  return grid;
}

/* Where a portal's slice lies `y` metres over the floor `c` right of the bore's middle: metres in from the portal. */
const sliceAt = (s, c, y) => s.a + s.beta * y + s.gamma * c;

/** Whether a place is in the tube by a portal, by its grid: behind the slice its lining ends on (everywhere, where it has
 *  none), `d` metres in from the portal, `c` right of the bore's middle as the tube runs and `y` over the floor. */
export const behindSlice = (g, d, c, y) => !g?.slice || d >= sliceAt(g.slice, c, y);

/* Each walkway's start (`kerbs`, left and right) no further in than the slice where its top (`top` metres over the
 * floor) meets the wall (`half` metres either side): so no wall stands out of the hillside over no walkway (5.18x9),
 * at the mouth at the least. */
function kerbsToSlice(kerbs, g, half, top) {
  const mouth = g.d0 + g.step;
  return g.slice ? kerbs.map((k, i) => Math.max(mouth, Math.min(k, sliceAt(g.slice, (i ? 1 : -1) * half, top)))) : kerbs;
}

/* The section's walkways at portal e of a tube where its bore is as wide as there: { half: its walls' half-width,
 * inner: its floor's (between its kerbs), kerb: its walkways' height (0 none), wide: how many times the section's width
 * the bore is }. */
function mouthSection(t, e) {
  const sec = t.section, p = t.points, o = e ? p.length - TUBE_POINT : 0, wide = boreWide(sec.half, p[o + 4], sec.low ?? null);
  const kerb = sec.kerb > 0 && sec.walkway > 0 ? sec.kerb : 0;
  return { half: sec.half * wide, inner: kerb > 0 ? (sec.low.inner ?? sec.low.half) * wide : sec.half * wide, kerb, wide };
}

/* Metres in from the portal a tube's walkways start by its grid, left and right as the tube runs: a row short of where
 * the ground at its kerb (`inner` metres out), half-way to its wall or at its wall (`half`) first reaches `level` over
 * the floor; at its mouth (the grid's second row) where that is not within its first `last` rows. */
function kerbsOf(g, inner, half, level, last) {
  const mouth = g.d0 + g.step;
  return [-1, 1].map((side) => {
    const places = [inner, (inner + half) / 2, half].map((c) => side * c);
    for (let i = 1; i <= last; i++) if (places.some((c) => rowValue(g.ground, g, i, c) >= level)) return Math.max(mouth, g.d0 + (i - 1) * g.step);
    return mouth;
  });
}

/* Where a railway's walkways start by portal e, from its grid (5.18x7: by the Giubiasco side tube its track comes off a
 * viaduct, and its walkways ran on out over the bridge to the mouth, two blocks standing out of the face): where the
 * ground under them first lies FLOOR_UNDER under the floor (from there up the terrain's bore opens it, so no slot opens
 * beside the floor), a row short, and no further in than its slice (kerbsToSlice: the wall over each starts there); in
 * front of that its floor runs on alone, a slab closed at its sides and underneath, each walkway a block closed up to
 * where its wall starts and underneath up to where that ground rises (ringMesh). { kerbs, rise: left and right as
 * frontOf's }, or null where it has none, less than WALK_STANDS of them stands there (a bored tube stretched wide:
 * tunnel.c walkway_at), or they start at its mouth both. */
function railKerbs(t, e, g) {
  const { half, inner, kerb, wide } = mouthSection(t, e);
  if (!t.section.rail || !(kerb > 0) || walkwayAt(wide) < WALK_STANDS) return null;
  const rise = kerbsOf(g, inner, half, -FLOOR_UNDER, g.rows - 1), mouth = g.d0 + g.step;
  return rise[0] > mouth + 1e-6 || rise[1] > mouth + 1e-6 ? { kerbs: kerbsToSlice(rise, g, half, kerb * walkwayAt(wide)), rise } : null;
}

/**
 * Where a road tunnel starts by portal e, from its grid (5.18x's third fix, his words on 5.18x: "in locarno there is
 * this weird 'floating' piece at the entrance": Solduno's portal is mapped 4 to 5.5 m in front of the cliff, and the
 * tube's floor lay there on the road, its kerbs beside it with nothing behind them, a black slit). It starts where its
 * hillside does; in front of that the ground is its road (cuts.js addFronts, terrain.wgsl: the same ground, as drawn).
 *   bare   whether that ground is the road all across its floor: from its mouth in to where it rises, within FRONT_IN,
 *          nowhere more than FRONT_UNDER under the floor (the floor is left out over it: tunnel.wgsl tOverGround). Else
 *          the ground drops away beside it (the tunnel's other end, by the lake, off a bridge), and the floor runs on
 *          over it out to its mouth;
 *   kerbs  metres in from the portal its sides start, left and right as the tube runs, and its walkways with them: a row
 *          short of where the ground between the kerb and the wall first rises to near the walkway's top (the terrain
 *          keeps it up to there); its mouth where that is not within FRONT_IN (open ground beside it: they run on); no
 *          further in than its slice (kerbsToSlice, 5.18x9: its walls start there);
 *   rise   where that ground rises, left and right (kerbs not brought out to the slice): each walkway closed
 *          underneath up to there (ringMesh);
 *   start  metres in from the portal the tube starts for a body (placed.js boreAt): where `bare`, a row short of where
 *          the ground over its floor first rises; else its mouth;
 *   flat   metres in from its mouth to there: up to there the ground is its road however it slopes (cuts.js
 *          withFrontFlat: a step in it is no hillside's foot);
 *   fade   metres past the line from where its left side starts to where its right does that the ground over its floor
 *          has risen all across: its road looks as in the open up to there, and fades out inside (tunnel.wgsl tOpen; by
 *          the lake the hillside's foot lies 3 m past that line half-way, and an edge followed it across the road).
 */
function frontOf(t, e, g) {
  const { half, inner, kerb } = mouthSection(t, e);
  // (The grid's second row is at its mouth; as far in as the terrain keeps that ground, cuts.js addFronts.)
  const dOf = (i) => g.d0 + i * g.step, mouth = dOf(1), last = Math.min(g.rows - 1, Math.floor(Math.min(FRONT_IN, t.length / 2 - mouth) / g.step));
  const rise = kerbsOf(g, inner, half, kerb > 0 ? kerb - KERB_UNDER : FACE_LEVEL, last), kerbs = kerbsToSlice(rise, g, half, kerb);
  let bare = true, first = last + 1, fade = 0;
  for (let j = 0; j < g.cols; j++) {
    const c = g.c0 + j * g.cStep;
    if (Math.abs(c) > inner + g.cStep / 2) continue;
    let i = 1;
    for (; i <= last && g.ground[i * g.cols + j] < FACE_LEVEL; i++) if (g.ground[i * g.cols + j] < -FRONT_UNDER) bare = false;
    if (i > last) bare = false;
    else fade = Math.max(fade, dOf(i) - kerbs[0] - (kerbs[1] - kerbs[0]) * (0.5 - (0.5 * c) / g.c0));
    first = Math.min(first, i);
  }
  const start = bare ? Math.max(mouth, dOf(first - 1)) : mouth;
  return { bare, kerbs, rise, start, flat: start - mouth, fade };
}

/* What the tube is drawn up to over a grid's ground (5.18v), and how far the ground there is its roof.
 * Its roof: the cells where the ground lies the tube's headroom and ROOF_UNDER over the floor and under 20°
 * (terrain.wgsl roofOver), surely (ROOF_SURE higher and under ROOF_SURE_SLOPE, its edge worn off a cell: 5.18w, the
 * terrain keeps its own roof triangle by triangle, and where the grid's roof reached past it the tube stood open
 * under ground left out, a hole), eased in over the cells round its edge: 0 to 1, 0 past it.
 * What it is drawn up to: its slice (sliceOf, 5.18x9) as heights over the floor, (d − a − gamma c) / beta less the
 * shader's slack (tunnel.wgsl draws a pixel up to its cell's value and CLIP_SLACK over it: so from the slice in,
 * exactly), which the grid holds exactly (between any four of its places a plane is that plane: bilinear); where the
 * ground is the tube's roof, eased down into it, CLIP_SLACK under it (drawn up to it exactly). With no slice (the ground
 * meets the outline nowhere within the grid: the tube in the open there) the ground pushed out by the lining's end, as
 * before (5.18v): RING_OUT over it and as high as the ground a row further in, its notches filled (ROUND_PASSES of a
 * blur, never under it), nothing of the tube until the ground has risen FACE_LEVEL over the floor, column by column
 * from the mouth in (APRON: only what the way runs on, which is never left out). And `low`: the ground with its peaks
 * shaved off the same way (never over it), which the ring's outer side runs in under; in a road tunnel's (`road`)
 * `ways`, what its floor and walkways go by (tunnel.wgsl): in front of where the ground rises FACE_LEVEL, FRONT and how
 * high the ground lies there (they start there too: frontOf), else over that.
 * `g`: the grid's { d0, step, rows, c0, cStep, cols }; `slice`: sliceOf's, or null. { values, roof, low, ways }. */
function pushGrid(G, g, clear, slice, road) {
  const { rows, cols, d0, step, c0, cStep } = g, n = G.length, mask = new Float32Array(n);
  for (let i = 0; i < rows; i++) {
    const i0 = Math.max(0, i - 1), i1 = Math.min(rows - 1, i + 1);
    for (let j = 0; j < cols; j++) {
      const j0 = Math.max(0, j - 1), j1 = Math.min(cols - 1, j + 1), k = i * cols + j, h = G[k];
      const gd = (G[i1 * cols + j] - G[i0 * cols + j]) / ((i1 - i0) * step), gc = (G[i * cols + j1] - G[i * cols + j0]) / ((j1 - j0) * cStep);
      mask[k] = clear > 0 && h >= clear + ROOF_UNDER + ROOF_SURE && Math.hypot(gd, gc) <= ROOF_SURE_SLOPE ? 1 : 0;
    }
  }
  const worn = around(mask, rows, cols, Math.min), soft = blurred(worn, rows, cols), roof = new Float32Array(n);
  for (let k = 0; k < n; k++) roof[k] = worn[k] * Math.min(1, Math.max(0, soft[k]));
  // (In front of where the ground rises FACE_LEVEL over the floor, column by column from the mouth in.)
  const front = new Uint8Array(n);
  for (let j = 0; j < cols; j++) for (let k = j; k < n && G[k] < FACE_LEVEL; k += cols) front[k] = 1;
  const values = new Float32Array(n), low = Float32Array.from(G);
  if (slice) {
    const b = Math.max(slice.beta, SLICE_LEAN_LEAST);
    for (let i = 0; i < rows; i++) {
      for (let j = 0; j < cols; j++) values[i * cols + j] = (d0 + i * step - slice.a - slice.gamma * (c0 + j * cStep)) / b - CLIP_SLACK;
    }
  } else {
    for (let k = 0; k < n; k++) values[k] = Math.max(G[k] + RING_OUT, k + cols < n ? G[k + cols] : G[k] + RING_OUT);
  }
  for (let pass = 0; pass < ROUND_PASSES; pass++) {
    const up = slice ? null : blurred(values, rows, cols), down = blurred(low, rows, cols);
    for (let k = 0; k < n; k++) {
      if (up) values[k] = Math.max(values[k], up[k]);
      low[k] = Math.min(low[k], down[k]);
    }
  }
  for (let k = 0; k < n; k++) {
    if (!slice && front[k]) values[k] = APRON;
    values[k] += Math.min(0, G[k] - CLIP_SLACK - values[k]) * roof[k];
  }
  const ways = road ? Float32Array.from(G, (h, k) => (front[k] ? FRONT + Math.min(FRONT_MOST, Math.max(-FRONT_MOST, h)) : Math.max(h, FACE_LEVEL) + RING_OUT)) : null;
  return { values, roof, low, ways };
}

/**
 * The slice a portal's lining ends on (5.18x9, his words on 5.18x8: "the tunnel entrance is 'jagged', the front should
 * be a smooth cut, think of a tube, the end should be cut with one slice"; at the Ceneri base tunnel's north portal the
 * ground meets the lining's outline from 0.2 to 4.5 m in, on no one plane, and its end followed the ground in steps):
 * one plane through the tube, d = a + beta y + gamma c (metres in from the portal its lining ends at y metres over the
 * floor, c right of the bore's middle), from the grid's ground `G`:
 *   leaning back SLICE_LEAN_LEAST to SLICE_LEAN metres a metre up (never out over its foot), turned SLICE_TURN metres a
 *   metre right at most, either way;
 *   in front of where the ground first reaches the outline (`outline`: its places from FACE_LEVEL up) or rises
 *   FACE_LEVEL over the floor between the walls (`half` either side: so no ground stands inside the tube in front of
 *   it, where the terrain's bore opens the ground and nothing of the tube is drawn), RING_OUT along the tube and RING_OUT
 *   up from the ground where it lies gentler than 1 in 1 (its lining's end standing that far out of it, as before); at
 *   the mouth where that is nearer (the tube starts there);
 *   so the tube stands as little in the open as it may: the least of the mean of how far it does in front of where the
 *   ground meets the outline, and SLICE_KINK times the mean round the outline of how far its places seen at the mouth
 *   (the ground there under them) lie in front of it there (the lining ends at its mouth instead: a kink in the slice);
 *   searched on a grid of lean and turn, 20 steps each way, then round the best ten times finer (20 steps, then 10).
 * { a, beta, gamma, points (how many places of the outline the ground meets), out: [least, mean, most] (metres the tube
 * stands out of the ground there) }, or null where it meets fewer than SLICE_LEAST within the grid (the tube in the
 * open there: drawn up to the ground pushed out, as before).
 */
function sliceOf(G, g, outline, half) {
  // (Where the ground first reaches y metres over the floor at c, from the grid's first row; null where nowhere.)
  const met = (c, y) => {
    const r = reachOf(G, g, c, y, 0);
    return r.r === g.rows - 1 && rowValue(G, g, r.r, c) < y ? null : r.d;
  };
  // What it lies in front of, [c, y, d] after each other: the outline's places the ground meets (the first nP), then
  // where it rises between the walls; and the outline's places seen at the mouth (the ground at its second row under
  // them), [c, y] after each other.
  const B = [], Q = [];
  for (const [c, y] of outline ?? []) {
    if (rowValue(G, g, 1, c) < y) Q.push(c, y);
    const d = y >= FACE_LEVEL ? met(c, y) : null;
    if (d !== null) B.push(c, y, d);
  }
  const nP = B.length / 3;
  if (nP < SLICE_LEAST) return null;
  for (let j = 0; j < g.cols; j++) {
    const c = g.c0 + j * g.cStep, d = Math.abs(c) < half ? met(c, FACE_LEVEL) : null;
    if (d !== null) B.push(c, FACE_LEVEL, d);
  }
  const nB = B.length / 3, nQ = Q.length / 2, kinked = SLICE_KINK / outline.length;
  const bc = new Float64Array(nB), by = new Float64Array(nB), bd = new Float64Array(nB), qc = new Float64Array(nQ), qy = new Float64Array(nQ);
  for (let k = 0; k < nB; k++) { bc[k] = B[3 * k]; by[k] = B[3 * k + 1]; bd[k] = B[3 * k + 2]; }
  for (let k = 0; k < nQ; k++) { qc[k] = Q[2 * k]; qy[k] = Q[2 * k + 1]; }
  let reach = 0;
  for (let k = 0; k < nP; k++) reach += Math.max(bd[k], 0);
  // Each lean and turn's slice as far in as it may lie, and what it costs (per lean, what does not change with the turn).
  const w = new Float64Array(nB), u = new Float64Array(nB), v = new Float64Array(nQ), best = { a: 0, beta: 0, gamma: 0, cost: Infinity };
  const search = (beta0, gamma0, betaStep, gammaStep, steps) => {
    for (let i = -steps; i <= steps; i++) {
      // (Leans under the least taken as it, once.)
      const lean = beta0 + i * betaStep, beta = Math.max(SLICE_LEAN_LEAST, lean);
      if (beta > SLICE_LEAN + 1e-9 || (lean < SLICE_LEAN_LEAST && lean + betaStep <= SLICE_LEAN_LEAST)) continue;
      const m = RING_OUT * Math.max(1, beta);
      for (let k = 0; k < nB; k++) { u[k] = beta * by[k]; w[k] = Math.max(bd[k] - m, 0) - u[k]; }
      for (let k = 0; k < nQ; k++) v[k] = -beta * qy[k];
      for (let j = -steps; j <= steps; j++) {
        const gamma = gamma0 + j * gammaStep;
        if (Math.abs(gamma) > SLICE_TURN + 1e-9) continue;
        let a = Infinity, on = 0, kink = 0;
        for (let k = 0; k < nB; k++) { const x = w[k] - gamma * bc[k]; if (x < a) a = x; }
        for (let k = 0; k < nP; k++) { const x = a + u[k] + gamma * bc[k]; on += x > 0 ? x : 0; }
        for (let k = 0; k < nQ; k++) { const x = v[k] - a - gamma * qc[k]; if (x > 0) kink += x; }
        const cost = (reach - on) / nP + kinked * kink + SLICE_TIE * (beta + Math.abs(gamma));
        if (cost < best.cost - 1e-12) { best.a = a; best.beta = beta; best.gamma = gamma; best.cost = cost; }
      }
    }
  };
  search(SLICE_LEAN / 2, 0, SLICE_LEAN / 20, SLICE_TURN / 10, 10);
  search(best.beta, best.gamma, SLICE_LEAN / 200, SLICE_TURN / 100, 10);
  search(best.beta, best.gamma, SLICE_LEAN / 2000, SLICE_TURN / 1000, 5);
  const outs = [];
  for (let k = 0; k < nP; k++) outs.push(Math.max(bd[k], 0) - Math.max(best.a + best.beta * by[k] + best.gamma * bc[k], 0));
  return { a: best.a, beta: best.beta, gamma: best.gamma, points: nP, out: [Math.min(...outs), outs.reduce((x, o) => x + o, 0) / nP, Math.max(...outs)] };
}

/* The outline's points the lining's end runs round (ringOutline's run, from `from` metres over the floor up) as drawn
 * for a bore `w` times the section's width, SLICE_STEP apart at most: [[c, y], …], or null. */
function outlinePoints(sec, w, from) {
  const o = sec?.points ? ringOutline(sec, w) : null;
  if (!o) return null;
  const D = o.run.map(([a, h]) => drawnPoint(sec, a, h, w)), out = [];
  for (let k = 0; k + 1 < D.length; k++) {
    const [ax, ay] = D[k], [bx, by] = D[k + 1], m = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / SLICE_STEP));
    for (let i = 0; i <= m; i++) {
      if (i === m && k + 2 < D.length) break;
      const c = ax + ((bx - ax) * i) / m, y = ay + ((by - ay) * i) / m;
      if (y >= from) out.push([c, y]);
    }
  }
  return out;
}

/* A grid's cells each folded with the eight round it (f: Math.min wears a patch's edge off, Math.max grows it back). */
function around(a, rows, cols, f) {
  const out = new Float32Array(a.length);
  for (let i = 0; i < rows; i++) {
    for (let j = 0; j < cols; j++) {
      let v = a[i * cols + j];
      for (let ii = Math.max(0, i - 1); ii <= Math.min(rows - 1, i + 1); ii++) {
        for (let jj = Math.max(0, j - 1); jj <= Math.min(cols - 1, j + 1); jj++) v = f(v, a[ii * cols + jj]);
      }
      out[i * cols + j] = v;
    }
  }
  return out;
}

/* A grid blurred over the cells round each (1 2 1 across, then along; past its edges carried on straight, so ground
 * lying evenly stays exactly as it is). */
function blurred(a, rows, cols) {
  const across = new Float32Array(a.length), out = new Float32Array(a.length);
  for (let i = 0; i < rows; i++) {
    for (let j = 0, o = i * cols; j < cols; j++) {
      const v = a[o + j], l = j > 0 ? a[o + j - 1] : 2 * v - a[o + j + 1], r = j + 1 < cols ? a[o + j + 1] : 2 * v - a[o + j - 1];
      across[o + j] = (l + 2 * v + r) / 4;
    }
  }
  for (let i = 0; i < rows; i++) {
    for (let j = 0; j < cols; j++) {
      const k = i * cols + j, v = across[k], u = i > 0 ? across[k - cols] : 2 * v - across[k + cols], d = i + 1 < rows ? across[k + cols] : 2 * v - across[k - cols];
      out[k] = (u + 2 * v + d) / 4;
    }
  }
  return out;
}

/**
 * Portal e's grid from the ground along its axis as its fit found it (placed.js: the bare ground over its middle, a
 * metre apart from AXIS_OUT out, from the very end of one up at the ground; one column, the whole width), until the ground
 * as drawn there is known; null where it has none. Ground not known stands over everything. No lining stands out from it
 * (`coarse`).
 */
export function axisGrid(t, e) {
  const f = t.fit[e], a = f?.axis;
  if (!a || a.length < 2) return null;
  const W = (f.side || f.half) + CLIP_PAST, rows = a.length, values = new Float32Array(rows * 2);
  for (let i = 0; i < rows; i++) values[2 * i] = values[2 * i + 1] = Number.isFinite(a[i]) ? a[i] : 1e4;
  const g = { d0: f.top ? -roofStart(t, e) : -AXIS_OUT, step: 1, rows, c0: -W, cStep: 2 * W, cols: 2, ground: values, coarse: true };
  return f.top ? topped(g) : { ...g, values, roof: null };
}

/* The bore's middle at s along a spine (TUBE_POINT doubles a point) and the way right of it there: [lon, lat, metres a
 * degree of longitude, right east, right north, the middle's metres right of the spine, the bore's extra half-width]
 * (as line.js middleAt). `at.k`: the piece last found, moved from. */
function frameOf(p, n, s, at) {
  let k = Math.max(0, Math.min(at.k, n - 2));
  while (k + 2 < n && p[(k + 1) * TUBE_POINT + 2] < s) k++;
  while (k > 0 && p[k * TUBE_POINT + 2] > s) k--;
  at.k = k;
  const a = k * TUBE_POINT, b = Math.min(n - 1, k + 1) * TUBE_POINT, span = p[b + 2] - p[a + 2];
  const u = span > 1e-9 ? Math.min(1, Math.max(0, (s - p[a + 2]) / span)) : 0;
  const lon = p[a] + (p[b] - p[a]) * u, lat = p[a + 1] + (p[b + 1] - p[a + 1]) * u, off = p[a + 3] + (p[b + 3] - p[a + 3]) * u;
  const m = 111320 * Math.cos((lat * Math.PI) / 180), dx = (p[b] - p[a]) * m, dy = (p[b + 1] - p[a + 1]) * 111132, l = Math.hypot(dx, dy) || 1;
  const rX = dy / l, rY = -dx / l;
  return [lon + (off * rX) / m, lat + (off * rY) / 111132, m, rX, rY, off, p[a + 4] + (p[b + 4] - p[a + 4]) * u];
}

/**
 * Whether a tube stands open to the sky over a place by a portal, by its grid (5.22a, placed.js: a body comes in there from
 * over it, and nothing holds it down): in front of the slice its lining ends on, `y` metres over the floor, and no ground
 * left over it as its roof.
 * @param g  the portal's grid (clipGrid)
 * @param d  metres in from the portal, `c` metres right of the bore's middle as the tube runs
 */
export function openAt(g, d, c, y) {
  if (behindSlice(g, d, c, y)) return false;
  const r = Math.max(0, (d - g.d0) / g.step), i = Math.floor(r);
  return r < g.rows - 1 && rowValue(g.roof, g, i, c) * (i + 1 - r) + rowValue(g.roof, g, i + 1, c) * (r - i) < ROOF_HALF;
}

/**
 * Metres of ground as drawn over a passage's floor by its end up at it (topGrid): `d` metres in as the grid counts them, `c`
 * right of its middle; Infinity past the grid's last row (its roof is over it there).
 */
export function groundOver(g, d, c) {
  const r = Math.max(0, (d - g.d0) / g.step), i = Math.min(Math.floor(r), g.rows - 2);
  return r >= g.rows - 1 ? Infinity : rowValue(g.ground, g, i, c) * (i + 1 - r) + rowValue(g.ground, g, i + 1, c) * (r - i);
}

/* A grid's value at row r (whole) and `c` metres right of the bore's middle (linear across, as the shader). */
function rowValue(vals, g, r, c) {
  const cc = Math.min(Math.max((c - g.c0) / g.cStep, 0), g.cols - 1), j = Math.min(Math.floor(cc), g.cols - 2), o = r * g.cols + j;
  return vals[o] + (vals[o + 1] - vals[o]) * (cc - j);
}

/* Metres in where a grid's `vals` (and `slack` over them) first reach `y` at `c` (between its rows), and its row there;
 * at its last row where they do nowhere (past it the tube is drawn whole). */
function reachOf(vals, g, c, y, slack) {
  let before = rowValue(vals, g, 0, c) + slack;
  if (before >= y) return { d: g.d0, r: 0 };
  for (let r = 1; r < g.rows; r++) {
    const v = rowValue(vals, g, r, c) + slack;
    if (v >= y) return { d: g.d0 + g.step * (r - 1 + (y - before) / Math.max(v - before, 1e-6)), r };
    before = v;
  }
  return { d: g.d0 + g.step * (g.rows - 1), r: g.rows - 1 };
}

/* The cross-section's run round its walls and vault, from the right wall's foot over to the left's (the profile's points
 * whose edge on is a wall's, the vault's or a box's roof, and the point that edge ends at), each foot run on straight
 * down to RING_FOOT under the floor; and its bottom, from the left wall's foot round over the walkways and the floor to
 * the right one's: { run: [[a, h], …], bottom: [[a, h], …] } in the section's own terms where the bore is `w` times its
 * width (its walkways given way there: givenWay), or null. */
function ringOutline(sec, w) {
  const prof = sec.points, n = prof.length / 4, ringy = (k) => { const m = prof[((k + n) % n) * 4 + 2]; return m === MATERIAL.WALL || m === MATERIAL.VAULT || m === MATERIAL.CEILING; };
  const point = (k) => givenWay(sec, prof[(k % n) * 4], prof[(k % n) * 4 + 1], w);
  let k0 = -1;
  for (let k = 0; k < n; k++) if (ringy(k) && !ringy(k - 1)) { k0 = k; break; }
  if (k0 < 0) return null;
  const run = [];
  let k = k0;
  for (; k <= k0 + n; k++) { run.push(point(k)); if (!ringy(k)) break; }
  if (run.length < 2) return null;
  const bottom = [];
  for (let j = k; j <= k0 + n; j++) bottom.push(point(j));
  run.unshift([run[0][0], -RING_FOOT]);
  run.push([run[run.length - 1][0], -RING_FOOT]);
  return { run, bottom };
}

/* A point of the cross-section where the bore is `w` times its width, a railway's walkways given way there (tunnel.c
 * placed: lowered with them, a bored tube's walls' foot down along its circle). (5.18x's fifth fix: round the Ceneri base
 * tunnel's north portal the lining's end stood on the walkways' height beside the tube's wall, and the walkway's own end
 * 0.45 m high across the left track, no walkway behind it.) */
function givenWay(sec, a, h, w) {
  const inner = sec.low?.inner ?? sec.low?.half ?? 0;
  if (!sec.rail || !(sec.kerb > 0 && sec.walkway > 0) || Math.abs(a) < inner - 1e-3 || h < 1e-4 || h > sec.kerb + 1e-3) return [a, h];
  const y = h * walkwayAt(w), c = wallRound(sec);
  return [c > 0 && Math.abs(a) > inner + 1e-3 ? Math.sign(a) * Math.sqrt(Math.max(0, a * a + (c - h) ** 2 - (c - y) ** 2)) : a, y];
}

/* A point of the cross-section as the mesh draws it for a bore `w` times the section's width (tunnel.c placed): across
 * stretched, above the springline up by vaultUp: [metres right of the bore's middle, over the floor]. */
function drawnPoint(sec, a, h, w) {
  return [a * w, h > sec.spring ? sec.spring + (h - sec.spring) * vaultUp(w) : h];
}

/* The run's points as drawn for a bore `w` times as wide, RING_STEP apart at most (each of its edges cut evenly, its own
 * points kept): [{ k (its edge), t (how far along it), at (metres round the run), n: its outward normal there as drawn
 * ([right, up]: its edge's, the mean of the two at a point of the run's own), o: where its outer edge is, `T` out, from
 * it ([right, up]) }]. The outer edge is each edge moved out, mitred where two meet at a corner standing out (MITRE_MOST
 * times T out at most) and cut back to where they meet where the run turns in, so it never runs back over itself (5.18v's
 * second fix: moved out point by point it folded where a bored tube's wall leans out over its foot run on down, a wedge
 * standing out beside the mouth). Along the arch (an edge whose ends both lie on its circle) its outer edge and its
 * normals follow the curve as drawn, not the straight piece between the outline's points (5.18x, his words: "the tunnel
 * 'edges' do not curve really well, you still see the 'lines'": round the Ceneri base tunnel's north portal, stretched
 * 2.4 to 3.3 times, those pieces were 1.25 to 2.3 m long, each shaded flat); its inner edge stays on the outline as the
 * tube's mesh has it (within 1 to 5 cm of the curve there), so no slit opens between the two. Where the arch meets a
 * straight edge at a corner turning in (a bored tube's wall on its walkway), its outer edge starts (or stops) where it
 * crosses the straight one's, as two straight ones are cut back to where they meet. */
function ringPoints(run, sec, w, T) {
  const D = run.map(([a, h]) => drawnPoint(sec, a, h, w)), K = D.length, u = [], nE = [], len = [];
  for (let k = 0; k + 1 < K; k++) {
    const dx = D[k + 1][0] - D[k][0], dy = D[k + 1][1] - D[k][1], l = Math.hypot(dx, dy) || 1e-9;
    u.push([dx / l, dy / l]); nE.push([dy / l, -dx / l]); len.push(l);
  }
  // The arch's edges: their ends' angles round its circle (rising as the run goes round it, counter-clockwise), or null.
  const arch = sec.arch, onArch = ([a, h]) => Math.abs(Math.hypot(a, h - arch.y) - arch.r) < 1e-3;
  const arcs = len.map((_, k) => {
    if (!arch || !onArch(run[k]) || !onArch(run[k + 1])) return null;
    const t0 = Math.atan2(run[k][1] - arch.y, run[k][0]);
    let t1 = Math.atan2(run[k + 1][1] - arch.y, run[k + 1][0]);
    while (t1 < t0 - Math.PI) t1 += 2 * Math.PI;
    while (t1 > t0 + Math.PI) t1 -= 2 * Math.PI;
    return [t0, t1];
  });
  // Arch edge k's outer edge `t` along it (0 to 1) as drawn, and its outward normal there (the stretch's inverse on
  // the circle's).
  const arcOut = (k, t) => {
    const th = arcs[k][0] + t * (arcs[k][1] - arcs[k][0]), h = arch.y + arch.r * Math.sin(th), p = drawnPoint(sec, arch.r * Math.cos(th), h, w);
    const nx = Math.cos(th) / w, ny = Math.sin(th) / (h > sec.spring ? vaultUp(w) : 1), l = Math.hypot(nx, ny) || 1;
    return [[p[0] + (T * nx) / l, p[1] + (T * ny) / l], [nx / l, ny / l]];
  };
  // Each run's own point where two edges meet: where their outer edges meet (from: on along the edge after it, to: on
  // along the one before it, both from their starts; a corner standing out too far, its normals' mean instead).
  const from = len.map(() => -Infinity), to = len.map(() => Infinity), mitre = [];
  for (let k = 1; k + 1 < K; k++) {
    const a = u[k - 1], b = u[k], cr = a[0] * b[1] - a[1] * b[0], dn = [nE[k][0] - nE[k - 1][0], nE[k][1] - nE[k - 1][1]];
    let m = [D[k][0] + T * nE[k][0], D[k][1] + T * nE[k][1]];
    if (Math.abs(cr) > 1e-6) {
      const sa = (T * (dn[0] * b[1] - dn[1] * b[0])) / cr, sb = (T * (dn[0] * a[1] - dn[1] * a[0])) / cr;
      const q = [m[0] + sb * b[0], m[1] + sb * b[1]];
      if (Math.hypot(q[0] - D[k][0], q[1] - D[k][1]) <= MITRE_MOST * T) { m = q; from[k] = sb; to[k - 1] = len[k - 1] + sa; }
      else { const x = nE[k - 1][0] + nE[k][0], y = nE[k - 1][1] + nE[k][1], l = Math.hypot(x, y) || 1; m = [D[k][0] + (T * x) / l, D[k][1] + (T * y) / l]; }
    }
    mitre[k] = m;
  }
  // Where an arch edge meets a straight one at a corner turning in: how far along it its outer edge is T out from the
  // straight edge's line (before that, inside it: moved out point by point it ran back over itself there, a face
  // folded), its points before that sharing the corner, the straight edge's outer edge cut back to it. An arch edge too
  // short to reach it is drawn straight, the corner moving on to its far end.
  const trim = len.map(() => [0, 1]);
  // (Where f, rising or falling once over [lo, hi], is 0: on its side under 0 or on the other.)
  const crossing = (f, under, lo = 0, hi = 1) => {
    for (let it = 0; it < 30; it++) { const m = (lo + hi) / 2; if ((f(m) < 0) === under) lo = m; else hi = m; }
    return under ? hi : lo;
  };
  const beyond = (q, k, e) => (q[0] - D[k][0]) * nE[e][0] + (q[1] - D[k][1]) * nE[e][1] - T;
  const alongOuter = (q, e) => (q[0] - D[e][0] - T * nE[e][0]) * u[e][0] + (q[1] - D[e][1] - T * nE[e][1]) * u[e][1];
  const turnsIn = (a, b) => a[0] * b[1] - a[1] * b[0] < 0;
  for (let k = 1; k + 1 < K; k++) {
    if (!arcs[k] || arcs[k - 1] || !turnsIn(nE[k - 1], arcOut(k, 0)[1])) continue;
    const f = (t) => beyond(arcOut(k, t)[0], k, k - 1);
    if (f(0) >= 0) continue;
    if (f(1) < 0) { arcs[k] = null; continue; }
    trim[k][0] = crossing(f, true);
    mitre[k] = arcOut(k, trim[k][0])[0];
    to[k - 1] = alongOuter(mitre[k], k - 1);
  }
  for (let k = K - 2; k >= 1; k--) {
    if (arcs[k] || !arcs[k - 1] || !turnsIn(arcOut(k - 1, 1)[1], nE[k])) continue;
    const f = (t) => beyond(arcOut(k - 1, t)[0], k, k);
    if (f(1) >= 0) continue;
    if (f(trim[k - 1][0]) < 0) { arcs[k - 1] = null; continue; }
    trim[k - 1][1] = crossing(f, false, trim[k - 1][0]);
    mitre[k] = arcOut(k - 1, trim[k - 1][1])[0];
    from[k] = alongOuter(mitre[k], k);
  }
  const out = [];
  let along = 0;
  for (let k = 0; k + 1 < K; k++) {
    const m = Math.max(1, Math.ceil(len[k] / RING_STEP));
    for (let i = 0; i < m; i++) {
      const t = i / m, s = t * len[k], p = [D[k][0] + s * u[k][0], D[k][1] + s * u[k][1]];
      let n = nE[k], q;
      if (arcs[k] && (i > 0 || k === 0 || arcs[k - 1])) {
        [q, n] = arcOut(k, Math.min(Math.max(t, trim[k][0]), trim[k][1]));
      } else if (i === 0 && k > 0) {
        // (The arch's side of a corner shaded by its own normal there.)
        const nb = arcs[k - 1] ? arcOut(k - 1, trim[k - 1][1])[1] : nE[k - 1], na = arcs[k] ? arcOut(k, trim[k][0])[1] : n;
        const x = nb[0] + na[0], y = nb[1] + na[1], l = Math.hypot(x, y);
        n = l > 0.3 ? [x / l, y / l] : na;
        q = mitre[k];
      } else {
        const sc = Math.min(Math.max(s, from[k]), to[k]);
        q = [D[k][0] + T * nE[k][0] + sc * u[k][0], D[k][1] + T * nE[k][1] + sc * u[k][1]];
      }
      out.push({ k, t, at: along + s, n, o: [q[0] - p[0], q[1] - p[1]] });
    }
    along += len[k];
  }
  const last = K - 2;
  out.push({ k: last, t: 1, at: along, n: nE[last], o: [T * nE[last][0], T * nE[last][1]] });
  return out;
}

/* Where ringPoints' point `p` lies as drawn for a bore `w` times as wide: [right, up]. */
function ringPointAt(run, sec, p, w) {
  const A = drawnPoint(sec, run[p.k][0], run[p.k][1], w), B = drawnPoint(sec, run[p.k + 1][0], run[p.k + 1][1], w);
  return [A[0] + (B[0] - A[0]) * p.t, A[1] + (B[1] - A[1]) * p.t];
}

/* Places by portal e of a placed tube: `frame(d)` the bore's middle `d` metres in from the portal and the way right there
 * (frameOf; out of the portal straight on along its way out), `wideAt(d)` how many times the section's width the bore is
 * there, `place(d, c, y)` the place `c` metres right of that middle and `y` over the floor: from `origin` (earth-centred
 * metres) `p`, the ways `right` and `up` there and `out` of the portal, metres along the tube `s`, the middle right of the
 * spine `off`, and `wide`. */
function placesBy(t, e, origin) {
  const end = t.ends[e], f = t.fit[e], L = t.length, sec = t.section, low = sec.low ?? null;
  const spine = t.points, n = spine.length / TUBE_POINT, o = e ? (n - 1) * TUBE_POINT : 0;
  const sEnd = e ? L : 0, at = { k: e ? n - 2 : 0 }, mouth = frameOf(spine, n, sEnd, { k: at.k }), floorEnd = t.floorAt(sEnd);
  const rX = e ? end.dirY : -end.dirY, rY = e ? -end.dirX : end.dirX;
  const E = new Float64Array(3), N = new Float64Array(3), U = new Float64Array(3), q3 = new Float64Array(3);
  const frame = (d) => (d < 0 ? [mouth[0] - (end.dirX * d) / mouth[2], mouth[1] - (end.dirY * d) / 111132, mouth[2], rX, rY, spine[o + 3], spine[o + 4]]
    : frameOf(spine, n, Math.min(L, Math.max(0, e ? L - d : d)), at));
  const wideAt = (d) => boreWide(sec.half, frame(d)[6], low);
  const place = (d, c, y) => {
    const s = e ? L - d : d, q = frame(d);
    const lon = q[0] + (q[3] * c) / q[2], lat = q[1] + (q[4] * c) / 111132;
    const floor = d < 0 ? floorEnd - f.rise * d : t.floorAt(s);
    geodeticToEcef(lon, lat, floor + y, q3);
    enuBasis(lon, lat, E, N, U);
    const level = (x, z) => [E[0] * x + N[0] * z, E[1] * x + N[1] * z, E[2] * x + N[2] * z];
    return { p: [q3[0] - origin[0], q3[1] - origin[1], q3[2] - origin[2]], right: level(q[3], q[4]), up: [U[0], U[1], U[2]], s, off: q[5],
      wide: boreWide(sec.half, q[6], low), out: level(end.dirX, end.dirY) };
  };
  return { frame, wideAt, place };
}

/**
 * Portal e's mouth for the shader (tunnel.wgsl tThrough: whether the eye looks in by it), five rows of four floats: a
 * frame of its own at the slice its lining ends on, half-way up it (the tube is as good as straight that near). The
 * floor's middle there (metres from the mesh's `origin`), the way in, the way right as the tube runs and up, each with a
 * number of the slice (sliceAt: metres in from the portal at the floor's middle, more a metre up, more a metre right) or
 * the floor's rise a metre in (NO_SLICE: it has no slice, and the rest is nothing); then how far in from the portal that
 * place is, and the vault's crown over it.
 */
export function mouthRows(t, e, g, origin) {
  const rows = new Float32Array(MOUTH_FLOATS), z = g.slice;
  if (!z) { rows[15] = NO_SLICE; return rows; }
  const f = t.fit[e], d = Math.min(t.length, Math.max(0, sliceAt(z, 0, f.crown / 2)));
  const { p, right, up } = placesBy(t, e, origin).place(d, 0, 0), way = scale(cross(up, right), e ? -1 : 1);
  rows.set([...p, z.a, ...way, z.beta, ...right, z.gamma, ...up, g.grade, d, f.crown, 0, 0]);
  return rows;
}

/**
 * The lining's end standing out of the ground round portal e of a placed tube (5.18v, see the top), from its grid:
 * its end face where the tube is drawn up to (on its slice: 5.18x9, its outer edge too, so its end is one face through
 * the lining; at the mouth where that lies in front of it) and its outer side from there in to where the ground is
 * RING_BURY over that, round the cross-section's walls and vault as the mesh stretches them for the bore
 * where each point ends (tunnel.c placed), as thick as its roof, its corners shared and shaded smooth; none at an end up
 * at the ground, and none where the
 * ground there is the tube's roof (closed where it stops), and under it the end of the floor and the walkways (a road
 * tunnel's where each starts: frontOf; a railway's walkways where they start: railKerbs).
 * { vertices: ArrayBuffer (STRIDE each, positions from the mesh's origin), indices: Uint32Array }, or null.
 * @param origin  the tube's mesh's origin (earth-centred, metres)
 */
export function ringMesh(t, e, g, origin) {
  if (!g || g.coarse || g.top || !g.ground || !t.section?.points) return null;
  const sec = t.section, { wideAt, place } = placesBy(t, e, origin), W = wideAt(0), outline = ringOutline(sec, W);
  if (!outline) return null;
  const T = Math.min(RING_MOST, Math.max(RING_LEAST, t.collarWidth || RING_MOST)), slice = g.slice ?? null;
  const { run, bottom } = outline;
  // Each point's end (where the tube is drawn up to its height, the bore as wide as it is there) and how far in its
  // outer side stands out of the ground with its peaks shaved off (the loop runs counter-clockwise seen along the tube:
  // outward is to the right of the way round it).
  const pts = ringPoints(run, sec, W, T), K = pts.length;
  const found = pts.map((p) => {
    let [c, y] = ringPointAt(run, sec, p, W), r = reachOf(g.values, g, c, y, CLIP_SLACK);
    const w = wideAt(Math.max(0, r.d));
    if (Math.abs(w - W) > 1e-4) { [c, y] = ringPointAt(run, sec, p, w); r = reachOf(g.values, g, c, y, CLIP_SLACK); }
    // (None where the ground round its end is the tube's roof: the lining goes on under it, and the vault over a roof
    // met by the hill behind it is no mouth. Its foot run on under the floor is never under a roof.)
    const roofed = y >= 0 && g.roof ? rowValue(g.roof, g, r.r, c) >= ROOF_HALF : false;
    // (Its outer edge's end on the slice too, dq: as far on from the inner one's as the slice lies there; in front of
    // the grid's first row, the slice's own.)
    const cq = c + p.o[0], yq = y + p.o[1], at = slice && r.r === 0 ? sliceAt(slice, c, y) : r.d;
    const d = Math.max(0, at), dq = slice ? Math.max(0, at + slice.beta * (yq - y) + slice.gamma * (cq - c)) : d;
    return { d, dq, under: Math.max(d, dq, reachOf(g.low ?? g.ground, g, cq, yq + RING_BURY, 0).d), c, y, cq, yq, roofed };
  });
  // Round the run, its gaps under RING_GAP filled and its pieces under RING_RUN left out (no teeth).
  const keep = found.map((r) => !r.roofed);
  const runsOf = (want) => {
    const out = [];
    for (let k = 0; k < K; k++) {
      if (keep[k] !== want) continue;
      let j = k;
      while (j + 1 < K && keep[j + 1] === want) j++;
      out.push([k, j]);
      k = j;
    }
    return out;
  };
  for (const [a, b] of runsOf(false)) if (a > 0 && b + 1 < K && pts[b + 1].at - pts[a - 1].at <= RING_GAP + RING_STEP) keep.fill(true, a, b + 1);
  for (const [a, b] of runsOf(true)) if (pts[b].at - pts[a].at < RING_RUN) keep.fill(false, a, b + 1);
  const ends = found.map((r, k) => (keep[k] ? r : null));
  const verts = [], idx = [];
  const along = (pl) => (e ? pl.out : [-pl.out[0], -pl.out[1], -pl.out[2]]);
  const vertex = (pl, nrm, c, y) => { verts.push({ p: pl.p, n: nrm, s: pl.s, a: c + pl.off, h: y, way: along(pl), off: pl.off, wide: pl.wide }); return verts.length - 1; };
  // A triangle and a quad facing `nrm` (their corners round them either way: turned to face it, as tunnel.c quad); one of
  // no area left out (under a square millimetre: where an outer side has no length at one of its points, or no width
  // between points whose outer edge meets in one corner, a sliver along it turned either way by rounding).
  const tri = (A, B, C, nrm) => {
    const way = cross(sub(verts[B].p, verts[A].p), sub(verts[C].p, verts[A].p));
    if (Math.hypot(way[0], way[1], way[2]) > 2e-6) idx.push(A, ...(dot(way, nrm) < 0 ? [C, B] : [B, C]));
  };
  const quad = (A, B, C, D, nrm) => { tri(A, B, C, nrm); tri(A, C, D, nrm); };
  // Its end face: from the inner side to the outer one at each point's end, each piece facing out of the tube (and up),
  // a point's corners shared by the pieces either side, shaded by the mean of the two.
  const A = ends.map((r) => r && place(r.d, r.c, r.y)), B = ends.map((r) => r && place(r.dq, r.cq, r.yq)), faceN = [];
  for (let k = 0; k + 1 < K; k++) {
    let fn = null;
    if (ends[k] && ends[k + 1]) {
      const fc = cross(sub(B[k + 1].p, A[k].p), sub(A[k + 1].p, B[k].p)), l = Math.hypot(fc[0], fc[1], fc[2]);
      if (l > 1e-9) { fn = scale(fc, 1 / l); if (dot(fn, add(A[k].out, A[k].up)) < 0) fn = scale(fn, -1); }
    }
    faceN.push(fn);
  }
  const ai = [], bi = [];
  for (let k = 0; k < K; k++) {
    const n0 = k > 0 ? faceN[k - 1] : null, n1 = k + 1 < K ? faceN[k] : null;
    if (!n0 && !n1) { ai.push(-1); bi.push(-1); continue; }
    const sum = add(n0 ?? [0, 0, 0], n1 ?? [0, 0, 0]), m = Math.hypot(sum[0], sum[1], sum[2]) > 0.3 ? unit(sum) : n1 ?? n0;
    ai.push(vertex(A[k], m, ends[k].c, ends[k].y));
    bi.push(vertex(B[k], m, ends[k].cq, ends[k].yq));
  }
  for (let k = 0; k + 1 < K; k++) if (faceN[k]) quad(ai[k], bi[k], bi[k + 1], ai[k + 1], faceN[k]);
  // Its outer side: from the end face in to where the ground is RING_BURY over it, each piece between two of its points as
  // far as either needs it, in rows of corners every RING_ROW metres, the same for all its points, each corner where the
  // bore is as wide as it is there: along the tube's bends and its width. (5.22a: up to 5.18y four pieces a point however
  // long, straight across a bend where the ground beside a wall stays low: a post in the open stood in the middle of the
  // road in a 39 m underpass.)
  const length = (k) => (ends[k] ? ends[k].under - ends[k].dq : -1);
  const upTo = pts.map((_, k) => (ends[k] && ends[k + 1] && Math.max(length(k), length(k + 1)) >= 0.01
    ? RING_ROW * Math.ceil(Math.max(ends[k].under, ends[k + 1].under) / RING_ROW) : -Infinity));
  // Point k's corners along it, on its outer edge or its inner one, each facing `n` (right, up).
  const alongside = (k, outer, n) => {
    const r = ends[k], [x0, h0] = outer ? pts[k].o : [0, 0], row = [];
    const corner = (d, [c, y]) => { const pl = place(d, c + x0, y + h0); row.push({ d, v: vertex(pl, unit(add(scale(pl.right, n[0]), scale(pl.up, n[1]))), c + x0, y + h0) }); };
    corner(outer ? r.dq : r.d, [r.c, r.y]);
    // (Not a sliver after its first.)
    for (let d = RING_ROW * Math.floor(row[0].d / RING_ROW + 1.05), to = Math.max(upTo[k - 1] ?? -Infinity, upTo[k]); d <= to; d += RING_ROW) corner(d, ringPointAt(run, sec, pts[k], wideAt(d)));
    return row;
  };
  // The faces between two such rows, up to `to` metres in: the row that is behind moves on.
  const join = (a, b, to) => {
    const next = (row, i) => (row[i + 1]?.d <= to ? row[i + 1].d : Infinity);
    for (let i = 0, j = 0; Math.min(next(a, i), next(b, j)) < Infinity;) {
      const nrm = unit(add(verts[a[i].v].n, verts[b[j].v].n));
      if (next(a, i) <= next(b, j)) { tri(a[i].v, a[i + 1].v, b[j].v, nrm); i++; } else { tri(a[i].v, b[j + 1].v, b[j].v, nrm); j++; }
    }
  };
  const rows = pts.map((p, k) => (Math.max(upTo[k - 1] ?? -Infinity, upTo[k]) > -Infinity ? alongside(k, true, p.n) : null));
  for (let k = 0; k + 1 < K; k++) if (upTo[k] > -Infinity) join(rows[k], rows[k + 1], upTo[k]);
  // Closed where it stops (the ground the tube's roof beside a point, or the run's end): from the inner side to the
  // outer one, from its end in to where its outer side ends, facing on round the run.
  for (let k = 0; k < K; k++) {
    if (!(length(k) >= 0.01)) continue;
    for (const side of [-1, 1]) {
      if (ends[k + side]) continue;
      const on = [-pts[k].n[1] * side, pts[k].n[0] * side];
      join(alongside(k, false, on), alongside(k, true, on), Infinity);
    }
  }
  // Under it, the end of the floor and the walkways where the way runs out to (the mouth), down RING_FOOT under the
  // floor as its foot reaches, facing out of the tube. A road tunnel's where each starts (frontOf), and a railway's
  // walkways where they start further in (railKerbs): a walkway a solid block there, its outer side closed up to where
  // its wall starts and its kerb run on down; its floor, where it runs on over lower ground, a slab, its sides closed up
  // to the walkways (or the walls) and underneath.
  const panel = (corners, facing) => {
    const at = corners.map(([d, c, y]) => place(d, c, y)), nrm = facing(at[0]);
    quad(...at.map((pl, k) => vertex(pl, nrm, corners[k][1], corners[k][2])), nrm);
  };
  const outward = (pl) => pl.out, down = (pl) => scale(pl.up, -1), aside = (side) => (pl) => scale(pl.right, side);
  // (A metre at a time along the tube, so it follows its bends.)
  const alongIt = (from, to, strip) => {
    const n = to - from > 0.01 ? Math.ceil(to - from) : 0;
    for (let k = 0; k < n; k++) strip(from + ((to - from) * k) / n, from + ((to - from) * (k + 1)) / n);
  };
  const sideOf = (from, to, c, y, side) => alongIt(from, to, (a, b) => panel([[a, c, y], [b, c, y], [b, c, -RING_FOOT], [a, c, -RING_FOOT]], aside(side)));
  const front = g.front ?? null, kerbs = front?.kerbs ?? g.kerbs ?? null, rise = front?.rise ?? g.rise ?? kerbs;
  for (let i = 0; i + 1 < bottom.length; i++) {
    const [c0, y0] = drawnPoint(sec, bottom[i][0], bottom[i][1], W), [c1, y1] = drawnPoint(sec, bottom[i + 1][0], bottom[i + 1][1], W);
    if (Math.abs(c1 - c0) < 1e-3) continue;
    const walkway = y0 > 1e-3, side = c0 + c1 > 0 ? 1 : -1, d = kerbs && walkway ? kerbs[side > 0 ? 1 : 0] + KERB_LAP : 0;
    if (front?.bare && !walkway) continue;
    panel([[d, c0, y0], [d, c1, y1], [d, c1, -RING_FOOT], [d, c0, -RING_FOOT]], outward);
    if (!kerbs) continue;
    const wallFrom = (c, y) => reachOf(g.values, g, c, y, CLIP_SLACK).d;
    if (walkway) {
      const [kerb, wall] = side > 0 ? [Math.min(c0, c1), Math.max(c0, c1)] : [Math.max(c0, c1), Math.min(c0, c1)], to = wallFrom(wall, y0);
      sideOf(d, to, wall, y0, side);
      sideOf(d, to, kerb, 0, -side);
      // (Brought out to the slice in front of where the ground under it rises, 5.18x9: closed underneath up to there.)
      alongIt(d, rise[side > 0 ? 1 : 0], (a, b) => panel([[a, kerb, -RING_FOOT], [b, kerb, -RING_FOOT], [b, wall, -RING_FOOT], [a, wall, -RING_FOOT]], down));
    } else {
      const c = Math.max(c0, c1), ends = [-1, 1].map((s, k) => (sec.kerb > 0 && sec.walkway > 0 ? kerbs[k] : wallFrom(s * c, 0)));
      sideOf(d, ends[0], -c, 0, -1);
      sideOf(d, ends[1], c, 0, 1);
      alongIt(d, Math.max(...ends, ...rise), (a, b) => panel([[a, -c, -RING_FOOT], [b, -c, -RING_FOOT], [b, c, -RING_FOOT], [a, c, -RING_FOOT]], down));
    }
  }
  if (!idx.length) return null;
  // Into the vertex layout (tunnel.c put_vertex: the material in the normal's w, the bore's middle and width).
  const buf = new ArrayBuffer(verts.length * STRIDE), dv = new DataView(buf);
  verts.forEach((v, i) => {
    const b = i * STRIDE;
    dv.setFloat32(b, v.p[0], true); dv.setFloat32(b + 4, v.p[1], true); dv.setFloat32(b + 8, v.p[2], true);
    dv.setInt16(b + 12, snorm(v.n[0]), true); dv.setInt16(b + 14, snorm(v.n[1]), true); dv.setInt16(b + 16, snorm(v.n[2]), true);
    dv.setInt16(b + 18, MATERIAL.COLLAR, true);
    dv.setFloat32(b + 20, v.s, true); dv.setFloat32(b + 24, v.a, true); dv.setFloat32(b + 28, v.h, true);
    dv.setFloat32(b + 32, 0, true); dv.setFloat32(b + 36, 0, true);
    dv.setInt16(b + 40, snorm(v.way[0]), true); dv.setInt16(b + 42, snorm(v.way[1]), true); dv.setInt16(b + 44, snorm(v.way[2]), true);
    dv.setInt16(b + 46, 0, true);
    dv.setInt16(b + 48, snorm(v.off / 64), true); dv.setInt16(b + 50, snorm((v.wide - 1) / 16), true);
  });
  return { vertices: buf, indices: Uint32Array.from(idx) };
}

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const snorm = (v) => Math.round(Math.max(-1, Math.min(1, v)) * 32767);

/* The places a portal's grid is stamped by (the ground drawn there): its corners at the mouth and CLIP_STAMP_IN metres
 * in (at an end up at the ground, to where its roof has begun), and its middle half-way. */
function stampPlaces(t, e) {
  const end = t.ends[e], f = t.fit[e], L = t.length, spine = t.points, n = spine.length / TUBE_POINT;
  const W = (f.side || f.half) + CLIP_PAST, din = f.top ? Math.min(L, roofStart(t, e) + TOP_IN) : Math.min(CLIP_STAMP_IN, L / 2), at = { k: e ? n - 2 : 0 };
  const rX = e ? end.dirY : -end.dirY, rY = e ? -end.dirX : end.dirX;
  const place = (q, c) => [q[0] + (rX * c) / q[2], q[1] + (rY * c) / 111132];
  const mouth = frameOf(spine, n, e ? L : 0, at), inner = frameOf(spine, n, e ? L - din : din, at), half = frameOf(spine, n, e ? L - din / 2 : din / 2, at);
  return [place(mouth, -W), place(mouth, W), place(inner, -W), place(inner, W), place(half, 0)];
}

export class TubeClips {
  /**
   * The tubes' grids made again where the ground drawn under them changed (into each tube's `clips`: per end a grid
   * or null).
   * @param tubes        the placed tubes drawn (placed.js PlacedTube)
   * @param drawnGround  (lon, lat) => the ground as drawn there, or null where the tile drawn there is not indexed
   * @param drawnEntry   (lon, lat) => the ground's index of the tile drawn there (terrain/ground.js), or null
   * @param wantDrawn    (lon, lat) => the tile drawn there asked to be indexed
   * @param made         (tube, end, grid) => told each grid made from the ground as drawn (its ring: view.js), or null
   */
  run(tubes, { drawnGround, drawnEntry, wantDrawn }, made = null) {
    const start = performance.now(), n = tubes.length;
    for (let k = 0; k < n; k++) {
      const t = tubes[((this.next ?? 0) + k) % n];
      t.clips ??= [null, null];
      t.clipStamp ??= [null, null];
      for (let e = 0; e < 2; e++) {
        const top = t.ends[e].type === TUBE_END.TOP;
        if (!(top || t.ends[e].type === TUBE_END.PORTAL) || !t.fit[e]) continue;
        // (From its fit's ground along its axis until the ground as drawn is known.)
        t.clips[e] ??= axisGrid(t, e);
        const places = (t.clipPlaces ??= [null, null])[e] ??= stampPlaces(t, e);
        const stamp = places.map(([lon, lat]) => drawnEntry(lon, lat));
        const was = t.clipStamp[e];
        if (was && was.every((x, i) => x === stamp[i])) continue;
        const grid = stamp.every(Boolean) ? (top ? topGrid : clipGrid)(t, e, drawnGround, wantDrawn) : null;
        if (!grid) { for (const [lon, lat] of places) wantDrawn(lon, lat); continue; }
        t.clips[e] = grid;
        t.clipStamp[e] = stamp;
        made?.(t, e, grid);
      }
      if (performance.now() - start > CLIP_MS) { this.next = ((this.next ?? 0) + k + 1) % n; return; }
    }
  }
}
