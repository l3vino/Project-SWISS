/* switches.c — a road tile's railway switches, each branch laid as a real turnout (Stage 5.18y).
 *
 * swisstopo maps a switch as a node one track runs through and another ends at: its branch, a straight chord from
 * there. mvt.c hands over a tile's lines as it joined them, before it cuts them into segments, so what is done here is
 * followed by everything made along a track: the ground cut under it, its height profile, its painted rails, its 3D
 * track. Each such branch gets the curve a real turnout has (turnouts.c), its points in place of the data's:
 *   - from the node, or from up to 32 m back of it along the through track (SLIDES), as far as that bends at most 5
 *     degrees, no other track meets it, and it is on no bridge and in no tunnel (starts_of);
 *   - as far as the next node on the branch (another switch), a bridge, a tunnel, the branch's end, or 300 m (RANGE);
 *   - a branch between two switches is a crossover: both turnouts and the straight between them fitted as one; where
 *     that does not fit (a long loop, a siding), each end has its own in its half of the line;
 *   - nowhere nearer the tile's edge than the buffer its neighbour sees it by (MARGIN): both tiles draw the same there;
 *   - a track whose own end is a switch still to be laid, with no node between, may yet change under a switch on it:
 *     that one waits for it (waits), so a turnout always leaves the track as it is drawn.
 * Left as they are: crossings (two tracks running through a node), two branches from one node, branches leaving at more
 * than 20 degrees, those on bridges and in tunnels (groups.js gives a tunnel's its turnout), and those no turnout fits.
 */

#include "lines.h"
#include "turnouts.h"

#pragma clang attribute push(__attribute__((minsize)), apply_to = function)

#define MARGIN 32.0        /* tile units, of 4096, a turnout keeps within the tile's square: the vector tiles' buffer */
#define RANGE 300.0        /* metres along a branch its turnout may reach */
#define LEG 120.0          /* metres of the through track from a switch its turnout is held against */
#define AHEAD 20.0         /* metres along a track its way is read over */
#define SURE 10.0          /* metres a segment must have for its own way to be the track's: the data is 0.4 m sharp */
#define WIDEST 0.9397      /* cosine of the most a branch leaves its leg at: 20 degrees */
#define STRAIGHT 0.99619   /* cosine of the most the through track bends between a toe back along it and the node: 5 degrees */
#define SAME 0.02          /* metres between two points that are one */
#define PATH 160u          /* points a path may have: none laid with as many (80 degrees of turn) */

/* Places a toe is tried at back along the through track from the node, and the metres between them: to 32 m. */
#define SLIDES 16u
#define SLIDE_STEP 2.0
#define STARTS (1u + SLIDES)

/* The node of a point a turnout laid: none, and its track's way there is exact. */
#define LAID (NO_NODE - 1u)

/* What meets at a node, of the lines whose switches are turnouts: how many run through it and end there, and the last
 * one running through. */
typedef struct { u32 line; u16 through, ends; } Meeting;

typedef struct {
  LineWay *ways;
  u32 nnodes;
  Meeting *at;           /* by node */
  u8 *due;               /* by line end (2 a line): a switch still to be laid */
  double mpu, low, high; /* metres a unit; the square a turnout keeps within (metres) */
} Tile;

/* A switch: the through track, its point there, the way along it the branch leaves beside (1 on, -1 back); and its
 * frame (turnouts.h): the node, +x, and +y's side (metres in the tile). */
typedef struct {
  const LineWay *track;
  u32 point;
  i32 leg;
  double x, y, ux, uy, side;
} Switch;

/* A branch in its switch's frame, as far as its turnout may change it. */
typedef struct {
  double x[TURNOUT_MAX_POINTS], y[TURNOUT_MAX_POINTS];
  u32 attr[TURNOUT_MAX_POINTS];   /* of the segment after each point */
  u32 n;
  u32 whole;                      /* it reaches the line's other end */
  u32 cut;                        /* its last point is where it leaves the square or RANGE, not the data's next one */
  u32 hard;                       /* TURNOUT_NODE: its last point is a node other tracks meet at, its way on there: */
  double heading;
} Branch;

INLINE double hyp(double x, double y) { return m_sqrt(x * x + y * y); }
INLINE int within(const Tile *t, double x, double y) { return x >= t->low && y >= t->low && x <= t->high && y <= t->high; }
INLINE void into(const Switch *s, double x, double y, double *fx, double *fy) {
  x -= s->x; y -= s->y;
  *fx = x * s->ux + y * s->uy;
  *fy = s->side * (y * s->ux - x * s->uy);
}
/* Whether other tracks meet a track at one of its points within it. */
INLINE int meets(const Tile *t, const LinePoint *p) { return p->node < t->nnodes && t->at[p->node].through + t->at[p->node].ends > 1; }

