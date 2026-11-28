// needledrop-api — admin backend Worker (ADMIN.md).
//
// A1 scope (this file): health check + public read endpoints that serve
// the published snapshots from R2. The frontend treats these as an
// optional overlay: when the API is unreachable or no snapshot exists,
// it falls back to the bundled /site.json and /records/records-library.json,
// so the public site stays fully static and never depends on this Worker.
//
// Admin endpoints (auth, draft CRUD, publish/rollback) land in A2.

export interface Env {
  DB: D1Database
  MEDIA: R2Bucket
}

const LIBRARY_SNAPSHOT_KEY = 'snapshots/library.json'
const CONFIG_SNAPSHOT_KEY = 'snapshots/config.json'

function corsHeaders(): Record<string, string> {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  }
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...corsHeaders() },
  })
}

async function serveSnapshot(env: Env, key: string): Promise<Response> {
  const object = await env.MEDIA.get(key)
  if (!object) {
    return json({ error: 'snapshot not published yet' }, 404)
  }
  return new Response(object.body, {
    headers: {
      'Content-Type': 'application/json',
      // Snapshots are immutable per publish; a short shared cache keeps
      // the origin cheap while publishing still propagates in minutes.
      'Cache-Control': 'public, max-age=60, s-maxage=300',
      ETag: object.httpEtag,
      ...corsHeaders(),
    },
  })
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url)

    if (request.method === 'OPTIONS') {
      return new Response(null, { headers: corsHeaders() })
    }

    switch (url.pathname) {
      case '/api/health':
        return json({ ok: true, service: 'needledrop-api' })
      case '/api/library':
        if (request.method !== 'GET') return json({ error: 'method not allowed' }, 405)
        return serveSnapshot(env, LIBRARY_SNAPSHOT_KEY)
      case '/api/config':
        if (request.method !== 'GET') return json({ error: 'method not allowed' }, 405)
        return serveSnapshot(env, CONFIG_SNAPSHOT_KEY)
      default:
        return json({ error: 'not found' }, 404)
    }
  },
}
