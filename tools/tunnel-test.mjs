/* tunnel-test.mjs — into a tunnel by its mouth and nowhere else (Stage 5.22a), in Node: flying low and fast with Left Shift
 * held, walking, falling and the airplane over tunnels with from 0.5 m of their vault over the ground to 16 m of ground
 * over it, along them and across, on the flat and on slopes, at 20 to 1,080 m/s and 15 to 120 steps a second: never in one.
 * And in by a mouth, however fast, through it or from over it where it stands open; out at the other end, over one
 * crossing right in front of it too, or up where it stands open; a mouth the ground buries is none; put somewhere by a
 * link, in the tunnel there or on the ground over it, also where the tunnel comes after the ground; a tunnel that bends
 * round; its walls and its closed end, however hard one runs at them; one that changes under the body. A passage's stairs up
 * at the ground (5.22c): down them and up again, over their edge, past them at speed; and over a hollow of the ground, over
 * the floor they start from, over themselves. The tunnels are placed ones (tubes.mjs), the ways of moving the app's own.
 * Run: node tools/tunnel-test.mjs
 */

import { FlyController } from '../js/engine/controllers/fly.js';
import { WalkController, BODY } from '../js/engine/controllers/walk.js';
import { PlaneController, PLANE } from '../js/engine/controllers/plane.js';
import { Camera, KEY } from '../js/engine/camera.js';
import { box, horseshoe, circle } from '../js/engine/tunnels/sections.js';
import { TUBE_END } from '../js/engine/tunnels/groups.js';
import { TunnelSet } from '../js/engine/tunnels/tunnels.js';
import { DEG } from '../js/core/math.js';
import { Underground } from '../js/engine/tunnels/bore.js';
import { M_LAT, metresLon, metresFrom, tubeAlong, queryOf, underground } from './tubes.mjs';

const HERE = { lon: 8.95, lat: 46.0 }, LEVEL = 500, EYE = 1.75 * 0.936;
const params = {
  walkSpeed: 1.4, runSpeed: 4.5, jumpHeight: 0.45, gravity: 9.81, maxSlope: 45 * DEG,
  eyeHeight: EYE, bodyHeight: 1.75, bodyWidth: BODY.width, bodyDepth: BODY.depth, bodyMass: BODY.mass, flyThrough: false,
  planeLevel: true, planeRollBuild: 0.8, planeView: 'path',
  plane: { rollRate: 90 * DEG, power: 1, brakes: 1, autoBrake: false, wing: 1.5, gMax: 12, throttleMode: 'speed' },
};
const RATES = [120, 60, 30, 15], SPEEDS = [20, 60, 120, 360];

let failures = 0;
const report = (name, ok, detail) => {
  if (!ok) failures++;
  console.log(`  ${ok ? 'pass' : 'FAIL'}  ${name}: ${detail}`);
};

/* The ground as a height over LEVEL at metres east and north of HERE (terrain/ground.js's face; `heightAt` as drawn, for
 * the portals' grids). Not known while `state.known` is false, still to get finer while `state.fine` is. */
function groundOf(height) {
  const state = { known: true };
  const at = (lon, lat) => { const [e, n] = metresFrom(HERE, { lon, lat }); return LEVEL + height(e, n); };
  const ground = {
    sample(lon, lat, out) {
      const h = at(lon, lat);
      out.height = h; out.level = 18; out.accurate = state.known;
      out.gradE = (at(lon + 0.1 / metresLon(lat), lat) - h) / 0.1; out.gradN = (at(lon, lat + 0.1 / M_LAT) - h) / 0.1;
      return true;
    },
    highest: () => LEVEL + 1000,
    settled: () => state.fine !== false,
  };
  return { ground, heightAt: at, state };
}
const flat = groundOf(() => 0);

/* A flyer at metres (e, n), its feet `up` over the ground there, or `feet` over LEVEL, heading `yaw` (radians, 0 north,
 * clockwise). */
function flyer(land, under, { e = 0, n = 0, up = 3, feet = null, yaw = 0, speed = 60 } = {}) {
  const lon = HERE.lon + e / metresLon(HERE.lat), lat = HERE.lat + n / M_LAT;
  const height = (feet === null ? land.heightAt(lon, lat) + up : LEVEL + feet) + EYE;
  const camera = new Camera({ lon, lat, height, yaw, pitch: 0, speed }), fly = new FlyController();
  fly.enter();
  const s = { camera, land, under, fly, p: { ...params, underground: under }, first: true };
  s.feet = () => camera.height - EYE;
  s.over = () => s.feet() - land.heightAt(camera.lon, camera.lat);
  s.at = () => metresFrom(HERE, camera);
  s.step = (dt, keys) => { fly.step(dt, keys, s.first ? keys : 0, camera, land.ground, s.p, null); s.first = false; };
  s.run = (seconds, rate, keys, each) => { for (let i = 0, k = Math.max(1, Math.round(seconds * rate)); i < k; i++) { s.step(1 / rate, keys); each?.(s); } return s; };
  return s;
}

/* A walker put where a flyer is, its feet on what is under it. */
function walker(land, under, where) {
  const s = flyer(land, under, where), walk = new WalkController();
  walk.enter({});
  s.walk = walk;
  s.feet = () => s.camera.height - walk.eye;
  s.step = (dt, keys) => { walk.step(dt, keys, s.first ? keys : 0, s.camera, land.ground, s.p, null); s.first = false; };
  return s;
}

