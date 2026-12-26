/* view.js — the tunnels on the render thread (5.19a): what is drawn and what the bodies touch, as the tunnels'
 * thread places them (workers/tunnels.js runs engine/tunnels/tunnels.js).
 *
 * That thread sends each mesh it makes with a compact copy of the tube as placed (placed.js), and after every change
 * the lists the passes read: the meshes in the order drawn, the portals where the terrain is opened, which bores run
 * into each other. Here: the meshes' GPU buffers (made in a frame's upload slice, then the thread is told), the cuts
 * the terrain and buildings passes cut along, the bore the camera and the bodies are in (placed.js TubeQuery), the
 * light at the eye inside one, what of each tube near its portals stands over the ground as drawn (clips.js: not drawn,
 * 5.18u). And the other way, what that thread needs from this one: the camera, the road service, the detail road
 * tiles' tunnel runs and the bridges' decks as they come and go (each sent once, not every time something changes),
 * and what the portals' checks against the ground as drawn found (portal-checks.js).
 *
 * The same face to the rest of the render thread as tunnels.js had up to 5.18b: meshes, portals, cuts, cutVersion,
 * meets, meetsOf, boreAt, mouthOn, floorBelow, boreNear, roomAt, awaited, forget, eyeLight, enabled, stats, bytes.
 */

import { enuBasis } from '../../core/math.js';
import { meetsInFrame, withFrontFlat } from './cuts.js';
import { PlacedTube, TubeQuery } from './placed.js';
import { PortalChecks } from './portal-checks.js';
import { TubeClips, ringMesh, behindSlice } from './clips.js';
import { daylightAt, daylightThrough } from './daylight.js';

/* The eye in a tunnel (5.18b): the lamps' light against daylight on level ground (passes/tunnels.js hands it to
 * tunnel.wgsl, which dims them by it: from daylight a tunnel is dark inside), and how fast the eye adapts, in
 * stops a second: to the dark slower than back to daylight (as Unreal's eye adaptation by default; the eye takes
 * seconds in a tunnel's mouth and less coming out into the glare). render.js does the adapting. */
export const EYE = { interior: 1 / 16, darker: 1.2, brighter: 3 };

/* Metres from a place a tunnel's line may run and the place still be in it (awaited): a junction's cavern is the widest. */
const AWAIT_NEAR = 15;
/* A mesh's `whole` (#inside) by both its portals, and by none. */
const WHOLE = [1, 1], NOT_WHOLE = [0, 0];

