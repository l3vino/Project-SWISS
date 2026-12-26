/* groups.js — tunnel runs (runs.js) from the tiles round the camera made
 * into tubes: one bore each, with the line it follows, how wide it is along
 * it, and what each of its ends is.
 *
 * Runs are cut where another tunnel line of their family ends on them (a
 * switch, a carriageway joining), then joined into chains where they go on:
 * across a tile's edge (two CUT ends within JOIN_CUT) and at nodes (two NODE
 * ends within JOIN_NODE), the straightest pair first, whatever their layers
 * (a line's layer changes along a tunnel). Chains of one family that run
 * beside each other, within TUBE_APART and parallel, over a share of the
 * shorter one share a bore: a double-track railway tunnel's two tracks lie
 * 4 to 4.5 m apart, a station's tracks in one cavern too; a motorway's two
 * tubes lie 25 to 50 m apart, single-track base tunnels' 17 to 40 m, and get
 * one each. Two whose portals lie beside each other at heights of their own
 * (`apart`: levels.js) get one each too, however near they run (5.22c). A
 * bore's spine is its longest chain; every SPINE_STEP along it, the other
 * chains beside it set how far the bore reaches either side (the tracks
 * fanning out to the switches behind a portal), held and smoothed along. What
 * of a chain is not the bore's makes one of its own (5.22c): a tunnel that
 * lies over it or passes it by (partOver), what runs across it or further off
 * than two share one, a branch leaving it (keepBeside), and one that comes out
 * of the hill well before the others, or well past them, as far in from there
 * as there is room for two (partStaggered). A bore's ends:
 *   PORTAL  the spine, or a chain beside it near its end, comes out;
 *   OPEN    it runs on beyond the tiles looked at (trace.js follows it);
 *   CLOSED  it stops (a dead end, or the data stops);
 *   JOIN    it meets another bore (a branch, carriageways joining).
 * Runs on a decode thread (workers/codec.js, 'tunnel-tubes').
 */

import { END } from './runs.js';

/* Metres two CUT ends (the tiles' crossing points differ by tenths of a
 * metre) and two NODE ends may be apart and still be the same point, and
 * how far back from an end its way is taken (the last few metres of a line
 * at a node are often a short kink). */
const JOIN_CUT = 2;
const JOIN_NODE = 0.5;
const JOIN_LOOK = 20;
/* Metres apart, and how parallel (cosine), two chains may be and run in one
 * bore, and how much of the shorter (share of its samples) must. 15 m: the
 * two carriageways drawn 10 to 14 m apart for the first 400 m inside the
 * Gotthard road tunnel's wide north portal at Göschenen are one bore; twin
 * single-track tubes (17 m and more) are not. */
const TUBE_APART = 15;
/* Metres their boxes lie apart, runs have nothing to do with each other (byPlace): more than two bores' lines may, and a
 * curve bulges out between its nodes. */
const RUNS_APART = 25;
const TUBE_PARALLEL = 0.8;
const TUBE_SHARE = 0.3;
const SHARE_STEP = 4;
/* Metres between the spine's samples, how far along and across another
 * chain's points are looked for beside one, and the shortest stretch of a
 * chain outside its bore that makes a bore of its own. */
export const SPINE_STEP = 2;
const BESIDE_ALONG = 1.5;
const BESIDE_ACROSS = 20;
/* A railway's line shares the bore only where it lies within RAIL_GAP of the spine's track or of a track that does
 * (5.17t): a double track's lie 4 to 4.5 m apart, a station's fanning out behind a portal 4.5 to 6 m, 10 to 12 m
 * across an island platform (Göschenen's to 19.6 m off the spine: one cavern, as before); past that gap each single
 * track goes on in a tube of its own (the Ceneri base tunnel's west line, 8.4 m off the east one at the portal by
 * Giubiasco and 20 m off 732 m in, stood in one cavern up to 25 m wide with it the whole way: the real tubes lie
 * 40 m apart; his words on 5.17s: "Make the intersections actually work"; now one bore for its first ~230 m).
 * Stretches in or out shorter than RAIL_RUN metres are taken as their neighbours. A road's or a path's shares it where
 * two bores have no room side by side with BORES_ROCK metres of rock between them (5.22c), and within TUBE_APART
 * (gapBetween, keepBeside). */
const RAIL_GAP = 12, BORES_ROCK = 3.5;
const RAIL_RUN = 20;
/* Metres a chain's end lies off a portal at most and is it (`apart`). */
const PORTAL_OFF = 1;
/* Metres a spine's hint may lie off a chain's line and be on it (5.18a: tunnels.js puts them where a branch has left
 * the line it shared a bore with, ~15 m off it by Giubiasco). */
const HINT_OFF = 5;
/* The order of a cluster's spines (5.18i): the longer first only up to SPINE_CAP metres, and only by more than SPINE_TIE
 * (5.18a took the longest: by Giubiasco the Ceneri base tunnel's east line and the line into its west tube leave one
 * mouth and ran 6180 m each to the tiles' edge, the longer by under a metre, whichever the tiles in at the time made
 * so; over 50 orders of the same tiles coming in, the junction came out 8 ways: tools/grouping-test.mjs). */
const SPINE_CAP = 2000, SPINE_TIE = 1;
const FAMILY_RAIL = 2;
/* (So a line that comes out of the hill nearer than that to its bore's end comes out with the others, vector/portals.js.) */
export const BRANCH_LEAST = 10;
/* Metres before the others or past them a line comes out of the hill at the least to have a bore of its own there
 * (partStaggered). And metres two lines beside each other need across for a bore each: a railway's tracks (laid closer than
 * two bores have room); half the two ways' widths together, less WAYS_LESS (WAY_WIDE: one the schema gives none); and the
 * share of that at which a mouth of its own still fits beside the others' bore, the two running into each other. */
const STAGGERED = 5;
const RAIL_ROOM = 5, WAYS_LESS = 1, WAY_WIDE = 7, ROOM_LEAST = 0.75;
export const roomBeside = (family, a, b) => (family === FAMILY_RAIL ? RAIL_ROOM : ((a || WAY_WIDE) + (b || WAY_WIDE)) / 2 - WAYS_LESS);
/* How wide a way's own bore is (sections.js: a walkway's 3 m, a road's 3.7 m more than it, 11 m at the most), and metres
 * apart at most two lines beside each other share one. */
const boreWide = (way) => (way <= 2 ? 3 : Math.min(11, (way || WAY_WIDE) + 3.7));
const gapBetween = (family, a, b) => (family === FAMILY_RAIL ? RAIL_GAP : Math.min(TUBE_APART, (boreWide(a) + boreWide(b)) / 2 + BORES_ROCK));
/* Metres over which the reach is held (the most within WIDTH_HOLD) and then
 * smoothed (a tent over WIDTH_SMOOTH either side) along the spine. */
const WIDTH_HOLD = 6;
const WIDTH_SMOOTH = 10;
/* Metres from a spine's end within which a chain beside it coming out makes
 * the bore's end a portal. */
const PORTAL_NEAR = 25;

/* A tube's ends: a portal in a hillside; its line going on beyond what is loaded; closed; opening into another; up at the
 * ground by its own stairs or ramp (5.22c: passages.js). */
export const TUBE_END = { PORTAL: 1, OPEN: 2, CLOSED: 3, JOIN: 4, TOP: 5 };
/* Floats per spine point in a tube's points. */
export const TUBE_POINT = 5;

/** How much wider than one line a tube is at its widest, metres either side (`p`: its points). */
export function widestExtra(p) {
  let most = 0;
  for (let o = 4; o < p.length; o += TUBE_POINT) most = Math.max(most, p[o]);
  return most;
}

/* A sample of a tube's `lines` (5.17q; 5.17o kept only the outermost either side): how many lines lie side by side
 * there, then each (at most LINE_MOST) in metres right of the spine, in order, the spine's own at 0 among them. */
export const LINE_MOST = 6;
export const LINE_FLOATS = 1 + LINE_MOST;
/* A turnout (5.17q; its curve since 5.18j: turnout()): a track whose line's data ends within SWITCH_FAR of another
 * track runs into it; beside it, over a reverse curve SWITCH_LEAST to 2 × SWITCH_LENGTH metres long; with none so
 * near, on as it lies to the bore's end if that is within RUN_ON. */
const SWITCH_FAR = 6, SWITCH_LENGTH = 55, SWITCH_LEAST = 8, RUN_ON = 40;

const M_LAT = 111132;

/**
 * Tubes from runs.
 * @param runs  [{ kind, family, layer, points: Float64Array [lon, lat, …], ends: [{ type, degree }, …] }]
 *              from every tile near the camera (each tile's runs only inside it)
 * @param priority  kind id → importance (the most important kind names a tube)
 * @param hints  [{ lon, lat, rank }]: points a bore's spine is to run through (5.18a: tunnels.js spineHints), the
 *               higher rank first; a cluster with none on any of its chains takes its longest
 * @param apart  [[lon, lat, lon, lat], …]: two portals each whose lines are not to share a bore (levels.js)
 * @param widths  kind id → its ways' width, metres (roomBeside)
 * @returns [{ key, family, kind, kinds (every kind its lines have), layer, tracks, oneway (every line in it one way),
 *            town (the share of its own line under a built-up place: runs.js), length,
 *            points: Float64Array, TUBE_POINT per sample: lon, lat, metres along, the bore's middle that many metres
 *              right of the spine, metres it reaches beyond one line either side,
 *            lines: Float32Array, LINE_FLOATS per sample (where its lines are: tunnel.c's tracks),
 *            ends: [{ type, lon, lat, dirX, dirY (unit, east and north, outwards), past (a portal's: metres out of it
 *              a line beside its spine comes out of the hill, where that is past its end; else none), joins (a JOIN's:
 *              whether the line it opens into is there) }, …],
 *            web (the name of all the tubes whose lines hang together, one through another: its own key where none do) }]
 */
