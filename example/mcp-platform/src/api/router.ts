/**
 * The screens' API (BFF), same capabilities as the MCP:
 *   apex:              GET /api/me                      who am I, my tenants
 *                      POST /api/tenants {slug, name}   create a tenant (policy kind signup: invited users)
 *   <tenant>.<domain>: POST /api/<capability> {..input} the capability's run(), as the signed-in person
 * A denied call returns the policy's status and its reason, so the UI shows the reason (not a generic error).
 * CSRF: JSON only, and Origin must be one of our hosts.
 */
import { z } from "zod"
import { capabilityByName } from "../core"
import type { Out } from "../core/context"
import { isSlug, type Env } from "../lib/env"
import { userOf } from "../lib/identity"
import { authorize } from "../lib/policy-engine"
import { createTenant, tenantOf, tenantsOfUser } from "../lib/tenant"

const json = (o: Out | Record<string, unknown>, status = 200) =>
  new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } })
const out = (o: Out) => json(o, o.ok ? 200 : o.status)

function sameOrigin(req: Request, env: Env) {
  if (req.method === "GET") return true
  const o = req.headers.get("origin")
  if (!o) return false
  const h = new URL(o).hostname
  return (h === env.CONTROL_HOST || h.endsWith(`.${env.CONTROL_HOST}`)) && (req.headers.get("content-type") ?? "").startsWith("application/json")
}

export async function api(req: Request, env: Env, tenantSlug: string | null): Promise<Response> {
  const url = new URL(req.url)
  if (!sameOrigin(req, env)) return out({ ok: false, status: 403, reason: "Cross-site request refused." })
  const user = await userOf(req, env)
  const name = url.pathname.slice("/api/".length)

  if (!tenantSlug) {
    if (name === "me") return json({ ok: true, data: { user, tenants: user ? await tenantsOfUser(env.KV, user) : [], home: env.CONTROL_HOST } })
    if (name === "tenants" && req.method === "POST") {
      const invited = !!user && (env.OPEN_SIGNUP === "1" || !!(await env.KV.get(`invite:${user}`)))
      const d = await authorize(env, { user, invited }, "write", { kind: "signup" })
      if (!d.allow) return out({ ok: false, status: d.status, reason: d.status === 401 ? d.reason : "Creating a tenant needs an invitation." })
      const b = z.object({ slug: z.string(), name: z.string().optional() }).safeParse(await req.json().catch(() => null))
      if (!b.success) return out({ ok: false, status: 400, reason: "slug required" })
      try {
        const t = await createTenant(env.KV, b.data.slug, b.data.name ?? b.data.slug, user!)
        return json({ ok: true, data: { slug: t.slug, url: `https://${t.slug}.${env.CONTROL_HOST}/` } })
      } catch (e) {
        return out({ ok: false, status: 400, reason: e instanceof Error ? e.message : String(e) })
      }
    }
    return out({ ok: false, status: 404, reason: "Not found" })
  }

  if (!isSlug(tenantSlug)) return out({ ok: false, status: 404, reason: "Not found" })
  const tenant = await tenantOf(env.KV, tenantSlug)
  if (!tenant) return out({ ok: false, status: 404, reason: "Unknown tenant." })
  const cap = capabilityByName(name)
  if (!cap || req.method !== "POST") return out({ ok: false, status: 404, reason: "Not found" })
  const parsed = z.object(cap.input).safeParse(await req.json().catch(() => ({})))
  if (!parsed.success) return out({ ok: false, status: 400, reason: parsed.error.message })
  return out(await cap.run(env, { subject: { user }, tenant }, parsed.data as never))
}
