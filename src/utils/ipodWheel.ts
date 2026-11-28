/** Geometry helpers for the iPod Click Wheel (DESIGN.md §5.1b). */

/** Pointer angle around a center point, in degrees [0, 360). */
export function angleFromCenter(x: number, y: number, cx: number, cy: number): number {
  const deg = (Math.atan2(y - cy, x - cx) * 180) / Math.PI
  return (deg + 360) % 360
}

/** Smallest signed delta between two angles, in (-180, 180]. */
export function deltaAngle(prev: number, next: number): number {
  let d = (next - prev) % 360
  if (d > 180) d -= 360
  if (d < -180) d += 360
  return d
}

/** One full clockwise revolution sweeps the whole volume range. */
export function volumeFromDrag(startVolume: number, totalDeltaDegrees: number): number {
  return Math.max(0, Math.min(1, startVolume + totalDeltaDegrees / 360))
}
