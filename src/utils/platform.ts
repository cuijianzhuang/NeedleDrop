/** Platform capabilities that change what the player may promise.
 *
 * iOS Safari (and every iOS browser / PWA, all WebKit under the
 * hood) ignores writes to a media element's `volume` — Apple keeps
 * loudness under the hardware buttons only — and it has no
 * Vibration API at all (`navigator.vibrate` is undefined). Showing
 * controls that can never work reads as a bug, so the UI hides
 * them where the platform cannot honour them. */

export function isIOSPlatform(userAgent: string, maxTouchPoints: number): boolean {
  if (/iPhone|iPad|iPod/i.test(userAgent)) return true
  // iPadOS 13+ sends a Macintosh UA; multi-touch gives it away.
  return /Macintosh/.test(userAgent) && maxTouchPoints > 1
}

export const isIOS: boolean =
  typeof navigator !== 'undefined' &&
  isIOSPlatform(navigator.userAgent, navigator.maxTouchPoints ?? 0)

export const hasVibrateApi: boolean =
  typeof navigator !== 'undefined' && 'vibrate' in navigator
