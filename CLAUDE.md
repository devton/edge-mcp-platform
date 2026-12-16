# Working in this repo

This repository is the home of the `edge-mcp-platform` skill (SKILL.md, workflows/, reference/, RUNBOOK.md) plus a
worked example in example/mcp-platform.

- The skill stays generic: no customer names, domains, account or store IDs. Templates use `<...>` placeholders.
- Contracts follow the agentic-workflow-blueprint shape (Goal, Scope, Triggers, Inputs, Invariants, Procedure, Outputs,
  Review gate, References). Keep links relative so the folder works wherever it is installed.
- When a contract or a reference file changes, update the example in the same PR if it uses that piece, and run
  `npm run check` in example/mcp-platform.
- The example is never deployed: keep every account value a placeholder. Its own rules are in
  example/mcp-platform/CLAUDE.md.
