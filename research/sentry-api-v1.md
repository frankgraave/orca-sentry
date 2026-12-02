# What the Sentry API offers for v1

Research for issue #3, which is a ticket under the map in #1. Sources, checked 2026-12-02:

- **Source**: `getsentry/sentry` at master commit `f4f2d79` (2026-12-02). Older releases were checked by tag on raw.githubusercontent.com.
- **Docs**: docs.sentry.io, develop.sentry.dev.
- **Self-hosted**: `getsentry/self-hosted` releases. The latest is `26.11.0` (2026-11-18). Self-hosted ships monthly CalVer and each release pins the Sentry tag of the same name.

Labels used below:

- **Confirmed**: read in source or official docs.
- **Inferred**: follows from the source, but no doc or test states it.
- **Unclear**: not settled here.

Paths are given relative to `https://<host>/api/0`. Auth is always `Authorization: Bearer <token>`.

---

## 1. Personal auth token: scopes

**Confirmed: personal ("user") tokens carry scopes that the user picks when creating them.** The server checks those scopes against the user's membership in the organization. Each endpoint's `scope_map` lists the scopes it accepts. Sources: `src/sentry/api/bases/organization.py`, `api/bases/project.py`, `issues/endpoints/bases/group.py`.

| Need | Endpoint permission | Minimum scope |
|---|---|---|
| List orgs, projects, repos, code mappings | `OrganizationPermission` / `OrganizationIntegrationsLoosePermission` GET | `org:read` |
| Project repo links (`/projects/{org}/{proj}/repo/`) | `ProjectPermission` GET | `project:read` |
| Read issues, events, tags, activity, notes | `GroupPermission` / `OrganizationEventPermission` GET | `event:read` |
| Resolve, archive, assign, comment (PUT / POST) | `GroupPermission` PUT/POST | `event:write` |
| Delete an issue (not in v1) | `GroupDetailsPermission` DELETE | `event:admin` |
| Read releases | `OrganizationReleasePermission` GET | `project:read` or `project:releases` |
| Create a release (only if Orca ever creates one) | POST | `project:releases` |

**Recommended v1 scope set: `org:read project:read event:read event:write`.** Add `project:releases` only if Orca will create releases.

**Confirmed: the built-in `member` role already has all of these scopes:** `event:read/write/admin`, `project:read`, `project:releases`, `org:read` (`conf/server.py`, `SENTRY_ROLES`). So **none of the v1 triage actions need admin or manager rights.**

Caveat (confirmed in the docs): with Open Membership disabled, a member only sees projects of teams they belong to. Every list (issues, code mappings) is filtered to accessible projects.

**Watch out (confirmed):** `conf/server.py` has a `DEPRECATED_SCOPE_TRANSLATIONS` and `GRANULAR_SCOPES` rollout in progress. `org:read` is being split into granular scopes and is currently translated at request time. Tokens holding `org:read` keep working for now. Re-check before release.

## 2. Use org-scoped issue paths

**Confirmed:** every issue sub-endpoint is served under two paths:

- `/organizations/{org}/issues/{issue_id}/…`
- the legacy `/issues/{issue_id}/…`

The legacy unprefixed paths carry `@deprecated(CELL_API_DEPRECATION_DATE)`, set to **2026-05-15**. After that date they go through scheduled "brownouts" that reject requests (`api/helpers/deprecation.py`, `constants.py`). **Always use the org-scoped form.**

**Confirmed (by tag):** org-scoped issue URLs (`create_group_urls(...organization-group...)`) arrived between self-hosted **24.1.0 and 24.3.0**. That gives a natural **minimum self-hosted version of about 24.3** (24.6 to be safe).

## 3. Listing issues per project with filters

`GET /organizations/{org}/issues/` (public, `event:read`). Source: `issues/endpoints/organization_group_index.py`, `apidocs/parameters.py`.

- **`project`** (repeatable; project IDs), **`environment`** (repeatable), **`statsPeriod`** / **`start`** / **`end`**.
- **`query`**: Sentry search syntax. The default is `is:unresolved`; pass `query=` for everything. Useful terms:
  - `is:unresolved|resolved|ignored|archived`
  - `is:regressed|escalating|new|ongoing`: substatus. Confirmed, `is_filter_translation` in `issues/issue_search.py`.
  - `is:assigned|unassigned`, `assigned:me`
  - `lastSeen:-1h`, `firstRelease:`, `release:`
