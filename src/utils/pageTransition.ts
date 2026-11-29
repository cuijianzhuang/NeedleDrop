import { reactive } from 'vue'

/** Page-transition choreography, ported 1:1 from the reference
 *  player (constants read out of its bundle): the clicked browse
 *  cover becomes a fixed-position "flyer" image; the other covers
 *  scatter and fade; the flyer flies to the viewport centre at
 *  380x380 (400ms, cubic-bezier(0.4, 0, 0.2, 1)); after the route
 *  change the player lands it on its own cover rect, settling
 *  into the -5deg pose (350ms, cubic-bezier(0.2, 0, 0, 1)). The
 *  exit mirrors it: cover dip, then a flyer from the player cover
 *  back to the browse centre cover's rect. All motion is WAAPI,
 *  like the reference — no CSS transitions on the flyer. */
export interface RectLike {
  left: number
  top: number
  width: number
  height: number
}

export const pageTransition = reactive<{
  phase: 'idle' | 'to-player' | 'to-browse'
  coverSrc: string
  /** The browse centre cover's current rect, published by the
   *  Cover Flow so the exit flight knows where to land. */
  browseCenterRect: RectLike | null
}>({ phase: 'idle', coverSrc: '', browseCenterRect: null })

export function endTransition() {
  pageTransition.phase = 'idle'
}

export function prefersReducedMotion(): boolean {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

// --- The flyer element ---------------------------------------------
const FLYER_CSS =
  'position:fixed;object-fit:cover;border-radius:4px;' +
  'box-shadow:0 8px 32px rgba(0,0,0,.4);z-index:2001;' +
  'pointer-events:none;will-change:transform,opacity;margin:0;'

let flyer: HTMLImageElement | null = null

export function createFlyer(rect: RectLike, src: string, rotationDeg: number): HTMLImageElement {
  removeFlyer()
  const el = document.createElement('img')
  el.src = src
  el.alt = ''
  el.setAttribute('aria-hidden', 'true')
  el.style.cssText =
    FLYER_CSS +
    `left:${rect.left}px;top:${rect.top}px;width:${rect.width}px;height:${rect.height}px;` +
    `transform:rotate(${rotationDeg}deg);`
  document.querySelector('.transition-overlay')?.appendChild(el)
  flyer = el
  return el
}

export function getFlyer(): HTMLImageElement | null {
  return flyer
}

export function removeFlyer() {
  flyer?.remove()
  flyer = null
}

export function forceCleanupFlyer() {
  removeFlyer()
}

function rectOf(el: HTMLElement): RectLike {
  const r = el.getBoundingClientRect()
  return { left: r.left, top: r.top, width: r.width, height: r.height }
}

function flyerRotation(el: HTMLElement): number {
  // The flyer is only ever at 0 or -5 degrees; read it back from
  // the computed matrix so chained flights start where it is.
  const m = new DOMMatrixReadOnly(getComputedStyle(el).transform)
  return Math.round(Math.atan2(m.b, m.a) * (180 / Math.PI))
}

function flyTo(el: HTMLImageElement, to: RectLike, rotationDeg: number, duration: number, easing: string) {
  const from = rectOf(el)
  const anim = el.animate(
    [
      {
        left: `${from.left}px`,
        top: `${from.top}px`,
        width: `${from.width}px`,
        height: `${from.height}px`,
        transform: `rotate(${flyerRotation(el)}deg)`,
      },
      {
        left: `${to.left}px`,
        top: `${to.top}px`,
        width: `${to.width}px`,
        height: `${to.height}px`,
        transform: `rotate(${rotationDeg}deg)`,
      },
    ],
    { duration, easing, fill: 'forwards' },
  )
  return anim.finished.catch(() => {})
}

// --- Browse -> player ------------------------------------------------
export interface FlightParts {
  source: HTMLElement
  others: { el: HTMLElement; dir: 1 | -1 }[]
  caption: HTMLElement | null
}

/** Scatter the other covers, fade the caption, hide the source
 *  cover under a fresh flyer, and fly it to the viewport centre.
 *  Resolves when the centre flight is done — the caller routes
 *  to the player next, which lands the flyer (landFlyer). */
export async function flyOutOfBrowse(parts: FlightParts, coverSrc: string, sourceRect: RectLike) {
  pageTransition.phase = 'to-player'
  pageTransition.coverSrc = coverSrc
  const el = createFlyer(sourceRect, coverSrc, 0)
  parts.source.style.visibility = 'hidden'
  for (const o of parts.others) {
    const from = o.el.style.transform
    o.el.animate(
      [
        { transform: from, opacity: 1 },
        { transform: `${from} translateX(${o.dir * 60}px)`, opacity: 0 },
      ],
      { duration: 300, easing: 'ease-out', fill: 'forwards' },
    )
  }
  parts.caption?.animate([{ opacity: 1 }, { opacity: 0 }], {
    duration: 200,
    easing: 'ease-out',
    fill: 'forwards',
  })
  const size = 380
  await flyTo(
    el,
    {
      left: window.innerWidth / 2 - size / 2,
      top: window.innerHeight / 2 - size / 2,
      width: size,
      height: size,
    },
    0,
    400,
    'cubic-bezier(0.4, 0, 0.2, 1)',
  )
}

/** Player side: land the waiting flyer on the player's cover
 *  rect, settling into the -5deg pose, then remove it (the real
 *  cover is revealed by the caller ending the transition). */
export async function landFlyer(target: RectLike) {
  const el = flyer
  if (!el) return
  await flyTo(el, target, -5, 350, 'cubic-bezier(0.2, 0, 0, 1)')
  removeFlyer()
}

/** Exit leg: fly the flyer (created by the player at its cover
 *  rect, rotated -5deg) to the browse centre cover's rect. */
export async function flyToBrowseCenter() {
  const el = flyer
  if (!el) return
  const target = pageTransition.browseCenterRect
  if (!target) {
    await el
      .animate([{ opacity: 1 }, { opacity: 0 }], { duration: 200, easing: 'ease-out', fill: 'forwards' })
      .finished.catch(() => {})
    removeFlyer()
    return
  }
  await flyTo(el, target, 0, 400, 'cubic-bezier(0.4, 0, 0.2, 1)')
  removeFlyer()
}
