# Runbook: edge MCP platform

Operator-facing companion to [SKILL.md](SKILL.md): this file covers the order of operations and the checks that need a person.

## One-time account setup (a person with account owner rights)

1. Create a Cloudflare API token with Workers Scripts, KV, R2, Durable Objects, Workflows, Workers Routes/Domains, and
   Secrets Store Edit permissions. Store it in the CI or agent environment as `CLOUDFLARE_API_TOKEN` and never commit it.
2. Create one Secrets Store secret for the vault KEK (scope Workers) with a 32+ byte random value. Record the store ID and the
   secret name. Never rotate the value by replacing it: vaults wrapped under it stop opening.
3. Create the KV namespaces and the R2 bucket, then put the IDs in `wrangler.jsonc`.
4. Set the Worker secrets with `wrangler secret put SESSION_SECRET` (and the provider keys).

## Build order

1. `mcp-worker`: deploy an empty Worker on the domain, an MCP that answers `tools/list`, and OAuth that completes.
2. `durable-objects`: the per-tenant Clock (alarm plus Workflow) and the Machines class, with migrations tagged.
3. `access-policy`: run `npm run policy` until it is green, then replace the ad-hoc checks.
4. `vault`: run the tests, bind the KEK, and set and use one secret from a test tenant.
5. `ssh-bridge`: connect one disposable VM, then run and remove it.
6. `frontend`: build the screens, each with its MCP tool.
7. `go-to-market`.

## Checks that need a person

- The owner's go before turning on schedules, starting services on a client server, hardening sshd, or deploying to
  production.
- After the first production deploy: add the MCP URL in a real client, sign in, and call one allowed tool and one denied tool.

## Incident notes

- **Policy fails to load:** every protected route returns 503. Redeploy the last good `authz.wasm`.
- **Vault locked** (the KEK became unreadable): the owner restores the vault with a recovery code from the Settings vault screen. This rewraps the
  DEK under the current KEK.
- **A server refuses the key:** the public line is missing from that user's `authorized_keys`, or sshd disallows the user.
- **Temporary SSH bridge:** record when it was created, and `wrangler delete` it when the job ends.
