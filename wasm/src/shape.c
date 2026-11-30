/* shape.c — roads, tracks, paths and railway beds cut into a terrain tile.
 *
 * swisstopo's elevation model has every road as a level ledge across the
 * slope it climbs (measured above Airolo: 0 to 13% across on 2 m data), but
 * the streamed terrain mesh keeps that ledge only in its finest levels; from
 * level 14 down the road lies on the bare hillside, tilted 26 to 79% (his
 * words: "if a road is on the side of a mountain, and it's really tilted
 * because of the terrain, delete the terrain above the road, so that road is
 * not tilted"). So a tile near the camera is reshaped as it is decoded, the
 * way Bruneton and Neyret shape terrain under vector features ("Real-time
 * rendering and editing of vector-based terrains", Eurographics 2008):
 *
 *   h = b · h_road + (1 − b) · h_terrain
 *
 * where h_road is the road's height along its centreline (its z-profile) and
 * b is 1 across the width held level and falls to 0 over a band on either
 * side: above the road the hillside is cut down to it, below it is filled up
 * to it. Their terrain is a height grid; this one is a triangle mesh, so the
 * mesh is first given vertices and edges exactly where the shape changes
 * (each piece's centreline, the edges of its level width, and the outer edges
 * of its bands) by splitting the triangles those lines cross. Every split
 * keeps the old surface exactly (a point on an edge or in a triangle gets the
 * height the flat triangle had there), so until the heights are changed the
 * mesh is the same terrain with more vertices; then every vertex takes the
 * height the rule gives it. The result is still one surface: roads are drawn
 * on it per pixel, physics stands on it (ground.c reshapes with the same
 * pieces, so it stands on exactly the triangles drawn), flights clear it.
 *
 * The z-profiles: the terrain under each line's centreline, as the mesh has
 * it (a coarse tile's surface can be a metre or two off, but level across
 * and at most that far off is what matters here); never steeper along the
 * line than its kind allows (a motorway 8%, a railway 4%: errors of a coarse
 * mesh are smoothed out); and where a line runs into a more important one
 * (a side road joining a main road on a slope, a road crossing a railway),
 * it takes that one's height there and leaves it at no more than its own
 * grade (Bruneton and Neyret enforce the same at junctions). Lines are shaped
 * most important first, so every line meets an already finished one.
 *
 * Bands: as wide as a 45° cut or a 34° fill (1:1.5) needs to reach the
 * terrain from the edge of the level width, so on a hillside steeper than
 * earth stands the face is steeper too, as rock is cut. Since Stage 5.16b
 * (his words: "try to soothen out the edgy slopes") the cross-section is
 * measured every SAMPLE_STEP metres along each line and smoothed along it
 * like the profile, where it used to be one band and one face per piece:
 * two pieces side by side could take faces of 45° and 76°, and the vertices
 * between them jumped by metres (the saw-teeth on the Gotthard road). The
 * face is rounded where it leaves the level width and where it meets the
 * ground (a cut's crest convex, a fill's toe concave, over ROUND metres:
 * US highway practice rounds over 1.5 to 3 m), and a line of vertices runs
 * along each crest, so the top of a cut is a clean curve, not the zigzag of
 * whatever triangles were there. A piece whose terrain is already level
 * across (most of a town) changes nothing and is not inserted at all.
 * Where the bands of several roads reach a point, the surfaces each would
 * make alone are blended (see the vertex rule), so one road's face never
 * stops in a wall where another's begins.
 *
 * Distances along a line (the pieces' s0, s1) are true distances along it
 * from its start in its vector tile (js/formats/vector-tile.js
 * segmentArcs), rising along every line: the profiles and the
 * cross-sections are sampled and smoothed by them.
 *
 * Tile edges (Stage 5.16c): each tile is cut on its own, from its own
 * ground, but where two meet both must give the vertices on the edge the
 * same heights. Every line inserted stops INSET short of the edge, so the
 * vertices there are the tile's own, which the tile beyond has too; and
 * within BORDER_FADE of an edge the rule gives way to one made only of what
 * both tiles have (edge_dz): the road's height along the edge fitted to the
 * ground on the edge (fit_edges). A tall fill or a deep cut is made steeper
 * rather than wider (SPREAD, band_for).
 *
 * Pins: where a line comes off a bridge, the render thread knows the height
 * of the bridge's deck there (swisstopo's 3D bridge, as drawn) and how it
 * slopes, and sends them as a pin, a piece of negative priority: the line's
 * profile takes that height there, goes on at the deck's grade, and eases
 * back onto its own over a ramp that changes its grade by PIN_GRADE at most
 * (between PIN_RAMP and PIN_RAMP_MOST metres), so the road meets the deck
 * instead of dipping with the ground under the bridge's last metres. A
 * deck more than PIN_MOST off the road's own height there does not meet
 * it (a viaduct ending in the air over a road beneath) and is left alone.
 * Where a line goes into a tunnel (Stage 5.17d), the tunnel's floor at its
 * portal is pinned the same way (its side ±2: js/engine/vector/portals.js),
 * and always met: the line is the tunnel's own road, so its cut is carved
 * into the slope down to the floor, the portal at its end, however far the
 * hillside's face rises over it there. A piece's end at such a pin ends
 * square (Stage 5.17f): nothing beyond it is in its width or its faces, and
 * the ground steps to its own over END_SHARP there, so the level does not
 * round on into the hill over the tube (it laid the ground over a tube's
 * first metres flat at the road's height). Side ±3 pins the same way
 * without that: an open cutting's points between its ends. Side 4 (Stage
 * 5.18n) is a floor: a way crossing over a tunnel's tube near its portal,
 * where the bare ground under it has the tunnel's cut (the elevation model
 * leaves out what bridges it: a road over an underpass's mouth dipped 5.6 m
 * into it), is held at least at the tube's top over `hold` metres of its
 * line either way (a floor pin's grade field), eased back onto its own
 * beyond as a pin is; never lowered, and no junction's height pulls it down
 * there (it passes over).
 * Given profiles (Stage 5.18d): each tile cut a line's height from its own
 * mesh, and tiles of different levels of detail disagree by up to ~1.7 m,
 * so a railway's track stepped where they met. A railway line now comes
 * with its profile, made once from the terrain's finest level along it
 * (js/engine/tunnels/rail-profiles.js, wasm/src/profile.c) and the same for
 * every tile it crosses: the line takes its height from that, not from the
 * mesh (not smoothed again, not anchored to other lines; pins still apply,
 * the same in every tile), a piece of it is left as it is only where the
 * ground is level across and within GIVEN_TOL of it, and on the tile's
 * edges its height is fitted to it rather than to the ground on the edge,
 * so both tiles give the edge one height, whatever their levels.
 *
 * Walls (Stage 5.18r): the elevation model has the retaining walls beside
 * town roads as steps a metre wide (by Locarno's Piazza Grande 196.7 m to
 * 200.1 m within 1 m), but the mesh's triangles zigzag along them, smear
 * them over metres where its vertices are sparse (2 to 3.5 m along the same
 * wall in the level-16 tile), and a road's faces made banks of them. Where
 * the ground beside a road (a service road and up, a railway) lies level
 * with it out to such a step and lies on past it (no bank, no rock face going
 * on up: WALL_*), the step is a wall: measured every sample along the line
 * (wall_at: where the ground crosses halfway up it), kept where it runs
 * WALL_LEN along it and is sharp at two samples at least, and smoothed along
 * it. Lines go in along its foot and its top WALL_THICK beyond (near
 * vertical); the vertex rule holds the ground out to its foot at the road's
 * height (as a pavement), past its top at the ground's height beyond it over
 * WALL_ZONE, and the road has no face on that side (wall_beside: nor round a
 * piece's end, where the piece before or after it decides). Its foot's and
 * top's vertices are marked (the two least cut marks, WALL_FOOT_CODE and
 * WALL_TOP_CODE), so the shader draws it as concrete. It stands whole up to
 * the tile's edge: only the edge's own vertices, which the tile beyond has
 * too, keep the edge rule (which knows no walls), so between two tiles' walls
 * the elevation model's step shows over the INSET either side. A wall whose
 * road lies in the tile beyond is not found (each tile reads only the roads
 * inside it).
 *
 * Every vertex on a face is marked (m->face: cut or fill, and how much), so
 * the shader colours faces from the ground beside them rather than from the
 * photo's road and kerb smeared over them.
 */

#include "qm.h"
#include "walls.h"

/* Optimised for size: this runs once a tile on a decode thread, and every
 * thread downloads and compiles the wasm at its start. */
#pragma clang attribute push (__attribute__((minsize)), apply_to = function)

#define NONE 0xFFFFFFFFu
#define Q 32767.0
/* Quantized units: points this close are one point. Positions end up as
 * whole units, so anything finer than half of one is lost anyway, and
 * snapping to it keeps triangles from turning into slivers that rounding
 * would flip (a unit is 0.6 cm on a level-18 tile, 1.9 cm on a level-15). */
#define EPS 0.75
#define CUT_SLOPE 1.0             /* tan 45° */
#define FILL_SLOPE 0.6667         /* tan 34°: 1:1.5 */
#define BAND_MIN 0.5              /* metres */
#define BAND_MAX 25.0
/* A piece whose ground across its level width rises or falls less than
 * this (a fraction of its half-width; a road's own camber is 2 to 3%), and
 * never less than LEVEL_MIN metres, is already level and left as it is. */
#define LEVEL_SLOPE 0.04
#define LEVEL_MIN 0.05
#define BAND_LINE 1.0             /* metres: a band narrower than this gets no line of its own */
#define PROBE 4.0                 /* metres beyond the level width the hillside's slope is read over */
#define FACE_MOST 4.0             /* the steepest face, rise per metre (76°) */
#define SAMPLE_STEP 2.0           /* metres between profile samples along a line */
#define SAMPLE_X 16u              /* values a sample has across its line: band, face, meet; a wall, its far height, sharp, its
                                   * near height, its zone (left, right) */
#define SMOOTH 6.0                /* metres either way the profile is smoothed over */
#define GAP 4.5                   /* metres between samples beyond which a line has left the tile */
#define MITRE_MOST 2.0            /* an offset line's corner reaches at most this many offsets out */
#define XS_SMOOTH 6.0             /* metres either way a cross-section (band, face, crest) is smoothed over */
#define XS_STEP 6.0               /* metres between the points of a crest or band line along a piece */
#define ROUND 1.5                 /* metres over which a face is rounded into the ground (FHWA's default 5 ft) */
#define FOOT 0.5                  /* metres over which a face leaves the level width */
#define EARTH_CUT 0.7             /* a hillside steeper than this (35°) is cut as rock, earth at 45° */
#define EARTH_FILL 0.5            /* and one falling away steeper than this (27°) is filled as rock */
#define CREST_LINE 0.8            /* metres: a crest nearer the level width gets no line of its own */
#define PIN_RAMP 12.0             /* metres: a pin eases back onto the profile over this at least */
#define PIN_GRADE 0.06            /* and changes the grade by this at most */
#define PIN_RAMP_MOST 40.0        /* but over this at most */
#define PIN_MOST 5.0              /* metres: a deck this far off the road's own height does not meet it */
#define PIN_LOOK 15.0             /* metres on a deck's ground side where the road's own height is read for that */
#define GIVEN_REACH 1.0           /* metres past a given profile's ends it still answers for (Stage 5.18d) */
#define GIVEN_TOL 0.05            /* metres a piece's ground may stray from its given height and be left as it is */
#define PORTAL_HOLD 3.0           /* metres out of a tunnel's portal its pin holds the line, against a junction's height */
#define FLOOR_SIDE 3.5            /* a pin's side beyond this is a floor (side 4: see the top), ±2 and ±3 a portal's */
/* Walls (Stages 5.18r, 5.18s; see the top and walls.h): looked for in the tile's own mesh (wall_at) where the ground
 * PROBE or WALL_FAR out stands WALL_LEAST off a road's level width's edge, never within WALL_PORTAL of a tunnel's portal
 * or of a floor's hold (the tunnel's own walls stand there); a run's first and last samples' wall reaching WALL_PAST
 * beyond them (a line's measured points WALL_MEASURED apart at most follow on from each other); its lines straight on
 * where it bends WALL_STRAIGHT at most; it stands WALL_THICK across (near vertical: steeper than any face cut into rock,
 * FACE_MOST, by which the shader tells it). */
#define WALL_FAR ((WALL_N - 1) * WALL_STEP)
#define WALL_PORTAL 40.0
#define WALL_PAST 1.0
#define WALL_MEASURED 2.5
#define WALL_STRAIGHT 0.03
#define WALL_THICK 0.05
/* Its vertices' marks (m->face): its foot 129, its top 130, a face barely marked (terrain.wgsl WALL_FOOT, WALL_TOP). */
#define WALL_FOOT_CODE 129u
#define WALL_TOP_CODE 130u
#define END_SHARP 0.3             /* metres beyond a square end the ground is its own again (a line there) */
#define SPREAD 6.0                /* metres: a face is made steeper (up to FACE_MOST) rather than reach out further than this */
#define BORDER_FADE 8.0           /* metres from the tile's edge over which the cut gives way to the edge rule */
#define EDGE_BAND 8.0             /* the edge rule: metres beyond the level width its faces reach at most */
#define EDGE_FACE 1.0             /* and their slope where they leave it (steepening outwards, so they meet any ground) */
#define EDGE_TOL 0.1              /* metres the ground may stray from a road's height on the edge and be left as it is */
#define EDGE_FIT 9u               /* points along the edge a road's height there is fitted to */
#define FIT_CORE 0.5              /* within this share of its half-width of its middle, where it can be (else over all of it) */
#define INSET 0.5                 /* metres from the tile's edge every line inserted stops: its vertices there stay the tile's own */

/* ---- a triangulation that can be split ------------------------------------ */

typedef struct {
  double *x, *y, *z;        /* quantized u and v, height in metres */
  u8 *fresh;                /* 1 for a vertex added here */
  u32 *vtri;                /* a triangle containing the vertex */
  u32 n, cap;
  u32 *t;                   /* 3 vertices per triangle, counter-clockwise seen from above */
  u32 *adj;                 /* 3 per triangle: the neighbour across edge k (vertex k to k+1) */
  u32 tn, tcap;
  u32 last;                 /* where the last search ended: the next one starts there */
  int oom;
} Tin;

static void *take(u32 bytes, int *oom) {
  u32 off = arena_alloc(bytes ? bytes : 16u);
  if (!off) { *oom = 1; return 0; }
  return PTR(off);
}

/* Word copies: memcpy in core.c is a byte loop. */
static void copy_words(void *dst, const void *src, u32 bytes) {
  u32 *d = (u32 *)dst;
  const u32 *s = (const u32 *)src;
  for (u32 i = 0, n = bytes >> 2; i < n; i++) d[i] = s[i];
  for (u32 i = bytes & ~3u; i < bytes; i++) ((u8 *)dst)[i] = ((const u8 *)src)[i];
}

static int grow_vertices(Tin *T, u32 need) {
  if (need <= T->cap) return 1;
  u32 cap = T->cap * 2u;
  if (cap < need) cap = need;
  double *x = (double *)take(cap * 8u, &T->oom), *y = (double *)take(cap * 8u, &T->oom), *z = (double *)take(cap * 8u, &T->oom);
  u8 *fr = (u8 *)take(cap, &T->oom);
  u32 *vt = (u32 *)take(cap * 4u, &T->oom);
  if (T->oom) return 0;
  copy_words(x, T->x, T->n * 8u); copy_words(y, T->y, T->n * 8u); copy_words(z, T->z, T->n * 8u);
  copy_words(fr, T->fresh, T->n); copy_words(vt, T->vtri, T->n * 4u);
  T->x = x; T->y = y; T->z = z; T->fresh = fr; T->vtri = vt; T->cap = cap;
  return 1;
}

static int grow_triangles(Tin *T, u32 need) {
  if (need <= T->tcap) return 1;
  u32 cap = T->tcap * 2u;
  if (cap < need) cap = need;
  u32 *t = (u32 *)take(cap * 12u, &T->oom), *a = (u32 *)take(cap * 12u, &T->oom);
  if (T->oom) return 0;
  copy_words(t, T->t, T->tn * 12u); copy_words(a, T->adj, T->tn * 12u);
  T->t = t; T->adj = a; T->tcap = cap;
  return 1;
}

INLINE double orient(double ax, double ay, double bx, double by, double cx, double cy) {
  return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
}

/* The neighbour `tri` points to `from` across some edge: now to `to`. */
static void repoint(Tin *T, u32 tri, u32 from, u32 to) {
  if (tri == NONE) return;
  for (u32 k = 0; k < 3; k++) if (T->adj[tri * 3 + k] == from) { T->adj[tri * 3 + k] = to; return; }
}

static u32 add_vertex(Tin *T, double x, double y, double z) {
  if (!grow_vertices(T, T->n + 1u)) return NONE;
  u32 v = T->n++;
  T->x[v] = x; T->y[v] = y; T->z[v] = z;
  T->fresh[v] = 1;
  T->vtri[v] = NONE;
  return v;
}

static void set_tri(Tin *T, u32 t, u32 a, u32 b, u32 c, u32 na, u32 nb, u32 nc) {
  T->t[t * 3] = a; T->t[t * 3 + 1] = b; T->t[t * 3 + 2] = c;
  T->adj[t * 3] = na; T->adj[t * 3 + 1] = nb; T->adj[t * 3 + 2] = nc;
}

/* Splits edge k of triangle t (from its vertex k to k + 1) at (x, y), and
 * the triangle across it; the new vertex keeps the surface's height there. */
static u32 split_edge(Tin *T, u32 t, u32 k, double x, double y) {
  if (!grow_triangles(T, T->tn + 2u)) return NONE;
  u32 A = T->t[t * 3 + k], B = T->t[t * 3 + (k + 1) % 3], C = T->t[t * 3 + (k + 2) % 3];
  u32 s = T->adj[t * 3 + k], nBC = T->adj[t * 3 + (k + 1) % 3], nCA = T->adj[t * 3 + (k + 2) % 3];
  double ex = T->x[B] - T->x[A], ey = T->y[B] - T->y[A], l2 = ex * ex + ey * ey;
  double f = l2 > 0 ? ((x - T->x[A]) * ex + (y - T->y[A]) * ey) / l2 : 0.5;
  if (f < 0) f = 0;
  if (f > 1) f = 1;
  u32 w = add_vertex(T, T->x[A] + ex * f, T->y[A] + ey * f, T->z[A] + (T->z[B] - T->z[A]) * f);
  if (w == NONE) return NONE;
  u32 t1 = T->tn++;
  if (s == NONE) {
    set_tri(T, t, A, w, C, NONE, t1, nCA);
    set_tri(T, t1, w, B, C, NONE, nBC, t);
    repoint(T, nBC, t, t1);
  } else {
    u32 k2 = 0;
    while (k2 < 3 && !(T->t[s * 3 + k2] == B && T->t[s * 3 + (k2 + 1) % 3] == A)) k2++;
    if (k2 == 3) { T->oom = 2; return NONE; }   /* not a manifold edge */
    u32 D = T->t[s * 3 + (k2 + 2) % 3];
    u32 nAD = T->adj[s * 3 + (k2 + 1) % 3], nDB = T->adj[s * 3 + (k2 + 2) % 3];
    u32 s1 = T->tn++;
    set_tri(T, t, A, w, C, s1, t1, nCA);
    set_tri(T, t1, w, B, C, s, nBC, t);
    set_tri(T, s, B, w, D, t1, s1, nDB);
    set_tri(T, s1, w, A, D, t, nAD, s);
    repoint(T, nBC, t, t1);
    repoint(T, nAD, s, s1);
    T->vtri[D] = s;
  }
  T->vtri[A] = t; T->vtri[B] = t1; T->vtri[C] = t; T->vtri[w] = t;
  return w;
}

