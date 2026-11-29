import { reactive } from 'vue'

/** Browse -> player cover flight (the reference's browseToPlayer
 *  hand-off): the browse records the clicked cover's on-screen
 *  rect, a fixed overlay flies it to the player cover's rect, and
 *  the player skips its own entrance while the flight runs. */
export interface RectLike {
  left: number
  top: number
  width: number
  height: number
}

export const pageTransition = reactive<{
  phase: 'idle' | 'to-player'
  coverSrc: string
  fromRect: RectLike | null
  /** The player cover's UNROTATED layout box (the element itself
   *  is rotated -5deg; its bounding rect would double-count it). */
  toRect: RectLike | null
}>({ phase: 'idle', coverSrc: '', fromRect: null, toRect: null })

export function startBrowseToPlayer(fromRect: RectLike, coverSrc: string) {
  pageTransition.phase = 'to-player'
  pageTransition.coverSrc = coverSrc
  pageTransition.fromRect = fromRect
  pageTransition.toRect = null
}

export function registerPlayerCoverRect(rect: RectLike) {
  if (pageTransition.phase === 'to-player') pageTransition.toRect = rect
}

export function endTransition() {
  pageTransition.phase = 'idle'
  pageTransition.fromRect = null
  pageTransition.toRect = null
}
