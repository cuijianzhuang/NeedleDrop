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

  async function fetchMe(): Promise<void> {
    try {
      const data = await call<{ user: AccountUserInfo | null }>('/api/auth/me')
      user.value = data.user
    } catch {
      user.value = null
    } finally {
      loaded.value = true
    }
  }

  function setUser(next: AccountUserInfo | null): void {
    user.value = next
    loaded.value = true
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
  }

  async function rename(displayName: string): Promise<void> {
    const data = await call<{ user: AccountUserInfo }>('/api/auth/me', {
      method: 'PATCH',
      body: JSON.stringify({ displayName }),
    })
    user.value = data.user
  }

  return { user, loaded, loginOpen, fetchMe, setUser, openLogin, closeLogin, logout, rename }
})
