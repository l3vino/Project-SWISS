/* passage-tubes.js — the tubes a walking passage is built as, once its floors are found (5.22c; passages.js).
 *
 * Its pieces are its tunnels, the stairs and ramps up from them, and the open ways between two of them. Where two meet
 * they are one line however they turn; where more meet, the two that run straightest on, if they are alike; each line is
 * one tube (groups.js), as wide along it as its pieces are. What is left at such a point opens into the tube that runs
 * through it (a platform's stairs into the passage under the tracks). A line comes up to the ground where its stairs or
 * its ramp do (TUBE_END.TOP), ends in a hillside at a portal as any tunnel does, or closed.
 *
 * Each tube carries its floor and the ground over it at each of its points: nothing of it is fitted again (fit.js
 * fitPassage).
 */

import { END } from './runs.js';
import { TUBE_END, TUBE_POINT, tubeAlong, namedApart } from './groups.js';
import { builtLine } from './line.js';
import { TOP_UNDER } from './passages.js';

/* Metres between a tube's points at most: a stair starts where its floor says to within a hand's breadth. */
const POINT_STEP = 0.5;
/* Two pieces meeting are one line where they turn no further than this (its cosine) with no other there; with others
 * where they turn less, if one is no more than ALIKE metres wider either side, or run all but straight on. */
const TURNS_ON = -0.5, RUNS_ON = 0.5, STRAIGHT = 0.94, ALIKE = 0.35;
/* Metres back from a piece's end its way there is taken from. */
const LOOK = 3;
/* Metres an end may lie off the middle of the tube it opens into before it is moved there, and at most. */
const OFF_LEAST = 0.05, OFF_MOST = 4;
/* Metres on along its line the place next to a tube's next point is looked for in. */
const REACH = 3;

/**
 * The tubes of a solved passage (passages.js solve): groups.js tubes, each with
 *   net      its network's name
 *   floors   its floor at each of its points, metres above the ellipsoid
 *   over     the ground there (the lowest across it)
 *   size     { half (one line's: its narrowest piece's), height, slab }
 *   sig      a string that changes when any of it does
 * @param net       a Passage solved
 * @param priority  kind id → importance (names each tube's kind)
 */
export function tubesOf(net, priority = {}) {
  const lines = linesOf(net);
  for (const line of lines) line.tube = tubeOf(net, line, priority);
  // An end opening into a tube that runs through there: at that one's middle as it is built, its corners rounded.
  for (const line of lines) {
    let moved = false;
    for (const e of [0, 1]) {
      if (line.types[e] !== TUBE_END.JOIN || !line.tube) continue;
      const i = e ? line.path.length - 1 : 0, at = line.path[i];
      const through = lines.find((q) => q !== line && q.tube && q.nodes.has(at.node));
      if (!through) continue;
      const to = nearestOn(net, builtLine(through.tube.points, through.tube.size, true), at), off = Math.hypot(to.x - at.x, to.y - at.y);
      if (off < OFF_LEAST || off > OFF_MOST) continue;
      line.path[i] = { ...at, ...to };
      moved = true;
    }
    if (moved) line.tube = tubeOf(net, line, priority);
  }
  return namedApart(lines.map((l) => l.tube).filter(Boolean));
}

/* Its lines: { path: [{ node, x, y, floor, over, own, half }] (the places along it: metres of the net's frame; the
 * half-width from each on), nodes: the points it runs through where others meet it, types: its ends', kinds, height,
 * slab }. */