/* ---- over tunnels: never in ---- */
const SECTIONS = { passage: box({ width: 3, height: 2.6 }), railway: horseshoe({ width: 5, height: 6.2, spring: 3, walkway: 0.6, kerb: 0.35 }),
  bored: circle({ diameter: 7.8, floor: 2.9, walkway: 1.1, kerb: 0.45 }) };
{
  // Flat ground, `cover` metres of it over the vault (under none: the vault standing out of it), the tube along the way
  // flown, across it and askew; its portals far off.
  let runs = 0, steps = 0, deepest = 0, inside = 0, worst = '';
  for (const [name, section] of Object.entries(SECTIONS)) {
    for (const cover of [-0.5, -0.2, 0, 0.1, 0.3, 1, 2, 4, 8, 16]) {
      const floor = LEVEL - cover - section.height;
      for (const way of [[0, 1], [1, 0], [0.5, 0.866]]) {
        // Through (0, 60): 1.2 km either way.
        const tube = tubeAlong(HERE, [-1200, 1200].map((s) => [way[0] * s, 60 + way[1] * s]), section, floor);
        for (const speed of SPEEDS) for (const rate of RATES) for (const keys of [KEY.FORWARD | KEY.DOWN, KEY.FORWARD | KEY.DOWN | KEY.SPRINT]) {
          const s = flyer(flat, underground(tube), { speed });
          s.run(Math.min(3, 1000 / speed), rate, keys, () => { steps++; deepest = Math.min(deepest, s.over()); if (s.under.inside) { inside++; worst = `${name}, ${cover} m, ${speed} m/s, ${rate} a second`; } });
          runs++;
        }
      }
    }
  }
  report('flying low over a tunnel, Left Shift held: the ground holds you', inside === 0 && deepest > -1e-6,
    `${runs} flights at 20 to 1,080 m/s, ${steps} steps, over 0.5 m of vault out of the ground to 16 m of ground: the feet never under it` +
    `${inside ? `; in the tunnel after ${inside} steps (${worst})` : ''}${deepest < -1e-6 ? `; ${(-deepest).toFixed(2)} m under it at most` : ''}`);
}
{
  // A hillside: the tube along its foot, up it and askew, its vault 0.2 m or 1 m under the ground all along.
  const rise = Math.tan(25 * DEG), hill = groundOf((e, n) => e * rise + 3 * Math.sin(n / 15));
  let runs = 0, inside = 0, deepest = 0;
  for (const cover of [0.2, 1]) for (const heading of [0, 90, 180, 270, 40, 200]) {
    const section = SECTIONS.railway, line = [];
    for (let s = -600; s <= 600; s += 4) line.push([Math.sin(heading * DEG) * s, Math.cos(heading * DEG) * s]);
    const heights = line.map(([e, n]) => hill.heightAt(HERE.lon + e / metresLon(HERE.lat), HERE.lat + n / M_LAT));
    const tube = tubeAlong(HERE, line, section, (s) => { const k = Math.min(heights.length - 2, Math.floor(s / 4)), u = s / 4 - k;
      return heights[k] * (1 - u) + heights[k + 1] * u - section.height - cover; });
    for (const yaw of [0, 90, 135, 180, 270]) for (const speed of SPEEDS) for (const rate of RATES) {
      const s = flyer(hill, underground(tube), { e: -Math.sin(yaw * DEG) * 80, n: -Math.cos(yaw * DEG) * 80, yaw: yaw * DEG, speed });
      s.run(Math.min(2, 400 / speed), rate, KEY.FORWARD | KEY.DOWN, () => { deepest = Math.min(deepest, s.over()); if (s.under.inside) inside++; });
      runs++;
    }
  }
  report('... over one in a hillside', inside === 0 && deepest > -1e-6, `${runs} flights down and along a 25° hillside with humps, 0.2 and 1 m of ground over the vault: ${inside} steps in it`);
}
{
  // Walking on it, jumping, and falling onto it from 300 m up at 64 m/s.
  let inside = 0, under = 0, speed = 0;
  for (const cover of [-0.2, 0.05, 0.3, 1]) {
    const section = SECTIONS.passage, tube = tubeAlong(HERE, [[0, -300], [0, 300]], section, LEVEL - cover - section.height);
    const look = (s) => { if (s.under.inside) inside++; under = Math.min(under, s.over()); };
    walker(flat, underground(tube), { up: 0 }).run(6, 120, KEY.FORWARD | KEY.SPRINT | KEY.UP, look);
    const fall = walker(flat, underground(tube), { up: 300 });
    fall.walk.grounded = false;
    fall.run(12, 120, 0, (s) => { look(s); speed = Math.max(speed, -s.walk.vUp); });
  }
  report('... walking, jumping and falling onto it', inside === 0 && under > -0.01, `down at ${speed.toFixed(0)} m/s at most onto 0.05 to 1 m of ground over the vault: ${inside} steps in it`);
}
{
  // The airplane low over it, landing on it, and flown into the ground over it.
  const section = SECTIONS.bored, tube = tubeAlong(HERE, [[0, -3000], [0, 3000]], section, LEVEL - 0.3 - section.height);
  const under = underground(tube), p = { ...params, underground: under };
  const fly = (up, sink, seconds) => {
    const camera = new Camera({ lon: HERE.lon, lat: HERE.lat, height: LEVEL + up + PLANE.eye, yaw: 0, pitch: 0 }), plane = new PlaneController();
    plane.enter({ camera, speed: 90, grounded: false });
    plane.jet.v[2] = -sink;
    let inside = 0;
    for (let i = 0; i < seconds * 120 && !plane.crashed; i++) { plane.step(1 / 120, 0, 0, camera, flat.ground, p, null); if (under.inside) inside++; }
    return { inside, wheels: camera.height - PLANE.eye - LEVEL, crashed: plane.crashed };
  };
  const low = fly(1, 0.5, 3), hard = fly(6, 60, 2);
  report('... and the airplane', !low.inside && !hard.inside && low.wheels > -0.01 && hard.crashed && hard.wheels > -0.01,
    `its wheels ${low.wheels.toFixed(2)} m over the ground after 3 s low over 0.3 m of it; sinking at 60 m/s: crashed on the ground, not in the tunnel`);
}

/* ---- by the mouth: in, and out again ----
 * A hillside rising 1 in 1.5 from 2 m behind the portal, 200 m through it, falling as steeply beyond, the tunnel's mouths
 * OUT metres out of its portals; the portals' grids worked out from it (clips.js clipGrid), so its lining ends on a plane
 * leaning back along the slope. */
