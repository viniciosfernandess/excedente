/**
 * Bridge from the 3D scene to DOM overlays: lets the guided reading point arrows at places on
 * the map. Set every frame by <ProjectorBridge /> inside the canvas.
 */
export const screenProjector: {
  project: ((lon: number, lat: number, height: number) => [x: number, y: number] | null) | null;
} = { project: null };
