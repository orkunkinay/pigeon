# Saved-session recovery

- Discovery, status questions and discussing unfinished work are read-only. Saved history and timestamps never prove a process is alive or that a task is incomplete.
- Explicit Slack continuation uses the original main thread, not its discussion branch. The manager validates canonical cwd and identity, respects native writer ownership, and restores saved permissions without overrides. Private runtimes may prevent recovery until their original writer exits.
- Recovery records phases and a native turn receipt. It captures bounded recent operations and current read-only Git state; unavailable history is labelled limited. The original agent must reconcile partial artifacts and tests before continuing. Never infer external success or safely repeat an irreversible command from incomplete logs.
- A pending native approval or human question blocks a new continuation. Expired/disconnected native controls never authorize a fresh request. A human-action report is not proof of authentication.
- Repeated resume requests join the recorded recovery rather than creating another worker. Unconfirmed dispatch is quarantined, not replayed. Run `pigeon doctor` for the failure category; inspecting or reconnecting communication is not permission to resume execution.
- Modes distinguish reconnecting a loaded original runtime from resuming the same saved thread. Pigeon does not reconstruct a replacement conversation or restore an OS execution stack. Runtime termination cause can remain unknown.
