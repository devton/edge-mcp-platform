/**
 * The policy engine: authz.rego compiled to Wasm, evaluated with the OPA Wasm SDK inside the Worker.
 * Load it ONCE per isolate in the Worker entry (`policyOf(authzWasm)`) and pass it down as env.POLICY, so the pages,
 * the proxy, the MCP server and Workflows/Durable Objects all ask the same rules. Evaluation is synchronous and
 * stateless (the SDK resets its heap per call). Fail closed: no policy or an evaluation error is a deny (503).
 */
import * as sdk from "@open-policy-agent/opa-wasm"

// the package's ESM entry only has a default export; its types declare named ones
const opa = ((sdk as unknown as { default?: typeof sdk }).default ?? sdk) as typeof sdk

export type Decision = { allow: true } | { allow: false; status: 401 | 403 | 503; reason: string }
export type Policy = { decide(input: unknown): Decision }

export const UNAVAILABLE: Decision = { allow: false, status: 503, reason: "Access rules did not load. Try again shortly." }

export function policyOf(wasm: WebAssembly.Module | BufferSource): Policy {
  const loaded = opa.loadPolicySync(wasm)
  return {
    decide(input) {
      try {
        const d = loaded.evaluate(input)?.[0]?.result as Decision | undefined
        return d && typeof d.allow === "boolean" ? d : UNAVAILABLE
      } catch (e) {
        console.error("policy", e)
        return UNAVAILABLE
      }
    },
  }
}

/* ---------- the one helper every route, tool and job calls ---------- */

export type Action = "read" | "write" | "use"
export type Kind = "tenant" | "tool" | "mcp" | "settings" | "members" | "file" | "secret" | "signup"
export type Subject = { user: string | null; invited?: boolean } | { agent: string; tenant: string }
export type AgentRule = { kind: Kind; id?: string; paths?: string[]; actions: Action[] }
export type Package = {
  grants?: Record<string, { files?: string[]; tools?: string[]; mcp?: boolean }>
  agents?: Record<string, { can: AgentRule[] }>
}
type KV = { get(k: string): Promise<string | null>; put(k: string, v: string): Promise<void> }

/** The tenant's policy package: what the owner configured on top of the default rules. Empty when nothing. */
export async function packageOf(kv: KV, tenant: string): Promise<Package> {
  return JSON.parse((await kv.get(`policy:${tenant}`).catch(() => null)) || "{}")
}

export async function authorize(
  env: { POLICY?: Policy; KV: KV },
  subject: Subject,
  action: Action,
  resource: { kind: Kind; tenant?: string; id?: string },
  tenant?: { owner: string; members: string[] },
): Promise<Decision> {
  if (!env.POLICY) return UNAVAILABLE
  const pkg = tenant && resource.tenant ? await packageOf(env.KV, resource.tenant) : {}
  return env.POLICY.decide({ subject, action, resource, ...(tenant ? { tenant: { ...tenant, ...pkg } } : {}) })
}
