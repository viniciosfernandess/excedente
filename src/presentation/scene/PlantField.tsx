import { useFrame, type ThreeEvent } from "@react-three/fiber";
import { useLayoutEffect, useMemo, useRef } from "react";
import {
  AdditiveBlending,
  BufferGeometry,
  Color,
  Float32BufferAttribute,
  InstancedMesh,
  MeshBasicMaterial,
  Object3D,
  SphereGeometry,
} from "three";
import { project } from "../lib/geo";
import type { Plant } from "../../shared/ons";
import { createHoloMaterial } from "./holoMaterial";
import { solarTable, TURBINE_HUB_Y, TURBINE_HUB_Z, turbineBody, turbineRotor } from "./geometries";

const TURBINE_SIZE = 0.24;
const SOLAR_SIZE = 0.2;
/** Brightness kept by plants outside the focused pátio/plant. */
const DIM = 0.1;
const PICK_RADIUS = 0.11;
const CLICK_TOLERANCE_PX = 5;

interface Props {
  plants: Plant[];
  visible: boolean[];
  colors: Color[];
  /** Plants drawn elsewhere as detailed close-up models: their minis are hidden. */
  focusIds: Set<string>;
  /** Something is in focus: every other plant fades back. */
  dimOthers: boolean;
  /** Area kept clear around a close-up, so neighbouring minis do not clutter it. */
  clearZone: { x: number; z: number; radius: number } | null;
  onHover: (id: string | null, x: number, y: number) => void;
  onSelect: (id: string) => void;
}

const dummy = new Object3D();
const black = new Color(0, 0, 0);

