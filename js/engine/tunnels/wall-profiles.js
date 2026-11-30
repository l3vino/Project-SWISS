/* wall-profiles.js — the walls beside the roads near the camera, measured once from the terrain's finest level, the
 * same for every terrain tile they stand in (Stage 5.18s).
 *
 * Each terrain tile found its walls in its own mesh (wasm/src/shape.c, 5.18r), but in the finest tiles (level 18, 53 m
 * across) a road and its wall often lie in two tiles, so none found it, and tiles of different levels found it
 * differently. So the render thread sends each detail road tile's roads beside which walls may stand once
 * (engine/vector/walls.js), and this reads the ground across them every STEP metres along: at their middle and every
 * WALL_STEP out from their level width's edge on either side (WALL_N readings a side, wasm/src/walls.h), from the
 * terrain's finest level (LEVEL) through the thread's GroundPoints; for the stretches within NEAR of the camera, nearest
 * first, CHUNK metres at a time (MARGIN more either side, so a wall across a chunk's end is judged whole). The walls are
 * found in C (wasm/src/walls.c wall_profile), and a road tile's go back as they come (to vector/tiles.js setWalls,
 * SEND_MS apart at most): every position measured, walls or none, which every terrain tile cut along those roads then
 * takes (pieces.js, shape.c; where its roads were not measured, it finds its own). The readings' terrain tiles are kept
 * only while a chunk waits for them. Its tiles run through a scheduler client of its own: the walls come whether the
 * tunnels are on or not.
 */

import { VIEW } from '../../core/scheduler.js';
import { WALL_LINE_FLOATS } from '../vector/walls.js';

/* The terrain's level the ground is read from (its finest); metres between positions along a road (walls.h
 * WALL_SAMPLE); readings out from its level width's edge either side, how many and how far apart (walls.h). */
const LEVEL = 18, STEP = 2, WALL_N = 25, WALL_STEP = 0.5;
/* Metres from the camera a stretch is measured within; a chunk's own metres along its road, and its readings' reach
 * beyond them either way; at most this many milliseconds between a road tile's walls sent while they come. */
const NEAR = 400, CHUNK = 160, MARGIN = 16, SEND_MS = 1500;
/* A stretch shorter than this (metres) holds no wall (walls.h WALL_LEN). */
const SHORTEST = 6;
/* Floats a point measured (walls.c wall_profile): s, then each side's distance, near and far heights, zone. */
export const WALL_POINT_FLOATS = 9;
const M_LAT = 111132;

