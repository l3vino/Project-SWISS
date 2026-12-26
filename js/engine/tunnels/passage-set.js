/* passage-set.js — the walking passages near the camera that are built with their stairs and ramps (5.22c), on the
 * tunnels' thread.
 *
 * passages.js tells which of the small ways' tunnels are such, and how deep they lie; passage-tubes.js makes them into
 * tubes. Here is what they need: a network of small ways' tunnels is looked at once, when the camera comes within NEAR of
 * it. Its ground is read (terrain/ground-points.js): one whose ways out the ground shows is no such passage, and its runs
 * are made into tubes as any others. Then what its ways are for and how wide they are is asked (ways.js): one that cars
 * drive through goes back too (decided by the map alone while the model does not answer, again once it does). Then its
 * floors are found and its tubes made, again whenever the railways over it get their profiles, whose beds are the ground
 * over it there, or the ground as drawn is found to lie higher or lower at one of its tops (portal-checks.js).
 *
 * TunnelSet (tunnels.js) keeps one: it leaves out of its own tubes the runs `holds` says are here, and takes the `tubes`
 * made here among them.
 */

import { networksOf, networkKey, runKey, Passage } from './passages.js';
import { tubesOf } from './passage-tubes.js';
import { sectionFor, WALKS } from './sections.js';
import { wayOf, ASK_STEP } from './ways.js';

/* Metres from the camera a network is looked at within. */
const NEAR = 2500;
/* Metres of roof over a passage, up to the ground or the tracks; the least head height it is given where its stairs would
 * be too steep for more. */
const SLAB = 0.45, LEAST_HIGH = 2.6;
/* How steeply a kind of way climbs that the schema says nothing of. */
const GRADE = 0.2;
/* What a network waits for: its ground, what its ways are for; or what it turned out to be. */
const READ = 'read', ASK = 'ask', PLAIN = 'plain', BUILT = 'built';

export class PassageSet {
  /**
   * @param ground  the ground's points (terrain/ground-points.js)
   * @param ways    what the landscape model has along lines (ways.js WayAnswers)
   * @param liftAt  (lon, lat) => metres the ground as drawn is known to lie over its points' at a top there, 0 not known
   */
  constructor({ ground, ways, liftAt = () => 0 }) {
    this.ground = ground;
    this.ways = ways;
    this.liftAt = liftAt;
    this.formation = null;     // the railways' ground as shaped (rail-profiles.js), once there is one
    this.kinds = new Map();    // the schema's kinds by id
    this.widths = [];          // and its width classes' metres
    // Network key → { key, runs, state, lineBox (degrees: west, south, east, north), passage, kinds (run or way → what it
    // is for), guessed (the model does not answer for now), taken (its runs built here, by name), tubes, by (what its floors
    // were found by: #goesBy), grounds, asks (what it waits for: tunnels.js #pick) }.
    this.nets = new Map();
    this.held = new Set();
    this.undecided = 0;        // how many near the camera are still to be decided
  }

  /** The tunnel runs of all the tiles there are now, and the schema's kinds and width classes. */
  gather(runs, kinds, widths) {
    this.kinds = new Map((kinds ?? []).filter(Boolean).map((k) => [k.id, k]));
    this.widths = widths ?? [];
    const before = this.nets, small = runs.filter((r) => !r.implied && r.family === 1 && (this.kinds.get(r.kind)?.passage || WALKS.has(r.kind)));
    this.nets = new Map();
    this.held.clear();
    for (const list of networksOf(small)) {
      const key = networkKey(list), net = before.get(key) ?? { key, state: READ, lineBox: boxOf(list), passage: null, kinds: null, taken: null, tubes: [], by: '', grounds: [], asks: [] };
      net.runs = list;
      this.nets.set(key, net);
      this.#hold(net);
    }
  }

  /** Whether a run is not to be made into a tube with the others: it is built here, or may be. */
  holds(run) {
    return this.held.has(run);
  }

  /** The tubes of the passages built here (passage-tubes.js). */
  get tubes() {
    return [...this.nets.values()].flatMap((net) => net.tubes);
  }

  /** The networks that wait for ground or for what their ways are for. */
  get waiting() {
    return [...this.nets.values()].filter((net) => net.grounds.length || net.asks.length);
  }