export function tubesFrom(runs, priority = {}, hints = [], apart = [], widths = {}) {
  return byPlace(runs).flatMap((near) => tubesOf(near, priority, hints, apart, widths));
}

/**
 * One tube along one line that no other shares its bore with (5.22c: passages.js, which joins its pieces itself).
 * @param points  [lon, lat, …]
 * @param ends    [TUBE_END, TUBE_END]
 * @param step    metres between its points at most
 * @returns as one of tubesFrom's, or null (under a metre long)
 */
export function tubeAlong({ points, family, layer, kinds, ends, step = SPINE_STEP }, priority = {}) {
  const frame = frameOf(boxOf([{ points }])), n = points.length / 2, xs = [], ys = [];
  for (let k = 0; k < n; k++) { xs.push((points[2 * k] - frame.lon0) * frame.M_LON); ys.push((points[2 * k + 1] - frame.lat0) * M_LAT); }
  return boreOf(chainOf(xs, ys, family, layer, new Set(kinds), ends, { step }), [], frame, priority).tube;
}

/* A local frame in metres round the middle of a box, to the nearest FRAME_AT of a degree (3.5 km: a length along the
 * parallel to 3 in 10,000; 5.22c: the same frame, and so the same tubes to the last digit, when a tile next to it brings
 * more runs. Round the middle itself every one of them came out a few centimetres longer or shorter). */
const FRAME_AT = 1 / 32;
function frameOf(box) {
  const middle = (a, b) => Math.round((a + b) / 2 / FRAME_AT) * FRAME_AT, lat0 = middle(box.s, box.n);
  return { lon0: middle(box.w, box.e), lat0, M_LON: 111320 * Math.cos((lat0 * Math.PI) / 180) };
}

/* The runs in groups that have nothing to do with each other: of one family, and nowhere within RUNS_APART. (5.22a: each
 * group's tubes are made in metres of its own place. In one frame for all the runs there were, a degree of longitude was
 * as long as half-way between the northernmost and the southernmost town visited: the passage at Lugano's station, 100.1 m
 * long, was 99.0 m after a look at Olten, and with that of the lower section passages under 100 m have.) */
function byPlace(runs) {
  const boxes = runs.map((r) => boxOf([r])), near = joiner(runs.length), dLat = RUNS_APART / M_LAT;
  // From the west: each with those begun before it that reach as far.
  let open = [];
  for (const i of boxes.map((_, k) => k).sort((a, b) => boxes[a].w - boxes[b].w)) {
    const b = boxes[i], dLon = RUNS_APART / (111320 * Math.cos((Math.max(-b.s, b.n) * Math.PI) / 180));
    open = open.filter((j) => boxes[j].e >= b.w - dLon);
    for (const j of open) if (runs[j].family === runs[i].family && boxes[j].n >= b.s - dLat && boxes[j].s <= b.n + dLat) near.join(i, j);
    open.push(i);
  }
  return near.groups(runs);
}

/* The box round runs, degrees. */
function boxOf(runs) {
  const b = { w: Infinity, s: Infinity, e: -Infinity, n: -Infinity };
  for (const { points: p } of runs) {
    for (let i = 0; i < p.length; i += 2) { b.w = Math.min(b.w, p[i]); b.e = Math.max(b.e, p[i]); b.s = Math.min(b.s, p[i + 1]); b.n = Math.max(b.n, p[i + 1]); }
  }
  return b;
}

/* Things joined two at a time (union–find), by their numbers up to n: join(i, j), of(i), the number all joined to it share,
 * joined(i, j), whether they are by now, and groups(things), them in lists of those joined, each list and the lists in the
 * things' order. */
function joiner(n) {
  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (i) => { while (parent[i] !== i) i = parent[i] = parent[parent[i]]; return i; };
  return {
    join(i, j) { parent[find(i)] = find(j); },
    of: find,
    joined: (i, j) => find(i) === find(j),
    groups(things) {
      const lists = new Map();
      things.forEach((t, i) => { const r = find(i); if (!lists.has(r)) lists.set(r, []); lists.get(r).push(t); });
      return [...lists.values()];
    },
  };
}

/* tubesFrom for runs that may have to do with each other. */
function tubesOf(runs, priority, hints, apart, widths) {
  // In metres of the runs' own place (not round their mean, summed as they came: 5.18j, a tube's end on its key's 10 m
  // rounding came out under one name or the other by the last bits of the sum).
  const frame = frameOf(boxOf(runs)), { lon0, lat0, M_LON } = frame;

  // 0. Runs in metres (with each end's next node beyond it, a portal's open way's), cut where another run's NODE end lies on
  // one of their points.
  let rs = runs.map((r) => {
    const n = r.points.length / 2, metres = (p, k) => [(p[2 * k] - lon0) * M_LON, (p[2 * k + 1] - lat0) * M_LAT];
    const xs = new Float64Array(n), ys = new Float64Array(n);
    for (let k = 0; k < n; k++) [xs[k], ys[k]] = metres(r.points, k);
    const next = r.ends.map(({ approach }, e) => {
      const k = e ? n - 1 : 0;
      for (let i = 0; i < (approach?.length ?? 0) / 2; i++) { const q = metres(approach, i); if (Math.hypot(q[0] - xs[k], q[1] - ys[k]) >= NODE_MERGE) return q; }
      return null;
    });
    return { xs, ys, n, family: r.family, layer: r.layer, kind: r.kind, oneway: r.oneway === true, town: r.town ?? 0, ends: r.ends.map((e) => e.type), next };
  });
  rs = cutAtNodes(rs);

  // 1. Join runs at their ends: end e of run i is 2i + e.
  const ends = [];
  rs.forEach((q, i) => {
    for (let e = 0; e < 2; e++) {
      const k = e ? q.n - 1 : 0, [ox, oy] = outward(q, e);
      ends.push({ run: i, e, x: q.xs[k], y: q.ys[k], ox, oy, type: q.ends[e], family: q.family, mate: -1, met: false });
    }
  });
  const endGrid = new Grid(4);
  ends.forEach((d, i) => endGrid.addPoint(d.x, d.y, i));
  const pairs = [], found = [], meeting = [];   // (meeting: the runs that share a node, two and two)
  ends.forEach((d, i) => {
    if (d.type !== END.CUT && d.type !== END.NODE) return;
    const reach = d.type === END.CUT ? JOIN_CUT : JOIN_NODE;
    for (const j of endGrid.near(d.x, d.y, reach, found)) {
      if (j <= i) continue;
      const f = ends[j];
      if (f.run === d.run || f.family !== d.family || f.type !== d.type) continue;
      const dist = Math.hypot(f.x - d.x, f.y - d.y);
      if (dist > reach) continue;
      if (d.type === END.NODE) { d.met = f.met = true; meeting.push([d.run, f.run]); }
      // How straight the line runs on through the join: the two ends point away from each other.
      const straight = -(d.ox * f.ox + d.oy * f.oy);
      if (straight < 0.5) continue;
      pairs.push({ i, j, score: straight - dist * 0.01 });
    }
  });
  pairs.sort((a, b) => b.score - a.score);
  for (const p of pairs) {
    if (ends[p.i].mate >= 0 || ends[p.j].mate >= 0) continue;
    ends[p.i].mate = p.j; ends[p.j].mate = p.i;
  }

  // 2. Chains: runs walked through their joins, from an unjoined end (then loops).
  const used = new Uint8Array(rs.length), chainOfRun = new Int32Array(rs.length);
  const chains = [];
  const walk = (start) => {
    const xs = [], ys = [], kinds = new Set();
    let layer = Infinity, e = start, last, oneway = true, built = 0, all = 0;
    for (;;) {
      const run = rs[ends[e].run];
      used[ends[e].run] = 1;
      chainOfRun[ends[e].run] = chains.length;
      kinds.add(run.kind);
      layer = Math.min(layer, run.layer);
      oneway &&= run.oneway;
      for (let k = 1; k < run.n; k++) { const len = Math.hypot(run.xs[k] - run.xs[k - 1], run.ys[k] - run.ys[k - 1]); all += len; built += run.town * len; }
      const fwd = ends[e].e === 0;
      // (Where it goes on from the run before, the two ends as one: their middle, whichever came first; 5.18j, the
      // first's alone moved a tube's end by up to the metre or two two runs' ends lie apart at a tile's edge.)
      if (xs.length) {
        const k0 = fwd ? 0 : run.n - 1, j = xs.length - 1;
        xs[j] = (xs[j] + run.xs[k0]) / 2; ys[j] = (ys[j] + run.ys[k0]) / 2;
      }
      for (let k = xs.length ? 1 : 0; k < run.n; k++) { const kk = fwd ? k : run.n - 1 - k; xs.push(run.xs[kk]); ys.push(run.ys[kk]); }
      last = 2 * ends[e].run + (fwd ? 1 : 0);
      const mate = ends[last].mate;
      if (mate < 0 || used[ends[mate].run]) break;
      e = mate;
    }
    const types = [endType(ends[start]), endType(ends[last])], next = [start, last].map((i) => rs[ends[i].run].next[ends[i].e]), joins = [ends[start].met, ends[last].met];
    if (backwards(xs, ys, types)) for (const list of [xs, ys, types, next, joins]) list.reverse();
    const wide = Math.max(...[...kinds].map((k) => widths[k] ?? 0));
    return Object.assign(chainOf(xs, ys, ends[start].family, layer, kinds, types, { next }), { id: chains.length, joins, oneway, town: all > 0 ? built / all : 0, wide });
  };
  for (let i = 0; i < ends.length; i++) if (!used[ends[i].run] && ends[i].mate < 0) chains.push(walk(i));
  for (let i = 0; i < rs.length; i++) if (!used[i]) chains.push(walk(2 * i));
  // Which of them hang together, one through another: those that share a node, and those in one bore (5.22c: a tunnel may
  // lie right over another's end: in Zurich a motorway's branch under a street's took that one's floor, 23 m up).
  const webs = joiner(chains.length);
  for (const [a, b] of meeting) webs.join(chainOfRun[a], chainOfRun[b]);

  // 3. Chains beside each other share a bore, the nearest first: two out of portals at heights of their own never do, nor
  // by a third beside both of them. (Two portals of one line are none of that, levels.js: a short tunnel's.)
  const sharing = joiner(chains.length), near = [];
  const parted = apart.map(([lonA, latA, lonB, latB]) => [[lonA, latA], [lonB, latB]].map(([lon, lat]) => chainsOut(chains, (lon - lon0) * M_LON, (lat - lat0) * M_LAT)))
    .filter(([one, other]) => !one.some((i) => other.includes(i)));
  const parts = (a, b) => parted.some(([one, other]) => one.some((i) => other.some((j) => (sharing.joined(a, i) && sharing.joined(b, j)) || (sharing.joined(a, j) && sharing.joined(b, i)))));
  for (let a = 0; a < chains.length; a++) for (let b = a + 1; b < chains.length; b++) {
    const A = chains[a], B = chains[b];
    if (A.family !== B.family || !boxesNear(A.box, B.box, TUBE_APART)) continue;
    const [short, long] = A.length <= B.length ? [A, B] : [B, A], off = offBeside(short, long);
    if (off < Infinity) near.push({ a, b, off, at: Math.min(A.box[0], B.box[0]) });
  }
  if (parted.length) near.sort((p, q) => p.off - q.off || p.at - q.at);
  for (const { a, b } of near) if (!parts(a, b)) sharing.join(a, b);

  // 4. Per cluster, bores: the chain a hint lies on (the highest rank), else the longest up to SPINE_CAP, else the one
  // from the stronger end, else from the east (firstOf), is a spine; what lies beside it, its width; what lies beyond,
  // more chains. (5.18a: by the longest alone the bore out of a portal followed whichever line the tiles loaded had the
  // more of: by Giubiasco the Ceneri base tunnel's east line, then, flying in, the west one, then the east again; the
  // hints keep it on the line a whole tunnel traced from that portal runs on.)
  const hs = hints.map((h) => ({ x: (h.lon - lon0) * M_LON, y: (h.lat - lat0) * M_LAT, rank: h.rank }));
  const rankOf = (c) => {
    let best = 0;
    for (const h of hs) {
      if (h.rank <= best || h.x < c.box[0] - HINT_OFF || h.x > c.box[2] + HINT_OFF || h.y < c.box[1] - HINT_OFF || h.y > c.box[3] + HINT_OFF) continue;
      if (nearestSample(c, h.x, h.y, HINT_OFF, found) >= 0) best = h.rank;
    }
    return best;
  };
  const tubes = [], spines = [];
  for (let members of sharing.groups(chains)) {
    while (members.length) {
      const ranks = hs.length && members.length > 1 ? members.map(rankOf) : null;
      let si = 0;
      for (let i = 1; i < members.length; i++) if (firstOf(members[i], members[si], ranks?.[i] ?? 0, ranks?.[si] ?? 0)) si = i;
      const spine = members[si], others = members.filter((_, i) => i !== si);
      const { tube, left, within } = boreOf(spine, others, frame, priority);
      for (const c of within) webs.join(spine.id, c.id);
      if (tube && !isStub(tube)) { tubes.push(tube); spines.push(spine.id); }
      members = left;
    }
  }
  namedApart(tubes);
  const names = new Map(), webAt = (i) => webs.of(spines[i]);
  tubes.forEach(({ key }, i) => { if (!(names.get(webAt(i)) <= key)) names.set(webAt(i), key); });
  tubes.forEach((t, i) => { t.web = names.get(webAt(i)); });
  return tubes;
}

