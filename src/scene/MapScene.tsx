import { Grid, MapControls, Sparkles } from "@react-three/drei";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { Bloom, EffectComposer, Vignette } from "@react-three/postprocessing";
import { type ReactNode, useEffect, useMemo } from "react";
import { CanvasTexture, type Color, SRGBColorSpace, Vector3 } from "three";
import { project } from "../lib/geo";
import type { Conjunto, Plant, Region, StateShape, Totals } from "../types";
import { BrazilMap } from "./BrazilMap";
import { CameraRig, type CameraShot } from "./CameraRig";
import { ConjuntoFocus, type ConjuntoLayout } from "./ConjuntoFocus";
import { ConjuntoMarkers } from "./ConjuntoMarkers";
import { FocusModel } from "./FocusModel";
import { holoTime } from "./holoMaterial";
import { PlantField } from "./PlantField";
import { screenProjector } from "./projector";
import { RegionLabels } from "./RegionLabels";

export const INITIAL_CAMERA: [number, number, number] = [0, 72, 0.01];
const FOG = "#123462";

export interface Hover {
  kind: "plant" | "conjunto";
  id: string;
  /** Pointer position in viewport pixels. */
  x: number;
  y: number;
}

export interface SelectedConjunto {
  conjunto: Conjunto;
  layout: ConjuntoLayout;
  /** Hologram color per member plant id. */
  colors: Map<string, string>;
}

export interface MapSceneProps {
  states: StateShape[];
  plants: Plant[];
  plantVisible: boolean[];
  plantColors: Color[];
  conjuntos: Conjunto[];
  conjuntoVisible: boolean[];
  conjuntoColors: Color[];
  conjuntoCurtailed: number[];
  activeUfs: Set<string>;
  selectedPlant: Plant | null;
  selectedConjunto: SelectedConjunto | null;
  selectedAccent: string;
  /** Per-state intensity (0–1) that tints the map, or null for the neutral map. */
  heat: Map<string, number> | null;
  /** Totals per submarket to float over the map, or null to hide them. */
  regionTotals: Record<Region, Totals> | null;
  shot: CameraShot | null;
  onHover: (hover: Hover | null) => void;
  onSelectPlant: (id: string) => void;
  onSelectConjunto: (id: string) => void;
  onClearSelection: () => void;
  /** Extra scene content for later stages (stage 03 clients and flows). */
  children?: ReactNode;
}

/** Publishes a lon/lat → screen pixel projection for DOM overlays (guided reading arrows). */
function ProjectorBridge() {
  const camera = useThree((state) => state.camera);
  const size = useThree((state) => state.size);
  useEffect(() => {
    const point = new Vector3();
    screenProjector.project = (lon, lat, height) => {
      const [x, z] = project(lon, lat);
      point.set(x, height, z).project(camera);
      if (point.z > 1) return null;
      return [size.left + ((point.x + 1) / 2) * size.width, size.top + ((1 - point.y) / 2) * size.height];
    };
    return () => {
      screenProjector.project = null;
    };
  }, [camera, size]);
  return null;
}

function HoloClock() {
  useFrame((_, delta) => {
    holoTime.value += delta;
  });
  return null;
}

/** Deep-blue radial backdrop: brighter in the middle, so the hologram reads as light, not as a black void. */
function Backdrop() {
  const scene = useThree((state) => state.scene);
  const texture = useMemo(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 1024;
    canvas.height = 1024;
    const context = canvas.getContext("2d");
    if (context) {
      const gradient = context.createRadialGradient(512, 440, 40, 512, 512, 760);
      gradient.addColorStop(0, "#2a6db0");
      gradient.addColorStop(0.35, "#174a86");
      gradient.addColorStop(0.75, "#0d2c58");
      gradient.addColorStop(1, "#081d3d");
      context.fillStyle = gradient;
      context.fillRect(0, 0, 1024, 1024);
    }
    const map = new CanvasTexture(canvas);
    map.colorSpace = SRGBColorSpace;
    return map;
  }, []);
  useEffect(() => {
    scene.background = texture;
    return () => {
      scene.background = null;
      texture.dispose();
    };
  }, [scene, texture]);
  return null;
}

