/**
 * A stateless, policy-gated MCP server on a Worker: one McpServer + one Streamable HTTP transport PER REQUEST
 * (no session id, JSON responses), so it scales like any Worker route and needs no Durable Object.
 * Every tool asks the same policy question the UI asks (parity: whatever a person can do in the screens, their agent
 * can do through MCP, and nothing more).
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js"
import { z } from "zod"
import { authorize, type Policy } from "../lib/policy-engine"
import { listSecrets, putSecrets, type VaultEnv } from "../lib/vault"

type KV = { get(k: string): Promise<string | null>; put(k: string, v: string): Promise<void> }
export type McpProps = { user: string; tenant: string }
type Env = VaultEnv & { KV: KV; POLICY?: Policy }

const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] })
const refuse = (t: string) => ({ content: [{ type: "text" as const, text: t }], isError: true })

async function tenantOf(env: Env, tenant: string) {
  const raw = await env.KV.get(`tenant:${tenant}`)
  return raw ? (JSON.parse(raw) as { owner: string; members: string[] }) : null
}

function buildServer(env: Env, p: McpProps) {
  const server = new McpServer(
    { name: "<app>", version: "1.0.0" },
    // instructions are the agent's map: what the files mean, which tool does what, the rules (never write secrets, ...)
    { instructions: `Tenant ${p.tenant}. Start with the tools list. Never write secret values in files: name the variable and store the value with the vault tool.` },
  )
  const can = async (action: "read" | "write" | "use", kind: "file" | "secret" | "settings" | "mcp", id?: string) => {
    const t = await tenantOf(env, p.tenant)
    if (!t) return { allow: false as const, reason: "Unknown tenant." }
    return authorize(env, { user: p.user }, action, { kind, tenant: p.tenant, id }, t)
  }

  server.registerTool(
    "vault",
    {
      description: "List secret NAMES (never values), set or delete secrets of this tenant.",
      inputSchema: { action: z.enum(["list", "set", "delete"]), name: z.string().optional(), value: z.string().optional() },
    },
    async ({ action, name, value }) => {
      if (action === "list") {
        const d = await can("read", "settings")
        return d.allow ? text(JSON.stringify(await listSecrets(env, p.tenant), null, 2)) : refuse(d.reason)
      }
      if (!name) return refuse("name required")
      const d = await can("write", "secret", name)
      if (!d.allow) return refuse(d.reason)
      await putSecrets(env, p.tenant, { [name]: action === "set" ? value ?? "" : "" }, p.user)
      return text(`${action === "set" ? "Saved" : "Deleted"} ${name}.`)
    },
  )
  return server
}

export async function mcpFetch(request: Request, env: Env, ctx: { props?: McpProps }): Promise<Response> {
  const p = ctx.props
  if (!p?.user || !p?.tenant) return new Response("Unauthorized", { status: 401 })
  const gate = await authorize(env, { user: p.user }, "use", { kind: "mcp", tenant: p.tenant }, (await tenantOf(env, p.tenant)) ?? undefined)
  if (!gate.allow) return new Response(gate.reason, { status: gate.status })
  const server = buildServer(env, p)
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
  await server.connect(transport)
  return transport.handleRequest(request)
}
