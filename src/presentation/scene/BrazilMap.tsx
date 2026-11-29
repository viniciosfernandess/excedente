import { useEffect, useMemo } from "react";
import { AdditiveBlending, BufferGeometry, Color, DoubleSide, Float32BufferAttribute, Shape, ShapeGeometry, Vector2 } from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { project } from "../lib/geo";
import type { StateShape } from "../../shared/ons";
import { createLabel, disposeLabel } from "./labels";

interface Props {
  states: StateShape[];
  /** States that host at least one plant in the current filter. */
  activeUfs: Set<string>;
  /** Optional per-state intensity (0–1): tints each state from deep blue to hot pink. */
  heat?: Map<string, number> | null;
}

type Segment = [ax: number, az: number, bx: number, bz: number];

/** Every state border segment, plus the subset on the national border (segments not shared by two states). */
function segments(states: StateShape[]): { all: Segment[]; national: Segment[] } {
  const all: Segment[] = [];
  const count = new Map<string, number>();
  const key = (a: [number, number], b: [number, number]) => {
    const [p, q] = a[0] < b[0] || (a[0] === b[0] && a[1] < b[1]) ? [a, b] : [b, a];
    return `${p[0]},${p[1]}|${q[0]},${q[1]}`;
  };
  for (const state of states) {
    for (const ring of state.rings) {
      for (let i = 0; i < ring.length - 1; i++) {
        const k = key(ring[i]!, ring[i + 1]!);
        count.set(k, (count.get(k) ?? 0) + 1);
        const [ax, az] = project(...ring[i]!);
        const [bx, bz] = project(...ring[i + 1]!);
        all.push([ax, az, bx, bz]);
      }
    }
  }
  const national: Segment[] = [];
  for (const state of states) {
    for (const ring of state.rings) {
      for (let i = 0; i < ring.length - 1; i++) {
        if (count.get(key(ring[i]!, ring[i + 1]!)) === 1) {
          const [ax, az] = project(...ring[i]!);
          const [bx, bz] = project(...ring[i + 1]!);
          national.push([ax, az, bx, bz]);
        }
      }
    }
  }
  return { all, national };
}

function lines(list: Segment[], y: number): BufferGeometry {
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute(list.flatMap(([ax, az, bx, bz]) => [ax, y, az, bx, y, bz]), 3));
  return geometry;
}

/** Vertical light curtain along the national border: bright at the top edge, fading to nothing below. */
function wall(list: Segment[], depth: number): BufferGeometry {
  const positions: number[] = [];
  const colors: number[] = [];
  const top = [0.35, 0.9, 1];
  const bottom = [0, 0, 0];
  for (const [ax, az, bx, bz] of list) {
    positions.push(ax, 0, az, bx, 0, bz, bx, -depth, bz, ax, 0, az, bx, -depth, bz, ax, -depth, az);
    colors.push(...top, ...top, ...bottom, ...top, ...bottom, ...bottom);
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute(positions, 3));
  geometry.setAttribute("color", new Float32BufferAttribute(colors, 3));
  return geometry;
}

function fill(states: StateShape[]): BufferGeometry | null {
  const parts = states.flatMap((state) =>
    state.rings.map((ring) => {
      // Shape lives in XY; rotating -90° about X maps shape Y to scene -Z, so feed -z.
      const shape = new Shape(
        ring.map(([lon, lat]) => {
          const [x, z] = project(lon, lat);
          return new Vector2(x, -z);
        }),
      );
      return new ShapeGeometry(shape).rotateX(-Math.PI / 2);
    }),
  );
  return parts.length ? mergeGeometries(parts) : null;
}

function centroid(state: StateShape): [number, number] {
  const ring = state.rings.reduce((a, b) => (b.length > a.length ? b : a));
  let sx = 0;
  let sz = 0;
  for (const [lon, lat] of ring) {
    const [x, z] = project(lon, lat);
    sx += x;
    sz += z;
  }
  return [sx / ring.length, sz / ring.length];
}

const LABEL_HEIGHT = 0.03;

const HEAT_LOW = new Color("#1a4b85");
const HEAT_MID = new Color("#8a5bd6");
const HEAT_HIGH = new Color("#ff4f97");

function heatColor(t: number): Color {
  return t < 0.5 ? HEAT_LOW.clone().lerp(HEAT_MID, t * 2) : HEAT_MID.clone().lerp(HEAT_HIGH, (t - 0.5) * 2);
}

export function BrazilMap({ states, activeUfs, heat }: Props) {
  const heatFills = useMemo(
    () =>
      heat
        ? states.flatMap((s) => {
            const geometry = fill([s]);
            return geometry ? [{ uf: s.uf, geometry, color: heatColor(heat.get(s.uf) ?? 0), value: heat.get(s.uf) ?? 0 }] : [];
          })
        : [],
    [states, heat],
  );
  useEffect(() => () => heatFills.forEach(({ geometry }) => geometry.dispose()), [heatFills]);
  const geometry = useMemo(() => {
    const { all, national } = segments(states);
    return { borders: lines(all, 0.004), national: lines(national, 0.006), wall: wall(national, 0.6) };
  }, [states]);
  const activeFill = useMemo(() => fill(states.filter((s) => activeUfs.has(s.uf))), [states, activeUfs]);
  const idleFill = useMemo(() => fill(states.filter((s) => !activeUfs.has(s.uf))), [states, activeUfs]);
  const labels = useMemo(
    () =>
      states.map((s) => ({
        uf: s.uf,
        position: centroid(s),
        label: createLabel([
          { text: s.uf, color: activeUfs.has(s.uf) ? "#c9fbff" : "#7fb4dd", size: 30, weight: 600, mono: true },
        ]),
        active: activeUfs.has(s.uf),
      })),
    [states, activeUfs],
  );
  useEffect(() => () => labels.forEach(({ label }) => disposeLabel(label)), [labels]);

  return (
    <group>
      {heatFills.map(({ uf, geometry, color, value }) => (
        <mesh key={uf} geometry={geometry} position-y={0.002}>
          <meshBasicMaterial color={color} transparent opacity={0.55 + value * 0.35} depthWrite={false} />
        </mesh>
      ))}
      {!heat && idleFill && (
        <mesh geometry={idleFill}>
          <meshBasicMaterial color="#1a4b85" transparent opacity={0.5} depthWrite={false} />
        </mesh>
      )}
      {!heat && activeFill && (
        <mesh geometry={activeFill} position-y={0.001}>
          <meshBasicMaterial color="#1f6bb3" transparent opacity={0.6} depthWrite={false} />
        </mesh>
      )}
      <mesh geometry={geometry.wall}>
        <meshBasicMaterial vertexColors transparent opacity={0.55} blending={AdditiveBlending} depthWrite={false} side={DoubleSide} />
      </mesh>
      <lineSegments geometry={geometry.borders}>
        <lineBasicMaterial color="#7cecff" transparent opacity={0.55} blending={AdditiveBlending} depthWrite={false} />
      </lineSegments>
      <lineSegments geometry={geometry.national}>
        <lineBasicMaterial color="#b8fbff" transparent opacity={0.95} blending={AdditiveBlending} depthWrite={false} />
      </lineSegments>
      {labels.map(({ uf, label, active, position: [x, z] }) => (
        <sprite
          key={uf}
          material={label.material}
          position={[x, 0.3, z]}
          scale={[LABEL_HEIGHT * label.aspect, LABEL_HEIGHT, 1]}
          material-opacity={active ? 0.95 : 0.55}
          raycast={() => null}
        />
      ))}
    </group>
  );
}
