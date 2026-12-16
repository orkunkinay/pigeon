# Pigeon

**Your coding agent is one message away.**

Your agent is working on your computer. You’re somewhere else.

It needs approval, has a question, or you simply want to know what it’s doing.
Pigeon connects your running Codex sessions to Slack, so you can stay involved
without returning to your terminal.

**Working preview for macOS.** Real Slack round trips, live steering, native command
approvals, structured human input, native read-only forks, and saved conversation
recovery have been tested. Current arbitration tests use Codex daemon and CLI 0.170.0; earlier fork evidence also covers CLI 0.169.0. See the [evidence](docs/TESTING.md), including the
restrictions below. This package has not been published to npm.

Native requests now have separate reply threads, validated responses and disappearing controls. Current Codex does not identify which response won; Pigeon keeps acceptance unknown instead of calling a send successful. [Arbitration guarantees](docs/ARBITRATION.md).

**Visual docs:** an interactive demo, annotated Slack setup guide, routing rules, troubleshooting
and architecture notes live in [`website/`](website/index.html). It is a static site; preview it
with `python3 -m http.server -d website` and rebuild the docs pages with `node website/build.mjs`.

![Pigeon conversation showing a real session continuity test](docs/demo.svg)

**Talk to the fork. Direct the main. Approve through the coordinator.**

```mermaid
flowchart LR
    Slack[Slack] --> Router[Pigeon router]
    Router -->|Questions| Fork[Restricted conversation fork]
    Router -->|Instructions / stop| Main[Original main session]
    Router -->|Approvals / human help| Coordinator[Request coordinator]
    Router -->|Explicit continue| Recovery[Saved conversation recovery]
    Recovery --> Main
    Main -.->|Read-only observations| Fork
```

Open Codex normally. Questions stay beside the work; execution instructions reach the
original thread. Pigeon uses native forks with enforced read-only permissions and
no external tools. It never treats a saved transcript as proof of a running worker.

## Try it

Requires macOS, Node.js 24+, npm, Slack workspace permission to install a custom
app, and an authenticated Codex installation with a reachable shared daemon.

From this checkout:

```bash
npm ci
npm run build
node dist/cli.js setup
```

Setup opens a local page with the Slack app manifest. Create and authorize the
app, save its two tokens to Keychain, and send Pigeon the one-time pairing phrase.
The installer creates a persistent macOS LaunchAgent, installs the Pigeon skill and
supporting references, registers its MCP tools, and adds a short global awareness paragraph. You can close the terminal.

In Slack, DM Pigeon `sessions`, choose a recognizable project, and continue in
that thread. Separate threads keep separate projects. When several sessions exist,
Pigeon asks you to choose; it does not guess. A pending read-only question continues once after selection. Execution instructions
are not replayed by delayed selector controls; send those after connection.

Slack requires an app installation and a Socket Mode token once. This preview’s
standalone installer still asks you to transfer those two tokens into its local
form. It does not offer a fictional one-click OAuth flow. See [Slack setup](docs/SLACK.md).

## Pick up where you left off

Your agent stopped. Your conversation didn’t disappear. Say “Continue AgentLane”
to recover the original saved thread. Pigeon checks pending requests and current
state, captures partial-work evidence, and asks main to verify unfinished operations
before continuing. Duplicate continuations are coalesced; uncertain delivery is never
replayed. This recovers conversation, not a terminated process. See [recovery](docs/RECOVERY.md).

## The thread remembers

A notification already knows which agent sent it. Reply in its thread: no repeated
connection step, and quoting another project does not change the session. Pigeon
retrieves the original update, relevant earlier statements and recent exchanges from
a durable local journal within a fixed context budget. Internal branches stay out of
its session picker. After connection, the picker becomes a plain confirmation and
a pending read-only question continues once. See [conversation memory](docs/CONVERSATIONS.md).

## Talk naturally

| Message | What Pigeon does |
| --- | --- |
| “What are you doing?” | Returns observed state without a main turn. |
| “Would CDP be faster?” | Discusses the trade-off in a restricted branch while main keeps working. |
| “Tell Codex to benchmark that too.” | Hands relevant discussion context to the original main. |
| “Focus on latency first.” | Sends your instruction to the original session; steers if a turn is active. |
| “Pause.” | Requests interruption of that session’s active turn. This does not create a resumable process checkpoint. |
| “Continue AgentLane.” | Resumes the selected saved conversation, or continues the loaded original main; never restores a killed process. |
| “Let me know when it’s finished.” | Watches completion of the current Codex turn. |
| A reply to a structured question | Resolves that exact pending request when there is one question. |
| Approve once / Deny | Submits a validated one-time decision. Native closure does not identify the winning answer. |

Important agent messages and completed results arrive proactively after you connect the session. For an
Authenticator prompt, the agent can report the displayed number through that
conversation. Approve in the provider’s own trusted app; the agent must check
whether authentication succeeded. Pigeon does not access Authenticator.

## A colleague you can message

