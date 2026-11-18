# Pick up where you left off

**Your agent stopped. Your conversation didn’t disappear. Pigeon helps you pick up where you left off.**

Say “Continue AgentLane” in Slack. Pigeon uses that discussion's exact main-session
binding, or a uniquely named project, and asks you to choose when ambiguous.
“Why did it stop?” is discussion and never permission to restart work.

```mermaid
flowchart LR
    Slack[Explicit Slack request] --> Discover[Discover original thread]
    Discover --> Verify[Verify state, identity and directory]
    Verify --> Blocked{Human request pending?}
    Blocked -->|Yes| Coordinator[Resolve current request through coordinator]
    Blocked -->|No| Resume[Native resume, original permissions]
    Resume --> Reconcile[Read recent operations and current Git state]
    Reconcile --> Main[Original main verifies unfinished work and continues]
```

## What can be recovered

| Observed condition | Behavior |
| --- | --- |
| Loaded, idle original runtime | Join it without overrides, validate state, start a continuation turn. |
| Saved, not loaded in this runtime | Resume the original thread ID using the official API. Native writer ownership may reject it. |
| Interrupted turn | Capture the last known interrupted state and ask main to inspect partial results before continuing. |
| Process crash | Same saved-conversation mechanism; Pigeon does not restore a process stack or assume the final operation failed. |
| Active work | Say it is already working; do not add a duplicate continuation. Explicit ordinary instructions remain separately steerable. |
| Pending native approval or human request | Block continuation. Use the original valid request; expired controls cannot grant fresh authority. |
| Missing/corrupt/incompatible history or missing directory | Fail closed with a diagnostic category. Do not create a substitute conversation. |
| Disconnected runtime | Reconnect communication, not execution. A missed heartbeat is not proof of termination. |

A saved timestamp does not prove a task is unfinished. Runtime state and recorded
turn outcomes are evidence; the reason a process stopped may remain unknown.
Discovery scans up to 200 recent records. Exact existing bindings can find older
metadata. Archived threads are excluded from normal discovery. Private runtimes
cannot be controlled while their original writer remains active.

## Durable attempts and duplicate prevention

SQLite stores an operation ID, original session, phase, native turn receipt, mode,
failure category, bounded verification context and phase audit events. A unique
per-session index prevents competing recovery attempts in the companion. Codex's
writer lock remains authoritative across processes.

The phases are `VALIDATING → RESUMING → VERIFYING → READY → DISPATCHING → EXECUTING`,
followed by a native terminal outcome. Errors distinguish `BLOCKED`, `FAILED`,
`INTERRUPTED` and `UNCERTAIN`. Ready means checks passed, not that execution happened.
Only the native delivery response confirms acceptance; only a native completed
turn confirms that the turn ended.

Repeated requests share an executing recovery. Completed requests have a 30-second
coalescing window after their last confirmed state change; this prevents an immediate “continue
it” from executing twice. It does not expire conversation memory or native approvals.
An already-accepted recovery does not register a duplicate result watcher.

A companion crash before dispatch safely interrupts the attempt. A crash or runtime
disconnect during dispatch/execution marks it uncertain. A recorded native terminal
outcome can reconcile its known turn receipt. An unconfirmed dispatch with no receipt
stays quarantined and is never automatically replayed. Inspect the original session;
Pigeon does not provide a force-retry that bypasses this safety boundary.

## Reconciliation is evidence, not a replay engine

Before dispatch, Pigeon reads recent native history where supported, pending request
state, canonical working directory, and fixed read-only Git commands (`rev-parse HEAD`
and `status --porcelain`, optional locks and fsmonitor disabled). It never invokes
project scripts during recovery. History and output are bounded and may be limited.

The continuation includes these observations and directs original main to inspect
partial artifacts/tests, preserve user changes, establish the next verified unfinished
step, and ask before repeating an irreversible operation whose outcome is unknown.
Git status cannot prove whether a deployment, migration, purchase or external API call
completed. Pigeon does not claim to independently verify arbitrary external effects.

No sandbox, approval policy, model, instructions or directory overrides are passed
to native resume. The returned thread identity and canonical directory are checked
before sending a continuation. Delivery checks idle state again and never converts
a concurrent newly-active turn into a steer. The runtime still arbitrates races.

## Diagnostics and upgrades

`pigeon sessions` now lists live and saved main conversations. `pigeon status` and
`pigeon doctor` include the latest recovery phase, mode and failure category without
logging conversation bodies. Agent `pigeon_get_status` exposes current-session
recovery state; `pigeon_list_sessions` remains read-only. There is no MCP tool that
independently starts another coding session.

Run `pigeon setup` after upgrading. It stages the service, updates owned skill
references and the short awareness block, and preserves customized configuration.
Recovery tables are created additively; existing bindings and requests remain intact.
No automatic execution-resumption policy is enabled.

Modes are `reconnected-original-runtime`, `resumed-original-thread`, and the explicit
no-op `already-running`. Discussion separately identifies native forks and context
snapshots. Pigeon never labels reconstructed discussion as recovered main execution.

## Evidence and limits

See [test evidence](TESTING.md), the [native protocol](https://learn.chatgpt.com/docs/app-server),
and [upstream resume implementation](https://github.com/openai/codex/blob/main/codex-rs/app-server/src/request_processors/thread_processor.rs).
The installed schema prefers thread ID over history/path reconstruction. CLI
`codex exec resume` and the TypeScript SDK's `resumeThread` also exist, but Pigeon
uses the coordinated shared runtime to retain one execution owner and native events.

The process-crash probe terminates only its own disposable app-server during `sleep`;
it never kills the production daemon. Physical sleep, network loss and reboot remain
uncertified. This is a preview with verified safety boundaries, not an assertion that
all Codex surfaces or arbitrary external operations can be recovered automatically.

Native goal resume/pause is distinct from ordinary task continuation. See [native goals and confirmed actions](GOALS.md) for exact controls, one-use confirmations and verified limits.