/* How much of the way from a point in the square to another lies in it, and within `most` metres (1: all of it). */
static double inside(const Tile *t, double ax, double ay, double bx, double by, double most) {
  const double l = hyp(bx - ax, by - ay);
  double part = l > most ? most / l : 1;
  const double a[2] = { ax, ay }, b[2] = { bx, by };
  for (u32 i = 0; i < 2; i++) {
    const double side = b[i] < t->low ? t->low : b[i] > t->high ? t->high : b[i];
    if (side != b[i] && (side - a[i]) / (b[i] - a[i]) < part) part = (side - a[i]) / (b[i] - a[i]);
  }
  return part;
}

/* A line's points from one of them on (dir 1) or back (-1), in metres, to the first `most` metres along or more. */
static u32 walk(const Tile *t, const LineWay *w, u32 from, i32 dir, double most, double *x, double *y) {
  u32 n = 0;
  double acc = 0;
  for (u32 i = from; i < w->count && n < TURNOUT_MAX_POINTS && acc < most; i += (u32)dir) {
    x[n] = w->pt[i].x * t->mpu;
    y[n] = w->pt[i].y * t->mpu;
    if (n) acc += hyp(x[n] - x[n - 1], y[n] - y[n - 1]);
    n++;
  }
  return n;
}

/* From a line's point, the way to its point AHEAD metres on (its end where that is nearer). */
static void way_ahead(const Tile *t, const LineWay *w, u32 from, i32 dir, double *dx, double *dy) {
  double x[TURNOUT_MAX_POINTS], y[TURNOUT_MAX_POINTS], acc = 0;
  const u32 n = walk(t, w, from, dir, AHEAD, x, y);
  *dx = x[n - 1] - x[0]; *dy = y[n - 1] - y[0];
  for (u32 i = 1; i < n; i++) {
    const double l = hyp(x[i] - x[i - 1], y[i] - y[i - 1]);
    if (l > 0 && acc + l >= AHEAD) {
      const double f = (AHEAD - acc) / l;
      *dx = x[i - 1] + f * (x[i] - x[i - 1]) - x[0];
      *dy = y[i - 1] + f * (y[i] - y[i - 1]) - y[0];
      return;
    }
    acc += l;
  }
}

/* The switch a line's end (0 its start, 1 its end) is the branch of; 0 where it is none. */
static int switch_at(const Tile *t, u32 line, u32 end, Switch *s) {
  const LineWay *w = &t->ways[line];
  const u32 i = end ? w->count - 1 : 0, node = w->pt[i].node;
  if (node >= t->nnodes) return 0;
  const Meeting *m = &t->at[node];
  if (m->through != 1 || m->ends != 1 || m->line == line) return 0;
  const LineWay *track = &t->ways[m->line];
  u32 j = 1;
  while (j + 1 < track->count && track->pt[j].node != node) j++;
  if (j + 1 >= track->count) return 0;
  s->track = track;
  s->point = j;
  s->x = track->pt[j].x * t->mpu; s->y = track->pt[j].y * t->mpu;
  if (!within(t, s->x, s->y)) return 0;
  double bx, by, ox, oy, rx, ry;
  way_ahead(t, w, i, end ? -1 : 1, &bx, &by);
  way_ahead(t, track, j, 1, &ox, &oy);
  way_ahead(t, track, j, -1, &rx, &ry);
  s->leg = (ox * bx + oy * by) * hyp(rx, ry) > (rx * bx + ry * by) * hyp(ox, oy) ? 1 : -1;
  if (s->leg < 0) { ox = rx; oy = ry; }
  /* The leg's way out: its first segment's own, or over AHEAD metres where that is too short to tell. */
  const LinePoint *p = &track->pt[j], *q = &track->pt[j + (u32)s->leg];
  const double fx = (q->x - p->x) * t->mpu, fy = (q->y - p->y) * t->mpu;
  if (q->node == LAID || hyp(fx, fy) >= SURE) { ox = fx; oy = fy; }
  const double l = hyp(ox, oy), b = hyp(bx, by);
  if (!(l > 0) || !(b > 0)) return 0;
  s->ux = ox / l; s->uy = oy / l;
  s->side = s->ux * by - s->uy * bx < 0 ? -1 : 1;
  return s->ux * bx + s->uy * by >= WIDEST * b;
}

