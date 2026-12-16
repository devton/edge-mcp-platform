/**
 * Tenant files in R2 under `t/<tenant>/<path>`. Reading needs `read file`; writing `write file` on the path, so a
 * member writes only granted folders and an agent always writes `agents/<role>/`. Text only, capped.
 */
import { z } from "zod"
import type { Env } from "../lib/env"
import { capability, can, denied, no, ok } from "./context"

const PATH = /^(?!.*\.\.)(?!\/)[A-Za-z0-9._\-/]{1,300}$/
const MAX = 512 * 1024
const key = (t: string, p: string) => `t/${t}/${p}`

export const files = capability({
  name: "files",
  description:
    "The tenant's text files. action=list (prefix), read (path), write (path, content), delete (path). Agents write in " +
    "agents/<their role>/; other folders need a grant from the owner. Never write secret values: name the variable.",
  input: {
    action: z.enum(["list", "read", "write", "delete"]),
    path: z.string().optional(),
    prefix: z.string().optional(),
    content: z.string().optional(),
  },
  async run(env: Env, c, i) {
    if (!env.FILES) return no("File storage is not bound in this deployment.", 501)
    const t = c.tenant.slug
    if (i.action === "list") {
      const prefix = i.prefix ?? ""
      if (prefix && !PATH.test(prefix)) return no("bad prefix")
      const d = await can(env, c, "read", "file", prefix || "*")
      if (!d.allow) return denied(d)
      const r = await env.FILES.list({ prefix: key(t, prefix), limit: 500 })
      return ok(r.objects.map((o) => ({ path: o.key.slice(key(t, "").length), size: o.size, at: o.uploaded.toISOString() })))
    }
    if (!i.path || !PATH.test(i.path)) return no("path: letters, digits, . _ - /, no '..'")
    const d = await can(env, c, i.action === "read" ? "read" : "write", "file", i.path)
    if (!d.allow) return denied(d)
    if (i.action === "read") {
      const o = await env.FILES.get(key(t, i.path))
      return o ? ok({ path: i.path, content: await o.text() }) : no("not found", 404)
    }
    if (i.action === "delete") {
      await env.FILES.delete(key(t, i.path))
      return ok({ deleted: i.path })
    }
    const content = i.content ?? ""
    if (content.length > MAX) return no("file too large (512 KB)")
    if (/(sk-[A-Za-z0-9]{20,}|ghp_[A-Za-z0-9]{30,}|xox[bp]-[A-Za-z0-9-]{10,}|BEGIN (OPENSSH|RSA) PRIVATE)/.test(content))
      return no("That looks like a secret value. Store it with the vault tool and write its NAME instead.")
    await env.FILES.put(key(t, i.path), content, { httpMetadata: { contentType: "text/plain; charset=utf-8" } })
    return ok({ written: i.path, bytes: content.length })
  },
})
