/**
 * A stateless, policy-gated MCP server: one McpServer + one Streamable HTTP transport PER REQUEST (no session id, JSON
 * responses), so it scales like any Worker route. Every tool is a capability from src/core, the same function the
 * screens call, so a person's agent can do through MCP exactly what the person can do in the UI, and nothing more.
 *
 * Callers: a person through OAuth (props { user, tenant }) or a tenant's agent through an agent token
 * (props { agent, tenant }). Both are subjects of the same policy.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js"
import { z } from "zod"
import { CAPABILITIES, capabilityByName } from "../core"
import { can, type Caller, type Out } from "../core/context"
import { isSlug, type Env } from "../lib/env"
import type { Subject } from "../lib/policy-engine"
import { tenantOf } from "../lib/tenant"

export type McpProps = { user: string; tenant: string } | { agent: string; tenant: string }

const reply = (o: Out) =>
  o.ok ? { content: [{ type: "text" as const, text: JSON.stringify(o.data, null, 2) }] } : { content: [{ type: "text" as const, text: o.reason }], isError: true }

const INSTRUCTIONS = (c: Caller) =>
  [
    `You are acting in tenant "${c.tenant.slug}" as ${"agent" in c.subject ? `agent role "${c.subject.agent}"` : c.subject.user}.`,
    "Start with whoami to see what you may do. Every tool answers with a reason when the policy denies; tell the person that reason.",
    "Never write a secret value in a file, a message or a command: store it with vault and pass its NAME (machines run secrets=[...]).",
    "Ask the owner before starting services, enabling schedules, hardening a server or anything that cannot be undone.",
    "If a tool you expect is missing from your list, call `tools` (list, describe, call by name).",
  ].join("\n")

export function buildServer(env: Env, c: Caller) {
  const server = new McpServer({ name: "edge-mcp-platform", version: "0.1.0" }, { instructions: INSTRUCTIONS(c) })
  for (const cap of CAPABILITIES) {
    server.registerTool(cap.name, { description: cap.description, inputSchema: cap.input }, async (input: Record<string, unknown>) => reply(await cap.run(env, c, input as never)))
  }
  // meta-tool: clients that cached an old tool list still reach new tools
  server.registerTool(
    "tools",
    {
      description: "List every tool, describe one (its input fields), or call one by name with args.",
      inputSchema: { action: z.enum(["list", "describe", "call"]), name: z.string().optional(), args: z.record(z.string(), z.unknown()).optional() },
    },
    async ({ action, name, args }) => {
      if (action === "list") return reply({ ok: true, data: CAPABILITIES.map((x) => ({ name: x.name, description: x.description })) })
      const cap = name ? capabilityByName(name) : undefined
      if (!cap) return reply({ ok: false, status: 404, reason: `No tool ${name}. Use action=list.` })
      if (action === "describe") return reply({ ok: true, data: { name: cap.name, description: cap.description, input: z.toJSONSchema(z.object(cap.input)) } })
      const parsed = z.object(cap.input).safeParse(args ?? {})
      if (!parsed.success) return reply({ ok: false, status: 400, reason: parsed.error.message })
      return reply(await cap.run(env, c, parsed.data as never))
    },
  )
  return server
}

export async function callerOf(env: Env, p: McpProps | undefined): Promise<Caller | null> {
  if (!p || !isSlug(p.tenant)) return null
  const tenant = await tenantOf(env.KV, p.tenant)
  if (!tenant) return null
  const subject: Subject = "agent" in p ? { agent: p.agent, tenant: p.tenant } : { user: p.user }
  return { subject, tenant }
}

export async function mcpFetch(request: Request, env: Env, ctx: { props?: McpProps }): Promise<Response> {
  const c = await callerOf(env, ctx.props)
  if (!c) return new Response("Unauthorized", { status: 401 })
  const gate = await can(env, c, "use", "mcp")
  if (!gate.allow) return new Response(gate.reason, { status: gate.status })
  const server = buildServer(env, c)
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
  await server.connect(transport)
  return transport.handleRequest(request)
}
