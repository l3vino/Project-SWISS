/* passages.js — walking passages whose ways up the ground does not show (5.22c).
 *
 * His words (2026-12-22): "verify the underpassages in Lugano... the lugano
 * station too"; "make it so the algorithms work in general, don't code for
 * specific locations". A passage under a station or a street lies a storey
 * under the ground it starts from. The map has it as a tunnel, and its open
 * stairs and ramps as ways of their own that run from the tunnel's end up to
 * a platform, a pavement or a square; the elevation model has none of it: the
 * ground is level over the stairs (bare earth, small openings filled in). Up
 * to 5.22b a portal's floor was the ground in front of it, so such a passage
 * lay at the platforms' own height: with no room under the tracks it was left
 * out (the main passage under Lugano's station and both its ramps), or stood
 * as a grey box on the ground.
 *
 * What the map does say: which small ways' tunnels hang together (a network,
 * two that an open way leads from one to the other among them); where each open
 * way that begins at them ends or meets another (runs.js `meets`); and what
 * crosses over them (`crossed`: ways that cross without a common point are not
 * on one level). So:
 *   sunk     a way out is sunk where the ground over the tunnel is no higher
 *            than the way in front: no hillside it goes into;
 *   needed   tunnels that hang together with a sunk way out go down where
 *            something passes over them with no room under it at the height
 *            they start from, or where they do run under the ground elsewhere
 *            (what is left is a passage through a building or under a bridge,
 *            at the street's height);
 *   tops     the ways up from a sunk way out reach the ground at the far end
 *            of their steps, or where they end or meet another way; the way out
 *            itself is up where the stairs are the tunnel's own, a way runs on
 *            past it, the open steps climb on from there over the ground, or no
 *            way there is long enough for stairs; a stair that just ends in the
 *            tunnel by a track comes up on its platform; an end nothing leads on
 *            from is closed (a cellar, a lift);
 *   floors   from the tops and the hillside portals, whose heights the ground
 *            gives, down to deep enough under the ground and the tracks, as
 *            gently as each piece's kind climbs: stairs take the height,
 *            passages and ramps stay near level (a string pulled from top to
 *            top under what lies over it). Where that is steeper than stairs
 *            can be the map does not fit the ground: its portals' heights hold.
 *
 * Pure (no fetching, no state of the app): the tunnels' thread reads the
 * ground at `probe` and asks (passage-set.js), and so do the tests.
 */

import { END, CROSSED_AT } from './runs.js';
import { alongApproach, floorInFront, FRONT_AT } from './fronts.js';

/* Metres between the places a network's floor is found at, and either side of its line its ground is read at too. */
const STEP = 1, BESIDE = 1.5;
/* A way out is sunk where the ground over the tunnel within OVER_REACH metres in stands less than OVER_LEAST over the way
 * in front: no room for a passage by the portal's height, dug a little deeper as it may be (fit.js DIP_WALK). */
const OVER_REACH = 16, OVER_LEAST = 2.0;
/* Metres under the ground a passage's floor needs at the least: head height and the slab over it. */
const ROOM_LEAST = 2.6;
/* Metres the ground where a way crosses over lies under that way's own line 8 to 20 m to either side: more, and the way
 * is on a bridge the map does not mark, its level theirs. */
const BRIDGED = 1.0;
/* A stair that just ends comes up to a platform where a track is that near, metres. */
const PLATFORM = 15;
/* A way up still going on where runs.js stops following it reaches the ground as soon as it can by steps (rise a metre)
 * or by a ramp, metres along it at most WAY_LONGEST. One shorter than WAY_LEAST is the half of a street the tunnel begins
 * by: its stairs are in the tunnel. */
const BY_STEPS = 0.25, BY_RAMP = 0.1, WAY_LONGEST = 40, WAY_LEAST = 5;
/* Steps whose top stands that many metres over the ground over the tunnel climb on from the way out: an open stair on a
 * slope, as the ground has it. */
const CLIMBS_ON = 1.2;
/* The steepest a passage's stairs climb (17 cm over 30: 0.57), and how often at most the floors are found again with what
 * came out steeper than it may be stiffened. */
const STAIRS = 0.57, LIMITS = 12;
/* The steepest its floors may come out at, a rise a metre: no stair is. */
const STEEPEST = 1.0;
/* Metres under the ground an open stair or ramp of it lies at the least, its top too: not over it as it is drawn. */
export const TOP_UNDER = 0.05;
/* How much stiffer the level place in front of a stair in a passage is than its kind (#landings): where rooms meet, what
 * comes out steeper elsewhere stiffened STIFFER times at most (where no height is to be had, a stair is steeper, no
 * landing slants); at a mere bend, and wherever no stair fits otherwise (solve `firm`). The cosine from which two pieces
 * meeting at a point run on into each other without one, and how far it reaches at most, metres. */
const LEVEL = 1e5, STIFFER = 300, LEVEL_SOFT = 100, ON = 0.64, LANDING_MOST = 8;
/* A hole in the ground over a passage is a stairwell half shown, filled in (fit.js fitPassage), where it is narrower than
 * HOLLOW metres and HOLE deep; a shallower one is the ground's own. */
