// tunnel.wgsl — the insides of tunnels (js/engine/passes/tunnels.js; the
// meshes from wasm/src/tunnel.c, their cross-sections, lamps and looks from
// js/engine/tunnels/sections.js). Joined after common.wgsl, atmosphere.wgsl,
// frame.wgsl, imagery.wgsl, vector.wgsl and bore.wgsl.
//
// No sun reaches inside: the light is the tunnel's own lamps and the
// daylight falling in at its portals. Lamps hang every `lampStep` metres
// along at one place of the cross-section (road tunnels: a row of
// luminaires in the vault; railway tunnels: the emergency lights under the
// handrail; underpasses: panels in the ceiling); a pixel is lit by the three
// nearest, found from its metres along, placed in the world from its own
// position, the way along and up. The daylight falls off from each portal
// inwards (two exponentials: the bright mouth over the first tens of metres,
// the long faint tail behind it). The collar round a portal is outside, in
// the open, and lit as everything outside is. The lamps are as bright as an
// eye adapted to them finds them, times `interior` (5.18b): from daylight a
// tunnel is dark inside, until the eye adapts (render.js raises
// frame.eyeGain to about 1 / interior after a while inside).
//
// What it looks like goes by what it is for (5.17n, sections.js lookFor; his
// words on 5.17m: "make things better and make them more interesting and
// realistic, also account what is road, rail and "by foot""), all of it
// drawn from the pixel's metres along, across and up, nothing sampled:
//   road  the walls' light coating 3.5 m up (the bare concrete over it, a
//         joint every 10 m where it was cast), road spray low on them;
//         asphalt with its markings along the tube (edge lines, a middle line
//         both ways, lanes dashed one way), a drain along each kerb; guide lights
//         every 25 m; in a tunnel of 300 m or more (ASTRA 74001) an SOS niche
//         every 150 m, sides taking turns (an orange door, a lit sign over
//         it), an emergency exit every 300 m (a green surround, its door
//         framed in green light, the sign over it) and signs to the exits
//         every 50 m; under a ventilation ceiling its exhaust openings every
//         16 m (PIARC 05.16.B: the St. Gotthard's); jet fans (tunnel.c);
//   rail  sooty walls (old tunnels: masonry; bored tubes: their segment
//         rings), brake dust low on them; the track from the vector tiles on
//         ballast or a slab (vector.wgsl vtTrack), its rails standing on it
//         (tunnel.c, over each line in the bore); a handrail 1 m over each
//         walkway on brackets (TSI SRT: 0.8 to 1.1 m), the cable troughs'
//         lids; in a tunnel of a kilometre or more exit signs every 50 m and
//         a cross-passage door every 500 m (TSI SRT); its overhead line
//         (tunnel.c);
//   foot  tiled walls with a band at hand height, a white ceiling of panels,
//         stone paving with a tactile guidance strip, bright lamps; stairs
//         of stone, a light strip along each step's edge (tunnel.c, 5.22c);
//   rock  a path's or a farm track's bare rock, wet streaks down it, a dim
//         bulb now and then.

const T_FLOOR   : u32 = 1u;
const T_WALKWAY : u32 = 2u;
const T_WALL    : u32 = 3u;
const T_VAULT   : u32 = 4u;
const T_COLLAR  : u32 = 5u;
const T_DARK    : u32 = 6u;
const T_CEILING : u32 = 7u;
const T_FIXTURE : u32 = 8u;
const T_RAIL    : u32 = 9u;
const T_INSULATOR : u32 = 10u;
const T_LAMP    : u32 = 11u;
const T_BED     : u32 = 12u;
const T_WING    : u32 = 13u;   // a portal's concrete (5.17v): its headwall and wing walls
const T_CAP     : u32 = 14u;   // the cap past an end opening into another tube (5.18m): a wall, left out in that one's room
const T_STEP    : u32 = 15u;   // a stair's step (5.22c): `bed` metres from its edge, `near` how far its face runs from there
                               // and 0; or there -1, 1: the plain stone faces at a passage's top, in and out of it
// Metres outside the other's room a fitting still goes (5.17q: a handrail along a wall left out at a junction stood
// across the opening in the hand's width of wall left at its edge, live by Giubiasco).
const MEET_FITTING : f32 = 0.25;   // a track's bed on the floor (5.17q): `bed` metres across from its middle

const LOOK_ROAD : u32 = 1u;
const LOOK_RAIL : u32 = 2u;
const LOOK_FOOT : u32 = 3u;
const LOOK_ROCK : u32 = 4u;
const LOOK_SLAB     : u32 = 1u;
const LOOK_MASONRY  : u32 = 2u;
const LOOK_SAFETY   : u32 = 4u;
const LOOK_NARROW   : u32 = 8u;   // metre gauge (5.17q: its beds' rails)

struct Tube {
  originRel  : vec3f,   // the mesh's origin minus the camera, metres
  lampStep   : f32,     // metres between lamps, 0 none
  merc       : vec2f,   // the mesh's Mercator origin from the imagery anchor, reference pixels
  mercScale  : f32,     // imagery reference pixels per mesh Mercator unit
  inside     : f32,     // 1: the camera is in this tube, no outdoor haze on it
  portals    : vec2f,   // metres along of the portal at its first end (x) and its last (y), ±1e9 none
  lamp       : vec2f,   // where its lamps are: metres right of its line and up from the floor
  lampColour : vec3f,   // a lamp's light one metre from it, display units
  look       : u32,     // what it is for: LOOK_ROAD, LOOK_RAIL, LOOK_FOOT, LOOK_ROCK
  wall       : vec3f,   // the walls' colour (linear albedo)
  lampSize   : f32,     // metres a luminaire is long (along)
  spring     : f32,     // metres up where the walls end: the vault above it rises with the bore's width
  interior   : f32,     // the lamps' light against daylight's (the eye adapts to it inside, common.wgsl present)
  inner      : f32,     // one line's floor between its walkways, half its width (the bore stretches it)
  kerb       : f32,     // the walkways' height, 0 none
  ceiling    : f32,     // a ventilation ceiling's height, 0 none
  flags      : u32,     // LOOK_SLAB, LOOK_MASONRY, LOOK_SAFETY
  ways       : u32,     // a road's: 1 one way, 2 both ways
  crown      : f32,     // metres up its vault's crown is, one line's section (the bore lifts it as it does the lamps)
  // Per portal (5.18u, tunnels/clips.js): its grid of the ground as drawn over the floor: its first row's metres in from
  // the portal (out of it negative), metres between rows, its first column's metres right of the bore's middle, metres
  // between columns (clipA); its rows, its columns, where its values start in clipGround (a road tunnel's ways right
  // after them, 5.18x9), what it is (clipB): 0 none, 1 a grid, 2 a road tunnel's with its front marked (CLIP_FRONT), 3
  // one whose floor is left out over lower ground there, 4 a railway's whose walkways start further in (railKerbs), 5 a
  // passage's by an end up at the ground, its stairs open to the sky up to where its roof begins (topGrid, 5.22c).
  clipA      : array<vec4f, 2>,
  clipB      : array<vec4f, 2>,
  // Metres in from each portal its sides start, its walkways' ends there (a road tunnel's: clips.js frontOf; a
  // railway's: railKerbs): its first end's left and right one (as the tube runs), its last end's. Per portal, metres past
  // the line between the two its road looks as in the open.
  kerbs      : vec4f,
  fades      : vec2f,
  // Per portal, 1: the eye is in the tube, or in one it runs into, behind the slice its lining ends on there (5.22a).
  whole      : vec2f,
  // The daylight that comes in out of the tubes joined to it, the strongest first (daylight.js packDaylight): per joint its
  // share of the way along, `long` metres, and how much; 0 none.
  joints     : array<vec4u, 2>,
  long       : f32,
};

@group(1) @binding(0) var<uniform> tube : Tube;
@group(1) @binding(2) var<storage, read> clipGround : array<f32>;

struct VSOut {
  @builtin(position) clip : vec4f,
  @location(0) world  : vec3f,   // relative to the camera
  @location(1) normal : vec3f,
  @location(2) along  : f32,     // metres along the tunnel
  @location(3) ah     : vec2f,   // metres across and up of the cross-section
  @location(4) merc   : vec2f,   // imagery reference pixels from the anchor
  @location(5) way    : vec3f,   // the way along, earth-centred
  @location(6) lamp   : vec2f,   // where the lamps are here: metres across and up (they go with the bore)
  @location(7) @interpolate(flat) material : u32,
  @location(8) rel    : vec3f,   // from the mesh's origin, metres (earth-centred axes): for the bores meeting it
  @location(9) bore   : vec2f,   // the bore here: its middle (metres right of the line), how many lines wide
  @location(10) bed   : f32,     // a track's bed: metres across from the track's middle (tunnel.c bedAcross)
  @location(11) near  : vec2f,   // and the nearest track left and right of it, metres from it (its Mercator's place); a
                                 // wall's or a vault's: metres along the wall itself, its height above the ellipsoid
};

