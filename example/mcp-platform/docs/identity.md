# Sign-in

The platform keeps WHO apart from WHAT: identity only names the person; the policy decides.

## Production: Cloudflare Access

1. In Zero Trust, create a self-hosted Access application for `https://<domain>/auth/login` only (not the whole
   domain: the MCP token endpoints and the runner socket must stay reachable by machines).
2. Pick the login methods (Google, GitHub, one-time PIN by email...).
3. Set `ACCESS_TEAM_DOMAIN` (`<team>.cloudflareaccess.com`) and `ACCESS_AUD` (the application's AUD tag) in
   `wrangler.jsonc` vars.
4. `/auth/login` verifies `Cf-Access-Jwt-Assertion` (RS256, team certs, audience, issuer, expiry) and sets the session
   cookie for the apex and its subdomains, so `mcp.<domain>/authorize` and `<tenant>.<domain>` see it.

## Development

`DEV_LOGIN=1` in `.dev.vars` shows a form where any email signs in. Never set it in production.

## Who may create a tenant

The policy's `signup` rule: the person must be invited (`invite:<email>` in KV, e.g.
`wrangler kv key put --binding KV invite:ana@example.com 1`) or `OPEN_SIGNUP=1`.
