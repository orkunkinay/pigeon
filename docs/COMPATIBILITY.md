# Compatibility

Evidence collected on 2026-11-18, macOS 15.5 arm64, Node 24.18.0,
Codex CLI 0.169.0 and managed app-server daemon 0.170.0. Earlier baseline evidence
used daemon 0.169.1; the fork-era evidence explicitly records the newer runtime. Capabilities are
runtime-dependent; version numbers alone do not guarantee attachment.

| Capability | Classification | Evidence or restriction |
| --- | --- | --- |
| Discover a normally opened CLI session | Implemented and verified | Disposable TUI session existed before Pigeon connected. |
| Attach to that live worker | Implemented and verified | Same original thread and active-turn IDs; worker recalled both context markers. |
| Slack → original session → Slack | Implemented and verified | Actual human Slack message and bot response; `slack-proof.json`. |
| Steering an active turn | Implemented and verified | `turn/steer`, guarded by `expectedTurnId`; `attachment-proof.json`. |
| Status without an agent turn | Implemented and verified | Real Slack test added no turn or user item. Phrase recognition remains deterministic. |
| Interrupt active execution | Implemented and verified | Real Slack request interrupted the exact active turn; no OS process checkpoint. |
| Human command approval | Implemented with restrictions | Validated one-time submission and native closure verified; Pigeon cannot identify the winner on stock Codex. |
| Structured user input | Implemented and verified | Single-question native request in Plan mode; answer delivered via Slack. |
| Default-mode question | Implemented with restrictions | Agent asked conversationally and received a normal next-turn answer; no native tool was used in that test. |
| File changes / permission bundles | Unsupported | Review in Codex. No broad/session approval button. |
| Proactive messages | Implemented and verified | Subscribed agent output and native requests arrive without polling Slack. First select the session. |
| Multiple sessions | Implemented with restrictions | Separate mappings verified for two test workers; stale/ambiguous routing tested. No large-scale stress result. |
| Pigeon restart | Implemented and verified | Exact bindings restored and runtime rejoined; no second worker. |
| Codex restart | Experimental | Retries discovery and only reconnects loaded identities; old native controls are invalidated. No interruption of unrelated work to test daemon restart. |
| Network loss / Mac sleep | Experimental | SDK reconnection and durable outbox implemented; physical sleep/network-drop tests not yet run. Slack is not a guaranteed offline inbox. |
| macOS service | Implemented and verified | LaunchAgent bootstrapped and restarted; reboot itself has not been tested. |
| Live control of CLI with `--no-daemon` | Unsupported | Private runtime has no shared control endpoint. Agent-initiated MCP communication can still return replies directly. |
| IDE sharing the daemon | Implemented with restrictions | Existing daemon exposed VS Code-sourced sessions. No claim for every extension version. |
| Dedicated Codex desktop app | Experimental / unverified | No test of this surface on this machine. |
| Pigeon skill and MCP discovery | Implemented and verified | Fresh Codex session independently read the skill and used its tools. Native first-use consent still applies. |
| MCP notification and correlated question | Implemented and verified | Actual agent send, authenticated Slack reply, same original MCP caller, and Slack response readback; `awareness-notify-proof.json`, `awareness-ask-proof.json`. |
| MCP external-action request | Implemented with restrictions | Same durable coordinator; local verification tests. A human report is not proof that authentication completed. Real provider authentication was not induced for this test. |
| Native conversational forks | Implemented and verified, version restricted | Two actual Slack questions reused one native fork while the original main turn continued; `live-fork-proof.json`. Restricted to daemons 0.170.0, 0.178.0, and 0.179.0. See the latest checks in [Testing](TESTING.md#discussion-on-daemon-01790). |
| Read-only discussion isolation | Implemented and verified, version restricted | Empty owned cwd, read-only/network-off sandbox, no shell/MCP/apps/plugins/hooks/collaboration/goals. Vendor sandbox helper denied a real write; `sandbox-denial-proof.json`. |
| Context-snapshot discussion | Implemented with restrictions | Used when no completed history boundary is available; explicitly distinguished from a native fork. Local regression coverage, not a separate real Slack proof. |
| Discussion continuity | Implemented and verified | Same connection reuses a branch; source-attributed journals persist across SQLite reopen and replacement branches. Idle branches retire after one hour; useful memory remains. |
| Saved conversation recovery | Implemented and verified, runtime restricted | Exact original thread cold-loaded after controlled app-server crash via actual Slack; orderly EOF-exit recovery separately verified. `recovery-manager-proof.json`, `recovery-normal-exit-proof.json`. |
| Recovery duplicates and idle continuation | Implemented and verified | Three actual Slack resume requests resulted in two original main turns; the immediate duplicate reused the second. `recovery-duplicate-proof.json`. |
| Recovery crash/idempotency state | Implemented with restrictions | Real SQLite reopen, dispatch uncertainty, request blocks and known-receipt reconciliation tests. No production daemon killed mid-dispatch. |
| Recovery with pending approvals | Implemented with restrictions | Native active flags and durable pending requests block continuation; existing native one-use/generation regression tests. Pending approvals are not reconstituted as fresh authorization. |
| Historical activity snapshots | Implemented with restrictions | Paginated turns, then thread/read on capability errors, then bounded observed events. Unknown detail stays unknown. |
| Slack screenshots | Unsupported | File uploads are not shipped in this preview. |
| Clean package install | Implemented and verified | Empty-prefix install; staged CLI worked after source deletion. Separate from fresh-account Slack onboarding. |

Pigeon resumes saved conversations only after an explicit request and never bypasses
active-writer locks. Discovery and live joining are not an atomic server operation;
the check/join race remains experimental (see UPSTREAM.md). An old Codex client can fall back to an embedded runtime even while a daemon
exists; `doctor` tells you whether Pigeon can see a shared runtime, but cannot prove
that every window is attached to it.

Conversation ownership is now sticky across ordinary messages and restarts. New
notification roots bind automatically; exact old provenance is repaired without
replacing a deliberate selection. Journal retrieval and selector replacement have
local tests plus real Codex/Slack API evidence; see `conversation-memory-proof.json`.
The authenticated browser-click pass also passed, including restart, single connection, in-place picker replacement and automatic question continuation; `browser-conversation-proof.json`. Internal
branches and fixtures are hidden from Pigeon's Slack, MCP and CLI lists; native Codex
client sidebars remain under their own control.

Native goal resume/pause is distinct from ordinary task continuation. See [native goals and confirmed actions](GOALS.md) for exact controls, one-use confirmations and verified limits.

Native responses are validated before transport. Submissions and closures retain an unknown winner on stock Codex; request-specific Slack threads reject late answers and retire controls. MCP questions remain Slack-only. See [arbitration guarantees and limits](ARBITRATION.md).

| Native request capability | Status | Evidence / boundary |
|---|---|---|
| Invalid Pigeon reply rejection | Implemented and verified | Original schema and RPC boundary reject malformed replies; later valid reply resumes the same request. |
| Winner-specific acceptance receipt | Unsupported by current integration/runtime protocol | No acknowledged winner/lookup API; accepted and winner stay null. |
| Native request Slack cleanup | Implemented and verified | Dedicated roots, late-text quarantine and durable control-removal edits; real Slack and shared CLI. |
| Pending-request reconnect | Implemented with restrictions | Same request replayed with a fresh token; uncertain old answers never replayed. |
| MCP local/Slack shared answer | Not implemented | Current tools explicitly expose a Slack-only reply path. Native MCP elicitation remains a future adapter, not a guarantee. |
