/* tunnels.js — the tunnels near the camera, on their own thread (5.19a:
 * workers/tunnels.js; up to 5.18b on the render thread): found, followed to
 * their portals, placed at the height of the ground there, kept under the
 * ground between, made into meshes and sent to the render thread (view.js:
 * drawn by passes/tunnels.js, the bodies touching their copies, placed.js),
 * and cut out of the terrain and of what is built along their whole bores
 * (cuts.js; terrain.wgsl and buildings.wgsl fsCut).
 *
 *   1. The detail road tiles' tunnel runs (runs.js, made with each tile on a
 *      decode thread) are gathered whenever the tiles with tunnels change,
 *      at most every GATHER_MS, and made into tubes there ('tunnel-tubes',
 *      groups.js); two whose portals lie side by side at heights of their own
 *      never into one (5.22c: levels.js).
 *      What a small way's tube is for, walking or driving, and how wide its
 *      way is, the landscape model says ('tunnel-way', ways.js, 5.22b),
 *      asked once a tunnel, those within WAY_NEAR of the camera. Walking
 *      passages whose stairs and ramps the ground does not show are worked
 *      out as they hang together, and come here with their floors (5.22c:
 *      passage-set.js, #advancePassage).
 *   2. A tube that runs on past those tiles is followed to its portals
 *      through zoom-13 tiles ('tunnel-trace', trace.js), once a session per
 *      tunnel (and once ever: the decode thread keeps the answer).
 *   3. Each portal's height is the road right in front of it (5.17d, his
 *      words: "base of tunnel must be base of road in front of it (nearest
 *      one)"): the finest terrain tile there, indexed on a decode thread
 *      ('terrain-ground'), sampled along its open approach, the first metres
 *      out taken back to the portal (#portalFloor); where a bridge's deck
 *      meets the portal, the deck's. The floor runs linear between the
 *      portals, with the table's culmination (sections.js). Nothing is dug
 *      into the hillside for a portal (5.18u); each portal is told to the
 *      road tiles, which leave a road's metres inside its tube out of their
 *      level cuts (vector/portals.js).
 *   4. Fitted to the ground (fit.js, 5.17c; 5.17e): the ground along the
 *      whole tube and its portals' axes against its floor gives a short
 *      tube's section (a box under an embankment) or no tube at all where
 *      there is no room for one (the terrain stays whole), its floor kept
 *      under the ground between its portals (5.17d's floor ran level or
 *      straight under any ground: by Locarno tubes stood up to 18 m out of
 *      it). The tube starts at the mapped portal, where the road does, or
 *      is built on out of it along its way to where its floor meets the
 *      ground (5.18u; mouths.js, 5.22c); what of it would stand in the open
 *      is not drawn (clips.js).
 *   5. The mesh: the tube's cross-section swept along it ('tunnel-mesh',
 *      mesh.js and wasm/src/tunnel.c), uploaded in the frame's upload slice;
 *      and the room it takes, cut out of the terrain and of what is built
 *      (cuts.js).
 * The jobs run on this same thread (core/local-scheduler.js: it has the C
 * core too), the nearest tube's first. The render thread sends the camera,
 * the detail road tiles' tunnel runs and the bridges' decks as they change,
 * and what its checks of the portals against the ground as drawn found
 * (portal-checks.js: applyChecks); everything here is sent to it through
 * `sink` (workers/tunnels.js).
 */

import { VIEW, hostOf } from '../../core/scheduler.js';
import { geodeticToEcef } from '../../core/math.js';
import { GroundPoints } from '../terrain/ground-points.js';
import { TUBE_END, TUBE_POINT, LINE_FLOATS, LINE_MOST, partOf, widestExtra } from './groups.js';
import { placeOn } from './trace.js';
import { sectionFor, passageSection, passageKind, tableEntry, floorProfile, clearanceFor, outlineAt, wallRound, lookFor, ceilingSpan, vaultUp, LOOK, MATERIAL, ROOF, WALKS } from './sections.js';
import { meshPoints, boreWide, MESH_END, POINT_DOUBLES } from './mesh.js';
import { fitPoints, fitKey, fitTube, fitPassage, coveredPart, profileOf, roofNear, AXIS_OUT, SHORT, COLLAR_WIDTH } from './fit.js';
import { toMouths } from './mouths.js';
import { besideOf } from './beside.js';
import { builtLine } from './line.js';
import { boreCut, apronPoints, addAprons, addFronts, boreMeets } from './cuts.js';
import { placedCopy } from './placed.js';
import { networkFloors, levelFloors, stationFloor, gradeLimit, steepest } from './junctions.js';
import { floorKey, clearWay, clearReach } from '../vector/portals.js';
import { PIN_BELOW } from '../vector/bridges.js';
import { impliedKey, impliedPoints, impliedHolds } from './runs.js';
import { WayAnswers, waysIn, wayOf } from './ways.js';
import { PassageSet } from './passage-set.js';
import { PortalLevels } from './levels.js';
import { FRONT_AT, WayOut, alongApproach, floorInFront } from './fronts.js';

const GATHER_MS = 400;
/* What small ways' tubes are for (ways.js, 5.22b) is asked for those within WAY_NEAR metres of the camera. */
const WAY_NEAR = 2500;
/* Metres in from a passage's portal over which the floor it came with eases to its portal's (#advancePassage), and metres
 * apart at most the floors of two of its tubes are where one opens into the other (they may cross elsewhere). */
const PORTAL_EASE = 10, PASSAGE_LEVEL = 1.5;
/* A tube gone from the tiles round the camera (they moved: its open end with them) keeps being drawn until the
 * tube that takes its place has its mesh (or has no room: onItsWay), RETIRE_MS where none does (5.17w, his words on
 * 5.17v: "I entered, and then it closed the hole behind me!": inside the Ceneri tunnel its open end moved with the
 * road tiles round him, a new tube took its place, and the old one went after RETIRE_MS, or at once when any railway
 * tube near got its mesh, its box overlapping the old one's as a 6 km tube's box does them all, before the new one had
 * its own: the hillside closed over the portal). A tube takes (some of) another's place where a stretch of one lies on
 * the other's line (replaces: REPLACE_OFF metres, as a line moves a few metres where the tracks sharing its bore
 * change, the Ceneri base tunnel's portal by Giubiasco 8 m; the next tube lies 40 m off). */
const RETIRE_MS = 15000, REPLACE_OFF = 20;
/* Metres out of a portal along a tube the hint for its bore's spine lies (#spineHints, 5.18a). */
const HINT_IN = 600;
/* Metres from the open end the trace starts at (inside the tunnel's unknown part). A trace that fails is made again
 * TRACE_AGAIN_MS later, twice that the time after, TRACE_TRIES times in all; then the tube goes on without its far end, and
 * it is made again TRACE_REST_MS later (5.22c: a passing outage left the tunnel so till the page was loaded again). */
const TRACE_IN = 10, TRACE_AGAIN_MS = 20000, TRACE_TRIES = 3, TRACE_REST_MS = 60000;
/* A mesh that could not be made is tried again MESH_AGAIN_MS later, twice that the time after, MESH_TRIES times in all. */
const MESH_AGAIN_MS = 5000, MESH_TRIES = 3;
/* Milliseconds a tube with no mesh waits at most for the trace of the tunnel it belongs to, whose entry in the table of the
 * longest may come with that (#kin). */
const KIN_WAIT_MS = 5000;
/* Metres a traced tunnel may pass an open end (or any point of the tube between its ends) and be the same one; and
 * its portal or junction ends (5.17w: a traced tunnel's ends are placed from coarser tiles). */
const MATCH = 30, END_MATCH = 60;
/* A run's end this close to a tube's end gives its approach's line (fronts.js). */
const APPROACH_MATCH = 3;
/* A run's end this close to a portal gives the ways that may cross over it (runs.js `over`, 5.18n: a tube of several
 * lines comes out of one mouth; within the cells #approachIndex looks in). */
const OVER_MATCH = 7;
/* The implied runs' ground lists read at once (#impliedProbes, 5.18p: a tile has a few dozen crossings with no shared
 * point; the lists of the tubes themselves are not to be pushed out), and metres from the camera they are read within
 * (the detail tiles round Bellinzona had 194, the nearest read first: the rest as the camera comes near). */
const IMPLIED_BATCH = 12, IMPLIED_NEAR = 1500;
/* Metres a portal's floor found again may move and count as the same (#frontsCame; a tube's signature has centimetres). */
const FLOOR_SAME = 0.005;
const GROUND_LEVEL = 17;
const LEAST_LEVEL = 12;
/* Terrain tiles kept indexed for the ground (those no list waits for go first, the least lately used), and lists
 * of points kept with their heights. */
const GROUND_TILES_MOST = 64;
/* A ground tile that failed to come: asked for again after GROUND_AGAIN_MS, three times longer each time, GROUND_TRIES
 * times in all before a coarser one stands in for it. */
const GROUND_TRIES = 5, GROUND_AGAIN_MS = 2000;
/* Where tubes cross (#crossings): metres of rock between the lower one's vault and concrete and the upper one's floor,
 * and at the least where a mouth leaves no room for more; how steep the lower one's floor dips on average, by such a mouth
 * at its steepest (or as its kind climbs, where that is more), and where it would not pass under otherwise. */
const CROSS_ROCK = 2.5, CROSS_SLAB = 0.3, CROSS_GRADE = 0.06, CROSS_STEEP = 0.08, CROSS_STEEPEST = 0.35;
/* Where a tube opens into another (#joins, 5.17m: a JOIN end inside the other's bore, within JOIN_NEAR metres of its
 * walls): its floor eases to the other's there as a dip does, over JOIN_EASE metres or as many more as it takes no steeper
 * than its kind climbs (its length at most). */
const JOIN_NEAR = 1, JOIN_EASE = 40;
/* A walkway's level place where it opens into another (#landings): the steepest its stairs may come out with it, and
 * metres long at the least and at most. */
const STAIRS_MOST = 0.6, LANDING_LEAST = 0.3, LANDING_MOST = 8;
/* Metres along a wide bore from its end wall within which a branch out of that wall still lies in it (#inBoreOf). */
const WALL_NEAR = 3;
/* Metres a tube as it is built may lie outside the box of its line as the runs made it (longer to its mouths; its bore
 * beside that line). */
const ROOF_BOX = 30;
/* Metres apart the boxes of two tubes may lie for the mouth of one to go on beside the other (#sideBySide), and metres a
 * mouth is to move for that for its tube to be placed again. */
const BESIDE_BOX = 20, BESIDE_MOVED = 0.05;
/* Metres wide a way on a bridge is kept clear where its kind has no width of its own (a tram's, a metro's). */
const OWN_WIDE = 3;
/* Metres the fitted floor it meets there may lie off the height it was placed with before it is placed again from that one's
 * (5.22c: the network of them knows no ground, and a third of the joints in twenty towns lay 0.3 to 8 m under its heights:
 * the tube opening in dived there over its last JOIN_EASE metres), and how many times at the most: two that open into each
 * other's sides move each other a little less each time, and the easing does the rest. */
const JOIN_OFF = 0.3, REFITS_MOST = 12;
/* Metres the floor an end meets may move, and the room it opens into get wider, and count as the same; how many joints on a
 * floor that moved is told at the most (#meet). */
const JOIN_SAME = 0.02, ROOM_SAME = 0.05, MEET_MOST = 8;
/* Metres from a JOIN end within which a tube's line crossing another of its family's is where it opens into that one,
 * not a crossing (#crossings, 5.18h). */
const JOIN_CROSS = 60;
/* Radians at most a JOIN end's own way may lie off the way of the tube it opens into for its end to face along that one
 * (#joinFacing, 5.18m: a branch leaving a junction cavern's end wall 3–6° off; one opening in from the side keeps its
 * own). */
const FACE_MOST = 0.44;
/* Metres a near tube's JOIN end and its whole tunnel's may lie apart and be the same (5.17t: by Giubiasco 23 m), and
 * its portal and a whole tunnel's end that is not one (at Vezia 74 m). */
const JOIN_MATCH = 60, PORTAL_MATCH = 100;
/* Metres a tube's line may pass a JOIN end of another and lend it its table entry (#related, 5.18g); a tube's twin (5.22b):
 * TWIN_LEAST metres or longer, all but TWIN_OFF of TWIN_PLACES places along it within TWIN_APART metres of the other's
 * line (the base tunnels' two tubes lie 40 to 70 m apart, by Vezia up to 190 m for a kilometre). Metres a railway portal
 * no track runs out of may lie from one that has one and take its floor (#twinPortal, 5.18g). */
const JOIN_ENTRY = 25;
const TWIN_LEAST = 1000, TWIN_PLACES = 12, TWIN_OFF = 4, TWIN_APART = 80;
const PORTAL_TWIN = 60;
/* A railway that climbs this much a metre and more (its kind's `grade`: a funicular, a rack railway) goes on climbing in
 * its tunnel to an end the data closes (#closedFloor, 5.22b). */
const CLIMBS = 0.15;
/* Milliseconds at least between two makings of the networks' floors (#networks, 5.18h). */
const NET_MS = 500;
const GROUNDS_MOST = 256;
/* The Web Mercator zoom a mesh's positions on the map are in (the pass scales them to the photos'). */
const MESH_ZOOM = 20;
/* Metres a railway tube's ballast bed stands over its floor with the open track in 3D: as high as the open track's
 * where it meets it at the mouth, OPEN_BED (track.c BED_TOP) over the ground pinned PIN_BELOW under the floor there
 * (portals.js; 5.18v's fix: the tube's stood 0.295 over it, its rails 4.4 cm over the open track's at the Ceneri north
 * portal, and track.c ends the open track at the pin's height). */
const OPEN_BED = 0.30;
const TRACK_BED = OPEN_BED - PIN_BELOW;
/* Metres round a portal the terrain's tiles are drawn from both sides at least (5.17b's reach). */
const PORTAL_REACH = 60;


/* A portal's run ends looked for in cells of this many degrees (#approachOf: the runs' approach ends indexed). */
const APPROACH_CELL = 1e-4;

