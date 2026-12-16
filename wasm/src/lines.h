/* lines.h — a vector tile's lines as mvt.c lays them out, before it cuts them into segments (Stage 5.18y): each line's
 * points in order along it, and the nodes its pieces meet at. switches.c changes them there.
 */
#ifndef LINES_H
#define LINES_H

#include "core.h"

/* A point of a line, in tile units. */
typedef struct {
  float x, y;
  u32 attr;     /* of the segment from it to the line's next point (ATTR_*, its one-way the line's way) */
  u32 node;     /* the node it is, where pieces end (NO_NODE: a point within a piece) */
} LinePoint;

#define NO_NODE 0xFFFFFFFFu

/* A line's points. */
typedef struct { LinePoint *pt; u32 count; } LineWay;

/* The parts of a segment's attributes read outside mvt.c (its whole layout is there). */
#define ATTR_KIND(a)       ((a) & 63u)
#define ATTR_BRUNNEL_SHIFT 6
#define ATTR_BRUNNEL(a)    (((a) >> ATTR_BRUNNEL_SHIFT) & 3u)   /* 0 none, 1 bridge, 2 tunnel, 3 ford */

/* The branches of the tile's railway switches as real turnouts (switches.c): lines changed get points of their own from
 * the arena. How many switches were given one.
 * @param ways, nways  the lines
 * @param nnodes       how many nodes their points name
 * @param turns        by kind: whether its switches are standard-gauge turnouts
 * @param extent, mpu  the tile's units across, metres a unit
 * @param found        how many switches there are */
u32 switches_curve(LineWay *ways, u32 nways, u32 nnodes, const u8 *turns, double extent, double mpu, u32 *found);

#endif
