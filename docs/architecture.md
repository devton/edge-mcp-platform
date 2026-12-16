# Architecture decisions

## Storage per entity

| Entity | Store | Why |
|---|---|---|
| Tenant record, user index, policy package, agent tokens (hashes), schedules | KV | small JSON read on most requests, written rarely |
| Vault (`vault:<tenant>`) | KV | one sealed document per tenant; values never leave sealed |
| OAuth grants and tokens | KV (`OAUTH_KV`) | owned by `@cloudflare/workers-oauth-provider` |
| Machines (SSH private key, runner sockets, pending replies) | Durable Object per tenant | serialized state, hibernatable WebSockets, the key never leaves it |
| Clock (next run per job, running jobs) | Durable Object per tenant | one alarm = min of next times; one run at a time per job |
| A scheduled run | Workflow (`Job`) | checkpointed steps survive restarts |
| Tenant files, run logs | R2 (`t/<tenant>/...`) | blobs, listing by prefix |

## Capabilities, not routes

`src/core/*` holds one function per capability. The screens' API (`/api/<name>`) and the MCP tool of the same name both
call it, so they ask the same policy question and return the same shapes. Adding a screen action without its MCP tool
is not possible by construction.

## Subjects

- A person: signed-in through Cloudflare Access (or dev login), session cookie on the apex and its subdomains. Through
  MCP, the OAuth token's props `{ user, tenant }` (the tenant is picked on the consent page).
- An agent: an agent token minted by the owner (`access` action `agent_token`), presented as the MCP bearer and resolved
  by `resolveExternalToken`. Props `{ agent, tenant }`. A scheduled job runs as the agent role named in the schedule.

## Deviations from the skill's reference

- No `@astrojs/cloudflare` adapter: the API and MCP live in the Worker (`src/worker.ts`), Astro builds static pages
  served by the assets binding. Add the adapter when a page must render on the server.
- `Clock.tick(jobs)` receives the jobs from the Worker's cron instead of a reload callback.
- ssh2's native crypto module is aliased in `wrangler.jsonc` (the relative specifier) and `__dirname` is defined, so
  wrangler bundles it without a Vite step.