Pigeon’s default `colleague` voice is casual, concise and honest about what it has
actually observed. “What’s failing?” can follow a status question; “fix those first”
keeps the same project and the previous exchange. Unknown details go to the restricted
conversation branch, with no separate model API. A displayed proposal needs explicit assent
before Pigeon passes it to main.

Routine progress stays quiet. Human requests, meaningful failures, requested updates
and completed turns get through. Customize with `pigeon voice`, for example
`pigeon voice set humour off` or `pigeon voice set language tr`.
See [routing and recovery](docs/ARCHITECTURE.md) and [personality and conversation](docs/PERSONALITY.md) for all options and limits.

## Compatibility and boundaries

If Pigeon can’t verify discussion isolation for your Codex version, it sends a
Slack DM explaining why read-only discussion is disabled. You can still use
`status` and `sessions`. Pigeon announces the limitation once per version change,
including on first connection, and tells you when discussion becomes available again.
Reconnecting or restarting on the same version does not repeat the warning.

- **Implemented and verified:** shared-daemon discovery; same-session Slack conversation;
  active-turn steering; native command approval; structured input in Plan mode;
  explicit session selection; local Keychain storage; LaunchAgent startup and bridge restart.
- **Implemented with restrictions:** deterministic status phrases; completion of a turn rather
  than arbitrary semantic milestones; one-question structured input; command approvals with
  a complete displayable command and no additional permission bundle; reconnect catch-up of
  the latest turn only. See [compatibility](docs/COMPATIBILITY.md).
- **Implemented and verified on daemon 0.170.0:** native discussion forks, follow-up continuity, non-interfering Slack questions, and cold recovery of the original conversation.
- **Experimental:** the Codex daemon/control protocol itself, cross-version behavior, the live-only join race, and
  recovery after a Codex daemon restart. Pigeon does not restart Codex during installation.
- **Unsupported:** attaching to arbitrary private stdio/embedded runtimes; generic terminal
  injection; file-change or broad permission approvals; Slack file uploads/screenshots;
  multi-question forms; Windows/Linux installation.

A saved conversation is not a live connection. Pigeon lists active and recent saved
conversations, and resumes saved work only after an explicit request. It checks before joining with `thread/resume`; there is
an upstream check/join race described in [the architecture](docs/ARCHITECTURE.md).
Desktop and IDE compatibility depends on whether that particular surface uses the
shared runtime. The dedicated Codex desktop app has not been tested here.

## Local, with no Pigeon service bill

Pigeon uses Slack Socket Mode, your Mac, SQLite, and your existing Codex access.
Fork conversations consume ordinary Codex quota. There is no cloud worker, tunnel,
hosted database, separate LLM API, or recurring
Pigeon subscription. **Codex’s own access and usage are still your responsibility.**
Slack Free allows ten installed apps and exposes the latest 90 days of history;
Pigeon occupies one app slot. [Slack’s Free limits](https://slack.com/help/articles/115002422943-Usage-limits-for-free-workspaces).

## Your agent knows Pigeon

Setup installs a global skill, registers five human communication tools, and adds a short
awareness paragraph without replacing your instructions. The agent can ask a question,
request external assistance, send an update, or check whether its human is reachable.
The tools share the existing companion and return replies to the original caller.

Fresh-session discovery and a real agent-initiated Slack message are verified.
Codex’s first-use tool consent still applies; setup does not weaken execution approvals.
See [agent integration](docs/AGENT-INTEGRATION.md) for contracts, recovery, and consent.
MCP replies also work in private runtimes; independent live steering still requires the shared daemon.

## Diagnostics

```bash
pigeon status
pigeon doctor
pigeon sessions
pigeon logs
pigeon uninstall
```

Use `node dist/cli.js …` when running from source. To install the CLI locally,
`npm pack` then `npm install -g ./pigeon-dev-cli-0.1.0.tgz`. The bare npm name
`pigeon` belongs to a different project; **do not use `npx pigeon`** for this tool.
`@pigeon-dev/cli` is a proposed, unpublished name; scope ownership is not established.

Uninstall removes Pigeon’s service, Keychain items, and local state. Remove the
Slack app separately in Slack if desired. Pigeon’s owned skill, MCP registration, and instruction paragraph are removed safely;
other Codex settings and conversations are preserved.

## Build and contribute

```bash
npm run check
npm test
npm run format:check
npm run build
```

Read [architecture](docs/ARCHITECTURE.md), [research](docs/RESEARCH.md),
[tests and benchmarks](docs/TESTING.md), [security](SECURITY.md), and
[contributing](CONTRIBUTING.md). Runtime adapters, routing, persistence, approvals,
and Slack transport are separate modules. Native approvals remain subject to
Codex’s own policy; Pigeon never approves automatically.

MIT licensed. Prepared for `orkunkinay/pigeon`; no remote repository or npm
package is created by setup.

Native goal resume/pause is distinct from ordinary task continuation. See [native goals and confirmed actions](docs/GOALS.md) for exact controls, one-use confirmations and verified limits.

Native responses are validated before transport. Submissions and closures retain an unknown winner on stock Codex; request-specific Slack threads reject late answers and retire controls. MCP questions remain Slack-only. See [arbitration guarantees and limits](docs/ARBITRATION.md).
