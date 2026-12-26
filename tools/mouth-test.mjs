/* mouth-test.mjs — where ways go underground and come out again, on made-up land (Stage 5.22c), in Node: a station's
 * passage with stairs up at both ends and one up to a platform; what shows where one opens into another, and the light
 * there; streets side by side at heights of their own; which ways share a tunnel, and what floor one has where it leaves
 * another or crosses one near its mouth, and how near to that it is drawn; two mouths side by side, one of them further out; ways
 * crossing over a tube, or ending beside it; the way out of a mouth found and kept clear; bridges resting on the ground at
 * both ends; answers that come late, fail or change, and tiles that go and come back. The real tunnels
 * (engine/tunnels/tunnels.js TunnelSet, with the jobs of its thread and the C core) are given runs and the ground, its
 * answers in any order, in place of tiles.
 * Run: node tools/mouth-test.mjs
 */

import fs from 'fs';
import { instantiateCore } from '../js/core/wasm.js';
import { LocalScheduler } from '../js/core/local-scheduler.js';
import { tunnelJobs } from '../js/workers/jobs/tunnels.js';
import { schemaKinds, decodeVectorTile, tileMetres } from '../js/formats/vector-tile.js';
import { TRANSPORT } from '../js/adapters/swisstopo-transport.js';
import { END, tunnelRuns } from '../js/engine/tunnels/runs.js';
import { TunnelSet } from '../js/engine/tunnels/tunnels.js';
import { PortalLevels } from '../js/engine/tunnels/levels.js';
import { tubesFrom, TUBE_END, TUBE_POINT } from '../js/engine/tunnels/groups.js';
import { placeOn } from '../js/engine/tunnels/trace.js';
import { besideOf } from '../js/engine/tunnels/beside.js';
import { WayOut, FRONT_AT } from '../js/engine/tunnels/fronts.js';
import { crossingOf } from '../js/engine/tunnels/fit.js';
import { outlineAt, box } from '../js/engine/tunnels/sections.js';
import { boreCut, boreMeets, meetsInFrame } from '../js/engine/tunnels/cuts.js';
import { meshPoints, MESH_END, POINT_DOUBLES } from '../js/engine/tunnels/mesh.js';
import { daylightAt, daylightThrough, packDaylight } from '../js/engine/tunnels/daylight.js';
import { geodeticToEcef, enuBasis } from '../js/core/math.js';
import { builtLine, middleAt } from '../js/engine/tunnels/line.js';
import { gradeLimit } from '../js/engine/tunnels/junctions.js';
import { clearWay, floorKey, portalPinsFor } from '../js/engine/vector/portals.js';
import { bridgeRuns, pinsFor, PIN_BELOW, PIN_FLOATS } from '../js/engine/vector/bridges.js';
import { pinReach } from '../js/engine/vector/pieces.js';
import { M_LAT, metresLon, metresFrom } from './tubes.mjs';
import { meetsLeaveOut } from './cut-at.mjs';
import { encodeLines } from './mock-vector.mjs';

const HERE = { lon: 8.95, lat: 46.0 }, LEVEL = 500;
const core = instantiateCore(new WebAssembly.Module(fs.readFileSync(new URL('../wasm/core.wasm', import.meta.url))));
const kinds = schemaKinds(TRANSPORT), kindOf = new Map(kinds.filter(Boolean).map((k) => [k.id, k]));
const priority = Object.fromEntries([...kindOf].map(([id, k]) => [id, k.priority]));

let failures = 0;
const report = (name, ok, detail) => {
  if (!ok) failures++;
  console.log(`  ${ok ? 'pass' : 'FAIL'}  ${name}: ${detail}`);
};
const near = (a, b, by = 0.05) => Math.abs(a - b) <= by;
/* Numbers in no particular order, the same each time (Mulberry32). */
const randomOf = (seed) => () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

/* ---- the land and its ways, in metres east and north of HERE ---- */

const at = ([e, n]) => [HERE.lon + e / metresLon(HERE.lat), HERE.lat + n / M_LAT], line = (pts) => Float64Array.from(pts.flatMap(at));
/* An open end's way on: a portal; `steep`: how steeply its kind may climb. */
const portal = (out, more = {}) => ({ type: END.PORTAL, degree: 2, approach: out ? line(out) : null, bridge: false, grade: 0.15, pin: null, over: null, ...more });
/* An end where other ways go on (a node of the map), and one at its tile's edge. */
const node = { ...portal(null), type: END.NODE, degree: 3 }, atEdge = { ...portal(null), type: END.CUT, degree: 1 };
/* A tunnel run through `points`. */
const run = (kind, points, ends, more = {}) => ({ kind, family: kindOf.get(kind).family, layer: -1, oneway: 0, town: 1, points: line(points), ends, meets: [], crossed: [], implied: false, ...more });
/* Runs in another order, some of them mapped the other way round. */
const turned = (r) => ({ ...r, points: Float64Array.from({ length: r.points.length }, (_, i) => r.points[r.points.length - 2 - (i - (i % 2)) + (i % 2)]), ends: [...r.ends].reverse() });
const shuffled = (runs, random) => runs.map((r) => ({ r: random() < 0.5 ? r : turned(r), at: random() })).sort((a, b) => a.at - b.at).map(({ r }) => r);
/* A place: its ways' runs and its ground, `most` metres up but for a cutting before each mouth. Per way its kind, its line, and
 * per end the height its open way goes on at from there, straight (null: the end is a node). */
function place(ways, most = 14) {
  const mouths = [], runs = ways.map(([kind, pts, ups, more]) => run(kind, pts, ups.map((up, e) => {
    if (up === null) return node;
    const [a, b] = e ? [pts.at(-1), pts.at(-2)] : pts, l = Math.hypot(a[0] - b[0], a[1] - b[1]), dx = (a[0] - b[0]) / l, dy = (a[1] - b[1]) / l;
    mouths.push([...a, dx, dy, up]);
    return portal([a, [a[0] + 30 * dx, a[1] + 30 * dy]]);
  }), more));
  return { runs, ground: (e, n) => Math.min(most, ...mouths.map(([x, y, dx, dy, up]) => { const d = (e - x) * dx + (n - y) * dy; return Math.abs((e - x) * dy - (n - y) * dx) < 6 && d < 40 ? up + 1.5 * Math.max(0, -d) : most; })) };
}

/* The road tile round HERE holding `ways` alone, as decoded: [{ class, …(its tags), points: [[east, north], …] }]. */
const TILE = (() => {
  const z = 14, n = 2 ** z, x = ((HERE.lon + 180) / 360) * n, phi = (HERE.lat * Math.PI) / 180, y = ((1 - Math.asinh(Math.tan(phi)) / Math.PI) / 2) * n;
  return { z, x: Math.floor(x), y: Math.floor(y), here: [x % 1, y % 1] };
})();
const EXTENT = 4096;
function tileWith(ways) {
  const { z, x, y, here } = TILE, unit = tileMetres(z, y) / EXTENT;
  const bytes = encodeLines(ways.map(({ points, ...tags }) => ({ tags, points: points.map(([e, n]) => [Math.round(here[0] * EXTENT + e / unit), Math.round(here[1] * EXTENT - n / unit)]) })));
  return { ...decodeVectorTile(core, bytes, { z, x, y, schema: TRANSPORT }), z, x, y };
}
const runsIn = (ways, beyond = null) => { const t = tileWith(ways); return tunnelRuns(t.block, t.z, t.x, t.y, kinds, { crossings: true, beyond }); };

/* The ground as a height over LEVEL at metres east and north, in place of the terrain's tiles (terrain/ground-points.js):
 * each list of points is in after `late()` more turns. */
class Land {
  constructor(height, late = () => 0) {
    this.heightAt = (lon, lat) => LEVEL + height(...metresFrom(HERE, { lon, lat }));
    this.late = late;
    this.lists = new Map();
  }
  list(key, make) {
    let g = this.lists.get(key);
    if (!g) {
      const pts = make();
      g = { key, pts, lonlat: pts.lonlat, state: 'tiles', heights: new Float64Array(pts.lonlat.length / 2).fill(NaN), tiles: [{ state: 'wanted' }], levels: new Set([17]), turns: this.late() };
      this.lists.set(key, g);
    }
    if (g.state === 'tiles' && g.turns-- <= 0) {
      for (let i = 0; i < g.heights.length; i++) g.heights[i] = this.heightAt(g.lonlat[2 * i], g.lonlat[2 * i + 1]);
      g.state = 'done';
      g.tiles = [];
    }
    return g;
  }
  ready() { return false; }
  runAny() { return false; }
}

/* The time the tunnels go by: 33 ms a turn, whatever it took, and what is added to it. */
let clock = 0;
performance.now = () => clock;

/* The tunnels on a land, the runs of their tiles coming and going. `jobs` (type, job) => the job to run in place of one of
 * their thread's; `model`: the landscape model's service, null: there is none to ask. No tunnel's far end is ever found. */
class Stage {
  constructor(land, { jobs = (type, job) => job, model = null } = {}) {
    const own = { ...tunnelJobs({ core }), 'tunnel-trace': async () => ({ tube: null, tiles: 0, bytes: 0 }) };
    this.vector = { source: { templates: ['https://tiles.test/{z}/{x}/{y}'], schema: TRANSPORT, widths: model }, kinds, tiles: new Map(), tunnelVersion: 0, decks: null };
    this.scheduler = new LocalScheduler(Object.fromEntries(Object.entries(own).map(([type, job]) => [type, jobs(type, job)])), { most: 4, perHost: 4 });
    this.set = new TunnelSet({ scheduler: this.scheduler, terrain: { sourceList: [] }, vector: this.vector, sink: { mesh: async () => true, unused() {}, lists() {} } });
    this.set.ground = this.set.passages.ground = land;
  }
  get records() { return [...this.set.records.values()]; }
  add(tile, runs) { this.vector.tiles.set(tile, { level: 0, tunnels: runs }); this.vector.tunnelVersion++; }
  remove(tile) { this.vector.tiles.delete(tile); this.vector.tunnelVersion++; }
  async turn() {
    clock += 33;
    this.set.update(HERE);
    this.scheduler.dispatch();
    await new Promise((done) => setImmediate(done));
  }
  /* Goes on, `later` ms from now, till nothing was left to do for 0.8 s: whether it came to that. */
  async settle(later = 0) {
    clock += later;
    let still = 0;
    for (let turn = 0; still < 24 && turn < 4000; turn++) {
      await this.turn();
      still = this.scheduler.active || this.set.pending() ? 0 : still + 1;
    }
    return still >= 24;
  }
  /* What they are, in short: kind, width, where, floors. */
  get said() { return this.records.filter((r) => r.mesh).map((r) => `${r.kind.id} ${(2 * r.section.half).toFixed(2)} m wide ${placeOf(r)}`).sort().join('; '); }
}

