import {
  BoxGeometry,
  BufferGeometry,
  CapsuleGeometry,
  ConeGeometry,
  CylinderGeometry,
  ExtrudeGeometry,
  Float32BufferAttribute,
  Shape,
  TorusGeometry,
} from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

/** All models are built at unit scale with the ground at y = 0, and scaled where used. */

export const TURBINE_HUB_Y = 1;
export const TURBINE_HUB_Z = 0.07;

function merge(parts: BufferGeometry[]): BufferGeometry {
  const merged = mergeGeometries(parts.map((part) => (part.index ? part.toNonIndexed() : part)));
  if (!merged) throw new Error("Failed to merge geometries");
  parts.forEach((part) => part.dispose());
  return merged;
}

/** Tapered tower, foundation and streamlined nacelle (the rotor spins separately). */
export function turbineBody(segments = 12): BufferGeometry {
  const tower = new CylinderGeometry(0.014, 0.034, TURBINE_HUB_Y - 0.02, segments).translate(0, (TURBINE_HUB_Y - 0.02) / 2, 0);
  const foundation = new CylinderGeometry(0.085, 0.1, 0.025, segments).translate(0, 0.0125, 0);
  const nacelle = new CapsuleGeometry(0.026, 0.1, 3, segments).rotateX(Math.PI / 2).translate(0, TURBINE_HUB_Y, 0.005);
  return merge([tower, foundation, nacelle]);
}

/** Blade outline: wide chord near the root, slim tip, slight sweep — like a real rotor blade. */
function bladeShape(length: number): Shape {
  const shape = new Shape();
  shape.moveTo(-0.012, 0.03);
  shape.bezierCurveTo(-0.034, 0.08, -0.03, 0.2, -0.016, length * 0.65);
  shape.lineTo(-0.004, length);
  shape.lineTo(0.006, length);
  shape.bezierCurveTo(0.012, length * 0.6, 0.018, 0.16, 0.014, 0.03);
  shape.closePath();
  return shape;
}

/** Spinner plus three tapered blades in the XY plane (spin around Z). */
export function turbineRotor(segments = 12): BufferGeometry {
  const spinner = new ConeGeometry(0.03, 0.07, segments).rotateX(Math.PI / 2).translate(0, 0, 0.035);
  const hub = new CylinderGeometry(0.03, 0.03, 0.04, segments).rotateX(Math.PI / 2);
  const blades = [0, 1, 2].map((i) =>
    new ExtrudeGeometry(bladeShape(0.56), { depth: 0.006, bevelEnabled: false, curveSegments: 6 })
      .translate(0, 0, -0.003)
      .rotateY(0.18)
      .rotateZ((i * Math.PI * 2) / 3),
  );
  return merge([spinner, hub, ...blades]);
}

/** One single-axis tracker table for the mini map markers: module surface, torque tube and posts. */
export function solarTable(): BufferGeometry {
  const modules = new BoxGeometry(0.9, 0.012, 0.3).rotateX(-0.35).translate(0, 0.16, 0);
  const tube = new CylinderGeometry(0.008, 0.008, 0.92, 6).rotateZ(Math.PI / 2).translate(0, 0.15, 0);
  const posts = [-0.36, 0, 0.36].map((x) => new CylinderGeometry(0.01, 0.012, 0.15, 6).translate(x, 0.075, 0));
  return merge([modules, tube, ...posts]);
}

export interface TrackerRow {
  /** Module surface, centered on the torque tube (rotate around X to track the sun). */
  modules: BufferGeometry;
  /** Cell grid lines drawn on top of the modules. */
  cells: BufferGeometry;
  /** Posts and torque tube (static). */
  frame: BufferGeometry;
}

/** A detailed tracker row for close-ups: framed modules with a visible cell grid. */
export function trackerRow(length = 1.6, width = 0.34, moduleCount = 8): TrackerRow {
  const modules = new BoxGeometry(length, 0.014, width);
  const positions: number[] = [];
  const y = 0.008;
  for (let i = 0; i <= moduleCount; i++) {
    const x = -length / 2 + (i * length) / moduleCount;
    positions.push(x, y, -width / 2, x, y, width / 2);
  }
  for (const z of [-width / 2, 0, width / 2]) positions.push(-length / 2, y, z, length / 2, y, z);
  const cells = new BufferGeometry();
  cells.setAttribute("position", new Float32BufferAttribute(positions, 3));

  const posts = [-0.45, 0, 0.45].map((t) => new CylinderGeometry(0.012, 0.016, 0.22, 8).translate(t * length, -0.11, 0));
  const tube = new CylinderGeometry(0.012, 0.012, length + 0.04, 8).rotateZ(Math.PI / 2).translate(0, -0.012, 0);
  return { modules, cells, frame: merge([...posts, tube]) };
}

/** Inverter skid that sits beside a solar block. */
export function inverterSkid(): BufferGeometry {
  return merge([
    new BoxGeometry(0.2, 0.12, 0.12).translate(0, 0.06, 0),
    new BoxGeometry(0.22, 0.01, 0.14).translate(0, 0.125, 0),
  ]);
}

/** Thin ring lying on the ground, used by projector bases. */
export function groundTorus(radius: number, tube = 0.006): BufferGeometry {
  return new TorusGeometry(radius, tube, 6, 96).rotateX(Math.PI / 2);
}
