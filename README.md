# edge-mcp-platform

![Edge MCP platform: one Worker with an OAuth MCP, one OPA policy for people and agents, a sealed vault per tenant, Linux servers with no open port](docs/img/edge-mcp-platform.webp)

A multi-tenant platform on Cloudflare where people **and their agents** run a company through one policy-gated MCP
server. People and agents go through the same door, the same policy decides for both, and neither ever sees the
secret it is using.

> **Why this exists and how it was built:** read the post
> [Uma base no edge para empresas de agentes](https://www.tonlandia.com/concepts/edge-mcp-platform.html)
> ([English](https://www.tonlandia.com/en/concepts/edge-mcp-platform.html)) on tonlandia.
> This repo is built from the [`edge-mcp-platform`](https://github.com/devton/skills-blackhole/tree/main/skills/devops/edge-mcp-platform)
> skill the post describes.

## The four rules that shape it

| Rule | How this repo keeps it |
|---|---|
| **An agent is a subject, not an accessory.** Each role has its own access: read the company's files, write its own folder, use one API key, nothing more. | The policy's subject is `{user}` or `{agent, tenant}`. The owner mints an agent token; the agent connects to the MCP with it and never borrows the owner's login. |
| **Whatever the screen does, the MCP does.** | Each action is one capability in `src/core/`. The screen's `/api/<name>` route and the MCP tool `<name>` call the same function and ask the same policy question. |
| **A client's secret is used, never seen.** | The vault seals values per tenant; no route or tool returns one. Commands get them on stdin, and output is scrubbed before it reaches a model, a log or a screen. |
| **The client's machines are part of the operation**, without open ports, VPNs or root passwords lying around. | One SSH session installs a runner that dials **out** over a WebSocket; every command after that goes through it. |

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

Nothing is deployed yet. Follow [RUNBOOK.md](RUNBOOK.md): create the KV namespaces, R2 bucket and Secrets Store KEK,
fill `wrangler.jsonc`, set the secrets, choose sign-in ([docs/identity.md](docs/identity.md)), then `npm run deploy`.