  /**
   * A turn: every network near the camera moved on.
   * @param away  (network) => its metres from the camera
   * @returns { regroup: whether other runs are held than before, those not held to be made into tubes again, changed: whether
   *            `tubes` did }
   */
  update(away) {
    const out = { regroup: false, changed: false };
    this.undecided = 0;
    for (const net of this.nets.values()) {
      net.grounds = []; net.asks = [];
      if ((net.state === PLAIN && !net.guessed) || away(net) > NEAR) continue;
      const held = this.held.size;
      if (this.#move(net)) out.changed = true;
      if (this.held.size !== held) out.regroup = true;
      if (net.state === READ || net.state === ASK) this.undecided++;
    }
    return out;
  }

  /* One network moved on as far as what it waits for is there; whether its tubes changed. */
  #move(net) {
    if (net.guessed && net.state !== ASK) {
      if (this.#kindsOf(net) && !net.guessed) { net.state = ASK; this.#hold(net); } else net.guessed = true;
      if (net.state === PLAIN) return false;
    }
    if (net.state === READ) {
      net.passage ??= new Passage(net.runs, (id) => this.kinds.get(id)?.grade ?? GRADE);
      const g = this.ground.list(`n|${net.key}`, () => ({ lonlat: net.passage.probe }));
      if (g.state === 'tiles') { net.grounds.push(g); return false; }
      this.ground.lists.delete(g.key);
      if (g.state !== 'done' || !net.passage.needed(g.heights)) return this.#plain(net);
      net.state = ASK;
    }
    if (net.state === ASK) {
      net.kinds = this.#kindsOf(net);
      if (!net.kinds) return false;
      if (net.passage.tunnels.some((t) => !walks(net.kinds.get(t.run)))) return this.#plain(net);
      net.taken = new Set(net.passage.tunnels.map((t) => runKey(t.run)));
    } else if (this.#goesBy(net) === net.by) return false;
    const tubes = this.#build(net, true) ?? this.#build(net, false);
    if (!tubes) return this.#plain(net);
    net.by = this.#goesBy(net);
    const changed = tubes.length !== net.tubes.length || tubes.some((t, i) => t.sig !== net.tubes[i].sig || t.key !== net.tubes[i].key);
    if (changed) net.tubes = tubes;
    if (net.state !== BUILT) { net.state = BUILT; this.#hold(net); }
    return changed;
  }

  /* A network is no passage of this kind: its runs are tubes as any others'. */
  #plain(net) {
    const had = net.tubes.length > 0;
    Object.assign(net, { state: PLAIN, passage: net.guessed ? net.passage : null, kinds: null, taken: null, tubes: [] });
    for (const r of net.runs) this.held.delete(r);
    return had;
  }

  /* Its runs that are held: all while it is not decided, then those built here. */
  #hold(net) {
    for (const r of net.runs) if (net.state === READ || net.state === ASK || net.taken?.has(runKey(r))) this.held.add(r); else this.held.delete(r);
  }

  /* What each of its tunnels and open ways is for (ways.js wayOf), or null while that is asked for; `guessed` where the model
   * does not answer for now. */
  #kindsOf(net) {
    const { passage } = net, { tunnels } = passage, kinds = net.runs.map((r) => r.kind), out = new Map();
    // (All of it in a town as far as most of it is.)
    const all = tunnels.reduce((sum, t) => sum + t.length, 0), town = tunnels.reduce((sum, t) => sum + t.run.town * t.length, 0) / (all || 1);
    let known = true;
    net.guessed = false;
    const of = (line, key, id, through) => {
      const along = this.ways.along(`w|${key}`, () => [passage.lineOf(line, ASK_STEP)], net);
      if (along === undefined) { known = false; return; }
      if (along === null) net.guessed = true;
      out.set(line.run ?? line, wayOf(this.kinds.get(id) ?? { id, grade: GRADE }, [along], { length: line.length, town, kinds: through }, this.widths));
    };
    for (const t of tunnels) of(t, runKey(t.run), t.run.kind, kinds);
    // (An open way the model does not know: no street.)
    for (const w of passage.ways) of(w, wayKey(w, passage.lineOf(w, Infinity)), w.kinds[0].id, ['footway']);
    return known ? out : null;
  }

  /* Its tubes with their floors, under the railways' beds as they are known now, its tops at the ground as drawn (`lifted`)
   * or as its points have it: as high as its widest passage is, or, where its stairs would be too steep for that, as low as
   * one may be, or with the places where its rooms meet aslant; null where they are for that too. */
  #build(net, lifted) {
    const { passage, kinds } = net, half = (line) => sectionFor(SMALL, kinds.get(line)).half;
    const high = Math.max(LEAST_HIGH, ...passage.tunnels.map((t) => sectionFor(SMALL, kinds.get(t.run)).height));
    for (const firm of [true, false]) for (const height of new Set([high, LEAST_HIGH])) {
      const ok = passage.solve((line) => ({ half: half(line), height, slab: SLAB }), {
        firm,
        drives: (way) => !walks(kinds.get(way)),
        levelOf: (c) => (c.family === 2 && this.formation ? this.formation.bedAt(c.lon, c.lat) : NaN),
        liftAt: lifted ? this.liftAt : undefined,
      });
      if (ok) return tubesOf(passage);
    }
    return null;
  }

  /* What a network's floors go by besides the ground's points: the railways' profiles made over it, and how far the ground
   * as drawn lies off them at its tops. */
  #goesBy(net) {
    return `${this.formation?.madeNear(net.lineBox) ?? ''}|${net.passage.topPlaces.map(([lon, lat]) => this.liftAt(lon, lat).toFixed(3))}`;
  }
}

/* A small way's tunnel for its section's rules (sections.js): a short one. */
const SMALL = { family: 1, length: 0 };

/* Whether a way of a kind is walked. */
function walks(kind) {
  return kind.id === 'passage' || WALKS.has(kind.id);
}

/* An open way's name: its kinds, where it begins and where it ends (`line`: Passage lineOf), how long it is between. */
function wayKey(w, line) {
  const places = [line[0], line.at(-1)].map((p) => p.map((v) => v.toFixed(6)).join());
  return [w.kinds.map((k) => k.id).join('+'), ...places, w.length.toFixed(1)].join('|');
}

/* The box round runs' lines, degrees: [west, south, east, north]. */
function boxOf(runs) {
  const b = [Infinity, Infinity, -Infinity, -Infinity];
  for (const { points: p } of runs) {
    for (let i = 0; i < p.length; i += 2) { b[0] = Math.min(b[0], p[i]); b[1] = Math.min(b[1], p[i + 1]); b[2] = Math.max(b[2], p[i]); b[3] = Math.max(b[3], p[i + 1]); }
  }
  return b;
}
