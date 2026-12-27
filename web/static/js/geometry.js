// Turns outlines into solid shapes: extrusions with softened edges, turned
// (lathed) parts, tubes. Each function returns plain arrays:
//
//   position, normal   x, y, z per vertex
//   uv                 u, v per vertex, or null
//   shade              0..1 per vertex, how open to the light it is, or null
//   index              three per triangle, anticlockwise from outside
//
// A shape is { outer, holes }: lists of [x, y] points, in either direction.

import { TAU } from './math.js';

const CREASE = Math.cos(0.62); // edges that turn less than this are shaded as one curve

const empty = () => ({ position: [], normal: [], uv: null, shade: null, index: [] });

// ---------------------------------------------------------------------------
// Outlines
// ---------------------------------------------------------------------------

/** n + 1 points along an arc, from angle a to angle b. */
export function arc(x, y, r, a, b, n = 6) {
  const out = [];
  for (let i = 0; i <= n; i++) {
    const t = a + ((b - a) * i) / n;
    out.push([x + Math.cos(t) * r, y + Math.sin(t) * r]);
  }
  return out;
}

/** A rectangle from (x, y) with rounded corners, n segments to each. */
export function rounded(x, y, w, h, r = 0, n = 5) {
  r = Math.min(r, w / 2, h / 2);
  if (r <= 0 || n < 1) return [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
  const q = Math.PI / 2;
  return tidy([
    ...arc(x + w - r, y + r, r, -q, 0, n),
    ...arc(x + w - r, y + h - r, r, 0, q, n),
    ...arc(x + r, y + h - r, r, q, 2 * q, n),
    ...arc(x + r, y + r, r, 2 * q, 3 * q, n),
  ]);
}

export const circle = (x, y, r, n = 28) => tidy(arc(x, y, r, 0, TAU, n));

/** Drops points that repeat the one before (or, at the end, the first). */
function tidy(points) {
  const far = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]) > 1e-5;
  const out = points.filter((p, i) => i === 0 || far(p, points[i - 1]));
  while (out.length > 1 && !far(out[0], out[out.length - 1])) out.pop();
  return out;
}

const area = (ring) => ring.reduce((sum, [x, y], i) => {
  const [u, v] = ring[(i + 1) % ring.length];
  return sum + (x * v - u * y) / 2;
}, 0);

/** The shape with its outline anticlockwise and its holes clockwise, so the
 *  solid is always on the left. */
function oriented({ outer, holes = [] }) {
  const turn = (ring, sign) => {
    const t = tidy(ring);
    return Math.sign(area(t)) === sign ? t : t.reverse();
  };
  return [turn(outer, 1), ...holes.map((h) => turn(h, -1))];
}

// ---------------------------------------------------------------------------
// Filling an outline with triangles
// ---------------------------------------------------------------------------

const cross = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
const same = (a, b) => a[0] === b[0] && a[1] === b[1];
const inside = (p, a, b, c) => cross(a, b, p) >= 0 && cross(b, c, p) >= 0 && cross(c, a, p) >= 0;

/** Cuts a slit from a hole to the outline around it, making one ring of both. */
function join(points, ring, hole) {
  let start = 0;
  for (let i = 1; i < hole.length; i++) if (points[hole[i]][0] > points[hole[start]][0]) start = i;
  const m = points[hole[start]];

  // Look right from the hole's rightmost point for the nearest edge. The
  // solid is on the left of an edge, so only one running upward can face us.
  let best = Infinity;
  let at = -1;
  for (let i = 0; i < ring.length; i++) {
    const a = points[ring[i]];
    const b = points[ring[(i + 1) % ring.length]];
    if (a[1] > m[1] || b[1] < m[1] || a[1] === b[1]) continue;
    const x = a[0] + ((m[1] - a[1]) / (b[1] - a[1])) * (b[0] - a[0]);
    if (x < m[0] - 1e-9 || x >= best) continue;
    best = x;
    at = a[0] > b[0] ? i : (i + 1) % ring.length;
  }
  if (at < 0) throw new Error('a hole lies outside its outline');

  // Anything poking into the triangle between the two would cross the slit,
  // so aim for the one nearest the line of sight instead.
  const hit = [best, m[1]];
  const p = points[ring[at]];
  const tri = p[1] < m[1] ? [m, p, hit] : [m, hit, p];
  let slope = same(p, hit) ? 0 : Math.abs(p[1] - m[1]) / Math.max(1e-9, p[0] - m[0]);
  for (let i = 0; i < ring.length && slope > 0; i++) {
    const q = points[ring[i]];
    if (same(q, p) || q[0] <= m[0] || !inside(q, ...tri)) continue;
    const before = points[ring[(i + ring.length - 1) % ring.length]];
    const after = points[ring[(i + 1) % ring.length]];
    const sees = cross(before, q, after) >= 0
      ? cross(q, after, m) >= 0 && cross(before, q, m) >= 0
      : cross(q, after, m) >= 0 || cross(before, q, m) >= 0;
    const s = Math.abs(q[1] - m[1]) / (q[0] - m[0]);
    if (sees && s < slope) {
      slope = s;
      at = i;
    }
  }
  return [...ring.slice(0, at + 1), ...hole.slice(start), ...hole.slice(0, start + 1), ...ring.slice(at)];
}

