// The programs that run on the graphics card, in GLSL. renderer.js runs them
// in this order each frame:
//
//   DEPTH       the scene from the light, for shadows
//   SURFACE     which way every visible surface faces, and how far away it is
//   OCCLUSION   how hemmed in each point is by its surroundings; then BLUR
//   LIT         the picture itself, in linear light with no upper limit
//   SHRINK, GROW   the glow round anything very bright
//   FINISH      exposure, film response, and onto the page
//
// STUDIO, FILTER and DIFFUSE run once, to light the room the metal reflects.

const HEAD = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp sampler2DShadow;
precision highp samplerCube;
#define PI 3.14159265359
#define saturate(x) clamp(x, 0.0, 1.0)
float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
/** A pattern that spreads sampling error evenly over neighbouring pixels. */
float weave(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
/** Point i of n, spread evenly over a disc. */
vec2 disc(int i, int n, float spin) {
  float a = float(i) * 2.39996323 + spin;
  return sqrt((float(i) + 0.5) / float(n)) * vec2(cos(a), sin(a));
}
`;

/** One triangle that covers the target. */
export const FULL = `${HEAD}
out vec2 vUv;
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  vUv = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

// ---------------------------------------------------------------------------
// The studio
// ---------------------------------------------------------------------------

/** A direction on one face of a cube map. */
const CUBE = `
uniform int uFace;
in vec2 vUv;
out vec4 outColor;
vec3 direction() {
  vec2 p = vUv * 2.0 - 1.0;
  if (uFace == 0) return normalize(vec3(1.0, -p.y, -p.x));
  if (uFace == 1) return normalize(vec3(-1.0, -p.y, p.x));
  if (uFace == 2) return normalize(vec3(p.x, 1.0, p.y));
  if (uFace == 3) return normalize(vec3(p.x, -1.0, -p.y));
  if (uFace == 4) return normalize(vec3(p.x, -p.y, 1.0));
  return normalize(vec3(-p.x, -p.y, -1.0));
}
float reversed(uint b) {
  b = (b << 16u) | (b >> 16u);
  b = ((b & 0x55555555u) << 1u) | ((b & 0xAAAAAAAAu) >> 1u);
  b = ((b & 0x33333333u) << 2u) | ((b & 0xCCCCCCCCu) >> 2u);
  b = ((b & 0x0F0F0F0Fu) << 4u) | ((b & 0xF0F0F0F0u) >> 4u);
  b = ((b & 0x00FF00FFu) << 8u) | ((b & 0xFF00FF00u) >> 8u);
  return float(b) * 2.3283064365386963e-10;
}
mat3 around(vec3 n) {
  vec3 up = abs(n.y) < 0.99 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
  vec3 t = normalize(cross(up, n));
  return mat3(t, cross(n, t), n);
}
`;

/** A photographer's studio in the dark: softboxes on black, which is what
 *  gives the metal its shape. The camera looks along -z. */
export const STUDIO = `${HEAD}${CUBE}
/** A softbox: centred on c, w × h (half sizes), brighter toward one end. */
float box(vec3 d, vec3 c, vec3 up, vec2 size, float soft, float falloff) {
  vec3 n = normalize(c);
  vec3 r = normalize(cross(up, n));
  vec3 t = cross(n, r);
  float k = dot(d, n);
  if (k <= 0.0) return 0.0;
  vec3 p = d * (length(c) / k) - c;
  vec2 at = vec2(dot(p, r), dot(p, t));
  vec2 q = abs(at) - size;
  float edge = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0);
  float lit = 1.0 - smoothstep(-soft, soft, edge);
  return lit * mix(1.0, 0.5 + 0.5 * at.y / size.y, falloff);
}
void main() {
  vec3 d = direction();
  // The room: near black, a little cool above.
  vec3 c = mix(vec3(0.040, 0.050, 0.046), vec3(0.085, 0.095, 0.115), smoothstep(-0.7, 0.8, d.y));
  // A warm sheet on the floor: what upright faces see, tipped as they are.
  c += vec3(1.00, 0.86, 0.70) * 0.42 * box(d, vec3(-0.8, -5.0, 0.6), vec3(0.0, 0.0, 1.0), vec2(4.0, 2.6), 1.6, 0.6);
  // Overhead, and tipped back: what every upward face reflects.
  c += vec3(1.00, 0.98, 0.95) * 1.7 * box(d, vec3(-1.4, 5.2, -1.2), vec3(0.0, 0.0, 1.0), vec2(2.8, 1.5), 0.9, 0.8);
  // A tall warm strip on the left and a cool one on the right.
  c += vec3(1.00, 0.84, 0.66) * 6.5 * box(d, vec3(-5.4, 1.2, 1.4), vec3(0.0, 1.0, 0.0), vec2(0.9, 3.6), 0.35, 0.3);
  c += vec3(0.62, 0.80, 1.00) * 6.0 * box(d, vec3(5.6, 0.8, -1.2), vec3(0.0, 1.0, 0.0), vec2(1.0, 3.4), 0.35, 0.2);
  // Two bars behind, to draw a line of light along the far edges.
  c += vec3(0.90, 0.95, 1.00) * 7.0 * box(d, vec3(1.5, 1.7, -5.6), vec3(0.0, 1.0, 0.0), vec2(4.6, 0.35), 0.18, 0.0);
  // A big dim card in front and low, so faces turned to the camera aren't black.
  c += vec3(1.00, 0.93, 0.84) * 0.85 * box(d, vec3(0.4, -2.2, 4.6), vec3(0.0, 1.0, 0.0), vec2(4.4, 2.2), 1.3, 0.8);
  c += vec3(0.95, 0.97, 1.00) * 1.1 * box(d, vec3(-1.6, 1.9, 5.4), vec3(0.0, 1.0, 0.0), vec2(1.7, 0.9), 0.6, 0.0);
  outColor = vec4(c, 1.0);
}`;

/** The studio as a surface of a given roughness reflects it. */
export const FILTER = `${HEAD}${CUBE}
uniform samplerCube uStudio;
uniform float uRough;
uniform float uSize;
void main() {
  vec3 n = direction();
  if (uRough == 0.0) {
    outColor = textureLod(uStudio, n, 0.0);
    return;
  }
  mat3 frame = around(n);
  float a2 = pow(uRough, 4.0);
  vec4 sum = vec4(0.0);
  const uint N = 96u;
  for (uint i = 0u; i < N; i++) {
    float u = (float(i) + 0.5) / float(N);
    float phi = 2.0 * PI * reversed(i);
    float ch = sqrt((1.0 - u) / (1.0 + (a2 - 1.0) * u));
    float sh = sqrt(1.0 - ch * ch);
    vec3 h = frame * vec3(cos(phi) * sh, sin(phi) * sh, ch);
    vec3 l = 2.0 * dot(n, h) * h - n;
    float nl = dot(n, l);
    if (nl <= 0.0) continue;
    // Read from a level as coarse as the gap between samples, so few do.
    float k = ch * ch * (a2 - 1.0) + 1.0;
    float pdf = a2 / (PI * k * k) * 0.25;
    float lod = 0.5 * log2(6.0 * uSize * uSize / (4.0 * PI * float(N) * pdf)) + 1.0;
    sum += vec4(textureLod(uStudio, l, max(0.0, lod)).rgb, 1.0) * nl;
  }
  outColor = vec4(sum.rgb / sum.a, 1.0);
}`;

/** The studio's light on a matt surface facing each way. */
export const DIFFUSE = `${HEAD}${CUBE}
uniform samplerCube uStudio;
void main() {
  mat3 frame = around(direction());
  vec3 sum = vec3(0.0);
  const uint N = 128u;
  for (uint i = 0u; i < N; i++) {
    float u = (float(i) + 0.5) / float(N);
    float phi = 2.0 * PI * reversed(i);
    float r = sqrt(u);
    sum += textureLod(uStudio, frame * vec3(r * cos(phi), r * sin(phi), sqrt(1.0 - u)), 4.0).rgb;
  }
  outColor = vec4(sum / float(N), 1.0);
}`;

// ---------------------------------------------------------------------------
// The scene
// ---------------------------------------------------------------------------

const ATTRIBUTES = `
layout(location = 0) in vec3 aPosition;
layout(location = 1) in vec4 aNormal;   // w: how open to the light, 0..1
layout(location = 2) in vec4 aColor;    // a: how grainy
layout(location = 3) in vec4 aSurface;  // metal, roughness, gloss coat, brushing
layout(location = 4) in vec2 aUv;
uniform mat4 uModel;
uniform mat4 uCamera;
`;

export const DEPTH_VERTEX = `${HEAD}${ATTRIBUTES}
void main() { gl_Position = uCamera * uModel * vec4(aPosition, 1.0); }`;

export const DEPTH = `${HEAD}
void main() {}`;

export const SURFACE_VERTEX = `${HEAD}${ATTRIBUTES}
out vec3 vNormal;
void main() {
  vNormal = mat3(uModel) * aNormal.xyz;
  gl_Position = uCamera * uModel * vec4(aPosition, 1.0);
}`;

export const SURFACE = `${HEAD}
in vec3 vNormal;
out vec4 outColor;
void main() { outColor = vec4(normalize(vNormal) * 0.5 + 0.5, 1.0); }`;

export const LIT_VERTEX = `${HEAD}${ATTRIBUTES}
out vec3 vWorld;
out vec3 vLocal;
out vec4 vNormal;
out vec4 vColor;
out vec4 vSurface;
out vec2 vUv;
void main() {
  vec4 world = uModel * vec4(aPosition, 1.0);
  vWorld = world.xyz;
  vLocal = aPosition;
  vNormal = aNormal;
  vColor = aColor;
  vSurface = aSurface;
  vUv = aUv;
  gl_Position = uCamera * world;
}`;

/** The lit surface. Built three ways: plain solids; BOARD, whose colour and
 *  relief come from painted sheets; and PRINT, ink laid over another part. */
export const LIT = (kind) => `${HEAD}
#define ${kind}
#define LAMPS 5
in vec3 vWorld;
in vec3 vLocal;
in vec4 vNormal;
in vec4 vColor;
in vec4 vSurface;
in vec2 vUv;
out vec4 outColor;

uniform mat4 uModel;
uniform vec3 uEye;
uniform vec3 uKey;               // toward the key light, which casts the shadows
uniform vec3 uKeyColor;
uniform vec3 uRim;               // toward the light behind
uniform vec3 uRimColor;
uniform mat4 uToLight;           // world to the shadow map, 0..1
uniform vec2 uShadowSize;        // the map's width and depth, in millimetres
uniform vec4 uLamp[LAMPS];       // each LED: where it is, and how bright
uniform vec3 uLampColor[LAMPS];
uniform vec3 uEmit;
uniform float uOcclusionScale;   // its pixels per screen pixel
uniform float uLevels;           // roughness steps in uRoom
uniform vec2 uGrain;             // uv per millimetre, for BOARD's relief
uniform samplerCube uRoom;
uniform samplerCube uAmbient;
uniform sampler2DShadow uShadow;
uniform sampler2D uShadowDepth;
uniform sampler2D uOcclusion;
uniform sampler2D uNoise;
uniform sampler2D uMap;
uniform sampler2D uDetail;

vec3 linear(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }

/** Shadows that sharpen where things touch and soften with distance: find
 *  what's in the way, then blur by how far off it is. */
float shadow(vec3 n, float nl) {
  vec3 at = (uToLight * vec4(vWorld + n * (0.06 + 0.16 * (1.0 - nl)), 1.0)).xyz;
  if (any(lessThan(at, vec3(0.0))) || any(greaterThan(at, vec3(1.0)))) return 1.0;
  float spin = weave(gl_FragCoord.xy) * 2.0 * PI;
  float bias = 0.05 / uShadowSize.y;
  float sum = 0.0;
  float found = 0.0;
  for (int i = 0; i < 12; i++) {
    float d = textureLod(uShadowDepth, at.xy + disc(i, 12, spin) * 2.6 / uShadowSize.x, 0.0).r;
    if (d < at.z - bias) { sum += d; found += 1.0; }
  }
  if (found == 0.0) return 1.0;
  float gap = (at.z - sum / found) * uShadowSize.y;
  float r = clamp(gap * 0.085, 0.1, 3.4) / uShadowSize.x;
  float lit = 0.0;
  for (int i = 0; i < 20; i++) lit += textureLod(uShadow, vec3(at.xy + disc(i, 20, spin) * r, at.z - bias), 0.0);
  // A layer lifted right away stops shading what it left behind.
  return mix(lit / 20.0, 1.0, smoothstep(55.0, 120.0, gap));
}

/** The occlusion map is smaller than the screen; read it without letting
 *  one part's shade leak over the edge of another. */
float occlusion() {
  vec2 p = gl_FragCoord.xy * uOcclusionScale - 0.5;
  ivec2 at = ivec2(floor(p));
  vec2 f = fract(p);
  ivec2 top = textureSize(uOcclusion, 0) - 1;
  float sum = 0.0;
  float total = 1e-4;
  for (int i = 0; i < 4; i++) {
    ivec2 o = ivec2(i & 1, i >> 1);
    vec2 s = texelFetch(uOcclusion, clamp(at + o, ivec2(0), top), 0).rg;
    vec2 w = mix(1.0 - f, f, vec2(o));
    float k = (w.x * w.y + 0.02) / (0.15 + abs(s.g - vWorld.z));
    sum += s.r * k;
    total += k;
  }
  return sum / total;
}

float ggx(float nh, float a2) {
  float d = (nh * a2 - nh) * nh + 1.0;
  return a2 / (PI * d * d);
}
float smith(float nl, float nv, float a2) {
  return 0.5 / max(1e-4, nl * sqrt(nv * nv * (1.0 - a2) + a2) + nv * sqrt(nl * nl * (1.0 - a2) + a2));
}
vec3 fresnel(vec3 f0, float vh) { return f0 + (1.0 - f0) * pow(1.0 - vh, 5.0); }
/** How much of the room a surface reflects: a fit to the exact integral. */
vec2 reflectance(float rough, float nv) {
  vec4 r = rough * vec4(-1.0, -0.0275, -0.572, 0.022) + vec4(1.0, 0.0425, 1.04, -0.04);
  float a = min(r.x * r.x, exp2(-9.28 * nv)) * r.x + r.y;
  return vec2(-1.04, 1.04) * a + r.zw;
}

void main() {
  vec3 local = normalize(vNormal.xyz);
  vec3 smoothly = normalize(mat3(uModel) * local);
  vec3 color = linear(vColor.rgb);
  float metal = vSurface.x;
  float rough = vSurface.y;
  float coat = vSurface.z;
  float alpha = 1.0;

#ifdef BOARD
  color = texture(uMap, vUv).rgb;
  // The relief: copper under the mask, ink over it, holes and bare pads.
  vec3 detail = texture(uDetail, vUv).rgb;
  vec2 e = vec2(0.045);
  float hx = texture(uDetail, vUv + vec2(e.x * uGrain.x, 0.0)).r - texture(uDetail, vUv - vec2(e.x * uGrain.x, 0.0)).r;
  float hz = texture(uDetail, vUv + vec2(0.0, e.y * uGrain.y)).r - texture(uDetail, vUv - vec2(0.0, e.y * uGrain.y)).r;
  local = normalize(local - vec3(hx, 0.0, hz) * 0.2 / (2.0 * e.x));
  metal = mix(metal, 1.0, detail.g);
  rough = mix(mix(rough, 0.3, detail.g), 0.75, detail.b);
  coat *= (1.0 - detail.g) * (1.0 - 0.8 * detail.b);
#endif
#ifdef PRINT
  vec4 ink = texture(uMap, vUv);
  if (ink.a < 0.004) discard;
  alpha = ink.a;
  color = linear(ink.rgb / ink.a);
#endif

  // Finish: strokes across brushed metal, a fine tooth on moulded plastic.
  vec3 facing = abs(vNormal.xyz);
  vec2 q;
  vec3 across;
  if (facing.y >= facing.x && facing.y >= facing.z) { q = vLocal.xz; across = vec3(0.0, 0.0, 1.0); }
  else if (facing.z >= facing.x) { q = vLocal.xy; across = vec3(0.0, 1.0, 0.0); }
  else { q = vLocal.zy; across = vec3(0.0, 1.0, 0.0); }
  vec4 stroke = texture(uNoise, q * vec2(0.07, 0.09));
  vec4 tooth = texture(uNoise, q * 0.11);
  float brushed = vSurface.w;
  float grainy = vColor.a;
  local = normalize(local + across * (stroke.r - 0.5) * 0.34 * brushed + (vec3(tooth.g, tooth.b, tooth.a) - 0.5) * 0.3 * grainy);
  rough = clamp(rough + (stroke.g - 0.5) * 0.3 * brushed + (tooth.g - 0.5) * 0.22 * grainy, 0.05, 1.0);

  vec3 n = normalize(mat3(uModel) * local);
  vec3 v = normalize(uEye - vWorld);
  float nv = max(dot(n, v), 1e-3);

  // Where a surface curves away within one pixel, blur what it reflects;
  // otherwise tiny edges sparkle as they turn.
  vec3 nx = dFdx(n);
  vec3 ny = dFdy(n);
  float a2 = rough * rough;
  a2 = min(1.0, a2 * a2 + min(0.5 * (dot(nx, nx) + dot(ny, ny)), 0.18));
  rough = sqrt(sqrt(a2));

  vec3 f0 = mix(vec3(0.04), color, metal);
  vec3 matt = color * (1.0 - metal);
  float ao = occlusion() * vNormal.w;
  float keyed = max(dot(n, uKey), 0.0);
  float shade = keyed > 0.0 && dot(smoothly, uKey) > 0.0 ? shadow(smoothly, max(dot(smoothly, uKey), 0.0)) * mix(0.15, 1.0, vNormal.w) : 0.0;

  // The two lights.
  vec3 sum = vec3(0.0);
  for (int i = 0; i < 2; i++) {
    vec3 l = i == 0 ? uKey : uRim;
    float nl = i == 0 ? keyed : max(dot(n, l), 0.0);
    if (nl <= 0.0) continue;
    vec3 h = normalize(l + v);
    float nh = max(dot(n, h), 0.0);
    // A little rounder than a point, as a real lamp is.
    float wide = min(1.0, a2 + 0.004);
    vec3 shine = fresnel(f0, max(dot(l, h), 0.0)) * ggx(nh, wide) * smith(nl, nv, wide);
    vec3 light = i == 0 ? uKeyColor * shade : uRimColor * ao * ao;
    sum += (matt / PI + shine) * nl * light * mix(1.0, ao, 0.3);
  }

  // The LEDs, close to: each lights what's around it.
  for (int i = 0; i < LAMPS; i++) {
    vec3 to = uLamp[i].xyz - vWorld;
    float d2 = dot(to, to);
    float reach = saturate(1.0 - d2 / 900.0);
    if (uLamp[i].w <= 0.0 || reach <= 0.0) continue;
    vec3 l = to / sqrt(d2);
    float nl = max(dot(n, l), 0.0);
    vec3 h = normalize(l + v);
    float wide = min(1.0, a2 + 0.02);
    vec3 shine = fresnel(f0, max(dot(l, h), 0.0)) * ggx(max(dot(n, h), 0.0), wide) * smith(nl, nv, wide);
    sum += (matt / PI + shine) * nl * uLampColor[i] * uLamp[i].w * reach * reach / (d2 + 0.8) * ao;
  }

  // The room. Bending the reflection by where the point is makes the softboxes
  // feel near, so they slide over flat faces instead of filling them.
  vec3 r = reflect(-v, n);
  r = mix(r, n, rough * rough * 0.5) + vWorld * 0.0042;
  vec2 ab = reflectance(rough, nv);
  vec3 shine = f0 * ab.x + ab.y;
  shine *= 1.0 + f0 * (1.0 / (ab.x + ab.y) - 1.0); // light that bounces twice in rough metal
  float open = saturate(pow(nv + ao, exp2(-16.0 * rough - 1.0)) - 1.0 + ao);
  open *= saturate(1.0 + 1.2 * dot(r, smoothly) / length(r)); // nothing from under the horizon
  // Light bouncing between pale surfaces fills their corners a little.
  vec3 fill = max(vec3(ao), ((ao * (2.0404 * matt - 0.3324) + (-4.7951 * matt + 0.6417)) * ao + (2.7552 * matt + 0.6903)) * ao);
  sum += matt * texture(uAmbient, n).rgb * fill;
  sum += shine * textureLod(uRoom, r, rough * (uLevels - 1.0)).rgb * open;

  // The gloss over the solder mask.
  if (coat > 0.0) {
    vec3 c = normalize(mix(smoothly, n, 0.35));
    float cv = max(dot(c, v), 1e-3);
    float f = (0.04 + 0.96 * pow(1.0 - cv, 5.0)) * coat;
    vec3 h = normalize(uKey + v);
    float nl = max(dot(c, uKey), 0.0);
    float spot = ggx(max(dot(c, h), 0.0), 0.012) * smith(nl, cv, 0.012) * nl;
    sum = sum * (1.0 - f) + f * (textureLod(uRoom, reflect(-v, c) + vWorld * 0.0042, 0.24 * (uLevels - 1.0)).rgb * open + uKeyColor * shade * spot);
  }

  sum += uEmit;
  // Squeezed below 1 so the edges of very bright things smooth out properly;
  // FINISH undoes it.
  outColor = vec4(sum / (1.0 + max(sum.r, max(sum.g, sum.b))), alpha);
}`;

// ---------------------------------------------------------------------------
// Ambient occlusion
// ---------------------------------------------------------------------------

/** Clip space back to a distance from the camera, and to millimetres. */
const UNPROJECT = `
uniform vec4 uLens;    // the camera matrix's scale and shift
uniform vec2 uRange;   // near, far
uniform float uStand;  // the camera's distance from the origin
float away(float depth) { return 2.0 * uRange.x * uRange.y / (uRange.y + uRange.x - (depth * 2.0 - 1.0) * (uRange.y - uRange.x)); }
vec3 place(vec2 uv, float w) { return vec3((uv * 2.0 - 1.0 + uLens.zw) * w / uLens.xy, uStand - w); }
`;

export const OCCLUSION = `${HEAD}${UNPROJECT}
in vec2 vUv;
out vec4 outColor;
uniform sampler2D uSurface;
uniform sampler2D uDepth;
uniform vec2 uTexel;
uniform float uPerMm;   // pixels per millimetre at the origin

/** The share of the sky hidden by what stands within r millimetres. */
float hidden(vec3 p, vec3 n, float w, float r, float spin, int count) {
  float span = r * uPerMm * uStand / w;
  float r2 = r * r;
  float sum = 0.0;
  for (int i = 0; i < count; i++) {
    float t = (float(i) + 0.5) / float(count);
    float a = float(i) * 2.39996323 + spin;
    vec2 uv = vUv + vec2(cos(a), sin(a)) * t * span * uTexel;
    float d = textureLod(uDepth, uv, 0.0).r;
    if (d == 1.0) continue;
    vec3 to = place(uv, away(d)) - p;
    float d2 = dot(to, to);
    float k = max(r2 - d2, 0.0) / r2;
    sum += k * k * max(dot(to, n) - 0.03 * r, 0.0) / (0.02 * r2 + d2) * sqrt(d2);
  }
  return sum / float(count);
}

void main() {
  float d = textureLod(uDepth, vUv, 0.0).r;
  if (d == 1.0) { outColor = vec4(1.0, -1000.0, 0.0, 1.0); return; }
  float w = away(d);
  vec3 p = place(vUv, w);
  vec3 n = normalize(textureLod(uSurface, vUv, 0.0).xyz * 2.0 - 1.0);
  p += n * 0.04;
  float spin = weave(gl_FragCoord.xy) * 2.0 * PI;
  // Close in, for the seams between parts; and wide, for the space between boards.
  float near = hidden(p, n, w, 2.2, spin, 10);
  float wide = hidden(p, n, w, 13.0, spin + 1.7, 14);
  float ao = saturate(1.0 - 1.7 * near) * saturate(1.0 - 2.0 * wide);
  outColor = vec4(ao, p.z, 0.0, 1.0);
}`;

export const BLUR = `${HEAD}
in vec2 vUv;
out vec4 outColor;
uniform sampler2D uFrom;
uniform vec2 uStep;
void main() {
  vec2 c = textureLod(uFrom, vUv, 0.0).rg;
  float sum = c.r;
  float total = 1.0;
  for (int i = -3; i <= 3; i++) {
    if (i == 0) continue;
    vec2 s = textureLod(uFrom, vUv + uStep * float(i), 0.0).rg;
    float k = exp(-0.12 * float(i * i)) * max(0.0, 1.0 - abs(s.g - c.g) * 0.7);
    sum += s.r * k;
    total += k;
  }
  outColor = vec4(sum / total, c.g, 0.0, 1.0);
}`;

// ---------------------------------------------------------------------------
// Glow and finish
// ---------------------------------------------------------------------------

/** Halves the picture. The first time, it keeps only what's bright. */
export const SHRINK = `${HEAD}
in vec2 vUv;
out vec4 outColor;
uniform sampler2D uFrom;
uniform vec2 uTexel;
uniform float uFirst;
vec3 read(vec2 o) {
  vec4 s = textureLod(uFrom, vUv + o * uTexel, 0.0);
  if (uFirst == 0.0) return s.rgb;
  vec3 c = s.rgb / max(0.004, 1.0 - max(s.r, max(s.g, s.b)));
  float b = max(c.r, max(c.g, c.b));
  return min(c, vec3(40.0)) * smoothstep(1.6, 6.0, b);
}
void main() {
  vec3 mid = read(vec2(-0.5, -0.5)) + read(vec2(0.5, -0.5)) + read(vec2(-0.5, 0.5)) + read(vec2(0.5, 0.5));
  vec3 rim = read(vec2(-1.5, -1.5)) + read(vec2(1.5, -1.5)) + read(vec2(-1.5, 1.5)) + read(vec2(1.5, 1.5));
  outColor = vec4(mid * 0.17 + rim * 0.08, 1.0);
}`;

export const GROW = `${HEAD}
in vec2 vUv;
out vec4 outColor;
uniform sampler2D uFrom;
uniform vec2 uTexel;
uniform float uGain;
void main() {
  vec3 c = textureLod(uFrom, vUv, 0.0).rgb * 4.0;
  for (int i = 0; i < 4; i++) {
    float s = i < 2 ? -1.0 : 1.0;
    float t = (i & 1) == 0 ? -1.0 : 1.0;
    c += textureLod(uFrom, vUv + vec2(s, t) * uTexel, 0.0).rgb;
    c += textureLod(uFrom, vUv + (i < 2 ? vec2(t, 0.0) : vec2(0.0, t)) * uTexel, 0.0).rgb * 2.0;
  }
  outColor = vec4(c / 16.0 * uGain, 1.0);
}`;

export const FINISH = `${HEAD}
in vec2 vUv;
out vec4 outColor;
uniform sampler2D uPicture;
uniform sampler2D uGlow;
uniform float uExposure;
uniform float uGlowing;
/** The film response: ACES, Stephen Hill's fit. */
vec3 film(vec3 c) {
  c = mat3(0.59719, 0.07600, 0.02840, 0.35458, 0.90834, 0.13383, 0.04823, 0.01566, 0.83777) * c;
  c = (c * (c + 0.0245786) - 0.000090537) / (c * (0.983729 * c + 0.4329510) + 0.238081);
  return saturate(mat3(1.60475, -0.10208, -0.00327, -0.53108, 1.10813, -0.07276, -0.07367, -0.00605, 1.07602) * c);
}
vec3 display(vec3 c) { return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
void main() {
  vec4 s = textureLod(uPicture, vUv, 0.0);
  vec3 glow = textureLod(uGlow, vUv, 0.0).rgb * uGlowing;
  vec3 c = s.a > 0.0 ? s.rgb / s.a : vec3(0.0);
  c = c / max(0.004, 1.0 - max(c.r, max(c.g, c.b)));
  // Off the model there's only glow, which adds to the page behind.
  vec3 on = display(film((c + glow) * uExposure));
  vec3 off = display(film(glow * uExposure));
  vec3 o = mix(off, on, s.a);
  float grit = (weave(gl_FragCoord.xy) - 0.5) / 255.0;
  outColor = vec4(max(vec3(0.0), o + grit * step(0.002, luma(o))), s.a);
}`;
