import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useRef } from "react";
import { Vector3 } from "three";

/** The part of drei's MapControls/OrbitControls this rig relies on. */
interface Controls {
  target: Vector3;
  update(): void;
  addEventListener(type: "start", listener: () => void): void;
  removeEventListener(type: "start", listener: () => void): void;
}

export interface CameraShot {
  /** Changes on every request, so the same shot can be replayed. */
  key: number;
  position: [number, number, number];
  target: [number, number, number];
  duration: number;
  /** Narrowest aspect at which the shot still fits; narrower screens back the camera away (default FRAMED_ASPECT). */
  framedAspect?: number;
}

interface Flight {
  fromPosition: Vector3;
  fromTarget: Vector3;
  toPosition: Vector3;
  toTarget: Vector3;
  duration: number;
  elapsed: number;
}

/** Shots are framed for a wide screen; on a narrower one (a phone held upright) the camera backs away along the same
 * line of sight until the country fits the width again. */
const FRAMED_ASPECT = 1.3;

const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

/** Animates the default camera controls towards the requested shot; any user drag cancels the flight. */
export function CameraRig({ shot }: { shot: CameraShot | null }) {
  const camera = useThree((state) => state.camera);
  const controls = useThree((state) => state.controls) as unknown as Controls | null;
  const flight = useRef<Flight | null>(null);

  useEffect(() => {
    if (!shot || !controls) return;
    const toTarget = new Vector3(...shot.target);
    const aspect = "aspect" in camera ? (camera.aspect as number) : FRAMED_ASPECT;
    const backAway = Math.max(1, (shot.framedAspect ?? FRAMED_ASPECT) / aspect);
    flight.current = {
      fromPosition: camera.position.clone(),
      fromTarget: controls.target.clone(),
      toPosition: new Vector3(...shot.position).sub(toTarget).multiplyScalar(backAway).add(toTarget),
      toTarget,
      duration: shot.duration,
      elapsed: 0,
    };
  }, [shot, controls, camera]);

  useEffect(() => {
    if (!controls) return;
    const cancel = () => {
      flight.current = null;
    };
    controls.addEventListener("start", cancel);
    return () => controls.removeEventListener("start", cancel);
  }, [controls]);

  useFrame((_, delta) => {
    const active = flight.current;
    if (!active || !controls) return;
    active.elapsed = Math.min(active.elapsed + delta, active.duration);
    const t = ease(active.elapsed / active.duration);
    camera.position.lerpVectors(active.fromPosition, active.toPosition, t);
    controls.target.lerpVectors(active.fromTarget, active.toTarget, t);
    controls.update();
    if (active.elapsed >= active.duration) flight.current = null;
  });

  return null;
}
