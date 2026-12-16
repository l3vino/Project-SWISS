/* turnouts.h — a railway switch's branch as a real turnout (Stage 5.18y): see turnouts.c. */
#ifndef TURNOUTS_H
#define TURNOUTS_H

#include "core.h"

/* Everything is in a switch's frame: metres, its node at the origin, the through track's leg (the way the branch
 * leaves beside) along +x, the branch to +y. */

/* Where a turnout may start, its toe: a point on the through track, its heading there (with its cosine and sine), and how many
 * metres that is back from the node along the through track. A crossover's far toe the same, its heading the way the fit
 * arrives there. */
typedef struct { double x, y, h, c, s, slide; } TurnoutPose;

/* A piece of a path: from (x, y) at heading h (radians, from +x towards +y), curving k (1/m, + towards +y), len m. */
typedef struct { double x, y, h, k, len; } TurnoutPiece;

/* Points a branch, and a leg, may have. */
#define TURNOUT_MAX_POINTS 64u

/* What a branch may become. */
typedef struct {
  const double *qx, *qy;   /* the branch's points from the node (point 0, at the origin) as far as they may change */
  u32 nq;
  const double *tx, *ty;   /* the through track's points, from its toe side to its leg's end */
  u32 nt, node;            /* which of them is the switch's node */
  const TurnoutPose *starts;
  u32 nstarts;
  u32 hard;                /* TURNOUT_* : what the branch's last point is */
  double heading;          /* TURNOUT_NODE: the branch's way on from its last point */
  const TurnoutPose *ends; /* TURNOUT_CROSSOVER: where the far switch's turnout may start */
  u32 nends;
  double endBend;          /* and its leg's curvature (turnout_leg_curvature, in its own frame) */
  double half;             /* how far along the branch it may land (a crossover's half, where each end has its own) */
} TurnoutInput;

#define TURNOUT_FREE 0u       /* the branch's last point is no node: land anywhere before it */
#define TURNOUT_NODE 1u       /* a node the branch runs on through (another switch on it): land on it or before */
#define TURNOUT_CROSSOVER 2u  /* the far switch of a crossover: its turnout and this one as one path, nothing else */
#define TURNOUT_STUB 3u       /* the track's end (a buffer stop): land before it, or run the turnout on to beside it */

/* The turnout found. */
typedef struct {
  TurnoutPiece piece[3];   /* its curve, a straight on, a curve onto the branch's way (an empty one left out) */
  u32 pieces;
  u32 resume;              /* the first of the branch's points kept after the path (nq: none) */
  u32 onResume;            /* the path ends on that point */
  double cost;             /* what counts against it: the less, the likelier it is (turnouts.c) */
} TurnoutFit;

/* A leg's curvature (1/m, + towards the branch) over a turnout, from its points from the node on: their offsets from +x
 * every 10 m out to 60 m fitted as y = k s^2 / 2, within a curve of 250 m either way. */
double turnout_leg_curvature(const double *lx, const double *ly, u32 n);

/* The best turnout for a branch; 0 where none fits. */
int turnout_fit(const TurnoutInput *in, TurnoutFit *out);

/* The path's points from its start to its end, every half degree of turn (at most `cap`); how many. */
u32 turnout_points(const TurnoutFit *fit, double *x, double *y, u32 cap);

#endif