// How much higher than one line's the vault stands where the bore is `wide` lines wide, over the springline (sections.js
// vaultUp, tunnel.c vault_up): by the square root of it, at most VAULT_UP.
const VAULT_UP : f32 = 1.15;
fn vaultUp(wide : f32) -> f32 { return min(sqrt(max(wide, 0.0)), VAULT_UP); }

@vertex
fn vs(@location(0) position : vec3f, @location(1) normal : vec4f, @location(2) along : f32,
      @location(3) ah : vec2f, @location(4) merc : vec2f, @location(5) way : vec4f, @location(6) bore : vec2f) -> VSOut {
  var out : VSOut;
  out.world = position + tube.originRel;
  out.rel = position;
  out.clip = frame.viewProj * vec4f(out.world, 1.0);
  out.normal = normal.xyz;
  out.material = u32(round(normal.w * 32767.0));
  out.along = along;
  out.ah = ah;
  out.merc = tube.merc + merc * tube.mercScale;
  out.way = way.xyz;
  out.bed = way.w * 2.0;
  out.near = merc;
  // The lamps' place, stretched with the bore as the mesh stretches its section (tunnel.c, placed).
  let middle = bore.x * 64.0;
  let wide = 1.0 + bore.y * 16.0;
  let up = select(tube.lamp.y, tube.spring + (tube.lamp.y - tube.spring) * vaultUp(wide), tube.lamp.y > tube.spring);
  out.lamp = vec2f(middle + tube.lamp.x * wide, up);
  out.bore = vec2f(middle, wide);
  return out;
}

// Linear albedos.
const T_CONCRETE : vec3f = vec3f(0.30, 0.29, 0.27);
const T_BALLAST  : vec3f = vec3f(0.16, 0.15, 0.13);
const T_GRIME    : vec3f = vec3f(0.10, 0.095, 0.085);  // road spray
const T_RUST     : vec3f = vec3f(0.13, 0.075, 0.045);  // brake dust
const T_PAINT    : vec3f = VT_PAINT_RGB;               // road markings
const T_NICHE    : vec3f = vec3f(0.06, 0.06, 0.06);
const T_ORANGE   : vec3f = vec3f(0.80, 0.20, 0.03);    // an SOS niche's door
const T_DOOR     : vec3f = vec3f(0.22, 0.24, 0.23);
const T_GREEN    : vec3f = vec3f(0.03, 0.30, 0.10);    // an exit's painted surround
const T_PLASTER  : vec3f = vec3f(0.72, 0.72, 0.70);
const T_BAND     : vec3f = vec3f(0.10, 0.16, 0.24);
const T_GROUT    : vec3f = vec3f(0.30, 0.30, 0.29);
const T_PAVING   : vec3f = vec3f(0.30, 0.29, 0.27);
const T_TACTILE  : vec3f = vec3f(0.55, 0.55, 0.53);
const T_STONE    : vec3f = vec3f(0.30, 0.27, 0.23);
const T_ALU      : vec3f = vec3f(0.40, 0.41, 0.42);
const T_COPPER   : vec3f = vec3f(0.30, 0.13, 0.06);
const T_FAN      : vec3f = vec3f(0.14, 0.15, 0.15);
// Lights of their own, as the lamps' light is reckoned (times `interior`).
const T_GUIDE      : vec3f = vec3f(2.4, 2.0, 1.2);
const T_SIGN_BLUE  : vec3f = vec3f(0.05, 0.25, 1.1);
const T_SIGN_WHITE : vec3f = vec3f(1.1, 1.1, 1.1);
const T_SIGN_GREEN : vec3f = vec3f(0.05, 1.0, 0.3);

// Value noise in the tube's own coordinates (metres along, across + up), so
// the grain stays on the walls as the camera moves.
fn tNoise(p : vec2f) -> f32 {
  return vtNoise(p + vec2f(4096.0), 65536u);
}

// A number from 0 to 1 for each whole cell of a grid (a tile's, a block's own shade).
fn tHash(p : vec2f) -> f32 {
  let q = bitcast<vec2u>(vec2i(floor(p)));
  var h = (q.x * 0x27d4eb2du) ^ (q.y * 0x165667b1u + 0x9e3779b9u);
  h = (h ^ (h >> 15u)) * 0x2c1b3c6du;
  h = h ^ (h >> 13u);
  return f32(h & 0xffffu) / 65535.0;
}

// A pixel of a tube: metres along, right of the bore's middle (`side` 1 right, -1 left) and up from the floor; metres
// a pixel spans along and across, of `near` and of `bed`, and of the imagery; the floor's half-width here and the
// walkways' height; where the fittings are counted from (its first portal, else where its metres start).
struct TPx {
  s         : f32,
  x         : f32,
  h         : f32,
  side      : f32,
  fw        : f32,
  fa        : f32,
  fnear     : vec2f,
  fbed      : f32,
  dmx       : vec2f,
  dmy       : vec2f,
  floorHalf : f32,
  walk      : f32,
  first     : f32,
};

// (First of all in each entry point: what a pixel spans is asked while control flow is still uniform.)
fn tPixel(in : VSOut) -> TPx {
  var p : TPx;
  p.dmx = dpdx(in.merc);
  p.dmy = dpdy(in.merc);
  p.fw = max(fwidth(in.along), 1e-3);
  p.fa = max(fwidth(in.ah.x) + fwidth(in.ah.y), 1e-3);
  p.fnear = max(fwidth(in.near), vec2f(1e-3));
  p.fbed = max(fwidth(in.bed), 1e-3);
  p.s = in.along;
  p.x = in.ah.x - in.bore.x;
  p.h = in.ah.y;
  p.side = select(-1.0, 1.0, p.x >= 0.0);
  p.floorHalf = tube.inner * in.bore.y;
  p.walk = tube.kerb;
  p.first = select(0.0, tube.portals.x, tube.portals.x > -1e8);
  return p;
}

// The nearest of a row of fittings `step` metres apart, the first `offset` metres from where they are counted from:
// x the pixel's metres from it along, y its number.
fn tStation(p : TPx, step : f32, offset : f32) -> vec2f {
  let d = p.s - p.first - offset;
  let k = round(d / step);
  return vec2f(d - k * step, k);
}

// A rectangle's share of a pixel: (u, v) the pixel's place in metres, the rectangle `hu` either side of u = 0 and from
// v0 to v1; fu, fv metres the pixel spans.
fn tRect(u : f32, v : f32, hu : f32, v0 : f32, v1 : f32, fu : f32, fv : f32) -> f32 {
  return vtBand(u, hu, fu) * vtBand(v - 0.5 * (v0 + v1), 0.5 * (v1 - v0), fv);
}

// A small light's share: no smaller than half a pixel, dimmer as it is spread (its light kept in part, so a row of
// them still shows far off).
fn tDot(u : f32, v : f32, hu : f32, hv : f32, fu : f32, fv : f32) -> f32 {
  let wu = max(hu, 0.5 * fu);
  let wv = max(hv, 0.5 * fv);
  return vtBand(u, wu, fu) * vtBand(v, wv, fv) * sqrt(hu * hv / (wu * wv));
}

// Stone blocks `size` (along, up) in courses, each course shifted half a block: x the mortar's share, y the block's
// own shade.
fn tBlocks(u : f32, v : f32, size : vec2f, fu : f32, fv : f32) -> vec2f {
  let row = floor(v / size.y);
  let uu = u / size.x + 0.5 * (row - 2.0 * floor(row * 0.5));
  let du = (uu - floor(uu) - 0.5) * size.x;
  let dv = (v / size.y - row - 0.5) * size.y;
  let mortar = 1.0 - vtBand(du, 0.5 * size.x - 0.012, fu) * vtBand(dv, 0.5 * size.y - 0.012, fv);
  return vec2f(mortar, tHash(vec2f(floor(uu), row)));
}

// Tiles `size` in a grid, `line` the grout's half-width: x the grout's share, y the tile's own shade.
fn tGrid(u : f32, v : f32, size : vec2f, line : f32, fu : f32, fv : f32) -> vec2f {
  let cu = u / size.x;
  let cv = v / size.y;
  let du = (fract(cu) - 0.5) * size.x;
  let dv = (fract(cv) - 0.5) * size.y;
  let grout = 1.0 - vtBand(du, 0.5 * size.x - line, fu) * vtBand(dv, 0.5 * size.y - line, fv);
  return vec2f(grout, tHash(vec2f(floor(cu), floor(cv))));
}

// What a surface is: its albedo, the light it gives itself, and how glossy it is (a Blinn-Phong exponent, its share).
struct TSurf {
  albedo : vec3f,
  glow   : vec3f,
  shine  : f32,
  ks     : f32,
};

fn tPlain(albedo : vec3f) -> TSurf {
  var o : TSurf;
  o.albedo = albedo;
  o.glow = vec3f(0.0);
  o.shine = 0.0;
  o.ks = 0.0;
  return o;
}

// ---- roads ----

const COAT_TOP : f32 = 3.5;

