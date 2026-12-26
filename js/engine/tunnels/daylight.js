/* daylight.js — the daylight inside a tube, against that on level ground outside (as shaders/tunnel.wgsl tDaylight has it):
 * for the eye in it (view.js: it adapts to it), and for the tubes joined to it (5.22c).
 *
 * It falls in at a tube's portals, comes down a passage's stairs, and passes from one tube to another where the one opens
 * into the other, both ways: what a side way has at its end lights the passage there, what the passage has there lights
 * the side way, so where they meet both have the same. (Without it each had its own alone: a dark strip across Lugano's
 * bright station passage at the foot of a ramp, the light of a side way ending at an edge on the floor by Fribourg's.)
 *
 * A mesh as view.js has it: { portals (metres along of its first and last, ±1e9 none), crown, tube: { length, fit }, joints:
 * [{ other: a mesh joined to it, s: metres along this one, at: metres along that }], through: daylightThrough's answer }.
 */

/* Down a passage's stairs all of it, until PIT_IN metres in under its roof (tunnel.wgsl T_PIT_IN). */
const PIT_IN = 1.5;
/* What comes in at a joint falls off to either side over JOINT_FALL times the tube's height (tunnel.wgsl T_JOINT_FALL); in a
 * tube more than SMALLER times as high as the one it comes from there is less of it from the start. Followed through
 * JOINTS_ON tubes, and no less than JOINT_LEAST: no more of it shows. As many joints a tube as the shader has places for
 * (in 20 towns none has more). */
const JOINT_FALL = 3, SMALLER = 1.5, JOINTS_ON = 4, JOINT_LEAST = 0.001, JOINTS_MOST = 8;

/** The daylight `s` metres along mesh m, at most 1; `through`: what comes in out of others. */
export function daylightAt(m, s, through = m.through) {
  let sum = byPortal(m, 0, s - m.portals[0]) + byPortal(m, 1, m.portals[1] - s);
  for (const j of through) sum += j.light * Math.exp(-Math.abs(s - j.s) / (JOINT_FALL * m.crown));
  return Math.min(1, sum);
}

/**
 * What comes into mesh m out of the tubes joined to it: each one's daylight at the joint, with what comes into that one the
 * same way, but never what comes out of m itself (`path`: the meshes it goes through).
 * @returns [{ s: metres along m, light }], the strongest first
 */
export function daylightThrough(m, path = []) {
  const on = [...path, m], out = [];
  if (on.length > JOINTS_ON) return out;
  for (const { other, s, at } of m.joints) {
    if (on.includes(other)) continue;
    const light = daylightAt(other, at, daylightThrough(other, on)) * Math.min(1, (SMALLER * other.crown) / m.crown);
    if (light > JOINT_LEAST) out.push({ s, light });
  }
  return out.sort((a, b) => b.light - a.light).slice(0, JOINTS_MOST);
}

/** The same for the shader (tunnel.wgsl Tube joints), into u32 numbers from `at`: per joint its share of the way along the
 *  tube and its light, two 16-bit halves (unpack2x16unorm); 0 where there is none. */
export function packDaylight(m, u32, at) {
  const half = (v) => Math.round(65535 * Math.min(1, Math.max(0, v)));
  for (let i = 0; i < JOINTS_MOST; i++) {
    const j = m.through[i];
    u32[at + i] = j ? (half(j.s / m.tube.length) | (half(j.light) << 16)) >>> 0 : 0;
  }
}

function byPortal(m, e, d) {
  const x = Math.max(d, 0), r = Math.min(1, Math.max(0, (PIT_IN - d) / (2 * PIT_IN))), sky = r * r * (3 - 2 * r);
  return m.tube.fit[e]?.top ? sky + (1 - sky) * 0.25 * Math.exp(-x / (3 * m.crown)) : 0.55 * Math.exp(-x / 18) + 0.08 * Math.exp(-x / 90);
}
