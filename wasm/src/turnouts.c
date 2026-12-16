/* turnouts.c — a railway switch's branch as a real turnout (Stage 5.18y).
 *
 * swisstopo's tracks leave a switch as straight chords from its node: at Giubiasco a median 2.4 degrees off the
 * through track (up to 8.3), so the branch kinked there and its rails crossed the through track's in an X. A real
 * turnout leaves tangent to the through track on a curve of one radius out to its crossing's angle; then the track
 * runs on straight and curves onto its own way. This fits one to one switch's branch (switches.c finds them, gives
 * each its frame, see turnouts.h, and lays the path in place of the branch's first points):
 *   - the turnout is one of Switzerland's standard forms, 185-1:7 to 1600-1:25 (FORM): the radius of its curve and the
 *     slope of its crossing, so its angle;
 *   - its toe, where the curve starts, is at the node, or back along the through track (switches.c gives the starts), as a
 *     rule no farther than has the node at the turnout's middle, where its two straights meet;
 *   - its curve follows the through track's own (a turnout on a curve: the leg's curvature added to the turnout's);
 *   - then a straight and a curve (of the turnout's radius, or one of CLOSING times it) land it tangent on one of the
 *     branch's segments; or it ends on the node it must reach, a switch on the branch, along the branch's way on
 *     there; or, a crossover between two tracks, the far switch's turnout is the path's end, both of one form with a
 *     straight between (two circles' common tangent);
 *   - its angle may be other than its form's where that does not fit the data, down to LEAST_ANGLE of it.
 *
 * Of all that fit, the likeliest wins: the one whose form, toe, angle, closing curve and distance from the data's points and
 * line are together the most common. How common each is was measured on the rails in swisstopo's photo (SWISSIMAGE, 10 cm
 * a pixel) at 456 switches of 14 stations: the data's points lie a median 0.12 m off the real tracks (the straight chords
 * between them are what is not a track's shape); four nodes in five are within a metre of the toe, the rest lie up to the
 * turnout's middle in front of it, none behind; and the forms' shares are FORM's. Fitted so, a branch lies a median 0.10 m
 * off the real one (0.17 m as the data has it), nine in ten within 0.33 m (0.43 m).
 */

#include "turnouts.h"

#pragma clang attribute push(__attribute__((minsize)), apply_to = function)

/* Switzerland's standard forms, the commonest first: the branch's radius (m), its crossing's angle (radians), and what its
 * rarity counts against it: the logarithm of how many times as many there are of the commonest. How many of the 456 switches
 * measured (above) have each: */
static const struct { double R, angle, rare; } FORM[] = {
  {  185, 0.1106572212, 0.00 },   /* 185-1:9,    117 */
  {  185, 0.1243549945, 0.06 },   /* 185-1:8,    110 */
  {  500, 0.0713074648, 0.68 },   /* 500-1:14,    59 */
  {  185, 0.1418970546, 0.93 },   /* 185-1:7,     46 */
  {  300, 0.1106572212, 1.33 },   /* 300-1:9,     31 */
  {  500, 0.0831412319, 1.63 },   /* 500-1:12,    23 */
  {  900, 0.0525830616, 1.67 },   /* 900-1:19,    22 */
  {  300, 0.0831412319, 2.05 },   /* 300-1:12,    15 */
  { 1600, 0.0399786871, 2.05 },   /* 1600-1:25,   15 */
  {  900, 0.0624188100, 2.46 },   /* 900-1:16,    10 */
  { 1600, 0.0464781314, 2.68 },   /* 1600-1:21.5,   8 */
};
#define FORMS 11u

/* The curve onto the branch's way against the turnout's radius, in order of preference. */
static const double CLOSING[] = { 1, 1.5, 0.75, 2, 0.5 };
#define CLOSINGS 5u

#define POINTS_OFF 0.75    /* metres a replaced point of the data's may lie off the path */
#define LINE_OFF 1.2       /* metres the path may stray from the data's line */
#define SAMPLE 4.0         /* metres between the path's points held against the data's line */
#define LEAST_ANGLE 0.3    /* the least of its form's angle a turnout may end at */
#define MOST_ANGLE 1.2     /* and the most, where the angle is what joins two curves */
#define STRAIGHTEST 0.0002 /* 1/m: a turnout's curve at its straightest (on a through track curving away as hard as it) */
#define CROSSES 0.05       /* metres a turnout's curve may lie on the through track's other side */
#define SHORTEST 1e-6      /* metres: a piece shorter than this is none */
#define NEVER 1e30         /* the cost of what is not to be */
#define STEP 0.008726646259971648   /* radians of turn between two of the path's points: half a degree */