/* The tunnels placed for runs on a land, once nothing is left to do: their records. `tiles`: the runs a tile each brings,
 * `apart` turns from one to the next. */
async function placed(tiles, land, apart = 1) {
  const stage = new Stage(land);
  for (const [i, runs] of tiles.entries()) {
    stage.add(String(i), runs);
    for (let k = 0; k < apart; k++) await stage.turn();
  }
  const done = await stage.settle();
  return { records: stage.records, done };
}
/* What of a tube is placed, in a line: where from and to, its floor there and midway. */
const placeOf = (r) => `${r.tube.key} ${[0, 0.5, 1].map((f) => r.floorAt(r.tube.length * f).toFixed(3)).join('/')} ${r.tube.ends.map((e) => e.type).join('–')} ${r.mesh ? 'made' : 'not made'}`;
/* A placed tube's end nearest a place, in metres from it, and its floor there over LEVEL. */
const endBy = (records, [e, n]) => {
  let best = null;
  for (const r of records) r.tube.ends.forEach((end, i) => {
    const [x, y] = metresFrom(HERE, end), off = Math.hypot(x - e, y - n);
    if (!best || off < best.off) best = { r, i, off, type: end.type, floor: r.floorAt(i ? r.tube.length : 0) - LEVEL };
  });
  return best;
};

/* ---- a station's passage ----
 * On level ground, 60 m long under four tracks, stairs of 12 m up at either end, and from its middle one of 14 m up to a
 * platform. */
{
  const steps = (to) => ({ points: line(to), kinds: [{ id: 'steps', to: Infinity }], stop: 'end' });
  const over = [15, 20, 40, 45].map((n) => { const [lon, lat] = at([0, n]); return { lon, lat, kind: 'rail', family: 2, reach: 3.2, along: line([-20, -17, -14, -11, -8, 8, 11, 14, 17, 20].map((e) => [e, n])) }; });
  const main = run('footway', [[0, 0], [0, 30], [0, 60]], [portal([[0, 0], [0, -12]], { grade: 1 }), portal([[0, 60], [0, 72]], { grade: 1 })],
    { meets: [{ at: 0, ...steps([[0, -12]]) }, { at: 1, ...steps([[14, 30]]) }, { at: 2, ...steps([[0, 72]]) }], crossed: over });
  const flat = () => 0, one = await placed([[main]], new Land(flat));
  const tops = [[0, -12], [0, 72], [14, 30]].map((p) => endBy(one.records, p)), built = one.records.filter((r) => r.mesh);
  const [through] = [...built].sort((a, b) => b.tube.length - a.tube.length), deep = LEVEL - through.floorAt(through.tube.length / 2), high = outlineAt(through.section, 1).crown;
  report("a station's passage", one.done && built.length === 2 && tops.every((q) => q.type === TUBE_END.TOP && q.off < 0.5 && near(q.floor, 0, 0.1)) &&
    deep > high + 0.4 && deep < 6 && through.kind.id === 'passage',
    `${built.length} tubes, its three stairs up at the ground to ${Math.max(...tops.map((q) => Math.abs(q.floor))).toFixed(2)} m, ${Math.max(...tops.map((q) => q.off)).toFixed(2)} m from where they end; its floor ${deep.toFixed(2)} m down, ${high.toFixed(2)} m high (${through.kind.id})`);
  // The same however the ground and the tiles come in: its two halves, each a tile's, and answers 0 to 9 turns late.
  const cut = { type: END.CUT, degree: 1, approach: null, bridge: false, grade: 0, pin: null, over: null };
  const halves = [run('footway', [[0, 0], [0, 25]], [main.ends[0], cut], { meets: [main.meets[0]], crossed: over.slice(0, 2) }),
    run('footway', [[0, 25], [0, 30], [0, 60]], [cut, main.ends[1]], { meets: main.meets.slice(1), crossed: over.slice(2) })];
  const ways = new Set();
  for (let k = 0; k < 6; k++) {
    const random = randomOf(k + 1), order = k % 2 ? [[halves[1]], [halves[0]]] : [[halves[0]], [halves[1]]];
    ways.add((await placed(order, new Land(flat, () => Math.floor(random() * 10)))).records.map(placeOf).sort().join('\n'));
  }
  report('... in two tiles, whatever comes first', ways.size === 1 && [...ways][0].split('\n').length === 2, `${ways.size} result${ways.size > 1 ? 's' : ''} in 6 orders: ${[...ways][0].replaceAll('\n', '; ')}`);
}

/* ---- a side way into a passage (cuts.js meetOf, tunnel.wgsl fsMeet) ----
 * A passage 6 m wide running north and a side way 3 m wide out of the middle of it, east through its wall, its floor from
 * 0.3 m under the passage's to 1 m over it: what each mesh leaves out where they meet. */
{
  const HEIGHT = 3, hall = box({ width: 6, height: HEIGHT }), small = box({ width: 3, height: HEIGHT }), J = MESH_END.JOIN, P = MESH_END.PORTAL;
  const cutOf = (section, up, places, types) => {
    const p = new Float64Array(places.length * POINT_DOUBLES);
    places.forEach(([e, n, s], k) => { p.set([...at([e, n]), LEVEL + up, s], k * POINT_DOUBLES); p[k * POINT_DOUBLES + 8] = 1; });
    return boreCut({ points: p, count: places.length }, section, types.map((type) => ({ type, rise: 0 })), null, true);
  };
  const [east, north, up] = [0, 1, 2].map(() => new Float64Array(3));
  enuBasis(HERE.lon, HERE.lat, east, north, up);
  const frame = { origin: geodeticToEcef(HERE.lon, HERE.lat, LEVEL), east, north, up }, through = [-20, -10, 0, 10, 20];
  const meeting = (dh) => {
    const cuts = [cutOf(hall, 0, through.map((n) => [0, n, n + 20]), [P, P]), cutOf(small, dh, [0, 2, 6, 12, 20].map((e) => [e, 0, e]), [J, P])], meets = boreMeets(cuts);
    const [ofPassage, ofSide] = [0, 1].map((i) => Float32Array.from(meetsInFrame(cuts, meets[i], frame)));
    // Whether what the passage has at a place (metres east and north, `own` over its floor) goes, and what the side way has.
    return { passage: (part, own, e = 1.5, n = 0) => meetsLeaveOut(ofPassage, [e, n, own], part, own, HEIGHT), side: (part, own, e = 1.5, n = 0) => meetsLeaveOut(ofSide, [e, n, dh + own], part, own, HEIGHT) };
  };
  const problems = [], say = (ok, dh, what) => { if (!ok) problems.push(`${what} at ${dh} m`); };
  const heights = [-0.3, -0.06, -0.04, -0.02, -0.01, -0.003, 0, 0.003, 0.01, 0.015, 0.02, 0.03, 0.045, 0.06, 0.2, 0.4, 0.6, 1];
  for (const dh of heights) {
    const { passage, side } = meeting(dh), ceilings = [passage('ceiling', HEIGHT), side('ceiling', HEIGHT)];
    say(!(ceilings[0] && ceilings[1]), dh, 'no ceiling');
    say(!(passage('floor', 0) || (side('floor', 0) && Math.abs(dh) > 0.05)), dh, 'no floor');
    say(Math.abs(dh) > 0.005 || (ceilings[1] && side('floor', 0)), dh, 'two ceilings or floors in one');
    say(dh < 0.01 || !ceilings[1], dh, "the side way's higher ceiling, closing the room over the passage's");
    // The passage's ceiling and its lamps whole, but over stairs that climb out of its middle.
    say(ceilings[0] === dh > 0.55, dh, 'the ceiling of the passage');
    say(dh > 0.05 || !(passage('lamp', 2.8) || passage('fixture', 2.9)), dh, 'a lamp of the passage');
    // Its wall is open for the side way right up to the lower of the two ceilings, and stands elsewhere.
    const low = Math.min(HEIGHT, HEIGHT + dh);
    say(passage('wall', low - 0.002, 3) && passage('wall', Math.max(0, dh) + 0.01, 3), dh, 'the way through the wall');
    say(dh > -0.02 || !passage('wall', low + 0.01, 3), dh, 'the wall over the way through it');
    say(!passage('wall', 1.5, 3, 1.6) && !passage('wall', 1.5, -3), dh, 'the wall beside it');
    // Nothing of the side way's walls stands in the passage, up to its ceiling; beyond its wall they do.
    say(side('wall', Math.min(HEIGHT, HEIGHT - dh) - 0.002, 1.5, 1.5) && !side('wall', 1.5, 3.3, 1.5), dh, "the side way's wall");
  }
  // (A stair's floor right over the passage's ceiling: that one stays; right under it, it opens.)
  say(!meeting(3.2).passage('ceiling', HEIGHT), 3.2, 'the ceiling of the passage');
  say(meeting(2.8).passage('ceiling', HEIGHT), 2.8, 'the ceiling of the passage');
  // A passage that ends as a narrower one goes on straight ahead, that one's lining from 5 cm behind its start on (tunnel.c
  // JOIN_CAP_OUT), 2 m in: its own ceiling and floor run on over that edge, no slit between the two, and farther in give way.
  const START = -2, ends = [cutOf(hall, 0, [-20, -10, 0].map((n) => [0, n, n + 20]), [P, J]), cutOf(small, 0, [START, 0, 6, 20].map((n) => [0, n, n - START]), [J, P])], [ofFirst] = boreMeets(ends);
  const first = Float32Array.from(meetsInFrame(ends, ofFirst, frame)), gone = (part, past) => { const own = part === 'floor' ? 0 : HEIGHT; return meetsLeaveOut(first, [0.4, START - 0.05 + past, own], part, own, HEIGHT); };
  for (const part of ['ceiling', 'floor']) say([-0.5, 0, 0.02].every((past) => !gone(part, past)) && [0.05, 0.3, 1.5].every((past) => gone(part, past)), 0, `the ${part} where one goes on as another`);
  report('a side way into a passage', !problems.length, problems.length ? problems.join(', ') : `one ceiling, one floor and the way through open to the ceiling at ${heights.length} heights from ${heights[0]} to ${heights.at(-1)} m`);
}

