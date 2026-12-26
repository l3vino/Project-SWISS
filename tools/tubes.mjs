/* tubes.mjs — tunnels for the tests in Node (Stage 5.22a): placed as the render thread keeps them
 * (engine/tunnels/placed.js), from a few numbers, so walking, flying and the airplane are tried on what the app itself
 * asks (TubeQuery, bore.js Underground), not on a stand-in of it.
 */

import { placedCopy, PlacedTube, TubeQuery } from '../js/engine/tunnels/placed.js';
import { Underground } from '../js/engine/tunnels/bore.js';
import { clipGrid, topGrid } from '../js/engine/tunnels/clips.js';
import { outlineAt } from '../js/engine/tunnels/sections.js';
import { TUBE_END } from '../js/engine/tunnels/groups.js';

/* Metres a degree, as the tunnels' code takes them. */
export const M_LAT = 111132, metresLon = (lat) => 111320 * Math.cos((lat * Math.PI) / 180);

/** Metres [east, north] of a place from another ({ lon, lat } both). */
export const metresFrom = (at, { lon, lat }) => [(lon - at.lon) * metresLon(at.lat), (lat - at.lat) * M_LAT];

/**
 * A tube along a line, placed.
 * @param at       { lon, lat }: where the line's metres are from
 * @param line     its points [east, north], from mouth to mouth
 * @param section  its cross-section (sections.js box, horseshoe, circle)
 * @param floor    its floor, metres above the ellipsoid: a number, or (metres along it) => one
 * @param ends     what its ends are (portals, unless told: TUBE_END; up at the ground, TOP, `ground` must be given)
 * @param ceiling  where its ventilation ceiling runs, metres along [from, to], or null
 * @param ground   (lon, lat) => the ground as drawn: its ends' grids made from it (clips.js clipGrid, topGrid), or null:
 *                 none yet
 */
export function tubeAlong(at, line, section, floor, { ends = [TUBE_END.PORTAL, TUBE_END.PORTAL], ceiling = null, ground = null } = {}) {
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
  const floorAt = typeof floor === 'number' ? () => floor : floor, outline = outlineAt(section);
  // Up at the ground: open to the sky from there to where the ground covers its crown (fit.js fitPassage).
  const placeAt = (s) => { let k = 0; while (k < last - 1 && points[5 * (k + 1) + 2] < s) k++; const u = (s - points[5 * k + 2]) / (points[5 * k + 7] - points[5 * k + 2]);
    return [0, 1].map((i) => points[5 * k + i] + (points[5 * k + 5 + i] - points[5 * k + i]) * u); };
  const openFrom = (e) => { let d = 0; while (d < length && ground(...placeAt(e ? length - d : d)) - floorAt(e ? length - d : d) < outline.crown) d += 0.05; return d; };
  const fit = { collarWidth: 0, ends: ends.map((type, e) => (type === TUBE_END.PORTAL ? { rise: 0, outline }
    : type === TUBE_END.TOP ? { top: true, open: openFrom(e), outline } : null)) };
  const placed = new PlacedTube(placedCopy({ tube, section, fit, floorAt, kind: null, sig: '' }, box, [null, null], ceiling));
  if (ground) placed.clips = fit.ends.map((f, e) => f && (f.top ? topGrid : clipGrid)(placed, e, ground));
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
