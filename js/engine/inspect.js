/* inspect.js — what is in the middle of the picture, for the report key
 * (ui/report.js). Somebody points at a fault and presses it: how far away it
 * is comes from the depth drawn there, so anything that is drawn counts; then
 * the point in the world, and what is at that point with its number in the
 * data or its tile. So it is found again without a search.
 *
 * It runs only when asked: one texel of the last frame's depth, read back.
 */
import { ecefToGeodetic } from '../core/math.js';
import { loadShader } from './shaders.js';

const OFF_GROUND = 0.3;        // metres off the ground's height that still are the ground,
const OFF_GROUND_FAR = 0.01;   // and as many more for each metre it is away
const TUBE_WITHIN = 2;         // metres beside the room of a tube: its walls
const TUBE_ROOM = [-1, 12];    // metres over a tube's floor: from under its bed to the highest vault
const BOX_MARGIN = 0.3;        // metres round a building tile's box

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** Whether a point lies in the box of a tile of buildings or bridges. */
function inBox({ origin, east, north, up, boxMin, boxSize }, at) {
  const from = at.map((v, i) => v - origin[i]);
  return [east, north, up].every((axis, i) => {
    const p = dot(from, axis) - boxMin[i];
    return p > -BOX_MARGIN && p < boxSize[i] + BOX_MARGIN;
  });
}

export class Inspector {
  #pipeline = null;

  async #make(device) {
    const module = await loadShader(device, 'middle', ['middle.wgsl']);
    return device.createComputePipelineAsync({ label: 'middle', layout: 'auto', compute: { module, entryPoint: 'csMiddle' } });
  }

  /** The depth in the middle of the last frame: 0 where nothing is drawn. */
  async #depth(device, pipeline, frame) {
    const out = device.createBuffer({ label: 'middle', size: 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
    const back = device.createBuffer({ label: 'middle back', size: 4, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    const encoder = device.createCommandEncoder({ label: 'middle' }), pass = encoder.beginComputePass({ label: 'middle' });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, device.createBindGroup({ layout: pipeline.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: frame.depthView }, { binding: 1, resource: { buffer: out } }] }));
    pass.dispatchWorkgroups(1);
    pass.end();
    encoder.copyBufferToBuffer(out, 0, back, 0, 4);
    device.queue.submit([encoder.finish()]);
    await back.mapAsync(GPUMapMode.READ);
    const depth = new Float32Array(back.getMappedRange())[0];
    out.destroy();
    back.destroy();
    return depth;
  }

  /**
   * { what, distance (metres; null: the sky), lon, lat, height, ground (metres over it, null unknown), tile, tunnel
   * { key, wide, over (its floor) }, built } of what is in the middle of the picture. `layers`: the buildings' and bridges'.
   */
  async look({ device, frame, camera, near, ground, sample, terrain, tunnels, layers }) {
    const pipeline = await (this.#pipeline ??= this.#make(device));
    // The camera of the frame whose depth is read: both now, before anything moves on.
    const from = [...camera.position], along = [...camera.forward];
    const depth = await this.#depth(device, pipeline, frame);
    if (!(depth > 0)) return { what: 'the sky', distance: null };
    const distance = near / depth; // reverse-Z without a far plane
    const at = from.map((v, i) => v + along[i] * distance);
    const { lon, lat, height } = ecefToGeodetic(at, {});

    const over = ground.sample(lon, lat, sample) ? height - sample.height : null;
    const leaf = terrain.leafAt(lon, lat), bore = tunnels?.boreNear(lon, lat, TUBE_WITHIN, { tube: null, floor: height });
    const inside = bore && height - bore.floor > TUBE_ROOM[0] && height - bore.floor < TUBE_ROOM[1];
    const onGround = over !== null && Math.abs(over) < OFF_GROUND + OFF_GROUND_FAR * distance;
    const boxes = layers.flatMap((layer) => (layer.enabled ? layer.visible : []).filter((node) => node.gpu && inBox(node.gpu, at))
      .map((node) => ({ size: node.gpu.boxSize.reduce((a, b) => a * b, 1), name: `${layer.spec.id} ${node.url.split('/').slice(-3).join('/')}` })));
    const built = boxes.sort((a, b) => a.size - b.size)[0]?.name ?? null;
    return {
      what: inside && !onGround ? 'a tunnel' : onGround ? 'the ground' : built ? 'a building or a bridge' : 'something off the ground',
      distance, lon, lat, height, ground: over, tile: leaf ? `${leaf.z}/${leaf.x}/${leaf.y}` : null,
      tunnel: inside ? { key: bore.record.key, wide: 2 * bore.record.section.half, over: height - bore.floor } : null, built,
    };
  }
}