export class TunnelSet {
  /**
   * @param scheduler  where its jobs run (core/local-scheduler.js; core/scheduler.js has the same client interface)
   * @param terrain    { sourceList }: the terrain services (terrain/source.js), for the ground round the portals
   * @param vector     the road tiles as far as the tunnels go: { source: { templates, schema, widths }, kinds, tiles (key →
   *                   { level, tunnels }), tunnelVersion, decks (features/decks.js) }
   * @param sink       where what is placed goes (workers/tunnels.js): mesh(mesh, data, copy) → a promise kept once it
   *                   is drawn, unused(mesh) (one made but not wanted any more), lists(lists) (after every change)
   */
  constructor({ scheduler, terrain, vector, sink }) {
    this.terrain = terrain;
    this.vector = vector;
    this.sink = sink;
    this.client = scheduler.client('tunnels', { weight: 1, pick: (cls) => this.#pick(cls) });
    this.enabled = true;
    this.trackBed = TRACK_BED;     // metres a railway tube's bed stands over its floor (setTrack)
    this.formation = null;         // the railways' ground as shaped (setFormation)
    this.records = new Map();      // tube key → record
    this.gathered = 0;             // how many times they changed (#kin)
    this.retiring = [];            // records gone, drawn until the tubes taking their place are (r.successors)
    this.wholes = [];              // whole tunnels traced this session
    this.traces = new Map();       // trace key → 'pending' | 'failed'
    this.made = [];                // the tubes made of the runs as they are (#runTubes), all but the passages'
    this.meshes = [];              // what the pass draws
    this.portals = [];             // where the terrain is opened
    this.cuts = [];                // the bores cut out of what is built (cuts.js), and a number that changes with them
    this.cutVersion = 0;
    this.meets = [];               // per cut, the other bores reaching into it (cuts.js boreMeets: tubes running into each other)
    this.floorSig = '';            // the portal floors last told to the road tiles
    this.lifts = new Map();        // portal key → metres its floor follows the ground as drawn (portal-checks.js)
    this.liftTries = new Map();    // portal key → how often it has
    this.seenVersion = -1;
    this.changedAt = 0;
    this.tubesBusy = false;
    this.tubesWanted = false;
    this.gpuBytes = 0;             // what the meshes take on the GPU (the render thread's)
    this.meshIds = 0;
    this.stats = { tubes: 0, meshes: 0, skipped: 0, traced: 0, traceTiles: 0, traceBytes: 0, grounds: 0, groundTiles: 0, failed: 0, meshMs: 0 };
    // The ground round the portals and along the tubes (#groundFor), shared with the railways' profiles (5.18d).
    this.ground = new GroundPoints(terrain.sourceList, { most: GROUND_LEVEL, least: LEAST_LEVEL, tilesMost: GROUND_TILES_MOST,
      listsMost: GROUNDS_MOST, tries: GROUND_TRIES, againMs: GROUND_AGAIN_MS, stats: this.stats, label: 'tunnels' });
    this.ways = new WayAnswers(this.stats);   // what small ways are for, by the landscape model (#wayKnown, 5.22b)
    // Walking passages with their stairs and ramps (5.22c).
    this.passages = new PassageSet({ ground: this.ground, ways: this.ways, liftAt: (lon, lat) => this.liftAt({ lon, lat }, 1) });
    // Portals side by side at heights of their own (5.22c).
    this.levels = new PortalLevels((pair, end) => {
      this.asking = pair;
      const g = this.#portalFloor(end, pair.family);
      this.asking = null;
      return g;
    });
    this.eye = { lon: 0, lat: 0 };   // the camera, for the order of the jobs (#pick)
    this.netFloors = new Map();    // tube key → its floor's heights through junctions (#networks, 5.18h)
    this.netDirty = false;
    this.netAt = 0;
    this.approaches = null;        // the runs' approach ends by cell (#approachOf), for one tunnelVersion
    this.implied = new Map();      // implied run key → whether its ground showed its way passing under (#impliedProbes, 5.18p)
    this.impliedAsked = new Map(); // implied run key → its ground's list while it is read
    this.impliedSeen = -1;         // the tunnelVersion its runs were last gathered at
    this.impliedMore = false;      // whether some are still to be asked for (IMPLIED_BATCH at a time)
  }

  setEnabled(on) {
    this.enabled = on;
    if (!on) { this.client.cancelAll(); this.#clear(); this.seenVersion = -1; }
  }

  /** What can start now (the console's swissgpu.settled waits for none of it, 5.18e; the jobs out the scheduler
   *  counts): the tubes to find, the walking passages and the portals side by side near still to be looked at, the floors
   *  through junctions still to be made again (5.22c), and per tube not settled what it is for, its mesh, its trace or a
   *  ground tile it waits for (one to be tried again later is not); a mesh till it is drawn (5.22a: made, and on its way to
   *  the render thread, it counted as done, and a body put in the last tube to come was set on the ground over it). Into
   *  `why` by kind. */
  pending(now = performance.now(), why = { tubes: 0, passages: 0, levels: 0, nets: 0, ways: 0, mesh: 0, trace: 0, ground: 0, implied: 0 }) {
    why.tubes = this.tubesWanted || this.tubesBusy ? 1 : 0;
    why.passages = this.passages.undecided;
    why.levels = this.levels.undecided;
    why.nets = this.netDirty ? 1 : 0;
    why.ways = why.mesh = why.trace = why.ground = 0;
    for (const r of this.records.values()) {
      if (r.settled) continue;
      if (r.asks?.length) why.ways++;
      else if (r.meshBusy || (r.meshWanted && !(r.meshAgainAt > now))) why.mesh++;
      else if (r.traceWanted) why.trace++;
      else if (r.grounds?.some((g) => g.state === 'tiles' && g.tiles.some((t) => t.state === 'wanted'))) why.ground++;
    }
    // (And the implied runs whose ground is still to read: 5.18p.)
    why.implied = this.impliedAsked.size + (this.impliedMore ? 1 : 0);
    return why.tubes + why.passages + why.levels + why.nets + why.ways + why.mesh + why.trace + why.ground + why.implied;
  }

  /** Whether the open track is built in 3D (the setting): a railway tube's bed then stands as high as its (5.18c),
   *  else lies on the floor; each tube is made again (its signature holds the bed's height). */
  setTrack(on) {
    this.trackBed = on ? TRACK_BED : 0;
  }

  /** The railways' ground as the terrain is shaped along them (rail-profiles.js RailProfiles: formationAt, madeNear),
   *  which a road or path tube passing under a railway is fitted under (5.18n), and a passage's floor found (5.22c). */
  setFormation(formation) {
    this.formation = this.passages.formation = formation;
  }

  /** Once a frame: notices new tunnels and keeps every tube's state moving. */
  update(camera, now = performance.now()) {
    if (!this.enabled || !this.vector.source) return;
    this.eye.lon = camera.lon; this.eye.lat = camera.lat;
    this.ways.source = this.vector.source;
    if (this.vector.tunnelVersion !== this.seenVersion) {
      this.seenVersion = this.vector.tunnelVersion;
      this.passages.gather(this.#runs(), this.vector.kinds, this.vector.source.schema.widthClasses?.widths);
      this.levels.gather(this.#runs(), this.vector.kinds);
      this.#regroup(now);
    }
    // (Passages come with their tubes made: among the others at once, unless those are being made again.)
    const { regroup, changed } = this.passages.update((net) => this.#distance(net));
    if (regroup) this.#regroup(now);
    else if (changed && !this.tubesWanted && !this.tubesBusy) this.#reconcile();
    this.#impliedProbes(now);
    const decks = this.vector.decks;
    if (this.frontsSeen !== this.seenVersion || (decks && decks.epoch !== this.deckEpoch)) {
      this.frontsSeen = this.seenVersion;
      this.deckEpoch = decks?.epoch ?? 0;
      this.#frontsCame();
      this.levels.again();
    }
    if (this.levels.update((pair) => this.#distance(pair))) this.#regroup(now);
    for (const r of this.records.values()) { this.asking = r; this.#advance(r); }
    this.asking = null;
    if (this.netDirty && now - this.netAt >= NET_MS) this.#networks(now);
    if (this.retiring.length && this.retiring.some((r) => r.retireBy < now)) {
      this.retiring = this.retiring.filter((r) => {
        if (r.retireBy >= now) return true;
        if ((r.successors ?? []).some(onItsWay)) {
          if (!r.keptLonger) { r.keptLonger = true; this.stats.keptLonger = (this.stats.keptLonger ?? 0) + 1; }
          return true;
        }
        this.#drop(r);
        return false;
      });
    }
  }

  /**
   * What the render thread's checks of the portals against the ground as drawn found (portal-checks.js): a portal's
   * floor to follow the road in front of it as drawn ({ lift, tries }), a passage's top the ground there. Each is taken
   * only where its tube is still placed as the copy checked was (its signature; its tries: the same finding again from
   * that copy is not taken twice), and places the tube again (a refit, a new mesh; a top's whole passage has its floors
   * found again: passage-set.js).
   */
  applyChecks(corrections) {
    for (const c of corrections) {
      const r = this.records.get(c.key);
      if (!r || r.sig !== c.sig || !r.mesh || r.meshBusy || r.meshWanted || r.skipped) continue;
      if ((this.liftTries.get(c.portal) ?? 0) !== c.tries) continue;
      this.lifts.set(c.portal, c.lift);
      this.liftTries.set(c.portal, c.tries + 1);
      if (r.tube.ends[c.end].type === TUBE_END.PORTAL) this.#again(r);
    }
  }

  /* Record r is to be placed again, something it goes by having changed: looked at from the next turn on (#advance), and
   * until it has been (`behind`) not taken for done by a mesh made for it as it was (5.22b: up to 5.22a it was, and kept
   * the floor its network had before, by how fast the answers came: 17 of 80 tubes in Zurich). */
  #again(r) {
    r.settled = false;
    r.behind = true;
  }

  /** How a portal's floor was found (#portalFloor: the ground right in front, the approach's line, the height and the
   *  rise taken; the approach's points' ground; the finest level of the tiles it was taken from), for the probe. */
  portalGround(end, family) {
    const g = this.ground.lists.get(frontKey(end, family));
    if (!g || g.state !== 'done') return null;
    const r2 = (v) => (Number.isFinite(v) ? Math.round(v * 100) / 100 : null);
    // (Whether its way goes on as a bridge, its deck's height over the approach's points, and whether it was not in yet
    // when the floor was found, or its way out: 5.17x, 5.18x.)
    const decks = this.vector.decks, out = this.#approachOf(end);
    return { near: r2(g.near), line: r2(g.line), height: r2(g.height), slope: r2(g.slope),
      bridge: out ? out.bridge === true : null, decksOn: decks ? decks.active : null, deckless: g.bridge && !g.decked, straight: !g.pts.known,
      decks: decks ? FRONT_AT.map((d, i) => r2(decks.heightAt(g.lonlat[2 * i], g.lonlat[2 * i + 1]))) : null,
      levels: [...g.levels],
      along: FRONT_AT.map((d, i) => [d, r2(g.heights[i]), +g.lonlat[2 * i].toFixed(6), +g.lonlat[2 * i + 1].toFixed(6)]) };
  }

  /** Metres a portal's floor, or a passage's top, has followed the ground as drawn there (portal-checks.js align). */
  liftAt(end, family) {
    return this.lifts.get(portalKey(end, family)) ?? 0;
  }

  /* ---- the decode threads' turn ------------------------------------------- */

  /*
   * The next job, the nearest tube's first (5.17t: the roads' detail zoom, and the tunnels with it, now loads 5 km
   * round; 5.17s took every ground tile wanted before any mesh, in the order asked, so the tube beside the camera
   * waited for the ground along tunnels kilometres off): tubes by their distance from the camera, each what it is for,
   * its mesh, its trace or the ground it waits for (all of a long tube's, however far: its fit needs the whole); then any
   * other ground tile wanted.
   */
  #pick(cls) {
    if (!this.enabled || cls !== VIEW) return false;
    if (this.tubesWanted && !this.tubesBusy && performance.now() - this.changedAt >= GATHER_MS) { this.#runTubes(); return true; }
    const now = performance.now(), order = this.pickOrder ??= [];
    order.length = 0;
    for (const r of this.records.values()) {
      if (r.asks?.length || (r.meshWanted && !(r.meshAgainAt > now)) || r.traceWanted || r.grounds?.length) order.push(r);
    }
    // (And the walking passages and the portals side by side still to be looked at, which wait for the same things.)
    order.push(...this.passages.waiting, ...this.levels.waiting);
    for (const r of order) r.pickD = this.#distance(r);
    order.sort((a, b) => a.pickD - b.pickD);
    const ground = this.ground;
    for (const r of order) {
      if (r.asks?.length) {
        if (this.ways.ready(this.client)) { this.ways.run(r, order, this.client); return true; }
        continue;
      }
      if (r.meshWanted && !(r.meshAgainAt > now)) { this.#runMesh(r); return true; }
      if (r.traceWanted && this.client.canRun(r.traceHost)) { this.#runTrace(r); return true; }
      for (const g of r.grounds ?? []) {
        if (g.state !== 'tiles') continue;
        for (const t of g.tiles) if (ground.ready(t, this.client, now)) { ground.run(t, this.client); return true; }
      }
    }
    return ground.runAny(this.client, now);
  }

  /* Metres from the camera to the nearest of a record's tube's box, or of a passage's (0 inside it). */
  #distance(r) {
    const b = boxOf(r), eye = this.eye, m = 111320 * Math.cos((eye.lat * Math.PI) / 180);
    const dx = Math.max(b[0] - eye.lon, 0, eye.lon - b[2]) * m, dy = Math.max(b[1] - eye.lat, 0, eye.lat - b[3]) * 111132;
    return Math.hypot(dx, dy);
  }

  /* The tunnel runs of the detail tiles there are. */
  #runs() {
    const runs = [];
    for (const t of this.vector.tiles.values()) if (t.level === 0 && t.tunnels) runs.push(...t.tunnels);
    return runs;
  }

  /* The runs are to be made into tubes again (#runTubes), GATHER_MS from now: whatever else comes in meanwhile with them. */
  #regroup(now = performance.now()) {
    this.tubesWanted = true;
    this.changedAt = now;
  }

  async #runTubes() {
    this.tubesWanted = false;
    this.tubesBusy = true;
    // (The implied runs only where their ground showed their way passing under: #impliedProbes, 5.18p; and none of those
    // passages are made of, or may be: passage-set.js.)
    const all = this.#runs(), runs = all.filter((run) => !run.implied && !this.passages.holds(run));
    const implied = all.filter((run) => run.implied && this.implied.get(impliedKey(run)) === true);
    const priority = {}, widths = {};
    for (const k of this.vector.kinds ?? []) if (k) { priority[k.id] = k.priority; widths[k.id] = k.width; }
    const hints = this.#spineHints();
    try {
      const { tubes } = runs.length ? await this.client.run('tunnel-tubes', { runs, priority, hints, apart: this.levels.apart, widths }, { cls: VIEW, cost: 1 }) : { tubes: [] };
      // The underpasses the data has no tunnel for, made into tubes of their own (none shares a bore with a tunnel's).
      const more = implied.length ? (await this.client.run('tunnel-tubes', { runs: implied, priority, widths }, { cls: VIEW, cost: 1 })).tubes : [];
      for (const tube of more) { tube.implied = true; tubes.push(tube); }
      this.made = tubes;
      this.#reconcile();
    } catch (err) {
      if (err.name !== 'AbortError') { console.warn(`[tunnels] tubes: ${err.message}`); this.#regroup(); }
    } finally {
      this.tubesBusy = false;
    }
  }

  /* The implied runs (runs.js impliedOf, 5.18p: a road or path crossing under another way with no tunnel in the data):
   * the ground at each one's crossings and either side read once, IMPLIED_BATCH lists at a time, the nearest the camera
   * first; one whose ground shows its way passing under (runs.js impliedHolds) is kept, and the tubes are made again. */
  #impliedProbes(now) {
    const version = this.vector.tunnelVersion, eye = this.impliedEye ??= [NaN, NaN];
    // (Looked through again when the tiles change, while some are asked for or still to be, or the camera moved on.)
    const moved = !(Math.hypot((eye[0] - this.eye.lon) * 77000, (eye[1] - this.eye.lat) * 111132) < IMPLIED_NEAR / 8);
    if (version === this.impliedSeen && !this.impliedAsked.size && !this.impliedMore && !moved) return;
    if (moved) { eye[0] = this.eye.lon; eye[1] = this.eye.lat; }
    let kept = false;
    // Those asked for: done, or still waiting (asked again: a list is sampled once its tiles are in when asked for).
    for (const [key, { run }] of this.impliedAsked) {
      const g = this.ground.list(`i|${key}`, () => ({ lonlat: impliedPoints(run) }));
      if (g.state === 'tiles') continue;
      this.impliedAsked.delete(key);
      this.ground.lists.delete(g.key);
      const kind = (this.vector.kinds ?? []).find((k) => k?.id === run.kind) ?? null;
      const ok = g.state === 'done' && impliedHolds(run, g.heights, clearanceFor({ family: run.family }, kind));
      this.implied.set(key, ok);
      if (ok) kept = true;
    }
    if (kept) this.#regroup(now);
    if (version === this.impliedSeen && this.impliedAsked.size >= IMPLIED_BATCH) return;
    // The runs not looked at yet, the nearest first (and those of tiles gone forgotten).
    const live = new Set(), fresh = [], m = 111320 * Math.cos((this.eye.lat * Math.PI) / 180);
    for (const t of this.vector.tiles.values()) {
      if (t.level !== 0 || !t.tunnels) continue;
      for (const run of t.tunnels) {
        if (!run.implied) continue;
        const key = impliedKey(run);
        live.add(key);
        if (this.implied.has(key) || this.impliedAsked.has(key)) continue;
        const p = run.implied.probe, d = Math.hypot((p[0] - this.eye.lon) * m, (p[1] - this.eye.lat) * 111132);
        if (d <= IMPLIED_NEAR) fresh.push({ key, run, d });
      }
    }
    if (version !== this.impliedSeen) {
      for (const key of this.implied.keys()) if (!live.has(key)) this.implied.delete(key);
      for (const key of this.impliedAsked.keys()) if (!live.has(key)) { this.impliedAsked.delete(key); this.ground.lists.delete(`i|${key}`); }
      this.impliedSeen = version;
    }
    fresh.sort((a, b) => a.d - b.d);
    let started = 0;
    for (const { key, run } of fresh) {
      if (this.impliedAsked.size >= IMPLIED_BATCH) break;
      this.ground.list(`i|${key}`, () => ({ lonlat: impliedPoints(run) }));
      this.impliedAsked.set(key, { run });
      started++;
    }
    this.impliedMore = fresh.length > started;
    let n = 0;
    for (const v of this.implied.values()) if (v) n++;
    this.stats.implied = { kept: n, read: this.implied.size, waiting: this.impliedAsked.size + fresh.length - started };
  }

  /* Where the bores' spines are to run (groups.js hints, 5.18a): from each portal of a whole tunnel traced, the point
   * HINT_IN along it (rank 2: the line it goes on along). At most 60% along a shorter one; beyond where a branch leaves
   * the line it shares a bore with out of the portal (~230 m by Giubiasco) and before the lines are far apart. (Up to
   * 5.18h also from each portal of a tube as it was, rank 1, the line its bore took before: that kept whatever the
   * first tiles in had made, and the Ceneri junction came out 4 ways over 7 loads; groups.js now orders spines the same
   * whatever tiles came first, tools/grouping-test.mjs.) */
  #spineHints() {
    const hints = [];
    for (const w of this.wholes) {
      for (let e = 0; e < 2; e++) {
        if (w.ends[e].type !== TUBE_END.PORTAL) continue;
        const p = pointAlong(w, e, Math.min(HINT_IN, 0.6 * w.length));
        if (p) hints.push({ lon: p[0], lat: p[1], rank: 2 });
      }
    }
    return hints;
  }

  /* The tubes there are now, the passages' among them, against the old: the same tube (its key, its length and its kind; a
   * passage's, whatever its `sig` stands for) keeps its state; the rest go. */
  #reconcile() {
    const next = new Map();
    for (const tube of [...this.made, ...this.passages.tubes]) {
      const old = this.records.get(tube.key), same = old && sameTube(old.given, tube);
      next.set(tube.key, same ? old : this.#record(tube));
      if (same && old.web !== webOf(tube)) { old.web = webOf(tube); this.#again(old); }
    }
    const now = performance.now(), before = this.records;
    this.records = next;
    for (const [key, r] of before) if (next.get(key) !== r) this.#letGo(r, now);
    // (Which new tubes take each one's place, those gone before too: a tube may move on again before it has a mesh.)
    for (const r of this.retiring) r.successors = [...next.values()].filter((q) => replaces(q, r));
    this.gathered++;
    this.stats.tubes = next.size;
    this.#lists();
  }

  /* A tube's record: `given` the tube as the runs made it, `fitted` as it is fitted to the ground (all of it, or as far as
   * that covers it: #advance), `tube` as it is built, from mouth to mouth (#build), `before` metres longer at its first end
   * than that. */
  #record(given) {
    const mapped = (this.vector.kinds ?? []).find((k) => k?.id === given.kind) ?? null;
    return {
      given, fitted: given, tube: given, before: 0, mapped, kind: mapped, whole: null, wholeAt: null, traceWanted: false, traceHost: '', traced: false,
      web: webOf(given),   // the tubes its ends may open into (#opensIn)
      rule: null, section: null, fit: null, skipped: false, entry: null, sig: '', meshWanted: false, meshBusy: false, mesh: null, failed: 0,
      asks: [], grounds: [],   // what it waits for (#advance)
      known: false,    // whether it is known what it is for (#wayKnown: `kind` is then what it is drawn as, `mapped` the map's)
      guessed: false,  // the landscape model does not answer for now: its kind by the map alone, till it does
      behind: false,   // it is to be placed again, whatever mesh comes in for it meanwhile (#again)
      provisional: false,   // a portal's floor waits for its bridge's deck (#advance, the probe's grade)
      portalAt: null,       // per end, its portal's floor as it was last placed with ([h0, h1], NaN none: #networks)
    };
  }

  /* ---- a tube's way to a mesh ----------------------------------------------- */

  /* Whether it is known what record r's tube is for (5.22b, ways.js): of most kinds at once; of a small way once what the
   * landscape model has along the ways in it is in (asked where the camera is near: #pick), its kind then what that says.
   * One the model gave no answer about is drawn by the map's kind till it does (`guessed`), then placed again. */
  #wayKnown(r) {
    const { given, mapped } = r;
    if (!mapped?.passage) return (r.known = true);
    const who = this.#distance(r) <= WAY_NEAR ? r : null;
    const along = (r.ways ??= waysIn(given)).map((w) => this.ways.along(w.key, w.lines, who));
    if (along.includes(undefined)) return r.known;
    r.guessed = along.includes(null);
    const kind = wayOf(mapped, along, given, this.vector.source.schema.widthClasses?.widths ?? []);
    if (r.known && ['id', 'width', 'exact', 'grade'].every((of) => kind[of] === r.kind[of])) return true;
    const net = netOf(r);
    r.kind = kind;
    r.rule = null;
    // (Those it was joined to by the guess get their floors without it.)
    if (r.known) { this.#again(r); if (netOf(r) !== net) this.netDirty = true; }
    return (r.known = true);
  }

  #advance(r) {
    // (What it waits for, gathered afresh: #pick fetches the nearest tube's first.)
    if (r.asks.length) r.asks = [];
    if (r.guessed) this.#wayKnown(r);
    // (A road or path under a railway is fitted again once the railways' profiles near it change: its fit takes their
    // ground as shaped, #underRails; one left out for want of ground over it is settled, and was never looked at again.)
    if (r.settled && r.formKey !== undefined && r.formKey !== this.formation?.madeNear(boxOf(r))) r.settled = false;
    if (r.settled && r.traceRestAt < performance.now()) { r.traceRestAt = undefined; r.traceFails = 0; r.traced = false; this.#again(r); }
    if (r.settled) return;
    r.grounds = [];
    if (r.given.floors) { this.#advancePassage(r); return; }
    if (!r.known && !this.#wayKnown(r)) return;
    const near = r.given;
    // (The lines beside it may be at heights of their own, and it none of theirs: levels.js. Known at once where its
    // ground is.)
    if (!r.mesh && near.ends.some((e) => e.type === TUBE_END.PORTAL && this.levels.waits(e.lon, e.lat, near.family))) return;
    // 1. The whole tunnel, if this is only part of it.
    const open = near.ends.filter((e) => e.type === TUBE_END.OPEN);
    if (open.length && !r.whole) {
      const found = this.#wholeFor(near);
      if (found) this.#adoptWhole(r, found);
      else if (!r.traced && !r.traceWanted && !r.traceBusy && !(r.traceAgainAt > performance.now())) {
        r.traceWanted = true;
        r.traceHost = hostOf(this.vector.source.templates[0]);
      }
    }
    if (!open.length && !r.whole) this.#adoptWhole(r, near);
    if (open.length && !r.whole && !r.traced) return;   // the far portal is still being looked for
    // 2. Its portals' heights, and the ground along it and round its portals for its fit.
    const whole = r.whole ?? near;
    // Its entry in the table of the longest tunnels (sections.js): by its whole's length, else that of a tube it opens
    // into (5.18g: the Ceneri base tunnel's crossover and west tube have no portal of their own, and were drawn as old
    // masonry with ballast while the tubes they open into were concrete) or whose twin it is.
    if (!r.entry) {
      const entry = tableEntry(whole) ?? (whole !== near ? tableEntry(near) : null) ?? this.#kin(r).find((q) => q.entry)?.entry;
      if (entry) this.#enter(r, entry);
    }
    // A short whole tunnel must fit under the ground (one whose far end was not found is not known to be short).
    const short = Boolean(r.whole) && whole.length <= SHORT;
    const heights = [NaN, NaN];
    // (Of one tunnel with a tube whose whole is still looked for: its entry may come with that.)
    let waiting = !r.entry && !r.mesh && this.#kin(r).some(stillTraced) && performance.now() - (r.kinSince ??= performance.now()) < KIN_WAIT_MS;
    const byPortal = [false, false];
    r.provisional = false;
    for (let e = 0; e < 2; e++) {
      const p = this.#portalEnd(r, e);
      if (!p) continue;
      const { mine, g } = p;
      byPortal[e] = g.state !== 'failed';
      // (A floor found on the ground under its bridge, the deck not in yet, is only for now: #frontsCame. From 3.5 km
      // the old Ceneri line's portals onto bridges were up to 15 m low, until the bridges came.)
      if (g.bridge && !g.decked) r.provisional = true;
      // (And how far the road in front as drawn has moved it: alignPortals. Kept, for its network while its ground is
      // read again: #networks.)
      if (g.state === 'done') (r.portalAt ??= [NaN, NaN])[e] = heights[e] = g.height + (this.lifts.get(portalKey(mine, near.family)) ?? 0);
      else if (g.state !== 'failed') waiting = true;
    }
    r.rule ??= sectionFor(near, r.kind, r.entry, whole.length);
    // An end opening into another tube (5.17m): that one's floor there, once it has one (#joinedFloor), so the floor
    // runs from its portal to where it meets the other's (from one portal only it was level at that portal's height:
    // by Giubiasco a branch 6 m over the floor it opens into). The whole tunnel's ends too (5.17t: the Ceneri base
    // tunnel's west tube parts from the east one 714 m in and was traced 14.4 km to a junction at Vezia, no portal at
    // either end: 5.17s took JOIN ends only of a tube that was all of its tunnel, so it was never placed, and the
    // west line ran on in the east tube's room to the end of it).
    const joined = [null, null];
    for (let e = 0; e < 2; e++) {
      const we = whole.ends[e];
      if (we.type !== TUBE_END.JOIN || byPortal[e]) continue;
      // (The near tube's own JOIN end there first: groups.js runs it JOIN_INTO back into the bore it opens into,
      // where the traced tunnel's end, where its line meets the other's, may lie past that bore's reach.)
      const ne = joinBy(near, we);
      joined[e] = (ne && this.#joinedFloor(r, ne)) ?? this.#joinedFloor(r, we);
      if (joined[e]) heights[e] = joined[e].floor;
    }
    // (A closed end of a line that climbs, 5.22b.)
    for (let e = 0; e < 2; e++) {
      if (whole.ends[e].type !== TUBE_END.CLOSED || !Number.isFinite(heights[1 - e])) continue;
      const h = this.#closedFloor(r, e, heights[1 - e], short);
      if (h === null) waiting = true; else heights[e] = h;
    }
    const { slopes, decks, fronts, outs, overs, outKey, reading, ends } = this.#waysOut(r);
    if (reading) waiting = true;
    // The ground along the whole of it, round its portals and beside it there (a long tube's middle from coarser
    // tiles: fit.js), and along its ways out and those that may cross over its portals (5.18n).
    let tube = { ...near, outs, ends }, fg = this.#fitGround(tube, short, r.rule, overs, outKey);
    if (fg.state === 'tiles') waiting = true;
    if (waiting) return;
    // 3. The floor by its portals.
    const length = whole.length;
    const pa = whole.points, pb = whole.points.length - TUBE_POINT;
    // (One in a network of tubes: its JOIN ends at the heights the network gives there, and through the points where
    // others open into it too, junctions.js.)
    // Or, where the tube it opens into is placed, at that one's floor as it lies in the ground (one not built too, 5.22c: at
    // the network's height, 7 m over that floor, one by Luzern had no room and was left out, or not, by which came first).
    const net = netOf(r) ? this.netFloors.get(near.key) : null, built = r.section && !r.skipped;
    const lies = (e) => this.#metFloor(r, whole.ends[e]) ?? (built || !joined[e] || joined[e].shared ? null : joined[e].floor);
    for (let e = 0; e < 2; e++) {
      if (whole.ends[e].type !== TUBE_END.JOIN || byPortal[e]) continue;
      const h = lies(e) ?? net?.ends[e];
      if (Number.isFinite(h)) heights[e] = h;
    }
    const stations = net?.stations.length ? net.stations : this.#landings(r, whole, heights, joined);
    const floor = stations.length ? stationFloor(length, heights, stations)
      : floorProfile(length, heights[0], heights[1], r.entry, pa[1], pa[pb + 1]);
    if (!floor) { r.unplaced = true; r.settled = !open.length || r.traced; return; }
    r.unplaced = false;
    // (A road or path under a railway: fitted under the railway's ground as shaped, whose profiles near it are in its
    // signature: it is fitted again as they come.)
    const form = near.family !== 2 && this.formation ? this.formation.madeNear(boxOf(r)) : '';
    if (near.family !== 2 && this.formation) r.formKey = form;
    if (this.#isPlaced(r, `${heights[0].toFixed(2)}|${heights[1].toFixed(2)}|${r.entry?.name ?? ''}|${this.trackBed}|${isWalked(r) ? stations : r.netSig ?? ''}|${form}|${outKey}|${decks}|` +
      `${r.kind?.id}|${r.rule.half}|${r.rule.height}|${r.besides ?? ''}`)) return;
    if (netOf(r)) this.netDirty = true;
    const floorOn = ({ s0, sign }) => (s) => floor(s0 + sign * s), under = (g) => (g.state !== 'done' ? null : form ? this.#underRails(g.heights, g.pts) : g.heights);
    // 4. Fitted to the ground: its section where it is shallow, its portals' faces, its floor kept under the ground;
    // or no room for it at all. Only as far as it is under the ground where the data closes one of its ends (5.22b; found
    // afresh each time it is placed, 5.22c: a tube once cut at a floor not yet the right one stayed as short, 135 of 268 m
    // at Lausanne-Flon), that part then as a tube of its own.
    const at = alongWhole(near, whole), clearance = clearanceFor(near, r.kind);
    let known = under(fg), isShort = short;
    const part = known ? coveredPart(tube, fg.pts, known, floorOn(at), clearance, (at.sign < 0 ? [heights[1], heights[0]] : heights).map(Number.isFinite)) : null;
    if (part) {
      tube = partOf(tube, ...part);
      at.s0 += at.sign * near.points[part[0] * TUBE_POINT + 2];
      isShort ||= whole === near && tube.length <= SHORT;
      fg = this.#fitGround(tube, isShort, r.rule, overs, outKey);
      if (fg.state === 'tiles') { r.sig = ''; return; }
      known = under(fg);
    }
    this.#build(r, tube, fitTube({
      tube, floorAt: floorOn(at), section: r.rule, clearance, kind: r.kind, short: isShort, slopes,
      pts: fg.pts, heights: known, bare: fg.state === 'done' ? fg.heights : null, beds: form && isShort && known ? this.#bedsOver(fg.pts) : null,
      spine: known ? builtLine(tube.points, r.rule, isWalked(r)) : null,
    }), floorOn(at), at, { decks, fronts });
    if (!r.fit.section) {
      // No room for it, or no ground over it anywhere (5.17h: 5.17f dug a cutting the whole way, through the bank a
      // low underpass passes under): the terrain stays whole there (its line is not drawn yet: a later step).
      r.skipped = true;
      r.settled = true;
      if (r.mesh) { this.#freeMesh(r.mesh); r.mesh = null; }
      this.#leave(r);
      this.#lists();
      return;
    }
    r.skipped = false;
    this.#placed(r);
  }

  /* Record r's `tube` is fitted (`fit`, from the floor `base`; `at`: where it lies along its whole tunnel, alongWhole;
   * `decks`, `fronts`: #waysOut): the tube as it is built, from mouth to mouth (mouths.js), its
   * fit, its floor and its place along its whole tunnel with it. One with no room for it stays as it is. */
  #build(r, tube, fit, base, { s0, sign }, { decks, fronts }) {
    const built = fit.section ? toMouths(tube, fit, isWalked(r)) : { tube, fit, before: 0 }, { before } = built;
    built.fit.ends.forEach((f, e) => { if (f) { f.deck = decks[e]; f.front = fronts[e]; } });
    Object.assign(r, built, { fitted: tube, wholeAt: { s0: s0 - sign * before, sign }, baseAt: (s) => base(s - before) });
    r.floorAt = r.fit.floorAt ?? r.baseAt;
  }

  /* Record r's tube is built (r.fit, r.floorAt): its mesh is to be made, its floor meeting the floor of a tube it opens
   * into, and those opening into it meeting its (#joins), under or over the tubes it crosses (#crossings: the lower one dips
   * under the other). */
  #placed(r) {
    r.section = r.fit.section;
    r.meshWanted = true;
    r.fitFloor = r.floorAt;
    r.floorAt = builtFloor(r);
    this.#joins(r);
    this.#crossings(r);
    this.#sideBySide(r);
  }

  /* Mouths side by side (beside.js, 5.22c): record r is placed: where a portal of its tube, or of another by it, opens
   * beside one that runs on past it, how far out of it the tube is to go on with that one (`besides`, by end); one whose
   * mouth that moves is placed again. */
  #sideBySide(r) {
    const n = BESIDE_BOX / 111132, by = (end, q) => {
      const box = boxOf(q), e = n / Math.cos((end.lat * Math.PI) / 180);
      return end.lon > box[0] - e && end.lon < box[2] + e && end.lat > box[1] - n && end.lat < box[3] + n;
    };
    const placed = [...this.records.values()].filter((q) => !q.dropped && !q.skipped && q.fit?.section);
    for (const p of placed) {
      if (p !== r && !p.tube.ends.some((end) => by(end, r))) continue;
      const besides = p.tube.ends.map((end, e) => (end.type === TUBE_END.PORTAL
        ? Math.max(0, ...placed.map((q) => (q !== p && by(end, q) ? besideOf(p, e, q) : 0))) : 0));
      if (besides.every((v, e) => Math.abs(v - (p.besides?.[e] ?? 0)) < BESIDE_MOVED)) continue;
      p.besides = besides.map((v) => Math.round(v * 100) / 100);
      this.#again(p);
    }
  }

  /* A railway's level bed where a way out passes under it, FRONT_AT metres out: [lon, lat, height, …]. */
  #bedsAlong(way) {
    const out = [];
    for (const d of this.formation ? FRONT_AT : []) {
      const [lon, lat] = way.at(d), h = d <= way.long ? this.formation.bedAt(lon, lat) : NaN;
      if (Number.isFinite(h)) out.push(lon, lat, h);
    }
    return out;
  }

  /* The ways out of record r's tube's own portals (nothing at its other ends): their floors there (`floors`:
   * #portalFloor, whose ground is still read where `reading`), their rise outwards (`slopes`: the ground out of a
   * portal is held against it), whether they go on as bridges (`decks`: nothing of those is cut away in front of the
   * mouth, cuts.js), the lines they run on along (`outs`: fronts.js, 5.22c), those with the ground along them, or the
   * deck, and the railways' beds over it (`fronts`: { way, ground, beds ([lon, lat, height, …]) }, for what is kept
   * clear in front of the mouth, #lists; none where that way is not known, or a railway's, which its profile holds but on
   * a bridge), and the ways that may cross over the portals (`overs`, 5.18n); its ends with how far out they are to go on beside another
   * tube (`ends`: #sideBySide); `outKey` tells those lines and ways from others. */
  #waysOut({ given: near, kind, besides = [0, 0] }) {
    const at = (of) => near.ends.map((n) => (n.type === TUBE_END.PORTAL ? of(n) : null));
    const floors = at((n) => this.#portalFloor(this.#floorEnd(n, near.family), near.family)), overs = at((n) => this.#oversAt(n)).map((list) => list ?? []);
    const outs = at((n) => new WayOut(n, this.#approachOf(n)?.approach ?? null)), profiled = near.family === 2 && kind?.shape;
    return {
      floors, reading: floors.some((g) => g?.state === 'tiles'), slopes: floors.map((g) => g?.slope ?? 0), decks: floors.map((g) => g?.bridge === true), outs, overs,
      fronts: floors.map((g, e) => (g?.state === 'done' && outs[e].long && (g.bridge || !profiled) ? { way: outs[e], ground: g.along, beds: profiled ? [] : this.#bedsAlong(outs[e]) } : null)),
      ends: near.ends.map((n, e) => (besides[e] ? { ...n, beside: besides[e] } : n)),
      outKey: overs.map((list, e) => [outs[e]?.keyTo(AXIS_OUT) ?? '', ...list.map((w) => `${w.line}@${w.points[0].toFixed(6)},${w.points[1].toFixed(6)}`)].join('~')).join('/'),
    };
  }

  /* Whether nothing is to be done now for record r, which goes by what `sig` holds: it is placed so already (done, unless
   * its mesh is still to come. 5.22b: up to 5.22a one looked at again for nothing was never done again, and worked out at
   * every turn), or its mesh is still being made (it is placed again once that is in: #runMesh leaves it unsettled. 5.18h:
   * the Ceneri west tube's stations came while its first mesh was made, and it kept its level floor). */
  #isPlaced(r, sig) {
    const same = sig === r.sig;
    if (same) r.settled = r.skipped || (Boolean(r.mesh) && !r.meshBusy && !r.meshWanted);
    r.behind = !same && r.meshBusy;
    if (same || r.meshBusy) return true;
    r.sig = sig;
    return false;
  }

  /* A passage's tube on its way to a mesh (5.22c, passage-tubes.js): it comes with its floor and the ground over it, worked
   * out with all it hangs together with, and dips under no other. Its portals in hillsides are fitted as any short tube's,
   * the floor there the road's in front, as every portal's, eased in over PORTAL_EASE. */
  #advancePassage(r) {
    const near = r.given, L = near.length;
    if (!r.known) {
      r.known = true;
      r.kind = passageKind(near.size, near.ends.some((e) => e.type === TUBE_END.TOP));
      this.#adoptWhole(r, near);
    }
    r.rule ??= passageSection(near.size);
    const { floors, reading, slopes, decks, fronts, outs, overs, outKey, ends } = this.#waysOut(r), portals = floors.some(Boolean), tube = { ...near, outs, ends };
    const fg = portals ? this.#fitGround(tube, true, r.rule, overs, outKey) : null;
    if (reading || fg?.state === 'tiles') return;
    const form = portals && this.formation ? this.formation.madeNear(boxOf(r)) : '';
    if (portals && this.formation) r.formKey = form;
    // How far each portal's floor lies over the one it came with.
    const off = floors.map((g, e) => (g?.state === 'done' ? g.height + (this.lifts.get(portalKey(near.ends[e], near.family)) ?? 0) - near.floors.at(e ? -1 : 0) : 0));
    if (this.#isPlaced(r, `${near.sig}|${off.map((v) => v.toFixed(2))}|${form}|${outKey}|${decks}|${r.besides ?? ''}`)) return;
    const given = profileOf(Float64Array.from(near.floors, (_, k) => near.points[k * TUBE_POINT + 2]), near.floors), ease = Math.min(PORTAL_EASE, L);
    const eased = (d) => (d < ease ? 0.5 * (1 + Math.cos((Math.PI * Math.max(0, d)) / ease)) : 0);
    const base = (s) => given(s) + off[0] * eased(s) + off[1] * eased(L - s);
    const bare = fg?.state === 'done' ? fg.heights : null, known = bare && form ? this.#underRails(bare, fg.pts) : bare;
    const fit = fitPassage({ tube, floorAt: base, section: r.rule, slopes, pts: fg?.pts ?? null, heights: known, bare, spine: known ? builtLine(tube.points, r.rule, true) : null });
    this.#build(r, tube, fit, base, { s0: 0, sign: 1 }, { decks, fronts });
    this.#placed(r);
  }

  /* The floor of record r's tunnel at its closed end e, its other end's portal at `from`, where its line climbs (CLIMBS,
   * 5.22b: up to 5.22a level with its portal, as any other's; the funicular's lower tunnel at Lugano, falling 1 in 4 from
   * its portal, ran out of the hill half-way and was not built): a short one goes on as its way in front of that portal
   * climbs; a longer one runs to its station, taken right under the ground there; no steeper than its kind. NaN where it
   * is not known (any other line's), null while the ground is read. */
  #closedFloor(r, e, from, short) {
    const whole = r.whole ?? r.given, grade = r.given.family === 2 ? r.kind?.grade ?? 0 : 0;
    if (!(grade >= CLIMBS)) return NaN;
    if (short) return from - (this.#portalEnd(r, 1 - e)?.g.run ?? NaN) * whole.length;
    const g = this.#groundFor(`c|${r.given.family}|${whole.ends[e].lon.toFixed(5)},${whole.ends[e].lat.toFixed(5)}`, () => ({ lonlat: [whole.ends[e].lon, whole.ends[e].lat] }));
    if (g.state === 'tiles') return null;
    const most = grade * whole.length;
    return g.state === 'done' ? Math.max(from - most, Math.min(from + most, g.heights[0] - r.rule.height - ROOF)) : NaN;
  }

  /* A record's tube is drawn no more: at once where it has no mesh, else once the tubes in its place have theirs
   * (`successors`), RETIRE_MS from now at the most. */
  #letGo(r, now) {
    if (r.mesh && !r.dropped) { r.retireBy = now + RETIRE_MS; r.dropped = true; this.retiring.push(r); }
    else this.#drop(r);
  }

  /* ---- where a tube opens into another (5.17m) --------------------------------------------------------------------
   * A branch's floor runs from its own portal and is only kept under the ground (fit.js), the floor of the tube it
   * opens into from that one's: where they meet the two may lie a metre apart, a step across the way into the branch.
   * A JOIN end inside another's bore takes that one's floor there as it is built, its dips and its own joints too (5.22c;
   * its fitted floor up to 5.22b2: 0.3 m over it where it dips under another), those that open into each other there the
   * lowest of their fitted ones (#lowestAt), eased in over JOIN_EASE (`r.joins`, by end: the other, metres along it, the
   * `floor`, that one's fitted one, its `level`, how wide its room is there). It is fitted by that level: which of two dips
   * under the other, and how deep, goes by their fitted floors, so no fit may go by a dip (a ramp that crosses the tunnel it
   * leaves and that tunnel dipped under each other by turns without end). Asked again for those opening into this one now
   * that it has a floor. */
  #joins(r) {
    for (const q of this.records.values()) {
      // (A JOIN end meets a bore of its own family: groups.js makes them per family.)
      if (q === r || q.dropped || q.tube.family !== r.tube.family) continue;
      // One not placed for want of a floor whose (whole tunnel's) JOIN end lies in this bore is placed again now
      // (5.17t: the Ceneri base tunnel's west tube was looked at before the east one had a floor, and never again); one
      // left out as well (5.22b: stairs up from a station's passage looked at before it, level at the street's height, had
      // no room under the ground there; the 141 m passage at Lausanne's station came or not that way), whenever that floor
      // is another than it was asked for (5.22c).
      if ((q.unplaced || q.skipped) && q.settled) {
        const at = endsOf(q).map((e) => (e.type === TUBE_END.JOIN ? this.#opensIn(q, e, r) : null)).find(Boolean);
        const floor = at ? r.fitFloor(at.s) : NaN, was = (q.joinAsked ??= new Map()).get(r.tube.key);
        if (Number.isFinite(floor) && !(Math.abs(floor - was) < 0.02)) { q.joinAsked.set(r.tube.key, floor); this.#again(q); }
        continue;
      }
      if (q.skipped || !q.section || !q.fitFloor) continue;
      this.#joinTo(r, q);
      this.#joinTo(q, r);
    }
    this.#meet(r);
  }

  /* Record q's floor moved (its fit, a dip, a joint of its own): each end that meets it there, or meets others together with
   * it, takes the floor there is now, and those that meet that one's then. */
  #meet(q, turns = MEET_MOST) {
    for (const r of this.records.values()) {
      let moved = false;
      for (const [e, j] of r.joins ?? []) {
        if (r !== q && j.into !== q && !(j.shared && r.tube.family === q.tube.family)) continue;
        const floor = this.#floorToMeet(r, e, j);
        if (Math.abs(floor - j.floor) < JOIN_SAME) continue;
        this.#setJoin(r, e, { ...j, floor });
        moved = true;
      }
      if (moved && turns > 0) this.#meet(r, turns - 1);
    }
  }

  /* The floor record r's end e is to be given by its joint there (its own dips there, which run on into those it meets end
   * to end, taken off it again). */
  #floorToMeet(r, e, { into, s, shared }) {
    return shared ? this.#lowestAt(r, e) + dipAt(r, e ? r.tube.length : 0) : into.floorAt(s);
  }

  /* The lowest floor, as each is fitted and dips, of the tubes that open into each other where record r's end e lies: every
   * end met on from there (5.22c: of three and more each met the first it had found alone, a step of 2.9 m across Zurich's
   * motorway where the ground came in late). */
  #lowestAt(r, e) {
    const met = [[r, e]];
    let low = Infinity;
    for (let i = 0; i < met.length; i++) {
      const [a, m] = met[i], end = a.tube.ends[m], s = m ? a.tube.length : 0;
      low = Math.min(low, a.fitFloor(s) - dipAt(a, s));
      for (const q of this.records.values()) {
        if (q === a || q.dropped || q.skipped || !q.section || !q.fitFloor || q.tube.floors || q.tube.family !== a.tube.family) continue;
        const at = this.#opensIn(a, end, q);
        if (at) for (const n of endsAt(q, at.s, a)) if (!met.some(([b, k]) => b === q && k === n)) met.push([q, n]);
      }
    }
    return low;
  }

  /* Record r's whole tunnel's end e as a portal, and its floor's ground (#portalFloor), or null where it is none. The
   * near tube's own portal is the better placed (z14), where it is this end: the nearest within 60 m (a short tube's
   * other portal may be as near); and where the whole tunnel's end is not a portal but the near tube comes out within
   * PORTAL_MATCH of it, that portal (5.17t: the Ceneri base tunnel's west tube was traced to where its line meets the
   * east one's 74 m inside the Vezia portal, and was never placed). A railway portal no track runs out of takes the
   * floor of the nearest railway portal within PORTAL_TWIN that has one (#twinPortal, 5.18g). */
  #portalEnd(r, e) {
    const near = r.given, whole = r.whole ?? near, end = whole.ends[e];
    let mine = whole === near ? (end.type === TUBE_END.PORTAL ? near.ends[e] : null) : (end.type === TUBE_END.PORTAL ? end : null);
    if (whole !== near) {
      let nearest = end.type === TUBE_END.PORTAL ? 60 : PORTAL_MATCH;
      for (const n of near.ends) if (n.type === TUBE_END.PORTAL && distance(n, end) < nearest) { nearest = distance(n, end); mine = n; }
    }
    if (!mine) return null;
    return { mine, g: this.#portalFloor(this.#floorEnd(mine, near.family), near.family) };
  }

  /* ---- floors through junctions (5.18h, junctions.js) --------------------------------------------------------------
   * The tubes joined to each other, the railways' and (5.22b) the roads' for cars (netOf): their portals' floors fixed,
   * every point where one opens into another a station of that one, the heights between spread so the grades are even
   * (networkFloors). Made again (at most every NET_MS) once one of them was placed or changed; a tube whose stations
   * moved is placed again. (Up to 5.22a a road tunnel of several tubes went by which was placed first: the first level
   * at its portal's height, the next up to the other's: Zurich's Milchbuck tunnel level for 1.6 km and 38 m too low
   * there, unless its tubes' ground happened to come in the right order.) Of the walking ways those alone that meet end to
   * end (levelFloors): a way into the side of another takes that one's floor, whose stairs are its own. (5.22c: by Lugano
   * two of 17 m that meet at a corner had it 326.6 or 332.1 m up, by which was placed first.) */
  #networks(now) {
    this.netDirty = false;
    this.netAt = now;
    const nets = { cars: { tubes: [], links: [] }, walked: { tubes: [], links: [] } };
    const joined = [...this.records.values()].filter((r) => netOf(r) && !r.dropped);
    for (const q of joined) {
      const near = q.tube, whole = q.whole ?? q.given, w = q.wholeAt ?? { s0: 0, sign: 1 };
      // Where it opens into another, metres along its whole tunnel: that tunnel's JOIN ends (its near tube's own JOIN
      // end there first: groups.js runs it JOIN_INTO back into the bore it opens into), and its near tube's JOIN ends
      // partway along it (5.18h: the Ceneri base tunnel's east tube was traced from its portal, and its near tube
      // started at the junction 200 m in, where the portal's track was grouped into the crossover). Its tunnel on
      // beyond such a point is the other tube's: its end there, a portal or where it opens into another, is not this
      // one's too (the way to it would count twice, the junction pulled towards it).
      const points = [], beyond = [false, false];
      near.ends.forEach((n, e) => {
        if (n.type !== TUBE_END.JOIN || whole.ends.some((we) => we.type === TUBE_END.JOIN && joinBy(near, we) === n)) return;
        const at = w.s0 + w.sign * (e ? near.length : 0), other = w.s0 + w.sign * (e ? 0 : near.length);
        points.push({ p: n, at });
        beyond[other > at ? 0 : 1] = true;
      });
      for (let e = 0; e < 2; e++) {
        const we = whole.ends[e];
        if (we.type !== TUBE_END.JOIN || beyond[e]) continue;
        points.push({ p: joinBy(near, we) ?? we, at: e ? whole.length : 0 });
      }
      const fixed = [NaN, NaN];
      for (let e = 0; e < 2; e++) {
        const p = beyond[e] ? null : this.#portalEnd(q, e);
        if (!p) continue;
        // (Its floor as found; while its ground is read again (dropped, or its bridge's deck came), the one it was
        // placed with: 5.18j, the Ceneri viaduct portal's ground was read again while the network was made, it was
        // made without that portal, the junction 1 m low, and the viaduct tube kept its floor 2.2 m over the other's.)
        if (p.g.state === 'done') fixed[e] = p.g.height + (this.lifts.get(portalKey(p.mine, near.family)) ?? 0);
        else if (p.g.state !== 'failed') fixed[e] = q.portalAt?.[e] ?? NaN;
      }
      const walked = netOf(q) === WALKED, { tubes, links } = walked ? nets.walked : nets.cars;
      tubes.push({ key: near.key, length: whole.length, fixed, limit: walked ? STAIRS_MOST : gradeLimit(q.kind, q.entry) });
      for (const { p, at } of points) {
        // What it opens into there. (Its section as fitted, or the rule it starts from: one being fitted again keeps its
        // links meanwhile.)
        const met = [];
        for (const r of joined) {
          const half = (r.section ?? r.rule)?.half, there = r !== q && half && netOf(r) === netOf(q) ? this.#opensIn(q, p, r, half) : null;
          if (there) met.push({ r, s: there.s });
        }
        const through = walked && (q.section ?? q.rule) ? met.find(({ r, s }) => !endsAt(r, s, q).length) : null;
        if (through) { fixed[at > whole.length / 2 ? 1 : 0] = through.r.fitFloor?.(through.s) ?? NaN; continue; }
        for (const { r, s } of met.slice(0, walked ? met.length : 1)) {
          const wr = r.wholeAt ?? { s0: 0, sign: 1 };
          links.push({ from: near.key, at, to: r.tube.key, s: wr.s0 + wr.sign * s });
        }
      }
    }
    this.netFloors = new Map([...networkFloors(nets.cars.tubes, nets.cars.links), ...levelFloors(nets.walked.tubes, nets.walked.links)]);
    for (const r of joined) {
      const n = this.netFloors.get(r.tube.key);
      const whole = r.whole ?? r.given;
      const joins = n ? [0, 1].filter((e) => whole.ends[e].type === TUBE_END.JOIN && Number.isFinite(n.ends[e])).map((e) => e + '=' + n.ends[e].toFixed(2)) : [];
      const sig = [...(n?.stations ?? []).map(([s, h]) => s.toFixed(0) + ':' + h.toFixed(2)), ...joins].join(',');
      if (sig !== (r.netSig ?? '')) { r.netSig = sig; this.#again(r); }
    }
  }

  /* Where each railway tube opens into another (its JOIN ends, #joins), how its track meets that one's track for its
   * line there (5.18l, his words on 5.18k: "either there is a gap between them ... or they have a vertical gap or
   * slightly missaligned"), for the probe: metres across between its line and the nearest line of the other at its end,
   * metres along from its end to where that line begins or ends (0: they meet; negative: it runs on past the end, the
   * two side by side), and its floor's height there over the other's. */
  #handovers() {
    const out = [];
    for (const r of this.records.values()) {
      if (r.tube.family !== 2 || !r.floorAt || !r.joins) continue;
      for (const [e, { into: q }] of r.joins) {
        if (!q.floorAt || !q.tube.lines) continue;
        const end = r.tube.ends[e], at = placeOn(q.tube, end.lon, end.lat), { k } = at;
        const p = q.tube.points, n = p.length / TUBE_POINT, L = q.tube.lines;
        // The other's line nearest its end, and how far it runs either way from there.
        let line = -1, across = Infinity;
        for (let i = 1; i < LINE_FLOATS; i++) {
          const o = L[k * LINE_FLOATS + i];
          if (Number.isFinite(o) && Math.abs(o - at.across) < across) { across = Math.abs(o - at.across); line = i; }
        }
        let along = NaN;
        if (line > 0) {
          let a = k, b = k;
          while (a > 0 && Number.isFinite(L[(a - 1) * LINE_FLOATS + line])) a--;
          while (b < n - 1 && Number.isFinite(L[(b + 1) * LINE_FLOATS + line])) b++;
          along = -Math.min(at.s - p[a * TUBE_POINT + 2], p[b * TUBE_POINT + 2] - at.s);
        }
        const r2 = (v) => (Number.isFinite(v) ? Math.round(v * 100) / 100 : null);
        out.push({ from: r.tube.key, end: e, to: q.tube.key, across: r2(across), along: r2(along),
          rise: r2(r.floorAt(e ? r.tube.length : 0) - q.floorAt(at.s)) });
      }
    }
    return out;
  }

  /* The ground at a tube's fit points (fit.js fitPoints) with the railways over them as the terrain is shaped along
   * them (5.18n, rail-profiles.js formationAt): the bare ground has a railway's bridge over a road or path left out,
   * and the road's tunnel under it saw no room (by the Ceneri north portal 0.34 m of ground over a 40 m road tunnel
   * under three tracks, their embankment 5.8 m over the road). On its own way in the open out of a portal their level beds
   * alone, not the banks falling from those: a way keeps its level through a bank (5.22c: a path turning out of an underpass
   * along the railway's foot had the bank over it, and its tube ran on 11 m to the end of that, over open ground). A copy
   * (the ground's own heights are shared). */
  #underRails(heights, pts) {
    const out = Float64Array.from(heights), ll = pts.lonlat;
    for (let i = 0; i < out.length; i++) {
      if (!Number.isFinite(out[i])) continue;
      const open = pts.open.some(([from, to]) => i >= from && i < to), lon = ll[2 * i], lat = ll[2 * i + 1];
      const f = open ? this.formation.bedAt(lon, lat) : this.formation.formationAt(lon, lat);
      if (f > out[i]) out[i] = f;
    }
    return out;
  }

  /* The level of the railway bed over each of a tube's fit points along it (rail-profiles.js bedAt), NaN where none. */
  #bedsOver(pts) {
    const ll = pts.lonlat;
    return Float64Array.from(pts.ks, (_, i) => this.formation.bedAt(ll[2 * (pts.first + i)], ll[2 * (pts.first + i) + 1]));
  }

  /* The way (as tube r runs) its end e faces where it opens into another (mesh.js meshPoints `facing`, 5.18m): along
   * that one there, as it runs or against it, whichever is nearer its own way; null where it opens in from the side
   * (more than FACE_MOST off that one's way) or into one not placed. */
  #joinFacing(r, e) {
    const end = r.tube.ends[e], q = r.joins?.get(e)?.into;
    if (end.type !== TUBE_END.JOIN || !q) return null;
    const at = placeOn(q.tube, end.lon, end.lat);
    // Its own way there: out of it at its second end, into it at its first.
    const wx = e ? end.dirX : -end.dirX, wy = e ? end.dirY : -end.dirY, along = at.dirX * wx + at.dirY * wy;
    if (!(Math.abs(along) >= Math.cos(FACE_MOST))) return null;
    return along < 0 ? [-at.dirX, -at.dirY] : [at.dirX, at.dirY];
  }

