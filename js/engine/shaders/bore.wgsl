// bore.wgsl — the bores of tunnels reaching a tile of the ground, or a tube's mesh, as a slot of pieces (cut.wgsl Cut)
// in a uniform buffer made once, bound with a dynamic offset (group 1, binding 1). Joined after cut.wgsl, before
// terrain.wgsl (the ground cut along every bore, 5.17k) and tunnel.wgsl (a tube left out where it lies inside another's
// bore, 5.17m).
//
// 5.17e had the ground's pieces in a storage buffer of every tile's after one another, rewritten and at times made
// again as it grew, and on his GPU, an RTX 2080 Ti, the device was reset from then on. A slot: its frame (east,
// north and up at its middle, from the origin its vertices are relative to), how many pieces, how far they reach
// (top, box), and up to CUT_MOST pieces, the nearest the camera first.
const CUT_MOST : u32 = 63u;   // cuts.js CUT_MOST (5.22a: 31, and a tile at Lugano's station needed 37)
struct CutSlot {
  east  : vec3f,
  count : u32,
  north : vec3f,
  top   : f32,
  up    : vec3f,
  _p0   : f32,
  box   : vec4f,   // least east, north, most east, north its pieces reach
  list  : array<Cut, CUT_MOST>,
};
@group(1) @binding(1) var<uniform> cutSlot : CutSlot;

// A point (`rel`: metres from the slot's origin, earth-centred axes) in the slot's frame, and whether it lies within
// the reach of its pieces at all (their box and their top: most pixels do not, and look at none of them).
fn slotPoint(rel : vec3f) -> vec4f {
  let p = vec3f(dot(rel, cutSlot.east), dot(rel, cutSlot.north), dot(rel, cutSlot.up));
  let near = !(p.z > cutSlot.top || any(p.xy < cutSlot.box.xy) || any(p.xy > cutSlot.box.zw));
  return vec4f(p, select(0.0, 1.0, near));
}
