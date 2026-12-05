import { defineStore } from 'pinia'
import { ref } from 'vue'

// User accounts (ACCOUNTS.md): the logged-in listener, distinct from
// the single admin. Batch 1: email-code login; the store is a thin
// mirror of /api/auth/me plus the login dialog's open state.

export interface AccountUserInfo {
  id: string
  displayName: string
  providers: string[]
}

export interface FavoriteSong {
  ref: string
  title: string
  artist: string
  cover: string
  createdAt: number
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
  })
  const data = (await res.json().catch(() => ({}))) as T & { error?: string }
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`)
  return data
}

export const useUserStore = defineStore('user', () => {
  const user = ref<AccountUserInfo | null>(null)
  const loaded = ref(false)
  const loginOpen = ref(false)

  const favorites = ref<FavoriteSong[]>([])
  const favoritesLoaded = ref(false)

  async function fetchFavorites(): Promise<void> {
    if (!user.value) {
      favorites.value = []
      favoritesLoaded.value = true
      return
    }
    try {
      const data = await call<{ favorites: FavoriteSong[] }>('/api/auth/favorites')
      favorites.value = data.favorites
    } catch {
      // Keep whatever we had; hearts just render from local state.
    } finally {
      favoritesLoaded.value = true
    }
  }

  async function fetchMe(): Promise<void> {
    try {
      const data = await call<{ user: AccountUserInfo | null }>('/api/auth/me')
      user.value = data.user
    } catch {
      user.value = null
    } finally {
      loaded.value = true
    }
    if (user.value) void fetchFavorites()
    else favorites.value = []
  }

  function setUser(next: AccountUserInfo | null): void {
    user.value = next
    loaded.value = true
    if (next) void fetchFavorites()
    else favorites.value = []
  }

  function isFavorite(ref: string): boolean {
    return favorites.value.some((f) => f.ref === ref)
  }

  /** Toggle a song's favorite. Returns false when logged out (the
   *  caller should open the login dialog instead). */
  async function toggleFavorite(song: {
    ref: string
    title: string
    artist?: string
    cover?: string
  }): Promise<boolean> {
    if (!user.value) return false
    const was = isFavorite(song.ref)
    // Optimistic: flip locally first, reconcile with the server list.
    favorites.value = was
      ? favorites.value.filter((f) => f.ref !== song.ref)
      : [
          {
            ref: song.ref,
            title: song.title,
            artist: song.artist ?? '',
            cover: song.cover ?? '',
            createdAt: Date.now(),
          },
          ...favorites.value,
        ]
    try {
      const data = was
        ? await call<{ favorites: FavoriteSong[] }>(
            `/api/auth/favorites?ref=${encodeURIComponent(song.ref)}`,
            { method: 'DELETE' },
          )
        : await call<{ favorites: FavoriteSong[] }>('/api/auth/favorites', {
            method: 'POST',
            body: JSON.stringify(song),
          })
      favorites.value = data.favorites
    } catch {
      void fetchFavorites()
    }
    return true
  }

  function openLogin(): void {
    loginOpen.value = true
  }

  function closeLogin(): void {
    loginOpen.value = false
  }

  async function logout(): Promise<void> {
    await call('/api/auth/logout', { method: 'POST' }).catch(() => undefined)
    user.value = null
    favorites.value = []
  }

  async function rename(displayName: string): Promise<void> {
    const data = await call<{ user: AccountUserInfo }>('/api/auth/me', {
      method: 'PATCH',
      body: JSON.stringify({ displayName }),
    })
    user.value = data.user
  }

  return {
    user,
    loaded,
    loginOpen,
    favorites,
    favoritesLoaded,
    fetchMe,
    fetchFavorites,
    setUser,
    openLogin,
    closeLogin,
    logout,
    rename,
    isFavorite,
    toggleFavorite,
  }
})
