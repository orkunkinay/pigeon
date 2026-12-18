# Tests and measured evidence

The primary tests below used a real Codex runtime and a real Slack custom app.
JSON evidence contains disposable marker content only. Local unit/integration tests
run without Slack credentials or a model connection.

Environment: macOS 15.5 arm64; Node 24.18.0; Codex CLI 0.169.0; existing shared daemon
0.169.1; Slack Bolt 5.1.0, Web API SDK 8.4.0, `ws` 8.23.0. Dependencies are pinned by
`npm-shrinkwrap.json`. Slack is a hosted service and does not expose a meaningful
client-independent server version to this test.

## Requested test matrix

| Test | Result | Evidence and limits |
| --- | --- | --- |
| A: normally opened existing session | Passed | Launched normal `codex -C /tmp/pigeon-session-proof --no-alt-screen` with a harmless task. No wrapper or `--remote`. Discovered afterward. |
| B: same-session proof | Passed, real runtime and Slack | Original context marker, injected active-turn marker, then Slack marker all recalled by the original worker; `attachment-proof.json`, `slack-proof.json`. |
| C: active status | Passed, real Slack | A status message added neither a turn nor a user item; same in-progress turn ID. `live-slack-proof.json`. |
| D: active steering | Passed, real Slack | Latency instruction and marker entered the original active turn; same proof file. |
| E: human approval | Passed, real Slack | One-time native approval for a harmless `printf`; original turn completed. `approval-proof.json`. |
| F: proactive assistance | Passed, real Slack | Agent question and answer; native Plan-mode single-question request resolved from Slack. `input-proof.json`. |
| G: multiple sessions | Passed with restrictions | Two disposable workers mapped to distinct Slack threads. Unauthorized/ambiguous/stale routing has regression tests; no stress-scale misrouting rate claimed. |
| H: recovery | Partially passed | Pigeon service restarts preserved mappings and rejoined the same live session. Crash-in-flight recovery is tested locally. Codex daemon restart and physical network/sleep scenarios remain untested. |
| I: authorization | Passed in the actual ingress path with synthetic identities | Wrong user/workspace, non-DM, edited and bot events rejected before persistence. A second real Slack account was not used. |
| J: installation | Passed for clean package + local live onboarding | Empty npm prefix install, durable staging, and successful CLI after source deletion. New-user/new-machine end-to-end onboarding not tested. |
| K: cost | Verified architecture and actual setup | Local service + official Slack APIs + existing Codex access; no paid integration/cloud/LLM account added. This does not make Codex usage itself free. |

The separate-process experiment in `writer-lock-proof.json` was rejected with
`already has an active writer`. It confirms that starting a second app server and
passing it a thread ID is not an attachment mechanism. No locks were bypassed.

## Measurements

| Metric | Observation | Interpretation |
| --- | --- | --- |
| Discover + join + active steer | 338 ms | One local runtime experiment; exact original turn ID returned. |
| Live discovery only, 10 samples | Mean 3.9 ms; range 3.2–6.5 ms | Warm local daemon with a few sessions. Not an internet latency claim. |
| Slack instruction → delivery acknowledgment | About 1.39 s | One actual conversation, including the one-second bridge scheduling cycle. |
| Slack instruction → agent final reply | About 8.30 s | Includes model/runtime execution. Not isolated bridge overhead. |
| Structured Slack answer → bridge acknowledgment | About 0.67 s | One sample; original agent confirmation followed about 2.57 s after the reply. |
| Clean npm install + durable runtime staging | 1.5 s latest run (3.3 s first run) | Warm npm cache; no Slack account onboarding included. |
| Idle Pigeon service | About 121 MiB RSS, 0.3% CPU | One `ps` sample after startup. Platform load and SDK versions affect this. |
| Setup manual work | App creation/manifest, workspace authorization, two token transfers, pairing | One-time standalone flow; this development session automated browser actions. No claim of a measured one-click setup. |
| Misrouting | No misroute observed in these two-worker checks | Too few samples to claim a statistical zero failure rate. |

Raw machine-readable measurements are in `attachment-proof.json`, `slack-proof.json`,
and `package-proof.json`. These numbers describe a development machine, not a
performance guarantee or a broad compatibility certification.

## Run the checks

```bash
npm ci
npm run check
npm test
npm run format:check
npm run build
npm pack
```

