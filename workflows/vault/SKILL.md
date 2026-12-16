## edge-mcp-platform.workflow.vault

### Goal

Let each tenant keep its own secrets (API keys, DB passwords, tokens) sealed at the edge. Agents can use them
underneath and never see them, and nobody can read them back.

### Scope

- Applies to: storing, granting, injecting, scrubbing and recovering per-tenant secrets, with the owner's screen and the
  `vault` MCP tool.
- Does not cover: the platform's OWN secrets. Those are Worker secrets (`wrangler secret put`) or Secrets Store bindings.

### Triggers

- "store client secrets", "API keys per customer", "vault", "agents need a token without seeing it"

### Inputs

- Where values are used: Worker-side fetches to the tenant's tools, and/or shell commands on tenant machines

### Invariants

- Envelope encryption ([../reference/vault.ts](../../reference/vault.ts)):
  - Each value is AES-256-GCM with AAD `<tenant>/<VAR>`.
  - The DEK is random per tenant and stored wrapped, with AAD `dek/<tenant>`.
  - The KEK is ONE Secrets Store secret bound as `VAULT_KEK`. Do not keep per-tenant values in Secrets Store: it has one store per account, a capped count, and static bindings.
- No API, screen, MCP tool, log or model prompt ever returns a value. Views show only the name, a hint (the last 4 characters, or the whole
  value for `*_USER`), who set it and when.
- Policy kind `secret`, where id is the variable: the owner may `write` and `use`, an agent may `use` only when its rule names the variable, and
  `read` does not exist. Ask the policy for each variable before `openSecrets()`.
- Shell injection goes through stdin only (`withEnv`: `eval "$(cat)"; exec </dev/null; <cmd>`). Never put a value in argv, a file or an
  environment file on disk.
- Everything going back to a model, a log, a file or a screen passes through `scrub()`. That covers the raw value and its base64.
- Recovery: N one-time codes, each 120-bit Crockford base32 and wrapped with HKDF. They are shown once as a download. Use HKDF rather than PBKDF2,
  because Workers caps PBKDF2 at 100000 iterations and a random code needs no stretching.
- Never remove the `VAULT_KEK` binding or change its value after any vault exists.
- A bulk paste (a `.env` block) is all-or-nothing: validate every name, then write once.
- The owner registers secrets. Do not scan files for "missing" variables to nag about. Suggest names from the declared
  tool list instead.

### Procedure

1. Copy [../reference/vault.ts](../../reference/vault.ts) to `src/lib/vault.ts`. Write a node test for these cases:
   - a set, list and open round trip;
   - a value moved to another variable or tenant does not open;
   - fallback KEK to store KEK rewraps;
   - a wrong code fails and a right code restores once;
   - `withEnv` quotes `'` correctly;
   - `scrub` replaces the value and its base64.
2. Ask the account owner to create the Secrets Store secret (scope Workers) and to add "Secrets Store Edit" to the deploy
   token. Bind it in `wrangler.jsonc`. Until then the fallback KEK (`FALLBACK_SECRET`) works, and the first open after
   binding rewraps.
3. Routes: list (gate `read` on `settings`), set/delete (gate `write` on `secret` per name), recovery create and restore (owner).
   Put a 20 s timeout on vault POSTs.
4. Usage paths:
   - Worker-side: `openSecrets(env, t, [VAR])`, then a header on the outgoing fetch.
   - Shell: `withEnv(cmd, values)`, then `run(id, cmd, timeout, stdin)` on the machine DO.
   - Either way, `scrub()` the output.
5. Add the `vault` MCP tool (list names, set, delete) and the agent grant inside the `access` tool (`grant_secret`).
6. UI: one row per secret, a "new" form with a blank trailing row, `.env` paste splitting into rows (PEM and JSON stay as one
   value), and an eye toggle only for values typed now. Saved values never come back.

### Outputs

- `src/lib/vault.ts` plus tests, the routes, the `vault` tool, the grant UI, and the Secrets Store binding.

### Review gate

- [ ] `grep -rn "openSecrets" src` shows every call preceded by an `authorize(... "use", {kind:"secret"...})` for those names.
- [ ] No response type includes a value field (check the API types and the MCP tool output).
- [ ] The tests above pass, including the KEK rewrap test and the recovery test.
- [ ] A routine's log of `echo $VAR` shows `[VAR]`.

### References

- Parent: [../SKILL.md](../../SKILL.md). Policy: [../access-policy/SKILL.md](../access-policy/SKILL.md). Machines:
  [../ssh-bridge/SKILL.md](../ssh-bridge/SKILL.md)
