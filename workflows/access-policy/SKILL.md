## edge-mcp-platform.workflow.access-policy

### Goal

Answer every "may this subject do this action on this resource?" question with one Open Policy Agent policy, compiled to Wasm and evaluated inside the Worker, for people and agents alike.

### Scope

- Applies to: the Rego policy, its tests, the build step, the engine wrapper, the per-tenant policy package, and the
  owner's access screen and MCP tool.
- Does not cover: authentication (who the user is). That comes from the session or the OAuth token props.

### Triggers

- "add OPA", "access control", "permissions per role/agent", "who can see/write what"
- Files: `policy/*.rego`, `src/lib/policy*`

### Inputs

- The resource kinds and actions of the product. The tenant facts (owner, members). What the owner may customize.

### Invariants

- The input shape is fixed and documented at the top of the Rego file: `subject` (`{user, invited}` or
  `{agent, tenant}`), `action`, `resource {kind, tenant, id}`, and `tenant` (facts plus package).
- The output is `decision = {allow}` or `{allow:false, status:401|403, reason}`. The reason is a sentence a person can act on,
  for example "The owner grants folders in settings".
- Defaults live in Rego. What each tenant changes lives in KV `policy:<tenant>` as data (`grants` per user,
  `agents[role].can[]` rules), never as per-tenant Rego.
- Folder grants are path prefixes ending in `/`, and `*` means all. An agent always writes its own folder.
- Nobody ever has `read` on kind `secret`.
- The engine is loaded once per isolate (`loadPolicySync`) in the Worker entry and passed as `env.POLICY` to the app,
  DOs and Workflows. Any error is a 503 deny.
- `authz.wasm` is committed, and the build recompiles it. A missing `opa` binary falls back to the committed file, while
  `npm run policy` (with tests) must fail loudly.
- Pin the OPA version.

### Procedure

1. Copy [../reference/authz.rego](../../reference/authz.rego) and [../reference/authz_test.rego](../../reference/authz_test.rego)
   to `policy/`. Rename kinds and actions to the product's own. Keep one test per rule, plus a 401 test and a 403 test.
2. Copy [../reference/policy-build.mjs](../../reference/policy-build.mjs) to `scripts/`. Add `"prebuild": "node scripts/policy-build.mjs"`
   and `"policy": "node scripts/policy-build.mjs --test"` to package.json. `ENTRY` must match `package` plus `/decision`.
3. Add `@open-policy-agent/opa-wasm`. Copy [../reference/policy-engine.ts](../../reference/policy-engine.ts). In the Worker
   entry, `import authzWasm from "./policy/authz.wasm"` and `const POLICY = policyOf(authzWasm)`.
4. Replace every existing ad-hoc check with `authorize()`. To list them, grep for `owner ===`, `isAdmin`, `role ==`.
5. Give the owner one screen and one MCP tool (`access`: get, set, check, grant) that edit `policy:<tenant>`. Both are gated by
   `write` on `members`. Include a "test a check" input that runs `authorize()` and shows the decision.
6. Optional: run the same Rego and package in an OPA sidecar on a tenant machine for internal agents
   (`opa run --server` with a bundle). This needs the owner's OK before any service starts.

### Outputs

- `policy/authz.rego`, `policy/authz_test.rego`, `policy/authz.wasm`, `scripts/policy-build.mjs`, `src/lib/policy-engine.ts`,
  and the access screen and tool.

### Review gate

- [ ] `npm run policy` prints `PASS: N/N` and rebuilds the wasm.
- [ ] `grep -rn "owner ===\|isAdmin" src` returns nothing outside the policy layer.
- [ ] An agent subject with a different `tenant` is denied everything (there is a test for it).
- [ ] Removing `env.POLICY` makes every protected route return 503, not 200.

### References

- Parent: [../SKILL.md](../../SKILL.md). OPA docs: Wasm compilation (`opa build -t wasm -e`), `@open-policy-agent/opa-wasm`.