/* A switch's through track in its frame, from its toe side to its leg. */
typedef struct {
  double x[2 * TURNOUT_MAX_POINTS], y[2 * TURNOUT_MAX_POINTS];
  u32 n, node;   /* how many points, and which is the switch's */
} Track;

static void track_of(const Tile *t, const Switch *s, Track *o) {
  double x[TURNOUT_MAX_POINTS], y[TURNOUT_MAX_POINTS];
  const u32 back = walk(t, s->track, s->point, -s->leg, SLIDES * SLIDE_STEP, x, y);
  for (u32 i = 0; i < back; i++) into(s, x[i], y[i], &o->x[back - 1 - i], &o->y[back - 1 - i]);
  o->node = back - 1;
  const u32 on = walk(t, s->track, s->point, s->leg, LEG, x, y);
  for (u32 i = 1; i < on; i++) into(s, x[i], y[i], &o->x[o->node + i], &o->y[o->node + i]);
  o->n = o->node + on;
}

/* A place on a through track (metres in the tile) and the track's way there, away from the switch's node. */
typedef struct { double x, y, dx, dy; } Place;

/* A turnout's start at a place, in frame f, along the track's way there (turn 1) or against it (-1). */
static TurnoutPose pose_at(const Switch *f, const Place *p, double turn, double slide) {
  TurnoutPose o;
  into(f, p->x, p->y, &o.x, &o.y);
  into(f, f->x + turn * p->dx, f->y + turn * p->dy, &o.c, &o.s);
  o.h = m_atan2(o.s, o.c);
  o.slide = slide;
  return o;
}

/* Where a switch's turnout may start, in frame f: its node, along its leg; then every SLIDE_STEP metres back along the
 * through track, before the next track meeting it, a bridge or a tunnel, the square's edge, or a bend (STRAIGHT).
 * `arriving`: a crossover's far switch, whose toe the path comes to against its leg's way. How many. */
static u32 starts_of(const Tile *t, const Switch *s, const Switch *f, int arriving, TurnoutPose *out) {
  const LineWay *w = s->track;
  const double way = arriving ? -1 : 1;
  const LinePoint *p = &w->pt[s->point], *q = p + s->leg;
  const double ex = q->x - p->x, ey = q->y - p->y, el = hyp(ex, ey), nx = ex / el, ny = ey / el;
  double acc = 0;
  u32 n = 0;
  out[n++] = pose_at(f, &(Place){ s->x, s->y, nx, ny }, way, 0);
  for (u32 i = s->point;; i -= (u32)s->leg) {
    const u32 j = i - (u32)s->leg;
    if (j >= w->count || (i != s->point && meets(t, &w->pt[i])) || ATTR_BRUNNEL(w->pt[s->leg > 0 ? j : i].attr)) return n;
    const double x = w->pt[i].x * t->mpu, y = w->pt[i].y * t->mpu, dx = w->pt[j].x * t->mpu - x, dy = w->pt[j].y * t->mpu - y, l = hyp(dx, dy);
    if (-(dx * nx + dy * ny) < STRAIGHT * l) return n;
    for (; n * SLIDE_STEP <= acc + l; n++) {
      const double part = (n * SLIDE_STEP - acc) / l;
      if (n == STARTS || !within(t, x + dx * part, y + dy * part)) return n;
      out[n] = pose_at(f, &(Place){ x + dx * part, y + dy * part, dx / l, dy / l }, -way, n * SLIDE_STEP);
    }
    acc += l;
  }
}

/* A line from its switch's end as far as its turnout may change it. */
static void branch_of(const Tile *t, u32 line, u32 end, const Switch *s, Branch *b) {
  const LineWay *w = &t->ways[line];
  const i32 dir = end ? -1 : 1;
  const u32 from = end ? w->count - 1 : 0;
  double px = s->x, py = s->y, acc = 0;
  b->x[0] = b->y[0] = 0;
  b->n = 1;
  b->whole = b->cut = 0;
  b->hard = TURNOUT_FREE;
  b->heading = 0;
  for (u32 i = from + (u32)dir; i < w->count && b->n < TURNOUT_MAX_POINTS; i += (u32)dir) {
    double x = w->pt[i].x * t->mpu, y = w->pt[i].y * t->mpu;
    const u32 attr = w->pt[dir > 0 ? i - 1 : i].attr;
    const double l = hyp(x - px, y - py), part = inside(t, px, py, x, y, RANGE - acc);
    if (ATTR_BRUNNEL(attr)) return;
    b->cut = part < 1;
    if (b->cut) {
      if (part * l < 1) return;
      x = px + (x - px) * part; y = py + (y - py) * part;
    }
    acc += l;
    b->attr[b->n - 1] = attr;
    into(s, x, y, &b->x[b->n], &b->y[b->n]);
    b->n++;
    if (b->cut) return;
    px = x; py = y;
    if (i == 0 || i + 1 == w->count) {
      const Meeting *m = &t->at[w->pt[i].node];
      b->whole = 1;
      if (m->through + m->ends == 1) b->hard = TURNOUT_STUB;
      return;
    }
    if (!meets(t, &w->pt[i])) continue;
    double dx, dy, hx, hy;
    way_ahead(t, w, i, dir, &dx, &dy);
    into(s, s->x + dx, s->y + dy, &hx, &hy);
    b->hard = TURNOUT_NODE;
    b->heading = m_atan2(hy, hx);
    return;
  }
}