  /* The portal whose floor a portal end takes: its own, or where no track runs out of a railway's, the nearest one's
   * that has one (#twinPortal, 5.18g). */
  #floorEnd(end, family) {
    return family === 2 && !this.#approachOf(end) ? this.#twinPortal(end) ?? end : end;
  }

  /* The railway portal nearest a portal end, within PORTAL_TWIN metres, that a track runs out of (#approachOf), or
   * null (5.18g). */
  #twinPortal(end) {
    let best = null, bestD = PORTAL_TWIN;
    for (const q of this.records.values()) {
      if (q.given.family !== 2) continue;
      for (const e of q.given.ends) {
        if (e.type !== TUBE_END.PORTAL || e === end) continue;
        const d = distance(e, end);
        if (d < bestD && this.#approachOf(e)) { best = e; bestD = d; }
      }
    }
    return best;
  }

  /* Record r is a tube of a tunnel of the table: its section made again as that one's; and those of its tubes placed
   * before it was known (5.22b). */
  #enter(r, entry) {
    r.entry = entry;
    r.rule = null;
    this.#again(r);
    for (const q of this.records.values()) if (!q.entry && this.#kin(q).includes(r)) this.#enter(q, entry);
  }

  /* The records whose tubes are of the same tunnel as r's (related), found once for the tubes there are now. */
  #kin(r) {
    if (r.kinOf !== this.gathered) { r.kinOf = this.gathered; r.kin = [...this.records.values()].filter((q) => this.#related(r, q)); }
    return r.kin;
  }

  /* Whether record r's tube is of the same tunnel as q's (5.18g, 5.22b): it opens into it, or is its twin. */
  #related({ given: a }, { given: b }) {
    if (b === a || b.family !== a.family) return false;
    const p = a.points, o = b.points, mLon = 111320 * Math.cos((p[1] * Math.PI) / 180);
    const near = (lon, lat, reach) => {
      for (let k = 0; k < o.length; k += TUBE_POINT) if (Math.hypot((o[k] - lon) * mLon, (o[k + 1] - lat) * 111132) <= reach) return true;
      return false;
    };
    if (a.ends.some((end) => end.type === TUBE_END.JOIN && near(end.lon, end.lat, JOIN_ENTRY))) return true;
    if (a.length < TWIN_LEAST) return false;
    let off = 0;
    for (let i = 0; i < TWIN_PLACES && off <= TWIN_OFF; i++) {
      const k = Math.floor(((i + 0.5) / TWIN_PLACES) * (p.length / TUBE_POINT)) * TUBE_POINT;
      if (!near(p[k], p[k + 1], TWIN_APART)) off++;
    }
    return off <= TWIN_OFF;
  }

  /* The floor of the tube a JOIN end of record r opens into, there (its fitted floor), and whether that one ends there too
   * (`shared`; one that goes on through comes before it), or null: none placed, or the one it lies in takes its own floor from
   * r (two opening into each other: the first placed keeps its own). The tubes it takes floors from are kept (`r.joinFrom`,
   * by key). */
  #joinedFloor(r, end) {
    let met = null;
    for (const q of this.records.values()) {
      if (q === r || q.dropped || q.skipped || !q.section || !q.fitFloor || q.joinFrom?.has(r.tube.key) || q.tube.family !== r.tube.family) continue;
      const at = this.#opensIn(r, end, q);
      if (!at) continue;
      const shared = endsAt(q, at.s, r).length > 0;
      if (!met || !shared) met = { into: q, floor: q.fitFloor(at.s), shared };
      if (!shared) break;
    }
    if (met) (r.joinFrom ??= new Set()).add(met.into.tube.key);
    else r.joinFrom?.clear();
    return met;
  }

  /** For the probe (5.17t): where a JOIN end of record r lies against the placed tube nearest it: that one's key,
   *  metres along it, how far from its bore's middle and how far its walls reach there (section, bore, JOIN_NEAR). */
  joinSeen(r, e) {
    const end = r.tube.ends[e];
    let best = null;
    for (const q of this.records.values()) {
      if (q === r || q.dropped || !q.section || q.tube.family !== r.tube.family) continue;
      const box = boxOf(q), mm = 30 / 111132;
      if (end.lon < box[0] - 2 * mm || end.lon > box[2] + 2 * mm || end.lat < box[1] - mm || end.lat > box[3] + mm) continue;
      const at = placeOn(q.tube, end.lon, end.lat);
      const off = Math.abs(at.across - at.middle), reach = q.section.half + at.extra + JOIN_NEAR;
      if (!best || off - reach < best.off - best.reach) {
        best = { key: q.tube.key, s: Math.round(at.s), off: Math.round(off * 10) / 10, reach: Math.round(reach * 10) / 10,
          skipped: Boolean(q.skipped), floored: Boolean(q.fitFloor) };
      }
    }
    return best;
  }

  /* Where a point lies along record q's tube if it is inside its bore (within JOIN_NEAR of its walls and its ends: 5.22c,
   * one straight on past its end, however far, counted as in it), else null. */
  #inBoreOf(q, { lon, lat }, half = q.section.half) {
    const box = boxOf(q), m = 30 / 111132;
    if (lon < box[0] - 2 * m || lon > box[2] + 2 * m || lat < box[1] - m || lat > box[3] + m) return null;
    const at = placeOn(q.tube, lon, lat), beyond = at.s > 0 && at.s < q.tube.length ? 0 : Math.sqrt(Math.max(0, at.off * at.off - at.across * at.across));
    if (beyond > JOIN_NEAR) return null;
    const p = q.tube.points, reaches = (middle, extra) => Math.abs(at.across - middle) <= half + extra + JOIN_NEAR;
    if (reaches(at.middle, at.extra)) return at;
    // (A wide bore ends within one of its samples where a branch leaves it: as wide there as within WALL_NEAR along it.)
    for (const step of [-TUBE_POINT, TUBE_POINT]) {
      for (let o = (at.k + (step > 0)) * TUBE_POINT; o >= 0 && o < p.length && Math.abs(p[o + 2] - at.s) <= WALL_NEAR; o += step) if (reaches(p[o + 3], p[o + 4])) return at;
    }
    return null;
  }

  /* Where an end of record r's (its tube's or its whole tunnel's) opens into record q's bore, along that one, or null: not
   * into one that lies over or under it there, no line of theirs joined to each other (5.22c: groups.js `web`). */
  #opensIn(r, end, q, half) {
    return r.web && q.web && r.web !== q.web ? null : this.#inBoreOf(q, end, half);
  }

  /* What the ground has to keep over the tubes within `reach` metres of a place (fit.js roofNear: [lon, lat, height, …]). */
  #roofsBy(place, reach) {
    const out = [], n = (reach + ROOF_BOX) / 111132, e = n / Math.cos((place.lat * Math.PI) / 180);
    for (const q of this.records.values()) {
      if (!q.mesh || !q.section || !q.floorAt) continue;
      const box = boxOf(q);
      if (place.lon < box[0] - e || place.lon > box[2] + e || place.lat < box[1] - n || place.lat > box[3] + n) continue;
      for (const v of roofNear(q, place, reach)) out.push(v);
    }
    return out;
  }

  /* Whether a JOIN end of record a lies in record b's bore, and if so a's floor there meets b's. (A passage's ends open
   * into its own only, whose floors they have but for what a portal near moved: whatever else runs under or over there.) */
  #joinTo(a, b) {
    const t = a.tube;
    if (t.floors && t.net !== b.tube.net) return;
    for (let e = 0; e < 2; e++) {
      const end = t.ends[e];
      if (end.type !== TUBE_END.JOIN) continue;
      const at = this.#opensIn(a, end, b), inside = at !== null && !(t.floors && Math.abs(b.fitFloor(at.s) - a.fitFloor(e ? t.length : 0)) > PASSAGE_LEVEL);
      const was = a.joins?.get(e);
      if (!inside) { if (was?.into === b) this.#setJoin(a, e, null); continue; }
      // Placed before b had a floor: its floor is fitted again from b's there (#advance, #joinedFloor), once.
      if (!a.joinFrom?.has(b.tube.key) && !b.joinFrom?.has(a.tube.key) && !(a.joinAsked ??= new Map()).has(b.tube.key)) {
        a.joinAsked.set(b.tube.key, b.fitFloor(at.s));
        this.#again(a);
      }
      const shared = !t.floors && endsAt(b, at.s, a).length > 0;
      // (One it already meets keeps it: an end inside two bores at once takes the first, but one that goes on through before
      // one that ends there too. Not one that has gone.)
      if (was && was.into !== b && this.records.get(was.into.tube.key) === was.into && !(was.shared && !shared)) continue;
      // (Two opening into each other meet at the lower of their floors: each took the other's up to 5.22b, a step of 2.6 m
      // in the railway tunnel at Lausanne-Flon.)
      const join = { into: b, s: at.s, shared, level: b.fitFloor(at.s), wide: b.section.half + at.extra };
      join.floor = this.#floorToMeet(a, e, join);
      const same = was?.into === b && was.shared === shared && Math.abs(was.wide - join.wide) < ROOM_SAME && ['floor', 'level'].every((of) => Math.abs(was[of] - join[of]) < JOIN_SAME);
      if (same) was.s = at.s; else this.#setJoin(a, e, join);
    }
  }

  /* The level places of record r, a walkway, where its `whole` tunnel opens into others' rooms (5.22c, as those of a
   * network of passages: passages.js #landings), between its ends' `heights`: [[metres along it, height], …], shorter where
   * its stairs would be too steep with them. (Sloping from its very end, its floor lay up to 0.6 m over the other's by that
   * one's wall, a step across the opening.) `joined`: per end, what it opens into (#joinedFloor). */
  #landings(r, whole, heights, joined) {
    if (!isWalked(r) || !heights.every(Number.isFinite)) return [];
    const long = whole.ends.map((end, e) => {
      const near = distance(r.tube.ends[0], end) <= distance(r.tube.ends[1], end) ? 0 : 1, into = r.joins?.get(near)?.into ?? joined[e]?.into;
      return r.tube.ends[near].type === TUBE_END.JOIN && into?.section && isWalked(into) ? inRoomOf(into, r.tube, near, r.rule.half) : 0;
    });
    const most = whole.length - Math.abs(heights[1] - heights[0]) / STAIRS_MOST, share = Math.min(1, Math.max(0, most) / (long[0] + long[1] || 1));
    return long.flatMap((l, e) => (l * share < LANDING_LEAST ? [] : [[e ? whole.length - l * share : l * share, heights[e]]]));
  }

  /* The fitted floor of the tube record r opens into at its whole tunnel's end `we` (#joinTo: its `level`), or null: none,
   * or one that opens into r there too. */
  #metFloor(r, we) {
    const [a, b] = r.tube.ends.map((end) => distance(end, we)), e = a <= b ? 0 : 1, j = r.joins?.get(e);
    return j && !j.shared && Math.min(a, b) < JOIN_MATCH ? j.level : null;
  }

  #setJoin(r, e, join) {
    r.joins ??= new Map();
    const was = r.joins.get(e), side = isSide(was);
    if (join) r.joins.set(e, join);
    else r.joins.delete(e);
    if (!r.fitFloor) return;
    // (A walkway that did not know what it opens into, or how wide that is there: #landings.)
    const fresh = join && isWalked(r) && !(was?.into === join.into && Math.abs(was.wide - join.wide) < ROOM_SAME);
    const off = isSide(join) && Math.abs(join.level - r.baseAt(e ? r.tube.length : 0)) > JOIN_OFF && (r.refits = (r.refits ?? 0) + 1) <= REFITS_MOST;
    if (!r.tube.floors && (fresh || off)) this.#again(r);
    r.floorAt = builtFloor(r);
    if (r.section && !r.skipped) r.meshWanted = true;
    // (Its dips have to end there now, or no longer.)
    if (isSide(join) !== side) this.#crossings(r);
  }

  /* ---- where two tubes cross (5.17j, his words on 5.17i: "they cross into each other") ---------------------------
   * Each floor runs straight between its portals and is only kept under the ground (fit.js), so two tunnels that
   * cross (a road tunnel over a railway's, as by Locarno) may meet. Where their lines cross, the one mapped on the
   * lower layer (else the one whose floor is lower there) dips under the other: its vault, its concrete and CROSS_ROCK
   * of rock below the upper one's floor, on a smooth dip no steeper than CROSS_GRADE on average, or as a mouth near
   * there lets it (#dipUnder). A record's dips are kept by the other's record (`r.dips`; 5.22c: kept by its key, a tube
   * made anew lost the dips under it when the one it took the place of went, a railway running straight through a road's
   * tunnel); the lower one's mesh is built again. (By their lines from portal to portal: the ways out of two of them may
   * meet.) */
  #crossings(r) {
    const a = r.fitted, boxA = boxOf(r);
    for (const q of this.records.values()) {
      if (q === r || q.dropped || q.skipped || !q.section || !q.fitFloor) continue;
      const b = q.fitted, boxB = boxOf(q), apart = boxA[0] > boxB[2] || boxB[0] > boxA[2] || boxA[1] > boxB[3] || boxB[1] > boxA[3];
      const x = apart ? null : crossingOf(a.points, b.points);
      // Lines of one family crossing by a JOIN end are where one opens into the other, not two tunnels crossing (5.18h:
      // the Ceneri base tunnel's west tube crossed the line of the one it opens into 17 m from its end, and dipped 9.8 m
      // under it, a 4.7% ramp): they share their room there (#joins).
      if (!x || (a.family === b.family && (byJoin(a, x.sa) || byJoin(b, x.sb)))) {
        this.#setDip(r, q, null);
        this.#setDip(q, r, null);
        continue;
      }
      const sa = x.sa + r.before, sb = x.sb + q.before, fa = r.fitFloor(sa), fb = q.fitFloor(sb);
      const layered = a.layer !== b.layer && Number.isFinite(a.layer) && Number.isFinite(b.layer);
      const aLower = layered ? a.layer < b.layer : fa !== fb ? fa < fb : a.key < b.key;
      const [low, high, sLow, fLow, fHigh] = aLower ? [r, q, sa, fa, fb] : [q, r, sb, fb, fa];
      // (Not a passage: it would part from what it hangs together with.)
      this.#setDip(low, high, low.tube.floors ? null : this.#dipUnder(low, sLow, fHigh - fLow));
      this.#setDip(high, low, null);
    }
  }

  /* How record r's floor dips `s` metres along it, where another tube's floor lies `over` metres over it: { s, depth, w
   * (metres either side it takes) }, or null for not at all. Near a mouth, or where it opens into the side of another, it
   * goes only as deep as it can climb back up to that, steeper than its kind does where it does not pass under otherwise.
   * Where not even that is deep enough, the two are at one level there, two ways in one underpass or two underpasses that
   * meet at a corner: it comes down to the other's floor, no further. (Up to 5.22b2 each dipped in full over the last 10 m if
   * need be: at Geneva's station two trams' tunnels, in the street's own underpass, dived 8.5 m behind their mouths, 137 in
   * 100.) */
  #dipUnder(r, s, over) {
    const { ends, length } = r.tube, back = (end, e) => end.type === TUBE_END.PORTAL || isSide(r.joins?.get(e));
    const room = Math.max(0, Math.min(...ends.map((end, e) => (back(end, e) ? (e ? length - s : s) : Infinity))));
    // (A cosine is π/2 times as steep at its steepest as on average.)
    const downTo = (steep) => (2 * room * steep) / Math.PI, most = downTo(Math.max(CROSS_STEEP, r.kind?.grade ?? 0));
    const under = outlineAt(r.section).crown + (r.fit.collarWidth ?? 0) - over, least = under + CROSS_SLAB;
    const depth = least <= Math.max(most, downTo(CROSS_STEEPEST)) ? Math.min(under + CROSS_ROCK, Math.max(least, most)) : Math.min(-over, most);
    return depth > 0.05 ? { s, depth, w: Math.min((2 * depth) / CROSS_GRADE, room) } : null;
  }

  #setDip(r, over, dip) {
    r.dips ??= new Map();
    const was = r.dips.get(over);
    if (!dip && !was) return;
    if (dip && was && Math.abs(dip.s - was.s) < 0.5 && Math.abs(dip.depth - was.depth) < 0.05) return;
    if (dip) r.dips.set(over, dip);
    else r.dips.delete(over);
    if (!r.fitFloor) return;
    r.floorAt = builtFloor(r);
    // Its mesh built again with it (and the portals' and cuts' lists with that).
    if (r.section && !r.skipped) r.meshWanted = true;
    this.#meet(r);
  }

  /* A traced whole tunnel this session that passes the near tube's open ends. */
  #wholeFor(near) {
    let best = null, least = Infinity;
    for (const w of this.wholes) {
      if (w.family !== near.family) continue;
      const off = offWhole(near, w);
      if (off < least) { least = off; best = w; }
    }
    return best;
  }

  /* The whole tunnel record r's tube is of, and where the tube as it is built lies along it. */
  #adoptWhole(r, whole) {
    const { s0, sign } = alongWhole(r.fitted, whole);
    r.whole = whole;
    r.rule = null;   // (its section goes by how long all of it is)
    r.wholeAt = { s0: s0 - sign * r.before, sign };
  }

  async #runTrace(r) {
    r.traceWanted = false;
    r.traceBusy = true;
    const near = r.given, e = near.ends.find((x) => x.type === TUBE_END.OPEN);
    const m = 111320 * Math.cos((e.lat * Math.PI) / 180);
    const lon = e.lon + (e.dirX * TRACE_IN) / m, lat = e.lat + (e.dirY * TRACE_IN) / 111132;
    try {
      const got = await this.client.run('tunnel-trace', {
        family: near.family, lon, lat, templates: this.vector.source.templates, schema: this.vector.source.schema, priority: 'low',
      }, { cls: VIEW, cost: 4, host: r.traceHost, timeout: 90000 });
      if (got.tube) {
        if (!this.wholes.some((w) => w.key === got.tube.key)) {
          this.wholes.push(got.tube);
          // (Its portals say where the bores there run, #spineHints: grouped with them whenever it came in, 5.22b.)
          if (got.tube.ends.some((q) => q.type === TUBE_END.PORTAL)) this.#regroup();
        }
        this.stats.traced++;
        this.stats.traceTiles += got.tiles;
        this.stats.traceBytes += got.bytes;
        // Only a traced tunnel that is this one: all of it on it (offWhole).
        if (Number.isFinite(offWhole(near, got.tube))) this.#adoptWhole(r, got.tube);
      }
    } catch (err) {
      r.traceBusy = false;
      if (err.name === 'AbortError') return;
      // A service that failed is asked again a little later, twice, before the tube goes on without its far end.
      r.traceFails = (r.traceFails ?? 0) + 1;
      if (r.traceFails < TRACE_TRIES) { r.traceAgainAt = performance.now() + TRACE_AGAIN_MS * r.traceFails; return; }
      r.traceRestAt = performance.now() + TRACE_REST_MS;
      this.stats.failed++;
      console.warn(`[tunnels] trace from ${lon.toFixed(5)}, ${lat.toFixed(5)}: ${err.message}`);
    }
    r.traceBusy = false;
    // Found or not, the tube goes on: without its far portal, its floor runs level from the one it has.
    r.traced = true;
  }

  /* ---- the ground ------------------------------------------------------------ */

  /* A portal's floor: the road right in front of it, from the ground along its approach (fronts.js floorInFront), or a
   * bridge's deck where one meets it. Once its tiles are in: `height`, `slope`, `run`, `near` and `line`, and `along`,
   * the heights of the way itself over its places (its deck's where it has one, else the ground's). */
  #portalFloor(end, family) {
    const out = this.#approachOf(end);
    const g = this.#groundFor(frontKey(end, family), () => ({ lonlat: alongApproach(end, out?.approach ?? null), end, family, known: out !== null }));
    if (g.state === 'done' && g.height === undefined) {
      // A deck over the approach is its own only where the way goes on as a bridge (5.17s: by Giubiasco a road
      // crossing over the 443 m tube's approach right at its portal stood its floor on the road's deck, 8 m over the
      // tracks going on).
      const own = out?.bridge === true ? this.#decksOver(g.lonlat) : null;
      g.along = own ? g.heights.map((h, i) => (Number.isFinite(own.heights[i]) ? own.heights[i] : h)) : g.heights;
      Object.assign(g, floorInFront(g.along, family === 'rail' || family === 2, out?.grade ?? 0));
      // Its own deck not in yet (5.17x, his words on 5.17w: "do you not see that the right tunnel
      // is under the rails?": by Giubiasco the Ceneri base tunnel's single-track portal runs straight onto its viaduct,
      // whose deck came after the floor was found on the ground under it, 7 m lower): from the ground for now, and
      // again once more of it is (#frontsCame).
      g.bridge = own !== null;
      g.decked = own?.known ?? 0;
      if (!Number.isFinite(g.height)) g.state = 'failed';
    }
    return g;
  }

  /* The decks' tops over points (lon, lat, …): `heights` (NaN where none is in), and how well they are known in all
   * (`known`: more with more of them, and from finer tiles; 0 none). */
  #decksOver(lonlat) {
    const decks = this.vector.decks, heights = new Float64Array(lonlat.length / 2).fill(NaN);
    let known = 0;
    if (decks) {
      const lons = lonlat.filter((v, i) => i % 2 === 0), lats = lonlat.filter((v, i) => i % 2 === 1);
      const nodes = decks.near([Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats)]);
      for (let i = 0; nodes.length && i < heights.length; i++) {
        heights[i] = decks.heightAt(lons[i], lats[i], NaN, Infinity, nodes);
        if (Number.isFinite(heights[i])) known += 1 / (1 + decks.best.error);
      }
    }
    return { heights, known };
  }

  /* The ways out of the portals or the bridges' decks came (or went): each portal's floor found with less known of them
   * than is now is found again, and the tubes with that portal are looked at again (5.17x: its bridge's deck; 5.18x: a
   * long tunnel's far portal is found from its near one, where nothing of its way out is in: straight out of it, on the
   * ground. Going from Solduno to the tunnel's other end, by the lake, its floor stayed 2.9 m under the bridge it opens
   * onto, its tube standing 12 m out along it). How far one that moved had followed the road in front as drawn starts
   * over. */
  #frontsCame() {
    const again = new Set();
    for (const [key, g] of this.ground.lists) {
      const { end, family, known } = g.pts, { height, bridge } = g, out = end ? this.#approachOf(end) : null;
      if (!out) continue;
      // (Whether it is read by now or not.)
      if (!known) this.ground.lists.delete(key);
      else if (g.state === 'done' && height !== undefined && out.bridge === true && this.#decksOver(g.lonlat).known > g.decked + 1e-6) {
        g.height = undefined;
        this.#portalFloor(end, family);
        if (Math.abs(g.height - height) < FLOOR_SAME && g.bridge === bridge) continue;
      } else continue;
      again.add(key);
    }
    if (!again.size) return;
    for (const r of this.records.values()) {
      const family = r.tube.family;
      for (const e of endsOf(r)) {
        if (e.type !== TUBE_END.PORTAL || !again.has(frontKey(this.#floorEnd(e, family), family))) continue;
        this.lifts.delete(portalKey(e, family));
        this.liftTries.delete(portalKey(e, family));
        this.#again(r);
      }
    }
  }

  /* The run's end at a portal whose open line goes on beyond it (runs.js: its `approach`, and `bridge`, whether that
   * goes on as a bridge), or null: the nearest within APPROACH_MATCH (of two at one place, in two tiles, the one that
   * knows more of it), from the runs' ends indexed by cell (5.19a: up to 5.18b every run of every tile was looked at for
   * every portal, each frame a tube waited). */
  #approachOf(end) {
    const cells = this.#approachIndex(), m = 111320 * Math.cos((end.lat * Math.PI) / 180);
    const cx = Math.floor(end.lon / APPROACH_CELL), cy = Math.floor(end.lat / APPROACH_CELL);
    let best = null, bestGap = APPROACH_MATCH;
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const list = cells.get((cx + dx) * 2e6 + cy + dy);
        if (!list) continue;
        for (const a of list) {
          const gap = Math.hypot((a.lon - end.lon) * m, (a.lat - end.lat) * 111132), same = best && Math.abs(gap - bestGap) < 0.01;
          if (same ? a.end.approach.length > best.approach.length : gap < bestGap) { bestGap = gap; best = a.end; }
        }
      }
    }
    return best;
  }

  /* The ways that may cross over a portal (runs.js `over`, 5.18n): those of every run's end within OVER_MATCH of it,
   * each once. */
  #oversAt(end) {
    const cells = this.#approachIndex(), m = 111320 * Math.cos((end.lat * Math.PI) / 180);
    const cx = Math.floor(end.lon / APPROACH_CELL), cy = Math.floor(end.lat / APPROACH_CELL);
    const out = [], seen = new Set();
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (const a of cells.get((cx + dx) * 2e6 + cy + dy) ?? []) {
          if (!a.end.over || Math.hypot((a.lon - end.lon) * m, (a.lat - end.lat) * 111132) > OVER_MATCH) continue;
          for (const w of a.end.over) {
            const key = `${w.line}|${w.points[0].toFixed(6)}|${w.points[1].toFixed(6)}`;
            if (!seen.has(key)) { seen.add(key); out.push(w); }
          }
        }
      }
    }
    return out;
  }

  /* The detail tiles' runs' ends with an approach, by cell (APPROACH_CELL degrees): made again when the tiles with
   * tunnels change. */
  #approachIndex() {
    const version = this.vector.tunnelVersion;
    if (this.approaches?.version === version) return this.approaches.cells;
    const cells = new Map();
    for (const t of this.vector.tiles.values()) {
      if (t.level !== 0 || !t.tunnels) continue;
      for (const run of t.tunnels) {
        for (let e = 0; e < 2; e++) {
          if (!run.ends[e].approach) continue;
          const k = e ? run.points.length - 2 : 0, lon = run.points[k], lat = run.points[k + 1];
          const key = Math.floor(lon / APPROACH_CELL) * 2e6 + Math.floor(lat / APPROACH_CELL);
          let list = cells.get(key);
          if (!list) cells.set(key, (list = []));
          list.push({ lon, lat, end: run.ends[e] });
        }
      }
    }
    this.approaches = { version, cells };
    return cells;
  }

  /* A list of points whose ground is wanted (GroundPoints.list), kept with the record asking for it, so #pick fetches
   * the nearest tube's first. */
  #groundFor(key, make) {
    const g = this.ground.list(key, make);
    if (g.state === 'tiles' && this.asking && !this.asking.grounds.includes(g)) this.asking.grounds.push(g);
    return g;
  }

  /* The ground a tube is fitted to (fit.js fitPoints). */
  #fitGround(tube, short, section, overs, outKey) {
    return this.#groundFor(`f|${fitKey(tube, short, section, outKey)}`, () => fitPoints(tube, short, section, overs));
  }

  /* ---- meshes ----------------------------------------------------------------- */

  async #runMesh(r) {
    r.meshWanted = false;
    r.meshBusy = true;
    const sig = r.sig, zoom = MESH_ZOOM, sec = r.section, near = r.tube;
    const t0 = performance.now();
    try {
      // From mouth to mouth (5.18u: every tube starts at its portal, or further out on its way; up to 5.18t a short one
      // started where the ground covered it, the road running on in an open cutting short of it).
      const f = r.fit.ends;
      // (An end opening into another along that one: #joinFacing.)
      const facing = [this.#joinFacing(r, 0), this.#joinFacing(r, 1)];
      const mp = meshPoints(near, r.floorAt, sec.half, zoom, 0, near.length, sec.low ?? null, facing);
      const o = mp.origin, origin = geodeticToEcef(o.lon, o.lat, o.h);
      const ends = near.ends.map(meshEnd);
      // No walls at a portal (5.18t, his words: "don't ever do ANY walls, NEVER. just put the hole in"; "A tunnel is just
      // essentially air that goes through a mountain"): no face round its opening, no outer side over its vault, no
      // cutting, no wing walls (tunnel.c builds none with no collar); the terrain opened along its outline is the hole
      // (cuts.js), what of the tube would stand in the open is not drawn (clips.js, 5.18u), and the road in front keeps
      // its own level.
      // How it looks inside by what it is for (5.17n, sections.js lookFor): its lamps, walls and fittings.
      const look = lookFor(near, r.kind, sec, r.entry, (r.whole ?? r.fitted).length);
      const spec = { origin: [origin[0], origin[1], origin[2]], ends, spring: sec.spring, ringStep: 25, collar: 0,
        ceiling: sec.ceiling ?? 0, collarDepth: [0, 0], shell: [0, 0], wingTop: [0, 0],
        overhead: look.overhead, fanStep: look.fanStep, gauge: look.gauge ?? 0, stairs: look.stairs };
      // Luminaires' housings where the lamps hang in the vault or under the ceiling, a handrail along a railway's
      // walkways (5.17p, his words on 5.17o: "more detailed tunnels").
      const lampPlace = lampAt(sec, look.lamps.place);
      if (look.lamps.place === 'vault') Object.assign(spec, { lampStep: look.lamps.step, lampA: lampPlace[0], lampH: lampPlace[1], lampSize: look.lamps.size });
      // Its ventilation ceiling from well inside its portals (5.18x's fix: the mouth is the open arch).
      const ceiling = sec.ceiling ? ceilingSpan(f, near.length, spec.lampStep ?? 0) : null;
      if (ceiling) [spec.ceilFrom, spec.ceilTo] = ceiling;
      if (look.look === LOOK.RAIL && sec.kerb > 0 && sec.walkway > 0) spec.handrail = sec.kerb + 1.0;
      // A railway's tracks stay a sleeper's half and more in from its kerbs (5.17q: tunnel.c TRACK_EDGE), and its
      // walkways give way where the bore is stretched for a line beside it (tunnel.c walkway_at; sections.js
      // outlineAt gives the cut the same), down along a bored tube's circle (5.18m, wallRound), the floor then reaching
      // its walls (`half`: a bored tube's circle, 5.18x; mesh.js boreWide stretches it the same).
      if (look.look === LOOK.RAIL) {
        Object.assign(spec, { floorHalf: sec.low.inner ?? sec.low.half, half: sec.low.full ?? sec.low.half, kerb: sec.walkway > 0 ? sec.kerb : 0, wallY: wallRound(sec) });
      }
      // Its tracks on a ballast bed as high as the open track's, so that runs straight in (5.18c: tunnel.c bedTop).
      if (look.look === LOOK.RAIL) spec.bedTop = this.trackBed;
      // The room it takes, cut out of the terrain and of what is built (cuts.js): from its points before they go to
      // the decode thread; where the ground is far over its vault, nothing can reach into it.
      const coverAt = r.fit.floor ? coverAlong(r.fit.floor) : null;
      const ways = ends.map((type, i) => ({ type, rise: f[i]?.rise ?? 0, deck: f[i]?.deck === true, open: f[i]?.open ?? 0 }));
      const cut = boreCut(mp, sec, ways, coverAt, look.look === LOOK.FOOT);
      // (The headroom it needs: ground lying gently over it that high over its floor stays as its roof, terrain.wgsl.)
      cut.clear = clearanceFor(near, r.kind);
      // A railway's approach out of each of its portals (cuts.js apronPoints, addAprons): the ground near its floor
      // there is the tracks' bed, drawn as the floor is (the photo showed the real portal's shadow and walls there, a
      // dark pit in front of the Ceneri tube by Giubiasco over level ground, his "terrain messing things up"); nothing is
      // cut. About the bore's middle at the portal, as wide as the bore at its widest and more (the Ceneri tube's: 24 m).
      // (A railway's only, 5.17t: out of a road tunnel the photo shows the road and its markings up to the portal,
      // and 5.17s's apron there was 20 m of plain asphalt.)
      const aprons = [];
      for (let e = 0; e < 2; e++) {
        const fe = f[e], end = near.ends[e];
        if (!fe || end.type !== TUBE_END.PORTAL || near.family !== 2 || !Number.isFinite(end.dirX) || !Number.isFinite(end.dirY)) continue;
        const at = e ? near.length : 0, q = (e ? mp.count - 1 : 0) * POINT_DOUBLES;
        aprons.push(apronPoints(end, e === 0, r.floorAt(at), fe.rise ?? 0, at, mp.points[q + 7], mp.points[q + 8]));
      }
      addAprons(cut, aprons, sec);
      // A road tunnel starts where its hillside does: the ground in front of that stays, as its road (cuts.js addFronts,
      // clips.js frontOf).
      const road = look.look === LOOK.ROAD;
      if (road) addFronts(cut, near.ends.map((end, i) => (end.type === TUBE_END.PORTAL && f[i] ? { ways: look.ways, length: near.length } : null)));
      const sphere = meshSphere(mp, sec, r.fit.collarWidth ?? COLLAR_WIDTH);
      // The box round it (the bodies' questions start with it) and the copy of the tube as placed that the render
      // thread keeps for them (placed.js), made with the floor the mesh is made with.
      const box = meshBox(near.points);
      const copy = placedCopy(r, box, this.#portalState(r), ceiling, road);
      const points = mp.points, profile = Float32Array.from(sec.points);
      const m = await this.client.run('tunnel-mesh', { spec, points, profile }, { cls: VIEW, cost: 1, transfer: [points.buffer, profile.buffer] });
      if (this.records.get(near.key) !== r || r.sig !== sig) return;
      const lamps = look.lamps;
      const mesh = {
        id: ++this.meshIds, record: r, box, origin, originLonLat: [o.lon, o.lat], zoom, mercOrigin: [o.mx, o.my],
        // Round every point of it (5.17d's was round its middle point, half its length: a bent tube's or one whose
        // points crowd round a bend left part of it out, and it went at some angles).
        center: sphere.center, radius: sphere.radius,
        indexCount: m.indexCount, bytes: m.vertexCount * m.stride + m.indexCount * 4,
        lampStep: lamps.step, lamp: lampAt(sec, lamps.place), lampColour: lamps.colour, lampSize: lamps.size,
        // Lamps on a ceiling slab stay at its height however wide the bore (the shader lifts only those over spring).
        look: look.look, flags: look.flags, ways: look.ways, wall: look.wall, spring: sec.ceiling ? 1000 : sec.spring,
        // The floor between the walkways and their height (one line's: the shader stretches it with the bore), the
        // ventilation ceiling's height (its exhaust openings), its vault's crown (one line's: what hangs in the vault
        // goes with it at a portal, tunnel.wgsl tOverGround).
        inner: sec.low?.inner ?? sec.half, kerb: sec.kerb > 0 && sec.walkway > 0 ? sec.kerb : 0, ceiling: sec.ceiling ?? 0,
        crown: sec.height,
        // The daylight falls in at each mouth, or where a passage's stairs run in under the ground.
        portals: copy.roofed,
        inside: false,
        cut,
      };
      // Drawn once the render thread has its buffers (made there in a frame's upload slice: view.js).
      await this.sink.mesh(mesh, m, copy);
      if (this.records.get(near.key) !== r || r.sig !== sig) { this.sink.unused(mesh); return; }
      this.#setMesh(r, mesh);
      r.failed = 0;
      this.stats.meshMs = performance.now() - t0;
      // Nothing it waits for any more: its whole tunnel, its portals' ground and its mesh are in (and nothing changed
      // while it was made: #advance).
      r.settled = r.sig === sig && !r.behind;
    } catch (err) {
      if (err.name !== 'AbortError') {
        r.failed++;
        this.stats.failed++;
        console.warn(`[tunnels] mesh ${near.kind} ${near.length.toFixed(0)} m: ${err.message}`);
        if (r.failed < MESH_TRIES) { r.meshWanted = true; r.meshAgainAt = performance.now() + MESH_AGAIN_MS * r.failed; }
        else r.settled = !r.behind;
      } else {
        r.sig = '';
      }
    } finally {
      r.meshBusy = false;
    }
  }

  #setMesh(r, mesh) {
    if (r.mesh) this.#freeMesh(r.mesh);
    r.mesh = mesh;
    r.box = mesh.box;
    this.gpuBytes += mesh.bytes;
    // What it takes the place of goes now, once none of the others taking it is still on its way (5.17w: not what its
    // box overlaps).
    const b = r.box;
    this.retiring = this.retiring.filter((q) => {
      const over = (q.successors ?? []).includes(r) && !q.successors.some(onItsWay);
      // (How many 5.17v's rule dropped here before their own took their place: the probe's.)
      const c = q.box, boxes = q.tube.family === r.tube.family && c[0] <= b[2] && b[0] <= c[2] && c[1] <= b[3] && b[1] <= c[3];
      if (boxes && !over && !q.spared) { q.spared = true; this.stats.spared = (this.stats.spared ?? 0) + 1; }
      if (over) this.#drop(q);
      return !over;
    });
    this.#lists();
  }

  /* (Its buffers go on the render thread once the lists no longer hold it: view.js.) */
  #freeMesh(mesh) {
    this.gpuBytes -= mesh.bytes;
  }

  /* Per end of a record's tube, what the portals' checks need (portal-checks.js): the portal's key (or a passage's top's),
   * how far its floor follows the ground as drawn and how often it has; null where neither. */
  #portalState(r) {
    return r.fitted.ends.map((e) => {
      if (e.type !== TUBE_END.PORTAL && e.type !== TUBE_END.TOP) return null;
      const key = portalKey(e, r.given.family);
      return { key, lift: this.lifts.get(key) ?? 0, tries: this.liftTries.get(key) ?? 0 };
    });
  }

  #drop(r) {
    if (r.mesh) { this.#freeMesh(r.mesh); r.mesh = null; }
    r.dropped = true;
    this.#leave(r);
    this.#lists();
  }

  /* Record r's tube is there no more, or not built: the tubes that dipped under it come back up; those opening into it keep
   * their own floors, or meet another's there. */
  #leave(r) {
    for (const q of this.records.values()) {
      if (q === r) continue;
      if (q.dips?.has(r)) this.#setDip(q, r, null);
      const lost = [...q.joins ?? []].filter(([, j]) => j.into === r);
      for (const [e] of lost) this.#setJoin(q, e, null);
      if (lost.length) this.#joins(q);
    }
  }

  #clear() {
    const all = [...this.records.values(), ...this.retiring];
    this.records.clear();
    this.retiring = [];
    for (const r of all) this.#drop(r);
    this.#lists();
  }

  /* What the pass draws, what the terrain and what is built are cut along, and where the portals are: from every
   * placed tube. */
  #lists() {
    const earth = [];
    this.meshes = [];
    this.portals = [];
    for (const r of [...this.records.values(), ...this.retiring]) {
      if (r.dropped && !r.retireBy) continue;
      if (!r.mesh) continue;
      this.meshes.push(r.mesh);
      const near = r.tube;
      // (Over a passage with no portal, 5.22c.)
      if (r.fit?.fill) earth.push({ lon: r.fit.fill[0].points[0], lat: r.fit.fill[0].points[1], side: near.size.half + widestExtra(near.points), fill: r.fit.fill, earth: true });
      for (let e = 0; e < 2; e++) {
        // Its mouth, and the portal as mapped that one is of.
        const end = near.ends[e], portal = r.fitted.ends[e], f = r.fit?.ends[e];
        if (end.type !== TUBE_END.PORTAL || !f) continue;
        const s = e ? near.length : 0, floor = r.floorAt(s), grade = (r.floorAt(e ? s - 10 : 10) - floor) / 10;
        // The terrain's opening (fit.js `opening`, passes/terrain.js: 5.17d's portal openings), from the tube's mouth in.
        const q = f.opening, w = q.outline, mouth = f.outline.half + Math.abs(f.offset);
        const reachOpen = q.depth + w.half + Math.abs(q.offset) + 0.5 * Math.abs(q.bend) * q.depth * q.depth + 2;
        // The way out of it kept clear (vector/portals.js clearWay, 5.22c).
        const clear = !f.front ? [] : clearWay({ way: f.way, height: floor, rise: f.rise, outX: end.dirX, outY: end.dirY, side: f.outline.half }, f.front.way, f.front.ground,
          { half: f.outline.half, offset: -f.offset, own: f.deck || r.kind?.shape ? (r.kind?.width ?? OWN_WIDE) / 2 : 0 }, [...this.#roofsBy(end, clearReach(mouth)), ...f.front.beds]);
        this.portals.push({
          lon: end.lon, lat: end.lat, h: floor,
          // Into the tunnel (against the end's outward way); out of it the floor rises as its approach does.
          dirX: -end.dirX, dirY: -end.dirY, rise: f.rise, grade,
          // The opening: the bore's middle right of the way in and how it bends on in; its outline (sections.js
          // outlineAt: a rectangle to `spring`, the arch's ellipse over it); to `depth` in.
          offset: q.offset, bend: q.bend,
          half: w.half, spring: w.top, crown: w.crown, archY: w.archY, archA: w.archA, archH: w.archH, depth: q.depth,
          // The headroom its tube needs (5.18u: ground lying gently over the opening that high over the floor stays as
          // the tube's roof, terrain.wgsl inPortal).
          clear: clearanceFor(near, r.kind),
          // The tube's half-width at its mouth (to its farther wall from the line its roads run out of it on).
          mouth,
          // How far round it the opening reaches (the tiles it opens), and the tiles drawn from both sides (seen from
          // inside the tunnel, the ground round the way out is met from beneath: terrain.wgsl fsPortal).
          open: reachOpen,
          reach: Math.max(PORTAL_REACH + mouth, reachOpen),
          ecef: geodeticToEcef(end.lon, end.lat, floor),
          // The portal as mapped and the way out there; whether its tube is made of implied runs; metres its mouth lies
          // out of it (where its floor meets the ground, 5.18u, or past a way crossing over it, 5.18n) and the bore's
          // middle from there to the mouth (mouths.js); those ways to hold over its top (fit.js crossingsOver).
          portal: [portal.lon, portal.lat, portal.dirX, portal.dirY], implied: Boolean(r.given.implied), out: f.out, way: f.way, over: f.over ?? null,
          // Its walls' half-width about the bore's middle, and a short tube's ground filled in over it (fit.js fillOver;
          // 5.18o), with the way out of it kept clear.
          side: f.outline.half, fill: clear.length ? [...(f.fill ?? []), ...clear] : f.fill ?? null,
        });
      }
    }
    this.stats.meshes = this.meshes.length;
    let skipped = 0;
    for (const r of this.records.values()) if (r.skipped) skipped++;
    this.stats.skipped = skipped;
    // The terrain and what is built are cut away along every tube drawn (passes/terrain.js and buildings.js ask
    // again when this changes).
    this.cuts = this.meshes.map((m) => m.cut).filter(Boolean);
    this.cutVersion++;
    // Where tubes run into each other (5.17m: cuts.js boreMeets), each mesh's pieces of the others (meetsOf).
    this.meets = boreMeets(this.cuts);
    for (const m of this.meshes) { m.cutIndex = m.cut ? this.cuts.indexOf(m.cut) : -1; m.meet = null; }
    this.stats.meets = this.meets.reduce((n, list) => n + list.length, 0) / 2;
    // Each portal, for the roads running into it (vector/portals.js): told to the road tiles when it changes. Its place
    // as mapped, the way out there and whether it is an implied run's (which roads run out of it), its tube from there to
    // its mouth (their metres in it), its floor at the mouth, that floor's rise and the way out there (the way out of it
    // pinned to the floor at its mouth, 5.18v), the ways crossing over it to hold over its top (5.18n), its walls'
    // half-width, the ground filled in over a short tube (5.18o) and the way out of it kept clear (5.22c).
    const floors = this.portals.map((q) => ({
      lon: q.portal[0], lat: q.portal[1], mapX: q.portal[2], mapY: q.portal[3], implied: q.implied, way: q.way, height: q.h,
      rise: q.rise, outX: -q.dirX, outY: -q.dirY, over: q.over, side: q.side, fill: q.fill,
    })).concat(earth);
    const sig = floors.map(floorKey).join('|');
    const changed = sig !== this.floorSig;
    this.floorSig = sig;
    // Which tube each opens into, and where (daylight.js: light passes there).
    const joints = [];
    for (const r of [...this.records.values(), ...this.retiring]) {
      for (const [e, j] of r.joins ?? []) if (r.mesh && j.into.mesh) joints.push([r.mesh.id, e, j.into.mesh.id, j.s]);
    }
    // To the render thread (view.js): the meshes by id in the order drawn, the portals, the bores' meetings over the
    // cuts in that order, their joints, the floors when they changed.
    this.sink.lists({ meshes: this.meshes.map((m) => m.id), portals: this.portals, meets: this.meets, joints, floors: changed ? floors : null,
      stats: this.stats, bytes: this.gpuBytes });
  }

  get bytes() { return this.gpuBytes; }

  /**
   * The railway tubes' lines within `within` metres of a point (5.18g, the console's swissgpu.lines): per tube, each
   * point there of the line it is built along (line.js), with the tracks' offsets right of it (the spine's own 0 first;
   * NaN where one does not run). And per point the bore's middle right of the line and how much wider than one line it is
   * (its half-width over the section's: where tunnel.c tracks_at keeps the tracks off the kerbs); per tube its section's
   * half-widths.
   * @returns [{ key, length, ends, half, floorHalf, samples: [[s, lon, lat, middle, wide, ...offsets]] }]
   */
  linesNear(lon, lat, within) {
    const out = [], mLon = 111320 * Math.cos((lat * Math.PI) / 180);
    for (const r of this.records.values()) {
      const t = r.tube;
      if (t.family !== 2 || !t.lines) continue;
      const half = r.section?.half ?? 2.5, p = t.points, L = t.lines;
      const samples = [];
      for (let k = 0, i = 0; k < p.length; k += TUBE_POINT, i++) {
        if (Math.hypot((p[k] - lon) * mLon, (p[k + 1] - lat) * 111132) > within) continue;
        const row = [Math.round(p[k + 2] * 10) / 10, p[k], p[k + 1], Math.round(p[k + 3] * 100) / 100,
          Math.round(boreWide(half, p[k + 4], r.section?.low ?? null) * 1000) / 1000];
        const n = L[i * LINE_FLOATS];
        for (let j = 0; j < Math.min(n, LINE_MOST); j++) row.push(Math.round(L[i * LINE_FLOATS + 1 + j] * 100) / 100);
        samples.push(row);
      }
      if (samples.length) {
        out.push({ key: t.key, length: Math.round(t.length), ends: t.ends.map((e) => [e.type, e.lon, e.lat]), half,
          floorHalf: r.section?.low?.inner ?? r.section?.low?.half ?? null, samples });
      }
    }
    return out;
  }

  /**
   * The tubes for the probe, as plain data (render.js adds what only it knows: the bore the camera is in, what is
   * drawn, the portals' ground as drawn and their checks: view.js report).
   */
  report() {
    const r2 = (v) => Math.round(v * 100) / 100;
    const tubes = [...this.records.values()].map((r) => ({
      kind: r.tube.kind, use: r.known ? r.kind?.id ?? null : null, width: r.known ? r.kind?.width ?? null : null,
      family: r.tube.family, length: Math.round(r.tube.length), tracks: r.tube.tracks,
      ends: r.tube.ends.map((e) => ({ type: e.type, lon: e.lon, lat: e.lat, dirX: e.dirX, dirY: e.dirY })),
      whole: r.whole && r.whole !== r.given ? { key: r.whole.key, length: Math.round(r.whole.length), ends: r.whole.ends.map((e) => ({ type: e.type, lon: e.lon, lat: e.lat })) } : null,
      traced: r.traced, unplaced: Boolean(r.unplaced), entry: r.entry?.name ?? null,
      joinSeen: r.tube.ends.map((e, i) => (e.type === TUBE_END.JOIN ? this.joinSeen(r, i) : null)),
      section: r.section ? { half: r.section.half, spring: r.section.spring, height: r.section.height, points: r.section.count, box: !r.section.arch } : null,
      // How it meets the ground (fit.js): no room for it, its cover, per portal its face and how far out of the portal as
      // mapped its mouth lies (mouths.js; under earth laid to its front, its slope, or the way that earth would bury), the
      // plane its lining ends on, and how its floor was kept under the ground (how far it dipped under the line between
      // its portals, and how much of it still stands out of the ground past its mouths).
      skipped: r.skipped, cover: Number.isFinite(r.fit?.cover) ? r.fit.cover : null,
      fit: r.fit?.ends.map((f) => f && { face: f.face, open: f.open, out: f.out, over: f.over, slope: f.slope ?? null, blocked: f.blocked ?? null,
        bevel: f.bevel ?? null,
        fill: f.fill?.map((l) => ({ points: l.points.length / 5, from: l.points[3], to: l.points[l.points.length - 2], height: l.points[2], mouth: l.mouth })) ?? null }) ?? null,
      key: r.tube.key, layer: r.tube.layer, implied: Boolean(r.tube.implied),
      // Where it dips under a tube it crosses (#crossings): with which, where along it, how deep.
      dips: r.dips ? [...r.dips.entries()].map(([q, d]) => ({ with: q.tube.key, s: Math.round(d.s), depth: r2(d.depth) })) : [],
      // Its ends opening into another tube, and the floor they meet there (#joins, 5.17m); its fitted floor at its
      // ends, before that.
      joins: r.joins ? [...r.joins.entries()].map(([e, j]) => ({ end: e, with: j.into.tube.key, floor: r2(j.floor) })) : [],
      fitFloor: r.fitFloor ? [r.fitFloor(0), r.fitFloor(r.tube.length)].map(r2) : null,
      // Metres each portal's floor followed the road in front of it as drawn (portal-checks.js align).
      lifts: r.fitted.ends.map((e) => r2(this.liftAt(e, r.given.family))),
      // How each portal's floor was found (portalGround).
      portalGround: r.fitted.ends.map((e) => (e.type === TUBE_END.PORTAL ? this.portalGround(e, r.given.family) : null)),
      collarWidth: r.fit?.collarWidth ?? null,
      dipped: r.fit?.floor?.dipped ?? 0, out: r.fit?.floor?.out ?? 0,
      floor: r.floorAt ? [r.floorAt(0), r.floorAt(r.tube.length)] : null,
      // Its floor along it (kept under the ground: fit.js), [s, height] (floorSamples).
      profile: r.floorAt ? floorSamples(r) : null,
      // Its line, [lon, lat, s] at most every 25 m and 60 of them (5.17n: the live checks place cameras along it).
      line: lineSamples(r.tube),
      // A railway's steepest grade and its limit (5.18h, junctions.js gradeLimit): over it, flagged.
      // (Not of one left undrawn: its floor is none.)
      grade: r.tube.family === 2 && r.floorAt && !r.skipped ? gradeOf(r) : null,
      net: r.netSig || null,
      places: r.tube.tracks > 1 || (r.tube.lines && r.tube.lines[0] > 1) ? placesOf(r.tube) : null,
      mesh: r.mesh ? { id: r.mesh.id, triangles: r.mesh.indexCount / 3, bytes: r.mesh.bytes, radius: Math.round(r.mesh.radius),
        look: r.mesh.look, flags: r.mesh.flags, aprons: r.mesh.cut?.aprons?.length ?? 0 } : null,
      // The tubes running into it (5.17m: meets), by key, and how many of their pieces reach into it.
      meets: r.mesh && r.mesh.cutIndex >= 0 ? (this.meets[r.mesh.cutIndex] ?? []).map(({ other, pieces }) => ({
        with: this.meshes.find((m) => m.cutIndex === other)?.record.tube.key ?? null, pieces: pieces.length })) : [],
    }));
    return {
      ...this.stats, enabled: this.enabled, bytes: this.gpuBytes, tubes, netFloors: this.netFloors.size,
      handovers: this.#handovers(),
      // The whole tunnels traced (#runTrace), which tubes take as theirs (offWhole).
      wholes: this.wholes.map((w) => ({ key: w.key, length: Math.round(w.length), ends: w.ends.map((e) => [e.type, Math.round(e.lat * 1e5) / 1e5, Math.round(e.lon * 1e5) / 1e5]) })),
      // The tubes gone but still drawn until one taking their place is (retiring).
      retiring: this.retiring.map((r) => ({ key: r.tube.key, length: Math.round(r.tube.length), mesh: Boolean(r.mesh),
        successors: (r.successors ?? []).map((q) => ({ key: q.tube.key, length: Math.round(q.tube.length), mesh: Boolean(q.mesh), settled: Boolean(q.settled) })) })),
    };
  }
}

