// Pages Function: uploaded media is served from R2 under /media/*.
import { handleRequest, type Env } from '../_lib/handler'

interface PagesContext {
  request: Request
  env: Env
}

export const onRequest = (context: PagesContext): Promise<Response> =>
  handleRequest(context.request, context.env)
