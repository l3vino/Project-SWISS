/* ways.js — what a small way's tunnel is for: walking or driving (5.22b).
 *
 * His words (2026-12-22): "look at the data and distinguish from pedestrian
 * tunnels, cars tunnel and train tunnels"; "the tunnel in the lugano station
 * is not a road one". The vector tiles do not say it: base.vt gives a
 * passage under a station or a street the class of any small street (minor),
 * and up to 5.22a each was drawn as a road tunnel 8.4 m wide, with lanes and
 * kerbs. The national landscape model does: a way closed to general traffic,
 * or no wider than a path, is for walking, as steps and footways are; any
 * other a road. Of the 230 tunnels of small streets in 63 tiles of towns and
 * valleys (Zürich, Bern, Basel, Luzern, Lausanne, Olten, Ticino, Valais) 166
 * are walking passages (126 of them ways 2 m wide, 27 of 3 m, 13 of 4 to 6 m)
 * and 64 roads (3 to 6 m), each beside one road of the model all along but for
 * two. Either is as wide as its class.
 *
 * Cars drive through a wider way closed to general traffic all the same, a
 * power station's or a dam's, where its tunnel is long and runs through open
 * country (5.22c). In 35 places 28 tunnels of such ways are 100 m or longer:
 * 24 lie under a town or a railway, and 4 in the mountains, up to 5.22b tiled
 * passages all of them. And a walking tunnel is a station's or a street's
 * passage in a town, out in the country a path's. A street with a footpath
 * beside it in one bore is a road: every way in a bore is asked about
 * (waysIn).
 *
 * The model is asked along the ways' lines (WayAnswers, 'tunnel-way',
 * workers/jobs/tunnels.js; formats/road-widths.js roadsAlong), once a tunnel
 * and kept between sessions. While it does not answer, a tunnel that steps
 * or a path run into without a break is a walking one.
 */

import { VIEW, hostOf } from '../../core/scheduler.js';
import { TUBE_POINT, LINE_FLOATS, LINE_MOST } from './groups.js';

/* A way no wider than this (metres: the model's "2 m Weg", 1.81 to 2.80 m) is for walking. */
const WALK_WIDTH = 2.5;
/* A closed way wider than that is driven where its tunnel is LONG metres or longer and less than BUILT of it lies under a
 * built-up place (its `town`: runs.js); a walking tunnel with less of it is a path's. */
const LONG = 100, BUILT = 0.2;
/* A way beside a bore's spine counts where it runs along this much of the bore. */
const BESIDE = 0.5;
/* A tunnel's line is asked along in stretches of ASK_LONG metres, at most ASK_PARTS of them evenly over it, with a point
 * every ASK_STEP metres. */
const ASK_LONG = 60, ASK_PARTS = 3;
export const ASK_STEP = 4;
/* The lines asked along in one call, those of the asker nearest the camera first, ASK_MOST at most that lie within
 * ASK_SPAN metres of it, the call at most ASK_TIMEOUT_MS long. One that fails is made again ASK_AGAIN_MS later; after
 * ASK_TRIES in a row, or of one line, there is no answer for now, and it is asked again every ASK_REST_MS (as
 * core/scheduler.js rests a service that fails). */
const ASK_MOST = 12, ASK_SPAN = 400, ASK_TRIES = 2, ASK_AGAIN_MS = 4000, ASK_REST_MS = 60000, ASK_TIMEOUT_MS = 12000;
/* The kinds (the transport schema's ids) that are walking ways whatever they are in; how steeply a passage's floor may
 * climb, by stairs. */
const ON_FOOT = new Set(['steps', 'footway', 'path', 'trail', 'cycleway']), STAIRS = 0.6;

