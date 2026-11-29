import { useFrame } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import { ConeGeometry, Group, PlaneGeometry } from "three";
import { energy, percent } from "../../shared/format";
import { project } from "../lib/geo";
import { SOURCE_COLOR } from "../lib/palette";
import type { Plant } from "../../shared/ons";
import { groundTorus } from "./geometries";
import { createHoloMaterial } from "./holoMaterial";
import { createLabel, disposeLabel } from "./labels";
import { PlantModel } from "./PlantModel";
import { createPulseMaterial } from "./pulseMaterial";

/** Scale of the close-up model and the height of its floating label, per source. */
export const FOCUS_FRAME = {
  wind: { scale: 1.5, labelY: 2.55, center: 1.05 },
  solar: { scale: 0.75, labelY: 0.95, center: 0.2 },
} as const;

const LABEL_HEIGHT = 0.055;

interface Props {
  plant: Plant;
  /** Color of the projector glow, matching the plant's curtailment level. */
  accent: string;
}

/** Large hologram of the selected plant standing on a projector at its real location. */
export function FocusModel({ plant, accent }: Props) {
  const [x, z] = project(plant.lon, plant.lat);
  const frame = FOCUS_FRAME[plant.source];
  const color = SOURCE_COLOR[plant.source];
  const ringsRef = useRef<Group>(null);
  const modelRef = useRef<Group>(null);
  const growth = useRef(0);

  const potential = plant.generatedMwh + plant.curtailedMwh;
  const label = useMemo(
    () =>
      createLabel(
        [
          { text: `${percent(potential ? plant.curtailedMwh / potential : 0, 0)} desperdiçado`, color: "#ffd0e2", size: 40, weight: 600 },
          { text: `${energy(plant.curtailedMwh)} jogados fora em 2026`, color: "#bdf6ff", size: 24, mono: true },
        ],
        { panel: true },
      ),
    [plant, potential],
  );
  useEffect(() => () => disposeLabel(label), [label]);

  const parts = useMemo(
    () => ({
      disc: new PlaneGeometry(2, 2).rotateX(-Math.PI / 2),
      inner: groundTorus(0.62, 0.008),
      outer: groundTorus(0.78, 0.004),
      cone: new ConeGeometry(0.7, 0.9, 48, 1, true).rotateX(Math.PI).translate(0, 0.45, 0),
      pulse: createPulseMaterial(accent, 0.7),
      ring: createHoloMaterial({ color: accent, opacity: 1 }),
      ringSoft: createHoloMaterial({ color, opacity: 0.7 }),
      beam: createHoloMaterial({ color: "#9ff7ff", opacity: 0.07, scanDensity: 30 }),
    }),
    [accent, color],
  );

  const spin = 0.8 + 3 * (plant.capacityFactor ?? 0.3);

  useFrame(({ clock }, delta) => {
    if (ringsRef.current) ringsRef.current.rotation.y += delta * 0.5;
    if (modelRef.current) {
      // Materialize: scale up from the projector during the first second.
      growth.current = Math.min(1, growth.current + delta * 1.6);
      const eased = 1 - (1 - growth.current) ** 3;
      modelRef.current.scale.set(frame.scale, frame.scale * eased, frame.scale);
      modelRef.current.position.y = 0.03 + Math.sin(clock.elapsedTime * 1.2) * 0.01;
    }
  });

  return (
    <group position={[x, 0, z]}>
      <mesh geometry={parts.disc} material={parts.pulse} position-y={0.015} scale={0.9} />
      <group ref={ringsRef} position-y={0.02}>
        <mesh geometry={parts.inner} material={parts.ring} />
        <mesh geometry={parts.outer} material={parts.ringSoft} rotation-y={Math.PI / 3} />
      </group>
      <mesh geometry={parts.cone} material={parts.beam} />
      <group ref={modelRef}>
        <PlantModel source={plant.source} color={color} speed={spin} />
      </group>
      <sprite material={label.material} position-y={frame.labelY} scale={[LABEL_HEIGHT * label.aspect, LABEL_HEIGHT, 1]} renderOrder={10} />
    </group>
  );
}