- **`sort`**: `date` (last seen), `new`, `trends`, `freq`, `user`, `recommended`.
- **`limit`**: maximum 100. **`expand`**, **`collapse`**, **`groupStatsPeriod`** (`""`, `24h`, `14d`, `auto`), **`shortIdLookup=1`**.
- **Rate limit (confirmed): this endpoint enforces its own limit even where the global limiter is off.** GET allows **10 req/s per user and per IP, and 20 req/s per org.**

There is also `GET /projects/{org}/{proj}/issues/`. It is marked **EXPERIMENTAL**, so prefer the org endpoint with `project=`.

Bulk mutate: `PUT /organizations/{org}/issues/?id=1&id=2` takes the same body as the single-issue PUT (section 6).

## 4. Issue detail, events, stack trace, breadcrumbs, tags

All of these are under `/organizations/{org}/issues/{id}/`.

| Purpose | Path | Publish status |
|---|---|---|
| Issue detail | `GET …/` | public |
| Single event | `GET …/events/{latest\|oldest\|recommended\|<event_id>}/` | public |
| Event list | `GET …/events/` (`full`, `query`, `environment`, period) | public |
| Tags summary | `GET …/tags/` | **private** (undocumented but callable) |
| Tag values | `GET …/tags/{key}/values/` | public |
| Activity | `GET …/activities/` | **private** |
| Hashes, stats, attachments, user feedback | `…/hashes/`, `…/stats/`, `…/attachments/`, `…/user-feedback/` | – |

- **Issue detail fields** include:
  - `status`, `substatus`, `statusDetails`
  - `assignedTo`, `firstSeen`, `lastSeen`, `count`, `userCount`
  - `firstRelease`, `lastRelease`
  - **`activity`** (inline, so the private activities endpoint is not needed), `seenBy`, `participants`
  - `permalink`, `shortId`, `culprit`, `metadata`, `project`
- **`recommended` event (confirmed by tag): present from 24.1.0.**
- **Event payload (confirmed, `api/serializers/models/event.py`)** has `entries[]`, `tags[]`, `contexts`, `context`, `user`, `sdk`, `release`, `dateCreated`, and the neighbour pointers `previousEventID` / `nextEventID`.
  - **Stack trace** lives in the entry `type: "exception"`: `data.values[].stacktrace.frames[]` with `filename`, `absPath`, `module`, `function`, `lineNo`, `colNo`, `inApp`, `context` (source lines) and `vars`.
  - **Breadcrumbs** are the entry `type: "breadcrumbs"` → `data.values[]`.
  - The request is the entry `type: "request"`.
- **Bonus for agents: `GET /projects/{org}/{proj}/stacktrace-link/`** (public). It takes `file`, `platform`, `commitId`, `absPath`, `module`, `package`, `lineNo` and `groupId`. It uses the code mappings to turn a frame into a repo source URL and returns the matching mapping config. With it Orca can map a frame to a path in a local worktree.

## 5. Comments (notes)

- `GET` / `POST /organizations/{org}/issues/{id}/comments/` (also `/notes/`).
- `PUT` / `DELETE …/comments/{note_id}/`.
- Body: `{"text": "...", "mentions": [...]}`. Scope `event:write` (POST).
- **Publish status is PRIVATE (confirmed).** The endpoint is stable and used by the UI, but it is not in the public docs or the OpenAPI schema. Treat it as "works, no compatibility promise".
- **Confirmed:** a note created with a personal token is attributed to the token's user (`acting_user(request.user)`).

## 6. Assign, ignore/archive, resolve: `PUT /organizations/{org}/issues/{id}/`

Public endpoint, scope `event:write`. Sources: `api/helpers/group_index/validators/*.py`, `update.py`, docs "Update an Issue".

