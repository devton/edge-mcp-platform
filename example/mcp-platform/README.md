# Example: mcp-platform

A worked example of the [`edge-mcp-platform`](../../SKILL.md) skill: a whole multi-tenant platform built by running its
default order (`mcp-worker`, `durable-objects`, `access-policy`, `vault`, `ssh-bridge`, `frontend`). It builds, its tests
pass and `wrangler deploy --dry-run` succeeds, but **it is not deployed and every account value is a placeholder**
(`example.com`, zeroed KV ids, no Secrets Store binding). Use it to see how the contracts fit together.

## The whole picture

```
                    +------------------------------ one Worker (wrangler.jsonc) ------------------------------+
 browser ---------->| assets (Astro build) | /api/* (screens) | <tenant>.<domain> host routing                  |
 MCP client ------->| mcp.<domain>: OAuthProvider (DCR + PKCE) -> stateless McpServer per request            |
 tenant agent ----->|   ... or Bearer agent token (resolveExternalToken) -> subject { agent, tenant }          |
                    |   every route/tool -> src/core capability -> authorize() -> OPA Rego compiled to Wasm   |
                    | KV: tenants, policy packages, vault:<tenant> (AES-GCM, DEK per tenant, KEK in Secrets    |
                    |     Store), schedules, agent tokens   R2: tenant files, run logs   Workflows: Job        |
                    | Durable Object per tenant: Machines (SSH key, runner sockets), Clock (one alarm)         |
                    +----------------------------------------------^-------------------------------------------+
                         ssh2 over cloudflare:sockets (bootstrap)   |  wss /machine/ws (runner dials OUT)
                                         v                          |
                               tenant's Linux server -- runner/runner.py (systemd, stdlib only)
```

Everything runs in one Worker because most of the time a tenant's dozens of agents are idle waiting for their next
routine, and Workers do not charge for idle: one deploy, per-tenant state in Durable Objects, and the policy compiled
to Wasm running inside the same isolate as the request (no network call to decide).

## What is here

| Piece | Where |
|---|---|
| Worker entry, host routing, MCP OAuth, hourly safety net | `src/worker.ts` |
| Capabilities (one function per screen action AND MCP tool) | `src/core/*` (`whoami`, `access`, `vault`, `machines`, `schedules`, `files`) |
| MCP server (stateless, one tool per capability + `tools` meta-tool) | `src/mcp/server.ts` |
| Screens' API | `src/api/router.ts` |
| Access policy (Rego, tests, compiled Wasm) | `policy/`, `src/lib/policy-engine.ts`, `scripts/policy-build.mjs` |
| Tenant vault (envelope encryption, recovery codes, stdin injection, scrub) | `src/lib/vault.ts` |
| Sign-in (Cloudflare Access or dev login) and MCP consent page | `src/lib/identity.ts`, `src/oauth/authorize.ts` |
| Per-tenant Durable Objects | `src/lib/machine-do.ts`, `src/lib/clock.ts` |
| Durable scheduled job | `src/workflows/job.ts` |
| SSH from the Worker, key generation, runner | `src/lib/ssh.ts`, `src/lib/sshkey.ts`, `runner/runner.py` |
| UI (Astro + React islands + Zustand, `/settings/<tab>`) | `src/pages`, `src/components` |
| Temporary SSH bridge (operator tool) | `tools/ssh-bridge/` |

## Develop

```sh
npm ci
cp .dev.vars.example .dev.vars      # DEV_LOGIN=1 lets you sign in by typing an email (dev only)
npm run dev                         # builds, then wrangler dev
npm run check                       # the full review gate (below)
```

Hosts in dev: `localhost` (apex), `mcp.localhost`, `<tenant>.localhost`. For a real MCP client locally use
`wrangler dev --local-protocol https` (token audiences are https).

## Review gate (`npm run check`, also in CI)

- `npm run policy`: `opa test` passes and `policy/authz.wasm` is rebuilt from the committed Rego (OPA pinned).
- `npm run typecheck`, `npm test` (vault, cron, identity, SSH key, capabilities against the real compiled policy).
- `npm run secrets:scan`: no secret-looking values outside test fixtures.
- `npm run build` and `wrangler deploy --dry-run`.

## Deploy

This example is not deployed. To turn it into a real deployment, follow the skill's [RUNBOOK.md](../../RUNBOOK.md): create the KV namespaces, R2 bucket and Secrets Store KEK,
fill `wrangler.jsonc`, set the secrets, choose sign-in ([docs/identity.md](docs/identity.md)), then `npm run deploy`.