fn tRoadWall(p : TPx, grain : f32) -> TSurf {
  let coat = 1.0 - smoothstep(COAT_TOP - p.fa, COAT_TOP + p.fa, p.h);
  var c = mix(T_CONCRETE * (1.0 + 0.35 * grain), tube.wall * (1.0 + 0.08 * grain), coat);
  c = mix(c, T_GRIME, 0.45 * (1.0 - smoothstep(0.1, 1.2, p.h - p.walk)));
  c *= 1.0 - 0.6 * vtBand(p.s - round(p.s / 10.0) * 10.0, 0.01, p.fw);
  c *= 1.0 - 0.3 * vtBand(p.h - COAT_TOP, 0.015, p.fa);
  var o = tPlain(c);
  o.shine = 16.0;
  o.ks = 0.06 * coat;
  return tRoadFittings(p, o);
}

fn tRoadFittings(p : TPx, wall : TSurf) -> TSurf {
  var o = wall;
  let up = p.h - p.walk;
  let guide = tStation(p, 25.0, 12.5);
  o.glow += T_GUIDE * tDot(guide.x, up - 0.85, 0.06, 0.025, p.fw, p.fa);
  if ((tube.flags & LOOK_SAFETY) == 0u) { return o; }
  // An SOS niche every 150 m, sides taking turns.
  let n = tStation(p, 150.0, 75.0);
  if (abs(n.x) < 1.2 && p.side == select(-1.0, 1.0, (i32(n.y) & 1) == 0)) {
    let door = tRect(n.x, up, 0.6, 0.0, 2.1, p.fw, p.fa);
    o.albedo = mix(o.albedo, T_NICHE, tRect(n.x, up, 0.68, -0.1, 2.25, p.fw, p.fa));
    o.albedo = mix(o.albedo, T_ORANGE, door);
    o.albedo = mix(o.albedo, T_PAINT, door * tRect(n.x, up, 0.25, 1.45, 1.75, p.fw, p.fa));
    let board = tRect(n.x, up, 0.45, 2.35, 2.75, p.fw, p.fa);
    o.glow += mix(T_SIGN_BLUE, T_SIGN_WHITE, tRect(n.x, up, 0.14, 2.42, 2.68, p.fw, p.fa)) * board;
    o.albedo *= 1.0 - board;
    o.ks *= 1.0 - door;
  }
  // An emergency exit every 300 m on the right.
  let e = tStation(p, 300.0, 150.0);
  if (abs(e.x) < 1.7 && p.side > 0.0) {
    let door = tRect(e.x, up, 0.75, 0.0, 2.25, p.fw, p.fa);
    let rim = max(tRect(e.x, up, 0.85, 0.0, 2.35, p.fw, p.fa) - door, 0.0);
    let board = tRect(e.x, up, 0.55, 2.6, 3.0, p.fw, p.fa);
    o.albedo = mix(o.albedo, T_GREEN, tRect(e.x, up, 1.5, -0.1, 3.3, p.fw, p.fa));
    o.albedo = mix(o.albedo, T_DOOR, door);
    o.glow += T_SIGN_GREEN * rim + mix(T_SIGN_GREEN, T_SIGN_WHITE, tRect(e.x - 0.2, up, 0.12, 2.66, 2.94, p.fw, p.fa)) * board;
    o.albedo *= 1.0 - max(board, rim);
  }
  // Signs to the nearest exit every 50 m, both sides, where no door is.
  let d = tStation(p, 50.0, 25.0);
  if (abs(e.x) > 2.0 && abs(n.x) > 1.5) {
    let board = tRect(d.x, up - 1.15, 0.3, -0.13, 0.13, p.fw, p.fa);
    o.glow += mix(T_SIGN_WHITE, T_SIGN_GREEN, tRect(d.x + 0.15, up - 1.15, 0.15, -0.13, 0.13, p.fw, p.fa)) * board * 0.6;
    o.albedo *= 1.0 - board;
  }
  return o;
}

// A drain along each kerb.
fn tDrains(p : TPx, c : vec3f) -> vec3f {
  return c * (1.0 - 0.7 * vtBand(abs(p.x) - (p.floorHalf - 0.08), 0.02, p.fa));
}

// The road's markings along the tube (vector.wgsl vtRoadMarks). None where the floor runs on inside another tube
// (tNoMarks: a junction).
var<private> tNoMarks : bool;

fn tMarks(p : TPx) -> f32 {
  return select(vtRoadMarks(p.x, p.s, p.floorHalf, tube.ways, p.fa, p.fw), 0.0, tNoMarks);
}

fn tRoadMarks(p : TPx, c : vec3f, grain : f32) -> vec3f {
  return mix(c, T_PAINT * (0.85 + 0.25 * grain), tMarks(p));
}

// How far a pixel of a road tunnel's floor or kerbs looks as in the open (tOverGround, from its portal's grid): 1 in
// front of where its hillside starts, 0 in the tube, but for its floor, which runs on in as the road in front does,
// fading out over T_ROAD_IN metres (a third of it left there), so no edge stands between the bright road and the dark
// floor. And the metres in from its mouth there.
var<private> tOpen : f32;
var<private> tOpenIn : f32;
const T_ROAD_IN : f32 = 5.0;

// Its colour there, lit: the floor as the road on the ground beside it (terrain.wgsl BORE_ROAD, vtFrontRoad), the kerbs
// as the concrete round the mouth.
fn tFront(in : VSOut, p : TPx, n : vec3f, albedo : vec3f) -> vec3f {
  if (in.material != T_FLOOR) { return albedo * tOpenLight(n, in.world); }
  let way = normalize(in.way);
  let out = select(way, -way, in.along - tube.portals.x < tube.portals.y - in.along);
  let ahead = out * (tOpenIn + VT_FRONT_AHEAD) - normalize(cross(way, localUp(in.world))) * p.x;
  let road = vtFrontRoad(in.merc, vec2f(dot(ahead, frame.east), dot(ahead, frame.north)), tMarks(p), max(p.fa, p.fw));
  return road.rgb * mix(modelledLight(n), photoLight(n), road.w);
}

// ---- railways ----

fn tRailWall(p : TPx, grain : f32) -> TSurf {
  var c = tube.wall * (1.0 + 0.35 * grain);
  if ((tube.flags & LOOK_MASONRY) != 0u) {
    let b = tBlocks(p.s, p.h + abs(p.x), vec2f(0.62, 0.34), p.fw, p.fa);
    c = mix(c * (0.75 + 0.5 * b.y), c * 0.45, b.x);
  } else {
    let ring = select(10.0, 1.8, (tube.flags & LOOK_SLAB) != 0u);
    c *= 1.0 - 0.5 * vtBand(p.s - round(p.s / ring) * ring, 0.008, p.fw);
  }
  c = mix(c, T_RUST, 0.5 * (1.0 - smoothstep(0.0, 1.5, p.h - p.walk)));
  return tRailFittings(p, tPlain(c));
}

fn tRailFittings(p : TPx, wall : TSurf) -> TSurf {
  var o = wall;
  let up = p.h - p.walk;
  if (p.walk > 0.0) {
    // The handrail 1 m over the walkway (tunnel.c since 5.17p): its shadow on the wall, a bracket every 1.5 m.
    let b = tStation(p, 1.5, 0.0);
    let dark = max(vtBand(up - 0.93, 0.04, p.fa), tRect(b.x, up, 0.02, 0.9, 1.0, p.fw, p.fa));
    o.albedo = mix(o.albedo, o.albedo * 0.35, dark);
  }
  if ((tube.flags & LOOK_SAFETY) == 0u) { return o; }
  // Exit signs every 50 m both sides, 1.6 m over the walkway.
  let d = tStation(p, 50.0, 25.0);
  let board = tRect(d.x, up - 1.6, 0.22, -0.11, 0.11, p.fw, p.fa);
  o.glow += mix(T_SIGN_GREEN, T_SIGN_WHITE, tRect(d.x - 0.1, up - 1.6, 0.06, -0.08, 0.08, p.fw, p.fa)) * board * 0.7;
  o.albedo *= 1.0 - board;
  // A door to a cross-passage every 500 m on the right.
  let e = tStation(p, 500.0, 250.0);
  if (abs(e.x) < 1.5 && p.side > 0.0) {
    let door = tRect(e.x, up, 0.7, 0.0, 2.0, p.fw, p.fa);
    let rim = max(tRect(e.x, up, 0.78, 0.0, 2.08, p.fw, p.fa) - door, 0.0);
    let over = tRect(e.x, up, 0.45, 2.25, 2.6, p.fw, p.fa);
    o.albedo = mix(o.albedo, T_GREEN, tRect(e.x, up, 1.3, -0.1, 2.9, p.fw, p.fa));
    o.albedo = mix(o.albedo, T_DOOR, door);
    o.glow += T_SIGN_GREEN * (rim + over);
    o.albedo *= 1.0 - max(rim, over);
  }
  return o;
}

// ---- footways and the hills ----

