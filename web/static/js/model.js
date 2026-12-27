// The server, modelled part by part: a Raspberry Pi 5, the Active Cooler on
// it, the standoffs and stacking header above it, a GeeekPi P33 M.2 NVMe PoE+ HAT on those, and a
// Silicon Power NVMe SSD in the HAT's slot. No model file is loaded; every part is built here from boxes,
// extrusions, turned shapes and painted sheets.
//
// Units are millimetres. x runs along the Pi's long edge, from the SD-card
// end (0) to the USB end (85); z runs from the GPIO edge (0) to the HDMI
// edge (56); y is up, with the Pi's top face at y = 0.

import { TAU, Node, apply, lerp } from './math.js';
import { arc, block, circle, cylinder, extrude, face, hanging, lathe, rounded, sheet, torus, tube } from './geometry.js';
import { Mesh, material } from './mesh.js';
import {
  HAT, PI_PASSIVES, paintDecals, paintDrive, paintHatBottom, paintHatTop, paintPiBottom, paintPiTop, paintRibbon,
} from './textures.js';

const HOLES = [[3.5, 3.5], [61.5, 3.5], [3.5, 52.5], [61.5, 52.5]];
const PCB = 1.4; // board thickness
const GAP = 16; // the standoffs: Pi's top face to the HAT's underside
const HAT_TOP = GAP + PCB;
const DRIVE_Y = 1.9; // the SSD's underside above the HAT, set by the socket
const X_FRONT = 87.3; // how far the USB and Ethernet shells reach past the edge

const M = {
  steel: material(0xbcc0c6, { metal: 1, rough: 0.34, brush: 0.55 }),
  screw: material(0xc9ccd1, { metal: 1, rough: 0.26 }),
  lid: material(0xcfd3d8, { metal: 1, rough: 0.4, brush: 0.35 }),
  can: material(0xc4c8ce, { metal: 1, rough: 0.36, brush: 0.2 }),
  gold: material(0xf3c566, { metal: 1, rough: 0.24 }),
  brass: material(0xd9ab55, { metal: 1, rough: 0.27, brush: 0.25 }),
  copper: material(0xd98a5a, { metal: 1, rough: 0.35 }),
  plastic: material(0x111215, { rough: 0.5, grain: 0.5 }),
  gloss: material(0x0e0f12, { rough: 0.34, grain: 0.15 }),
  chip: material(0x17181b, { rough: 0.52, grain: 0.7 }),
  ferrite: material(0x3f434a, { rough: 0.62, grain: 0.8 }),
  cream: material(0xe4dcc4, { rough: 0.5, grain: 0.3 }),
  latch: material(0x26282c, { rough: 0.5, grain: 0.4 }),
  blue: material(0x1a5ad6, { rough: 0.4, grain: 0.2 }),
  substrate: material(0x123324, { rough: 0.45, coat: 0.4 }),
  ceramic: material(0xb4946a, { rough: 0.45, grain: 0.2 }),
  resistor: material(0x131417, { rough: 0.35 }),
  tin: material(0xd6dade, { metal: 1, rough: 0.32 }),
  laminate: material(0x5d6a3a, { rough: 0.8, grain: 0.6 }),
  darkLaminate: material(0x24251e, { rough: 0.75, grain: 0.6 }),
  alloy: material(0xc2c6cc, { metal: 1, rough: 0.36, brush: 0.5 }),
  pad: material(0x8396aa, { rough: 0.85, grain: 0.4 }),
  tape: material(0xd6a21c, { rough: 0.3, coat: 0.5 }),
  sleeve: material(0x15161b, { rough: 0.28, coat: 0.4 }),
  void: material(0x08090a, { rough: 0.9 }),
};
// The painted boards: solder mask is a gloss layer over the copper.
const MASK_GREEN = material(0xffffff, { rough: 0.55, coat: 0.45 });
const MASK_BLACK = material(0xffffff, { rough: 0.6, coat: 0.35 });

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** One rigid piece of the stack: solid parts, and sheets laid over them. */
class Layer {
  constructor(parent) {
    this.node = new Node(parent?.node);
    this.solids = [];
    this.sheets = [];
  }

  add(geometry, mat, at = {}, open = 1) {
    this.solids.push([geometry, mat, at, open]);
  }

  /** A softened box with its corner at (x, z), standing on o.y. */
  part(x, z, w, d, h, mat, o = {}) {
    this.add(block(w, h, d, o), mat, { x: x + w / 2, y: o.y || 0, z: z + d / 2 }, o.open);
  }

  /** The same shape in many places. */
  many(geometry, mat, places, open = 1) {
    for (const [x, y, z, ry = 0] of places) this.add(geometry, mat, { x, y, z, ry }, open);
  }

  /** Ink on a part: canvas laid flat, its corner at (x, z), a hair above y. */
  print(canvas, x, z, w, d, y, { rough = 0.5, metal = 0, at = null } = {}) {
    const g = sheet(w, d);
    const move = at ? { x: 0, y: 0, z: 0 } : { x, y: y + 0.012, z };
    if (at) for (let i = 0; i < 12; i += 3) { g.position[i] += x; g.position[i + 1] += y + 0.012; g.position[i + 2] += z; }
    this.sheets.push([{ kind: 'print', casts: false, map: canvas }, g, material(0xffffff, { rough, metal }), at || move]);
  }

  /** A circuit board with its top face at y: bare laminate, and a painted
   *  sheet on each side. */
  board(shape, thick, y, w, d, edge, mask, top, bottom) {
    this.add(hanging(extrude(shape, thick)), edge, { y });
    for (const [paint, up] of [[top, true], [bottom, false]]) {
      if (!paint) continue;
      this.sheets.push([
        { kind: 'board', casts: false, map: paint.canvas, detail: paint.detail, grain: [(up ? 1 : -1) / w, 1 / d] },
        face(shape, up, w, d), mask, { y: up ? y + 0.012 : y - thick - 0.012 },
      ]);
    }
  }

