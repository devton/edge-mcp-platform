/**
 * The Worker's bindings, in one place. Values come from wrangler.jsonc (bindings, vars) and `wrangler secret put`.
 * Nothing here is company specific: the domain is a var, never a constant in code (parent invariant 7).
 */
import type { OAuthHelpers } from "@cloudflare/workers-oauth-provider"
import type { Policy } from "./policy-engine"
import type { SecretBinding } from "./vault"

export type KV = {
  get(k: string): Promise<string | null>
  put(k: string, v: string, o?: { expirationTtl?: number }): Promise<void>
  delete(k: string): Promise<void>
  list?(o: { prefix: string; cursor?: string }): Promise<{ keys: { name: string }[]; list_complete: boolean; cursor?: string }>
}

/** RPC surface of the per-tenant Machines DO (machine-do.ts), as the Worker sees it. */
export type MachinesStub = {
  setup(tenant: string): Promise<MachinesView>
  view(): Promise<MachinesView | null>
  addVm(input: { name: string; host: string; port?: number; user?: string }): Promise<MachinesView>
  attach(id: string): Promise<MachinesView>
  run(id: string, cmd: string, timeoutS?: number, stdin?: string): Promise<{ code: number; out: string }>
  remove(id: string): Promise<MachinesView>
}
export type MachinesView = {
  public_key: string
  machines: { id: string; name: string; host: string; port: number; user: string; status: string; note?: string; last_seen?: string; online: boolean; probe?: string }[]
}

export type ClockJob = { name: string; cron: string; tz: string; enabled: boolean; timeout_min: number }
export type ClockStub = {
  sync(tenant: string, jobs: ClockJob[]): Promise<unknown>
  state(): Promise<unknown>
  tick(jobs: ClockJob[]): Promise<void>
  runNow(job: string): Promise<string>
  ran(job: string, id: string): Promise<void>
}

type Ns<T> = { idFromName(name: string): DurableObjectId; get(id: DurableObjectId): T & { fetch(r: Request): Promise<Response> } }

export type Env = {
  KV: KV
  OAUTH_KV: KV
  FILES?: R2Bucket
  JOB?: Workflow
  MACHINES: Ns<MachinesStub>
  CLOCK: Ns<ClockStub>
  ASSETS: { fetch(r: Request): Promise<Response> }
  VAULT_KEK?: SecretBinding
  /** the apex domain the platform answers on, e.g. "example.com" */
  CONTROL_HOST: string
  /** cookie HMAC key; also the vault's fallback KEK until VAULT_KEK is bound */
  SESSION_SECRET: string
  FALLBACK_SECRET?: string
  /** Cloudflare Access (identity): team domain "<team>.cloudflareaccess.com" and the application AUD tag */
  ACCESS_TEAM_DOMAIN?: string
  ACCESS_AUD?: string
  /** "1" only in `wrangler dev`: sign in by typing an email. Never set in production. */
  DEV_LOGIN?: string
  /** "1": any signed-in person may create a tenant. Otherwise KV `invite:<email>` must exist. */
  OPEN_SIGNUP?: string
  OAUTH_PROVIDER?: OAuthHelpers
  POLICY?: Policy
}

/** Slugs name KV keys and Durable Objects: always anchored. */
export const SLUG = /^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$/
export const isSlug = (s: unknown): s is string => typeof s === "string" && SLUG.test(s)