/* Whether a tube is but a few metres of a line that ends blind, with no way out: no tunnel. */
function isStub({ length, ends }) {
  return length < BRANCH_LEAST && ends.some((e) => e.type === TUBE_END.CLOSED) && ends.every((e) => e.type === TUBE_END.CLOSED || e.type === TUBE_END.JOIN);
}

/* How strong a chain's end is: a portal, where it opens into another, closed, cut at the tiles' edge. */
const END_RANK = { [TUBE_END.PORTAL]: 3, [TUBE_END.JOIN]: 2, [TUBE_END.CLOSED]: 1, [TUBE_END.OPEN]: 0 };

/* Whether a chain walked from its first point runs the wrong way (5.18i: it ran as the runs came, and a tube's ends
 * swapped from load to load): it runs from its stronger end, between two alike from the west (then the south). */
function backwards(xs, ys, types) {
  const a = END_RANK[types[0]] ?? 0, b = END_RANK[types[1]] ?? 0, n = xs.length - 1;
  if (a !== b) return b > a;
  return xs[n] !== xs[0] ? xs[n] < xs[0] : ys[n] < ys[0];
}

/* A chain's stronger end, between two alike the more easterly (then northerly): { rank, x, y }. */
function anchorOf(c) {
  const [p, q] = [0, 1].map((e) => ({ rank: END_RANK[c.ends[e]] ?? 0, x: e ? c.xs[c.n - 1] : c.xs[0], y: e ? c.ys[c.n - 1] : c.ys[0] }));
  if (p.rank !== q.rank) return p.rank > q.rank ? p : q;
  return p.x !== q.x ? (p.x > q.x ? p : q) : p.y >= q.y ? p : q;
}

/* Whether chain a is a cluster's spine before chain b (their hints' ranks ra, rb), the same whatever order the tiles
 * came in (5.18i): the higher rank; the longer up to SPINE_CAP, by more than SPINE_TIE; the stronger end; the more
 * easterly, then northerly, of their ends (by Giubiasco the east line's portal end lies 11 m east of the other's). */
function firstOf(a, b, ra, rb) {
  if (ra !== rb) return ra > rb;
  const la = Math.min(a.length, SPINE_CAP), lb = Math.min(b.length, SPINE_CAP);
  if (Math.abs(la - lb) > SPINE_TIE) return la > lb;
  const pa = anchorOf(a), pb = anchorOf(b);
  if (pa.rank !== pb.rank) return pa.rank > pb.rank;
  return pa.x !== pb.x ? pa.x > pb.x : pa.y > pb.y;
}

/**
 * Tubes with a name each (tubeKey: `key`): of those between the same two places (two ways round) the shorter keeps it, the
 * others' have a + more each, the same whatever order they came in.
 */
export function namedApart(tubes) {
  const taken = new Set(), middle = ({ points }) => points[Math.floor(points.length / TUBE_POINT / 2) * TUBE_POINT];
  for (const t of [...tubes].sort((a, b) => a.length - b.length || middle(a) - middle(b))) {
    while (taken.has(t.key)) t.key += '+';
    taken.add(t.key);
  }
  return tubes;
}

/* A tube's name: its family and ends to ~1 m, either way round (up to 5.22b2 to ~10 m: of two tunnels side by side that
 * had one name only one was built). */
function tubeKey(family, lonA, latA, lonB, latB) {
  const q = (v) => Math.round(v * 100000);
  let a = `${q(lonA)},${q(latA)}`, b = `${q(lonB)},${q(latB)}`;
  if (a > b) [a, b] = [b, a];
  return `${family}|${a}|${b}`;
}

/* An end's kind as a bore's: a CUT nothing went on from runs beyond the tiles; a NODE nothing went on from meets
 * other tunnel lines (another bore, or a line of this one beside). */
function endType(d) {
  switch (d.type) {
    case END.PORTAL: return TUBE_END.PORTAL;
    case END.CUT: return TUBE_END.OPEN;
    case END.NODE: return TUBE_END.JOIN;
    default: return TUBE_END.CLOSED;
  }
}

/* The way out of a run at end e (unit): from the point JOIN_LOOK back along it (or its other end) to the end. */
function outward(q, e) {
  const step = e ? -1 : 1, k0 = e ? q.n - 1 : 0;
  let k = k0, len = 0;
  while (k + step >= 0 && k + step < q.n && len < JOIN_LOOK) {
    len += Math.hypot(q.xs[k + step] - q.xs[k], q.ys[k + step] - q.ys[k]);
    k += step;
  }
  const dx = q.xs[k0] - q.xs[k], dy = q.ys[k0] - q.ys[k], l = Math.hypot(dx, dy) || 1;
  return [dx / l, dy / l];
}

/* Runs cut at their points where another run's NODE end (same family) lies. */
function cutAtNodes(rs) {
  const nodes = new Grid(2), found = [];
  const nodeEnds = [];
  rs.forEach((q, i) => {
    for (let e = 0; e < 2; e++) {
      if (q.ends[e] !== END.NODE) continue;
      const k = e ? q.n - 1 : 0;
      nodes.addPoint(q.xs[k], q.ys[k], nodeEnds.length);
      nodeEnds.push({ run: i, x: q.xs[k], y: q.ys[k], family: q.family });
    }
  });
  if (!nodeEnds.length) return rs;
  const out = [];
  rs.forEach((q, i) => {
    const cuts = [];
    for (let k = 1; k + 1 < q.n; k++) {
      for (const j of nodes.near(q.xs[k], q.ys[k], JOIN_NODE, found)) {
        const d = nodeEnds[j];
        if (d.run === i || d.family !== q.family || Math.hypot(d.x - q.xs[k], d.y - q.ys[k]) > JOIN_NODE) continue;
        if (cuts[cuts.length - 1] !== k) cuts.push(k);
      }
    }
    if (!cuts.length) { out.push(q); return; }
    let from = 0;
    for (const k of [...cuts, q.n - 1]) {
      out.push({ ...q, xs: q.xs.subarray(from, k + 1), ys: q.ys.subarray(from, k + 1), n: k + 1 - from,
        ends: [from === 0 ? q.ends[0] : END.NODE, k === q.n - 1 ? q.ends[1] : END.NODE], next: [from === 0 ? q.next[0] : null, k === q.n - 1 ? q.next[1] : null] });
      from = k;
    }
  });
  return out;
}

