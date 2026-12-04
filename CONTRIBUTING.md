# Contributing

How Sentry for Orca is built, tested and released. The behaviour is specified in [`docs/spec/v1.md`](docs/spec/v1.md), with its terms in [`GLOSSARY.md`](GLOSSARY.md); decisions are tracked as GitHub issues.

## Layout

- `orca-plugin.json`: the manifest (spec §3.1).
- `src/worker.ts`: the worker, `activate(orca)` (spec §3.2).
- `src/panel.tsx`: the right-sidebar components panel (spec §7).
- `src/protocol.ts`: the panel ⇄ worker contract (spec §7.7).
- `src/agent-*.ts`: the agent tools behind the worker's socket (spec §10).
- `proxy/`: the MCP proxy, npm package `@frankgraave/sentry-for-orca-mcp` (spec §10.1). It holds no tokens and forwards each tool call to the worker over a 0600 Unix socket.
- `src/*.test.ts(x)`: `mountWorker` and `mount` tests; `src/panel.check.ts`: `defineCheck` scenarios (spec §12).

Orca transpiles the plugin's TypeScript when it loads, so the plugin has no build step. The proxy is built with `npm run build` in `proxy/` before it is published.

## Develop

```sh
orca plugin types .        # writes the typings to .orca/types (ignored by Git)
npx -p typescript tsc -p . --noEmit
orca plugin validate .
orca plugin test .
orca plugin check .
orca plugin dev watch .    # loads this folder into Orca and streams its logs; Ctrl-C unloads it

cd proxy && npm ci         # the proxy's dependencies; orca plugin test's end-to-end test needs them
npm run typecheck && npm test
```

CI runs validate, the proxy's tests, test and check on every pull request (`.github/workflows/ci.yml`). The proxy's tests are vitest `*.spec.ts` files, so `orca plugin test` leaves them out.

## Release

`RELEASING.md` has the steps, the smoke-test checklist and the listing policy: `node scripts/release.ts <version>` bumps every version and commits, and the hand-started Release workflow (`.github/workflows/release.yml`) checks, publishes the proxy to npm, then tags and creates the GitHub release with its `CHANGELOG.md` section.

## Listing images

The orca.dev directory's cover and screenshots (`assets/cover.png`, `assets/screenshots/`, listed in `orca-plugin.json`) are drawn from the `listing-*` scenarios' made-up demo data (`src/listing-scenarios.ts`). Redraw them after a UI change, on macOS with Orca running:

```sh
npm run shots                  # minimize Orca's window when it asks, for the panel shots
npm run shots -- --layout-only # only the layouts (scripts/shots/*.html), from the last panel shots
```

The script saves every image at 1280×800, the directory's smallest screenshot size: the directory holds back a version with large images for a maintainer's review. `src/listing-images.test.ts` checks the sizes the directory takes.

## Fake Sentry and fixtures

Tests talk to a fake Sentry server (`test/fake-sentry/fake-sentry.ts`, spec §12.1) instead of
sentry.io. `startFakeSentry()` starts it on a free localhost port. Every route it knows answers
its recorded fixture from `test/fixtures/sentry/`, with `links.regionUrl` and the `Link` paging
URLs pointing back at the fake, so region calls and pagination reach it too. A test changes what a
route answers with `set(route, body)`; its own routes win over the fixtures. Bodies it sets are
sent as given, so a scripted org list names its own `links.regionUrl`. `fail(route, response)`
queues one-off answers (429 with `X-Sentry-Rate-Limit-Reset`, 5xx, 401, 403, 400 with a body),
and `requests` holds what was sent.

The worker sends account-level calls to `https://sentry.io`. A test points them at the fake by
setting `ORCA_SENTRY_TEST_BASE_URL` to its `url` (`src/sentry-api.ts`); the panel never offers it.

The fixtures are recorded from a dedicated sentry.io test org by hand, never in CI:

```sh
read -rs 'SENTRY_TOKEN?Token: ' && SENTRY_URL=https://sentry.io SENTRY_TOKEN=$SENTRY_TOKEN npm run record-fixtures; unset SENTRY_TOKEN
```

The token needs `org:read`, `project:read`, `event:read` and `event:write`; set `SENTRY_ORG` when
it reaches several orgs. The script rewrites every fixture file, recording the first page of each
endpoint and Sentry's project repos for the org's first project. People's names, usernames,
emails, avatars, login dates and timezone, and the token, are scrubbed before writing, but read
the diff before committing: it also shows API drift.

