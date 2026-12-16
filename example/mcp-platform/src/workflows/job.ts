/**
 * A durable job (Cloudflare Workflows) started by the tenant's Clock DO. Each `step.do` is checkpointed: if the isolate
 * dies, the instance resumes after the last finished step. Steps are idempotent and return JSON-serializable values.
 *
 * The job runs its schedule's `cmd` on its machine AS AN AGENT SUBJECT ({ agent, tenant }), through the same
 * runOn() the `machines` tool uses: the policy decides, secrets go on stdin, output is scrubbed. The result is kept
 * in R2 (when bound) under t/<tenant>/agents/<agent>/runs/<job>/<instance>.json.
 */
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers"
import { runOn } from "../core/machines"
import { schedulesOf } from "../core/schedules"
import type { Env } from "../lib/env"
import { POLICY } from "../lib/policy"
import { tenantOf } from "../lib/tenant"

type Params = { tenant: string; job: string; at: string; by: "clock" | "manual" }

const RETRY = { retries: { limit: 3, delay: "20 seconds" as const, backoff: "exponential" as const }, timeout: "2 minutes" as const }

export class Job extends WorkflowEntrypoint<Env, Params> {
  async run(event: WorkflowEvent<Params>, step: WorkflowStep) {
    const { tenant, job } = event.payload
    const env: Env = { ...this.env, POLICY }
    try {
      // 1. a cheap gate first: is the job still there and enabled (or forced)?
      const s = await step.do("gate", RETRY, async () => {
        const j = (await schedulesOf(env, tenant)).find((x) => x.name === job)
        return j && (j.enabled || event.payload.by === "manual") ? j : null
      })
      if (!s) return
      // 2. the expensive part, with its own timeout and fewer retries (a command may not be safe to repeat)
      const result = await step.do("run", { retries: { limit: 0, delay: "1 minute" }, timeout: `${s.timeout_min + 1} minutes` as `${number} minutes` }, async () => {
        const t = await tenantOf(env.KV, tenant)
        if (!t) return { ok: false, reason: "tenant gone" }
        const r = await runOn(env, { subject: { agent: s.agent, tenant }, tenant: t }, s.machine, s.cmd, s.secrets ?? [], s.timeout_min * 60)
        return r.ok ? { ok: true, code: r.data.code, out: r.data.out.slice(-20_000) } : { ok: false, reason: r.reason }
      })
      await step.do("keep", RETRY, async () => {
        await env.FILES?.put(`t/${tenant}/agents/${s.agent}/runs/${job}/${event.instanceId}.json`, JSON.stringify({ ...event.payload, ...result }, null, 2))
        return true
      })
    } finally {
      // always tell the clock, so the job is no longer "running"
      await step.do("report", RETRY, async () => {
        await env.CLOCK.get(env.CLOCK.idFromName(tenant)).ran(job, event.instanceId)
        return true
      })
    }
  }
}
