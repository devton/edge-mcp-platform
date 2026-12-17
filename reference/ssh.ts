/**
 * SSH from inside a Cloudflare Worker / Durable Object: ssh2 over `connect()` (cloudflare:sockets).
 * Use it to BOOTSTRAP a machine (install the runner) and for the few things needed before the runner exists; after
 * that, every command goes over the runner's outbound WebSocket (machine-do.ts), which is faster and needs no inbound port.
 *
 * Runtime gotcha: ssh2 writes to the socket from process.nextTick, outside the request context, and Workers refuses
 * ("Disallowed operation called within global scope"). So writes go into a queue drained by a loop born inside the
 * request, woken by setTimeout (a timer created there keeps the context).
 * ssh2 has optional native modules (.node): alias them to no-native.js in the bundler (see astro.config / wrangler alias).
 * Requires `compatibility_flags: ["nodejs_compat"]`.
 */
import { connect } from "cloudflare:sockets"
import { Duplex } from "node:stream"
import { Client } from "ssh2"
import { fingerprint } from "./sshkey"

export type SshTarget = { host: string; port: number; user: string; privateKey: string; fingerprints?: string[] }
export type SshResult = { code: number | null; out: string; hostKey: string; ms: number }

function socketStream(host: string, port: number): Duplex {
  const s = connect(`${host}:${port}`)
  const w = s.writable.getWriter()
  const r = s.readable.getReader()
  const q: [Uint8Array | null, (e?: Error | null) => void][] = []
  let closed = false
  const d = new Duplex({
    read() {},
    write(chunk, _e, cb) {
      q.push([chunk, cb])
    },
    final(cb) {
      q.push([null, cb])
    },
    destroy(e, cb) {
      closed = true
      r.cancel().catch(() => null)
      s.close().catch(() => null)
      cb(e)
    },
  })
  ;(async () => {
    while (!closed) {
      if (!q.length) {
        await new Promise((ok) => setTimeout(ok, 4))
        continue
      }
      const [c, cb] = q.shift()!
      try {
        if (c === null) {
          await w.close()
          cb()
          return
        }
        await w.write(new Uint8Array(c))
        cb()
      } catch (e) {
        cb(e as Error)
        return
      }
    }
  })()
  ;(async () => {
    try {
      for (;;) {
        const { value, done } = await r.read()
        if (done) break
        d.push(Buffer.from(value))
      }
      d.push(null)
    } catch (e) {
      if (!closed) d.destroy(e as Error)
    }
  })()
  const sock = d as Duplex & { setNoDelay(): void; setKeepAlive(): void; setTimeout(): void }
  sock.setNoDelay = () => {}
  sock.setKeepAlive = () => {}
  sock.setTimeout = () => {}
  return sock
}

/**
 * Runs one command over SSH and returns stdout+stderr. With `fingerprints`, the host key must match (a provider that
 * publishes its host key); without, the key seen comes back in `hostKey` to be pinned (trust on first use).
 */
export async function sshExec(t: SshTarget, cmd: string, timeoutMs = 120_000): Promise<SshResult> {
  const t0 = Date.now()
  let seen = ""
  const out = await new Promise<{ code: number | null; out: string }>((resolve, reject) => {
    const c = new Client()
    let done = false
    const finish = (f: () => void) => {
      if (done) return
      done = true
      clearTimeout(timer)
      c.end()
      f()
    }
    const timer = setTimeout(() => finish(() => reject(new Error(`SSH: no answer in ${Math.round(timeoutMs / 1000)} s`))), timeoutMs)
    c.on("ready", () => {
      c.exec(cmd, (err, stream) => {
        if (err) return finish(() => reject(err))
        let text = ""
        stream.on("data", (b: Buffer) => (text += b.toString()))
        stream.stderr.on("data", (b: Buffer) => (text += b.toString()))
        stream.on("close", (code: number | null) => finish(() => resolve({ code: code ?? null, out: text })))
      })
    })
    c.on("error", (e) => finish(() => reject(seen && t.fingerprints?.length && !t.fingerprints.includes(seen) ? new Error(`SSH: host key ${seen} is not the pinned one.`) : e)))
    c.connect({
      sock: socketStream(t.host, t.port),
      username: t.user,
      privateKey: t.privateKey,
      readyTimeout: 25_000,
      // checked before the login: a host whose key does not match never gets the command
      hostVerifier: ((key: Buffer, verify: (ok: boolean) => void) => {
        fingerprint(new Uint8Array(key)).then((fp) => {
          seen = fp
          verify(!t.fingerprints?.length || t.fingerprints.includes(fp))
        }, () => verify(false))
      }) as never,
    })
  })
  return { ...out, hostKey: seen, ms: Date.now() - t0 }
}