const LONG = 200, OUT = 0.5, steep = (n) => Math.max(0, Math.min(60, (n - 2) / 1.5, (LONG - 2 - n) / 1.5));
const mountain = groundOf((e, n) => steep(n));
const through = (section, floor = LEVEL) => tubeAlong(HERE, [[0, -OUT], [0, LONG + OUT]], section, floor, { ground: mountain.heightAt });
{
  let runs = 0, missed = [];
  for (const [name, section] of Object.entries(SECTIONS)) for (const speed of [2, ...SPEEDS]) for (const rate of RATES) for (const down of [0, KEY.DOWN]) {
    const s = flyer(mountain, underground(through(section)), { n: -30, up: down ? 0 : 0.6, speed });
    let inAt = null, outAt = null, highest = -Infinity;
    s.run((300 / speed) * (down ? 1.5 : 1), rate, KEY.FORWARD | down, () => {
      const n = s.at()[1];
      if (s.under.inside) inAt ??= n; else if (inAt !== null) outAt ??= n;
      if (n > 1 && n < LONG - 1) highest = Math.max(highest, s.feet() - LEVEL);
    });
    runs++;
    const stride = (speed / rate) + 0.1;
    if (!(inAt !== null && inAt <= stride && outAt !== null && outAt >= LONG && highest < 1)) missed.push(`${name} ${speed} m/s ${rate} a second${down ? ' Shift' : ''} (in ${inAt?.toFixed(1)}, out ${outAt?.toFixed(1)}, ${highest.toFixed(1)} m up)`);
  }
  report('flying in by a mouth, through and out at the other end', !missed.length, `${runs - missed.length} of ${runs} flights at 2 to 360 m/s, level and with Left Shift held, along its floor all the way` +
    (missed.length ? `; not: ${missed.slice(0, 4).join('; ')}` : ''));
}
{
  const s = walker(mountain, underground(through(SECTIONS.passage)), { n: -6, up: 0 });
  let highest = -Infinity;
  s.run(60, 120, KEY.FORWARD | KEY.SPRINT, () => { if (s.at()[1] < LONG - 1) highest = Math.max(highest, s.feet() - LEVEL); });
  report('walking in by a mouth, through and out at the other end', s.at()[1] > LONG + 10 && highest < 0.01 && !s.under.inside, `${s.at()[1].toFixed(0)} m on after a minute's run, the feet at most ${highest.toFixed(3)} m over its floor`);
}
{
  const section = horseshoe({ width: 24, height: 14, spring: 6 }), under = underground(through(section)), p = { ...params, underground: under };
  const camera = new Camera({ lon: HERE.lon, lat: HERE.lat - 300 / M_LAT, height: LEVEL + 4 + PLANE.eye, yaw: 0, pitch: 0 }), plane = new PlaneController();
  plane.enter({ camera, speed: 100, grounded: false });
  let inside = 0;
  for (let i = 0; i < 4.5 * 120 && !plane.crashed; i++) { plane.step(1 / 120, 0, 0, camera, mountain.ground, p, null); if (under.inside) inside++; }
  const n = metresFrom(HERE, camera)[1];
  report('the airplane in by a mouth, through and out', !plane.crashed && inside > 100 && n > LONG && !under.inside, `${plane.crashed ? 'crashed' : 'flew on'} ${n.toFixed(0)} m on, ${(inside / 120).toFixed(1)} s in the tunnel`);
}
{
  // Down from over the portal (Left Shift alone): into it where it stands open in front of the slope, onto the hillside over
  // the vault behind that; and along down the slope over it out past the portal, at any speed: in by the opening or past it,
  // never in from behind where the ground covers it.
  const section = SECTIONS.railway, tube = through(section), slice = tube.clips[0].slice, crown = section.height;
  const open = slice.a + slice.beta * crown - OUT, drop = (n) => {
    const s = flyer(mountain, underground(tube), { n, up: 12, speed: 10 }).run(4, 60, KEY.DOWN);
    return { inside: s.under.inside, feet: s.feet() - LEVEL, over: s.over() };
  };
  const front = drop(open - 0.6), behind = drop(open + 1.5);
  report('down from over a portal: in where it stands open, onto the hillside behind that', front.inside && Math.abs(front.feet) < 0.01 && !behind.inside && Math.abs(behind.over) < 0.01,
    `its vault starts ${open.toFixed(1)} m in: 0.6 m in front of that down to its floor, 1.5 m behind it onto the hillside ${behind.feet.toFixed(1)} m over it`);
  let wrong = 0, entered = 0, runs = 0;
  for (const speed of SPEEDS) for (const rate of RATES) for (const e of [-1.5, 0, 1]) {
    const s = flyer(mountain, underground(tube), { e, n: 60, up: 1, yaw: 180 * DEG, speed });
    let was = false;
    s.run(Math.min(4, 120 / speed), rate, KEY.FORWARD | KEY.DOWN, () => {
      const n = s.at()[1];
      if (s.under.inside && !was) { entered++; if (n > open + 0.5) wrong++; }
      was = s.under.inside;
    });
    runs++;
  }
  report('... and down along the slope over it', wrong === 0, `${runs} flights out over the portal: ${entered} into its opening, ${wrong} through the hillside behind it`);
  // Up again out of it there: there is no vault over it.
  const up = flyer(mountain, underground(tube), { n: open - 4, feet: 0.5, speed: 10 }).run(2, 60, KEY.UP);
  report('... and up out of it there', !up.under.inside && up.feet() - LEVEL > 15, `${(up.feet() - LEVEL).toFixed(1)} m up after 2 s at 10 m/s, ${up.under.inside ? 'still in it' : 'out of it'}`);
}
{
  // A passage crossing right in front of a mouth, 0.1 to 0.45 m of ground over its vault, its wall where the tunnel's floor
  // ends or 0.3 m on: out of the tunnel over it and in again, never in the passage.
  const section = SECTIONS.railway, passage = SECTIONS.passage;
  let runs = 0, fallen = 0, lowest = 0, through = 0;
  for (const cover of [0.1, 0.2, 0.45]) for (const gap of [0, 0.3]) {
    const main = tubeAlong(HERE, [[0, -OUT], [0, LONG + OUT]], section, LEVEL, { ground: mountain.heightAt });
    const n = -OUT - gap - passage.half, crossing = tubeAlong(HERE, [[-60, n], [60, n]], passage, LEVEL - cover - passage.height);
    for (const [from, yaw] of [[30, 180], [-30, 0]]) for (const speed of [0, ...SPEEDS]) for (const rate of speed ? RATES : [120]) {
      const s = (speed ? flyer : walker)(mountain, underground(main, crossing), { n: from, feet: 0, yaw: yaw * DEG, speed });
      s.run(speed ? 60 / speed : 16, rate, KEY.FORWARD | (speed ? KEY.DOWN : KEY.SPRINT), () => {
        if (s.under.tube === crossing.key) fallen++;
        if (s.at()[1] < -0.6) lowest = Math.min(lowest, s.over());
      });
      runs++;
      if (s.at()[1] * from < 0) through++;
    }
  }
  report('out of a mouth over a passage crossing in front of it, and in again', fallen === 0 && lowest > -1e-6 && through === runs,
    `${runs} times, walking and flying at 20 to 360 m/s with Left Shift held, 0.1 to 0.45 m of ground over the passage: ${fallen} steps in the passage${lowest < -1e-6 ? `, ${(-lowest).toFixed(2)} m under the ground` : ''}` +
    (through < runs ? `; ${runs - through} did not come through` : ''));
}
{
  // A mouth buried under the ground in front of it (3 m over its vault): none.
  const section = SECTIONS.passage, buried = groundOf(() => section.height + 3);
  const tube = tubeAlong(HERE, [[0, 0], [0, LONG]], section, LEVEL, { ground: buried.heightAt });
  let inside = 0;
  for (const speed of SPEEDS) for (const rate of RATES) flyer(buried, underground(tube), { n: -30, speed }).run(Math.min(2, 200 / speed), rate, KEY.FORWARD | KEY.DOWN, (s) => { if (s.under.inside) inside++; });
  report('a mouth the ground buries is none', inside === 0, `flown over it at 20 to 360 m/s, Left Shift held: ${inside} steps in it`);
}

