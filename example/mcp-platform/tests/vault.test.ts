import { describe, expect, it } from "vitest"
import { createRecovery, listSecrets, openSecrets, putSecrets, restoreVault, scrub, withEnv } from "../src/lib/vault"
import { MemKV } from "./helpers"

const envOf = (kv = new MemKV(), kek?: string) => ({ KV: kv, FALLBACK_SECRET: "fallback", ...(kek ? { VAULT_KEK: { get: async () => kek } } : {}) })

describe("vault", () => {
  it("set, list (no values), open round trip", async () => {
    const env = envOf()
    await putSecrets(env, "acme", { STRIPE_API_KEY: "sk_live_0123456789abcdef", DB_USER: "app" }, "owner@x.com")
    const list = await listSecrets(env, "acme")
    expect(list.map((x) => x.var)).toEqual(["DB_USER", "STRIPE_API_KEY"])
    expect(JSON.stringify(list)).not.toContain("0123456789abcdef")
    expect(list.find((x) => x.var === "STRIPE_API_KEY")!.hint).toBe("cdef")
    expect(await openSecrets(env, "acme", ["STRIPE_API_KEY"])).toEqual({ STRIPE_API_KEY: "sk_live_0123456789abcdef" })
  })
  it("a sealed value moved to another variable or tenant does not open", async () => {
    const kv = new MemKV()
    const env = envOf(kv)
    await putSecrets(env, "acme", { A_KEY: "value-of-a-123", B_KEY: "value-of-b-456" }, "o")
    const s = JSON.parse((await kv.get("vault:acme"))!)
    s.items.B_KEY = s.items.A_KEY
    await kv.put("vault:acme", JSON.stringify(s))
    expect(await openSecrets(env, "acme", ["B_KEY"])).toEqual({})
    await kv.put("vault:other", await kv.get("vault:acme") as string)
    await expect(openSecrets(env, "other", ["A_KEY"])).rejects.toThrow()
  })
  it("fallback KEK rewraps to the store KEK on first open", async () => {
    const kv = new MemKV()
    await putSecrets(envOf(kv), "acme", { X_KEY: "secret-value-1" }, "o")
    expect(JSON.parse((await kv.get("vault:acme"))!).kek).toBe("session")
    const withStore = envOf(kv, "store-kek-32-bytes-or-more-xxxxxxxx")
    expect(await openSecrets(withStore, "acme", ["X_KEY"])).toEqual({ X_KEY: "secret-value-1" })
    expect(JSON.parse((await kv.get("vault:acme"))!).kek).toBe("store")
    expect(await openSecrets(withStore, "acme", ["X_KEY"])).toEqual({ X_KEY: "secret-value-1" })
  })
  it("recovery: a wrong code fails, a right code restores once", async () => {
    const kv = new MemKV()
    const env = envOf(kv, "kek-one-kek-one-kek-one-kek-one!!")
    await putSecrets(env, "acme", { X_KEY: "secret-value-2" }, "o")
    const codes = await createRecovery(env, "acme", "o", 3)
    const lost = envOf(kv, "kek-two-kek-two-kek-two-kek-two!!")
    await expect(openSecrets(lost, "acme", ["X_KEY"])).rejects.toThrow()
    expect(await restoreVault(lost, "acme", "AAAA-BBBB-CCCC-DDDD-EEEE-FFFF", "o")).toBe(false)
    expect(await restoreVault(lost, "acme", codes[0], "o")).toBe(true)
    expect(await openSecrets(lost, "acme", ["X_KEY"])).toEqual({ X_KEY: "secret-value-2" })
    expect(await restoreVault(lost, "acme", codes[0], "o")).toBe(false)
  })
  it("withEnv quotes ' and keeps values out of the command", () => {
    const w = withEnv("echo $A_KEY", { A_KEY: "it's a 'secret'" })
    expect(w.cmd).not.toContain("secret")
    expect(w.stdin).toBe(`export A_KEY='it'\\''s a '\\''secret'\\'''\n`)
  })
  it("scrub replaces the value and its base64", () => {
    const v = "supersecretvalue"
    expect(scrub(`x ${v} y ${btoa(v)}`, { S_KEY: v })).toBe("x [S_KEY] y [S_KEY:base64]")
  })
})
