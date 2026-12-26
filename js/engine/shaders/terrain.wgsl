// terrain.wgsl — the ground. Joined after common.wgsl, frame.wgsl,
// imagery.wgsl and vector.wgsl.
//
// Vertices arrive as offsets from their own tile's origin, and the tile
// uniform carries that origin already made relative to the camera. Adding the
// two in float32 is exact enough because both are small; the large numbers
// were cancelled out in double precision before anything reached the GPU.
//
// The same trick places imagery: each tile carries its mapping onto the
// imagery's pixel grid relative to an anchor near the camera, and every
// vertex computes its own Mercator position from its tile coordinates.
//
// All colours here are linear light; present() makes them display values.

// A tunnel portal the terrain is opened at (js/engine/tunnels/tunnels.js,
// fit.js): inside the tunnel's outline as drawn (sections.js outlineAt: a
// rectangle up to `spring`, the arch's ellipse over it), from its mouth
// to `depth` metres in (where the
// ground is over the vault, never past the tube), bending with the tube,
// and above its floor (the tube's floor is there from the mouth in: the
// road running in, pinned a hair under it, stays under it; 5.17c kept the
// ground within 0.3 m over the floor, a sliver standing in the mouth).
struct Portal {
  origin : vec3f,   // the mouth's floor minus the camera, metres
  grade  : f32,     // the floor's rise per metre into the tunnel
  inward : vec3f,   // into the tunnel, level, earth-centred
  half   : f32,     // half the outline's width up to `spring`, metres
  right  : vec3f,   // right of the way in
  spring : f32,     // metres up the rectangle reaches
  up     : vec3f,
  bend   : f32,     // the middle turns right: bend · along² / 2 metres
  offset : f32,     // the opening's middle at the mouth, metres right of `origin`
  depth  : f32,
  clear  : f32,     // the headroom its tube needs, metres (roofOver; 0: none given)
  archY  : f32,     // the arch: its ellipse's middle (metres up), half-width and half-height; archA 0: a flat roof
  archA  : f32,
  archH  : f32,
};

struct Tile {
  originRel : vec3f,   // tile origin minus camera position, metres
  level     : f32,     // quadtree level, for the debug view
  rect      : vec4f,   // west, south, east, north, degrees
  heights   : vec2f,   // min, max, metres
  mercX     : vec2f,   // west edge and width, imagery reference pixels
  mercY     : vec3f,   // y(v) = x + y v + z v^2, imagery reference pixels
  mask      : u32,     // quarters drawn by finer children instead: bit 0 east, bit 1 north; bits 8, 9: portals[0], [1] used;
                       // bit 10: the bores reaching it are in its cut slot (track.wgsl: the track left out inside them)
  portals   : array<Portal, 2>,
};

@group(1) @binding(0) var<uniform> tile : Tile;

// The ground cut along a tunnel's whole bore (5.17k): bore.wgsl's slot of the pieces reaching this tile (cutSlot), each
// asked by cut.wgsl's test (cutAt).

struct VSOut {
  @builtin(position) clip   : vec4f,
  @location(0)       world  : vec3f,   // relative to the camera
  @location(1)       normal : vec3f,
  @location(2)       height : f32,
  @location(3)       uv     : vec2f,
  @location(4)       skirt  : f32,
  @location(5)       merc   : vec2f,   // imagery reference pixels from the anchor
  @location(6) @interpolate(flat) mask  : u32,
  @location(7) @interpolate(flat) level : f32,
  @location(8)       rel    : vec3f,   // from the tile's origin, metres (earth-centred axes): for the bore cut
};

// Octahedral decode. The encoded pair is not a unit vector until this runs,
// so the normalise at the end is required, not defensive.
fn octDecode(e : vec2f) -> vec3f {
  var v = vec3f(e.x, e.y, 1.0 - abs(e.x) - abs(e.y));
  if (v.z < 0.0) {
    let s = vec2f(select(-1.0, 1.0, v.x >= 0.0), select(-1.0, 1.0, v.y >= 0.0));
    v = vec3f((1.0 - abs(vec2f(v.y, v.x))) * s, v.z);
  }
  return normalize(v);
}