const HOLLOW = 16, HOLE = 1.25;
/* Metres a hillside portal's floor runs in at most before the ground must have room over it, and metres it must have it on
 * from a place for that to be past the hillside's foot. */
const MOUTH = 30, MOUTH_PAST = 5;
/* Metres an end's points lie apart at most in two tiles that share it. */
const CUT_APART = 2;
/* The cosine two open ways at a point run straight on past it at. */
const STRAIGHT_ON = -0.9;
/* Turns the places held down by what lies over them are looked for in, at most. */
const HOLDS = 60;
const M_LAT = 111132;

/** The networks of small ways' tunnels: [[run, …], …], runs that share a point, one line across a tile's edge, or an open
 *  way from one to the other. */
export function networksOf(runs) {
  const parent = runs.map((_, i) => i), find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const join = (i, j) => { parent[find(i)] = find(j); };
  const at = new Map(), cuts = [];
  runs.forEach((r, i) => {
    const p = r.points;
    for (let k = 0; k < p.length; k += 2) {
      const key = pointKey(p[k], p[k + 1]);
      if (at.has(key)) join(i, at.get(key)); else at.set(key, i);
    }
    r.ends.forEach((e, side) => { if (e.type === END.CUT) cuts.push({ i, lon: p[side ? p.length - 2 : 0], lat: p[side ? p.length - 1 : 1] }); });
  });
  for (let a = 0; a < cuts.length; a++) for (let b = a + 1; b < cuts.length; b++) if (metresApart(cuts[a], cuts[b]) <= CUT_APART) join(cuts[a].i, cuts[b].i);
  runs.forEach((r, i) => {
    for (const { stop, points: q } of r.meets ?? []) {
      const j = stop === 'tunnel' ? at.get(pointKey(q[q.length - 2], q[q.length - 1])) : undefined;
      if (j !== undefined) join(i, j);
    }
  });
  const nets = new Map();
  runs.forEach((r, i) => { const k = find(i); if (nets.has(k)) nets.get(k).push(r); else nets.set(k, [r]); });
  return [...nets.values()];
}

/** A run's name: its kind and where its ends are. */
export function runKey(run) {
  const p = run.points, a = pointKey(p[0], p[1]), b = pointKey(p[p.length - 2], p[p.length - 1]);
  return `${run.kind}|${a < b ? `${a}|${b}` : `${b}|${a}`}`;
}

/** A network's name: its runs' (the same whatever order they come in). */
export function networkKey(runs) {
  return runs.map(runKey).sort().join(';');
}

