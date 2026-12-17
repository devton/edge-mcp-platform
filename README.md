# edge-mcp-platform

![Edge MCP platform: one Worker with an OAuth MCP, one OPA policy for people and agents, a sealed vault per tenant, Linux servers with no open port](docs/img/edge-mcp-platform.webp)

An agent skill for building a **multi-tenant platform on Cloudflare where people and their agents run a company through
one policy-gated MCP server**. People and agents go through the same door, the same policy decides for both, and
neither ever sees the secret it is using.

> **Why this skill exists and how it was extracted:** read the post
> [Uma base no edge para empresas de agentes](https://www.tonlandia.com/concepts/edge-mcp-platform.html)
> ([English](https://www.tonlandia.com/en/concepts/edge-mcp-platform.html)) on tonlandia.

The skill is a router, seven command contracts, a runbook and tested reference code, in the
[agentic-workflow-blueprint](https://github.com/devton/agentic-workflow-blueprint) format. It carries no customer
name, domain or id. [`example/mcp-platform/`](example/mcp-platform/) is a whole platform built with it.

## The four rules that shape it

| Rule | What the skill makes you build |
|---|---|
| **An agent is a subject, not an accessory.** Each role has its own access: read the company's files, write its own folder, use one API key, nothing more. | One OPA policy (Rego compiled to Wasm, evaluated in the Worker) whose subject is `{user}` or `{agent, tenant}`. Agents never borrow the owner's login. |
| **Whatever the screen does, the MCP does.** | Every screen action and its MCP tool ask the same `authorize()` question, shipped in the same change. |
| **A client's secret is used, never seen.** | A per-tenant sealed vault: values are used server-side, sent to commands on stdin and scrubbed from every output. No route or tool returns one. |
| **The client's machines are part of the operation**, without open ports, VPNs or root passwords lying around. | One SSH session from the Worker installs a runner that dials **out** over a WebSocket; every command after that goes through it. |

## Architecture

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

Each piece can be adopted alone. Everything runs in one Worker because most of the time a tenant's agents are idle,
waiting for their next routine, and Workers do not charge for idle.

## What is in this repository

```
SKILL.md                 the router: goal, scope, architecture, command table, inputs, invariants, global review gate
template.json            command manifest (name, description, contract path)
RUNBOOK.md               operator steps: account setup, build order, checks that need a person, incidents
workflows/<cmd>/SKILL.md one contract per command (goal, scope, triggers, invariants, procedure, outputs, review gate)
reference/               templates the contracts copy from (policy, engine, vault, SSH, runner, DOs, MCP server...)
example/mcp-platform/    worked example: the whole platform, built by running the default order (placeholders only)
docs/img/                the illustration above
scripts/                 package-skill.sh: builds the claude.ai upload zip
```

## Install

The skill is the folder with `SKILL.md`, `workflows/`, `reference/`, `template.json` and `RUNBOOK.md`.

**Claude Code** (personal skill, available in every project):

```sh
git clone https://github.com/devton/edge-mcp-platform ~/.claude/skills/edge-mcp-platform
```

Or for one project only, put it under `.claude/skills/edge-mcp-platform/` in that repository. The `example/` folder
comes along and is harmless; delete it if you want the skill alone.

**claude.ai**: run `./scripts/package-skill.sh` and upload `dist/edge-mcp-platform.zip` as a custom skill in your
claude.ai settings (Capabilities, Skills, Upload skill). Upload the zip, not just `SKILL.md`: without the other files
the skill has only its router and cannot load any command.

claude.ai accepts exactly one `SKILL.md` per skill, so the script flattens each `workflows/<cmd>/SKILL.md` into
`workflows/<cmd>.md`, rewrites the links to match, and checks that every link in the package resolves. The catalog
shows the skill as one entry; the seven commands live inside it and load when the router picks one.

## Use

Ask for any piece in plain words ("host an MCP on Workers with OAuth", "add OPA", "store client secrets per customer",
"connect to my VPS by SSH") and the skill loads. Or call a command directly:

```
/edge-mcp-platform <cmd>
```

| cmd | What it builds |
|---|---|
| `mcp-worker` | the Worker, host routing, the OAuth 2.1 MCP host (dynamic registration + PKCE), KV/R2/Workflows bindings, deploy |
| `durable-objects` | per-tenant state: the Clock (one alarm, idempotent Workflow starts) and the Machines socket hub |
| `access-policy` | the Rego policy, its tests, the Wasm build, `authorize()`, and the owner's access screen and tool |
| `vault` | per-tenant envelope encryption, grants, stdin injection, scrub, recovery codes |
| `ssh-bridge` | per-tenant SSH key, server bootstrap, outbound runner, and a temporary SSH bridge for operators |
| `frontend` | Astro + React + Zustand served by the same Worker, a URL per settings tab |
| `go-to-market` | positioning and sales with [sales-machine-scaffold](https://github.com/devton/sales-machine-scaffold) |

**New project:** run them in that order. Give the agent the inputs first: `appDomain`, `tenantModel` (what a tenant
is), `identity` (how people sign in), `agents` (which roles act inside a tenant) and a Cloudflare API token in the
environment (never in the repo).

**Existing project, one capability:** run that command plus `access-policy` for its new checks.

Example prompts:

- "Use edge-mcp-platform mcp-worker: our domain is acme.dev, tenants are workspaces, sign-in is GitHub through Cloudflare Access."
- "Run edge-mcp-platform vault on this repo and give the `deploy` agent use of `FLY_API_TOKEN` only."
- "edge-mcp-platform ssh-bridge: connect 203.0.113.10 as user ops, then list what is installed."

The skill asks the owner before it brings up services, turns on schedules or deploys to production.

## Rules every command keeps

1. One decision point: every check calls `authorize()`, which asks the one compiled policy.
2. Agents are subjects and act only inside their tenant.
3. Fail closed, with a reason a person can act on.
4. Secrets are named, never written.
5. UI/MCP parity in the same change.
6. No inbound ports kept open on tenant servers.
7. No company-specific values in shared code.
8. Ask before bringing up services, enabling schedules or deploying.

Each contract ends in a review gate; the global one is in [SKILL.md](SKILL.md#review-gate-global) (`opa test`, a
secret grep, no secret read without a `use` decision, a tool for every screen action, `wrangler deploy --dry-run`).

## Worked example

[`example/mcp-platform/`](example/mcp-platform/) is the skill run end to end: one Worker with the OAuth MCP, agent
tokens, six capabilities shared by the screens and the MCP (`whoami`, `access`, `vault`, `machines`, `schedules`,
`files`), the compiled policy, the vault, the Machines and Clock Durable Objects, the scheduled Job workflow, the
runner and the settings screens. Every account value is a placeholder and it is never deployed.

```sh
cd example/mcp-platform
npm ci
npm run check   # opa test, typecheck, unit tests, secret scan, astro build, wrangler deploy --dry-run
cp .dev.vars.example .dev.vars && npm run dev   # try it locally with the dev sign-in
```

## Related

- [skills-blackhole](https://github.com/devton/skills-blackhole): other skills extracted the same way.
- [agentic-workflow-blueprint](https://github.com/devton/agentic-workflow-blueprint): the contract format.
- [sales-machine-scaffold](https://github.com/devton/sales-machine-scaffold): used by `go-to-market`.
