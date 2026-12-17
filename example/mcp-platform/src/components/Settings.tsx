/**
 * The tenant's settings window. Each tab has its own URL (/settings/<tab>), mirrored in the Zustand store, so a refresh
 * reopens it. Every action calls the same capability as the MCP tool of the same name; a denial shows the policy's reason.
 */
import { useCallback, useEffect, useState, type ReactNode } from "react"
import { call, type Res } from "../lib/api"
import { useUi } from "../lib/store"

const TABS = ["access", "vault", "machines", "schedules", "files"] as const
type Tab = (typeof TABS)[number]
const tabFromUrl = (): Tab => {
  const t = location.pathname.split("/")[2] as Tab
  return TABS.includes(t) ? t : "access"
}

function useCap<T>(name: string, input: Record<string, unknown>) {
  const [res, setRes] = useState<Res<T> | null>(null)
  const key = JSON.stringify(input)
  const load = useCallback(() => void call<T>(name, JSON.parse(key)).then(setRes), [name, key])
  useEffect(load, [load])
  return [res, load] as const
}

function Reason({ r }: { r: Res<unknown> | null }) {
  if (!r || r.ok) return null
  return <p className="rounded bg-amber-50 p-2 text-sm text-amber-900">{r.reason}</p>
}

function Act({ label, run, after, secondary }: { label: string; run: () => Promise<Res<unknown>>; after?: (r: Res<unknown>) => void; secondary?: boolean }) {
  const [busy, setBusy] = useState(false)
  const [r, setR] = useState<Res<unknown> | null>(null)
  return (
    <span className="inline-flex flex-col gap-1">
      <button
        className={secondary ? "secondary" : ""}
        disabled={busy}
        onClick={async () => {
          setBusy(true)
          const x = await run()
          setBusy(false)
          setR(x)
          after?.(x)
        }}
      >
        {busy ? "…" : label}
      </button>
      <Reason r={r} />
    </span>
  )
}

const Box = ({ title, children }: { title: string; children: ReactNode }) => (
  <section className="space-y-3 rounded-lg border border-zinc-200 bg-white p-4">
    <h2>{title}</h2>
    {children}
  </section>
)

type AccessView = { owner: string; members: string[]; grants: Record<string, unknown>; agents: Record<string, unknown>; agent_tokens: { id: string; agent: string; at: string }[] }