  /** The plating inside a hole through a board. */
  barrel(x, z, r, y, thick) {
    this.add(lathe([[r, 0.01], [r, -thick - 0.01]], 28), M.gold, { x, y, z }, 0.7);
  }

  /** A surface-mount part: a body between two tinned ends. */
  chip(x, y, z, turned, body, h = 0.5) {
    const ry = turned ? Math.PI / 2 : 0;
    this.add(block(0.66, h, 0.48, { r: 0, bevel: 0.05, segments: 1 }), body, { x, y, z, ry });
    for (const side of [-0.4, 0.4]) {
      this.add(block(0.24, h + 0.03, 0.52, { r: 0.08, bevel: 0.06, segments: 1, corners: 2 }), M.tin, { x: x + (turned ? 0 : side), y, z: z + (turned ? side : 0), ry });
    }
  }

  /** Header pins: square posts with tapered tips. */
  pins(w, h, places, y) {
    const g = block(w, h, w, { r: 0, bevel: w * 0.24, segments: 1 });
    for (const [x, z] of places) this.add(g, M.gold, { x, y, z });
  }

  /** The plastic a header's pins stand in, moulded in 2.54 mm steps. */
  strip(x, z, columns, h, y = 0) {
    const g = block(2.54, h, 5.08, { r: 0.55, bevel: 0.12, corners: 1 });
    for (let i = 0; i < columns; i++) this.add(g, M.plastic, { x: x + 1.27 + i * 2.54, y, z: z + 2.54 });
  }

  /** A pan-head screw: the head's underside at the origin, thread hanging. */
  screw(cross, at, length = 4.6) {
    const thread = [[0, -length], [0.9, -length]];
    for (let y = -length + 0.2; y < -0.3; y += 0.45) thread.push([1.0, y], [1.24, y + 0.22]);
    thread.push([1.0, 0]);
    this.add(lathe(thread, 18), M.screw, at, 0.8);
    this.add(lathe([[0, 0], [2.52, 0], [2.6, 0.08], [2.6, 0.32], [2.5, 0.66], [2.22, 0.98], [1.8, 1.24], [1.36, 1.38], [0, 1.4]], 40), M.screw, at);
    this.print(cross, -1.25, -1.25, 2.5, 2.5, 1.4, { metal: 0.6, rough: 0.6, at });
  }
}

/** The points of a rounded polygon given as a list, for outlines with no arcs. */
const box = (...points) => ({ outer: points });

// ---------------------------------------------------------------------------
// The stack
// ---------------------------------------------------------------------------

/**
 * Builds the whole server.
 *   drive    '2230', '2242', '2260' or '2280', the SSD's M.2 size
 *   detail   sheet resolution in pixels per millimetre
 * Returns the packed mesh for renderer.js, the root node, an anchor on each
 * layer for the annotations, the LEDs, and two functions: pose() takes the
 * stack apart, tick() runs the LEDs and the fan.
 */