/* What counts against a fit: how much less likely each makes it, as logarithms; the fit of the least sum wins. */
#define NOISE 0.15         /* metres the data's points lie off the real track (one sigma): its distance from them over this */
#define COST_LINE 6.0      /* the most it strays from the data's line, squared (m2) */
#define COST_RARE 0.8      /* times its form's rarity */
#define COST_BACK 2.8      /* a toe back from its node */
#define COST_PAST 20.0     /* and farther back than has the node at its middle: this times how far, in halves of its length */
#define PAST_MOST 1.0      /* the most of those it may be */
#define COST_RADIUS 1.0    /* the closing curve's radius against the turnout's: this times how far it is from the same */
#define COST_ANGLE 100.0   /* an angle other than its form's: the part of it missing or over, squared */

INLINE double sgn(double v) { return v < 0 ? -1.0 : 1.0; }
INLINE double hyp(double x, double y) { return m_sqrt(x * x + y * y); }
INLINE double wrap(double a) { return a > M_PI_ ? a - 2 * M_PI_ : a <= -M_PI_ ? a + 2 * M_PI_ : a; }

/* The angle of a sine, for one under 0.4 (the series' rest is under 1e-5 there). */
INLINE double small_angle(double s) { double q = s * s; return s * (1 + q * (1.0 / 6 + q * (3.0 / 40 + q * (15.0 / 336)))); }

/* A piece of a path with its end worked out, and a curve's middle. */
typedef struct { TurnoutPiece p; double ex, ey, mx, my; } Shape;

/* A straight from (x, y) at heading h, whose cosine and sine are c and s. */
static Shape straight_of(double x, double y, double h, double c, double s, double len) {
  return (Shape){ { x, y, h, 0, len }, x + len * c, y + len * s, 0, 0 };
}
/* A curve from there of curvature k, its way at its end (ec, es). */
static Shape curve_of(double x, double y, double h, double c, double s, double k, double len, double ec, double es) {
  const double mx = x - s / k, my = y + c / k;
  return (Shape){ { x, y, h, k, len }, mx + es / k, my - ec / k, mx, my };
}

static double seg_dist2(double px, double py, double ax, double ay, double bx, double by) {
  double dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
  double t = l2 > 0 ? ((px - ax) * dx + (py - ay) * dy) / l2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  double ex = px - ax - t * dx, ey = py - ay - t * dy;
  return ex * ex + ey * ey;
}

/* From a point to a piece: to a curve's circle where the point lies within its sweep, else to its nearer end. */
static double shape_dist(const Shape *o, double qx, double qy) {
  const double k = o->p.k;
  if (k == 0) return m_sqrt(seg_dist2(qx, qy, o->p.x, o->p.y, o->ex, o->ey));
  const double ax = o->p.x - o->mx, ay = o->p.y - o->my, bx = o->ex - o->mx, by = o->ey - o->my, vx = qx - o->mx, vy = qy - o->my;
  if ((ax * vy - ay * vx) * k >= 0 && (vx * by - vy * bx) * k >= 0 && vx * (ax + bx) + vy * (ay + by) > 0)
    return m_abs(hyp(vx, vy) - 1 / m_abs(k));
  const double d0 = hyp(qx - o->p.x, qy - o->p.y), d1 = hyp(qx - o->ex, qy - o->ey);
  return d0 < d1 ? d0 : d1;
}

/* From a point to a polyline, squared. The points asked for come in order along it: from the segment nearest the last one
 * (`near`, then this one's) the search goes on until three in a row are no nearer. */
static double line_dist2(double px, double py, const double *x, const double *y, u32 n, u32 *near) {
  double best = 1e30;
  for (u32 i = *near; i < n && i <= *near + 3; i++) {
    const double d = seg_dist2(px, py, x[i - 1], y[i - 1], x[i], y[i]);
    if (d < best) { best = d; *near = i; }
  }
  return best;
}