/** Triangles filling rings[0] less the rest, as indices into rings.flat().
 *  Rings must be oriented(). */
export function triangulate(rings) {
  const points = rings.flat();
  let from = 0;
  const [outer, ...holes] = rings.map((ring) => ring.map(() => from++));
  const right = (ring) => Math.max(...ring.map((i) => points[i][0]));
  let ring = outer;
  for (const hole of holes.sort((a, b) => right(b) - right(a))) ring = join(points, ring, hole);

  const out = [];
  ring = ring.slice();
  let i = 0;
  let misses = 0;
  while (ring.length > 3) {
    const n = ring.length;
    const [ia, ib, ic] = [ring[(i + n - 1) % n], ring[i % n], ring[(i + 1) % n]];
    const [a, b, c] = [points[ia], points[ib], points[ic]];
    const turn = cross(a, b, c);
    // An ear: a corner that turns left with nothing else in it. A corner
    // with no area at all is dropped once nothing better is left.
    const ear = turn > 1e-10
      ? !ring.some((k) => { const p = points[k]; return !same(p, a) && !same(p, b) && !same(p, c) && inside(p, a, b, c); })
      : misses > n && turn > -1e-10;
    if (ear || misses > 2 * n) {
      if (turn > 1e-10) out.push(ia, ib, ic);
      ring.splice(i % n, 1);
      i = (i % n) + 1; // skip a corner, which avoids long fans of slivers
      misses = 0;
    } else {
      i++;
      misses++;
    }
    i %= ring.length;
  }
  if (cross(...ring.map((k) => points[k])) > 1e-10) out.push(...ring);
  return out;
}

// ---------------------------------------------------------------------------
// Solids
// ---------------------------------------------------------------------------

/** A flat face cut from a shape drawn in (x, z), lying at y = 0 and facing up
 *  or down. uv runs 0..1 over w × d; seen from below it's mirrored in x. */
export function face(shape, up, w, d) {
  const rings = oriented(shape);
  const g = empty();
  g.uv = [];
  for (const [x, z] of rings.flat()) {
    g.position.push(x, 0, z);
    g.normal.push(0, up ? 1 : -1, 0);
    g.uv.push(up ? x / w : 1 - x / w, z / d);
  }
  const t = triangulate(rings);
  for (let i = 0; i < t.length; i += 3) {
    if (up) g.index.push(t[i], t[i + 2], t[i + 1]);
    else g.index.push(t[i], t[i + 1], t[i + 2]);
  }
  return g;
}

/**
 * Pushes a shape drawn in (x, y) along z, from 0 to depth.
 *   bevel      softens the edges: the sides swell out by this much, and the
 *              ends move out by it too, so the shape given is the flat face
 *   segments   steps in the rounding of each edge
 *   well       darkens the inside of holes with depth: [z, shade] stops from
 *              the front (z = depth) to the back
 */
