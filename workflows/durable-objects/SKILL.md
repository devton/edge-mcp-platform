## edge-mcp-platform.workflow.durable-objects

### Goal

Model per-tenant, per-machine or per-session state as Durable Objects. Each object is a single-threaded instance with its own storage, alarms and
WebSockets. Choose DOs deliberately rather than KV, R2 or Workflows.

### Scope

- Applies to: choosing DO vs KV/R2/Workflows/D1, object naming and sharding, storage (key-value and SQLite), alarms,
  WebSocket hibernation, RPC from the Worker and from Workflows, migrations, and tests.
- Does not cover: what the objects do for a product feature. That belongs to the feature's own contract (for example
  `ssh-bridge` for the Machines DO).

### Triggers

- "Durable Objects", "per-tenant state", "schedule per customer", "WebSocket server on Workers", "rate limit / lock per
  user", "realtime room"

### Inputs

- The entity each object stands for (tenant, machine, room, user). Its traffic (requests per second, open sockets). What must be strongly
  consistent.

### Choose the store

| Need | Use | Why |
|---|---|---|
| Small JSON read on most requests, written rarely (tenant record, policy package, vault) | **KV** | Global reads served from cache. Writes are eventually consistent, so it is unsafe for counters or locks. |
| Blobs and large files (uploads, exports, logs) | **R2** | Object storage, streamed. |
| Serialized read-modify-write for one entity (counters, a queue, "one run at a time", the source of truth for a tenant's schedules) | **Durable Object** | One instance per id; requests are processed one at a time, and storage writes are transactional. |
| Hold WebSockets (agents' runners, realtime UI) | **Durable Object** with the hibernation API | Sockets survive the object being evicted from memory. |
| Wake at a time per entity (schedules, idle shutdown, retries, provisioning steps) | **DO alarm** | One alarm per object. |
| A multi-step job that must survive restarts, with per-step retries and long sleeps | **Workflows**, started by a DO or a route | Checkpointed `step.do`; free `step.sleep`. |
| Relational queries across many tenants | **D1** (or an external DB) | DOs are not for cross-entity queries. |

### Invariants

- **One object per entity**, addressed by `idFromName(<validated slug>)`. Validate the slug with an anchored regex before
  you name an object with it. Never create one object for "everything": it becomes the bottleneck.
- **Use the SQLite backend for new classes.** Declare them in `migrations` with `new_sqlite_classes` and tag every change
  (`v1`, `v2`...). Never edit or reorder an applied migration. Renames and deletes are migrations too (`renamed_classes`, `deleted_classes`).
- **Storage**:
  - `ctx.storage.get/put` for a few documents.
  - `ctx.storage.sql.exec(...)` when rows grow (history, logs, queues). Create tables idempotently in the constructor
    inside `ctx.blockConcurrencyWhile()`.
  - Keep each stored value well under the per-value limit (check the current Cloudflare docs).
- **In-memory fields are a cache only.** The object can be evicted at any time. Everything that matters is in storage.
- **Alarms**:
  - There is one alarm per object, and `setAlarm` replaces it. After every change, set it to the MIN of all pending times, or `deleteAlarm()`.
  - `alarm()` must be idempotent. If it throws, the runtime retries it. Prefer catching the error, recording it in state, and re-planning.
  - Add an hourly cron safety net in the Worker that calls each object's `tick()` to re-arm missing alarms.
- **WebSockets**: `ctx.acceptWebSocket(server, [tag])`, then `webSocketMessage`, `webSocketClose` and `webSocketError`. Do not use
  `addEventListener`, which pins the object in memory.
  - Authenticate before accepting, using a token checked against storage.
  - Tag sockets with what they belong to, then use `getWebSockets(tag)` and `getTags(ws)`.
  - A new socket with the same tag closes the old one.
  - To wait for a reply over a socket, park the reply in storage keyed by request id and poll storage. Do not keep a
    promise in memory across events.
- **RPC**: extend `DurableObject` and call methods on the stub (`env.X.get(id).method(args)`). Arguments and results must be
  structured-clonable. Do not name a method `fetch` unless it handles HTTP, and never name one `connect` (that is the sockets handler).
- **Idempotency across retries**: derive external ids from the inputs (for example a Workflow id
  `<tenant>--<job>--<YYYYMMDDhhmm>`). Treat "already exists" as success.
- **Policy**: authorize at the Worker, before calling the stub. The object trusts its caller and never re-implements access rules.
- **Secrets** stay out of DO state unless they are the object's own key material (for example the per-tenant SSH private key),
  and they never leave through RPC results or views.

### Procedure

1. Use the table to decide which entities need a DO. Write the decision and its reason in `docs/architecture.md`.
2. Declare the binding and migration in `wrangler.jsonc` ([../reference/wrangler.jsonc](../../reference/wrangler.jsonc)).
   Export the class from the Worker entry.
3. Implement the class from the matching template:
   - Schedules: [../reference/clock-do.ts](../../reference/clock-do.ts). It keeps one alarm set to the min of next times, starts Workflows with
     idempotent ids, allows one run at a time, and has a `tick()` safety net. The job it starts is
     [../reference/job-workflow.ts](../../reference/job-workflow.ts).
   - Sockets and remote commands: [../reference/machine-do.ts](../../reference/machine-do.ts). It does a token check, hibernatable accept,
     tags, and a reply parked in storage.
4. Expose a read-only `state()` (with secrets stripped) for the UI and the MCP tool, and one method per action. Gate
   each with `authorize()` in the Worker route or tool.
5. Tests:
   - Unit-test the pure parts (planning, id stamps, parsing) with node.
   - Integration-test with `wrangler dev` or Miniflare: alarm fires, double alarm makes one run, socket replace, eviction (restart dev) keeps
     state.
6. Observability: turn on `observability` in wrangler, log `state.error` in views, and surface "next run" and "online" in the UI.

### Outputs

- DO classes, migrations, and a Worker cron `scheduled` safety net. Workflow classes they start. Tests. The architecture note.

### Review gate

- [ ] Every DO class is in `durable_objects.bindings` and in exactly one migration tag. No applied tag was edited.
- [ ] No object id comes from unvalidated input.
- [ ] Every `setAlarm` is computed as the min of pending times, and `alarm()` is safe to run twice (there is a test).
- [ ] WebSockets use `acceptWebSocket` (hibernation) and are authenticated before accept.
- [ ] No RPC result or `state()` contains tokens or private keys.
- [ ] The hourly safety net exists and re-arms a deleted alarm (tested by deleting it).

### References

- Parent: [../SKILL.md](../../SKILL.md). Users of this contract: [../ssh-bridge/SKILL.md](../ssh-bridge/SKILL.md),
  [../mcp-worker/SKILL.md](../mcp-worker/SKILL.md). Cloudflare docs: Durable Objects (SQLite storage API, alarms,
  WebSocket hibernation, RPC), Workflows.