The local suite currently has 119 tests, including a real Unix WebSocket fixture,
out-of-order RPC response correlation, disconnect failure, crash recovery, expired
queues, durable Unicode chunking, actual ingress authorization, secret-input exclusion,
and one-use approval controls. CI is configured; no remote CI run has occurred.

Real experiments are explicit scripts, outside the default test command:

- `scripts/prove-attachment.ts`: join a pre-existing active disposable CLI session.
- `scripts/verify-slack-loop.ts`: read only the mapped disposable test Slack thread.
- `scripts/native-approval-probe.ts --run`: create one safe native approval test turn.
- `scripts/native-input-probe.ts --run THREAD`: native structured-input test in Plan mode.
- `scripts/observe-live.ts`: observe status/steer/interrupt while a harmless Slack task runs.
- `scripts/probe-writer-lock.ts`: verify a second server cannot acquire the original writer.
- `scripts/verify-package.mjs TARBALL`: install into a clean prefix, stage, delete source, verify.

Read these scripts before running them. Native experiments use your normal Codex
access, and approval/input probes require an actual human response in Slack.
They never automatically approve themselves.

## Conversational experience regression coverage

The colleague update adds tests for natural status/follow-up routing, actual test-output
extraction, unknown-detail delegation, accepted-delivery acknowledgments, session-scoped
context, real SQLite reopen across a long pause, quiet/important/updates notification
policies, interrupted/failed turns, a fast-response acceptance race, locale/formality/
verbosity controls, and credential-free CLI configuration. The original core live-test
JSON files above remain historical evidence from their recorded dates/commits.

## Agent awareness and MCP communication

See [agent integration](AGENT-INTEGRATION.md) and [fresh-session evidence](awareness-notify-proof.json).
A task that did not name Pigeon triggered automatic skill loading, availability inspection,
and a real message verified in Slack. This test used a disposable session with only the
communication tool preauthorized for that invocation. A first attempt without consent
was correctly rejected; global approval policy remains unchanged.

The suite also exercises real MCP stdio and a private Unix socket, durable correlated
replies, request expiry, uncertain delivery, native-approval separation, and reversible
registration through the actual Codex CLI in an isolated home. These registration tests
require an installed Codex binary, but no runtime, model, Slack credentials, or network.

## Fork-first architecture verification

The newer experiments used daemon **0.170.0**, independently from the earlier
0.169.1 baseline above. See `live-fork-proof.json`, `sandbox-denial-proof.json`,
and `fork-era-approval-proof.json` for identifiers and assertions.

| Requirement | Result | Evidence and limits |
| --- | --- | --- |
| Isolated conversational fork | Verified, real Slack/runtime | Native fork recalled the original marker. Two questions added no main user item; main retained its active turn. |
| Follow-up continuity | Verified, real Slack/runtime | Second question reused the same fork and discussed the preceding answer. |
| Fork-to-main handoff | Verified, real Slack/runtime | Explicit benchmark instruction reached the original main thread. |
| Active steering | Verified, real Slack/runtime | Explicit latency instruction retained the original active-turn identity. |
| Main interruption | Verified, real Slack/runtime | Stop request interrupted that exact main turn. |
| Saved session recovery | Verified, real Slack/runtime | Disposable thread unloaded before explicit continue; same ID, canonical cwd, marker history, and native permissions restored. |
| Native approval independent of fork | Verified, real Slack/runtime | Harmless printf approved once via authenticated UI; original main completed. |
| Multiple session isolation | Local regression + earlier two-worker live evidence | Cross-project ambiguity, stale bindings, and rebind invalidation tested; no large-scale stress claim. |
| Skill awareness | Verified again after this upgrade | Fresh agent read the updated skill and asked/received/reported a real correlated Slack test reply without Pigeon in the prompt; `awareness-ask-proof.json`. |
| Installation/upgrade | Local integration + clean package | Owned skill references and awareness upgrade idempotently; customized files preserved. No fresh-Mac certification. |
| Crash/idempotency | Local integration | Uncertain instructions and discussions are not replayed; pending request/session correlation and durable memory tested. |
| Non-interference | Verified functionally, limited benchmark | Question replies took 6,600 and 4,380 ms while main continued. No matched baseline or statistical latency-overhead claim. |

The model-driven fork probe reported a denied write and left no file, but did not
produce a command syscall. The separate sandbox probe invokes the matching vendor
binary's read-only sandbox helper against a disposable path: the OS returned
“Operation not permitted” and the file remained absent. These are separate claims.

