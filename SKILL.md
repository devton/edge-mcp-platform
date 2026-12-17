---
name: edge-mcp-platform
description: Build a multi-tenant platform on Cloudflare whose agents act through a policy-gated MCP server - one Worker for site, API and MCP (OAuth 2.1), Open Policy Agent compiled to Wasm, a per-tenant sealed vault, and Linux servers reached by Worker-generated SSH keys and an outbound runner. Use when an agent must design, build, extend or audit that kind of architecture, even if the user only names one piece (e.g. "host an MCP on Workers", "add OPA", "store client secrets", "connect to my VPS by SSH").
---

## edge-mcp-platform

### Goal

Give an agent one proven recipe for building a multi-tenant "agents operate the company" platform on Cloudflare. In this kind of platform, people and the tenant's own agents share one access model, client secrets never leave the server side, and the tenant's own Linux machines are driven from the edge.

### Scope

- Applies to: new or existing projects that host MCP servers or agent back ends on Cloudflare Workers, with any of the
  pieces below. Each piece can be adopted alone.
- Does not cover: Kubernetes or VM-first architectures (see `iac`, `infra-operations`, `os-platform`). It also does not cover the product's
  own domain logic, or choosing a model provider.

### Architecture (the shape every sub-workflow assumes)

```
                    +--------------------------- one Worker (wrangler.jsonc) ----------------------------+
 browser ---------->| assets (Astro build) | API/BFF routes | <tenant>.<domain> host routing               |
 MCP client ------->| mcp.<domain>: OAuthProvider (DCR + PKCE) -> stateless McpServer per request       |
                    |        every route/tool -> authorize() -> env.POLICY (OPA Rego -> Wasm, in-isolate)   |
                    |  KV: tenants, policy packages, vault:<tenant> (AES-GCM, DEK per tenant, KEK in       |
                    |      Secrets Store)  R2: big files  Workflows: durable jobs  Cron: safety net        |
                    |  Durable Object per tenant: Machines (SSH key, runner sockets), Clock (alarms)        |
                    +-----------------------------------------------^-------------------------------------+
                         ssh2 over cloudflare:sockets (bootstrap)    |  wss /machine/ws (runner dials OUT)
                                         v                           |
                               tenant's Linux server  --  runner.py (systemd, stdlib only)
```

### Command routing (router-only)

Invoke as `/edge-mcp-platform <cmd>`. If subcommands are not parsed, read `<cmd>` from the message and load only that
contract.

| cmd | Load | Use when |
|---|---|---|
| `mcp-worker` | [mcp-worker/SKILL.md](workflows/mcp-worker/SKILL.md) | Worker, OAuth MCP host, KV/R2/DO/Workflows/Pages, host routing, deploy |
| `durable-objects` | [durable-objects/SKILL.md](workflows/durable-objects/SKILL.md) | per-tenant state, alarms/schedules, WebSockets, SQLite storage; DO vs KV/R2/Workflows |
| `access-policy` | [access-policy/SKILL.md](workflows/access-policy/SKILL.md) | who may do what: OPA Rego to Wasm, subjects = users AND agents |
| `vault` | [vault/SKILL.md](workflows/vault/SKILL.md) | client secrets per tenant: seal, grant, inject via stdin, scrub, recover |
| `ssh-bridge` | [ssh-bridge/SKILL.md](workflows/ssh-bridge/SKILL.md) | generate SSH keys, connect Linux servers, outbound runner, temporary bridge |
| `frontend` | [frontend/SKILL.md](workflows/frontend/SKILL.md) | Astro + React + Zustand on the same Worker |
| `go-to-market` | [go-to-market/SKILL.md](workflows/go-to-market/SKILL.md) | position and sell it with `sales-machine-scaffold` |

Default order for a new project: `mcp-worker`, `durable-objects`, `access-policy`, `vault`, `ssh-bridge`, `frontend`, `go-to-market`.
Adding one capability to an existing project: run just that contract plus `access-policy` for its new checks.

### Inputs

- `appDomain`: apex domain (tenants at `<tenant>.<appDomain>`, MCP at `mcp.<appDomain>`)
- `tenantModel`: what a tenant is (company, workspace, project) and its slug rule
- `identity`: how people sign in (wallet, OIDC, email link); the stable subject id
- `agents`: which internal agents (roles) act inside a tenant
- `cloudflareAccount`: account id and an API token with Workers, KV, R2, DO, Workflows, Secrets Store permissions. Read it from the
  environment and never write it into the repository.

### Invariants (apply to every sub-workflow)

1. **One decision point.** Every access check, from UI routes, the proxy, MCP tools, jobs and Durable Objects, calls
   `authorize()`, and that calls the one compiled policy. Never add an ad-hoc `if (user === owner)` check.
2. **Agents are subjects.** Policy input is `{user}` or `{agent, tenant}`. An agent acts only inside its own tenant.
3. **Fail closed.** If the policy is missing, the vault is locked, or a host key does not match, the request is denied with a reason a person can act on.
4. **Secrets are named, never written.** Files, prompts, tool results and logs carry the variable name. Values go into the
   vault, are used server-side only, travel through stdin and not argv, and are scrubbed from any output.
5. **UI/MCP parity.** Whatever a person can do in the UI, their agent can do through an MCP tool under the same
   policy question, shipped in the same change.
6. **No inbound ports kept open.** Servers are reached once by SSH to install a runner that dials OUT over TLS.
7. **No company-specific values in shared code.** Domains, account IDs, store IDs, keys and names live in config or secrets.
   Templates in [reference/](reference/) use `<...>` placeholders.
8. **Ask before load.** Bringing up services on someone's server, turning on schedules, or deploying to production
   needs the owner's explicit go.

### Procedure

1. Classify the request, select one `cmd`, and load only that contract and the reference files it names.
2. Read the project's current state: `wrangler.jsonc`, the Worker entry, the policy, and existing routes and tools. Reuse what
   exists.
3. Execute the contract's Procedure and copy templates from [reference/](reference/), adapting placeholders.
4. Run the contract's Review gate plus the global gate below. Fix any failure before delivery.

### Outputs

- The code and config each contract lists, tests for the policy and for the vault, and a short `docs/architecture.md` that
  states the decisions taken (which pieces are adopted and why).

### Review gate (global)

- [ ] `opa test` passes and `policy/authz.wasm` is rebuilt from the committed Rego.
- [ ] `grep -rE "(sk-|ghp_|xox[bp]-|BEGIN (OPENSSH|RSA) PRIVATE)" .` finds nothing outside test fixtures.
- [ ] No route or tool reads a secret value without a `use` decision first, and none returns a value.
- [ ] Every new UI capability has its MCP tool, or the PR says why not (for example, a browser-only OAuth step).
- [ ] `wrangler deploy --dry-run` builds.

### References

- Templates: [reference/](reference/) (policy, engine, vault, SSH, runner, Machines and Clock Durable Objects, Workflow job,
  MCP server, Worker entry, wrangler, store).
- Runbook: [RUNBOOK.md](RUNBOOK.md)
- Worked example: [example/mcp-platform/](example/mcp-platform/), a whole platform built by running the default order
  (all placeholders, never deployed). Read it to see the contracts assembled; copy from [reference/](reference/).
- Related workflow-blueprint workflows (when installed): `iac`, `os-platform`, `infra-operations`, `c4-architecture`
