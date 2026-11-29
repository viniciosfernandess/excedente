import { useFrame } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import { Group, PlaneGeometry } from "three";
import { energy, percent } from "../../shared/format";
import { project } from "../lib/geo";
import { SOURCE_COLOR } from "../lib/palette";
import type { Conjunto, Plant } from "../../shared/ons";
import { groundTorus } from "./geometries";
import { createHoloMaterial } from "./holoMaterial";
import { createLabel, disposeLabel } from "./labels";
import { PlantModel } from "./PlantModel";
import { createPulseMaterial } from "./pulseMaterial";

const LABEL_HEIGHT = 0.055;

export interface ConjuntoLayout {
  center: [number, number];
  /** Radius (scene units) that encloses every plant of the pátio in the close-up. */
  radius: number;
  models: { plant: Plant; x: number; z: number; scale: number }[];
}

const MODEL_SCALE = { wind: 0.34, solar: 0.2 } as const;
/** Desired distance between neighbouring close-up models (scene units). */
const SPACING = { wind: 0.5, solar: 0.55 } as const;

/**
 * Plants of one pátio sit a few hundred metres apart, far closer than a readable model.
 * The close-up keeps their real arrangement but spreads them out from the pátio center
 * until neighbours stop overlapping; plants that share a coordinate are fanned in a ring.
 */
export function layoutConjunto(conjunto: Conjunto, plants: Plant[]): ConjuntoLayout {
  const [cx, cz] = project(conjunto.lon, conjunto.lat);
  const points = plants.map((plant) => {
    const [x, z] = project(plant.lon, plant.lat);
    return { plant, x: x - cx, z: z - cz };
  });

  let nearest = Infinity;
  for (let i = 0; i < points.length; i++) {
    for (let j = i + 1; j < points.length; j++) {
      const d = Math.hypot(points[i]!.x - points[j]!.x, points[i]!.z - points[j]!.z);
      if (d > 1e-4) nearest = Math.min(nearest, d);
    }
  }
  const source = conjunto.source;
  // Large pátios would sprawl across the map: cap the close-up radius, growing with the plant count.
  const rawRadius = Math.max(1e-4, ...points.map((p) => Math.hypot(p.x, p.z)));
  const maxRadius = 1.2 + 0.35 * Math.sqrt(points.length);
  const spread = Number.isFinite(nearest)
    ? Math.max(1, Math.min(SPACING[source] / nearest, maxRadius / rawRadius))
    : 1;

  // Fan out plants that share the exact same coordinate.
  const seen = new Map<string, number>();
  const models = points.map(({ plant, x, z }) => {
    const key = `${x.toFixed(4)},${z.toFixed(4)}`;
    const n = seen.get(key) ?? 0;
    seen.set(key, n + 1);
    const angle = n * 2.4;
    const offset = n === 0 ? 0 : SPACING[source] * 0.6;
    return {
      plant,
      x: cx + x * spread + Math.cos(angle) * offset,
      z: cz + z * spread + Math.sin(angle) * offset,
      scale: MODEL_SCALE[plant.source],
    };
  });
  const radius = Math.max(0.5, ...models.map((m) => Math.hypot(m.x - cx, m.z - cz))) + 0.35;
  return { center: [cx, cz], radius, models };
}

interface Props {
  conjunto: Conjunto;
  layout: ConjuntoLayout;
  colors: Map<string, string>;
}

/** Close-up of a selected pátio: a hologram boundary and a detailed model for each of its plants. */
export function ConjuntoFocus({ conjunto, layout, colors }: Props) {
  const ringsRef = useRef<Group>(null);
  const potential = conjunto.generatedMwh + conjunto.curtailedMwh;
  const accent = SOURCE_COLOR[conjunto.source];

  const label = useMemo(
    () =>
      createLabel(
        [
          { text: conjunto.name, color: "#ffffff", size: 34, weight: 600 },
          {
            text: `${energy(conjunto.curtailedMwh)} cortados · ${percent(potential ? conjunto.curtailedMwh / potential : 0, 0)}`,
            color: "#ffd0e2",
            size: 26,
            mono: true,
          },
          { text: `${layout.models.length} usinas · oficial ONS`, color: "#bdf6ff", size: 20 },
        ],
        { panel: true },
      ),
    [conjunto, potential, layout.models.length],
  );
  useEffect(() => () => disposeLabel(label), [label]);

  const parts = useMemo(
    () => ({
      disc: new PlaneGeometry(2, 2).rotateX(-Math.PI / 2),
      rim: groundTorus(1, 0.004),
      rimOuter: groundTorus(1.06, 0.002),
      fill: createPulseMaterial(accent, 0.12),
      ring: createHoloMaterial({ color: accent }),
    }),
    [accent],
  );

  useFrame((_, delta) => {
    if (ringsRef.current) ringsRef.current.rotation.y += delta * 0.15;
  });

  const [cx, cz] = layout.center;
  const tallest = conjunto.source === "wind" ? MODEL_SCALE.wind * 1.6 : 0.4;

  return (
    <group>
      <group position={[cx, 0, cz]}>
        <mesh geometry={parts.disc} material={parts.fill} scale={layout.radius} position-y={0.01} />
        <group ref={ringsRef} scale={layout.radius} position-y={0.02}>
          <mesh geometry={parts.rim} material={parts.ring} />
          <mesh geometry={parts.rimOuter} material={parts.ring} />
        </group>
        <sprite material={label.material} position-y={tallest + 0.35} scale={[LABEL_HEIGHT * label.aspect, LABEL_HEIGHT, 1]} renderOrder={10} />
      </group>
      {layout.models.map(({ plant, x, z, scale }, i) => (
        <group key={plant.id} position={[x, 0, z]} scale={scale}>
          <PlantModel
            source={plant.source}
            color={colors.get(plant.id) ?? SOURCE_COLOR[plant.source]}
            speed={0.8 + 3 * (plant.capacityFactor ?? 0.3)}
            phase={i * 1.7}
          />
        </group>
      ))}
    </group>
  );
}