export class TunnelView {
  /**
   * @param thread  the tunnels' thread (core/rpc.js Endpoint)
   * @param vector  the road tiles (engine/vector/tiles.js): their service, tiles, tunnel runs, decks, portal floors
   */
  constructor({ device, uploads, vector, thread }) {
    this.device = device;
    this.uploads = uploads;
    this.vector = vector;
    this.thread = thread;
    this.enabled = true;
    this.meshes = [];              // what the pass draws, in order
    this.portals = [];             // where the terrain is opened
    this.cuts = [];                // the bores cut out of what is built (cuts.js), and a number that changes with them
    this.cutVersion = 0;
    this.withCut = [];             // per cut, its mesh
    this.meets = [];               // per cut, the other bores reaching into it (cuts.js boreMeets)
    this.stats = { tubes: 0, meshes: 0 };
    this.busy = 0;                 // the work the thread still has to do (5.18e: the console's settled waits for none),
    this.runsTaken = 0;            // and how many of the runs' changes sent to it that counts
    this.busyWhy = null;           // and of what kinds
    this.bytes = 0;
    this.byId = new Map();         // mesh id → mesh with its buffers (listed, or about to be)
    this.query = new TubeQuery();
    this.checks = new PortalChecks();
    this.clips = new TubeClips();
    this.insideBore = {};
    this.enclosed = false;         // whether the camera is in a tube, behind the slices its lining ends on
    // What the thread has been sent (each thing once).
    this.sent = { lon: NaN, lat: NaN, source: null, tunnelVersion: -1, runs: new Map(), runsTimes: 0, deckEpoch: -1, deckOn: null, decks: new Map(), track: null,
      railVersion: -1, rails: new Map() };
    this.deckIds = 0;
    thread.on('mesh', (msg) => this.#mesh(msg));
    thread.on('mesh-unused', ({ id }) => this.#unused(id));
    thread.on('lists', (lists) => this.#lists(lists));
    // The railways' profiles made there (5.18d): the terrain is cut along them (vector/tiles.js setProfiles).
    thread.on('profiles', ({ key, lines }) => this.vector.setProfiles(key, lines));
    thread.on('busy', ({ n, why, runs }) => { this.busy = n; this.busyWhy = why; this.runsTaken = runs; });
  }

  setEnabled(on) {
    this.enabled = on;
    this.thread.send('enabled', { on });
  }

  /** Once a frame: the camera, and the road tiles' tunnels and the decks where they changed, to the thread; which
   *  mesh the camera is in. */
  update(camera) {
    // The detail tiles' railway lines whether the tunnels are on or not: their profiles cut the terrain either way.
    if (this.vector.railVersion !== this.sent.railVersion) this.#sendRails();
    if (!this.enabled) {
      if (camera.lon !== this.sent.lon || camera.lat !== this.sent.lat) this.#sendCamera(camera);
      return;
    }
    this.#sendRoads();
    if (this.vector.tunnelVersion !== this.sent.tunnelVersion) this.#sendRuns();
    if (this.vector.decks) this.#sendDecks(this.vector.decks);
    // Whether the open track is built in 3D: a railway tube's bed stands as high as its (5.18c).
    if (this.vector.tracks !== this.sent.track) {
      this.sent.track = this.vector.tracks;
      this.thread.send('track', { on: this.vector.tracks });
    }
    if (camera.lon !== this.sent.lon || camera.lat !== this.sent.lat) this.#sendCamera(camera);
    this.#inside(camera);
  }

  #sendCamera(camera) {
    this.sent.lon = camera.lon; this.sent.lat = camera.lat;
    this.thread.send('camera', { lon: camera.lon, lat: camera.lat });
  }

  /* The detail tiles' railway lines (vector/tiles.js t.rails), each tile's once, and the tiles gone (5.18d). */
  #sendRails() {
    this.sent.railVersion = this.vector.railVersion;
    this.vector.profilesExpected = !this.thread.missing;
    const live = new Set(), added = [], removed = [];
    for (const [key, t] of this.vector.tiles) {
      if (t.level !== 0 || !t.rails?.length) continue;
      live.add(key);
      if (this.sent.rails.get(key) !== t.rails) { this.sent.rails.set(key, t.rails); added.push([key, t.rails]); }
    }
    for (const key of this.sent.rails.keys()) if (!live.has(key)) removed.push(key);
    for (const key of removed) this.sent.rails.delete(key);
    if (added.length || removed.length) this.thread.send('rails', { added, removed });
  }

  /**
   * The portals checked against the ground as drawn (portal-checks.js; what is found goes to the thread), and what of
   * each tube near them stands over it (clips.js: each tube's `clips`, which the pass hands to the shader) with its
   * lining's end standing out of the ground round its mouths (5.18v: each tube's `rings`, drawn by the pass), and how
   * far in front of a road tunnel's hillside the ground is its road however it slopes (#frontFlat).
   * @param ground  { groundAt, shapedAt } (portal-checks.js run) and { drawnGround, drawnEntry, wantDrawn } (clips.js run)
   */
  checkPortals(ground) {
    if (!this.enabled || !this.query.tubes.length) return;
    const corrections = this.checks.run(this.query.tubes, ground);
    if (corrections.length) this.thread.send('checks', { corrections });
    this.clips.run(this.query.tubes, ground, (t, e, grid) => { this.#ring(t, e, grid); this.#frontFlat(t, e, grid); });
  }

  /* Where the ground in front of a road tunnel's portal e is its road however it slopes, from the grid made there
   * (clips.js frontOf `flat`): onto its cut (cuts.js withFrontFlat), the terrain's slots holding it made again. */
  #frontFlat(t, e, grid) {
    const m = t.mesh, k = m?.cut ? this.cuts.indexOf(m.cut) : -1;
    if (k < 0) return;
    const cut = withFrontFlat(m.cut, e, grid.front?.flat ?? 0);
    if (cut === m.cut) return;
    m.cut = this.cuts[k] = cut;
    this.cutVersion++;
  }

  /* A tube's lining's end round portal e, from the grid made there (clips.js ringMesh): its buffers, the old ones
   * gone. */
  #ring(t, e, grid) {
    const rings = (t.rings ??= [null, null]);
    freeRing(rings[e]);
    rings[e] = null;
    const m = t.mesh, r = m ? ringMesh(t, e, grid, m.origin) : null;
    if (!r) return;
    const vbuf = this.device.createBuffer({ label: 'tunnel-ring-vertices', size: r.vertices.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    const ibuf = this.device.createBuffer({ label: 'tunnel-ring-indices', size: r.indices.byteLength, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
    this.device.queue.writeBuffer(vbuf, 0, r.vertices);
    this.device.queue.writeBuffer(ibuf, 0, r.indices);
    rings[e] = { vbuf, ibuf, indexCount: r.indices.length };
  }

  /* ---- the bodies (bore.js Underground asks, every physics step; placed.js TubeQuery answers; nothing while off) ----- */

  /** The tube a point is inside, or null. */
  boreAt(lon, lat, feet, own, out) {
    return this.enabled ? this.query.boreAt(lon, lat, feet, own, out) : null;
  }

  /** Where a move in the open comes into a tube by its mouth, or null. */
  mouthOn(lon0, lat0, feet0, lon1, lat1, feet1, ground, down) {
    return this.enabled ? this.query.mouthOn(lon0, lat0, feet0, lon1, lat1, feet1, ground, down) : null;
  }

  /** The floor of a passage open to the sky at a place, or null. */
  floorBelow(lon, lat, feet) {
    return this.enabled ? this.query.floorBelow(lon, lat, feet) : null;
  }

  /** The place inside a bore within `within` metres for a body whose tube changed under it, or null. */
  boreNear(lon, lat, within, own) {
    return this.enabled ? this.query.boreNear(lon, lat, within, own) : null;
  }

  /** A body was put somewhere: it is looked for all along each tube. */
  forget() {
    this.query.forget();
  }

  /** Whether a body is in the room a tube takes out of what is built. */
  roomAt(lon, lat, feet) {
    return this.enabled && this.query.roomAt(lon, lat, feet);
  }

  /**
   * Whether a tunnel not placed yet may run through a place: the road tile there is still to come, or a tunnel's line of it
   * passes there and the thread still has work, or runs it has not taken (the ground there is in before the tunnels are).
   */
  awaited(lon, lat) {
    if (!this.enabled || this.thread.missing) return false;
    const runs = this.vector.tunnelsNear(lon, lat, AWAIT_NEAR);
    if (!runs) return true;
    const still = this.busy > 0 || this.vector.tunnelVersion !== this.sent.tunnelVersion || this.runsTaken !== this.sent.runsTimes;
    return still && runs.some((r) => passes(r.points, lon, lat, AWAIT_NEAR));
  }

  /**
   * The light at the eye against daylight on level ground: 1 outside a tunnel; inside, the daylight falling in at
   * its ends and its joints (daylight.js) and its lamps' (EYE.interior). render.js adapts the eye to it.
   */
  eyeLight() {
    const m = this.#eyeRoom();
    return m ? Math.min(1, daylightAt(m, m.insideAt) + EYE.interior) : 1;
  }

  /** The daylight at the eye against level ground's: 1 outside a tunnel; inside, what falls in at its ends, near 0
   *  deep in it (passes/terrain.js: the ground met from beneath dark there, 5.18j). */
  daylightAtEye() {
    const m = this.#eyeRoom();
    return m ? daylightAt(m, m.insideAt) : 1;
  }

  /* The mesh the camera is in (#inside), or null. */
  #eyeRoom() {
    if (!this.enabled) return null;
    for (const m of this.meshes) if (m.inside && !Number.isNaN(m.insideAt)) return m;
    return null;
  }

  /**
   * A mesh's pieces of the other bores reaching into it (5.17m), in its own frame (east, north and up at its origin,
   * the vertices' own): { data: Float32Array (cuts.js CUT_FLOATS each), frame }, or null where none does. Kept on
   * the mesh until the tubes change (passes/tunnels.js adds how far they reach and their order).
   */
  meetsOf(m) {
    if (!this.enabled || m.cutIndex < 0) return null;
    const meets = this.meets[m.cutIndex];
    if (!meets?.length) return null;
    if (m.meet?.version !== this.cutVersion) {
      const e = new Float64Array(3), n = new Float64Array(3), u = new Float64Array(3);
      enuBasis(m.originLonLat[0], m.originLonLat[1], e, n, u);
      const frame = { origin: m.origin, east: e, north: n, up: u };
      const out = meetsInFrame(this.cuts, meets, frame);
      m.meet = { version: this.cutVersion, data: out.length ? Float32Array.from(out) : null, frame };
    }
    return m.meet.data ? m.meet : null;
  }

  /**
   * The tunnels for the probe: the thread's report of its tubes (tunnels.js report), with what only this thread
   * knows: whether the camera is in its mesh, what of it near each portal stands over the ground as drawn (clips.js:
   * the grid's rows, columns and reach, whether it is the fit's coarse one, how many of its places stand under the
   * vault and how many are its roof, where a road tunnel starts, the slice its lining ends on: metres in at the floor
   * and the middle, its lean and turn, and how far the tube stands out of the ground) and its lining's ends (their
   * triangles); the portals;
   * the bore the camera is in.
   * @param camera    { lon, lat, height }
   */
  async report(camera) {
    let base = null;
    try { base = await this.thread.request('report', null, undefined, { timeout: 10000 }); } catch (err) { base = { error: err.message, tubes: [] }; }
    if (!base) return null;
    const r2 = (v) => Math.round(v * 100) / 100;
    const drawn = new Map(this.meshes.map((m) => [m.tube.key, m]));
    for (const t of base.tubes) {
      const m = drawn.get(t.key);
      if (t.mesh) t.mesh.inside = Boolean(m?.inside);
      t.clips = m ? (m.tube.clips ?? [null, null]).map((g, e) => g && {
        rows: g.rows, cols: g.cols, from: r2(g.d0), to: r2(g.d0 + (g.rows - 1) * g.step), coarse: Boolean(g.coarse),
        across: [r2(g.c0), r2(g.cStep)], opening: g.opening ? Object.fromEntries(Object.entries(g.opening).map(([k, v]) => [k, r2(v)])) : null,
        open: g.ground.reduce((n, v) => n + (v < (m.tube.fit[e]?.crown ?? 0) ? 1 : 0), 0),
        roof: g.roof ? g.roof.reduce((n, v) => n + (v >= 0.5 ? 1 : 0), 0) : 0,
        front: g.front ? { bare: g.front.bare, kerbs: g.front.kerbs.map(r2), rise: g.front.rise.map(r2), start: r2(g.front.start), flat: r2(g.front.flat) } : null,
        kerbs: g.kerbs ? g.kerbs.map(r2) : null, rise: g.rise ? g.rise.map(r2) : null,
        slice: g.slice ? { at: r2(g.slice.a), lean: r2(g.slice.beta), turn: r2(g.slice.gamma), points: g.slice.points, out: g.slice.out.map(r2) } : null }) : null;
      // (Its lining's ends round its mouths: their triangles, 5.18v.)
      t.rings = m ? (m.tube.rings ?? [null, null]).map((r) => (r ? r.indexCount / 3 : 0)) : null;
    }
    const b = this.#eyeIn(camera, {});
    return {
      ...base, enabled: this.enabled, bytes: this.bytes,
      portals: this.portals.map((q) => ({ lon: q.lon, lat: q.lat, h: q.h, half: q.mouth ?? q.half, rise: q.rise, out: q.out,
        // The terrain's opening there (5.17d's way, in 5.17i): its outline's half-width, how deep and how it bends.
        open: { half: q.half, spring: q.spring, depth: q.depth, bend: q.bend } })),
      // The bore the eye is in, if any.
      boreHere: b ? { key: b.record.key, s: Math.round(b.s), floor: r2(b.floor), top: r2(b.top), across: r2(b.across) } : null,
    };
  }

  /* ---- from the thread ------------------------------------------------------------------------------------------- */

  /* A mesh made: its buffers, in a frame's upload slice; the thread is answered once they are there. */
  async #mesh({ mesh, vertices, indices, vertexCount, indexCount, stride, copy }) {
    // (`priority`, `heapIndex`: passes/tunnels.js, the nearest the camera first.)
    const m = { ...mesh, vbuf: null, ibuf: null, inside: false, insideAt: NaN, whole: NOT_WHOLE, listed: false, cutIndex: -1, meet: null, joints: [], through: [], tube: new PlacedTube(copy), priority: 0, heapIndex: -1 };
    m.tube.mesh = m;
    await this.uploads.schedule(() => {
      const vbytes = vertexCount * stride, ibytes = indexCount * 4;
      m.vbuf = this.device.createBuffer({ label: 'tunnel-vertices', size: vbytes, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
      m.ibuf = this.device.createBuffer({ label: 'tunnel-indices', size: ibytes, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
      this.device.queue.writeBuffer(m.vbuf, 0, vertices.buffer, vertices.byteOffset, vbytes);
      this.device.queue.writeBuffer(m.ibuf, 0, indices.buffer, indices.byteOffset, ibytes);
    });
    this.byId.set(m.id, m);
    return true;
  }

  /* A mesh made but not wanted after all (its tube changed meanwhile). */
  #unused(id) {
    const m = this.byId.get(id);
    if (!m || m.listed) return;
    this.#free(m);
    this.byId.delete(id);
  }

  /* The lists after a change: a mesh listed before and not now goes; the cuts in the same order as the thread's, so
   * its meetings (by cut) are this side's too. */
  #lists({ meshes, portals, meets, joints, floors, stats, bytes }) {
    const ids = new Set(meshes);
    for (const [id, m] of this.byId) {
      if (ids.has(id)) m.listed = true;
      else if (m.listed) { this.#free(m); this.byId.delete(id); }
    }
    this.meshes = [];
    for (const id of meshes) { const m = this.byId.get(id); if (m) this.meshes.push(m); }
    this.query.tubes = this.meshes.map((m) => m.tube);
    this.portals = portals;
    this.withCut = this.meshes.filter((m) => m.cut);
    this.cuts = this.withCut.map((m) => m.cut);
    this.cutVersion++;
    this.meets = meets;
    for (const m of this.meshes) { m.cutIndex = -1; m.meet = null; m.joints = []; }
    this.withCut.forEach((m, i) => { m.cutIndex = i; });
    for (const [id, e, other, s] of joints) {
      const m = this.byId.get(id), into = this.byId.get(other), end = e ? m?.tube.length : 0;
      if (!m?.listed || !into?.listed) continue;
      m.joints.push({ other: into, s: end, at: s });
      into.joints.push({ other: m, s, at: end });
    }
    for (const m of this.meshes) m.through = daylightThrough(m);
    this.stats = stats;
    this.bytes = bytes;
    // Each portal's floor, for the road running into it (vector/portals.js), when they changed.
    if (floors) this.vector.setPortalFloors?.(floors);
  }

  #free(m) {
    m.vbuf?.destroy();
    m.ibuf?.destroy();
    m.vbuf = m.ibuf = null;
    for (const r of m.tube?.rings ?? []) freeRing(r);
    if (m.tube) m.tube.rings = null;
  }

  /* ---- to the thread --------------------------------------------------------------------------------------------- */

  /* The road service, once it is read (its tile templates and schema: the traces' tiles and the runs' kinds). */
  #sendRoads() {
    const source = this.vector.source;
    if (!source || source === this.sent.source) return;
    this.sent.source = source;
    this.thread.send('roads', { templates: source.templates, schema: source.schema, widths: source.spec.widths ?? null });
  }

  /* The detail tiles' tunnel runs that came or went since last sent. */
  #sendRuns() {
    this.sent.tunnelVersion = this.vector.tunnelVersion;
    const live = new Set(), added = [], removed = [];
    for (const [key, t] of this.vector.tiles) {
      if (t.level !== 0 || !t.tunnels) continue;
      live.add(key);
      if (this.sent.runs.get(key) !== t.tunnels) { this.sent.runs.set(key, t.tunnels); added.push([key, t.tunnels]); }
    }
    for (const key of this.sent.runs.keys()) if (!live.has(key)) removed.push(key);
    for (const key of removed) this.sent.runs.delete(key);
    if (!added.length && !removed.length) return;
    this.thread.send('runs', { added, removed });
    this.sent.runsTimes++;
  }

  /* The bridges' decks that came or went since last sent (features/decks.js: each tile's deck tops), and whether any
   * layer of them is on. */
  #sendDecks(decks) {
    const epoch = decks.epoch, on = decks.active;
    if (epoch === this.sent.deckEpoch && on === this.sent.deckOn) return;
    this.sent.deckEpoch = epoch; this.sent.deckOn = on;
    const live = new Set(), added = [], removed = [];
    for (const t of decks.tilesets) {
      if (!t.spec.decks || !t.enabled) continue;
      for (const node of t.deckNodes) {
        const d = node.decks;
        if (!d) continue;
        live.add(d);
        if (!this.sent.decks.has(d)) {
          const id = ++this.deckIds;
          this.sent.decks.set(d, id);
          added.push([id, { keys: d.keys, heights: d.heights, step: d.step, origin: d.origin, east: d.east, north: d.north, up: d.up, box: d.box, error: d.error }]);
        }
      }
    }
    for (const [d, id] of this.sent.decks) if (!live.has(d)) { removed.push(id); this.sent.decks.delete(d); }
    this.thread.send('decks', { added, removed, on });
  }

  /* The bore the eye is in, under its vault, or null. (Up to 5.18y asked for 1.5 m under the eye: standing on the ground
   * over a thin roof counted as inside.) */
  #eyeIn(camera, out) {
    const bore = this.boreAt(camera.lon, camera.lat, camera.height, undefined, out);
    return bore && camera.height <= bore.top ? bore : null;
  }

  /* Which mesh the camera is in (`inside`: no outdoor haze on it), where along it (`insideAt`), and per portal whether it
   * is behind the slice the lining ends on there (`whole`: from there all of the tube by that portal is seen from within,
   * tunnel.wgsl tFromBeneath); and all those it runs on into (5.17m: one room with it, seen from inside). */
  #inside(camera) {
    const bore = this.#eyeIn(camera, this.insideBore), room = bore?.record.mesh ?? null;
    for (const m of this.meshes) { m.inside = false; m.whole = NOT_WHOLE; }
    this.enclosed = false;
    if (!room) return;
    const { clips, length } = room.tube, up = camera.height - bore.record.floorAt(bore.s);
    room.whole = [0, 1].map((e) => (behindSlice(clips?.[e], e ? length - bore.s : bore.s, bore.across, up) ? 1 : 0));
    this.enclosed = room.whole[0] + room.whole[1] === 2;
    if (!(bore.s >= 0 && bore.s <= length)) return;
    room.inside = true;
    room.insideAt = bore.s;
    const next = [room];
    for (const m of next) {
      for (const { other } of this.meets[m.cutIndex] ?? []) {
        const q = this.withCut[other];
        if (!q || q.inside) continue;
        q.inside = true;
        q.insideAt = NaN;
        q.whole = WHOLE;
        next.push(q);
      }
    }
  }
}

/* Whether a line ([lon, lat, …]) passes within `within` metres of a place. */
function passes(line, lon, lat, within) {
  const mLat = 111132, mLon = 111320 * Math.cos((lat * Math.PI) / 180);
  for (let i = 0; i + 3 < line.length; i += 2) {
    const ax = (line[i] - lon) * mLon, ay = (line[i + 1] - lat) * mLat;
    const dx = (line[i + 2] - line[i]) * mLon, dy = (line[i + 3] - line[i + 1]) * mLat, l2 = dx * dx + dy * dy;
    const t = l2 > 0 ? Math.min(1, Math.max(0, -(ax * dx + ay * dy) / l2)) : 0;
    if (Math.hypot(ax + dx * t, ay + dy * t) <= within) return true;
  }
  return false;
}

/* A lining's end's buffers gone (#ring). */
function freeRing(r) {
  r?.vbuf.destroy();
  r?.ibuf.destroy();
}

