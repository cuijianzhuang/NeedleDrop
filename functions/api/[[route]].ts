// Pages Function: all /api/* routes go to the shared backend handler.
// Bindings (DB, MEDIA) and secrets come from the Pages project config
// (wrangler.toml + project env vars) — see api/README.md.
import { handleRequest, type Env } from '../_lib/handler'

interface PagesContext {
  request: Request
  env: Env
}

export const onRequest = (context: PagesContext): Promise<Response> =>
  handleRequest(context.request, context.env)