- **Resolve:** `{"status": "resolved"}`
- **Resolve in next release:** `{"status": "resolved", "statusDetails": {"inNextRelease": true}}`. The shorthand `{"status": "resolvedInNextRelease"}` also works. See section 7.
- **Resolve in a release:** `{"status": "resolved", "statusDetails": {"inRelease": "<version>" | "latest"}}`
- **Resolve in a commit:** `{"status": "resolved", "statusDetails": {"inCommit": {"commit": "<sha>", "repository": "<repo name as in Sentry>"}}}`. The commit must **already exist in Sentry** (a `Commit` row), or the request fails with a validation error.
- **Unresolve:** `{"status": "unresolved"}`
- **"Ignore" and "Archive" are the same thing (confirmed).** The API status is `ignored`, and `substatus` says how:
  - `{"status": "ignored", "substatus": "archived_until_escalating"}`. This is the UI default "Archive".
  - `"archived_forever"`
  - `"archived_until_condition_met"`, combined with one of:
    - `statusDetails.ignoreDuration` (minutes)
    - `ignoreCount` + `ignoreWindow`
    - `ignoreUserCount` + `ignoreUserWindow`

  The windows are at most 7 days. The `muted` status is a legacy alias. **The map lists "ignore, archive" as two actions. They are one action with variants.**
- **Assign:** `{"assignedTo": "user:<id>" | "team:<id>" | "<username>" | "<email>" | ""}`. An empty string unassigns. The assignee options come from `GET /organizations/{org}/members/` (needs `member:read`, which `member` has) or the teams list (`team:read`).
- Other fields: `priority` (`low|medium|high`), `hasSeen`, `isBookmarked`, `isSubscribed`, `isPublic`, `merge`, `discard`, `snoozeDuration`.

## 7. Releases and "resolved in next release"

- List releases: `GET /organizations/{org}/releases/?project=<id>&query=&per_page=` (public, `project:read`).
- Release detail: `/organizations/{org}/releases/{version}/`.
- Issues resolved in a release: `/organizations/{org}/releases/{version}/resolved/` (private).

**How `inNextRelease` works (confirmed, `update.py` `handle_resolve_in_release` and `status_details.py`):**

1. **Single project only.** A multi-project bulk request raises `MultipleProjectsError`, which returns 400.
2. **The project needs at least one release already.** If it has none, validation fails with *"No release data present in the system to form a basis for 'Next Release'"* (400). **Orca's resolve-on-merge needs a fallback for projects without releases**, such as a plain `resolved` or an error the user can see.
3. Sentry stores a `GroupResolution`:
   - type `in_next_release`, status `pending`, anchored to the project's current latest release
   - the group status becomes `resolved`
   - an activity `set_resolved_in_release` with `version: ""`
4. **Semver projects:** Sentry treats the issue as resolved in any release greater than the issue's current release version. The resolution is converted to `in_release` right away.
5. **Date-ordered projects:** if a newer release already exists, Sentry resolves in that one. Otherwise the resolution stays pending until the next release is created.
6. **Orca does not have to name or know the release.** It only sends `inNextRelease: true`. The user's CI must create releases (sentry-cli, `SENTRY_RELEASE`) and tag events with them for the regression logic to work.

**Alternative (inferred):** `inCommit` with the merge SHA ties the resolution to the release containing that commit. This is more precise, but only works if Sentry already knows the commit through the SCM integration or `set-commits`. At PR-merge time that usually isn't true yet. **`inNextRelease` is the robust default.**

## 8. Regressions

**Confirmed (`event_manager.py` `_handle_regression`):** a regression happens when a new event arrives for a **resolved** issue. The event's release must not be covered by the `GroupResolution`, and there must be no pending commit resolution. When that happens, Sentry:

- sets `status=unresolved` and `substatus=regressed`, and updates `active_at` and `last_seen`
- writes **Activity `set_regression`** (type 6) with the release
- records `GroupHistoryStatus.REGRESSED`
- fires the `issue_unresolved` signal, which becomes the webhook `issue.unresolved` with `substatus: "regressed"`

**Confirmed:** with `inNextRelease`, events from the old or current release do **not** count as a regression. Only events from a newer release do (`GroupResolution.has_resolution`).

**Confirmed (constant):** `issues/ongoing.py` `TRANSITION_AFTER_DAYS = 7`. A `regressed` issue auto-transitions to `ongoing` after 7 days (activity `auto_set_ongoing`). The task that does this was not read here, so the trigger is **inferred**.

