/* tunnels.js (pass) — the insides of tunnels near the camera.
 *
 * engine/tunnels/tunnels.js keeps a mesh per tube (wasm/src/tunnel.c), in
 * metres from its own earth-centred origin; per mesh a 256-byte slot at its
 * own dynamic offset says where that origin is from the camera, where it is
 * on the imagery grid (for the roads painted on the floor), where its
 * portals and lamps are, what daylight comes in out of the tubes joined to
 * it and what it is made of (shaders/tunnel.wgsl). One
 * indexed draw a mesh, back faces culled: the triangles face inwards, so
 * from outside nothing but the inside shows through the opened terrain
 * (terrain.wgsl fsCut, fsPortal) and the collar round it. Meshes outside the
 * view are not drawn, nor those too far to show; most frames have none at all,
 * and then no pass is begun. The nearest the camera are drawn first, and have
 * the slots where there are not enough for all. (5.22a: up to 5.18y those had
 * them that had come first, whole towns visited before and far behind with
 * them: the passage one stood in at Lugano's station could go undrawn, or a
 * mouth's vault stand in the open.)
 *
 * Where tubes run into each other (5.17m: a branch, carriageways joining, two
 * tubes side by side becoming one; tunnels.js `meets`), each mesh has a slot of
 * the other bores' pieces reaching into it (bore.wgsl CutSlot, in its own frame)
 * at a second dynamic offset, and is drawn by fsMeet: what of it lies inside
 * another's bore is left out, and the two are one room. A mesh with a
 * portal's grid of the ground as drawn (5.18u: tunnels/clips.js, in a storage
 * buffer of CLIP_SLOTS grids) is drawn
 * by fsClip, which leaves out what of it stands over the ground (fsMeet does
 * too), and its lining's end round each mouth after the meshes (5.18v,
 * clips.js ringMesh: small meshes of their own, with their tube's slot; by
 * fsRing where another's bore reaches into that tube, 5.22c: none of it stands
 * across the mouth beside it). The
 * rest bind an empty slot and are drawn by fs, which discards nothing (a
 * discard in a pipeline costs all its pixels their early depth test).
 */

import { DEPTH_FORMAT } from '../gpu.js';
import { loadShader } from '../shaders.js';
import { TopK } from '../topk.js';
import { EYE } from '../tunnels/view.js';
import { nearestFirst, cutsReach, boreShows, CUT_FLOATS, CUT_MOST, CUT_SLOT_BYTES } from '../tunnels/cuts.js';
import { mouthRows, CLIP_SLOT_FLOATS, MOUTH_AT } from '../tunnels/clips.js';
import { packDaylight } from '../tunnels/daylight.js';
import { Slots, CutSlots } from './slots.js';

const MAX_TUBES = 256;
const SLOT_STRIDE = 256;
const SLOT_FLOATS = SLOT_STRIDE / 4;
const SLOT_BYTES = 256;
/* Portals' grids of the ground kept on the GPU at once (two a mesh drawn near enough to have them), and the slot
 * fields' first floats (tunnel.wgsl Tube clipA, clipB; kerbs; fades; whole; joints; long). */
const CLIP_SLOTS = 160;
const CLIP_AT = 28, KERBS_AT = 44, FADES_AT = 48, WHOLE_AT = 50, JOINTS_AT = 52, LONG_AT = 60;
/* Slots for the meshes another bore reaches into (5.17m), in one uniform buffer made once; slot 0 is empty, for all
 * the others. A mesh's pieces are put nearest the camera first again once it has moved MEET_RESORT metres (where
 * more than CUT_MOST reach into it). */
const MEET_SLOTS = 64;
const MEET_RESORT = 40;
export const TUNNEL_VERTEX_LAYOUT = {
  arrayStride: 52,
  attributes: [
    { shaderLocation: 0, offset: 0, format: 'float32x3' },   // position
    { shaderLocation: 1, offset: 12, format: 'snorm16x4' },  // normal, material
    { shaderLocation: 2, offset: 20, format: 'float32' },    // metres along
    { shaderLocation: 3, offset: 24, format: 'float32x2' },  // across, up
    { shaderLocation: 4, offset: 32, format: 'float32x2' },  // Mercator from the mesh's origin
    { shaderLocation: 5, offset: 40, format: 'snorm16x4' },  // the way along
    { shaderLocation: 6, offset: 48, format: 'snorm16x2' },  // the bore: its middle, its width
  ],
};

