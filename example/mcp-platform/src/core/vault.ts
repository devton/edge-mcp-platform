/**
 * The vault screen and the `vault` MCP tool. Names, hints, who and when: never a value (nobody has `read` on kind
 * `secret`). Writing asks `write` on each name; a bulk `.env` paste is validated whole and written once.
 */
import { z } from "zod"
import { createRecovery, listSecrets, putSecrets, restoreVault, VAR } from "../lib/vault"
import { actorOf, capability, can, denied, no, ok } from "./context"

/** Split a pasted .env block: KEY=value lines; quoted values keep their inside; PEM/JSON blocks stay one value. */
export function parseEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {}
  const lines = text.replace(/\r\n/g, "\n").split("\n")
  for (let i = 0; i < lines.length; i++) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(lines[i])
    if (!m) continue
    let v = m[2]
    const q = v[0]
    if ((q === '"' || q === "'") && !(v.length > 1 && v.endsWith(q))) {
      // multi-line quoted value (PEM keys, JSON)
      const parts = [v.slice(1)]
      while (++i < lines.length && !lines[i].endsWith(q)) parts.push(lines[i])
      if (i < lines.length) parts.push(lines[i].slice(0, -1))
      v = parts.join("\n")
    } else if ((q === '"' || q === "'") && v.endsWith(q)) v = v.slice(1, -1)
    out[m[1].toUpperCase()] = v
  }
  return out
}

export const vault = capability({
  name: "vault",
  description:
    "The tenant's sealed secrets. action=list returns NAMES, hints and who set them (values never come back); set " +
    "stores name+value (or a .env block in env); delete removes a name; recovery_codes (owner) makes one-time codes to " +
    "reopen the vault if the master key is lost, shown once; restore uses one. Never write a secret value in a file or " +
    "a message: store it here and refer to it by name.",
  input: {
    action: z.enum(["list", "set", "delete", "recovery_codes", "restore"]),
    name: z.string().optional(),
    value: z.string().optional(),
    env: z.string().optional().describe("set: a pasted .env block (all names validated, then written at once)"),
    code: z.string().optional().describe("restore: a recovery code"),
  },
  async run(env, c, i) {
    const t = c.tenant.slug
    try {
      if (i.action === "list") {
        const d = await can(env, c, "read", "settings")
        return d.allow ? ok(await listSecrets(env, t)) : denied(d)
      }
      if (i.action === "recovery_codes" || i.action === "restore") {
        const d = await can(env, c, "write", "members") // owner only
        if (!d.allow) return denied(d)
        if (i.action === "recovery_codes") return ok({ codes: await createRecovery(env, t, actorOf(c)), note: "Shown once. Keep them offline." })
        if (!i.code) return no("code required")
        return (await restoreVault(env, t, i.code, actorOf(c))) ? ok({ restored: true }) : no("That code does not open this vault.", 403)
      }
      let values: Record<string, string>
      if (i.action === "delete") values = i.name ? { [i.name]: "" } : {}
      else if (i.env) values = parseEnv(i.env)
      else values = i.name ? { [i.name]: i.value ?? "" } : {}
      const names = Object.keys(values)
      if (!names.length) return no("name (or env) required")
      for (const n of names) if (!VAR.test(n)) return no(`${n}: use UPPER_SNAKE_CASE`)
      if (i.action === "set" && names.some((n) => !values[n])) return no("Empty value: use action=delete to remove a secret.")
      for (const n of names) {
        const d = await can(env, c, "write", "secret", n)
        if (!d.allow) return denied(d)
      }
      await putSecrets(env, t, values, actorOf(c))
      return ok({ [i.action === "delete" ? "deleted" : "saved"]: names })
    } catch (e) {
      return no(e instanceof Error ? e.message : String(e), 500)
    }
  },
})
