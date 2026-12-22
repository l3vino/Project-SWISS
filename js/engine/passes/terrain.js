/* terrain.js (pass) — draws the tiles the quadtree selected.
 *
 * One indexed draw per tile. Each needs its own origin, rectangle and height
 * range, which is a dynamic offset into a single uniform buffer rather than a
 * bind group per tile: bind groups are expensive to create and tiles come and
 * go constantly, while a 256-byte slot is just an offset.
 *
 * The per-tile origins are recomputed every frame because they are relative to
 * the camera, and the camera moves. That is the floating origin: the large
 * coordinates are cancelled in double precision on the CPU and the GPU only
 * ever sees small numbers. Each tile's mapping onto the imagery grid works
 * the same way, relative to the imagery anchor.
 *
 * Back faces are culled: the surface is wound counter-clockwise seen from
 * above and every skirt faces out of its tile, so nothing visible is lost.
 * Tiles only partly replaced by finer children go through a second pipeline
 * whose fragment shader discards the covered quarters; everything else keeps
 * the early depth test that a discard would cost. Tiles a tunnel portal
 * is near (engine/tunnels/tunnels.js, within its reach) go through a third,
 * which draws both sides (from inside a tunnel the ground round its portal
 * is seen from beneath) and leaves the ground out inside the openings that
 * reach the tile (up to two a tile, the nearest the camera; 5.17d: by the
 * opening's own extent, where 5.17c took every portal within 60 m and in a
 * town the third left its opening shut).
 *
 * After the ground, the railways' track built over the tiles near the
 * camera (5.18b: wasm/src/track.c, shaders/track.wgsl), with each tile's
 * own slot, those within the track's reach (Graphics → 3D railway track).
 */

import { DEPTH_FORMAT } from '../gpu.js';
import { loadShader } from '../shaders.js';
import { tileMapping } from '../imagery/mercator.js';
import { TERRAIN_VERTEX_LAYOUT, TRACK_VERTEX_LAYOUT, TILE_UNIFORM_STRIDE, TILE_UNIFORM_FLOATS } from '../terrain/format.js';
import { enuBasis, geodeticToEcef } from '../../core/math.js';
import { geometricError } from '../terrain/terrain.js';
import { cutsInFrame, cutsNear, sameList, cutsReach, nearestFirst, boreShows, CUT_FLOATS, CUT_MOST, CUT_SLOT_BYTES } from '../tunnels/cuts.js';
import { CutSlots } from './slots.js';

const MAX_TILES = 1024;
/* What the shader reads of a tile's slot: its 64 bytes and two portals of 96 (all of its 256). */
const TILE_BYTES = 256;
const PORTAL_FLOATS = 24;
const PORTALS_AT = 16;
const PORTALS_PER_TILE = 2;
/* The portals nearest the camera opened at all, and the coarsest tiles opened (an opening on a coarser tile is a
 * pixel or two away). */
const PORTALS_MOST = 24;
const PORTAL_LEAST_LEVEL = 13;
/* The ground cut along the tunnels' whole bores (5.17k): a uniform buffer of CUT_SLOTS slots made once and never made
 * again, one for each tile a bore reaches (CUT_SLOT_BYTES: its frame, how many pieces and how far they reach in a
 * 16-float header, then CUT_MOST pieces, the nearest the camera first; bore.wgsl CutSlot), bound with a dynamic
 * offset as the tile's own slot is (5.17e's storage buffer of every tile's pieces after one another, rewritten and
 * made again as it grew, went with his GPU being reset). Tiles past CUT_SLOTS fall back to 5.17d's openings at the
 * portals. A tile's pieces are put nearest first again once the camera has moved RESORT metres; none are drawn where
 * the widest would not show (cuts.js boreShows). */
const CUT_SLOTS = 96;
const RESORT = 40;
/* (5.22a) The levels whose ground is cut along a coarser chain of each bore, within a quarter of the tile's own error
 * (cuts.js coarseChain), and from which on along the exact one. */