function AccessTab() {
  const [r, reload] = useCap<AccessView>("access", { action: "get" })
  const [email, setEmail] = useState("")
  const [agent, setAgent] = useState("")
  const [secret, setSecret] = useState("")
  const [token, setToken] = useState("")
  const [q, setQ] = useState({ as: "", action: "read", kind: "file", id: "" })
  const [decision, setDecision] = useState("")
  if (!r) return <p>Loading…</p>
  if (!r.ok) return <Reason r={r} />
  const v = r.data
  return (
    <div className="space-y-4">
      <Box title="Members">
        <p className="text-sm">Owner: {v.owner}</p>
        <ul className="text-sm">
          {v.members.map((m) => (
            <li key={m} className="flex items-center gap-2">
              {m} <Act secondary label="Remove" run={() => call("access", { action: "remove_member", email: m })} after={reload} />
            </li>
          ))}
        </ul>
        <div className="flex gap-2">
          <input value={email} onChange={(e) => setEmail(e.target.value)} placeholder="person@example.com" />
          <Act label="Add member" run={() => call("access", { action: "add_member", email })} after={reload} />
        </div>
      </Box>
      <Box title="Agents">
        <pre className="overflow-auto rounded bg-zinc-50 p-2">{JSON.stringify(v.agents, null, 2)}</pre>
        <div className="flex flex-wrap gap-2">
          <input value={agent} onChange={(e) => setAgent(e.target.value)} placeholder="agent role (journal)" />
          <input value={secret} onChange={(e) => setSecret(e.target.value.toUpperCase())} placeholder="SECRET_NAME" />
          <Act label="Let it use this secret" run={() => call("access", { action: "grant_secret", agent, secret })} after={reload} />
          <Act
            label="New agent token"
            run={() => call<{ token: string }>("access", { action: "agent_token", agent })}
            after={(x) => {
              if (x.ok) setToken((x.data as { token: string }).token)
              reload()
            }}
          />
        </div>
        {token && (
          <p className="rounded bg-emerald-50 p-2 text-sm">
            Shown once. Give it to the agent as its MCP bearer: <code className="break-all">{token}</code>
          </p>
        )}
        <ul className="text-sm">
          {v.agent_tokens.map((t) => (
            <li key={t.id} className="flex items-center gap-2">
              {t.agent} · {t.id} · {t.at.slice(0, 10)}
              <Act secondary label="Revoke" run={() => call("access", { action: "revoke_token", token_id: t.id })} after={reload} />
            </li>
          ))}
        </ul>
      </Box>
      <Box title="Test a check">
        <div className="flex flex-wrap gap-2">
          <input value={q.as} onChange={(e) => setQ({ ...q, as: e.target.value })} placeholder="email or agent role" />
          <select value={q.action} onChange={(e) => setQ({ ...q, action: e.target.value })}>
            {["read", "write", "use"].map((x) => <option key={x}>{x}</option>)}
          </select>
          <select value={q.kind} onChange={(e) => setQ({ ...q, kind: e.target.value })}>
            {["tenant", "tool", "mcp", "settings", "members", "file", "secret"].map((x) => <option key={x}>{x}</option>)}
          </select>
          <input value={q.id} onChange={(e) => setQ({ ...q, id: e.target.value })} placeholder="id (path, VAR, vm:id)" />
          <Act
            label="Check"
            run={() =>
              call("access", { action: "check", ...(q.as.includes("@") ? { email: q.as } : q.as ? { agent: q.as } : {}), check: { action: q.action, kind: q.kind, id: q.id || undefined } })
            }
            after={(x) => setDecision(x.ok ? JSON.stringify((x.data as { decision: unknown }).decision) : "")}
          />
        </div>
        {decision && <pre className="rounded bg-zinc-50 p-2">{decision}</pre>}
      </Box>
    </div>
  )
}