// Tiles 30 by 15 cm, their rows level however the passage climbs, a band of dark ones at hand height over its floor.
fn tFootWall(in : VSOut, p : TPx) -> TSurf {
  let t = tGrid(in.near.x, in.near.y, vec2f(0.3, 0.15), 0.003, p.fnear.x, p.fnear.y);
  var c = tube.wall * (0.94 + 0.12 * t.y);
  c = mix(c, T_BAND, smoothstep(0.88 - p.fa, 0.88 + p.fa, p.h) * (1.0 - smoothstep(1.12 - p.fa, 1.12 + p.fa, p.h)));
  var o = tPlain(mix(c, T_GROUT, t.x));
  o.shine = 48.0;
  o.ks = 0.1 * (1.0 - t.x);
  return o;
}

fn tFootFloor(p : TPx, grain : f32) -> vec3f {
  let t = tGrid(p.s, p.x, vec2f(0.4, 0.4), 0.004, p.fw, p.fa);
  var c = T_PAVING * (0.9 + 0.2 * t.y) * (1.0 + 0.15 * grain);
  c = mix(c, c * 0.6, t.x);
  // A tactile guidance strip, white ribbed slabs 0.3 m wide, 0.6 m from the left wall.
  let gx = p.x + p.floorHalf - 0.6;
  let ribs = (0.5 + 0.5 * cos(gx * 104.72)) * (1.0 - smoothstep(0.01, 0.03, p.fa));
  return mix(c, T_TACTILE * (1.0 - 0.25 * ribs), vtBand(gx, 0.15, p.fa));
}

// A step (5.22c, tunnel.c put_tread): of the paving's stone, a light strip along its edge on both its faces, so each
// shows from above and from below, the corner under the next one in the shade; the face at a passage's top plain.
fn tStep(in : VSOut, p : TPx, n : vec3f, up : vec3f, grain : f32) -> vec3f {
  let tread = dot(n, up) > 0.7;
  let slab = tHash(vec2f(floor(p.x / 1.2), floor(p.s / 0.3)));
  var c = T_PAVING * (1.05 + 0.1 * slab) * (1.0 + 0.15 * grain) * (1.0 - 0.4 * vtBand(p.x - round(p.x / 1.2) * 1.2, 0.004, p.fa));
  if (abs(in.near.y) > 0.5) { return c; }
  c = mix(c, T_TACTILE, vtBand(in.bed, select(0.02, 0.05, tread), p.fbed));
  return c * (1.0 - 0.4 * exp(-max(in.near.x - in.bed, 0.0) / 0.06) * (1.0 - smoothstep(0.03, 0.12, p.fbed)));
}

fn tRock(p : TPx) -> TSurf {
  let q = vec2f(p.s, p.h + abs(p.x));
  let v = 0.9 * (tNoise(q * 0.35) - 0.5) + 0.6 * (tNoise(q * 1.7 + 17.0) - 0.5) + 0.35 * (tNoise(q * 6.0 + 41.0) - 0.5);
  let streak = smoothstep(0.62, 0.8, tNoise(vec2f(p.s * 2.3, 0.15 * q.y) + 9.0));
  var o = tPlain(max(tube.wall * (1.0 + v) * (1.0 - 0.35 * streak), vec3f(0.01)));
  o.shine = 12.0;
  o.ks = 0.12 * streak;
  return o;
}

// ---- every look ----

fn tCeiling(p : TPx, grain : f32) -> vec3f {
  if (tube.look == LOOK_FOOT) {
    return T_PLASTER * (1.0 + 0.05 * grain) * (1.0 - 0.4 * vtBand(p.s - round(p.s / 1.2) * 1.2, 0.006, p.fw));
  }
  var c = T_CONCRETE * 1.3 * (1.0 + 0.2 * grain);
  // (Over a ventilation ceiling's underside, the panel closing its duct where it starts: plain.)
  if (tube.ceiling > 0.0 && p.h > tube.ceiling + 0.01) { return c; }
  c *= 1.0 - 0.4 * vtBand(p.s - round(p.s / 2.5) * 2.5, 0.008, p.fw);
  if (tube.ceiling > 0.0) {
    let g = tStation(p, 16.0, 8.0);
    let slats = 0.5 + 0.5 * cos(g.x * 78.54);
    c = mix(c, vec3f(0.01 + 0.03 * slats * (1.0 - smoothstep(0.01, 0.03, p.fw))), tRect(g.x, p.x, 0.25, -0.2, 0.2, p.fw, p.fa));
  }
  return c;
}

// A railway's floor: its ballast, or the concrete a slab track is laid on (its tracks are their beds, T_BED).
fn tRailFloor(p : TPx, across : f32, grain : f32) -> vec3f {
  let slab = (tube.flags & LOOK_SLAB) != 0u;
  let ballast = T_BALLAST * (1.0 + 0.9 * (tNoise(vec2f(p.s, across) * 22.0) - 0.5) + 0.4 * grain);
  return select(ballast, T_CONCRETE * 0.9 * (1.0 + 0.2 * grain), slab);
}

// A track's bed (5.17q, his words on 5.17p: "if a railways is entering a tunnel or near to it, it extends them in the
// tunnel, try to make it so that they never touch the walls or sidewalks"): its sleepers or a slab track's blocks,
// clips and rails' shadows drawn across its own middle (tunnel.c lays it where the track runs; 5.17p drew the tracks
// from the data's lines, whose straight stretches between nodes stood off a curved tube's and crossed at junctions).
fn tBed(in : VSOut, p : TPx, grain : f32) -> vec3f {
  let slab = (tube.flags & LOOK_SLAB) != 0u;
  var px : RoadPixel;
  px.dxm = vec2f(p.fw, 0.0);
  px.on = VT_IN_TUNNEL | select(0u, VT_SLAB, slab);
  var g : RoadGroup;
  g.across = in.bed;
  g.along = p.s;
  g.tangent = vec2f(1.0, 0.0);
  let gauge = select(0.7175, 0.5, (tube.flags & LOOK_NARROW) != 0u);
  return tTrack(px, g, tRailFloor(p, in.ah.x, grain), gauge, p.fa, in.near);
}

// vector.wgsl vtTrack with the nearest track either side (5.17t: `near`, metres from this one's middle, far where
// there is none; tunnel.c rails): the sleepers reach on to the nearest track's, so where two part at a switch they
// lie under both as long timbers until the tracks are apart, and the rails, clips and shadows of all three are drawn,
// so either bed shows the same where they overlap (5.17s: the one on top cut the other's sleepers off at its edge).
fn tTrack(px : RoadPixel, g : RoadGroup, colour : vec3f, gauge : f32, fw : f32, near : vec2f) -> vec3f {
  let xs = abs(vec3f(g.across) - vec3f(0.0, near.x, near.y));
  let x = min(xs.x, min(xs.y, xs.z));
  let fs = max(length(vec2f(dot(g.tangent, px.dxm), dot(g.tangent, px.dym))), 1e-4);
  let r = xs - vec3f(gauge + 0.036);             // from each rail head's middle
  let u = g.along - round(g.along / 0.6) * 0.6;   // metres from the nearest sleeper's middle
  let slab = (px.on & VT_SLAB) != 0u;
  let blocks = max(vtBand(r.x, 0.33, fw), max(vtBand(r.y, 0.33, fw), vtBand(r.z, 0.33, fw)));
  let under = select(vtBand(x, gauge + 0.58, fw), blocks, slab);
  let sleeper = vtBand(u, 0.13, fs) * under;
  var c = mix(colour, select(VT_SLEEPER_RGB, VT_BLOCK_RGB, slab), sleeper);
  let q = abs(r) - vec3f(0.085);
  let clip = max(vtBand(q.x, 0.025, fw), max(vtBand(q.y, 0.025, fw), vtBand(q.z, 0.025, fw))) * vtBand(u, 0.05, fs);
  c = mix(c, vec3f(0.03), clip);
  c = mix(c, c * 0.35, max(vtBand(r.x, 0.075, fw), max(vtBand(r.y, 0.075, fw), vtBand(r.z, 0.075, fw))));
  return mix(c, VT_RAIL_HEAD_RGB, max(vtBand(r.x, 0.036, fw), max(vtBand(r.y, 0.036, fw), vtBand(r.z, 0.036, fw))));
}

fn tFloor(in : VSOut, p : TPx, grain : f32) -> vec3f {
  if (tube.look == LOOK_RAIL) { return tRailFloor(p, in.ah.x, grain); }
  if (tube.look == LOOK_FOOT) { return tFootFloor(p, grain); }
  if (tube.look == LOOK_ROCK) {
    return vectorRoads(in.merc, p.dmx, p.dmy, VT_GRAVEL_RGB * (1.0 + 0.5 * grain), vec2f(1.0, 0.0), vec4f(0.0), VT_IN_TUNNEL, vec3f(0.0));
  }
  // A road tunnel's floor between its kerbs is its road: asphalt, its aggregate's grain (5.17p: the data's lines kink).
  let q = vec2f(p.s, in.ah.x);
  let asphalt = VT_ASPHALT_RGB * (1.0 + 0.3 * grain + 0.35 * (tNoise(q * 14.0) - 0.5) + 0.2 * smoothstep(0.42, 0.5, tNoise(q * 31.0 + 7.0)));
  return tDrains(p, tRoadMarks(p, asphalt, grain));
}

