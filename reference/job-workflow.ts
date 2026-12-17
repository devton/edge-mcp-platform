/**
 * A durable job (Cloudflare Workflows) started by the Clock DO. Each `step.do` is checkpointed: if the isolate dies,
 * the instance resumes after the last finished step. Steps must be idempotent and return JSON-serializable values.
 * Waiting uses `step.sleep` (costs nothing while asleep), never a busy loop.
 */
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers"

type Params = { tenant: string; job: string; at: string; by: "clock" | "manual" }
type Env = { CLOCK: DurableObjectNamespace & { get(id: DurableObjectId): { ran(job: string, id: string): Promise<void> } } }

const RETRY = { retries: { limit: 3, delay: "20 seconds", backoff: "exponential" as const }, timeout: "2 minutes" }

export class Job extends WorkflowEntrypoint<Env, Params> {
  async run(event: WorkflowEvent<Params>, step: WorkflowStep) {
    const { tenant, job } = event.payload
    try {
      // 1. a cheap gate first (is there work?): pay for the expensive step only when needed
      const work = await step.do("gate", RETRY, async () => ({ needed: true }))
      if (!work.needed) return
      // 2. wait for a dependency without holding anything
      await step.sleep("let the machine wake", "30 seconds")
      // 3. the expensive part, with its own timeout and fewer retries
      await step.do("run", { retries: { limit: 1, delay: "1 minute" }, timeout: "15 minutes" }, async () => {
        /* call the tenant machine (Machines DO run()), a model, an API... */
        return { ok: true }
      })
    } finally {
      // always tell the clock, so the job is no longer "running"
      await step.do("report", RETRY, async () => {
        await this.env.CLOCK.get(this.env.CLOCK.idFromName(tenant)).ran(job, event.instanceId)
        return true
      })
    }
  }
}
