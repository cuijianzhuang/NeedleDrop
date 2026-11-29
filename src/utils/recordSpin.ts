/** Drag-to-spin math for the vinyl record (Codrops RecordPlayer-style
 *  interaction): the hand drives the disc, the audio follows. */

/** Angular velocity (deg/s) → audio playbackRate. A real LP spins at
 *  33⅓ RPM ≈ 200°/s, so hand speed of 200°/s means rate 1. Rates are
 *  clamped to ±4×; reverse drag gives a negative rate, which
 *  HTMLAudioElement cannot do, so callers map negatives to a small
 *  positive floor while the disc visually spins backwards. */
export function rateFromAngularVelocity(degPerSec: number): number {
  const rate = degPerSec / 200
  return Math.max(-4, Math.min(4, rate))
}

/** The rate to actually assign to an <audio> element while spinning:
 *  never below 0.05 (0 is not allowed) and never negative. */
export function audioRateFromAngularVelocity(degPerSec: number): number {
  const rate = rateFromAngularVelocity(degPerSec)
  return Math.max(0.05, rate)
}

/** Current rotation (deg, [0,360)) of an element animated/transformed
 *  with a 2D matrix, read from its computed transform. */
export function angleFromMatrix(transform: string): number {
  if (!transform || transform === 'none') return 0
  const parts = transform.match(/-?\d+\.?\d*(e-?\d+)?/g)?.map(Number) ?? []
  if (parts.length < 4) return 0
  const [a, b] = parts
  const deg = (Math.atan2(b, a) * 180) / Math.PI
  return (deg + 360) % 360
}

/** Negative animation-delay that makes a fresh `rotate 20s` CSS
 *  animation start at the given angle — used to hand control back
 *  from manual dragging to the CSS spin without a visual jump. */
export function spinDelayForAngle(angleDeg: number, periodSec = 20): number {
  const wrapped = ((angleDeg % 360) + 360) % 360
  return -(wrapped / 360) * periodSec
}

/** Scrubbing: while the record is dragged in a circle the song
 *  position follows the hand — one full revolution moves the
 *  playhead by this many seconds (a real LP revolution is 1.8s,
 *  far too slow to travel a song; 12s/rev keeps fine control
 *  while crossing a track in a handful of turns). */
export const SCRUB_SECONDS_PER_REV = 12

/** Playhead target for a scrub: start time plus the signed
 *  accumulated drag angle, clamped inside the track (and shy
 *  of the very end so a scrub never triggers 'ended'). */
export function scrubTargetTime(startTime: number, accumulatedDeg: number, duration: number): number {
  if (!Number.isFinite(duration) || duration <= 0) return startTime
  const target = startTime + (accumulatedDeg / 360) * SCRUB_SECONDS_PER_REV
  return Math.min(Math.max(target, 0), Math.max(0, duration - 0.05))
}