/* The curve a chain follows (5.17q, his words on 5.17p: "the tunnels do not follow smooth curves"): a centripetal
 * Catmull-Rom spline through its nodes (Yuksel, Schaefer and Keyser 2011: no cusp or loop within a span, tight to the
 * nodes), where 5.17p took the straight lines between them and only rounded the kinks over a few metres (mesh.js
 * `smoothed`), so a curve mapped by nodes 30 to 60 m apart showed as straight stretches with bends. Mapped nodes lie
 * on the track or the road's middle, and the true curve bulges out of the straight line between two by up to a metre
 * (60 m apart on a 400 m radius: 1.1 m); the spline puts it back. Nodes within NODE_MERGE of each other are one (a
 * tile's edge cut beside a node, a stub at a join); where a line turns by more than CORNER_TURN at a node the curve
 * keeps the corner (a data corner or a junction, not a curve). So does a road's or a path's that turns by more than
 * CURVE_TURN there and would, by the stretches either side, bend round less than CURVE_LEAST metres, or lie more than
 * CURVE_OFF metres off the line between its nodes (5.22c: an underpass has straight walls and corners, and the map is as
 * close to the ground as that; as a curve one of two stretches of 16 m, 40 degrees apart, lay 1.4 m off its line, its ends
 * 20 degrees askew). Sampled every CURVE_STEP before the even samples are taken by length. */
const NODE_MERGE = 1;
const CORNER_TURN = (50 * Math.PI) / 180, CURVE_TURN = (10 * Math.PI) / 180, CURVE_LEAST = 40, CURVE_OFF = 1;
const CURVE_STEP = 0.5;

/* `next`: per end the line's next node beyond it ([x, y]: at a portal the open way's), or null; `curves`: whether it turns
 * in curves only (a railway's). */
function curveOf(xs, ys, next, curves) {
  const n = xs.length, px = [xs[0]], py = [ys[0]];
  for (let k = 1; k < n; k++) {
    const far = Math.hypot(xs[k] - px[px.length - 1], ys[k] - py[py.length - 1]) >= NODE_MERGE;
    if (far) { px.push(xs[k]); py.push(ys[k]); }
    else if (k === n - 1 && px.length > 1) { px[px.length - 1] = xs[k]; py[py.length - 1] = ys[k]; }
  }
  if (px.length === 1 && n > 1) { px.push(xs[n - 1]); py.push(ys[n - 1]); }
  const m = px.length;
  // How it bends at node j: `turn` (radians, to the left), the stretches before and after it, and whether it keeps a corner
  // there; null at an end with no node known beyond.
  const node = (j) => (j < 0 ? next[0] : j >= m ? next[1] : [px[j], py[j]]);
  const bends = px.map((x, j) => {
    const a = node(j - 1), b = node(j + 1);
    if (!a || !b) return null;
    const ax = x - a[0], ay = py[j] - a[1], bx = b[0] - x, by = b[1] - py[j], la = Math.hypot(ax, ay), lb = Math.hypot(bx, by);
    const turn = Math.atan2(ax * by - ay * bx, ax * bx + ay * by), size = Math.abs(turn), radius = (la + lb) / (2 * size);
    const tight = radius < CURVE_LEAST || Math.max(la, lb) ** 2 > 8 * radius * CURVE_OFF;
    return { turn, la, lb, corner: size > CORNER_TURN || (!curves && size > CURVE_TURN && tight) };
  });
  // The node the span from node j to node j + d (d: 1, or -1 backwards) comes from: the one before j; at a corner straight
  // back; past an end with none known as far beyond it as j + d is before it, the line turned on as it bends there (as much a
  // metre, by the shorter of the stretches beside that node, so never more than there). (Up to 5.22b2 a point on a parabola
  // through the end's last three nodes, as if they were evenly spaced: with the second stretch more than twice as long as the
  // first it lay back in the tunnel, and the tube's end hooked round, a railway's by up to 67 degrees; 119 of 1,157 portals
  // in 20 towns faced 10 degrees or more off their own line.)
  const before = (j, d) => {
    if (bends[j] && !bends[j].corner) return node(j - d);
    const dx = px[j] - px[j + d], dy = py[j] - py[j + d], b = bends[j] ? null : bends[j + d];
    const turn = b && !b.corner ? (-d * b.turn * 2 * Math.min(b.la, b.lb)) / (b.la + b.lb) : 0, cos = Math.cos(turn), sin = Math.sin(turn);
    return [px[j] + dx * cos - dy * sin, py[j] + dx * sin + dy * cos];
  };
  const X = [px[0]], Y = [py[0]];
  for (let i = 0; i + 1 < m; i++) {
    // The four control points.
    const x1 = px[i], y1 = py[i], x2 = px[i + 1], y2 = py[i + 1], [x0, y0] = before(i, 1), [x3, y3] = before(i + 1, -1);
    const t1 = Math.max(1e-6, Math.hypot(x1 - x0, y1 - y0) ** 0.5);
    const t2 = t1 + Math.max(1e-6, Math.hypot(x2 - x1, y2 - y1) ** 0.5);
    const t3 = t2 + Math.max(1e-6, Math.hypot(x3 - x2, y3 - y2) ** 0.5);
    const sub = Math.min(400, Math.max(1, Math.ceil(Math.hypot(x2 - x1, y2 - y1) / CURVE_STEP)));
    for (let q = 1; q <= sub; q++) {
      if (q === sub) { X.push(x2); Y.push(y2); continue; }
      const t = t1 + ((t2 - t1) * q) / sub;
      // Barry and Goldman's pyramid (t0 = 0).
      const a1x = ((t1 - t) * x0 + t * x1) / t1, a1y = ((t1 - t) * y0 + t * y1) / t1;
      const a2x = ((t2 - t) * x1 + (t - t1) * x2) / (t2 - t1), a2y = ((t2 - t) * y1 + (t - t1) * y2) / (t2 - t1);
      const a3x = ((t3 - t) * x2 + (t - t2) * x3) / (t3 - t2), a3y = ((t3 - t) * y2 + (t - t2) * y3) / (t3 - t2);
      const b1x = ((t2 - t) * a1x + t * a2x) / t2, b1y = ((t2 - t) * a1y + t * a2y) / t2;
      const b2x = ((t3 - t) * a2x + (t - t1) * a3x) / (t3 - t1), b2y = ((t3 - t) * a2y + (t - t1) * a3y) / (t3 - t1);
      X.push(((t2 - t) * b1x + (t - t1) * b2x) / (t2 - t1));
      Y.push(((t2 - t) * b1y + (t - t1) * b2y) / (t2 - t1));
    }
  }
  const L = new Float64Array(X.length);
  for (let k = 1; k < X.length; k++) L[k] = L[k - 1] + Math.hypot(X[k] - X[k - 1], Y[k] - Y[k - 1]);
  return { X, Y, L };
}

/* A chain from its points: lengths along, its box, and samples every `step` metres or a little less along its curve
 * (X, Y, and the way along there TX, TY); `next`: per end its line's next node beyond it (curveOf). */
function chainOf(xs, ys, family, layer, kinds, ends, { step = SPINE_STEP, next = [null, null] } = {}) {
  const n = xs.length, c = { xs: Float64Array.from(xs), ys: Float64Array.from(ys), n, family, layer, kinds, ends, next, grid: null };
  c.arc = new Float64Array(n);
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let k = 0; k < n; k++) {
    if (k) c.arc[k] = c.arc[k - 1] + Math.hypot(c.xs[k] - c.xs[k - 1], c.ys[k] - c.ys[k - 1]);
    x0 = Math.min(x0, c.xs[k]); y0 = Math.min(y0, c.ys[k]); x1 = Math.max(x1, c.xs[k]); y1 = Math.max(y1, c.ys[k]);
  }
  c.box = [x0, y0, x1, y1];
  const cv = curveOf(c.xs, c.ys, next, family === FAMILY_RAIL), N = cv.X.length;
  c.length = cv.L[N - 1];
  const steps = (c.steps = Math.max(1, Math.ceil(c.length / step)));
  c.ds = c.length / steps;
  c.X = new Float64Array(steps + 1); c.Y = new Float64Array(steps + 1);
  c.TX = new Float64Array(steps + 1); c.TY = new Float64Array(steps + 1);
  let seg = 0, tx = 1, ty = 0;
  for (let k = 0; k <= steps; k++) {
    const s = k * c.ds;
    while (seg < N - 2 && cv.L[seg + 1] < s) seg++;
    const span = cv.L[seg + 1] - cv.L[seg], f = span > 0 ? Math.min(1, Math.max(0, (s - cv.L[seg]) / span)) : 0;
    const dx = cv.X[seg + 1] - cv.X[seg], dy = cv.Y[seg + 1] - cv.Y[seg], l = Math.hypot(dx, dy);
    if (l > 0) { tx = dx / l; ty = dy / l; }
    c.X[k] = cv.X[seg] + dx * f; c.Y[k] = cv.Y[seg] + dy * f; c.TX[k] = tx; c.TY[k] = ty;
  }
  return c;
}