export function buildStack({ drive = '2230', detail = 24 } = {}) {
  const len = Number(drive.slice(2)); // the drive's length, mm
  const decals = paintDecals(drive);
  const root = new Node();
  const base = { node: root };
  const lamps = [];
  /** An LED: a small lit body, and where its light comes from. */
  const lamp = (layer, x, y, z, color, kind, { w = 1.1, h = 0.45, d = 0.6, out = [0, 1.3, 0], gain = 1 } = {}) => {
    lamps.push({ layer, kind, color, gain, seed: lamps.length * 7.31, body: [block(w, h, d, { r: 0.1, bevel: 0.08 }), { x, y: y - h / 2, z }], from: [x + out[0], y + out[1], z + out[2]], at: [0, 0, 0], power: 1, emit: [0, 0, 0] });
  };
  const GREEN = [0.10, 1.0, 0.36];
  const AMBER = [1.0, 0.46, 0.05];

  // -------------------------------------------------------------------------
  // Raspberry Pi 5
  // -------------------------------------------------------------------------
  const pi = new Layer(base);
  {
    const outline = { outer: rounded(0, 0, 85, 56, 3, 8), holes: HOLES.map(([x, z]) => circle(x, z, 1.375)) };
    pi.board(outline, PCB, 0, 85, 56, M.laminate, MASK_GREEN, paintPiTop(detail), paintPiBottom(detail * 0.6));
    for (const [x, z] of HOLES) pi.barrel(x, z, 1.37, 0, PCB);

    // The 40-pin header.
    const columns = Array.from({ length: 20 }, (_, i) => 8.37 + i * 2.54);
    const forty = columns.flatMap((x) => [[x, 2.27], [x, 4.81]]);
    pi.strip(7.1, 1, 20, 2.5);
    pi.pins(0.64, 6, forty, 2.5);
    const joint = lathe([[0, -0.95], [0.3, -0.9], [0.42, -0.5], [0.78, 0]], 10);
    pi.many(joint, M.tin, forty.map(([x, z]) => [x, -PCB, z]));

    // Processor: a package with a metal lid.
    pi.part(22.5, 18.5, 17, 17, 0.7, M.substrate, { r: 0.3, bevel: 0.05 });
    pi.part(23.3, 19.3, 15.4, 15.4, 1.15, M.lid, { y: 0.7, r: 1, bevel: 0.18, segments: 3 });
    pi.print(decals.soc, 23.3, 19.3, 15.4, 15.4, 1.85, { rough: 0.55, metal: 0.5 });

    // Memory, the RP1 I/O controller, power management, the Ethernet PHY.
    for (const [x, z, w, d, h, ink] of [[12, 18.5, 9, 14, 1, decals.ram], [51, 24, 8.5, 8.5, 0.9, decals.rp1], [11, 39.5, 5.5, 5.5, 0.85, decals.pmic], [61, 34.5, 4.5, 4.5, 0.85, decals.phy]]) {
      pi.part(x, z, w, d, h, M.chip, { r: 0.18, bevel: 0.07 });
      pi.print(ink, x, z, w, d, h, { rough: 0.45 });
    }

    // The radio under its can, the crystal, the inductors.
    pi.part(8, 8.5, 12, 8.5, 1.8, M.can, { r: 0.6, bevel: 0.22, segments: 3 });
    pi.print(decals.can, 8, 8.5, 12, 8.5, 1.8, { metal: 0.7 });
    pi.part(41, 20.8, 2.6, 1.6, 0.7, M.steel, { r: 0.6, bevel: 0.14 });
    for (const [x, z, s, h] of [[17.5, 39.8, 3, 1.6], [17.5, 43.8, 3, 1.6], [21, 44.6, 2.4, 1.4]]) {
      pi.part(x, z, s, s, h, M.ferrite, { r: 0.5, bevel: 0.16 });
      pi.part(x - 0.12, z + s * 0.2, s + 0.24, s * 0.6, 0.35, M.tin, { r: 0.05, bevel: 0.05 });
    }

    // Small sockets: fan, clock battery, UART. Each a cream box with pins in it.
    for (const [x, z, w, d, n] of [[58.4, 7.2, 5.6, 2.8, 4], [5.5, 36, 4, 2.6, 2], [30.4, 52.4, 4.2, 2.6, 3]]) {
      const shape = { outer: rounded(0.08, 0.08, w - 0.16, d - 0.16, 0.2, 2), holes: [rounded(0.45, 0.45, w - 0.9, d - 0.9, 0.1, 1)] };
      pi.add(hanging(extrude(shape, 3, { bevel: 0.08, well: [[3, 0.05], [1.5, 0.15], [0, 0.9]] })), M.cream, { x, y: 3.1, z });
      pi.part(x + 0.4, z + 0.4, w - 0.8, d - 0.8, 0.6, M.latch, { r: 0.05, open: 0.15 });
      pi.pins(0.32, 2.2, Array.from({ length: n }, (_, i) => [x + w / 2 + (i - (n - 1) / 2) * 1, z + d / 2]), 0.5);
    }

    // The two camera/display connectors and the PCIe one, each a cream body
    // with a dark latch and a row of contacts.
    const ribbonSocket = (x, z, d, h, flip) => {
      pi.part(x + (flip ? 0 : 0.9), z, 2.5, d, h, M.cream, { r: 0.2, bevel: 0.12 });
      pi.part(x + (flip ? 2.4 : 0), z + 0.4, 1.1, d - 0.8, h + 0.35, M.latch, { r: 0.2, bevel: 0.12 });
      for (let i = z + 1; i < z + d - 0.8; i += 0.5) pi.part(x + (flip ? -0.5 : 3.2), i, 0.7, 0.24, 0.2, M.tin, { r: 0, bevel: 0.03, segments: 1 });
    };
    ribbonSocket(45.8, 37.5, 13, 5);
    ribbonSocket(50.2, 37.5, 13, 5);
    ribbonSocket(1, 21, 11, 2, true);

    // Power button and the status LED beside it.
    pi.part(0.3, 40.9, 3.4, 3.4, 1.5, M.steel, { r: 0.4, bevel: 0.12 });
    pi.part(-0.8, 41.9, 1.6, 1.4, 0.9, M.cream, { y: 0.3, r: 0.25, bevel: 0.12 });
    lamp(pi, 5.8, 0.25, 46.2, GREEN, 'status');

    // PoE pins.
    pi.strip(59.83, 41.53, 2, 2.5);
    pi.pins(0.64, 6, HAT.poe, 2.5);

    // Passives.
    for (const [x, z, kind] of PI_PASSIVES) {
      if (kind === 'v') pi.chip(x + 0.25, 0, z + 0.5, true, M.ceramic);
      else pi.chip(x + 0.5, 0, z + 0.25, false, kind === 'r' ? M.resistor : M.ceramic, kind === 'r' ? 0.34 : 0.5);
    }

    // The sockets along the front: a folded steel shell with a tongue inside,
    // darkening toward the back.
    const deep = (depth, open = 0) => [[depth, open], [depth * 0.72, 0.1], [depth * 0.35, 0.02], [0, 0]];
    {
      // USB-C power.
      const shell = { outer: rounded(0, 0, 8.94, 3.2, 1.3, 8), holes: [rounded(0.42, 0.42, 8.1, 2.36, 1.0, 8)] };
      pi.add(extrude(shell, 7.2, { bevel: 0.12, segments: 3, well: deep(7.2, 0.9) }), M.steel, { x: 11.9 - 4.47, y: 0.14, z: 50.4 });
      pi.part(7.9, 51, 8, 0.5, 2.6, M.void, { y: 0.4, r: 0, open: 0.05 });
      pi.part(8.55, 51.6, 6.7, 5.4, 0.7, M.gloss, { y: 1.39, r: 0.25, bevel: 0.08, open: 0.5 });
      for (let i = 0; i < 6; i++) pi.part(9.35 + i * 0.9, 54, 0.4, 2.7, 0.04, M.gold, { y: 2.08, r: 0, bevel: 0.01, open: 0.6 });
    }
    for (const x of [22.55, 35.95]) {
      // Micro-HDMI.
      const shell = {
        outer: [[0.9, 0], [5.6, 0], [6.5, 1.1], [6.5, 3], [0, 3], [0, 1.1]],
        holes: [[[1.2, 0.42], [5.3, 0.42], [6.08, 1.35], [6.08, 2.58], [0.42, 2.58], [0.42, 1.35]]],
      };
      pi.add(extrude(shell, 7, { bevel: 0.12, segments: 3, well: deep(7, 0.9) }), M.steel, { x, y: 0.14, z: 50.7 });
      pi.part(x + 0.4, 51.2, 5.7, 0.5, 2.3, M.void, { y: 0.4, r: 0, open: 0.05 });
      pi.part(x + 1.05, 51.8, 4.4, 5.4, 0.55, M.gloss, { y: 1.5, r: 0.2, bevel: 0.07, open: 0.5 });
    }

    // The USB stacks: 2.0 nearest the header, then 3.0 with its blue tongues.
    // Their shells are drawn from the end and turned to face along x.
    const facing = { y: 0.14, ry: -Math.PI / 2, x: X_FRONT };
    const usb = (z0, tongue) => {
      const W = 13.3;
      const H = 15.7;
      const D = 17.4;
      const shell = { outer: rounded(0, 0, W, H, 0.7), holes: [1.7, 8.85].map((v) => rounded(0.62, v, W - 1.24, 5.15, 0.4)) };
      pi.add(extrude(shell, D, { bevel: 0.14, segments: 3, well: [[D, 0], [D * 0.6, 0.02], [D * 0.28, 0.12], [0, 0.9]] }), M.steel, { ...facing, z: z0 });
      for (const v of [1.7, 8.85]) {
        pi.part(X_FRONT - 12.5, z0 + 0.5, 0.5, W - 1, 5.4, M.void, { y: v, r: 0, open: 0.04 });
        pi.part(X_FRONT - 12, z0 + 1.15, 11.2, W - 2.3, 1.8, tongue, { y: v + 2.9, r: 0.25, bevel: 0.1, open: 0.55 });
        for (let i = 0; i < 4; i++) pi.part(X_FRONT - 8, z0 + W / 2 - 3.95 + i * 2.33, 6.2, 0.9, 0.08, M.gold, { y: v + 2.84, r: 0, bevel: 0.02, open: 0.5 });
        // The sprung fingers that grip a plug, seen through the opening.
        for (const f of [3.1, 8.2]) pi.part(X_FRONT - 7.5, z0 + f, 6.4, 2, 0.12, M.steel, { y: v + 0.32, r: 0.1, bevel: 0.03, open: 0.4 });
      }
      for (const f of [2.2, 8.1]) pi.print(decals.spring, X_FRONT - 11.5, z0 + f, 6, 3, H + 0.28, { metal: 0.5 });
    };
    usb(2.35, M.gloss);
    usb(20.25, M.blue);

    // Ethernet: a deeper shell round a black moulding, its opening notched
    // for the plug's latch.
    {
      const z0 = 37.8;
      const W = 16;
      const H = 13.4;
      const D = 21.2;
      const notch = (i) => [[2.1 + i, 3.1 + i], [5.9 + i, 3.1 + i], [5.9 + i, 1.6 + i], [10.1 - i, 1.6 + i], [10.1 - i, 3.1 + i], [13.9 - i, 3.1 + i], [13.9 - i, 10.9 - i], [2.1 + i, 10.9 - i]];
      pi.add(extrude({ outer: rounded(0, 0, W, H, 0.7), holes: [notch(0)] }, D, { bevel: 0.14, segments: 3, well: [[D, 0], [12, 0], [0, 0.8]] }), M.steel, { ...facing, z: z0 });
      pi.add(extrude({ outer: notch(0.05), holes: [notch(0.45)] }, 13, { well: [[13, 0.02], [6, 0.12], [0, 0.8]] }), M.gloss, { ...facing, x: X_FRONT - 0.1, z: z0 });
      pi.part(X_FRONT - 13.2, z0 + 2, 0.5, 12, 9.6, M.void, { y: 1.6, r: 0, open: 0.04 });
      for (let i = 0; i < 8; i++) pi.add(block(9, 0.22, 0.42, { r: 0, bevel: 0.05, segments: 1 }), M.gold, { x: X_FRONT - 6.4, y: 9.2, z: z0 + W / 2 - 3.57 + i * 1.02, rz: -0.16 }, 0.45);
      for (const f of [2.4, 9.8]) pi.print(decals.spring, X_FRONT - 14, z0 + f, 6, 3, H + 0.28, { metal: 0.5 });
      for (const x of [X_FRONT - 17, X_FRONT - 9]) pi.print(decals.spring, 0, 0, 6, 3, 0, { metal: 0.5, at: { x, y: 8.4, z: z0 + W + 0.15, rx: Math.PI / 2 } });
      const window = { w: 0.34, h: 1.1, d: 2.4, out: [1.6, 0, 0] };
      lamp(pi, X_FRONT + 0.12, 12.2, z0 + 3.2, GREEN, 'link', window);
      lamp(pi, X_FRONT + 0.12, 12.2, z0 + W - 3.2, AMBER, 'traffic', window);
    }

    // Underside: the microSD slot, empty now the SSD does the work.
    pi.part(-0.4, 21.6, 12.8, 12.4, 1.45, M.steel, { y: -PCB - 1.45, r: 0.4, bevel: 0.12 });
    pi.part(-0.45, 22.3, 0.5, 11, 0.8, M.void, { y: -PCB - 1.15, r: 0, open: 0.1 });

    ribbon(pi, paintRibbon());
  }

  // -------------------------------------------------------------------------
  // The Active Cooler: an aluminium plate over the Pi's hot chips, a blower
  // that draws air down and pushes it out through the fins, and two sprung
  // pins that hold it to the board. Its own layer, so it lifts off.
  // -------------------------------------------------------------------------
  const cooler = new Layer(base);
  const impeller = new Layer(cooler);
  {
    const BASE = 2.2; // the plate's underside, resting on the chips' thermal pads
    const TOP = 9.4;
    // The plate, cut to miss the header, the fan socket and the connectors.
    const plate = box([21.6, 9.1], [57.4, 9.1], [57.4, 11.6], [61.9, 11.6], [61.9, 36.7], [21.4, 36.7], [21.4, 47.4], [10.1, 47.4], [10.1, 17.9], [21.6, 17.9]);
    cooler.add(hanging(extrude(plate, 1, { bevel: 0.1 })), M.alloy, { y: BASE + 1.1 });
    // Thermal pads: on the memory, the RP1, the power chip, the processor.
    for (const [x, z, w, d, y] of [[12.6, 19.5, 7.8, 12, 1], [51.6, 24.6, 7.3, 7.3, 0.9], [11.4, 39.9, 4.7, 4.7, 0.85], [24, 20, 14, 14, 1.85]]) cooler.part(x, z, w, d, BASE - y, M.pad, { y, r: 0.2, bevel: 0.04 });

    // The blower's housing: a block with the fan's well cut through it,
    // lined in black.
    const fan = { x: 35.5, z: 23, r: 11.2 };
    const deep = TOP - BASE - 1.2;
    const housing = { outer: rounded(22.3, 9.8, 26.4, 26.4, 1.4, 8), holes: [circle(fan.x, fan.z, fan.r + 0.3, 72)] };
    cooler.add(hanging(extrude(housing, deep - 0.3, { bevel: 0.3, segments: 4 })), M.alloy, { y: TOP - 0.3 });
    cooler.add(lathe([[fan.r - 0.02, 0.35], [fan.r - 0.02, deep * 0.5], [fan.r - 0.02, deep - 0.35]].reverse(), 72, { shade: [0.75, 0.3, 0.1] }), M.gloss, { x: fan.x, y: BASE + 1.2, z: fan.z });
    cooler.add(lathe([[0, 0.05], [fan.r, 0.05]].reverse(), 48, { shade: [0.1, 0.1] }), M.gloss, { x: fan.x, y: BASE + 1.2, z: fan.z });

    // The impeller: a hub, a ring of swept blades and a rim, turned by tick().
    impeller.node.at = { ...impeller.node.at, x: fan.x, y: BASE + 1.3, z: fan.z };
    impeller.add(lathe([[4.8, 0], [4.75, 4.6], [4.6, 4.95], [4.3, 5.15], [0, 5.2]], 48), M.gloss);
    const sweep = (t, side) => {
      const r = lerp(4.6, 10.15, t);
      const a = 0.62 * t * t + (side * 0.19) / r;
      return [Math.cos(a) * r, Math.sin(a) * r];
    };
    const steps = [0, 0.2, 0.4, 0.6, 0.8, 1];
    const blade = hanging(extrude({ outer: [...steps.map((t) => sweep(t, -1)), ...steps.slice().reverse().map((t) => sweep(t, 1))] }, 4.3, { bevel: 0.05, segments: 1 }));
    for (let i = 0; i < 26; i++) impeller.add(blade, M.gloss, { y: 4.7, ry: (i / 26) * TAU }, 0.75);
    impeller.add(torus(10.3, 0.35, 64, 10), M.gloss, { y: 4.8 });
    impeller.print(decals.fan, -4.2, -4.2, 8.4, 8.4, 5.2, { rough: 0.35 });

    // The fins the air leaves through, running toward the USB ports, and a
    // few low ones over the power chip.
    const fin = block(12.6, deep, 0.55, { r: 0, bevel: 0.12, segments: 2 });
    for (let z = 18.1; z < 36.6; z += 1.45) cooler.add(fin, M.alloy, { x: 55.5, y: BASE + 1.15, z });
    const low = block(0.55, 2.6, 9.4, { r: 0, bevel: 0.12, segments: 2 });
    for (let x = 11.2; x < 21; x += 1.6) cooler.add(low, M.alloy, { x, y: BASE + 1.15, z: 42.4 });

    // The pins, each with its spring.
    const top = BASE + 1.2;
    for (const [x, z] of [[59.6, 14.4], [15.8, 35.2]]) {
      cooler.add(cylinder(0.9, top + 4 + PCB + 1.6, 18), M.cream, { x, y: -PCB - 1.6, z });
      cooler.add(lathe([[0, 0], [1.75, 0], [1.9, 0.15], [1.9, 0.6], [1.65, 0.9], [0, 1]], 28), M.cream, { x, y: top + 3.7, z });
      for (let i = 0; i < 6; i++) cooler.add(torus(1.35, 0.17, 28, 8), M.screw, { x, y: top + 0.25 + i * 0.62, z, rx: 0.12 });
    }

    // The fan's lead, round to the socket marked FAN.
    for (const [i, m] of [M.plastic, material(0xa3182c, { rough: 0.45 }), M.plastic].entries()) {
      const o = (i - 1) * 0.55;
      cooler.add(tube([[48.6, 7.2, 12 + o], [52, 8.4, 8.8 + o], [56.6, 7.4, 7.7 + o], [60, 5.6, 8.1 + o], [61.1, 3.6, 8.5 + o]], 0.27, 28, 8), m);
    }
    cooler.part(58.9, 7.5, 4.6, 2.2, 1.6, M.cream, { y: 2.6, r: 0.2, bevel: 0.1 });
  }

  // -------------------------------------------------------------------------
  // Between the boards: standoffs, the stacking header, screws
  // -------------------------------------------------------------------------
  const standoffs = new Layer(base);
  const header = new Layer(base);
  const screwsTop = new Layer(base);
  const screwsBottom = new Layer(base);
  {
    // Brass hexagons, bored and threaded from both ends.
    const hex = arc(0, 0, 2.58, Math.PI / 6, Math.PI / 6 + TAU, 6).slice(0, 6);
    const post = hanging(extrude({ outer: hex, holes: [circle(0, 0, 1.45, 24)] }, GAP - 0.4, { bevel: 0.2, segments: 2, well: [[GAP - 0.4, 0.7], [GAP - 2.4, 0.08], [2, 0.08], [0, 0.7]] }));
    for (const [x, z] of HOLES) {
      standoffs.add(post, M.brass, { x, y: GAP - 0.2, z });
      screwsTop.screw(decals.cross, { x, z });
      screwsBottom.screw(decals.cross, { x, y: -PCB, z, rx: Math.PI });
    }

    // The header that carries the 40 pins up through the HAT.
    header.strip(7.1, 1, 20, GAP - 2.5, 2.5);
    header.pins(0.5, PCB + 5.4, Array.from({ length: 40 }, (_, i) => [8.37 + (i >> 1) * 2.54, i & 1 ? 4.81 : 2.27]), GAP);
  }

  // -------------------------------------------------------------------------
  // The P33 HAT (its top face at this layer's y = 0)
  // -------------------------------------------------------------------------
  const hat = new Layer(base);
  {
    const outline = {
      outer: rounded(0, 0, HAT.w, HAT.d, 3, 8),
      holes: [...HOLES.map(([x, z]) => circle(x, z, 1.4)), ...HAT.vents.map((v) => rounded(...v, 2, 6))],
    };
    hat.board(outline, PCB, 0, HAT.w, HAT.d, M.darkLaminate, MASK_BLACK, paintHatTop(detail, drive), paintHatBottom(detail * 0.5));
    for (const [x, z] of HOLES) hat.barrel(x, z, 1.395, 0, PCB);

    // M.2 socket: the slot the drive's edge slides into, its contacts, and
    // the legs that hold it down.
    const s = HAT.socket;
    hat.part(s.x, s.z, s.w - 1.6, s.d, 4.1, M.plastic, { r: 0.3, bevel: 0.2 });
    hat.part(s.x + s.w - 2, s.z, 2, s.d, 1.7, M.plastic, { r: 0.2, bevel: 0.12 });
    hat.part(s.x + s.w - 2, s.z, 2, s.d, 1.25, M.plastic, { y: 2.85, r: 0.2, bevel: 0.12 });
    for (const z of [s.z, s.z + s.d - 0.55]) hat.part(s.x + s.w - 2, z, 2, 0.55, 4.1, M.plastic, { r: 0.15, bevel: 0.1 });
    for (let z = s.z + 1.2; z < s.z + s.d - 1; z += 0.5) {
      hat.part(s.x + s.w - 1.2, z, 0.9, 0.24, 0.16, M.gold, { y: 1.68, r: 0, bevel: 0.03, segments: 1, open: 0.7 });
      hat.part(s.x - 0.55, z, 0.8, 0.24, 0.2, M.tin, { r: 0, bevel: 0.03, segments: 1 });
    }
    for (const z of [s.z - 0.7, s.z + s.d - 0.4]) hat.part(s.x + 1.6, z, 2.4, 1.1, 1.6, M.tin, { r: 0.15 });

    // Underneath: the ribbon's connector, and the socket that takes the
    // Pi's four PoE pins.
    const f = HAT.ffc;
    hat.part(f.x, f.z, 3, f.d, 2, M.cream, { y: -PCB - 2, r: 0.2 });
    hat.part(f.x - 0.5, f.z + 0.4, 1.1, f.d - 0.8, 2.3, M.latch, { y: -PCB - 2.3, r: 0.2 });
    hat.strip(HAT.poe[0][0] - 1.27, HAT.poe[0][1] - 1.27, 2, 8.5, -PCB - 8.5);
    hat.many(lathe([[0.78, 0], [0.42, 0.45], [0.3, 0.9], [0, 0.95]], 12), M.tin, HAT.poe.map(([x, z]) => [x, 0.01, z]));

    // The 3.3 V supply for the drive, and a few passives round it.
    hat.part(23.4, 8.1, 3, 3, 0.9, M.chip, { r: 0.12 });
    hat.print(decals.hatReg, 23.4, 8.1, 3, 3, 0.9);
    hat.part(28, 7.9, 3.4, 3.4, 1.7, M.ferrite, { r: 0.5, bevel: 0.16 });
    for (const [x, z] of [[16, 8.4], [17.4, 8.4], [18.8, 8.4], [20.6, 9.6], [33, 8.4], [34.6, 8.4], [36.4, 9.4], [10.4, 38.4], [10.4, 46.4], [36, 46.2], [37.6, 46.2], [41.2, 39.4], [59.4, 49], [66, 51.4], [67.6, 51.4], [84.4, 42], [84.4, 44], [84.4, 50]]) hat.chip(x + 0.5, 0, z + 0.25, false, M.ceramic);

    // The PoE supply. A transformer: a ferrite core, taped round the middle,
    // copper showing at the ends, on a base with a row of pins down each side.
    const t = HAT.transformer;
    hat.part(t.x, t.z, t.w, t.d, 1.4, M.plastic, { r: 0.3, bevel: 0.14 });
    hat.part(t.x + 0.6, t.z + 1.2, t.w - 1.2, t.d - 2.4, 1.9, M.ferrite, { y: 1.4, r: 0.4, bevel: 0.2, segments: 3 });
    hat.part(t.x + 0.6, t.z + 1.2, t.w - 1.2, t.d - 2.4, 1.9, M.ferrite, { y: 5.7, r: 0.4, bevel: 0.2, segments: 3 });
    for (const x of [t.x + 0.6, t.x + t.w - 2.6]) hat.part(x, t.z + 1.2, 2, t.d - 2.4, 6.1, M.ferrite, { y: 1.4, r: 0.3, bevel: 0.2 });
    hat.part(t.x + 3.1, t.z + 1.4, t.w - 6.2, t.d - 2.8, 3.4, M.copper, { y: 2.7, r: 0.8, bevel: 0.2 });
    hat.part(t.x + 3.5, t.z + 1.02, t.w - 7, t.d - 2.04, 6.42, M.tape, { y: 1.3, r: 0.35, bevel: 0.2, segments: 3 });
    for (let i = 0; i < 6; i++) for (const z of [t.z - 0.45, t.z + t.d + 0.45]) hat.add(block(0.6, 0.55, 1.2, { r: 0, bevel: 0.1, segments: 2 }), M.tin, { x: t.x + 1.5 + i * 2, z });
    // The PoE controller, the output inductor, the two bridge rectifiers.
    hat.part(36, 39.6, 4.4, 4.4, 0.9, M.chip, { r: 0.15 });
    hat.part(67.5, 38, 5, 5, 3, M.ferrite, { r: 0.9, bevel: 0.25, segments: 3 });
    for (const z of [38.6, 45.4]) {
      hat.part(77, z, 4.6, 4, 1.5, M.chip, { r: 0.15, bevel: 0.14 });
      for (const [x, o] of [[76.3, 0.5], [76.3, 2.7], [81.4, 0.5], [81.4, 2.7]]) hat.part(x, z + o, 0.9, 0.8, 0.3, M.tin, { r: 0, bevel: 0.05 });
    }
    // The bulk capacitor: an aluminium can in a dark sleeve, crimped near its foot.
    const c = HAT.cap;
    hat.part(c.x - c.r - 0.3, c.z - c.r - 0.3, c.r * 2 + 0.6, c.r * 2 + 0.6, 0.6, M.plastic, { r: 0.9, bevel: 0.1 });
    hat.add(lathe([[0, 0.5], [c.r - 0.1, 0.5], [c.r, 0.65], [c.r, 1.1], [c.r - 0.22, 1.3], [c.r - 0.22, 1.45], [c.r, 1.65], [c.r, 7.3], [c.r - 0.1, 7.5], [c.r - 0.3, 7.6], [c.r - 0.42, 7.6]], 48), M.sleeve, { x: c.x, z: c.z });
    hat.add(lathe([[c.r - 0.42, 7.6], [c.r - 0.5, 7.54], [0, 7.54]], 48), M.can, { x: c.x, z: c.z });
    hat.print(decals.can2, c.x - 2.7, c.z - 2.7, 5.4, 5.4, 7.54, { metal: 0.3 });

    // A post at each drive length; the drive's screw goes into one.
    const post = lathe([[1.95, 0], [1.95, 0.5], [1.75, 0.6], [1.75, DRIVE_Y - 0.1], [1.65, DRIVE_Y], [1.0, DRIVE_Y], [0.95, DRIVE_Y - 0.2], [0.95, 0.3]], 28, { shade: [1, 1, 1, 1, 1, 0.8, 0.4, 0] });
    for (const x of Object.values(HAT.posts)) hat.add(post, M.brass, { x, z: HAT.drive.z + 11 });

    for (const [i, [x, z]] of HAT.leds.entries()) lamp(hat, x, 0.25, z, GREEN, i ? 'disk' : 'power', { w: 1, d: 0.5 });
  }

  // -------------------------------------------------------------------------
  // The SSD (its underside at this layer's y = 0)
  // -------------------------------------------------------------------------
  const ssd = new Layer(hat);
  const ssdScrew = new Layer(hat);
  {
    const outline = {
      outer: [
        [0, 0], [len, 0], ...arc(len, 11, 1.75, -Math.PI / 2, -Math.PI * 1.5, 14), [len, 22], [0, 22],
        [0, 17.2], ...arc(1.6, 16.6, 0.6, Math.PI / 2, -Math.PI / 2, 8), [0, 16], // the M key
      ],
    };
    ssd.board(outline, 0.8, 0.8, len, 22, M.darkLaminate, MASK_BLACK, paintDrive(detail * (len > 42 ? 1 : 1.4), len));
    ssd.add(face(outline, false, len, 22), material(0x0b0c0f, { rough: 0.45, coat: 0.6 }), { y: -0.01 });

    const caps = [[4.2, 3], [5.6, 3], [7, 3], [8.4, 4.4], [4.4, 19.6], [8.6, 19.8]];
    const flash = (x, z, w, d, h) => ssd.part(x, z, w, d, h, M.chip, { y: 0.8, r: 0.18, bevel: 0.08 });
    flash(5, 16, 2.4, 2.4, 0.7);
    if (decals.label) {
      // The 2280: single-sided, the controller and two flash packages in a
      // row, all under one long label.
      flash(12, 7, 8, 8, 0.9);
      flash(26, 3, 12, 16, 1);
      flash(42, 3, 12, 16, 1);
      ssd.part(9.5, 2, 61, 18, 0.1, material(0x0a0d14, { rough: 0.4 }), { y: 1.72, r: 0.6, bevel: 0.03, segments: 1 });
      ssd.print(decals.label, 9.5, 2, 61, 18, 1.82, { rough: 0.3 });
      caps.push([58, 5], [59.6, 5], [58, 16.4], [72.4, 8], [72.4, 10], [72.4, 13.4], [74.4, 13.4]);
    } else {
      flash(4, 7.5, 7, 7, 0.9);
      ssd.print(decals.controller, 4, 7.5, 7, 7, 1.7);
      flash(13, 3, 12, 16, 1);
      ssd.print(decals.sticker, 12.5, 2.5, 13, 17, 1.8, { rough: 0.45 });
      if (len >= 42) flash(27, 4, 11, 14, 1);
      if (len >= 60) flash(42, 4, 11, 14, 1);
      caps.push([9, 16.6], [10.4, 16.6]);
    }
    for (const [x, z] of caps) ssd.chip(x + 0.5, 0.8, z + 0.25, false, M.ceramic);

    ssdScrew.screw(decals.cross, { x: len, y: 0.8, z: 11, scale: 0.86 }, 2.3);
  }
  ssd.node.at = { ...ssd.node.at, x: HAT.drive.x, y: DRIVE_Y, z: HAT.drive.z };
  ssdScrew.node.at = { ...ssd.node.at };

  // -------------------------------------------------------------------------
  // Packed for the graphics card, nearest layers first so that what they
  // hide is never worked out.
  // -------------------------------------------------------------------------
  const mesh = new Mesh();
  for (const layer of [screwsTop, ssdScrew, ssd, hat, header, impeller, cooler, pi, standoffs, screwsBottom]) {
    mesh.begin(layer.node);
    for (const args of layer.solids) mesh.add(...args);
    for (const [options, ...args] of layer.sheets) {
      mesh.begin(layer.node, options);
      mesh.add(...args);
    }
  }
  for (const l of lamps) {
    mesh.begin(l.layer.node, { casts: false, emit: l.emit });
    mesh.add(l.body[0], material(0x9aa39c, { rough: 0.3 }), l.body[1]);
  }

  // Where the annotations point.
  const anchors = {
    ssd: { node: ssd.node, at: [Math.min(len - 7, 36), 1.9, 11] },
    hat: { node: hat.node, at: [HAT.transformer.x + 6.5, 7.7, HAT.transformer.z + 5.5] },
    cooler: { node: cooler.node, at: [35.5, 9.4, 23] },
    pi: { node: pi.node, at: [31, 1.9, 27] },
  };

  const ease = (t) => t * t * (3 - 2 * t);
  const span = (v, a, b) => ease(Math.min(1, Math.max(0, (v - a) / (b - a))));

  /**
   * Takes the stack apart.
   *   open    0 assembled .. 1 every layer floating above the one below
   *   lift    0..1, raises the SSD further out of its slot
   *   clear   0..1, carries the HAT and what holds it up and out of the way
   *   bare    0..1, carries the cooler off after them, leaving the Pi alone
   */
  function pose(open, lift = 0, clear = 0, bare = 0) {
    const away = ease(clear) * 150;
    cooler.node.at.y = span(open, 0.4, 1) * 6 + ease(clear) * 8 + ease(bare) * 150;
    screwsTop.node.at.y = HAT_TOP + span(open, 0, 0.55) * 46 + away * 1.15;
    ssdScrew.node.at.y = DRIVE_Y + span(open, 0.05, 0.6) * 24 + lift * 8;
    ssd.node.at.y = DRIVE_Y + span(open, 0.12, 0.75) * 13 + lift * 7;
    hat.node.at.y = HAT_TOP + span(open, 0.2, 0.95) * 30 + away;
    header.node.at.y = span(open, 0.3, 1) * 13 + away * 0.9;
    standoffs.node.at.y = span(open, 0.35, 1) * 7 * (1 - ease(clear));
    screwsBottom.node.at.y = -span(open, 0.1, 0.8) * 9;
  }
  pose(0);

  /** Runs the LEDs and the fan. power 0..1 fades the LEDs up, for the
   *  switch-on; still holds the fan where it is. */
  function tick(time, power = 1, still = false) {
    if (!still) impeller.node.at.ry = (-time * 9) % TAU;
    for (const l of lamps) {
      let k = 1;
      const beat = (rate) => noise(Math.floor(time * rate) + l.seed);
      if (l.kind === 'traffic') k = beat(1.1) > 0.25 && beat(17) > 0.42 ? 1 : 0.12;
      else if (l.kind === 'disk') k = beat(0.7) > 0.45 && beat(23) > 0.5 ? 1 : 0.06;
      else if (l.kind === 'status') k = beat(0.9) > 0.6 && beat(11) > 0.6 ? 0.25 : 1;
      l.power = k * power * l.gain;
      for (let i = 0; i < 3; i++) l.emit[i] = l.color[i] * (0.1 + l.power * 9);
    }
  }

  /** Finds where the LEDs are in the world, once root has been updated. */
  function light() {
    for (const l of lamps) l.at = apply(l.layer.node.world, l.from);
    return lamps;
  }

  return { ...mesh.pack(), root, anchors, pose, tick, light };
}

