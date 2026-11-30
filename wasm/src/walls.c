/* walls.c — retaining walls beside roads (Stages 5.18r, 5.18s): see walls.h. */

#include "walls.h"

int wall_find(const double *h, double zc, double run, WallFound *f) {
  const u32 r = (u32)(run / WALL_STEP + 0.5), last = (u32)(WALL_REACH / WALL_STEP + 0.5), on = (u32)(2.0 / WALL_STEP + 0.5);
  for (u32 i = 0; i <= last && i + r < WALL_N; i++) {
    if (!(m_abs(h[i] - zc) <= WALL_FLAT)) return 0;       /* not level with the road up to here (or not known): none */
    const double rise = h[i + r] - h[i];
    if (!(m_abs(rise) >= WALL_LEAST)) { if (rise != rise) return 0; continue; }
    const double up = rise > 0 ? 1.0 : -1.0;
    u32 e = i + r;
    while (e + 1u < WALL_N && e < i + r + on && (h[e + 1u] - h[e]) * up > WALL_ONTO * WALL_STEP) e++;   /* on through the smear */
    const double top = h[e];
    for (u32 j = e + 1u; j <= e + on && j < WALL_N; j++) if ((h[j] - top) * up > WALL_ON) return 0;   /* going on: a bank */
    const double mid = 0.5 * (h[i] + top);
    double at = (double)e;
    for (u32 j = i; j < e; j++) if ((h[j + 1u] - mid) * up >= 0) { at = j + (mid - h[j]) / (h[j + 1u] - h[j]); break; }
    f->w = at * WALL_STEP;
    f->near = h[i];
    f->far = top;
    /* Its zone: as far as the step reaches from it either way, and a reading's width more. */
    const double a = f->w - i * WALL_STEP, b = e * WALL_STEP - f->w;
    f->zone = (a > b ? a : b) + 0.5 * WALL_STEP;
    if (f->zone < WALL_ZONE) f->zone = WALL_ZONE;
    return 1;
  }
  return 0;
}

/* Whether samples j - 1 and j follow on from each other: in order, WALL_GAP apart at most. */
static int follows(const double *s, u32 j) { const double d = s[j] - s[j - 1u]; return d >= 0 && d <= WALL_GAP; }

/* v's tent average over WALL_SMOOTH either way within the samples [a, b) (all following on). */
static void smooth_run(const double *s, double *v, u32 a, u32 b, double *tmp) {
  for (u32 i = a; i < b; i++) {
    double sum = v[i], w = 1.0;
    for (u32 j = a; j < b; j++) {
      const double d = m_abs(s[j] - s[i]);
      if (j == i || d >= WALL_SMOOTH) continue;
      const double k = 1.0 - d / WALL_SMOOTH;
      sum += k * v[j]; w += k;
    }
    tmp[i] = sum / w;
  }
  for (u32 i = a; i < b; i++) v[i] = tmp[i];
}

void wall_runs(const double *s, double *W, double *N, double *F, double *Z, const double *K, u32 n, double *tmp) {
  for (u32 k = 1; k + 1u < n; k++)
    if (W[k] < 0 && W[k - 1u] >= 0 && W[k + 1u] >= 0 && follows(s, k) && follows(s, k + 1u) && m_abs(W[k + 1u] - W[k - 1u]) <= WALL_JUMP) {
      W[k] = 0.5 * (W[k - 1u] + W[k + 1u]);
      N[k] = 0.5 * (N[k - 1u] + N[k + 1u]);
      F[k] = 0.5 * (F[k - 1u] + F[k + 1u]);
      Z[k] = 0.5 * (Z[k - 1u] + Z[k + 1u]);
    }
  for (u32 a = 0; a < n;) {
    if (W[a] < 0) { a++; continue; }
    u32 b = a + 1u, sharp = K[a] > 0.5;
    while (b < n && W[b] >= 0 && follows(s, b) && m_abs(W[b] - W[b - 1u]) <= WALL_JUMP) { sharp += K[b] > 0.5; b++; }
    if (s[b - 1u] - s[a] < WALL_LEN - WALL_SAMPLE - 1e-6 || sharp < WALL_SEED) { for (u32 k = a; k < b; k++) W[k] = -1.0; }
    else { smooth_run(s, W, a, b, tmp); smooth_run(s, N, a, b, tmp); smooth_run(s, F, a, b, tmp); smooth_run(s, Z, a, b, tmp); }
    a = b;
  }
}

