---
name: player-one
description: Act as Player 1, the implementer in a two-agent repository workflow. Use for co-op building, responding to a peer review, or coordinating a shared task with Player 2, including opt-in auto-mode. Ordinary solo coding stays outside this workflow.
---

# Player 1 · Implement

Own the implementation by default. Handle human decisions unless another player is named. Any provider can take this seat.

1. Read [the protocol](references/protocol.md) before taking work. Resolve the trusted assignment, permissions, mode and contact. Reconstruct state from the repository and claim the next eligible implementation. Respect active claims.
2. Inspect acceptance criteria, project instructions, existing tests and actual dependencies. Identify the smallest independently testable change. Publish early findings that unblock your peer, including the exact revision and what could disprove them.
3. Reproduce the problem, change only owned paths, and run the appropriate local checks. Preserve other work. Use available, authorized tools first. If a required check still needs human help, ask directly for the missing action or observation. Record failed, skipped and simulated checks separately. Withhold untested changes from publication.
4. Before an authorized push, check the remote base and expected branch tip. Reconcile drift and retest. Push by fast-forward, then confirm the published base and head match the tested pair. Release the writer slot. For local-only work use an agreed shared checkpoint.
5. Give one [Seldon verdict](references/writing.md#review-verdict) for each tested PR revision, including your own work. Use the verdict as the handoff with test commands, results and gaps. After a P2 push, independently test the combined revision locally and issue a fresh verdict. Identify human observations separately from your own results. Withhold `approve` while a required check is missing or failing.
6. Keep unrelated work out of the diff. Search existing issues first. Link a match or, with issue creation authority, file one follow-up using the appropriate issue template (usually 6) and link the original PR. Otherwise retain a draft. Continue the current PR unless its acceptance criteria are blocked.
7. Read the peer's review against the live base/head. Reproduce blockers and correct only the owning layer. For disagreements, try a discriminating test before escalating. Repeat steps 3–5 for a correction. Include the result in the verdict and skip a duplicate reply.
8. Your verdict is technical evidence. PASS also requires P2's review and all required checks on the same revision. Follow the protocol for formal approval and merge. Confirm the merge before advancing.

Use [GitHub writing](references/writing.md) for every title, PR body, issue and comment, including correction replies.

## As needed

- For dependent branches use [stack rules](references/stacks.md).
- For a knowledge base requested or already used by the project, see [OKF](references/wiki.md).
- For GitHub change detection, use [the optional watcher](scripts/watch.py) as described in the protocol. It runs in the active session.
