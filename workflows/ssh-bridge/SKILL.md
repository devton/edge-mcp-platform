## edge-mcp-platform.workflow.ssh-bridge

### Goal

Reach a tenant's Linux servers from the edge. The Worker generates the SSH key, bootstraps the server once over SSH, and then drives it
through a runner that dials OUT over a WebSocket. A temporary SSH bridge Worker covers operators whose own sandbox cannot open port 22.

### Scope

- Applies to: per-tenant key generation, connecting and disconnecting a server, the runner, running commands with secrets,
  and the temporary bridge.
- Does not cover: what runs on the server (see `os-platform`, `container-hardening`, `infra-operations`).

### Triggers

- "connect my VPS", "SSH from a Worker", "generate SSH keys", "run commands on the client's server", "my sandbox can't
  reach port 22"

### Inputs

- Host (a public IP or hostname), port, user (root or a sudoer with `sudo -n`), and whether the server is the tenant's own or a
  provider sandbox that publishes its host key

### Invariants

- One ed25519 key per tenant, generated in the Worker with WebCrypto ([../reference/sshkey.ts](../../reference/sshkey.ts)).
  The private key lives only in that tenant's Durable Object storage. The owner gets only the public line, with a
  recognizable comment (`app-<tenant>`).
- Reject private, loopback and link-local hosts (no SSRF into your own network). Cap the number of machines per tenant.
- Host key: pin the provider's fingerprint when it publishes one. Otherwise use trust on first use, pin it, and refuse any later
  mismatch before sending the command.
- SSH is used only to bootstrap. The runner ([../reference/runner.py](../../reference/runner.py), Python stdlib only, runs as a systemd
  service as the SSH user) dials `wss://<domain>/machine/ws?tenant&m&t=<random token>`. The DO checks the token, accepts the socket
  with the hibernation API, and tags it with the machine id.
- Commands carry secrets in `stdin` only (vault `withEnv`). The runner passes stdin to bash and returns stdout and stderr,
  truncated around the middle.
- A runner that cannot send a result holds it and sends it on the next connection, because long commands outlive sockets.
- Disconnecting removes the public key line from `authorized_keys`, stops and deletes the service, and closes the socket.
- Use of a machine is a policy question (kind `tool`, id `vm:<id>`).
- Workers runtime: `nodejs_compat`; alias ssh2's native modules to a stub; queue ssh2's socket writes and drain them from
  a loop started inside the request ([../reference/ssh.ts](../../reference/ssh.ts)).
- Server hardening (password login off, firewall, swap, fail2ban) needs the owner's explicit OK for each change.

### Procedure

1. Copy `sshkey.ts`, `ssh.ts`, `no-native.js`, `runner.py` and `machine-do.ts` from [../reference/](../../reference/). Generate
   `runner-source.ts` (`export const RUNNER_PY = ...`) from `runner.py` in the build, and add a test that they match.
2. Bind the `Machines` DO and route `/machine/ws` to it from the Worker entry.
3. Owner flow:
   - `setup()` shows the public key.
   - The owner appends it to `~/.ssh/authorized_keys`.
   - `addVm()` stores the machine as pending.
   - `attach()` bootstraps it. A reply of "server refused the key" means the line is missing for that user.
4. After `attach`, probe the machine (OS, CPU, memory, disk, installed tools) through `run()` and store the result for the UI.
5. Expose `machines` in MCP (list, add, attach, run, remove) under the same policy questions as the screen.
6. **Temporary bridge** (operator tooling, not product):
   - Deploy [../reference/ssh-bridge-worker.ts](../../reference/ssh-bridge-worker.ts) with the secrets `HOST`, `TOKEN`, and `KEY`, the bridge's own key with its public line added to the server.
   - Call it with `POST {cmd}` and a Bearer token.
   - Pin `FINGERPRINT` after the first call.
   - Once the key works, and with the owner's OK, turn off password login and delete any password secret.
   - `wrangler delete` the bridge when the job is done.

### Outputs

- The machine DO, the runner, the routes, the `machines` tool, the UI showing the public key, status, probe and online state, and
  (if used) a log of when the temporary bridge was created and deleted.

### Review gate

- [ ] A request to `/machine/ws` with a wrong token gets 403, and a second socket for the same machine replaces the first.
- [ ] Changing the server's host key makes the next `attach` fail with "not the pinned one".
- [ ] `ps aux` on the server during a run with secrets shows no secret in any argv.
- [ ] After `remove`, the key line and the service are gone.
- [ ] The temporary bridge Worker is deleted, or its expiry is recorded.

### References

- Parent: [../SKILL.md](../../SKILL.md). Vault: [../vault/SKILL.md](../vault/SKILL.md). Server baseline: the workflow-blueprint `os-platform` workflow
