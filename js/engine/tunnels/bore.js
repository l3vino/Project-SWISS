/* bore.js — a body and the tunnels, with no imports so walking, flying and the airplane (and their tests in Node) can use
 * it: what they ask of a tunnel's bore (Stage 5.18b), and whether the body is in a tunnel at all (Underground, 5.22a).
 *
 * placed.js `boreAt(lon, lat, feet)` answers for a point inside a tube: its
 * floor and the ground to stand on there (a walkway is a kerb higher), the
 * vault over the point, how far right of the bore's middle the point is and
 * which way right is, and the outline as drawn (sections.js outlineAt: walls
 * to `wallTop` `wallHalf` either side, the arch's ellipse over them).
 */

/** The bore's half-width `up` metres over its floor (its outline as drawn), 0 above it. */
export function boreHalfAt(bore, up) {
  if (up <= bore.wallTop) return bore.wallHalf;
  if (!(bore.archA > 0)) return 0;
  const y = (up - bore.archY) / bore.archH;
  return Math.abs(y) >= 1 ? 0 : bore.archA * Math.sqrt(1 - y * y);
}

/**
 * How far right of the bore's middle a body may stand (its narrowest half-width over the body's height, less its
 * radius): from `from` to `to` metres over the floor.
 */
export function boreRoom(bore, from, to, radius) {
  let half = Infinity;
  for (let i = 0; i <= 4; i++) half = Math.min(half, boreHalfAt(bore, from + ((to - from) * i) / 4));
  return half - radius;
}

/* Metres the camera may stand from where the body's last step left it: farther, it was put there since (a link, a flight to a
 * place, out of a building). */
const PUT_OFF = 0.1;
/* A body put between a tunnel's walls, under its vault and not more than placed.js BORE_DEEP under its floor (boreAt: it is
 * set on the floor) is in it. (A link made before its floor was fitted higher, a session that ended in it: at Lugano's
 * station the passage under the stairs lies 0.9 m higher since 5.22a, and the links to it set you on the square over it.)
 * It stands on the ground over the tunnel instead where that lies no more than COVERED metres over its feet and they no
 * more than NEAR_TOP metres under the vault (a passage with a thin roof, a link's height rounded). */
const COVERED = 0.5, NEAR_TOP = 1;
/* Milliseconds a body put somewhere waits at most for a tunnel still to come there (`awaits`). */
const AWAIT_MS = 12000;
/* Metres a tunnel that changed under the body may have moved off it (follow). */
const FOLLOW = 25;
const M_LAT = 111132, metresLon = (lat) => 111320 * Math.cos((lat * Math.PI) / 180);

/**
 * Whether the body is in a tunnel, kept from step to step, whichever way it moves (5.22a, his words on 5.18y: "When I fly
 * while holding down to keep myself on ground level on the rails, I fall into a tunnel if one is underneath").
 *
 * Where the feet are does not say it: the ground over a tunnel with a thin roof is nearer its vault than a step is long.
 * Up to 5.18y any bore the feet were in, or half a metre over, took the body in before the ground was asked for, and a
 * step down that long ended in it: through 1 m of ground from 60 m/s on, through 2 m at 360 m/s. So the body goes into a
 * tunnel only by its mouth (placed.js mouthOn); anywhere else the ground over it holds it. Once it is in, that tunnel keeps
 * it, pushed past its floor or its vault in a step too, and so does any other the floor there runs on into (tunnels opening
 * into each other), until it is in none: come out of a mouth onto the thin roof of one crossing in front, it stands on that.
 *
 * And it goes down into a passage open to the sky, its stairs or its ramp (5.22c), as into any hole in the ground: from their
 * top, or over an edge; not flying fast, whom the ground over it holds as if it were whole (`here`).
 *
 * One of these for the body, shared by flying, walking and the airplane (render.js `physics.underground`), so a switch
 * between them changes nothing. Each step: `here` first, `at` for any place the step may go, `put` where it ended. Heights
 * are the feet's (the wheels'), metres above the ellipsoid.
 */
export class Underground {
  /**
   * @param tunnels  what answers for the bores: boreAt, mouthOn, floorBelow, boreNear, roomAt, awaited, forget (view.js
   *                 TunnelView, placed.js TubeQuery)
   * @param now      the clock, milliseconds
   */
  constructor(tunnels, now = () => performance.now()) {
    this.tunnels = tunnels;
    this.now = now;
    this.tube = null;                          // the tunnel it is in (its tube's key), null in the open
    this.lon = this.lat = this.height = NaN;   // where the last step left the camera
    this.feet = NaN;                           // and the feet
    this.floor = 0;                            // and that tunnel's floor there
    this.undecided = true;                     // put somewhere whose ground is not known yet, or
    this.awaits = false;                       // where a tunnel may still come,
    this.waiting = false;                      // under the ground there: nothing lifts it
    this.until = Infinity;                     // when it stops waiting
    this.ground = null;                        // the ground of the step (terrain/ground.js),
    this.down = true;                          // and whether it goes down where a passage is open to the sky
    this.sample = { height: 0, gradE: 0, gradN: 0, level: 0, accurate: false };
  }

  /** Whether the body is in a tunnel. */
  get inside() {
    return this.tube !== null;
  }