/* ---- put somewhere ---- */
{
  const section = SECTIONS.railway, tube = through(section), thin = tubeAlong(HERE, [[0, -300], [0, 300]], section, LEVEL - 0.2 - section.height);
  const stays = (land, t, where) => {
    const s = flyer(land, underground(t), where).run(0.5, 60, 0);
    return { inside: s.under.inside, still: Math.abs(s.feet() - LEVEL - where.feet) < 1e-6 };
  };
  const deep = stays(mountain, tube, { n: 100, feet: 1 }), mouth = stays(mountain, tube, { n: 3, feet: 0.5 }), over = stays(mountain, tube, { n: 100, feet: 60 });
  const onThin = stays(flat, thin, { feet: 0.04 }), under = stays(flat, thin, { feet: -5 });
  // Under its floor (a link made before the floor was fitted higher): set on it.
  const low = flyer(mountain, underground(tube), { n: 100, feet: -0.9 }).run(0.5, 60, 0), lifted = low.feet() - LEVEL;
  report('put somewhere by a link: in the tunnel there, or on the ground over it',
    deep.inside && mouth.inside && !over.inside && !onThin.inside && under.inside && [deep, mouth, over, onThin, under].every((s) => s.still) &&
      low.under.inside && Math.abs(lifted) < 1e-6,
    `100 m in: ${deep.inside ? 'in it' : 'not in it'}; 3 m in, the hillside passing through it there: ${mouth.inside ? 'in it' : 'not in it'}; on the hill over it: ${over.inside ? 'in it' : 'on the hill'}; ` +
    `on 0.2 m of ground over the vault: ${onThin.inside ? 'in it' : 'on the ground'}; 0.9 m under its floor: ${low.under.inside ? `in it, ${lifted.toFixed(2)} m over its floor` : 'not in it'}`);
  // Put in it before the ground there is loaded: in it, and still once it is; over it, off in the open meanwhile: not in it
  // when it comes down into its room through ground not known yet.
  const land = groundOf((e, n) => steep(n));
  land.state.known = false;
  const s = flyer(land, underground(tube), { n: 100, feet: 1 });
  s.run(0.5, 60, KEY.FORWARD);
  const before = s.under.inside;
  land.state.known = true;
  s.run(0.5, 60, KEY.FORWARD);
  const after = s.under.inside, o = flyer(land, underground(tube), { n: 100, up: 5, speed: 100 });
  land.state.known = false;
  o.run(0.9, 60, KEY.DOWN);
  const sunk = o.feet() - LEVEL, inIt = o.under.inside;
  land.state.known = true;
  o.run(0.2, 60, 0);
  // On the ground over a passage with a thin roof, its vault up to 0.8 m out of it, put there a few steps before that ground
  // is known (a link's height rounded: 5 cm under it): on it, not through the roof.
  let runs = 0, sunkIn = 0;
  for (const cover of [0.04, 0, -0.1, -0.3, -0.5, -0.8]) for (const feet of [0, -0.05]) for (const wait of [1, 8]) for (const body of [flyer, walker]) {
    const level = groundOf(() => 0), roofed = tubeAlong(HERE, [[0, -300], [0, 300]], SECTIONS.passage, LEVEL - cover - SECTIONS.passage.height);
    const on = body(level, underground(roofed), { feet });
    on.walk?.enter({ arrive: true });
    level.state.known = false;
    on.run(wait / 60, 60, 0);
    level.state.known = true;
    on.run(0.5, 60, 0);
    runs++;
    if (on.under.inside) sunkIn++;
  }
  report('... before the ground there is loaded', before && after && !inIt && Math.abs(o.over()) < 0.01 && !sunkIn,
    `put in the tunnel: in it before and after; flown down through ground not loaded, to ${sunk.toFixed(0)} m over its floor: ${inIt ? 'in it' : 'not in it'}, set on the hill once it is; ` +
    `put on a passage's thin roof: through it ${sunkIn} of ${runs} times`);
}
{
  // In a passage right over a wider tunnel's vault, what is built is cut away round the feet: it is that one's room they
  // are in.
  const rail = SECTIONS.railway, both = queryOf(tubeAlong(HERE, [[0, -50], [0, 50]], rail, LEVEL - 0.3 - rail.height), tubeAlong(HERE, [[-50, 0], [50, 0]], SECTIONS.passage, LEVEL));
  const cleared = both.roomAt(HERE.lon, HERE.lat, LEVEL);
  report('a passage 0.3 m over a wider tunnel is a room of its own', cleared, `what is built there ${cleared ? 'cut away' : 'in the way'}`);
}

