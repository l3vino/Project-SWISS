// cut.wgsl — a stretch of a tunnel's bore (js/engine/tunnels/cuts.js, CUT_FLOATS a piece), and whether a point lies in
// it: the one test for the ground (terrain.wgsl), a tube's mesh along the others it runs into (tunnel.wgsl), both with
// their pieces in a slot (bore.wgsl), and what is built (buildings.wgsl; up to 5.18y a copy of its own, which knew
// nothing of a bored tube's round foot).
//
// A piece runs from a to b, its middle at its floor. Its outline at each end (sections.js outlineAt), across its own
// way (cuts.js pushPiece): half its width up to `top` (its walls), the arch over them (archY its ellipse's middle,
// archA its half-width, archH its half-height; archA 0: a flat roof at `top`). Since 5.17n exactly the room the mesh
// has (tunnel.c): beside the floor, beyond `inner`, the walkways `kerb` high, the room on them; under the arch's middle
// a bored tube's lower half `lowR` high (not stretched up with a wide bore).
//
// Its ends (5.22a): where the bore turns, two pieces meet on the plane half-way between their ways, so each end leans
// with it, further on at the outside of the turn and less far at the inside (a wall's `half × tan(half the turn)`), as
// the mesh's rings stand there (tunnel.c); and a point is given as much of each end as its share of the way between
// those two planes: the room between two of the mesh's rings, straight from the one to the other as its walls are. Up
// to 5.18y each was a square box reaching a quarter metre on past its ends: outside a turn a wedge of ground was in
// neither, 2.2 m wide at a 35° bend of a passage at Lugano's station.
struct Cut {
  a     : vec3f,
  halfA : f32,
  b     : vec3f,
  halfB : f32,
  outA  : vec4f,   // top, archY, archA, archH at a
  outB  : vec4f,   // and at b
  low   : vec4f,   // inner at a, inner at b, kerb, lowR (0: archH under the middle too; and whose floor stays: staysOf)
  ends  : vec4f,   // metres it runs on before a and past b (0: the bore ends there), and how much further for each
                   // metre right of its way
};

// In a mesh's slot of the bores meeting it: whose floor and ceiling stay whole where the two rooms meet, neither's (0), the
// piece's bore's (STAYS_BORE), the mesh's own (STAYS_MESH): cuts.js meetOf, STAYS_STEP times it more on lowR.
const STAYS_STEP : f32 = 100.0;
const STAYS_BORE : f32 = 1.0;
const STAYS_MESH : f32 = 2.0;
fn staysOf(c : Cut) -> f32 { return floor(c.low.w / STAYS_STEP); }

// Metres under a flat roof a room shrunk by more than that still reaches (cutAt, `grow` under 0).
const ROOF_IN : f32 = 0.05;

// Where a point of the pieces' frame lies along one, on the level.
struct OnCut {
  right  : f32,    // metres right of its way
  share  : f32,    // its share of the way from the one end to the other, 0 to 1
  way    : vec2f,  // its way, east and north
  within : bool,   // between its ends
};
fn onCut(c : Cut, p : vec2f) -> OnCut {
  let ab = c.b.xy - c.a.xy;
  let len = max(length(ab), 1e-3);
  let way = ab / len;
  let at = p - c.a.xy;
  let along = dot(at, way);
  let right = dot(at, vec2f(way.y, -way.x));
  // Where its ends lie, that far right of its way.
  let start = -c.ends.z * right;
  let stop = len + c.ends.w * right;
  let within = along >= start - c.ends.x && along <= stop + c.ends.y;
  return OnCut(right, clamp((along - start) / max(stop - start, 1e-3), 0.0, 1.0), way, within);
}

// A point of the pieces' frame against one: x its height over the piece's floor there, y over what it stands on there
// (beside the floor the walkways' top), z 1 where it lies along the piece and within its outline: within its walls up to
// their top, or under its arch; else 0. Below the floor counts as within: the caller says from how far under it.
// `grow`: metres more all round (less, where negative); `fit`: times the arch's radii (a mesh's arch is a polygon inside
// its ellipse, by under 1 % of its radii); `solid`: what stands beside the floor counts as within too (the ground and
// what is built go from all of the tube; a room is what is over it, tunnel.wgsl inMeets): a bored tube's walkways stand
// inside its circle, beside its floor's box (5.18m: there the ground showed through them by a mouth, the Ceneri base
// tunnel's).
fn cutAt(c : Cut, p : vec3f, grow : f32, fit : f32, solid : bool) -> vec3f {
  let on = onCut(c, p.xy);
  if (!on.within) { return vec3f(0.0); }
  let t = on.share;
  let h = p.z - mix(c.a.z, c.b.z, t);
  let across = abs(on.right);
  let o = mix(c.outA, c.outB, t);
  let over = h - select(0.0, c.low.z, across > mix(c.low.x, c.low.y, t) + grow);
  // Within its walls, up to their top. A room made smaller (`grow` under 0) keeps that height: under an arch it goes on
  // from there, under a flat roof it ends ROOF_IN short of it (5.22a: lowered by `grow` too, a band half a metre high
  // under the arch's foot was in neither, and bits of a stair's walls and ceiling hung across the passage it meets).
  let wallTop = o.x + max(grow, select(-ROOF_IN, 0.0, o.z > 0.0));
  if (h <= wallTop && across <= mix(c.halfA, c.halfB, t) + grow) { return vec3f(h, over, 1.0); }
  // Or else under its arch (for `solid`, under its walls' top too where its lower half is round).
  let lowR = c.low.w - STAYS_STEP * staysOf(c);
  if ((h <= o.x && !(solid && lowR > 0.0)) || o.z <= 0.0) { return vec3f(h, over, 0.0); }
  let lower = select(o.w, lowR, h < o.y && lowR > 0.0);
  let ex = across / max(o.z * fit + grow, 0.01);
  let ey = (h - o.y) / max(lower * fit + grow, 0.01);
  return vec3f(h, over, select(0.0, 1.0, ex * ex + ey * ey <= 1.0));
}
