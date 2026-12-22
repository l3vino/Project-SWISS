/* ways.js — what a small way's tunnel is for: walking or driving (5.22b).
 *
 * His words (2026-12-22): "look at the data and distinguish from pedestrian
 * tunnels, cars tunnel and train tunnels"; "the tunnel in the lugano station
 * is not a road one". The vector tiles do not say it: base.vt gives a
 * passage under a station or a street the class of any small street (minor),
 * and up to 5.22a each was drawn as a road tunnel 8.4 m wide, with lanes and
 * kerbs. The national landscape model does: a way closed to general traffic,
 * or no wider than a path, is for walking, as steps and footways are; any
 * other a road. Of the 230 tunnels of small streets in 63 tiles of towns and
 * valleys (Zürich, Bern, Basel, Luzern, Lausanne, Olten, Ticino, Valais) 166
 * are walking passages (126 of them ways 2 m wide, 27 of 3 m, 13 of 4 to 6 m)
 * and 64 roads (3 to 6 m), each beside one road of the model all along but for
 * two. Either is as wide as its class.
 *
 * The model is asked along the tunnel's line ('tunnel-way',
 * workers/jobs/tunnels.js; formats/road-widths.js roadsAlong), once a tunnel
 * and kept between sessions. Where it does not answer, a tunnel that steps
 * or a path run into without a break is a walking one.
 */

import { TUBE_POINT } from './groups.js';

/* A way no wider than this (metres: the model's "2 m Weg", 1.81 to 2.80 m) is for walking. */
const WALK_WIDTH = 2.5;
/* A tunnel's line is asked along in stretches of ASK_LONG metres, at most ASK_PARTS of them evenly over it, with a point
 * every ASK_STEP metres. */
const ASK_LONG = 60, ASK_PARTS = 3, ASK_STEP = 4;
/* The kinds (the transport schema's ids) that are walking ways whatever they are in; how steeply a passage's floor may
 * climb, by stairs. */
const ON_FOOT = new Set(['steps', 'footway', 'path', 'trail', 'cycleway']), STAIRS = 0.6;

/** The stretches of a tube's line to ask along: [[[lon, lat], …], …]. */
export function wayLines(tube) {
  const p = tube.points, n = p.length / TUBE_POINT, whole = tube.length <= ASK_PARTS * ASK_LONG, out = [];
  for (let i = 0; i < (whole ? 1 : ASK_PARTS); i++) {
    const s0 = whole ? 0 : ((i + 0.5) * tube.length) / ASK_PARTS - ASK_LONG / 2, s1 = whole ? tube.length : s0 + ASK_LONG;
    const line = [];
    let next = s0;
    for (let k = 0; k < n; k++) {
      const s = p[k * TUBE_POINT + 2], last = k === n - 1 || p[(k + 1) * TUBE_POINT + 2] > s1;
      if (s < next && !(last && line.length)) continue;
      line.push([p[k * TUBE_POINT], p[k * TUBE_POINT + 1]]);
      next = s + ASK_STEP;
      if (last) break;
    }
    if (line.length > 1) out.push(line);
  }
  return out;
}

/**
 * A tunnel's kind by what the model has along it: a walking passage (`id: 'passage'`), or its own; as wide as the class
 * most of it has (`exact`).
 * @param kind   its kind from the schema's tables
 * @param along  the metres of it by class ([{ code, closed, metres }], roadsAlong), or null where the model did not answer
 * @param kinds  the ids of the kinds its line runs through
 * @param widths the schema's width classes, metres by their number
 */
export function wayOf(kind, along, kinds, widths) {
  const onFoot = (a) => a.closed || widths[a.code] <= WALK_WIDTH;
  const metres = (list) => list.reduce((sum, a) => sum + a.metres, 0);
  const by = (list) => list.reduce((best, a) => (best && best.metres >= a.metres ? best : a), null);
  const feet = (along ?? []).filter(onFoot), wheels = (along ?? []).filter((a) => !onFoot(a));
  const walks = ON_FOOT.has(kind.id) || (feet.length || wheels.length ? metres(feet) >= metres(wheels) : (kinds ?? []).some((id) => ON_FOOT.has(id)));
  const most = by(walks ? feet : wheels);
  return { ...kind, ...(most ? { width: widths[most.code], exact: true } : null), ...(walks ? { id: 'passage', grade: STAIRS } : null) };
}