{
  // The ground there known, the tunnel still to come (a page just opened on a link, a session that ended in one): held
  // where it was put, or where it flies on to, till the tunnel comes, then in it; where none comes, set on the hill once
  // that is known, or after 12 s.
  const tube = through(SECTIONS.railway);
  const late = (comes, placed, body, keys = 0, land = mountain) => {
    const query = queryOf(...(placed && comes === 0 ? [tube] : []));
    let time = 0;
    query.awaited = () => time < comes;
    const s = body(land, new Underground(query, () => time * 1000), { n: 100, feet: 1, speed: 5 }), from = s.feet();
    let lifted = null;
    s.run(14, 60, keys, () => {
      time += 1 / 60;
      land.state.fine = time > 1;
      if (placed && time >= comes) query.tubes = [tube];
      if (lifted === null && s.feet() > from + 0.01) lifted = time;
    });
    return { inside: s.under.inside, lifted, feet: s.feet() - LEVEL, over: s.over(), north: s.at()[1], grounded: s.walk?.grounded };
  };
  const arriving = (land, under, where) => { const s = walker(land, under, where); s.walk.enter({ arrive: true }); return s; };
  const held = late(3, true, flyer), on = late(3, true, flyer, KEY.FORWARD), none = late(3, false, flyer), never = late(Infinity, false, flyer);
  const walks = late(3, true, arriving), there = late(0, true, arriving), hill = late(3, false, arriving);
  // (The first ground in coarse, level with the feet or under the tunnel, the hill only a second later.)
  const coarse = (up) => { const land = groundOf((e, n) => (land.state.fine ? steep(n) : up)); land.state.fine = false; return land; };
  const early = [1.3, 0.9, -3].flatMap((up) => [late(3, true, flyer, 0, coarse(up)), late(3, true, arriving, 0, coarse(up))]);
  // (On open ground, whatever may still come there: off at once.)
  const query = queryOf(), open = walker(flat, new Underground(query, () => 0), { feet: 0.3 });
  query.awaited = () => true;
  open.walk.enter({ arrive: true });
  open.run(0.1, 60, 0);
  const off = !open.walk.arriving && open.walk.grounded;
  const near = (a, b, by = 0.05) => Math.abs(a - b) < by;
  report('... before the tunnel there has come', held.inside && held.lifted === null && near(held.feet, 1) && on.inside && near(on.north, 170, 1) &&
    !none.inside && near(none.lifted, 3) && near(none.over, 0) && !never.inside && near(never.lifted, 12, 0.1) && near(never.over, 0) &&
    walks.inside && walks.grounded && near(walks.feet, 0) && there.inside && near(there.feet, 0) && !hill.inside && near(hill.over, 0) &&
    early.every((q) => q.inside) && off,
    `3 s after the ground: held till then, ${held.inside ? 'in it' : 'not in it'}; flown on, ${on.inside ? `in it ${on.north.toFixed(0)} m in` : 'not in it'}; none there: on the hill after ${none.lifted?.toFixed(1)} s; ` +
    `never known: after ${never.lifted?.toFixed(1)} s; walking: ${walks.inside ? 'on its floor' : 'not in it'}; ` +
    `over a first coarse ground level with the feet or under them: in it ${early.filter((q) => q.inside).length} of ${early.length}; ` +
    `a walker put on open ground: ${off ? 'off at once' : 'held'}`);
  // What the tunnels' thread says it still has to do (workers/tunnels.js: what `awaited` goes by): a tube's mesh till it is
  // drawn, not only till it is made; one to be tried again later is none.
  const toDo = (r) => TunnelSet.prototype.pending.call({ records: new Map([[1, r]]), impliedAsked: new Set(), passages: { undecided: 0 }, levels: { undecided: 0 } }, 1000);
  const todo = [{ meshWanted: true }, { meshBusy: true }, { meshWanted: true, meshAgainAt: 2000 }, { settled: true, meshBusy: true }].map(toDo).join();
  report('... a tunnel being made counts till it is drawn', todo === '1,1,0,0', `to make 1, on its way 1, to be tried again later 0, drawn 0: ${todo}`);
}

/* ---- a passage's stairs up at the ground (5.22c) ----
 * 3 m wide and 2.6 m high, 3.5 m under the ground, a stair of 1 in 2 up to it at either end, open to the sky for its first
 * 5.2 m; or the ground falling to the east and the north, and the stair steeper: open for 4 m. */