/* A grid of a chain's samples (made when first asked for). */
function sampleGrid(c) {
  if (c.grid) return c.grid;
  c.grid = new Grid(16);
  for (let k = 0; k <= c.steps; k++) c.grid.addPoint(c.X[k], c.Y[k], k);
  return c.grid;
}

/* The sample of a chain nearest (x, y) within r, or −1. */
function nearestSample(c, x, y, r, found) {
  let best = -1, bd = r * r;
  for (const j of sampleGrid(c).near(x, y, r, found)) {
    const d = (c.X[j] - x) ** 2 + (c.Y[j] - y) ** 2;
    if (d <= bd) { bd = d; best = j; }
  }
  return best;
}

function boxesNear(a, b, r) {
  return a[0] - r <= b[2] && b[0] - r <= a[2] && a[1] - r <= b[3] && b[1] - r <= a[3];
}

/* The chains that come out of the hill at a place (metres). */
function chainsOut(chains, x, y) {
  const out = [];
  chains.forEach((c, i) => { if ([0, 1].some((e) => c.ends[e] === TUBE_END.PORTAL && Math.hypot(c.xs[e ? c.n - 1 : 0] - x, c.ys[e ? c.n - 1 : 0] - y) < PORTAL_OFF)) out.push(i); });
  return out;
}

/* How far off the longer chain the shorter one runs, metres in the mean, if it runs beside it, parallel and within
 * TUBE_APART, over TUBE_SHARE of its own length (every SHARE_STEP along it): the two may share a bore. Else Infinity. */
function offBeside(short, long) {
  const found = [], every = Math.max(1, Math.round(SHARE_STEP / Math.max(short.ds, 1e-3)));
  let near = 0, looked = 0, off = 0;
  for (let k = 0; k <= short.steps; k += every) {
    looked++;
    const j = nearestSample(long, short.X[k], short.Y[k], TUBE_APART, found);
    if (j < 0 || Math.abs(short.TX[k] * long.TX[j] + short.TY[k] * long.TY[j]) < TUBE_PARALLEL) continue;
    near++;
    off += Math.hypot(short.X[k] - long.X[j], short.Y[k] - long.Y[j]);
  }
  return near >= 2 && near >= TUBE_SHARE * looked ? off / near : Infinity;
}

/* The lines beside a spine kept to those its bore is for (5.17t for railways, 5.22c for all): where they run alike it, each
 * no further from the next in towards the spine than two share a bore (gapBetween). A stretch out shorter than BRANCH_LEAST
 * (a railway's: RAIL_RUN) is taken as in. A road's or a path's that is out is so as far back in as there is room for two
 * (roomBeside), no line that stays beyond it. A stretch in is out too between two out, if it is as short as that,
 * and in from the line's portal, if it is shorter than BRANCH_LEAST (two tunnels whose mouths lie side by side). Where a
 * line is out, its samples are no longer beside the spine (`seen[i].at` -1: it goes on as a bore of its own). (Up to 5.22b2
 * a road's or a path's line was in the bore up to 20 m off the spine and however it ran: by Winterthur two footpaths'
 * underpasses 14.5 m apart were one hall 17.5 m wide, by Chur two 20 m apart one of 23 m; a passage that leaves another at
 * a right angle lay in one hall with it, its own way cut in three.) */
function keepBeside(spine, others, seen) {
  const { steps, family } = spine, offAt = offsetsOf(seen, steps), rails = family === FAMILY_RAIL, least = rails ? RAIL_RUN : BRANCH_LEAST;
  // Per line and spine sample: whether it lies in reach of the next one in, whether there is room for a bore each, and
  // whether it is out there.
  const [near, room, out] = [0, 1, 2].map(() => others.map(() => new Uint8Array(steps + 1)));
  for (let j = 0; j <= steps; j++) {
    for (const side of [-1, 1]) {
      let last = 0, wide = spine.wide;
      for (const i of rowAt(offAt, j, side)) {
        const here = Math.abs(offAt[i][j]), to = others[i].wide;
        room[i][j] = here - last >= roomBeside(family, wide, to) ? 1 : 0;
        if (here - last > gapBetween(family, wide, to)) continue;
        near[i][j] = 1; last = here; wide = to;
      }
    }
  }
  const owns = others.map((c, i) => {
    const own = Array.from(seen[i].at, (j, k) => j < 0 || !near[i][j] || Math.abs(c.TX[k] * spine.TX[j] + c.TY[k] * spine.TY[j]) < TUBE_PARALLEL);
    stretches(own, true, (k, e) => { if ((e - k) * c.ds < least) own.fill(false, k, e + 1); });
    seen[i].at.forEach((j, k) => { if (j >= 0 && own[k]) out[i][j] = 1; });
    return own;
  });
  // (Until none is let out by one beyond it that is out by now: the same whatever order they come in.)
  for (let more = !rails; more;) {
    more = false;
    others.forEach((c, i) => {
      const own = owns[i], { at } = seen[i], n = c.steps;
      const beyond = (j) => { const row = rowAt(offAt, j, offAt[i][j] < 0 ? -1 : 1); return row.slice(row.indexOf(i) + 1); };
      for (const step of [1, -1]) {
        for (let k = step > 0 ? 1 : n - 1; k >= 0 && k <= n; k += step) {
          const j = at[k];
          if (own[k] || !own[k - step] || j < 0 || !room[i][j] || !beyond(j).every((o) => out[o][j])) continue;
          own[k] = true; out[i][j] = 1; more = true;
        }
      }
    });
  }
  others.forEach((c, i) => {
    const own = owns[i], { at } = seen[i], n = c.steps;
    const mouth = (k, e) => (k === 0 && c.ends[0] === TUBE_END.PORTAL) || (e === n && c.ends[1] === TUBE_END.PORTAL);
    stretches(own, false, (k, e) => { if ((e - k) * c.ds < (k > 0 && e < n ? least : mouth(k, e) ? BRANCH_LEAST : 0)) own.fill(true, k, e + 1); });
    own.forEach((it, k) => { if (it) at[k] = -1; });
  });
}

/* Each stretch of a list where it holds `value`, but for all of it: act(first, last). */
function stretches(list, value, act) {
  for (let k = 0; k < list.length;) {
    let e = k;
    while (e + 1 < list.length && list[e + 1] === list[k]) e++;
    if (list[k] === value && (k > 0 || e + 1 < list.length)) act(k, e);
    k = e + 1;
  }
}

/* The lines on one side of a spine (-1 left, 1 right) at its sample j, from it out (`offAt`: offsetsOf). */
function rowAt(offAt, j, side) {
  return offAt.map((_, i) => i).filter((i) => (offAt[i][j] < 0 ? -1 : offAt[i][j] >= 0 ? 1 : 0) === side).sort((a, b) => Math.abs(offAt[a][j]) - Math.abs(offAt[b][j]));
}

/* The offsets of the lines beside a spine by its samples: metres right of it, NaN where one is not beside it. */
function offsetsOf(seen, steps) {
  return seen.map(({ at, acr }) => {
    const off = new Float64Array(steps + 1).fill(NaN);
    for (let k = 0; k < at.length; k++) if (at[k] >= 0) off[at[k]] = acr[k];
    return off;
  });
}

/* A line's last sample beside a spine towards its end m (`at`: the spine's sample by each of its own, -1 for none): { k (-1:
 * it lies nowhere beside it), rest (metres of it beyond that), dir (which way along the spine it runs out there: 1 or -1),
 * alike (how much alike the two run there: a cosine) }. */
function lastBeside(spine, c, at, m) {
  const out = m ? 1 : -1;
  let k = m ? c.steps : 0;
  while (k >= 0 && k <= c.steps && at[k] < 0) k -= out;
  if (k < 0 || k > c.steps) return { k: -1, rest: Infinity, dir: 0, alike: 0 };
  const j = at[k], along = c.TX[k] * spine.TX[j] + c.TY[k] * spine.TY[j];
  return { k, rest: (m ? c.steps - k : k) * c.ds, dir: Math.sign(along * out) || 1, alike: Math.abs(along) };
}

/* The lines beside a spine that are not in its bore at all, taken out of it (5.22c). A tunnel known from portal to
 * portal is one of its own where it comes out by neither of the bore's mouths (PORTAL_NEAR), or by one of them alone while
 * the data has it on another layer and no room for two at its other portal, and no node joins it to a line there: it lies
 * over the bore or passes it by (at Basel's Gellert junction one motorway 1 m beside another's line and 14 m over it, in
 * Zurich a street 21 m over a motorway: both had been put into the one below and lost their mouths). */
function partOver(spine, others, seen) {
  const { steps, ds } = spine, lines = [spine, ...others], offAt = [new Float64Array(steps + 1), ...offsetsOf(seen, steps)];
  const known = ({ ends }) => ends.every((t) => t === TUBE_END.PORTAL), mouth = (t) => t === TUBE_END.PORTAL || t === TUBE_END.OPEN;
  // Whether line a ends on line b: at a node, or where its data stops, b the nearest there.
  const endsOn = (a, b) => [0, 1].some((m) => {
    const type = lines[a].ends[m], j = a ? seen[a - 1].at[m ? lines[a].steps : 0] : m * steps, off = (n) => Math.abs(offAt[n][j] - offAt[a][j]);
    if (mouth(type) || j < 0) return false;
    return type === TUBE_END.JOIN ? off(b) < JOIN_NODE : off(b) < SWITCH_FAR && lines.every((_, n) => n === a || !(off(n) < off(b)));
  });
  const over = others.map((c, i) => {
    if (!known(c) && !known(spine)) return false;
    if (lines.some((_, n) => n !== i + 1 && (endsOn(i + 1, n) || endsOn(n, i + 1)))) return false;
    const room = roomBeside(spine.family, spine.wide, c.wide);
    const shares = [0, 1].map((m) => {
      const { k, rest, dir, alike } = lastBeside(spine, c, seen[i].at, m), toEnd = Math.abs((dir > 0 ? steps : 0) - seen[i].at[k]) * ds;
      const near = Math.abs(toEnd - rest) < PORTAL_NEAR, by = rest < BRANCH_LEAST;
      return { by: mouth(c.ends[m]) && mouth(spine.ends[dir > 0 ? 1 : 0]) && alike >= TUBE_PARALLEL && (by || toEnd <= 2 * ds) && near,
        over: known(c) && by && !near && c.layer !== spine.layer && Math.abs(seen[i].acr[k]) < room };
    });
    return !shares.some((e) => e.by) || shares.some((e) => e.over);
  });
  others.forEach((_, i) => { if (over[i]) seen[i].at.fill(-1); });
}

