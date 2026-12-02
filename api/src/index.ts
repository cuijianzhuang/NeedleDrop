// NeedleDrop runs as ONE Cloudflare Worker (the only deployment):
// it serves the built frontend from Workers Static Assets and routes
// /api/* and /media/* to the backend handler. Bindings and secrets are
// declared in the root wrangler.toml; see api/README.md.
import { handleRequest, runScheduledSync, type Env as ApiEnv } from './handler'
import { TogetherRoom } from './together'

export { TogetherRoom }

interface Env extends ApiEnv {
  ASSETS: { fetch(request: Request): Promise<Response> }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const path = new URL(request.url).pathname
    if (path.startsWith('/api/') || path.startsWith('/media/')) {
      return handleRequest(request, env)
    }
    // Static frontend; unknown paths fall back to index.html
    // (not_found_handling = "single-page-application" in the root wrangler.toml).
    return env.ASSETS.fetch(request)
  },

  // Daily cron (see [triggers] in wrangler.toml): auto-update
  // imported playlists / albums from their sources.
  async scheduled(
    _event: unknown,
    env: Env,
    ctx: { waitUntil(promise: Promise<unknown>): void },
  ): Promise<void> {
    ctx.waitUntil(runScheduledSync(env))
  },
}