/** What the landscape model has along lines, each known by a name: asked for once, a few near each other in a call. */
export class WayAnswers {
  /** @param stats  where the counts go (wayBytes, failed) */
  constructor(stats) {
    this.source = null;         // the road tiles' source, once there is one: { widths (the model's service), schema }
    this.answers = new Map();   // name → the metres along it by class (roadsAlong)
    this.wanted = new Map();    // name → { key, lines, busy, fails, againAt } of those still to be answered
    this.fails = 0;             // the calls in a row that failed, and until when none is made after them
    this.againAt = 0;
    this.stats = stats;
  }

  /**
   * What the model has along a line, or undefined while it is not known: it is then put among `who.asks`, to be asked for
   * (run). null: no answer for now (it is asked for again now and then), or there is no model to ask.
   * @param key    the line's name
   * @param lines  () => its stretches [[[lon, lat], …], …]
   * @param who    who asks ({ asks }), or null: nobody does yet
   */
  along(key, lines, who) {
    if (!this.source?.widths?.closed) return null;
    const got = this.answers.get(key);
    if (got || !who) return got;
    let a = this.wanted.get(key);
    if (!a) this.wanted.set(key, (a = { key, lines: lines(), busy: false, fails: 0, againAt: 0 }));
    if (!a.busy && performance.now() >= Math.max(a.againAt, this.againAt)) who.asks.push(a);
    return Math.max(a.fails, this.fails) >= ASK_TRIES ? null : undefined;
  }

  /** Whether the service can be asked now through `client`. */
  ready(client) {
    return client.canRun(hostOf(this.source.widths.identify));
  }

  /** Asks for the first of those `who.asks` has, and those of the others (`waiting`) near it, in one call. */
  async run(who, waiting, client) {
    const { widths: spec, schema } = this.source, [lon, lat] = who.asks[0].lines[0][0], m = 111320 * Math.cos((lat * Math.PI) / 180);
    const near = ({ lines: [[p]] }) => Math.hypot((p[0] - lon) * m, (p[1] - lat) * 111132) <= ASK_SPAN;
    const list = [...new Set([who, ...waiting].flatMap((q) => q.asks ?? []))].filter(near).slice(0, ASK_MOST);
    for (const a of list) a.busy = true;
    for (const q of [who, ...waiting]) if (q.asks) q.asks = q.asks.filter((a) => !a.busy);
    try {
      const got = await client.run('tunnel-way', { tunnels: list.map(({ key, lines }) => ({ key, lines })), spec, classes: schema.widthClasses.objektart },
        { cls: VIEW, cost: 1, host: hostOf(spec.identify), timeout: ASK_TIMEOUT_MS });
      list.forEach((a, i) => { this.answers.set(a.key, got.along[i]); this.wanted.delete(a.key); });
      this.fails = 0;
      this.stats.wayBytes = (this.stats.wayBytes ?? 0) + got.bytes;
    } catch (err) {
      if (err.name === 'AbortError') return;
      const after = (q) => { q.againAt = performance.now() + (++q.fails < ASK_TRIES ? ASK_AGAIN_MS : ASK_REST_MS); };
      after(this);
      list.forEach(after);
      if (this.fails >= ASK_TRIES || list.some((a) => a.fails >= ASK_TRIES)) { this.stats.failed++; console.warn(`[tunnels] what they are for: ${err.message}`); }
    } finally {
      for (const a of list) a.busy = false;
    }
  }
}

/** The ways in a tube's bore to ask about: its spine first, then each beside it along BESIDE of it ([{ key (its name),
 *  lines: () => its stretches (wayLines) }]). */
export function waysIn(tube) {
  const { lines, points } = tube, n = points.length / TUBE_POINT, out = [{ key: tube.key, lines: () => wayLines(tube) }];
  for (let j = 1; lines && j < LINE_MOST; j++) {
    let runs = 0, across = 0;
    for (let k = 0; k < n; k++) { const a = lines[k * LINE_FLOATS + 1 + j]; if (Number.isFinite(a)) { runs++; across += a; } }
    if (runs >= BESIDE * n) out.push({ key: `${tube.key}@${(across / runs).toFixed(1)}`, lines: () => wayLines(tube, j) });
  }
  return out;
}

