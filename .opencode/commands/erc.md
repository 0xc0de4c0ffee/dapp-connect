---
description: Run the ERC pipeline: brief, draft, adversarial gate
agent: erc-architect
---
Work on $ARGUMENTS as an ERC, not a NIP.

Follow the pipeline in this order and do not skip a stage:

1. **Brief (erc-architect).** Produce the Problem, Prior art and ownership,
   Section outline, Requirements `R1..Rn`, Exclusions, and Open decisions.
   Do not draft prose into the specification.

2. **Draft (erc-author).** Hand the brief to `erc-author` with the exact file
   path. The author follows the outline, places each `Rn` exactly once, and
   reports the requirement map. The author may not add requirements.

3. **Gate (erc-critic).** Hand the brief and the new draft to `erc-critic`.
   It returns PASS or FAIL with file:line evidence and a requirement map.

If the verdict is FAIL, fix only the blocking defects and re-run the critic on
the same brief. Do not start a new brief to escape a failure, and do not
rewrite sections the critic passed.

Stop after three gate rounds. Report the final verdict, the requirement map,
and every defect left open. Never report a draft as finished while a blocking
defect or an unverified wire claim remains.

After the gate, run `bun run check:docs` and `git diff --check`.