fn tWalkway(p : TPx, n : vec3f, up : vec3f, grain : f32) -> vec3f {
  let top = dot(n, up) > 0.7;
  var c = T_CONCRETE * select(1.0, 1.2, top) * (1.0 + 0.25 * grain);
  // A railway's cable troughs under lids a metre long.
  if (top && tube.look == LOOK_RAIL) { c *= 1.0 - 0.5 * vtBand(p.s - round(p.s), 0.01, p.fw); }
  return c;
}

fn tFixture(n : vec3f, up : vec3f, grain : f32) -> TSurf {
  // A conductor rail's aluminium and the copper contact wire under it; a stair's handrails of steel; a jet fan's casing.
  let copper = tube.look == LOOK_RAIL && dot(n, up) < -0.7;
  var o = tPlain(select(select(T_FAN, T_ALU, tube.look == LOOK_RAIL || tube.look == LOOK_FOOT), T_COPPER, copper) * (1.0 + 0.1 * grain));
  o.shine = 24.0;
  o.ks = 0.35;
  return o;
}

// A rail (5.17o): its head polished bright by the wheels, its sides rust brown, as the open track's (vector.wgsl).
fn tRail(n : vec3f, up : vec3f, grain : f32) -> TSurf {
  let head = dot(n, up) > 0.7;
  var o = tPlain(select(VT_RAIL_SIDE_RGB, VT_RAIL_HEAD_RGB, head) * (1.0 + 0.15 * grain));
  o.shine = select(8.0, 48.0, head);
  o.ks = select(0.05, 0.7, head);
  return o;
}

fn tSurface(in : VSOut, p : TPx, n : vec3f) -> TSurf {
  let q = vec2f(p.s, in.ah.x + in.ah.y);
  let grain = 0.5 * (tNoise(q * 2.7) - 0.5) + 0.3 * (tNoise(q * 0.6) - 0.5) + 0.2 * (tNoise(q * 9.0) - 0.5);
  let m = in.material;
  let up = localUp(in.world);
  if (m == T_FIXTURE) { return tFixture(n, up, grain); }
  if (m == T_RAIL) { return tRail(n, up, grain); }
  if (m == T_BED) { return tPlain(tBed(in, p, grain)); }
  // A luminaire's housing's diffuser (tunnel.c, 5.17p): white, and the lamp's own light. (Up to 5.22b2 dark but for that: gray
  // against the white tiles where daylight comes in.)
  if (m == T_LAMP) { var o = tPlain(vec3f(0.8)); o.glow = tube.lampColour * 0.35; return o; }
  if (m == T_INSULATOR) { var o = tPlain(vec3f(0.32, 0.17, 0.08) * (1.0 + 0.1 * grain)); o.shine = 30.0; o.ks = 0.25; return o; }
  if (m == T_FLOOR) { return tPlain(tFloor(in, p, grain)); }
  if (m == T_STEP) { return tPlain(tStep(in, p, n, up, grain)); }
  if (m == T_WALKWAY) { return tPlain(tWalkway(p, n, up, grain)); }
  if (m == T_CEILING) { return tPlain(tCeiling(p, grain)); }
  if (tube.look == LOOK_ROAD) { return tRoadWall(p, grain); }
  if (tube.look == LOOK_RAIL) { return tRailWall(p, grain); }
  if (tube.look == LOOK_FOOT) { return tFootWall(in, p); }
  return tRock(p);
}

// The collar round a portal, out in the open: an older railway tunnel's masonry, else board-marked concrete (the
// formwork's boards, 20 cm, left in it); a path's rock.
fn tCollar(in : VSOut, p : TPx) -> vec3f {
  let q = vec2f(in.along, in.ah.x + in.ah.y);
  let grain = 0.5 * (tNoise(q * 2.7) - 0.5) + 0.3 * (tNoise(q * 0.6) - 0.5);
  let u = in.ah.x + in.along;
  let v = in.ah.y;
  if (tube.look == LOOK_RAIL && (tube.flags & LOOK_MASONRY) != 0u) {
    let b = tBlocks(u, v, vec2f(0.7, 0.4), p.fa, p.fa);
    let stone = T_STONE * (0.75 + 0.5 * b.y) * (1.0 + 0.25 * grain);
    return mix(stone, stone * 0.55, b.x);
  }
  if (tube.look == LOOK_ROCK) { return tRock(p).albedo * 1.4; }
  return T_CONCRETE * 1.2 * (1.0 + 0.15 * grain) * (1.0 - 0.15 * vtBand(v - round(v / 0.2) * 0.2, 0.004, p.fa));
}

// A portal's concrete (5.17v, his words on 5.17u: "now it looks too strange": dark brown walls): light, as the real
// portals by Giubiasco are, its formwork's marks faint on it (panels 2.5 by 1.25 m, their ties' holes), in.ah its
// metres along the wall and up from the floor (tunnel.c quad_wing).
const T_PORTAL : vec3f = vec3f(0.60, 0.59, 0.56);

// The daylight on a portal's concrete and the floor out of it: the model's, and the ground's in front thrown back onto
// what faces it (5.17v: a wall in shade had the sky's alone, a dark blue-gray, 84 89 95 on screen, where concrete in
// shade is a light gray; T_BOUNCE the ground's and the walls' light thrown back, ballast, grass and concrete).
const T_BOUNCE : f32 = 0.3;
fn tOpenLight(n : vec3f, world : vec3f) -> vec3f {
  return modelledLight(n) + light.level.rgb * (T_BOUNCE * 0.5 * (1.0 - dot(n, localUp(world))));
}
fn tWing(in : VSOut, p : TPx) -> vec3f {
  let u = in.ah.x;
  let v = in.ah.y;
  let q = vec2f(u, v);
  let grain = 0.5 * (tNoise(q * 3.1) - 0.5) + 0.35 * (tNoise(q * 0.45) - 0.5);
  let fw = max(p.fa, 1e-3);
  let joints = max(vtBand(u - round(u / 2.5) * 2.5, 0.006, fw), vtBand(v - round(v / 1.25) * 1.25, 0.006, fw));
  let tu = u - (floor(u / 0.625) + 0.5) * 0.625;
  let tv = v - (floor(v / 0.625) + 0.5) * 0.625;
  let ties = vtBand(length(vec2f(tu, tv)), 0.012, fw);
  let streak = 0.06 * (tNoise(vec2f(u * 0.7, v * 0.05)) - 0.5);
  return T_PORTAL * (1.0 + 0.10 * grain + streak) * (1.0 - 0.10 * joints) * (1.0 - 0.25 * ties);
}

// The light of the three lamps nearest along on a surface facing `n`: what it scatters, and a highlight of each
// (Blinn-Phong, exponent `shine`; none where 0).
struct TLit {
  diffuse : vec3f,
  glint   : vec3f,
  near    : f32,     // m² to the nearest lamp
};

fn tLamps(in : VSOut, n : vec3f, shine : f32) -> TLit {
  var lit : TLit;
  lit.diffuse = vec3f(0.0);
  lit.glint = vec3f(0.0);
  lit.near = 1e6;
  if (tube.lampStep <= 0.0) { return lit; }
  let up = localUp(in.world);
  let way = normalize(in.way);
  let right = normalize(cross(way, up));
  let j = round(in.along / tube.lampStep);
  let across = right * (in.lamp.x - in.ah.x) + up * (in.lamp.y - in.ah.y);
  let v = -normalize(in.world);
  for (var k = -1; k <= 1; k++) {
    let at = (j + f32(k)) * tube.lampStep;
    if (tNoRoof(at)) { continue; }
    let d = way * (at - in.along) + across;
    lit.near = min(lit.near, dot(d, d));
    let d2 = max(dot(d, d), 0.25);
    let l = d * inverseSqrt(d2);
    let e = tube.lampColour * max(dot(n, l), 0.0) / d2;
    lit.diffuse += e;
    if (shine > 0.0) { lit.glint += e * pow(max(dot(n, normalize(l + v)), 0.0), shine); }
  }
  return lit;
}

// Whether a passage has no roof `along` it: by an end up at the ground, before its stairs run in under it (5.22c).
fn tNoRoof(along : f32) -> bool {
  return (tube.clipB[0].w > 4.5 && along < tube.portals.x) || (tube.clipB[1].w > 4.5 && along > tube.portals.y);
}

// How a pixel lies by such an end (tOverGround): how much of its light is that of the open stairs (T_PIT_IN metres
// either side of where the roof begins it goes over into the inside's), metres under the ground there, metres in from
// where the roof begins, and which way along is in (1, or -1 by the tube's last end).
var<private> tPit : f32;
var<private> tDeep : f32;
var<private> tPitIn : f32;
var<private> tPitWay : f32;
const T_PIT_IN : f32 = 1.5;

