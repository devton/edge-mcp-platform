/**
 * A per-tenant clock: one Durable Object per tenant (`env.CLOCK.idFromName(tenant)`) that keeps the tenant's schedules,
 * knows the next time of each, and sleeps until the earliest with ONE alarm. When it wakes it starts one Workflow
 * instance per due job and plans the next times.
 *
 * Patterns shown here:
 * - one alarm per object: always set it to the MIN of the next times (setAlarm replaces the previous one);
 * - idempotent starts: the Workflow instance id is `<tenant>--<job>--<YYYYMMDDhhmm>`, so a repeated alarm or a retry
 *   never opens the same run twice ("already exists" is success);
 * - one run at a time per job: `running[job]` is set on start and cleared when the Workflow calls back `ran()`;
 *   a stale entry older than the job's timeout no longer blocks;
 * - a cron safety net (Worker `scheduled`) calls `tick()` hourly: re-arm a missing alarm, resync stale state.
 * The source of truth for schedules lives elsewhere (files, DB); this object holds a cached copy refreshed by sync().
 */
import { DurableObject } from "cloudflare:workers"
import { nextAt } from "./cron" // your cron helper: next Date after `from` for (expr, tz), or null

type Job = { name: string; cron: string; tz: string; enabled: boolean; timeout_min: number }
type Run = { id: string; at: string }
type State = { tenant: string; jobs: Job[]; next: Record<string, string>; running: Record<string, Run>; synced_at: string | null; error?: string }
type Env = { JOB: { create(o: { id?: string; params: unknown }): Promise<{ id: string }> } }

const stamp = (d: Date) => d.toISOString().slice(0, 16).replace(/[-:T]/g, "")
const RESYNC_MS = 6 * 3600_000

export class Clock extends DurableObject<Env> {
  private async load() {
    return (await this.ctx.storage.get<State>("state")) ?? null
  }

  /** Save and re-arm: the alarm is always the earliest next time, or none. */
  private async save(s: State) {
    await this.ctx.storage.put("state", s)
    const times = Object.values(s.next).map(Date.parse).filter((x) => x > 0)
    if (times.length) await this.ctx.storage.setAlarm(Math.min(...times))
    else await this.ctx.storage.deleteAlarm()
  }

  private plan(s: State, from = new Date()) {
    s.next = {}
    for (const j of s.jobs) {
      const n = j.enabled ? nextAt(j.cron, j.tz, from) : null
      if (n) s.next[j.name] = n.toISOString()
    }
  }

  /** Called whenever schedules change (and by tick when stale). */
  async sync(tenant: string, jobs: Job[]) {
    const prev = await this.load()
    const s: State = { tenant, jobs, next: {}, running: prev?.running ?? {}, synced_at: new Date().toISOString() }
    this.plan(s)
    await this.save(s)
    return s
  }

  async state() {
    return this.load()
  }

  /** Hourly safety net from the Worker's cron trigger. */
  async tick(reload: () => Promise<Job[]>) {
    const s = await this.load()
    if (!s) return
    if (!s.synced_at || Date.now() - Date.parse(s.synced_at) > RESYNC_MS) return void (await this.sync(s.tenant, await reload()))
    if (Object.keys(s.next).length && !(await this.ctx.storage.getAlarm())) await this.save(s)
  }

  /** "Run now": outside the schedule, same idempotent id scheme (suffix m). */
  async runNow(job: string) {
    const s = await this.load()
    if (!s?.jobs.some((j) => j.name === job)) throw new Error("no such job")
    const now = new Date()
    const id = `${s.tenant}--${job}--${stamp(now)}m`
    await this.env.JOB.create({ id, params: { tenant: s.tenant, job, at: now.toISOString(), by: "manual" } }).catch((e) => {
      if (!String(e).includes("already")) throw e
    })
    s.running[job] = { id, at: now.toISOString() }
    await this.ctx.storage.put("state", s)
    return id
  }

  /** The Workflow's last step calls this (RPC on the same DO). */
  async ran(job: string, id: string) {
    const s = await this.load()
    if (s?.running[job]?.id !== id) return
    delete s.running[job]
    await this.ctx.storage.put("state", s)
  }

  async alarm() {
    const s = await this.load()
    if (!s) return
    const now = Date.now()
    for (const j of s.jobs) {
      const at = s.next[j.name]
      if (!j.enabled || !at || Date.parse(at) > now + 1000) continue
      const cur = s.running[j.name]
      if (cur && now - Date.parse(cur.at) < (j.timeout_min + 5) * 60_000) continue // still running: skip this turn
      const id = `${s.tenant}--${j.name}--${stamp(new Date(at))}`
      const made = await this.env.JOB.create({ id, params: { tenant: s.tenant, job: j.name, at, by: "clock" } }).then(
        () => true,
        (e) => {
          if (!String(e).includes("already")) s.error = `${j.name}: ${e instanceof Error ? e.message : String(e)}`
          return false
        },
      )
      if (made) s.running[j.name] = { id, at }
    }
    this.plan(s, new Date(now))
    await this.save(s) // throwing here would make the runtime retry the alarm; we prefer re-planning
  }
}
