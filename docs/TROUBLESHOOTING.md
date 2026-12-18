# Troubleshooting

Start with `pigeon doctor` (or `node dist/cli.js doctor` from a checkout).

| Symptom | Check |
| --- | --- |
| Slack not configured | Run setup and complete the local credential form. |
| Keychain credential unavailable | Unlock the login Keychain and allow the intended executable access. Never paste tokens into logs or an issue. |
| Service stale/stopped | Run `pigeon install-service`. Inspect `pigeon logs`. The service needs the Node installation recorded at setup. |
| Slack disconnected | Check network access and app/token revocation. Socket Mode reconnects automatically after ordinary connection loss. |
| No controllable sessions | Open a shared-daemon Codex session. `codex app-server daemon version` should report a reachable daemon. |
| Daemon package missing | Install a supported official Codex distribution. Review `codex app-server daemon bootstrap --help`; Pigeon does not replace broken managed packages. |
| A window is absent from the list | It may use a private/embedded server, another `CODEX_HOME`, a custom executor, or unsupported client flags. History alone does not establish control. |
| Several projects | DM `sessions`, select a project, and write in its reply thread. The original ambiguous message was not executed. |
| Stale mapping | Select explicitly again. Pigeon never falls through to another project. |
| Approval unavailable | It may have expired, disconnected, resolved locally, or requested an unsupported permission. Review in Codex. |
| Secret/multi-question input | Respond locally in Codex. Those contents are not forwarded. |
| “Delivery could not be confirmed” | Check the current session before resending. Pigeon deliberately does not replay uncertain instructions. |
| Queued message expired | Instructions expire after five minutes. Send a fresh instruction if it is still relevant. Offline stop requests are never queued. |
| Old replies after reconnect | Pigeon catches up the latest turn. A post acknowledgment lost during a crash can produce duplicate notifications. |

`Pause` requests a native turn interruption. `Continue` explicitly resumes the selected saved conversation or starts a new turn in the loaded original
conversation; it does not resurrect a terminated shell command or restore a checkpoint.

To inspect the service locally:

```bash
launchctl print gui/$(id -u)/dev.pigeon.companion
```

Uninstall with `pigeon uninstall`. This removes Pigeon’s LaunchAgent, local runtime,
state and its two Keychain items. Uninstall does not delete the Slack application,
Codex or conversation history. It removes only Pigeon’s owned integration settings and preserves unrelated settings. Stop the bridge before manually
removing its runtime directory.

## Discussion and saved recovery

- `pigeon status` reports the daemon version and whether the verified discussion profile is available. Model discussion is supported on daemons 0.170.0, 0.178.0, and 0.179.0; unknown versions retain deterministic status and fail closed. Reinstalling cannot turn an unverified runtime into a verified one.
- A discussion failure never falls through into a main instruction. Try a fresh status query or repeat the question; incomplete discussion jobs are not silently replayed after a crash.
- `native-fork` and `context-snapshot` are different diagnostic modes. The latter has limited supplied history. A tool-free branch may lack information needed to inspect arbitrary files.
- A saved conversation is not necessarily a stopped process: another private runtime may own it. Writer-lock failure requires returning to that runtime or stopping it legitimately. Pigeon never removes a lock.
- “Continue” requires a unique project/thread. Select a saved conversation, then explicitly request continuation. A missing directory or changed canonical project identity blocks execution.
- Old approval buttons become invalid after restart, expiry, or rebinding. Use a fresh runtime request or resolve locally. A casual “yes” cannot replace native approval controls.
- For expired or revoked Slack credentials, use `pigeon setup --reconnect`. Normal upgrades use `pigeon setup` and do not require copying tokens again.

## Recovery failure categories

`pigeon doctor` reports the latest recovery category. `WRITER_CONFLICT` requires the original owner to release the saved thread; Pigeon never breaks a lock. `BLOCKED` requires the current human request or fresh native approval. `DIRECTORY_UNAVAILABLE` requires restoring access to the original project directory. `IDENTITY_CHANGED` fails before execution. `UNCERTAIN` or `RUNTIME_DISCONNECTED` means no automatic replay: inspect the original session and native result. See [recovery](RECOVERY.md).

## Repeated connection prompts or forgotten updates

Upgrade with `pigeon setup`. Notification provenance repairs old unbound roots without guessing or overwriting an explicit selection. A quoted project name no longer changes a bound thread. Exact-thread backfill restores older visible updates when Slack still has them. Old pickers are replaced on backfill; new pickers are replaced after connection. Use “switch to …” or “sessions” only when you intend to change the thread’s main session. Missing/deleted Slack history is not fabricated.

Native goal resume/pause is distinct from ordinary task continuation. See [native goals and confirmed actions](GOALS.md) for exact controls, one-use confirmations and verified limits.

Native responses are validated before transport. Submissions and closures retain an unknown winner on stock Codex; request-specific Slack threads reject late answers and retire controls. MCP questions remain Slack-only. See [arbitration guarantees and limits](ARBITRATION.md).
