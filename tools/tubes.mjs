/* tubes.mjs — tunnels for the tests in Node (Stage 5.22a): placed as the render thread keeps them
 * (engine/tunnels/placed.js), from a few numbers, so walking, flying and the airplane are tried on what the app itself
 * asks (TubeQuery, bore.js Underground), not on a stand-in of it.
 */

import { placedCopy, PlacedTube, TubeQuery } from '../js/engine/tunnels/placed.js';
import { Underground } from '../js/engine/tunnels/bore.js';
import { clipGrid } from '../js/engine/tunnels/clips.js';
import { outlineAt } from '../js/engine/tunnels/sections.js';
import { TUBE_END } from '../js/engine/tunnels/groups.js';

/* Metres a degree, as the tunnels' code takes them. */
export const M_LAT = 111132, metresLon = (lat) => 111320 * Math.cos((lat * Math.PI) / 180);

/** Metres [east, north] of a place from another ({ lon, lat } both). */
export const metresFrom = (at, { lon, lat }) => [(lon - at.lon) * metresLon(at.lat), (lat - at.lat) * M_LAT];

/**
 * A tube along a line, placed.
 * @param at       { lon, lat }: where the line's metres are from
 * @param line     its points [east, north]
 * @param section  its cross-section (sections.js box, horseshoe, circle)
 * @param floor    its floor, metres above the ellipsoid: a number, or (metres along it) => one
 * @param collar   metres it runs on out of each portal
 * @param ends     what its ends are (portals, unless told: TUBE_END)
 * @param ceiling  where its ventilation ceiling runs, metres along [from, to], or null
 * @param ground   (lon, lat) => the ground as drawn: its portals' grids made from it (clips.js clipGrid), or null: none yet
 */
export function tubeAlong(at, line, section, floor, { collar = 0, ends = [TUBE_END.PORTAL, TUBE_END.PORTAL], ceiling = null, ground = null } = {}) {
  const points = [], mx = metresLon(at.lat);
  let length = 0;
  line.forEach(([e, n], k) => {
    if (k) length += Math.hypot(e - line[k - 1][0], n - line[k - 1][1]);
    points.push(at.lon + e / mx, at.lat + n / M_LAT, length, 0, 0);
  });
  const way = (a, b) => { const l = Math.hypot(a[0] - b[0], a[1] - b[1]); return { dirX: (a[0] - b[0]) / l, dirY: (a[1] - b[1]) / l }; };
  const last = line.length - 1, end = (k, out, type) => ({ type, lon: points[5 * k], lat: points[5 * k + 1], ...out });
  const tube = { key: `test ${line.join(' ')}`, family: 1, length, points,
    ends: [end(0, way(line[0], line[1]), ends[0]), end(last, way(line[last], line[last - 1]), ends[1])] };
  const es = line.map(([e]) => e), ns = line.map(([, n]) => n), pad = section.half + 30;
  const box = [at.lon + (Math.min(...es) - pad) / mx, at.lat + (Math.min(...ns) - pad) / M_LAT, at.lon + (Math.max(...es) + pad) / mx, at.lat + (Math.max(...ns) + pad) / M_LAT];
  const fit = { collarWidth: 0, ends: ends.map((type) => (type === TUBE_END.PORTAL ? { collar, rise: 0, outline: outlineAt(section) } : null)) };
  const floorAt = typeof floor === 'number' ? () => floor : floor;
  const placed = new PlacedTube(placedCopy({ tube, section, fit, floorAt, kind: null, sig: '' }, box, [null, null], ceiling));
  if (ground) placed.clips = fit.ends.map((f, e) => f && clipGrid(placed, e, ground));
  return placed;
}

/** What the bodies ask about tubes placed (placed.js TubeQuery). */
export function queryOf(...tubes) {
  const query = new TubeQuery();
  query.tubes = tubes;
  return query;
}

/** A body among tubes placed (bore.js Underground), as the render thread has one for the camera. */
export const underground = (...tubes) => new Underground(queryOf(...tubes));
