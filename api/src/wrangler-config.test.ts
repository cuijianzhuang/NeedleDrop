// Guards the deployment config that keeps the GitHub OAuth flow working.
//
// Cloudflare Workers Static Assets, when `not_found_handling` is
// "single-page-application" and the compatibility date is 2025-04-01 or
// later, answer *navigation requests* (Sec-Fetch-Mode: navigate) that do
// not match a file with index.html WITHOUT invoking the Worker script.
// Both OAuth steps are navigations:
//   /api/admin/github/login     the sign-in button target
//   /api/admin/github/callback  where GitHub redirects the browser
// so both received the SPA shell instead of the 302, and sign-in bounced
// back to the login page with nothing to report. curl never reproduced
// it because it does not send Sec-Fetch-Mode: navigate — which is why
// this looked like a caching bug for a long time.
//
// `run_worker_first` makes the Worker handle requests before the asset
// layer answers them. api/src/index.ts then routes /api/* and /media/*
// to the API handler and everything else to env.ASSETS.fetch(), so the
// SPA fallback still applies to that inner call.
//
// The setting is load-bearing for authentication. If someone removes it,
// this test must fail.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const wranglerToml = readFileSync(fileURLToPath(new URL('../../wrangler.toml', import.meta.url)), 'utf8')

/** Everything from `[assets]` up to the next top-level table header. */
function assetsSection(): string {
  const start = wranglerToml.search(/^\[assets\]/m)
  if (start === -1) return ''
  const rest = wranglerToml.slice(start)
  const next = rest.slice(1).search(/^\[/m)
  return next === -1 ? rest : rest.slice(0, next + 1)
}

describe('wrangler assets routing', () => {
  it('has an [assets] section that serves the SPA shell', () => {
    const assets = assetsSection()
    expect(assets).not.toBe('')
    expect(assets).toContain('not_found_handling = "single-page-application"')
  })

  it('runs the Worker before the asset layer answers a request', () => {
    // Without this, navigation requests to /api/admin/github/* are
    // answered with index.html and the OAuth flow silently breaks.
    expect(assetsSection()).toMatch(/^run_worker_first\s*=\s*true\s*$/m)
  })

  it('keeps a compatibility date at or after the navigation-serving change', () => {
    // >= 2025-04-01 is what enables "navigation prefers asset serving",
    // i.e. the behaviour run_worker_first exists to override. Asserted so
    // the interaction between the two settings stays visible.
    const match = wranglerToml.match(/^compatibility_date\s*=\s*"([^"]+)"/m)
    expect(match).not.toBeNull()
    expect(match![1] >= '2025-04-01').toBe(true)
  })
})
