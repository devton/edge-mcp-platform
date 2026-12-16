/**
 * The capability layer: every screen action (API route) and every MCP tool calls the SAME function here, so they ask
 * the same policy question and return the same shapes (parent invariant 5, UI/MCP parity). Adapters (src/api,
 * src/mcp) only translate HTTP/MCP to a Caller + input and back.
 */
import { z } from "zod"
import type { Env } from "../lib/env"
import { authorize, type Action, type Decision, type Kind, type Subject } from "../lib/policy-engine"
import type { Tenant } from "../lib/tenant"

export type Caller = { subject: Subject; tenant: Tenant }
export type Out<T = unknown> = { ok: true; data: T } | { ok: false; status: number; reason: string }

export const ok = <T>(data: T): Out<T> => ({ ok: true, data })
export const no = (reason: string, status = 400): Out<never> => ({ ok: false, status, reason })
export const denied = (d: Decision): Out<never> => (d.allow ? no("internal", 500) : { ok: false, status: d.status, reason: d.reason })

/** Who did it, for logs and vault entries. */
export const actorOf = (c: Caller) => ("agent" in c.subject ? `agent:${c.subject.agent}` : (c.subject.user ?? "anonymous"))

export function can(env: Env, c: Caller, action: Action, kind: Kind, id?: string): Promise<Decision> {
  return authorize(env, c.subject, action, { kind, tenant: c.tenant.slug, id }, { owner: c.tenant.owner, members: c.tenant.members })
}

export type Capability<S extends z.ZodRawShape = z.ZodRawShape> = {
  name: string
  /** The agent's map: what it does, which actions, the rules. Also shown in the UI's "test a check". */
  description: string
  input: S
  run(env: Env, c: Caller, input: z.infer<z.ZodObject<S>>): Promise<Out>
}

export const capability = <S extends z.ZodRawShape>(c: Capability<S>) => c