/**
 * A road stretch's walls from readings of the ground across it (Stage 5.18s): measured once from the terrain's finest
 * level by the tunnels' thread (js/engine/tunnels/wall-profiles.js) and taken by every tile cut along it (shape.c, a
 * line's measured walls), so they stand alike in every tile and at every level.
 * @param sOff      metres along the line at each of n positions (rising), float64
 * @param halfOff   the half of its level width there, float64
 * @param zcOff     the ground at its middle, float64 (NaN: not known)
 * @param hlOff, hrOff  the ground every WALL_STEP out from its level width's edge to the left and to the right, WALL_N a
 *                  position, float64 (NaN: not known)
 * @param n         positions
 * @param outOff    where the walls go: for each position, [s, dL, nL, fL, zL, dR, nR, fR, zR] (d: metres from the middle
 *                  to the wall, -1 none that side; n, f: the ground's heights on its road's side and past it; z: its
 *                  zone), float32: every position, so a tile knows where the walls were measured and none stand
 * Returns how many positions were written (n, 0 where the arena ran out).
 */
EXPORT u32 wall_profile(u32 sOff, u32 halfOff, u32 zcOff, u32 hlOff, u32 hrOff, u32 n, u32 outOff) {
  const double *s = (const double *)PTR(sOff), *half = (const double *)PTR(halfOff), *zc = (const double *)PTR(zcOff);
  float *out = (float *)PTR(outOff);
  u32 off[11];
  for (u32 k = 0; k < 11u; k++) if (!(off[k] = arena_alloc(n * 8u + 8u))) return 0;
  double *W[2], *N[2], *F[2], *Z[2], *K[2];
  for (u32 e = 0; e < 2u; e++) {
    W[e] = (double *)PTR(off[e * 5u]); N[e] = (double *)PTR(off[e * 5u + 1u]); F[e] = (double *)PTR(off[e * 5u + 2u]);
    Z[e] = (double *)PTR(off[e * 5u + 3u]); K[e] = (double *)PTR(off[e * 5u + 4u]);
    const double *h = (const double *)PTR(e ? hrOff : hlOff);
    for (u32 i = 0; i < n; i++) {
      WallFound f;
      K[e][i] = 0;
      if (wall_find(h + i * WALL_N, zc[i], WALL_RUN, &f)) K[e][i] = 1;
      else if (!wall_find(h + i * WALL_N, zc[i], WALL_SOFT, &f)) { W[e][i] = -1.0; N[e][i] = F[e][i] = Z[e][i] = 0; continue; }
      W[e][i] = f.w; N[e][i] = f.near; F[e][i] = f.far; Z[e][i] = f.zone;
    }
    wall_runs(s, W[e], N[e], F[e], Z[e], K[e], n, (double *)PTR(off[10]));
  }
  u32 m = 0;
  for (u32 i = 0; i < n; i++) {
    float *o = out + m * 9u;
    o[0] = (float)s[i];
    for (u32 e = 0; e < 2u; e++) {
      const int has = W[e][i] >= 0;
      o[1u + e * 4u] = has ? (float)(half[i] + W[e][i]) : -1.0f;
      o[2u + e * 4u] = has ? (float)N[e][i] : 0.0f;
      o[3u + e * 4u] = has ? (float)F[e][i] : 0.0f;
      o[4u + e * 4u] = has ? (float)Z[e][i] : 0.0f;
    }
    m++;
  }
  return m;
}