/* Splits triangle t at a point inside it. */
static u32 split_triangle(Tin *T, u32 t, double x, double y) {
  if (!grow_triangles(T, T->tn + 2u)) return NONE;
  u32 A = T->t[t * 3], B = T->t[t * 3 + 1], C = T->t[t * 3 + 2];
  u32 nAB = T->adj[t * 3], nBC = T->adj[t * 3 + 1], nCA = T->adj[t * 3 + 2];
  /* The height the flat triangle has there. */
  double d = orient(T->x[A], T->y[A], T->x[B], T->y[B], T->x[C], T->y[C]);
  double la = orient(x, y, T->x[B], T->y[B], T->x[C], T->y[C]) / d;
  double lb = orient(T->x[A], T->y[A], x, y, T->x[C], T->y[C]) / d;
  double z = la * T->z[A] + lb * T->z[B] + (1 - la - lb) * T->z[C];
  u32 w = add_vertex(T, x, y, z);
  if (w == NONE) return NONE;
  u32 t1 = T->tn++, t2 = T->tn++;
  set_tri(T, t, A, B, w, nAB, t1, t2);
  set_tri(T, t1, B, C, w, nBC, t2, t);
  set_tri(T, t2, C, A, w, nCA, t, t1);
  repoint(T, nBC, t, t1);
  repoint(T, nCA, t, t2);
  T->vtri[A] = t; T->vtri[B] = t; T->vtri[C] = t1; T->vtri[w] = t;
  return w;
}

/* The triangle containing (x, y), walking from the last one found. */
static u32 locate(Tin *T, double x, double y) {
  u32 t = T->last < T->tn ? T->last : 0;
  for (u32 step = 0; step < T->tn * 2u + 64u; step++) {
    const u32 *v = &T->t[t * 3];
    u32 next = NONE;
    for (u32 j = 0; j < 3; j++) {
      u32 k = (step + j) % 3;   /* a rotating first edge: no walking in circles */
      u32 a = v[k], b = v[(k + 1) % 3];
      if (orient(T->x[a], T->y[a], T->x[b], T->y[b], x, y) < -1e-7) { next = T->adj[t * 3 + k]; break; }
    }
    if (next == NONE) break;    /* inside, or past the tile's edge: the nearest there is */
    t = next;
  }
  T->last = t;
  return t;
}

/* The height of the surface at (x, y), as the mesh now is. */
static double height_at(Tin *T, double x, double y) {
  if (x < 0) x = 0;
  if (x > Q) x = Q;
  if (y < 0) y = 0;
  if (y > Q) y = Q;
  u32 t = locate(T, x, y);
  u32 A = T->t[t * 3], B = T->t[t * 3 + 1], C = T->t[t * 3 + 2];
  double d = orient(T->x[A], T->y[A], T->x[B], T->y[B], T->x[C], T->y[C]);
  if (d == 0) return T->z[A];
  double la = orient(x, y, T->x[B], T->y[B], T->x[C], T->y[C]) / d;
  double lb = orient(T->x[A], T->y[A], x, y, T->x[C], T->y[C]) / d;
  return la * T->z[A] + lb * T->z[B] + (1 - la - lb) * T->z[C];
}

/* A vertex at (x, y): an existing one within EPS, else a new one splitting
 * the edge or the triangle it lies on. */
static u32 insert_point(Tin *T, double x, double y) {
  u32 t = locate(T, x, y);
  const u32 *v = &T->t[t * 3];
  for (u32 k = 0; k < 3; k++) {
    double dx = T->x[v[k]] - x, dy = T->y[v[k]] - y;
    if (dx * dx + dy * dy < EPS * EPS) return v[k];
  }
  for (u32 k = 0; k < 3; k++) {
    u32 a = v[k], b = v[(k + 1) % 3];
    double ex = T->x[b] - T->x[a], ey = T->y[b] - T->y[a], l = m_sqrt(ex * ex + ey * ey);
    if (l <= 0) continue;
    double dist = orient(T->x[a], T->y[a], T->x[b], T->y[b], x, y) / l;
    double f = ((x - T->x[a]) * ex + (y - T->y[a]) * ey) / (l * l);
    if (dist < EPS && f > 0 && f < 1) return split_edge(T, t, k, x, y);
  }
  return split_triangle(T, t, x, y);
}

/* Where vertex v sits in triangle t, or 3. */
INLINE u32 corner(const Tin *T, u32 t, u32 v) {
  return T->t[t * 3] == v ? 0u : T->t[t * 3 + 1] == v ? 1u : T->t[t * 3 + 2] == v ? 2u : 3u;
}

/* The triangle round v that the way from v towards (qx, qy) enters; its
 * corner index of v comes back in *at. */
static u32 fan_towards(Tin *T, u32 v, double qx, double qy, u32 *at) {
  u32 start = T->vtri[v];
  if (start == NONE || corner(T, start, v) == 3) return NONE;
  double vx = T->x[v], vy = T->y[v];
  for (int dir = 0; dir < 2; dir++) {
    u32 t = start;
    for (u32 guard = 0; guard < 256 && t != NONE; guard++) {
      u32 i = corner(T, t, v);
      if (i == 3) break;
      u32 B = T->t[t * 3 + (i + 1) % 3], C = T->t[t * 3 + (i + 2) % 3];
      double ob = orient(vx, vy, T->x[B], T->y[B], qx, qy);
      double oc = orient(vx, vy, T->x[C], T->y[C], qx, qy);
      if (ob >= 0 && oc <= 0) { *at = i; return t; }
      /* Counter-clockwise round v across the edge into v, clockwise across the one out of it. */
      u32 next = dir == 0 ? T->adj[t * 3 + (i + 2) % 3] : T->adj[t * 3 + i];
      if (next == start) break;
      t = next;
    }
  }
  return NONE;
}

/* Inserts the segment from (px, py) to (qx, qy) as a chain of edges. The
 * vertices along it, in order, go to `chain` (at most `most`); returns how
 * many. */
static u32 insert_segment(Tin *T, double px, double py, double qx, double qy, u32 *chain, u32 most) {
  u32 vp = insert_point(T, px, py);
  if (vp == NONE) return 0;
  u32 vq = insert_point(T, qx, qy);
  if (vq == NONE) return 0;
  u32 count = 0;
  if (count < most) chain[count++] = vp;
  u32 v = vp;
  for (u32 guard = 0; guard < 65536 && v != vq && !T->oom; guard++) {
    qx = T->x[vq]; qy = T->y[vq];
    u32 i, t = fan_towards(T, v, qx, qy, &i);
    if (t == NONE) break;
    u32 B = T->t[t * 3 + (i + 1) % 3], C = T->t[t * 3 + (i + 2) % 3];
    double vx = T->x[v], vy = T->y[v];
    double dx = qx - vx, dy = qy - vy, len = m_sqrt(dx * dx + dy * dy);
    if (len < EPS) break;
    u32 next = NONE;
    if (B == vq || C == vq) next = vq;
    else {
      /* Straight through a corner of the triangle: on to it. */
      double ob = orient(vx, vy, T->x[B], T->y[B], qx, qy) / len;
      double oc = orient(vx, vy, T->x[C], T->y[C], qx, qy) / len;
      if (m_abs(ob) < EPS && (T->x[B] - vx) * dx + (T->y[B] - vy) * dy > 0) next = B;
      else if (m_abs(oc) < EPS && (T->x[C] - vx) * dx + (T->y[C] - vy) * dy > 0) next = C;
      else {
        /* Through the far edge, B to C. */
        double ex = T->x[C] - T->x[B], ey = T->y[C] - T->y[B];
        double den = dx * ey - dy * ex;
        if (den == 0) break;
        double s = ((T->x[B] - vx) * dy - (T->y[B] - vy) * dx) / den;
        double el = m_sqrt(ex * ex + ey * ey);
        if (s * el < EPS) next = B;
        else if ((1 - s) * el < EPS) next = C;
        else next = split_edge(T, t, (i + 1) % 3, T->x[B] + ex * s, T->y[B] + ey * s);
      }
    }
    if (next == NONE || next == v) break;
    v = next;
    if (count < most) chain[count++] = v;
  }
  return count;
}

/* Twice the area of a triangle in whole quantized units (positive
 * counter-clockwise), exactly. */
INLINE i64 area_q(const u16 *U, const u16 *V, u32 a, u32 b, u32 c) {
  return ((i64)U[b] - (i64)U[a]) * ((i64)V[c] - (i64)V[a]) - ((i64)V[b] - (i64)V[a]) * ((i64)U[c] - (i64)U[a]);
}

/* A directed edge's slot in a hash table: mixed, so the low bits used see both ends. */
INLINE u32 edge_hash(u32 a, u32 b) {
  u32 h = a * 73856093u ^ b * 19349663u;
  h ^= h >> 16; h *= 0x85ebca6bu; h ^= h >> 13;
  return h;
}

/* Holes left where slivers were dropped (Stage 5.17d, his words: "you can
 * still see through spots, like if terrain is missing"): rounded to whole
 * units, a fan of slivers along near parallel lines can fold so that no flip
 * or merge mends it, and dropping them left a gap a few centimetres wide and
 * metres long (one above Airolo, 11 m). Every edge only one triangle has,
 * not on the tile's border, is part of such a hole's rim: the rims are
 * followed round (the triangles' edges run clockwise round a hole) and each
 * hole is filled by cutting off ears (a corner whose triangle turns the
 * hole's way and holds no other corner of it), so the surface is closed
 * again; the heights are the corners' own. Holes longer than HOLE_MOST
 * corners are left alone (none such was ever made). */
#define HOLE_MOST 64u

static int on_border(const u16 *U, const u16 *V, u32 a, u32 b) {
  return (U[a] == 0 && U[b] == 0) || (V[a] == 0 && V[b] == 0) || (U[a] == (u16)Q && U[b] == (u16)Q) || (V[a] == (u16)Q && V[b] == (u16)Q);
}

static u32 *close_holes(u32 *tris, u32 *count, const u16 *U, const u16 *V, u32 *closed, int *oom) {
  const u32 tn = *count;
  u32 cap = 16, bits = 4;
  while (cap < tn * 6u) { cap <<= 1; bits++; }
  (void)bits;
  u32 *ka = (u32 *)take(cap * 4u, oom), *kb = (u32 *)take(cap * 4u, oom);
  if (*oom) return tris;
  for (u32 i = 0; i < cap; i++) ka[i] = NONE;
  /* Every directed edge. */
  for (u32 t = 0; t < tn; t++) for (u32 k = 0; k < 3; k++) {
    u32 a = tris[t * 3 + k], b = tris[t * 3 + (k + 1) % 3], h = edge_hash(a, b) & (cap - 1u);
    while (ka[h] != NONE && !(ka[h] == a && kb[h] == b)) h = (h + 1u) & (cap - 1u);
    ka[h] = a; kb[h] = b;
  }
  /* The rims: edges whose reverse no triangle has; from each one's end, the next. */
  u32 nrim = 0;
  for (u32 t = 0; t < tn; t++) for (u32 k = 0; k < 3; k++) {
    u32 a = tris[t * 3 + k], b = tris[t * 3 + (k + 1) % 3], h = edge_hash(b, a) & (cap - 1u);
    while (ka[h] != NONE && !(ka[h] == b && kb[h] == a)) h = (h + 1u) & (cap - 1u);
    if (ka[h] == NONE && !on_border(U, V, a, b)) nrim++;
  }
  *closed = 0;
  if (!nrim) return tris;
  u32 *ra = (u32 *)take(nrim * 4u + 4u, oom), *rb = (u32 *)take(nrim * 4u + 4u, oom);
  u8 *used = (u8 *)take(nrim + 4u, oom);
  u32 *loop = (u32 *)take((HOLE_MOST + 1u) * 4u, oom);
  /* As many triangles again as there are rim edges, at most (k - 2 per hole of k). */
  u32 *out = (u32 *)take((tn + nrim) * 12u, oom);
  if (*oom) return tris;
  nrim = 0;
  for (u32 t = 0; t < tn; t++) for (u32 k = 0; k < 3; k++) {
    u32 a = tris[t * 3 + k], b = tris[t * 3 + (k + 1) % 3], h = edge_hash(b, a) & (cap - 1u);
    while (ka[h] != NONE && !(ka[h] == b && kb[h] == a)) h = (h + 1u) & (cap - 1u);
    if (ka[h] == NONE && !on_border(U, V, a, b)) { ra[nrim] = a; rb[nrim] = b; used[nrim] = 0; nrim++; }
  }
  for (u32 i = 0; i < tn * 3u; i++) out[i] = tris[i];
  u32 n = tn;
  for (u32 s = 0; s < nrim; s++) {
    if (used[s]) continue;
    /* Round the rim from edge s: the hole's corners, in the order its rim runs (clockwise round it). */
    u32 len = 0, e = s, ok = 0;
    while (len < HOLE_MOST) {
      used[e] = 1;
      loop[len++] = ra[e];
      if (rb[e] == ra[s]) { ok = 1; break; }
      u32 next = NONE;
      for (u32 q = 0; q < nrim; q++) if (!used[q] && ra[q] == rb[e]) { next = q; break; }
      if (next == NONE) break;
      e = next;
    }
    if (!ok || len < 3) continue;
    /* Counter-clockwise round the hole: the rim backwards. Ears cut off while any is left. */
    for (u32 i = 0; i < len / 2; i++) { u32 x = loop[i]; loop[i] = loop[len - 1 - i]; loop[len - 1 - i] = x; }
    u32 left = len, guard = 0;
    while (left > 3 && guard++ < HOLE_MOST * HOLE_MOST) {
      u32 cut = NONE;
      for (u32 i = 0; i < left && cut == NONE; i++) {
        u32 a = loop[(i + left - 1) % left], b = loop[i], c = loop[(i + 1) % left];
        if (area_q(U, V, a, b, c) <= 0) continue;
        int inside = 0;
        for (u32 j = 0; j < left && !inside; j++) {
          u32 p = loop[j];
          if (p == a || p == b || p == c) continue;
          inside = area_q(U, V, a, b, p) >= 0 && area_q(U, V, b, c, p) >= 0 && area_q(U, V, c, a, p) >= 0;
        }
        if (!inside) cut = i;
      }
      if (cut == NONE) break;
      out[n * 3] = loop[(cut + left - 1) % left]; out[n * 3 + 1] = loop[cut]; out[n * 3 + 2] = loop[(cut + 1) % left];
      n++;
      for (u32 i = cut; i + 1 < left; i++) loop[i] = loop[i + 1];
      left--;
    }
    if (left == 3 && area_q(U, V, loop[0], loop[1], loop[2]) > 0) {
      out[n * 3] = loop[0]; out[n * 3 + 1] = loop[1]; out[n * 3 + 2] = loop[2];
      n++;
    }
    (*closed)++;
  }
  *count = n;
  return out;
}

/* The part of the segment a to b inside the box [x0, x1] x [y0, y1], as
 * fractions of it; 0 if none. */
static int clip_box(double ax, double ay, double bx, double by, double x0, double y0, double x1, double y1, double *t0, double *t1) {
  double dx = bx - ax, dy = by - ay;
  double p[4] = { -dx, dx, -dy, dy }, q[4] = { ax - x0, x1 - ax, ay - y0, y1 - ay };
  *t0 = 0; *t1 = 1;
  for (int k = 0; k < 4; k++) {
    if (p[k] == 0) { if (q[k] < 0) return 0; continue; }
    double r = q[k] / p[k];
    if (p[k] < 0) { if (r > *t1) return 0; if (r > *t0) *t0 = r; }
    else { if (r < *t0) return 0; if (r < *t1) *t1 = r; }
  }
  return *t1 - *t0 > 1e-9;
}

/* The part inside the tile's square. */
INLINE int clip_square(double ax, double ay, double bx, double by, double *t0, double *t1) {
  return clip_box(ax, ay, bx, by, 0, 0, Q, Q, t0, t1);
}

/* ---- lines and their z-profiles ------------------------------------------- */

/* How a face from the edge of the level width meets the ground: up where
 * the ground there is `rise` metres above the middle (a cut), down where it
 * is below (a fill), the ground going on outwards at `slope` (rise per
 * metre, up positive). Earth is cut at 45° and filled at 1:1.5 unless the
 * hillside itself is steeper than earth stands (EARTH_CUT, EARTH_FILL):
 * then the face is steeper than it by half again, as cuts in rock are (and
 * swissALTI3D's own road cuts: at 2,190 m above Airolo the ground rises 6 m
 * in the first metre beside the road), at most FACE_MOST. Gives the face's
 * slope, how far out it meets the ground (`meet`: a cut's crest, a fill's
 * toe), and the band: past that by a fifth and by the rounding, so the band
 * is never too narrow (one too wide costs nothing: the face meets the
 * ground first). */
static double band_for(double rise, double slope, double *face, double *meet) {
  int cut = rise > 0;
  double out = cut ? slope : -slope;          /* how the ground goes on away from the road */
  double least = cut ? CUT_SLOPE : FILL_SLOPE;
  double f = out < (cut ? EARTH_CUT : EARTH_FILL) ? least : 1.5 * out;
  if (f < least) f = least;
  /* A tall fill or a deep cut is steeper rather than wider: a face that
   * would reach out more than SPREAD metres is made as steep as reaching
   * that far needs (a retaining wall, a rock cut; a 19 m fill over the
   * cliff beside the Gotthard road above Airolo spread 25 m as an earth
   * bank, 5.16b), up to FACE_MOST. */
  double need = m_abs(rise);
  if (out + need / SPREAD > f) f = out + need / SPREAD;
  if (f > FACE_MOST) f = FACE_MOST;
  *face = f;
  double gap = f - out;
  double m = gap > 0.05 ? need / gap : BAND_MAX;
  if (m > BAND_MAX) m = BAND_MAX;
  *meet = m;
  double band = gap > 0.05 ? 1.2 * m + 0.3 : BAND_MAX;
  if (band < m + ROUND) band = m + ROUND;
  return band < BAND_MIN ? BAND_MIN : band > BAND_MAX ? BAND_MAX : band;
}

/* A wall beside a road (see walls.h) in the tile's own mesh: at (x, y) (quantized units), out along (nx, ny) (a metre
 * out, in quantized units) from `half` metres off its middle, the road's height there `zc`, its step WALL_LEAST within
 * `run` metres: 1 with *f filled, else 0. */
static int wall_at(Tin *T, double x, double y, double nx, double ny, double half, double zc, double run, WallFound *f) {
  double h[WALL_N];
  for (u32 i = 0; i < WALL_N; i++) { const double o = half + i * WALL_STEP; h[i] = height_at(T, x + nx * o, y + ny * o); }
  return wall_find(h, zc, run, f);
}

