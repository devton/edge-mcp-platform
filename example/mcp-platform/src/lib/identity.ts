/**
 * Who the person is. A signed session cookie (`s`, HMAC-SHA256 with SESSION_SECRET), set for the apex AND its
 * subdomains so the MCP consent page on mcp.<domain> and the tenant apps see the same sign-in.
 *
 * How people sign in (pick one per deployment, see docs/identity.md):
 *   - Cloudflare Access (default for production): put an Access application on https://<domain>/auth/login. Access
 *     signs the user in (Google, GitHub, OTP email...) and sends `Cf-Access-Jwt-Assertion`; we verify it (RS256,
 *     team certs, AUD) and set our cookie. Needs ACCESS_TEAM_DOMAIN and ACCESS_AUD.
 *   - DEV_LOGIN=1 (only in `wrangler dev`): type an email.
 * The identity is only WHO. What they may do is always the policy.
 */
import type { Env } from "./env"

const enc = new TextEncoder()
const b64u = (b: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
const unb64u = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)), (c) => c.charCodeAt(0))
const SESSION_DAYS = 14

async function hmac(secret: string, data: string) {
  const k = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"])
  return b64u(await crypto.subtle.sign("HMAC", k, enc.encode(data)))
}

function eq(a: string, b: string) {
  if (a.length !== b.length) return false
  let x = 0
  for (let i = 0; i < a.length; i++) x |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return x === 0
}

export async function sealSession(secret: string, email: string, now = Date.now()) {
  const body = b64u(enc.encode(JSON.stringify({ u: email.toLowerCase(), exp: now + SESSION_DAYS * 86_400_000 })))
  return `${body}.${await hmac(secret, body)}`
}

export async function openSession(secret: string, value: string | undefined, now = Date.now()): Promise<string | null> {
  if (!value || !secret) return null
  const [body, sig] = value.split(".")
  if (!body || !sig || !eq(sig, await hmac(secret, body))) return null
  try {
    const p = JSON.parse(new TextDecoder().decode(unb64u(body))) as { u: string; exp: number }
    return p.exp > now && typeof p.u === "string" ? p.u : null
  } catch {
    return null
  }
}

const cookie = (req: Request, name: string) => req.headers.get("cookie")?.match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`))?.[1]

export const userOf = (req: Request, env: Env) => openSession(env.SESSION_SECRET, cookie(req, "s"))

export function sessionCookie(env: Env, value: string, maxAge = SESSION_DAYS * 86_400) {
  return `s=${value}; Domain=${env.CONTROL_HOST}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`
}

/** Only our own hosts may be a post-login destination (no open redirect). */
export function safeNext(env: Env, next: string | null): string {
  try {
    const u = new URL(next ?? "/", `https://${env.CONTROL_HOST}`)
    if (u.protocol === "https:" && (u.hostname === env.CONTROL_HOST || u.hostname.endsWith(`.${env.CONTROL_HOST}`))) return u.toString()
  } catch {}
  return `https://${env.CONTROL_HOST}/`
}

let certs: { at: number; keys: (JsonWebKey & { kid?: string })[] } | null = null

/** Verify a Cloudflare Access JWT (RS256) and return its email, or null. */
export async function accessEmail(env: Env, jwt: string | null, now = Date.now()): Promise<string | null> {
  if (!jwt || !env.ACCESS_TEAM_DOMAIN || !env.ACCESS_AUD) return null
  const [h, p, s] = jwt.split(".")
  if (!h || !p || !s) return null
  try {
    const head = JSON.parse(new TextDecoder().decode(unb64u(h))) as { alg: string; kid: string }
    const body = JSON.parse(new TextDecoder().decode(unb64u(p))) as { aud: string | string[]; exp: number; iss: string; email?: string }
    if (head.alg !== "RS256") return null
    if (!certs || now - certs.at > 3600_000) {
      const r = await fetch(`https://${env.ACCESS_TEAM_DOMAIN}/cdn-cgi/access/certs`)
      certs = { at: now, keys: ((await r.json()) as { keys: JsonWebKey[] }).keys }
    }
    const jwk = certs.keys.find((k) => k.kid === head.kid)
    if (!jwk) return null
    const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"])
    const okSig = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, unb64u(s), enc.encode(`${h}.${p}`))
    const auds = Array.isArray(body.aud) ? body.aud : [body.aud]
    if (!okSig || !auds.includes(env.ACCESS_AUD) || body.exp * 1000 < now || body.iss !== `https://${env.ACCESS_TEAM_DOMAIN}`) return null
    return body.email?.toLowerCase() ?? null
  } catch {
    return null
  }
}

const page = (title: string, body: string) =>
  new Response(`<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width"><title>${title}</title><link rel=stylesheet href="/auth.css"><main>${body}</main>`, {
    headers: { "content-type": "text/html; charset=utf-8", "x-frame-options": "DENY", "cache-control": "no-store" },
  })

export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

/** /auth/login and /auth/logout on the apex. */
export async function authRoute(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url)
  const next = safeNext(env, url.searchParams.get("next"))
  if (url.pathname === "/auth/logout") return new Response(null, { status: 302, headers: { location: `https://${env.CONTROL_HOST}/`, "set-cookie": sessionCookie(env, "", 0) } })
  let email = await accessEmail(env, req.headers.get("cf-access-jwt-assertion"))
  if (!email && env.DEV_LOGIN === "1") {
    if (req.method === "POST") {
      const f = await req.formData()
      const e = String(f.get("email") || "").trim().toLowerCase()
      if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) email = e
    } else
      return page(
        "Sign in (dev)",
        `<h1>Sign in</h1><p class=warn>Development sign-in: anyone can type any email. Never enable DEV_LOGIN in production.</p><form method=post><input name=email type=email placeholder="you@example.com" required autofocus><button>Continue</button></form>`,
      )
  }
  if (!email) return page("Sign in", `<h1>Sign-in is not configured</h1><p>Set ACCESS_TEAM_DOMAIN and ACCESS_AUD and protect /auth/login with Cloudflare Access (docs/identity.md).</p>`)
  return new Response(null, { status: 302, headers: { location: next, "set-cookie": sessionCookie(env, await sealSession(env.SESSION_SECRET, email)) } })
}
