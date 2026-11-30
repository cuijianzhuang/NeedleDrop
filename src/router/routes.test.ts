// Regression tests for the catch-all routes.
//
// Bug: GitHub sign-in bounced to the homepage with no message. GitHub
// returns the browser to /api/admin/github/callback?code=…&state=…,
// which is a real server endpoint, not a client route. When the SPA
// answered it, the old catch-all (`/:pathMatch(.*)*` -> '/') swallowed
// the request and discarded the query string — including ?gh_error=,
// so the login screen had nothing to display.
//
// The fix keeps API paths out of the homepage fallback and sends them
// to /admin while preserving the query. These tests assert the route
// table's shape and the redirect resolver directly, so they need no
// DOM (importing the router instance would call createWebHistory).
import { describe, it, expect } from 'vitest'
import type { RouteRecordRaw } from 'vue-router'
import { routes } from './routes'

function findRoute(path: string): RouteRecordRaw | undefined {
  return routes.find((r) => r.path === path)
}

type RedirectResolver = (to: { query: Record<string, string> }) => { path: string; query: Record<string, string> }

describe('router catch-all', () => {
  it('gives API paths their own route ahead of the homepage fallback', () => {
    const api = findRoute('/api/:pathMatch(.*)*')
    expect(api).toBeDefined()

    const apiIndex = routes.findIndex((r) => r.path === '/api/:pathMatch(.*)*')
    const fallbackIndex = routes.findIndex((r) => r.path === '/:pathMatch(.*)*')
    expect(apiIndex).toBeGreaterThan(-1)
    // Order matters: the API rule must be matched before the general one.
    expect(apiIndex).toBeLessThan(fallbackIndex)
  })

  it('sends API paths to /admin rather than the homepage', () => {
    const api = findRoute('/api/:pathMatch(.*)*')
    const redirect = api?.redirect as RedirectResolver
    expect(typeof redirect).toBe('function')
    expect(redirect({ query: {} }).path).toBe('/admin')
  })

  it('preserves gh_error through the API redirect so it can be shown', () => {
    const redirect = findRoute('/api/:pathMatch(.*)*')?.redirect as RedirectResolver
    const target = redirect({ query: { gh_error: 'state' } })
    expect(target.path).toBe('/admin')
    expect(target.query.gh_error).toBe('state')
  })

  it('still falls back to the homepage for unknown non-API paths', () => {
    expect(findRoute('/:pathMatch(.*)*')?.redirect).toBe('/')
  })

  it('keeps the admin route itself intact', () => {
    const admin = findRoute('/admin')
    expect(admin).toBeDefined()
    expect(admin?.name).toBe('Admin')
  })
})
