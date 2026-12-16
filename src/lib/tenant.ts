/**
 * Tenants: KV `tenant:<slug>` = { name, owner, members, created_at }, and an index per user `user:<email>` = [slugs]
 * so the consent page can offer the user's tenants. Access rules are NOT here: ask authorize().
 */
import { isSlug, type KV } from "./env"

export type Tenant = { slug: string; name: string; owner: string; members: string[]; created_at: string }

const norm = (email: string) => email.trim().toLowerCase()

export async function tenantOf(kv: KV, slug: string): Promise<Tenant | null> {
  if (!isSlug(slug)) return null
  const raw = await kv.get(`tenant:${slug}`)
  return raw ? (JSON.parse(raw) as Tenant) : null
}

export async function tenantsOfUser(kv: KV, email: string): Promise<string[]> {
  return JSON.parse((await kv.get(`user:${norm(email)}`)) || "[]")
}

async function index(kv: KV, email: string, slug: string, add: boolean) {
  const cur = new Set(await tenantsOfUser(kv, email))
  if (add) cur.add(slug)
  else cur.delete(slug)
  await kv.put(`user:${norm(email)}`, JSON.stringify([...cur].sort()))
}

export async function createTenant(kv: KV, slug: string, name: string, owner: string): Promise<Tenant> {
  if (!isSlug(slug)) throw new Error("Tenant name: 3 to 40 lowercase letters, digits or dashes.")
  if (await kv.get(`tenant:${slug}`)) throw new Error("That tenant name is taken.")
  const t: Tenant = { slug, name: name.slice(0, 80) || slug, owner: norm(owner), members: [], created_at: new Date().toISOString() }
  await kv.put(`tenant:${slug}`, JSON.stringify(t))
  await index(kv, t.owner, slug, true)
  return t
}

export async function setMember(kv: KV, t: Tenant, email: string, add: boolean): Promise<Tenant> {
  const e = norm(email)
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) throw new Error("Use an email address.")
  if (e === t.owner) throw new Error("The owner is always a member.")
  t.members = add ? [...new Set([...t.members, e])] : t.members.filter((m) => m !== e)
  await kv.put(`tenant:${t.slug}`, JSON.stringify(t))
  await index(kv, e, t.slug, add)
  return t
}
