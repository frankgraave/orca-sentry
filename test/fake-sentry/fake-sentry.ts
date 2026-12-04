// A stateful fake Sentry HTTP server on localhost (spec §12.1). Each test scripts what it needs,
// then points the code under test at `url`, so real HTTP, pagination and backoff code runs.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

/** A route as `METHOD /path/`, where a `{name}` segment matches any one segment. */
export type Route = `${'GET' | 'POST' | 'PUT' | 'DELETE'} /${string}`

export type FakeResponse = { status: number; headers?: Record<string, string>; body?: unknown }

export type LoggedRequest = {
  method: string
  path: string
  query: Record<string, string | string[]>
  authorization: string | undefined
  body: unknown
}

export type FakeSentry = {
  /** The server's base URL, e.g. `http://127.0.0.1:53211`, without a trailing slash. */
  readonly url: string
  /** Every request the server received, in order. */
  readonly requests: readonly LoggedRequest[]
  /** What the route answers from now on, with status 200 unless given. */
  set(route: Route, body: unknown, response?: Omit<FakeResponse, 'body'>): void
  /** Queues a one-off answer: the route's next request gets it, then the route answers as
   *  before. Queued failures answer in order. */
  fail(route: Route, response: FakeResponse): void
  close(): Promise<void>
}

const NOT_FOUND: FakeResponse = {
  status: 404,
  body: { detail: 'The requested resource does not exist' }
}

export async function startFakeSentry(): Promise<FakeSentry> {
  const routes = new Map<Route, FakeResponse>()
  const failures = new Map<Route, FakeResponse[]>()
  const requests: LoggedRequest[] = []

  const server = createServer((request, response) => {
    void handle(request, response)
  })

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? '/', 'http://fake')
    requests.push({
      method: request.method ?? 'GET',
      path: url.pathname,
      query: queryOf(url),
      authorization: request.headers.authorization,
      body: await bodyOf(request)
    })
    const method = request.method ?? 'GET'
    const failure = takeFailure(failures, method, url.pathname)
    send(response, failure ?? find(routes, method, url.pathname) ?? NOT_FOUND)
  }

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo

  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    set(route, body, response = { status: 200 }) {
      routes.set(route, { ...response, body })
    },
    fail(route, response) {
      failures.set(route, [...(failures.get(route) ?? []), response])
    },
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections()
        server.close((error) => (error ? reject(error) : resolve()))
      })
  }
}

function find(
  routes: ReadonlyMap<Route, FakeResponse>,
  method: string,
  path: string
): FakeResponse | undefined {
  for (const [route, response] of routes) {
    if (matches(route, method, path)) return response
  }
  return undefined
}

function takeFailure(
  failures: Map<Route, FakeResponse[]>,
  method: string,
  path: string
): FakeResponse | undefined {
  for (const [route, queue] of failures) {
    if (queue.length > 0 && matches(route, method, path)) return queue.shift()
  }
  return undefined
}

function matches(route: Route, method: string, path: string): boolean {
  const [routeMethod, routePath] = route.split(' ') as [string, string]
  if (routeMethod !== method) return false
  const want = routePath.split('/')
  const got = path.split('/')
  return (
    want.length === got.length &&
    want.every((segment, i) => (segment.startsWith('{') && segment.endsWith('}')) || segment === got[i])
  )
}

function queryOf(url: URL): Record<string, string | string[]> {
  const query: Record<string, string | string[]> = {}
  for (const key of new Set(url.searchParams.keys())) {
    const values = url.searchParams.getAll(key)
    query[key] = values.length === 1 ? values[0]! : values
  }
  return query
}

async function bodyOf(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  for await (const chunk of request) chunks.push(chunk as Buffer)
  if (chunks.length === 0) return undefined
  const text = Buffer.concat(chunks).toString('utf8')
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

function send(response: ServerResponse, { status, headers = {}, body }: FakeResponse): void {
  response.writeHead(status, { 'Content-Type': 'application/json', ...headers })
  response.end(body === undefined ? '' : JSON.stringify(body))
}