/* ---- the light there (daylight.js, tunnel.wgsl tThroughJoints) ----
 * A passage 72 m long with a way out at one end and stairs up at the other, a ramp 39 m long down into it; a short side way
 * into the dark middle of a passage 400 m long; two tubes that open into each other; three in a ring. */
{
  const tube = (length, from, to, top = [false, false]) => ({ crown: 3, portals: [from ? 0 : -1e9, to ? length : 1e9], tube: { length, fit: top.map((t) => (t ? { top: true } : null)) }, joints: [], through: [] });
  const join = (a, s, b, at) => { a.joints.push({ other: b, s, at }); b.joints.push({ other: a, s: at, at: s }); };
  const lit = (...tubes) => { for (const m of tubes) m.through = daylightThrough(m); return tubes; };
  const problems = [], say = (ok, what) => { if (!ok) problems.push(what); }, f = (v) => v.toFixed(3);
  // Where they meet both have the same, and it falls off from there.
  const passage = tube(72, true, true, [false, true]), ramp = tube(39, true, false, [true, false]), alone = [daylightAt(passage, 20), daylightAt(ramp, 39)];
  join(ramp, 39, passage, 20);
  lit(passage, ramp);
  const there = daylightAt(passage, 20), up = [39, 36, 30, 20].map((s) => daylightAt(ramp, s));
  say(alone[0] > 0.15 && alone[1] < 0.01 && Math.abs(up[0] - there) < 1e-6 && up.every((v, i) => i === 0 || v < up[i - 1]), `the ramp ${up.map(f)}, the passage ${f(there)}`);
  const long = tube(400, true, true), side = tube(4, true, false), dark = daylightAt(long, 200);
  join(side, 4, long, 200);
  lit(long, side);
  const middle = [200, 203, 210, 230].map((s) => daylightAt(long, s));
  say(dark < 0.02 && middle[0] > 0.4 && Math.abs(middle[0] - daylightAt(side, 4)) < 1e-6 && middle.every((v, i) => i === 0 || v < middle[i - 1]) && middle[3] < 0.05, `beside a side way ${middle.map(f)}`);
  // Never its own light back again: two into each other, three in a ring.
  const pair = [30, 40].map((l) => tube(l, true, false)), ring = [30, 40, 50].map((l) => tube(l, true, false));
  join(pair[0], 30, pair[1], 40);
  ring.forEach((m, i) => { const next = ring[(i + 1) % 3]; join(m, m.tube.length, next, next.tube.length); });
  const own = (m) => daylightAt(m, m.tube.length, []), sums = [pair, ring].map((all) => lit(...all).map((m) => [daylightAt(m, m.tube.length), all.reduce((t, q) => t + own(q), 0)]));
  // (In a ring each other's light comes by two ways, at most.)
  say(sums[0].every(([v, sum]) => Math.abs(v - sum) < 1e-6) && sums[1].every(([v, sum]) => v >= sum - 1e-6 && v <= 3 * sum), `in rings ${sums.flat().map(([v]) => f(v))}`);
  // The shader's: the same fall, and what it is given.
  const wgsl = fs.readFileSync(new URL('../js/engine/shaders/tunnel.wgsl', import.meta.url), 'utf8'), fall = Number(/const T_JOINT_FALL : f32 = ([\d.]+);/.exec(wgsl)?.[1]), places = 4 * Number(/joints\s*: array<vec4u, (\d+)>/.exec(wgsl)?.[1]);
  const words = new Uint32Array(places + 1).fill(7);
  packDaylight(long, words, 0);
  const given = [(words[0] & 0xffff) / 65535, (words[0] >>> 16) / 65535], shown = (s) => given[1] * Math.exp(-Math.abs(s - given[0] * 400) / (fall * 3));
  say([190, 200, 215].every((s) => Math.abs(daylightAt(long, s) - daylightAt(long, s, []) - shown(s)) < 1e-3) && words[1] === 0 && words[places - 1] === 0 && words[places] === 7, `the shader's ${given.map(f)}, ${fall}, ${places} places`);
  report('the light where a ramp meets a passage', !problems.length, problems.length ? problems.join('; ')
    : `${f(there)} of the daylight in both where they meet (${alone.map(f).join(' and ')} each by itself), ${f(up[1])} 3 m up the ramp; beside a side way in a long passage ${middle.map(f).join(', ')} (${f(dark)} before)`);
}

/* ---- streets side by side at heights of their own (levels.js) ----
 * Two streets 9 m apart into one hill 14 m high and out of it 200 m on, one 3 m over the other: a tunnel each, at its own
 * street's height; at one height: one tunnel for both. */
{
  const hill = (up) => (e, n) => Math.max(e > 4.5 ? up : 0, Math.min(14, 1.5 * Math.min(n, 200 - n)));
  const street = (e) => run('minor', [[e, 0], [e, 200]], [portal([[e, 0], [e, -30]]), portal([[e, 200], [e, 230]])]);
  const both = [street(0), street(9)], two = await placed([both], new Land(hill(3))), one = await placed([both], new Land(hill(0)));
  const floors = [[0, 0], [9, 0], [0, 200], [9, 200]].map((p) => endBy(two.records, p).floor);
  report('streets side by side, one 3 m over the other', two.done && two.records.length === 2 && one.records.length === 1 && [0, 3, 0, 3].every((h, i) => near(floors[i], h, 0.15)),
    `${two.records.length} tunnels, floors ${floors.map((f) => f.toFixed(2)).join('/')} m; at one height ${one.records.length}`);
  // The rule by itself: metres across and ahead, the two heights, how steeply the way of the one further in climbs.
  const levelsOf = (kind, across, ahead, [a, b], slope = 0, more = {}) => {
    const runs = [run(kind, [[0, 0], [0, 50]], [portal([[0, 0], [0, -30]]), portal(null)]), run(kind, [[across, -ahead], [across, 50]], [portal([[across, -ahead], [across, -40]], more), portal(null)])];
    return compared(runs, [a, b], slope);
  };
  const compared = (runs, [a, b], slope) => {
    const set = new PortalLevels((pair, end) => { const first = Math.abs(metresFrom(HERE, end)[0]) < 0.5; return { state: 'done', height: first ? a : b, slope: first ? slope : 0 }; });
    set.gather(runs, kinds);
    set.update(() => 0);
    return set.pairs.size ? set.apart.length > 0 : null;
  };
  const facing = (by, heights) => compared([run('minor', [[0, 0], [0, 90]], [portal([[0, 0], [0, -30]]), portal(null)]), run('minor', [[8, by - 90], [8, by]], [portal(null), portal([[8, by], [8, by + 30]])])], heights, 0);
  const cases = [
    [levelsOf('minor', 8, 0, [0, 1.2]), true], [levelsOf('minor', 8, 0, [0, 0.8]), false], [levelsOf('minor', 3, 0, [0, 1.2]), false], [levelsOf('minor', 3, 0, [0, 4.2]), true],
    [levelsOf('rail', 4.5, 0, [0, 1.3]), false], [levelsOf('rail', 6, 0, [0, 1.3]), true],
    // (The one further in climbs on its way out: 6 m ahead at 1 in 5, 1.2 m; its rise known for 9 m.)
    [levelsOf('minor', 8, 6, [0, 1.2], 0.2), false], [levelsOf('minor', 8, 20, [0, 1.8], 0.2), false], [levelsOf('minor', 8, 20, [0, 4], 0.2), true],
    [levelsOf('minor', 21, 0, [0, 3]), null], [levelsOf('minor', 8, 26, [0, 3]), null], [levelsOf('minor', 8, 0, [0, 3], 0, { approach: null }), null],
    // (Two that come out opposite ways, the one's tunnel beside the other's for 10 m; and none beside it.)
    [facing(10, [0, 1.2]), true], [facing(10, [0, 0.8]), false], [facing(-10, [0, 3]), null],
  ];
  // While the ground is not in it is not decided, and the tubes there wait; far from the camera nobody looks.
  let state = 'tiles', away = 0;
  const wait = new PortalLevels(() => ({ state, height: 0, slope: 0 }));
  wait.gather(both, kinds);
  const [lon, lat] = at([0, 0]), first = [wait.update(() => away), wait.undecided, wait.waits(lon, lat, 1), wait.waits(lon, lat, 2)];
  state = 'done';
  const then = [wait.update(() => away), wait.undecided, wait.waits(lon, lat, 1)];
  state = 'tiles'; away = 9000;
  wait.again();
  const far = [wait.update(() => away), wait.undecided, wait.waits(lon, lat, 1)];
  report('... which have a tunnel each', cases.every(([got, want]) => got === want) && `${first}|${then}|${far}` === 'false,2,true,false|false,0,false|false,0,false',
    `${cases.filter(([got, want]) => got === want).length} of ${cases.length} as they are to be; not decided ${first[1]} till the ground is in, ${then[1]} after`);
  // Three beside each other, the outer two a height of their own to each other: two tubes, the same in any order.
  const three = [0, 6, 12].map(street), key = (e) => at([e, 0]).concat(at([e, 200])), apart = [[...at([0, 0]), ...at([12, 0])], [...at([0, 200]), ...at([12, 200])]];
  const orders = [[0, 1, 2], [2, 1, 0], [1, 0, 2], [1, 2, 0], [2, 0, 1], [0, 2, 1]].map((o) => tubesFrom(o.map((i) => three[i]), priority, [], apart).map((t) => t.key).sort().join(' '));
  report('... three of them, the outer two apart', new Set(orders).size === 1 && orders[0].split(' ').length === 2 && tubesFrom(three, priority).length === 1 && key(0).length === 4,
    `${orders[0].split(' ').length} tunnels, the same in ${orders.length} orders; nothing apart: ${tubesFrom(three, priority).length}`);
}

