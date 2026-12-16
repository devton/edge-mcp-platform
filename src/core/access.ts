/**
 * The owner's access screen and the `access` MCP tool: members, per-member grants, agent rules, agent tokens, and a
 * "test a check" that runs authorize() and shows the decision. Everything edits data (KV `policy:<tenant>`), never Rego.
 */
import { z } from "zod"
import { authorize, packageOf, type Action, type AgentRule, type Kind, type Package } from "../lib/policy-engine"
import { setMember } from "../lib/tenant"
import { VAR } from "../lib/vault"
import { capability, can, denied, no, ok } from "./context"
import { mintAgentToken, revokeAgentToken, listAgentTokens } from "./agent-tokens"

const KINDS = ["tenant", "tool", "mcp", "settings", "members", "file", "secret", "signup"] as const
const ACTIONS = ["read", "write", "use"] as const
const ROLE = /^[a-z][a-z0-9-]{1,39}$/

export const access = capability({
  name: "access",
  description:
    "Who may do what in this tenant. action=get shows members, grants and agent rules; check runs one policy question " +
    "and returns the decision; add_member/remove_member; grant sets a member's folders/tools/mcp; grant_agent replaces an " +
    "agent role's rules; grant_secret lets an agent role USE one secret (never read it); agent_token mints a token an " +
    "agent uses as its MCP bearer (shown once); revoke_token. Only the owner changes access.",
  input: {
    action: z.enum(["get", "check", "add_member", "remove_member", "grant", "grant_agent", "grant_secret", "agent_token", "revoke_token"]),
    email: z.string().optional().describe("member email (add_member, remove_member, grant, check as this user)"),
    agent: z.string().optional().describe("agent role id (grant_agent, grant_secret, agent_token, check as this agent)"),
    files: z.array(z.string()).optional().describe("grant: folder prefixes ending in / ('*' = all)"),
    tools: z.array(z.string()).optional().describe("grant: tool ids ('*' = all)"),
    mcp: z.boolean().optional().describe("grant: false blocks this member's MCP"),
    rules: z.array(z.object({ kind: z.enum(KINDS), id: z.string().optional(), paths: z.array(z.string()).optional(), actions: z.array(z.enum(ACTIONS)) })).optional(),
    secret: z.string().optional().describe("grant_secret: variable name"),
    check: z.object({ action: z.enum(ACTIONS), kind: z.enum(KINDS), id: z.string().optional() }).optional(),
    token_id: z.string().optional(),
  },
  async run(env, c, i) {
    const t = c.tenant
    if (i.action === "get" || i.action === "check") {
      const d = await can(env, c, "read", "settings")
      if (!d.allow) return denied(d)
      if (i.action === "get") {
        const pkg = await packageOf(env.KV, t.slug)
        return ok({ owner: t.owner, members: t.members, grants: pkg.grants ?? {}, agents: pkg.agents ?? {}, agent_tokens: await listAgentTokens(env, t.slug) })
      }
      if (!i.check) return no("check: { action, kind, id? } required")
      const subject = i.agent ? { agent: i.agent, tenant: t.slug } : { user: i.email ?? (("user" in c.subject && c.subject.user) || null) }
      const decision = await authorize(env, subject, i.check.action as Action, { kind: i.check.kind as Kind, tenant: t.slug, id: i.check.id }, { owner: t.owner, members: t.members })
      return ok({ subject, question: i.check, decision })
    }
    const d = await can(env, c, "write", "members")
    if (!d.allow) return denied(d)
    try {
      if (i.action === "add_member" || i.action === "remove_member") {
        if (!i.email) return no("email required")
        const nt = await setMember(env.KV, t, i.email, i.action === "add_member")
        return ok({ members: nt.members })
      }
      if (i.action === "agent_token") {
        if (!i.agent || !ROLE.test(i.agent)) return no("agent: a role id like 'journal'")
        return ok(await mintAgentToken(env, t.slug, i.agent))
      }
      if (i.action === "revoke_token") {
        if (!i.token_id) return no("token_id required")
        return ok({ revoked: await revokeAgentToken(env, t.slug, i.token_id) })
      }
      const pkg: Package = await packageOf(env.KV, t.slug)
      if (i.action === "grant") {
        if (!i.email) return no("email required")
        const e = i.email.toLowerCase()
        if (!t.members.includes(e)) return no("Add them as a member first.")
        for (const f of i.files ?? []) if (f !== "*" && !/^[a-z0-9._-]+(\/[a-z0-9._-]+)*\/$/i.test(f)) return no(`folder ${f}: use a path ending in /`)
        pkg.grants = { ...pkg.grants, [e]: { ...(i.files ? { files: i.files } : {}), ...(i.tools ? { tools: i.tools } : {}), ...(i.mcp === false ? { mcp: false } : {}) } }
      } else if (i.action === "grant_agent") {
        if (!i.agent || !ROLE.test(i.agent)) return no("agent: a role id like 'journal'")
        const rules = (i.rules ?? []) as AgentRule[]
        if (rules.some((r) => r.kind === "settings" || r.kind === "members")) return no("Agents never change settings or members.")
        pkg.agents = { ...pkg.agents, [i.agent]: { can: rules } }
      } else if (i.action === "grant_secret") {
        if (!i.agent || !ROLE.test(i.agent)) return no("agent: a role id like 'journal'")
        if (!i.secret || !VAR.test(i.secret)) return no("secret: a variable name like STRIPE_API_KEY")
        const cur = pkg.agents?.[i.agent]?.can ?? []
        const rest = cur.filter((r) => !(r.kind === "secret" && r.id === i.secret))
        pkg.agents = { ...pkg.agents, [i.agent]: { can: [...rest, { kind: "secret", id: i.secret, actions: ["use"] }] } }
      }
      await env.KV.put(`policy:${t.slug}`, JSON.stringify(pkg))
      return ok({ grants: pkg.grants ?? {}, agents: pkg.agents ?? {} })
    } catch (e) {
      return no(e instanceof Error ? e.message : String(e))
    }
  },
})