export function extrude(shape, depth, { bevel = 0, segments = 2, well = null } = {}) {
  const rings = oriented(shape);
  const g = empty();
  if (well) g.shade = [];
  const add = (x, y, z, nx, ny, nz, shade = 1) => {
    g.position.push(x, y, z);
    g.normal.push(nx, ny, nz);
    g.shade?.push(shade);
    return g.position.length / 3 - 1;
  };

  // The ends.
  const t = triangulate(rings);
  for (const [z, n] of [[depth + bevel, 1], [-bevel, -1]]) {
    const base = g.position.length / 3;
    for (const [x, y] of rings.flat()) add(x, y, z, 0, 0, n);
    for (let i = 0; i < t.length; i += 3) {
      if (n > 0) g.index.push(base + t[i], base + t[i + 1], base + t[i + 2]);
      else g.index.push(base + t[i], base + t[i + 2], base + t[i + 1]);
    }
  }

  // The sides, front to back: [how far out, z, normal's lean along z, shade].
  const front = [];
  for (let j = 0; bevel > 0 && j < segments; j++) {
    const a = (Math.PI / 2) * (1 - j / segments);
    front.push([bevel * Math.cos(a), bevel * Math.sin(a), Math.sin(a)]);
  }
  front.push([bevel, 0, 0]);
  const back = front.map(([o, z, lean]) => [o, -z, -lean, 1]).reverse();
  const plain = [...front.map(([o, z, lean]) => [o, depth + z, lean, 1]), ...back];

  rings.forEach((ring, r) => {
    let steps = plain;
    if (r > 0 && well) {
      const last = well[well.length - 1][1];
      steps = [
        ...front.map(([o, z, lean]) => [o, depth + z, lean, well[0][1]]),
        ...well.slice(1).map(([z, shade]) => [bevel, z, 0, shade]),
        ...back.map(([o, z, lean]) => [o, z, lean, last]),
      ];
    }
    const n = ring.length;
    const out = ring.map((p, i) => {
      const q = ring[(i + 1) % n];
      const l = Math.hypot(q[0] - p[0], q[1] - p[1]);
      return [(q[1] - p[1]) / l, (p[0] - q[0]) / l]; // the edge from i to i + 1 faces this way
    });
    // At each corner: which way to swell, and one shared normal if it's gentle.
    const corner = ring.map((_, i) => {
      const a = out[(i + n - 1) % n];
      const b = out[i];
      const dot = a[0] * b[0] + a[1] * b[1];
      const k = 1 / Math.max(0.3, 1 + dot);
      const swell = [(a[0] + b[0]) * k, (a[1] + b[1]) * k];
      const l = Math.hypot(a[0] + b[0], a[1] + b[1]) || 1;
      return { swell, soft: dot > CREASE ? [(a[0] + b[0]) / l, (a[1] + b[1]) / l] : null };
    });
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const base = g.position.length / 3;
      for (const [o, z, lean, shade] of steps) {
        const flat = Math.sqrt(1 - lean * lean);
        for (const k of [i, j]) {
          const [nx, ny] = corner[k].soft || out[i];
          add(ring[k][0] + corner[k].swell[0] * o, ring[k][1] + corner[k].swell[1] * o, z, nx * flat, ny * flat, lean, shade);
        }
      }
      for (let s = 0; s < steps.length - 1; s++) {
        const a = base + s * 2;
        g.index.push(a, a + 2, a + 3, a, a + 3, a + 1);
      }
    }
  });
  return g;
}

/** Stands an extrusion drawn in (x, y) up along y. */
const upright = (g) => turned(g, ([x, y, z]) => [x, z, -y]);
/** Lays one drawn in (x, z) down from y = 0. */
export const hanging = (g) => turned(g, ([x, y, z]) => [x, -z, y]);

function turned(g, f) {
  for (const list of [g.position, g.normal]) {
    for (let i = 0; i < list.length; i += 3) [list[i], list[i + 1], list[i + 2]] = f([list[i], list[i + 1], list[i + 2]]);
  }
  return g;
}

/** A box w × h × d with softened edges, its base centred on the origin. */
export function block(w, h, d, { r = 0.2, bevel = 0.08, segments = 2, corners = 4 } = {}) {
  const b = Math.min(bevel, h / 3, w / 4, d / 4);
  const s = rounded(-w / 2 + b, -d / 2 + b, w - 2 * b, d - 2 * b, r - b, corners);
  const g = upright(extrude({ outer: s }, h - 2 * b, { bevel: b, segments }));
  for (let i = 1; i < g.position.length; i += 3) g.position[i] += b;
  return g;
}

/**
 * Turns a profile round the y axis. The profile is [radius, y] points, going
 * up the outside; corners sharper than a crease stay sharp.
 */