double turnout_leg_curvature(const double *lx, const double *ly, u32 n) {
  double num = 0, den = 0, acc = 0;
  for (u32 i = 1; i < n && acc < 60; i++) {
    double l = hyp(lx[i] - lx[i - 1], ly[i] - ly[i - 1]);
    if (!(l > 0)) continue;
    double end = acc + l < 60 ? acc + l : 60;
    for (double s = 10 * (double)((i32)(acc / 10) + 1); s <= end; s += 10) {
      double y = ly[i - 1] + (s - acc) / l * (ly[i] - ly[i - 1]);
      num += y * s * s / 2;
      den += s * s * s * s / 4;
    }
    acc += l;
  }
  double k = den > 0 ? num / den : 0;
  return k > 1.0 / 250 ? 1.0 / 250 : k < -1.0 / 250 ? -1.0 / 250 : k;
}

/* ---- the fit ---------------------------------------------------------------------------------------------------- */

/* A branch in hand, and the best path so far. */
typedef struct {
  const TurnoutInput *in;
  double at[TURNOUT_MAX_POINTS];                              /* metres along the branch to each of its points */
  double h[TURNOUT_MAX_POINTS], c[TURNOUT_MAX_POINTS], s[TURNOUT_MAX_POINTS];   /* each segment's heading, its cosine and sine */
  TurnoutFit best;
  int have;
} Fit;

/* Where a turnout's curve ends: the place, its heading there, and that heading's cosine and sine. */
typedef struct { double x, y, h, c, s; } End;

INLINE double beats(const Fit *f) { return f->have ? f->best.cost : NEVER; }

/* Holds a path (its curve, straight and closing curve) against the data, and keeps it where it costs less than the best so
 * far. It replaces the branch's points before `resume`; `cost` is what counts against it already. */
static void consider(Fit *f, const Shape o[3], double cost, u32 resume, u32 onResume, const TurnoutPose *st, const TurnoutPose *far) {
  const TurnoutInput *in = f->in;
  /* The data's points it replaces, but the switches' nodes: those are only near their toes. */
  for (u32 i = 1; i < (far ? resume - 1 : resume); i++) {
    double d = 1e30;
    for (u32 j = 0; j < 3; j++) { const double e = shape_dist(&o[j], in->qx[i], in->qy[i]); if (e < d) d = e; }
    cost += d * d / (2 * NOISE * NOISE);
    if (d > POINTS_OFF || cost >= beats(f)) return;
  }
  /* The data's line: from a toe that slid, along the branch to the point after the landing, to a far toe that slid. */
  double x[TURNOUT_MAX_POINTS + 2], y[TURNOUT_MAX_POINTS + 2], off = 0;
  u32 n = 0, onData = 1, onTrack = 1;
  if (st->slide > 0) { x[n] = st->x; y[n] = st->y; n++; }
  for (u32 i = 0; i < in->nq && i <= resume; i++) { x[n] = in->qx[i]; y[n] = in->qy[i]; n++; }
  if (far && far->slide > 0) { x[n] = far->x; y[n] = far->y; n++; }
  const double *tx = in->tx, *ty = in->ty;
  for (u32 j = 0; j < 3; j++) {
    const Shape *s = &o[j];
    if (j && s->p.len < SHORTEST) continue;
    const u32 steps = (u32)(s->p.len / SAMPLE) + 1;
    const double a = s->p.k * s->p.len / steps, cs = m_cos(a), sn = m_sin(a);
    double px = s->p.x, py = s->p.y;
    for (u32 i = 1; i <= steps; i++) {
      if (s->p.k != 0) { const double vx = px - s->mx, vy = py - s->my; px = s->mx + vx * cs - vy * sn; py = s->my + vx * sn + vy * cs; }
      else { px += (s->ex - s->p.x) / steps; py += (s->ey - s->p.y) / steps; }
      const double d2 = line_dist2(px, py, x, y, n, &onData);
      if (d2 > off) off = d2;
      if (off > LINE_OFF * LINE_OFF || cost + COST_LINE * off >= beats(f)) return;
      /* The turnout's own curve stays on the branch's side of the through track. */
      if (!j && line_dist2(px, py, tx, ty, in->nt, &onTrack) > CROSSES * CROSSES &&
          (tx[onTrack] - tx[onTrack - 1]) * (py - ty[onTrack - 1]) < (ty[onTrack] - ty[onTrack - 1]) * (px - tx[onTrack - 1])) return;
    }
  }
  TurnoutFit *b = &f->best;
  b->pieces = 0;
  for (u32 j = 0; j < 3; j++) if (!j || o[j].p.len >= SHORTEST) b->piece[b->pieces++] = o[j].p;
  b->resume = resume;
  b->onResume = onResume;
  b->cost = cost + COST_LINE * off;
  f->have = 1;
}

