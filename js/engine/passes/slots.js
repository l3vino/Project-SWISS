/* slots.js — what is drawn, each in a slot of its own of a GPU buffer made once, its slots all of one size (bound with
 * a dynamic offset, or read by their number): the ground's tiles and the tunnels' meshes with the bores' pieces that
 * reach them, the tunnels' portals with their grids (terrain.js, tunnels.js).
 *
 * A thing keeps its slot from frame to frame, so only what is new or has changed is written (5.22a; up to 5.18y a
 * buffer's slots were filled anew every frame in the order drawn, and written whole whenever that order changed). Where
 * none is free, a new one takes that of the thing drawn longest ago, never of one drawn this frame: asked for nearest
 * the camera first, the farthest go without.
 */

import { LruList } from '../lru.js';
import { CUT_FLOATS, CUT_MOST, CUT_HEADER, CUT_SLOT_FLOATS, CUT_SLOT_BYTES } from '../tunnels/cuts.js';

export class Slots {
  /** @param first  the lowest slot given: those under it are the caller's own */
  constructor(count, first = 0) {
    this.free = Array.from({ length: count }, (_, k) => first + count - 1 - k);
    this.held = new Map();        // thing → { thing, slot, version, lruPrev, lruNext }
    this.order = new LruList();   // the held, the one drawn longest ago first
    this.changed = false;         // whether the slot last taken is to be written
    this.used = 0;                // things drawn this frame with one, and without
    this.without = 0;
  }

  /** A new frame: nothing is drawn yet. */
  begin() {
    this.order.mark();
    this.used = this.without = 0;
  }

  /**
   * The slot of a thing drawn this frame, -1 where every one is drawn already. `changed` says whether to write it: the
   * thing has just got it, or it is another `version` of the thing than was written there.
   */
  take(thing, version = 0) {
    let h = this.held.get(thing);
    if (h) this.order.touch(h);
    else {
      let slot = this.free.pop();
      if (slot === undefined) {
        const old = this.order.stalest;
        if (!old) { this.without++; return -1; }
        this.order.remove(old);
        this.held.delete(old.thing);
        slot = old.slot;
      }
      h = { thing, slot, version: NaN, lruPrev: null, lruNext: null };
      this.held.set(thing, h);
      this.order.add(h);
    }
    this.changed = h.version !== version;
    h.version = version;
    this.used++;
    return h.slot;
  }
}

/** Slots of the bores' pieces (cuts.js, bore.wgsl CutSlot) in a uniform buffer. */
export class CutSlots {
  /** @param spare  whether slot 0 stays empty, for what no bore reaches but is drawn with a slot bound all the same */
  constructor(device, label, count, spare = false) {
    this.device = device;
    this.label = label;
    this.slots = new Slots(count, spare ? 1 : 0);
    this.data = new Float32Array(CUT_SLOT_FLOATS);
    this.words = new Uint32Array(this.data.buffer);
    this.buffer = device.createBuffer({ label, size: (count + (spare ? 1 : 0)) * CUT_SLOT_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.pieces = 0;              // of the slots drawn this frame (for the probe and a loss's report)
  }

  /** Slots drawn this frame, and what has none though a bore reaches it. */
  get used() { return this.slots.used; }
  get without() { return this.slots.without; }

  begin() {
    this.slots.begin();
    this.pieces = 0;
  }

  /**
   * The slot of a list of pieces, in frame `f` (cuts.js cutsInFrame), or -1 where none is left.
   * @param q  { data (CUT_FLOATS each, the nearest the camera first where they are more than CUT_MOST), top and box (how
   *           far they reach: cuts.js cutsReach), id (another one whenever they change) }
   */
  take(q, f) {
    const slot = this.slots.take(q, q.id);
    if (slot < 0) return -1;
    const n = Math.min(CUT_MOST, q.data.length / CUT_FLOATS);
    if (this.slots.changed) this.#write(slot, q, f, n);
    this.pieces += n;
    return slot;
  }

  #write(slot, q, f, n) {
    const d = this.data, floats = CUT_HEADER + n * CUT_FLOATS;
    d.set(f.east, 0); this.words[3] = n;
    d.set(f.north, 4); d[7] = q.top;
    d.set(f.up, 8); d[11] = 0;
    d.set(q.box, 12);
    d.set(q.data.subarray(0, n * CUT_FLOATS), CUT_HEADER);
    this.device.queue.writeBuffer(this.buffer, slot * CUT_SLOT_BYTES, d, 0, floats);
    this.device.journal?.note('written', this.label, floats * 4);
  }
}