export class TunnelsPass {
  static async create(device, { format, timer, tunnels, view, imagery, vector, frame }) {
    const module = await loadShader(device, 'tunnel',
      ['common.wgsl', 'atmosphere.wgsl', 'frame.wgsl', 'imagery.wgsl', 'vector.wgsl', 'cut.wgsl', 'bore.wgsl', 'tunnel.wgsl']);
    const slotLayout = device.createBindGroupLayout({
      label: 'tunnel-slot',
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
          buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: SLOT_BYTES } },
        // The other bores' pieces reaching into it (5.17m: MEET_SLOTS above).
        { binding: 1, visibility: GPUShaderStage.FRAGMENT,
          buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: CUT_SLOT_BYTES } },
        // The portals' grids of the ground as drawn (5.18u: CLIP_SLOTS above).
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'read-only-storage' } },
      ],
    });
    const layout = device.createPipelineLayout({ bindGroupLayouts: [frame.layout, slotLayout, imagery.layout, vector.layout] });
    const describe = (label, entryPoint) => ({
      label, layout,
      vertex: { module, entryPoint: 'vs', buffers: [TUNNEL_VERTEX_LAYOUT] },
      fragment: { module, entryPoint, targets: [{ format }] },
      primitive: { topology: 'triangle-list', cullMode: 'back', frontFace: 'ccw' },
      depthStencil: { format: DEPTH_FORMAT, depthWriteEnabled: true, depthCompare: 'greater' },
    });
    const [pipeline, clipPipeline, meetPipeline, ringPipeline] = await Promise.all([
      device.createRenderPipelineAsync(describe('tunnels', 'fs')),
      device.createRenderPipelineAsync(describe('tunnels-clip', 'fsClip')),
      device.createRenderPipelineAsync(describe('tunnels-meet', 'fsMeet')),
      device.createRenderPipelineAsync(describe('tunnels-ring', 'fsRing')),
    ]);
    // Diagnostics → Show tunnel joins (5.18e): fsMeet drawing what it leaves out, made the first time it is asked for.
    const showDescriptor = describe('tunnels-meet-show', 'fsMeet');
    showDescriptor.fragment.constants = { MEET_SHOW: 1 };
    return new TunnelsPass(device, { pipeline, clipPipeline, meetPipeline, ringPipeline, showDescriptor, slotLayout, timer, tunnels, view, imagery, vector, frame });
  }

  constructor(device, { pipeline, clipPipeline, meetPipeline, ringPipeline, showDescriptor, slotLayout, timer, tunnels, view, imagery, vector, frame }) {
    this.device = device;
    this.pipeline = pipeline;
    this.clipPipeline = clipPipeline;
    this.meetPipeline = meetPipeline;
    this.cutPipeline = meetPipeline;  // the one drawing the meshes others reach into: it, or showPipeline
    this.ringPipeline = ringPipeline;
    this.showDescriptor = showDescriptor;
    this.showPipeline = null;
    this.showWanted = false;
    this.showMaking = null;           // the joins view's pipeline being made
    this.showFailed = false;
    this.timer = timer;
    this.tunnels = tunnels;
    this.view = view;
    this.imagery = imagery;
    this.vector = vector;
    this.frame = frame;
    this.data = new Float32Array(MAX_TUBES * SLOT_FLOATS);
    this.words = new Uint32Array(this.data.buffer);
    this.buffer = device.createBuffer({
      label: 'tunnel-slots', size: MAX_TUBES * SLOT_STRIDE,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    // The meeting bores' pieces (5.17m), slot 0 empty for the meshes none reaches; which slot each draw has.
    this.meets = new CutSlots(device, 'tunnel-meet-slots', MEET_SLOTS, true);
    this.meetSlot = new Uint8Array(MAX_TUBES);
    // The portals' grids (5.18u), and whether a draw has one.
    this.clips = new Slots(CLIP_SLOTS);
    this.clipBuffer = device.createBuffer({
      label: 'tunnel-clips', size: CLIP_SLOTS * CLIP_SLOT_FLOATS * 4,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    this.clipped = new Uint8Array(MAX_TUBES);
    this.slots = device.createBindGroup({
      label: 'tunnel-slots', layout: slotLayout,
      entries: [
        { binding: 0, resource: { buffer: this.buffer, size: SLOT_BYTES } },
        { binding: 1, resource: { buffer: this.meets.buffer, size: CUT_SLOT_BYTES } },
        { binding: 2, resource: { buffer: this.clipBuffer } },
      ],
    });
    this.offsets = [0, 0];
    this.nearest = new TopK(MAX_TUBES);
    this.draws = [];              // the meshes drawn this frame, the nearest first
    this.without = 0;             // showing in view, but MAX_TUBES are nearer
    this.triangles = 0;           // drawn this frame, for the performance panel
    this.meetCut = true;          // Graphics → Diagnostics → Cut the ground along tunnels (render.js): off, no fsMeet
  }

  /** Graphics → Diagnostics → Show tunnel joins (render.js, 5.18e): what the meshes others reach into leave out is
   *  drawn, striped, instead (its pipeline made the first time; until it is ready they are drawn as before). */
  showJoins(on) {
    this.showWanted = on;
    if (on && !this.showPipeline && !this.showMaking && !this.showFailed) {
      this.showMaking = this.device.createRenderPipelineAsync(this.showDescriptor).then((p) => { this.showPipeline = p; })
        .catch((err) => { this.showFailed = true; console.warn(`[tunnels] no joins view: ${err.message}`); })
        .finally(() => { this.showMaking = null; this.showJoins(this.showWanted); });
      return;
    }
    this.cutPipeline = on && this.showPipeline ? this.showPipeline : this.meetPipeline;
  }

  update({ camera }) {
    this.draws.length = 0;
    this.triangles = this.without = 0;
    this.meets.begin();
    this.clips.begin();
    if (!camera || !this.tunnels.enabled) return;
    const p = camera.position, d = this.data, w = this.words, imagery = this.imagery, anchor = imagery.anchor;
    for (const m of this.tunnels.meshes) {
      const away = Math.hypot(m.center[0] - p[0], m.center[1] - p[1], m.center[2] - p[2]) - m.radius;
      if (!this.view.sphereVisible(m.center, m.radius) || (m.cut && !boreShows(m.cut.widest, away, this.view.pixelsPerRadian))) continue;
      m.priority = away;
      this.nearest.offer(m);
      this.without++;
    }
    this.nearest.drainSorted(this.draws);
    this.without -= this.draws.length;
    this.draws.forEach((m, i) => {
      const o = i * SLOT_FLOATS;
      d[o] = m.origin[0] - p[0];
      d[o + 1] = m.origin[1] - p[1];
      d[o + 2] = m.origin[2] - p[2];
      d[o + 3] = m.lampStep;
      // The mesh's Mercator positions are at the zoom it was built for; the photos' may differ.
      const scale = imagery.enabled ? 2 ** (imagery.zMax - m.zoom) : 1;
      d[o + 4] = m.mercOrigin[0] * scale - anchor.x;
      d[o + 5] = m.mercOrigin[1] * scale - anchor.y;
      d[o + 6] = scale;
      d[o + 7] = m.inside ? 1 : 0;
      d[o + 8] = m.portals[0];
      d[o + 9] = m.portals[1];
      d[o + 10] = m.lamp[0];
      d[o + 11] = m.lamp[1];
      d.set(m.lampColour, o + 12);
      w[o + 15] = m.look;
      d.set(m.wall, o + 16);
      d[o + 19] = m.lampSize;
      d[o + 20] = m.spring;
      // The lamps' light against daylight (the eye adapts to it inside: tunnels.js EYE).
      d[o + 21] = EYE.interior;
      // What it is for (5.17n, sections.js lookFor): the floor between its walkways, their height, its ventilation
      // ceiling's, its flags and ways; its vault's crown (5.18w: what hangs in the vault goes with it at a portal).
      d[o + 22] = m.inner;
      d[o + 23] = m.kerb;
      d[o + 24] = m.ceiling;
      w[o + 25] = m.flags;
      w[o + 26] = m.ways;
      d[o + 27] = m.crown ?? 0;
      // Its portals' grids of the ground as drawn (5.18u, tunnel.wgsl tOverGround): per end clipA, then per end clipB;
      // and where a road tunnel's walkways start by each, and its road's look in the open ends (clips.js frontOf); a
      // railway's walkways where they start further in (railKerbs).
      let clipped = false;
      d.set(m.whole, o + WHOLE_AT);
      packDaylight(m, w, o + JOINTS_AT);
      d[o + LONG_AT] = m.tube.length;
      for (let e = 0; e < 2; e++) {
        const g = m.tube?.clips?.[e], slot = g ? this.#clipSlot(m, e, g) : -1, a = o + CLIP_AT + 4 * e, b = o + CLIP_AT + 8 + 4 * e;
        if (slot < 0) { d.fill(0, a, a + 4); d.fill(0, b, b + 4); continue; }
        d[a] = g.d0; d[a + 1] = g.step; d[a + 2] = g.c0; d[a + 3] = g.cStep;
        d[b] = g.rows; d[b + 1] = g.cols; d[b + 2] = slot * CLIP_SLOT_FLOATS; d[b + 3] = g.top ? 5 : g.front ? (g.front.bare ? 3 : 2) : g.kerbs ? 4 : 1;
        const kerbs = g.front?.kerbs ?? g.kerbs;
        if (kerbs) d.set(kerbs, o + KERBS_AT + 2 * e);
        if (g.front) d[o + FADES_AT + e] = g.front.fade;
        clipped = true;
      }
      this.clipped[i] = clipped ? 1 : 0;
      const q = this.meetCut ? this.#meetOf(m, p) : null;
      this.meetSlot[i] = q ? Math.max(0, this.meets.take(q, q.frame)) : 0;
      this.triangles += m.indexCount / 3;
    });
    if (this.draws.length) this.device.queue.writeBuffer(this.buffer, 0, d, 0, this.draws.length * SLOT_FLOATS);
  }

  /* The slot the grid of mesh m's portal e is in on the GPU (written there when it came), or -1 where none is left. */
  #clipSlot(m, e, g) {
    const slot = this.clips.take(g);
    if (slot < 0 || !this.clips.changed) return slot;
    // (Its values, then a road tunnel's ways: what tunnel.wgsl cuts its floor and walkways by, 5.18x9; and its mouth.)
    const at = slot * CLIP_SLOT_FLOATS * 4, mouth = mouthRows(m.tube, e, g, m.origin);
    const write = (offset, a) => this.device.queue.writeBuffer(this.clipBuffer, at + offset, a.buffer, a.byteOffset, a.byteLength);
    write(0, g.values);
    if (g.ways) write(g.values.byteLength, g.ways);
    write(4 * MOUTH_AT, mouth);
    this.device.journal?.note('written', 'tunnel clip grid', g.values.byteLength + (g.ways?.byteLength ?? 0) + mouth.byteLength);
    return slot;
  }

  /* A mesh's pieces of the bores reaching into it (tunnels.js meetsOf: in its frame), the nearest CUT_MOST first,
   * or null. */
  #meetOf(m, camera) {
    const q = this.tunnels.meetsOf?.(m);
    if (!q) return null;
    if (!q.box) Object.assign(q, cutsReach(q.data), { sortedAt: null, id: ++meetIds });
    if (q.data.length > CUT_MOST * CUT_FLOATS) {
      const at = q.sortedAt;
      if (!at || Math.hypot(camera[0] - at[0], camera[1] - at[1], camera[2] - at[2]) > MEET_RESORT) {
        nearestFirst(q.data, q.frame, camera);
        q.sortedAt = [camera[0], camera[1], camera[2]];
        q.id = ++meetIds;
      }
    }
    return q;
  }

  record(encoder, colorView, depthView) {
    if (!this.draws.length) return;
    const d = this.desc ??= {
      label: 'tunnels',
      colorAttachments: [{ view: null, loadOp: 'load', storeOp: 'store' }],
      depthStencilAttachment: { view: null, depthLoadOp: 'load', depthStoreOp: 'store' },
      timestampWrites: undefined,
    };
    d.colorAttachments[0].view = colorView;
    d.depthStencilAttachment.view = depthView;
    d.timestampWrites = this.timer?.writes('tunnels');
    const pass = encoder.beginRenderPass(d);
    pass.setBindGroup(0, this.frame.bindGroup);
    pass.setBindGroup(2, this.imagery.bindGroup);
    pass.setBindGroup(3, this.vector.bindGroup);
    // Those nothing reaches into and with no portal's grid first (fs), then those with one (fsClip), then those with
    // others' pieces (fsMeet).
    const offsets = this.offsets;
    for (const kind of [0, 1, 2]) {
      let set = false;
      for (let i = 0; i < this.draws.length; i++) {
        if ((this.meetSlot[i] !== 0 ? 2 : this.clipped[i]) !== kind) continue;
        if (!set) { pass.setPipeline(kind === 2 ? this.cutPipeline : kind === 1 ? this.clipPipeline : this.pipeline); set = true; }
        const m = this.draws[i];
        offsets[0] = i * SLOT_STRIDE;
        offsets[1] = this.meetSlot[i] * CUT_SLOT_BYTES;
        pass.setBindGroup(1, this.slots, offsets);
        pass.setVertexBuffer(0, m.vbuf);
        pass.setIndexBuffer(m.ibuf, 'uint32');
        pass.drawIndexed(m.indexCount);
      }
    }
    // Their linings' ends round their mouths (5.18v, view.js #ring: with their tube's slot): whole (fs), then those of tubes
    // others reach into (fsRing, 5.22c).
    for (const meets of [false, true]) {
      let set = false;
      for (let i = 0; i < this.draws.length; i++) {
        const rings = (this.meetSlot[i] !== 0) === meets ? this.draws[i].tube?.rings : null;
        if (!rings) continue;
        for (const r of rings) {
          if (!r) continue;
          if (!set) { pass.setPipeline(meets ? this.ringPipeline : this.pipeline); set = true; }
          offsets[0] = i * SLOT_STRIDE;
          offsets[1] = this.meetSlot[i] * CUT_SLOT_BYTES;
          pass.setBindGroup(1, this.slots, offsets);
          pass.setVertexBuffer(0, r.vbuf);
          pass.setIndexBuffer(r.ibuf, 'uint32');
          pass.drawIndexed(r.indexCount);
        }
      }
    }
    pass.end();
  }
}

let meetIds = 0;