/* Lays a turnout in place of a branch's first points, or a crossover's two in place of all of them. */
static int lay(Tile *t, u32 line, u32 end, const Switch *s, const Branch *b, const TurnoutFit *fit) {
  double x[PATH + 1], y[PATH + 1];
  LineWay *w = &t->ways[line];
  const u32 whole = fit->resume >= b->n, last = whole ? b->n - 1 : fit->resume;
  u32 n = turnout_points(fit, x, y, PATH);
  if (n == PATH) return 0;
  /* The branch's next point ends the path's last segment: not there twice (a cut one is only on the way to it). */
  if (!whole && (fit->onResume || (!(b->cut && last + 1 == b->n) && hyp(x[n - 1] - b->x[last], y[n - 1] - b->y[last]) < SAME))) n--;
  if (whole) { x[n] = x[n - 1]; y[n] = y[n - 1]; }
  else { x[n] = b->x[last]; y[n] = b->y[last]; }
  const u32 kept = whole ? 0 : w->count - fit->resume;
  LinePoint *pt = (LinePoint *)PTR(arena_alloc((kept + n) * (u32)sizeof(LinePoint)));
  if (!pt) return 0;
  /* The path's segments take the attributes of the data's as far along. */
  u32 d = 0, before = b->attr[0];
  double acc = x[0], reach = hyp(b->x[1], b->y[1]);
  for (u32 i = 0; i < n; i++) {
    const double l = hyp(x[i + 1] - x[i], y[i + 1] - y[i]);
    while (d + 1 < last && acc + l / 2 > reach) { d++; reach += hyp(b->x[d + 1] - b->x[d], b->y[d + 1] - b->y[d]); }
    acc += l;
    LinePoint *p = &pt[end ? kept + n - 1 - i : i];
    p->x = (float)((s->x + x[i] * s->ux - s->side * y[i] * s->uy) / t->mpu);
    p->y = (float)((s->y + x[i] * s->uy + s->side * y[i] * s->ux) / t->mpu);
    p->attr = end ? before : b->attr[d];   /* from the line's other end, a point's segment is the one before it here */
    p->node = LAID;
    before = b->attr[d];
  }
  for (u32 i = 0; i < kept; i++) pt[end ? i : n + i] = w->pt[end ? i : fit->resume + i];
  w->pt = pt;
  w->count = kept + n;
  return 1;
}

/* A crossover's two turnouts as one path, from whichever end fits better. How many were laid (2, or 0). */
static u32 curve_crossover(Tile *t, u32 line, const Switch s[2]) {
  Branch b[2];
  TurnoutFit fit[2];
  int best = -1;
  for (u32 end = 0; end < 2; end++) {
    branch_of(t, line, end, &s[end], &b[end]);
    if (!b[end].whole) return 0;
    Track track, far;
    TurnoutPose starts[STARTS], ends[STARTS];
    track_of(t, &s[end], &track);
    track_of(t, &s[!end], &far);
    TurnoutInput in = { .qx = b[end].x, .qy = b[end].y, .nq = b[end].n, .tx = track.x, .ty = track.y, .nt = track.n, .node = track.node,
                        .starts = starts, .ends = ends, .hard = TURNOUT_CROSSOVER };
    in.endBend = turnout_leg_curvature(far.x + far.node, far.y + far.node, far.n - far.node);
    in.nstarts = starts_of(t, &s[end], &s[end], 0, starts);
    in.nends = starts_of(t, &s[!end], &s[end], 1, ends);
    if (turnout_fit(&in, &fit[end]) && (best < 0 || fit[end].cost < fit[best].cost)) best = (int)end;
  }
  return best >= 0 && lay(t, line, (u32)best, &s[best], &b[best], &fit[best]) ? 2 : 0;
}