/* The lines beside a spine that come out of the hill on their own, taken out of its bore (5.22c). A bore has one mouth at
 * each end. But of the two tracks north out of Lugano, 9 m apart, the one comes out 44 m before the other; by Sion a slip
 * road leaves the motorway's tunnel by a portal of its own, 28 m before its end: up to now such a line had no mouth of its
 * own and no floor to come out at, and left by the side of the others' bore, whose vault stood out of the ground over it
 * (some 30 roads and tracks in 20 towns). So one whose portal lies more than STAGGERED metres before the bore's end, or
 * that runs on by as much past a portal the bore ends at, is no longer beside it from there back in (`seen[i].at` -1: it
 * goes on as a bore of its own), as far as there is room for two between it and the lines that stay (roomBeside; none
 * where one that stays lies beyond it). Where that makes less than BRANCH_LEAST metres but a mouth beside the bore still
 * fits (ROOM_LEAST of that) as far as that from its own: that many, or all of a line not twice as long (a short way out of
 * the side of a passage, or one that turns back beside it). */
function partStaggered(spine, others, seen) {
  const { steps, ds } = spine, offAt = offsetsOf(seen, steps);
  for (const e of [0, 1]) {
    const dir = e ? 1 : -1, end = e ? steps : 0;
    const own = others.map((c, i) => {
      const { at } = seen[i];
      for (const m of [1, 0]) {
        const last = lastBeside(spine, c, at, m), toEnd = Math.abs(end - at[last.k]) * ds;
        if (last.dir !== dir) continue;
        const before = c.ends[m] === TUBE_END.PORTAL && last.rest < BRANCH_LEAST && (spine.ends[e] === TUBE_END.OPEN || toEnd - last.rest > STAGGERED);
        const past = spine.ends[e] === TUBE_END.PORTAL && toEnd <= 2 * ds && last.rest > STAGGERED;
        if (before || past) return { k: last.k, rest: last.rest, out: m ? 1 : -1, from: at[last.k], to: -1, far: past ? last.rest : toEnd - last.rest, fits: null };
      }
      return null;
    });
    if (!own.some(Boolean)) continue;
    // From the bore's end in, the lines on either side in order out from the spine.
    const stays = own.map((p) => !p), goes = (i, j) => !stays[i] && (own[i].from - j) * dir >= 0;
    for (let j = end; j >= 0 && j <= steps && !stays.every(Boolean); j -= dir) {
      for (const side of [-1, 1]) {
        let off = 0, wide = spine.wide;
        rowAt(offAt, j, side).forEach((i, q, row) => {
          const here = Math.abs(offAt[i][j]), out = goes(i, j);
          if (out) {
            const apart = row.slice(q + 1).every((o) => goes(o, j)) ? here - off : 0, room = roomBeside(spine.family, wide, others[i].wide);
            own[i].fits ??= apart >= ROOM_LEAST * room;
            if (apart >= room) { own[i].to = j; return; }
            stays[i] = true;
          }
          off = here; wide = others[i].wide;
        });
      }
    }
    own.forEach((p, i) => {
      if (!p) return;
      const { at } = seen[i], c = others[i], within = () => k >= 0 && k <= c.steps, long = () => (Math.abs(p.k - k) - 1) * c.ds + p.rest;
      let k = p.k;
      while (p.to >= 0 && within() && (at[k] < 0 || (at[k] - p.to) * dir >= 0)) k -= p.out;
      if (long() < BRANCH_LEAST) {
        if (!p.fits || p.far < BRANCH_LEAST) return;
        while (within() && (long() < BRANCH_LEAST || c.length <= 2 * BRANCH_LEAST)) k -= p.out;
      }
      for (let q = p.k; q !== k; q -= p.out) { if (at[q] >= 0) offAt[i][at[q]] = NaN; at[q] = -1; }
    });
  }
}

/* The bore round a spine: its samples, the reach of the others beside it, its ends; and what of the others lies
 * beyond it, as chains (`left`), and which of them are in it, all along or for a stretch (`within`). */
