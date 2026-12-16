/**
 * The capability layer with the REAL compiled policy: the same calls the screens and the MCP tools make.
 */
import { beforeEach, describe, expect, it } from "vitest"
import { capabilityByName } from "../src/core"
import { resolveAgentToken } from "../src/core/agent-tokens"
import type { Caller, Out } from "../src/core/context"
import { parseEnv } from "../src/core/vault"
import type { Env } from "../src/lib/env"
import { createTenant, tenantOf, type Tenant } from "../src/lib/tenant"
import { testEnv } from "./helpers"

let env: Env
let t: Tenant
const owner = (): Caller => ({ subject: { user: "owner@acme.com" }, tenant: t })
const member = (): Caller => ({ subject: { user: "member@acme.com" }, tenant: t })
const stranger = (): Caller => ({ subject: { user: "eve@evil.com" }, tenant: t })
const agent = (role = "journal", tenant = "acme"): Caller => ({ subject: { agent: role, tenant }, tenant: t })
const run = (c: Caller, name: string, input: Record<string, unknown>) => capabilityByName(name)!.run(env, c, input as never) as Promise<Out<any>>
const reload = async () => (t = (await tenantOf(env.KV, "acme"))!)

beforeEach(async () => {
  env = testEnv()
  t = await createTenant(env.KV, "acme", "Acme", "Owner@Acme.com")
  await run(owner(), "access", { action: "add_member", email: "member@acme.com" })
  await reload()
})

describe("access", () => {
  it("owner manages members; member cannot; stranger gets 403 with a reason", async () => {
    expect(t.members).toEqual(["member@acme.com"])
    const m = await run(member(), "access", { action: "add_member", email: "x@y.com" })
    expect(m).toMatchObject({ ok: false, status: 403, reason: "Only the owner can change this." })
    const s = await run(stranger(), "access", { action: "get" })
    expect(s).toMatchObject({ ok: false, status: 403 })
  })
  it("signed-out is 401", async () => {
    expect(await run({ subject: { user: null }, tenant: t }, "whoami", {})).toMatchObject({ ok: false, status: 401, reason: "Sign in first." })
  })
  it("test-a-check runs the policy for another subject", async () => {
    const r = await run(owner(), "access", { action: "check", agent: "journal", check: { action: "write", kind: "file", id: "agents/journal/a.md" } })
    expect(r.ok && r.data.decision).toEqual({ allow: true })
  })
  it("agents never get settings rules", async () => {
    const r = await run(owner(), "access", { action: "grant_agent", agent: "journal", rules: [{ kind: "settings", actions: ["write"] }] })
    expect(r.ok).toBe(false)
  })
  it("agent token: shown once, resolves to the agent subject, revocable, never listed", async () => {
    const r = await run(owner(), "access", { action: "agent_token", agent: "journal" })
    expect(r.ok).toBe(true)
    const token = r.ok ? r.data.token : ""
    expect(await resolveAgentToken(env, token)).toEqual({ agent: "journal", tenant: "acme" })
    const view = await run(owner(), "access", { action: "get" })
    expect(JSON.stringify(view)).not.toContain(token)
    expect(JSON.stringify(view)).not.toContain("hash")
    await run(owner(), "access", { action: "revoke_token", token_id: r.ok ? r.data.id : "" })
    expect(await resolveAgentToken(env, token)).toBeNull()
  })
})

describe("vault", () => {
  it("owner sets, nobody reads values, member cannot write", async () => {
    expect(await run(owner(), "vault", { action: "set", name: "SMTP_PASSWORD", value: "hunter2-hunter2" })).toMatchObject({ ok: true })
    const list = await run(member(), "vault", { action: "list" })
    expect(list.ok && list.data.map((x: { var: string }) => x.var)).toEqual(["SMTP_PASSWORD"])
    expect(JSON.stringify(list)).not.toContain("hunter2")
    expect(await run(member(), "vault", { action: "set", name: "X_KEY", value: "v" })).toMatchObject({ ok: false, status: 403, reason: "Only the owner manages secrets." })
    expect(await run(agent(), "vault", { action: "list" })).toMatchObject({ ok: false })
  })
  it(".env paste is all or nothing", async () => {
    expect(await run(owner(), "vault", { action: "set", env: "GOOD_KEY=1\nbad-key=2" })).toMatchObject({ ok: true })
    // lowercase names are upper-cased by the parser; a truly invalid one fails the whole paste
    const r = await run(owner(), "vault", { action: "set", env: "A_KEY=1\n9BAD=2\n_X=3" })
    expect(r.ok).toBe(false)
  })
  it("parseEnv keeps quoted multi-line values whole", () => {
    expect(parseEnv(`export A=1\nB="x y"\nPEM="-----BEGIN X-----\nabc\n-----END X-----"\n# c\nC='q'`)).toEqual({
      A: "1",
      B: "x y",
      PEM: "-----BEGIN X-----\nabc\n-----END X-----",
      C: "q",
    })
  })
})

describe("machines.run policy (before any machine is touched)", () => {
  it("an agent needs a rule for the machine, and for each secret", async () => {
    env.MACHINES = { idFromName: () => ({}) as never, get: () => ({ run: async (_id: string, cmd: string, _t: number, stdin?: string) => ({ code: 0, out: `ran ${cmd.split("\n").pop()} with ${stdin ? "stdin" : "none"} hunter2-hunter2` }) }) } as never
    expect(await run(agent(), "machines", { action: "run", id: "vm-1", cmd: "uptime" })).toMatchObject({ ok: false, status: 403, reason: "This agent is not allowed to do that." })
    await run(owner(), "access", { action: "grant_agent", agent: "journal", rules: [{ kind: "tool", id: "vm:vm-1", actions: ["use"] }] })
    expect(await run(agent(), "machines", { action: "run", id: "vm-1", cmd: "uptime" })).toMatchObject({ ok: true })
    expect(await run(agent(), "machines", { action: "run", id: "vm-1", cmd: "x", secrets: ["SMTP_PASSWORD"] })).toMatchObject({ ok: false, reason: "This agent may not use this secret. The owner grants it in settings." })
    await run(owner(), "access", { action: "grant_secret", agent: "journal", secret: "SMTP_PASSWORD" })
    await run(owner(), "vault", { action: "set", name: "SMTP_PASSWORD", value: "hunter2-hunter2" })
    const r = await run(agent(), "machines", { action: "run", id: "vm-1", cmd: "send", secrets: ["SMTP_PASSWORD"] })
    expect(r).toMatchObject({ ok: true, data: { out: "ran send with stdin [SMTP_PASSWORD]" } })
  })
  it("an agent of another tenant is denied", async () => {
    expect(await run(agent("journal", "other"), "whoami", {})).toMatchObject({ ok: false, status: 403 })
  })
})

describe("fail closed", () => {
  it("no policy means 503 everywhere", async () => {
    env = { ...env, POLICY: undefined }
    expect(await run(owner(), "whoami", {})).toMatchObject({ ok: false, status: 503 })
  })
})
