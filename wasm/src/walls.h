/* walls.h — retaining walls beside roads (Stages 5.18r, 5.18s): finding one in readings of the ground across a road
 * and which samples along a line hold one (walls.c). shape.c finds them in a terrain tile's own mesh where nothing
 * better is known, and shapes them into it; the tunnels' thread measures them once per road line from the terrain's
 * finest level near the camera (js/engine/tunnels/wall-profiles.js, walls.c wall_profile), which every tile then takes.
 *
 * Beside a road of WALL_PRIORITY or more (a service road and up, every railway), the ground level with it (within
 * WALL_FLAT) out to a step of WALL_LEAST or more within WALL_RUN (sharp) or WALL_SOFT (soft: the mesh's triangles smear
 * a wall over metres where its vertices are sparse), which starts at most WALL_REACH past its level width, on through
 * the smear while the ground falls (or rises) WALL_ONTO a metre, and past which it goes on up (or down) by WALL_ON at
 * most over the next 2 m (else it is a bank or a rock face, which the faces cut); read every WALL_STEP out from the
 * level width's edge, WALL_N readings. Kept where it is seen along WALL_LEN of the line (a run of samples, at most
 * WALL_GAP apart, broken where it moves more than WALL_JUMP from one to the next), sharp at WALL_SEED of them at least
 * (a lone bank, soft all along, is none; a single sample between two that see it sees it too, a bend having turned its
 * probe off it), smoothed along it over WALL_SMOOTH (the mesh's zigzag, a vertex's spacing long, left out). The ground
 * is held at its height on either side of it over its zone: the step's own width beyond the wall either way (the
 * elevation model's smear), WALL_ZONE at least.
 */
#ifndef WALLS_H
#define WALLS_H

#include "core.h"

#define WALL_PRIORITY 38.0
#define WALL_LEAST 1.5
#define WALL_RUN 1.0
#define WALL_SOFT 2.0
#define WALL_ONTO 0.3
#define WALL_SEED 2u
#define WALL_FLAT 0.5
#define WALL_REACH 6.0
#define WALL_ON 1.0
#define WALL_STEP 0.5
#define WALL_N 25
#define WALL_LEN 6.0
#define WALL_GAP 4.5
#define WALL_JUMP 1.0
#define WALL_SMOOTH 10.0
#define WALL_ZONE 0.6
/* A sample's step along a line (shape.c's and the tunnels' thread's: SAMPLE_STEP, wall-profiles.js STEP). */
#define WALL_SAMPLE 2.0

/* A wall found across a road: how far past its level width it stands (where the ground crosses the height halfway up
 * it), the ground's height on its road's side and past it, and how far either side of it the ground is held at those
 * (its zone). */
typedef struct { double w, near, far, zone; } WallFound;

/* A wall in readings h[0 .. WALL_N) taken every WALL_STEP out from a road's level width (h[0] at its edge), the road's
 * height `zc`, its step WALL_LEAST within `run` metres: 1 with *f filled, else 0. */
int wall_find(const double *h, double zc, double run, WallFound *f);

/* Which of a line's n samples (s rising) hold a wall on one side: W its distance past the level width (-1 none), N, F
 * and Z its heights and zone, K 1 where it was sharp. Single samples missed are filled in, runs too short or never sharp
 * dropped (W -1), the rest smoothed within. `tmp`: n doubles. */
void wall_runs(const double *s, double *W, double *N, double *F, double *Z, const double *K, u32 n, double *tmp);

#endif
