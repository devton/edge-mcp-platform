/** Every capability, in the order the UI shows them. The MCP registers one tool per entry; the API one route. */
import { access } from "./access"
import type { Capability } from "./context"
import { files } from "./files"
import { machines } from "./machines"
import { schedules } from "./schedules"
import { vault } from "./vault"
import { whoami } from "./whoami"

export const CAPABILITIES: Capability[] = [whoami, access, vault, machines, schedules, files] as unknown as Capability[]
export const capabilityByName = (n: string) => CAPABILITIES.find((c) => c.name === n)