// The daylight in those open stairs: the sky as far as it shows between the walls, the sun where it comes in over them and
// not from under the roof's edge, and what the walls throw back of both.
fn tPitLight(in : VSOut, p : TPx, n : vec3f) -> vec3f {
  let up = localUp(in.world);
  let way = normalize(in.way);
  let sky = p.floorHalf / sqrt(p.floorHalf * p.floorHalf + tDeep * tDeep);
  // Where its ray to the sun comes up to the ground: right of the middle, and in from the roof's edge.
  let far = tDeep / max(dot(frame.sunDir, up), 0.02);
  let right = p.x + far * dot(frame.sunDir, normalize(cross(way, up)));
  let under = tPitIn + far * dot(frame.sunDir, way) * tPitWay;
  let soft = 0.03 + 0.02 * far;
  let sun = (1.0 - smoothstep(p.floorHalf - soft, p.floorHalf + soft, abs(right))) * (1.0 - smoothstep(-soft, soft, under));
  return sunLight(n) * sun + (skyLight(n) + light.level.rgb * T_BOUNCE) * sky;
}

// What comes in out of the tubes joined to it, falling off to either side (5.22c).
const T_JOINT_FALL : f32 = 3.0;
fn tThroughJoints(along : f32) -> f32 {
  var sum = 0.0;
  for (var i = 0u; i < 8u; i++) {
    let j = unpack2x16unorm(tube.joints[i >> 2u][i & 3u]);
    if (j.y <= 0.0) { break; }
    sum += j.y * exp(-abs(along - j.x * tube.long) / (T_JOINT_FALL * max(tube.crown, 1.0)));
  }
  return sum;
}

// The daylight at the portals: as level ground outside at the mouth, falling off inwards; by an end up at the ground, what
// comes down its stairs, falling off as fast as the passage is low; and through its joints. The same for the eye:
// tunnels/daylight.js.
fn tFall(e : u32, d : f32) -> f32 {
  if (tube.clipB[e].w > 4.5) { return 0.25 * exp(-d / (3.0 * tube.crown)); }
  return 0.55 * exp(-d / 18.0) + 0.08 * exp(-d / 90.0);
}
fn tDaylight(in : VSOut, n : vec3f) -> vec3f {
  let fall = tFall(0u, max(in.along - tube.portals.x, 0.0)) + tFall(1u, max(tube.portals.y - in.along, 0.0)) + tThroughJoints(in.along);
  // Surfaces facing up and the mouth catch more of it than the vault.
  let up = localUp(in.world);
  return light.level.rgb * fall * (0.6 + 0.4 * max(dot(n, up), 0.0));
}

// A luminaire itself, where it hangs: a bright strip `lampSize` long. `fw`,
// `fa`: metres a pixel spans along and across.
fn tLuminaire(in : VSOut, fw : f32, fa : f32) -> vec3f {
  if (tube.lampStep <= 0.0 || (in.material != T_VAULT && in.material != T_CEILING && in.material != T_WALL && in.material != T_CAP)) { return vec3f(0.0); }
  let at = round(in.along / tube.lampStep) * tube.lampStep;
  if (tNoRoof(at)) { return vec3f(0.0); }
  let u = in.along - at;
  let along = vtBand(abs(u), 0.5 * tube.lampSize, fw);
  let across = vtBand(length(in.ah - in.lamp), 0.12, fa);
  return tube.lampColour * 0.35 * along * across;
}

@fragment
fn fs(in : VSOut) -> @location(0) vec4f {
  return tShade(in, tPixel(in));
}

// A tube is the air through the hill (5.18u, his words on 5.18t: "A tunnel is just essentially air that goes through a
// mountain", "just put the whole in"): near its portals, what of it stands over the ground as drawn is left out
// (tunnels/clips.js: a portal's grid over the floor of what the tube is drawn up to: one slice through it in front of
// where the ground meets it, 5.18x9, his words on 5.18x8: "the end should be cut with one slice"), and its walls and
// vault end in its lining (the ring, clips.js ringMesh). The nearer portal's grid, between its four nearest places (a
// plane is held exactly); past its last row the ground stays over the vault. Never what the way runs on and the ring
// (5.18v: the floor, the ballast and the rails, the walkways: up to then the ballast and rails over ground lying a
// little over the floor in a mouth were left out, a gap of 1.5 m in all four tracks at the Ceneri north portal).
// CLIP_SLACK: metres a pixel may stand over the ground as the grid has it and still be drawn (the grid misses the
// terrain's own triangles by a little: a sliver of the tube at the hole's rim rather than a slit to under the ground).
// What hangs in the vault (over the springline: the conductor rails, their arms and insulators, the luminaires, the
// fans) goes where the vault over it goes: it is tested at the crown, not at its own height (5.18w: where the Ceneri base
// tunnel's north portal ends on its steep bevel, the conductor rails ran on a metre past the vault cut over them, beams
// hanging in the open; the vault right over one is lower than the crown, so it stands a little further out than they).
// A road tunnel starts where its hillside does (5.18x's third fix: clips.js frontOf): in front of it (the cells of its
// grid's ways there carry CLIP_FRONT and the ground over the floor) its walkways are left out up to where each starts,
// `kerbs`, and
// where the ground in front is the road all across (clipB 3), its floor wherever that ground lies under it (over it the
// floor runs on beneath, so no gap shows from inside at the ground's edge). A railway's walkways start where the ground
// under them reaches up to where the terrain's bore opens it (5.18x7, clipB 4: clips.js railKerbs, as off a viaduct);
// its floor runs on.
const CLIP_SLACK : f32 = 0.1;
const CLIP_FRONT : f32 = -2.0;
const CLIP_OUT : f32 = 0.5;     // metres out of its mouth a portal's grid starts, past its widest it reaches (clips.js)

// Portal e's grid at a place `d` metres in from it and `x` right of the bore's middle: between its four nearest places
// (as at its first row in front of that); `ways`: a road tunnel's ways instead.
fn tClipAt(e : u32, d : f32, x : f32, ways : bool) -> f32 {
  let a = tube.clipA[e];
  let b = tube.clipB[e];
  let r = clamp((d - a.x) / a.y, 0.0, b.x - 1.0);
  let c = clamp((x - a.z) / a.w, 0.0, b.y - 1.0);
  let r0 = min(floor(r), b.x - 2.0);
  let c0 = min(floor(c), b.y - 2.0);
  let n = u32(b.y);
  let i = u32(b.z) + select(0u, u32(b.x) * n, ways) + u32(r0) * n + u32(c0);
  let fc = c - c0;
  return mix(mix(clipGround[i], clipGround[i + 1u], fc), mix(clipGround[i + n], clipGround[i + n + 1u], fc), r - r0);
}

// Portal e's mouth (clips.js mouthRows): a frame of its own at the slice its lining ends on: the floor's middle there (from
// the mesh's origin), the way in, the way right as the tube runs and up, each with a number of the slice (metres in from the
// portal at the floor's middle, more a metre up, more a metre right) or the floor's rise a metre in (NO_SLICE: it has no
// slice); then that place's metres in from the portal, and the vault's crown there.
const CLIP_MOUTH : u32 = 2176u;
const NO_SLICE : f32 = 1e3;
fn tMouth(e : u32, row : u32) -> vec4f {
  let i = u32(tube.clipB[e].z) + CLIP_MOUTH + 4u * row;
  return vec4f(clipGround[i], clipGround[i + 1u], clipGround[i + 2u], clipGround[i + 3u]);
}

// Whether the eye sees a place (from the mesh's origin) in through the tube's mouth by portal e: the line between them
// comes in through the slice there, between the walls, under the vault and under the ground there.
fn tThrough(e : u32, rel : vec3f) -> bool {
  if (tube.clipB[e].w < 0.5) { return false; }
  let at = tMouth(e, 0u);
  let way = tMouth(e, 1u);
  let right = tMouth(e, 2u);
  let up = tMouth(e, 3u);
  let more = tMouth(e, 4u);
  if (up.w >= NO_SLICE) { return false; }
  // The eye and the place there: metres in, right, up over the floor; and how far behind the slice each lies.
  let axes = mat3x3f(way.xyz, right.xyz, up.xyz - up.w * way.xyz);
  let eye = (-tube.originRel - at.xyz) * axes;
  let place = (rel - at.xyz) * axes;
  let slice = vec3f(1.0, -right.w, -way.w);
  let near = dot(eye, slice) + more.x - at.w;
  let far = dot(place, slice) + more.x - at.w;
  if (near >= 0.0 || far <= 0.0) { return false; }
  let q = mix(eye, place, near / (near - far));
  return abs(q.y) <= -tube.clipA[e].z - CLIP_OUT + CLIP_SLACK && q.z <= more.y + CLIP_SLACK &&
    q.z <= tClipAt(e, more.x + q.x + tube.clipA[e].y, q.y, false) + CLIP_SLACK;
}