/** One network: its tunnels and the open ways that begin at them, as places every STEP metres. */
export class Passage {
  /**
   * @param runs    one of networksOf
   * @param gradeOf (kind's id) => how steeply its ways climb, rise a metre (the transport schema's `grade`)
   */
  constructor(runs, gradeOf) {
    // (In one order however the tiles came in, so what is made of it is the same.)
    runs = [...runs].sort((a, b) => (runKey(a) < runKey(b) ? -1 : 1));
    this.runs = runs;
    this.key = networkKey(runs);
    this.gradeOf = gradeOf;
    const p = runs[0].points;
    this.lon = p[0]; this.lat = p[1];
    this.mLon = 111320 * Math.cos((p[1] * Math.PI) / 180);
    // Its places: metres east and north of (lon, lat), and the way there (for the ground beside).
    this.x = []; this.y = []; this.dx = []; this.dy = [];
    this.byPoint = new Map();
    // Its lines, tunnels and open ways alike: { places: [number, …], at: metres along of each, own: which of them are the
    // line's own points, length }.
    this.tunnels = runs.map((run) => ({ run, ...this.#line(run.points) }));
    this.outs = this.#outs();
    this.dead = [];
    for (const t of this.tunnels) {
      t.run.ends.forEach((e, side) => { if (e.type === END.DEAD) this.dead.push({ tunnel: t, side, place: side ? t.places.at(-1) : t.places[0], track: e.track ?? Infinity }); });
    }
    // Whether a tunnel of it runs on into a tile that is not there.
    this.cut = this.#joinCuts();
    this.crossings = this.tunnels.flatMap((t) => (t.run.crossed ?? []).map((c) => ({ ...c, tunnel: t, place: this.#nearest(t, c) })));
  }

  /** The points its ground is read at: its places, BESIDE left and right of each, in front of its portals, and along what
   *  crosses it. */
  get probe() {
    if (this.lonlat) return this.lonlat;
    const out = [], n = this.x.length, put = (x, y) => out.push(this.lon + x / this.mLon, this.lat + y / M_LAT);
    for (const side of [0, -BESIDE, BESIDE]) for (let i = 0; i < n; i++) put(this.x[i] + side * this.dy[i], this.y[i] - side * this.dx[i]);
    for (const o of this.outs) for (const f of o.fronts) { f.first = out.length / 2; for (const v of f.points) out.push(v); }
    for (const c of this.crossings) { c.first = out.length / 2; for (const v of c.along) out.push(v); }
    return (this.lonlat = Float64Array.from(out));
  }

  /**
   * Whether some of it is a passage with stairs or ramps the ground does not show, by the ground at its probe (heights, NaN
   * where there is none). Only that is it from then on (`tunnels`); the rest of its runs are as any other tunnel.
   */
  needed(heights) {
    this.ground = heights;
    const next = this.#edges(this.tunnels.map((t) => ({ line: t, kinds: t.run.kind }))), digs = new Set(), under = new Set();
    // What hangs together of it without coming out: each such part by itself.
    const part = new Map();
    for (const { places: [i] } of this.tunnels) if (!part.has(i)) for (const j of this.#reach([[i, i]], next, (v) => v, () => false).keys()) part.set(j, i);
    for (const o of this.outs) {
      const fronts = o.fronts.map((f) => floorInFront(heights.subarray(f.first, f.first + FRONT_AT.length), false, f.grade).height).filter(Number.isFinite);
      o.front = fronts.length ? Math.min(...fronts) : heights[o.place];
      o.over = this.#over(o.place, next) - o.front;
      o.sunk = o.over < OVER_LEAST;
      if (o.sunk) digs.add(part.get(o.place));
    }
    for (const d of this.dead) if ((d.top = d.tunnel.run.kind === 'steps' && d.track <= PLATFORM)) digs.add(part.get(d.place));
    if (this.cut || !digs.size) return false;
    // Its floor by its ways out alone, and the room over it: under what crosses it, and anywhere.
    const by = this.#solve(next, new Map(this.outs.filter((o) => Number.isFinite(o.front)).map((o) => [o.place, o.front])), null);
    if (!by) return false;
    for (const c of this.crossings) {
      const side = (k) => median([...heights.subarray(c.first + k * CROSSED_AT.length, c.first + (k + 1) * CROSSED_AT.length)].filter(Number.isFinite));
      const sides = [side(0), side(1)].filter(Number.isFinite), here = heights[c.place];
      c.bridged = sides.length > 0 && sides.reduce((a, b) => a + b, 0) / sides.length - here > BRIDGED;
      c.room = here - by[c.place];
      if (!c.bridged && c.room < ROOM_LEAST) under.add(part.get(c.place));
    }
    for (const t of this.tunnels) if (t.places.some((i) => heights[i] - by[i] >= ROOM_LEAST)) under.add(part.get(t.places[0]));
    this.#keep((i) => digs.has(part.get(i)) && under.has(part.get(i)));
    // (Nothing leads on from it: closed, but for stairs, which come up to a square the map shows no way on.)
    for (const o of this.outs) o.closed = o.sunk && !o.ways.length && !o.through && !this.#stairsAt(o.place);
    return this.tunnels.length > 0 && this.outs.every((o) => Number.isFinite(o.front));
  }

  /* Only the tunnels at the places `has` are it. An open way from one of them to one that is not is a way out like any
   * other. */
  #keep(has) {
    this.tunnels = this.tunnels.filter((t) => has(t.places[0]));
    this.outs = this.outs.filter((o) => has(o.place));
    this.dead = this.dead.filter((d) => has(d.place));
    this.crossings = this.crossings.filter((c) => has(c.place));
    this.links = this.links.filter(([a]) => has(a));
    const both = [];
    for (const b of this.betweens) {
      const [p, q] = b.outs.map((o) => this.outs.includes(o));
      if (p && q) both.push(b); else if (p) b.outs[0].ways.push(b.way); else if (q) b.outs[1].ways.push(this.#turned(b.way));
    }
    this.betweens = both;
    for (const o of this.outs) { o.through = both.some((b) => b.outs.includes(o)); o.past = runsPast(o.ways); }
  }

  /* An open way from its other end. */
  #turned(way) {
    const places = [...way.places].reverse(), n = places.length - 1, at = way.at.map((_, k) => way.length - way.at[n - k]), l = at[1] || 1;
    const kinds = way.kinds.map((k, i) => ({ id: k.id, to: way.length - (i ? way.kinds[i - 1].to : 0) })).reverse();
    return { ...way, places, at, own: way.own.map((k) => n - k).reverse(), kinds,
      dirX: (this.x[places[1]] - this.x[places[0]]) / l, dirY: (this.y[places[1]] - this.y[places[0]]) / l };
  }

  /** Its open ways that may be stairs or ramps up from it, and those between two of its tunnels. */
  get ways() {
    return [...new Set([...this.outs.flatMap((o) => o.ways), ...this.betweens.map((b) => b.way)])];
  }

  /** A line of it as [[lon, lat], …], a point every `step` metres and its last: a way only as far as it may climb. */
  lineOf(line, step) {
    const { places, at } = line, to = line.stop ? climbOf(line).to : Infinity, out = [];
    let next = -Infinity;
    places.forEach((i, k) => {
      const last = k === places.length - 1 || at[k + 1] > to + STEP / 2;
      if (at[k] > to + STEP / 2 || (at[k] < next && !last)) return;
      out.push([this.lon + this.x[i] / this.mLon, this.lat + this.y[i] / M_LAT]);
      next = at[k] + step;
    });
    return out;
  }

  /**
   * Its floors, once it is needed: finds where its ways up reach the ground (`ups`: { out, way, to (its places' count up to
   * the top), top (that place) }, `tops`: the places its stairs come out at) and the floor at each of its places (`floor`,
   * NaN on what is not of it).
   * @param sizeOf  (run or way) => { half, height, slab }: its passage's half-width and head height, the roof over it, metres
   * @param drives  (way) => whether cars drive there: a street, no ramp into a passage
   * @param levelOf (crossing, runs.js `crossed`) => the level of what is laid where it crosses over (a railway's bed), NaN
   *                where none is known: under the ground there, it lies over the passage
   * @param liftAt  (lon, lat) => metres the ground as drawn lies over its probe's at a top there
   * @param firm    whether the places where its rooms meet are level whatever its stairs have to climb
   * @returns whether stairs and ramps can be laid so
   */
  solve(sizeOf, { drives = () => false, levelOf = () => NaN, liftAt = () => 0, firm = true } = {}) {
    const g = this.ground;
    this.ups = []; this.tops = [];
    for (const c of this.crossings) { const level = levelOf(c); c.level = Number.isFinite(level) ? Math.min(level, g[c.place]) : g[c.place]; }
    for (const d of this.dead) if (d.top) this.tops.push(d.place);
    for (const o of this.outs) {
      o.sunk = o.over < OVER_LEAST;   // (afresh: by what its ways were for when it was solved last, it may have been dug)
      if (o.over >= ROOM_LEAST || o.closed) continue;
      const ups = o.ways.filter((w) => !drives(w)).map((w) => { const to = this.#topOf(w, o); return { out: o, way: w, to, top: w.places[to - 1] }; }).filter((u) => u.way.at[u.to - 1] >= WAY_LEAST);
      const steps = (w) => w.kinds.some((k) => k.id === 'steps');
      const byThem = ups.length > 0 && !o.past && !(this.#stairsAt(o.place) && o.ways.some((w) => w.kinds[0].id !== 'steps')) &&
        !ups.some((u) => steps(u.way) && g[u.top] - (o.front + o.over) > CLIMBS_ON);
      // (Where some way out is sunk, one the ground shows most of the way down for is dug the rest too.)
      if (!o.sunk && !byThem) continue;
      o.sunk = true;
      const through = this.betweens.some((b) => b.outs.includes(o) && !drives(b.way));
      if (byThem) { this.ups.push(...ups); this.tops.push(...ups.map((u) => u.top)); } else if (ups.length || !through) this.tops.push(o.place);
    }
    // (An open way between two tunnels lies as deep as they do, unless the ground has them both.)
    this.between = this.betweens.filter((b) => b.outs.some((o) => o.sunk) && !drives(b.way));
    const pieces = [...this.tunnels.map((t) => ({ line: t, kinds: t.run.kind, size: sizeOf(t.run), open: false })),
      ...this.ups.map((u) => ({ line: { places: u.way.places.slice(0, u.to), at: u.way.at.slice(0, u.to), own: u.way.own.filter((k) => k < u.to) }, kinds: u.way.kinds, size: sizeOf(u.way), open: true })),
      ...this.between.map((b) => ({ line: b.way, kinds: b.way.kinds, size: sizeOf(b.way), open: true }))];
    this.topPlaces = this.tops.map((i) => [this.lon + this.x[i] / this.mLon, this.lat + this.y[i] / M_LAT]);
    const tops = new Map(this.tops.map((i, k) => [i, g[i] - TOP_UNDER + liftAt(...this.topPlaces[k])]));
    const next = this.#edges(pieces, this.#landings(pieces, firm)), fixed = new Map(tops);
    for (const o of this.outs) if (!o.sunk) fixed.set(o.place, o.front);
    if (![...fixed.values()].every(Number.isFinite)) return false;
    this.pieces = pieces;
    this.cap = this.#caps(pieces, next, tops);
    this.floor = this.#solve(next, fixed, this.cap, firm ? STIFFER : Infinity);
    return this.floor !== null && this.#steepest(next) <= STEEPEST;
  }

  /* The steepest its floor is, a rise a metre. */
  #steepest(next) {
    let most = 0;
    for (const [i, l] of next) for (const [j, d] of l) if (d > 0.05) most = Math.max(most, Math.abs(this.floor[i] - this.floor[j]) / d);
    return most;
  }

  /* Whether a tunnel of stairs ends at a place. */
  #stairsAt(place) {
    return this.tunnels.some((t) => t.run.kind === 'steps' && (t.places[0] === place || t.places.at(-1) === place));
  }

  /* The ground's room for a passage: the highest its floor may lie at each place. Under the ground by its height and the
   * slab over it (its holes filled in: withoutHoles) and under each way that crosses over by as much, as wide as that
   * is; an open stair or ramp no higher than the ground. A stair from a top (`tops`: place => its floor) runs down as
   * steeply as STAIRS before the ground's holds, and a hillside portal's floor in until the ground has room over it; what
   * crosses over always holds. */
  #caps(pieces, next, tops) {
    const n = this.x.length, g = this.ground, low = new Float64Array(n), room = new Float64Array(n);
    const cap = new Float64Array(n).fill(Infinity), under = new Float64Array(n).fill(Infinity);
    for (let i = 0; i < n; i++) low[i] = Math.min(...[g[i], g[n + i], g[2 * n + i]].filter(Number.isFinite), Infinity);
    for (const c of this.crossings) {
      if (c.bridged || !Number.isFinite(c.level)) continue;
      const t = c.tunnel, k = t.places.indexOf(c.place);
      for (let j = 0; j < t.places.length; j++) if (Math.abs(t.at[j] - t.at[k]) <= c.reach) under[t.places[j]] = Math.min(under[t.places[j]], c.level);
    }
    for (const p of pieces) {
      const { places, at } = p.line, filled = p.open ? null : withoutHoles(places.map((i) => low[i]), at);
      places.forEach((i, k) => {
        room[i] = Math.max(room[i], p.size.height + p.size.slab);
        cap[i] = Math.min(cap[i], g[i] - TOP_UNDER, p.open ? Infinity : filled[k] - p.size.height - p.size.slab);
      });
    }
    // Down from the tops.
    const down = this.#reach([...tops], next, (h, d) => h - STAIRS * d, (a, b) => a > b);
    for (const [i, h] of down) if (h > cap[i]) cap[i] = h;
    // In from the hillsides.
    for (const o of this.outs) {
      if (o.sunk) continue;
      const seen = new Set([o.place]), q = [[o.place, 0, 0]];
      while (q.length) {
        const [i, d, roomy] = q.shift(), has = cap[i] >= o.front;
        if (d > MOUTH || roomy > MOUTH_PAST) continue;
        if (!has) cap[i] = Infinity;
        for (const [j, l] of next.get(i) ?? []) if (!seen.has(j)) { seen.add(j); q.push([j, d + l, has ? roomy + l : 0]); }
      }
    }
    for (let i = 0; i < n; i++) cap[i] = Math.min(cap[i], under[i] - room[i]);
    return cap;
  }

  /* How many of a way's places it takes to its top: to the far end of its last steps; without any, to where it ends or
   * meets another; one still going on as far as its kind needs for the height. Or to where the ground, falling away, has
   * come down to it for good. */
  #topOf(w, o) {
    const g = this.ground, { steps, on, to } = climbOf(w);
    let last = w.at.length - 1;
    while (last > 1 && w.at[last - 1] >= to - 0.5 * STEP) last--;
    // (From as deep as the ground over the tunnel asks for.)
    const deep = o.front + o.over - ROOM_LEAST - 0.6, rise = on ? (steps ? BY_STEPS : BY_RAMP) : Math.max(0, (g[w.places[last]] - deep) / w.at[last]);
    while (last > 1 && g[w.places[last - 1]] <= deep + rise * w.at[last - 1]) last--;
    return last + 1;
  }

  /* The level places where pieces meet other than one running on into the next (a stair starts where the passage's room
   * ends): how much stiffer the stretch between two places is for them. Each way out of such a point is level until it is
   * out of the others' rooms (within), over the ends of its lines too. */
  #landings(pieces, firm) {
    const same = new Map(this.links.map(([a, b]) => [b, a])), node = (i) => same.get(i) ?? i, ways = new Map(), level = new Map();
    for (const { line: { places, at }, size } of pieces) {
      places.forEach((i, k) => {
        for (const n of [k - 1, k + 1]) {
          if (!(n >= 0 && n < places.length)) continue;
          const j = places[n], dx = this.x[j] - this.x[i], dy = this.y[j] - this.y[i], l = Math.hypot(dx, dy) || 1;
          if (!ways.has(node(i))) ways.set(node(i), []);
          ways.get(node(i)).push({ to: node(j), d: Math.max(Math.abs(at[n] - at[k]), 1e-3), x: dx / l, y: dy / l, half: size.half });
        }
      });
    }
    for (const [i, out] of ways) {
      if (out.length < 2 || (out.length === 2 && out[0].x * out[1].x + out[0].y * out[1].y <= -ON)) continue;
      const q = out.map((w) => [i, w, within(out, w)]), stiff = firm && out.length > 2 ? LEVEL : LEVEL_SOFT;
      while (q.length) {
        const [from, w, left] = q.pop(), name = stretch(from, w.to);
        if (left <= 0) continue;
        level.set(name, Math.max(stiff, level.get(name) ?? 0));
        for (const on of ways.get(w.to)) if (on.to !== from) q.push([w.to, on, left - w.d]);
      }
    }
    return (a, b) => level.get(stretch(node(a), node(b))) ?? 1;
  }

  /* What each place is joined to: place => [[place, metres, stiffness, limit], …]. A stiffness is how much a rise costs
   * there: one over its kind's grade squared, more within a landing (`level`: #landings). The limit: the steepest its kind
   * may be. */
  #edges(pieces, level = () => 1) {
    const next = new Map(), put = (a, b, ...e) => { let l = next.get(a); if (!l) next.set(a, (l = [])); l.push([b, ...e]); };
    for (const { line, kinds, open = false } of pieces) {
      const { places, at } = line;
      for (let k = 1; k < places.length; k++) {
        const mid = (at[k] + at[k - 1]) / 2, id = typeof kinds === 'string' ? kinds : (kinds.find((q) => mid <= q.to) ?? kinds.at(-1)).id;
        const grade = Math.max(0.05, this.gradeOf(id)), d = Math.max(at[k] - at[k - 1], 1e-3);
        const w = level(places[k - 1], places[k]) / (grade * grade);
        // (A tunnel's stairs may be anywhere in it, whatever its kind.)
        const limit = open ? Math.min(STAIRS, grade) : STAIRS;
        put(places[k - 1], places[k], d, w, limit); put(places[k], places[k - 1], d, w, limit);
      }
    }
    for (const [a, b, d] of this.links) { put(a, b, d, LEVEL, 1); put(b, a, d, LEVEL, 1); }
    return next;
  }

  /* The floor of least climb with some places' heights given (`fixed`), no higher than `cap` (null: no such): every place
   * the mean of those beside it by their stiffness over their distance, or held down at its cap. What comes out steeper than
   * its limit is stiffened, `stiffer` times at most, and the rest takes more of the height. NaN where nothing given reaches;
   * null if nothing is. */
  #solve(next, fixed, cap, stiffer = Infinity) {
    if (!fixed.size) return null;
    const reached = this.#reach([...fixed], next, (v) => v, () => false), ways = new Map();
    for (const i of reached.keys()) ways.set(i, next.get(i).map(([j, d, w, limit]) => ({ j, d, limit, c: w / d, most: (stiffer * w) / d })));
    let h = null, held = new Map(fixed);
    for (let turn = 0; ; turn++) {
      // The places held at their caps: those that would stand over them, less those that would sink from them.
      for (let k = 0; k < HOLDS; k++) {
        h = balance(ways, held);
        if (!cap) break;
        let changed = false;
        const now = new Map(fixed);
        for (const [i, l] of ways) {
          if (fixed.has(i)) continue;
          const holds = held.has(i) ? l.reduce((sum, e) => sum + e.c * (h.get(e.j) - cap[i]), 0) > 0 : h.get(i) > cap[i] + 1e-6;
          if (holds) now.set(i, cap[i]);
          if (holds !== held.has(i)) changed = true;
        }
        if (!changed) break;
        held = now;
      }
      let over = false;
      if (cap && turn < LIMITS) for (const [i, l] of ways) for (const e of l) {
        const by = Math.abs(h.get(i) - h.get(e.j)) / e.d / e.limit;
        if (by > 1.02 && e.d > 0.05 && e.c < e.most) { e.c = Math.min(e.most, e.c * by * by); over = true; }
      }
      if (!over) break;
    }
    const out = new Float64Array(this.x.length).fill(NaN);
    for (const [i, v] of h) out[i] = v;
    return out;
  }

  /* From some places out along the edges: each place's value, `carry`(value there, metres) from the place before it on the
   * shortest way (or on the one `better` says). */
  #reach(from, next, carry, better) {
    const got = new Map(), far = new Map(), q = [];
    for (const [i, v] of from) if (!got.has(i) || better(v, got.get(i))) { got.set(i, v); far.set(i, 0); q.push(i); }
    for (let k = 0; k < q.length; k++) {
      const i = q[k];
      for (const [j, d] of next.get(i) ?? []) {
        const v = carry(got.get(i), d), f = far.get(i) + d;
        if (got.has(j) && !better(v, got.get(j))) continue;
        got.set(j, v); far.set(j, f); q.push(j);
      }
    }
    return got;
  }

  /* The highest ground over the tunnels within OVER_REACH metres of path from a way out. */
  #over(from, next) {
    const d = new Map([[from, 0]]), q = [from];
    let most = -Infinity;
    for (let k = 0; k < q.length; k++) {
      const i = q[k];
      if (this.ground[i] > most) most = this.ground[i];
      for (const [j, l] of next.get(i) ?? []) {
        const e = d.get(i) + l;
        if (e <= OVER_REACH && !(d.get(j) <= e)) { d.set(j, e); q.push(j); }
      }
    }
    return most;
  }

  /* A line's places, STEP apart at most, its own points among them (the points lines share are one place). */
  #line(points, from = null) {
    const places = [], at = [], own = [];
    let s = 0;
    const add = (x, y, dx, dy, named) => {
      if (named) own.push(places.length);
      const key = named ? placeKey(x, y) : '';
      let i = named ? this.byPoint.get(key) : undefined;
      if (i === undefined) {
        i = this.x.length;
        this.x.push(x); this.y.push(y); this.dx.push(dx); this.dy.push(dy);
        if (named) this.byPoint.set(key, i);
      }
      places.push(i); at.push(s);
    };
    const pts = [];
    if (from !== null) pts.push([this.x[from], this.y[from]]);
    for (let k = 0; k < points.length; k += 2) pts.push(this.#metres(points[k], points[k + 1]));
    for (let k = 0; k + 1 < pts.length; k++) {
      const [ax, ay] = pts[k], [bx, by] = pts[k + 1], l = Math.hypot(bx - ax, by - ay);
      if (!(l > 1e-6)) continue;
      const dx = (bx - ax) / l, dy = (by - ay) / l, parts = Math.max(1, Math.ceil(l / STEP - 1e-6));
      if (!places.length) add(ax, ay, dx, dy, true);
      for (let j = 1; j <= parts; j++) { s += l / parts; add(ax + (dx * l * j) / parts, ay + (dy * l * j) / parts, dx, dy, j === parts); }
    }
    return { places, at, own, length: s };
  }

  #metres(lon, lat) {
    return [(lon - this.lon) * this.mLon, (lat - this.lat) * M_LAT];
  }

