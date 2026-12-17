// Static Astro build served by the Worker's assets (src/worker.ts). The API and MCP live in the Worker, not in Astro
// routes, so no Astro adapter is needed until a page must render on the server (see docs/architecture.md).
import react from "@astrojs/react"
import tailwindcss from "@tailwindcss/vite"
import { defineConfig } from "astro/config"

export default defineConfig({
  output: "static",
  integrations: [react()],
  trailingSlash: "ignore",
  vite: { plugins: [tailwindcss()] },
})
