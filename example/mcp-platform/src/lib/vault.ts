/**
 * A per-tenant vault for the CLIENT's own secrets (API keys, DB passwords), sealed at the edge.
 *
 * Model (envelope encryption):
 *   KV `vault:<tenant>` = { v: 1, kek, dek: { iv, w }, items: { VAR: { iv, v, hint, at, by } }, log, rec? }
 *   - each value: AES-256-GCM under the tenant's data key (DEK), AAD = `<tenant>/<VAR>`, so a sealed value copied to
 *     another tenant or another variable never opens;
 *   - the DEK: 32 random bytes per tenant, stored wrapped (AES-GCM, AAD `dek/<tenant>`) by the key-encryption key (KEK);
 *   - the KEK: ONE secret for the whole account in Cloudflare Secrets Store, bound as VAULT_KEK. Until it is bound, a key
 *     derived from a Worker secret (fallback, `kek: "session"`); the first open with VAULT_KEK bound rewraps only the DEK.
 *     Why not Secrets Store for the values: one store per account, a capped number of secrets, and bindings are static
 *     in wrangler config, so it cannot hold per-tenant secrets entered at run time.
 *   - recovery: the same DEK is also wrapped by keys derived (HKDF) from N one-time codes the owner downloads once.
 *     If the KEK is ever lost, a code reopens the vault and rewraps the DEK under the current KEK.
 * Rules (enforced by the policy, kind `secret`): nobody READS a value back (no API returns it); the owner writes;
 * the owner and the agents granted `use` get it injected server-side (Worker fetch headers, or a job's shell env).
 * Files and prompts only ever name the VARIABLE. No framework imports: test it with plain node.
 */
type KV = { get(k: string): Promise<string | null>; put(k: string, v: string): Promise<void> }
export type SecretBinding = { get(): Promise<string> }
export type VaultEnv = { KV: KV; FALLBACK_SECRET?: string; VAULT_KEK?: SecretBinding }

type Sealed = { iv: string; v: string; hint: string; at: string; by: string }
type Wrap = { salt: string; iv: string; w: string }
type Event = { at: string; by: string; act: "set" | "delete" | "recovery" | "restore"; var: string }
type Stored = { v: 1; kek: "store" | "session"; dek: { iv: string; w: string }; items: Record<string, Sealed>; log: Event[]; rec?: { at: string; by: string; keys: Wrap[] } }
export type VaultItem = { var: string; hint: string; at: string; by: string }

export const VAR = /^[A-Z][A-Z0-9_]{1,63}$/
const MAX_VALUE = 16 * 1024
const MAX_ITEMS = 200
const enc = new TextEncoder()
const dec = new TextDecoder()
const b64 = (b: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(b)))
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))
const key = (t: string) => `vault:${t}`
const gcm = (iv: Uint8Array, aad: string) => ({ name: "AES-GCM", iv, additionalData: enc.encode(aad) })
const aesKey = (raw: BufferSource) => crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"])

/** The end of a value for the UI (never the value). Usernames are not secret and show whole. */
export const hintOf = (name: string, v: string) => (/(^|_)USER(NAME)?$/.test(name) ? v.slice(0, 60) : v.length >= 12 ? v.slice(-4) : "")

async function kek(env: VaultEnv, forceFallback = false): Promise<{ key: CryptoKey; kind: "store" | "session" }> {
  const stored = !forceFallback && env.VAULT_KEK ? await env.VAULT_KEK.get().catch(() => null) : null
  if (stored) return { key: await aesKey(await crypto.subtle.digest("SHA-256", enc.encode(stored))), kind: "store" }
  if (!env.FALLBACK_SECRET) throw new Error("no VAULT_KEK and no FALLBACK_SECRET in the Worker")
  return { key: await aesKey(await crypto.subtle.digest("SHA-256", enc.encode(`vault-kek:${env.FALLBACK_SECRET}`))), kind: "session" }
}

async function load(env: VaultEnv, t: string): Promise<Stored | null> {
  const raw = await env.KV.get(key(t)).catch(() => null)
  return raw ? (JSON.parse(raw) as Stored) : null
}

type Open = { s: Stored; dek: CryptoKey; raw: Uint8Array<ArrayBuffer>; dirty: boolean }