const COARSE_LAST = 16, COARSE_SHARE = 0.25;
const coarseFor = (z) => (z > COARSE_LAST ? 0 : COARSE_SHARE * geometricError(z));
/* The tile uniform's mask bit for a tile whose bores are in its cut slot (terrain.wgsl Tile.mask): the track over it
 * is left out inside them, where the tunnel's own track runs (track.wgsl, 5.18c). */
const MASK_BORES = 0x400;
/* The ground met from beneath, lit by this share of the light (terrain.wgsl UNDER_LIGHT: 0.5, half lit as by a mouth)
 * while the camera is in a tunnel: every tile's, and once the daylight at the eye (tunnels view daylightAtEye, as
 * tunnel.wgsl tDaylight falls off: under DEEP_DAYLIGHT, some 45 m in) is gone, the portals' and bores' too (5.18j). */
const DEEP_UNDER_LIGHT = 0.06, DEEP_DAYLIGHT = 0.1;
let cutIds = 0;

/* The square of a point's distance from a box ({ lo, size }), in the same frame. */
function boxGap(q, { lo, size }) {
  let gap = 0;
  for (let k = 0; k < 3; k++) gap += Math.max(0, lo[k] - q[k], q[k] - lo[k] - size[k]) ** 2;
  return gap;
}

/* The square of a place's distance ({ lon, lat, height }) from quarter b of a tile (its east half where bit 0 is set,
 * its north half where bit 1 is, as the tile's mask has them: terrain.wgsl), over the ground along the meridian and the
 * parallel, and up or down to the tile's heights. (A box in the tile's own frame is no measure for the coarsest: a
 * level-1 tile's quarters' boxes are thousands of kilometres wide and hold places hundreds of kilometres off them.) */
function quarterGap(t, b, { lon, lat, height }) {
  const r = t.rect, midLon = (r.west + r.east) / 2, midLat = (r.south + r.north) / 2;
  const w = b & 1 ? midLon : r.west, e = b & 1 ? r.east : midLon, s = b & 2 ? midLat : r.south, n = b & 2 ? r.north : midLat;
  const north = Math.max(0, s - lat, lat - n) * 111132;
  const east = Math.max(0, w - lon, lon - e) * 111320 * Math.cos((Math.min(n, Math.max(s, lat)) * Math.PI) / 180);
  const up = Math.max(0, t.minHeight - height, height - t.maxHeight);
  return east * east + north * north + up * up;
}
/* The railways' track (5.18b): its rails stand as geometry while their 72 mm heads look RAIL_PIXELS wide or more,
 * fading out from RAIL_FADE times that distance (thinner, they would shimmer; the bed's top draws them instead). */
const RAIL_HEAD = 0.072, RAIL_PIXELS = 0.7, RAIL_FADE = 0.6;