/* Whether a road's ground across it at (x, y) (quantized units; nx, ny a metre to its left; its level width `half`,
 * its height `zc`, the ground at its level width's edges zl and zr) stands WALL_LEAST off its edge PROBE or WALL_FAR
 * further out on either side, where a wall may stand (wall_at reads it closely only there). */
static int wall_probe(Tin *T, double x, double y, double nx, double ny, double half, double zl, double zr, u32 side) {
  const double sg = side ? -1.0 : 1.0, z0 = side ? zr : zl;
  const double a = half + PROBE, b = half + WALL_FAR;
  return m_abs(height_at(T, x + sg * nx * a, y + sg * ny * a) - z0) >= WALL_LEAST ||
         m_abs(height_at(T, x + sg * nx * b, y + sg * ny * b) - z0) >= WALL_LEAST;
}

/* Smooth minimum and maximum (polynomial, Quilez): equal to min and max
 * where a and b are more than k apart, a rounded joint where they are not. */
INLINE double smin(double a, double b, double k) {
  double lo = a < b ? a : b;
  if (k <= 0) return lo;
  double h = k - m_abs(a - b);
  if (h <= 0) return lo;
  h /= k;
  return lo - h * h * k * 0.25;
}
INLINE double smax(double a, double b, double k) { return -smin(-a, -b, k); }
INLINE double ease01(double t) { t = t < 0 ? 0 : t > 1 ? 1 : t; return t * t * (3 - 2 * t); }

/* Whether samples j - 1 and j of a line follow on from each other: in
 * order along it, and GAP apart at most (a line can leave the tile and come
 * back far on). */
INLINE int follows(const double *s, u32 j) { double d = s[j] - s[j - 1]; return d >= 0 && d <= GAP; }

/* Along a line's samples (s ascending): `out` gets each value's tent
 * average over r metres either way, of the most within r first when
 * `most`; only across samples that follow on from each other. `tmp`:
 * scratch. */
static void smooth_along(const double *s, const double *in, double *out, double *tmp, u32 n, double r, int most) {
  const double *src = in;
  if (most) {
    for (u32 i = 0; i < n; i++) {
      double v = in[i];
      for (u32 j = i; j > 0 && follows(s, j) && s[i] - s[j - 1] <= r; j--) if (in[j - 1] > v) v = in[j - 1];
      for (u32 j = i; j + 1 < n && follows(s, j + 1) && s[j + 1] - s[i] <= r; j++) if (in[j + 1] > v) v = in[j + 1];
      tmp[i] = v;
    }
    src = tmp;
  }
  for (u32 i = 0; i < n; i++) {
    double z = src[i], w = 1.0;
    for (u32 j = i; j > 0 && follows(s, j) && s[i] - s[j - 1] < r; j--) {
      double k = 1.0 - (s[i] - s[j - 1]) / r;
      z += k * src[j - 1]; w += k;
    }
    for (u32 j = i; j + 1 < n && follows(s, j + 1) && s[j + 1] - s[i] < r; j++) {
      double k = 1.0 - (s[j + 1] - s[i]) / r;
      z += k * src[j + 1]; w += k;
    }
    out[i] = z / w;
  }
}

typedef struct {
  u32 first, count;         /* its samples in the profile arrays */
  float priority, grade;
  u32 done;
  u32 given;                /* its heights come from its given profile (Stage 5.18d): not smoothed, not anchored */
} LineProfile;

/* A piece, ready to measure against: in metres from its start. */
typedef struct {
  double ax, ay;            /* start, quantized units */
  double ux, uy;            /* along it, a unit vector in metres */
  double len;               /* metres */
  double half, bandL, bandR;
  double faceL, faceR;      /* the slope of the face out of each side (rise or fall per metre) */
  double s0, s1;
  double in0, in1;          /* the stretch of s inside the tile (its profile is sampled only there) */
  u32 line;                 /* index into the line table */
  u32 used;                 /* inserted (not already level) */
  u32 level;                /* in the tile and level already: its width is left as it is */
  u32 crosses;              /* the tile's edges it crosses (bits: west, east, south, north): the tiles beyond have it too */
  u32 fit;                  /* the tile's edges its level width reaches (bits: west, east, south, north): */
  double fz[4], fg[4];      /* its height there, z = fz + fg * (metres along it from its start), fitted to the ground on the edge, */
  double fa[4], fb[4];      /* over this stretch along it (where the level width lies on the edge) */
  u32 k0, k1;               /* its line's profile samples that cover it */
  u32 gFirst, gCount;       /* its line's given profile points (Stage 5.18d; gCount 0: none) */
  u32 sq0, sq1;             /* its start, its end square (Stage 5.17f: at a tunnel's portal pin, side ±2, on its line) */
  u32 prev, next;           /* the pieces before and after it in its run (NONE: its run ends there) */
  u32 wallOnly;             /* level already, shaped for a wall beside it alone (5.18r): no level width's edges of its own */
  u32 mFirst, mCount;       /* its line's measured walls (5.18s; mCount 0: none, its walls looked for in the tile's mesh) */
  u32 cuts;                 /* bits: its run's square start, its square end near enough that its width or faces would
                             * reach past them; nothing beyond such an end (the plane across it) is in them */
  double cx[2], cy[2];      /* each such end, quantized units, */
  double cux[2], cuy[2];    /* and the way out of it, a unit vector in metres */
} Prep;

/* Where distance s falls among a line's profile samples [k0, k1]: the two
 * samples either side and how far between (several arrays share it). */
typedef struct { u32 a, b; double f; } At;
static void profile_find(const double *ps, u32 k0, u32 k1, double s, At *at) {
  if (s <= ps[k0] || k1 <= k0) { at->a = at->b = k0; at->f = 0; return; }
  if (s >= ps[k1]) { at->a = at->b = k1; at->f = 0; return; }
  u32 lo = k0, hi = k1;
  while (hi - lo > 1) { u32 mid = (lo + hi) >> 1; if (ps[mid] <= s) lo = mid; else hi = mid; }
  double s0 = ps[lo], s1 = ps[hi];
  at->a = lo; at->b = hi; at->f = s1 > s0 ? (s - s0) / (s1 - s0) : 0;
}
INLINE double at_value(const At *at, const double *v) { return v[at->a] + (v[at->b] - v[at->a]) * at->f; }

/* Height of a line's profile at distance s along it. */
static double profile_at(const LineProfile *L, const double *ps, const double *pz, double s) {
  u32 a = L->first, n = L->count;
  if (n == 0) return 0;
  if (s <= ps[a]) return pz[a];
  if (s >= ps[a + n - 1]) return pz[a + n - 1];
  u32 lo = 0, hi = n - 1;
  while (hi - lo > 1) { u32 mid = (lo + hi) >> 1; if (ps[a + mid] <= s) lo = mid; else hi = mid; }
  double s0 = ps[a + lo], s1 = ps[a + hi];
  double f = s1 > s0 ? (s - s0) / (s1 - s0) : 0;
  return pz[a + lo] + (pz[a + hi] - pz[a + lo]) * f;
}

/* The distance along its line of the point `along` metres into a piece,
 * kept to the stretch inside the tile: a point near the tile's edge can lie
 * beside the part of a piece that leaves it, where the line's profile has
 * no samples (the next ones may be where it comes back, far on). */
INLINE double piece_s(const Prep *P, double along) {
  double s = P->s0 + (P->s1 - P->s0) * (P->len > 0 ? along / P->len : 0);
  return s < P->in0 ? P->in0 : s > P->in1 ? P->in1 : s;
}

/* A line's given height at distance s along it (Stage 5.18d, see the top), from its points either side, into *z; 0
 * where it has none there: more than GIVEN_REACH before its first point or past its last, or beside a break. */
static int given_at(const ProfilePoint *g, u32 first, u32 count, double s, double *z) {
  if (!count) return 0;
  const ProfilePoint *p = g + first;
  const u32 last = count - 1u;
  if (s < p[0].s - GIVEN_REACH || s > p[last].s + GIVEN_REACH) return 0;
  u32 lo = 0, hi = last;
  if (s <= p[0].s) hi = 0;
  else if (s >= p[last].s) lo = last;
  else while (hi - lo > 1u) { u32 mid = (lo + hi) >> 1; if (p[mid].s <= s) lo = mid; else hi = mid; }
  const double za = p[lo].z, zb = p[hi].z;
  if (za != za || zb != zb) return 0;
  const double f = p[hi].s > p[lo].s ? (s - p[lo].s) / (p[hi].s - p[lo].s) : 0;
  *z = za + (zb - za) * f;
  return 1;
}

/* A piece's given height `along` metres into it (not kept to the tile: its edges are fitted before that is known). */
INLINE int given_along(const Prep *P, const ProfilePoint *g, double along, double *z) {
  return P->gCount && given_at(g, P->gFirst, P->gCount, P->s0 + (P->s1 - P->s0) * (P->len > 0 ? along / P->len : 0), z);
}

/* Where a point is against a piece: distance across (metres, signed: left
 * of its direction positive) and along (metres from its start, clamped). */
INLINE void measure(const Prep *P, double mu, double mv, double x, double y, double *across, double *along) {
  double dx = (x - P->ax) * mu, dy = (y - P->ay) * mv;
  double t = dx * P->ux + dy * P->uy;
  for (u32 e = 0; P->cuts && e < 2; e++) {
    if ((P->cuts >> e & 1u) && (x - P->cx[e]) * mu * P->cux[e] + (y - P->cy[e]) * mv * P->cuy[e] > 0.01) {
      *across = 1e9; *along = t < 0 ? 0 : t > P->len ? P->len : t; return;
    }
  }
  if (t < 0) t = 0;
  if (t > P->len) t = P->len;
  double cx = dx - P->ux * t, cy = dy - P->uy * t;
  double d = m_sqrt(cx * cx + cy * cy);
  *across = (P->ux * cy - P->uy * cx) >= 0 ? d : -d;
  *along = t;
}

/* A small sort, for medians. */
static void sort_small(double *a, u32 n) {
  for (u32 i = 1; i < n; i++) { double v = a[i]; u32 j = i; while (j > 0 && a[j - 1] > v) { a[j] = a[j - 1]; j--; } a[j] = v; }
}

/* Where a piece's level width lies on each of the tile's edges, and the
 * road's height along it there, fitted to the ground on the edge (which the
 * tile beyond has too, between the vertices both came with): level across,
 * at a grade no steeper than the road's kind, by Theil and Sen's median of
 * slopes, so a wall or a cliff that reaches into the width at the edge (the
 * Gotthard road's retaining walls above Airolo) does not drag it off. For
 * pieces that cross an edge, and for those beside one whose width reaches
 * over it: the tile beyond has them too, though their middles may not reach
 * it. */
static void fit_edges(Tin *T, Prep *P, double grade, double mu, double mv, const ProfilePoint *given) {
  const double ax = P->ax * mu, ay = P->ay * mv;      /* metres */
  const double bx = ax + P->ux * P->len, by = ay + P->uy * P->len;
  const double h = P->half;
  for (u32 e = 0; e < 4; e++) {
    /* The edge as points (x0 + t ex, y0 + t ey), t from 0 to its length L, metres. */
    const int vertical = e < 2;
    const double L = vertical ? Q * mv : Q * mu;
    const double x0 = e == 1 ? Q * mu : 0, y0 = e == 3 ? Q * mv : 0;
    const double ex = vertical ? 0 : 1, ey = vertical ? 1 : 0;
    /* Too far off for the width to reach it. */
    if (vertical ? ((ax < bx ? ax : bx) - h > x0 || (ax > bx ? ax : bx) + h < x0)
                 : ((ay < by ? ay : by) - h > y0 || (ay > by ? ay : by) + h < y0)) continue;
    /* Where on the edge the width lies: the distance to the piece is convex
     * along the edge, so the stretch within `h` is one, round its nearest
     * point (found by thirds, then each end by halves). */
#define DIST(t) ({ double px_ = x0 + ex * (t) - ax, py_ = y0 + ey * (t) - ay, q_ = px_ * P->ux + py_ * P->uy; \
                   if (q_ < 0) q_ = 0; if (q_ > P->len) q_ = P->len; double cx_ = px_ - P->ux * q_, cy_ = py_ - P->uy * q_; \
                   m_sqrt(cx_ * cx_ + cy_ * cy_); })
    double lo = 0, hi = L;
    for (u32 it = 0; it < 40; it++) {
      double m1 = lo + (hi - lo) / 3, m2 = hi - (hi - lo) / 3;
      if (DIST(m1) <= DIST(m2)) hi = m2; else lo = m1;
    }
    const double tmid = 0.5 * (lo + hi);
    if (DIST(tmid) > h) continue;
    /* The stretch within `r` of the piece round its nearest point. */
    double t0, t1, c0 = 1, c1 = 0;
    for (u32 pass = 0; pass < 2; pass++) {
      const double r = pass ? h * FIT_CORE : h;
      if (DIST(tmid) > r) break;
      double a0 = 0, a1 = tmid, b0 = tmid, b1 = L;
      if (DIST(0) > r) for (u32 it = 0; it < 30; it++) { double m = 0.5 * (a0 + a1); if (DIST(m) > r) a0 = m; else a1 = m; }
      else a1 = 0;
      if (DIST(L) > r) for (u32 it = 0; it < 30; it++) { double m = 0.5 * (b0 + b1); if (DIST(m) > r) b1 = m; else b0 = m; }
      else b0 = L;
      if (pass) { c0 = a1; c1 = b0; } else { t0 = a1; t1 = b0; }
    }
#undef DIST
    if (t1 - t0 < 0.1) continue;
    /* The ground there (along the middle part, where the road surely is,
     * when the middle reaches the edge), and how far along the piece each
     * point is; the stretch along it the whole width covers. */
    const double f0 = c1 - c0 >= 0.1 ? c0 : t0, f1 = c1 - c0 >= 0.1 ? c1 : t1;
    double sg[EDGE_FIT], zg[EDGE_FIT], tmp[EDGE_FIT * (EDGE_FIT - 1) / 2];
    double smin_ = 1e30, smax_ = -1e30;
    for (u32 k = 0; k < 2; k++) {
      double t = k ? t1 : t0, px = x0 + ex * t, py = y0 + ey * t;
      double sk = (px - ax) * P->ux + (py - ay) * P->uy;
      if (sk < smin_) smin_ = sk;
      if (sk > smax_) smax_ = sk;
    }
    /* (A line with a given profile, Stage 5.18d: that, not the ground, so tiles of any levels give the edge one
     * height.) */
    for (u32 k = 0; k < EDGE_FIT; k++) {
      double t = f0 + (f1 - f0) * (k + 0.5) / EDGE_FIT;
      double px = x0 + ex * t, py = y0 + ey * t;
      sg[k] = (px - ax) * P->ux + (py - ay) * P->uy;
      if (!given_along(P, given, sg[k], &zg[k])) zg[k] = height_at(T, px / mu, py / mv);
    }
    double fmin = sg[0], fmax = sg[0];
    for (u32 k = 1; k < EDGE_FIT; k++) { if (sg[k] < fmin) fmin = sg[k]; if (sg[k] > fmax) fmax = sg[k]; }
    double g = 0;
    if (fmax - fmin > 0.5) {
      u32 np = 0;
      for (u32 i = 0; i < EDGE_FIT; i++) for (u32 j = i + 1; j < EDGE_FIT; j++) {
        double ds = sg[j] - sg[i];
        if (m_abs(ds) > 0.05) tmp[np++] = (zg[j] - zg[i]) / ds;
      }
      if (np) { sort_small(tmp, np); g = np & 1 ? tmp[np / 2] : 0.5 * (tmp[np / 2 - 1] + tmp[np / 2]); }
      const double most = grade + 0.02;
      if (g > most) g = most;
      if (g < -most) g = -most;
    }
    for (u32 k = 0; k < EDGE_FIT; k++) tmp[k] = zg[k] - g * sg[k];
    sort_small(tmp, EDGE_FIT);
    P->fz[e] = tmp[EDGE_FIT / 2];
    P->fg[e] = g;
    P->fa[e] = smin_; P->fb[e] = smax_;
    P->fit |= 1u << e;
  }
}

/* The edge rule (see the vertex rule in qm_shape): what the pieces whose
 * level widths reach the tile's edge `bit` make of the ground at a point
 * near it, from nothing but what the tile beyond that edge has too: the
 * pieces, the road's height along the edge (fit_edges), and the ground at
 * the point itself (on the edge, a vertex both tiles came with). Inside a
 * level width, the ground is held to within EDGE_TOL of the road's height;
 * beyond, to within a face that leaves it at EDGE_FACE and steepens
 * outwards without bound by EDGE_BAND, so it meets any ground by then.
 * Several pieces: the most important level width, then the nearest; else
 * their faces blended as the vertex rule blends bands. The change, or 0 with
 * *found clear where no piece reaches. Pieces are taken in any order: each
 * tile lists them in its own. */
typedef struct { const double *s, *z, *g; const u32 *line; const u8 *portal, *floor; u32 n; } Pins;

/* Metres over which a pin `delta` metres off the road eases back onto it (see the top). */
static double pin_ramp(double delta) {
  double ramp = m_abs(delta) / PIN_GRADE;
  return ramp < PIN_RAMP ? PIN_RAMP : ramp > PIN_RAMP_MOST ? PIN_RAMP_MOST : ramp;
}

/* A floor pin's hold on its line `d` metres along it from the pin (Stage 5.18n): whole over its hold, eased away over
 * `ramp` beyond. */
static double floor_weight(double d, double hold, double ramp) {
  d = m_abs(d) - hold;
  return d <= 0 ? 1.0 : d >= ramp ? 0.0 : 1.0 - ease01(d / ramp);
}

/* How far (metres) point c of a line's points (quantized units) lies off the straight line from point a to point b. */
static double off_line(const double *x, const double *y, u32 a, u32 b, u32 c, double mu, double mv) {
  const double ex = (x[b] - x[a]) * mu, ey = (y[b] - y[a]) * mv, px = (x[c] - x[a]) * mu, py = (y[c] - y[a]) * mv;
  const double l2 = ex * ex + ey * ey;
  double t = l2 > 0 ? (px * ex + py * ey) / l2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const double dx = px - ex * t, dy = py - ey * t;
  return m_sqrt(dx * dx + dy * dy);
}

/* A wall's foot or top line (5.18r) from (ax, ay) to (bx, by), quantized units, clipped `iu`, `iv` in from the tile's
 * edges, into the mesh; its vertices marked `mark` (1 its foot, 2 its top) in *marks (each vertex times 4, plus the
 * mark; grown in the arena). 0 where the arena ran out. */
static int wall_line(Tin *T, double ax, double ay, double bx, double by, double iu, double iv, u32 *chain, u32 chainCap,
                     u32 **marks, u32 *nmarks, u32 *markCap, u32 mark) {
  double t0, t1;
  if (!clip_box(ax, ay, bx, by, iu, iv, Q - iu, Q - iv, &t0, &t1)) return 1;
  const u32 got = insert_segment(T, ax + (bx - ax) * t0, ay + (by - ay) * t0, ax + (bx - ax) * t1, ay + (by - ay) * t1, chain, chainCap);
  if (*nmarks + got > *markCap) {
    int oom = 0;
    const u32 cap = (*nmarks + got) * 2u;
    u32 *m2 = (u32 *)take(cap * 4u, &oom);
    if (oom) return 0;
    copy_words(m2, *marks, *nmarks * 4u);
    *marks = m2; *markCap = cap;
  }
  for (u32 g = 0; g < got; g++) (*marks)[(*nmarks)++] = chain[g] * 4u + mark;
  return 1;
}