  /* The points of it open ways begin at: { place, ways: [{ places, at, length, kinds, stop, dirX, dirY }], fronts (the
   * ground in front of the portals there), past (whether a level way runs straight on past it), through (whether one leads
   * to another of its tunnels: `betweens`: [{ way, outs: [the two] }]) }. */
  #outs() {
    const byPlace = new Map(), inside = new Set(this.tunnels.flatMap((t) => t.places)), between = new Map();
    const outAt = (place) => { let o = byPlace.get(place); if (!o) byPlace.set(place, (o = { place, ways: [], fronts: [], past: false, through: false })); return o; };
    for (const t of this.tunnels) {
      const p = t.run.points, placeOf = (k) => this.byPoint.get(placeKey(...this.#metres(p[2 * k], p[2 * k + 1])));
      for (const m of t.run.meets ?? []) {
        const o = outAt(placeOf(m.at)), line = this.#line(m.points, o.place);
        // (Once, whichever of the tunnels there tells of it.)
        if (!line.length || o.ways.some((w) => w.places.at(-1) === line.places.at(-1) && w.places.length === line.places.length)) continue;
        const a = line.places[0], b = line.places[1], z = line.places.at(-1), l = Math.hypot(this.x[b] - this.x[a], this.y[b] - this.y[a]);
        const way = { ...line, kinds: m.kinds, stop: m.stop, dirX: (this.x[b] - this.x[a]) / l, dirY: (this.y[b] - this.y[a]) / l };
        if (m.stop !== 'tunnel' || !inside.has(z) || z === a) { o.ways.push(way); continue; }
        const name = `${Math.min(a, z)}|${Math.max(a, z)}|${way.places.length}`;
        if (!between.has(name)) between.set(name, { way, outs: [o, outAt(z)] });
        o.through = outAt(z).through = true;
      }
      t.run.ends.forEach((e, side) => {
        if (e.type !== END.PORTAL) return;
        const n = p.length / 2, k = side ? n - 1 : 0, j = side ? n - 2 : 1;
        const dx = (p[2 * k] - p[2 * j]) * this.mLon, dy = (p[2 * k + 1] - p[2 * j + 1]) * M_LAT, l = Math.hypot(dx, dy) || 1;
        outAt(placeOf(k)).fronts.push({ tunnel: t, side, grade: e.grade ?? 0, points: alongApproach({ lon: p[2 * k], lat: p[2 * k + 1], dirX: dx / l, dirY: dy / l }, e.approach) });
      });
    }
    for (const o of byPlace.values()) o.past = runsPast(o.ways);
    this.betweens = [...between.values()];
    return [...byPlace.values()];
  }

  /* Its tunnels' ends on a tile's edge, each joined to the one that goes on from it; whether one has none. */
  #joinCuts() {
    const cuts = [];
    for (const t of this.tunnels) t.run.ends.forEach((e, side) => { if (e.type === END.CUT) cuts.push(side ? t.places.at(-1) : t.places[0]); });
    this.links = [];
    const left = new Set(cuts.keys());
    for (const i of cuts.keys()) {
      if (!left.has(i)) continue;
      for (const j of left) {
        const d = Math.hypot(this.x[cuts[i]] - this.x[cuts[j]], this.y[cuts[i]] - this.y[cuts[j]]);
        if (j === i || d > CUT_APART) continue;
        left.delete(i); left.delete(j);
        if (cuts[i] !== cuts[j]) this.links.push([cuts[i], cuts[j], Math.max(d, 0.01)]);
        break;
      }
    }
    return left.size > 0;
  }