/** A mesh's fields the render thread draws it with (view.js; passes/tunnels.js), sent with its buffers. */
export const MESH_FIELDS = ['id', 'origin', 'originLonLat', 'zoom', 'mercOrigin', 'center', 'radius', 'indexCount', 'bytes', 'lampStep', 'lamp',
  'lampColour', 'lampSize', 'look', 'flags', 'ways', 'wall', 'spring', 'inner', 'kerb', 'ceiling', 'crown', 'portals', 'cut'];

/* A tube's floor along it for the probe: [s, height] every 2 m of a short one, else at most every 10 m (41 at most), its
 * ends among them. */
function floorSamples(r) {
  const L = r.tube.length, step = L <= SHORT ? 2 : Math.max(10, L / 40), out = [];
  for (let s = 0; s < L; s += step) out.push([Math.round(s * 10) / 10, Math.round(r.floorAt(s) * 100) / 100]);
  out.push([Math.round(L * 10) / 10, Math.round(r.floorAt(L) * 100) / 100]);
  return out;
}

/* A tube's line for the probe: [lon, lat, s] at most every 25 m (60 at most), its ends among them. */
function lineSamples(tube) {
  const p = tube.points, n = p.length / TUBE_POINT, step = Math.max(25, tube.length / 60), out = [];
  let next = 0;
  for (let k = 0; k < n; k++) {
    const s = p[k * TUBE_POINT + 2];
    if (s < next && k < n - 1) continue;
    out.push([Math.round(p[k * TUBE_POINT] * 1e6) / 1e6, Math.round(p[k * TUBE_POINT + 1] * 1e6) / 1e6, Math.round(s * 10) / 10]);
    next = s + step;
  }
  return out;
}