/* What counts against a closing curve of r times the turnout's radius, and against a turnout of `part` of its form's angle. */
INLINE double radius_cost(double r) { return COST_RADIUS * (1 - (r < 1 ? r : 1 / r)); }
INLINE double angle_cost(double part) { return COST_ANGLE * (1 - part) * (1 - part); }
/* And against a toe where it is, for one of a form's turnouts: none at its node, the same anywhere back as far as puts the
 * node at the turnout's middle (half its curve's length), more beyond. */
static double toe_cost(u32 form, const TurnoutPose *p) {
  const double past = p->slide / (FORM[form].R * FORM[form].angle / 2) - 1;
  return p->slide <= 0 ? 0 : past <= 0 ? COST_BACK : past > PAST_MOST ? NEVER : COST_BACK + COST_PAST * past;
}

/* A turnout's curve from a start, of curvature k, `arc` metres. */
static End end_of(const TurnoutPose *st, double k, double arc) {
  End e;
  e.h = st->h + k * arc; e.c = m_cos(e.h); e.s = m_sin(e.h);
  e.x = st->x + (e.s - st->s) / k; e.y = st->y - (e.c - st->c) / k;
  return e;
}

/* The path of a turnout's curve from a start to its end e, a straight, and a curve of radius Rf turning `turn` onto the
 * way (zc, zs). */
static void path_of(const TurnoutPose *st, double k, double arc, const End *e, double straight, double turn, double Rf, double zc, double zs, Shape o[3]) {
  o[0] = curve_of(st->x, st->y, st->h, st->c, st->s, k, arc, e->c, e->s);
  o[1] = straight_of(e->x, e->y, e->h, e->c, e->s, straight);
  o[2] = curve_of(o[1].ex, o[1].ey, e->h, e->c, e->s, sgn(turn) / Rf, Rf * m_abs(turn), zc, zs);
}

/* Whether a landing t metres past the branch's point q is on its segment there and the part of the branch it may use. */
INLINE int lands(const Fit *f, u32 q, double t) {
  return t <= f->at[q + 1] - f->at[q] && f->at[q] + t <= f->in->half && f->at[q] + t >= 0;
}

/* A turnout of one form from one start onto the branch's segments. */
static void fit_segments(Fit *f, u32 form, double k, const TurnoutPose *st, double pen) {
  const TurnoutInput *in = f->in;
  const double R = FORM[form].R, arc = R * FORM[form].angle, r = 1 / k;
  const End e = end_of(st, k, arc);
  Shape o[3];
  for (u32 q = 0; q + 1 < in->nq; q++) {
    if (f->at[q + 1] - f->at[q] < SHORTEST) continue;
    const double ax = in->qx[q], ay = in->qy[q], cp = f->c[q], sp = f->s[q];
    /* Its form's angle, then a straight and a closing curve turning D onto the segment's way: the straight makes up how far
     * left of the segment's line the curve ends, less what the closing curve makes up (of the radii, the first that lands). */
    const double sD = sp * e.c - cp * e.s, cD = cp * e.c + sp * e.s, way = sgn(sD);
    const double left = -(e.x - ax) * sp + (e.y - ay) * cp;
    const u32 tries = cD > 0 && m_abs(sD) > 1e-4 ? CLOSINGS : 0;
    u32 i = 0;
    for (; i < tries; i++) {
      const double Rf = R * CLOSING[i], side = way * Rf * (1 - cD), straight = (left - side) / sD, on = straight + Rf * m_abs(sD);
      const double t = (e.x + on * e.c - side * e.s - ax) * cp + (e.y + on * e.s + side * e.c - ay) * sp;
      if (!(straight >= 0) || !lands(f, q, t)) continue;
      const double cost = pen + radius_cost(CLOSING[i]);
      if (cost < beats(f)) {
        path_of(st, k, arc, &e, straight, wrap(f->h[q] - e.h), Rf, cp, sp, o);
        consider(f, o, cost, t >= 0 ? q + 1 : q, 0, st, 0);
      }
      break;
    }
    if (i < tries) continue;
    /* Its form's angle overshoots: the angle whose curve a curve back of the same radius follows at once. The middle
     * of the turnout's circle lies `off` left of the segment's line; turned D past the line's way, the circle's point
     * is off - r cos D left of it, and the curve back takes R (1 - cos D) of that. */
    const double mx = st->x - r * st->s, my = st->y + r * st->c, off = -(mx - ax) * sp + (my - ay) * cp, cB = (off + R) / (r + R);
    if (!(cB > 0.93 && cB < 1)) continue;
    const double sB = m_sqrt(1 - cB * cB), B = small_angle(sB), least = wrap(f->h[q] + B - st->h) / k / arc, cost = pen + angle_cost(least);
    if (least < LEAST_ANGLE || least >= 1 || cost >= beats(f)) continue;
    End b;
    b.h = f->h[q] + B; b.c = cp * cB - sp * sB; b.s = sp * cB + cp * sB;
    b.x = mx + r * b.s; b.y = my - r * b.c;
    path_of(st, k, arc * least, &b, 0, -B, R, cp, sp, o);
    const double t = (o[2].ex - ax) * cp + (o[2].ey - ay) * sp;
    if (lands(f, q, t)) consider(f, o, cost, t >= 0 ? q + 1 : q, 0, st, 0);
  }
}