  /* The place of a line nearest to a point. */
  #nearest(t, { lon, lat }) {
    const [px, py] = this.#metres(lon, lat), off = (i) => Math.hypot(this.x[i] - px, this.y[i] - py);
    return t.places.reduce((best, i) => (off(i) < off(best) ? i : best), t.places[0]);
  }
}

/* A stretch's name, from either end. */
const stretch = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);

/* How far a way out of a landing (`w`, one of its `ways`: Passage #landings) runs in the others' rooms, metres, LANDING_MOST
 * at most: until its whole width is past the wall of one leaving at an angle, past the corner of one leaving the other
 * way. */
function within(ways, w) {
  let far = 0;
  for (const q of ways) {
    if (q === w) continue;
    const along = q.x * w.x + q.y * w.y, across = Math.abs(q.x * w.y - q.y * w.x);
    far = Math.max(far, along > 0 ? (q.half + w.half * along) / Math.max(across, 1e-3) : q.half * across);
  }
  return Math.min(far, LANDING_MOST);
}

/* How far along an open way it may climb (metres, `to`): its last steps' far end; without any, where it ends or meets another
 * way; one still `on` where runs.js stops following it or the tile's edge cuts it, WAY_LONGEST at most. */
function climbOf(w) {
  const steps = w.kinds.filter((k) => k.id === 'steps').at(-1), on = (w.stop === 'far' || w.stop === 'edge') && !(steps && w.kinds.at(-1).id !== 'steps');
  return { steps, on, to: on ? Math.min(w.length, WAY_LONGEST) : steps ? steps.to : w.length };
}

