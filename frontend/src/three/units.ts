/**
 * Layout document (cm, origin top-left, +y down, degrees clockwise) → three.js world
 * (metres, X right, Y up, Z = document y). See docs/architecture/01-architecture-overview.md D7.
 */
export const CM_PER_METRE = 100;

export function cmToWorld(cm: number): number {
  return cm / CM_PER_METRE;
}

/** Centre of an unrotated document box in world X/Z. */
export function boxCentre(x: number, y: number, width: number, height: number): [number, number] {
  return [cmToWorld(x + width / 2), cmToWorld(y + height / 2)];
}

/**
 * Clockwise degrees in the document (viewed from above with +y pointing down the screen) become a
 * rotation about world +Y. Seen from above, a clockwise turn moves +X towards +Z, which is a
 * negative angle about +Y.
 */
export function docRotationToY(degrees: number): number {
  return (-degrees * Math.PI) / 180;
}

/** Rotate a local (dx, dz) offset by the document rotation, giving the world offset. */
export function rotateOffset(dx: number, dz: number, degrees: number): [number, number] {
  const a = (degrees * Math.PI) / 180;
  const cos = Math.cos(a);
  const sin = Math.sin(a);
  return [dx * cos - dz * sin, dx * sin + dz * cos];
}
