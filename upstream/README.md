# Codex arbitration improvement

Baseline inspected: OpenAI Codex revision `67d8266e06e469e5aef78a23881c7e19c37030b0`.

`validate-native-response-before-claim.patch` moves typed validation for command approvals and structured user input into the mutex-protected callback selection path. Invalid result envelopes retain the pending callback. Error envelopes and other request families retain their existing behavior. The included Rust regression covers an invalid first reply followed by a valid reply from a second connection.

Apply against that baseline with `git apply --check` before `git apply`; run from its `codex-rs` directory:

```
cargo test -p codex-app-server --lib malformed_native_reply_does_not_consume_callback
```

Verification: Rust syntax/format checked; patch applies to the inspected baseline. **Not compiled, not installed, not submitted upstream.** The cargo test attempt was blocked fetching the `fast_float` Chromium-hosted git submodule (SecureTransport connection failure); offline retry confirmed the dependency was absent. This patch is not part of the stock runtime proof.

The patch fixes typed malformed-result consumption for those two families. It does not add winner receipts, perform every request-specific semantic check, or establish exactly-once execution. Pigeon independently validates its outbound responses against the original request.

## Missing acknowledged-resolution contract

A complete solution needs a runtime-owned operation, conceptually `resolve(request-incarnation, request-id, thread-id, turn-id, attempt-id, validated-response)`, used by both legacy native responses and an acknowledged companion call. Names are a proposal, not existing APIs.

The runtime must validate before claiming a winner, preserve applicable connection/ownership and permission checks, and acknowledge only after the matching core request holder accepts the decision. It must distinguish invalid, lost race, canceled, accepted and unknown outcomes. A stable receipt should identify the winning attempt/source and normalized result, with an explicit applied state distinct from command completion. Request-state lookup/replay must return the same receipt after reconnect; runtime restarts need an incarnation boundary so IDs cannot alias.

An additive closure notification alone is insufficient if emitted before core acceptance or lost during disconnect. A preflight pending check cannot eliminate the submission race. Pigeon therefore does not call a guessed endpoint or advertise support for this proposed protocol.

Primary sources: [callback selection](https://github.com/openai/codex/blob/67d8266e06e469e5aef78a23881c7e19c37030b0/codex-rs/app-server/src/outgoing_message.rs#L603), [downstream input application](https://github.com/openai/codex/blob/67d8266e06e469e5aef78a23881c7e19c37030b0/codex-rs/app-server/src/bespoke_event_handling.rs#L1712).

The patch modifies Apache-2.0 Codex source; its context retains that license. See CODEX-LICENSE and CODEX-NOTICE. Pigeon's other source remains under its own license.
