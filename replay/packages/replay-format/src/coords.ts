/** Radar calibration from the map's overview file. */
export interface MapCalibration {
  /** World X of the radar image's left edge. */
  posX: number;
  /** World Y of the radar image's top edge. */
  posY: number;
  /** World units per radar pixel at 1024 px. */
  scale: number;
  /** For multi-level maps: players with z below this are drawn on the lower radar. */
  lowerBelowZ?: number;
}

export const RADAR_SIZE = 1024;

/** World position to pixel position on a 1024 px radar image. */
export function worldToRadar(cal: MapCalibration, x: number, y: number): [number, number] {
  return [(x - cal.posX) / cal.scale, (cal.posY - y) / cal.scale];
}

export function isLowerLevel(cal: MapCalibration, z: number): boolean {
  return cal.lowerBelowZ !== undefined && z < cal.lowerBelowZ;
}