export class WallProfiles {
  /**
   * @param scheduler  the thread's (core/local-scheduler.js)
   * @param ground     the thread's GroundPoints (engine/terrain/ground-points.js)
   * @param core       the thread's C core (core/wasm.js)
   * @param send       (key, lines, transfer) → the render thread: a road tile's walls, [[line, Float32Array of points]]
   */
  constructor({ scheduler, ground, core, send }) {
    this.ground = ground;
    this.core = core;
    this.send = send;
    this.client = scheduler.client('walls', { weight: 1, pick: (cls) => this.#pick(cls) });
    this.tiles = new Map();     // road tile key → { key, chunks, made: Map(line → [Float32Array]), dirty, sentAt }
    this.current = null;        // the chunk being read
    this.eye = { lon: 0, lat: 0 };
    this.stats = { tiles: 0, chunks: 0, measured: 0, readings: 0, sent: 0, ms: 0 };
  }

  /** Chunks within NEAR of the camera still to measure (the console's swissgpu.settled waits for none). */
  get pending() {
    let n = 0;
    for (const t of this.tiles.values()) for (const c of t.chunks) if (!c.done && this.#near(c)) n++;
    return n;
  }

  /** Road tiles' roads as they come ([key, wallLines]) and go (keys). */
  apply(added, removed) {
    for (const key of removed) this.tiles.delete(key);
    for (const [key, lines] of added) {
      const chunks = [];
      for (const { line, stretches } of lines) for (const p of stretches) chunksOf(p, line, key, chunks);
      this.tiles.set(key, { key, chunks, made: new Map(), dirty: false, sentAt: 0 });
      this.stats.chunks += chunks.length;
    }
    if (this.current && this.tiles.get(this.current.tile) === undefined) this.current = null;
    this.stats.tiles = this.tiles.size;
  }

  /** Each turn: the nearest chunk within NEAR not yet measured has its readings asked for; once they are in, its walls
   *  are found; a road tile's walls go once SEND_MS have passed since it last sent, or when none of its chunks near the
   *  camera is left. */
  tick(camera) {
    this.eye.lon = camera.lon;
    this.eye.lat = camera.lat;
    if (!this.current || this.current.done) this.current = this.#nearest();
    const c = this.current;
    if (c) {
      c.list ??= this.#readings(c);
      const g = this.ground.list(c.listKey, () => ({ lonlat: c.list.lonlat, most: LEVEL }));
      if (g.state !== 'tiles') {
        const start = performance.now();
        this.#measure(c, g);
        this.ground.lists.delete(c.listKey);
        c.list = null;
        c.done = true;
        this.stats.measured++;
        this.stats.ms += performance.now() - start;
        const t = this.tiles.get(c.tile);
        if (t) t.dirty = true;
        this.current = null;
      }
    }
    const now = performance.now();
    for (const t of this.tiles.values()) {
      if (!t.dirty) continue;
      const waiting = t.chunks.some((q) => !q.done && this.#near(q));
      if (waiting && now - t.sentAt < SEND_MS) continue;
      t.dirty = false;
      t.sentAt = now;
      const lines = [];
      for (const [line, parts] of t.made) {
        parts.sort((a, b) => a[0] - b[0]);
        const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
        let at = 0;
        for (const p of parts) { out.set(p, at); at += p.length; }
        lines.push([line, out]);
      }
      this.stats.sent++;
      this.send(t.key, lines, lines.map(([, p]) => p.buffer));
    }
  }

  /* Whether a chunk lies within NEAR of the camera. */
  #near(c) {
    const m = 111320 * Math.cos((this.eye.lat * Math.PI) / 180);
    return Math.hypot((c.lon - this.eye.lon) * m, (c.lat - this.eye.lat) * M_LAT) <= NEAR + CHUNK / 2;
  }

  /* The chunk within NEAR not yet measured nearest the camera. */
  #nearest() {
    let best = null, bestD = Infinity;
    const m = 111320 * Math.cos((this.eye.lat * Math.PI) / 180);
    for (const t of this.tiles.values()) {
      for (const c of t.chunks) {
        if (c.done) continue;
        const d = Math.hypot((c.lon - this.eye.lon) * m, (c.lat - this.eye.lat) * M_LAT);
        if (d <= NEAR + CHUNK / 2 && d < bestD) { bestD = d; best = c; }
      }
    }
    return best;
  }

  /* A chunk's readings: every STEP metres along its stretch (on the stretch's own grid, so chunks join), from MARGIN
   * before its own start to MARGIN after its end: the ground at the middle, then WALL_N readings every WALL_STEP out from
   * the level width's edge to the left, then to the right. */
  #readings(c) {
    const p = c.p, s = [], half = [], lonlat = [];
    const sA = p[2], lastAt = p.length - WALL_LINE_FLOATS;
    let i = 0;   // the segment from point i to point i + WALL_LINE_FLOATS
    for (let k = Math.ceil((c.ra - sA) / STEP - 1e-9); ; k++) {
      const at = sA + k * STEP;
      if (at > c.rb + 1e-9) break;
      while (i + WALL_LINE_FLOATS < lastAt && p[i + WALL_LINE_FLOATS + 2] < at) i += WALL_LINE_FLOATS;
      const j = i + WALL_LINE_FLOATS, s0 = p[i + 2], s1 = p[j + 2];
      const f = s1 > s0 ? Math.min(1, Math.max(0, (at - s0) / (s1 - s0))) : 0;
      const lon = p[i] + (p[j] - p[i]) * f, lat = p[i + 1] + (p[j + 1] - p[i + 1]) * f;
      // The segment's way, and a metre to its left (east and north metres; then degrees).
      const m = 111320 * Math.cos((lat * Math.PI) / 180);
      const ex = (p[j] - p[i]) * m, ny = (p[j + 1] - p[i + 1]) * M_LAT, len = Math.hypot(ex, ny) || 1;
      const lx = -ny / len / m, ly = ex / len / M_LAT;
      const h = p[j + 3];
      s.push(at);
      half.push(h);
      lonlat.push(lon, lat);
      for (const sg of [1, -1]) for (let r = 0; r < WALL_N; r++) {
        const o = sg * (h + r * WALL_STEP);
        lonlat.push(lon + lx * o, lat + ly * o);
      }
    }
    this.stats.readings += lonlat.length / 2;
    return { s: Float64Array.from(s), half: Float64Array.from(half), lonlat };
  }

  /* A chunk's walls from its readings (walls.c wall_profile), its own positions kept with its road tile's. */
  #measure(c, g) {
    const n = c.list.s.length;
    if (g.state !== 'done' || n < 2) return;
    const per = 1 + 2 * WALL_N, h = g.heights;
    const zc = new Float64Array(n), hl = new Float64Array(n * WALL_N), hr = new Float64Array(n * WALL_N);
    for (let k = 0; k < n; k++) {
      zc[k] = h[k * per];
      for (let r = 0; r < WALL_N; r++) { hl[k * WALL_N + r] = h[k * per + 1 + r]; hr[k * WALL_N + r] = h[k * per + 1 + WALL_N + r]; }
    }
    const core = this.core;
    core.reset();
    const at = (a) => core.write(new Uint8Array(a.buffer, a.byteOffset, a.byteLength));
    const sOff = at(c.list.s), halfOff = at(c.list.half), zcOff = at(zc), hlOff = at(hl), hrOff = at(hr);
    const outOff = core.alloc(n * WALL_POINT_FLOATS * 4);
    const count = core.exports.wall_profile(sOff, halfOff, zcOff, hlOff, hrOff, n, outOff);
    core.sync();
    const all = new Float32Array(core.buffer.slice(outOff, outOff + count * WALL_POINT_FLOATS * 4));
    // Its own positions (from a to b), as many as there are.
    let from = 0, to = count;
    while (from < count && all[from * WALL_POINT_FLOATS] < c.a - 1e-6) from++;
    while (to > from && all[(to - 1) * WALL_POINT_FLOATS] >= c.b - 1e-6 && !c.last) to--;
    if (to <= from) return;
    const t = this.tiles.get(c.tile);
    if (!t) return;
    const parts = t.made.get(c.line) ?? [];
    parts.push(all.slice(from * WALL_POINT_FLOATS, to * WALL_POINT_FLOATS));
    t.made.set(c.line, parts);
  }

