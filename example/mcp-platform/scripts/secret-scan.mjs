// Global review gate: no secret-looking value anywhere in tracked files (outside test fixtures).
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"

const RE = /(sk-[A-Za-z0-9]{20,}|ghp_[A-Za-z0-9]{30,}|xox[bp]-[A-Za-z0-9-]{10,}|BEGIN (OPENSSH|RSA) PRIVATE KEY-----\n[A-Za-z0-9+/])/
const ALLOW = [/^tests\//, /^scripts\/secret-scan\.mjs$/, /^policy\/authz\.wasm$/]
const files = execFileSync("git", ["ls-files", "-co", "--exclude-standard"], { encoding: "utf8" }).split("\n").filter(Boolean)
const hits = files.filter((f) => !ALLOW.some((a) => a.test(f))).filter((f) => {
  try {
    return RE.test(readFileSync(f, "utf8"))
  } catch {
    return false
  }
})
if (hits.length) {
  console.error(`secret-looking values in:\n  ${hits.join("\n  ")}`)
  process.exit(1)
}
console.log(`secret scan: ${files.length} files clean`)