/* ---- which ways share a tunnel (groups.js) ----
 * Lines running north through a hill but where said: the tunnels made of them, each by its ends (P it comes out, J it opens
 * into another, C it is closed) and its metres. */
{
  const widths = Object.fromEntries([...kindOf].map(([id, k]) => [id, k.width])), LETTER = { [TUBE_END.PORTAL]: 'P', [TUBE_END.JOIN]: 'J', [TUBE_END.CLOSED]: 'C' };
  const out = portal(null), dead = { ...out, type: END.DEAD, degree: 1 };
  const through = (kind, e, from, to) => run(kind, [[e, from], [e, to]], [out, out]), into = (kind, points, more) => run(kind, points, [node, out], more);
  // A tunnel of two pieces, a node between them at `n` metres in.
  const cut = (kind, n, to) => [run(kind, [[0, 0], [0, n]], [out, node]), into(kind, [[0, n], [0, to]])];
  const made = (runs) => tubesFrom(runs, priority, [], [], widths);
  const told = (tubes) => tubes.map((t) => `${t.ends.map((e) => LETTER[e.type]).sort((a, b) => 'PJC'.indexOf(a) - 'PJC'.indexOf(b)).join('')}${Math.round(t.length)}`).sort().join(' ');
  const slip = [...cut('motorway', 150, 400), into('motorway', [[0, 150], [6, 200], [20, 260], [40, 320]])], leaving = [...cut('minor', 100, 300), into('minor', [[0, 100], [20, 290]])];
  const cases = [
    // Lines of their own.
    ['two tracks 9 m apart, one out 44 m before the other', [through('rail', 0, 0, 300), through('rail', 9, 44, 300)], 'PP256 PP300'],
    ['two tracks 4 m apart, one out 8 m before', [through('rail', 0, 0, 300), through('rail', 4, 8, 300)], 'PP300'],
    ['three tracks 6 m apart, the middle one out 30 m before', [0, 6, 12].map((e) => through('rail', e, e === 6 ? 30 : 0, 300)), 'PP300'],
    ['footpaths 3 m apart', [through('footway', 0, 0, 60), through('footway', 3, 0, 60)], 'PP60'],
    ['footpaths 14.5 m apart', [through('footway', 0, 0, 60), through('footway', 14.5, 0, 60)], 'PP60 PP60'],
    ['carriageways 12 m apart', [through('motorway', 0, 0, 400), through('motorway', 12, 0, 400)], 'PP400'],
    ['carriageways 16 m apart', [through('motorway', 0, 0, 400), through('motorway', 16, 0, 400)], 'PP400 PP400'],
    ['5 m of a footpath under a road, 12 m beside a long one', [through('footway', 0, 0, 60), through('footway', 12, 20, 25)], 'PP5 PP60'],
    // Tunnels over each other, or past each other.
    ['one over the middle of another', [through('motorway', 0, 0, 400), run('motorway', [[2, 150], [1, 260]], [out, out])], 'PP110 PP400'],
    ['the same joined to it by a node', [through('motorway', 0, 0, 400), into('motorway', [[0, 150], [1, 260]])], 'PP400'],
    ["a street under a motorway's mouth", [through('motorway', 0, 0, 300), run('minor', [[-9, 8], [9, 1]], [out, out], { layer: -2 })], 'PP19 PP300'],
    ['one that comes to its mouth beside another\'s', [through('minor', 0, 0, 200), run('minor', [[60, 130], [30, 170], [6, 196], [4, 200]], [out, out])], 'PP200 PP90'],
    // Branches.
    ['a slip road leaving', slip, 'PJ106 PP400'],
    ['a street leaving at 6 degrees', leaving, 'PJ153 PP300'],
    ['a slip road that turns in at its end', [through('motorway', 0, 0, 400), run('motorway', [[9, 0], [9, 180], [5, 196], [0, 200]], [out, node])], 'PP400'],
    ['a passage out of another at a right angle', [...cut('footway', 30, 60), into('footway', [[0, 30], [25, 30]])], 'PJ25 PP60'],
    ['a way out of its side 8 m long', [...cut('footway', 30, 60), into('footway', [[0, 30], [6, 35.3]])], 'PJ8 PP60'],
    ['one that turns back 3.6 m beside it', [run('footway', [[0, 0], [0, 80]], [out, dead]), into('footway', [[0, 80], [3.6, 80], [3.6, 66]])], 'PC80 PJ14'],
    ['a loop', [through('minor', 0, 0, 300), run('minor', [[0, 200], [4, 220], [14, 232], [28, 230], [34, 214], [28, 200], [14, 196], [0, 200]], [node, node])], 'JJ112 PP300'],
    ['4 m that end blind', [...cut('motorway', 150, 300), run('motorway', [[0, 150], [4, 151]], [node, dead])], 'PP300'],
    ['one closed, a track beside it coming out past its end', [run('rail', [[0, 0], [0, 200]], [out, dead]), through('rail', 4, 0, 230)], 'PP230'],
  ];
  const wrong = cases.filter(([, runs, want]) => told(made(runs)) !== want);
  // (Whatever order the lines come in, and which way each runs.)
  const names = (tubes) => tubes.map((t) => t.key).sort().join(' '), random = randomOf(5), loose = cases.filter(([, runs]) => [1, 2, 3, 4].some(() => names(made(shuffled(runs, random))) !== names(made(runs))));
  report('which ways share a tunnel', !wrong.length && !loose.length, `${cases.length - wrong.length} of ${cases.length} as they are to be${wrong.map(([name, runs, want]) => `; ${name}: ${told(made(runs))}, not ${want}`).join('')}, ` +
    `${loose.length ? `another by the order: ${loose.map(([name]) => name).join(', ')}` : 'the same in any order'}`);
  // How far a bore reaches beyond one line, metres either side: with two tracks as wide out to its end; no wider for a
  // branch than till there is room for a tunnel each.
  const reach = (tube) => Array.from({ length: tube.points.length / TUBE_POINT }, (_, k) => tube.points[k * TUBE_POINT + 4]), longest = (runs) => made(runs).sort((a, b) => b.length - a.length)[0];
  const two = reach(longest(cases[1][1])), roads = [slip, leaving].map((runs) => Math.max(...reach(longest(runs))));
  report('... and how wide it is', near(two[0], 2) && near(two.at(-1), 2) && roads[0] < 5.1 && roads[1] < 2.2, `two tracks 4 m apart ${(2 * two[0]).toFixed(1)} and ${(2 * two.at(-1)).toFixed(1)} m wider than one at its ends; ` +
    `where a slip road leaves ${(2 * roads[0]).toFixed(1)} m wider at the most, a street ${(2 * roads[1]).toFixed(1)}`);

  /* The floor where one leaves another, under ground 14 m up. */
  /* Round a bend, its middle 120 m to the east, from `from` to `to` metres along it, `r` (by the metres) off that. */
  const bend = (from, to, r) => Array.from({ length: Math.ceil((to - from) / 15) + 1 }, (_, i) => { const s = Math.min(to, from + 15 * i); return [120 - r(s) * Math.cos(s / 120), r(s) * Math.sin(s / 120)]; });
  const places = [
    // A street's branch, its joint right over a third tunnel, 9 m down, no line of theirs joined to it.
    place([['minor', [[0, 0], [0, 100]], [0, null]], ['minor', [[0, 100], [0, 200]], [null, 0]], ['minor', [[0, 100], [70, 100]], [null, 3]], ['minor', [[-60, 40], [60, 160]], [-9, -9], { layer: -3 }]]),
    // Of two tracks in one bore, no node between them, the one that leaves it.
    place([['rail', [[0, 0], [0, 500]], [0, 2]], ['rail', [[4, 0], [4, 100], [10, 190], [44, 440], [52, 500]], [0, 5]]]),
    // Two carriageways round a bend and a slip road leaving the outer one: its own tunnel begins 19 m off the inner's line.
    place([['motorway', bend(0, 330, () => 120), [0, 0]], ['motorway', bend(0, 330, () => 129), [0, 0]], ['motorway', bend(150, 290, (s) => 129 + (s - 150) / 12), [null, 2]]]),
  ];
  const joints = await Promise.all(places.map(async ({ runs, ground }, i) => {
    const steps = [], results = [];
    for (let k = 0; k < 4; k++) {
      const r = randomOf(10 * i + k), { records } = await placed(shuffled(runs, r).map((q) => [q]), new Land(ground, () => Math.floor(r() * 10)));
      const built = records.filter((q) => q.mesh).sort((a, b) => b.tube.length - a.tube.length || (a.tube.key < b.tube.key ? -1 : 1));
      const branch = built.find((q) => q.tube.ends.some((end) => end.type === TUBE_END.JOIN)), main = built.find((q) => q !== branch);
      const e = branch?.tube.ends.findIndex((end) => end.type === TUBE_END.JOIN), end = branch?.tube.ends[e];
      results.push({ keys: built.map((q) => q.tube.key), floors: built.flatMap((q) => [0, 0.5, 1].map((f) => q.floorAt(q.tube.length * f))) });
      steps.push(branch ? branch.floorAt(e ? branch.tube.length : 0) - main.floorAt(placeOn(main.tube, end.lon, end.lat).s) : NaN);
    }
    // (The same tubes in every order, their floors to the 2 cm one is not placed again for.)
    const [first] = results, same = results.every((q) => `${q.keys}` === `${first.keys}`);
    return { built: same ? first.keys.length : NaN, step: Math.max(...steps.map(Math.abs)), loose: Math.max(...results.flatMap((q) => q.floors.map((h, n) => Math.abs(h - first.floors[n])))) };
  }));
  report('... and its floor where it leaves another', joints.every(({ built, step, loose }, i) => built === [3, 2, 2][i] && step < 0.05 && loose < 0.02),
    joints.map(({ built, step, loose }) => `${built} tunnels, a step of ${(100 * step).toFixed(1)} cm, the floors in 4 orders ${(100 * loose).toFixed(1)} cm apart`).join('; '));

  /* Three that meet at one place, their mouths 0, 4 and 8 m up, in tiles a second apart and the ground late: one floor there
   * for all, the same in any order. Walking ways level with the lowest mouth; streets climbing evenly, or as low as the one
   * of them that passes under a hollow of the ground 8 m from there. */
  const three = (kind) => place([[kind, [[0, 0], [0, 100]], [0, null]], [kind, [[0, 100], [90, 20]], [null, 4]], [kind, [[0, 100], [-90, 20]], [null, 8]]]);
  const hollow = (ground) => (e, n) => Math.min(ground(e, n), Math.max(5, 3 * Math.hypot(e - 6, n - 94.7) - 4));
  const meet = async ({ runs, ground }) => {
    const heights = [];
    for (let k = 0; k < 4; k++) {
      const r = randomOf(170 + k), { records } = await placed(shuffled(runs, r).map((q) => [q]), new Land(ground, () => Math.floor(r() * 40)), 30);
      const ends = records.filter((q) => q.mesh).flatMap((q) => q.tube.ends.flatMap((end, e) => (end.type === TUBE_END.JOIN ? [q.floorAt(e ? q.tube.length : 0) - LEVEL] : [])));
      heights.push(...(ends.length === 3 ? ends : [NaN]));
    }
    return { least: Math.min(...heights), most: Math.max(...heights) };
  };
  const streets = three('minor'), met = [await meet(three('footway')), await meet(streets), await meet({ ...streets, ground: hollow(streets.ground) })];
  report('... three at one place', met.every((q) => q.most - q.least < 0.05) && near(met[0].least, 0) && near(met[1].least, 3.75, 0.1) && met[2].least < 0,
    `the floors there in 4 orders ${met.map((q) => (100 * (q.most - q.least)).toFixed(1)).join(', ')} cm apart; walking ways' ${met[0].least.toFixed(2)} m up, streets' ${met[1].least.toFixed(2)}, under a hollow ${met[2].least.toFixed(2)}`);
  // One into the side of another, 9 m before the end of that one: at its floor there, not at its end's.
  const { runs: before, ground: over } = place([['footway', [[0, 0], [100, 0]], [0, 0]], ['footway', [[50, 0], [50, -40]], [null, 3]], ['footway', [[50, -9], [80, -9]], [null, 5]]]), off = [];
  for (let k = 0; k < 4; k++) {
    const r = randomOf(270 + k), { records } = await placed(shuffled(before, r).map((q) => [q]), new Land(over, () => Math.floor(r() * 40)), 30);
    const last = records.find((q) => q.joins?.size && near(q.tube.length, 30, 3)), [[e, j]] = last?.joins ?? [[0, null]];
    off.push(j ? last.floorAt(e ? last.tube.length : 0) - j.into.floorAt(placeOn(j.into.tube, last.tube.ends[e].lon, last.tube.ends[e].lat).s) : NaN);
  }
  report('... into the side of one, by its end', off.every((d) => near(d, 0, 0.03)), `a step of ${(100 * Math.max(...off.map(Math.abs))).toFixed(1)} cm at the most, in 4 orders`);

  /* A walkway's ramp into another, 6 m down in 40: level until it is out of that one's room, no steeper than stairs from
   * there. */
  const { runs: walks, ground: hill } = place([['footway', [[0, 0], [0, 50]], [0, null]], ['footway', [[0, 50], [0, 100]], [null, 0]], ['footway', [[0, 50], [40, 50]], [null, 6]]]);
  const paths = (await placed([walks], new Land(hill))).records.filter((r) => r.mesh), ramp = paths.find((r) => r.tube.ends.some((e) => e.type === TUBE_END.JOIN)), main = paths.find((r) => r !== ramp);
  const from = ramp?.tube.ends.findIndex((e) => e.type === TUBE_END.JOIN), rise = (d) => ramp.floorAt(from ? ramp.tube.length - d : d) - LEVEL, wide = main?.section.half ?? NaN;
  const steepest = (r, step = 0.5) => { let most = 0; for (let s = 0; s + step <= r.tube.length; s += step) most = Math.max(most, Math.abs(r.floorAt(s + step) - r.floorAt(s)) / step); return most; };
  const slope = ramp ? steepest(ramp) : NaN;
  report('... level where a ramp comes into a passage', paths.length === 2 && near(rise(0), 0, 0.02) && near(rise(wide), 0, 0.02) && near(rise(ramp.tube.length), 6, 0.1) && slope < 0.2,
    `${(100 * rise(wide)).toFixed(1)} cm up by the passage's wall, ${wide.toFixed(1)} m along it, then ${(100 * slope).toFixed(0)} in 100 at the most`);

  /* How far the floor and the line as drawn, straight between the mesh's points, lie off the tube's own at its samples. */
  const drawnOff = (r) => {
    const { points, count } = meshPoints(r.tube, r.floorAt, r.section.half, 20, 0, r.tube.length, r.section.low ?? null, [null, null]), D = POINT_DOUBLES, p = r.tube.points;
    let floor = 0, off = 0;
    for (let k = 0, i = 0; k + 1 < count; k++) {
      const a = k * D, b = a + D, xy = (o) => metresFrom(HERE, { lon: points[o], lat: points[o + 1] }), [x0, y0] = xy(a), [x1, y1] = xy(b), l = Math.hypot(x1 - x0, y1 - y0) || 1;
      for (; i < p.length && p[i + 2] <= points[b + 3]; i += TUBE_POINT) {
        const [x, y] = metresFrom(HERE, { lon: p[i], lat: p[i + 1] }), f = (p[i + 2] - points[a + 3]) / (points[b + 3] - points[a + 3] || 1);
        floor = Math.max(floor, Math.abs(r.floorAt(p[i + 2]) - points[a + 2] - (points[b + 2] - points[a + 2]) * f));
        off = Math.max(off, Math.abs((x - x0) * (y1 - y0) - (y - y0) * (x1 - x0)) / l);
      }
    }
    return { floor, off, count };
  };
  const curve = (await placed([places[2].runs], new Land(places[2].ground))).records.filter((r) => r.mesh), drawn = [...paths, ...curve].map(drawnOff);
  const level = drawnOff(main).count;
  report('... drawn where it is', drawn.every((d) => d.floor < 0.0101 && d.off < 0.0201) && level <= 8,
    `the floor at most ${(100 * Math.max(...drawn.map((d) => d.floor))).toFixed(1)} cm off, the line ${(100 * Math.max(...drawn.map((d) => d.off))).toFixed(1)}; ${level} points for ${main.tube.length.toFixed(0)} m, level and straight`);

  /* A street under a motorway, their portals at one height: it passes under where there is room to, 60 m in; 12 m behind its
   * mouth the two are at one level, and its floor does not dive for the other. */
  const under = await Promise.all([60, 12].map(async (d) => {
    const { runs, ground } = place([['minor', [[-d, 0], [120 - d, 0]], [0, 0], { layer: -2 }], ['motorway', [[0, -150], [0, 150]], [0, 0], { layer: -1 }]]);
    const built = (await placed([runs], new Land(ground))).records.filter((r) => r.mesh), street = built.find((r) => r.tube.kind === 'minor'), over = built.find((r) => r !== street);
    const s = placeOn(street.tube, ...at([0, 0])).s, floor = street.floorAt(s) - over.floorAt(placeOn(over.tube, ...at([0, 0])).s);
    return { n: built.length, rock: -floor - outlineAt(street.section).crown, floor, steep: steepest(street) };
  }));
  report('... under one it crosses', under.every((u) => u.n === 2 && u.steep < 0.25) && under[0].rock > 0.3 && near(under[1].floor, 0, 0.1),
    `60 m in ${under[0].rock.toFixed(1)} m of rock between them, ${(100 * under[0].steep).toFixed(0)} in 100 at the steepest; 12 m in at the other's floor to ${(100 * Math.abs(under[1].floor)).toFixed(0)} cm`);

  /* Dips and joints come to rest, whatever they do to each other: a ramp that crosses the tunnel it leaves further on, at its
   * height or 2 m over it (they passed under each other by turns, without end); a branch that passes under a street 65 m
   * from the side it opens into, at that one's floor there all the while (it dived up to 58 m). */
  const main700 = ['secondary', [[-350, 0], [-150, 0], [350, 0]], [0, 0]], ramps = [2, 0].map((up) => place([main700, ['secondary', [[-150, 0], [-110, 18], [-60, 40], [-20, 30], [0, 0], [10, -40], [20, -120], [20, -300]], [null, up]]], 60));
  const branchUnder = place([['secondary', [[-300, 0], [0, 0], [300, 0]], [0, 0]], ['secondary', [[0, 0], [0, 250], [0, 500]], [null, 0]], ['secondary', [[-300, 65], [300, 65]], [3, 3], { layer: 0 }]], 60);
  const rest = await Promise.all([...ramps, branchUnder].map(async ({ runs, ground }) => {
    let meshes = 0;
    const stage = new Stage(new Land(ground), { jobs: (type, job) => (type === 'tunnel-mesh' ? (...given) => { meshes++; return job(...given); } : job) });
    stage.add('a', runs);
    const done = await stage.settle(), side = stage.records.find((r) => r.tube.ends.some((end) => end.type === TUBE_END.JOIN)), e = side?.tube.ends.findIndex((end) => end.type === TUBE_END.JOIN) ?? 0, end = side?.tube.ends[e];
    const into = side && [...side.joins.values()][0]?.into, step = into ? side.floorAt(e ? side.tube.length : 0) - into.floorAt(placeOn(into.tube, end.lon, end.lat).s) : NaN;
    return { done, meshes, step, steep: Math.max(...stage.records.map((r) => steepest(r))) };
  }));
  report('... dips and joints come to rest', rest.every((r) => r.done && r.meshes <= 8 && Math.abs(r.step) < 0.05 && r.steep < 0.25),
    rest.map((r) => `${r.done ? 'at rest' : 'never at rest'}, ${r.meshes} meshes made, a step of ${(100 * Math.abs(r.step)).toFixed(1)} cm, ${(100 * r.steep).toFixed(0)} in 100 at the steepest`).join('; '));

  /* A short passage between another's side and the corner where a way down comes in, whichever of its ends that is: it is
   * level with the one it opens into, the way down climbs. */
  const short = await Promise.all([20, -20].map(async (x) => {
    const { runs, ground } = place([['footway', [[0, -60], [0, 0], [0, 60]], [0, 0]], ['footway', [[0, 0], [x, 0]], [null, null]], ['footway', [[x, 0], [x + Math.sign(x), 40]], [null, 8]]], 40);
    const built = (await placed([runs], new Land(ground))).records.filter((r) => r.mesh), by = (long) => built.find((r) => near(r.tube.length, long, 6));
    return { n: built.length, passage: by(20) ? steepest(by(20)) : NaN, down: by(40) ? steepest(by(40)) : NaN };
  }));
  report('... a short one between two', short.every((q) => q.n === 3 && q.passage < 0.02 && q.down < 0.3),
    short.map((q) => `${q.n} tunnels, the short one ${(100 * q.passage).toFixed(0)} in 100, the way down ${(100 * q.down).toFixed(0)}`).join('; '));
}

