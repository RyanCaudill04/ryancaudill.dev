// Small maths shared by the 3D stage: easing, 4 × 4 matrices (column-major,
// as WebGL takes them) and a node that places things relative to a parent.

export const TAU = Math.PI * 2;
export const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
export const lerp = (a, b, t) => a + (b - a) * t;
export const smooth = (t) => t * t * (3 - 2 * t);
/** Moves cur toward target at the same pace whatever the frame rate. */
export const damp = (cur, target, rate, dt) => lerp(cur, target, 1 - Math.exp(-rate * dt));

/** A small seeded random generator, so everything looks the same every load. */
export function rng(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const identity = () => new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

/** out = a × b. out may not be a or b. */
export function multiply(out, a, b) {
  for (let c = 0; c < 16; c += 4) {
    for (let r = 0; r < 4; r++) {
      out[c + r] = a[r] * b[c] + a[r + 4] * b[c + 1] + a[r + 8] * b[c + 2] + a[r + 12] * b[c + 3];
    }
  }
  return out;
}

/** A rotation about x, then y, then z (as Rx · Ry · Rz), scaled, then moved. */
export function place({ x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, scale = 1 } = {}, out = new Float32Array(16)) {
  const a = Math.cos(rx), b = Math.sin(rx);
  const c = Math.cos(ry), d = Math.sin(ry);
  const e = Math.cos(rz), f = Math.sin(rz);
  out[0] = c * e * scale;
  out[1] = (a * f + b * e * d) * scale;
  out[2] = (b * f - a * e * d) * scale;
  out[3] = 0;
  out[4] = -c * f * scale;
  out[5] = (a * e - b * f * d) * scale;
  out[6] = (b * e + a * f * d) * scale;
  out[7] = 0;
  out[8] = d * scale;
  out[9] = -b * c * scale;
  out[10] = a * c * scale;
  out[11] = 0;
  out[12] = x;
  out[13] = y;
  out[14] = z;
  out[15] = 1;
  return out;
}

/** The point p, moved by the matrix m. */
export function apply(m, [x, y, z]) {
  return [
    m[0] * x + m[4] * y + m[8] * z + m[12],
    m[1] * x + m[5] * y + m[9] * z + m[13],
    m[2] * x + m[6] * y + m[10] * z + m[14],
  ];
}

/** Something with a place in the world, carried along by its parent. */
export class Node {
  constructor(parent = null) {
    this.at = { x: 0, y: 0, z: 0, rx: 0, ry: 0 };
    this.world = identity();
    this.local = identity();
    this.children = [];
    parent?.children.push(this);
  }

  update(parent = null) {
    place(this.at, this.local);
    if (parent) multiply(this.world, parent, this.local);
    else this.world.set(this.local);
    for (const child of this.children) child.update(this.world);
  }
}