/* Whether s along line l is within WALL_PORTAL of a tunnel's portal pin or of a floor's hold (no walls there: the
 * tunnel's own walls stand there, see WALL_*). */
static int near_tunnel(const Pins *p, u32 l, double s) {
  for (u32 q = 0; q < p->n; q++) {
    if (p->line[q] != l || !(p->portal[q] || p->floor[q])) continue;
    if (m_abs(s - p->s[q]) < WALL_PORTAL + (p->floor[q] ? p->g[q] : 0)) return 1;
  }
  return 0;
}

/* A wall beside a road at a point along it (5.18r, 5.18s): metres from the road's middle to the wall (where the ground
 * crosses halfway up it), the ground's height on the road's side of it and past it, and how far either side of it the
 * ground is held at those (its zone: walls.h). */
typedef struct { double d, near, far, zone; } WallAt;

/* One side's walls found in the tile's own mesh, along every line's samples (5.18r): W the distance past the level
 * width (-1 none), N, F its heights, Z its zone, K 1 where sharp. */
typedef struct { double *W, *N, *F, *Z, *K; } WallSamples;

/* A piece's wall on one side at s along its line, from its line's samples either side of s: between them where both
 * have one, a run's first or last sample's own WALL_PAST beyond it. 0 where there is none. */
static int wall_here(const double *ps, const WallSamples *ws, const Prep *P, double s, WallAt *a) {
  At at;
  profile_find(ps, P->k0, P->k1, s, &at);
  const double wa = ws->W[at.a], wb = ws->W[at.b];
  if (wa >= 0 && wb >= 0) {
    const double f = at.f;
    a->d = P->half + wa + (wb - wa) * f;
    a->near = ws->N[at.a] + (ws->N[at.b] - ws->N[at.a]) * f;
    a->far = ws->F[at.a] + (ws->F[at.b] - ws->F[at.a]) * f;
    a->zone = ws->Z[at.a] + (ws->Z[at.b] - ws->Z[at.a]) * f;
    return 1;
  }
  u32 k;
  if (wa >= 0 && m_abs(s - ps[at.a]) <= WALL_PAST) k = at.a;
  else if (wb >= 0 && m_abs(ps[at.b] - s) <= WALL_PAST) k = at.b;
  else return 0;
  a->d = P->half + ws->W[k]; a->near = ws->N[k]; a->far = ws->F[k]; a->zone = ws->Z[k];
  return 1;
}

/* A measured point's four values on one side (WallPoint: d, near, far, zone in a row). */
INLINE const float *wall_side(const WallPoint *q, u32 side) { return side ? &q->dr : &q->dl; }

/* A line's wall on one side at s along it as measured (5.18s: its points w[first, first + count), by s): between the
 * points either side of s where both have one that side and lie WALL_MEASURED apart at most, a run's first or last
 * point's own WALL_PAST beyond it. 0 where there is none. */
static int measured_at(const WallPoint *w, u32 first, u32 count, double s, u32 side, WallAt *a) {
  if (!count) return 0;
  const WallPoint *p = w + first;
  u32 lo = 0, hi = count - 1u;
  if (s <= p[0].s) hi = 0;
  else if (s >= p[hi].s) lo = hi;
  else while (hi - lo > 1u) { const u32 mid = (lo + hi) >> 1; if (p[mid].s <= s) lo = mid; else hi = mid; }
  const float *A = wall_side(&p[lo], side), *B = wall_side(&p[hi], side);
  const int ha = A[0] >= 0, hb = B[0] >= 0;
  if (ha && hb && hi > lo && p[hi].s - p[lo].s <= WALL_MEASURED) {
    const double f = (s - p[lo].s) / (p[hi].s - p[lo].s);
    a->d = A[0] + (B[0] - A[0]) * f; a->near = A[1] + (B[1] - A[1]) * f;
    a->far = A[2] + (B[2] - A[2]) * f; a->zone = A[3] + (B[3] - A[3]) * f;
    return 1;
  }
  const float *C = ha && m_abs(s - p[lo].s) <= WALL_PAST ? A : hb && m_abs(p[hi].s - s) <= WALL_PAST ? B : 0;
  if (!C) return 0;
  a->d = C[0]; a->near = C[1]; a->far = C[2]; a->zone = C[3];
  return 1;
}

/* Whether a line's measured points (5.18s: w[first, first + count), by s; every WALL_SAMPLE where measured, walls or
 * none) cover its stretch lo..hi: one within WALL_PAST of either end, none more than WALL_MEASURED apart between. Where
 * they do not (the line not yet measured there, or too far from the camera), a piece's walls are the tile's to find. */
static int measured_covers(const WallPoint *w, u32 first, u32 count, double lo, double hi) {
  if (!count) return 0;
  const WallPoint *p = w + first;
  if (p[0].s > lo + WALL_PAST || p[count - 1u].s < hi - WALL_PAST) return 0;
  u32 i0 = 0;
  if (p[0].s <= lo) {
    u32 a = 0, b = count - 1u;
    while (b - a > 1u) { const u32 mid = (a + b) >> 1; if (p[mid].s <= lo) a = mid; else b = mid; }
    i0 = p[b].s <= lo ? b : a;
  }
  for (u32 j = i0; j + 1u < count && p[j].s < hi; j++) if (p[j + 1u].s - p[j].s > WALL_MEASURED) return 0;
  return 1;
}

/* A piece's wall at s on one side, from wherever it is known: its line's measured points (5.18s), or the tile's own
 * samples (5.18r). `ctx`: the samples (WallFrom). */
typedef struct { const double *ps; const WallSamples *ws; const WallPoint *walls; } WallFrom;
static int wall_of(const WallFrom *from, const Prep *P, double s, u32 side, WallAt *a) {
  return P->mCount ? measured_at(from->walls, P->mFirst, P->mCount, s, side, a) : wall_here(from->ps, &from->ws[side], P, s, a);
}

/* The points along a piece (metres along its line, rising) its wall's lines on one side run through: its ends (`lo`,
 * `hi`), and between them every sample or measured point with a wall that side, and where a run of them starts or ends
 * WALL_PAST before or after it. Into ss; how many (0 where there is no wall that side at all). */
static u32 wall_points(const WallFrom *from, const Prep *P, const LineProfile *Ln, u32 side, double lo, double hi, double *ss) {
  u32 np = 0;
  int any = 0;
  ss[np++] = lo;
  const u32 n = P->mCount ? P->mCount : P->k1 + 1u - P->k0;
  for (u32 j = 0; j < n; j++) {
    double sq;
    int starts, ends;
    if (P->mCount) {
      const WallPoint *p = from->walls + P->mFirst;
      if (wall_side(&p[j], side)[0] < 0) continue;
      sq = p[j].s;
      starts = j == 0 || wall_side(&p[j - 1u], side)[0] < 0 || p[j].s - p[j - 1u].s > WALL_MEASURED;
      ends = j + 1u == n || wall_side(&p[j + 1u], side)[0] < 0 || p[j + 1u].s - p[j].s > WALL_MEASURED;
    } else {
      const u32 q = P->k0 + j, last = Ln->first + Ln->count - 1u;
      const double *W = from->ws[side].W;
      if (W[q] < 0) continue;
      sq = from->ps[q];
      starts = q == Ln->first || W[q - 1u] < 0 || !follows(from->ps, q);
      ends = q == last || W[q + 1u] < 0 || !follows(from->ps, q + 1u);
    }
    any = 1;
    const double at3[3] = { starts ? sq - WALL_PAST : -1e30, sq, ends ? sq + WALL_PAST : -1e30 };
    for (u32 k = 0; k < 3; k++) if (at3[k] > ss[np - 1u] + 1e-3 && at3[k] < hi - 1e-3) ss[np++] = at3[k];
  }
  if (!any) return 0;
  ss[np++] = hi;
  return np;
}

/* The mitre at a corner between pieces A (before it) and B (after it), either of them 0: a unit normal to the left
 * scaled so the offset there is right on both, in quantized units a metre (as a run's corners: MITRE_MOST at most). */
static void wall_mitre(const Prep *A, const Prep *B, double mu, double mv, double *mx, double *my) {
  const double ax = A ? -A->uy : -B->uy, ay = A ? A->ux : B->ux;
  const double bx = B ? -B->uy : ax, by = B ? B->ux : ay;
  const double sx = ax + bx, sy = ay + by, sl = m_sqrt(sx * sx + sy * sy);
  const double nx = sl > 1e-6 ? sx / sl : bx, ny = sl > 1e-6 ? sy / sl : by;
  const double c = nx * bx + ny * by, scale = c > 1.0 / MITRE_MOST ? 1.0 / c : MITRE_MOST;
  *mx = nx * scale / mu; *my = ny * scale / mv;
}

/* Where a piece's wall lines go in (wall_lines): the mesh, how far in from the tile's edges, the marks. */
typedef struct {
  Tin *T;
  double iu, iv;                 /* quantized units in from the tile's edges the lines stop */
  u32 *chain, chainCap;
  u32 **marks, *nmarks, *markCap;
  double *wx, *wy, *tx, *ty;     /* scratch: a wall's foot's and top's points */
} WallSink;

/* A piece's wall on one side into the mesh (5.18r, 5.18s): its foot and its top WALL_THICK beyond, through the points
 * ss[0, np) along it where it has one, offset from its middle along its own normal and at its ends along the mitres
 * (m0 at its start, m1 at its end; quantized units a metre), `extra0`, `extra1` metres more there (a run's corners hold
 * its widest level width); straight on past a point within WALL_STRAIGHT of the line from the last one kept to the next
 * (most of them); the vertices on its foot and its top marked (wall_line). 0 where the arena ran out. */
static int wall_lines(const WallSink *k, const WallFrom *from, const Prep *P, const RoadPiece *R, u32 side, const double *ss,
                      u32 np, const double *m0, const double *m1, double extra0, double extra1, double mu, double mv) {
  const double sign = side ? -1.0 : 1.0, span = P->s1 - P->s0, pnx = -P->uy / mu, pny = P->ux / mv;
  u32 nk = 0;
  for (u32 j = 0; j <= np && !k->T->oom; j++) {
    WallAt a;
    if (j < np && wall_of(from, P, ss[j], side, &a)) {
      const double f = span != 0 ? (ss[j] - P->s0) / span : 0;
      const int start = f <= 1e-9, end = f >= 1 - 1e-9;
      const double px = R->u0 + (R->u1 - R->u0) * f, py = R->v0 + (R->v1 - R->v0) * f;
      const double nx = start ? m0[0] : end ? m1[0] : pnx, ny = start ? m0[1] : end ? m1[1] : pny;
      const double d = (a.d + (start ? extra0 : end ? extra1 : 0)) * sign, t = d + WALL_THICK * sign;
      k->wx[nk] = px + nx * d; k->wy[nk] = py + ny * d;
      k->tx[nk] = px + nx * t; k->ty[nk] = py + ny * t;
      nk++;
      continue;
    }
    for (u32 a0 = 0, b = 1; b < nk && !k->T->oom; b++) {
      int on = b + 1u < nk;
      for (u32 c = a0 + 1u; c <= b && on; c++) on = off_line(k->wx, k->wy, a0, b + 1u, c, mu, mv) <= WALL_STRAIGHT;
      if (on) continue;
      if (!wall_line(k->T, k->wx[a0], k->wy[a0], k->wx[b], k->wy[b], k->iu, k->iv, k->chain, k->chainCap, k->marks, k->nmarks, k->markCap, 1u) ||
          !wall_line(k->T, k->tx[a0], k->ty[a0], k->tx[b], k->ty[b], k->iu, k->iv, k->chain, k->chainCap, k->marks, k->nmarks, k->markCap, 2u))
        return 0;
      a0 = b;
    }
    nk = 0;
  }
  return 1;
}

/* Whether a point (quantized units) lies beside a piece (between the planes across its ends), or round the outside of
 * the bend where its run goes on into the next or the last piece (beyond both): where its wall reaches (5.18r). Round
 * its other ends, the ground lies beside the piece before or after it, whose wall it is if any (a wall starting a metre
 * into a piece reached round its start into the ground beside the one before, 4.6 m past its level width). */
static int wall_beside(const Prep *prep, const Prep *P, double mu, double mv, double x, double y) {
  const double t = (x - P->ax) * mu * P->ux + (y - P->ay) * mv * P->uy;
  if (t >= 0 && t <= P->len) return 1;
  const u32 n = t < 0 ? P->prev : P->next;
  if (n == NONE) return 0;
  const Prep *N = &prep[n];
  const double u = (x - N->ax) * mu * N->ux + (y - N->ay) * mv * N->uy;
  return t < 0 ? u > N->len : u < 0;
}

static double edge_dz(const Prep *prep, const RoadPiece *pieces, const Pins *pins, const ProfilePoint *given, const u32 *list,
                      u32 from, u32 to, u32 bit, double mu, double mv, double x, double y, double zt, int *found, int *onFace,
                      double *inFace) {
  double zLevel = 0, prLevel = 0, dLevel = 0, sLevel = 0;
  double sumW = 0, sumWD = 0, wMost = 0, inMost = 0;
  int level = 0;
  const u32 e = bit == 1u ? 0u : bit == 2u ? 1u : bit == 4u ? 2u : 3u;
  for (u32 b = from; b < to; b++) {
    const u32 i = list[b];
    const Prep *P = &prep[i];
    if (!(P->fit & bit)) continue;
    double across, along;
    measure(P, mu, mv, x, y, &across, &along);
    const double d = m_abs(across), in = d - P->half;
    if (in >= EDGE_BAND) continue;
    /* The road's height here: the fit, along the piece (not held to its
     * ends), carried at most a few metres past the stretch it was fitted on. */
    double sv = (x - P->ax) * mu * P->ux + (y - P->ay) * mv * P->uy;
    /* (A line with a given profile, Stage 5.18d: that profile at the point itself, held to exactly; the tile beyond
     * holds it there the same.) */
    double zr, tol = EDGE_TOL;
    if (given_along(P, given, sv, &zr)) tol = 0.0;
    else {
      if (sv < P->fa[e] - 4.0) sv = P->fa[e] - 4.0;
      if (sv > P->fb[e] + 4.0) sv = P->fb[e] + 4.0;
      zr = P->fz[e] + P->fg[e] * sv;
    }
    /* Where the line comes off a bridge near here, the deck's height, eased
     * in as the profile does it (the pins are the same for both tiles), and
     * at the deck itself no leeway. */
    if (pins->n && P->len > 0 && P->s1 != P->s0) {
      const double perS = (P->s1 - P->s0) / P->len, sl = P->s0 + sv * perS;
      double wBest = 0, zBest = 0, wFloor = 0, zFloor = zr;
      for (u32 q = 0; q < pins->n; q++) {
        if (pins->line[q] != P->line) continue;
        double road = P->fz[e] + P->fg[e] * ((pins->s[q] - P->s0) / perS), zg;
        if (P->gCount && given_at(given, P->gFirst, P->gCount, pins->s[q], &zg)) road = zg;   /* (as the profile is) */
        const double delta = pins->z[q] - road;
        /* (A floor lifts the road to it, never lowers it: Stage 5.18n.) */
        if (pins->floor[q]) {
          if (!(delta > 0) || !(pins->z[q] > zr)) continue;
          const double w = floor_weight(sl - pins->s[q], pins->g[q], pin_ramp(delta)), lifted = zr + (pins->z[q] - zr) * w;
          if (lifted > zFloor) { zFloor = lifted; if (w > wFloor) wFloor = w; }
          continue;
        }
        if (m_abs(delta) > PIN_MOST && !pins->portal[q]) continue;
        const double ramp = pin_ramp(delta), d = m_abs(sl - pins->s[q]);
        if (d >= ramp) continue;
        const double w = 1.0 - ease01(d / ramp);
        if (w > wBest) { wBest = w; zBest = pins->z[q] + pins->g[q] * (sl - pins->s[q]); }
      }
      zr += (zBest - zr) * wBest;
      tol *= 1.0 - wBest;
      if (zFloor > zr) { zr = zFloor; tol *= 1.0 - wFloor; }
    }
    const double lo = zr - tol, hi = zr + tol;
    if (in <= 0) {
      const double pr = pieces[i].priority;
      if (!level || pr > prLevel || (pr == prLevel && (d < dLevel || (d == dLevel && zr < sLevel)))) {
        zLevel = zt < lo ? lo : zt > hi ? hi : zt;
        prLevel = pr; dLevel = d; sLevel = zr;
      }
      level = 1;
      continue;
    }
    const double t = in / EDGE_BAND, reach = EDGE_FACE * in / (1.0 - t);
    const double zs = zt < lo - reach ? lo - reach : zt > hi + reach ? hi + reach : zt;
    const double dzs = zs - zt;
    if (m_abs(dzs) < 1e-6) continue;
    const double r = (1.0 - t) / (t > 1e-6 ? t : 1e-6), w = m_abs(dzs) * r * r;
    sumW += w; sumWD += w * dzs;
    if (w > wMost) { wMost = w; inMost = in; }
  }
  *found = level || sumW > 0;
  *onFace = !level && sumW > 0;
  if (*onFace) *inFace = inMost;
  return level ? zLevel - zt : sumW > 0 ? sumWD / sumW : 0;
}

/* The bucket grid pieces are found by: 32 x 32 cells over the tile. */
#define GRID 32u
#define CELL (32768.0 / GRID)

/* ---- the call ---------------------------------------------------------------- */

void qm_unit_metres(double west, double south, double east, double north, double *mu, double *mv) {
  double lat = 0.5 * (south + north) * DEG2RAD, sl = m_sin(lat), cl = m_cos(lat);
  double w = 1.0 - WGS84_E2 * sl * sl, rw = m_sqrt(w);
  double primeVertical = WGS84_A / rw, meridian = WGS84_A * (1.0 - WGS84_E2) / (w * rw);
  *mu = (east - west) * DEG2RAD * primeVertical * cl / Q;
  *mv = (north - south) * DEG2RAD * meridian / Q;
}

/**
 * Shapes a parsed tile in place. `mu`, `mv`: metres per quantized unit east
 * and north. The vertices the mesh had keep their numbers (so the tile's own
 * normals still belong to them); new ones follow, and `m->recompute` flags
 * every vertex whose normal must be worked out again.
 */