/* Whether a level way runs straight on past the point these open ways begin at. */
function runsPast(ways) {
  const level = ways.filter((w) => w.kinds.every((k) => k.id !== 'steps'));
  return level.some((a, i) => level.some((b, j) => j > i && a.dirX * b.dirX + a.dirY * b.dirY <= STRAIGHT_ON));
}

/* The heights of places joined by springs (`ways`: place => [{ j, c }], how stiffly each is joined to place j) at rest,
 * those in `held` held at theirs: Map(place => height). A place with the fewest others beside it is taken out at a time,
 * its springs put between those (a star's mesh), and each found again from them: along a line nothing is added, so it
 * takes a few steps a place. */
function balance(ways, held) {
  const left = new Map(), h = new Map(held), order = [];
  for (const [i, l] of ways) {
    if (held.has(i)) continue;
    const to = new Map();
    let ground = 0, pull = 0;
    for (const { j, c } of l) if (held.has(j)) { ground += c; pull += c * held.get(j); } else to.set(j, (to.get(j) ?? 0) + c);
    left.set(i, { to, ground, pull });
  }
  // (By how many are beside each: places on a line first, where lines meet last.)
  const queue = [...left.keys()].filter((i) => left.get(i).to.size < 3), late = [...left.keys()].filter((i) => left.get(i).to.size >= 3);
  for (const i of [...queue, ...late]) {
    const p = left.get(i);
    let all = p.ground;
    for (const c of p.to.values()) all += c;
    order.push([i, p, all]);
    left.delete(i);
    const beside = [...p.to];
    for (const [j, c] of beside) {
      const q = left.get(j);
      q.to.delete(i);
      q.ground += (c * p.ground) / all; q.pull += (c * p.pull) / all;
      for (const [k, d] of beside) if (k !== j) q.to.set(k, (q.to.get(k) ?? 0) + (c * d) / all);
    }
  }
  for (let k = order.length - 1; k >= 0; k--) {
    const [i, p, all] = order[k];
    let sum = p.pull;
    for (const [j, c] of p.to) sum += c * h.get(j);
    h.set(i, sum / all);
  }
  return h;
}

