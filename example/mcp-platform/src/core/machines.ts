/**
 * The machines screen and the `machines` MCP tool: the tenant's Linux servers, driven through the Machines DO.
 * Managing machines is `write settings` (owner); running a command is `use` on kind tool, id `vm:<id>`, and each
 * secret it needs is a separate `use` on kind secret. Secrets reach the command on stdin and are scrubbed from output.
 */
import { z } from "zod"
import type { Env } from "../lib/env"
import { openSecrets, scrub, withEnv } from "../lib/vault"
import { capability, can, denied, no, ok, type Caller, type Out } from "./context"

const stub = (env: Env, tenant: string) => env.MACHINES.get(env.MACHINES.idFromName(tenant))

/** Shared by the tool and by scheduled jobs (job.ts): policy first, then secrets, then run, then scrub. */
export async function runOn(env: Env, c: Caller, id: string, cmd: string, secrets: string[] = [], timeoutS = 120): Promise<Out<{ code: number; out: string }>> {
  const d = await can(env, c, "use", "tool", `vm:${id}`)
  if (!d.allow) return denied(d)
  for (const n of secrets) {
    const s = await can(env, c, "use", "secret", n)
    if (!s.allow) return denied(s)
  }
  const values = secrets.length ? await openSecrets(env, c.tenant.slug, secrets) : {}
  const missing = secrets.filter((n) => !(n in values))
  if (missing.length) return no(`Not in the vault: ${missing.join(", ")}. The owner stores them in settings.`)
  const w = withEnv(cmd, values)
  const r = await stub(env, c.tenant.slug).run(id, w.cmd, Math.min(Math.max(timeoutS, 5), 900), w.stdin)
  return ok({ code: r.code, out: scrub(r.out, values) })
}

export const machines = capability({
  name: "machines",
  description:
    "The tenant's Linux servers. action=list shows them (status, online, probe); setup creates the tenant's SSH key " +
    "and returns the PUBLIC line to append to ~/.ssh/authorized_keys; add registers host/port/user; attach installs the " +
    "outbound runner over SSH once; run executes cmd on a machine (put secret NAMES in secrets, they arrive as env vars " +
    "via stdin, never in cmd); remove uninstalls the runner and the key line. Ask the owner before starting services or " +
    "hardening a server.",
  input: {
    action: z.enum(["list", "setup", "add", "attach", "run", "remove"]),
    id: z.string().optional().describe("machine id (vm-xxxxxx)"),
    name: z.string().optional(),
    host: z.string().optional(),
    port: z.number().int().optional(),
    user: z.string().optional(),
    cmd: z.string().optional(),
    secrets: z.array(z.string()).optional().describe("run: vault variable names to expose to cmd"),
    timeout: z.number().int().optional().describe("run: seconds (5..900, default 120)"),
  },
  async run(env, c, i) {
    const t = c.tenant.slug
    try {
      if (i.action === "list") {
        const d = await can(env, c, "read", "settings")
        return d.allow ? ok((await stub(env, t).view()) ?? { public_key: null, machines: [] }) : denied(d)
      }
      if (i.action === "run") {
        if (!i.id || !i.cmd) return no("id and cmd required")
        return await runOn(env, c, i.id, i.cmd, i.secrets ?? [], i.timeout ?? 120)
      }
      const d = await can(env, c, "write", "settings")
      if (!d.allow) return denied(d)
      const m = stub(env, t)
      if (i.action === "setup") return ok(await m.setup(t))
      if (i.action === "add") {
        if (!i.host) return no("host required")
        return ok(await m.addVm({ name: i.name ?? i.host, host: i.host, port: i.port, user: i.user }))
      }
      if (!i.id) return no("id required")
      return ok(i.action === "attach" ? await m.attach(i.id) : await m.remove(i.id))
    } catch (e) {
      return no(e instanceof Error ? e.message : String(e))
    }
  },
})
