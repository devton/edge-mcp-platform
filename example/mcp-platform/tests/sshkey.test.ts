import { readFileSync } from "node:fs"
import ssh2 from "ssh2"
import { describe, expect, it } from "vitest"
import { RUNNER_PY } from "../src/lib/runner-source"
import { fingerprint, newKey } from "../src/lib/sshkey"

describe("ssh key", () => {
  it("makes an OpenSSH private key and an authorized_keys line with the comment", async () => {
    const k = await newKey("app-acme")
    expect(k.privateKey).toMatch(/^-----BEGIN OPENSSH PRIVATE KEY-----\n/)
    expect(k.publicKey).toMatch(/^ssh-ed25519 [A-Za-z0-9+/=]+ app-acme$/)
    const parsed = ssh2.utils.parseKey(k.privateKey)
    expect(parsed instanceof Error).toBe(false)
    expect((parsed as { getPublicSSH(): Buffer }).getPublicSSH().toString("base64")).toBe(k.publicKey.split(" ")[1])
  })
  it("fingerprints like OpenSSH", async () => {
    expect(await fingerprint(new Uint8Array([1, 2, 3]))).toMatch(/^SHA256:[A-Za-z0-9+/]+$/)
  })
  it("runner-source.ts matches runner/runner.py (run npm run runner)", () => {
    expect(RUNNER_PY).toBe(readFileSync(new URL("../runner/runner.py", import.meta.url), "utf8"))
  })
})
