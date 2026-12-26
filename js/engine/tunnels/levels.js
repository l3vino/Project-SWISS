/*
 * engine/tunnels/levels.js: ways into the hill side by side, at heights of their own (5.22c), on the tunnels' thread.
 *
 * Lines that run beside each other share a bore (groups.js), and a bore has one floor. But a motorway's carriageways may
 * lie on terraces, one 7 m over the other (Neuchâtel); a cycle way goes under a railway 2 m over the road it runs beside,
 * its ramps being shorter; a street comes out of the hill 10 m over the one below it. With one floor for both, one of the
 * two ran into its tunnel through a cutting, or over a dam, of its own, metres off its own road (52 of 272 such pairs in 20
 * towns by 1.5 m or more). So the floors that the ground in front gives two portals beside each other (fronts.js) are
 * compared, once it is read: where they lie at heights of their own, their lines are to have a bore each (`apart`). So are
 * those of two that come out opposite ways, one tunnel's first metres beside the other's last.
 */

import { END } from './runs.js';
import { roomBeside } from './groups.js';

/* Metres two portals lie apart at most, across and along their way, to be looked at (across: as far as a line shares
 * another's bore, groups.js BESIDE_ACROSS), and how much alike they point, or against each other (a cosine: 45°). */
const ACROSS = 20, ALONG = 25, SAME_WAY = 0.7;
/* Metres the two ways lie apart in height where they run beside each other, to be at heights of their own; and so far apart
 * that one passes over the other, however near they lie across. Else there must be room for a bore each (groups.js
 * roomBeside). */
const LEVEL = 1, OVER = 4;
/* Metres out of a portal its way's rise is known for (fronts.js RISE_REACH). */
const RISES = 9;
/* Metres from the camera two portals are looked at within. */
const NEAR = 2500;

const M_LAT = 111132, metresLon = (lat) => 111320 * Math.cos((lat * Math.PI) / 180);

export class PortalLevels {
  /** @param frontOf  (pair, end) => a portal of it, by the ground in front: { state, height (its floor), slope (its
   *                  way's rise a metre out of it) } */
  constructor(frontOf) {
    this.frontOf = frontOf;
    // Key → { key, family, ends: [end, end], across (metres), ahead (metres the second lies further out than the first;
    // NaN where they come out opposite ways), room (metres across a bore each takes), lineBox (degrees), near (the
    // camera), apart (undefined: not known yet), again (to be looked at once more), grounds (what it waits for:
    // tunnels.js #pick) }.
    this.pairs = new Map();
    this.apart = [];         // those apart, for groups.js: [lon, lat, lon, lat] of the two portals each
    this.undecided = 0;      // how many near the camera are still to be known
  }

  /** The tunnel runs of all the tiles there are now, and the schema's kinds: which portals lie side by side. */
  gather(runs, kinds) {
    const byId = new Map((kinds ?? []).filter(Boolean).map((k) => [k.id, k])), before = this.pairs;
    this.pairs = new Map();
    for (const pair of pairsOf(runs, byId)) this.pairs.set(pair.key, before.get(pair.key) ?? pair);
    this.#list();
  }

  /** The bridges' decks came, or more of the ways out: every pair is looked at again. */
  again() {
    for (const p of this.pairs.values()) p.again = true;
  }

  /** The pairs that wait for ground. */
  get waiting() {
    return [...this.pairs.values()].filter((p) => p.grounds.length);
  }

  /** Whether a portal's floor is still to be compared with that of one beside it. */
  waits(lon, lat, family) {
    for (const p of this.pairs.values()) {
      if (p.apart === undefined && p.near && p.family === family && p.ends.some((e) => Math.hypot((e.lon - lon) * metresLon(lat), (e.lat - lat) * M_LAT) < 1)) return true;
    }
    return false;
  }