  /* The scheduler's turn: the current chunk's readings' terrain tiles, while it waits for them. */
  #pick(cls) {
    if (cls !== VIEW) return false;
    const c = this.current;
    if (!c?.list) return false;
    const g = this.ground.lists.get(c.listKey);
    if (g?.state !== 'tiles') return false;
    const now = performance.now();
    for (const t of g.tiles) if (this.ground.ready(t, this.client, now)) { this.ground.run(t, this.client); return true; }
    return false;
  }
}

/* A stretch's chunks (points [lon, lat, s, half, …]) of road tile `tile` into `out`: CHUNK metres of it each (its last
 * one to the stretch's end), read MARGIN beyond either way within it, each with its middle's place (for how near the
 * camera it is). */
function chunksOf(p, line, tile, out) {
  const sA = p[2], sB = p[p.length - WALL_LINE_FLOATS + 2];
  if (!(sB - sA >= SHORTEST)) return;
  for (let a = sA; a < sB - 1e-6; a += CHUNK) {
    const b = Math.min(sB, a + CHUNK), last = b >= sB - 1e-6;
    const mid = pointAt(p, (a + b) / 2);
    out.push({ tile, line, p, a, b, last, ra: Math.max(sA, a - MARGIN), rb: Math.min(sB, b + MARGIN), lon: mid[0], lat: mid[1],
      done: false, list: null, listKey: `wall|${tile}|${line}|${a.toFixed(1)}` });
  }
}

/* The place `s` metres along a stretch. */
function pointAt(p, s) {
  for (let i = 0; i + WALL_LINE_FLOATS < p.length; i += WALL_LINE_FLOATS) {
    const j = i + WALL_LINE_FLOATS;
    if (s > p[j + 2] && j + WALL_LINE_FLOATS < p.length) continue;
    const f = p[j + 2] > p[i + 2] ? Math.min(1, Math.max(0, (s - p[i + 2]) / (p[j + 2] - p[i + 2]))) : 0;
    return [p[i] + (p[j] - p[i]) * f, p[i + 1] + (p[j + 1] - p[i + 1]) * f];
  }
  return [p[0], p[1]];
}