async function open(env: VaultEnv, t: string, create: boolean): Promise<Open | null> {
  const k = await kek(env)
  const s = await load(env, t)
  if (!s) {
    if (!create) return null
    const raw = crypto.getRandomValues(new Uint8Array(32))
    const iv = crypto.getRandomValues(new Uint8Array(12))
    const w = await crypto.subtle.encrypt(gcm(iv, `dek/${t}`), k.key, raw)
    return { s: { v: 1, kek: k.kind, dek: { iv: b64(iv), w: b64(w) }, items: {}, log: [] }, dek: await aesKey(raw), raw, dirty: true }
  }
  // sealed under the fallback while VAULT_KEK is now bound: unwrap with the old key, rewrap with the new one
  const unwrapWith = s.kek === k.kind ? k.key : s.kek === "session" ? (await kek(env, true)).key : null
  if (!unwrapWith) throw new Error("vault is sealed under VAULT_KEK, which this Worker cannot read (use a recovery code)")
  const raw = new Uint8Array(
    await crypto.subtle.decrypt(gcm(unb64(s.dek.iv), `dek/${t}`), unwrapWith, unb64(s.dek.w)).catch(() => {
      throw new Error("vault locked: the KEK changed; the owner restores it with a recovery code")
    }),
  )
  const o: Open = { s, dek: await aesKey(raw), raw, dirty: false }
  if (s.kek !== k.kind && k.kind === "store") {
    const iv = crypto.getRandomValues(new Uint8Array(12))
    s.dek = { iv: b64(iv), w: b64(await crypto.subtle.encrypt(gcm(iv, `dek/${t}`), k.key, raw)) }
    s.kek = "store"
    o.dirty = true
  }
  return o
}

const save = async (env: VaultEnv, t: string, o: Open) => {
  if (o.dirty) await env.KV.put(key(t), JSON.stringify(o.s))
}
const log = (o: Open, e: Event) => {
  o.s.log = [e, ...o.s.log].slice(0, 100)
  o.dirty = true
}

/** What a screen or an MCP tool may see: names, hints, who/when. Never a value. */
export async function listSecrets(env: VaultEnv, t: string): Promise<VaultItem[]> {
  const o = await open(env, t, false)
  return o ? Object.entries(o.s.items).map(([k, x]) => ({ var: k, hint: x.hint, at: x.at, by: x.by })).sort((a, b) => a.var.localeCompare(b.var)) : []
}

/** Set values; an empty string deletes. Validate ALL names first, then write once (all or nothing). */
export async function putSecrets(env: VaultEnv, t: string, values: Record<string, string>, by: string): Promise<void> {
  for (const [k, v] of Object.entries(values)) {
    if (!VAR.test(k)) throw new Error(`bad variable ${k}`)
    if (v.length > MAX_VALUE) throw new Error(`${k}: value too long`)
  }
  const o = (await open(env, t, true))!
  for (const [k, v] of Object.entries(values)) {
    const at = new Date().toISOString()
    if (!v) {
      if (o.s.items[k]) (delete o.s.items[k], log(o, { at, by, act: "delete", var: k }))
      continue
    }
    if (!o.s.items[k] && Object.keys(o.s.items).length >= MAX_ITEMS) throw new Error(`at most ${MAX_ITEMS} secrets`)
    const iv = crypto.getRandomValues(new Uint8Array(12))
    const sealed = await crypto.subtle.encrypt(gcm(iv, `${t}/${k}`), o.dek, enc.encode(v))
    o.s.items[k] = { iv: b64(iv), v: b64(sealed), hint: hintOf(k, v), at, by }
    log(o, { at, by, act: "set", var: k })
  }
  await save(env, t, o)
}

/** Server-side only, AFTER the policy allowed `use` on each name. Missing names are left out. */
export async function openSecrets(env: VaultEnv, t: string, names: string[]): Promise<Record<string, string>> {
  const o = await open(env, t, false)
  if (!o) return {}
  await save(env, t, o) // persists a KEK rewrap
  const out: Record<string, string> = {}
  for (const n of new Set(names)) {
    const x = o.s.items[n]
    if (!x) continue
    try {
      out[n] = dec.decode(await crypto.subtle.decrypt(gcm(unb64(x.iv), `${t}/${n}`), o.dek, unb64(x.v)))
    } catch {
      /* tampered or moved: treat as missing */
    }
  }
  return out
}

