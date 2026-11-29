/** Discrete Cover Flow model, matching the reference player this
 *  project replicates: an integer center index, fixed 280px covers,
 *  and CSS transitions doing the animation. The geometry constants
 *  and the transform formula are the reference's own. */

export const COVER_SIZE = 280
/** Center-to-center distance between neighbouring side covers. */
export const COVER_STEP = 100
/** Center-to-center distance from the center cover to the first
 *  side cover. */
export const COVER_FIRST_OFFSET = 180
export const SIDE_ANGLE = 65
export const SIDE_Z = -20
export const CENTER_Z = 50
export const SIDE_SCALE = 0.85
/** Items beyond this offset are visibility:hidden. */
export const VISIBLE_RANGE = 5
/** Images only render within this offset (loading window). */
export const RENDER_RANGE = 6
/** Wheel pixels accumulated before stepping one album. */
export const WHEEL_STEP_PX = 50
/** Hover lift in pixels (also brightens the cover). */
export const HOVER_LIFT = -20

export function clampIndex(index: number, albumCount: number): number {
  if (albumCount <= 0) return 0
  return Math.max(0, Math.min(albumCount - 1, Math.round(index)))
}

/** The reference transform for the item at `offset` from the center
 *  (negative = left). `halfWidth` is half the stage width; the
 *  translateX positions the item's left edge. */
/** Round to 2dp so float noise (280 * 0.15 / 2 = 20.999…) never
 *  leaks into the transform string. */
const px = (n: number) => Math.round(n * 100) / 100

export function transformForOffset(
  offset: number,
  halfWidth: number,
  hovered: boolean,
): { transform: string; zIndex: number; filter: string; visibility?: 'hidden' } {
  const abs = Math.abs(offset)
  const lift = hovered ? HOVER_LIFT : 0
  const filter = hovered ? 'brightness(1.05)' : 'none'
  if (abs > VISIBLE_RANGE) return { transform: '', zIndex: 0, filter, visibility: 'hidden' }
  if (offset === 0) {
    return {
      transform: `translateX(${px(halfWidth - COVER_SIZE / 2)}px) translateY(${px(lift)}px) translateZ(${CENTER_Z}px) rotateY(0deg) scale(1)`,
      zIndex: 20,
      filter,
    }
  }
  const angle = offset < 0 ? SIDE_ANGLE : -SIDE_ANGLE
  // A scaled side cover's box shrinks around its center; the
  // reference nudges it down by half the lost height so the row
  // of covers shares one baseline.
  const baselineNudge = (COVER_SIZE * (1 - SIDE_SCALE)) / 2
  const centerDistance =
    offset < 0
      ? -COVER_FIRST_OFFSET + (offset + 1) * COVER_STEP
      : COVER_FIRST_OFFSET + (offset - 1) * COVER_STEP
  const x = halfWidth - COVER_SIZE / 2 + centerDistance
  return {
    transform: `translateX(${px(x)}px) translateY(${px(lift + baselineNudge)}px) translateZ(${SIDE_Z}px) rotateY(${angle}deg) scale(${SIDE_SCALE})`,
    zIndex: 10 - abs,
    filter,
  }
}

/** Accumulate a wheel delta (dominant axis, already extracted);
 *  returns how many steps to move (usually -1, 0 or 1) and the
 *  leftover accumulator for the next event. */
export function wheelSteps(
  accumulated: number,
  delta: number,
): { steps: number; rest: number } {
  const total = accumulated + delta
  if (total >= WHEEL_STEP_PX) return { steps: 1, rest: 0 }
  if (total <= -WHEEL_STEP_PX) return { steps: -1, rest: 0 }
  return { steps: 0, rest: total }
}