/* A turnout of one form onto a node the branch runs on through: its whole angle, then a curve of any radius onto the
 * branch's way there. */
static void fit_node(Fit *f, u32 form, double k, const TurnoutPose *st, const TurnoutPose *node, double pen) {
  const double R = FORM[form].R, arc = R * FORM[form].angle;
  const End e = end_of(st, k, arc);
  const double ax = node->x - e.x, ay = node->y - e.y, along = ax * e.c + ay * e.s, side = -ax * e.s + ay * e.c;
  const double sD = node->s * e.c - node->c * e.s, cD = node->c * e.c + node->s * e.s;
  if (cD <= 0.5 || m_abs(sD) < 1e-4 || sgn(side) != sgn(sD)) return;
  const double Rf = m_abs(side) / (1 - cD), straight = along - Rf * m_abs(sD), cost = pen + radius_cost(Rf / R);
  if (!(straight >= 0) || Rf < 0.5 * R || Rf > 4 * R || cost >= beats(f)) return;
  Shape o[3];
  path_of(st, k, arc, &e, straight, wrap(node->h - e.h), Rf, node->c, node->s, o);
  consider(f, o, cost, f->in->nq - 1, 1, st, 0);
}

/* A turnout of one form on a track that ends soon after: its curve, and a straight on to beside the track's end. */
static void fit_stub(Fit *f, u32 form, double k, const TurnoutPose *st, double pen) {
  const double qx = f->in->qx[f->in->nq - 1], qy = f->in->qy[f->in->nq - 1], way = sgn(k);
  double arc = FORM[form].R * FORM[form].angle;
  /* Beside the end already on the curve: where its way passes the end square. */
  const double turn = wrap(m_atan2((qx - st->x + st->s / k) * way, (st->y + st->c / k - qy) * way) - st->h);
  if (turn * way > 0 && turn / k < arc) arc = turn / k;
  const End e = end_of(st, k, arc);
  const double straight = (qx - e.x) * e.c + (qy - e.y) * e.s;
  Shape o[3];
  path_of(st, k, arc, &e, straight > 0 ? straight : 0, 0, 1, e.c, e.s, o);
  consider(f, o, pen, f->in->nq, 0, st, 0);
}

/* A turnout of one form from a start, its angle as it comes out, joined by a straight to a curve of curvature k2 that
 * ends in `to` at its heading: a node on the branch, or (`far`) the far switch's turnout of a crossover. The straight
 * is the common tangent of the two curves' circles. */