/* ---- a mouth over a drop (fit.js bestOut) ----
 * A tunnel 16 m long on foot, its south portal 1.2 m inside a bank 5 m high, its way there turning off along the bank and out of
 * that 2 m on, onto a terrace; straight on, past the bank, the ground lies `drop` metres lower than that. */
{
  const facing = async (drop) => {
    const ground = (e, n) => (n > 2 || (e < 2 && n > -1.2) ? Math.min(5, Math.max(0, 5 - 1.5 * (n - 14))) : e < 2 || n < -2 ? -drop : 0);
    const { records } = await placed([[run('footway', [[0, 0], [0, 16]], [portal([[0, 0], [12, 0]]), portal([[0, 16], [0, 30]])])]], new Land(ground));
    const [r] = records, { dirX, dirY } = r.tube.ends.find((end) => metresFrom(HERE, end)[1] < 8);
    return (Math.atan2(dirX, -dirY) * 180) / Math.PI;
  };
  const [onto, over] = [await facing(0), await facing(1.5)];
  report('a mouth over a drop', Math.abs(onto) < 25 && over > 60, `its way turns off by 90 degrees: on level ground it comes out ${onto.toFixed(0)} degrees off straight on, over a drop of 1.5 m ${over.toFixed(0)}`);
}

/* ---- two mouths side by side (beside.js) ----
 * Tunnels as placed, 4 m wide either side, straight north from their portals; the way out of the one runs on inside the
 * other's wall. */
{
  const section = box({ width: 8, height: 5 }), outline = outlineAt(section, 1);
  // One whose portal lies at (e, n), its mouth `own` metres further out (south), its floor `up` over LEVEL.
  const tunnel = (e, n, { own = 0, up = 0, far = TUBE_END.PORTAL, turn = 0 } = {}) => {
    const points = new Float64Array(51 * TUBE_POINT);
    for (let k = 0; k < 51; k++) { const [lon, lat] = at([e + 2 * k * Math.sin(turn), n + 2 * k * Math.cos(turn)]); points.set([lon, lat, 2 * k, 0, 0], k * TUBE_POINT); }
    const out = new WayOut({ lon: points[0], lat: points[1], dirX: -Math.sin(turn), dirY: -Math.cos(turn) }, null), end = { own, out: own, offset: 0, outline, rise: 0 };
    // (As built: from its mouth.)
    const [lon, lat] = out.at(own), long = 100 + own, q = Float64Array.from(points);
    for (let k = 0; k < 51; k++) { const [a, b] = at([metresFrom(HERE, { lon, lat })[0] + (long / 50) * k * Math.sin(turn), metresFrom(HERE, { lon, lat })[1] + (long / 50) * k * Math.cos(turn)]); q.set([a, b, (long / 50) * k, 0, 0], k * TUBE_POINT); }
    const tube = { points: q, length: long, ends: [{ type: TUBE_END.PORTAL }, { type: far }] };
    return { tube, section, fit: { ends: [end, far === TUBE_END.PORTAL ? { own: 0, out: 0, offset: 0, outline, rise: 0 } : null], outs: [out, null] }, fitFloor: () => LEVEL + up };
  };
  const mine = tunnel(0, 0), by = (e, n, of) => besideOf(mine, 0, tunnel(e, n, of));
  const got = { on: by(5, -6), its: by(5, 0, { own: 6 }), touching: by(7.4, -6), over: by(5, -6, { up: 1.8 }), further: by(5, -16), later: by(5, -14.5), only: by(5, -1), parts: by(9, -12, { turn: -0.4 }) };
  report('two mouths side by side', near(got.on, 6, 0.3) && near(got.its, 6, 0.3) && got.touching === 0 && got.over === 0 && got.further === 0 && near(got.only, 1, 0.3) && near(got.parts, 7.3, 0.4),
    `the one's as far out as the other's: 6 m ${got.on.toFixed(1)} (its own mouth out ${got.its.toFixed(1)}), 1 m ${got.only.toFixed(1)}; their walls touching ${got.touching}, 1.8 m over it ${got.over}, 16 m on ${got.further}; one crossing it, 12 m out, as far as they share ${got.parts.toFixed(1)} m`);
}