/* (5.17t) Where a tube's lines beside its own run (groups.js `lines`, 7 floats a sample: how many, the spine's 0, then
 * each place's offset, NaN where it does not run): per place, its first and last metres along, its nearest to the
 * spine and its offset every 50 m or so (at most 24), for the probe. */
function placesOf(tube) {
  const L = tube.lines, p = tube.points;
  if (!L) return null;
  const n = Math.min(p.length / TUBE_POINT, L.length / 7), out = [];
  for (let i = 0; i < 5; i++) {
    let first = -1, last = -1, least = Infinity;
    const at = [];
    const step = Math.max(50, tube.length / 24);
    let next = 0;
    for (let k = 0; k < n; k++) {
      const v = L[k * 7 + 2 + i], sk = p[k * TUBE_POINT + 2];
      if (Number.isNaN(v)) continue;
      if (first < 0) first = sk;
      last = sk;
      least = Math.min(least, Math.abs(v));
      if (sk >= next) { at.push([Math.round(sk), Math.round(v * 10) / 10]); next = sk + step; }
    }
    if (first >= 0) out.push({ from: Math.round(first), to: Math.round(last), least: Math.round(least * 10) / 10, at });
  }
  return out;
}

/* A railway tube's steepest grade over its length and its limit (the probe, 5.18h); one whose portal's floor waits for
 * its bridge's deck is provisional, not over. */