function boreOf(spine, others, frame, priority) {
  const { lon0, lat0, M_LON } = frame;
  const { steps, ds, X, Y, TX, TY } = spine;
  const lo = new Float64Array(steps + 1), hi = new Float64Array(steps + 1), lines = new Uint8Array(steps + 1).fill(1);
  const left = [], found = [], beside = [], within = [];
  const kinds = new Set(spine.kinds);
  let layer = spine.layer, wide = false;
  const portals = [[], []];                 // per end, metres along the spine where a chain beside it comes out towards it
  // Each chain's samples beside the spine: the spine's sample each lies by (-1: none), how far across and how far along
  // from it.
  const seen = others.map((c) => {
    const n = c.steps, at = new Int32Array(n + 1).fill(-1), acr = new Float64Array(n + 1), back = new Float64Array(n + 1), alongs = new Float64Array(n + 1);
    for (let k = 0; k <= n; k++) {
      const best = nearestSample(spine, c.X[k], c.Y[k], BESIDE_ACROSS, found);
      if (best < 0) continue;
      const dx = c.X[k] - X[best], dy = c.Y[k] - Y[best], along = dx * TX[best] + dy * TY[best];
      if (Math.abs(along) > BESIDE_ALONG) continue;
      // How far across it is at the spine's own sample, not at its own up to a metre along from it (5.18j: a line
      // converging at 5° stepped 0.18 m wherever two of its samples fell by one of the spine's, a kink in its rails):
      // back along its own way by that much (`back`: its metres, to where it is across from the spine's sample).
      const runAlong = c.TX[k] * TX[best] + c.TY[k] * TY[best], runAcross = c.TX[k] * TY[best] - c.TY[k] * TX[best];
      at[k] = best;
      alongs[k] = along;
      back[k] = Math.abs(runAlong) > 0.5 ? along / runAlong : 0;
      acr[k] = dx * TY[best] - dy * TX[best] - runAcross * back[k];
    }
    return { at, acr, back, alongs };
  });
  if (others.length) {
    partOver(spine, others, seen);
    keepBeside(spine, others, seen);
    partStaggered(spine, others, seen);
  }
  const walled = [];   // the chains that leave the bore as tubes of their own: their reach apart, and where it stops
  // Metres past each of its ends (out of it) a chain beside it comes out of the hill (5.18x7: at the Gotthard road
  // tunnel's north portal its second road's portal lies 0.15 m further out than the first's, the tube's end): its mouth
  // reaches out at least as far (fit.js portalFit), so every road out of it ends on one line (vector/portals.js); up to
  // BRANCH_LEAST (5.22c; up to then the 1.5 m a line's last sample may lie past the spine's: one 2 to 10 m out was lost).
  const past = [0, 0];
  for (let ci = 0; ci < others.length; ci++) {
    const c = others[ci], n = c.steps, { at, acr, back, alongs } = seen[ci];
    // Stretches beyond the bore BRANCH_LEAST long or more, and all of one that is nowhere beside it, however short, go on
    // as chains of their own, from the bore's end wall where one leaves it: the bore is as wide for this chain as it
    // needs up to there and no further (wallOf, 5.18k), and the chain's own tube opens there, its JOIN end on its line
    // exactly across from the spine's sample at the wall (5.18l: 5.18k ran it on 3 m, its track over the cavern's for
    // those metres, a step where the two beds met).
    const walls = [];
    for (let k = 0; k <= n;) {
      if (at[k] >= 0) { k++; continue; }
      let e = k;
      while (e < n && at[e + 1] < 0) e++;
      const a = k * c.ds, b = e * c.ds;
      if (b - a >= BRANCH_LEAST || (k === 0 && e === n)) {
        const from = k === 0 ? a : (k - 1) * c.ds - back[k - 1], to = e === n ? b : (e + 1) * c.ds - back[e + 1];
        left.push(k === 0 && e === n ? c : stretch(c, Math.max(0, Math.min(a, from)), Math.min(c.length, Math.max(b, to)),
          k === 0 ? c.ends[0] : TUBE_END.JOIN, e === n ? c.ends[1] : TUBE_END.JOIN));
        const w0 = k > 0 ? wallOf(at, k - 1, -1) : null, w1 = e < n ? wallOf(at, e + 1, 1) : null;
        if (w0) walls.push(w0);
        if (w1) walls.push(w1);
      }
      k = e + 1;
    }
    // (Its reach apart where it leaves the bore, to stop at its walls once held and smoothed.)
    const cLo = walls.length ? new Float64Array(steps + 1) : lo, cHi = walls.length ? new Float64Array(steps + 1) : hi;
    const mark = new Uint8Array(steps + 1);
    const offs = new Float64Array(steps + 1).fill(NaN);
    let covered = 0;
    for (let k = 0; k <= n; k++) {
      const best = at[k];
      if (best < 0) continue;
      const across = acr[k];
      covered++;
      if (across < cLo[best]) cLo[best] = across;
      if (across > cHi[best]) cHi[best] = across;
      mark[best] = 1;
      offs[best] = across;
    }
    // Where it comes out of the hill by the bore's end the mouth is as far out and as wide as that takes, and its track
    // runs on straight to it (5.22c: up to then it bent over to the next one there, as at an end of its data).
    const comes = [0, 1].map((e) => c.ends[e] === TUBE_END.PORTAL);
    for (const e of [0, 1]) {
      const last = comes[e] ? lastBeside(spine, c, at, e) : null;
      if (!last || last.rest >= BRANCH_LEAST) continue;
      const j0 = at[last.k], across = acr[last.k], sOut = j0 * ds + alongs[last.k] + last.dir * last.rest;
      if (last.rest === 0) portals[last.dir > 0 ? 1 : 0].push(j0 * ds);
      past[0] = Math.max(past[0], -sOut);
      past[1] = Math.max(past[1], sOut - steps * ds);
      if ((last.dir > 0 ? steps - j0 : j0) * ds >= BRANCH_LEAST) continue;
      for (let j = j0; j >= 0 && j <= steps; j += last.dir) {
        if (across < cLo[j]) cLo[j] = across;
        if (across > cHi[j]) cHi[j] = across;
        mark[j] = 1;
        offs[j] = across;
      }
    }
    if (walls.length && covered) walled.push({ lo: cLo, hi: cHi, walls });
    if (covered) {
      within.push(c);
      // (Where it is beside the spine, sample by sample: a sample it skipped between two takes their middle.)
      for (let k = 1; k < steps; k++) if (Number.isNaN(offs[k]) && !Number.isNaN(offs[k - 1]) && !Number.isNaN(offs[k + 1])) offs[k] = (offs[k - 1] + offs[k + 1]) / 2;
      beside.push({ offs, ends: [at[0], at[n]].filter((_, e) => !comes[e]), covered });
      wide = true;
      for (let k = 0; k <= steps; k++) lines[k] += mark[k];
      for (const kd of c.kinds) kinds.add(kd);
      layer = Math.min(layer, c.layer);
    }
  }
  if (spine.length < 1) return { tube: null, left, within };
  // Where its tracks are (rails, beds and overhead lines, tunnel.c), each in a place of its own (5.17q: each keeps it
  // from sample to sample, NaN where it does not run; sorted afresh at every sample, a track met another's place
  // where a line came or went and its rails broke off): the spine's own, then the lines beside it (the longest
  // LINE_MOST − 1), left to right.
  const places = beside.sort((a, b) => b.covered - a.covered).slice(0, LINE_MOST - 1);
  for (const b of places) {
    let sum = 0, cnt = 0;
    for (let k = 0; k <= steps; k++) if (!Number.isNaN(b.offs[k])) { sum += b.offs[k]; cnt++; }
    b.mean = cnt ? sum / cnt : 0;
  }
  places.sort((a, b) => a.mean - b.mean);
  // Where a line's data ends inside the bore, its track runs on into the nearest track there over a turnout (his
  // words on 5.17q: "connect the tracks correctly even if the data is not there", "add rail intersection/splitting"),
  // or, with none within SWITCH_FAR, on as it lies to the bore's end if that is within RUN_ON.
  for (const b of places) {
    let first = -1, last = -1;
    for (let k = 0; k <= steps; k++) if (!Number.isNaN(b.offs[k])) { if (first < 0) first = k; last = k; }
    if (first < 0) continue;
    for (const [kE, dir] of [[first, -1], [last, 1]]) {
      // (Only where the line's own data ends here: where it leaves the bore its own tube goes on.)
      if (!b.ends.some((k) => k >= 0 && Math.abs(k - kE) <= 2)) continue;
      const off0 = b.offs[kE];
      let parent = null, gap = Math.abs(off0);
      for (const o of places) if (o !== b && !Number.isNaN(o.offs[kE]) && Math.abs(o.offs[kE] - off0) < gap) { parent = o; gap = Math.abs(o.offs[kE] - off0); }
      if (gap < SWITCH_FAR) {
        turnout(b, parent, kE, dir, steps, ds);
      } else if ((dir < 0 ? kE : steps - kE) * ds <= RUN_ON) {
        for (let k = kE + dir; k >= 0 && k <= steps && Number.isNaN(b.offs[k]); k += dir) b.offs[k] = off0;
      }
    }
  }
  const lineAt = new Float32Array((steps + 1) * LINE_FLOATS);
  for (let k = 0; k <= steps; k++) {
    lineAt[k * LINE_FLOATS] = 1 + places.length;
    lineAt[k * LINE_FLOATS + 1] = 0;
    for (let i = 0; i < LINE_MOST - 1; i++) lineAt[k * LINE_FLOATS + 2 + i] = i < places.length ? places[i].offs[k] : NaN;
  }
  const holdN = Math.round(WIDTH_HOLD / ds), smoothN = Math.round(WIDTH_SMOOTH / ds);
  if (wide) {
    holdAndSmooth(lo, holdN, smoothN, -1);
    holdAndSmooth(hi, holdN, smoothN, 1);
  }
  // A chain leaving as a tube of its own (5.18k, his words on 5.18j: "still wrong"): its reach held and smoothed as the
  // others', then none of it past its walls: the bore stops wide there within one sample, a junction cavern's end wall
  // with the branch's mouth in it (up to 5.18j it flared out over 16 m past the branch's way out, by the Ceneri
  // junction across the branch's tube, which ran on 20 m inside it: a gap where the two walls crossed, its track twice).
  for (const w of walled) {
    // (As wide on past each wall as at it while smoothed, so the reach at the wall holds all of the branch's mouth:
    // smoothed into nothing beyond, it fell 1 m short of it.)
    for (const { k, out } of w.walls) {
      for (let i = 1; i <= holdN + smoothN; i++) {
        const j = k + out * i;
        if (j < 0 || j > steps) break;
        w.lo[j] = Math.min(w.lo[j], w.lo[k]); w.hi[j] = Math.max(w.hi[j], w.hi[k]);
      }
    }
    holdAndSmooth(w.lo, holdN, smoothN, -1);
    holdAndSmooth(w.hi, holdN, smoothN, 1);
    for (const { k, out } of w.walls) {
      // (As far as that and the smoothing of it reach.)
      for (let i = 1; i <= 2 * (holdN + smoothN); i++) {
        const j = k + out * i;
        if (j < 0 || j > steps) break;
        w.lo[j] = 0; w.hi[j] = 0;
      }
    }
    for (let k = 0; k <= steps; k++) { lo[k] = Math.min(lo[k], w.lo[k]); hi[k] = Math.max(hi[k], w.hi[k]); }
  }
  const points = new Float64Array((steps + 1) * TUBE_POINT);
  for (let k = 0; k <= steps; k++) {
    const o = k * TUBE_POINT;
    points[o] = lon0 + X[k] / M_LON; points[o + 1] = lat0 + Y[k] / M_LAT; points[o + 2] = k * ds;
    points[o + 3] = (lo[k] + hi[k]) / 2; points[o + 4] = (hi[k] - lo[k]) / 2;
  }
  const ends = [0, 1].map((e) => {
    const k = e ? steps : 0, dir = e ? 1 : -1;
    let type = spine.ends[e];
    if (type !== TUBE_END.PORTAL && portals[e].some((s) => Math.abs(s - k * ds) <= PORTAL_NEAR)) type = TUBE_END.PORTAL;
    const end = { type, lon: points[k * TUBE_POINT], lat: points[k * TUBE_POINT + 1], dirX: TX[k] * dir, dirY: TY[k] * dir };
    if (type === TUBE_END.PORTAL && past[e] > 0.005) end.past = Math.round(past[e] * 1000) / 1000;
    if (type === TUBE_END.JOIN && spine.joins?.[e]) end.joins = true;
    return end;
  });
  // Lines side by side: the most common count along the bore.
  const counts = new Map();
  for (const v of lines) counts.set(v, (counts.get(v) ?? 0) + 1);
  let tracks = 1, most = 0;
  for (const [v, c] of counts) if (c > most) { most = c; tracks = v; }
  let kind = null;
  for (const kd of kinds) if (kind === null || (priority[kd] ?? 0) > (priority[kind] ?? 0)) kind = kd;
  const key = tubeKey(spine.family, ends[0].lon, ends[0].lat, ends[1].lon, ends[1].lat);
  return { tube: { key, family: spine.family, kind, kinds: [...kinds], layer, tracks, oneway: spine.oneway === true, town: spine.town ?? 0, length: spine.length, points, lines: lineAt, ends }, left, within };
}

/**
 * A tube's part from its sample k0 to its sample k1, closed where it was cut (5.22b: tunnels.js, one whose floor comes out
 * of the ground before its line's data ends).
 */
export function partOf(tube, k0, k1) {
  const last = tube.points.length / TUBE_POINT - 1, points = tube.points.slice(k0 * TUBE_POINT, (k1 + 1) * TUBE_POINT), s0 = points[2];
  for (let i = 2; i < points.length; i += TUBE_POINT) points[i] -= s0;
  const ends = tube.ends.map((end, e) => {
    if (e ? k1 === last : k0 === 0) return end;
    const o = e ? points.length - TUBE_POINT : 0, q = e ? o - TUBE_POINT : TUBE_POINT, m = 111320 * Math.cos((points[o + 1] * Math.PI) / 180);
    const dx = (points[o] - points[q]) * m, dy = (points[o + 1] - points[q + 1]) * M_LAT, len = Math.hypot(dx, dy) || 1;
    return { type: TUBE_END.CLOSED, lon: points[o], lat: points[o + 1], dirX: dx / len, dirY: dy / len };
  });
  return { ...tube, length: points[points.length - TUBE_POINT + 2], points, lines: tube.lines.slice(k0 * LINE_FLOATS, (k1 + 1) * LINE_FLOATS), ends };
}

