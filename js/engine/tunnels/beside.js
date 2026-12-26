/*
 * engine/tunnels/beside.js: mouths side by side (5.22c).
 *
 * Where a tunnel comes out beside another that runs on past its mouth, their bores reaching into each other (a tram's and
 * a road's in one cutting, two lines sharing one tube), its way out runs along inside that one's wall and through the
 * earth over it. The two are one structure: its tube goes on beside the other as far as that one's mouth, or till their
 * bores part (fit.js: an end's `beside`), and there they open side by side.
 */

import { AXIS_OUT, sideOf } from './fit.js';
import { placeOn } from './trace.js';

/* How much of a bore's width the other's takes for the two to be one structure (less, and its way out passes that one's
 * wall by), how much alike they point (a cosine: 25°) and how far apart their floors lie at the most, metres. */
const TAKEN = 0.2, SAME_WAY = 0.9, LEVEL_APART = 1.5;
/* Metres in from its portal the other runs beside it already (one that starts only out of it follows on its way); metres
 * its way out is gone along at a time; and metres that come of it at the least. */
const INSIDE = 2, STEP = 0.5, LEAST = 0.3;

const M_LAT = 111132, metresLon = (lat) => 111320 * Math.cos((lat * Math.PI) / 180);

/**
 * How far out of its portal e a tube's mouth is to lie for another one beside it. By where the mouths of both would lie
 * without this (fit.js: an end's `own`), so that it is the same whichever of them is placed first.
 * @param r, q  the two as placed (tunnels.js records: tube, section, fit, fitFloor)
 * @returns metres; 0 where it does not open beside q, or q runs on beside it past AXIS_OUT
 */
export function besideOf(r, e, q) {
  const f = r.fit.ends[e], way = r.fit.outs?.[e];
  if (!f || f.top || !way) return 0;
  const width = 2 * sideOf(f.outline), floor = r.fitFloor(e ? r.tube.length : 0), at = { k: -1 }, L = q.tube.length;
  // Where q begins and ends, metres along its tube: at its portals as mapped, and at its own mouths.
  const spans = (outOf) => q.fit.ends.map((g, i) => { const out = g && !g.top ? outOf(g) : 0; return i ? L - out : out; });
  const portals = spans((g) => g.out), mouths = spans((g) => g.out - g.own);
  // Metres of q ahead where r's way is d metres out, if it runs on beside it there out of a portal, else 0.
  const ahead = (d, [from, to]) => {
    const [lon, lat, x, y] = way.at(d);
    placeOn(q.tube, lon - (y * f.offset) / metresLon(lat), lat + (x * f.offset) / M_LAT, at.k, at);
    const same = at.dirX * x + at.dirY * y, end = q.fit.ends[same > 0 ? 1 : 0];
    if (!end || end.top || Math.abs(same) < SAME_WAY || !(at.s > from && at.s < to)) return 0;
    if (width / 2 + q.section.half + at.extra - Math.abs(at.across - at.middle) < TAKEN * width) return 0;
    if (Math.abs(q.fitFloor(at.s) - floor - f.rise * (d - f.out)) > LEVEL_APART) return 0;
    return same > 0 ? to - at.s : at.s - from;
  };
  if (!ahead(-INSIDE, portals)) return 0;
  let out = f.own;
  for (let d = f.own, left; (left = ahead(d, mouths)); d += STEP) {
    if (d + left > AXIS_OUT && d + STEP > AXIS_OUT) return 0;
    out = d + Math.min(STEP, left);
  }
  return out - f.own < LEAST ? 0 : out;
}
