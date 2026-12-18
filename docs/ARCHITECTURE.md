# Architecture

**Talk to the fork. Direct the main. Approve through the coordinator.**

```mermaid
flowchart LR
    Slack[Paired human · Slack DM] --> Ingress[Authenticated Socket Mode ingress]
    Ingress --> Inbox[(Durable deduplicated inbox)]
    Inbox --> Router[Intelligent router · exact project binding]
    Router -->|STATUS| Observe[Read-only runtime observation]
    Router -->|DISCUSS| Fork[Restricted conversational fork]
    Observe --> Fork
    Router -->|INSTRUCT / INTERRUPT| Main[Main session controller]
    Router -->|RESUME · explicit only| Recovery[Saved session recovery]
    Recovery --> Main
    Router -->|Correlated response / buttons| Approval[Approval and human-action coordinator]
    Main --> Original[Original Codex thread]
    Original -->|Events| Observe
    Original -->|Native requests| Approval
    Original -->|Pigeon MCP · private local IPC| Approval
    Fork --> Outbox[(Durable reply outbox)]
    Observe --> Outbox
    Approval -->|Validated response · acceptance unknown| Original
    Original -->|Request closed · no winner receipt| Approval
    Approval -->|Retire request-specific controls| Outbox
    Outbox --> Slack
```

## Discussion is not execution

`src/router.ts` handles explicit controls conservatively. Questions, hypotheticals, and otherwise unrecognized text go to discussion, never to main by default. `core/discussions.ts` uses existing Codex reasoning for nuanced answers and proposals. The model can recommend a bounded main instruction but cannot authorize or dispatch it. A short affirmative response requires a displayed proposal, the same main binding, and no pending native approval. Otherwise Pigeon clarifies. Explicit instructions carry only relevant, bounded discussion context into main.

Routine status uses actual runtime state/test output with no model turn. Unknown status details join the discussion queue. Discussion jobs run independently, two at a time, so model latency does not block a stop or main instruction. The original turn receives no casual discussion user items.

## Native forks and isolation

On verified daemons **0.170.0, 0.178.0, and 0.179.0**, Pigeon uses ordinary `thread/fork`, `lastTurnId` at a completed boundary, `excludeTurns: true`, and an ephemeral independent identity. Prediction mode is unsuitable because it inherits tools and disallows configuration overrides. `deferGoalContinuation` is incompatible with ephemeral forks; Pigeon instead disables goals in the branch configuration.

A branch runs from a Pigeon-owned empty directory with read-only permissions, local-tool network access disabled, and approval policy `never`. Shell execution, MCP, apps, plugins, hooks, collaboration, code mode, and goal continuation are disabled. The returned sandbox and approval policy are checked before starting a conversational turn; the external-tool catalog must be empty. Client-side tool/approval requests from branches are rejected. Every conversational turn reapplies the read-only sandbox. A returned main-thread ID is rejected rather than reused as a fork.

The [native context probe](fork-isolation-probe.json), [real Slack fork test](live-fork-proof.json), and [kernel denial probe](sandbox-denial-proof.json) are distinct evidence. The last uses the matching vendor binary's `:read-only` profile to perform a real denied write; it does not pretend that a model refusal proves OS enforcement. Isolation remains version-gated. Unknown versions decline model discussion and retain deterministic status; there is no fallback to steering main.

If no completed history boundary is available, a separately restricted `thread/start` receives a controlled context snapshot. Diagnostics record `context-snapshot`, not `native-fork`. This fallback does not claim inherited original history and has less evidence than the live native-fork path. Tool-free branches cannot inspect arbitrary repository files; they must acknowledge missing context.

## Observation and conversational memory

`core/observation.ts` combines read-only thread metadata, available turn history, and bounded native events. It records completed/running state, recent assistant messages, commands, observed output and file-change paths. Fresh metadata and historical event timestamps are separate. A completed boundary is retained while main starts its next turn. Missing history never becomes invented progress.

Some history backends reject `thread/turns/list` or full-history reads with -32601. The adapter tries the supported full-history read, then uses explicitly limited event observations. It does not start a user turn to answer status. Reading saved metadata never establishes that a worker is live.

SQLite binds Slack conversation → original main identity → replaceable discussion branch. A scoped journal retains the root plus 256 recent events and retrieves root/relevant/recent context within 12,000 characters. The last-exchange cache remains available for deterministic status referents. Rebinding clears transient referents and proposals, scopes retrieval to the selected main, and supersedes pending requests for the former project. Native approval controls, watches and expected replies cannot drift into the new project.

