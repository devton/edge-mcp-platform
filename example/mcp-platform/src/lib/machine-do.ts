/**
 * A tenant's machines: one Durable Object per tenant (`env.MACHINES.idFromName(tenant)`).
 *
 * Flow:
 *   1. setup(): generate the tenant's ed25519 key (sshkey.ts). The private key lives ONLY in this DO's storage; the
 *      public line is shown to the owner to append to ~/.ssh/authorized_keys on their server (or passed to a VM
 *      provider's create call).
 *   2. addVm(): validate host/port/user (reject private ranges: no SSRF into your own network), store as `pending`.
 *   3. attach(): ONE SSH session from the Worker (ssh.ts) runs bootstrapScript(): writes runner.py + its config (a wss
 *      URL with this machine's random token) and enables it as a systemd service. Pins the host key on first use.
 *   4. The runner dials OUT to /machine/ws?tenant=..&m=..&t=<token>; the Worker routes it here; we accept it with the
 *      hibernation API, tagged with the machine id. No inbound port stays open on the server after step 3.
 *   5. run(): send {id, cmd, timeout, stdin} on the socket; the result arrives in webSocketMessage and is parked in
 *      storage under r:<id>; run() polls storage (keeps the call in its own context). Secrets go in `stdin` (vault.ts
 *      withEnv), never in `cmd`.
 *   6. remove(): delete the public key line from authorized_keys, stop and delete the service, close the socket.
 * Who may use which machine is the policy (resource kind "tool", id "vm:<id>") checked by the caller before run().
 */
import { DurableObject } from "cloudflare:workers"
import { newKey } from "./sshkey"
import { sshExec } from "./ssh"
import { RUNNER_PY } from "./runner-source" // export const RUNNER_PY = <contents of runner.py>; test that they match

type Machine = { id: string; name: string; host: string; port: number; user: string; fingerprints: string[]; token: string; status: "pending" | "ready" | "error"; note?: string; last_seen?: string; probe?: string }
type State = { tenant: string; public_key: string; machines: Machine[] }
type Env = { CONTROL_HOST: string }

