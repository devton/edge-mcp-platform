import { useEffect, useState } from "react"
import { me, type Res } from "../lib/api"

/** The apex: sign in, your tenants, create one, and how to connect an MCP client. */
export default function Home() {
  const [who, setWho] = useState<{ user: string | null; tenants: string[]; home: string } | null>(null)
  const [slug, setSlug] = useState("")
  const [msg, setMsg] = useState("")
  useEffect(() => void me().then(setWho), [])
  if (!who) return <main className="mx-auto max-w-xl p-10">Loading…</main>

  async function create() {
    const r = await fetch("/api/tenants", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ slug }) })
    const j = (await r.json()) as Res<{ url: string }>
    if (j.ok) location.href = `${j.data.url}settings/access`
    else setMsg(j.reason)
  }

  return (
    <main className="mx-auto max-w-xl space-y-6 p-10">
      <h1>Edge MCP platform</h1>
      {!who.user ? (
        <a href={`/auth/login?next=${encodeURIComponent(location.href)}`}>
          <button>Sign in</button>
        </a>
      ) : (
        <>
          <p className="text-sm text-zinc-600">
            Signed in as <b>{who.user}</b> · <a className="underline" href="/auth/logout">sign out</a>
          </p>
          <section className="space-y-2">
            <h2>Your tenants</h2>
            {who.tenants.length ? (
              <ul className="list-disc pl-6">
                {who.tenants.map((t) => (
                  <li key={t}>
                    <a className="underline" href={`https://${t}.${who.home}/settings/access`}>
                      {t}
                    </a>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-zinc-600">None yet.</p>
            )}
          </section>
          <section className="space-y-2">
            <h2>New tenant</h2>
            <div className="flex gap-2">
              <input value={slug} onChange={(e) => setSlug(e.target.value.toLowerCase())} placeholder="acme" />
              <button disabled={!slug} onClick={create}>
                Create
              </button>
            </div>
            {msg && <p className="text-sm text-red-700">{msg}</p>}
          </section>
          <section className="space-y-1 text-sm text-zinc-600">
            <h2 className="text-zinc-900">Connect an MCP client</h2>
            <p>
              Add <code>https://mcp.{who.home}/mcp</code> in your client and sign in. Agents use a token from Settings → Access.
            </p>
          </section>
        </>
      )}
    </main>
  )
}
