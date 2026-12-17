/** The isolate-wide policy engine: compiled once from policy/authz.wasm, shared by the Worker, DOs and Workflows. */
// @ts-expect-error wasm module import (wrangler bundles it as a WebAssembly.Module)
import authzWasm from "../../policy/authz.wasm"
import { policyOf } from "./policy-engine"

export const POLICY = policyOf(authzWasm as WebAssembly.Module)
