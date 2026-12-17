## edge-mcp-platform.workflow.mcp-worker

### Goal

Serve the site, the API and a remote MCP server (with its own OAuth 2.1 login) from one Cloudflare Worker, with
per-tenant state in KV, Durable Objects, R2 and Workflows.

### Scope

- Applies to: the Worker entry, `wrangler.jsonc`, host routing, the MCP endpoint and its OAuth, storage choices, and deploy.
- Does not cover: the rules themselves ([../access-policy/SKILL.md](../access-policy/SKILL.md)) or the UI
  ([../frontend/SKILL.md](../frontend/SKILL.md)).

### Triggers

- "host an MCP server on Cloudflare", "remote MCP with OAuth", "Workers + Durable Objects", "multi-tenant subdomains"
- Files: `wrangler.jsonc`, `worker.js`, `src/mcp/**`

### Inputs

- `appDomain`, `tenantModel`, `identity` (from the parent), and the tool list the MCP must expose

### Invariants

- One Worker; `assets.run_worker_first: true`, so host rules also cover static pages.
- The MCP is **stateless**: build one `McpServer` and one `WebStandardStreamableHTTPServerTransport`
  (`sessionIdGenerator: undefined`, `enableJsonResponse: true`) per request. No session Durable Object is needed for request/response tools.
- MCP auth uses `@cloudflare/workers-oauth-provider`: dynamic client registration, PKCE, `resourceMetadata`. `/authorize`
  is YOUR page, where the user signs in, picks the tenant and allows. The token's `props` (`{user, tenant}`) are the only identity
  the tools trust.
- Choose storage by access pattern:
  - KV: small JSON read often (tenant records, policy packages, vaults, routes).
  - Durable Object: per-tenant serialization, WebSockets, alarms.
  - R2: blobs and large files.
  - Workflows: multi-step jobs that must survive restarts, with per-step retries.
  - Pages, or Workers static assets: a static-only site.
- Tool descriptions and server `instructions` are the agent's map. Name the files, the tools, and the rules (never write
  secret values, and what to ask the owner).
- Every tool calls `authorize()` with the same question the matching screen asks (parent invariant 5).
- Validate every slug and host with an anchored regex before using it in a KV key, a DO name or a URL.

### Procedure

1. Copy [../reference/wrangler.jsonc](../../reference/wrangler.jsonc) and [../reference/worker.js](../../reference/worker.js).
   Fill the placeholders. Create the KV namespaces and R2 bucket with `wrangler kv namespace create`, `wrangler r2 bucket create`.
2. Route hosts in this order: exact paths on the apex (e.g. `/machine/ws`), then `mcp.<domain>` through the OAuth provider, then
   `<tenant>.<domain>` (look up `tenant:<slug>` in KV, redirect unknown ones home), then the app.
3. Copy [../reference/mcp-server.ts](../../reference/mcp-server.ts). Gate the whole endpoint with `use` on `mcp`, then add
   one `registerTool` per capability, each asking its own policy question. Add a `tools` meta-tool
   (list, describe, call by name), so clients that cached an old tool list still reach new tools.
4. Durable Objects (design rules, templates and tests in [../durable-objects/SKILL.md](../durable-objects/SKILL.md)): add each class to `durable_objects.bindings` and to a new `migrations` tag (`new_sqlite_classes`).
   Name RPC methods something other than `fetch` or `connect` (`connect` collides with the sockets handler).
5. Schedules: one `Clock` DO per tenant with `setAlarm`, which starts a Workflow instance per run. An hourly cron re-arms
   any clock that lost its alarm.
6. Deploy: `npm run build && npx wrangler deploy`. If custom domains are attached outside wrangler, re-attach them after
   each deploy through the account Workers Domains API (`PUT /accounts/<id>/workers/domains`), because deploy drops domains it
   does not declare.
7. Test with a real MCP client: add `https://mcp.<domain>/mcp`, complete the OAuth, list tools, call one allowed tool and one
   denied tool.

### Outputs

- `wrangler.jsonc`, the Worker entry, `src/mcp/server.ts` plus tools, the DO and Workflow classes in use, and a deploy script.

### Review gate

- [ ] An unauthenticated call to `/mcp` returns 401. A token for tenant A cannot read tenant B.
- [ ] Every tool has a policy check (grep `registerTool` and `authorize` in the same handler).
- [ ] The MCP client completes dynamic registration and PKCE without manual client IDs.
- [ ] `wrangler deploy --dry-run` passes, and the DO migrations list every class once.

### References

- Parent: [../SKILL.md](../../SKILL.md)
- MCP TypeScript SDK (Streamable HTTP), `@cloudflare/workers-oauth-provider`, Cloudflare Durable Objects / Workflows docs