const tok = () => [...crypto.getRandomValues(new Uint8Array(24))].map((b) => b.toString(16).padStart(2, "0")).join("")
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
export const sh = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`

const HOSTNAME = /^(?=.{1,253}$)([a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)*[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/
const PRIVATE = /^(localhost|127\.|10\.|192\.168\.|169\.254\.|0\.)|^172\.(1[6-9]|2\d|3[01])\./

/** Idempotent; uses sudo -n when the SSH user is not root. */
export function bootstrapScript(url: string): string {
  const conf = JSON.stringify({ url })
  return [
    "set -e",
    'S=""; [ "$(id -u)" = 0 ] || S="sudo -n"',
    'U="$(id -un)"; H="$HOME"',
    "command -v python3 >/dev/null || { $S apt-get install -y -q python3 >/dev/null 2>&1 || $S dnf install -y -q python3 >/dev/null 2>&1; }",
    "$S mkdir -p /opt/app-runner /etc/app-runner",
    `printf %s ${sh(RUNNER_PY)} | $S tee /opt/app-runner/runner.py >/dev/null`,
    `printf %s ${sh(conf)} | $S tee /etc/app-runner/runner.json >/dev/null`,
    '$S chown "$U" /etc/app-runner/runner.json && $S chmod 600 /etc/app-runner/runner.json',
    `printf '%s\\n' '[Unit]' 'Description=app runner' 'After=network-online.target' 'Wants=network-online.target' '[Service]' "User=$U" "WorkingDirectory=$H" 'Environment=PYTHONUNBUFFERED=1' 'ExecStart=/usr/bin/env python3 /opt/app-runner/runner.py' 'Restart=always' 'RestartSec=3' '[Install]' 'WantedBy=multi-user.target' | $S tee /etc/systemd/system/app-runner.service >/dev/null`,
    "$S systemctl daemon-reload",
    "$S systemctl enable app-runner >/dev/null 2>&1",
    "$S systemctl restart app-runner",
    "sleep 1; systemctl is-active app-runner",
  ].join("\n")
}

const PROBE = [
  '. /etc/os-release 2>/dev/null; echo "os: ${PRETTY_NAME:-$(uname -s)}"',
  'echo "cpu: $(nproc) x $(uname -m)"',
  "free -m | awk '/Mem:/{print \"memory: \" $2 \" MB\"}'",
  "df -h / | awk 'NR==2{print \"disk: \" $4 \" free of \" $2}'",
  'echo "tools: $(for t in docker git node python3 opa; do command -v $t >/dev/null && printf \"%s \" $t; done)"',
].join("; ")

export class Machines extends DurableObject<Env> {
  private async load() {
    return (await this.ctx.storage.get<State>("state")) ?? null
  }
  private async save(s: State) {
    await this.ctx.storage.put("state", s)
  }
  /** Read-only view for the UI and the MCP tool (no tokens, no private key). */
  async view() {
    const s = await this.load()
    return s ? this.viewOf(s) : null
  }

  private viewOf(s: State) {
    // never return tokens or the private key
    return { public_key: s.public_key, machines: s.machines.map(({ token: _t, ...m }) => ({ ...m, online: this.ctx.getWebSockets(m.id).length > 0 })) }
  }

  async setup(tenant: string) {
    let s = await this.load()
    if (!s) {
      const k = await newKey(`app-${tenant}`)
      await this.ctx.storage.put("private_key", k.privateKey)
      s = { tenant, public_key: k.publicKey, machines: [] }
      await this.save(s)
    }
    return this.viewOf(s)
  }

  async addVm(input: { name: string; host: string; port?: number; user?: string }) {
    const s = await this.load()
    if (!s) throw new Error("call setup first")
    const host = input.host.trim().toLowerCase()
    const port = input.port ?? 22
    const user = input.user ?? "root"
    if (!HOSTNAME.test(host) || PRIVATE.test(host)) throw new Error("use the server's public IP or hostname")
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("bad port")
    if (!/^[a-z_][a-z0-9_-]{0,31}$/.test(user)) throw new Error("bad user")
    if (s.machines.length >= 10) throw new Error("at most 10 machines")
    const id = `vm-${tok().slice(0, 6)}`
    s.machines.push({ id, name: input.name.slice(0, 60), host, port, user, fingerprints: [], token: tok(), status: "pending" })
    await this.save(s)
    return this.viewOf(s)
  }

  /** Named `attach`, not `connect`: `connect` is the Workers socket handler name and an RPC call would land there. */
  async attach(id: string) {
    const s = (await this.load())!
    const m = s.machines.find((x) => x.id === id)
    if (!m) throw new Error("no such machine")
    const url = `wss://${this.env.CONTROL_HOST}/machine/ws?tenant=${encodeURIComponent(s.tenant)}&m=${m.id}&t=${m.token}`
    try {
      const privateKey = (await this.ctx.storage.get<string>("private_key"))!
      const r = await sshExec({ host: m.host, port: m.port, user: m.user, privateKey, fingerprints: m.fingerprints }, bootstrapScript(url), 180_000)
      const ok = r.code === 0 && /active\s*$/.test(r.out.trim())
      Object.assign(m, { fingerprints: m.fingerprints.length ? m.fingerprints : [r.hostKey], status: ok ? "ready" : "error", note: ok ? undefined : r.out.trim().slice(-400) })
      if (ok) {
        // what is this machine? shown in the UI; best effort, the runner may still be dialing in
        const p = await sshExec({ host: m.host, port: m.port, user: m.user, privateKey, fingerprints: m.fingerprints }, PROBE, 30_000).catch(() => null)
        if (p?.code === 0) m.probe = p.out.trim().slice(0, 600)
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      Object.assign(m, { status: "error", note: /authentication/i.test(msg) ? "The server refused the key: add the public key to that user's authorized_keys." : msg.slice(0, 300) })
    }
    await this.save(s)
    return this.viewOf(s)
  }

  /** Runs a command on a connected machine through its runner. Put secrets in `stdin` (vault.ts withEnv). */
  async run(id: string, cmd: string, timeoutS = 120, stdin?: string): Promise<{ code: number; out: string }> {
    const ws = this.ctx.getWebSockets(id)[0]
    if (!ws) throw new Error("machine offline")
    const rid = tok().slice(0, 16)
    ws.send(JSON.stringify({ id: rid, cmd, timeout: timeoutS, ...(stdin ? { stdin } : {}) }))
    const until = Date.now() + (timeoutS + 15) * 1000
    while (Date.now() < until) {
      const got = await this.ctx.storage.get<{ code: number; out: string }>(`r:${rid}`)
      if (got) {
        await this.ctx.storage.delete(`r:${rid}`)
        return got
      }
      await sleep(80)
    }
    throw new Error(`no answer in ${timeoutS} s`)
  }

  async remove(id: string) {
    const s = (await this.load())!
    const m = s.machines.find((x) => x.id === id)
    if (!m) return this.viewOf(s)
    const blob = s.public_key.split(" ")[1]
    await this.run(id, `S=''; [ "$(id -u)" = 0 ] || S='sudo -n'; sed -i '\\|${blob}|d' ~/.ssh/authorized_keys; ($S systemctl disable app-runner; $S rm -f /etc/systemd/system/app-runner.service /etc/app-runner/runner.json /opt/app-runner/runner.py; sleep 1; $S systemctl stop app-runner) >/dev/null 2>&1 &`, 10).catch(() => null)
    for (const ws of this.ctx.getWebSockets(id)) ws.close(1000, "removed")
    s.machines = s.machines.filter((x) => x.id !== id)
    await this.save(s)
    return this.viewOf(s)
  }

  /** The runner dials in here (the Worker forwards /machine/ws). Token check, then hibernatable accept. */
  async fetch(req: Request): Promise<Response> {
    const u = new URL(req.url)
    const s = await this.load()
    const m = s?.machines.find((x) => x.id === u.searchParams.get("m"))
    if (!m || u.searchParams.get("t") !== m.token) return new Response("unknown machine", { status: 403 })
    if (req.headers.get("upgrade")?.toLowerCase() !== "websocket") return new Response("websocket only", { status: 426 })
    for (const old of this.ctx.getWebSockets(m.id)) old.close(1000, "replaced")
    const [client, server] = Object.values(new WebSocketPair())
    this.ctx.acceptWebSocket(server, [m.id])
    return new Response(null, { status: 101, webSocket: client })
  }

  async webSocketMessage(ws: WebSocket, msg: string | ArrayBuffer) {
    let m: { id?: string; code?: number; out?: string; hello?: string; beat?: number }
    try {
      m = JSON.parse(typeof msg === "string" ? msg : new TextDecoder().decode(msg))
    } catch {
      return
    }
    if (m.id) return void (await this.ctx.storage.put(`r:${m.id}`, { code: m.code ?? -1, out: m.out ?? "" }))
    const id = this.ctx.getTags(ws)[0]
    const s = await this.load()
    const cur = s?.machines.find((x) => x.id === id)
    if (!s || !cur) return
    cur.last_seen = new Date().toISOString()
    if (m.hello) Object.assign(cur, { status: "ready", note: undefined })
    await this.save(s)
  }

  async webSocketClose(ws: WebSocket) {
    ws.close()
  }
}
