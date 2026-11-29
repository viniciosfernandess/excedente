import { useFrame } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import { EdgesGeometry, Group } from "three";
import type { Source } from "../../shared/ons";
import { createEdgeMaterial, createHoloMaterial } from "./holoMaterial";
import { inverterSkid, trackerRow, TURBINE_HUB_Y, TURBINE_HUB_Z, turbineBody, turbineRotor } from "./geometries";

/** Detailed hologram geometry, built once and shared by every close-up model. */
const shared = (() => {
  const body = turbineBody(20);
  const rotor = turbineRotor(20);
  const row = trackerRow();
  const skid = inverterSkid();
  return {
    body,
    rotor,
    bodyEdges: new EdgesGeometry(body, 30),
    rotorEdges: new EdgesGeometry(rotor, 30),
    row,
    rowEdges: new EdgesGeometry(row.modules),
    skid,
    skidEdges: new EdgesGeometry(skid),
  };
})();

const ROWS = [-0.75, -0.25, 0.25, 0.75];
const TRACKER_HEIGHT = 0.24;

interface Props {
  source: Source;
  color: string;
  /** Rotor speed (rad/s) for wind; tracker sway speed for solar. */
  speed: number;
  /** Seconds of offset so neighbouring models do not move in lockstep. */
  phase?: number;
  opacity?: number;
}

/**
 * Close-up hologram of a plant at unit scale: a tapered turbine with a spinning rotor, or a block of
 * single-axis solar trackers that tilt slowly to follow the sun, with an inverter skid.
 */
export function PlantModel({ source, color, speed, phase = 0, opacity = 1 }: Props) {
  const rotorRef = useRef<Group>(null);
  const trackersRef = useRef<Group[]>([]);
  const materials = useMemo(
    () => ({
      surface: createHoloMaterial({ color, opacity, scanDensity: 70 }),
      edges: createEdgeMaterial(color, 0.75 * opacity),
      cells: createEdgeMaterial(color, 0.35 * opacity),
    }),
    [color, opacity],
  );
  useEffect(
    () => () => {
      materials.surface.dispose();
      materials.edges.dispose();
      materials.cells.dispose();
    },
    [materials],
  );

  useFrame(({ clock }, delta) => {
    if (rotorRef.current) rotorRef.current.rotation.z += delta * speed;
    const tilt = Math.sin((clock.elapsedTime + phase) * 0.35 * speed) * 0.55;
    for (const tracker of trackersRef.current) tracker.rotation.x = tilt;
  });

  if (source === "wind") {
    return (
      <group>
        <mesh geometry={shared.body} material={materials.surface} />
        <lineSegments geometry={shared.bodyEdges} material={materials.edges} />
        <group ref={rotorRef} position={[0, TURBINE_HUB_Y, TURBINE_HUB_Z]} rotation-z={phase}>
          <mesh geometry={shared.rotor} material={materials.surface} />
          <lineSegments geometry={shared.rotorEdges} material={materials.edges} />
        </group>
      </group>
    );
  }

  return (
    <group>
      {ROWS.map((z, i) => (
        <group key={z} position={[0, TRACKER_HEIGHT, z]}>
          <mesh geometry={shared.row.frame} material={materials.surface} />
          <group
            ref={(node) => {
              if (node) trackersRef.current[i] = node;
            }}
          >
            <mesh geometry={shared.row.modules} material={materials.surface} />
            <lineSegments geometry={shared.rowEdges} material={materials.edges} />
            <lineSegments geometry={shared.row.cells} material={materials.cells} />
          </group>
        </group>
      ))}
      <group position={[1.0, 0, 0]}>
        <mesh geometry={shared.skid} material={materials.surface} />
        <lineSegments geometry={shared.skidEdges} material={materials.edges} />
      </group>
    </group>
  );
}