const DEEP = 3.5, STAIR = 7, PASSAGE = 60;
const stairsOn = (land) => {
  const top = [0, PASSAGE].map((n) => land.heightAt(HERE.lon, HERE.lat + n / M_LAT)), mid = Math.min(...top) - DEEP;
  const floor = (s) => (s < STAIR ? top[0] + ((mid - top[0]) * s) / STAIR : s > PASSAGE - STAIR ? mid + ((top[1] - mid) * (s - PASSAGE + STAIR)) / STAIR : mid);
  return tubeAlong(HERE, [[0, 0], [0, STAIR], [0, PASSAGE - STAIR], [0, PASSAGE]], SECTIONS.passage, floor, { ends: [TUBE_END.TOP, TUBE_END.TOP], ground: land.heightAt });
};
const slope = groundOf((e, n) => -0.05 * e - 0.02 * n);
for (const [name, land] of [['flat ground', flat], ['a slope', slope]]) {
  const tube = stairsOn(land), floorAt = (s) => tube.floorAt(s.at()[1]);
  {
    // On foot down the one stair, through and up the other; the feet on its floor all the way, none of it a fall.
    let off = 0, first = null, last = null, air = 0;
    const s = walker(land, underground(tube), { n: -3, up: 0 });
    s.run(20, 120, KEY.FORWARD | KEY.SPRINT, () => {
      const n = s.at()[1];
      if (s.under.inside) { first ??= n; last = n; off = Math.max(off, Math.abs(s.feet() - floorAt(s))); if (!s.walk.grounded) air++; }
    });
    report(`down a passage's stairs, through and up again on foot, ${name}`, first < 0.05 && last > PASSAGE - 0.05 && off < 0.02 && !air && !s.under.inside && s.at()[1] > PASSAGE + 5 && Math.abs(s.over()) < 0.01,
      `in it from ${first?.toFixed(2)} to ${last?.toFixed(2)} m, the feet at most ${(100 * off).toFixed(1)} cm off its floor, ${air} steps in the air; then ${s.at()[1].toFixed(0)} m on, on the ground`);
  }
  {
    // Over their edge from beside: down onto them and held by the far wall; sneaking, held at the edge; hopping, never on the
    // ground that is not there.
    const over = (keys, n = 3, seconds = 6) => {
      let hung = 0;
      const s = walker(land, underground(tube), { e: -4, n, up: 0, yaw: 90 * DEG });
      s.run(seconds, 120, keys, () => { const [e, m] = s.at(); if (Math.abs(e) < 1.4 && m > 0 && m < 3.9 && s.walk.grounded && s.feet() > floorAt(s) + 0.05) hung++; });
      return { s, hung, e: s.at()[0], up: s.feet() - floorAt(s) };
    };
    const walked = over(KEY.FORWARD), hopped = [1.5, 2.5, 3.5].map((n) => over(KEY.FORWARD | KEY.UP, n)), run = over(KEY.FORWARD | KEY.SPRINT | KEY.UP), sneaked = over(KEY.FORWARD | KEY.DOWN);
    const down = (q) => q.s.under.inside && q.hung === 0 && Math.abs(q.e - 1.2) < 0.01;
    report('... over their edge from beside', down(walked) && Math.abs(walked.up) < 0.01 && hopped.every(down) && down(run) && !sneaked.s.under.inside && sneaked.e < -1.5 && sneaked.e > -1.6,
      `walking: on them, held ${walked.e.toFixed(2)} m from their middle by the far wall; hopping and running: ${hopped.filter(down).length + (down(run) ? 1 : 0)} of 4 so, ` +
      `${walked.hung + run.hung + hopped.reduce((k, q) => k + q.hung, 0)} steps on ground that is not there; sneaking: held at the edge, ${(-sneaked.e).toFixed(2)} m from it`);
  }
  {
    // Skimming over them at speed with Left Shift held, along them and across: the ground holds you as if it were whole.
    let runs = 0, inside = 0, deepest = 0;
    for (const [e, n, yaw] of [[0, -40, 0], [0.8, 100, 180], [-40, 2, 90], [40, 4, 270], [-30, -26, 45]]) for (const speed of [13, ...SPEEDS]) for (const rate of RATES) {
      flyer(land, underground(tube), { e, n, up: 0, yaw: yaw * DEG, speed }).run(Math.min(8, 160 / speed), rate, KEY.FORWARD | KEY.DOWN, (s) => { if (s.under.inside) inside++; deepest = Math.min(deepest, s.over()); });
      runs++;
    }
    report('... flying over them at speed, Left Shift held', inside === 0 && deepest > -1e-6, `${runs} flights at 13 to 360 m/s along and across: ${inside} steps in it, the feet ${(-deepest).toFixed(2)} m under the ground at most`);
  }
  {
    // Flying slowly: down them and through, Left Shift held; straight down into them, however fast; up again out of them; and
    // level with the ground across them, nothing in the way.
    let through = 0, runs = 0;
    for (const speed of [1, 4, 11]) for (const rate of RATES) {
      let deep = 0;
      const s = flyer(land, underground(tube), { n: -3, up: 0, speed });
      s.run(45 / speed, rate, KEY.FORWARD | KEY.DOWN, () => { if (s.under.inside) deep = Math.min(deep, s.over()); });
      runs++;
      if (s.under.inside && deep < -DEEP + 0.7 && Math.abs(s.feet() - floorAt(s)) < 0.01) through++;
    }
    const drops = [2, 120, 360].map((speed) => flyer(land, underground(tube), { n: 3, up: 2, speed }).run(3, 60, KEY.DOWN));
    const lifts = [2, 120].map((speed) => flyer(land, underground(tube), { n: 3, up: -1, speed }).run(3, 60, KEY.UP));
    const past = [1, 5, 11, 60].map((speed) => flyer(land, underground(tube), { e: -4, n: 3, up: 0, yaw: 90 * DEG, speed }).run(8 / speed, 60, KEY.FORWARD));
    report('... flying slowly down them, straight down into them, out of them and across', through === runs && drops.every((s) => s.under.inside && Math.abs(s.feet() - floorAt(s)) < 0.01) &&
      lifts.every((s) => !s.under.inside && s.over() > 4) && past.every((s) => !s.under.inside && s.at()[0] > 3.5),
      `${through} of ${runs} flights down and along its floor at 1 to 11 m/s; straight down onto them ${drops.filter((s) => s.under.inside).length} of 3, up out of them ${lifts.filter((s) => !s.under.inside).length} of 2; ` +
      `level with the ground across them ${past.filter((s) => s.at()[0] > 3.5).length} of 4`);
  }
  {
    // Up them and out from inside at any speed; the airplane rolling over them; a link onto them, and level with the ground
    // over them; fallen from 300 m up onto them.
    let out = 0, runs = 0;
    for (const speed of SPEEDS) for (const rate of RATES) {
      const s = flyer(land, underground(tube), { n: 30, feet: tube.floorAt(30) - LEVEL + 0.2, speed }).run(60 / speed, rate, KEY.FORWARD);
      runs++;
      if (!s.under.inside && s.at()[1] > PASSAGE + 5 && s.over() > -0.01) out++;
    }
    const under = underground(tube), plane = new PlaneController(), camera = new Camera({ lon: HERE.lon, lat: HERE.lat - 20 / M_LAT, height: land.heightAt(HERE.lon, HERE.lat - 20 / M_LAT) + PLANE.eye, yaw: 0, pitch: 0 });
    let rolledIn = 0;
    plane.enter({ camera, grounded: true });
    plane.jet.v[1] = 20;
    for (let i = 0; i < 4 * 120 && !plane.crashed; i++) { plane.step(1 / 120, 0, 0, camera, land.ground, { ...params, underground: under }, null); if (under.inside) rolledIn++; }
    const rolled = metresFrom(HERE, camera)[1], put = [0, -1].map((up) => walker(land, underground(tube), { n: 3, up }));
    for (const s of put) { s.walk.enter({ arrive: true }); s.run(1, 120, 0); }
    const fall = walker(land, underground(tube), { n: 2.5, up: 300 });
    fall.walk.grounded = false;
    fall.run(12, 120, 0);
    const on = (s) => s.under.inside && s.walk.grounded && Math.abs(s.feet() - floorAt(s)) < 0.01;
    report('... up them and out at speed, the airplane over them, put and fallen onto them', out === runs && !rolledIn && !plane.crashed && rolled > 8 && put.every(on) && on(fall),
      `out ${out} of ${runs} times at 20 to 360 m/s; the airplane rolled ${(rolled + 20).toFixed(0)} m over them, ${rolledIn} steps in it; put on them ${put.filter(on).length} of 2; from 300 m up ${on(fall) ? 'on them' : 'NOT on them'}`);
  }
}

