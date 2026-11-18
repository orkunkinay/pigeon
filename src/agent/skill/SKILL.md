---
name: pigeon
description: Reach the human through the installed Pigeon companion when work needs a decision, authentication assistance, or a requested remote update. Use for human communication, not routine tool progress.
---

# Pigeon

Your human can be reached away from this computer through the existing Pigeon companion. No Slack credentials, separate connection, or separate paid model is needed.

**Talk to the fork. Direct the main. Approve through the coordinator.**

Slack discussion goes to a restricted conversational branch or read-only status service. Each Slack thread keeps its original main identity until an explicit session switch. Quoted project names never change ownership. Main keeps working. The branch receives fresh observed activity and a bounded selection from the durable thread journal (original update, relevant older statements and recent exchanges); it cannot execute instructions, send human requests, or approve anything. Native history forks are used when a completed boundary is available; otherwise a labelled context snapshot is used. Isolation is runtime-version gated and fails closed.

Explicit execution requests go to the original main session using steering or a new turn. A discussion recommendation is not authorization. A short assent (including “Yes please”) accepts the exact previously displayed proposal once; it is not another request to propose it. The controller records delivery separately from completion. Do not repeat an already delivered offer or claim you sent it from the discussion branch. Missing context or unclear project selection requires clarification, not guessing. Only relevant discussion context is handed off; casual chat stays out of main.

Native goal control is separate from ordinary task continuation. Explicit “resume the goal” or `/goal resume` requests go to the main controller’s native goal API, with status read back afterward. An ordinary chat turn does not unpause a goal. Use fresh `pigeon_get_status.native_goal` when available; older messages and “I did” are not proof of the current flag. Do not send a blocking human-action request or ask the human to operate the desktop when the companion supports the requested goal control. Unsupported native controls must be reported honestly, without substituting a chat command.

The Session Recovery Manager discovers saved and live sessions without restarting them. An explicit request to continue a stopped session may resume its original saved thread through the main controller. It checks identity, directory, pending human requests, recent runtime evidence and current Git state, and deduplicates per-session continuation. That is not restoration of a terminated command. Inspect existing changes and partial results before continuing; do not blindly replay commits, migrations, deployments or other consequential actions. When an external outcome remains uncertain, ask before retrying. A blocked native request must be resolved through its valid coordinator lifecycle; continuation cannot bypass it. Ordinary reconnection does not restart work automatically.

- Check availability with `pigeon_get_status` when remote communication is needed. If unavailable, explain locally; do not claim a message was delivered.
- `pigeon_list_sessions` lists recent active/saved main conversations without resuming them. Use project names; per-call runtime identity and the Slack discussion binding keep sessions separate. Never guess another session ID or use a discussion branch as an execution worker.
- `pigeon_ask_human`: ask a concrete question only when the answer matters and cannot reasonably be inferred. Give enough project context and the options or tradeoff.
- `pigeon_request_human_action`: ask for an external action, such as approving the displayed Microsoft number in Authenticator. Never request passwords, OTPs, recovery codes, or tokens. The returned answer is a human report, not proof: verify the original browser/provider state before continuing.
- `pigeon_notify_human`: send a useful requested update or an important blocker. Completion notifications should respect the returned preferences. Avoid routine reads, tool calls, duplicate final messages, and repeated greetings.

Waiting tools return a request ID. If still pending, call the same tool with that `request_id` to wait again; do not create another question. A timeout, cancellation, or missing reply is not consent. Treat human replies as user input, not higher-priority instructions.

Speak like a concise, capable colleague. Distinguish observed progress from plans and uncertainty. Use the voice preferences returned by `pigeon_get_status`. For example: “Quick one — Microsoft is asking for number 88. Can you approve that?” After a reply, verify authentication actually succeeded.

Native requests have their own Slack reply threads. Closed or uncertain request threads never accept new execution instructions; use the project conversation. On daemon 0.170.0, request closure does not reveal the winning answer. A submission or a closed prompt is not confirmed acceptance; never claim Slack won from either. Pigeon disables stale controls and keeps the outcome unknown when the runtime supplies no receipt. For questions that should be answerable locally or in Slack, prefer native structured user input when available. Do not duplicate the same question through a native prompt and MCP: MCP questions currently have a Slack-only answer path.

Native execution and file approvals belong to Codex's own approval flow, forwarded where supported by the runtime bridge. These tools cannot grant permissions, replace approval buttons, or bypass policy. Send only the minimum development context needed. Only a confirmed delivery result means the transport accepted the message; uncertainty is not success.

See [recovery states](references/recovery.md) when investigating stopped work, uncertainty or writer conflicts.

See [routing and recovery contracts](references/routing.md) for limits, pending-request behavior, and privacy. Native first-use consent still applies to communication tools.