/* One end's turnout, landing at most `half` metres along its branch. How many were laid (1 or 0). */
static u32 curve_end(Tile *t, u32 line, u32 end, const Switch *s, double half) {
  Branch b;
  Track track;
  TurnoutFit fit;
  TurnoutPose starts[STARTS];
  branch_of(t, line, end, s, &b);
  track_of(t, s, &track);
  TurnoutInput in = { .qx = b.x, .qy = b.y, .nq = b.n, .tx = track.x, .ty = track.y, .nt = track.n, .node = track.node,
                      .starts = starts, .hard = b.hard, .heading = b.heading, .half = half };
  in.nstarts = starts_of(t, s, s, 0, starts);
  return turnout_fit(&in, &fit) && lay(t, line, end, s, &b, &fit) ? 1 : 0;
}

/* Whether a switch's through track may yet change there: an end of it is a switch to be laid, with no node between. */
static int waits(const Tile *t, u32 line, u32 end) {
  const LineWay *w = &t->ways[line];
  const u32 node = w->pt[end ? w->count - 1 : 0].node, through = t->at[node].line;
  const LineWay *track = &t->ways[through];
  for (u32 e = 0; e < 2; e++) {
    if (!t->due[2 * through + e]) continue;
    for (u32 i = e ? track->count - 2 : 1; i < track->count; i += e ? -1u : 1u) {
      if (track->pt[i].node == node) return 1;
      if (meets(t, &track->pt[i])) break;
    }
  }
  return 0;
}

static double length_of(const Tile *t, const LineWay *w) {
  double l = 0;
  for (u32 i = 1; i < w->count; i++) l += hyp(w->pt[i].x - w->pt[i - 1].x, w->pt[i].y - w->pt[i - 1].y);
  return l * t->mpu;
}

u32 switches_curve(LineWay *ways, u32 nways, u32 nnodes, const u8 *turns, double extent, double mpu, u32 *found) {
  Tile t = { .ways = ways, .nnodes = nnodes, .mpu = mpu };
  t.low = MARGIN / 4096 * extent * mpu;
  t.high = extent * mpu - t.low;
  t.at = (Meeting *)PTR(arena_alloc(nnodes * (u32)sizeof(Meeting)));
  t.due = (u8 *)PTR(arena_alloc(2 * nways));
  *found = 0;
  if (!t.at || !t.due) return 0;
  memset(t.at, 0, nnodes * sizeof(Meeting));
  memset(t.due, 0, 2 * nways);
  for (u32 l = 0; l < nways; l++) {
    const LineWay *w = &ways[l];
    if (!turns[ATTR_KIND(w->pt[0].attr)]) continue;
    for (u32 i = 0; i < w->count; i++) {
      if (w->pt[i].node == NO_NODE) continue;
      Meeting *m = &t.at[w->pt[i].node];
      if (i == 0 || i + 1 == w->count) m->ends++;
      else { m->through++; m->line = l; }
    }
  }
  Switch s[2];
  u32 left = 0, laid = 0;
  for (u32 l = 0; l < nways; l++) {
    if (!turns[ATTR_KIND(ways[l].pt[0].attr)]) continue;
    for (u32 e = 0; e < 2; e++) if (switch_at(&t, l, e, &s[0])) { t.due[2 * l + e] = 1; left++; }
  }
  *found = left;
  /* Each in turn once its through track is as it will be; where each waits for another, one goes first (`force`). */
  for (u32 force = 0; left;) {
    u32 did = 0;
    for (u32 l = 0; l < nways && !(force && did); l++) {
      u8 *due = &t.due[2 * l];
      if (!due[0] && !due[1]) continue;
      if (!force && ((due[0] && waits(&t, l, 0)) || (due[1] && waits(&t, l, 1)))) continue;
      const u32 both = due[0] && due[1];
      for (u32 e = 0; e < 2; e++) if (due[e] && !switch_at(&t, l, e, &s[e])) { due[e] = 0; left--; did++; }
      u32 made = due[0] && due[1] ? curve_crossover(&t, l, s) : 0;
      const double half = both ? length_of(&t, &ways[l]) / 2 : 1e9;
      for (u32 e = 0; e < 2; e++) {
        if (!due[e]) continue;
        if (made < 2) laid += curve_end(&t, l, e, &s[e], half);
        due[e] = 0; left--; did++;
      }
      laid += made;
    }
    force = !did;
  }
  return laid;
}

#pragma clang attribute pop
