# Native request arbitration

Status: Pigeon-side correctness fixes implemented; **full winner identification is not supported by stock daemon 0.170.0**. A successful send is never recorded as accepted. The runtime remains the permission and answer authority.

```mermaid
flowchart LR
    Runtime[Original Codex pending request] --> Local[Local native prompt]
    Runtime --> Coordinator[Request coordinator]
    Coordinator --> Prompt[Dedicated Slack request thread]
    Prompt --> Validate[Validate against original request]
    Validate -->|Valid one-time response| Submit[Submit to original callback]
    Local --> Runtime
    Submit --> Runtime
    Runtime -->|Closure notification only| Closed[Closed · winner unknown]
    Closed --> Edit[Remove Slack controls]
    Prompt -->|Late text or stale action| Reject[Reject in original request context]
```

## States and validation

`pending → submitting → submitted_unknown → closed_unknown` records an attempt and native closure without inventing a winning answer. A send failure or restart produces `uncertain` or `disconnected`. Expiry and supersession retire controls. `accepted` and `winner` remain null: neither a closure notification, a completed turn, an assistant statement nor a matching output is promoted to an authoritative receipt.

Remote input supports one blocking, non-secret question; nonblocking or multi-question forms stay local. Before changing state or sending a frame, Pigeon validates the response's exact shape, original question IDs, answer bounds, advertised choices and one-time decision scope. Persistent grants, extra fields, malformed answers and unknown request IDs are rejected. The RPC response boundary independently checks its original received request. An invalid Pigeon response leaves the callback available; a later valid response can continue the same thread. Denial maps to the original offered `cancel` decision when `decline` is not advertised.

This protects Pigeon's path. It does not repair another client's malformed response against an unpatched Codex daemon. Stock Codex removes its callback before typed decoding; an invalid external client's response can still close it. See [the upstream patch and protocol proposal](../upstream/README.md).

## Request context and Slack UI

Every newly forwarded native request gets a separate top-level Slack prompt and reply thread, bound to its original main identity. Ordinary progress stays in the project conversation. All text in the request thread goes to its coordinator before conversational intent classification. Once closed, expired, superseded or uncertain, it cannot start a coding turn—even if the reply says “Run the tests” or “Resume the goal.” New work belongs in the project conversation.

Slack controls are checked against identity, request, generation, expiry and binding. Pending prompts are edited to remove controls after submission, native closure, disconnect or expiry. Edits are durable and versioned; a slow edit acknowledgement cannot swallow a newer state. If posting races with closure, the returned timestamp still gets a closure edit. Old request roots retain a small context tombstone after sensitive payload pruning. Duplicate events cannot turn a retired request into work.

Upgrade retires legacy controls. Exact known old prompt timestamps from the conversation journal can be edited; unavailable historical timestamps cannot be invented. Legacy mixed project/request roots are conservatively kept as closed request contexts; start a fresh project conversation for new instructions. Tombstones contain identity/routing metadata, not answer bodies. They remain until uninstall.

## Reconnection and restart

Unknown submissions are never replayed. Restart invalidates old tokens and retains unknown outcomes. A fresh native request replay can create a fresh control for the same pending request; its old control remains unusable. Read-only reconciliation can establish that the original turn ended, but records `closed_unknown`, not an inferred winner. Missing history or a missed heartbeat supplies no acceptance evidence. A queued prompt root with an uncertain posting result must not be automatically reposted.

## MCP questions

`pigeon_ask_human` and external-action requests currently expose `answer_scope: slack-only` and `native_runtime_acceptance: not-observed`. Local ordinary chat is not a competing answer to that tool request. Closed MCP question roots also consume late replies after payload pruning. Human-action replies remain reports requiring independent verification.

For a question answerable locally and remotely, prefer native structured user input where available. Do not ask the same question through native and MCP paths at once. Native MCP form elicitation is a possible future shared surface, but needs a supported adapter/schema and the same missing authoritative receipt; it is not implemented here. No second Slack connection or separate model service is introduced.

## Evidence and remaining limits

Run `npx tsx scripts/probe-arbitration.ts --run` for disposable real-daemon cases: both answer orders, races, 25 ms offsets, malformed Pigeon submissions, duplicates, pending replay and persisted-state reopen while the other client answers. Only temporary sessions are targeted. `arbitration-runtime-proof.json` records actual results with acceptance explicitly unknown.

Browser/CLI evidence is recorded separately. Unit tests verify schema rejection, lost receipt handling, tombstones, edit races and migrations; they are not substitutes for real runtime evidence. A component store reopen is not a production daemon crash. Exactly-once external effects, private IDE runtimes, desktop clients, physical sleep and crash-after-acceptance remain uncertified.

The full definition of done—Pigeon identifies the authoritative winner and both interfaces show the same confirmed answer—remains blocked by the missing runtime acceptance receipt and lookup API. Pigeon must not claim it from timing, a SQLite claim, or UI closure.

### Recorded UI run

`arbitration-slack-proof.json` contains scoped real Slack API snapshots and original runtime turns from the actual browser/CLI workflow. Six successful UI cases cover both orders and concurrent inputs for questions and command approvals (native request IDs 53, 71, 72, 73, 74 and 76). Request 53 also survived a real companion restart: replay produced a fresh control for the same request and retired the old control. Late text “Run the tests instead. Use Amber.” in the closed request thread produced no main action or discussion job.

Harness limitations are retained in the evidence: an early next-case turn/start returned the existing active turn 72 instead of a fresh case, so that case was repeated after idle as request 73. The first fixture reached its bounded lifetime while question 75 was pending; that canceled case is not counted as a race. A fresh fixture repeated the question race as 76. All inspected closed prompts had their action controls removed. These outcomes do not identify an authoritative winning channel; winner fields remain unknown.

A final packaged-build smoke test also restarted the companion with native approval 97 pending. Its old control was superseded, a fresh control retained request 97 and the original turn identity, and Slack approval produced one command output and retired the controls. The evidence records companion build identities.