function gradeOf(r) {
  const most = steepest(r.floorAt, r.tube.length), limit = gradeLimit(r.kind, r.entry);
  return { steepest: Math.round(most * 10000) / 100, limit: Number.isFinite(limit) ? limit * 100 : null,
    over: !r.provisional && most > limit + 1e-4, provisional: r.provisional };
}

/* A near tube's end as its mesh finishes it. */
function meshEnd(e) {
  switch (e.type) {
    case TUBE_END.PORTAL: return MESH_END.PORTAL;
    case TUBE_END.OPEN: return MESH_END.DARK;
    case TUBE_END.CLOSED: return MESH_END.WALL;
    case TUBE_END.TOP: return MESH_END.TOP;
    default: return MESH_END.JOIN;
  }
}

/* Where a family's lamps go on a cross-section: in the vault a little right of the middle, or on the right wall a
 * metre up; the point of the loop there. */
function lampAt(sec, place) {
  const p = sec.points, n = sec.count;
  let best = null;
  if (place === 'vault' && sec.ceiling) return [0.4 * sec.half, sec.ceiling - 0.05];
  // A railway's emergency lights under the handrail along its walkway (TSI SRT: as low as possible over it).
  if (place === 'rail') place = 'wall', sec = { ...sec, lampUp: (sec.kerb > 0 && sec.walkway > 0 ? sec.kerb : 0) + 0.85 };
  if (place === 'vault') {
    // The loop's highest point at 0.4 of the half-width to the right.
    const a = 0.4 * sec.half;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n, a0 = p[i * 4], a1 = p[j * 4], h0 = p[i * 4 + 1], h1 = p[j * 4 + 1];
      if ((a0 - a) * (a1 - a) > 0 || a0 === a1) continue;
      const h = h0 + ((h1 - h0) * (a - a0)) / (a1 - a0);
      if (!best || h > best[1]) best = [a, h - 0.05];
    }
  } else {
    // The loop's rightmost point a metre up (a railway's under its handrail).
    const h = sec.lampUp ?? 1.0;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n, a0 = p[i * 4], a1 = p[j * 4], h0 = p[i * 4 + 1], h1 = p[j * 4 + 1];
      if ((h0 - h) * (h1 - h) > 0 || h0 === h1) continue;
      const a = a0 + ((a1 - a0) * (h - h0)) / (h1 - h0);
      if (!best || a > best[0]) best = [a - 0.05, h];
    }
  }
  return best ?? [0, sec.height - 0.3];
}