@vertex
fn vs(@location(0) position : vec3f,
      @location(1) normal   : vec2f,
      @location(2) uvhs     : vec4f) -> VSOut {
  var out : VSOut;
  out.world  = position + tile.originRel;
  out.rel    = position;
  out.clip   = frame.viewProj * vec4f(out.world, 1.0);
  out.normal = octDecode(normal);
  out.height = mix(tile.heights.x, tile.heights.y, uvhs.z);
  out.uv     = uvhs.xy;
  out.skirt  = uvhs.w;
  // Longitude is linear in Mercator; latitude follows the tile's fitted curve.
  let v = uvhs.y;
  out.merc = vec2f(tile.mercX.x + uvhs.x * tile.mercX.y,
                   tile.mercY.x + v * (tile.mercY.y + v * tile.mercY.z));
  out.mask = tile.mask;
  out.level = tile.level;
  return out;
}

// Where no imagery exists: a rough Swiss cross-section by altitude and slope.
// Slope matters as much as altitude, because anything steep enough sheds both
// soil and snow.
fn groundColour(height : f32, slope : f32) -> vec3f {
  let meadow = vec3f(0.0319, 0.0562, 0.0185);
  let forest = vec3f(0.0151, 0.0283, 0.0116);
  let rock   = vec3f(0.0783, 0.0703, 0.0597);
  let scree  = vec3f(0.1357, 0.1246, 0.1072);
  let snow   = vec3f(0.7446, 0.7914, 0.8378);

  var c = mix(meadow, forest, smoothstep(450.0, 900.0, height));
  c = mix(c, scree, smoothstep(1750.0, 2350.0, height));
  c = mix(c, snow, smoothstep(2500.0, 2900.0, height));
  c = mix(c, rock, smoothstep(0.72, 0.42, slope));
  return c;
}

// How far a cut or fill face looks away from the road for its colours
// (metres): past the face's top on most cuts, past its toe on most fills.
const FACE_LOOK_M : f32 = 3.0;

// A face the photo cannot show (taken from above, its pixels smear down a
// cliff, or over the face cut beside a road): its colours blurred to a
// metre or more (`blur`, photoBlur's, taken from the ground beside a cut or
// fill), with a grain on the face and its height, anchored to the map:
// rock's for `rock` 1, earth's (fainter) for 0. The grain is the face seen
// from the east or west (north and height) and from the north or south
// (east and height), blended by which way the face looks, so its beds stay
// level however the triangles turn: one direction along the face per
// pixel, as 5.16b first had it, bent them into chevrons where two
// triangles met.
fn faceLook(merc : vec2f, height : f32, n : vec3f, blur : vec4f, rock : f32) -> vec3f {
  let base = select(vec3f(0.075, 0.070, 0.062), blur.rgb, blur.w > 0.0);
  // Metres east and north from a point fixed on the map (the anchor's
  // reference pixel, wrapped every 65536 of them).
  let whole = floor(merc);
  let wrapped = (vtInfo.anchor + vec2u(vec2i(whole))) & vec2u(65535u);
  let p = (vec2f(wrapped) + (merc - whole)) * vtMetresPerRef() * vec2f(1.0, -1.0) + vec2f(16384.0);
  let h = abs(vec2f(dot(n, frame.east), dot(n, frame.north)));
  let h4 = h * h * h * h + vec2f(1e-6);
  let w = h4 / (h4.x + h4.y);
  // Four octaves, each seen both ways: grains of 0.6 and 1.7 m, beds 6 m
  // long and 1.2 m high, blocks of 5 m.
  var scale = array<vec2f, 4>(vec2f(0.6), vec2f(1.7), vec2f(6.0, 1.2), vec2f(5.0));
  // (5.17t: the beds a third as strong, the whole half as strong: a cutting's face read as a striped curtain, his
  // screenshot by Giubiasco.)
  var weight = array<f32, 4>(0.30, 0.25, 0.08, 0.15);
  var g = 0.0;
  for (var i = 0u; i < 8u; i++) {
    let k = i >> 1u;
    let east = (i & 1u) == 1u;
    let uv = vec2f(select(p.y, p.x, east), height + 8192.0);
    g += weight[k] * select(w.x, w.y, east) * (vtNoise(uv / scale[k], 65536u) - 0.5);
  }
  return base * (1.0 + g * mix(0.5, 0.9, rock));
}

