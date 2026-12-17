import { capability, can, denied, ok } from "./context"

export const whoami = capability({
  name: "whoami",
  description: "Who you are in this tenant (person or agent), the tenant, and what you may do at a glance.",
  input: {},
  async run(env, c) {
    const d = await can(env, c, "read", "tenant")
    if (!d.allow) return denied(d)
    const checks = {
      write_settings: (await can(env, c, "write", "settings")).allow,
      manage_members: (await can(env, c, "write", "members")).allow,
      use_mcp: (await can(env, c, "use", "mcp")).allow,
    }
    return ok({ subject: c.subject, tenant: { slug: c.tenant.slug, name: c.tenant.name, owner: c.tenant.owner, members: c.tenant.members }, can: checks })
  },
})
