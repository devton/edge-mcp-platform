# Access policy for a multi-tenant edge platform (Open Policy Agent).
# Compiled to Wasm at build time (policy-build.mjs) and evaluated inside the Worker (policy-engine.ts).
# Every access check of the app, the proxy and the MCP server asks this one entry point: data.app.authz.decision.
#
# input:
#   subject:  a person  { user: "<stable id: wallet, email, OIDC sub>" | null, invited: bool }
#             or an agent { agent: "<role id>", tenant: "<tenant slug>" }   (internal agents are first-class subjects)
#   action:   "read" | "write" | "use"
#   resource: { kind, tenant?, id? }
#             kind: tenant | tool | mcp | settings | members | file | secret | signup
#             file: id is a path ("skills/x/SKILL.md"); secret: id is the variable name ("STRIPE_API_KEY")
#   tenant:   { owner, members: [..], grants?: { "<user>": { files?: ["dir/"], tools?: ["x"], mcp?: false } },
#               agents?: { "<role>": { can: [{ kind, id?, paths?, actions }] } } }
#             grants/agents come from the tenant's policy package (KV `policy:<tenant>`), edited by the owner.
#
# decision: { allow: true } | { allow: false, status: 401 | 403, reason: "text a person can act on" }
package app.authz

import rego.v1

default allow := false

signed_in if {
	is_string(input.subject.user)
	input.subject.user != ""
}

# an agent is authenticated by its token even when it asks about another tenant (then it is a 403, not a 401)
signed_in if {
	is_string(input.subject.agent)
	input.subject.agent != ""
}

# an agent acts only inside its own tenant
agent if {
	is_string(input.subject.agent)
	input.subject.agent != ""
	input.subject.tenant == input.resource.tenant
}

user := lower(input.subject.user) if signed_in

owner if user == lower(input.tenant.owner)

member if {
	some m in input.tenant.members
	lower(m) == user
}

has_access if owner

has_access if member

grant := g if {
	some k, g in input.tenant.grants
	lower(k) == user
}

# --- shared things: anyone with access reads/uses, unless the owner narrowed a member
allow if {
	input.resource.kind in {"tenant", "tool", "mcp"}
	input.action in {"read", "use"}
	owner
}

allow if {
	input.resource.kind == "tenant"
	input.action == "read"
	member
}

allow if {
	input.resource.kind == "tool"
	input.action == "use"
	member
	tool_ok
}

allow if {
	input.resource.kind == "mcp"
	input.action == "use"
	member
	not grant.mcp == false
}

tool_ok if not grant.tools

tool_ok if "*" in grant.tools

tool_ok if input.resource.id in grant.tools

# --- settings: members read, only the owner writes (and only the owner adds members)
allow if {
	input.resource.kind == "settings"
	input.action == "read"
	has_access
}

allow if {
	input.resource.kind in {"settings", "members"}
	input.action == "write"
	owner
}

# --- files: access reads; owner writes all; a member writes only granted folders
allow if {
	input.resource.kind == "file"
	input.action == "read"
	has_access
}

allow if {
	input.resource.kind == "file"
	input.action == "write"
	owner
}

allow if {
	input.resource.kind == "file"
	input.action == "write"
	member
	some p in grant.files
	path_in(p)
}

# --- agents: reach the MCP and see their own tenant (an agent token exists only because the owner minted it)
allow if {
	agent
	input.resource.kind == "mcp"
	input.action == "use"
}

allow if {
	agent
	input.resource.kind == "tenant"
	input.action == "read"
}

# --- agents: read files of their tenant, always write their own folder, everything else only what the package lists
allow if {
	agent
	input.resource.kind == "file"
	input.action == "read"
}

allow if {
	agent
	input.resource.kind == "file"
	input.action == "write"
	startswith(input.resource.id, concat("", ["agents/", input.subject.agent, "/"]))
}

allow if {
	agent
	not input.resource.kind in {"settings", "members", "secret"}
	some rule in input.tenant.agents[input.subject.agent].can
	rule.kind == input.resource.kind
	rule_target(rule)
	input.action in rule.actions
}

# --- secrets: nobody ever reads a value; owner writes and uses; an agent uses only what its rule names
allow if {
	input.resource.kind == "secret"
	input.action in {"write", "use"}
	owner
}

allow if {
	agent
	input.resource.kind == "secret"
	input.action == "use"
	some rule in input.tenant.agents[input.subject.agent].can
	rule.kind == "secret"
	rule_target(rule)
	"use" in rule.actions
}

# --- outside a tenant: sign-up flows for invited users
allow if {
	input.resource.kind == "signup"
	input.subject.invited == true
}

rule_target(rule) if {
	not rule.id
	not rule.paths
}

rule_target(rule) if rule.id == input.resource.id

rule_target(rule) if {
	some p in rule.paths
	path_in(p)
}

path_in(p) if p == "*"

path_in(p) if {
	is_string(input.resource.id)
	endswith(p, "/")
	startswith(input.resource.id, p)
}

path_in(p) if p == input.resource.id

status := 401 if not signed_in

else := 403

reason := "Sign in first." if not signed_in

else := "A secret's value is never shown; it is only used server-side." if {
	input.resource.kind == "secret"
	input.action == "read"
}

else := "Only the owner manages secrets." if {
	input.resource.kind == "secret"
	has_access
}

else := "This agent may not use this secret. The owner grants it in settings." if {
	is_string(input.subject.agent)
	input.resource.kind == "secret"
}

else := "Only the owner can change this." if {
	input.resource.kind in {"settings", "members"}
	input.action == "write"
	has_access
}

else := "You may not write in this folder. The owner grants folders in settings." if {
	input.resource.kind == "file"
	input.action == "write"
	has_access
}

else := "This agent is not allowed to do that." if is_string(input.subject.agent)

else := "You do not have access to this tenant."

decision := {"allow": true} if allow

decision := {"allow": false, "status": status, "reason": reason} if not allow
