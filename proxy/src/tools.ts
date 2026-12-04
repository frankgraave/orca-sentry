// The static tool list (spec §10.3, §10.6): every tool is advertised whether or not a worker is
// connected. Names and parameter names are part of the semver contract (§13.1).

type Schema = { type: 'object'; properties: Record<string, unknown>; required?: string[]; additionalProperties: false }
export type Tool = { name: string; description: string; inputSchema: Schema }

const issue = {
  type: 'string',
  description: 'The Sentry issue: a short id (PROJ-123), a numeric id or a sentry.io Sentry issue URL'
}
const org = {
  type: 'string',
  description: "The Sentry org slug (e.g. acme). Defaults to this worktree's Repo mapping; sentry_status lists the slugs"
}
const schema = (properties: Record<string, unknown>, required: string[] = []): Schema => ({
  type: 'object',
  properties,
  ...(required.length > 0 ? { required } : {}),
  additionalProperties: false
})

export const TOOLS: Tool[] = [
  {
    name: 'sentry_status',
    description:
      "The Orca instance this tool talks to, this worktree's repo and its Sentry Repo mapping, each Sentry Connection with its org slug and status, and the versions.",
    inputSchema: schema({})
  },
  {
    name: 'linked_issues',
    description: "The Sentry issues linked to this worktree (the ones it is fixing), with their status and whether one regressed since it was linked.",
    inputSchema: schema({})
  },
  {
    name: 'get_issue',
    description:
      'One Sentry issue: status, counts, releases, and from an event its exception, stack trace (in-app frames first, as repo paths), breadcrumbs, tags, request and context.',
    inputSchema: schema(
      {
        issue,
        org,
        event: { type: 'string', description: 'latest, oldest or an event id. Default: the URL\'s event, else the recommended one' },
        full_stacktrace: { type: 'boolean', description: 'All frames, system frames included. Default false' }
      },
      ['issue']
    )
  },
  {
    name: 'search_issues',
    description: "Up to 25 Sentry issues matching a Sentry search query, in this worktree's Sentry projects, or in all projects of `org`.",
    inputSchema: schema({
      query: { type: 'string', description: 'Sentry search syntax. Default is:unresolved' },
      sort: { type: 'string', enum: ['last_seen', 'first_seen', 'events', 'users'], description: 'Default last_seen' },
      org
    })
  },
  {
    name: 'list_events',
    description: "A Sentry issue's events, newest first: event id, time, release and environment. Use get_issue with `event` for one.",
    inputSchema: schema({ issue, org, limit: { type: 'integer', minimum: 1, maximum: 100, description: 'Default 25' } }, ['issue'])
  },
  {
    name: 'link_issue',
    description:
      "Links a Sentry issue to this worktree, as the thing it is fixing. Only Sentry issues from this repo's own Repo mapping can be linked.",
    inputSchema: schema({ issue, org }, ['issue'])
  },
  {
    name: 'unlink_issue',
    description: 'Removes the link between a Sentry issue and this worktree.',
    inputSchema: schema({ issue, org }, ['issue'])
  },
  {
    name: 'add_comment',
    description: "Posts a comment on a Sentry issue, under the Sentry token owner's name, marked as written via an Orca agent.",
    inputSchema: schema({ issue, org, text: { type: 'string', description: 'The comment, in Markdown' } }, ['issue', 'text'])
  }
]
