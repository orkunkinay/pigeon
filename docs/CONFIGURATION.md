# Configuration

Run `pigeon setup` once. On an already paired installation it updates the staged
service, skill and references, MCP launcher, and owned awareness paragraph using
saved Keychain credentials. It verifies Slack authorization online. Use
`pigeon setup --reconnect` to replace credentials through the local setup form.
No JSON editing is required.

```bash
pigeon status
pigeon doctor
pigeon sessions
pigeon logs
pigeon voice
pigeon uninstall
```

`pigeon voice` shows the current preferences; use `pigeon voice set OPTION VALUE`
to change lightweight settings: formality, humour, verbosity,
proactiveness, preferred language, and form of address. The default is `colleague`.
Personality changes presentation, never observed facts or execution permissions.
See [personality](PERSONALITY.md) for examples and notification policies.

Local state lives in `~/.pigeon` (override with `PIGEON_HOME` for isolated development).
Codex registration respects `CODEX_HOME`; skill discovery is verified through Codex,
with global skills installed in `~/.agents/skills/pigeon` on the supported setup.
Tokens stay in macOS Keychain; do not put tokens in configuration or environment logs.

Discussion isolation is verified on daemons 0.170.0, 0.178.0, and 0.179.0. `status` reports the
runtime version/profile, and `doctor` identifies unavailable shared runtime control.
Unknown versions retain read-only deterministic status and reject model discussion.
A CLI version alone does not prove that its running shared daemon matches.

Current resource limits are implementation constants: two concurrent discussions,
eight loaded branches, sixteen answers before branch rotation, one hour idle branch
retirement, root plus 256 journal events per conversation, and a 12,000-character retrieval budget. They are not a
personality workflow or editable compatibility bypass. Saved session discovery scans
up to 200 recent records; an existing exact binding can locate older metadata.
Native approvals have their own short expiry; ordinary dialogue does not expire after
30 minutes. Human requests specify their own bounded timeout and return expiry state.

Setup and uninstall edit only owned records/files. Modified skill or MCP configuration
is preserved for review rather than overwritten. Uninstall does not remove Codex,
project files, or Slack's copies of messages.

Recovery has no automatic execution-resumption setting. Normal reconnect restores communication only. The default 30-second completed-attempt coalescing window is independent from request expiry and conversation memory. `sessions` lists saved as well as live conversations; `doctor` reads persisted recovery diagnostics without modifying active attempts. See [recovery](RECOVERY.md).

Conversation memory is automatic: root plus up to 256 recent events, selected into at most 12,000 serialized characters per question. There is no personality or token-setting workflow. New notification threads are automatically bound. Existing installations migrate exact recorded provenance during setup/service startup. See [conversation memory](CONVERSATIONS.md).

Native responses are validated before transport. Submissions and closures retain an unknown winner on stock Codex; request-specific Slack threads reject late answers and retire controls. MCP questions remain Slack-only. See [arbitration guarantees and limits](ARBITRATION.md).
