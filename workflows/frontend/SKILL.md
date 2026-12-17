## edge-mcp-platform.workflow.frontend

### Goal

Build the product's UI with Astro (static pages and routes), React islands, and Zustand state. Serve it from the same Worker as the
API and the MCP, so every screen and its MCP tool share one policy layer.

### Scope

- Applies to: the Astro project, the Cloudflare adapter, React islands, the Zustand store, URL-addressable windows, and
  bilingual UI text.
- Does not cover: visual design systems (see `ui-ux-pro-max`).

### Triggers

- "Astro + React + Zustand", "frontend for the platform", "settings screens", "command palette"

### Inputs

- The screens, the languages, and the login method

### Invariants

- `output: 'static'` with `@astrojs/cloudflare`. Dynamic routes (`src/pages/api/**`) run in the Worker. Turn Astro sessions
  off (`session: false`) when you have your own sealed cookie, so the adapter does not add a session KV.
- Astro 6+ no longer hands the Worker env to pages. Pass it on the execution context from the Worker entry and read it
  in a single `envOf(locals)` helper.
- When ssh2 is in the bundle, add a Vite alias that sends `build/Release/*.node` and `cpu-features` to `no-native.js`.
- Zustand holds UI state only: which window or tab is open, the palette, and selection. Select single fields
  (`useUi(s => s.cfg)`). Server data comes from the API, which already applies the policy.
- Every window or tab has its own URL (`/settings/<tab>`, `/tool/<name>`), so a refresh reopens it and links can point to it.
- Every screen action calls an API route that asks `authorize()`. Ship the matching MCP tool in the same change.
- UI copy can be multilingual. Code, file contents the agents read, and tool names stay in one language (English).
- No vendor names in user-facing text when the vendor is an implementation detail. Say "master key", not the
  product name.

### Procedure

1. `npm create astro@latest`, then `npx astro add react cloudflare`, then add `zustand` and Tailwind (`@tailwindcss/vite`). Copy
   [../reference/store.ts](../../reference/store.ts).
2. Configure `astro.config.mjs`:

   ```js
   export default defineConfig({
     output: 'static',
     adapter: cloudflare({ imageService: 'passthrough' }),
     integrations: [react()],
     session: false,
     vite: {
       plugins: [tailwindcss()],
       resolve: { alias: [
         { find: /^.*\/build\/Release\/(sshcrypto|cpufeatures)\.node$/, replacement: noNative },
         { find: /^cpu-features$/, replacement: noNative },
       ] },
       define: { __dirname: '"/"' },
     },
   })
   ```

3. Point `wrangler.jsonc` `main` at your Worker entry, which calls the adapter's `handle` ([../reference/worker.js](../../reference/worker.js)),
   with `assets.directory: ./dist`.
4. Build settings as tabs of one window. Each tab reads its API route, and the route returns the policy's `reason` on 403 so
   the UI can show it.
5. Add a command palette (`cmdk`) over policy-filtered search results.
6. Preview UI changes as an interactive page the owner can click (built bundle plus mock data), not as static screenshots.

### Outputs

- The Astro app, the store, the settings windows with their URLs, and a preview build for review.

### Review gate

- [ ] `astro build` and `wrangler deploy --dry-run` pass.
- [ ] Refreshing on `/settings/<tab>` reopens the same tab.
- [ ] A denied action shows the policy's reason, not a generic error.
- [ ] Each new screen action has its MCP tool, or the PR says why not.

### References

- Parent: [../SKILL.md](../../SKILL.md). Design: the workflow-blueprint `ui-ux-pro-max` workflow