function VaultTab() {
  const [r, reload] = useCap<{ var: string; hint: string; at: string; by: string }[]>("vault", { action: "list" })
  const [name, setName] = useState("")
  const [value, setValue] = useState("")
  const [show, setShow] = useState(false)
  const [paste, setPaste] = useState("")
  const [codes, setCodes] = useState<string[]>([])
  return (
    <div className="space-y-4">
      <Box title="Secrets">
        <p className="text-sm text-zinc-600">Values are sealed and never shown again. Agents use them by name.</p>
        <Reason r={r} />
        {r?.ok && (
          <table className="w-full text-sm">
            <tbody>
              {r.data.map((s) => (
                <tr key={s.var} className="border-t">
                  <td className="py-1 font-mono">{s.var}</td>
                  <td>{s.hint ? `…${s.hint}` : ""}</td>
                  <td className="text-zinc-500">{s.by} · {s.at.slice(0, 10)}</td>
                  <td><Act secondary label="Delete" run={() => call("vault", { action: "delete", name: s.var })} after={reload} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <div className="flex flex-wrap gap-2">
          <input value={name} onChange={(e) => setName(e.target.value.toUpperCase())} placeholder="NAME" />
          <input type={show ? "text" : "password"} value={value} onChange={(e) => setValue(e.target.value)} placeholder="value" autoComplete="off" />
          <button className="secondary" onClick={() => setShow(!show)}>{show ? "hide" : "show"}</button>
          <Act label="Save" run={() => call("vault", { action: "set", name, value })} after={(x) => { if (x.ok) { setName(""); setValue("") } reload() }} />
        </div>
        <textarea className="h-24 w-full" value={paste} onChange={(e) => setPaste(e.target.value)} placeholder="or paste a .env block" />
        <Act label="Save all" run={() => call("vault", { action: "set", env: paste })} after={(x) => { if (x.ok) setPaste(""); reload() }} />
      </Box>
      <Box title="Recovery codes">
        <p className="text-sm text-zinc-600">If the master key is ever lost, one of these reopens the vault. Shown once: keep them offline.</p>
        <Act label="Make new codes" run={() => call<{ codes: string[] }>("vault", { action: "recovery_codes" })} after={(x) => x.ok && setCodes((x.data as { codes: string[] }).codes)} />
        {codes.length > 0 && <pre className="rounded bg-zinc-50 p-2">{codes.join("\n")}</pre>}
      </Box>
    </div>
  )
}

type MachinesView = { public_key: string | null; machines: { id: string; name: string; host: string; user: string; status: string; note?: string; online: boolean; probe?: string }[] }

function MachinesTab() {
  const [r, reload] = useCap<MachinesView>("machines", { action: "list" })
  const [f, setF] = useState({ name: "", host: "", user: "root" })
  const [cmd, setCmd] = useState<Record<string, string>>({})
  const [out, setOut] = useState<Record<string, string>>({})
  if (!r) return <p>Loading…</p>
  if (!r.ok) return <Reason r={r} />
  const v = r.data
  return (
    <div className="space-y-4">
      <Box title="Key">
        {v.public_key ? (
          <>
            <p className="text-sm">Append this line to <code>~/.ssh/authorized_keys</code> of the user on each server:</p>
            <pre className="overflow-auto rounded bg-zinc-50 p-2">{v.public_key}</pre>
          </>
        ) : (
          <Act label="Create this tenant's SSH key" run={() => call("machines", { action: "setup" })} after={reload} />
        )}
      </Box>
      {v.public_key && (
        <Box title="Servers">
          {v.machines.map((m) => (
            <div key={m.id} className="space-y-2 border-t pt-2 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <b>{m.name}</b> {m.user}@{m.host} · {m.status} · {m.online ? "online" : "offline"}
                <Act label="Connect" run={() => call("machines", { action: "attach", id: m.id })} after={reload} />
                <Act secondary label="Remove" run={() => call("machines", { action: "remove", id: m.id })} after={reload} />
              </div>
              {m.note && <p className="text-amber-800">{m.note}</p>}
              {m.probe && <pre className="rounded bg-zinc-50 p-2">{m.probe}</pre>}
              <div className="flex gap-2">
                <input className="flex-1 font-mono" value={cmd[m.id] ?? ""} onChange={(e) => setCmd({ ...cmd, [m.id]: e.target.value })} placeholder="uptime" />
                <Act label="Run" run={() => call<{ out: string; code: number }>("machines", { action: "run", id: m.id, cmd: cmd[m.id] })} after={(x) => x.ok && setOut({ ...out, [m.id]: (x.data as { out: string }).out })} />
              </div>
              {out[m.id] && <pre className="max-h-64 overflow-auto rounded bg-zinc-900 p-2 text-zinc-100">{out[m.id]}</pre>}
            </div>
          ))}
          <div className="flex flex-wrap gap-2 border-t pt-2">
            <input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="name" />
            <input value={f.host} onChange={(e) => setF({ ...f, host: e.target.value })} placeholder="public IP or hostname" />
            <input value={f.user} onChange={(e) => setF({ ...f, user: e.target.value })} placeholder="user" />
            <Act label="Add server" run={() => call("machines", { action: "add", ...f })} after={reload} />
          </div>
        </Box>
      )}
    </div>
  )
}

type Job = { name: string; cron: string; tz: string; enabled: boolean; agent: string; machine: string; cmd: string; secrets?: string[] }

function SchedulesTab() {
  const [r, reload] = useCap<{ jobs: Job[]; clock: { next?: Record<string, string>; error?: string } | null }>("schedules", { action: "list" })
  const [f, setF] = useState({ name: "", cron: "0 8 * * 1-5", tz: "UTC", agent: "scheduler", machine: "", cmd: "" })
  if (!r) return <p>Loading…</p>
  if (!r.ok) return <Reason r={r} />
  const next = r.data.clock?.next ?? {}
  return (
    <Box title="Schedules">
      <p className="text-sm text-zinc-600">New jobs start off. Turning one on runs the command on its machine as the agent you named, under that agent's access.</p>
      {r.data.clock?.error && <p className="text-sm text-amber-800">{r.data.clock.error}</p>}
      {r.data.jobs.map((j) => (
        <div key={j.name} className="flex flex-wrap items-center gap-2 border-t pt-2 text-sm">
          <b>{j.name}</b> <code>{j.cron}</code> {j.tz} · as {j.agent} on {j.machine} · {j.enabled ? `next ${next[j.name] ?? "?"}` : "off"}
          <Act label={j.enabled ? "Turn off" : "Turn on"} run={() => call("schedules", { action: j.enabled ? "disable" : "enable", name: j.name })} after={reload} />
          <Act secondary label="Run now" run={() => call("schedules", { action: "run_now", name: j.name })} />
          <Act secondary label="Delete" run={() => call("schedules", { action: "delete", name: j.name })} after={reload} />
        </div>
      ))}
      <div className="flex flex-wrap gap-2 border-t pt-2">
        {(["name", "cron", "tz", "agent", "machine", "cmd"] as const).map((k) => (
          <input key={k} value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} placeholder={k} />
        ))}
        <Act label="Save" run={() => call("schedules", { action: "set", ...f })} after={reload} />
      </div>
    </Box>
  )
}

function FilesTab() {
  const [r, reload] = useCap<{ path: string; size: number; at: string }[]>("files", { action: "list" })
  const [path, setPath] = useState("")
  const [content, setContent] = useState("")
  return (
    <Box title="Files">
      <Reason r={r} />
      {r?.ok && (
        <ul className="text-sm">
          {r.data.map((x) => (
            <li key={x.path}>
              <button className="secondary" onClick={async () => { const g = await call<{ content: string }>("files", { action: "read", path: x.path }); if (g.ok) { setPath(x.path); setContent(g.data.content) } }}>
                {x.path}
              </button>{" "}
              <span className="text-zinc-500">{x.size} B</span>
            </li>
          ))}
        </ul>
      )}
      <input className="w-full font-mono" value={path} onChange={(e) => setPath(e.target.value)} placeholder="docs/notes.md" />
      <textarea className="h-48 w-full font-mono" value={content} onChange={(e) => setContent(e.target.value)} />
      <Act label="Save" run={() => call("files", { action: "write", path, content })} after={reload} />
    </Box>
  )
}

export default function Settings() {
  const cfg = useUi((s) => s.cfg)
  const setCfg = useUi((s) => s.setCfg)
  const [who, setWho] = useState<Res<{ subject: { user?: string }; tenant: { slug: string; name: string } }> | null>(null)
  useEffect(() => {
    setCfg(tabFromUrl())
    const onPop = () => setCfg(tabFromUrl())
    addEventListener("popstate", onPop)
    void call<{ subject: { user?: string }; tenant: { slug: string; name: string } }>("whoami").then(setWho)
    return () => removeEventListener("popstate", onPop)
  }, [setCfg])
  const open = (t: Tab) => {
    history.pushState(null, "", `/settings/${t}`)
    setCfg(t)
  }
  if (who && !who.ok)
    return (
      <main className="mx-auto max-w-3xl p-10">
        <Reason r={who} />
        {who.status === 401 && <a className="underline" href={`/auth/login?next=${encodeURIComponent(location.href)}`}>Sign in</a>}
      </main>
    )
  const tab = (cfg ?? "access") as Tab
  return (
    <main className="mx-auto max-w-3xl space-y-4 p-6">
      <header className="flex items-baseline justify-between">
        <h1>{who?.ok ? who.data.tenant.name : "…"} · settings</h1>
        <span className="text-sm text-zinc-500">{who?.ok ? who.data.subject.user : ""}</span>
      </header>
      <nav className="flex gap-1 border-b">
        {TABS.map((t) => (
          <a
            key={t}
            href={`/settings/${t}`}
            onClick={(e) => { e.preventDefault(); open(t) }}
            className={`px-3 py-2 text-sm capitalize ${t === tab ? "border-b-2 border-zinc-900 font-semibold" : "text-zinc-500"}`}
          >
            {t}
          </a>
        ))}
      </nav>
      {tab === "access" && <AccessTab />}
      {tab === "vault" && <VaultTab />}
      {tab === "machines" && <MachinesTab />}
      {tab === "schedules" && <SchedulesTab />}
      {tab === "files" && <FilesTab />}
    </main>
  )
}
