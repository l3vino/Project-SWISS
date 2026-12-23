/* portal-checks.js — the portals as placed, checked against the ground as drawn (5.19a: on the render thread, which
 * has that ground; the tunnels' thread, which placed them, is told what was found).
 *
 * Every LIFT_EVERY frames, for the tubes placed (their copies: placed.js) in turn, CHECK_MS at a time, each portal's
 * floor against the road in front of it as drawn (align). The floor is placed from the ground before any road was cut
 * into it (tunnels.js #portalFloor), and the way out of the portal is pinned to it at the tube's mouth (5.18v:
 * vector/portals.js, eased as at a bridge's deck); where a more important road's level width reaches over the
 * portal's front (a road passing right in front of it), that level holds the ground there (shape.c: the most
 * important level width wins), and the floor would stand under or over it: a step at the mouth the walker cannot
 * take. Where the ground right in front of the tube's mouth (its collar out of the portal) as drawn stands level
 * across the way out and more than LIFT_TOL off the height the pin gives it, the floor takes that height. (Not where a
 * way crosses over the mouth, 5.18o: that way's level and the ground filled in over the tube stand right behind where
 * the road in front starts. Nor where its way goes on as a bridge: the deck holds the floor, the ground there is the
 * hillside over it or what it runs over. Up to 5.22b a motorway's portal at Luzern stood 2 m over its deck.)
 *
 * Each finding is a correction for the tunnels' thread ({ key, sig, end, portal, lift, tries }), which places the tube
 * again with it if it is still placed as the copy says (its signature, the tries): a new mesh, a new copy, and then
 * they agree. A copy with a correction on its way is not looked at again (`asked`). (Up to 5.18t a second check moved
 * a short tube's start out to where the ground as cut covered it, along the open cutting dug in front of it: no
 * cutting is dug any more, and every tube starts at its portal.)
 */

import { TUBE_END, TUBE_POINT } from './groups.js';
import { pinnedRoadAt } from '../vector/portals.js';

/* Frames between the checks (render.js), and the milliseconds a check may take: the tubes are gone through in turn
 * from where the last one stopped (5.18f: all of them at once, while the ground was loading, took the render thread
 * 56 ms after a jump to Lugano). */
export const LIFT_EVERY = 3;
const CHECK_MS = 2;
/* The ground in front looked at LIFT_OUT metres out of the mouth, LIFT_ACROSS either side of the middle (at most half
 * the mouth's half-width); level within LIFT_LEVEL, off by more than LIFT_TOL; the floor moved LIFT_MOST at most, in
 * LIFT_TRIES goes at most. */
const LIFT_OUT = [0.4, 0.8];
const LIFT_ACROSS = 1;
const LIFT_LEVEL = 0.15, LIFT_TOL = 0.1, LIFT_MOST = 2, LIFT_TRIES = 3;

export class PortalChecks {
  /**
   * The corrections the tubes' portals call for now.
   * @param tubes     the placed tubes (placed.js PlacedTube)
   * @param groundAt  (lon, lat) => the ground as drawn there (accurate), or null
   * @param shapedAt  (lon, lat) => whether the ground there is cut with the roads as they are now
   */
  run(tubes, { groundAt, shapedAt }) {
    const out = [], start = performance.now(), n = tubes.length;
    for (let k = 0; k < n; k++) {
      const t = tubes[((this.next ?? 0) + k) % n];
      if (t.asked) continue;
      const before = out.length;
      this.align(t, groundAt, shapedAt, out);
      if (out.length > before) t.asked = true;
      // Its time taken: the next check goes on from the tube after this one.
      if (performance.now() - start > CHECK_MS) { this.next = ((this.next ?? 0) + k + 1) % n; return out; }
    }
    return out;
  }

  /** Its portals' floors against the road in front of their mouths as drawn; whether it found a correction (into
   *  `out`). */
  align(t, groundAt, shapedAt, out) {
    const p = t.points;
    let found = false;
    for (let e = 0; e < 2; e++) {
      const end = t.ends[e], f = t.fit[e], q = t.portals?.[e];
      if (end.type !== TUBE_END.PORTAL || !f || !q || q.tries >= LIFT_TRIES || f.crossed || f.deck) continue;
      const floor = t.floorAt(p[e ? p.length - TUBE_POINT + 2 : 2]);
      const m = 111320 * Math.cos((end.lat * Math.PI) / 180), ox = end.dirX, oy = end.dirY;
      const a = Math.min(LIFT_ACROSS, f.half / 2);
      let lo = Infinity, hi = -Infinity, sum = 0, n = 0, known = true;
      for (const d of LIFT_OUT.map((x) => f.collar + x)) {
        for (const c of [-a, 0, a]) {
          // Out of the portal (ox, oy), and right of that (oy, -ox).
          const lon = end.lon + (ox * d + oy * c) / m, lat = end.lat + (oy * d - ox * c) / 111132;
          const g = shapedAt(lon, lat) ? groundAt(lon, lat) : null;
          if (g === null) { known = false; break; }
          const off = g - pinnedRoadAt(floor, f.rise, d);
          if (off < lo) lo = off;
          if (off > hi) hi = off;
          sum += off;
          n++;
        }
        if (!known) break;
      }
      if (!known || hi - lo > LIFT_LEVEL) continue;
      const off = sum / n;
      if (Math.abs(off) <= LIFT_TOL) continue;
      const lift = Math.max(-LIFT_MOST, Math.min(LIFT_MOST, q.lift + off));
      out.push({ key: t.key, sig: t.sig, end: e, portal: q.key, lift, tries: q.tries });
      found = true;
    }
    return found;
  }
}
