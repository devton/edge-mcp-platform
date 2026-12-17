/**
 * Agent tokens: how a tenant's own agent (a role like "journal") reaches the MCP as subject { agent, tenant }.
 * The owner mints one in the access screen or tool; the value is shown ONCE. KV keeps only its SHA-256:
 *   `agent-token:<sha256 hex>` = { tenant, agent, id, at }   and   `agent-tokens:<tenant>` = [{ id, agent, at }]
 * The MCP host accepts it as a Bearer token (resolveExternalToken in worker.ts).
 */
import type { Env } from "../lib/env"
import { isSlug } from "../lib/env"

export const AGENT_TOKEN_PREFIX = "emp_agent_"
type Entry = { tenant: string; agent: string; id: string; at: string }

const hex = (b: ArrayBuffer | Uint8Array) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("")
const sha = async (s: string) => hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)))

type Listed = { id: string; agent: string; at: string; hash: string }
const rawTokens = async (env: Env, tenant: string): Promise<Listed[]> => JSON.parse((await env.KV.get(`agent-tokens:${tenant}`)) || "[]")

/** For views: never the hash, never the value. */
export async function listAgentTokens(env: Env, tenant: string): Promise<{ id: string; agent: string; at: string }[]> {
  return (await rawTokens(env, tenant)).map(({ id, agent, at }) => ({ id, agent, at }))
}

export async function mintAgentToken(env: Env, tenant: string, agent: string) {
  const value = AGENT_TOKEN_PREFIX + hex(crypto.getRandomValues(new Uint8Array(24)))
  const h = await sha(value)
  const e: Entry = { tenant, agent, id: h.slice(0, 12), at: new Date().toISOString() }
  await env.KV.put(`agent-token:${h}`, JSON.stringify(e))
  const all = await rawTokens(env, tenant)
  await env.KV.put(`agent-tokens:${tenant}`, JSON.stringify([...all, { id: e.id, agent, at: e.at, hash: h }]))
  return { id: e.id, agent, token: value, note: "Shown once. Give it to the agent as its MCP bearer token; store it in the agent's own secret store." }
}

export async function revokeAgentToken(env: Env, tenant: string, id: string): Promise<boolean> {
  const all = await rawTokens(env, tenant)
  const hit = all.find((x) => x.id === id)
  if (!hit?.hash) return false
  await env.KV.delete(`agent-token:${hit.hash}`)
  await env.KV.put(`agent-tokens:${tenant}`, JSON.stringify(all.filter((x) => x.id !== id)))
  return true
}

export async function resolveAgentToken(env: Env, token: string): Promise<{ agent: string; tenant: string } | null> {
  if (!token.startsWith(AGENT_TOKEN_PREFIX)) return null
  const raw = await env.KV.get(`agent-token:${await sha(token)}`)
  if (!raw) return null
  const e = JSON.parse(raw) as Entry
  return isSlug(e.tenant) ? { agent: e.agent, tenant: e.tenant } : null
}