/* ---------- owner recovery codes ---------- */

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"
/** 24 chars of Crockford base32 = 120 random bits: no stretching needed, so HKDF (Workers caps PBKDF2 at 100k rounds). */
export const newCode = () => [...crypto.getRandomValues(new Uint8Array(24))].map((b) => CROCKFORD[b & 31]).join("").match(/.{4}/g)!.join("-")
export const cleanCode = (c: string) => c.toUpperCase().replace(/[^0-9A-Z]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1")

async function codeKey(code: string, salt: Uint8Array<ArrayBuffer>) {
  const base = await crypto.subtle.importKey("raw", enc.encode(cleanCode(code)), "HKDF", false, ["deriveKey"])
  return crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt, info: enc.encode("vault-recovery") }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"])
}

/** New codes (old ones stop working). Return them ONCE to the owner as a download; store only the wraps. */
export async function createRecovery(env: VaultEnv, t: string, by: string, n = 5): Promise<string[]> {
  const o = (await open(env, t, true))!
  const codes = Array.from({ length: n }, newCode)
  const keys: Wrap[] = []
  for (const c of codes) {
    const salt = crypto.getRandomValues(new Uint8Array(16))
    const iv = crypto.getRandomValues(new Uint8Array(12))
    keys.push({ salt: b64(salt), iv: b64(iv), w: b64(await crypto.subtle.encrypt(gcm(iv, `rec/${t}`), await codeKey(c, salt), o.raw)) })
  }
  const at = new Date().toISOString()
  o.s.rec = { at, by, keys }
  log(o, { at, by, act: "recovery", var: "*" })
  await save(env, t, o)
  return codes
}

/** Reopen with one code when the KEK is gone; rewrap under the current KEK. The code is consumed. */
export async function restoreVault(env: VaultEnv, t: string, code: string, by: string): Promise<boolean> {
  const s = await load(env, t)
  if (!s?.rec) return false
  for (const [i, x] of s.rec.keys.entries()) {
    let raw: Uint8Array<ArrayBuffer>
    try {
      raw = new Uint8Array(await crypto.subtle.decrypt(gcm(unb64(x.iv), `rec/${t}`), await codeKey(code, unb64(x.salt)), unb64(x.w)))
    } catch {
      continue
    }
    const k = await kek(env)
    const iv = crypto.getRandomValues(new Uint8Array(12))
    s.dek = { iv: b64(iv), w: b64(await crypto.subtle.encrypt(gcm(iv, `dek/${t}`), k.key, raw)) }
    s.kek = k.kind
    s.rec.keys = s.rec.keys.filter((_, j) => j !== i)
    s.log = [{ at: new Date().toISOString(), by, act: "restore" as const, var: "*" }, ...s.log].slice(0, 100)
    await env.KV.put(key(t), JSON.stringify(s))
    return true
  }
  return false
}

/* ---------- using a secret underneath ---------- */

const shq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`

/**
 * A shell command with these variables in its environment. Values travel on the command's STDIN (never argv, which
 * other processes can read in /proc, and never on disk): the command first evals its exports from stdin, then runs with
 * an empty stdin. The runner must pass `stdin` to the process (runner.py does).
 */
export function withEnv(cmd: string, env: Record<string, string>): { cmd: string; stdin?: string } {
  const names = Object.keys(env).filter((k) => VAR.test(k))
  if (!names.length) return { cmd }
  return { cmd: `eval "$(cat)"\nexec </dev/null\n${cmd}`, stdin: names.map((k) => `export ${k}=${shq(env[k])}`).join("\n") + "\n" }
}

/** Replace every secret value (and its base64) in text going back to a model, a log, a file or a screen. */
export function scrub(text: string, env: Record<string, string>): string {
  let out = text
  for (const [k, v] of Object.entries(env).filter(([, v]) => v && v.length >= 6).sort((a, b) => b[1].length - a[1].length)) {
    out = out.split(v).join(`[${k}]`)
    const b = btoa(unescape(encodeURIComponent(v)))
    if (b.length >= 8) out = out.split(b).join(`[${k}:base64]`)
  }
  return out
}