/* The ground over a fitted tube's vault along it (fit.js floor: its samples' ground, floor and vault): s => metres
 * (NaN where not known), linear between the samples. */
function coverAlong(floor) {
  const n = floor.ss.length, cover = new Float64Array(n);
  for (let i = 0; i < n; i++) cover[i] = floor.gs[i] - floor.zs[i] - floor.crowns[i];
  return (s) => {
    if (!n) return NaN;
    let lo = 0, hi = n - 1;
    if (s <= floor.ss[0]) return cover[0];
    if (s >= floor.ss[hi]) return cover[hi];
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (floor.ss[mid] <= s) lo = mid; else hi = mid; }
    const f = (s - floor.ss[lo]) / Math.max(1e-9, floor.ss[hi] - floor.ss[lo]);
    // (Where either sample is not known, neither is the cover between.)
    return cover[lo] + (cover[hi] - cover[lo]) * f;
  };
}

/* A sphere round a mesh (earth-centred metres): round all of its points, as far again as its section reaches round
 * one (its width, its height, the collar's concrete) and a little more. */
function meshSphere(mp, sec, collar) {
  const p = mp.points, n = mp.count, pts = [];
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  let widest = 1, offset = 0;
  for (let k = 0; k < n; k++) {
    const o = k * POINT_DOUBLES, e = geodeticToEcef(p[o], p[o + 1], p[o + 2]);
    pts.push(e);
    for (let j = 0; j < 3; j++) { lo[j] = Math.min(lo[j], e[j]); hi[j] = Math.max(hi[j], e[j]); }
    widest = Math.max(widest, p[o + 8]);
    offset = Math.max(offset, Math.abs(p[o + 7]));
  }
  const center = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2];
  let radius = 0;
  for (const e of pts) radius = Math.max(radius, Math.hypot(e[0] - center[0], e[1] - center[1], e[2] - center[2]));
  const reach = Math.hypot(sec.half * widest + offset, sec.height * vaultUp(widest)) + collar + 2;
  return { center, radius: radius + reach };
}

