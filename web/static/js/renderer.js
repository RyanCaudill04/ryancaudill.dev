// Draws the model with WebGL2 and nothing else. The passes, and what each is
// for, are listed at the top of shaders.js.
//
// The canvas is see-through: the picture comes out over the page, and the
// glow round the LEDs adds to whatever is behind it.

import { STRIDE } from './mesh.js';
import { apply, identity, multiply, rng } from './math.js';
import * as glsl from './shaders.js';

const SHADOW_PIXELS = 2048;
const SHADOW_WIDTH = 170; // mm across the shadow map
const SHADOW_DEPTH = 520;
const NEAR = 120;
const FAR = 900;
const ROOM_PIXELS = 256;
const ROOM_LEVELS = 6;
const GLOW_LEVELS = 6;
const GLOW_REACH = 150; // how far the glow spreads past the model, CSS pixels
const LAMPS = 5;

const KEY = unit([-0.42, 0.80, 0.46]);
const KEY_COLOR = [3.5, 3.24, 2.92];
const RIM = unit([0.62, 0.34, -0.72]);
const RIM_COLOR = [0.95, 1.2, 1.55];

function unit(v) {
  const l = Math.hypot(...v);
  return v.map((x) => x / l);
}

/** Which texture unit each sampler reads from, in every program. */
const UNITS = {
  uRoom: 0, uAmbient: 1, uShadow: 2, uShadowDepth: 3, uOcclusion: 4, uNoise: 5, uMap: 6, uDetail: 7,
  uStudio: 0, uFrom: 0, uPicture: 0, uGlow: 1, uSurface: 0, uDepth: 1,
};

/** Throws if the browser has no WebGL2, or only a slow software one. */
export async function createRenderer(canvas, model) {
  const gl = canvas.getContext('webgl2', { alpha: true, antialias: false, depth: false, stencil: false, premultipliedAlpha: true, powerPreference: 'high-performance', failIfMajorPerformanceCaveat: true });
  if (!gl) throw new Error('WebGL2 is not available');
  const renderer = new Renderer(gl, model);
  await renderer.start();

  // Phones drop the context of a page left in the background. Everything
  // needed to rebuild it is still here, so carry on when it comes back.
  canvas.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    renderer.ready = false;
  });
  canvas.addEventListener('webglcontextrestored', () => {
    renderer.start().catch((err) => console.warn('3D stage lost:', err));
  });
  return renderer;
}

class Renderer {
  constructor(gl, model) {
    this.gl = gl;
    this.model = model;
    this.ready = false;
    this.camera = identity();
    this.light = identity();
    this.toLight = identity();
    this.size = [0, 0];
    this.#aimLight();
  }

  async start() {
    const { gl } = this;
    if (!gl.getExtension('EXT_color_buffer_float') && !gl.getExtension('EXT_color_buffer_half_float')) throw new Error('no high-range colour buffers');
    this.sharp = gl.getExtension('EXT_texture_filter_anisotropic');
    this.samples = Math.min(4, Math.max(0, ...(gl.getInternalformatParameter(gl.RENDERBUFFER, gl.RGBA16F, gl.SAMPLES) || [0])));
    this.programs = await this.#compile();
    if (gl.isContextLost()) return;
    this.empty = gl.createVertexArray();
    this.targets = null;
    this.#upload();
    this.#noise();
    this.#room();
    this.#shadowMap();
    this.ready = true;
  }

  // --- Setting up -----------------------------------------------------------

