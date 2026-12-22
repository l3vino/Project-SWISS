/* ground-points.js — the ground under lists of points, from the finest terrain tiles a service has there.
 *
 * Asked for by key: a list of points (lon, lat, …) whose heights are wanted. The terrain tile each lies in (the
 * finest level the service has there, `most` at most; a list may ask for another) is fetched and indexed once
 * ('terrain-ground', workers/jobs/ground.js), and as it comes in, the height of every point waiting for it is read. It
 * is kept for lists still to come, `tilesMost` at most, the least lately used going first. A tile the service turns out
 * not to have gives way to the next coarser one there; one that fails is asked for again, `tries` times in all,
 * `againMs` later and three times longer each time (up to 5.17i a failure counted as a tile the service does not have,
 * and a coarser one stood in for it for good: portal floors metres off under load). Once all of a list's points are
 * read it is done, its `heights` in (NaN where not known).
 *
 * Whoever waits for a list asks for it every turn. One nobody asked for in LEFT_MS is nobody's any more (5.22a): its
 * tiles are not fetched, and it goes once there are more than `listsMost`. Up to then only lists done with went, each
 * tile was kept until the last list wanting it was done, and every point of every waiting list was looked at again each
 * turn: the camera gone from a station while its tracks were read, their lists stood waiting for good. After five towns
 * 841 lists held 2,124 tiles (0.35 MB each at the finest level), those still wanted pushed each other's out and were
 * fetched again and again, and no railway got its profile any more.
 *
 * The tunnels' thread keeps one (workers/tunnels.js): round the tunnels' portals and along their tubes
 * (engine/tunnels/tunnels.js, since 5.17e) and along the railways (engine/tunnels/rail-profiles.js, 5.18d). Each user
 * runs the tiles its own lists wait for through its own scheduler client, in its own order (`run`), and any tile still
 * wanted when it has nothing else to do (`runAny`).
 */

import { VIEW, hostOf } from '../../core/scheduler.js';
import { tileAt, tileRect, tileKey } from './tiling.js';
import { groundEntry, sampleEntry, groundSample } from './ground.js';

/* Milliseconds after which a list nobody has asked for again is nobody's (a turn is 33 ms, the longest under load
 * some hundreds). */
const LEFT_MS = 2000;

export class GroundPoints {
  /**
   * @param sources  the terrain sources (engine/terrain/source.js) on this thread
   * @param options  most: the finest level asked for (17); least: the coarsest tried (12); tilesMost: tiles kept
   *                 indexed (64); listsMost: lists kept beside those in use (256); tries (5) and againMs (2000): a
   *                 failed tile's retries; stats: where the counts go (grounds: lists, groundTiles: tiles, failed);
   *                 label: for its warnings
   */
  constructor(sources, { most = 17, least = 12, tilesMost = 64, listsMost = 256, tries = 5, againMs = 2000, stats = null, label = 'ground' } = {}) {
    this.sources = sources;
    this.most = most;
    this.least = least;
    this.tilesMost = tilesMost;
    this.listsMost = listsMost;
    this.tries = tries;
    this.againMs = againMs;
    this.label = label;
    this.stats = stats ?? { grounds: 0, groundTiles: 0, failed: 0 };
    // List key → { key, pts, lonlat, state: tiles | done | failed, heights, tiles (those it still waits for), left (its
    // points still to read), known (those with a height), levels (of the tiles its heights are from), askedAt }.
    this.lists = new Map();
    // Tile key → { key, z, x, y, url, rect, accept, host, state: wanted | busy | again | done, entry, usedAt, tries,
    // againAt, waiting: [{ g, points }] (the points, by number, of the lists waiting for it) }.
    this.tiles = new Map();
    this.scratch = groundSample();
  }

  /**
   * The list `key`: `make` gives { lonlat: [lon, lat, …], under?: [a level per point, finer than which none is
   * asked for], most?: the finest level for all of them } the first time, the rest kept as `pts`. Its tiles are asked
   * for; once its `state` is 'done' (or 'failed': no ground known at any of its points), its `heights`.
   */
  list(key, make) {
    const now = performance.now();
    let g = this.lists.get(key);
    if (!g) {
      const pts = make(), n = pts.lonlat.length / 2;
      g = { key, pts, lonlat: pts.lonlat, state: 'tiles', heights: new Float64Array(n).fill(NaN), tiles: [], left: n, known: 0, levels: new Set(), askedAt: now };
      if (this.lists.size >= this.listsMost) this.#letGo(now);
      this.lists.set(key, g);
      this.stats.grounds = this.lists.size;
      this.#put(g, Array.from({ length: n }, (_, i) => i), Infinity, now);
      this.#finish(g);
    }
    g.askedAt = now;
    return g;
  }

  /** Whether tile `t` can be fetched now through `client`: wanted (or its retry's time come), its host free. */
  ready(t, client, now = performance.now()) {
    if (t.state === 'again' && now >= t.againAt) t.state = 'wanted';
    return t.state === 'wanted' && client.canRun(t.host);
  }

