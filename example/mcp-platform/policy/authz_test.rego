# opa test reference/   (keep one test per rule; the build fails when a test fails)
package app.authz_test

import rego.v1

import data.app.authz

t := {
	"owner": "OwnerA",
	"members": ["memberB", "memberC"],
	"grants": {"memberc": {"files": ["docs/"], "tools": ["crm"], "mcp": false}},
	"agents": {"journal": {"can": [
		{"kind": "secret", "id": "SMTP_PASSWORD", "actions": ["use"]},
		{"kind": "tool", "id": "crm", "actions": ["use"]},
	]}},
}

ask(user, action, kind, id) := {"subject": {"user": user}, "action": action, "resource": {"kind": kind, "tenant": "acme", "id": id}, "tenant": t}

bot(role, tenant, action, kind, id) := {"subject": {"agent": role, "tenant": tenant}, "action": action, "resource": {"kind": kind, "tenant": "acme", "id": id}, "tenant": t}

test_owner_case_insensitive if authz.allow with input as ask("ownera", "write", "settings", null)

test_signed_out_401 if {
	d := authz.decision with input as ask(null, "read", "tenant", null)
	d.status == 401
}

test_stranger_403 if {
	d := authz.decision with input as ask("eve", "read", "tenant", null)
	not d.allow
	d.status == 403
}

test_member_reads_not_writes_settings if {
	authz.allow with input as ask("memberb", "read", "settings", null)
	not authz.allow with input as ask("memberb", "write", "settings", null)
}

test_member_writes_granted_folder_only if {
	authz.allow with input as ask("memberc", "write", "file", "docs/a.md")
	not authz.allow with input as ask("memberc", "write", "file", "agents/x/a.md")
	not authz.allow with input as ask("memberb", "write", "file", "docs/a.md")
}

test_member_tool_and_mcp_limits if {
	authz.allow with input as ask("memberb", "use", "tool", "anything")
	authz.allow with input as ask("memberc", "use", "tool", "crm")
	not authz.allow with input as ask("memberc", "use", "tool", "billing")
	authz.allow with input as ask("memberb", "use", "mcp", null)
	not authz.allow with input as ask("memberc", "use", "mcp", null)
}

test_nobody_reads_a_secret if {
	not authz.allow with input as ask("ownera", "read", "secret", "SMTP_PASSWORD")
	not authz.allow with input as bot("journal", "acme", "read", "secret", "SMTP_PASSWORD")
}

test_owner_writes_and_uses_secrets if {
	authz.allow with input as ask("ownera", "write", "secret", "X_KEY")
	authz.allow with input as ask("ownera", "use", "secret", "X_KEY")
	not authz.allow with input as ask("memberb", "use", "secret", "X_KEY")
}

test_agent_uses_only_granted_secret if {
	authz.allow with input as bot("journal", "acme", "use", "secret", "SMTP_PASSWORD")
	not authz.allow with input as bot("journal", "acme", "use", "secret", "OTHER_KEY")
	not authz.allow with input as bot("sales", "acme", "use", "secret", "SMTP_PASSWORD")
}

test_agent_stays_in_its_tenant if {
	not authz.allow with input as bot("journal", "other", "use", "tool", "crm")
	d := authz.decision with input as bot("journal", "other", "use", "tool", "crm")
	d.status == 403
}

test_agent_writes_own_folder if {
	authz.allow with input as bot("journal", "acme", "write", "file", "agents/journal/2026-01-01.md")
	not authz.allow with input as bot("journal", "acme", "write", "file", "agents/sales/x.md")
}

test_agent_never_touches_settings if not authz.allow with input as bot("journal", "acme", "write", "settings", null)

test_invited_signup if {
	authz.allow with input as {"subject": {"user": "new", "invited": true}, "action": "write", "resource": {"kind": "signup"}}
	not authz.allow with input as {"subject": {"user": "new", "invited": false}, "action": "write", "resource": {"kind": "signup"}}
}

test_agent_uses_mcp_and_reads_tenant_only_in_its_tenant if {
	authz.allow with input as bot("journal", "acme", "use", "mcp", null)
	authz.allow with input as bot("journal", "acme", "read", "tenant", null)
	not authz.allow with input as bot("journal", "other", "use", "mcp", null)
	not authz.allow with input as bot("journal", "acme", "write", "tenant", null)
}

test_agent_uses_only_granted_machine if {
	authz.allow with input as bot("journal", "acme", "use", "tool", "crm")
	not authz.allow with input as bot("journal", "acme", "use", "tool", "vm:vm-abc123")
}
