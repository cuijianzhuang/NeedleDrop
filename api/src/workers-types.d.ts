// Minimal structural types for the Cloudflare bindings used by the
// backend handler, so this folder type-checks without pulling in the
// full @cloudflare/workers-types package. Only the members the handler
// actually calls are declared.
interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement
  first<T = Record<string, unknown>>(): Promise<T | null>
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>
  run(): Promise<unknown>
}

interface D1Database {
  prepare(query: string): D1PreparedStatement
}

interface R2ObjectBody {
  body: ReadableStream
  httpEtag: string
  httpMetadata?: { contentType?: string }
  text(): Promise<string>
}

interface R2Bucket {
  get(key: string): Promise<R2ObjectBody | null>
  put(
    key: string,
    value: string | ReadableStream | ArrayBuffer,
    options?: { httpMetadata?: { contentType?: string } },
  ): Promise<unknown>
  delete(key: string): Promise<unknown>
}