// `front`: always, but while the camera is inside a tunnel (passes/terrain.js `underground`, 5.18j): then every tile
// is drawn from both sides, and the ground over the tunnel met from beneath is dark rock (UNDER_LIGHT), so a gap
// between tubes where they meet shows rock, not the sky through the mountain (by the Ceneri junction, 100 m under the
// ground, only the tiles near the bores' shallow ends were drawn from both sides).
@fragment
fn fs(in : VSOut, @builtin(front_facing) front : bool) -> @location(0) vec4f {
  let dmx = dpdx(in.merc);
  let dmy = dpdy(in.merc);
  let facet = facetOf(in.world);
  var seen = in;
  if (!front) { seen.normal = -in.normal; }
  return shade(seen, dmx, dmy, !front, facet, noBore());
}

// How lit the ground met from beneath is: half lit, as by a tunnel's mouth (fsPortal, fsCut); set lower for the
// pipelines drawn while the camera is deep in a tunnel (passes/terrain.js DEEP_UNDER_LIGHT, 5.18j: from 100 m under the
// Ceneri junction a gap between its tubes looked onto the ground by its portals from beneath, a pale patch).
override UNDER_LIGHT : f32 = 0.5;

// For a tile only partly replaced by finer children: the quarters they cover
// are left to them. Only these few tiles pay for the discard, which would
// otherwise cost every terrain pixel its early depth test.
@fragment
fn fsMasked(in : VSOut, @builtin(front_facing) front : bool) -> @location(0) vec4f {
  // Derivatives first, while control flow is still uniform.
  let dmx = dpdx(in.merc);
  let dmy = dpdy(in.merc);
  let facet = facetOf(in.world);
  let quarter = select(0u, 1u, in.uv.x >= 0.5) | select(0u, 2u, in.uv.y >= 0.5);
  if (((in.mask >> quarter) & 1u) != 0u) { discard; }
  var seen = in;
  if (!front) { seen.normal = -in.normal; }
  return shade(seen, dmx, dmy, !front, facet, noBore());
}

// The ground over a tunnel's tube that stays as its roof (5.18u: a tube is the air through the hill, his words on
// 5.18t: "A tunnel is just essentially air that goes through a mountain"): where it lies the headroom the tube needs
// (`clear`, its kind's clearance) and ROOF_UNDER more over the floor and lies level (its triangle tilted under
// ROOF_STEEP's angle: not the hillside the tube comes out of), nothing of the ground is left out, and what of the tube
// stands over it is not drawn (tunnel.wgsl tOverGround): the flat ground over a short tube's too high vault. (5.18u's
// first build opened all of the ground inside the bore: over the Ceneri base tunnel's north portal the flat ground 9 m
// over the floor, its 22 m wide vault 15 m high, stood open, a pit onto its tracks.) A hillside steeper than that is
// opened all round the tube, its lining standing out of it there (5.18v, his choice: "ring sticking out": clips.js
// ringMesh; 5.18u kept slopes up to 55°, and the opening ended at the headroom's height on them). `gentle`: the
// pixel's triangle lies within ROOF_STEEP of level (facing). From above only (inBore): seen from beneath, from inside
// the tube or in through its mouth, its own vault is its roof. (IN_TUNNEL: the eye is under a vault, passes/terrain.js.
// From there a slope up over the tube is seen from above too, once the ground in front of it is left out; another tube's
// roof, seen out of a mouth, lies under the eye.)
const ROOF_UNDER : f32 = 0.5;
const ROOF_STEEP : f32 = 0.94;   // cos 20°
override IN_TUNNEL : bool = false;
fn roofOver(h : f32, clear : f32, gentle : bool) -> bool {
  return gentle && clear > 0.0 && h >= clear + ROOF_UNDER;
}
// How a pixel's triangle lies and from where it is seen: the cosine of its slope, under 0 from beneath. (By the triangle
// as seen, not by which way round its corners go: slivers along a tile's edge are wound either way.)
fn facing(facet : vec3f, world : vec3f) -> f32 {
  let up = dot(normalize(facet), localUp(world));
  return select(up, -up, dot(facet, world) > 0.0);
}

