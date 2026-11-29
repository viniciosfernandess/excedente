import { type ThreeEvent, useFrame } from "@react-three/fiber";
import { useLayoutEffect, useMemo, useRef } from "react";
import { Color, InstancedMesh, Object3D, PlaneGeometry } from "three";
import { project } from "../lib/geo";
import type { Conjunto } from "../../shared/ons";
import { createPulseMaterial } from "./pulseMaterial";

/** Marker radius (scene units) for the smallest and the largest curtailment in the current filter. */
const MIN_RADIUS = 0.08;
const MAX_RADIUS = 0.62;
const CLICK_TOLERANCE_PX = 5;

interface Props {
  conjuntos: Conjunto[];
  /** Official curtailment (MWh) per conjunto in the selected period. */
  curtailed: number[];
  visible: boolean[];
  colors: Color[];
  selectedId: string | null;
  /** Something is in focus: markers fade out. */
  dimmed: boolean;
  onHover: (id: string | null, x: number, y: number) => void;
  onSelect: (id: string) => void;
}

const dummy = new Object3D();

/** Each pátio is a glowing disc on the ground; its area is proportional to the official curtailment. */
export function ConjuntoMarkers({ conjuntos, curtailed, visible, colors, selectedId, dimmed, onHover, onSelect }: Props) {
  const ref = useRef<InstancedMesh>(null);
  const geometry = useMemo(() => new PlaneGeometry(2, 2).rotateX(-Math.PI / 2), []);
  const material = useMemo(() => createPulseMaterial(), []);

  useFrame(() => {
    const target = dimmed ? 0 : 1;
    const uniform = material.uniforms.uOpacity!;
    uniform.value += (target - uniform.value) * 0.1;
  });

  useLayoutEffect(() => {
    const mesh = ref.current;
    if (!mesh) return;
    const max = Math.max(1, ...curtailed.filter((_, i) => visible[i]));
    conjuntos.forEach((conjunto, i) => {
      const [x, z] = project(conjunto.lon, conjunto.lat);
      const radius = MIN_RADIUS + (MAX_RADIUS - MIN_RADIUS) * Math.sqrt(curtailed[i]! / max);
      const hidden = !visible[i] || conjunto.id === selectedId;
      dummy.position.set(x, 0.012 + i * 0.00005, z);
      dummy.scale.setScalar(hidden ? 0 : radius);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
      mesh.setColorAt(i, colors[i]!);
    });
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.computeBoundingSphere();
  }, [conjuntos, curtailed, visible, colors, selectedId]);

  const idAt = (event: ThreeEvent<PointerEvent | MouseEvent>): string | null =>
    event.instanceId === undefined ? null : (conjuntos[event.instanceId]?.id ?? null);

  return (
    <instancedMesh
      ref={ref}
      args={[geometry, material, conjuntos.length]}
      frustumCulled={false}
      renderOrder={1}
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
  );
}
