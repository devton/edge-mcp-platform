import { describe, expect, it } from "vitest"
import { nextAt, parseCron } from "../src/lib/cron"

describe("cron", () => {
  it("parses fields and rejects junk", () => {
    expect(parseCron("*/15 8-18 * * 1-5")).not.toBeNull()
    expect(parseCron("61 * * * *")).toBeNull()
    expect(parseCron("* * *")).toBeNull()
  })
  it("next weekday 08:00 in a time zone", () => {
    // Friday 2026-12-18 12:00 UTC = 09:00 in Sao Paulo (UTC-3): next 08:00 local is Monday 2026-12-21 11:00 UTC
    expect(nextAt("0 8 * * 1-5", "America/Sao_Paulo", new Date("2026-12-18T12:00:00Z"))?.toISOString()).toBe("2026-12-21T11:00:00.000Z")
  })
  it("steps and the next minute strictly after from", () => {
    expect(nextAt("*/15 * * * *", "UTC", new Date("2026-01-01T00:15:00Z"))?.toISOString()).toBe("2026-01-01T00:30:00.000Z")
  })
  it("monthly and Sunday as 7", () => {
    expect(nextAt("30 2 1 * *", "UTC", new Date("2026-01-15T00:00:00Z"))?.toISOString()).toBe("2026-02-01T02:30:00.000Z")
    expect(nextAt("0 0 * * 7", "UTC", new Date("2026-12-16T00:00:00Z"))?.toISOString()).toBe("2026-12-20T00:00:00.000Z")
  })
  it("bad time zone is null", () => {
    expect(nextAt("* * * * *", "Mars/Olympus", new Date())).toBeNull()
  })
})