  /** Fetches and indexes tile `t` through `client` (its 'terrain-ground' job), and reads the points waiting for it. */
  async run(t, client) {
    t.state = 'busy';
    try {
      const data = await client.run('terrain-ground', { url: t.url, rect: t.rect, accept: t.accept },
        { cls: VIEW, cost: 2, host: t.host, timeout: 20000 });
      t.entry = data.missing ? null : groundEntry(data, t.rect, { z: t.z, x: t.x, y: t.y });
    } catch (err) {
      if (err.name === 'AbortError') { t.state = 'wanted'; return; }
      this.stats.failed++;
      t.tries = (t.tries ?? 0) + 1;
      if (t.tries < this.tries) {
        t.state = 'again';
        t.againAt = performance.now() + this.againMs * 3 ** (t.tries - 1);
        return;
      }
      console.warn(`[${this.label}] ground ${t.z}/${t.x}/${t.y}: ${err.message} (${t.tries} tries)`);
    }
    this.#came(t);
  }

  /** Starts the first tile a list in use still wants that can run now through `client`; false if there is none. */
  runAny(client, now = performance.now()) {
    for (const g of this.lists.values()) {
      if (!this.#waits(g, now)) continue;
      for (const t of g.tiles) if (this.ready(t, client, now)) { this.run(t, client); return true; }
    }
    return false;
  }

  /* The finest terrain tile a service has at a point, `most` at most and below level `under`, as a tile record (asked
   * for when first wanted). */
  #tile(lon, lat, under, most) {
    const source = this.sources.find((s) => s.adapter.covers(lon, lat));
    if (!source) return null;
    for (let z = Math.min(source.maxLevel, most, under - 1); z >= this.least; z--) {
      const { x, y } = tileAt(z, lon, lat);
      if (!source.isAvailable(z, x, y)) continue;
      const key = tileKey(z, x, y);
      let t = this.tiles.get(key);
      if (!t) {
        const url = source.urlFor(z, x, y);
        t = { key, z, x, y, url, rect: tileRect(z, x, y), accept: source.accept, host: hostOf(url), state: 'wanted', entry: null, waiting: [] };
        this.tiles.set(key, t);
      }
      return t;
    }
    return null;
  }

  /* A list's points (by number) at the terrain tiles they lie in, below level `under`: read where the tile is in, else
   * once it comes; one no tile is left for stays not known. */
  #put(g, points, under, now) {
    const most = g.pts.most ?? this.most, byTile = new Map();
    for (const i of points) {
      const t = this.#tile(g.lonlat[2 * i], g.lonlat[2 * i + 1], Math.min(under, g.pts.under?.[i] ?? Infinity), most);
      if (!t) { g.left--; continue; }
      const there = byTile.get(t);
      if (there) there.push(i); else byTile.set(t, [i]);
    }
    for (const [t, there] of byTile) {
      if (t.state === 'done') this.#read(g, there, t, now);
      else { t.waiting.push({ g, points: there }); g.tiles.push(t); }
    }
  }

  /* A list's points in a tile that is in: their heights; where the service turned out not to have it, from the next
   * coarser one there. */
  #read(g, points, t, now) {
    t.usedAt = now;
    if (!t.entry) { this.#put(g, points, t.z, now); return; }
    g.levels.add(t.z);
    g.left -= points.length;
    for (const i of points) {
      if (!sampleEntry(t.entry, g.lonlat[2 * i], g.lonlat[2 * i + 1], this.scratch)) continue;
      g.heights[i] = this.scratch.height;
      g.known++;
    }
  }

  /* A tile came in (or will not): the points waiting for it are read. */
  #came(t) {
    const now = performance.now(), waiting = t.waiting;
    t.state = 'done';
    t.usedAt = now;
    t.waiting = [];
    for (const { g, points } of waiting) {
      g.tiles.splice(g.tiles.indexOf(t), 1);
      this.#read(g, points, t, now);
      this.#finish(g);
    }
    this.#trim(now);
  }

  /* A list all of whose points are read is done. */
  #finish(g) {
    if (g.left === 0) g.state = g.known ? 'done' : 'failed';
  }

  /* Whether a list still waits for tiles and somebody still waits for it. */
  #waits(g, now) {
    return g.state === 'tiles' && now - g.askedAt <= LEFT_MS && this.lists.get(g.key) === g;
  }

  /* Too many lists: the oldest of those nobody asked for lately go (who wants one again asks for it afresh). */
  #letGo(now) {
    for (const [key, g] of this.lists) {
      if (this.lists.size < this.listsMost * 0.75) break;
      if (now - g.askedAt > LEFT_MS) this.lists.delete(key);
    }
  }

  /* Too many tiles: of those in, the least lately used go, but for tilesMost (one wanted again is asked for again); and
   * those nobody waits for any more that are not. */
  #trim(now) {
    if (this.tiles.size > this.tilesMost) {
      const here = [];
      for (const t of this.tiles.values()) {
        if (t.state === 'done') here.push(t);
        else if (t.state !== 'busy' && !t.waiting.some(({ g }) => this.#waits(g, now))) this.tiles.delete(t.key);
      }
      if (here.length > this.tilesMost) {
        here.sort((a, b) => a.usedAt - b.usedAt);
        for (const t of here.slice(0, here.length - this.tilesMost)) this.tiles.delete(t.key);
      }
    }
    this.stats.groundTiles = this.tiles.size;
  }
}
