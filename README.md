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

## Credits

The icon (`assets/icon.svg`, rendered to `assets/icon.png`) uses the `bug` icon from [Lucide](https://lucide.dev), ISC licence.