/* A turnout where a line's data ends by another track (5.18j, his words on 5.18i: "rails when 2 "connect" are not
 * straight.. they kinda curve"): the other track runs on as it is, and this one meets it along one curve of
 * TURNOUT_RADIUS (a 1:12 turnout's: 500 m, 4.76°, 41.6 m long), tangent to its own line and to the other's, round
 * where the two lines meet (as its data has them, or on along the way its last TURNOUT_LOOK metres run where they do
 * not meet yet); where it runs beside the other, a reverse curve of that radius over to it. Up to 5.18i a smoothstep
 * from where its data ended: it turned parallel there, then swung across in an S. Writes b.offs (metres right of the
 * spine, NaN where the line is not): back into its data at most TURNOUT_TANGENT metres, and on beyond it until it is on
 * the other track (not over another stretch of its data, nor past the bore's ends). `parent`: the other track's place
 * (its offs), null for the spine's own (0). */
const TURNOUT_RADIUS = 500, TURNOUT_LOOK = 20, TURNOUT_TANGENT = 40, TURNOUT_CLOSING = 0.002, TURNOUT_ON = 0.05;

function turnout(b, parent, kE, dir, steps, ds) {
  const offs = b.offs, inData = (k) => k >= 0 && k <= steps && !Number.isNaN(offs[k]);
  const p0 = parent === null ? 0 : parent.offs[kE];
  const parentAt = (k) => (parent === null ? 0 : Number.isNaN(parent.offs[k]) ? p0 : parent.offs[k]);
  const gapOf = (k) => offs[k] - parentAt(k);
  // Which side it comes from: where its data ends on the other track, the side it came along its last TURNOUT_LOOK m.
  let kB = kE;
  for (let i = 1; i <= Math.round(TURNOUT_LOOK / ds) && inData(kE - dir * i); i++) kB = kE - dir * i;
  const sign = (Math.abs(gapOf(kE)) > TURNOUT_ON ? Math.sign(gapOf(kE)) : Math.sign(gapOf(kB))) || 1;
  // How fast the gap closes towards the end of the data at sample k (metres a metre, from its neighbours in the data).
  const closingAt = (k) => {
    const a = inData(k - dir) ? k - dir : k, c = inData(k + dir) ? k + dir : k;
    return a === c ? 0 : (sign * gapOf(a) - sign * gapOf(c)) / (Math.abs(c - a) * ds);
  };
  // Where the curve starts: the sample of the data nearest its end (at most TURNOUT_TANGENT back) whose gap leaves room
  // for the radius to the other track, tangent to its line there: gap ≥ R s² / 2, s its closing there (where the data
  // is a curve itself, as by the Ceneri junction, tangent to that curve: a curve started at the angle of its last
  // metres was kinked 2° where it began). Beyond the data where it stops short of the other track.
  let k0 = -1, kFar = kE;
  for (let i = 0; i * ds <= TURNOUT_TANGENT && inData(kE - dir * i); i++) {
    const k = kE - dir * i, s = closingAt(k);
    kFar = k;
    if (s > TURNOUT_CLOSING && sign * gapOf(k) >= (TURNOUT_RADIUS * s * s) / 2) { k0 = k; break; }
  }
  if (k0 < 0 && closingAt(kFar) > TURNOUT_CLOSING && sign * gapOf(kFar) > 0) k0 = kFar;   // (a tighter curve: no room)
  let gapAt, len;
  if (k0 >= 0) {
    // From k0: g0 (1 − d / L)², L = 2 g0 / s: tangent to its line at k0 and to the other track at its end.
    const g0 = sign * gapOf(k0), s = closingAt(k0);
    len = (2 * g0) / s;
    gapAt = (d) => sign * g0 * (1 - Math.min(1, d / len)) ** 2;
  } else {
    // Beside it: over and back, two curves of the radius, each half the way across.
    const g0 = gapOf(kE);
    k0 = kE;
    len = Math.min(2 * SWITCH_LENGTH, Math.max(SWITCH_LEAST, 2 * Math.sqrt(Math.abs(g0) * TURNOUT_RADIUS)));
    gapAt = (d) => { const u = Math.min(1, Math.max(0, d / len)); return u <= 0.5 ? g0 * (1 - 2 * u * u) : g0 * 2 * (1 - u) ** 2; };
  }
  for (let i = 1; i * ds <= len + 1e-6; i++) {
    const k = k0 + dir * i;
    if (k < 0 || k > steps) break;
    // (On beyond the data only where the line is not: another stretch of it, its own data.)
    if ((k - kE) * dir > 0 && !Number.isNaN(offs[k])) break;
    offs[k] = parentAt(k) + gapAt(i * ds);
  }
}

/* Where a chain beside a spine leaves its bore (5.18k): `kc` its last sample beside it, its beside part on the
 * `inward` side of it (-1: its samples before kc; 1: after). The spine's sample there and which way along the spine is
 * out of the bore ({ k, out: ±1 }), or null where the beside part is too short to tell. */
function wallOf(at, kc, inward) {
  const k = at[kc];
  if (k < 0) return null;
  for (let m = 1; m <= 4; m++) {
    const j = kc + inward * m;
    if (j < 0 || j >= at.length || at[j] < 0) break;
    if (at[j] !== k) return { k, out: Math.sign(k - at[j]) };
  }
  return null;
}

/* The part of a chain from a to b metres along, as a chain: its curve's samples there (5.17q: its nodes made the
 * stretch's own spline, which left the chain's curve where it was cut). */
function stretch(c, a, b, endA, endB) {
  const xs = [], ys = [];
  const pa = pointAt(c, a), pb = pointAt(c, b);
  xs.push(pa.x); ys.push(pa.y);
  for (let k = 0; k <= c.steps; k++) if (k * c.ds > a && k * c.ds < b) { xs.push(c.X[k]); ys.push(c.Y[k]); }
  xs.push(pb.x); ys.push(pb.y);
  const next = [a > 0 ? null : c.next[0], b < c.length ? null : c.next[1]];
  const joins = [a > 0 || c.joins[0], b < c.length || c.joins[1]];
  return Object.assign(chainOf(xs, ys, c.family, c.layer, c.kinds, [endA, endB], { next }), { id: c.id, joins, oneway: c.oneway, town: c.town, wide: c.wide });
}

/* The point s metres along a chain's curve, and the way along there (unit). */
function pointAt(c, s) {
  const f = Math.min(c.steps, Math.max(0, s / c.ds)), k = Math.min(c.steps - 1, Math.floor(f)), t = f - k;
  const dx = c.X[k + 1] - c.X[k], dy = c.Y[k + 1] - c.Y[k], l = Math.hypot(dx, dy) || 1;
  return { x: c.X[k] + dx * t, y: c.Y[k] + dy * t, tx: dx / l, ty: dy / l };
}

/* The most (sign 1) or least (sign −1) within `hold` samples either side, then a tent over `smooth` either side,
 * in place. */
function holdAndSmooth(v, hold, smooth, sign) {
  const n = v.length, a = Float64Array.from(v);
  for (let k = 0; k < n; k++) {
    let m = a[k];
    for (let j = Math.max(0, k - hold); j <= Math.min(n - 1, k + hold); j++) m = sign > 0 ? Math.max(m, a[j]) : Math.min(m, a[j]);
    v[k] = m;
  }
  const b = Float64Array.from(v);
  for (let k = 0; k < n; k++) {
    let sw = 0, sv = 0;
    for (let j = Math.max(0, k - smooth); j <= Math.min(n - 1, k + smooth); j++) {
      const w = smooth + 1 - Math.abs(j - k);
      sw += w; sv += w * b[j];
    }
    v[k] = sv / sw;
  }
}

/* Ids binned in square cells (metres) of the local frame. */
class Grid {
  constructor(cell) { this.cell = cell; this.cells = new Map(); this.stamp = 0; this.seen = new Int32Array(64); }
  #key(cx, cy) { return (cx + 0x8000) * 0x10000 + (cy + 0x8000); }
  #put(cx, cy, id) {
    if (id >= this.seen.length) { const s = new Int32Array(Math.max(id + 1, this.seen.length * 2)); s.set(this.seen); this.seen = s; }
    const k = this.#key(cx, cy);
    let list = this.cells.get(k);
    if (!list) this.cells.set(k, (list = []));
    list.push(id);
  }
  addPoint(x, y, id) { this.#put(Math.floor(x / this.cell), Math.floor(y / this.cell), id); }
  addBox(x0, y0, x1, y1, id) {
    for (let cx = Math.floor(x0 / this.cell); cx <= Math.floor(x1 / this.cell); cx++)
      for (let cy = Math.floor(y0 / this.cell); cy <= Math.floor(y1 / this.cell); cy++) this.#put(cx, cy, id);
  }
  /* The ids in the cells within r of (x, y), each once, into out. */
  near(x, y, r, out) {
    out.length = 0;
    const stamp = ++this.stamp;
    for (let cx = Math.floor((x - r) / this.cell); cx <= Math.floor((x + r) / this.cell); cx++)
      for (let cy = Math.floor((y - r) / this.cell); cy <= Math.floor((y + r) / this.cell); cy++) {
        const list = this.cells.get(this.#key(cx, cy));
        if (!list) continue;
        for (const id of list) if (this.seen[id] !== stamp) { this.seen[id] = stamp; out.push(id); }
      }
    return out;
  }
}