// Whether the eye sees a place of the tube standing over the ground kept as its roof from beneath that ground (5.22a):
// from inside the tube, or in through one of its mouths. From there the tube is whole: the terrain leaves that ground out
// (terrain.wgsl inBore) and this is drawn. The place: `d` metres in from portal e, `x` right of the bore's middle, `h`
// over the floor, the grid there `g`. In front of the slice its lining ends on nothing of it is drawn. In through the
// mouth of another tube it runs into: known only that the eye is lower than that ground.
fn tFromBeneath(in : VSOut, e : u32, d : f32, x : f32, h : f32, g : f32) -> bool {
  let up = tMouth(e, 3u);
  if (up.w >= NO_SLICE || d < tMouth(e, 0u).w + tMouth(e, 1u).w * h + tMouth(e, 2u).w * x) { return false; }
  if (select(tube.whole.x, tube.whole.y, e == 1u) > 0.5 || tThrough(e, in.rel) || tThrough(1u - e, in.rel)) { return true; }
  return cutSlot.count > 0u && h - dot(in.world, localUp(in.world)) < g;
}

// At a passage's end up at the ground (5.22c, clips.js topGrid): its walls run up to the ground and its ceiling begins
// where the ground reaches it, what hangs under it with it; what one walks on is never left out. The face across its top
// ends right at the ground, not over it as the walls do (TOP_SLACK in CLIP_SLACK's place: the grid has the ground 6 cm
// lower than it is, clips.js topped): a kerb across the way in.
const TOP_SLACK : f32 = 0.07;
fn tOverTop(in : VSOut, e : u32, d : f32, x : f32, way : bool) -> bool {
  tPitIn = d;
  tPitWay = select(1.0, -1.0, e == 1u);
  tPit = 1.0 - smoothstep(-T_PIT_IN, T_PIT_IN, d);
  if (d >= tube.clipA[e].x + tube.clipA[e].y * (tube.clipB[e].x - 1.0)) { return false; }
  let g = tClipAt(e, d, x, false) + select(CLIP_SLACK, TOP_SLACK, in.material == T_STEP);
  tDeep = max(g - in.ah.y, 0.0);
  let hung = in.material == T_LAMP || (in.material == T_FIXTURE && in.ah.y > 0.5 * tube.crown);
  return !way && select(in.ah.y, tube.crown, hung) > g;
}

fn tOverGround(in : VSOut) -> bool {
  let m = in.material;
  tOpen = 0.0;
  tPit = 0.0;
  if (m == T_BED || m == T_RAIL || m == T_COLLAR) { return false; }
  let d0 = in.along - tube.portals.x;
  let d1 = tube.portals.y - in.along;
  let e = select(0u, 1u, d1 < d0);
  let a = tube.clipA[e];
  let b = tube.clipB[e];
  let way = m == T_FLOOR || m == T_WALKWAY || (m == T_STEP && in.near.y > -0.5);
  if (b.w < 0.5 || (way && b.w < 1.5)) { return false; }
  let d = select(d0, d1, e == 1u);
  let x = in.ah.x - in.bore.x;
  if (b.w > 4.5) { return tOverTop(in, e, d, x, way); }
  if (way && b.w > 3.5) { return m == T_WALKWAY && d < tube.kerbs[2u * e + select(0u, 1u, x > 0.0)]; }
  if (way) { tOpenIn = d - a.x - CLIP_OUT; }
  if (m == T_FLOOR) {
    // Metres in from where the hillside has risen all across it (as slanted as its sides start); none of it left
    // half-way through a short tube, where the other portal's road begins.
    let foot = mix(tube.kerbs[2u * e], tube.kerbs[2u * e + 1u], saturate(0.5 - 0.5 * x / a.z)) + tube.fades[e];
    tOpen = exp(-max(d - foot, 0.0) / T_ROAD_IN) * min(0.25 * abs(d1 - d0), 1.0);
  }
  if (d >= a.x + a.y * (b.x - 1.0)) { return false; }
  let g = tClipAt(e, d, x, way);
  if (way) {
    tOpen = max(tOpen, 1.0 - smoothstep(CLIP_FRONT + 0.5, 0.5, g));
    if (m == T_WALKWAY) { return d < tube.kerbs[2u * e + select(0u, 1u, x > 0.0)]; }
    return b.w > 2.5 && g < CLIP_FRONT - 0.02;
  }
  let hung = (m == T_FIXTURE || m == T_INSULATOR || m == T_LAMP) && in.ah.y > tube.spring && tube.crown > tube.spring;
  let h = select(in.ah.y, tube.spring + (tube.crown - tube.spring) * vaultUp(in.bore.y), hung);
  return h > g + CLIP_SLACK && !tFromBeneath(in, e, d, x, h, g);
}

// A mesh with a portal's grid (passes/tunnels.js): as fs, what of it stands over the ground left out.
@fragment
fn fsClip(in : VSOut) -> @location(0) vec4f {
  let p = tPixel(in);
  if (tOverGround(in)) { discard; }
  return tShade(in, p);
}

// Where tubes run into each other (5.17m: a branch, carriageways or tracks joining, two tubes side by side becoming
// one), each mesh is whole, walls, floor and vault, and stood inside the other's room: a wall across the way into a
// branch, fins of the other's walls in the curve where they part. For a mesh other bores reach into (passes/tunnels.js
// gives it their pieces, bore.wgsl cutSlot): what of it lies inside one of them is left out, and the two are one room.
// Since 5.17n the pieces are the other's room exactly (cut.wgsl cutAt: the walkways beside its floor, a bored tube's
// lower half; 5.17m's claimed the room over the walkways too, and the walls left out there opened slits to the sky by
// Giubiasco), so only MEET_IN metres within it (more than cuts.js thin() leaves a bore off its mesh, 5 cm; where two
// cross, a hand's width of each stands past the other, the edge of the opening) and its arch MEET_FIT of its size (the
// mesh's arch is a polygon inside the ellipse). Walls, vault, ceilings and kerbs: from over the other's floor (or its
// walkways' top beside it): from MEET_UNDER under it where the two floors lie within MEET_TIE of one height, else from
// MEET_OVER over it (a branch higher than the tube it opens into: what of this one lies under the branch's floor stays,
// and no slit opens between them). What is walked on (floors, walkways' tops: `onTop`) from MEET_TIE over it: where two
// lie at one height both stay, and the higher of two goes only where the other's room is under it (a walkway running
// on into the other tube stops at its edge). Floors stay: a branch's floor runs on into the room it opens into, at one
// height with that one's where they meet, and where they part the higher shows (left out, the lower would show
// through as a trench); but a passage's gives way where the two are at one height (givesWay). The cap past an end opening
// into the other (T_CAP) goes wherever it lies in that one's room, not only from MEET_IN in (5.18m: where the branch's
// crown stood 0.12 m under the cavern's vault its cap's top stayed, a band across the top of the way into the cavern, seen
// from the branch but not from the cavern, which it faces away from). `own`: the point's height over this tube's own floor
// (its cross-section's, tunnel.c).
// Walking passages (5.22c) are boxes, and their pieces have them to the centimetre (cuts.js FINE_OFF): the opening is as
// wide as the room but for MEET_SNUG, and runs from the other's very floor to its ceiling: under a side way's higher floor
// the wall stays, as its step. (With a hand's width of each past the other, a white pillar stood at every corner and a
// strip hung under the ceiling; from MEET_UNDER under the floor, a black slit showed along it.) Walls go right up to the
// other's ceiling, not MEET_SNUG short of it: that much stayed, a bright line under it. And where one opens into another,
// that one's ceiling stays whole, with the lamps on it (staysOf), but where the side way's rises more than MEET_HEAD over it,
// as over stairs up out of its middle. (With each cut along the other's room, both were gone where the side way's ceiling
// was 1.5 to 5 cm the higher: a hole at 73 of the 132 joints in 20 towns, up to 21 m² by Fribourg's station.)
const MEET_IN : f32 = 0.1;
const MEET_FIT : f32 = 0.99;
const MEET_UNDER : f32 = 0.08;
const MEET_TIE : f32 = 0.05;
const MEET_OVER : f32 = 0.02;
const MEET_SNUG : f32 = 0.015;
const MEET_HEAD : f32 = 0.5;
// Metres a side way's ceiling runs on over the edge of the one it opens into, its floor under that one's, where it lies
// MEET_HAIR behind it or more: between two ceilings half a centimetre apart, one ending where the other begins, was a crack.
// Elsewhere MEET_LAP: more than a piece runs on past its end (cuts.js RUN_ON) or lies off its mesh.
const MEET_EDGE : f32 = 0.3;
const MEET_HAIR : f32 = 0.001;
const MEET_LAP : f32 = 0.03;

