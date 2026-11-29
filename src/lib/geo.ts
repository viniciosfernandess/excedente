/** Equirectangular projection of lon/lat (degrees) onto the scene's XZ plane, 1 unit ≈ 1 degree. */
const LON0 = -52;
const LAT0 = -14;
const LON_SCALE = Math.cos((LAT0 * Math.PI) / 180);

export function project(lon: number, lat: number): [x: number, z: number] {
  return [(lon - LON0) * LON_SCALE, -(lat - LAT0)];
}