Branches are reused across follow-ups, rotated after 16 answers, retired after an hour idle, and limited to eight registered branches with two active discussion jobs. Useful bounded memory has no short timed cutoff. Ephemeral forks may disappear after disconnect/restart; Pigeon rebuilds from a safe main boundary plus stored discussion memory. Unanswered in-flight discussions become explicitly uncertain rather than being silently replayed. Empty owned workspaces are removed on retirement; uninstall removes Pigeon's own state.

## Main controller and recovery

`core/controller.ts` is the execution boundary. A branch cannot be an execution target. Loaded main turns use `turn/steer` with `expectedTurnId`; idle main conversations use `turn/start`. A steer race fails instead of falling through into a new turn. Interrupts target the actual active turn. A durable control ledger distinguishes acceptance, execution and native completion/failure/interruption; a completed turn is not independent proof that every requested operation succeeded.

`core/recovery.ts` lists active and recent saved conversations, excluding internal subagents and Pigeon branches. Established thread bindings resolve directly by original identity. Quoted project names never trigger rediscovery; an explicit switch uses a scoped selector. Unbound ambiguous projects require selection. Saved discovery is metadata-only. Only an explicit resume request can load a saved conversation and request work. Native writer locks are respected. The resumed thread ID and canonical working directory must match before execution. Native saved permissions are restored without Pigeon overriding them; this was verified in the cold-resume test.

Recovery maintains durable per-session attempt locks, phase audit events and native turn receipts. It blocks on pending human requests, checks current read-only Git state and recent operation evidence, and tells the original conversation to inspect existing changes and partial results before continuing. Unknown dispatch outcomes are quarantined, not replayed. See [recovery state and guarantees](RECOVERY.md). It does not restore a killed process, replay an interrupted command, or start a replacement coding thread. Ordinary service reconnection does not deliberately resume saved tasks.

The protocol still lacks an atomic live-only subscription. Background joining checks loaded state before `thread/resume`, but an unload can race that check. This remains experimental, not a strict no-cold-load guarantee. See [the upstream proposal](UPSTREAM.md). Pigeon never bypasses writer locks or patches Codex process memory.

## Independent human intervention

`approvals.ts` handles native command approvals and supported structured input through the original runtime request handler. Tokens bind request ID, session, Slack conversation, connection generation, expiry and resolution state. Unsupported permission bundles, hidden/truncated commands, and file-change approvals stay local. Casual messages and discussion proposals cannot grant native permission. Restart invalidates old native controls; a fresh runtime request or local decision is needed if pending-request replay is unavailable.

`agent/coordinator.ts` handles MCP questions and external human-action reports. Each request has its own reply thread and durable ID. Replies return through the original waiting tool call, including private runtimes. “Done” is a human report, not proof of authentication; the original agent must verify the provider state. Native and MCP requests have different resolution paths and are never interchangeable.

## Local lifecycle and delivery

One LaunchAgent runs the companion and Slack Socket Mode connection. MCP stdio clients have no Slack credentials or second connection; they call a mode-0600 Unix socket in Pigeon's private directory. Setup stages immutable code/dependencies, installs the global skill and supporting files, registers a stable MCP launcher, and updates only its owned global instruction paragraph. Repeated setup preserves user settings; uninstall preserves modified integration files for review.

Slack events are authorized and stored before acknowledgment. Instructions are deduplicated and expire after five minutes if queued; offline stop requests are rejected. Crash-in-flight execution becomes uncertain and is not replayed. General notification posting remains at-least-once. Agent-initiated question-root creation disables automatic HTTP retries; a lost acknowledgment becomes uncertain. No distributed exactly-once guarantee is claimed.

Fork reasoning uses ordinary existing Codex access and quota. No separate model API, cloud broker, tunnel, or paid integration service is introduced.

## Durable conversation layer

`core/conversations.ts` records scoped source/delivery events and retrieves a fixed-budget working context. Original notification provenance establishes ownership before follow-ups. `transports/slack/selectors.ts` persists project-grouped, one-use controls and idempotent replacement edits. Old notification roots are repaired from exact recorded ownership; read-only pending questions resume once. See [conversation memory](CONVERSATIONS.md) for retention, migration, privacy and fork reconnection.

Native responses are validated before transport. Submissions and closures retain an unknown winner on stock Codex; request-specific Slack threads reject late answers and retire controls. MCP questions remain Slack-only. See [arbitration guarantees and limits](ARBITRATION.md).
