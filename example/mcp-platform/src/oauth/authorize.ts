/**
 * The MCP host's /authorize page (ours, not the library's): the person signs in on the apex (shared cookie), picks
 * which tenant this client acts in, and allows. The token's props are { user, tenant }: the only identity the tools
 * trust. Consent handles from the OAuth library bind the form to this browser (CSRF) and work once.
 */
import type { Env } from "../lib/env"
import { esc, userOf } from "../lib/identity"
import { tenantOf, tenantsOfUser } from "../lib/tenant"

function html(env: Env, body: string, headers?: Headers, status = 200) {
  const h = new Headers(headers)
  h.set("content-type", "text/html; charset=utf-8")
  h.set("cache-control", "no-store")
  h.set("x-frame-options", "DENY")
  return new Response(
    `<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width"><title>Allow access</title><link rel=stylesheet href="https://${esc(env.CONTROL_HOST)}/auth.css"><main>${body}</main>`,
    { status, headers: h },
  )
}

export async function authorizePage(req: Request, env: Env): Promise<Response> {
  const oauth = env.OAUTH_PROVIDER
  if (!oauth) return new Response("OAuth helpers missing", { status: 500 })
  const url = new URL(req.url)
  const user = await userOf(req, env)
  if (!user) {
    const back = `https://mcp.${env.CONTROL_HOST}/authorize${url.search}`
    return Response.redirect(`https://${env.CONTROL_HOST}/auth/login?next=${encodeURIComponent(back)}`, 302)
  }
  try {
    if (req.method === "POST") {
      const f = await req.formData()
      const handle = String(f.get("handle") || "")
      if (f.get("deny")) {
        const d = await oauth.denyConsent(req, handle)
        const h = new Headers(d.headers)
        h.set("location", d.redirectTo)
        return new Response(null, { status: 302, headers: h })
      }
      const tenant = String(f.get("tenant") || "")
      const t = await tenantOf(env.KV, tenant)
      const mine = await tenantsOfUser(env.KV, user)
      if (!t || !mine.includes(tenant)) return html(env, `<h1>Pick one of your tenants</h1>`, undefined, 403)
      const approved = await oauth.approveConsent(req, handle, { scope: ["mcp"] })
      const { redirectTo } = await oauth.completeAuthorization({
        request: approved.request,
        userId: encodeURIComponent(`${user}/${tenant}`),
        metadata: { tenant },
        scope: ["mcp"],
        props: { user, tenant },
      })
      const h = new Headers(approved.headers)
      h.set("location", redirectTo)
      return new Response(null, { status: 302, headers: h })
    }
    const ar = await oauth.parseAuthRequest(req)
    const about = await oauth.describeConsent(ar)
    const tenants = await tenantsOfUser(env.KV, user)
    if (!tenants.length)
      return html(env, `<h1>No tenant yet</h1><p>Signed in as ${esc(user)}. Create or join a tenant at <a href="https://${esc(env.CONTROL_HOST)}/">${esc(env.CONTROL_HOST)}</a> first.</p>`)
    const tx = await oauth.beginConsent(ar)
    const options = tenants.map((t, i) => `<label><input type=radio name=tenant value="${esc(t)}"${i ? "" : " checked"}> ${esc(t)}</label>`).join("")
    return html(
      env,
      `<h1>Allow ${esc(about.clientName ?? "this app")}?</h1>
<p>It will act as <b>${esc(user)}</b> through the MCP tools, with exactly the access you have in the tenant you pick. Tokens go to <b>${esc(about.redirectHost)}</b>.</p>
${about.redirectIsLoopback ? `<p class=warn>The redirect goes to a local app: any program on that computer could receive the token.</p>` : ""}
<form method=post><input type=hidden name=handle value="${esc(tx.handle)}"><fieldset><legend>Tenant</legend>${options}</fieldset>
<button name=allow value=1>Allow</button> <button name=deny value=1 class=secondary>Deny</button></form>`,
      tx.headers,
    )
  } catch (e) {
    return html(env, `<h1>Could not continue</h1><p>${esc(e instanceof Error ? e.message : String(e))}</p>`, undefined, 400)
  }
}
