# CLAUDE.md

The repo is the record of the project. Before working in an area, read the doc that covers it, and update that doc in the same pull request when the area changes.

- `.claude/docs/overview.md`: layout, commands, environment, deploy and migrations, cloud sessions, conventions
- `.claude/docs/decisions.md`: choices made and alternatives turned down. Don't reopen one without a new reason.
- `.claude/docs/midgard.md`: the contract with the midgard frontend. Midgard's CLAUDE.md links to this path, so don't move it.

## Working here

- The simplest change that fully solves the stated problem wins. Extract a shared helper when a second call site needs it, not before.
- If the right fix needs a wider change than was asked for, ask first.
- Say so when a request or design looks wrong. Charlie wants pushback, not agreement.
- While iterating, run only the touched package's checks (the per-package loop in overview.md). Run the full suite once, before opening a pull request.
- A subagent reads this file but not the docs it links. Name the doc sections and files it needs in its brief.
