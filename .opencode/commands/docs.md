---
description: Run the docs pipeline: evidence, audit, scoped rewrite, gate
agent: spec-scout
---
Work on $ARGUMENTS as documentation, not as a new protocol.

Do not skip stages. Do not merge unrelated questions into one task.

1. **Evidence (spec-scout).** Restate the exact question. Return claim-level
   evidence with primary-source quotes, `path:line` code references, and
   explicit unknowns. If the question is compound, split it and return the
   split before doing research.

2. **Audit (docs-auditor).** Give the auditor the current files and the
   evidence report. It classifies each existing claim as verified,
   unsupported, contradicted, mixed, or stale, with file:line evidence. It
   makes no edits.

3. **Rewrite (research-author for research notes, erc-author for drafts).**
   The writer may use only verified evidence. Unsolved claims stay unknown or
   are removed. The writer reports a claim-to-location map and lists every
   removed claim. A draft writer may not introduce a new wire rule.

4. **Gate (docs-auditor for research and documentation, erc-critic for ERC
   drafts).** The gate rechecks the rewritten text against the same evidence
   report. It returns PASS or FAIL with file:line evidence.

If the gate fails, fix only the blocking claims and re-run the same gate. Do
not start a new evidence report to escape a failure. Stop after three rounds
and report the final verdict plus every unresolved claim.

The pipeline does not authorize inventing a new format. A proposed format
needs an explicit decision from the user first.

After the gate, run `bun run check:docs` and `git diff --check`.
