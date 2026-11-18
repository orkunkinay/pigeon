# One discussion, one main session

These are illustrative messages; progress numbers must come from actual observations.

**You:** Why use Playwright here?  
**Pigeon:** It is the browser layer in the current tests. Direct CDP could reduce overhead, but we have not measured that yet.

**You:** Would CDP be faster?  
**Pigeon:** Possibly. We should compare equivalent runs before changing the implementation.

Those questions stay in a restricted conversational branch. They do not steer main.

**You:** Tell Codex to benchmark CDP too.  
**Pigeon:** Passed that to the main session.

That acknowledgment requires native delivery acceptance; it does not claim completion.

**You:** Stop the current tests.  
Pigeon interrupts the exact main turn through the runtime.

**You:** Continue AgentLane.  
Pigeon resolves the project, checks ownership, resumes saved conversation if needed,
and asks main to inspect partial work before continuing. It cannot restore an OS process.

Authentication assistance and native approvals remain separate. A correlated “Done”
reports a human action; the original agent must verify the provider's resulting state.
Typing “yes” in ordinary discussion never substitutes for a native approval control.

**You:** What happened to AgentLane? Don’t resume anything yet.  
Pigeon discusses the available history; main stays stopped.

**You:** Okay, continue.  
Pigeon verifies pending requests and project state, resumes the original conversation,
and sends one reconciled continuation. An immediate “Continue it” joins that operation
rather than creating another turn. An unconfirmed dispatch is never replayed.