/* ---- ways over a tube by its mouth (fit.js crossingOf) ---- */
{
  const straight = { points: Float64Array.from(Array.from({ length: 21 }, (_, k) => [...at([0, 2 * k]), 2 * k, 0, 0]).flat()), length: 40, ends: [{ type: TUBE_END.PORTAL, lon: HERE.lon, lat: HERE.lat, dirX: 0, dirY: -1 }, { type: TUBE_END.PORTAL }] };
  const way = (pts, half = 3) => { let s = 0; return { half, points: Float64Array.from(pts.flatMap((p, i) => { if (i) s += Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]); return [...at(p), s]; })) }; };
  const over = crossingOf(straight, 0, way([[-20, 8], [20, 8]]), 5), beside = crossingOf(straight, 0, way([[-40, 8], [-7, 8]]), 5), upTo = crossingOf(straight, 0, way([[-40, 8], [-2.5, 8]]), 5), short = crossingOf(straight, 0, way([[-40, 8], [-3.5, 8]]), 5);
  report('ways over a tube', over && near(over.dIn, 11) && near(over.dOut, 5) && near(over.sin, 1) && !beside && upTo && !short,
    `one across it lies over ${over.dOut.toFixed(1)} to ${over.dIn.toFixed(1)} m of it; one ending 7 m beside its middle ${beside ? 'over it too' : 'not'}, 3.5 m ${short ? 'over it too' : 'not'}, 2.5 m (its own half-width off) ${upTo ? 'over it' : 'not'}`);
}

/* ---- the way out of a mouth kept clear (portals.js clearWay) ----
 * From a mouth at HERE, its way straight south, the floor at LEVEL. */
{
  const way = new WayOut({ lon: HERE.lon, lat: HERE.lat, dirX: 0, dirY: -1 }, line([[0, -30]])), floor = { way: [HERE.lon, HERE.lat], height: LEVEL, rise: 0, outX: 0, outY: -1, side: 1.8 };
  const flat = FRONT_AT.map(() => LEVEL), bore = { half: 1.5, offset: 0 }, wide = { half: 5.5, offset: 0, own: 4 }, rows = (c) => Array.from({ length: c.points.length / 5 }, (_, i) => { const [e, n] = metresFrom(HERE, { lon: c.points[5 * i], lat: c.points[5 * i + 1] }); return { e, n, h: c.points[5 * i + 2] - LEVEL, s: c.points[5 * i + 3] }; });
  const [open, ...more] = clearWay(floor, way, flat, bore), P = rows(open), high = (s, list = P) => list.find((q) => near(q.s, s))?.h;
  const rising = rows(clearWay(floor, way, FRONT_AT.map((d) => LEVEL + 0.5 * d), bore)[0]);
  // Another tube's earth 2 m high beside it on the left, 5 m out; and across it, 8 m out.
  const [left] = clearWay(floor, way, flat, bore, [...at([1.9, -1]), LEVEL + 2]), [across] = clearWay(floor, way, flat, bore, [-1, 0, 1].flatMap((e) => [...at([e, -8]), LEVEL + 3]));
  // Earth 7 m high over a tube all along beside it, 4.5 m from its middle: a road 8 m wide in a bore of 11; and right across that road 8 m out.
  const wall = Array.from({ length: 14 }, (_, k) => [...at([4.5, -k]), LEVEL + 7]).flat(), road = clearWay(floor, way, flat, wide, wall), none = clearWay(floor, way, flat, { ...wide, own: 0 }, wall);
  const ended = clearWay(floor, way, flat, wide, [...wall, ...[-1, 0, 1].flatMap((e) => [...at([e, -8]), LEVEL + 3])]).at(-1);
  const short = rows(clearWay(floor, new WayOut({ lon: HERE.lon, lat: HERE.lat, dirX: 0, dirY: -1 }, line([[0, -2]])), flat, bore)[0]);
  report('the way out kept clear', near(P[0].n, 0) && near(P.at(-1).s, 12) && P.every((q) => near(q.e, 0)) && near(high(3), 0.1) && high(8) > 1 && near(high(3, rising), 1.6) &&
    !more.length && left.half < 1.5 && left.half >= 1 && !left.shut && across.shut && rows(across).at(-1).s <= 8 && near(short.at(-1).s, 5) &&
    none.length === 1 && road.length === 2 && road[1].half === 4 && !road[1].shut && near(rows(road[1]).at(-1).s, 12) && rows(road[1]).every((q) => near(q.e, 0)) && ended.shut && rows(ended).at(-1).s <= 8,
    `${P.at(-1).s.toFixed(0)} m on, ${high(3).toFixed(2)} m over the floor 3 m out, ${high(8).toFixed(2)} at 8; where the ground climbs 1 in 2, ${high(3, rising).toFixed(2)} m 3 m out; ` +
    `${(2 * left.half).toFixed(1)} m wide beside another tube's earth, ending ${rows(across).at(-1).s.toFixed(0)} m out before earth 8 m out; a road 8 m wide past earth 7 m high 4.5 m from its middle, ${(2 * road[1].half).toFixed(1)} m wide and ${rows(road[1]).at(-1).s.toFixed(0)} m on; a way known for 2 m, ${short.at(-1).s.toFixed(0)} m on`);
}