u32 qm_shape(QmMesh *m, const RoadPiece *pieces, u32 count, const ProfilePoint *given, u32 givenCount,
             const WallPoint *walls, u32 wallCount, double mu, double mv, ShapeStats *st) {
  memset(st, 0, sizeof(ShapeStats));
  st->pieces = count;
  st->vertices = m->vertexCount;
  st->triangles = m->triangleCount;
  if (!count) return 0;
  int oom = 0;
  const double hSpan = (double)m->maxHeight - (double)m->minHeight;

  /* The mesh, mutable. */
  Tin T;
  memset(&T, 0, sizeof(Tin));
  u32 n0 = m->vertexCount, tn0 = m->triangleCount;
  T.cap = n0 + n0 / 2u + 256u;
  T.tcap = tn0 + tn0 / 2u + 512u;
  T.x = (double *)take(T.cap * 8u, &oom); T.y = (double *)take(T.cap * 8u, &oom); T.z = (double *)take(T.cap * 8u, &oom);
  T.fresh = (u8 *)take(T.cap, &oom); T.vtri = (u32 *)take(T.cap * 4u, &oom);
  T.t = (u32 *)take(T.tcap * 12u, &oom); T.adj = (u32 *)take(T.tcap * 12u, &oom);
  if (oom) return (st->status = QM_OOM);
  for (u32 i = 0; i < n0; i++) {
    T.x[i] = m->u[i]; T.y[i] = m->v[i];
    T.z[i] = (double)m->minHeight + (m->h[i] / Q) * hSpan;
    T.fresh[i] = 0; T.vtri[i] = NONE;
  }
  T.n = n0;
  /* Triangles, counter-clockwise; adjacency through a table of directed edges. */
  u32 good = 0;
  for (u32 t = 0; t < tn0; t++) {
    u32 a = m->tris[t * 3], b = m->tris[t * 3 + 1], c = m->tris[t * 3 + 2];
    if (a >= n0 || b >= n0 || c >= n0 || a == b || b == c || c == a) continue;
    if (orient(T.x[a], T.y[a], T.x[b], T.y[b], T.x[c], T.y[c]) < 0) { u32 s = b; b = c; c = s; }
    T.t[good * 3] = a; T.t[good * 3 + 1] = b; T.t[good * 3 + 2] = c;
    good++;
  }
  T.tn = good;
  u32 hcap = 16;
  while (hcap < good * 6u) hcap <<= 1;
  u32 *hkey0 = (u32 *)take(hcap * 4u, &oom), *hkey1 = (u32 *)take(hcap * 4u, &oom), *hval = (u32 *)take(hcap * 4u, &oom);
  if (oom) return (st->status = QM_OOM);
  for (u32 i = 0; i < hcap; i++) hval[i] = NONE;
  for (u32 t = 0; t < good; t++) {
    for (u32 k = 0; k < 3; k++) {
      u32 a = T.t[t * 3 + k], b = T.t[t * 3 + (k + 1) % 3];
      u32 h = edge_hash(a, b) & (hcap - 1u);
      while (hval[h] != NONE) h = (h + 1u) & (hcap - 1u);
      hkey0[h] = a; hkey1[h] = b; hval[h] = t * 3 + k;
    }
    for (u32 k = 0; k < 3; k++) T.vtri[T.t[t * 3 + k]] = t;
  }
  for (u32 t = 0; t < good; t++) {
    for (u32 k = 0; k < 3; k++) {
      u32 a = T.t[t * 3 + k], b = T.t[t * 3 + (k + 1) % 3];
      u32 h = edge_hash(b, a) & (hcap - 1u), nb = NONE;
      while (hval[h] != NONE) {
        if (hkey0[h] == b && hkey1[h] == a) { nb = hval[h] / 3u; break; }
        h = (h + 1u) & (hcap - 1u);
      }
      T.adj[t * 3 + k] = nb;
    }
  }

  /* Lines: their order by priority, their profiles. */
  u32 maxLine = 0;
  for (u32 i = 0; i < count; i++) { u32 l = (u32)pieces[i].line; if (l > maxLine) maxLine = l; }
  if (maxLine > (1u << 22)) return (st->status = QM_BAD_COUNT);
  u32 *lineIndex = (u32 *)take((maxLine + 1u) * 4u, &oom);
  if (oom) return (st->status = QM_OOM);
  for (u32 i = 0; i <= maxLine; i++) lineIndex[i] = NONE;
  u32 nlines = 0;
  for (u32 i = 0; i < count; i++) { u32 l = (u32)pieces[i].line; if (lineIndex[l] == NONE) lineIndex[l] = nlines++; }
  LineProfile *lines = (LineProfile *)take(nlines * sizeof(LineProfile), &oom);
  Prep *prep = (Prep *)take(count * sizeof(Prep), &oom);
  if (oom) return (st->status = QM_OOM);
  memset(lines, 0, nlines * sizeof(LineProfile));
  /* The given profiles (Stage 5.18d), by line: each a run of points with its number, in order along it. */
  u32 *gFirst = (u32 *)take(nlines * 4u + 4u, &oom), *gCount = (u32 *)take(nlines * 4u + 4u, &oom);
  if (oom) return (st->status = QM_OOM);
  for (u32 l = 0; l < nlines; l++) gFirst[l] = gCount[l] = 0;
  for (u32 i = 0; i < givenCount;) {
    const float id = given[i].line;
    u32 j = i + 1u;
    while (j < givenCount && given[j].line == id) j++;
    if (id >= 0 && (u32)id <= maxLine && lineIndex[(u32)id] != NONE) { gFirst[lineIndex[(u32)id]] = i; gCount[lineIndex[(u32)id]] = j - i; }
    i = j;
  }
  /* The measured walls (Stage 5.18s), by line likewise. */
  u32 *mFirst = (u32 *)take(nlines * 4u + 4u, &oom), *mCount = (u32 *)take(nlines * 4u + 4u, &oom);
  if (oom) return (st->status = QM_OOM);
  for (u32 l = 0; l < nlines; l++) mFirst[l] = mCount[l] = 0;
  for (u32 i = 0; i < wallCount;) {
    const float id = walls[i].line;
    u32 j = i + 1u;
    while (j < wallCount && walls[j].line == id) j++;
    if (id >= 0 && (u32)id <= maxLine && lineIndex[(u32)id] != NONE) { mFirst[lineIndex[(u32)id]] = i; mCount[lineIndex[(u32)id]] = j - i; }
    i = j;
  }
  /* The pins, by line and distance along: the pieces near one are shaped even where level already. */
  u32 npins = 0;
  for (u32 i = 0; i < count; i++) if (pieces[i].priority < 0) npins++;
  double *pinS = (double *)take(npins * 8u + 8u, &oom), *pinZ = (double *)take(npins * 8u + 8u, &oom), *pinG = (double *)take(npins * 8u + 8u, &oom);
  u32 *pinL = (u32 *)take(npins * 4u + 4u, &oom);
  u8 *pinP = (u8 *)take(npins + 4u, &oom), *pinQ = (u8 *)take(npins + 4u, &oom), *pinF = (u8 *)take(npins + 4u, &oom);
  u8 *linePortal = (u8 *)take(nlines + 4u, &oom);   /* a line with a tunnel's portal pin on it */
  if (oom) return (st->status = QM_OOM);
  memset(linePortal, 0, nlines + 4u);
  npins = 0;
  for (u32 i = 0; i < count; i++) {
    if (pieces[i].priority >= 0) continue;
    const double side = m_abs(pieces[i].half);
    pinS[npins] = pieces[i].s0; pinZ[npins] = pieces[i].s1; pinG[npins] = pieces[i].grade;
    pinL[npins] = lineIndex[(u32)pieces[i].line];
    pinF[npins] = side > FLOOR_SIDE;                    /* a floor over a tube (its grade: its hold; see the top) */
    pinP[npins] = side > 1.5 && !pinF[npins];          /* a tunnel's portal (see the top) */
    pinQ[npins] = pinP[npins] && side < 2.5;           /* and a piece ending there ends square */
    if (pinP[npins]) linePortal[pinL[npins]] = 1;
    npins++;
  }
  const Pins pinSet = { pinS, pinZ, pinG, pinL, pinP, pinF, npins };

  /* Each piece measured; the ones whose ground is already level across are left out. */
  for (u32 i = 0; i < count; i++) {
    const RoadPiece *R = &pieces[i];
    Prep *P = &prep[i];
    P->line = lineIndex[(u32)R->line];
    P->used = 0;
    P->level = 0;
    P->sq0 = P->sq1 = 0;
    P->prev = P->next = NONE;
    P->wallOnly = 0;
    P->cuts = 0;
    P->crosses = 0;
    P->fit = 0;
    P->k0 = P->k1 = 0;
    P->gFirst = P->gCount = 0;
    P->mFirst = P->mCount = 0;
    if (R->priority < 0) continue;            /* a pin (see the top): applied with the profiles */
    LineProfile *L = &lines[P->line];
    if (R->priority > L->priority) L->priority = R->priority;
    L->grade = R->grade;
    P->ax = R->u0; P->ay = R->v0;
    double dx = (R->u1 - R->u0) * mu, dy = (R->v1 - R->v0) * mv;
    P->len = m_sqrt(dx * dx + dy * dy);
    P->ux = P->len > 0 ? dx / P->len : 1; P->uy = P->len > 0 ? dy / P->len : 0;
    P->half = m_abs(R->half); P->s0 = R->s0; P->s1 = R->s1;
    P->gFirst = gFirst[P->line]; P->gCount = gCount[P->line];
    if (P->gCount) L->given = 1;
    if (R->priority >= WALL_PRIORITY && measured_covers(walls, mFirst[P->line], mCount[P->line], P->s0 < P->s1 ? P->s0 : P->s1, P->s0 < P->s1 ? P->s1 : P->s0)) {
      P->mFirst = mFirst[P->line]; P->mCount = mCount[P->line];
    }
    for (u32 q = 0; q < npins; q++) {
      if (!pinQ[q] || pinL[q] != P->line) continue;
      if (m_abs(pinS[q] - R->s0) < 0.05) P->sq0 = 1;
      if (m_abs(pinS[q] - R->s1) < 0.05) P->sq1 = 1;
    }
    P->bandL = P->bandR = BAND_MIN;
    P->faceL = P->faceR = 0;
    if (P->len >= 0.05) fit_edges(&T, P, R->grade, mu, mv, given);
    double t0, t1;
    if (P->len < 0.05 || !clip_square(R->u0, R->v0, R->u1, R->v1, &t0, &t1)) continue;
    {
      double a = R->s0 + (R->s1 - R->s0) * t0, b = R->s0 + (R->s1 - R->s0) * t1;
      P->in0 = a < b ? a : b; P->in1 = a < b ? b : a;
    }
    {
      /* Which edges it crosses (where it enters and where it leaves). One
       * that ends on the edge does not cross it. */
      u32 bits = 0;
      for (u32 e = 0; e < 2; e++) {
        double f = e ? t1 : t0;
        if (e ? !(f < 1 - 1e-9) : !(f > 1e-9)) continue;
        double ex = R->u0 + (R->u1 - R->u0) * f, ey = R->v0 + (R->v1 - R->v0) * f;
        bits |= ex <= 0.5 ? 1u : ex >= Q - 0.5 ? 2u : ey <= 0.5 ? 4u : ey >= Q - 0.5 ? 8u : 0u;
      }
      P->crosses = bits;
    }
    /* Across the piece at three places: how far the ground at the edges of
     * the level width is above or below the middle, and how it slopes on
     * beyond them; so how far out a 45° cut (or a 1:1.5 fill) from each
     * edge meets the ground again: the band. Where the hillside is as steep
     * as the face, they never meet: the widest band, its last quarter a
     * steep step back to the ground (a rock cut). */
    double worst = 0, givenOff = 0;
    for (u32 k = 0; k < 3; k++) {
      double f = t0 + (t1 - t0) * (0.1 + 0.4 * k);
      double cx = R->u0 + (R->u1 - R->u0) * f, cy = R->v0 + (R->v1 - R->v0) * f;
      double nx = -P->uy / mu, ny = P->ux / mv;   /* a metre to the left, quantized units */
      double h = P->half, o = P->half + PROBE;
      double zc = height_at(&T, cx, cy);
      double zl = height_at(&T, cx + nx * h, cy + ny * h), zr = height_at(&T, cx - nx * h, cy - ny * h);
      double zl2 = height_at(&T, cx + nx * o, cy + ny * o), zr2 = height_at(&T, cx - nx * o, cy - ny * o);
      /* The road's own height there: its given one where it has one (how far the ground strays from it counts). */
      double zm = zc;
      if (P->gCount && given_at(given, P->gFirst, P->gCount, R->s0 + (R->s1 - R->s0) * f, &zm) && m_abs(zm - zc) > givenOff) givenOff = m_abs(zm - zc);
      double fl, fr, ml, mr;
      double bl = band_for(zl - zm, (zl2 - zl) / PROBE, &fl, &ml), br = band_for(zr - zm, (zr2 - zr) / PROBE, &fr, &mr);
      if (bl > P->bandL) P->bandL = bl;
      if (br > P->bandR) P->bandR = br;
      if (fl > P->faceL) P->faceL = fl;
      if (fr > P->faceR) P->faceR = fr;
      if (m_abs(zl - zc) > worst) worst = m_abs(zl - zc);
      if (m_abs(zr - zc) > worst) worst = m_abs(zr - zc);
    }
    if (P->bandL > BAND_MAX) P->bandL = BAND_MAX;
    if (P->bandR > BAND_MAX) P->bandR = BAND_MAX;
    /* Already level across: left as it is, unless a deck's pin reaches it
     * (its height along must change) or it crosses the tile's edge (the tile
     * beyond decides by probes of its own, which may disagree: both shape
     * it, so the two meet). */
    if ((worst < LEVEL_MIN || worst < LEVEL_SLOPE * P->half) && givenOff <= GIVEN_TOL && t0 <= 0 && t1 >= 1) {
      int shaped = 0;   /* a deck's pin reaches it, or a wall stands beside it */
      double lo = (P->s0 < P->s1 ? P->s0 : P->s1) - PIN_RAMP_MOST, hi = (P->s0 < P->s1 ? P->s1 : P->s0) + PIN_RAMP_MOST;
      for (u32 q = 0; q < npins && !shaped; q++) {
        const double hold = pinF[q] ? pinG[q] : 0;   /* (a floor reaches its hold further) */
        shaped = pinL[q] == P->line && pinS[q] >= lo - hold && pinS[q] <= hi + hold;
      }
      /* (Nor where a wall stands beside it, 5.18r: looked for every half WALL_LEN along it.) */
      if (!shaped && R->priority >= WALL_PRIORITY && !P->mCount) {
        const double nx = -P->uy / mu, ny = P->ux / mv;
        const u32 steps = (u32)(P->len / (0.5 * WALL_LEN)) + 1u;
        for (u32 k = 0; k <= steps && !shaped; k++) {
          const double f = (double)k / steps, s = P->s0 + (P->s1 - P->s0) * f;
          if (near_tunnel(&pinSet, P->line, s)) continue;
          const double cx = R->u0 + (R->u1 - R->u0) * f, cy = R->v0 + (R->v1 - R->v0) * f;
          double zc;
          if (!(P->gCount && given_at(given, P->gFirst, P->gCount, s, &zc))) zc = height_at(&T, cx, cy);
          const double zl = height_at(&T, cx + nx * P->half, cy + ny * P->half), zr = height_at(&T, cx - nx * P->half, cy - ny * P->half);
          for (u32 e = 0; e < 2 && !shaped; e++) {
            WallFound found;
            const double sg = e ? -1.0 : 1.0;
            if (wall_probe(&T, cx, cy, nx, ny, P->half, zl, zr, e) && wall_at(&T, cx, cy, sg * nx, sg * ny, P->half, zc, WALL_RUN, &found)) shaped = 2;
          }
        }
      }
      if (!shaped) { st->skipped++; P->level = 1; continue; }
      P->wallOnly = shaped == 2;
    }
    P->used = 1;
    st->used++;
  }

  /* Each line's used pieces in order along it, as runs of pieces that
   * follow on from each other. Along every run, every SAMPLE_STEP metres
   * inside the tile: the terrain under its middle (its profile), and across
   * it the ground at the edges of its level width and PROBE metres beyond,
   * read into the face either side (band_for). Then, those smoothed along
   * the line, each run goes into the mesh as continuous lines offset from
   * its middle (mitred at its corners, so neighbouring pieces' edges never
   * cross at a bend): the edges of its level width, and where its bands are
   * wide enough the crests of its faces and the bands' outer edges. Its
   * middle needs no line of its own: the level width is flat across. */
  u32 *order = (u32 *)take(count * 4u + 4u, &oom);
  u32 *lineStart = (u32 *)take((nlines + 1u) * 4u, &oom);
  if (oom) return (st->status = QM_OOM);
  memset(lineStart, 0, (nlines + 1u) * 4u);
  for (u32 i = 0; i < count; i++) if (prep[i].used) lineStart[prep[i].line + 1u]++;
  for (u32 l = 0; l < nlines; l++) lineStart[l + 1u] += lineStart[l];
  {
    u32 *fill = (u32 *)take(nlines * 4u + 4u, &oom);
    if (oom) return (st->status = QM_OOM);
    copy_words(fill, lineStart, nlines * 4u);
    for (u32 i = 0; i < count; i++) if (prep[i].used) order[fill[prep[i].line]++] = i;
  }
  for (u32 l = 0; l < nlines; l++) {     /* insertion sort by distance along: tens of pieces a line */
    u32 *o = order + lineStart[l], n = lineStart[l + 1u] - lineStart[l];
    for (u32 i = 1; i < n; i++) {
      u32 v = o[i], j = i;
      double s0 = prep[v].s0 < prep[v].s1 ? prep[v].s0 : prep[v].s1;
      while (j > 0 && (prep[o[j - 1]].s0 < prep[o[j - 1]].s1 ? prep[o[j - 1]].s0 : prep[o[j - 1]].s1) > s0) { o[j] = o[j - 1]; j--; }
      o[j] = v;
    }
  }
  /* The runs: [runFrom, runTo) into each line's order. */
  u32 *runFrom = (u32 *)take(count * 4u + 4u, &oom), *runTo = (u32 *)take(count * 4u + 4u, &oom);
  u32 *runLine = (u32 *)take(count * 4u + 4u, &oom);
  if (oom) return (st->status = QM_OOM);
  u32 nruns = 0;
  for (u32 l = 0; l < nlines; l++) {
    u32 *o = order + lineStart[l], n = lineStart[l + 1u] - lineStart[l];
    for (u32 a = 0; a < n;) {
      u32 b = a + 1u;
      while (b < n) {
        const RoadPiece *E = &pieces[o[b - 1u]], *F = &pieces[o[b]];
        double gx = F->u0 - E->u1, gy = F->v0 - E->v1;
        if (gx * gx + gy * gy > 1.0 || m_abs(F->s0 - E->s1) > 0.5) break;
        b++;
      }
      runFrom[nruns] = a; runTo[nruns] = b; runLine[nruns] = l; nruns++;
      for (u32 k = a; k < b; k++) { prep[o[k]].prev = k > a ? o[k - 1u] : NONE; prep[o[k]].next = k + 1u < b ? o[k + 1u] : NONE; }
      a = b;
    }
  }
  /* A run's square ends (Stage 5.17f): every piece of it near enough along the line for its width or faces to reach
   * past one (round at the joints between them, so a bend leaves no gap) stops at the plane across it. */
  for (u32 r = 0; r < nruns; r++) {
    u32 *o = order + lineStart[runLine[r]];
    const u32 kf = o[runFrom[r]], kl = o[runTo[r] - 1u];
    for (u32 e = 0; e < 2; e++) {
      const Prep *E = &prep[e ? kl : kf];
      if (!(e ? E->sq1 : E->sq0)) continue;
      const double px = e ? pieces[kl].u1 : pieces[kf].u0, py = e ? pieces[kl].v1 : pieces[kf].v0;
      const double ux = e ? E->ux : -E->ux, uy = e ? E->uy : -E->uy, sEnd = e ? E->s1 : E->s0;
      for (u32 k = runFrom[r]; k < runTo[r]; k++) {
        Prep *P = &prep[o[k]];
        const double lo = P->s0 < P->s1 ? P->s0 : P->s1, hi = P->s0 < P->s1 ? P->s1 : P->s0;
        if ((e ? sEnd - hi : lo - sEnd) > P->half + BAND_MAX) continue;
        P->cuts |= 1u << e;
        P->cx[e] = px; P->cy[e] = py; P->cux[e] = ux; P->cuy[e] = uy;
      }
    }
  }

  /* Samples: s, the middle's height, and per side the band, the face's
   * slope and where it meets the ground, and a wall's distance and the
   * ground's height past it (SAMPLE_X values, see below). */
  u32 sampleCap = 4096, nsamples = 0;
  double *sampS = (double *)take(sampleCap * 8u, &oom), *sampZ = (double *)take(sampleCap * 8u, &oom);
  double *sampX = (double *)take(sampleCap * SAMPLE_X * 8u, &oom);
  u32 *sampLine = (u32 *)take(sampleCap * 4u, &oom);
  if (oom) return (st->status = QM_OOM);
  for (u32 r = 0; r < nruns; r++) {
    u32 l = runLine[r], *o = order + lineStart[l];
    for (u32 k = runFrom[r]; k < runTo[r]; k++) {
      const RoadPiece *R = &pieces[o[k]];
      const Prep *P = &prep[o[k]];
      u32 steps = (u32)(P->len / SAMPLE_STEP) + 1u;
      double nx = -P->uy / mu, ny = P->ux / mv;   /* a metre to the left, quantized units */
      /* Every SAMPLE_STEP inside the tile, and exactly where the piece
       * crosses its edge: there the tile beyond samples the same point. */
      double tc0 = 0, tc1 = 1;
      if (!clip_square(R->u0, R->v0, R->u1, R->v1, &tc0, &tc1)) continue;
      u32 j0 = k > runFrom[r] ? 1u : 0u;
      for (u32 i = 0; i <= steps + 2u; i++) {
        double f;
        if (i == 0) { if (!(tc0 > 1e-9)) continue; f = tc0; }                 /* entering the tile */
        else if (i == steps + 2u) { if (!(tc1 < 1 - 1e-9)) continue; f = tc1; } /* leaving it */
        else {
          u32 j = i - 1u;
          if (j < j0) continue;
          f = (double)j / steps;
          if (f <= tc0 + 1e-6 && tc0 > 1e-9) continue;
          if (f >= tc1 - 1e-6 && tc1 < 1 - 1e-9) continue;
        }
        double x = R->u0 + (R->u1 - R->u0) * f, y = R->v0 + (R->v1 - R->v0) * f;
        if (x < -1e-6 || y < -1e-6 || x > Q + 1e-6 || y > Q + 1e-6) continue;
        if (nsamples >= sampleCap) {
          u32 cap = sampleCap * 2u;
          double *s2 = (double *)take(cap * 8u, &oom), *z2 = (double *)take(cap * 8u, &oom), *x2 = (double *)take(cap * SAMPLE_X * 8u, &oom);
          u32 *l2 = (u32 *)take(cap * 4u, &oom);
          if (oom) return (st->status = QM_OOM);
          copy_words(s2, sampS, nsamples * 8u); copy_words(z2, sampZ, nsamples * 8u);
          copy_words(x2, sampX, nsamples * SAMPLE_X * 8u); copy_words(l2, sampLine, nsamples * 4u);
          sampS = s2; sampZ = z2; sampX = x2; sampLine = l2; sampleCap = cap;
        }
        double h = P->half, ofs = P->half + PROBE;
        /* Its middle's height: its line's given one where it has one (Stage 5.18d), else the ground under it. */
        double zc;
        if (!(P->gCount && given_at(given, P->gFirst, P->gCount, P->s0 + (P->s1 - P->s0) * f, &zc))) zc = height_at(&T, x, y);
        double zl = height_at(&T, x + nx * h, y + ny * h), zr = height_at(&T, x - nx * h, y - ny * h);
        double zl2 = height_at(&T, x + nx * ofs, y + ny * ofs), zr2 = height_at(&T, x - nx * ofs, y - ny * ofs);
        double *X = sampX + nsamples * SAMPLE_X;
        X[0] = band_for(zl - zc, (zl2 - zl) / PROBE, &X[2], &X[4]);
        X[1] = band_for(zr - zc, (zr2 - zr) / PROBE, &X[3], &X[5]);
        /* A wall beside it either side (5.18r; not where its line's walls are measured, 5.18s): looked for closely only
         * where the ground further out stands off; sharp (X[10 + e] 1), else soft; its distance, far and near heights
         * and zone at X[6 + e], X[8 + e], X[12 + e], X[14 + e]. */
        for (u32 e = 0; e < 2; e++) { X[6 + e] = -1.0; X[8 + e] = X[12 + e] = zc; X[10 + e] = 0; X[14 + e] = WALL_ZONE; }
        const double sHere = P->s0 + (P->s1 - P->s0) * f;
        if (R->priority >= WALL_PRIORITY && !P->mCount && !near_tunnel(&pinSet, l, sHere))
          for (u32 e = 0; e < 2; e++) {
            if (!wall_probe(&T, x, y, nx, ny, h, zl, zr, e)) continue;
            const double wx = e ? -nx : nx, wy = e ? -ny : ny;
            WallFound found;
            if (wall_at(&T, x, y, wx, wy, h, zc, WALL_RUN, &found)) X[10 + e] = 1;
            else if (!wall_at(&T, x, y, wx, wy, h, zc, WALL_SOFT, &found)) continue;
            X[6 + e] = found.w; X[8 + e] = found.far; X[12 + e] = found.near; X[14 + e] = found.zone;
          }
        sampS[nsamples] = sHere;
        sampZ[nsamples] = zc;
        sampLine[nsamples] = l;
        nsamples++;
      }
    }
  }

  /* Samples grouped by line (they came in order along each): s, the
   * profile (smoothed, then anchored), the raw terrain, and the smoothed
   * cross-section: bands, faces and meeting points, walls and the ground's
   * height past them, left and right. */
  u32 ns8 = nsamples * 8u + 8u;
  double *ps = (double *)take(ns8, &oom), *pz = (double *)take(ns8, &oom), *praw = (double *)take(ns8, &oom);
  double *pbl = (double *)take(ns8, &oom), *pbr = (double *)take(ns8, &oom);
  double *pfl = (double *)take(ns8, &oom), *pfr = (double *)take(ns8, &oom);
  double *pml = (double *)take(ns8, &oom), *pmr = (double *)take(ns8, &oom);
  double *pwl = (double *)take(ns8, &oom), *pwr = (double *)take(ns8, &oom);
  double *phl = (double *)take(ns8, &oom), *phr = (double *)take(ns8, &oom);
  double *pkl = (double *)take(ns8, &oom), *pkr = (double *)take(ns8, &oom);
  double *pnl = (double *)take(ns8, &oom), *pnr = (double *)take(ns8, &oom);
  double *pzl = (double *)take(ns8, &oom), *pzr = (double *)take(ns8, &oom);
  double *scratchA = (double *)take(ns8, &oom), *scratchB = (double *)take(ns8, &oom);
  if (oom) return (st->status = QM_OOM);
  for (u32 i = 0; i < nsamples; i++) lines[sampLine[i]].count++;
  for (u32 l = 0, at = 0; l < nlines; l++) { lines[l].first = at; at += lines[l].count; lines[l].count = 0; }
  {
    double *rawX[SAMPLE_X] = { pbl, pbr, pfl, pfr, pml, pmr, pwl, pwr, phl, phr, pkl, pkr, pnl, pnr, pzl, pzr };
    for (u32 i = 0; i < nsamples; i++) {
      LineProfile *L = &lines[sampLine[i]];
      u32 at = L->first + L->count++;
      ps[at] = sampS[i]; praw[at] = pz[at] = sampZ[i];
      for (u32 c = 0; c < SAMPLE_X; c++) rawX[c][at] = sampX[i * SAMPLE_X + c];
    }
    /* Smoothed along each line: bands and meeting points by the most
     * within XS_SMOOTH first (never narrower than a neighbour needs), the
     * faces' slopes as they are; then all by a tent over XS_SMOOTH. */
    for (u32 l = 0; l < nlines; l++) {
      u32 first = lines[l].first, n = lines[l].count;
      if (n < 2) continue;
      for (u32 c = 0; c < 6; c++) {
        double *a = rawX[c] + first;
        for (u32 i = 0; i < n; i++) scratchA[i] = a[i];
        smooth_along(ps + first, scratchA, a, scratchB, n, XS_SMOOTH, c < 2 || c >= 4);
      }
    }
    /* Walls (5.18r): along each line and side, which samples hold one (walls.c wall_runs). */
    for (u32 l = 0; l < nlines; l++) {
      const u32 first = lines[l].first, n = lines[l].count;
      if (!n) continue;
      wall_runs(ps + first, pwl + first, pnl + first, phl + first, pzl + first, pkl + first, n, scratchA);
      wall_runs(ps + first, pwr + first, pnr + first, phr + first, pzr + first, pkr + first, n, scratchA);
    }
  }
  const WallSamples wallSides[2] = { { pwl, pnl, phl, pzl, pkl }, { pwr, pnr, phr, pzr, pkr } };
  const WallFrom wallFrom = { ps, wallSides, walls };
  /* What each piece's bands reach at most, for the buckets: its own three
   * probes, or the smoothed bands along it if wider. And the samples of
   * its line that cover it (the vertex rule looks only among those). */
  for (u32 i = 0; i < count; i++) {
    Prep *P = &prep[i];
    if (!P->used) continue;
    const LineProfile *L = &lines[P->line];
    if (L->count) {
      At a, b;
      profile_find(ps, L->first, L->first + L->count - 1u, P->in0, &a);
      profile_find(ps, L->first, L->first + L->count - 1u, P->in1, &b);
      P->k0 = a.a; P->k1 = b.b;
    }
    /* (A wall's zone too, 5.18r: as far as WALL_PAST beyond its last sample.) */
    double lo = (P->s0 < P->s1 ? P->s0 : P->s1) - 1.0 - WALL_PAST, hi = (P->s0 < P->s1 ? P->s1 : P->s0) + 1.0 + WALL_PAST;
    for (u32 k = L->first, e = L->first + L->count; k < e; k++) {
      if (ps[k] < lo || ps[k] > hi) continue;
      if (pbl[k] > P->bandL) P->bandL = pbl[k];
      if (pbr[k] > P->bandR) P->bandR = pbr[k];
      if (pwl[k] >= 0 && pwl[k] + pzl[k] + 0.5 > P->bandL) P->bandL = pwl[k] + pzl[k] + 0.5;
      if (pwr[k] >= 0 && pwr[k] + pzr[k] + 0.5 > P->bandR) P->bandR = pwr[k] + pzr[k] + 0.5;
    }
  }

  /* The offset lines, each stopping INSET short of the tile's edge: the
   * vertices on the edge stay the ones the tile came with, which the tile
   * beyond has too (the edge rule). */
  const double insetU = INSET / mu, insetV = INSET / mv;
  u32 chainCap = 8192;
  u32 *chain = (u32 *)take(chainCap * 4u, &oom);
  /* Walls (5.18r): the points along a piece its lines run through, and the vertices on their feet and tops (each
   * vertex times 4, and 1 its foot or 2 its top: the vertex rule holds them to either height exactly). */
  const u32 wallRoom = ((nsamples > wallCount ? nsamples : wallCount) * 3u + 8u) * 8u;
  double *wallS = (double *)take(wallRoom, &oom);
  double *wallX = (double *)take(wallRoom, &oom), *wallY = (double *)take(wallRoom, &oom);
  double *topX = (double *)take(wallRoom, &oom), *topY = (double *)take(wallRoom, &oom);
  u32 markCap = 1024, nmarks = 0;
  u32 *marks = (u32 *)take(markCap * 4u, &oom);
  /* A run's corners: position (quantized units), the mitre (a unit normal
   * scaled so the offset there is right on both pieces), the level width. */
  u32 cornerCap = 256;
  double *cx = (double *)take(cornerCap * 8u, &oom), *cy = (double *)take(cornerCap * 8u, &oom);
  double *mx = (double *)take(cornerCap * 8u, &oom), *my = (double *)take(cornerCap * 8u, &oom);
  double *ch = (double *)take(cornerCap * 8u, &oom);
  if (oom) return (st->status = QM_OOM);
  for (u32 r = 0; r < nruns && !T.oom; r++) {
    u32 l = runLine[r], *o = order + lineStart[l] + runFrom[r];
    u32 m = runTo[r] - runFrom[r];       /* pieces; corners m + 1 */
    const LineProfile *Ln = &lines[l];
    if (m + 1u > cornerCap) {
      u32 cap = (m + 1u) * 2u;
      cx = (double *)take(cap * 8u, &oom); cy = (double *)take(cap * 8u, &oom);
      mx = (double *)take(cap * 8u, &oom); my = (double *)take(cap * 8u, &oom);
      ch = (double *)take(cap * 8u, &oom);
      if (oom) return (st->status = QM_OOM);
      cornerCap = cap;
    }
    for (u32 k = 0; k <= m; k++) {
      const Prep *A = k > 0 ? &prep[o[k - 1u]] : 0, *B = k < m ? &prep[o[k]] : 0;
      const RoadPiece *R = B ? &pieces[o[k]] : &pieces[o[k - 1u]];
      cx[k] = B ? R->u0 : R->u1; cy[k] = B ? R->v0 : R->v1;
      /* Left normals of the pieces either side (metres), and their mitre. */
      double ax = A ? -A->uy : -B->uy, ay = A ? A->ux : B->ux;
      double bx = B ? -B->uy : ax, by = B ? B->ux : ay;
      double sx = ax + bx, sy = ay + by, sl = m_sqrt(sx * sx + sy * sy);
      double nx = sl > 1e-6 ? sx / sl : bx, ny = sl > 1e-6 ? sy / sl : by;
      double c = nx * bx + ny * by, scale = c > 1.0 / MITRE_MOST ? 1.0 / c : MITRE_MOST;
      mx[k] = nx * scale / mu; my[k] = ny * scale / mv;
      ch[k] = A && B ? (A->half > B->half ? A->half : B->half) : (A ? A->half : B->half);
    }
    /* Per piece, cut to the tile: the level width's edges straight from
     * corner to corner; the crests (where a face meets the ground, rounded
     * over ROUND either side) and, where a rock face never meets it, the
     * band's edge (the step back down), through points every XS_STEP metres
     * where the cross-section changes along the piece, so they follow it.
     * Elsewhere the rounded face joins the ground smoothly and its band's
     * edge needs no line. */
    for (u32 k = 0; k < m && !T.oom; k++) {
      const Prep *P = &prep[o[k]];
      const RoadPiece *R = &pieces[o[k]];
      double pnx = -P->uy / mu, pny = P->ux / mv;
      u32 parts = 1u;
      {
        double lo = (P->s0 < P->s1 ? P->s0 : P->s1), hi = (P->s0 < P->s1 ? P->s1 : P->s0);
        double most = -1e30, least = 1e30;
        for (u32 q = Ln->first, e = Ln->first + Ln->count; q < e; q++) {
          if (ps[q] < lo || ps[q] > hi) continue;
          double a = pml[q] > pmr[q] ? pml[q] : pmr[q], b = pml[q] < pmr[q] ? pml[q] : pmr[q];
          if (a > most) most = a;
          if (b < least) least = b;
        }
        if (most - least > 0.3) parts = (u32)(P->len / XS_STEP) + 1u;
      }
      for (u32 side = 0; side < 6 && !T.oom; side++) {
        double sign = (side & 1u) ? -1.0 : 1.0;
        u32 what = side >> 1;            /* 0 the level width, 1 the crest, 2 the band */
        u32 n2 = what == 0 ? (P->wallOnly ? 0u : 1u) : parts;
        for (u32 q = 0; q < n2 && !T.oom; q++) {
          double f0 = (double)q / n2, f1 = (double)(q + 1u) / n2;
          double ox[2], oy[2];
          int skip = 0;
          for (u32 e = 0; e < 2; e++) {
            double f = e ? f1 : f0;
            double px = R->u0 + (R->u1 - R->u0) * f, py = R->v0 + (R->v1 - R->v0) * f;
            /* At the piece's ends, the corners' mitres; between, its own normal. */
            double nxq = f <= 0 ? mx[k] : f >= 1 ? mx[k + 1u] : pnx;
            double nyq = f <= 0 ? my[k] : f >= 1 ? my[k + 1u] : pny;
            double half = f <= 0 ? ch[k] : f >= 1 ? ch[k + 1u] : P->half;
            double sq = piece_s(P, f * P->len);
            double o2 = half;
            if (what) {
              double band = profile_at(Ln, ps, sign > 0 ? pbl : pbr, sq);
              double meet = profile_at(Ln, ps, sign > 0 ? pml : pmr, sq);
              if (what == 1) { if (meet < CREST_LINE || band - meet < 0.5 || band < BAND_LINE) skip = 1; o2 = half + meet; }
              else { if (band < BAND_LINE || meet < 0.75 * band) skip = 1; o2 = half + band; }
              /* (No face beside a wall: its own lines, below.) */
              WallAt wa;
              if (Ln->count && wall_of(&wallFrom, P, P->mCount ? P->s0 + (P->s1 - P->s0) * f : sq, sign > 0 ? 0u : 1u, &wa)) skip = 1;
            }
            ox[e] = px + nxq * o2 * sign; oy[e] = py + nyq * o2 * sign;
          }
          if (what && (skip || !Ln->count)) continue;
          /* (A line with a given profile, Stage 5.18d: its level width's edges run to the tile's very edge, where the
           * tile beyond, of whatever level, puts the same vertices at the same heights, held to the profile there by
           * both edge rules: so the track on it runs on across the edge without a step.) */
          const double iu = what == 0 && Ln->given ? 0.0 : insetU, iv = what == 0 && Ln->given ? 0.0 : insetV;
          double t0, t1;
          if (!clip_box(ox[0], oy[0], ox[1], oy[1], iu, iv, Q - iu, Q - iv, &t0, &t1)) continue;
          insert_segment(&T, ox[0] + (ox[1] - ox[0]) * t0, oy[0] + (oy[1] - oy[0]) * t0,
                         ox[0] + (ox[1] - ox[0]) * t1, oy[0] + (oy[1] - oy[0]) * t1, chain, chainCap);
        }
      }
      /* Its walls found in the mesh (5.18r; measured ones go in below, 5.18s): each one's foot and its top, through its
       * line's samples along the piece (wall_points, wall_lines), mitred at the run's corners. */
      if (Ln->count && R->priority >= WALL_PRIORITY && !P->mCount) {
        const WallSink sink = { &T, insetU, insetV, chain, chainCap, &marks, &nmarks, &markCap, wallX, wallY, topX, topY };
        const double m0[2] = { mx[k], my[k] }, m1[2] = { mx[k + 1u], my[k + 1u] };
        for (u32 e = 0; e < 2 && !T.oom; e++) {
          const u32 np = wall_points(&wallFrom, P, Ln, e, P->in0, P->in1, wallS);
          if (np && !wall_lines(&sink, &wallFrom, P, R, e, wallS, np, m0, m1, ch[k] - P->half, ch[k + 1u] - P->half, mu, mv))
            return (st->status = QM_OOM);
        }
      }
    }
    /* A run's ends that end square (Stage 5.17f): a line across its level width there and one END_SHARP beyond, so
     * the ground steps from the level to its own at the end (a tunnel's portal) rather than over the next of the
     * tile's own triangles. The other ends of a line pinned at a portal (a landing's far end, a short cutting's):
     * the line across alone, so its level width is level to its end and rounds off beyond it as any road's does
     * (with none, one of the tile's own triangles from the portal's line to a vertex metres out sloped it). */
    for (u32 e = 0; e < 2 && m > 0 && !T.oom; e++) {
      const Prep *P = &prep[o[e ? m - 1u : 0]];
      const u32 square = e ? P->sq1 : P->sq0;
      if (!square && !linePortal[l]) continue;
      const RoadPiece *R = &pieces[o[e ? m - 1u : 0]];
      const double px = e ? R->u1 : R->u0, py = e ? R->v1 : R->v0, sgn = e ? 1.0 : -1.0;
      const double dU = sgn * P->ux / mu, dV = sgn * P->uy / mv, nU = -P->uy / mu, nV = P->ux / mv;
      for (u32 j = 0; j < (square ? 2u : 1u) && !T.oom; j++) {
        const double ox = px + dU * (j ? END_SHARP : 0), oy = py + dV * (j ? END_SHARP : 0);
        const double x0 = ox + nU * P->half, y0 = oy + nV * P->half, x1 = ox - nU * P->half, y1 = oy - nV * P->half;
        double t0, t1;
        if (!clip_box(x0, y0, x1, y1, insetU, insetV, Q - insetU, Q - insetV, &t0, &t1)) continue;
        insert_segment(&T, x0 + (x1 - x0) * t0, y0 + (y1 - y0) * t0, x0 + (x1 - x0) * t1, y0 + (y1 - y0) * t1, chain, chainCap);
      }
    }
  }
  /* Measured walls (5.18s): their pieces, cut in here or beside the tile (their walls may stand in it), each knowing
   * which follows it along its line (for their corners, and for which of them reaches round a bend: wall_beside); then
   * each one's walls' foot and top, through its measured points, mitred where its line goes on, to the tile's very edge,
   * where the tile beyond, having the same walls, puts the same vertices at the same heights. */
  for (u32 i = 0; i < count; i++) {
    Prep *P = &prep[i];
    if (!P->mCount || pieces[i].priority < 0) continue;
    for (u32 j = 0; j < count; j++) {
      const RoadPiece *A = &pieces[i], *B = &pieces[j];
      if (j == i || !prep[j].mCount || B->priority < 0 || prep[j].line != P->line) continue;
      const double gx = B->u0 - A->u1, gy = B->v0 - A->v1;
      if (gx * gx + gy * gy <= 1.0 && m_abs(B->s0 - A->s1) <= 0.5) { P->next = j; prep[j].prev = i; }
    }
  }
  for (u32 i = 0; i < count && !T.oom; i++) {
    const Prep *P = &prep[i];
    const RoadPiece *R = &pieces[i];
    if (!P->mCount || R->priority < 0 || P->len < 0.05) continue;
    const WallSink sink = { &T, 0.0, 0.0, chain, chainCap, &marks, &nmarks, &markCap, wallX, wallY, topX, topY };
    double m0[2], m1[2];
    wall_mitre(P->prev != NONE ? &prep[P->prev] : 0, P, mu, mv, &m0[0], &m0[1]);
    wall_mitre(P, P->next != NONE ? &prep[P->next] : 0, mu, mv, &m1[0], &m1[1]);
    const double lo = P->s0 < P->s1 ? P->s0 : P->s1, hi = P->s0 < P->s1 ? P->s1 : P->s0;
    for (u32 e = 0; e < 2 && !T.oom; e++) {
      const u32 np = wall_points(&wallFrom, P, 0, e, lo, hi, wallS);
      if (np && !wall_lines(&sink, &wallFrom, P, R, e, wallS, np, m0, m1, 0, 0, mu, mv)) return (st->status = QM_OOM);
    }
  }
  if (T.oom) return (st->status = T.oom == 2 ? QM_BAD_COUNT : QM_OOM);

  /* Pieces into buckets, for finding the ones near a point. */
  u32 *bucketCount = (u32 *)take((GRID * GRID + 1u) * 4u, &oom);
  if (oom) return (st->status = QM_OOM);
  memset(bucketCount, 0, (GRID * GRID + 1u) * 4u);
  u32 *bucketStart = (u32 *)take((GRID * GRID + 1u) * 4u, &oom);
  if (oom) return (st->status = QM_OOM);
  u32 total = 0;
  u32 *bucketList = 0;
  for (int pass = 0; pass < 2; pass++) {
    if (pass) {
      for (u32 c = 0, at = 0; c < GRID * GRID; c++) { bucketStart[c] = at; at += bucketCount[c]; bucketCount[c] = 0; }
      bucketList = (u32 *)take(total * 4u + 4u, &oom);
      if (oom) return (st->status = QM_OOM);
    }
    for (u32 i = 0; i < count; i++) {
      Prep *P = &prep[i];
      if (!P->used && !P->level && !P->fit && !P->mCount) continue;
      const RoadPiece *R = &pieces[i];
      double reach = P->half + (P->used ? (P->bandL > P->bandR ? P->bandL : P->bandR) : 0);
      /* (Its measured walls' zones, 5.18s.) */
      for (u32 q = 0; q < P->mCount; q++) {
        const WallPoint *wp = &walls[P->mFirst + q];
        for (u32 e = 0; e < 2; e++) { const float *a = wall_side(wp, e); if (a[0] >= 0 && a[0] + a[3] + 0.5 > reach) reach = a[0] + a[3] + 0.5; }
      }
      if (P->fit && reach < P->half + EDGE_BAND) reach = P->half + EDGE_BAND;
      /* Near the tile's edge every band is the widest (the vertex rule). */
      if (P->used) {
        double fx = (BAND_MAX + BORDER_FADE + P->half) / mu, fy = (BAND_MAX + BORDER_FADE + P->half) / mv;
        double lx = R->u0 < R->u1 ? R->u0 : R->u1, hx = R->u0 > R->u1 ? R->u0 : R->u1;
        double ly = R->v0 < R->v1 ? R->v0 : R->v1, hy = R->v0 > R->v1 ? R->v0 : R->v1;
        if (lx < fx || ly < fy || hx > Q - fx || hy > Q - fy) reach = P->half + BAND_MAX;
      }
      double rx = reach / mu + 1, ry = reach / mv + 1;
      double x0 = (R->u0 < R->u1 ? R->u0 : R->u1) - rx, x1 = (R->u0 > R->u1 ? R->u0 : R->u1) + rx;
      double y0 = (R->v0 < R->v1 ? R->v0 : R->v1) - ry, y1 = (R->v0 > R->v1 ? R->v0 : R->v1) + ry;
      i32 i0 = (i32)(x0 / CELL), i1 = (i32)(x1 / CELL), j0 = (i32)(y0 / CELL), j1 = (i32)(y1 / CELL);
      if (i0 < 0) i0 = 0;
      if (j0 < 0) j0 = 0;
      if (i1 > (i32)GRID - 1) i1 = GRID - 1;
      if (j1 > (i32)GRID - 1) j1 = GRID - 1;
      for (i32 j = j0; j <= j1; j++) for (i32 k = i0; k <= i1; k++) {
        u32 c = (u32)j * GRID + (u32)k;
        if (pass) bucketList[bucketStart[c] + bucketCount[c]] = i;
        bucketCount[c]++;
        if (!pass) total++;
      }
    }
  }

  /* Profiles, most important line first: the terrain under it, smoothed a
   * little, never steeper than its grade allows; pinned where it meets a
   * bridge's deck; where it runs inside the level width of a line already
   * finished, that line's height there, and from there no steeper than its
   * grade (the cones round those anchors). */
  double *pinW = (double *)take(ns8, &oom), *pinOff = (double *)take(ns8, &oom);
  if (oom) return (st->status = QM_OOM);
  for (u32 done = 0; done < nlines; done++) {
    u32 best = NONE;
    for (u32 l = 0; l < nlines; l++) if (!lines[l].done && (best == NONE || lines[l].priority > lines[best].priority)) best = l;
    LineProfile *L = &lines[best];
    if (!L->count) { L->done = 1; continue; }
    u32 first = L->first, n = L->count;
    double g = L->grade > 0 ? L->grade : 1.0;
    /* The anchored heights (1e30: none). Near a tunnel's portal (Stage 5.17e) the line is held at the floor by its pin,
     * not anchored to a junction's height (an apron, the road's first metres out of it: a road meeting it a few metres
     * out stood its level up to the mouth, a step at the floor; js/engine/tunnels/tunnels.js alignPortals moves the
     * floor where that road's level holds the ground in front of the portal anyway). */
    double *az = (double *)take(n * 8u + 8u, &oom);
    u8 *held = (u8 *)take(n + 8u, &oom);
    if (oom) return (st->status = QM_OOM);
    /* (And over a tube, by a floor and as far as it eases back: the line passes over whatever junction lies under it,
     * Stage 5.18n.) */
    for (u32 i = 0; i < n; i++) {
      az[i] = 1e30;
      held[i] = 0;
      for (u32 q = 0; q < npins && !held[i]; q++) {
        if (pinL[q] != best) continue;
        const double d = m_abs(ps[first + i] - pinS[q]);
        held[i] = pinP[q] ? d < PORTAL_HOLD : pinF[q] && d < pinG[q] + PIN_RAMP;
      }
    }
    u32 anchored = 0;
    /* (A line with a given profile is not anchored: its heights must be the same in every tile it crosses.) */
    for (u32 i = 0; i < count && !L->given; i++) {
      Prep *P = &prep[i];
      if (!P->used || P->line != best) continue;
      const RoadPiece *R = &pieces[i];
      for (u32 k = 0; k < n; k++) {
        if (held[k]) continue;
        double s = ps[first + k];
        double lo = P->s0 < P->s1 ? P->s0 : P->s1, hi2 = P->s0 < P->s1 ? P->s1 : P->s0;
        if (s < lo - 1e-6 || s > hi2 + 1e-6 || hi2 - lo <= 0) continue;
        double f = (s - P->s0) / (P->s1 - P->s0);
        double x = R->u0 + (R->u1 - R->u0) * f, y = R->v0 + (R->v1 - R->v0) * f;
        /* Inside a finished line's level width? */
        i32 ci = (i32)(x / CELL), cj = (i32)(y / CELL);
        if (ci < 0 || cj < 0 || ci >= (i32)GRID || cj >= (i32)GRID) continue;
        u32 c = (u32)cj * GRID + (u32)ci;
        for (u32 b = bucketStart[c], e = b + bucketCount[c]; b < e; b++) {
          Prep *O = &prep[bucketList[b]];
          if (!O->used || O->line == best || !lines[O->line].done) continue;
          double across, along;
          measure(O, mu, mv, x, y, &across, &along);
          /* Inside its level width, or so near that the two level widths
           * overlap (a path beside a road, the same road in two vector
           * tiles): one height for both, or a step where one gives way. */
          if (m_abs(across) > O->half + P->half + 0.3) continue;
          double z = profile_at(&lines[O->line], ps, pz, piece_s(O, along));
          /* Far above or below: one passes over the other (the bridge or
           * the underpass itself is no piece, but its approaches come this
           * close), not a junction. At a junction on a slope the two can
           * differ by the hillside's rise across the other's width. */
          double tol = 1.0 + 0.6 * (m_abs(across) > O->half ? m_abs(across) : O->half);
          if (tol > 4.0) tol = 4.0;
          if (m_abs(praw[first + k] - z) > tol) continue;
          if (az[k] > 1e29) anchored++;
          az[k] = z;
          break;
        }
      }
    }
    /* The profile: the terrain under it, smoothed over its neighbours; at
     * an anchor, the finished line's height, and from there back onto its
     * own profile over a ramp no steeper than its grade (on top of the
     * terrain's own climb), so a side road leaves a main road at its level
     * and rejoins its own ground a little further on, rather than cutting a
     * trench wherever the hillside climbs faster than a road may. */
    double *raw = praw + first, *out = pz + first, *s = ps + first;
    if (L->given) { for (u32 k = 0; k < n; k++) out[k] = raw[k]; }   /* smoothed once, where it was made */
    else smooth_along(s, raw, out, scratchB, n, SMOOTH, 0);
    /* Pins: the deck's height and grade where the line comes off a bridge,
     * eased in (the strongest pin wins where two reach). */
    for (u32 k = 0; k < n; k++) { pinW[k] = 0; pinOff[k] = 0; }
    u32 pinned = 0;
    for (u32 i = 0; i < count; i++) {
      const RoadPiece *R = &pieces[i];
      if (R->priority >= 0 || prep[i].line != best || m_abs(R->half) > FLOOR_SIDE) continue;   /* (floors: below) */
      /* Whether the deck meets this road: its height against the road's
       * own at the joint, or PIN_LOOK metres onto the ground (R->half: +1
       * the ground lies beyond s, -1 before it, 0 not known) against the
       * deck carried on there at its grade, whichever is nearer: where the
       * ground falls away under the bridge's last metres the profile dips
       * with it right at the deck (that dip is what the pin is for), and
       * where the road climbs on to the bridge it is metres off 15 m away
       * (5.16c's first draft measured only there, and the stand-in
       * bridge's road, climbing its hill, lost its pin). A deck far off at
       * both is not this road's. */
      const int portal = m_abs(R->half) > 1.5;
      double sp = R->s0, dir = portal ? (R->half > 0 ? 1.0 : -1.0) : R->half, delta = R->s1 - profile_at(L, ps, pz, sp);
      double off = m_abs(delta);
      if (m_abs(dir) > 0.5) {
        double look = R->s1 + R->grade * dir * PIN_LOOK - profile_at(L, ps, pz, sp + dir * PIN_LOOK);
        if (m_abs(look) < off) off = m_abs(look);
      }
      if (off > PIN_MOST && !portal) continue;
      const double ramp = pin_ramp(delta);
      for (u32 k = 0; k < n; k++) {
        double d = m_abs(s[k] - sp);
        if (d >= ramp) continue;
        double w = 1.0 - ease01(d / ramp);
        if (w > pinW[k]) { pinW[k] = w; pinOff[k] = (R->s1 + R->grade * (s[k] - sp) - out[k]) * w; }
      }
      pinned++;
    }
    if (pinned) for (u32 k = 0; k < n; k++) out[k] += pinOff[k];
    if (anchored) {
      double *base = (double *)take(n * 8u + 8u, &oom);
      if (oom) return (st->status = QM_OOM);
      for (u32 i = 0; i < n; i++) base[i] = out[i];
      for (u32 i = 0; i < n; i++) {
        if (az[i] < 1e29) { out[i] = az[i]; continue; }
        if (held[i]) continue;
        /* The nearest anchor on either side decides; the larger offset of the two wins. */
        double off = 0, weight = 0;
        for (u32 k = 0; k < n; k++) {
          if (az[k] > 1e29) continue;
          double delta = az[k] - base[k];
          double ramp = m_abs(delta) / g;
          if (ramp < 8.0) ramp = 8.0;
          double d = m_abs(s[i] - s[k]);
          if (d >= ramp) continue;
          double w = 1 - d / ramp;
          if (w > weight) { weight = w; off = delta * w; }
        }
        out[i] = base[i] + off;
      }
    }
    /* Floors (Stage 5.18n, see the top): last, so nothing pulls the line back under the tube's top; each lifts it over
     * its hold, eased back over a pin's ramp for the most it lifts there. */
    for (u32 i = 0; i < count; i++) {
      const RoadPiece *R = &pieces[i];
      if (R->priority >= 0 || prep[i].line != best || !(m_abs(R->half) > FLOOR_SIDE)) continue;
      const double sp = R->s0, z = R->s1, hold = R->grade > 0 ? R->grade : 0;
      double lift = 0;
      for (u32 k = 0; k < n; k++) if (m_abs(s[k] - sp) <= hold && z - out[k] > lift) lift = z - out[k];
      if (!(lift > 0)) lift = z - profile_at(L, ps, pz, sp);
      if (!(lift > 0)) continue;
      const double ramp = pin_ramp(lift);
      for (u32 k = 0; k < n; k++) if (z > out[k]) out[k] += (z - out[k]) * floor_weight(s[k] - sp, hold, ramp);
    }
    L->done = 1;
  }

  /* Every vertex near a used piece takes the height the rule gives it.
   * Inside a level width, that width's height: the most important line's
   * where several hold it, then the nearer one's. Outside them, each band
   * that reaches it gives the surface its own road alone would make there
   * (below), and they are blended: by how much each changes the ground
   * there, and by how near the vertex is to that road against how far its
   * band reaches, the weight growing without bound at the level width's
   * edge. So the surface is continuous everywhere: a band giving way to
   * another (between the two legs of a hairpin, a road and the path beside
   * it, a junction) no longer jumps from one road's face to the other's,
   * which left walls metres high where one road's fill met the next one's
   * cut (5.16b's first draft: "pick the band the vertex is deepest in");
   * each road's own surface takes over at its edge, and a band that leaves
   * the ground as it was weighs nothing.
   *
   * Tiles are cut each on its own, but a vertex on the edge between two
   * must come out the same in both, or the ground opens there (5.16b: up to
   * 19 m above Airolo, through which the sky showed, where the skirts hang
   * 2 m) or the road steps (his "diagonal step across the road"). So within
   * BORDER_FADE of an edge the rule above gives way to the edge rule
   * (edge_dz), which takes nothing a tile measures for itself: on the edge
   * both tiles have the same vertices (every line inserted stops INSET
   * short of it) and give them the same heights, from the road's height
   * fitted to the ground along the edge (fit_edges). Near a corner the two
   * edges' rules are blended in by how near each is. */
  u32 moved = 0;
  double worstCut = 0, worstFill = 0, worstEdge = 0;
  u8 *recompute = (u8 *)take(T.n + 4u, &oom);
  u8 *faceCode = (u8 *)take(T.n + 4u, &oom);
  double *zNew = (double *)take(T.n * 8u + 8u, &oom);
  u8 *wallMark = (u8 *)take(T.n + 4u, &oom);    /* 1 on a wall's foot line, 2 on its top line (5.18r) */
  if (oom) return (st->status = QM_OOM);
  memset(wallMark, 0, T.n + 4u);
  for (u32 i = 0; i < nmarks; i++) if (marks[i] / 4u < T.n) wallMark[marks[i] / 4u] = (u8)(marks[i] & 3u);
  for (u32 v = 0; v < T.n; v++) {
    zNew[v] = T.z[v];
    recompute[v] = T.fresh[v];
    faceCode[v] = 128;
    double x = T.x[v], y = T.y[v];
    i32 ci = (i32)(x / CELL), cj = (i32)(y / CELL);
    if (ci < 0) ci = 0;
    if (cj < 0) cj = 0;
    if (ci >= (i32)GRID) ci = GRID - 1;
    if (cj >= (i32)GRID) cj = GRID - 1;
    u32 c = (u32)cj * GRID + (u32)ci;
    const u32 from = bucketStart[c], to = from + bucketCount[c];
    if (from == to) continue;
    const double zt = T.z[v];
    /* How far in from the nearer of the west and east edges, and of the
     * south and north ones (metres): the rule's share, and each edge's. */
    const double ex = x * mu, ex2 = (Q - x) * mu, ey = y * mv, ey2 = (Q - y) * mv;
    const u32 bitX = ex <= ex2 ? 1u : 2u, bitY = ey <= ey2 ? 4u : 8u;
    const double dX = ex <= ex2 ? ex : ex2, dY = ey <= ey2 ? ey : ey2;
    const double wX = ease01(dX / BORDER_FADE), wY = ease01(dY / BORDER_FADE);
    /* The rule's share, and the rest between the two edges' rules: by how
     * near each edge is, so on an edge it is that edge's alone (the tile
     * beyond has only that one) and only on a corner both share. */
    const double w0 = wX * wY;
    const double cX = (1.0 - wX) / (dX > 0.05 ? dX : 0.05), cY = (1.0 - wY) / (dY > 0.05 ? dY : 0.05);
    const double piX = cX + cY > 0 ? cX / (cX + cY) : 0.5;
    const double w1 = (1.0 - w0) * piX, w2 = (1.0 - w0) * (1.0 - piX);
    double dz = 0, inFace = 0;
    int found = 0, onFace = 0;
    u32 mark = 128;   /* a wall's mark for the vertex (5.18r), or none */
    int whole = 0;    /* beside a wall: its height there whole, whatever the edge rules give (5.18r) */
    double zWhole = 0;
    {
      double zLevel = 0, prLevel = -1, dLevel = 1e30;
      double zWall = 0, prWall = -1, dWall = 1e30;
      double sumW = 0, sumWD = 0, wMost = 0, inMost = 0;
      int level = 0, keep = 0, wall = 0, wallMeasured = 0;
      u32 wallCode = 128;
      for (u32 b = from; b < to; b++) {
        Prep *P = &prep[bucketList[b]];
        double across, along;
        measure(P, mu, mv, x, y, &across, &along);
        double d = m_abs(across);
        const u32 side = across >= 0 ? 0u : 1u;
        /* A wall on this side here (5.18r, 5.18s; see the top): over its zone either side of it, the ground's heights on
         * its road's side and past it; and none of this road's face on this side. The most important road's wall where
         * several reach, then the nearer one's; any road's level width before it. Found in the tile's mesh: not on the
         * tile's edge (the edge rule keeps those vertices, which the tile beyond has too); measured: there too (the
         * tile beyond has the same wall). Its lines' vertices marked by which of its foot and top they are on. */
        WallAt wa;
        int onWall = 0;
        const double sm = P->s0 + (P->s1 - P->s0) * (P->len > 0 ? along / P->len : 0);
        /* A road already level here, or beside the tile: no other one's face reshapes its level width; its measured
         * walls beyond it (5.18s). */
        if (!P->used) {
          if (d <= P->half) { keep = 1; continue; }
          if (!P->mCount || !measured_at(walls, P->mFirst, P->mCount, sm, side, &wa)) continue;
          onWall = 1;
        }
        const LineProfile *Ln = &lines[P->line];
        double zp = 0;
        At at;
        if (!onWall) {
          if (!Ln->count) continue;
          profile_find(ps, P->k0, P->k1, piece_s(P, along), &at);
          zp = at_value(&at, pz);
          if (d <= P->half) {
            double pr = Ln->priority;
            if (!level || pr > prLevel || (pr == prLevel && d < dLevel)) { zLevel = zp; prLevel = pr; dLevel = d; }
            level = 1;
            continue;
          }
          onWall = wall_of(&wallFrom, P, P->mCount ? sm : piece_s(P, along), side, &wa);
        }
        if (onWall) {
          if (!(w0 > 0) && !P->mCount) continue;
          if (m_abs(d - wa.d) > wa.zone + 0.05 || !wall_beside(prep, P, mu, mv, x, y)) continue;
          const double pr = P->used ? Ln->priority : pieces[bucketList[b]].priority;
          const u32 mk = wallMark[v];
          const int outer = mk == 2u || (mk != 1u && d > wa.d + 0.5 * WALL_THICK);
          if (!wall || pr > prWall || (pr == prWall && d < dWall)) {
            zWall = outer ? wa.far : wa.near; prWall = pr; dWall = d; wallMeasured = P->mCount > 0;
            /* (The road's side is its top where the ground falls away.) */
            wallCode = !mk ? 128u : (outer ? wa.far > wa.near : wa.far < wa.near) ? WALL_TOP_CODE : WALL_FOOT_CODE;
          }
          wall = 1;
          continue;
        }
        if (!(w0 > 0)) continue;
        double band = at_value(&at, across >= 0 ? pbl : pbr);
        double in = d - P->half;
        if (in >= band) continue;
        /* This road's own surface: beyond its level width the face, cut
         * down into the hillside or filled out below at its slope
         * (band_for), leaving the level width over FOOT metres and rounded
         * into the ground over ROUND (a smooth minimum for a cut's crest,
         * maximum for a fill's toe), until it meets the ground (Bruneton and
         * Neyret blend the two instead, which on a steep hillside makes the
         * face steeper than any cut could stand). Past three quarters of the
         * band, back to the ground (a rock face that never meets it ends in
         * a step). */
        int cut = zt > zp;
        double f = at_value(&at, across >= 0 ? pfl : pfr);
        double rise = in < FOOT ? f * in * in / (2.0 * FOOT) : f * (in - 0.5 * FOOT);
        double face = cut ? zp + rise : zp - rise;
        double k = ROUND * f * ease01(in / (2.0 * ROUND));
        double zs = cut ? smin(face, zt, k) : smax(face, zt, k);
        double t = in / band, q = t <= 0.75 ? 0 : (t - 0.75) * 4.0;
        if (q > 1) q = 1;
        zs += (zt - zs) * q * q * (3 - 2 * q);
        double dzs = zs - zt;
        if (m_abs(dzs) < 1e-6) continue;
        double r = (1.0 - t) / (t > 1e-6 ? t : 1e-6), w = m_abs(dzs) * r * r;
        sumW += w; sumWD += w * dzs;
        if (w > wMost) { wMost = w; inMost = in; }
      }
      if (level) { if (w0 > 0) { dz += w0 * (zLevel - zt); found = 1; } }
      else if (!keep && wall && (w0 > 0 || wallMeasured)) {
        /* (Whole, up to the tile's edge: the edge rule, which knows no walls, keeps the edge's own vertices, which the
         * tile beyond has too, unless the wall is measured (both have it). Faded into it as a face is, the wall leant
         * back into the elevation model's step over the last 8 m before every edge, a level-18 tile's 53 m a third of it.) */
        found = 1; mark = wallCode; whole = 1; zWhole = zWall;
      }
      else if (!keep && sumW > 0 && w0 > 0) { dz += w0 * (sumWD / sumW); found = 1; onFace = 1; inFace = inMost; }
    }
    /* Each edge near: its own rule, in its share (on the corner itself the
     * four tiles there each know only their own edges, so they can differ a
     * little at that one point; the skirts hang past it). */
    for (u32 e = 0; e < 2; e++) {
      const double we = e ? w2 : w1;
      if (!(we > 1e-9)) continue;
      int f = 0, face = 0;
      double in = 0;
      double d1 = edge_dz(prep, pieces, &pinSet, given, bucketList, from, to, e ? bitY : bitX, mu, mv, x, y, zt, &f, &face, &in);
      if (!f) continue;
      dz += we * d1;
      found = 1;
      if (face && !onFace) { onFace = 1; inFace = in; }
    }
    if (!found) continue;
    if (whole) dz = zWhole - zt;
    double z = zt + dz;
    if (mark != 128u) faceCode[v] = (u8)mark;
    else if (onFace) {
      /* On a face: which kind, and how much (the shader's colours). */
      double dzv = m_abs(dz);
      double w = ease01(inFace / 0.8) * ease01((dzv - 0.03) / 0.3);
      if (w > 0) faceCode[v] = (u8)(128.0 + (dz < 0 ? 127.0 : -127.0) * w + 0.5);
    }
    if (dz < worstFill) worstFill = dz;
    if (dz > worstCut) worstCut = dz;
    if ((dX <= 1e-6 || dY <= 1e-6) && m_abs(dz) > worstEdge) worstEdge = m_abs(dz);
    if (m_abs(dz) > 0.002) { recompute[v] = 1; moved++; }
    zNew[v] = z;
  }
  st->moved = moved;
  st->worstCut = (float)-worstFill;   /* deepest cut: the ground lowered (dz < 0) */
  st->worstFill = (float)worstCut;    /* highest fill: the ground raised (dz > 0) */
  st->worstEdge = (float)worstEdge;   /* the most a vertex on the tile's edge moved (its skirt hangs past that) */

  /* Back into the parsed tile: contiguous quantized arrays, triangles,
   * edge lists by position. */
  u32 n = T.n, tn = T.tn;
  u16 *uvh = (u16 *)take(n * 6u, &oom);
  u32 *tris = (u32 *)take(tn * 12u, &oom);
  if (oom) return (st->status = QM_OOM);
  u16 *U = uvh, *V = uvh + n, *H = uvh + 2u * n;
  /* The tile's height range widened to what the cut made: a fill above its
   * highest point or a cut below its lowest was clamped flat (5.16b). */
  double lo = m->minHeight, hi = m->maxHeight;
  for (u32 v = 0; v < n; v++) { if (zNew[v] < lo) lo = zNew[v]; if (zNew[v] > hi) hi = zNew[v]; }
  if (lo < m->minHeight || hi > m->maxHeight) {
    m->minHeight = (float)(lo - 0.01);
    m->maxHeight = (float)(hi + 0.01);
  }
  const double span = (double)m->maxHeight - (double)m->minHeight;
  for (u32 v = 0; v < n; v++) {
    double x = T.x[v] + 0.5, y = T.y[v] + 0.5;
    U[v] = (u16)(x < 0 ? 0 : x > Q ? Q : x);
    V[v] = (u16)(y < 0 ? 0 : y > Q ? Q : y);
    double h = span > 0 ? (zNew[v] - (double)m->minHeight) / span * Q + 0.5 : 0;
    H[v] = (u16)(h < 0 ? 0 : h > Q ? Q : h);
  }
  /* Rounded to whole units, a sliver can fold flat or over. One with a
   * corner on (or past) its long edge is flipped with the triangle across
   * that edge, which leaves two good ones and the surface closed; the few
   * that cannot be (two corners rounded onto one point) are dropped, and
   * they cover no ground. */
  for (u32 pass = 0; pass < 4; pass++) {
    u32 fixed = 0, bad = 0;
    for (u32 t = 0; t < tn; t++) {
      if (area_q(U, V, T.t[t * 3], T.t[t * 3 + 1], T.t[t * 3 + 2]) > 0) continue;
      bad++;
      /* Its edges, longest first. */
      u32 ks[3] = { 0, 1, 2 };
      i64 len[3];
      for (u32 k = 0; k < 3; k++) {
        u32 p0 = T.t[t * 3 + k], p1 = T.t[t * 3 + (k + 1) % 3];
        i64 dx = (i64)U[p1] - (i64)U[p0], dy = (i64)V[p1] - (i64)V[p0];
        len[k] = dx * dx + dy * dy;
      }
      for (u32 i = 0; i < 2; i++) for (u32 j = i + 1; j < 3; j++) if (len[ks[j]] > len[ks[i]]) { u32 x = ks[i]; ks[i] = ks[j]; ks[j] = x; }
      for (u32 e = 0; e < 3; e++) {
        u32 k = ks[e], nb = T.adj[t * 3 + k];
        if (nb == NONE) continue;
        u32 A = T.t[t * 3 + k], B = T.t[t * 3 + (k + 1) % 3], C = T.t[t * 3 + (k + 2) % 3];
        u32 j = 0;
        while (j < 3 && !(T.t[nb * 3 + j] == B && T.t[nb * 3 + (j + 1) % 3] == A)) j++;
        if (j == 3) continue;
        u32 D = T.t[nb * 3 + (j + 2) % 3];
        if (area_q(U, V, C, A, D) <= 0 || area_q(U, V, D, B, C) <= 0) continue;
        u32 nBC = T.adj[t * 3 + (k + 1) % 3], nCA = T.adj[t * 3 + (k + 2) % 3];
        u32 nAD = T.adj[nb * 3 + (j + 1) % 3], nDB = T.adj[nb * 3 + (j + 2) % 3];
        set_tri(&T, t, C, A, D, nCA, nAD, nb);
        set_tri(&T, nb, D, B, C, nDB, nBC, t);
        repoint(&T, nAD, nb, t);
        repoint(&T, nBC, t, nb);
        fixed++;
        break;
      }
    }
    st->flipped += fixed;
    if (!bad || !fixed) break;
  }
  /* Two vertices rounded onto one point are one vertex: the slivers
   * between them vanish and their neighbours meet (the vertex the tile
   * came with, or the first one made, keeps the place). */
  u32 *same = (u32 *)take(n * 4u + 4u, &oom);
  u32 hcap2 = 16, hbits = 4;
  while (hcap2 < n * 2u) { hcap2 <<= 1; hbits++; }
  u32 *hpos = (u32 *)take(hcap2 * 4u, &oom), *hvtx = (u32 *)take(hcap2 * 4u, &oom);
  if (oom) return (st->status = QM_OOM);
  for (u32 i = 0; i < hcap2; i++) hvtx[i] = NONE;
  u32 merged = 0;
  for (u32 v = 0; v < n; v++) {
    u32 key = ((u32)U[v] << 16) | V[v];
    u32 h = (key * 2654435761u) >> (32u - hbits);   /* the top bits: the low ones saw only V (a quarter of the decode, 5.16b) */
    while (hvtx[h] != NONE && hpos[h] != key) h = (h + 1u) & (hcap2 - 1u);
    if (hvtx[h] == NONE) { hpos[h] = key; hvtx[h] = v; same[v] = v; }
    else { same[v] = hvtx[h]; merged++; }
  }
  /* A sliver still folded over (rounding put a corner past the edge
   * opposite, and no flip mended it) left a crack where it was dropped,
   * metres tall where its corners' heights differed: its shortest edge, a
   * few units long at most, is collapsed instead (the older vertex stays),
   * and its neighbours close over it. */
  for (u32 t = 0; t < tn; t++) {
    u32 a = same[T.t[t * 3]], b = same[T.t[t * 3 + 1]], c = same[T.t[t * 3 + 2]];
    if (a == b || b == c || c == a || area_q(U, V, a, b, c) > 0) continue;
    u32 v3[3] = { a, b, c };
    i64 best = -1;
    u32 k0 = 0;
    for (u32 k = 0; k < 3; k++) {
      u32 p0 = v3[k], p1 = v3[(k + 1) % 3];
      i64 dx = (i64)U[p1] - (i64)U[p0], dy = (i64)V[p1] - (i64)V[p0], l2 = dx * dx + dy * dy;
      if (best < 0 || l2 < best) { best = l2; k0 = k; }
    }
    if (best > 16) continue;
    u32 stays = v3[k0], gone = v3[(k0 + 1) % 3];
    if (gone < stays) { u32 x = stays; stays = gone; gone = x; }
    for (u32 v = 0; v < n; v++) if (same[v] == gone) same[v] = stays;
    merged++;
  }
  /* A flat sliver left (its corners in a line, the flip not possible) is
   * dropped too, its middle corner first set to the height of the long
   * edge it lies on: its neighbours then meet along that edge without a
   * crack. */
  for (u32 t = 0; t < tn; t++) {
    u32 a = same[T.t[t * 3]], b = same[T.t[t * 3 + 1]], c = same[T.t[t * 3 + 2]];
    if (a == b || b == c || c == a || area_q(U, V, a, b, c) > 0) continue;
    u32 v3[3] = { a, b, c };
    i64 best = -1;
    u32 k0 = 0;
    for (u32 k = 0; k < 3; k++) {
      u32 p0 = v3[k], p1 = v3[(k + 1) % 3];
      i64 dx = (i64)U[p1] - (i64)U[p0], dy = (i64)V[p1] - (i64)V[p0];
      if (dx * dx + dy * dy > best) { best = dx * dx + dy * dy; k0 = k; }
    }
    u32 p0 = v3[k0], p1 = v3[(k0 + 1) % 3], mid = v3[(k0 + 2) % 3];
    if (best <= 0 || mid < n0) continue;     /* the tile's own vertices keep their heights */
    double ex = (double)U[p1] - U[p0], ey = (double)V[p1] - V[p0];
    double f = (((double)U[mid] - U[p0]) * ex + ((double)V[mid] - V[p0]) * ey) / (double)best;
    if (f < 0) f = 0;
    if (f > 1) f = 1;
    H[mid] = (u16)((double)H[p0] + ((double)H[p1] - H[p0]) * f + 0.5);
  }
  u32 kept = 0;
  for (u32 t = 0; t < tn; t++) {
    u32 a = same[T.t[t * 3]], b = same[T.t[t * 3 + 1]], c = same[T.t[t * 3 + 2]];
    if (a == b || b == c || c == a || area_q(U, V, a, b, c) <= 0) continue;
    tris[kept * 3] = a; tris[kept * 3 + 1] = b; tris[kept * 3 + 2] = c;
    kept++;
  }
  st->dropped = tn - kept;
  st->merged = merged;
  tris = close_holes(tris, &kept, U, V, &st->closed, &oom);
  if (oom) return (st->status = QM_OOM);
  tn = kept;
  u32 counts[4] = { 0, 0, 0, 0 };
  for (u32 v = 0; v < n; v++) {
    if (same[v] != v) continue;
    if (U[v] == 0) counts[0]++;
    if (V[v] == 0) counts[1]++;
    if (U[v] == (u16)Q) counts[2]++;
    if (V[v] == (u16)Q) counts[3]++;
  }
  for (int e = 0; e < 4; e++) {
    m->edges[e] = (u32 *)take(counts[e] * 4u + 4u, &oom);
    m->edgeCount[e] = 0;
  }
  if (oom) return (st->status = QM_OOM);
  for (u32 v = 0; v < n; v++) {
    if (same[v] != v) continue;
    if (U[v] == 0) m->edges[0][m->edgeCount[0]++] = v;
    if (V[v] == 0) m->edges[1][m->edgeCount[1]++] = v;
    if (U[v] == (u16)Q) m->edges[2][m->edgeCount[2]++] = v;
    if (V[v] == (u16)Q) m->edges[3][m->edgeCount[3]++] = v;
  }
  m->u = U; m->v = V; m->h = H;
  m->vertexCount = n;
  m->tris = tris;
  m->triangleCount = tn;
  m->recompute = recompute;
  m->face = faceCode;
  m->originalCount = n0;
  st->addedVertices = n - n0;
  st->addedTriangles = tn > tn0 ? tn - tn0 : 0;
  return (st->status = QM_OK);
}

#pragma clang attribute pop
