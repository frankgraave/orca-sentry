# orca-sentry

An Orca plugin that connects Orca to Sentry. Unofficial: not affiliated with or endorsed by Sentry.

Status: in development. The build follows [`docs/spec/v1.md`](docs/spec/v1.md); decisions are tracked as GitHub issues.

## Layout

- `orca-plugin.json`: the manifest (spec §3.1).
- `src/worker.ts`: the worker, `activate(orca)` (spec §3.2).
- `src/panel.tsx`: the right-sidebar components panel (spec §7).
- `src/protocol.ts`: the panel ⇄ worker contract (spec §7.7).
- `src/*.test.ts(x)`: `mountWorker` and `mount` tests; `src/panel.check.ts`: `defineCheck` scenarios (spec §12).

Orca transpiles the TypeScript when it loads, so there is no build step.

## Develop

```sh
orca plugin types .        # writes the typings to .orca/types (ignored by Git)
npx -p typescript tsc -p . --noEmit
orca plugin validate .
orca plugin test .
orca plugin check .
orca plugin dev watch .    # loads this folder into Orca and streams its logs; Ctrl-C unloads it
```

CI runs validate, test and check on every pull request (`.github/workflows/ci.yml`).

## Fake Sentry and fixtures

Tests talk to a fake Sentry server (`test/fake-sentry/fake-sentry.ts`, spec §12.1) instead of
sentry.io. `startFakeSentry()` starts it on a free localhost port. Every route it knows answers
its recorded fixture from `test/fixtures/sentry/`, with `links.regionUrl` and the `Link` paging
URLs pointing back at the fake, so region calls and pagination reach it too. A test changes what a
route answers with `set(route, body)`, queues one-off failures (429 with
`X-Sentry-Rate-Limit-Reset`, 5xx, 401, 403, 400 with a body) with `fail(route, response)`, and
reads what was sent from `requests`.

The fixtures are recorded from a dedicated sentry.io test org by hand, never in CI:

```sh
read -rs 'SENTRY_TOKEN?Token: ' && SENTRY_URL=https://sentry.io SENTRY_TOKEN=$SENTRY_TOKEN npm run record-fixtures; unset SENTRY_TOKEN
```

The token needs `org:read`, `project:read`, `event:read` and `event:write`; set `SENTRY_ORG` when
it reaches several orgs. The script rewrites every fixture file. People's names, usernames,
emails and avatars, and the token, are scrubbed before writing, but read the diff before
committing: it also shows API drift.

## Credits

The icon (`assets/icon.svg`, rendered to `assets/icon.png`) uses the `bug` icon from [Lucide](https://lucide.dev), ISC licence.
