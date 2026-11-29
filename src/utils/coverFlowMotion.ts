/** Continuous-motion model for the Cover Flow (the geometry — 54°
 *  side angle, 59% step, Z recession — lives in CoverFlow.vue; this
 *  module is only about how the float position moves). */

/** Wheel pixels that move the flow by one album. */
export const WHEEL_PX_PER_ALBUM = 150

/** Drag pixels that move the flow by one album (matches the visual
 *  step: covers sit 59% of their ~330px width apart). */
export const DRAG_PX_PER_ALBUM = 195

export function clampPosition(value: number, albumCount: number): number {
  if (albumCount <= 0) return 0
  return Math.max(0, Math.min(albumCount - 1, value))
}

/** Accumulate a wheel delta into a target position. deltaMode 1 is
 *  lines (Firefox), 2 is pages — normalize both to pixels first. */
export function wheelToTarget(
  target: number,
  delta: number,
  deltaMode: number,
  albumCount: number,
): number {
  const px = deltaMode === 1 ? delta * 33 : deltaMode === 2 ? delta * 400 : delta
  return clampPosition(target + px / WHEEL_PX_PER_ALBUM, albumCount)
}

/** Where a flick lands: project the release velocity ahead a short
 *  horizon, then snap to the nearest album. */
export function momentumTarget(
  position: number,
  velocityPerMs: number,
  albumCount: number,
): number {
  const projected = position + velocityPerMs * 160
  return clampPosition(Math.round(projected), albumCount)
}

/** Exponential approach for one animation frame; lands exactly when
 *  close enough that further movement is invisible. */
export function approach(current: number, target: number, dtMs: number): number {
  const next = current + (target - current) * (1 - Math.exp(-dtMs / 85))
  return Math.abs(target - next) < 0.0015 ? target : next
}

/** Side-cover rotation for a fractional offset: covers turn
 *  progressively towards the viewer as they approach the center and
 *  are fully angled (54°) from |offset| ≥ 1 outwards. */
export function rotationForOffset(offset: number): number {
  const clamped = Math.max(-1, Math.min(1, offset))
  return -54 * clamped + 0 // +0 normalizes -0 at the center
}

/** Opacity for a fractional offset: fully visible to |offset| 4,
 *  fading out by 5 (the render window edge). */
export function opacityForOffset(offset: number): number {
  const abs = Math.abs(offset)
  if (abs <= 4) return 1
  return Math.max(0, 5 - abs)
}