function noise(n) {
  const s = Math.sin(n * 127.1) * 43758.5453;
  return s - Math.floor(s);
}

/** The PCIe ribbon: a strip following a C-shaped path from the Pi's
 *  connector up to where the HAT's sits, under the board, when the stack
 *  is assembled. It stays with the Pi when the stack comes apart. */
function ribbon(layer, paint) {
  const top = GAP - 1;
  const z0 = 22.25;
  const z1 = 30.75;
  const path = [[3.2, 1]];
  for (let i = 0; i <= 40; i++) {
    const t = i / 40;
    const u = 1 - t;
    path.push([0.4 * (u ** 3 + t ** 3) - 21 * (u * u * t + u * t * t), u ** 3 + 3 * u * u * t + top * (3 * u * t * t + t ** 3)]);
  }
  path.push([3.2, top]);
  const far = path.map((_, i) => (i ? Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]) : 0));
  const total = far.reduce((a, b) => a + b);
  const g = { position: [], normal: [], uv: [], shade: null, index: [] };
  for (const side of [1, -1]) {
    let run = 0;
    const base = g.position.length / 3;
    path.forEach((p, i) => {
      run += far[i];
      const a = path[Math.max(0, i - 1)];
      const b = path[Math.min(path.length - 1, i + 1)];
      const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const n = [((a[1] - b[1]) / l) * side, ((b[0] - a[0]) / l) * side];
      for (const z of [z0, z1]) {
        g.position.push(p[0] + n[0] * 0.06, p[1] + n[1] * 0.06, z);
        g.normal.push(n[0], n[1], 0);
        g.uv.push(run / total, z === z0 ? 0 : 1);
      }
      if (i) {
        const q = base + (i - 1) * 2;
        if (side > 0) g.index.push(q, q + 1, q + 3, q, q + 3, q + 2);
        else g.index.push(q, q + 3, q + 1, q, q + 2, q + 3);
      }
    });
  }
  layer.sheets.push([{ kind: 'board', casts: true, map: paint }, g, material(0xffffff, { rough: 0.34, coat: 0.5 }), {}]);
}