export function MapScene({
  states,
  plants,
  plantVisible,
  plantColors,
  conjuntos,
  conjuntoVisible,
  conjuntoColors,
  conjuntoCurtailed,
  activeUfs,
  selectedPlant,
  selectedConjunto,
  selectedAccent,
  heat,
  regionTotals,
  shot,
  onHover,
  onSelectPlant,
  onSelectConjunto,
  onClearSelection,
  children,
}: MapSceneProps) {
  const focusIds = useMemo(() => {
    if (selectedPlant) return new Set([selectedPlant.id]);
    if (selectedConjunto) return new Set(selectedConjunto.layout.models.map((m) => m.plant.id));
    return new Set<string>();
  }, [selectedPlant, selectedConjunto]);
  const focused = selectedPlant !== null || selectedConjunto !== null;
  const clearZone = useMemo(() => {
    if (selectedConjunto) {
      const [x, z] = selectedConjunto.layout.center;
      return { x, z, radius: selectedConjunto.layout.radius };
    }
    if (selectedPlant) {
      const [x, z] = project(selectedPlant.lon, selectedPlant.lat);
      return { x, z, radius: selectedPlant.source === "wind" ? 0.9 : 1 };
    }
    return null;
  }, [selectedPlant, selectedConjunto]);

  return (
    <Canvas
      className="scene"
      camera={{ position: INITIAL_CAMERA, fov: 42, near: 0.02, far: 400 }}
      dpr={[1, 2]}
      gl={{ antialias: true }}
      onPointerMissed={(event) => {
        if (event.type === "click") onClearSelection();
      }}
    >
      <Backdrop />
      <fog attach="fog" args={[FOG, 70, 170]} />
      <HoloClock />
      <ProjectorBridge />
      <Sparkles count={260} scale={[70, 10, 70]} position={[0, 4, 0]} size={2.2} speed={0.25} opacity={0.5} color="#9fe9ff" />
      <Grid
        position={[0, -0.62, 0]}
        args={[200, 200]}
        cellSize={1}
        cellThickness={0.6}
        cellColor="#2a6fb0"
        sectionSize={5}
        sectionThickness={1.1}
        sectionColor="#4fb4ff"
        fadeDistance={95}
        fadeStrength={1.2}
        infiniteGrid
      />
      <BrazilMap states={states} activeUfs={activeUfs} heat={heat} />
      {regionTotals && <RegionLabels totals={regionTotals} />}
      <ConjuntoMarkers
        conjuntos={conjuntos}
        curtailed={conjuntoCurtailed}
        visible={conjuntoVisible}
        colors={conjuntoColors}
        selectedId={selectedConjunto?.conjunto.id ?? null}
        dimmed={focused}
        onHover={(id, x, y) => onHover(id ? { kind: "conjunto", id, x, y } : null)}
        onSelect={onSelectConjunto}
      />
      <PlantField
        plants={plants}
        visible={plantVisible}
        colors={plantColors}
        focusIds={focusIds}
        dimOthers={focused}
        clearZone={clearZone}
        onHover={(id, x, y) => onHover(id ? { kind: "plant", id, x, y } : null)}
        onSelect={onSelectPlant}
      />
      {selectedPlant && <FocusModel key={selectedPlant.id} plant={selectedPlant} accent={selectedAccent} />}
      {selectedConjunto && (
        <ConjuntoFocus
          key={selectedConjunto.conjunto.id}
          conjunto={selectedConjunto.conjunto}
          layout={selectedConjunto.layout}
          colors={selectedConjunto.colors}
        />
      )}
      {children}
      <MapControls makeDefault enableDamping dampingFactor={0.08} minDistance={0.6} maxDistance={110} maxPolarAngle={1.38} screenSpacePanning={false} />
      <CameraRig shot={shot} />
      <EffectComposer>
        <Bloom mipmapBlur intensity={0.7} luminanceThreshold={0.42} luminanceSmoothing={0.3} radius={0.65} />
        <Vignette offset={0.35} darkness={0.45} />
      </EffectComposer>
    </Canvas>
  );
}