function linesOf(net) {
  const same = new Map(net.links.map(([a, b]) => [b, a])), node = (i) => same.get(i) ?? i;
  const tops = new Set(net.tops.map(node)), sunk = new Map(net.outs.map((o) => [node(o.place), o.sunk]));
  const meet = new Set(tops);
  for (const { line } of net.pieces) { meet.add(node(line.places[0])); meet.add(node(line.places.at(-1))); }
  // Its pieces, cut where others end on them or where it comes up.
  const parts = [], ends = new Map();
  net.pieces.forEach((piece, i) => {
    const { places } = piece.line, last = places.length - 1;
    for (let from = 0, k = 1; k <= last; k++) {
      if (k < last && !meet.has(node(places[k]))) continue;
      const part = { piece, from, to: k, used: false, mates: [null, null], types: [0, 0] };
      parts.push(part);
      for (const e of [0, 1]) {
        const at = node(places[e ? k : from]), run = net.tunnels[i]?.run, own = run && (e ? k === last : from === 0) ? run.ends[e].type : 0;
        // (On the hillside, where an open way between two tunnels comes out in front of one of them.)
        const onGround = sunk.get(at) === false;
        if (tops.has(at) || (onGround && !run)) part.types[e] = TUBE_END.TOP;
        else if (onGround && own === END.PORTAL) part.types[e] = TUBE_END.PORTAL;
        else { if (!ends.has(at)) ends.set(at, []); ends.get(at).push({ part, e, ...outward(net, piece.line, from, k, e) }); }
      }
      from = k;
    }
  });
  // Which run on into which.
  for (const list of ends.values()) {
    if (list.length === 1) { list[0].part.types[list[0].e] = TUBE_END.CLOSED; continue; }
    const pairs = [];
    list.forEach((a, i) => list.slice(i + 1).forEach((b) => {
      const straight = -(a.x * b.x + a.y * b.y), alike = Math.abs(a.part.piece.size.half - b.part.piece.size.half) <= ALIKE;
      if (straight > (list.length === 2 ? TURNS_ON : alike ? RUNS_ON : STRAIGHT)) pairs.push({ a, b, straight });
    }));
    for (const { a, b } of pairs.sort((p, q) => q.straight - p.straight)) {
      if (a.part.mates[a.e] || b.part.mates[b.e]) continue;
      a.part.mates[a.e] = b; b.part.mates[b.e] = a;
    }
    for (const { part, e } of list) if (!part.mates[e]) part.types[e] = TUBE_END.JOIN;
  }
  // Walked from the ends nothing goes on from, then what runs round.
  const lines = [];
  for (const round of [false, true]) for (const part of parts) {
    const e = part.mates[0] ? 1 : 0;
    if (!part.used && (round || !part.mates[e])) lines.push(walk(net, part, e, node));
  }
  return lines;
}

/* The way out of a part of a line at its end e (unit). */
function outward(net, { places, at }, from, to, e) {
  const i = e ? to : from, step = e ? -1 : 1;
  let k = i + step;
  while (k + step >= from && k + step <= to && Math.abs(at[k] - at[i]) < LOOK) k += step;
  const x = net.x[places[i]] - net.x[places[k]], y = net.y[places[i]] - net.y[places[k]], l = Math.hypot(x, y) || 1;
  return { x: x / l, y: y / l };
}

/* A line from a part's end e on. */
function walk(net, part, e, node) {
  const n = net.x.length, g = net.ground, path = [], nodes = new Set(), kinds = new Set(), types = [part.types[e] || TUBE_END.JOIN, TUBE_END.JOIN];
  let height = 0, slab = 0;
  while (part && !part.used) {
    part.used = true;
    const { line, size, kinds: ids } = part.piece, own = new Set(line.own), step = e ? -1 : 1;
    for (const id of typeof ids === 'string' ? [ids] : ids.map((k) => k.id)) kinds.add(id);
    height = Math.max(height, size.height); slab = Math.max(slab, size.slab);
    if (path.length) { nodes.add(path.at(-1).node); path.pop(); }
    for (let k = e ? part.to : part.from; k >= part.from && k <= part.to; k += step) {
      // (Ends that meet over a tile's edge lie a little apart in the two tiles: at one place.)
      const i = line.places[k], j = node(i);
      path.push({ node: j, x: net.x[j], y: net.y[j], floor: net.floor[i], half: size.half, own: own.has(k) || k === part.from || k === part.to,
        over: Math.min(...[g[i], g[n + i], g[2 * n + i]].filter(Number.isFinite), Infinity) });
    }
    types[1] = part.types[1 - e] || TUBE_END.JOIN;
    const on = part.mates[1 - e];
    part = on?.part; e = on?.e;
  }
  return { path, nodes, types, kinds, height, slab };
}

/* A line's tube, or null (under a metre). It runs from the more westerly of its ends (then the more southerly), whatever
 * order its pieces came in. */