Additional opt-in scripts:

- `scripts/probe-fork.ts --run`: native inherited-context and restricted-fork probe.
- `scripts/probe-sandbox.ts --run --codex-bin PATH`: deterministic vendor sandbox denial.
- `scripts/live-fork-test.ts --run`: disposable main fixture for interactive Slack checks.
- `scripts/verify-live-fork.ts`: reads exact fixture state and mapped test conversation; expects the recorded reset/control fixture files produced during the interactive experiment.
- `scripts/request-live-approval.ts --run`: harmless native approval in the disposable live fixture; requires a separate explicit Slack control response.
- `scripts/verify-awareness.ts --run --ask`: fresh agent asks a harmless choice, waits for a correlated test reply, then reports the choice through MCP. Only named communication tools are preauthorized for that invocation.

Live Slack checks are interactive experiments, not twelve fully automated end-to-end
tests. No physical Mac sleep, reboot, or Codex-daemon restart certification is claimed.

## Session Recovery Manager verification

Current suite: **119 local tests**. Native recovery tests use daemon **0.170.0** and
its matching official app-server binary. No production daemon or unrelated worker
was terminated. [Recovery guarantees](RECOVERY.md) describe the exact state machine.

| Requested case | Verification | Evidence / limit |
| --- | --- | --- |
| A: idle session | Real Slack/runtime | Original loaded thread accepted one next turn, mode `reconnected-original-runtime`; duplicate proof. |
| B: closed process | Real isolated app-server | Normal stdin EOF exit code 0, saved before resume, exact original thread and completed continuation; normal-exit proof. Full interactive terminal shutdown not separately tested. |
| C: interrupted work | Real Slack/runtime + local tests | Native last turn was interrupted; bounded reconciliation context and partial-artifact inspection preceded continuation. No blind replay. |
| D: crash | Real isolated app-server + Slack | SIGKILL only the owned disposable process during harmless sleep; same original saved ID recovered. Main artifact remained unchanged. |
| E: duplicate messages | Real Slack/runtime + concurrency tests | Three resume controls, two recovery operations and two distinct native turns. Immediate duplicate coalesced. |
| F: multiple projects | Local selection + actual bound Slack route | Selector ambiguity fails closed, exact binding retained despite generic other project words; no large-scale stress claim. |
| G: inquiry isolation | Real Slack/runtime | Context-snapshot discussion answered while main remained `notLoaded`. It did not claim a native fork or fabricated command result. |
| H: stale approval | Local actual coordinator tests | One-use, expiry and disconnect generation rejection; manager blocks native waiting flags. This task did not terminate a real pending-approval process. |
| I: companion restart during recovery | Real SQLite reopen + mocked runtime | Before-dispatch attempts interrupt safely; unconfirmed dispatch quarantines. No mid-flight production service kill was induced. |
| J: existing writer | Real two-process runtime | Shared resume rejected the private original writer before that disposable process exited. No competing worker created. |
| K: installation | Clean package + live upgrade | Empty-prefix install and staging survived source deletion; upgraded skill/MCP discovered; fresh task sent real notification without Pigeon in prompt. |
| L: Slack continuation | Real authenticated Slack | “Continue my last Codex session” plus harmless test constraints recovered the exact bound original and received its marker/artifact report. |

Evidence: `recovery-manager-proof.json`, `recovery-normal-exit-proof.json`,
`recovery-duplicate-proof.json`, `awareness-notify-proof.json`, `package-proof.json`.
The first interactive continuation exposed a conservative selector bug: a generic
project word triggered clarification, with no execution. Its regression fix preserves
an exact binding unless the user explicitly names a conflicting project. Another
sentence-boundary case (`Continue. First …`) now routes as explicit continuation.

Reproduce with opt-in `scripts/probe-recovery.ts --run`, ask about the disposable
thread in Slack, run `scripts/verify-recovery.ts --discussion`, then send the explicit
continuation and run `scripts/verify-recovery.ts`. `--run --normal-exit` instead
performs a separate isolated normal-exit recovery without sending Slack messages.
These use only disposable fixtures and normal Codex quota. Browser-submitted test
messages come from the authorized paired account, not fabricated Slack events.

## Durable conversation memory and selector UX