/* ---- the way out of a tunnel, as a tile has it (runs.js) ----
 * A street's tunnel 40 m long: out of its south portal its line runs on for 5 m only, then a wider street's, straight on,
 * and a path's off to the side; at the north one it ends at a node with a street turning away and one going on straight. Its
 * line runs 6 m into a niche and back halfway. */
{
  const runs = runsIn([
    { class: 'minor', brunnel: 'tunnel', layer: -1, points: [[0, 0], [0, 20], [6, 20], [0, 20], [0, 40]] },
    { class: 'minor', points: [[0, 0], [0, -5]] }, { class: 'tertiary', points: [[0, -5], [3, -60]] }, { class: 'path', points: [[0, -5], [-40, -8]] },
    { class: 'service', points: [[0, 40], [40, 42]] }, { class: 'service', points: [[0, 40], [2, 80]] },
  ]).filter((r) => !r.implied);
  const [r] = runs, far = (points, i) => metresFrom(HERE, { lon: points.at(i - 1), lat: points.at(i) });
  const e0 = r.ends.find((q) => Math.abs(q.approach ? metresFrom(HERE, { lon: q.approach[0], lat: q.approach[1] })[1] : 99) < 30), e1 = r.ends.find((q) => q !== e0);
  const south = far(e0.approach, -1), north = far(e1.approach, -1), legs = e0.pin.legs, long = (p) => { let l = 0; for (let i = 2; i < p.length; i += 2) l += Math.hypot(...far(p.slice(0, i + 2), -1).map((v, j) => v - far(p.slice(0, i), -1)[j])); return l; };
  report('the way out of a tunnel', runs.length === 1 && south[1] < -30 && Math.abs(south[0]) < 4 && legs.length === 2 && near(legs[1].from, 5, 0.4) && legs[0].line !== legs[1].line && north[1] > 60 && near(long(r.points), 40, 0.5),
    `known on past the line's end, ${(-south[1]).toFixed(0)} m south, along ${legs.length} lines (the second from ${legs[1]?.from.toFixed(1)} m out), and straight on at the other, ${(north[1] - 40).toFixed(0)} m; ` +
    `the tunnel ${long(r.points).toFixed(1)} m long without the niche`);
}

/* ---- bridges resting on the ground (bridges.js pinsFor, pieces.js pinReach) ----
 * A street over a bridge of 40 m in the data, in one piece and in four; its deck 34 m long in the middle of it, 5 m up; then
 * one that reaches 6 m past it at either end. */
{
  const deckOf = (from, to) => ({ near: () => [{ decks: { box: [-180, -90, 180, 90] } }], heightAt: (lon, lat) => { const [e] = metresFrom(HERE, { lon, lat }); return e >= from && e <= to ? LEVEL + 5 : NaN; } });
  const street = (cuts) => tileWith([{ class: 'minor', points: [[-60, 0], [-20, 0]] }, { class: 'minor', brunnel: 'bridge', layer: 1, points: cuts.map((e) => [e, 0]) }, { class: 'minor', points: [[20, 0], [60, 0]] }]);
  const told = (cuts, from, to) => {
    const tile = street(cuts), { pins, gaps } = pinsFor(tile, bridgeRuns(tile), deckOf(from, to), kinds), reach = pinReach(tile, pins);
    const banks = [...(gaps?.values() ?? [])].flatMap((g) => Array.from({ length: g.length / 2 }, (_, i) => [g[2 * i], g[2 * i + 1]])).sort((a, b) => a[0] - b[0]).reduce((list, g) => { if (list.length && g[0] - list.at(-1)[1] < 0.01) list.at(-1)[1] = g[1]; else list.push([...g]); return list; }, []);
    return { banks, pins: Array.from({ length: pins.length / PIN_FLOATS }, (_, i) => ({ s: pins[i * PIN_FLOATS + 2], h: pins[i * PIN_FLOATS + 3] - LEVEL, from: reach[2 * i], to: reach[2 * i + 1] })).sort((a, b) => a.s - b.s) };
  };
  const one = told([-20, 20], -17, 17), four = told([-20, -10, 0, 10, 20], -17, 17), over = told([-20, 20], -26, 26);
  const twoBanks = ({ banks, pins }) => banks.length === 2 && banks.every(([a, b]) => near(b - a, 3, 1.1)) && near(banks[1][0] - banks[0][1], 34, 1.1) && pins.length === 2 && pins.every((q) => near(q.h, 5 - PIN_BELOW));
  // (Each pin has a say over the ground at its own end alone.)
  const ownGround = ({ pins: [a, b] }, by) => near(a.from, 0) && near(a.to, by, 1.1) && near(b.from, 120 - by, 1.1) && near(b.to, 120, 0.5);
  report('bridges resting on the ground', twoBanks(one) && twoBanks(four) && !over.banks.length && ownGround(one, 43) && ownGround(four, 43) && ownGround(over, 40),
    `banks ${one.banks.map(([a, b]) => (b - a).toFixed(1)).join(' and ')} m long, ${(one.banks[1][0] - one.banks[0][1]).toFixed(1)} m of deck between them; in four pieces ${four.banks.map(([a, b]) => (b - a).toFixed(1)).join(' and ')} m; ` +
    `a deck longer than the bridge none; its lower end's pin has a say over metres ${one.pins[0].from.toFixed(0)} to ${one.pins[0].to.toFixed(0)} of the street, its upper end's ${one.pins[1].from.toFixed(0)} to ${one.pins[1].to.toFixed(0)}`);
}

/* ---- answers that come late, fail or change; tiles that go and come back ---- */
{
  // A passage and a side way of it, both small streets on the map, for walking by the landscape model.
  const { runs: [passage, side], ground: hill } = place([['minor', [[0, 0], [0, 60], [0, 120]], [0, 0]], ['minor', [[0, 60], [30, 60]], [null, 2.5]]], 6);
  const model = { closed: {}, identify: 'https://model.test/identify', layer: '', field: '', limit: 200, reach: 600 }, asked = new Set();
  let there = true, code = 6, fail = 0;
  const jobs = (type, job) => (type === 'tunnel-way' ? async ({ tunnels }) => {
    if (!there) throw new Error('out');
    for (const { key } of tunnels) asked.add(key);
    return { along: tunnels.map(() => [{ code, closed: true, metres: 60 }]), bytes: 0 };
  } : type === 'tunnel-mesh' ? (...given) => { if (fail > 0) { fail--; throw new Error('out of memory'); } return job(...given); } : job);
  const stageOf = (runs) => { const stage = new Stage(new Land(hill), { jobs, model }); stage.add('a', runs); return stage; };
  // (What it warns of is what is tried here.)
  const warn = console.warn;
  console.warn = () => {};
  const all = stageOf([passage, side]);
  await all.settle();
  const said = all.said;
  // The model out at first: they are taken for streets; then it answers.
  there = false;
  const late = stageOf([passage, side]);
  await late.settle(); await late.settle(5000);
  const guessed = late.said;
  there = true;
  for (let i = 0; i < 3; i++) await late.settle(61000);
  report('the landscape model out, then back', said.split('; ').length === 2 && said.startsWith('passage') && guessed.startsWith('minor') && late.said === said, `${said}; while it is out ${guessed.split(' 1|')[0]}; then ${late.said === said ? 'the same as with it there' : late.said}`);
  fail = 1;
  const failed = stageOf([passage, side]);
  await failed.settle();
  const missing = failed.records.filter((r) => !r.mesh).length;
  await failed.settle(6000);
  report('... a mesh that failed once', missing === 1 && failed.said === said, `${missing} of ${failed.records.length} not drawn at first, then ${failed.said === said ? 'all as they are to be' : failed.said}`);

  // The tile the passage goes on in comes later, goes, and comes back: the side way opens into the passage there is, as if
  // all had been there at once.
  const first = run('minor', [[0, 0], [0, 80]], [passage.ends[0], atEdge]), rest = run('minor', [[0, 80], [0, 120]], [atEdge, passage.ends[1]]);
  const whole = stageOf([first, rest, side]), parted = stageOf([first, side]), into = (stage) => stage.records.flatMap((r) => [...r.joins?.values() ?? []]).filter((j) => stage.set.records.get(j.into.tube.key) === j.into).length;
  await whole.settle();
  await parted.settle();
  const joints = [into(parted)], same = [];
  for (let i = 0; i < 2; i++) {
    parted.add('b', [rest]); await parted.settle(); await parted.settle(20000);
    joints.push(into(parted)); same.push(parted.said === whole.said);
    parted.remove('b'); await parted.settle(); await parted.settle(20000);
    joints.push(into(parted));
  }
  report('... a tile that comes, goes and comes back', joints.every((n) => n === 1) && same.every(Boolean) && whole.said === said, `joints ${joints.join(', ')}; ${same.filter(Boolean).length} of 2 times as with all there at once`);

  // A station's passage whose stairs were taken for 2 m wide by the guess, and are 3.5 m by the model: as wide as if it had
  // been there; and two ways up from it to one place, each asked about by a name of its own.
  const tracks = [15, 20, 40, 45].map((n) => { const [lon, lat] = at([0, n]); return { lon, lat, kind: 'rail', family: 2, reach: 3.2, along: line([-20, -17, -14, -11, -8, 8, 11, 14, 17, 20].map((e) => [e, n])) }; });
  const steps = (from, to) => portal([from, to], { grade: 1 }), up = (n, to) => ({ at: n, points: line([to]), kinds: [{ id: 'steps', to: Infinity }], stop: 'junction' });
  const station = run('footway', [[-6, 0], [-6, 8], [0, 12], [0, 60]], [steps([-6, 0], [0, -12]), steps([0, 60], [0, 72])], { meets: [up(0, [0, -12]), up(3, [0, 72])], crossed: tracks });
  const arm = run('footway', [[6, 0], [6, 8], [0, 12]], [steps([6, 0], [0, -12]), node], { meets: [up(0, [0, -12])] });
  code = 5;
  asked.clear();
  const stations = [];
  for (const out of [false, true]) {
    there = !out;
    const stage = new Stage(new Land(() => 0), { jobs, model });
    stage.add('a', [station, arm]);
    await stage.settle();
    if (out) { await stage.settle(5000); there = true; for (let i = 0; i < 3; i++) await stage.settle(61000); }
    stations.push(stage.said);
  }
  console.warn = warn;
  const ways = [...asked].filter((key) => key.startsWith('w|steps')).length;
  report("... a station's passage", stations[0].includes('4.20 m wide') && stations[0] === stations[1] && ways === 3, `${stations[0]}; the model back ${stations[0] === stations[1] ? 'the same' : `then ${stations[1]}`}; ${ways} ways up asked about`);
}