/* A tube line's box: [west, south, east, north]. */
function lineBox(p) {
  let w = Infinity, so = Infinity, e = -Infinity, no = -Infinity;
  for (let o = 0; o < p.length; o += TUBE_POINT) {
    if (p[o] < w) w = p[o];
    if (p[o] > e) e = p[o];
    if (p[o + 1] < so) so = p[o + 1];
    if (p[o + 1] > no) no = p[o + 1];
  }
  return [w, so, e, no];
}

/* A record's tube's as the runs made it, worked out once. */
function boxOf(r) {
  return (r.lineBox ??= lineBox(r.given.points));
}

/* Whether a tube made again is the one there was: its line, how wide its bore is along it, the ways in it, to a centimetre
 * (5.22c. By its length and its kind alone up to 5.22b: one that a footpath came to run in, its tile or its network being
 * decided later, was built without, or not, by which came first: by Lugano's motorway, 4.0 m high or 6.1). */
function sameTube(a, b) {
  const same = (p, q, near) => p?.length === q?.length && (p ?? []).every((v, i) => Object.is(v, q[i]) || Math.abs(v - q[i]) <= near(i));
  return a.kind === b.kind && a.sig === b.sig && a.kinds?.length === b.kinds?.length && a.ends.every((e, i) => e.type === b.ends[i].type) &&
    same(a.points, b.points, (i) => (i % TUBE_POINT < 2 ? 1e-7 : 0.01)) && same(a.lines, b.lines, () => 0.01);
}

/* The name of the tubes a tube's ends may open into (groups.js `web`), or null: any whose bore they lie in, where one of its
 * ends is on no other's line. */
function webOf(tube) {
  return tube.ends.every((end) => end.type !== TUBE_END.JOIN || end.joins) ? tube.web ?? null : null;
}

/* A record's tube's ends, and its whole tunnel's where that is more than it. */
function endsOf(r) {
  return r.whole && r.whole !== r.given ? [...r.given.ends, ...r.whole.ends] : r.given.ends;
}

/* The ends of record q's tube where record r's opens into it, `s` metres along it: those that open into another no farther on
 * than r's walls reach, one joint of ends then, none of them going on past it. (Any within 15 m up to 5.22b2: a path into the
 * side of another 9 m before that one's end took the floor of its end, or not, by which was placed first.) */
function endsAt(q, s, r) {
  const reach = (r.section ?? r.rule).half + JOIN_NEAR;
  return [0, 1].filter((e) => q.tube.ends[e].type === TUBE_END.JOIN && Math.abs((e ? q.tube.length : 0) - s) <= reach);
}

/* The JOIN end of a near tube that is its whole tunnel's end `we`: the nearest within JOIN_MATCH of it, or null. (The first
 * within that up to 5.22b2: a tube shorter than that had what its first end opens into at both.) */
function joinBy({ ends }, we) {
  const near = ends.filter((n) => n.type === TUBE_END.JOIN && distance(n, we) < JOIN_MATCH);
  return near.length > 1 && distance(near[1], we) < distance(near[0], we) ? near[1] : near[0] ?? null;
}

/* Where a tube lies along its whole tunnel: metres along that of its first point, and which way it runs. */
function alongWhole(tube, whole) {
  if (whole === tube) return { s0: 0, sign: 1 };
  const p = tube.points, last = p.length - TUBE_POINT, a = placeOn(whole, p[0], p[1]), b = placeOn(whole, p[last], p[last + 1]);
  return { s0: a.s, sign: b.s >= a.s ? 1 : -1 };
}

/* Whether a record's whole tunnel is still looked for (its trace neither in nor failed once). */
function stillTraced(q) {
  return !q.entry && !q.whole && !q.traced && !q.traceFails && q.given.ends.some((e) => e.type === TUBE_END.OPEN);
}

/* Whether a record's tube is a walk tunnel, as far as is known. */
function isWalked(r) {
  return WALKS.has(r.kind?.id);
}

/* The network a record's tube is of (#networks): the railways' or the roads' for cars (its family), or the walking ways'
 * (WALKED); 0: one not known yet to be either, or of a passage whose floors are its own (passage-set.js). */
const WALKED = -1;
function netOf(r) {
  return !r.known || r.given.floors ? 0 : isWalked(r) ? WALKED : r.tube.family;
}

/* Whether a joint is one into the side of another tube, which goes on through there at its own level (or none is known, or it
 * is one of ends: #joins). */
function isSide(join) {
  return Boolean(join) && !join.shared;
}

/* A record's fitted floor with its JOIN ends eased to the floors of the tubes they open into (#joins): over JOIN_EASE from
 * each, or as far as its kind takes for that much (its length at most), a cosine ease of the difference at that end; between
 * two ends that near each other from the one's difference to the other's. (Over half its length each up to 5.22b2: 8 m of road
 * between two tubes of Zurich's motorway humped up 3 m in its middle.) */
function withJoins(r) {
  const base = r.fitFloor, joins = r.joins ? [...r.joins.entries()] : [];
  if (!joins.length) return base;
  const L = r.tube.length, grade = r.kind?.grade || CROSS_GRADE;
  const eases = joins.map(([e, j]) => {
    const by = j.floor - base(e ? L : 0);
    return { e, by, w: Math.max(1, Math.min(L, Math.max(JOIN_EASE, (Math.PI * Math.abs(by)) / (2 * grade)))) };
  });
  return (s) => {
    let h = base(s);
    for (const { e, by, w } of eases) {
      const d = e ? L - s : s;
      if (d < w) h += by * 0.5 * (1 + Math.cos((Math.PI * Math.max(0, d)) / w));
    }
    return h;
  };
}

/* Metres a record's floor lies lower `s` metres along its tube for the tubes it dips under (#crossings): each a smooth
 * (cosine) dip `depth` deep at `s`, `w` metres to either side, but no farther than to where it opens into the side of
 * another. */
function dipAt({ dips, joins, tube: { length } }, s) {
  let under = 0;
  for (const d of dips?.values() ?? []) {
    const e = s < d.s ? 0 : 1, w = isSide(joins?.get(e)) ? Math.min(d.w, e ? length - d.s : d.s) : d.w, t = Math.abs(s - d.s) / w;
    if (t < 1) under = Math.max(under, d.depth * 0.5 * (1 + Math.cos(Math.PI * t)));
  }
  return under;
}

/* A record's floor as it is built: fitted, its joints eased in, with its dips. */
function builtFloor(r) {
  const base = withJoins(r), own = { tube: r.tube, joins: r.joins && new Map(r.joins), dips: r.dips && new Map(r.dips) };
  return own.dips?.size ? (s) => base(s) - dipAt(own, s) : base;
}

/* Metres a walkway, `half` wide to either side, runs from its tube's end e until all its width is out of the room of record
 * q's, LANDING_MOST at most. */
function inRoomOf(q, tube, e, half) {
  const { lat, dirX, dirY } = tube.ends[e], m = 111320 * Math.cos((lat * Math.PI) / 180), at = {};
  const inside = (lon, y) => {
    placeOn(q.tube, lon, y, -1, at);
    return at.off * at.off - at.across * at.across < 0.01 && Math.abs(at.across - at.middle) < q.section.half + at.extra;
  };
  let d = 0;
  for (; d < LANDING_MOST; d += 0.25) {
    const p = pointAlong(tube, e, d);
    if (!p || (d > 0 && ![-half, 0, half].some((c) => inside(p[0] + (dirY * c) / m, p[1] - (dirX * c) / 111132)))) break;
  }
  return d;
}

/* Whether `s` metres along a tube lie within JOIN_CROSS of one of its JOIN ends (#crossings). */
function byJoin(tube, s) {
  return (tube.ends[0].type === TUBE_END.JOIN && s <= JOIN_CROSS) || (tube.ends[1].type === TUBE_END.JOIN && s >= tube.length - JOIN_CROSS);
}

/* Where two tube lines cross: metres along each ({ sa, sb }), or null (the first crossing found: two tunnels cross
 * once). */
function crossingOf(pa, pb) {
  const m = 111320 * Math.cos((pa[1] * Math.PI) / 180), M = 111132;
  for (let i = 0; i + TUBE_POINT < pa.length; i += TUBE_POINT) {
    const ax = pa[i] * m, ay = pa[i + 1] * M, bx = pa[i + TUBE_POINT] * m, by = pa[i + TUBE_POINT + 1] * M;
    const minX = Math.min(ax, bx), maxX = Math.max(ax, bx), minY = Math.min(ay, by), maxY = Math.max(ay, by);
    for (let j = 0; j + TUBE_POINT < pb.length; j += TUBE_POINT) {
      const cx = pb[j] * m, cy = pb[j + 1] * M, dx = pb[j + TUBE_POINT] * m, dy = pb[j + TUBE_POINT + 1] * M;
      if (Math.max(cx, dx) < minX || Math.min(cx, dx) > maxX || Math.max(cy, dy) < minY || Math.min(cy, dy) > maxY) continue;
      const rX = bx - ax, rY = by - ay, sX = dx - cx, sY = dy - cy, den = rX * sY - rY * sX;
      if (Math.abs(den) < 1e-9) continue;
      const t = ((cx - ax) * sY - (cy - ay) * sX) / den, u = ((cx - ax) * rY - (cy - ay) * rX) / den;
      if (t < 0 || t > 1 || u < 0 || u > 1) continue;
      return { sa: pa[i + 2] + t * (pa[i + TUBE_POINT + 2] - pa[i + 2]), sb: pb[j + 2] + u * (pb[j + TUBE_POINT + 2] - pb[j + 2]) };
    }
  }
  return null;
}


/* A portal's key (its family and place, to a metre or so): what its floor is moved by is kept under it. */
function portalKey(end, family) {
  return `${family}|${end.lon.toFixed(5)}|${end.lat.toFixed(5)}`;
}

/* The key of the ground list in front of a portal (#portalFloor). */
function frontKey(end, family) {
  return `a|${portalKey(end, family)}`;
}

/* Metres between two ends (lon/lat). */
function distance(a, b) {
  const m = 111320 * Math.cos((a.lat * Math.PI) / 180);
  return Math.hypot((a.lon - b.lon) * m, (a.lat - b.lat) * 111132);
}

export { MATERIAL };

/* The box round a tube's mesh (degrees, [west, south, east, north]): its spine and 30 m round (the bodies' questions
 * start with it: placed.js TubeQuery). */
function meshBox(p) {
  let w = Infinity, so = Infinity, e = -Infinity, no = -Infinity;
  for (let k = 0; k < p.length; k += TUBE_POINT) { w = Math.min(w, p[k]); e = Math.max(e, p[k]); so = Math.min(so, p[k + 1]); no = Math.max(no, p[k + 1]); }
  const dl = 30 / (111320 * Math.cos((so * Math.PI) / 180)), dt = 30 / 111132;
  return [w - dl, so - dt, e + dl, no + dt];
}

/* The point `d` metres along a tube's spine from its end e: [lon, lat], or null. */
function pointAlong(t, e, d) {
  const p = t.points, n = p.length / TUBE_POINT;
  if (n < 2) return null;
  const s = e === 0 ? d : p[(n - 1) * TUBE_POINT + 2] - d;
  for (let k = 0; k + 1 < n; k++) {
    const a = k * TUBE_POINT, b = a + TUBE_POINT, sa = p[a + 2], sb = p[b + 2];
    if (s < sa || s > sb) continue;
    const f = sb > sa ? (s - sa) / (sb - sa) : 0;
    return [p[a] + (p[b] - p[a]) * f, p[a + 1] + (p[b + 1] - p[a + 1]) * f];
  }
  return null;
}

/* How far a tube lies off a whole tunnel's line at most, metres (Infinity: not this tunnel): its open ends and the
 * points a quarter, half and three quarters along it within MATCH of the line, its other ends within END_MATCH.
 * 5.17w: by the open ends alone, the Ceneri base tunnel's east tube, its open end moved on with the road tiles round
 * him inside it, took a tunnel whose line passed within MATCH of that end and not its portal: no floor known at
 * either end, it was never placed, and its portal closed (his words on 5.17v: "it closed the hole behind me!"). */
function offWhole(near, w) {
  const p = near.points, n = p.length / TUBE_POINT;
  let most = 0;
  for (const f of [0, 0.25, 0.5, 0.75, 1]) {
    const k = Math.round(f * (n - 1)), end = f === 0 ? near.ends[0] : f === 1 ? near.ends[1] : null;
    const off = placeOn(w, p[k * TUBE_POINT], p[k * TUBE_POINT + 1]).off;
    if (!(off <= (end && end.type !== TUBE_END.OPEN ? END_MATCH : MATCH))) return Infinity;
    most = Math.max(most, off);
  }
  return most;
}

/* Whether tube record q takes (some of) r's place (5.17w): the same family, a stretch of one on the other's line
 * (REPLACE_OFF): the same tunnel with an end moved, or split where the lines in its bore part. By Giubiasco the tube
 * from the Ceneri base tunnel's portal ran on along the east line, then, the road tiles further in loaded, along the
 * west one (groups.js: a bore's spine is its longest line), the east line beyond their parting a tube of its own; the
 * one the camera was in had no tube taking its place by its ends and middle, went, and the camera was set on the
 * hillside's surface. */
function replaces(q, r) {
  if (q === r || q.given.family !== r.given.family) return false;
  const a = boxOf(q), b = boxOf(r), dl = 0.0005;
  if (a[0] > b[2] + dl || b[0] > a[2] + dl || a[1] > b[3] + dl || b[1] > a[3] + dl) return false;
  return onLine(q.given, r.given) || onLine(r.given, q.given);
}

/* Whether any of tube b's points lies on tube a's line (REPLACE_OFF). */
function onLine(a, b) {
  const p = b.points;
  for (let k = 0; k < p.length; k += TUBE_POINT) if (placeOn(a, p[k], p[k + 1]).off <= REPLACE_OFF) return true;
  return false;
}

/* A tube still on its way to a mesh (one taking a retiring one's place): none yet, not gone, not without room (one
 * whose floor is not known yet, unplaced, may yet be: till then the one it takes the place of stands for it). */
function onItsWay(q) {
  return !q.mesh && !q.dropped && !q.skipped;
}

