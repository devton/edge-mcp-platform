# Working in this repo

This is the worked example of the `edge-mcp-platform` skill at the root of this repository (../../SKILL.md). Load the
skill before designing or changing a capability; its invariants apply here. Keep every account value a placeholder:
this example is never deployed.

1. One decision point: every check calls `authorize()` (src/lib/policy-engine.ts) -> the one compiled policy.
2. Agents are subjects: `{user}` or `{agent, tenant}`; agents act only in their tenant.
3. Fail closed with a reason a person can act on.
4. Secrets are named, never written: values only through the vault, stdin, scrubbed output.
5. UI/MCP parity: a new action is a capability in `src/core/` (then it is both an API route and an MCP tool).
6. No inbound ports kept open on tenant servers: the runner dials out.
7. No company-specific values in code: the domain is `CONTROL_HOST`.
8. Ask the owner before bringing up services, enabling schedules or deploying to production.

Rules of thumb
- Never add an ad-hoc access check (`owner ===`, `isAdmin`): add a rule in `policy/authz.rego` plus a test in
  `policy/authz_test.rego`, then `npm run policy`.
- Per-tenant customization is data in KV `policy:<tenant>`, never per-tenant Rego.
- Validate slugs and ids with anchored regexes before using them in KV keys, DO names or URLs.
- Edit `runner/runner.py`, then `npm run runner` (a test checks the generated copy matches).
- New Durable Object class: add a NEW migration tag; never edit an applied one.
- Run `npm run check` before pushing.