// Whether a point (camera-relative) is inside a portal's opening: its
// outline exactly (a couple of centimetres more, so no sliver of ground is
// left on the tunnel's walls; any more would open the ground beside them);
// not where it is the tube's roof (roofOver).
fn inPortal(p : Portal, world : vec3f, gentle : bool) -> bool {
  let d = world - p.origin;
  let along = dot(d, p.inward);
  if (along < 0.0 || along > p.depth) { return false; }
  let a = dot(d, p.right) - p.offset - 0.5 * p.bend * along * along;
  let h = dot(d, p.up) - p.grade * along;
  if (h < 0.02 || roofOver(h, p.clear, gentle)) { return false; }
  if (h <= p.spring) { return abs(a) <= p.half + 0.02; }
  if (p.archA <= 0.0) { return false; }
  let x = a / (p.archA + 0.02);
  let y = (h - p.archY) / (p.archH + 0.02);
  return x * x + y * y <= 1.0;
}

// For a tile a tunnel portal touches: the ground inside the tunnel's
// opening is left out, so the tunnel shows through it. Also does fsMasked's
// work: these few tiles pay for the discard, which would otherwise cost
// every terrain pixel its early depth test. Drawn from both sides (the
// pipeline culls nothing): seen from inside a tunnel, or through one, the
// ground round its portal (an embankment's slope beside the way out) is
// above the line of sight, met from beneath; shown as the earth it is, dark
// rock in its own shade (5.17c showed the photo of what lies over it, a
// road's asphalt and lines, lit from below: it read as sky), not seen
// through. From above nothing changes: a height field's first surface on
// any ray from over it is a front face.
@fragment
fn fsPortal(in : VSOut, @builtin(front_facing) front : bool) -> @location(0) vec4f {
  let dmx = dpdx(in.merc);
  let dmy = dpdy(in.merc);
  let facet = facetOf(in.world);
  let gentle = abs(facing(facet, in.world)) >= ROOF_STEEP;
  let quarter = select(0u, 1u, in.uv.x >= 0.5) | select(0u, 2u, in.uv.y >= 0.5);
  if (((in.mask >> quarter) & 1u) != 0u) { discard; }
  if (((in.mask >> 8u) & 1u) != 0u && inPortal(tile.portals[0], in.world, gentle)) { discard; }
  if (((in.mask >> 9u) & 1u) != 0u && inPortal(tile.portals[1], in.world, gentle)) { discard; }
  var seen = in;
  if (!front) { seen.normal = -in.normal; }
  return shade(seen, dmx, dmy, !front, facet, noBore());
}