{
  // Stairs whose floor is not the lowest one there: over a hollow of the ground; climbing out of a wide passage in that one's
  // own room; folding back over themselves, their flights 0.35 m aside of each other. On foot along them from a place in
  // them (`placeOf`: metres along them by metres east and north): the feet on their floor all the way, and in them.
  const along = (land, tubes, tube, { e, n, yaw = 0 }, seconds, placeOf) => {
    const start = placeOf(e, n), s = walker(land, underground(...tubes), { e, n, feet: tube.floorAt(start) - LEVEL, yaw: yaw * DEG });
    s.walk.enter({ arrive: true });
    s.step(1 / 120, 0);
    let off = 0, left = 0;
    s.run(seconds, 120, KEY.FORWARD, () => { if (!s.under.inside) left++; off = Math.max(off, Math.abs(s.feet() - tube.floorAt(placeOf(...s.at())))); });
    return { off, left, far: Math.abs(placeOf(...s.at()) - start) };
  };
  const hollow = groundOf((e, n) => (Math.abs(e) < 3 && n > 0.6 && n < 2.2 ? -1.3 : 0)), over = stairsOn(hollow);
  const main = tubeAlong(HERE, [[0, 0], [0, 40]], box({ width: 6, height: 4 }), LEVEL - 6);
  const ramp = tubeAlong(HERE, [[1.5, 10], [1.5, 18], [6, 26]], box({ width: 2, height: 2.6 }), (s) => LEVEL - 6 + s / 4, { ends: [TUBE_END.JOIN, TUBE_END.CLOSED] });
  const fold = tubeAlong(HERE, [[0, 0], [0, 10], [0.35, 10.3], [0.35, 0]], box({ width: 1.5, height: 2.3 }), (s) => LEVEL - 8 + 0.3 * s, { ends: [TUBE_END.CLOSED, TUBE_END.CLOSED] });
  const upper = (e, n) => fold.length - n, lower = (e, n) => n;
  const walks = [['over a hollow', along(hollow, [over], over, { e: 0, n: 0.3 }, 5, lower)],
    ['up a ramp in its passage', along(flat, [main, ramp], ramp, { e: 1.5, n: 10.2 }, 5, (e, n) => n - 10)],
    ['... down it', along(flat, [ramp, main], ramp, { e: 1.2, n: 17, yaw: 180 }, 4, (e, n) => n - 10)],
    ['on the upper of two flights', along(flat, [fold], fold, { e: 0.1, n: 9, yaw: 180 }, 5, upper)],
    ['under it', along(flat, [fold], fold, { e: 0.3, n: 1 }, 5, lower)]];
  report('stairs over lower floors: on their own', walks.every(([, w]) => w.off < 0.02 && !w.left && w.far > 5),
    walks.map(([name, w]) => `${name} ${w.far.toFixed(1)} m, the feet at most ${(100 * w.off).toFixed(1)} cm off${w.left ? `, ${w.left} steps NOT in them` : ''}`).join('; '));
}

