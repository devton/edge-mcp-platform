// Worker entry template: host routing in front of the built app. One isolate-wide policy engine is passed to
// everything as env.POLICY. Order matters: cheap exact-host rules first, then the MCP host, then tenant subdomains.
import { handle } from "@astrojs/cloudflare/handler"          // or your framework's handler
import { OAuthProvider } from "@cloudflare/workers-oauth-provider"
import authzWasm from "./policy/authz.wasm"
import { policyOf } from "./src/lib/policy-engine.ts"
import { mcpFetch } from "./src/mcp/server.ts"
export { Machines } from "./src/lib/machine-do.ts"
// optional, when wrangler.jsonc declares them:
// export { Clock } from "./src/lib/clock.ts"     // per-tenant Durable Object with alarms (schedules)
// export { Job } from "./src/workflows/job.ts"   // a Workflows class (durable multi-step jobs)

const POLICY = policyOf(authzWasm)
const HOME = "<app domain>"
const MCP_HOST = `mcp.${HOME}`

// Astro 6+ no longer exposes the Worker env to pages: carry it on the execution context (read it in pages via
// Astro.locals.cfContext.env).
const app = {
  fetch(request, env, ctx) {
    return handle(request, env, { waitUntil: (p) => ctx.waitUntil(p), passThroughOnException: () => ctx.passThroughOnException?.(), props: ctx.props, env })
  },
}

// The MCP server is its own OAuth 2.1 authorization server (dynamic client registration + PKCE), so any MCP client
// (Claude, IDEs) can add https://mcp.<domain>/mcp and sign in with YOUR login page. The token carries props
// ({ user, tenant }) that mcpFetch receives; grants/tokens live in OAUTH_KV.
const mcp = new OAuthProvider({
  apiRoute: "/mcp",
  apiHandler: { fetch: (request, env, ctx) => mcpFetch(request, { ...env, POLICY }, ctx) },
  defaultHandler: {
    fetch(request, env, ctx) {
      const url = new URL(request.url)
      if (url.pathname === "/authorize") url.pathname = "/oauth/authorize" // your consent page: sign in, pick tenant, allow
      else if (!url.pathname.startsWith("/auth/") && !url.pathname.startsWith("/_astro/")) return new Response("Not found", { status: 404 })
      return app.fetch(new Request(url, request), { ...env, POLICY }, ctx)
    },
  },
  authorizeEndpoint: "/authorize",
  tokenEndpoint: "/oauth/token",
  clientRegistrationEndpoint: "/oauth/register",
  scopesSupported: ["mcp"],
  requiredScopes: ["mcp"],
  resourceMetadata: { resource: `https://${MCP_HOST}/mcp`, authorization_servers: [`https://${MCP_HOST}`] },
})

async function route(request, rawEnv, ctx) {
  const env = { ...rawEnv, POLICY }
  const url = new URL(request.url)
  // a tenant machine's runner dials in (machine-do.ts checks its token)
  if (url.hostname === HOME && url.pathname === "/machine/ws") {
    const t = url.searchParams.get("tenant") || ""
    if (!/^[a-z0-9-]{3,63}$/.test(t)) return new Response("Not found", { status: 404 })
    return env.MACHINES.get(env.MACHINES.idFromName(t)).fetch(request)
  }
  if (url.hostname === MCP_HOST) return mcp.fetch(request, env, ctx)
  // <tenant>.<domain>: the tenant's app (closed to users the policy allows); unknown names go home
  if (url.hostname.endsWith(`.${HOME}`)) {
    const tenant = url.hostname.slice(0, -HOME.length - 1)
    if (!/^[a-z0-9-]{3,40}$/.test(tenant) || !(await env.KV.get(`tenant:${tenant}`))) return Response.redirect(`https://${HOME}/`, 302)
  }
  return app.fetch(request, env, ctx)
}

export default {
  fetch: route,
  // hourly cron (wrangler triggers): a safety net that checks every per-tenant clock still has its alarm
  async scheduled(_event, _env, _ctx) {},
}
