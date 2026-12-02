# Triage inbox UX for the Sentry panel

Research for issue #6 (Panel and triage UX), a ticket under the map in #1. The user picked prototype variant C, "Triage inbox" (`prototype/sentry-panel-prototype/src/variants.tsx`, `VariantC`), and said it needs work. This note collects what Sentry, Linear, GitHub and Nielsen Norman Group say about triage inboxes and turns it into concrete changes to variant C. The changes stay within what an Orca components panel can do.

Sources were checked on 2026-12-02. Labels used below:

- **Confirmed**: stated in the cited source.
- **Inferred**: follows from a source, but no source says it outright.
- **Opinion**: a design judgement made here. It is tied to a source or a constraint, but nothing proves it.
- **Unclear**: not settled here; check before building.

Vocabulary follows `GLOSSARY.md`: Connection, Repo mapping, Sentry issue, Linked issue, Regression.

---

## Constraints that shape every recommendation

From the Orca plugin authoring references (`skill-guides/orca-plugin-authoring/references/`) [O1][O2][O3]:

- **Fixed components only** [O1]: Stack, Row, Text, Heading, Button, IconButton, Badge, Card, List/ListItem (with `current`), Input, Switch, Select, RadioGroup, Checkbox, Collapsible, Tabs, Table (with `selectionMode`), Tree, CodeView, KeyValue, Callout, Skeleton, Spinner, EmptyState, RelativeTime, Progress, Box, and similar. There are no menus, popovers or toasts, and no custom CSS. A Select holds at most 500 options.
- **No key handling inside a panel.** Shortcuts exist only as `contributes.keybindings`, and they run plugin **commands** [O2]. A command without a built-in `action` runs in the **worker** (`commands.register`) [O2][O3]. The worker reaches the panel through `orca.panels.post` (heard in the panel with `plugin.on`), or through storage-persisted atoms that both sides see [O1][O3]. A chord can be bound once per platform, and `Mod` means Cmd on macOS and Ctrl elsewhere [O2].
- **No badge on the activity-bar icon and no per-worktree badge.** A **status bar item** exists: it has text, an icon and a tone, can be updated from the worker, and runs a command when pressed [O2][O3].
- **The worker can** open a file in an editor (`editor.open`), open a workspace (`workspace.open`), create a worktree with an agent (`workspace.create`, `agent.launch`) and show desktop notifications [O3]. The panel can call `shell.openExternal` from a press [O1].
- **Agents get Sentry through MCP tools, not the panel** (#5). The panel serves the person.
- Decisions from #4 that apply here: each Connection has the status OK, Rejected or Unreachable. Rejected gives a status bar warning that opens the panel, plus a "Token rejected – replace token" message. Unreachable shows the last data with "last updated X min ago" and raises no alarm.

From the Sentry API research (branch `research/sentry-api-v1`, `research/sentry-api-v1.md`) [A1]:

- The issue list takes `sort` = `date`, `new`, `trends`, `freq`, `user`, `recommended`, and `query` with `is:unresolved|regressed|escalating|new|ongoing|archived`, `assigned:me`, `is:unassigned` (§3).
- Archive is `status=ignored` with substatus `archived_until_escalating` (the default), `archived_forever` or `archived_until_condition_met`, the last combined with a duration, a count or a user count, each window at most 7 days (§6).
- Resolve-in-next-release is `inNextRelease: true`. It needs an existing release (§7).
- Regression is the `set_regression` activity. The `regressed` substatus decays to `ongoing` after 7 days (§8).

---

## 1. Queue model

### What the sources say

- **Sentry's states** (Confirmed [S1]): New ("created in the last 7 days"), Ongoing, Escalating ("exceeded its forecasted event volume"), Regressed ("a resolved issue that's come up again"), Archived, Resolved. New, Regressed and Escalating become Ongoing after 7 days.
- **Sentry's "For Review" / Review List** (Confirmed [S1][S2][S7]): "new, regressed, or unresolved issues that haven't been marked as reviewed yet". Archiving or resolving "will also change its status and mark it as reviewed", which removes the issue from the list [S1]. Sentry's own pitch for it: "the only thing you need to look at when you pop into Sentry", with the goal to "remove any ambiguity around if an issue should be addressed, by whom, and in what priority order" [S7]. Sentry's 2023 tab bar was Unresolved, For Review, Regressed, Escalating, Archived [S8].
- **Default list** (Confirmed [S2]): "The **Feed** shows all unresolved issues (`is:unresolved`) by default." The default view shows high, medium and low priority [S3].
- **Sort options** (Confirmed [S2]): Recommended ("the issues most relevant to you are shown first"), Last Seen, Age ("newest issues first"), Trends ("new issues and escalating issues … are shown first"), Events, Users. **Recommended replaced Last Seen as the default sort** in July 2026 [S9]. It weighs recent spikes, long-running problems and new issues, and it differs per user [S9].
- **Linear Triage** (Confirmed [L1]): an item leaves triage when it is accepted, declined, marked duplicate or snoozed. **Snooze hides it "until a time you choose or new activity occurs, whichever comes first."** A team can require priority to be set before an item leaves Triage.
- **Linear Inbox** (Confirmed [L2]): a snoozed item "reappears in Inbox" when its time comes. A **Priority** tab sits next to everything else.
- **GitHub Notifications** (Confirmed [G1]): "Done" "removes the notification from your inbox". "Save" keeps it. Default filters are "assignments, threads you're participating in, review requests, and direct or team @mentions."

### Recommendations

1. **Use four queues instead of five, and make "Needs attention" the default.** (Opinion, based on [S1][S7][L2])
   - **Needs attention** (default): unresolved, with substatus New, Regressed or Escalating, minus what this person skipped (see 1.3). This is Sentry's For Review / Review List idea ("the only thing you need to look at") [S7], built from substatus filters the API supports [A1 §3].
   - **Unresolved**: everything `is:unresolved`, the same as Sentry's Feed [S2].
   - **Assigned to me**: `assigned:me is:unresolved`, the same role as GitHub's "assignments" default filter [G1].
   - **Linked to this worktree**: Linked issues of the focused worktree, whatever their status. This queue is the reason the panel lives in Orca. It must also show resolved issues, so a Regression on a Linked issue is visible here.
   - **Drop "Regressions" and "New" as separate queues.** Each issue in Needs attention carries a badge (New, Regressed, Escalating) instead. Sentry's Review List also groups "regressions, new critical issues, and previously ignored issues that can't be ignored anymore" in one list [S7]. Five radio options with counts don't fit a 320 px sidebar. Put the queue in a **Select** with counts in the option labels (Opinion, constraint [O1]).
   - Unclear: Sentry's own `is:for_review` depends on a "mark reviewed" state. The current `PUT` issue serializer has no reviewed or inbox field, only `hasSeen` [S12]. Neither the current master source nor the docs settle whether `for_review` can be read or written over the API. That is why this note builds Needs attention from substatus rather than from `is:for_review`.

2. **Which actions take an item out of which queue** (Opinion, based on [S1][L1][G1]):

   | Action | Needs attention | Unresolved | Assigned to me | Linked |
   |---|---|---|---|---|
   | Resolve (any variant) | leaves | leaves | leaves | stays, shown as Resolved |
   | Archive (any variant) | leaves | leaves | leaves | stays, shown as Archived |
   | Assign to me | leaves (it has an owner) | stays | enters | n/a |
   | Assign to someone else | leaves | stays | leaves | n/a |
   | Fix in worktree / Link | leaves | stays | n/a | enters |
   | Skip | leaves for this person (snooze) | stays | stays | n/a |

   The rule: **Needs attention empties once someone owns the issue, it is linked to a worktree, or it is resolved or archived.** This matches Linear's "accept" moving an item out of Triage [L1] and Sentry's "remove any ambiguity … by whom" [S7]. A regression or escalation brings the issue back on its own, because Sentry sets the substatus again [S1][A1 §8].

3. **Make Skip a persisted snooze that also ends on new activity.** (Opinion, based on Linear's snooze [L1][L2])
   - Store skips per person in plugin storage (`persist: 'storage'` or `'plugin'` [O1]), keyed by Sentry issue id, with a time.
   - A skipped issue returns after 24 hours **or** as soon as its substatus turns Regressed or Escalating, "whichever comes first" (Linear's rule [L1]).
   - Show "3 skipped · Show" as a Text/Link under the queue, so skipping never hides anything for good (NN/g: make the way to secondary items obvious [N1]).
   - Skip stays local and never writes to Sentry. Sentry's archive is the shared "not now". Skip is "not me, not now".

4. **Sort order per queue** (Opinion, based on [S2][S9][A1 §3]):
   - Needs attention: `sort=recommended` where the server supports it, otherwise `sort=trends` ("new issues and escalating issues … first" [S2]). Unclear: whether self-hosted ≥ 24.6 accepts `recommended`, since it shipped in July 2026 [S9]. Detect support and fall back.
   - Unresolved: the same default as Sentry (Recommended, otherwise Last Seen [S9]).
   - Assigned to me and Linked: `sort=date` (last seen). These queues are your own work, and "what happened most recently" is the useful order.
   - Offer a sort Select (Recommended, Last seen, Age, Trends, Events, Users [S2]) inside a "View options" Collapsible, not in the header. Most people never change it (NN/g progressive disclosure [N1]).

5. **Counts.** Put a count in each queue option, such as "Needs attention (7)". Put the Needs attention count, or the regression count, in the status bar item, since the activity-bar icon can't show a badge [O2] (see §5). Unclear: whether the issue list returns a total-hits header that saves fetching every page. Until that is verified, show "100+" when a page is full.

---

## 2. The single-issue card at narrow width

### What the sources say

- Sentry's issue header shows "high-level information about the issue": the error message, times seen and users affected, plus the workflow actions "assign it to yourself or a teammate, set its priority, resolve or archive it" (Confirmed [S4]).
- First and last seen show "the first and last release where the issue was seen" (Confirmed [S4]).
- The stack trace "shows you the line of code that the event errored on" and is "the most important piece of information" for grouping (Confirmed [S4][S5]).
- Sentry shows **only in-app frames by default** and puts the rest behind "Show [x] more frame(s)" toggles (Confirmed [S10]; per-frame toggles since 2023-07-31).
- Suspect commits show "the most recent commit to the code in your stack trace". They need an SCM integration and code mappings (Confirmed [S11]).
- Progressive disclosure: "Initially, show users only a few of the most important options". **Two levels at most**. "It must be obvious how users progress" to the second level (Confirmed [N1]).

### Recommendations

Above the fold, top to bottom (Opinion, based on [S4][N1]):

1. **One status line**: a substatus Badge (New, Regressed, Escalating or Ongoing, with tone danger for Regressed, warning for Escalating, accent for New), a priority Badge (High/Medium/Low [S3]), then the short id and project in muted xs text. Badges let one queue carry what used to be three queues (§1.1).
2. **Title** as a Heading level 3, and the **culprit** under it as muted text. The prototype puts the culprit inside the stack trace block. Move it up: in a narrow column it is the fastest answer to "where in my code?".
3. **One stats line**: "1.2k events · 340 users · last seen `<RelativeTime>` · in 2.4.1". The prototype shows "last {release}" without a time. Use `RelativeTime` [O1] so it stays current. Leave the trend sparkline text in, or replace it with "↑ 3× vs last 24h" when the issue is escalating (Opinion: a text ratio reads better than an ASCII sparkline at xs size).
4. **Regression context, only when it applies**, as a Callout (tone danger): "Regressed in 2.4.1 · was resolved in 2.4.0 by Sanne, 3 days ago". The data is the `set_regression` activity and the earlier resolution [A1 §8]. This is the one question a Regression raises ("didn't we fix this?"), so it belongs above the fold.
5. **Top in-app frames only**: the topmost 3–5 in-app frames in a `CodeView` with `maxHeight="sm"`. A "Full stack trace" Collapsible below holds all frames and the "System frames" Switch. This copies Sentry's in-app-first default [S10]. The prototype's always-visible full trace with the switch at the top uses a lot of height.
6. **Open frame in this worktree**: a small Button "Open src/lib/money.ts:42" for the top in-app frame. It sends a `plugin.request` to the worker, which calls `editor.open` [O3]. The prototype only promises this in a footnote. Opinion: of everything in the card, this is what saves a developer the most time.
7. **The primary action** (§3).

Collapsed (second level, one Collapsible each, as NN/g's two-level limit allows [N1]):

- Full stack trace (all frames, System frames switch).
- Breadcrumbs.
- Tags and details (KeyValue: first seen with release, last seen with release, environments, assignee, Linked worktrees).
- Suspect commit, only when Sentry returns one [S11].
- Comments (N), with the comment box.

Don't nest Collapsibles inside Collapsibles. That would be a third level, and NN/g reports such designs "typically have low usability" [N1].

---

## 3. Primary action and triage actions

### What the sources say

- Resolve variants (Confirmed [S1]): plain **Resolve** ("treats any later event as a regression"), **next release**, **current release**, **another existing release**, and **in a commit or pull request**.
- Archive variants (Confirmed [S1][A1 §6]): **until escalating** (the default), **forever**, **for a set period**, **until it occurs N more times**, **until N more users are affected**. The windows are at most 7 days.
- The map (#1) already sets the default for the fix path: when a PR is merged, the issue is "resolved in next release".
- NN/g on drop-downs: command menus "are different from the attribute-selection menus", and Apple "explicitly recommends to not use dropdown menus for commands" (Confirmed [N4]).
- NN/g on safety: "do go to great lengths to provide undo". Don't overuse confirmations, because "if you cry wolf too many times, people will stop paying attention" (Confirmed [N3]).

### Recommendations

1. **"Fix in worktree" is the only solid (primary) button.** It sits directly under the frames. (Opinion, based on the plugin's purpose in #1)
   - If the issue is **already linked to a worktree**, replace it with "Open worktree `fix/cart-total-nan`" (worker `workspace.open` [O3]). Keep "Fix in another worktree" as a ghost button, because Linked issues are many-to-many (`GLOSSARY.md`). This prevents starting a second fix by accident.
   - Keep the inline start form. Open it with name, agent and prompt already filled in and the focus on "Create worktree", so one press is enough. Remember the last agent, as the prototype already does with `persist: 'plugin'`.
   - On create: link the issue, which takes it out of Needs attention (§1.2), and move to the next item.

2. **Turn the Resolve and Archive Selects into Buttons with Sentry's default, and put the variants behind "More".** (Opinion, based on [N4][S1])
   - The Row shows `[Resolve]` `[Archive]` as outline buttons. "Archive" means until escalating, which is Sentry's default [S1]. "Resolve" is plain resolve, because the fix path already handles resolve-in-next-release on merge (#1).
   - A ghost `More…` button opens an inline second row (the same pattern as the start form) with: "Resolve in next release", "Resolve in current release", "Archive forever", "Archive for 24 h", "Archive until 100 more events". These are commands, so they are buttons, not Select options [N4]. Hide "Resolve in next release" when the project has no releases, because the API needs one [A1 §7].
   - Leave out "another existing release" and "in commit" from the panel. Both need a release or commit picker, and "Open in Sentry" covers them (Opinion; NN/g: rarely used items go to the secondary level [N1]).

3. **Assign and priority stay as Selects, because they choose a value.** The Select shows the current value ("Unassigned", "Frank Graave", "#frontend"; "High"), which is the attribute-selection use NN/g endorses [N4]. Put "Assign to me" first, then the suggested assignee from suspect commits or ownership when Sentry offers one [S11], then teams, then members. Load the member and team lists lazily, since Select caps at 500 options [O1].

4. **Undo instead of confirmation.** After Resolve, Archive or Assign, show a Callout above the card: "Resolved WEB-123 · Undo". It stays until the next action (there are no toasts [O1]). Undo sends the inverse `PUT` (status `unresolved`, or the previous assignee). No confirmation dialogs for these actions, since all of them can be reversed [N3]. The prototype's "Prototype: would send" Callout is the right slot for this.

5. **Link / Unlink and Open in Sentry** become ghost buttons in one Row at the bottom of the card. They are secondary and rarely used.

---

## 4. Navigation and speed

### What the sources say

- Linear: `J`/`K` or arrows move through Inbox, `H` snoozes, `1`/`2`/`3` accept, decline and mark duplicate in Triage (Confirmed [L1][L2]).
- GitHub: `E` "Mark as done", `Shift+U` unread, `Shift+I` read, `Shift+M` unsubscribe (Confirmed [G2]). GitHub supports bulk triage: "select the items and use the 'More options' drop-down" [G1].
- Sentry supports bulk priority changes in the stream [S3], and the API has a bulk `PUT` with the same body as a single update [A1 §3].

### Recommendations

1. **Advance on act.** After any action that takes the issue out of the current queue, show the next issue automatically (GitHub "Done" removes the item [G1]). Keep a single `Next` IconButton and the "x of y" counter. Drop `Previous`: in an inbox that loses items as you work, "previous" is hard to define, and the Up next list covers jumping back. (Opinion)
2. **Shorten Up next** to the next 5 items, with a "Show all (N)" Link, and mark the shown issue with `ListItem current` [O1]. Each row: "Regressed · WEB-123 · title" as the title, and "1.2k events · 3 min ago" as the description. Put the substatus first, because it is the deciding fact when you scan. (Opinion)
3. **Keyboard shortcuts through commands.** This works, with caveats (Inferred from [O2][O3]):
   - Contribute commands such as `sentry.next`, `sentry.skip`, `sentry.fixInWorktree`, `sentry.resolve`, `sentry.archive`, `sentry.assignToMe`, `sentry.openInSentry`, and bind them in `contributes.keybindings`.
   - The worker handler updates the shared state: the current index or id in a `persist: 'storage'` atom, or an `orca.panels.post('sentry.command', …)` that the panel hears with `plugin.on` [O1][O3]. The panel then does what it would do on a press.
   - Caveats: bindings are **global** (`when` can only be `global` or `workspace` [O2]), so single letters like Linear's `J`/`H` can't be used. Use `Mod+Alt+<key>` chords and expect conflicts. A command fires even when the panel is hidden. The handler should then do nothing, or say "Open the Sentry panel first". `sidebar.right.toggle` toggles the sidebar and could close it, so don't rely on it to reveal the panel. `shell.openExternal` needs a press in the panel [O1], so "Open in Sentry" by keyboard has to go through the worker. Unclear: whether the worker can open URLs.
   - Ship the commands **without default keybindings**, or with one or two (Next, Skip), and let people bind the rest. Every command is also reachable from Orca's command palette [O2]. (Opinion)
4. **No bulk actions in v1.** The card shows one issue at a time on purpose. The common bulk case, "archive this noisy cluster", belongs in Sentry's own stream, which supports it [S3]. If it is needed later, a "List mode" with a `Table` using `selectionMode="multiple"` [O1] and the bulk `PUT` [A1 §3] can add it without changing the card. (Opinion)

---

## 5. Signals and states

### What the sources say

- "systems should always keep users informed about what is going on". "A lack of information often equates to a lack of control" (Confirmed [N2]).
- Empty states: "Do not default to totally empty states". Don't show "No records" while loading, because it is a "misleading system-status message". "Provide direct pathways … to getting started" (Confirmed [N5]).
- Sentry's escalating detection is algorithmic, and escalated issues were "3X more likely to get resolved" in beta (Confirmed [S8]). Sentry raises priority automatically on escalation [S3].

### Recommendations

1. **Status bar item as the passive signal** [O2][O3] (Opinion, constraint):
   - Normal: icon `bug`, text "Sentry 7" (the Needs attention count for the focused worktree's repo), tone neutral.
   - A **Linked issue of the focused worktree regressed**: tone danger, text "Sentry: WEB-123 regressed". Pressing it opens the panel on the Linked queue. This is the strongest signal the plugin can give, because there are no per-worktree badges [O2].
   - Connection **Rejected**: tone warning, "Sentry: token rejected" (already decided in #4).
2. **"Last synced" in the panel header** as muted text: "Updated `<RelativeTime>`" next to a refresh IconButton. When a Connection is Unreachable it becomes "Updated 17 min ago · retrying" with tone warning, which is #4's "no alarm" rule [N2].
3. **Distinguish the empty states.** Each one gets a pathway [N5]:
   - Loading the first time: `Skeleton` for the card, never EmptyState [N5].
   - Queue empty: "Nothing needs attention" with check icon, plus "3 skipped · Show" when there are skips, plus a "View all unresolved" Link.
   - Repo has no Repo mapping: "This repo isn't linked to Sentry", with Buttons "Map to a Sentry project" (opens Repos settings) and "Not using Sentry".
   - Repo marked "Not using Sentry": a short note plus "Use Sentry for this repo".
   - No Connection at all: "Connect Sentry", with a button for the Add Connection form.
   - Connection Rejected: Callout danger "Token rejected – replace token", with the last data dimmed or hidden (#4).
   - A failed triage write: a Callout danger naming the issue and the action, with "Retry". Never fail silently [N2].
4. **Mark regressions and new issues on every row, not through queues.** Use the badge on the card and the substatus prefix in Up next rows (§2.1, §4.2). Escalating gets its own badge, because Sentry says it is the most actionable signal [S8].
5. **Repo Select**: default to the focused worktree's repo, and hide the Select entirely when only one repo is mapped. Keep "All mapped repos" as the last option. (Opinion: in a narrow column, a control that offers no choice is just noise.)

---

## Prioritized change list for variant C

| # | Change | Why (source / constraint) |
|---|---|---|
| 1 | Default queue "Needs attention" (New + Regressed + Escalating, minus owned, linked or skipped). Queue picker becomes a Select with counts. Drop the Regressions and New queues and show badges instead | [S1][S7][L2]; 320 px width [O1] |
| 2 | An item leaves Needs attention on resolve, archive, assign or link. Advance to the next item automatically | [S1][L1][G1] |
| 3 | Skip = persisted personal snooze, 24 h or until regression/escalation, with "N skipped · Show" | [L1][L2][N1] |
| 4 | Card above the fold: badges, title, culprit, stats with RelativeTime and release, regression Callout, top 3–5 in-app frames, "Open file in worktree" | [S4][S10][A1 §8][O3] |
| 5 | "Fix in worktree" is the only primary button. It becomes "Open worktree X" once linked | #1 purpose; many-to-many [GLOSSARY] |
| 6 | Resolve and Archive become Buttons with Sentry's defaults, with variants behind an inline "More…". Assign and Priority stay Selects | [N4][S1][A1 §6–7] |
| 7 | Undo Callout after each write, no confirmations | [N3] |
| 8 | Status bar item: count, regression of a Linked issue, token rejected | [O2][O3]; #4 |
| 9 | Distinct empty, loading and error states, each with a pathway. "Updated X ago" plus refresh | [N2][N5]; #4 |
| 10 | Plugin commands for next, skip, fix, resolve, archive and assign. Few or no default keybindings | [O2][O3]; [L1][G2] |
| 11 | Sort defaults per queue, with a sort Select tucked into "View options" | [S2][S9][N1] |
| 12 | No bulk actions in v1 | Opinion; [S3][A1 §3] for later |

## Open / unclear

- Whether `is:for_review` and "mark reviewed" can be read or written through the API. The current `PUT` serializer has no such field [S12].
- Whether self-hosted ≥ 24.6 supports `sort=recommended` [S9].
- Whether the issue list returns a total count (a hits header), for queue counts without paging.
- How a worker command can bring the panel into view without toggling the sidebar closed.
- Whether a worker can open an external URL (for "Open in Sentry" by keyboard).

---

## Sources

Orca (local, `orca/skill-guides/orca-plugin-authoring/references/`):

- [O1] `components.md`: component list, props, atoms and persistence, limits.
- [O2] `manifest.md`: `commands`, `keybindings`, `statusBarItems`, panel `icon`.
- [O3] `host-api.md`, `recipes.md`: worker methods (`statusBar.update`, `editor.open`, `workspace.open`, `workspace.create`, `notifications.show`), `orca.panels.post` / `handle`.

Project:

- [A1] `research/sentry-api-v1.md` on branch `research/sentry-api-v1` (issue #3).
- Issues #1, #4, #5 and `GLOSSARY.md`.

Sentry:

- [S1] Issue Status (states and triage): https://docs.sentry.io/product/issues/states-triage/
- [S2] Issues (feed, `is:for_review`, sort options): https://docs.sentry.io/product/issues/
- [S3] Issue Priority: https://docs.sentry.io/product/issues/issue-priority/
- [S4] Issue Details: https://docs.sentry.io/product/issues/issue-details/
- [S5] Stack trace (error monitoring): https://docs.sentry.io/product/error-monitoring/stacktrace
- [S6] Issue Views: https://docs.sentry.io/product/issues/issue-views/
- [S7] Blog, "Silencing Distractions with Review List and Automations" (2021-04-20): https://blog.sentry.io/silencing-distractions-with-review-list-and-automations
- [S8] Blog, "Find Trending Problems Faster with Escalating Issues" (2023-09-21): https://blog.sentry.io/find-trending-problems-faster-with-escalating-issues
- [S9] Changelog, "Issue stream sorting just got smarter" (2026-07-21): https://sentry.io/changelog/issue-stream-sorting-just-got-smarter/
- [S10] Changelog, "Improved usability and legibility of stack traces" (2023-07-31): https://sentry.io/changelog/2023-7-31-improved-usability-and-legibility-of-stack-traces ; Flutter options doc ("only the 'in application' frames are displayed by default"): https://docs.sentry.io/platforms/flutter/configuration/options
- [S11] Suspect Commits: https://docs.sentry.io/product/issues/suspect-commits/
- [S12] Source, issue update serializer: https://github.com/getsentry/sentry/blob/master/src/sentry/api/helpers/group_index/validators/group.py

Linear and GitHub:

- [L1] Linear Triage: https://linear.app/docs/triage
- [L2] Linear Inbox: https://linear.app/docs/inbox
- [G1] GitHub, Managing notifications from your inbox: https://docs.github.com/en/subscriptions-and-notifications/how-tos/viewing-and-triaging-notifications/managing-notifications-from-your-inbox
- [G2] GitHub keyboard shortcuts (Notifications): https://docs.github.com/en/get-started/accessibility/keyboard-shortcuts

Nielsen Norman Group:

- [N1] Progressive Disclosure: https://www.nngroup.com/articles/progressive-disclosure/
- [N2] Visibility of System Status: https://www.nngroup.com/articles/visibility-system-status/
- [N3] Confirmation Dialogs Can Prevent User Errors (If Not Overused): https://www.nngroup.com/articles/confirmation-dialog/
- [N4] Drop-Down Menus: https://www.nngroup.com/articles/drop-down-menus/
- [N5] Designing Empty States in Complex Applications: https://www.nngroup.com/articles/empty-state-interface-design/