  /**
   * A turn: the pairs near the camera compared as their ground comes in.
   * @param away  (pair) => its metres from the camera
   * @returns whether others are apart than before
   */
  update(away) {
    let changed = false;
    this.undecided = 0;
    for (const p of this.pairs.values()) {
      if (p.grounds.length) p.grounds = [];
      if (p.apart !== undefined && !p.again) continue;
      p.near = away(p) <= NEAR;
      if (!p.near) continue;
      const fronts = p.ends.map((end) => this.frontOf(p, end));
      if (fronts.some((g) => g.state === 'tiles')) { if (p.apart === undefined) this.undecided++; continue; }
      const dz = heightsApart(p, fronts), apart = dz >= OVER || (dz >= LEVEL && p.across >= p.room);   // (NaN: not known, not apart)
      if (apart !== (p.apart ?? false)) changed = true;
      p.apart = apart;
      p.again = false;
    }
    if (changed) this.#list();
    return changed;
  }

  #list() {
    this.apart = [...this.pairs.values()].filter((p) => p.apart).map((p) => p.ends.flatMap((e) => [e.lon, e.lat]));
  }
}

/* Metres a pair's two ways lie apart in height where they run beside each other: the one whose portal lies further in, on its
 * way past the other's, level beyond where its rise is known; of two that come out opposite ways, their floors. */
function heightsApart({ ahead }, [a, b]) {
  if (Number.isNaN(ahead)) return Math.abs(a.height - b.height);
  const [inner, outer] = ahead > 0 ? [a, b] : [b, a];
  return Math.abs(inner.height + inner.slope * Math.min(Math.abs(ahead), RISES) - outer.height);
}

/* The pairs of portals side by side among runs: of one family, each with a way known in front, pointing the same way out, or
 * opposite ways, the one's tunnel beside the other's between them. */
function* pairsOf(runs, kinds) {
  const ends = [], seen = new Set();
  for (const run of runs) {
    if (run.implied) continue;
    for (const e of [0, 1]) {
      const { type, approach } = run.ends[e], p = run.points, k = e ? p.length - 2 : 0, q = e ? k - 2 : 2, lon = p[k], lat = p[k + 1];
      if (type !== END.PORTAL || !approach) continue;
      const key = `${run.family}|${lon.toFixed(6)},${lat.toFixed(6)}`, dx = (lon - p[q]) * metresLon(lat), dy = (lat - p[q + 1]) * M_LAT, l = Math.hypot(dx, dy);
      if (seen.has(key) || !(l > 0)) continue;
      seen.add(key);
      ends.push({ key, run, family: run.family, kind: kinds.get(run.kind), lon, lat, dirX: dx / l, dirY: dy / l });
    }
  }
  // (From the south, each with those just before it.)
  ends.sort((a, b) => a.lat - b.lat || a.lon - b.lon);
  for (let j = 1, first = 0; j < ends.length; j++) {
    const b = ends[j];
    while ((b.lat - ends[first].lat) * M_LAT > ACROSS + ALONG) first++;
    for (let i = first; i < j; i++) {
      const a = ends[i], alike = a.dirX * b.dirX + a.dirY * b.dirY;
      if (a.run === b.run || a.family !== b.family || Math.abs(alike) < SAME_WAY) continue;
      const x = (b.lon - a.lon) * metresLon(a.lat), y = (b.lat - a.lat) * M_LAT;
      const across = Math.abs(x * a.dirY - y * a.dirX), along = x * a.dirX + y * a.dirY, ahead = alike > 0 ? along : NaN;
      if (across > ACROSS || Math.abs(along) > ALONG || (alike < 0 && along >= 0)) continue;
      const room = roomBeside(a.family, a.kind?.width, b.kind?.width);
      yield {
        key: `${a.key}|${b.key}`, family: a.family, ends: [a, b], across, ahead, room, near: false, apart: undefined, again: false, grounds: [],
        lineBox: [Math.min(a.lon, b.lon), a.lat, Math.max(a.lon, b.lon), b.lat],
      };
    }
  }
}