// Whether a point of the ground is inside a tunnel's bore (the slot's pieces): within its walls up to their top,
// or under its arch; a couple of centimetres more, so no sliver of ground is left on its walls; from FLOOR_UNDER under
// its floor up, or beside it its walkways' top (ground lying at the floor's height inside a tube, as by a portal,
// showed through its floor in patches and on its entrance: the two at one depth; the road running in, pinned a hair
// under the floor at the portal, is outside the bore and stays). 1 inside one (left out); 2 on the floor of an open
// approach in front of a tube (5.17n, cuts.js addAprons: a piece with a negative kerb), within APRON_TOP of it; else 0.
// (5.17o dug the ground over the floor out of each portal away here too: holes, the ground being a surface with
// nothing under it.) Not the ground that is the tube's roof (roofOver: the terrain's pieces carry the headroom their
// tube needs where the others carry its walkways' height, cuts.js cutsInFrame), seen from above (`lies`: facing; `eye`:
// metres the eye is over it): from beneath the tube is whole, that ground left out and its vault drawn over it
// (tunnel.wgsl tFromBeneath; 5.22a: up to then dark pieces of the ground hung under the ceiling wherever its grid was
// not sure of that roof, at Lugano's station 1 to 10 m in from a passage's mouth). The piece MOUTH_PAST past a tube's
// mouth cuts from its low.x over the floor (cuts.js STRIP_FROM, 5.18v; the terrain's other pieces carry 0 there: from
// FLOOR_UNDER under it), so the ground the way runs on stays between the mouth and the way out; and for the open track
// (`track`: track.wgsl) it is no part of the bore, which it runs on up to the tube's own. Where a passage is open to the
// sky (its pieces' low.y 1, cuts.js FLAG_OPEN) the ground ends right at its walls: a couple of centimetres outside them
// it left a black slit round every stair, inside them a line of ground, and of its tiles' skirts, in front of the wall.
//
// In front of where a road tunnel's hillside starts (5.18x's third fix, his words on 5.18x: "in locarno there is this
// weird 'floating' piece at the entrance": Solduno's portal is mapped 4 to 5.5 m in front of the cliff, and from there
// on its floor and kerbs lay on the road, the ground under them cut away) the ground stays (cuts.js addFronts: pieces
// with a kerb of −3 or −4 along the bore from its mouth in): across its floor what lies under the floor, and what lies
// gently up to FRONT_LEVEL over it (however it slopes up to where its hillside starts, its outline's archA metres in
// from the mouth: cuts.js withFrontFlat; at Solduno a 10 cm step in it was left out as a hillside's foot, a hole in
// the road at the mouth), as the road (BORE_ROAD: the photo shows what stands over the real one there), and
// beside it what lies under its kerbs' top. The tube starts where the ground rises over that (clips.js, from the ground
// as drawn: the same ground).
const FLOOR_UNDER : f32 = 0.3;
const APRON_TOP : f32 = 0.6;
const APRON_RGB : vec3f = vec3f(0.16, 0.15, 0.13);   // ballast, a road's shoulder
const FRONT_LEVEL : f32 = 0.3;                       // clips.js, fit.js FACE_LEVEL
const FRONT_EDGE : f32 = 0.05;                       // metres past the road's edge it is drawn, fading out
const BORE_NONE  : u32 = 0u;
const BORE_CUT   : u32 = 1u;   // inside a bore: left out
const BORE_APRON : u32 = 2u;   // the floor of a railway's open approach
const BORE_ROAD  : u32 = 3u;   // the road in front of a road tunnel
struct Bore {
  what : u32,
  ways : u32,     // BORE_ROAD: the road's ways, 1 or 2
  road : vec4f,   // and the point on it: metres from its middle (right of `way`), along it (as its tube's), in from the
                  // tube's mouth, half its width
  way  : vec2f,   // the way in, east and north
};
fn inBore(rel : vec3f, lies : f32, eye : f32, track : bool) -> Bore {
  var out : Bore;
  let gentle = abs(lies) >= ROOF_STEEP;
  let q = slotPoint(rel);
  if (q.w == 0.0) { return out; }
  let last = min(cutSlot.count, CUT_MOST);
  var found = BORE_NONE;
  var stays = false;
  for (var i = 0u; i < last; i++) {
    let c = cutSlot.list[i];
    if (c.low.z < -1.5) {
      // The ground in front of a road tunnel: along the piece, across it and over its floor.
      let on = onCut(c, q.xy);
      let t = on.share;
      let x = on.right;
      let h = q.z - mix(c.a.z, c.b.z, t);
      let inner = mix(c.low.x, c.low.y, t);
      let within = !track && on.within && abs(x) <= mix(c.halfA, c.halfB, t) + 0.02;
      let level = h < 0.02 || ((gentle || -mix(c.outA.w, c.outB.w, t) < c.outA.z) && h <= FRONT_LEVEL);
      stays = stays || (within && select(h <= max(c.low.w, 0.02), level, abs(x) <= inner));
      if (within && abs(x) <= inner + FRONT_EDGE && abs(h) <= FRONT_LEVEL) {
        out.what = BORE_ROAD;
        out.ways = u32(round(-2.0 - c.low.z));
        out.road = vec4f(x, mix(c.outA.y, c.outB.y, t), -mix(c.outA.w, c.outB.w, t), inner);
        out.way = on.way;
      }
      continue;
    }
    let apron = c.low.z < 0.0;
    let clear = max(c.low.z, 0.0);
    let strip = !apron && c.low.x > 0.0;
    let lowest = select(-FLOOR_UNDER, c.low.x, strip);
    // (From under the floor all across, under the walkways too, not from under their tops beside it: 5.18m, by a
    // tube's mouth with no cutting round it any more the ground showed in slivers along the walkways' kerbs.)
    let r = cutAt(c, q.xyz, select(0.02, 0.0, apron || c.low.y > 0.5), 1.0, true);
    // (No early way out of the loop: one count of steps for every pixel.)
    let inside = r.z > 0.0 && !(strip && track);
    // (Past its mouth, the strip, the tube has no vault: the ground there stays seen from beneath too.)
    let within = IN_TUNNEL && r.x + eye < max(c.outA.x, c.outA.y + c.outA.w);
    let roof = (strip || (lies > 0.0 && !within)) && roofOver(r.x, clear, gentle);
    if (inside && !apron && r.x >= lowest && !roof) { found = BORE_CUT; }
    if (inside && apron && r.x >= -APRON_TOP && found == BORE_NONE) { found = BORE_APRON; }
  }
  if (!(stays && out.what == BORE_ROAD)) { out.what = select(found, BORE_NONE, stays); }
  return out;
}

