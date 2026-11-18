# Conversation memory and thread ownership

A Slack thread is a durable conversation with one original main session. Once bound,
ordinary replies resolve directly by that identity. Pigeon does not rediscover projects
or interpret names in quoted updates as a reason to reconnect. If the original session
stops, the conversation stays bound; explicit recovery still belongs to main.

```mermaid
flowchart LR
    Slack[Slack thread] --> Identity[Durable original-session binding]
    Identity --> Journal[(Local conversation journal)]
    Journal --> Retrieve[Root + relevant statements + recent exchanges]
    Retrieve --> Branch[Replaceable read-only discussion branch]
    Main[Original main runtime] -->|Fresh observations| Branch
    Identity -->|Explicit execution / recovery| Main
```

## What Pigeon remembers

The journal records the originating session, source, timestamps, text and delivery
state for human input, main notifications, discussion replies and bridge messages.
Queued output is not described as delivered. Each outgoing chunk obtains its own
transport receipt. The companion remains the only Slack connection; no memory MCP
server, embedding service or additional model provider is introduced.

Pigeon retains the original root update plus up to 256 recent events per conversation.
For each question it selects the root, up to three relevant older statements and six
recent events. Deterministic lexical relevance searches only that conversation and
main identity. Serialized journal context has a **12,000-character ceiling**, replacing
the previous discussion-history allowance; it does not grow the prompt with the thread.
The existing fresh-observation budget is unchanged. Historical reports remain reports,
not independent proof that a test, login or deployment succeeded.

Bindings and the journal survive companion restarts and fork rotation. A branch from
an old runtime connection is retired instead of reused with a missing event subscription.
A new restricted branch receives the relevant journal and fresh observations. Ordinary
reconnection never authorizes execution. A deliberate project switch keeps prior events
attributed to their former main session; retrieval does not silently mix them into the
new project.

## Proactive messages and existing installations

Every new MCP notification binds its Slack root to its exact caller and journals the
posted update. Startup repairs old unbound notification roots only when recorded
request metadata identifies exactly one originating session. Existing user selections
are preserved. No project-name or timestamp guess is used to repair ownership.

For older conversations with known ownership, Pigeon backfills only the exact paired
DM thread. It accepts messages from the paired human and its own bot identity, persists
pagination cursors, and fills remaining pages in bounded background work. It does not
read unrelated DMs or channels. New notification roots are already journalled, so
normal replies need no history API call. Missing or Slack-expired messages remain
unknown. An explicit project switch cannot reattribute another session's history.

Backfill uses 15-message pages and obeys API backoff. Pigeon self-provisions an internal
custom app; Slack distinguishes those from commercially distributed non-Marketplace
apps in its [rate-limit guidance](https://docs.slack.dev/apis/web-api/rate-limits).
No broader scopes are added: existing DM history and message-write permissions suffice.

## Session selection

Selection is needed for an unbound ambiguous conversation or an explicit session switch,
not every follow-up. The first view groups by project; multiple relevant sessions in
one project get a second, scoped choice. Internal discussion branches, subagents and
Pigeon test fixtures are excluded. Internal purpose is persisted even after branch
retirement. A narrow migration recognizes older Pigeon fixtures in known temporary
paths; ordinary user forks and projects are not globally hidden.

Controls are tied to one selector generation, channel and root, expire after five
minutes, and are claimed once. Selection updates the original picker into a plain
connection confirmation with **no buttons**. Edits have a durable retry queue. Newer
selectors invalidate older controls; stale buttons cannot silently rebind a thread.
Old unversioned pickers in a backfilled bound thread are retired as well.

A pending read-only question is requeued under its original event ID after connection,
so it runs once without being retyped. Delayed execution, interruption and approval
controls are not automatically replayed by a selector. An explicit request to resume
a different named project requires a deliberate switch, not silent continuation of the
current project.

Pigeon hides internal sessions in its own Slack, MCP and CLI views. The native Codex
client controls its own sidebar; Pigeon uses ephemeral, tagged branches and does not
promise to override every client's interface.

## Diagnostics and verification

`pigeon sessions` shares the internal-session exclusion rules. There are no new manual
registration commands. `pigeon setup` stages the service and updates owned skill
references automatically. The targeted developer helper
`scripts/repair-notification-thread.ts --run TIMESTAMP` requires exact Pigeon notification
provenance in the paired DM and preserves any different existing selection.

Unit/integration coverage includes provenance repair, sticky routing with quoted project
names, bounded relevant retrieval, SQLite reopen, root retention, hidden internal
identities, one-use selectors, durable replacement edits and pending-question replay.
See [testing](TESTING.md) for live API/runtime evidence and the separately reported
browser verification status.

The [authenticated browser check](browser-conversation-proof.json) verifies recall across a companion restart, quote-safe identity, in-place picker replacement and one-shot pending-question continuation without main execution. The [migration check](thread-migration-proof.json) separately records repair of the exact reported notification thread without saving private message content.

Native goal resume/pause is distinct from ordinary task continuation. See [native goals and confirmed actions](GOALS.md) for exact controls, one-use confirmations and verified limits.