Current local suite: **89 tests**. The new tests exercise exact notification binding
and provenance repair, quote-safe sticky routing without rediscovering other projects,
root retention, relevant historical retrieval, strict serialized-context budget,
SQLite reopen, project grouping, one-use/scoped selection, atomic pending-question
requeue, stale controls, persistent internal identities and lost fork subscriptions.

`conversation-memory-proof.json` uses a real Codex runtime and official Slack API,
with synthetic questions and selection in an isolated Store. The notification marker
was absent from the original main seed; the branch recalled it from the journal,
then recalled it after the database/runtime client were reopened. The journal context
was 267 and 449 characters within the unchanged 12,000-character allowance. A real
Slack picker message was replaced through `chat.update` and read back without its
controls; the pending read-only question was requeued once and a replay rejected.
This API test is separate from the authenticated browser pass in
`browser-conversation-proof.json`. That pass used the paired account through AgentLane,
real Socket Mode ingress and actual Connect controls: notification recall survived a
companion restart, quoted project names kept the binding, and one selection replaced
the picker while the original question was answered without resubmission. Main control
actions were unchanged. Browser inputs were authorized automation, not a claim that a
person physically typed them.

`thread-migration-proof.json` records repair of the exact reported notification thread:
existing selection preserved, original update indexed, two legacy picker replacements
acknowledged. It deliberately excludes private message content and session identity.

Opt-in scripts:

- `scripts/probe-conversation-memory.ts --run`: creates disposable read-only runtime
  fixtures and a real companion notification plus a private selector-test root.
- `scripts/verify-conversation-memory.ts --run`: isolated Store with real runtime/API
  marker recall, client/database restart, selector update and idempotency assertions.
- `scripts/repair-notification-thread.ts --run TIMESTAMP`: a narrowly scoped developer
  repair requiring exact existing Pigeon provenance in the paired DM. No arbitrary
  workspace message search or session-name guessing.

The first restart probe exposed a stale subscription: a persisted fork ID could remain
loaded without the new client receiving its events. Pigeon now retires that branch and
recreates a restricted one from durable memory. A regression tests that boundary.

`scripts/verify-browser-conversation.ts` reads the exact disposable browser-test roots, stored bindings/jobs and native delivery ledger to verify that final browser pass. It saves no private conversation content.

Native goal resume/pause is distinct from ordinary task continuation. See [native goals and confirmed actions](GOALS.md) for exact controls, one-use confirmations and verified limits.

Native responses are validated before transport. Submissions and closures retain an unknown winner on stock Codex; request-specific Slack threads reject late answers and retire controls. MCP questions remain Slack-only. See [arbitration guarantees and limits](ARBITRATION.md).

Arbitration verification adds 20 real shared-daemon cases and separate real Slack/CLI tests for both answer orders, simultaneous conflicting input, and actual companion restarts while a question and an approval were pending. See [evidence and harness limitations](ARBITRATION.md). No winner-specific receipt is claimed.

### Discussion on daemon 0.178.0

On 2026-12-16, a disposable main session on the managed macOS daemon exercised both discussion paths through the production discussion manager with a local SQLite outbox. A context snapshot and a native fork each answered two questions with the expected marker. The main retained only its seed turn. The branches reported ephemeral identities, the requested empty working directory, read-only permissions, networking off, approval policy `never`, and no exposed MCP tools or resources.

The matching 0.178.0 vendor binary denied a real `touch` under its read-only sandbox. A separate fork reported a rejected patch and the target remained absent. The model's own tool inventory is diagnostic only. The sandbox and per-branch checks enforce the restrictions. This check does not certify other daemon releases, approval arbitration or cold recovery.

### Discussion on daemon 0.179.0

On 2026-12-18, the production discussion manager ran against the managed
macOS daemon with a disposable main session and a local SQLite outbox. Both an
ephemeral context snapshot and a native fork answered an initial question and a
follow-up with the expected markers. Each branch started idle in its assigned
directory with a read-only sandbox, networking disabled, approval policy
`never`, and no exposed MCP tools, resources, or resource templates. The main
session retained its single seed turn.

A separate run of the matching 0.179.0 binary's `:read-only` sandbox denied a
real `touch` and left the target absent. Regression tests cover rejecting
non-ephemeral branches, a mismatched working directory, a network-enabled
sandbox, a nonempty MCP resource catalog, and unverified daemon versions.
The live discussion check used a local outbox.