  /** Builds every program at once, off the main thread where the browser can. */
  async #compile() {
    const { gl } = this;
    const parallel = gl.getExtension('KHR_parallel_shader_compile');
    const { FULL, LIT, LIT_VERTEX } = glsl;
    const sources = {
      studio: [FULL, glsl.STUDIO],
      filter: [FULL, glsl.FILTER],
      diffuse: [FULL, glsl.DIFFUSE],
      depth: [glsl.DEPTH_VERTEX, glsl.DEPTH],
      surface: [glsl.SURFACE_VERTEX, glsl.SURFACE],
      solid: [LIT_VERTEX, LIT('SOLID')],
      board: [LIT_VERTEX, LIT('BOARD')],
      print: [LIT_VERTEX, LIT('PRINT')],
      occlusion: [FULL, glsl.OCCLUSION],
      blur: [FULL, glsl.BLUR],
      shrink: [FULL, glsl.SHRINK],
      grow: [FULL, glsl.GROW],
      finish: [FULL, glsl.FINISH],
    };
    const built = Object.entries(sources).map(([name, [vertex, fragment]]) => {
      const program = gl.createProgram();
      const shaders = [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]].map(([type, source]) => {
        const shader = gl.createShader(type);
        gl.shaderSource(shader, source);
        gl.compileShader(shader);
        gl.attachShader(program, shader);
        return shader;
      });
      gl.linkProgram(program);
      return { name, program, shaders };
    });
    if (parallel) {
      while (!gl.isContextLost() && built.some((b) => !gl.getProgramParameter(b.program, parallel.COMPLETION_STATUS_KHR))) {
        await new Promise((next) => setTimeout(next, 8));
      }
    }
    const out = {};
    for (const { name, program, shaders } of built) {
      if (gl.isContextLost()) return out;
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
        throw new Error(`${name}: ${gl.getProgramInfoLog(program)} ${shaders.map((s) => gl.getShaderInfoLog(s)).join(' ')}`);
      }
      const at = {};
      const count = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS);
      gl.useProgram(program);
      for (let i = 0; i < count; i++) {
        const key = gl.getActiveUniform(program, i).name.replace('[0]', '');
        at[key] = gl.getUniformLocation(program, key);
        if (key in UNITS) gl.uniform1i(at[key], UNITS[key]);
      }
      out[name] = { program, at };
      shaders.forEach((s) => gl.deleteShader(s));
    }
    return out;
  }

  /** The model's buffers and painted sheets. */
  #upload() {
    const { gl, model } = this;
    this.scene = gl.createVertexArray();
    gl.bindVertexArray(this.scene);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, model.vertices, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, model.indices, gl.STATIC_DRAW);
    [[3, gl.FLOAT, false, 0], [4, gl.SHORT, true, 12], [4, gl.UNSIGNED_BYTE, true, 20], [4, gl.UNSIGNED_BYTE, true, 24], [2, gl.FLOAT, false, 28]].forEach(([size, type, scaled, offset], i) => {
      gl.enableVertexAttribArray(i);
      gl.vertexAttribPointer(i, size, type, scaled, STRIDE, offset);
    });
    gl.bindVertexArray(null);

    // Boards are stored as sRGB so they filter in linear light. Prints have
    // see-through edges, which the shader has to undo first.
    this.sheets = new Map();
    const plain = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, plain);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([106, 0, 0, 255]));
    this.sheets.set(undefined, plain);
    for (const draw of model.draws) {
      if (draw.map) this.#sheet(draw.map, draw.kind === 'board' ? gl.SRGB8_ALPHA8 : gl.RGBA8);
      if (draw.detail) this.#sheet(draw.detail, gl.RGBA8);
    }
  }

  #sheet(canvas, format) {
    const { gl, sharp } = this;
    if (this.sheets.has(canvas)) return;
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, format, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    if (sharp) gl.texParameterf(gl.TEXTURE_2D, sharp.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, gl.getParameter(sharp.MAX_TEXTURE_MAX_ANISOTROPY_EXT)));
    this.sheets.set(canvas, texture);
  }

  /** Surface finish: r holds long scratches; g, b and a a fine random tooth. */
  #noise() {
    const { gl } = this;
    const n = 256;
    const rand = rng(81);
    const scratches = new Float32Array(n * n).fill(0.5);
    for (let i = 0; i < 2600; i++) {
      const y = Math.floor(rand() * n);
      const x = Math.floor(rand() * n);
      const length = 30 + rand() * 170;
      const depth = (rand() - 0.5) * 0.7;
      for (let k = 0; k < length; k++) scratches[y * n + ((x + k) % n)] += depth * Math.sin((k / length) * Math.PI) * 0.6;
    }
    const data = new Uint8Array(n * n * 4);
    for (let i = 0; i < n * n; i++) {
      data[i * 4] = Math.max(0, Math.min(255, scratches[i] * 255));
      for (let k = 1; k < 4; k++) data[i * 4 + k] = rand() * 256;
    }
    this.noise = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.noise);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, n, n, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    if (this.sharp) gl.texParameterf(gl.TEXTURE_2D, this.sharp.TEXTURE_MAX_ANISOTROPY_EXT, 4);
  }

  /** Draws the studio once, then blurs it for each roughness. */
  #room() {
    const { gl } = this;
    const cube = (size, levels) => {
      const texture = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_CUBE_MAP, texture);
      gl.texStorage2D(gl.TEXTURE_CUBE_MAP, levels, gl.RGBA16F, size, size);
      gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_MIN_FILTER, levels > 1 ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      return texture;
    };
    const frame = gl.createFramebuffer();
    const paint = (name, texture, size, level = 0, rough = 0) => {
      const { at } = this.#use(name);
      gl.uniform1f(at.uRough, rough);
      gl.uniform1f(at.uSize, ROOM_PIXELS);
      gl.viewport(0, 0, size, size);
      for (let i = 0; i < 6; i++) {
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_CUBE_MAP_POSITIVE_X + i, texture, level);
        gl.uniform1i(at.uFace, i);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      }
    };
    gl.bindVertexArray(this.empty);
    gl.bindFramebuffer(gl.FRAMEBUFFER, frame);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.disable(gl.BLEND);
    gl.disable(gl.SCISSOR_TEST);

    const studio = cube(ROOM_PIXELS, 9);
    this.room = cube(ROOM_PIXELS, ROOM_LEVELS);
    this.ambient = cube(16, 1);
    this.#bind(0, null, gl.TEXTURE_CUBE_MAP);
    paint('studio', studio, ROOM_PIXELS);
    this.#bind(0, studio, gl.TEXTURE_CUBE_MAP);
    gl.generateMipmap(gl.TEXTURE_CUBE_MAP);
    for (let i = 0; i < ROOM_LEVELS; i++) paint('filter', this.room, ROOM_PIXELS >> i, i, i / (ROOM_LEVELS - 1));
    paint('diffuse', this.ambient, 16);
    gl.deleteTexture(studio);
    gl.deleteFramebuffer(frame);
  }

  #shadowMap() {
    const { gl } = this;
    this.shadow = this.#texture(SHADOW_PIXELS, SHADOW_PIXELS, gl.DEPTH_COMPONENT24, gl.NEAREST);
    this.shadowFrame = this.#frame({ depth: this.shadow });
    // One map read two ways: as distances, and as ready-made comparisons.
    const sampler = (compare) => {
      const s = gl.createSampler();
      const filter = compare ? gl.LINEAR : gl.NEAREST;
      gl.samplerParameteri(s, gl.TEXTURE_MIN_FILTER, filter);
      gl.samplerParameteri(s, gl.TEXTURE_MAG_FILTER, filter);
      gl.samplerParameteri(s, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.samplerParameteri(s, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      if (compare) {
        gl.samplerParameteri(s, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
        gl.samplerParameteri(s, gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL);
      }
      return s;
    };
    this.comparing = sampler(true);
    this.reading = sampler(false);
  }

  /** A matrix looking along the key light, straight at the model. */
  #aimLight() {
    const right = unit([KEY[2], 0, -KEY[0]]);
    const up = [KEY[1] * right[2] - KEY[2] * right[1], KEY[2] * right[0] - KEY[0] * right[2], KEY[0] * right[1] - KEY[1] * right[0]];
    const s = 2 / SHADOW_WIDTH;
    const d = -2 / SHADOW_DEPTH;
    this.light.set([
      right[0] * s, up[0] * s, KEY[0] * d, 0,
      right[1] * s, up[1] * s, KEY[1] * d, 0,
      right[2] * s, up[2] * s, KEY[2] * d, 0,
      0, 0, 0, 1,
    ]);
    multiply(this.toLight, new Float32Array([0.5, 0, 0, 0, 0, 0.5, 0, 0, 0, 0, 0.5, 0, 0.5, 0.5, 0.5, 1]), this.light);
  }

  // --- Small GL helpers -------------------------------------------------------

  #texture(w, h, format, filter) {
    const { gl } = this;
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texStorage2D(gl.TEXTURE_2D, 1, format, w, h);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }

  #frame({ color, depth, colorBuffer, depthBuffer }) {
    const { gl } = this;
    const f = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, f);
    if (color) gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, color, 0);
    if (depth) gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, depth, 0);
    if (colorBuffer) gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, colorBuffer);
    if (depthBuffer) gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depthBuffer);
    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    if (status !== gl.FRAMEBUFFER_COMPLETE && !gl.isContextLost()) throw new Error(`framebuffer 0x${status.toString(16)}`);
    return f;
  }

  #bind(unit, texture, target = this.gl.TEXTURE_2D, sampler = null) {
    const { gl } = this;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(target, texture);
    gl.bindSampler(unit, sampler);
  }

  #use(name) {
    const p = this.programs[name];
    this.gl.useProgram(p.program);
    return p;
  }

  /** Runs a full-screen program into a target, inside a box given in 0..1. */
  #fill(name, target, inputs, box, uniforms) {
    const { gl } = this;
    const { at } = this.#use(name);
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.frame);
    gl.viewport(0, 0, target.w, target.h);
    const [x0, y0, x1, y1] = [Math.floor(box[0] * target.w), Math.floor(box[1] * target.h), Math.ceil(box[2] * target.w), Math.ceil(box[3] * target.h)];
    gl.scissor(x0, y0, Math.max(0, x1 - x0), Math.max(0, y1 - y0));
    inputs.forEach((t, i) => this.#bind(i, t));
    uniforms?.(at);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  // --- Targets the size of the canvas -----------------------------------------

  /** Sizes the drawing to w × h CSS pixels at so many device pixels each. */
  resize(w, h, ratio) {
    const { gl } = this;
    const W = Math.max(1, Math.round(w * ratio));
    const H = Math.max(1, Math.round(h * ratio));
    if (this.targets && this.size[0] === W && this.size[1] === H) return;
    this.size = [W, H];
    this.ratio = ratio;
    gl.canvas.width = W;
    gl.canvas.height = H;
    if (this.targets) {
      for (const t of this.targets.all) {
        gl.deleteFramebuffer(t.frame);
        if (t.texture) gl.deleteTexture(t.texture);
        if (t.depth) gl.deleteTexture(t.depth);
        t.buffers?.forEach((b) => gl.deleteRenderbuffer(b));
      }
    }
    const all = [];
    const target = (tw, th, format, filter = gl.LINEAR, depth = false) => {
      const texture = this.#texture(tw, th, format, filter);
      const d = depth ? this.#texture(tw, th, gl.DEPTH_COMPONENT24, gl.NEAREST) : null;
      const t = { w: tw, h: th, texture, depth: d, frame: this.#frame({ color: texture, depth: d }) };
      all.push(t);
      return t;
    };
    // Occlusion is soft, so on a dense screen half the pixels will do.
    const part = ratio > 1.4 ? 0.5 : 1;
    const [ow, oh] = [Math.ceil(W * part), Math.ceil(H * part)];
    const buffer = (format) => {
      const b = gl.createRenderbuffer();
      gl.bindRenderbuffer(gl.RENDERBUFFER, b);
      gl.renderbufferStorageMultisample(gl.RENDERBUFFER, this.samples, format, W, H);
      return b;
    };
    const buffers = [buffer(gl.RGBA16F), buffer(gl.DEPTH_COMPONENT24)];
    const scene = { w: W, h: H, buffers, frame: this.#frame({ colorBuffer: buffers[0], depthBuffer: buffers[1] }) };
    all.push(scene);
    const glow = [];
    for (let i = 1; i <= GLOW_LEVELS; i++) glow.push(target(Math.max(1, W >> i), Math.max(1, H >> i), gl.RGBA16F));
    this.targets = {
      all,
      scene,
      glow,
      surface: target(ow, oh, gl.RGBA8, gl.NEAREST, true),
      occlusion: target(ow, oh, gl.RGBA16F, gl.NEAREST),
      blurred: target(ow, oh, gl.RGBA16F, gl.NEAREST),
      picture: target(W, H, gl.RGBA16F),
    };
  }

  // --- A frame ------------------------------------------------------------------

  /** The part of the screen a draw covers, in 0..1, or null if it's out of sight. */
  #covers({ node, low, high }) {
    const box = [Infinity, Infinity, -Infinity, -Infinity];
    for (let i = 0; i < 8; i++) {
      const [x, y, z] = apply(node.world, [i & 1 ? low[0] : high[0], i & 2 ? low[1] : high[1], i & 4 ? low[2] : high[2]]);
      const c = this.camera;
      const w = c[3] * x + c[7] * y + c[11] * z + c[15];
      if (w < NEAR) return [0, 0, 1, 1];
      const u = ((c[0] * x + c[4] * y + c[8] * z + c[12]) / w) * 0.5 + 0.5;
      const v = ((c[1] * x + c[5] * y + c[9] * z + c[13]) / w) * 0.5 + 0.5;
      box[0] = Math.min(box[0], u);
      box[1] = Math.min(box[1], v);
      box[2] = Math.max(box[2], u);
      box[3] = Math.max(box[3], v);
    }
    return box[0] >= 1 || box[1] >= 1 || box[2] <= 0 || box[3] <= 0 ? null : box;
  }

  /**
   * Draws the model.
   *   x, y     where the origin lands, in CSS pixels from the top left
   *   scale    CSS pixels per millimetre at the origin
   *   stand    the camera's distance from the origin, in millimetres
   *   lamps    the LEDs: { at: [x, y, z] in the world, color, power }
   */
  render({ x, y, scale, stand, lamps }) {
    if (!this.ready || !this.targets) return;
    const { gl, camera, targets, model } = this;
    const [W, H] = this.size;
    const w = W / this.ratio;
    const h = H / this.ratio;

    // The camera: the origin sits at (x, y), and things shrink as they go away.
    const lens = [(2 * scale * stand) / w, (2 * scale * stand) / h, 1 - (2 * x) / w, (2 * y) / h - 1];
    const a = (FAR + NEAR) / (FAR - NEAR);
    const b = (2 * FAR * NEAR) / (FAR - NEAR);
    camera.set([
      lens[0], 0, 0, 0,
      0, lens[1], 0, 0,
      lens[2], lens[3], -a, -1,
      -lens[2] * stand, -lens[3] * stand, a * stand - b, stand,
    ]);

    // Work only where the model is.
    const box = [1, 1, 0, 0];
    const seen = [];
    for (const draw of model.draws) {
      const c = this.#covers(draw);
      if (!c) continue;
      seen.push(draw);
      box[0] = Math.min(box[0], c[0]);
      box[1] = Math.min(box[1], c[1]);
      box[2] = Math.max(box[2], c[2]);
      box[3] = Math.max(box[3], c[3]);
    }
    const spread = (px) => [Math.max(0, box[0] - px / w), Math.max(0, box[1] - px / h), Math.min(1, box[2] + px / w), Math.min(1, box[3] + px / h)];
    const tight = spread(4);
    const loose = spread(GLOW_REACH);

    gl.disable(gl.BLEND);
    gl.disable(gl.SCISSOR_TEST);
    gl.colorMask(true, true, true, true);
    gl.depthMask(true);
    if (!seen.length) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      return;
    }

    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.CULL_FACE);
    gl.depthFunc(gl.LEQUAL);
    gl.bindVertexArray(this.scene);

    // From the light.
    this.#bind(2, null);
    this.#bind(3, null);
    this.#bind(4, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.shadowFrame);
    gl.viewport(0, 0, SHADOW_PIXELS, SHADOW_PIXELS);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.POLYGON_OFFSET_FILL);
    gl.polygonOffset(1.5, 2);
    let p = this.#use('depth');
    gl.uniformMatrix4fv(p.at.uCamera, false, this.light);
    this.#draw(p, model.draws, (d) => d.casts);
    gl.disable(gl.POLYGON_OFFSET_FILL);

    // Which way everything faces, then how hemmed in it is.
    gl.bindFramebuffer(gl.FRAMEBUFFER, targets.surface.frame);
    gl.viewport(0, 0, targets.surface.w, targets.surface.h);
    gl.clearColor(0.5, 0.5, 0.5, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    p = this.#use('surface');
    gl.uniformMatrix4fv(p.at.uCamera, false, camera);
    this.#draw(p, seen, (d) => d.casts);

    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.SCISSOR_TEST);
    gl.bindVertexArray(this.empty);
    const { surface, occlusion, blurred, scene, picture, glow } = targets;
    const texel = (t) => [1 / t.w, 1 / t.h];
    this.#fill('occlusion', occlusion, [surface.texture, surface.depth], tight, (at) => {
      gl.uniform4fv(at.uLens, lens);
      gl.uniform2f(at.uRange, NEAR, FAR);
      gl.uniform1f(at.uStand, stand);
      gl.uniform2fv(at.uTexel, texel(surface));
      gl.uniform1f(at.uPerMm, scale * (surface.w / w));
    });
    this.#fill('blur', blurred, [occlusion.texture], tight, (at) => gl.uniform2f(at.uStep, 1 / occlusion.w, 0));
    this.#fill('blur', occlusion, [blurred.texture], tight, (at) => gl.uniform2f(at.uStep, 0, 1 / occlusion.h));

    // The picture.
    gl.disable(gl.SCISSOR_TEST);
    gl.enable(gl.DEPTH_TEST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, scene.frame);
    gl.viewport(0, 0, W, H);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.bindVertexArray(this.scene);
    this.#bind(0, this.room, gl.TEXTURE_CUBE_MAP);
    this.#bind(1, this.ambient, gl.TEXTURE_CUBE_MAP);
    this.#bind(2, this.shadow, gl.TEXTURE_2D, this.comparing);
    this.#bind(3, this.shadow, gl.TEXTURE_2D, this.reading);
    this.#bind(4, occlusion.texture);
    this.#bind(5, this.noise);
    const places = new Float32Array(LAMPS * 4);
    const colors = new Float32Array(LAMPS * 3);
    lamps.slice(0, LAMPS).forEach((l, i) => {
      places.set([...l.at, l.power], i * 4);
      colors.set(l.color, i * 3);
    });
    for (const kind of ['solid', 'board', 'print']) {
      if (kind === 'print') {
        // Ink sits on its part: pulled a hair nearer, and it hides nothing.
        gl.enable(gl.BLEND);
        gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ZERO, gl.ONE);
        gl.depthMask(false);
        gl.enable(gl.POLYGON_OFFSET_FILL);
        gl.polygonOffset(-2, -4);
      }
      p = this.#use(kind);
      const { at } = p;
      gl.uniformMatrix4fv(at.uCamera, false, camera);
      gl.uniformMatrix4fv(at.uToLight, false, this.toLight);
      gl.uniform3f(at.uEye, 0, 0, stand);
      gl.uniform3fv(at.uKey, KEY);
      gl.uniform3fv(at.uKeyColor, KEY_COLOR);
      gl.uniform3fv(at.uRim, RIM);
      gl.uniform3fv(at.uRimColor, RIM_COLOR);
      gl.uniform2f(at.uShadowSize, SHADOW_WIDTH, SHADOW_DEPTH);
      gl.uniform4fv(at.uLamp, places);
      gl.uniform3fv(at.uLampColor, colors);
      gl.uniform1f(at.uOcclusionScale, surface.w / W);
      gl.uniform1f(at.uLevels, ROOM_LEVELS);
      this.#draw(p, seen, (d) => d.kind === kind, (d) => {
        gl.uniform3fv(at.uEmit, d.emit || [0, 0, 0]);
        if (kind === 'solid') return;
        this.#bind(6, this.sheets.get(d.map));
        if (kind === 'print') return;
        this.#bind(7, this.sheets.get(d.detail));
        gl.uniform2fv(at.uGrain, d.grain || [0, 0]);
      });
    }
    gl.disable(gl.POLYGON_OFFSET_FILL);
    gl.disable(gl.BLEND);
    gl.depthMask(true);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, scene.frame);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, picture.frame);
    gl.blitFramebuffer(0, 0, W, H, 0, 0, W, H, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, scene.frame);
    gl.invalidateFramebuffer(gl.READ_FRAMEBUFFER, [gl.COLOR_ATTACHMENT0, gl.DEPTH_ATTACHMENT]);

    // The glow: shrink the bright parts down and down, then add the sizes
    // back up, each a wider blur than the last.
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.bindVertexArray(this.empty);
    for (const t of glow) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, t.frame);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
    gl.enable(gl.SCISSOR_TEST);
    glow.forEach((t, i) => {
      const from = i ? glow[i - 1] : picture;
      this.#fill('shrink', t, [from.texture], loose, (at) => {
        gl.uniform2fv(at.uTexel, texel(from));
        gl.uniform1f(at.uFirst, i ? 0 : 1);
      });
    });
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    for (let i = glow.length - 1; i > 0; i--) {
      this.#fill('grow', glow[i - 1], [glow[i].texture], loose, (at) => {
        gl.uniform2fv(at.uTexel, texel(glow[i]));
        gl.uniform1f(at.uGain, 0.85);
      });
    }
    gl.disable(gl.BLEND);

    // Onto the page.
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.disable(gl.SCISSOR_TEST);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.SCISSOR_TEST);
    this.#fill('finish', { frame: null, w: W, h: H }, [picture.texture, glow[0].texture], loose, (at) => {
      gl.uniform1f(at.uExposure, 1.5);
      gl.uniform1f(at.uGlowing, 0.16);
    });
    gl.disable(gl.SCISSOR_TEST);
    gl.bindVertexArray(null);
  }

  #draw({ at }, draws, wanted, each) {
    const { gl } = this;
    for (const d of draws) {
      if (!wanted(d)) continue;
      gl.uniformMatrix4fv(at.uModel, false, d.node.world);
      each?.(d);
      gl.drawElements(gl.TRIANGLES, d.count, gl.UNSIGNED_INT, d.first * 4);
    }
  }
}
