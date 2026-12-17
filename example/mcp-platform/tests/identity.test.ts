import { describe, expect, it } from "vitest"
import { openSession, safeNext, sealSession } from "../src/lib/identity"
import { testEnv } from "./helpers"

describe("identity", () => {
  it("session round trip, tamper and expiry", async () => {
    const v = await sealSession("k", "Ana@Example.com", 0)
    expect(await openSession("k", v, 1000)).toBe("ana@example.com")
    expect(await openSession("other", v, 1000)).toBeNull()
    expect(await openSession("k", v.replace(/^./, "x"), 1000)).toBeNull()
    expect(await openSession("k", v, 15 * 86_400_000)).toBeNull()
  })
  it("post-login redirect stays on our hosts", () => {
    const env = testEnv()
    expect(safeNext(env, "https://mcp.example.com/authorize?x=1")).toBe("https://mcp.example.com/authorize?x=1")
    expect(safeNext(env, "https://evil.com/")).toBe("https://example.com/")
    expect(safeNext(env, "https://example.com.evil.com/")).toBe("https://example.com/")
    expect(safeNext(env, "javascript:alert(1)")).toBe("https://example.com/")
  })
})