**Detecting it by polling:**

- **For the issue list:** `query=is:regressed` (substatus filter), optionally with `lastSeen:-<period>`.
- **For a Linked issue:** poll `GET /organizations/{org}/issues/{id}/`. Compare `status`/`substatus` with the last known state, or look for a new `set_regression` entry in the inline `activity`. Because of the 7-day decay, **the activity entry is the durable signal. `substatus` alone is not enough.**

## 9. Repository links and code mappings: can a Repo mapping be derived automatically?

**Endpoints (all confirmed, all public):**

1. **`GET /organizations/{org}/repos/`** (`org:read`; also accepts `org:ci`). Lists repos connected to the org.
   - Query: `query` (name contains), `status` (default `active`), `integration_id`.
   - Response fields: `id`, `name` (e.g. `owner/repo`), **`url`** (e.g. `https://github.com/owner/repo`), `provider {id, name}` (e.g. `integrations:github`), `status`, `integrationId`, `externalSlug`, `externalId`, `dateCreated`.
2. **`GET /organizations/{org}/code-mappings/`** (`org:read`; `?project=`, `?integrationId=`, cursor, `per_page`). Present on self-hosted since at least 23.6.
   - Response fields: `id`, **`projectId`, `projectSlug`, `repoId`, `repoName`**, `integrationId`, `provider`, `stackRoot`, `sourceRoot`, `defaultBranch`, `automaticallyGenerated`.
   - Results are filtered to projects the user can access.
3. **`GET /projects/{org}/{proj}/repo/`** (`project:read`, public since 2026-05-28). Lists project↔repo links (the new `ProjectRepository` table).
   - Response fields: `repositoryId`, `repoName`, `externalId`, `integrationId`, `providerKey`, and `source` ∈ `manual | scm_onboarding | auto_event | auto_name_match | seer_preference`.
   - Code mappings now hang off this link too.
   - **Not in self-hosted before 26.6.0** (confirmed: absent at tag 26.5.0, present at 26.6.0).

**Answer: yes, with the `org:read` scope (any member), when the org has an SCM integration.**

Algorithm (inferred, built from the confirmed fields):

1. Normalise Orca's git remote, e.g. `git@github.com:owner/repo.git` → `github.com/owner/repo`.
2. Match it against `repos[].url`, or failing that `provider + name` / `externalSlug`. This gives a `repoId`.
3. Get the candidate projects:
   - **`code-mappings` filtered by `repoId` → `projectId`s**. This works on all supported versions.
   - Plus `projects/{p}/repo/` links on 26.6+. This needs one call per project; there is no org-wide endpoint for these links.
4. Use the result:
   - Exactly one project: map it automatically.
   - Several projects (monorepo: one repo, many projects): let the user choose, or map to all.
   - No projects: fall back to manual selection.

**Limits (confirmed or inferred):**

- **Code mappings exist only when the org connected an SCM integration (GitHub, GitLab, Bitbucket, Azure DevOps, Perforce) and someone created mappings.** Sentry can auto-create them (`automaticallyGenerated`, `derive-code-mappings`, `issues/auto_source_code_config`), but only for some platforms and providers. Repos added via the legacy commit-tracking plugins have no `integrationId`, so they can't have code mappings.
- **Self-hosted (inferred):** the GitHub integration needs an admin to register a GitHub App and set `github-app.*` in `config.yml`. That GitHub App also needs a webhook URL that GitHub can reach. Many self-hosted installs skip this, so **expect manual fallback to be common on self-hosted**.
- The `repos` list includes repos with no mapping, so "repo found, no projects" is a normal case.

## 10. Webhooks vs polling

**Webhooks (confirmed):** Sentry only sends webhooks through Sentry Apps (internal or public integrations).

