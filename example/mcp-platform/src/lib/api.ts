/** The screens' only way to the server: the same capabilities the MCP tools call. A denial carries the policy's reason. */
export type Res<T> = { ok: true; data: T } | { ok: false; status: number; reason: string }

export async function call<T = unknown>(name: string, input: Record<string, unknown> = {}): Promise<Res<T>> {
  try {
    const r = await fetch(`/api/${name}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(input) })
    return (await r.json()) as Res<T>
  } catch (e) {
    return { ok: false, status: 0, reason: `Network error: ${e instanceof Error ? e.message : String(e)}` }
  }
}

export async function me(): Promise<{ user: string | null; tenants: string[]; home: string }> {
  const r = await fetch("/api/me")
  const j = (await r.json()) as Res<{ user: string | null; tenants: string[]; home: string }>
  return j.ok ? j.data : { user: null, tenants: [], home: location.hostname }
}
