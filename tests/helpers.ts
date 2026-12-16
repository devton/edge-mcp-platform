import { readFileSync } from "node:fs"
import type { Env, KV } from "../src/lib/env"
import { policyOf } from "../src/lib/policy-engine"

export class MemKV implements KV {
  m = new Map<string, string>()
  async get(k: string) {
    return this.m.get(k) ?? null
  }
  async put(k: string, v: string) {
    this.m.set(k, v)
  }
  async delete(k: string) {
    this.m.delete(k)
  }
  async list(o: { prefix: string }) {
    return { keys: [...this.m.keys()].filter((k) => k.startsWith(o.prefix)).map((name) => ({ name })), list_complete: true }
  }
}

export const POLICY = policyOf(readFileSync(new URL("../policy/authz.wasm", import.meta.url)))

export function testEnv(over: Partial<Env> = {}): Env {
  return { KV: new MemKV(), OAUTH_KV: new MemKV(), CONTROL_HOST: "example.com", SESSION_SECRET: "test-session-secret", FALLBACK_SECRET: "test-fallback", POLICY, ...over } as unknown as Env
}