static void fit_tangent(Fit *f, u32 form, double k, const TurnoutPose *st, const TurnoutPose *to, double k2, int far, double pen) {
  const double whole = FORM[form].R * FORM[form].angle, r1 = 1 / k, r2 = 1 / k2, m1x = st->x - r1 * st->s, m1y = st->y + r1 * st->c;
  for (int way = -1; way <= 1; way += 2) {   /* the second curve's: back (an S), or on the same way */
    const double m2x = to->x - way * r2 * to->s, m2y = to->y + way * r2 * to->c;
    const double dx = m2x - m1x, dy = m2y - m1y, d = hyp(dx, dy), q = d > 0 ? (way * r2 - r1) / d : 2;
    if (q > 1 || q < -1) continue;
    const double ca = m_sqrt(1 - q * q);
    End e;
    e.c = (dx * ca + dy * q) / d; e.s = (dy * ca - dx * q) / d;
    const double s1 = e.s * st->c - e.c * st->s, c1 = e.c * st->c + e.s * st->s, s2 = (to->s * e.c - to->c * e.s) * way, c2 = to->c * e.c + to->s * e.s;
    if (!(s1 > 0 && s1 < 0.35 && c1 > 0 && s2 >= 0 && s2 < 0.35 && c2 > 0)) continue;
    e.x = m1x + r1 * e.s; e.y = m1y - r1 * e.c;
    const double straight = (m2x + way * r2 * e.s - e.x) * e.c + (m2y - way * r2 * e.c - e.y) * e.s;
    /* Each turnout's angle against its form's, as its curve's length. */
    const double turn1 = small_angle(s1), turn2 = small_angle(s2), part1 = turn1 * r1 / whole, part2 = far ? turn2 * r2 / whole : 1;
    const double least = part1 < part2 ? part1 : part2, most = part1 > part2 ? part1 : part2, cost = pen + angle_cost(part1) + angle_cost(part2);
    if (!(straight >= 0) || least < LEAST_ANGLE || most > MOST_ANGLE || cost >= beats(f)) continue;
    e.h = st->h + turn1;
    Shape o[3];
    path_of(st, k, turn1 * r1, &e, straight, turn2 * way, r2, to->c, to->s, o);
    consider(f, o, cost, far ? f->in->nq : f->in->nq - 1, far ? 0 : 1, st, far ? to : 0);
  }
}

int turnout_fit(const TurnoutInput *in, TurnoutFit *out) {
  if (in->nq < 2 || in->nq > TURNOUT_MAX_POINTS || in->node + 1 >= in->nt) return 0;
  Fit f;
  f.in = in;
  f.have = 0;
  f.at[0] = 0;
  for (u32 i = 0; i + 1 < in->nq; i++) {
    const double dx = in->qx[i + 1] - in->qx[i], dy = in->qy[i + 1] - in->qy[i], l = hyp(dx, dy);
    f.at[i + 1] = f.at[i] + l;
    f.h[i] = m_atan2(dy, dx);
    f.c[i] = l > 0 ? dx / l : 1;
    f.s[i] = l > 0 ? dy / l : 0;
  }
  const double bend = turnout_leg_curvature(in->tx + in->node, in->ty + in->node, in->nt - in->node);
  const TurnoutPose node = { in->qx[in->nq - 1], in->qy[in->nq - 1], in->heading, m_cos(in->heading), m_sin(in->heading), 0 };
  for (u32 i = 0; i < in->nstarts; i++) {
    const TurnoutPose *st = &in->starts[i];
    for (u32 form = 0; form < FORMS; form++) {
      const double pen = COST_RARE * FORM[form].rare + toe_cost(form, st), k2 = in->endBend + 1 / FORM[form].R;
      double k = bend + 1 / FORM[form].R;
      if (pen >= beats(&f)) continue;
      if (m_abs(k) < STRAIGHTEST) k = STRAIGHTEST;
      if (in->hard == TURNOUT_CROSSOVER) {
        for (u32 j = 0; j < in->nends && k > 0 && k2 >= STRAIGHTEST; j++) {
          const double both = pen + toe_cost(form, &in->ends[j]);
          if (both < beats(&f)) fit_tangent(&f, form, k, st, &in->ends[j], k2, 1, both);
        }
        continue;
      }
      fit_segments(&f, form, k, st, pen);
      if (in->hard == TURNOUT_STUB) fit_stub(&f, form, k, st, pen);
      if (in->hard != TURNOUT_NODE) continue;
      fit_node(&f, form, k, st, &node, pen);
      if (k > 0) fit_tangent(&f, form, k, st, &node, 1 / FORM[form].R, 0, pen);
    }
  }
  if (f.have) *out = f.best;
  return f.have;
}

u32 turnout_points(const TurnoutFit *fit, double *x, double *y, u32 cap) {
  u32 n = 0;
  for (u32 j = 0; j < fit->pieces; j++) {
    const TurnoutPiece *p = &fit->piece[j];
    const double c = m_cos(p->h), s = m_sin(p->h);
    const u32 steps = (u32)(p->len * m_abs(p->k) / STEP) + 1;
    for (u32 i = j ? 1 : 0; i <= steps && n < cap; i++, n++) {
      const double l = p->len * i / steps;
      if (p->k == 0) { x[n] = p->x + l * c; y[n] = p->y + l * s; continue; }
      const double h = p->h + p->k * l;
      x[n] = p->x + (m_sin(h) - s) / p->k;
      y[n] = p->y - (m_cos(h) - c) / p->k;
    }
  }
  return n;
}

#pragma clang attribute pop