// For a tile a tunnel's bore reaches (5.17k): the ground inside the bore is left out, all along it, so the tunnel
// shows through it at its mouth and nothing of the ground stands inside it (5.17d's openings, fsPortal, reach a few
// metres into a portal and two to a tile). Drawn from both sides as fsPortal is.
@fragment
fn fsCut(in : VSOut, @builtin(front_facing) front : bool) -> @location(0) vec4f {
  let dmx = dpdx(in.merc);
  let dmy = dpdy(in.merc);
  let facet = facetOf(in.world);
  let quarter = select(0u, 1u, in.uv.x >= 0.5) | select(0u, 2u, in.uv.y >= 0.5);
  if (((in.mask >> quarter) & 1u) != 0u) { discard; }
  let bore = inBore(in.rel, facing(facet, in.world), -dot(in.world, localUp(in.world)), false);
  if (bore.what == BORE_CUT) { discard; }
  var seen = in;
  if (!front) { seen.normal = -in.normal; }
  return shade(seen, dmx, dmy, !front, facet, bore);
}

// The ground where no bore reaches (fs, fsMasked, fsPortal).
fn noBore() -> Bore { var out : Bore; return out; }

// The triangle's own normal (unnormalised, either way round), from how the position changes across the pixel.
fn facetOf(world : vec3f) -> vec3f {
  return cross(dpdx(world), dpdy(world));
}

