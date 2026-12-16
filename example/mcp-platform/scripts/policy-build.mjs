// Compiles policy/authz.rego to policy/authz.wasm, which the Worker imports. Run it as `prebuild` and as `npm run policy`
// (`--test` also runs `opa test`). The opa binary: $OPA_BIN, else `opa` on PATH, else a pinned release downloaded once.
// authz.wasm is committed, so a build without opa and without network still ships the last compiled policy.
import { execFileSync } from "node:child_process"
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const VERSION = "1.23.0" // pin it; bump on purpose
const ENTRY = "app/authz/decision" // package path + rule, slashes instead of dots
const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const dir = join(root, "policy")
const out = join(dir, "authz.wasm")
const test = process.argv.includes("--test")

const onPath = () => {
  try {
    execFileSync("opa", ["version"], { stdio: "ignore" })
    return "opa"
  } catch {
    return null
  }
}

async function download() {
  const os = { linux: "linux", darwin: "darwin", win32: "windows" }[process.platform]
  const arch = { x64: "amd64", arm64: "arm64" }[process.arch]
  if (!os || !arch) throw new Error(`no opa release for ${process.platform}/${process.arch}`)
  const name = os === "linux" && arch === "amd64" ? "opa_linux_amd64_static" : `opa_${os}_${arch}${os === "windows" ? ".exe" : ""}`
  const bin = join(root, "node_modules/.cache/opa", `opa-${VERSION}-${name}`)
  if (existsSync(bin)) return bin
  const r = await fetch(`https://github.com/open-policy-agent/opa/releases/download/v${VERSION}/${name}`)
  if (!r.ok) throw new Error(`opa download: HTTP ${r.status}`)
  mkdirSync(dirname(bin), { recursive: true })
  writeFileSync(bin, Buffer.from(await r.arrayBuffer()))
  chmodSync(bin, 0o755)
  return bin
}

try {
  const opa = process.env.OPA_BIN || onPath() || (await download())
  if (test) {
    execFileSync(opa, ["test", dir], { stdio: "inherit" })
    // in this repository the example sits inside the skill: keep the skill's reference policy green too
    const skillRef = join(root, "../../reference")
    if (existsSync(join(skillRef, "authz_test.rego"))) execFileSync(opa, ["test", skillRef], { stdio: "inherit" })
  }
  const tmp = mkdtempSync(join(tmpdir(), "policy-"))
  const bundle = join(tmp, "bundle.tar.gz")
  execFileSync(opa, ["build", "-t", "wasm", "-e", ENTRY, "-o", bundle, join(dir, "authz.rego")], { stdio: "inherit" })
  execFileSync("tar", ["xzf", bundle, "-C", tmp, "/policy.wasm"])
  copyFileSync(join(tmp, "policy.wasm"), out)
  rmSync(tmp, { recursive: true, force: true })
  console.log(`policy/authz.wasm: ${statSync(out).size} bytes (opa ${VERSION})`)
} catch (e) {
  if (test || !existsSync(out)) throw e
  console.warn(`policy: kept the committed policy/authz.wasm (${e.message})`)
}