/* ---- in it ---- */
{
  // Into a spiral by its mouth and round it (300 m round, 1.75 turns, climbing 25 m a turn), turning with it: in it all the
  // way. It passes over its own start, 25 m up, and on past the line its portal lies on, where the half of it out there was
  // in no bore up to 5.18y.
  const R = 300, section = SECTIONS.railway, line = [];
  for (let n = -100; n < 0; n += 2) line.push([0, n]);
  for (let a = 0; a <= 1.75 * 360; a += 0.5) line.push([R - R * Math.cos(a * DEG), R * Math.sin(a * DEG)]);
  const floor = (s) => LEVEL + Math.max(0, s - 100) / (2 * Math.PI * R) * 25, hills = groundOf((e, n) => (n < -98 && e < 8 ? 0 : 200));
  let lost = 0, most = 0, steps = 0, length = 0;
  for (const speed of [20, 120, 360]) {
    const tube = tubeAlong(HERE, line, section, floor), s = flyer(hills, underground(tube), { e: 0.2, n: -120, feet: 1, speed }), query = s.under.tunnels;
    length = tube.length;
    for (let i = 0, k = Math.floor((length - 30) / speed * 120); i < k; i++) {
      const b = s.under.inside ? query.boreAt(s.camera.lon, s.camera.lat, s.feet()) : null;
      if (b) { s.camera.yaw = Math.atan2(-b.rightY, b.rightX); most = Math.max(most, s.feet() - b.floor); }
      s.step(1 / 120, KEY.FORWARD);
      if (s.at()[1] > -99 || i > 1200) { steps++; if (!s.under.inside) lost++; }
    }
  }
  report('into a spiral tunnel and round it: in it all the way', lost === 0 && most < 5, `${(length / 1000).toFixed(1)} km, over its own start, at 20 to 360 m/s: ${lost} of ${steps} steps out of it, at most ${most.toFixed(1)} m over its floor`);
  // Put 1 m over its floor by a link, every 10 degrees round it, from in front of its portal: in it there.
  let puts = 0, notIn = 0;
  for (let a = 10; a < 620; a += 10) {
    const s = flyer(hills, underground(tubeAlong(HERE, line, section, floor)), { n: -110, feet: 0 }).run(0.05, 60, KEY.FORWARD);
    s.camera.setLonLatHeight(HERE.lon + (R - R * Math.cos(a * DEG)) / metresLon(HERE.lat), HERE.lat + (R * Math.sin(a * DEG)) / M_LAT, floor(100 + a * DEG * R) + 1 + EYE);
    s.run(0.1, 60, 0);
    puts++;
    if (!s.under.inside) notIn++;
  }
  report('... and put in it anywhere from in front of its portal', notIn === 0, `${puts - notIn} of ${puts} places in it`);
}
{
  // Flown in by the mouth, then thrown at its wall on foot at up to 500 m/s (a flight's speed kept): never through it.
  let runs = 0, out = 0;
  for (const e of [0, 1.6, 2.15]) for (const across of [15, 60, 200, 500]) for (const along of [0, 1]) {
    const s = flyer(mountain, underground(through(SECTIONS.railway)), { e, n: -20, feet: 1, speed: 20 }).run(3, 120, KEY.FORWARD), walk = new WalkController();
    walk.enter({ velocity: { east: across, north: across * along, up: 0 } });
    runs++;
    for (let i = 0; i < 120 && s.under.inside; i++) { s.under.follow(s.camera); walk.step(1 / 120, 0, 0, s.camera, mountain.ground, s.p, null); }
    if (!s.under.inside && s.at()[1] < LONG) out++;
  }
  report('thrown at its wall on foot', out === 0, `${out} of ${runs} times through it, at 15 to 500 m/s from 0 to 2.15 m off its middle`);
}
{
  // A tunnel that ends in the mountain, 60 m in under 60 m of it (its line's data ends there): walked, run, flown and rolled
  // at, and at its corners: held in it (up to 5.18y the hillside over it was the floor past its end).
  const ends = [TUBE_END.PORTAL, TUBE_END.CLOSED], closed = (section) => tubeAlong(HERE, [[0, 0], [0, 60]], section, LEVEL, { ends });
  const said = [['walked', walker, KEY.FORWARD, 0], ['run', walker, KEY.FORWARD | KEY.SPRINT, 0], ['run into its corner', walker, KEY.FORWARD | KEY.SPRINT, 40], ['flown', flyer, KEY.FORWARD, 0], ['flown into its corner', flyer, KEY.FORWARD | KEY.SPRINT, 40]].map(([what, body, keys, yaw]) => {
    const s = body(mountain, underground(closed(SECTIONS.railway)), { n: 52, feet: 0, yaw: yaw * DEG, speed: 60 }).run(8, 120, keys);
    return { what, ok: s.under.inside && s.at()[1] > 59 && s.feet() - LEVEL < 6.2, at: s.at()[1] };
  });
  for (const [what, speed] of [['rolled at 36 km/h, stopped', 10], ['at 108 km/h, crashed', 30]]) {
    const under = underground(closed(horseshoe({ width: 24, height: 14, spring: 6 }))), plane = new PlaneController();
    const camera = new Camera({ lon: HERE.lon, lat: HERE.lat + 30 / M_LAT, height: LEVEL + PLANE.eye, yaw: 0, pitch: 0 });
    plane.enter({ camera, grounded: true });
    plane.jet.v[1] = speed;
    for (let i = 0; i < 6 * 120 && !plane.crashed; i++) plane.step(1 / 120, 0, 0, camera, mountain.ground, { ...params, underground: under }, null);
    const north = metresFrom(HERE, camera)[1];
    said.push({ what, ok: under.inside && north > 59 && north <= 60 && Math.abs(camera.height - LEVEL - PLANE.eye) < 0.01 && Boolean(plane.crashed) === speed > 15, at: north });
  }
  report('a tunnel that ends in the mountain holds you in it', said.every((q) => q.ok), said.map((q) => `${q.what} ${q.at.toFixed(1)} m in${q.ok ? '' : ' NOT held'}`).join(', '));
}
{
  // A tall tunnel opening into a low one, 5 m high, and back: flown right under the tall one's vault, down into the low one.
  const deep = groundOf(() => 100), tall = horseshoe({ width: 12, height: 14, spring: 7 }), ends = [TUBE_END.PORTAL, TUBE_END.JOIN];
  const tubes = [tubeAlong(HERE, [[0, 0], [0, 100]], tall, LEVEL, { ends }), tubeAlong(HERE, [[0, 200], [0, 100]], horseshoe({ width: 5, height: 5, spring: 3 }), LEVEL + 0.4, { ends })];
  let runs = 0, through = 0, highest = -Infinity;
  for (const speed of SPEEDS) for (const rate of RATES) {
    const s = flyer(deep, underground(...tubes), { n: 50, feet: 11.5, speed });
    s.run(120 / speed, rate, KEY.FORWARD, () => { highest = Math.max(highest, s.feet() - LEVEL); });
    runs++;
    if (s.under.tube === tubes[1].key && s.at()[1] > 165) through++;
  }
  report('from under the vault of a tall tunnel on into a low one it opens into', through === runs && highest < 12, `${through} of ${runs} flights at 20 to 360 m/s, from 11.5 m over the tall one's floor`);
}
{
  // Its tube takes another's place 3 m aside and 4 m higher while one flies in it: along with it; a walker taking over from
  // the flyer, in it.
  const section = SECTIONS.railway, under = underground(through(section)), s = flyer(mountain, under, { n: 90, feet: 0.5 });
  s.run(0.5, 120, KEY.FORWARD);
  under.tunnels.tubes = [tubeAlong(HERE, [[6, 0], [6, LONG]], section, LEVEL + 4)];
  under.follow(s.camera);
  s.run(0.2, 120, KEY.FORWARD);
  const moved = under.inside, feet = s.feet() - LEVEL, walk = new WalkController();
  walk.enter({ velocity: { east: 0, north: 0, up: 0 } });
  for (let i = 0; i < 240; i++) walk.step(1 / 120, KEY.FORWARD, 0, s.camera, mountain.ground, s.p, null);
  const stood = s.camera.height - walk.eye - LEVEL;
  report('a tunnel that changes under you takes you along; walking in it, you stay in it', moved && Math.abs(feet - 4.5) < 0.01 && under.inside && Math.abs(stood - 4) < 0.01,
    `the feet ${feet.toFixed(1)} m up on the other's ${4} m higher floor, then ${stood.toFixed(2)} m walking`);
  // Where a passage crosses close over it or under it, too: along with its own tunnel, 1 to 4 m up or down and 0 or 3 m
  // aside, whichever comes first; and where that one is another's now (a new key), into the nearer in height.
  const deep = groundOf(() => 100);
  let runs = 0, wrong = 0;
  for (const level of [-8, 11]) for (const df of [-4, -1, 1, 4]) for (const dx of [0, 3]) for (const last of [false, true]) for (const same of [true, false]) {
    const main = tubeAlong(HERE, [[0, 0], [0, LONG]], section, LEVEL), next = tubeAlong(HERE, [[dx, 0], [dx, LONG]], section, LEVEL + df);
    const cross = tubeAlong(HERE, [[-60, 100], [60, 100]], SECTIONS.passage, LEVEL + level), u = underground(main, cross);
    const b = flyer(deep, u, { n: 100, feet: 0.2 }).run(0.1, 60, 0);
    if (same) next.key = main.key;
    u.tunnels.tubes = last ? [next, cross] : [cross, next];
    u.follow(b.camera);
    b.run(0.05, 60, 0);
    runs++;
    if (u.tube !== next.key) wrong++;
  }
  report('... where a passage crosses over or under it, too', wrong === 0, `${runs - wrong} of ${runs} times along with it, else into the passage`);
}

console.log(failures ? `${failures} FAILED` : 'all passed');
process.exitCode = failures ? 1 : 0;