/* The ground's heights along a line (`at` metres along) with the holes in it filled in (HOLLOW, HOLE). */
function withoutHoles(heights, at) {
  const out = closed(heights, at, HOLLOW), hollow = (i) => out[i] > heights[i] + 1e-6;
  for (let i = 0; i < out.length; i++) {
    if (!hollow(i)) continue;
    let end = i, deep = 0;
    for (; end < out.length && hollow(end); end++) deep = Math.max(deep, out[end] - heights[end]);
    if (deep < HOLE) for (let k = i; k < end; k++) out[k] = heights[k];
    i = end;
  }
  return out;
}

/* Heights along a line with the hollows narrower than `wide` filled in: the least of the highest over every stretch that
 * long round each. */
function closed(heights, at, wide) {
  const n = heights.length, over = (from, i, pick) => {
    let v = from[i];
    for (let j = i - 1; j >= 0 && at[i] - at[j] <= wide / 2; j--) v = pick(v, from[j]);
    for (let j = i + 1; j < n && at[j] - at[i] <= wide / 2; j++) v = pick(v, from[j]);
    return v;
  };
  const high = heights.map((_, i) => over(heights, i, Math.max));
  return heights.map((_, i) => over(high, i, Math.min));
}

/* The median of numbers (sorts them; NaN of none). */
function median(v) {
  v.sort((a, b) => a - b);
  const h = v.length >> 1;
  return !v.length ? NaN : v.length % 2 ? v[h] : 0.5 * (v[h - 1] + v[h]);
}

/* A point's name, to a tenth of a metre or so; a place's, to five centimetres. */
function pointKey(lon, lat) {
  return `${lon.toFixed(6)},${lat.toFixed(6)}`;
}
function placeKey(x, y) {
  return `${Math.round(x * 20)},${Math.round(y * 20)}`;
}

function metresApart(a, b) {
  return Math.hypot((a.lon - b.lon) * 111320 * Math.cos((a.lat * Math.PI) / 180), (a.lat - b.lat) * M_LAT);
}