/* ---- small rules ---- */
{
  // A tunnel's line that only runs out and back along itself is none; one that runs on past a point and back to it loses that.
  const mapped = (points) => ({ class: 'path', subclass: 'steps', brunnel: 'tunnel', layer: -1, points });
  const lost = runsIn([mapped([[0, 0], [0, 20], [0, 0]])]), kept = runsIn([mapped([[0, 0], [0, 20], [0, 24], [0, 20], [15, 20]])]), long = kept.map((r) => r.points.length / 2);
  report('a line that runs out and back', lost.length === 0 && `${long}` === '3', `${lost.length} tunnels; one with a spur of 4 m ${long} points, without it`);
  // By the tile's east edge: a tunnel's mouth 5 m past it, in the strip the tile beyond has too, is told apart, for the
  // ground alone; steps up out of a mouth 5 m before it are followed on over it.
  const edge = (1 - TILE.here[0]) * tileMetres(TILE.z, TILE.y), beyond = [], way = (points, more = {}) => ({ class: 'path', subclass: 'steps', layer: 0, points: points.map(([e, n]) => [edge + e, n]), ...more });
  const under = { brunnel: 'tunnel', layer: -1 }, own = runsIn([way([[5, 0], [30, 0]], under), way([[-20, 0], [5, 0]]), way([[-40, 60], [-5, 60]], under), way([[-5, 60], [10, 60]])], beyond);
  const portalOf = (r) => { const end = r.ends.findIndex(({ type }) => type === END.PORTAL), p = r.points, k = end ? p.length - 2 : 0; return end < 0 ? NaN : metresFrom(HERE, { lon: p[k], lat: p[k + 1] })[0] - edge; };
  const steps = own[0]?.meets.at(-1), reach = steps ? metresFrom(HERE, { lon: steps.points.at(-2), lat: steps.points.at(-1) })[0] - edge : NaN;
  report("by a road tile's edge", own.length === 1 && beyond.length === 1 && near(portalOf(own[0]), -5, 0.5) && near(portalOf(beyond[0]), 5, 0.5) && near(reach, 10, 0.5),
    `${own.length} tunnel of its own, ${beyond.length} with its mouth ${portalOf(beyond[0] ?? own[0]).toFixed(1)} m past it told apart; steps out of a mouth followed to ${reach.toFixed(1)} m past it`);
  // Two tunnels side by side, as near as two can be, a name each wherever they lie.
  const pairs = Array.from({ length: 300 }, (_, i) => { const e0 = 0.4 * (i % 20); return [e0, e0 + 6.5 + 0.1 * Math.floor(i / 20)].map((e) => run('footway', [[e, 0], [e, 60]], [portal([[e, 0], [e, -30]]), portal([[e, 60], [e, 90]])])); });
  const twins = pairs.map((p) => tubesFrom(p, priority)).filter((t) => t.length === 2), same = twins.filter(([a, b]) => a.key === b.key).length;
  report('tunnels side by side have a name each', twins.length > 200 && same === 0, `${twins.length} pairs, 6.5 to 8 m apart, ${same} with one name`);
  // How steeply a tunnel joined to others may climb (junctions.js gradeLimit).
  const limits = [['tram', 0.08], ['transit_other', 0.12], ['narrow_gauge', 0.07], ['narrow', 0.07], ['minor', kindOf.get('minor').grade], ['footway', kindOf.get('footway').grade], ['rail', 0.028], ['rack', Infinity], ['funicular', Infinity]].filter(([id]) => kindOf.has(id));
  const got = limits.map(([id]) => gradeLimit(kindOf.get(id), null));
  report("how steeply a joined tunnel's floor may climb", limits.length >= 8 && limits.every(([, want], i) => got[i] === want), limits.map(([id], i) => `${id} ${got[i] === Infinity ? 'any' : `${(100 * got[i]).toFixed(1)} %`}`).join(', '));
  // Every field the road tiles' pins are made from tells a portal's floor from another (portals.js floorKey).
  const line = { points: [HERE.lon, HERE.lat, LEVEL, 0, 1], half: 1, mouth: false, clear: true, shut: false };
  const floor = { lon: HERE.lon, lat: HERE.lat, mapX: 0, mapY: 1, implied: false, way: [HERE.lon, HERE.lat], height: LEVEL, rise: 0, outX: 0, outY: 1, over: [{ lon: HERE.lon, lat: HERE.lat, hold: 5, z: LEVEL }], side: 1, fill: [line] };
  const others = [{ lon: 9 }, { lat: 47 }, { mapX: 1 }, { mapY: 0 }, { implied: true }, { way: [HERE.lon, HERE.lat, 9, 47] }, { height: 501 }, { rise: 0.1 }, { outX: 1 }, { outY: 0 }, { over: null }, { over: [{ ...floor.over[0], z: 501 }] },
    { over: [{ ...floor.over[0], hold: 6 }] }, { side: 2 }, { fill: null }, { fill: [{ ...line, half: 2 }] }, { fill: [{ ...line, shut: true }] }, { fill: [{ ...line, mouth: true }] }, { fill: [{ ...line, points: [HERE.lon, HERE.lat, 501, 0, 1] }] },
    { fill: [{ ...line, clear: false }] }];
  const keys = new Set([floor, ...others.map((o) => ({ ...floor, ...o }))].map(floorKey));
  report("a portal's floor told from another", keys.size === others.length + 1, `${keys.size - 1} of ${others.length} changes noticed`);
  // ... and the ground is cut again when what is laid there changes, be it only how wide or how square at its end.
  const strip = { points: [...at([0, -1]), LEVEL, 0, 0.1, ...at([0, -9]), LEVEL + 1, 8, 0.1], half: 3, mouth: true, clear: true, shut: false };
  const { z, x, y } = TILE, cutBy = (fill) => portalPinsFor([], [{ ...floor, fill: [fill] }], { z, x, y, extent: EXTENT, mpu: tileMetres(z, y) / EXTENT }).sig;
  const laid = [strip, { ...strip, half: 2.55 }, { ...strip, shut: true }, { ...strip, mouth: false }].map(cutBy);
  report('... and what is laid in front of it', new Set(laid).size === laid.length && cutBy({ ...strip }) === laid[0], `${new Set(laid).size - 1} of ${laid.length - 1} changes noticed`);
}

/* ---- the line a tube is built along (line.js) ----
 * A way that turns by 60 degrees at a point: rounded as tightly as its inner wall allows, its ends where they were. */
{
  const TURN = Math.PI / 3, raw = [], long = 20, step = 0.5, half = 1.5;
  for (let s = -long; s <= long; s += step) raw.push(...at(s < 0 ? [0, s] : [s * Math.sin(TURN), s * Math.cos(TURN)]), s + long, 0, 0);
  const spine = builtLine(Float64Array.from(raw), { half }, true), place = (s) => { const [lon, lat] = middleAt(spine, s); return metresFrom(HERE, { lon, lat }); };
  /* Metres from either leg of the way. */
  const legOff = ([e, n]) => Math.min(n < 0 ? Math.abs(e) : Math.hypot(e, n), e * Math.sin(TURN) + n * Math.cos(TURN) > 0 ? Math.abs(e * Math.cos(TURN) - n * Math.sin(TURN)) : Math.hypot(e, n));
  let turn = 0, off = 0;
  for (let s = step; s < 2 * long; s += step) {
    const [a, b, c] = [s - step, s, s + step].map(place), h = Math.atan2(c[0] - b[0], c[1] - b[1]) - Math.atan2(b[0] - a[0], b[1] - a[1]);
    turn = Math.max(turn, Math.abs(h));
    off = Math.max(off, legOff(b));
  }
  const ends = [[0, [0, -long]], [2 * long, [long * Math.sin(TURN), long * Math.cos(TURN)]]].map(([s, [e, n]]) => Math.hypot(place(s)[0] - e, place(s)[1] - n));
  report('a tube round a corner', turn < step / half && off < 0.5 && Math.max(...ends) < 0.01,
    `round ${(step / turn).toFixed(2)} m at the tightest (its walls lie ${half} m off its middle), at most ${off.toFixed(2)} m off its way; its ends stay to ${(1000 * Math.max(...ends)).toFixed(0)} mm`);
}

console.log(failures ? `${failures} FAILED` : 'all passed');
process.exit(failures ? 1 : 0);