  /**
   * The bore the body is in as a step begins, or null (in the open). A body put there since its last step is in the tunnel
   * whose room it is in, if any: looked at again each step until the ground there is known, or it goes off in the open.
   * Put where a tunnel is still to come, it waits for it (`awaits`): on a page just opened the ground is in seconds before
   * the tunnels are, and up to 5.18y a link into a passage, or a session that ended in one, set you on the ground over it.
   * @param down  whether it goes down in this step where a passage is open to the sky
   */
  here(camera, feet, ground, down = true) {
    this.ground = ground;
    this.down = down;
    if (!this.#came(camera)) { this.undecided = true; this.until = Infinity; this.tunnels.forget(); }
    if (this.undecided) this.#decide(camera, feet);
    const bore = this.inside ? this.tunnels.boreAt(camera.lon, camera.lat, feet, this) : null;
    this.#note(camera, feet, bore);
    return bore;
  }

  /** The bore the body would be in, gone straight from where it is to a place; null: in the open there. */
  at(lon, lat, feet) {
    const own = this.inside ? this : this.entry(lon, lat, feet);
    return own && this.tunnels.boreAt(lon, lat, feet, own);
  }

  /** Where on that move the body, in the open, comes into a tunnel: { share, floor, tube } (placed.js mouthOn), or null. */
  entry(lon, lat, feet) {
    return this.tunnels.mouthOn(this.lon, this.lat, this.feet, lon, lat, feet, this.ground, this.down);
  }

  /** The floor of a passage open to the sky there, under feet at that height (placed.js floorBelow), or null. */
  floorBelow(lon, lat, feet) {
    return this.tunnels.floorBelow(lon, lat, feet);
  }

  /** The body is where the camera is now, in `bore` (null: in the open). */
  put(camera, feet, bore) {
    // (Moved on in the open, or come into a tunnel by itself: that is where it is, whatever the ground turns out to be. Not
    // where the ground only lifted it.)
    const moved = camera.lon !== this.lon || camera.lat !== this.lat || camera.height < this.height;
    if (bore ? !this.inside : moved && !this.waiting) this.#settle();
    this.#note(camera, feet, bore);
  }

  /** The body comes into a tunnel by its mouth (entry's answer) where the camera is now, its move going on from there. */
  enter(camera, feet, { tube, floor }) {
    this.#note(camera, feet, null);
    this.tube = tube; this.floor = floor;
    this.#settle();
  }

  /** Whether what is built is cut away round a body there (placed.js roomAt): its solids do not count. */
  cleared(lon, lat, feet) {
    return this.tunnels.roomAt(lon, lat, feet);
  }

  /**
   * A tunnel that changed under the body (5.17w): a tube took another's place, its open end moved on with the road tiles
   * round it; its line moved over a few metres where the tracks sharing its bore changed, its floor came from a whole
   * tunnel traced since, metres or tens of metres off the one before. The body goes with it: into the nearest place
   * inside its bore, as high over its floor as it was. Up to 5.17v it was left outside the bore under the hillside, and
   * the controllers set it on the hillside's surface (5.17w's runs: 650 m over the Ceneri base tunnel, 1.5 km in). Once a
   * frame, before its steps; not where the camera was put somewhere else since.
   */
  follow(camera) {
    if (!this.inside || !this.#came(camera) || this.tunnels.boreAt(camera.lon, camera.lat, this.feet, this)) return;
    const to = this.tunnels.boreNear(camera.lon, camera.lat, FOLLOW, this);
    if (!to) return;
    const up = to.floor - this.floor;
    camera.setLonLatHeight(to.lon, to.lat, camera.height + up);
    this.#note(camera, this.feet + up, to);
  }

  #note(camera, feet, bore) {
    this.lon = camera.lon; this.lat = camera.lat; this.height = camera.height; this.feet = feet;
    this.tube = bore ? bore.record.key : null;
    if (bore) this.floor = bore.floor;
  }

  /* Whether the camera is where the body's last step left it. */
  #came(camera) {
    return Math.abs(camera.height - this.height) <= PUT_OFF &&
      Math.hypot((camera.lon - this.lon) * metresLon(camera.lat), (camera.lat - this.lat) * M_LAT) <= PUT_OFF;
  }

  /* A body put where it is: in the tunnel there, or on the ground over it, or waiting for one. */
  #decide({ lon, lat }, feet) {
    const sample = this.sample, bore = this.tunnels.boreAt(lon, lat, feet), known = this.ground.sample(lon, lat, sample) && sample.accurate;
    const covered = known && sample.height > feet + COVERED;
    const room = bore !== null && Math.abs(bore.across) <= bore.half && feet <= bore.top;
    // (Near its vault not before the ground is known: held in it, it would be under that by then.)
    this.tube = room && (covered || feet < bore.top - NEAR_TOP) ? bore.record.key : null;
    this.awaits = known && !this.inside && this.tunnels.awaited(lon, lat);
    if (this.awaits) {
      const now = this.now();
      this.until = Math.min(this.until, now + AWAIT_MS);
      this.awaits = now < this.until;
    }
    this.waiting = this.awaits && covered;
    this.undecided = !known || this.awaits;
  }

  /* Where the body is, is settled. */
  #settle() {
    this.undecided = this.awaits = this.waiting = false;
  }
}