// `under`: the ground met from beneath (fsPortal, fsCut). `facet`: facetOf, its triangle's own normal. `bore`: where it
// lies against the tunnels' bores (fsCut, inBore): the floor of an open approach in front of a tube, the road there.
fn shade(in : VSOut, dmx : vec2f, dmy : vec2f, under : bool, facet : vec3f, bore : Bore) -> vec4f {
  let photo = sampleImagery(in.merc, dmx, dmy);

  let n = normalize(in.normal);
  let up = localUp(in.world);
  let slope = dot(n, up);
  let modelled = modelledLight(n);

  var albedo : vec3f;
  var light = modelled;
  if (frame.debugMode == 1u) {
    albedo = (n * 0.5 + 0.5) * (n * 0.5 + 0.5);
  } else if (frame.debugMode == 2u) {
    let t = clamp(in.height / 4600.0, 0.0, 1.0);
    albedo = vec3f(t, t * t, 1.0 - t) * vec3f(t, t * t, 1.0 - t);
  } else if (frame.debugMode == 4u) {
    albedo = select(vec3f(0.02), levelColour(photo.level), photo.found > 0.0);
  } else if (frame.debugMode == 5u) {
    // Terrain levels: a hue per quadtree level, with each tile outlined.
    let edge = min(min(in.uv.x, 1.0 - in.uv.x), min(in.uv.y, 1.0 - in.uv.y));
    albedo = mix(vec3f(0.01), levelColour(in.level), smoothstep(0.0, 0.01, edge));
  } else if (under && bore.what != BORE_ROAD) {
    // The earth beside a tunnel's mouth, from inside it: rock, half lit (deep in a tunnel, hardly: UNDER_LIGHT).
    albedo = faceLook(in.merc, in.height, n, vec4f(0.0), 1.0);
    light = modelledLight(up) * UNDER_LIGHT;
  } else if (bore.what == BORE_ROAD) {
    // The road in front of a road tunnel (vector.wgsl vtFrontRoad), fading in from the photo's at the tube's mouth. It
    // is level, whichever way its ground faces (the hillside's foot comes up through it 2 cm before it is left out:
    // from inside, as rock seen from beneath, that was a thin black line across the road).
    let mpr = vtMetresPerRef();
    let dx = vec2f(dmx.x, -dmx.y) * mpr;
    let dy = vec2f(dmy.x, -dmy.y) * mpr;
    let right = vec2f(bore.way.y, -bore.way.x);
    let fa = max(abs(dot(dx, right)) + abs(dot(dy, right)), 1e-3);
    let fw = max(abs(dot(dx, bore.way)) + abs(dot(dy, bore.way)), 1e-3);
    let paint = vtRoadMarks(bore.road.x, bore.road.y, bore.road.w, bore.ways, fa, fw);
    let road = vtFrontRoad(in.merc, -bore.way * (bore.road.z + VT_FRONT_AHEAD) - right * bore.road.x, paint, max(fa, fw));
    let cover = saturate((bore.road.w - abs(bore.road.x)) / fa + 0.5) * smoothstep(0.0, 0.6, bore.road.z);
    albedo = mix(mix(groundColour(in.height, slope), photo.colour, photo.found), road.rgb, cover);
    light = mix(mix(modelled, photoLight(n), photo.found), mix(modelledLight(up), photoLight(up), road.w), cover);
  } else if (bore.what == BORE_APRON) {
    // The open approach in front of a tube (5.17n): the photo there shows the hillside over the real portal; its floor
    // as the tube's, ballast, the tunnel's own roads and tracks on it (vector.wgsl, as in the tube).
    let grain = vtNoise(in.merc * 1.5 + vec2f(1024.0), 65536u) - 0.5;
    albedo = vectorRoads(in.merc, dmx, dmy, APRON_RGB * (1.0 + 0.5 * grain), vec2f(1.0, 0.0), vec4f(0.0), VT_APRON, vec3f(0.0));
    light = mix(modelled, photoLight(n), photo.found);
  } else {
    albedo = mix(groundColour(in.height, slope), photo.colour, photo.found);
    light = mix(modelled, photoLight(n), photo.found);
    // Faces the photo cannot show (faceLook): any steeper than about 55°,
    // and those cut or filled beside a road (shape.c marks their vertices:
    // above 0 a cut, below a fill), whose colours come from the ground
    // beside them, up the hillside from a cut and down it from a fill,
    // where the photo has no road or kerb in it. Roads, tracks and paths
    // (vectorRoads). All take their colours from one sample of the photo
    // blurred, and only where one of them is drawn.
    let face = select(0.0, (in.skirt - 0.25) * 4.0, in.skirt < 0.5);
    // A face cut or filled is as steep as its own triangle (5.17m): its vertices' normals are shared with the level
    // and the ground either side, and on a cutting's wall 10 m high they leant as little as the ground does, so it
    // kept the photo's treetops, stretched down it (his 5.17l screenshot of the railway's cutting by Giubiasco).
    let fl = length(facet);
    let facetSlope = select(slope, abs(dot(facet, up)) / fl, fl > 1e-12);
    let steep = smoothstep(0.6, 0.42, select(slope, min(slope, facetSlope), face != 0.0));
    // A face the photo shows green (grass or trees over the bank) keeps the
    // photo; one it shows in any other colour (the road's own pixels and its
    // kerb, beyond the level width) looks beside it. From above, a forest
    // track's banks were a blurred band through the trees.
    let leafy = vtMade(vec4f(photo.colour, photo.found));
    let look = select(0.0, max(steep, abs(face) * (1.0 - leafy)), frame.debugMode == 0u);
    var roads = vec2f(0.0);
    if (frame.debugMode == 0u || frame.debugMode == 3u) { roads = vectorReach(in.merc, dmx, dmy, photo); }
    // No road is steeper than about 55°: where a road's width in the data
    // is wider than its ledge, the wall or the cliff inside it shows rock,
    // not road (above Airolo the Gotthard road's width hangs over a 19 m
    // drop).
    roads.x *= smoothstep(0.42, 0.6, slope);
    if (look > 0.0 || roads.x > 0.0) {
      var at = in.merc;
      // The normal leans downhill: across the map, that way for a fill,
      // the other for a cut (merc's y runs south). The whole way from the
      // face's foot on: there, the photo has the road's edge, often in the
      // cut's own shadow (a dark streak along the Gotthard road's rock cut).
      let h = vec2f(dot(n, frame.east), dot(n, frame.north));
      if (abs(face) > 0.0 && length(h) > 0.02) {
        let away = normalize(h) * select(1.0, -1.0, face > 0.0);
        at = in.merc + vec2f(away.x, -away.y) * (FACE_LOOK_M * smoothstep(0.0, 0.25, abs(face)) / vtMetresPerRef());
      }
      let wide = select(32.0, 16.0, abs(face) > steep);
      let blurWidth = max(select(6.0, wide, look > 0.0), max(length(dmx), length(dmy)));
      // (For the roads alone, looked at only where one covers the pixel: vector.wgsl, 5.18f.)
      var blur = vec4f(0.0, 0.0, 0.0, -1.0);
      if (look > 0.0) {
        blur = photoBlur(at, blurWidth);
        albedo = mix(albedo, faceLook(in.merc, in.height, n, blur, steep), look);
      }
      // And lit as its own triangle faces (turned to the side its vertices' normals are on).
      if (look > 0.0 && face != 0.0 && fl > 1e-12) {
        let own = facet / fl * select(-1.0, 1.0, dot(facet, n) >= 0.0);
        light = mix(light, mix(modelledLight(own), photoLight(own), photo.found), look);
      }
      if (roads.x > 0.0) { albedo = vectorRoads(in.merc, dmx, dmy, albedo, roads, blur, VT_ON_GROUND, vec3f(at, blurWidth)); }
    }
    if (frame.debugMode == 3u) {
      let edge = min(min(in.uv.x, 1.0 - in.uv.x), min(in.uv.y, 1.0 - in.uv.y));
      albedo = mix(vec3f(0.7874, 0.0509, 0.0331), albedo, smoothstep(0.0, 0.006, edge));
    } else if (frame.debugMode == 6u) {
      // Roads and rails as the vector tiles have them.
      albedo = vectorDebug(in.merc, dmx, dmy, albedo);
    }
  }

  var colour = albedo * light;

  // Skirt geometry exists only to plug the seams between tiles; darkening it
  // slightly makes any that pokes into view obvious instead of confusing.
  // (Its flag is 1; the surface's 0 to 0.5, its faces: see qm.c.)
  colour *= mix(1.0, 0.72, saturate((in.skirt - 0.5) * 2.0));

  // The ground met from beneath is the earth the line of sight runs through, not ground seen across the air: no haze
  // over it (5.17e had this; from 5.17i on, far off beyond a tunnel's mouth it took the sky's blue-grey: his 5.17l
  // screenshot from inside the railway tunnel by Giubiasco, a pale wedge across the way out).
  if (under) { return present(colour, in.clip.xy); }
  return present(applyAtmosphere(colour, in.world, in.clip.xy), in.clip.xy);
}