export function lathe(profile, n = 28, { from = 0, to = TAU, shade = null } = {}) {
  const g = empty();
  if (shade) g.shade = [];
  const sides = [];
  for (let j = 0; j < profile.length - 1; j++) {
    const dr = profile[j + 1][0] - profile[j][0];
    const dy = profile[j + 1][1] - profile[j][1];
    const l = Math.hypot(dr, dy) || 1;
    sides.push([dy / l, -dr / l]);
  }
  const soft = (a, b, own) => {
    if (!a || !b || a[0] * b[0] + a[1] * b[1] < CREASE) return own;
    const l = Math.hypot(a[0] + b[0], a[1] + b[1]);
    return [(a[0] + b[0]) / l, (a[1] + b[1]) / l];
  };
  sides.forEach((side, j) => {
    const lower = soft(sides[j - 1], side, side);
    const upper = soft(side, sides[j + 1], side);
    const base = g.position.length / 3;
    for (let k = 0; k <= n; k++) {
      const a = from + ((to - from) * k) / n;
      const c = Math.cos(a);
      const s = Math.sin(a);
      for (const [[r, y], [nr, ny], e] of [[profile[j], lower, j], [profile[j + 1], upper, j + 1]]) {
        g.position.push(r * c, y, r * s);
        g.normal.push(nr * c, ny, nr * s);
        g.shade?.push(shade[e]);
      }
    }
    for (let k = 0; k < n; k++) {
      const a = base + k * 2;
      if (profile[j + 1][0] > 1e-6) g.index.push(a, a + 1, a + 3);
      if (profile[j][0] > 1e-6) g.index.push(a, a + 3, a + 2);
    }
  });
  return g;
}

/** A cylinder standing on y = 0, its rims softened. */
export function cylinder(r, h, n = 28, bevel = 0.08) {
  const b = Math.min(bevel, h / 3, r / 3);
  const c = b * 0.293; // the middle of each softened rim
  return lathe([[0, 0], [r - b, 0], [r - c, c], [r, b], [r, h - b], [r - c, h - c], [r - b, h], [0, h]], n);
}

export function torus(R, r, n = 48, m = 10) {
  return lathe(Array.from({ length: m + 1 }, (_, i) => [R + r * Math.cos((i / m) * TAU), r * Math.sin((i / m) * TAU)]), n);
}

/** A round cable through a list of points. */
export function tube(points, r, n = 32, m = 10) {
  const at = (t) => {
    const f = Math.min(t * (points.length - 1), points.length - 1 - 1e-6);
    const i = Math.floor(f);
    const u = f - i;
    const [a, b, c, d] = [-1, 0, 1, 2].map((k) => points[Math.min(points.length - 1, Math.max(0, i + k))]);
    return b.map((_, k) => 0.5 * (2 * b[k] + (c[k] - a[k]) * u + (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k]) * u * u + (3 * b[k] - a[k] - 3 * c[k] + d[k]) * u ** 3));
  };
  const unit = (v) => { const l = Math.hypot(...v) || 1; return v.map((x) => x / l); };
  const x3 = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const g = empty();
  let side = [0, 1, 0];
  for (let i = 0; i <= n; i++) {
    const p = at(i / n);
    const q = at(Math.min(1, i / n + 1e-3));
    const o = at(Math.max(0, i / n - 1e-3));
    const along = unit(q.map((v, k) => v - o[k]));
    // Carry the last ring's frame along, so the tube never twists.
    const k = side[0] * along[0] + side[1] * along[1] + side[2] * along[2];
    side = unit(side.map((v, e) => v - along[e] * k));
    const other = x3(along, side);
    for (let j = 0; j <= m; j++) {
      const a = (j / m) * TAU;
      const nrm = side.map((v, e) => v * Math.cos(a) + other[e] * Math.sin(a));
      g.normal.push(...nrm);
      g.position.push(...p.map((v, e) => v + nrm[e] * r));
      if (i && j) {
        const c = i * (m + 1) + j;
        const b = c - m - 1;
        g.index.push(b - 1, b, c, b - 1, c, c - 1);
      }
    }
  }
  return g;
}

/** A printed sheet w × d, its corner at the origin, lying flat. */
export function sheet(w, d) {
  return { ...empty(), position: [0, 0, 0, w, 0, 0, w, 0, d, 0, 0, d], normal: [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0], uv: [0, 0, 1, 0, 1, 1, 0, 1], index: [0, 2, 1, 0, 3, 2] };
}
