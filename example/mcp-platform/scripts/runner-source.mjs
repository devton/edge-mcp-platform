// Generates src/lib/runner-source.ts (export const RUNNER_PY) from runner/runner.py, so the Machines DO can write the
// runner onto a server during bootstrap. A test checks they match: edit runner.py, then run `npm run runner`.
import { readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const py = readFileSync(join(root, "runner/runner.py"), "utf8")
writeFileSync(join(root, "src/lib/runner-source.ts"), `// GENERATED from runner/runner.py by scripts/runner-source.mjs. Do not edit.\nexport const RUNNER_PY = ${JSON.stringify(py)}\n`)
console.log(`src/lib/runner-source.ts: ${py.length} chars`)
