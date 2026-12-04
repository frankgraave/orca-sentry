// The fake Sentry server (spec §12.1), exercised over real HTTP.
import { assert, test } from 'orca/testing'
import { startFakeSentry } from './fake-sentry'

test('serves a scripted response and logs the request', async () => {
  const sentry = await startFakeSentry()
  try {
    sentry.set('GET /api/0/organizations/{org}/repos/', [{ id: '7', name: 'acme/api' }])

    const response = await fetch(`${sentry.url}/api/0/organizations/acme/repos/?cursor=x`, {
      headers: { Authorization: 'Bearer test-token' }
    })

    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), [{ id: '7', name: 'acme/api' }])
    assert.deepEqual(sentry.requests, [
      {
        method: 'GET',
        path: '/api/0/organizations/acme/repos/',
        query: { cursor: 'x' },
        authorization: 'Bearer test-token',
        body: undefined
      }
    ])
  } finally {
    await sentry.close()
  }
})

test('serves the recorded fixtures by default, with region and paging URLs pointing at itself', async () => {
  const sentry = await startFakeSentry()
  try {
    const root = await (await fetch(`${sentry.url}/api/0/`)).json()
    assert.deepEqual(root.auth.scopes, ['event:read', 'event:write', 'org:read', 'project:read'])

    const orgs = await (await fetch(`${sentry.url}/api/0/organizations/`)).json()
    assert.equal(orgs[0].slug, 'orcasen')
    assert.equal(orgs[0].links.regionUrl, sentry.url)

    const org = await (await fetch(`${sentry.url}/api/0/organizations/orcasen/`)).json()
    assert.equal(org.links.regionUrl, sentry.url)

    const repos = await fetch(`${sentry.url}/api/0/organizations/orcasen/repos/`)
    assert.equal(repos.headers.get('X-Hits'), '1')
    assert.ok(
      repos.headers.get('Link')?.startsWith(`<${sentry.url}/api/0/organizations/orcasen/repos/?`),
      repos.headers.get('Link') ?? 'no Link header'
    )
    assert.deepEqual((await repos.json()).map((repo: { name: string }) => repo.name), ['frankgraave/orca-sentry'])
  } finally {
    await sentry.close()
  }
})

test("a test's own route wins over a recorded fixture's broader route", async () => {
  const sentry = await startFakeSentry()
  try {
    sentry.set('GET /api/0/organizations/acme/', { slug: 'acme' })

    const acme = await (await fetch(`${sentry.url}/api/0/organizations/acme/`)).json()
    assert.deepEqual(acme, { slug: 'acme' })
    const other = await (await fetch(`${sentry.url}/api/0/organizations/orcasen/`)).json()
    assert.equal(other.slug, 'orcasen')
  } finally {
    await sentry.close()
  }
})

test('a scripted failure answers the next request, then the route answers as before', async () => {
  const sentry = await startFakeSentry()
  try {
    const route = 'GET /api/0/organizations/{org}/' as const
    sentry.set(route, { slug: 'acme' })
    sentry.fail(route, { status: 429, headers: { 'X-Sentry-Rate-Limit-Reset': '1767225600' } })
    sentry.fail(route, { status: 400, body: { detail: 'Invalid query' } })

    const first = await fetch(`${sentry.url}/api/0/organizations/acme/`)
    assert.equal(first.status, 429)
    assert.equal(first.headers.get('X-Sentry-Rate-Limit-Reset'), '1767225600')

    const second = await fetch(`${sentry.url}/api/0/organizations/acme/`)
    assert.equal(second.status, 400)
    assert.deepEqual(await second.json(), { detail: 'Invalid query' })

    const third = await fetch(`${sentry.url}/api/0/organizations/acme/`)
    assert.equal(third.status, 200)
    assert.deepEqual(await third.json(), { slug: 'acme' })
  } finally {
    await sentry.close()
  }
})

test('a route with a query answers only requests carrying those query values', async () => {
  const sentry = await startFakeSentry()
  try {
    const issues = 'GET /api/0/organizations/{org}/issues/' as const
    sentry.set(issues, [{ id: 'inbox' }])
    sentry.set(`${issues}?query=is:unresolved assigned:me`, [{ id: 'mine' }])

    const url = `${sentry.url}/api/0/organizations/acme/issues/?project=1&project=2&query=`
    const mine = await fetch(`${url}${encodeURIComponent('is:unresolved assigned:me')}`)
    assert.deepEqual(await mine.json(), [{ id: 'mine' }])
    const inbox = await fetch(`${url}${encodeURIComponent('is:unresolved is:unassigned')}`)
    assert.deepEqual(await inbox.json(), [{ id: 'inbox' }])

    sentry.fail(`${issues}?query=is:unresolved assigned:me`, { status: 503 })
    assert.equal((await fetch(`${url}${encodeURIComponent('is:unresolved assigned:me')}`)).status, 503)
    assert.equal((await fetch(`${url}${encodeURIComponent('is:unresolved')}`)).status, 200)
  } finally {
    await sentry.close()
  }
})
