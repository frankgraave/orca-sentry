// A stateful fake Sentry HTTP server on localhost (spec §12.1). Each test scripts what it needs,
// then points the code under test at `url`, so real HTTP, pagination and backoff code runs.
// Routes start out answering the fixtures recorded from a real org (test/fixtures/sentry/,
// written by `npm run record-fixtures`), with region and paging URLs pointing at the fake.
import { readdirSync, readFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { Fixture } from '../../scripts/record-fixtures'

const FIXTURES = new URL('../fixtures/sentry/', import.meta.url)

/** A route as `METHOD /path/`, where a `{name}` segment matches any one segment. An optional
 *  `?key=value&…` part matches only requests carrying those query values. */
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
  /** What the route answers from now on, with status 200 unless given. A route a test sets wins
   *  over every recorded fixture; among a test's own routes, the one set last wins. The body is
   *  sent as given: a scripted org list names its own `links.regionUrl`. */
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
  const fixtures = new Map<Route, FakeResponse>()
  const scripted = new Map<Route, FakeResponse>()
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
    const failure = takeFailure(failures, method, url)
    const answer =
      failure ?? findRoute([...scripted].reverse(), method, url) ?? findRoute([...fixtures], method, url)
    send(response, answer ?? NOT_FOUND)
  }

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  const url = `http://127.0.0.1:${port}`
  for (const fixture of loadFixtures()) {
    fixtures.set(fixture.route as Route, fixtureResponse(fixture, url))
  }

  return {
    url,
    requests,
    set(route, body, response = { status: 200 }) {
      scripted.delete(route)
      scripted.set(route, { ...response, body })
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

function loadFixtures(): Fixture[] {
  return readdirSync(FIXTURES)
    .filter((name) => name.endsWith('.json'))
    .map((name) => JSON.parse(readFileSync(new URL(name, FIXTURES), 'utf8')) as Fixture)
}

const SENTRY_ORIGIN = /https:\/\/([a-z0-9-]+\.)*sentry\.io/g

/** The fixture's response with `regionUrl` values and paging links pointing at the fake. */
function fixtureResponse({ status, headers, body }: Fixture, url: string): FakeResponse {
  const pointedHeaders: Record<string, string> = {}
  for (const [name, value] of Object.entries(headers)) {
    pointedHeaders[name] = value.replace(SENTRY_ORIGIN, url)
  }
  return { status, headers: pointedHeaders, body: withRegionUrl(body, url) }
}

function withRegionUrl(value: unknown, url: string): unknown {
  if (Array.isArray(value)) return value.map((item) => withRegionUrl(item, url))
  if (value === null || typeof value !== 'object') return value
  return Object.fromEntries(
    Object.entries(value).map(([key, field]) => [
      key,
      key === 'regionUrl' && typeof field === 'string' ? url : withRegionUrl(field, url)
    ])
  )
}

/** The first matching route's answer; a route with a query is tried before one without. */
function findRoute(
  routes: readonly (readonly [Route, FakeResponse])[],
  method: string,
  url: URL
): FakeResponse | undefined {
  const withQuery = routes.filter(([route]) => route.includes('?'))
  const plain = routes.filter(([route]) => !route.includes('?'))
  for (const [route, response] of [...withQuery, ...plain]) {
    if (matches(route, method, url)) return response
  }
  return undefined
}

function takeFailure(failures: Map<Route, FakeResponse[]>, method: string, url: URL): FakeResponse | undefined {
  for (const [route, queue] of failures) {
    if (queue.length > 0 && matches(route, method, url)) return queue.shift()
  }
  return undefined
}

function matches(route: Route, method: string, url: URL): boolean {
  const space = route.indexOf(' ')
  const routeMethod = route.slice(0, space)
  const [routePath, routeQuery] = route.slice(space + 1).split('?') as [string, string | undefined]
  if (routeMethod !== method) return false
  const want = routePath.split('/')
  const got = url.pathname.split('/')
  const pathMatches =
    want.length === got.length &&
    want.every((segment, i) => (segment.startsWith('{') && segment.endsWith('}')) || segment === got[i])
  if (!pathMatches || routeQuery === undefined) return pathMatches
  // Each wanted value must be among the request's values for that key.
  return routeQuery.split('&').every((pair) => {
    const [key, value = ''] = pair.split('=') as [string, string | undefined]
    return url.searchParams.getAll(key).includes(value)
  })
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