export function PlantField({ plants, visible, colors, focusIds, dimOthers, clearZone, onHover, onSelect }: Props) {
  const positions = useMemo(() => plants.map((p) => project(p.lon, p.lat)), [plants]);
  const windIndexes = useMemo(() => plants.flatMap((p, i) => (p.source === "wind" ? [i] : [])), [plants]);
  const solarIndexes = useMemo(() => plants.flatMap((p, i) => (p.source === "solar" ? [i] : [])), [plants]);
  // Each wind plant gets its own rotor phase and speed so the field does not spin in lockstep.
  const rotorPhase = useMemo(() => plants.map((_, i) => (i * 2.399) % (Math.PI * 2)), [plants]);
  const rotorSpeed = useMemo(() => plants.map((p) => 0.6 + 2.4 * (p.capacityFactor ?? 0.3)), [plants]);

  const geometries = useMemo(
    () => ({ body: turbineBody(6), rotor: turbineRotor(5), solar: solarTable(), pick: new SphereGeometry(1, 8, 6) }),
    [],
  );
  const materials = useMemo(
    () => ({
      holo: createHoloMaterial({ scanDensity: 160 }),
      pick: new MeshBasicMaterial({ colorWrite: false, depthWrite: false }),
    }),
    [],
  );

  const bodyRef = useRef<InstancedMesh>(null);
  const rotorRef = useRef<InstancedMesh>(null);
  const solarRef = useRef<InstancedMesh>(null);
  const pickRef = useRef<InstancedMesh>(null);

  const dots = useMemo(() => {
    const geometry = new BufferGeometry();
    geometry.setAttribute(
      "position",
      new Float32BufferAttribute(positions.flatMap(([x, z]) => [x, 0.02, z]), 3),
    );
    geometry.setAttribute("color", new Float32BufferAttribute(new Float32Array(plants.length * 3), 3));
    return geometry;
  }, [positions, plants.length]);

  /** 0 hides a mini (filtered out, or replaced by a close-up model). */
  const shown = useMemo(
    () =>
      plants.map((p, i) => {
        if (!visible[i] || focusIds.has(p.id)) return false;
        if (!clearZone) return true;
        const [x, z] = positions[i]!;
        return Math.hypot(x - clearZone.x, z - clearZone.z) > clearZone.radius;
      }),
    [plants, positions, visible, focusIds, clearZone],
  );
  const tints = useMemo(
    () => colors.map((color) => (dimOthers ? color.clone().multiplyScalar(DIM) : color)),
    [colors, dimOthers],
  );

  useLayoutEffect(() => {
    const body = bodyRef.current;
    const rotor = rotorRef.current;
    const solar = solarRef.current;
    const pick = pickRef.current;
    if (!body || !rotor || !solar || !pick) return;

    const place = (mesh: InstancedMesh, slot: number, index: number, size: number) => {
      const [x, z] = positions[index]!;
      dummy.position.set(x, 0, z);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.setScalar(shown[index] ? size : 0);
      dummy.updateMatrix();
      mesh.setMatrixAt(slot, dummy.matrix);
      mesh.setColorAt(slot, tints[index]!);
    };

    windIndexes.forEach((index, slot) => {
      place(body, slot, index, TURBINE_SIZE);
      rotor.setColorAt(slot, tints[index]!);
    });
    solarIndexes.forEach((index, slot) => place(solar, slot, index, SOLAR_SIZE));

    plants.forEach((_, index) => {
      const [x, z] = positions[index]!;
      dummy.position.set(x, 0.08, z);
      dummy.scale.setScalar(visible[index] ? PICK_RADIUS : 0);
      dummy.updateMatrix();
      pick.setMatrixAt(index, dummy.matrix);
    });

    const dotColors = dots.getAttribute("color") as Float32BufferAttribute;
    plants.forEach((_, index) => {
      const color = shown[index] ? tints[index]! : black;
      dotColors.setXYZ(index, color.r, color.g, color.b);
    });
    dotColors.needsUpdate = true;

    for (const mesh of [body, rotor, solar, pick]) {
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      mesh.computeBoundingSphere();
    }
  }, [plants, positions, visible, shown, tints, windIndexes, solarIndexes, dots]);

  useFrame(({ clock }) => {
    const rotor = rotorRef.current;
    if (!rotor) return;
    const t = clock.elapsedTime;
    windIndexes.forEach((index, slot) => {
      const [x, z] = positions[index]!;
      const size = shown[index] ? TURBINE_SIZE : 0;
      dummy.position.set(x, TURBINE_HUB_Y * size, z + TURBINE_HUB_Z * size);
      dummy.rotation.set(0, 0, rotorPhase[index]! + t * rotorSpeed[index]!);
      dummy.scale.setScalar(size);
      dummy.updateMatrix();
      rotor.setMatrixAt(slot, dummy.matrix);
    });
    rotor.instanceMatrix.needsUpdate = true;
  });

  const idAt = (event: ThreeEvent<PointerEvent | MouseEvent>): string | null =>
    event.instanceId === undefined ? null : (plants[event.instanceId]?.id ?? null);

  return (
    <group>
      <instancedMesh ref={bodyRef} args={[geometries.body, materials.holo, windIndexes.length]} frustumCulled={false} />
      <instancedMesh ref={rotorRef} args={[geometries.rotor, materials.holo, windIndexes.length]} frustumCulled={false} />
      <instancedMesh ref={solarRef} args={[geometries.solar, materials.holo, solarIndexes.length]} frustumCulled={false} />
      <points geometry={dots}>
        <pointsMaterial size={3.5} sizeAttenuation={false} vertexColors transparent blending={AdditiveBlending} depthWrite={false} />
      </points>
      <instancedMesh
        ref={pickRef}
        args={[geometries.pick, materials.pick, plants.length]}
        onPointerMove={(event) => {
          event.stopPropagation();
          onHover(idAt(event), event.clientX, event.clientY);
        }}
        onPointerOut={() => onHover(null, 0, 0)}
        onClick={(event) => {
          event.stopPropagation();
          const id = idAt(event);
          if (id && event.delta < CLICK_TOLERANCE_PX) onSelect(id);
        }}
      />
    </group>
  );
}
