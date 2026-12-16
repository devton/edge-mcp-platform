/**
 * Schedules: KV `schedules:<tenant>` is the source of truth; the tenant's Clock DO keeps a copy and one alarm.
 * A job runs `cmd` on a machine as an AGENT subject (`agent`), so the same policy decides what the schedule may do.
 * New jobs are saved disabled: turning one on is the owner's explicit step (parent invariant 8).
 */
import { z } from "zod"
import type { ClockJob, Env } from "../lib/env"
import { nextAt } from "../lib/cron"
import { capability, can, denied, no, ok } from "./context"

export type Schedule = ClockJob & { agent: string; machine: string; cmd: string; secrets?: string[] }

export async function schedulesOf(env: Env, tenant: string): Promise<Schedule[]> {
  return JSON.parse((await env.KV.get(`schedules:${tenant}`)) || "[]")
}
const clock = (env: Env, t: string) => env.CLOCK.get(env.CLOCK.idFromName(t))

export const schedules = capability({
  name: "schedules",
  description:
    "Recurring jobs of this tenant. action=list shows jobs and next run times; set creates or updates one (name, cron " +
    "'m h dom mon dow', tz, agent role it runs as, machine id, cmd, secret names); new jobs start disabled and enable " +
    "turns one on (owner); disable, delete, run_now.",
  input: {
    action: z.enum(["list", "set", "enable", "disable", "delete", "run_now"]),
    name: z.string().optional(),
    cron: z.string().optional(),
    tz: z.string().optional(),
    agent: z.string().optional(),
    machine: z.string().optional(),
    cmd: z.string().optional(),
    secrets: z.array(z.string()).optional(),
    timeout_min: z.number().int().optional(),
  },
  async run(env, c, i) {
    const t = c.tenant.slug
    if (i.action === "list") {
      const d = await can(env, c, "read", "settings")
      if (!d.allow) return denied(d)
      return ok({ jobs: await schedulesOf(env, t), clock: await clock(env, t).state() })
    }
    const d = await can(env, c, "write", "settings")
    if (!d.allow) return denied(d)
    if (!i.name || !/^[a-z][a-z0-9-]{1,39}$/.test(i.name)) return no("name: lowercase, digits, dashes")
    let jobs = await schedulesOf(env, t)
    const cur = jobs.find((j) => j.name === i.name)
    try {
      if (i.action === "run_now") {
        if (!cur) return no("no such job")
        return ok({ instance: await clock(env, t).runNow(i.name) })
      }
      if (i.action === "set") {
        const tz = i.tz ?? cur?.tz ?? "UTC"
        const cron = i.cron ?? cur?.cron
        if (!cron || !nextAt(cron, tz, new Date())) return no("cron: five fields 'm h dom mon dow' with a next time in the coming year")
        const j: Schedule = {
          name: i.name,
          cron,
          tz,
          enabled: cur?.enabled ?? false,
          timeout_min: Math.min(Math.max(i.timeout_min ?? cur?.timeout_min ?? 15, 1), 60),
          agent: i.agent ?? cur?.agent ?? "scheduler",
          machine: i.machine ?? cur?.machine ?? "",
          cmd: i.cmd ?? cur?.cmd ?? "",
          secrets: i.secrets ?? cur?.secrets ?? [],
        }
        if (!j.machine || !j.cmd) return no("machine and cmd required")
        jobs = [...jobs.filter((x) => x.name !== i.name), j]
      } else if (!cur) return no("no such job")
      else if (i.action === "delete") jobs = jobs.filter((x) => x.name !== i.name)
      else cur.enabled = i.action === "enable"
      await env.KV.put(`schedules:${t}`, JSON.stringify(jobs))
      await clock(env, t).sync(t, jobs)
      return ok({ jobs })
    } catch (e) {
      return no(e instanceof Error ? e.message : String(e))
    }
  },
})
