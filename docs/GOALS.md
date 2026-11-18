# Native goals and confirmed actions

“Continue this task” and “resume the goal” are different operations. An ordinary
Codex turn can do useful work while its native goal remains paused. Pigeon must
not describe that as a resumed goal.

Explicit requests such as “Can you resume the goal?”, “Pause the goal” and
`/goal resume` go directly to the Main Agent Controller. It reads the original
thread's native goal, validates recovery prerequisites when loading is needed,
sets its status with user provenance, then reads it again. It preserves the
existing objective, token budget, sandbox and approval policies. Missing goals
are not created, completed goals are not restarted, and unsupported APIs do not
fall back to sending slash-command text. Pausing goal continuation does not
necessarily interrupt the current turn; “stop the task” is a separate control.

The controller reports the observed flag, including an already active goal or a
status that changed again during verification. Unknown dispatch results remain
uncertain and are not retried automatically. Runtime goal setters can themselves
start continuation; Pigeon does not start an additional coding turn.

## One confirmation, one instruction

Discussion remains read-only. When it proposes a main-session action, Pigeon
stores that exact instruction, scoped to the Slack thread and main identity.
“Yes please” claims it once. Main receives the instruction, not an isolated “Yes”
or the entire discussion. A repeated assent reports the existing delivery state
instead of asking again or executing twice. Direct commands supersede old offers.
A companion restart marks unverified in-flight handoffs uncertain.

This handoff ledger is not a security-approval mechanism. Native approvals still
use the Approval Coordinator. A human-action reply such as “I did” is a report;
it does not itself prove authentication or a native goal flag changed. Fresh
native goal status is included in read-only observations and `pigeon_get_status`.

## Verified behavior and limits

The [live probe](native-goal-proof.json) on daemon 0.170.0 created a disposable
read-only thread: an ordinary turn left its goal paused; the native controller
resumed that same goal, preserved its objective and budget, and read back active.
The fixture was paused afterward. Production Vendra goals were not modified.
Run `npx tsx scripts/probe-native-goals.ts --run` to repeat this scoped experiment.
`--slack` retains a private, disposable fixture for an authenticated browser test.

Unit and bridge regression tests cover polite confirmation, duplicate assent,
blocked approvals, unsupported goal APIs, and no chat fallback. A native API proof
is distinct from a real Slack ingress test; see the recorded evidence for each.
Only goal resume/pause is translated: Pigeon does not emulate arbitrary Codex slash
commands. The APIs are version-dependent. Unknown discussion profiles still fail
closed, and current permissions remain in force.

Upstream implementation: [Codex goal request processor](https://github.com/openai/codex/blob/main/codex-rs/app-server/src/request_processors/thread_goal_processor.rs).
