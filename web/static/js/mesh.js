// Packs a model for the graphics card. Every solid part goes into one pair of
// buffers with its material written into its vertices, so a whole layer of
// the stack is a single draw however many parts it has.

import { apply, place } from './math.js';

export const STRIDE = 36; // bytes per vertex; renderer.js describes the layout

/**
 * A material. metal, rough, coat (a gloss layer on top), brush (strokes) and
 * grain (a moulded texture) all run 0..1.
 */
export const material = (color, { metal = 0, rough = 0.5, coat = 0, brush = 0, grain = 0 } = {}) => ({
  bytes: [color >> 16, (color >> 8) & 255, color & 255, grain * 255, metal * 255, rough * 255, coat * 255, brush * 255],
});

export class Mesh {
  constructor() {
    this.vertices = 0;
    this.indices = 0;
    this.draws = [];
    this.#grow(1 << 16);
    this.index = new Uint32Array(1 << 17);
  }

  #grow(count) {
    const data = new ArrayBuffer(count * STRIDE);
    if (this.data) new Uint8Array(data).set(new Uint8Array(this.data));
    this.data = data;
    this.floats = new Float32Array(data);
    this.shorts = new Int16Array(data);
    this.bytes = new Uint8Array(data);
    this.room = count;
  }

  /**
   * Starts a draw: everything added until the next begin() is drawn together,
   * carried by node.
   *   kind    'solid', 'board' (painted sheets) or 'print' (ink with holes in it)
   *   casts   whether it throws shadows and hems in its neighbours
   *   map, detail, grain, emit   see renderer.js
   */
  begin(node, options = {}) {
    this.draw = { node, kind: 'solid', casts: true, first: this.indices, count: 0, low: [Infinity, Infinity, Infinity], high: [-Infinity, -Infinity, -Infinity], ...options };
    this.draws.push(this.draw);
    return this.draw;
  }

  /** Adds a geometry.js shape, moved by at (an { x, y, z, rx, ry, rz, scale }). */
  add(g, material, at = {}, open = 1) {
    const count = g.position.length / 3;
    if (this.vertices + count > this.room) this.#grow(Math.max(this.room * 2, this.vertices + count));
    if (this.indices + g.index.length > this.index.length) {
      const index = new Uint32Array(Math.max(this.index.length * 2, this.indices + g.index.length));
      index.set(this.index);
      this.index = index;
    }
    const m = place(at);
    const scale = 32767 / (at.scale || 1);
    const { low, high } = this.draw;
    for (let i = 0; i < count; i++) {
      const p = apply(m, [g.position[i * 3], g.position[i * 3 + 1], g.position[i * 3 + 2]]);
      const [nx, ny, nz] = [g.normal[i * 3], g.normal[i * 3 + 1], g.normal[i * 3 + 2]];
      const v = this.vertices + i;
      const f = v * (STRIDE / 4);
      const s = v * (STRIDE / 2) + 6;
      for (let k = 0; k < 3; k++) {
        this.floats[f + k] = p[k];
        this.shorts[s + k] = Math.round((m[k] * nx + m[k + 4] * ny + m[k + 8] * nz) * scale);
        if (p[k] < low[k]) low[k] = p[k];
        if (p[k] > high[k]) high[k] = p[k];
      }
      this.shorts[s + 3] = Math.round((g.shade ? g.shade[i] : 1) * open * 32767);
      this.bytes.set(material.bytes, v * STRIDE + 20);
      if (g.uv) {
        this.floats[f + 7] = g.uv[i * 2];
        this.floats[f + 8] = g.uv[i * 2 + 1];
      }
    }
    for (let i = 0; i < g.index.length; i++) this.index[this.indices + i] = this.vertices + g.index[i];
    this.vertices += count;
    this.indices += g.index.length;
    this.draw.count += g.index.length;
  }

  /** The finished buffers, trimmed to size. */
  pack() {
    return {
      vertices: this.data.slice(0, this.vertices * STRIDE),
      indices: this.index.slice(0, this.indices),
      draws: this.draws.filter((d) => d.count),
    };
  }
}