// `lift`: metres over where it is a point is looked at, against every other, and further against one whose ceiling gives
// way to this mesh's; it must lie over the other's floor itself (a stair's floor may pass right over the ceiling).
fn inMeets(rel : vec3f, own : f32, onTop : bool, grow : f32, lift : vec2f) -> bool {
  let q = slotPoint(rel);
  if (q.w == 0.0) { return false; }
  let last = min(cutSlot.count, CUT_MOST);
  for (var i = 0u; i < last; i++) {
    let c = cutSlot.list[i];
    let up = lift.x + select(0.0, lift.y, staysOf(c) == STAYS_MESH);
    let r = cutAt(c, q.xyz + vec3f(0.0, 0.0, up), grow, MEET_FIT, false);
    if (r.z == 0.0) { continue; }
    let under = select(select(select(-MEET_OVER, MEET_UNDER, abs(own - r.y) <= MEET_TIE), 0.0, tube.look == LOOK_FOOT), -MEET_TIE, onTop);
    if (r.y - max(up, 0.0) >= -under) { return true; }
  }
  return false;
}

// Whether a place lies in the room of a bore whose floor and ceiling stay, MEET_LAP or more from its walls.
fn inStaying(at : vec2f) -> bool {
  let last = min(cutSlot.count, CUT_MOST);
  for (var i = 0u; i < last; i++) {
    let c = cutSlot.list[i];
    if (staysOf(c) != STAYS_BORE) { continue; }
    let on = onCut(c, at);
    if (on.within && mix(c.halfA, c.halfB, on.share) - abs(on.right) >= MEET_LAP) { return true; }
  }
  return false;
}

// Whether a passage's floor or ceiling gives way at a pixel (5.22c): in the room of the tube it opens into (cuts.js
// meetOf), at that one's floor or by MEET_TIE at most over it (lower, it runs on under it: no slit under that one's edge),
// or at its ceiling or by MEET_TIE at most under it (higher, it closes the room over that one's edge): each is laid along
// its own way, and the two showed through each other. The room's edge is a wall beside its way or, ahead and behind, where it
// ends or gets narrower (a line of dark dots across the ceiling where Lugano's main passage goes on as stairs).
fn givesWay(rel : vec3f, ceiling : bool) -> bool {
  let q = slotPoint(rel);
  if (q.w == 0.0) { return false; }
  let last = min(cutSlot.count, CUT_MOST);
  for (var i = 0u; i < last; i++) {
    let c = cutSlot.list[i];
    if (staysOf(c) != STAYS_BORE) { continue; }
    let on = onCut(c, q.xy);
    if (!on.within) { continue; }
    let h = q.z - mix(c.a.z, c.b.z, on.share);
    let over = h - mix(c.outA.x, c.outB.x, on.share);
    // (Its comparisons in brackets: `h < …, over >` reads as a type's.)
    if (!select(h > -MEET_SNUG && (h < MEET_TIE), over > -MEET_TIE && (over < 0.5 * MEET_SNUG), ceiling)) { continue; }
    let edge = select(MEET_LAP, MEET_EDGE, select(-h, over, ceiling) > MEET_HAIR);
    if (mix(c.halfA, c.halfB, on.share) - abs(on.right) < edge) { continue; }
    if (inStaying(q.xy + on.way * edge) && inStaying(q.xy - on.way * edge)) { return true; }
  }
  return false;
}

// Whether a floor's pixel lies in another bore's room, at its floor's height or over it: a junction, where each
// tube's markings would cross the other's.
fn onOther(rel : vec3f) -> bool {
  let q = slotPoint(rel);
  if (q.w == 0.0) { return false; }
  let last = min(cutSlot.count, CUT_MOST);
  var found = false;
  for (var i = 0u; i < last; i++) {
    let r = cutAt(cutSlot.list[i], q.xyz, 0.3, 1.0, false);
    found = found || (r.z > 0.0 && r.y > -0.3);
  }
  return found;
}

// Graphics → Diagnostics → Show tunnel joins (5.18e): what fsMeet leaves out is drawn instead, in magenta stripes, to
// see at a junction which tube leaves out what (a pipeline of its own, made only once asked for: passes/tunnels.js).
override MEET_SHOW : bool = false;

@fragment
fn fsMeet(in : VSOut) -> @location(0) vec4f {
  let p = tPixel(in);
  // (What of it stands over the ground near its portals, as fsClip.)
  if (tOverGround(in)) { discard; }
  let onTop = in.material == T_WALKWAY && dot(normalize(in.normal), localUp(in.world)) > 0.7;
  // A railway's tracks (beds and rails) stay: a branch's tube ends at the end wall of the cavern it opens into, where
  // the cavern's own track for its line begins (groups.js wallOf, 5.18l; up to 5.18k a branch's tracks gave way inside
  // the other's room, which it ran into, and the two met with a gap or a step). Its fittings on the walls and in the
  // vault (handrails, the overhead line) go with the walls.
  let track = in.material == T_BED || in.material == T_RAIL;
  let foot = tube.look == LOOK_FOOT;
  let ceiling = in.material == T_CEILING;
  var leftOut = foot && (ceiling || in.material == T_FLOOR) && givesWay(in.rel, ceiling);
  if (!leftOut && !track && in.material != T_FLOOR) {
    let fitting = in.material == T_FIXTURE || in.material == T_INSULATOR;
    let grow = select(select(-select(MEET_IN, MEET_SNUG, foot), 0.0, in.material == T_CAP), MEET_FITTING, fitting);
    var lift = vec2f(0.0);
    if (foot && in.material == T_WALL && in.ah.y > 0.5 * tube.spring) {
      lift.x = -MEET_SNUG - select(0.0, MEET_HAIR, in.ah.y > tube.spring - MEET_HAIR);
    }
    if (foot && (ceiling || in.material == T_LAMP || (fitting && in.ah.y > 0.5 * tube.crown))) { lift.y = MEET_HEAD + max(grow, 0.0); }
    leftOut = inMeets(in.rel, in.ah.y, onTop, grow, lift);
  }
  if (leftOut && !MEET_SHOW) { discard; }
  tNoMarks = in.material == T_FLOOR && onOther(in.rel);
  let c = tShade(in, p);
  if (leftOut) {
    let stripe = select(0.35, 1.0, fract((in.along + in.ah.y) * 0.5) < 0.5);
    return vec4f((c.rgb * vec3f(1.4, 0.2, 1.4) + vec3f(0.03, 0.0, 0.03)) * stripe, c.a);
  }
  return c;
}

// The end of a tube's lining round its mouth (clips.js ringMesh) where others' bores reach into the tube's: none of it stands
// in their rooms, as none of its walls does (mouths side by side, 5.22c: tunnels/beside.js).
@fragment
fn fsRing(in : VSOut) -> @location(0) vec4f {
  let p = tPixel(in);
  if (inMeets(in.rel, in.ah.y, false, -select(MEET_IN, MEET_SNUG, tube.look == LOOK_FOOT), vec2f(0.0))) { discard; }
  return tShade(in, p);
}

fn tShade(in : VSOut, p : TPx) -> vec4f {
  let n = normalize(in.normal);
  var colour : vec3f;
  if (in.material == T_DARK) {
    // Far down the tube, beyond what is built: the dark a tunnel goes to (and a jet fan's duct).
    colour = vec3f(0.002);
  } else if (in.material == T_COLLAR) {
    colour = tCollar(in, p) * tOpenLight(n, in.world);
  } else if (in.material == T_WING) {
    colour = tWing(in, p) * tOpenLight(n, in.world);
  } else if (tPit <= 0.0 && (in.along < tube.portals.x - 0.05 || in.along > tube.portals.y + 0.05)) {
    // Out of a portal (5.17u: its cutting's floor, its tracks on it), in the open: lit as the ground round it is, the
    // ballast as light as it is in the photo's daylight (5.17v: a flat dark gray against the photo).
    let lift = select(1.0, 1.6, in.material == T_FLOOR || in.material == T_BED);
    colour = tSurface(in, p, n).albedo * lift * tOpenLight(n, in.world);
  } else {
    let s = tSurface(in, p, n);
    let lit = tLamps(in, n, s.shine);
    // (And the lamps' light thrown back by the floor and the walls: no face in a lit tunnel is black, 5.17p; a
    // luminaire's housing beside its lamp, what its glass spills and the bright vault round it throws back: else its
    // sides black against the glow, as live.)
    let spill = tube.lampColour * select(0.0, 0.3 * exp(-lit.near / 0.5), in.material == T_FIXTURE);
    var day = tDaylight(in, n);
    if (tPit > 0.0) { day = mix(day, tPitLight(in, p, n), tPit); }
    colour = s.albedo * ((lit.diffuse + spill + vec3f(0.003) + tube.lampColour * 0.004) * tube.interior + day) +
      (s.ks * lit.glint + s.glow + tLuminaire(in, p.fw, p.fa)) * tube.interior;
  }
  // (In front of a road tunnel's hillside its floor and kerbs lie in the open, and its floor runs on in as that: tFront.)
  if (tOpen > 0.01) { colour = mix(colour, tFront(in, p, n, tWalkway(p, n, localUp(in.world), 0.0)), tOpen); }
  if (tube.inside < 0.5) { colour = applyAtmosphere(colour, in.world, in.clip.xy); }
  return present(colour, in.clip.xy);
}