export class TerrainPass {
  static async create(device, { format, timer, terrain, imagery, vector, tunnels, frame, view = null }) {
    const module = await loadShader(device, 'terrain',
      ['common.wgsl', 'atmosphere.wgsl', 'frame.wgsl', 'imagery.wgsl', 'vector.wgsl', 'cut.wgsl', 'bore.wgsl', 'terrain.wgsl', 'track.wgsl']);

    const tileLayout = device.createBindGroupLayout({
      entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
                  buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: TILE_BYTES } },
                // The tile's slot of the bores' pieces (5.17k: CUT_SLOTS above).
                { binding: 1, visibility: GPUShaderStage.FRAGMENT,
                  buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: CUT_SLOT_BYTES } },
                // The railways' track: its reach and the standing rails' (track.wgsl TrackInfo).
                { binding: 2, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform', minBindingSize: 16 } }],
    });
    // Group 3: the roads and railways under each pixel (engine/vector/tiles.js).
    const layout = device.createPipelineLayout({ bindGroupLayouts: [frame.layout, tileLayout, imagery.layout, vector.layout] });

    const describe = (label, entryPoint, cullMode = 'back', constants = undefined) => ({
      label,
      layout,
      vertex: { module, entryPoint: 'vs', buffers: [TERRAIN_VERTEX_LAYOUT] },
      fragment: { module, entryPoint, constants, targets: [{ format }] },
      primitive: { topology: 'triangle-list', cullMode, frontFace: 'ccw' },
      depthStencil: { format: DEPTH_FORMAT, depthWriteEnabled: true, depthCompare: 'greater' },
    });
    const deep = { UNDER_LIGHT: DEEP_UNDER_LIGHT };
    const [whole, masked, wholeUnder, maskedUnder, portal, cut, cutUnder, portalDeep, cutDeep, track] = await Promise.all([
      device.createRenderPipelineAsync(describe('terrain', 'fs')),
      device.createRenderPipelineAsync(describe('terrain-masked', 'fsMasked')),
      // Both sides, while the camera is inside a tunnel (5.18j): the ground over it met from beneath, dark.
      device.createRenderPipelineAsync(describe('terrain-under', 'fs', 'none', deep)),
      device.createRenderPipelineAsync(describe('terrain-masked-under', 'fsMasked', 'none', deep)),
      // Both sides: the ground round a portal seen from inside the tunnel is met from beneath (terrain.wgsl fsPortal).
      device.createRenderPipelineAsync(describe('terrain-portal', 'fsPortal', 'none')),
      // And along the whole bore (fsCut); from in a tunnel, with nothing of the ground left in one (5.22a).
      device.createRenderPipelineAsync(describe('terrain-cut', 'fsCut', 'none')),
      device.createRenderPipelineAsync(describe('terrain-cut-under', 'fsCut', 'none', { IN_TUNNEL: 1 })),
      // The two, deep in a tunnel (far from its mouths' daylight): what of them is met from beneath, through a gap, dark.
      device.createRenderPipelineAsync(describe('terrain-portal-deep', 'fsPortal', 'none', deep)),
      device.createRenderPipelineAsync(describe('terrain-cut-deep', 'fsCut', 'none', { ...deep, IN_TUNNEL: 1 })),
      // The railways' track over the tiles (track.wgsl).
      device.createRenderPipelineAsync({
        ...describe('terrain-track', 'fsTrack'),
        vertex: { module, entryPoint: 'vsTrack', buffers: [TRACK_VERTEX_LAYOUT] },
      }),
    ]);

    return new TerrainPass(device, { whole, masked, wholeUnder, maskedUnder, portal, cut, cutUnder, portalDeep, cutDeep, track },
      { tileLayout, timer, terrain, imagery, vector, tunnels, frame, view });
  }

  constructor(device, pipelines, { tileLayout, timer, terrain, imagery, vector, tunnels, frame, view = null }) {
    this.device = device;
    this.pipelines = pipelines;
    this.timer = timer;
    this.terrain = terrain;
    this.imagery = imagery;
    this.vector = vector;
    this.tunnels = tunnels;
    this.frame = frame;
    this.view = view;
    this.kinds = new Uint8Array(MAX_TILES);   // per draw: 0 whole, 1 masked, 2 with portals, 3 cut along the bores
    this.portalScratch = [];
    this.openGround = true;       // whether the ground is opened at the tunnels at all (Graphics → Diagnostics)
    this.boreCut = true;          // and along their whole bores (off: at their portals only, 5.17d's way)
    this.scratch = { e: new Float64Array(3), n: new Float64Array(3), u: new Float64Array(3) };

    // The bores' pieces of the tiles drawn: a slot each (CUT_SLOTS above), and which slot each draw has.
    this.bores = new CutSlots(device, 'terrain-cut-slots', CUT_SLOTS);
    this.boreSlot = new Uint8Array(MAX_TILES);
    this.nearCuts = [];          // scratch: the cuts reaching a tile (#cutsOf)
    this.axes = { e: new Float64Array(3), n: new Float64Array(3), u: new Float64Array(3) };

    this.tileData = new Float32Array(MAX_TILES * TILE_UNIFORM_FLOATS);
    this.tileU32 = new Uint32Array(this.tileData.buffer);
    this.tileBuffer = device.createBuffer({
      size: MAX_TILES * TILE_UNIFORM_STRIDE,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      label: 'terrain-tiles',
    });
    // The railways' track (5.18b): how far out it is drawn (Graphics; 0 none), the tiles' draws whose track is, and
    // what the shader is told (TrackInfo), written when it changes.
    this.trackReach = 400;
    this.trackDraws = [];
    this.trackTriangles = 0;
    this.trackInfo = new Float32Array(4);
    this.trackBuffer = device.createBuffer({ label: 'terrain-track-info', size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });

    this.tileBind = device.createBindGroup({
      layout: tileLayout,
      entries: [{ binding: 0, resource: { buffer: this.tileBuffer, size: TILE_BYTES } },
                { binding: 1, resource: { buffer: this.bores.buffer, size: CUT_SLOT_BYTES } },
                { binding: 2, resource: { buffer: this.trackBuffer } }],
    });

    this.draws = [];
    this.triangles = 0;           // drawn this frame, for the performance panel
  }

  update({ camera }) {
    if (!camera) return;
    const p = camera.position;

    // Per-tile records, packed into their dynamic-offset slots in draw order.
    this.draws.length = 0;
    this.triangles = 0;
    const tiles = this.terrain.visible;
    const count = Math.min(tiles.length, MAX_TILES);
    const imagery = this.imagery;
    const anchor = imagery.anchor;
    const d = this.tileData;
    // (None with `openGround` off: Graphics → Diagnostics, to find what a GPU does not take.)
    const portals = this.openGround ? this.#nearPortals(p) : (this.portalScratch.length = 0, this.portalScratch);
    const tunnels = this.tunnels;
    const cuts = this.openGround && this.boreCut && tunnels?.enabled && tunnels.cuts?.length ? tunnels.cuts : null;
    this.bores.begin();
    for (let i = 0; i < count; i++) {
      const t = tiles[i];
      const o = i * TILE_UNIFORM_FLOATS;
      // The subtraction happens in doubles; only the small result is narrowed.
      d[o + 0] = t.origin[0] - p[0];
      d[o + 1] = t.origin[1] - p[1];
      d[o + 2] = t.origin[2] - p[2];
      d[o + 3] = t.z;
      d[o + 4] = t.rect.west;
      d[o + 5] = t.rect.south;
      d[o + 6] = t.rect.east;
      d[o + 7] = t.rect.north;
      d[o + 8] = t.minHeight;
      d[o + 9] = t.maxHeight;
      // Where this tile lands on the imagery grid. The mapping is computed
      // once per tile in absolute pixels; only the anchor moves.
      if (imagery.enabled) {
        if (t.imageryZoom !== imagery.zMax) {
          t.imageryMap = tileMapping(t.rect, imagery.zMax);
          t.imageryZoom = imagery.zMax;
        }
        const m = t.imageryMap;
        d[o + 10] = m.xWest - anchor.x;
        d[o + 11] = m.xSpan;
        d[o + 12] = m.y0 - anchor.y;
        d[o + 13] = m.b;
        d[o + 14] = m.c;
      }
      // The bores reaching it (5.17k), in a slot of its own; else 5.17d's openings at the portals.
      const c0 = cuts ? performance.now() : 0;
      const cut = cuts ? this.#cutsOf(t, tunnels, p, camera) : null;
      const slot = cut ? this.bores.take(cut, cut.frame) : -1;
      if (cuts) this.cutMs += performance.now() - c0;
      this.boreSlot[i] = Math.max(0, slot);
      const bits = slot < 0 && portals.length && t.z >= PORTAL_LEAST_LEVEL ? this.#portalsFor(t, portals, o) : 0;
      this.tileU32[o + 15] = t.mask | (bits & 0x300) | (slot >= 0 ? MASK_BORES : 0);
      this.kinds[i] = slot >= 0 ? 3 : bits ? 2 : t.mask !== 0 ? 1 : 0;
      this.draws.push(t);
      this.triangles += t.indexCount / 3;
    }
    if (count) {
      this.device.queue.writeBuffer(this.tileBuffer, 0, this.tileData, 0, count * TILE_UNIFORM_FLOATS);
    }
    this.#trackUpdate(count);
  }

  /* The railways' track this frame (5.18b): the drawn tiles with a track nearer than its reach, and what the shader is
   * told: the reach, and where the standing rails fade out (their heads RAIL_PIXELS wide on the screen). */
  #trackUpdate(count) {
    const list = this.trackDraws, reach = this.trackReach;
    list.length = 0;
    this.trackTriangles = 0;
    if (!(reach > 0)) return;
    for (let i = 0; i < count; i++) {
      const t = this.draws[i];
      if (!t.trackCount || t.distance > reach) continue;
      list.push(i);
      this.trackTriangles += t.trackCount / 3;
    }
    if (!list.length) return;
    const far = Math.min(reach, (RAIL_HEAD * (this.view?.pixelsPerRadian ?? 1500)) / RAIL_PIXELS);
    const info = this.trackInfo;
    if (info[0] !== reach || Math.abs(info[2] - far) > 0.02 * far) {
      info[0] = reach; info[1] = far * RAIL_FADE; info[2] = far;
      this.device.queue.writeBuffer(this.trackBuffer, 0, info);
    }
  }

  /* A tile's frame: east, north and up at its middle, from its origin (the vertices' own), and its box in that frame
   * (its rectangle's corners at its least and most height). Kept on the tile. */
  #frameOf(t) {
    if (t.cutFrame && t.cutFrame.origin === t.origin) return t.cutFrame;
    const { e, n, u } = this.scratch, r = t.rect;
    enuBasis((r.west + r.east) / 2, (r.south + r.north) / 2, e, n, u);
    const f = { origin: t.origin, east: Float64Array.from(e), north: Float64Array.from(n), up: Float64Array.from(u), lo: [0, 0, 0], size: [0, 0, 0] };
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const lon of [r.west, r.east]) for (const lat of [r.south, r.north]) for (const h of [t.minHeight, t.maxHeight]) {
      const c = geodeticToEcef(lon, lat, h), dx = c[0] - t.origin[0], dy = c[1] - t.origin[1], dz = c[2] - t.origin[2];
      const q = [dx * e[0] + dy * e[1] + dz * e[2], dx * n[0] + dy * n[1] + dz * n[2], dx * u[0] + dy * u[1] + dz * u[2]];
      for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], q[k]); hi[k] = Math.max(hi[k], q[k]); }
    }
    // (A tile's surface bulges between its corners as the earth does: a few metres on the coarsest.)
    const bulge = ((r.east - r.west) * 111320) ** 2 / (8 * 6371000) + 1;
    for (let k = 0; k < 3; k++) { f.lo[k] = lo[k] - (k === 2 ? bulge : 0); f.size[k] = hi[k] - lo[k] + (k === 2 ? 2 * bulge : 0); }
    t.cutFrame = f;
    return f;
  }

  /* A tile's cuts (slots.js CutSlots: `data` CUT_FLOATS a segment, in its frame), or null: the bores' segments that reach
   * its box, kept on the tile until the tunnels change; none where the widest of them would not show from here.
   * `camera`: where the camera is (earth-centred), `place`: the camera itself (lon, lat, height). */
  #cutsOf(t, tunnels, camera, place) {
    let c = t.cut;
    const f = this.#frameOf(t);
    if (!c || c.version !== tunnels.cutVersion || c.frame !== f) {
      // Made again only where the cuts reaching it are not the same as before (cuts.js cutsNear).
      const near = cutsNear(tunnels.cuts, f, f.lo, f.size, this.nearCuts);
      if (c && c.frame === f && sameList(c.near, near)) c.version = tunnels.cutVersion;
      else {
        const out = cutsInFrame(near, f, f.lo, f.size, true, [], coarseFor(t.z));
        c = t.cut = { version: tunnels.cutVersion, frame: f, near: near.slice(), data: out.length ? Float32Array.from(out) : null, id: ++cutIds, sortedAt: null, ...cutsReach(out) };
      }
    }
    if (!c.data) return null;
    // The camera's distance from the tile's box (its frame), or where finer tiles draw some of it, from the nearest of
    // the quarters it draws itself (quarterGap): too far for the widest bore to show, nothing to cut. (5.22a: the
    // horizon's coarsest tiles hold the camera in their box, their quarter round it drawn by finer tiles; they were cut,
    // a pixel of theirs looking through 63 pieces of bores hundreds of kilometres off.)
    let gap = Infinity;
    if (t.mask) for (let b = 0; b < 4; b++) { if (!(t.mask & (1 << b))) gap = Math.min(gap, quarterGap(t, b, place)); }
    else {
      const dx = camera[0] - f.origin[0], dy = camera[1] - f.origin[1], dz = camera[2] - f.origin[2];
      gap = boxGap([dx * f.east[0] + dy * f.east[1] + dz * f.east[2], dx * f.north[0] + dy * f.north[1] + dz * f.north[2],
        dx * f.up[0] + dy * f.up[1] + dz * f.up[2]], f);
    }
    if (!boreShows(c.widest, Math.sqrt(gap), this.view?.pixelsPerRadian ?? 1000)) return null;
    // More than a slot holds: the nearest the camera first, and again once the camera has moved RESORT metres.
    if (c.data.length > CUT_MOST * CUT_FLOATS) {
      const at = c.sortedAt;
      if (!at || Math.hypot(camera[0] - at[0], camera[1] - at[1], camera[2] - at[2]) > RESORT) {
        nearestFirst(c.data, f, camera);
        c.sortedAt = [camera[0], camera[1], camera[2]];
        c.id = ++cutIds;
      }
    }
    return c;
  }

  /* The portals near enough to open the terrain at, each with its frame relative to the camera this frame. */
  #nearPortals(p) {
    const out = this.portalScratch;
    out.length = 0;
    const list = this.tunnels?.enabled ? this.tunnels.portals : null;
    if (!list?.length) return out;
    const { e, n, u } = this.axes;
    for (const q of list) {
      const dx = q.ecef[0] - p[0], dy = q.ecef[1] - p[1], dz = q.ecef[2] - p[2];
      q.distance = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (q.distance > 8000) continue;
      enuBasis(q.lon, q.lat, e, n, u);
      q.rel ??= new Float64Array(3); q.inward ??= new Float64Array(3); q.right ??= new Float64Array(3); q.up ??= new Float64Array(3);
      q.rel[0] = dx; q.rel[1] = dy; q.rel[2] = dz;
      for (let k = 0; k < 3; k++) {
        q.inward[k] = e[k] * q.dirX + n[k] * q.dirY;
        // Right of the way in: (dirY, -dirX) east and north.
        q.right[k] = e[k] * q.dirY - n[k] * q.dirX;
        q.up[k] = u[k];
      }
      // How far round the portal the tiles are drawn from both sides, and its opening reaches, in degrees (a
      // portal's place never changes).
      if (!q.box) {
        const box = (r) => {
          const dl = r / (111320 * Math.cos((q.lat * Math.PI) / 180)), dt = r / 111132;
          return [q.lon - dl, q.lat - dt, q.lon + dl, q.lat + dt];
        };
        q.box = box(q.reach ?? 60 + q.half);
        q.openBox = box(q.open ?? q.reach ?? 60 + q.half);
      }
      out.push(q);
    }
    out.sort((a, b) => a.distance - b.distance);
    if (out.length > PORTALS_MOST) out.length = PORTALS_MOST;
    return out;
  }

  /* Up to two openings reaching a tile, nearest first, written into its slot: their bits in the mask (8, 9); bit 10
   * where a portal is near enough for both sides to be drawn (0: none). */
  #portalsFor(t, portals, o) {
    const r = t.rect, d = this.tileData;
    const touches = (b) => !(b[0] > r.east || b[2] < r.west || b[1] > r.north || b[3] < r.south);
    let bits = 0, used = 0;
    for (const q of portals) {
      if (used >= PORTALS_PER_TILE) break;
      if (!touches(q.box)) continue;
      bits |= 1 << 10;
      if (!touches(q.openBox)) continue;
      const w = o + PORTALS_AT + used * PORTAL_FLOATS;
      // terrain.wgsl Portal.
      d[w] = q.rel[0]; d[w + 1] = q.rel[1]; d[w + 2] = q.rel[2]; d[w + 3] = q.grade;
      d[w + 4] = q.inward[0]; d[w + 5] = q.inward[1]; d[w + 6] = q.inward[2]; d[w + 7] = q.half;
      d[w + 8] = q.right[0]; d[w + 9] = q.right[1]; d[w + 10] = q.right[2]; d[w + 11] = q.spring;
      d[w + 12] = q.up[0]; d[w + 13] = q.up[1]; d[w + 14] = q.up[2]; d[w + 15] = q.bend ?? 0;
      d[w + 16] = q.offset; d[w + 17] = q.before; d[w + 18] = q.depth;
      d[w + 19] = q.archY ?? 0; d[w + 20] = q.archA ?? 0; d[w + 21] = q.archH ?? 0; d[w + 22] = q.rise ?? 0; d[w + 23] = q.clear ?? 0;
      bits |= 1 << (8 + used);
      used++;
    }
    return bits;
  }

  record(encoder, colorView, depthView) {
    const d = this.desc ??= {
      label: 'terrain',
      colorAttachments: [{ view: null, loadOp: 'load', storeOp: 'store' }],
      depthStencilAttachment: { view: null, depthLoadOp: 'load', depthStoreOp: 'store' },
      timestampWrites: undefined,
    };
    d.colorAttachments[0].view = colorView;
    d.depthStencilAttachment.view = depthView;
    d.timestampWrites = this.timer?.writes('terrain');
    const pass = encoder.beginRenderPass(d);

    if (this.draws.length) {
      pass.setBindGroup(0, this.frame.bindGroup);
      pass.setBindGroup(2, this.imagery.bindGroup);
      // Read every frame: a new memory setting makes a new buffer.
      pass.setBindGroup(3, this.vector.bindGroup);
      // Whole tiles first, near to far, then the few partly covered ones, then those with portals, then those cut along
      // the bores. While the camera is inside a tunnel, the first two from both sides as the others are (5.18j: where
      // tubes meet, a gap between them showed the sky through the mountain; now the ground over it, from beneath, dark);
      // deep in it, out of its mouths' daylight, the others' ground from beneath dark too.
      const P = this.pipelines, under = Boolean(this.tunnels?.enabled && this.tunnels.meshes?.some((m) => m.inside));
      const deep = under && this.tunnels.daylightAtEye() < DEEP_DAYLIGHT;
      const cut = deep ? P.cutDeep : under && this.tunnels.enclosed ? P.cutUnder : P.cut;
      const pipelines = [under ? P.wholeUnder : P.whole, under ? P.maskedUnder : P.masked, deep ? P.portalDeep : P.portal, cut];
      const offsets = this.offsets ??= [0, 0];
      for (let k = 0; k < 4; k++) {
        let bound = false;
        for (let i = 0; i < this.draws.length; i++) {
          const t = this.draws[i];
          if (this.kinds[i] !== k) continue;
          if (!bound) { pass.setPipeline(pipelines[k]); bound = true; }
          offsets[0] = i * TILE_UNIFORM_STRIDE;
          offsets[1] = this.boreSlot[i] * CUT_SLOT_BYTES;
          pass.setBindGroup(1, this.tileBind, offsets);
          pass.setVertexBuffer(0, t.vbuf);
          pass.setIndexBuffer(t.ibuf, t.indexFormat);
          pass.drawIndexed(t.indexCount);
        }
      }
      // The railways' track over them, the ground's depth already there (most of its pixels behind nothing).
      if (this.trackDraws.length) {
        pass.setPipeline(this.pipelines.track);
        for (const i of this.trackDraws) {
          const t = this.draws[i];
          offsets[0] = i * TILE_UNIFORM_STRIDE;
          offsets[1] = this.boreSlot[i] * CUT_SLOT_BYTES;
          pass.setBindGroup(1, this.tileBind, offsets);
          pass.setVertexBuffer(0, t.trackVbuf);
          pass.setIndexBuffer(t.trackIbuf, t.trackFormat);
          pass.drawIndexed(t.trackCount);
        }
      }
    }
    pass.end();
  }
}
