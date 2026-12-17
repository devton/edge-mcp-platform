/**
 * A TEMPORARY SSH bridge: lets an agent whose sandbox cannot open TCP 22 run commands on a Linux server through a
 * Worker (the Worker can, via cloudflare:sockets). The operator's own computer can be offline.
 *
 *   POST https://<bridge>.workers.dev/  Authorization: Bearer <TOKEN>  {"cmd": "uptime", "timeout": 60}
 *   -> {"code": 0, "out": "...", "hostKey": "SHA256:...", "ms": 812}
 *
 * Secrets (never in code or vars): HOST, KEY (the bridge's OWN ed25519 private key; its public line goes in the
 * server's authorized_keys with a recognizable comment), TOKEN (random 32+ bytes), optional FINGERPRINT (pin the host
 * key after the first call), optional USER (default root), PORT (default 22).
 * Hardening sequence once the key works: disable password login on the server (PasswordAuthentication no,
 * KbdInteractiveAuthentication no, PermitRootLogin prohibit-password, with a backup of sshd_config.d), delete any
 * password secret from the Worker, and DELETE THE WORKER when the job is done (`wrangler delete`).
 * Same ssh.ts as the product code; same bundler alias for ssh2's native modules.
 */
import { sshExec } from "../../src/lib/ssh"

type Env = { HOST: string; KEY: string; TOKEN: string; USER?: string; PORT?: string; FINGERPRINT?: string }

const eq = (a: string, b: string) => {
  // constant-time compare
  if (a.length !== b.length) return false
  let d = 0
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return d === 0
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    if (req.method !== "POST") return new Response("POST only", { status: 405 })
    if (!env.TOKEN || !eq(req.headers.get("authorization") ?? "", `Bearer ${env.TOKEN}`)) return new Response("unauthorized", { status: 401 })
    const { cmd, timeout } = (await req.json().catch(() => ({}))) as { cmd?: string; timeout?: number }
    if (!cmd) return Response.json({ error: "cmd required" }, { status: 400 })
    try {
      const r = await sshExec(
        { host: env.HOST, port: Number(env.PORT || 22), user: env.USER || "root", privateKey: env.KEY, fingerprints: env.FINGERPRINT ? [env.FINGERPRINT] : [] },
        cmd,
        Math.min(Number(timeout) || 60, 600) * 1000,
      )
      return Response.json(r)
    } catch (e) {
      return Response.json({ error: e instanceof Error ? e.message : String(e) }, { status: 502 })
    }
  },
}
