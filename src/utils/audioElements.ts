import { ref } from 'vue'

// Session-level audio elements, rendered once by App.vue and
// shared with AlbumPlayer through these refs.
//
// Why not inside AlbumPlayer's own template? AlbumPlayer is
// keep-alive'd: leaving for the browse page deactivates it and
// its DOM leaves the document — and a media element removed
// from the document gets paused by the browser (a real 'pause'
// event fires), which the player's own pause handler then
// syncs into the store. Result: go back to browse mid-song and
// the music stops, exactly what the owner reported. The
// reference keeps its audio at app level for the same reason:
// route changes never touch it, so playback runs across pages
// and returning to the player is a pure view change.
export const audioRef = ref<HTMLAudioElement | null>(null)
export const scratchSoundRef = ref<HTMLAudioElement | null>(null)