/** The stretches to ask along of way `j` in a tube's bore (0 its spine, else its place among the tube's `lines`):
 *  [[[lon, lat], …], …]. */
export function wayLines(tube, j = 0) {
  const p = tube.points, n = p.length / TUBE_POINT, whole = tube.length <= ASK_PARTS * ASK_LONG, out = [];
  for (let i = 0; i < (whole ? 1 : ASK_PARTS); i++) {
    const s0 = whole ? 0 : ((i + 0.5) * tube.length) / ASK_PARTS - ASK_LONG / 2, s1 = whole ? tube.length : s0 + ASK_LONG;
    let line = [], next = s0;
    const close = () => { if (line.length > 1) out.push(line); line = []; };
    for (let k = 0; k < n; k++) {
      const s = p[k * TUBE_POINT + 2], last = k === n - 1 || p[(k + 1) * TUBE_POINT + 2] > s1;
      if (s < next && !(last && line.length)) continue;
      const at = wayAt(tube, j, k);
      if (at) line.push(at); else close();
      next = s + ASK_STEP;
      if (last) break;
    }
    close();
  }
  return out;
}

/* Way j of a tube's bore at its sample k: [lon, lat], or null where it does not run there. */
function wayAt(tube, j, k) {
  const p = tube.points, o = k * TUBE_POINT;
  if (!j) return [p[o], p[o + 1]];
  const across = tube.lines[k * LINE_FLOATS + 1 + j], a = Math.max(0, o - TUBE_POINT), b = Math.min(p.length - TUBE_POINT, o + TUBE_POINT);
  if (!Number.isFinite(across)) return null;
  const m = 111320 * Math.cos((p[o + 1] * Math.PI) / 180), dx = (p[b] - p[a]) * m, dy = (p[b + 1] - p[a + 1]) * 111132, l = Math.hypot(dx, dy) || 1;
  return [p[o] + ((dy / l) * across) / m, p[o + 1] - ((dx / l) * across) / 111132];
}

/**
 * A tunnel's kind by what the model has along the ways in it: for walking, a town's passage (`id: 'passage'`) or a path's
 * ('path'), or its own; as wide as the widest of the ways that make it so (`exact`), each as wide as most of that part of
 * it is. Cars drive through it where they do on its own line, or on one beside it.
 * @param kind   its kind from the schema's tables
 * @param ways   per way in it (waysIn) the metres of it by class ([{ code, closed, metres }], roadsAlong), or null where the
 *               model did not answer
 * @param tunnel { length (metres), town (runs.js), kinds (the ids of the kinds its line runs through) }
 * @param widths the schema's width classes, metres by their number
 */
export function wayOf(kind, ways, { length, town = 0, kinds = [] }, widths) {
  const country = town < BUILT, onFoot = (a) => widths[a.code] <= WALK_WIDTH || (a.closed && !(country && length >= LONG));
  const metres = (list) => list.reduce((sum, a) => sum + a.metres, 0), most = (list) => list.reduce((best, a) => (best?.metres >= a.metres ? best : a), null);
  const known = ways.filter((along) => along?.length).map((along) => {
    const feet = along.filter(onFoot), wheels = along.filter((a) => !onFoot(a));
    return { walked: metres(feet) >= metres(wheels), feet: most(feet), wheels: most(wheels) };
  });
  const walks = ON_FOOT.has(kind.id) || (known.length ? known.every((w) => w.walked) : kinds.some((id) => ON_FOOT.has(id)));
  const by = known.map((w) => (walks ? w.feet : w.walked ? null : w.wheels)).filter(Boolean).map((a) => widths[a.code]);
  return { ...kind, ...(by.length ? { width: Math.max(...by), exact: true } : null), ...(walks ? { id: country ? 'path' : 'passage', grade: STAIRS } : null) };
}
