/**
 * Worker entry: host routing in front of everything. One isolate-wide policy engine (POLICY) is passed to all of it.
 * Order: exact paths on the apex (runner socket, sign-in, API), then the MCP host (OAuth provider), then tenant
 * subdomains (unknown ones go home), then static assets (the Astro build).
 */
import { OAuthProvider } from "@cloudflare/workers-oauth-provider"
import { api } from "./api/router"
import { resolveAgentToken } from "./core/agent-tokens"
import { schedulesOf } from "./core/schedules"
import { isSlug, type Env } from "./lib/env"
import { authRoute } from "./lib/identity"
import { POLICY } from "./lib/policy"
import { mcpFetch, type McpProps } from "./mcp/server"
import { authorizePage } from "./oauth/authorize"

export { Clock } from "./lib/clock"
export { Machines } from "./lib/machine-do"
export { Job } from "./workflows/job"

const withPolicy = (env: Env): Env => ({ ...env, POLICY })

const providers = new Map<string, OAuthProvider<Env>>()
/** The MCP is its own OAuth 2.1 server (dynamic client registration + PKCE); our page does sign-in and consent. */
function mcpProvider(host: string) {
  let p = providers.get(host)
  if (p) return p
  const resource = `https://mcp.${host}/mcp`
  p = new OAuthProvider<Env>({
    apiRoute: "/mcp",
    apiHandler: { fetch: (req: Request, env: Env, ctx: ExecutionContext & { props?: McpProps }) => mcpFetch(req, withPolicy(env), ctx) } as never,
    defaultHandler: {
      fetch: (req: Request, env: Env) => {
        const path = new URL(req.url).pathname
        if (path === "/authorize") return authorizePage(req, withPolicy(env))
        if (path === "/") return Response.redirect(`https://${host}/`, 302)
        return new Response("Not found", { status: 404 })
      },
    } as never,
    authorizeEndpoint: "/authorize",
    tokenEndpoint: "/oauth/token",
    clientRegistrationEndpoint: "/oauth/register",
    scopesSupported: ["mcp"],
    requiredScopes: ["mcp"],
    resourceMetadata: { resource, authorization_servers: [`https://mcp.${host}`] },
    // a tenant's agent presents its agent token as the bearer: subject { agent, tenant }
    resolveExternalToken: async ({ token, env }) => {
      const a = await resolveAgentToken(env, token)
      return a ? { props: a, audience: resource } : null
    },
  })
  providers.set(host, p)
  return p
}

async function route(request: Request, rawEnv: Env, ctx: ExecutionContext): Promise<Response> {
  const env = withPolicy(rawEnv)
  const HOME = env.CONTROL_HOST
  const url = new URL(request.url)
  const host = url.hostname

  if (host === HOME) {
    // a tenant machine's runner dials in (machine-do.ts checks its token)
    if (url.pathname === "/machine/ws") {
      const t = url.searchParams.get("tenant") || ""
      if (!isSlug(t)) return new Response("Not found", { status: 404 })
      return env.MACHINES.get(env.MACHINES.idFromName(t)).fetch(request)
    }
    if (url.pathname.startsWith("/auth/")) return authRoute(request, env)
    if (url.pathname.startsWith("/api/")) return api(request, env, null)
    return env.ASSETS.fetch(request)
  }
  if (host === `mcp.${HOME}`) return mcpProvider(HOME).fetch(request, env, ctx)
  if (host.endsWith(`.${HOME}`)) {
    const tenant = host.slice(0, -HOME.length - 1)
    if (!isSlug(tenant) || !(await env.KV.get(`tenant:${tenant}`))) return Response.redirect(`https://${HOME}/`, 302)
    if (url.pathname.startsWith("/api/")) return api(request, env, tenant)
    if (url.pathname.startsWith("/auth/")) return Response.redirect(`https://${HOME}${url.pathname}${url.search}`, 302)
    // every /settings/<tab> is the same static page; the island reads the tab from the URL
    if (/^\/settings(\/[a-z-]*)?\/?$/.test(url.pathname)) return env.ASSETS.fetch(new Request(new URL("/settings/", url), request))
    return env.ASSETS.fetch(request)
  }
  return new Response("Not found", { status: 404 })
}

export default {
  fetch: route,
  /** Hourly safety net: every tenant with schedules gets its clock re-armed (and resynced when stale). */
  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext) {
    let cursor: string | undefined
    do {
      const page = await env.KV.list!({ prefix: "schedules:", cursor })
      for (const k of page.keys) {
        const t = k.name.slice("schedules:".length)
        if (isSlug(t)) ctx.waitUntil(schedulesOf(env, t).then((jobs) => env.CLOCK.get(env.CLOCK.idFromName(t)).tick(jobs)))
      }
      cursor = page.list_complete ? undefined : page.cursor
    } while (cursor)
  },
} satisfies ExportedHandler<Env>