- Resources: `issue` (`created`, `resolved`, `assigned`, `archived`/`ignored`, `unresolved`), `error`, `comment`, `event_alert`, `metric_alert`, `installation`, `seer`, `preprod_artifact` (`sentry_apps/utils/webhooks.py`).
- Requests are signed with `Sentry-Hook-Signature` (HMAC-SHA256 with the client secret), and the receiver must respond within 1 second.
- **Creating an internal integration needs `org:write` or `org:admin`** (`SentryAppsPermission` POST). That is manager or owner, not member.
- **Inferred:** the webhook URL must be reachable from the Sentry server. sentry.io cannot reach a desktop Orca client, so **webhooks need a public relay or tunnel**. That doesn't fit v1 (personal token, no public endpoint, any user). On self-hosted inside a LAN it could work, but only if an org admin sets it up.

**Polling: the v1 answer.**

- **List refresh:** `GET /organizations/{org}/issues/?project=…&query=is:unresolved&sort=date&limit=100`. Stop paging once `lastSeen` is older than the last poll.
- **Regressions:** add `query=is:regressed` to the list poll (see section 8).
- **Linked issues:** `GET /organizations/{org}/issues/{id}/` for each.
- Budget the polling against the **10 req/s per user** limit on the issue index.

## 11. Pagination

**Confirmed (`api/base.py`):** cursor-based pagination through the `Link` header:

```
<…?cursor=0:100:0>; rel="previous"; results="false"; cursor="0:100:0",
<…?cursor=0:100:1>; rel="next"; results="true"; cursor="0:100:1"
```

Follow `rel="next"` only while `results="true"`. The `X-Hits` and `X-Max-Hits` headers are exposed on some endpoints. Page size is `limit` (issues, maximum 100) or `per_page` (most other endpoints, typically up to 100).

## 12. Rate limits

**Confirmed (docs and `middleware/ratelimit.py`):** these response headers are sent:

- `X-Sentry-Rate-Limit-Limit`, `-Remaining`, `-Reset` (epoch seconds)
- `-ConcurrentLimit`, `-ConcurrentRemaining`

A request over the limit gets **429**. Limits apply per endpoint, per category (IP, user, org), with a concurrent limit on top.

**Confirmed (source):** `enforce_rate_limit` defaults to `settings.SENTRY_RATELIMITER_ENABLED`, which is `False` in the open-source default config. Only endpoints that set `enforce_rate_limit = True` are limited (e.g. the issue index: 10/s per user, 20/s per org).

**Inferred:**

- **Self-hosted** uses `RedisRateLimiter` (`self-hosted/sentry/sentry.conf.example.py`) but keeps the global flag off. So most endpoints there have **no limit and send no headers**. Only the explicitly limited endpoints do.
- **sentry.io** turns limits on more broadly. Its exact numbers are not public.

**Client rule:** read the headers when they are present, back off on 429 using `-Reset`, and keep concurrency low (2–3).

## 13. Self-hosted differences (summary)

| Capability | First self-hosted with it | Status |
|---|---|---|
| Code mappings, derive-code-mappings, repos list | ≤ 23.6.0 | confirmed |
| `events/recommended/` | 24.1.0 | confirmed |
| Org-scoped `/organizations/{org}/issues/{id}/…` | 24.3.0 (absent in 24.1.0) | confirmed |
| `substatus` / archive-until-escalating | ~23.x (escalating rolled out 2023) | inferred |
| `/projects/{org}/{proj}/repo/` (ProjectRepository) | 26.6.0 | confirmed |
| Legacy `/issues/{id}/` brownouts | sentry.io after 2026-05-15; self-hosted unclear | unclear |

- **Same API, version lag only.** Self-hosted runs the same codebase at a monthly snapshot. "Self-hosted lags" means "missing endpoints newer than the installed version", plus features gated by flags that getsentry turns on only for SaaS.
- Feature-flag gated behaviour, such as `organizations:release-resolution-finalized-order`, may differ between installs. That is **unclear per install**.
- **Suggested floor: self-hosted ≥ 24.6.0.** Feature-detect `projects/{p}/repo/` (a 404 means skip it).

## Open / unclear

- Exact sentry.io rate-limit numbers for each endpoint (not public).
- Whether self-hosted ever enables brownouts of the legacy issue paths. Moot if Orca uses org-scoped paths.
- When `org:read` stops being accepted as the granular-scope migration progresses (`DEPRECATED_SCOPE_TRANSLATIONS`).
- The private endpoints Orca would use (notes, tags summary, activities) carry no compatibility promise.