function tubeOf(net, line, priority) {
  const { path } = line, a = path[0], b = path.at(-1);
  if (a.x > b.x || (a.x === b.x && a.y > b.y)) {
    path.reverse(); line.types.reverse();
    // (Each place has the half-width from it on.)
    for (let i = 0; i + 1 < path.length; i++) path[i] = { ...path[i], half: path[i + 1].half };
  }
  // (Up at the ground its floor is there: in front of a portal the map's point lies at the hillside's foot, the ground
  // over it the hill's.)
  for (const e of [0, 1]) if (line.types[e] === TUBE_END.TOP) { const i = e ? path.length - 1 : 0; path[i] = { ...path[i], over: Math.min(path[i].over, path[i].floor + TOP_UNDER) }; }
  const own = path.filter((q) => q.own), layer = Math.min(...net.tunnels.map((t) => t.run.layer));
  const points = own.flatMap((q) => [net.lon + q.x / net.mLon, net.lat + q.y / M_LAT]);
  const tube = tubeAlong({ points, family: 1, layer, kinds: line.kinds, ends: line.types, step: POINT_STEP }, priority);
  if (!tube) return null;
  const p = tube.points, n = p.length / TUBE_POINT, half = Math.min(...path.map((q) => q.half));
  const floors = new Float64Array(n), over = new Float64Array(n), along = [0];
  for (let i = 1; i < path.length; i++) along.push(along[i - 1] + Math.hypot(path[i].x - path[i - 1].x, path[i].y - path[i - 1].y));
  for (let k = 0, i = 0; k < n; k++) {
    const x = (p[k * TUBE_POINT] - net.lon) * net.mLon, y = (p[k * TUBE_POINT + 1] - net.lat) * M_LAT;
    // The place of its line next to it, from the last one's on.
    let best = Infinity, t = 0;
    for (let j = i, from = along[i]; j + 1 < path.length && along[j] <= from + REACH; j++) {
      const q = onStretch(path[j], path[j + 1], x, y);
      if (q.off < best - 1e-6) { best = q.off; i = j; t = q.t; }
    }
    if (k === 0) t = 0; else if (k === n - 1) { i = path.length - 2; t = 1; }
    const q = path[i], r = path[i + 1];
    floors[k] = q.floor + (r.floor - q.floor) * t;
    over[k] = q.over + (r.over - q.over) * t;
    p[k * TUBE_POINT + 4] = q.half - half;
  }
  const name = (e) => `${tube.ends[e].lon.toFixed(5)},${tube.ends[e].lat.toFixed(5)}`, size = { half, height: line.height, slab: line.slab };
  let h = 2166136261;
  const mix = (v) => { h = Math.imul(h ^ Math.round(v), 16777619); };
  for (const v of Object.values(size)) mix(v * 100);
  for (let k = 0; k < n; k++) { mix(floors[k] * 100); mix(p[k * TUBE_POINT] * 1e6); mix(p[k * TUBE_POINT + 1] * 1e6); mix(p[k * TUBE_POINT + 4] * 100); }
  return Object.assign(tube, { key: `p|${name(0)}|${name(1)}`, net: net.key, floors, over, size, sig: `${n}|${line.types}|${h >>> 0}` });
}

/* Where a place is next to the stretch from a to b: its share of the way, and how far off. */
function onStretch(a, b, x, y) {
  const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy, t = l2 > 0 ? Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / l2)) : 0;
  return { t, off: Math.hypot(a.x + dx * t - x, a.y + dy * t - y) };
}

/* The point of a spine (TUBE_POINT doubles a point) nearest a place, metres of the net's frame. */
function nearestOn(net, p, at) {
  const of = (k) => ({ x: (p[k * TUBE_POINT] - net.lon) * net.mLon, y: (p[k * TUBE_POINT + 1] - net.lat) * M_LAT });
  let best = null, off = Infinity;
  for (let k = 0; (k + 1) * TUBE_POINT < p.length; k++) {
    const a = of(k), b = of(k + 1), q = onStretch(a, b, at.x, at.y);
    if (q.off < off) { off = q.off; best = { x: a.x + (b.x - a.x) * q.t, y: a.y + (b.y - a.y) * q.t }; }
  }
  return best;
}

const M_LAT = 111132;
