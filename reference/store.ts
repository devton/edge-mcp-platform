/**
 * UI state with Zustand (React islands inside Astro pages). One store for what the URL and the windows show; data that
 * comes from the API stays in components (fetch + local state) or a small per-feature store. Keep the store serializable
 * so the address bar can mirror it (e.g. /settings/<tab> <-> cfg) and F5 reopens the same window.
 */
import { create } from "zustand"

type Up<T> = T | ((prev: T) => T)
const next = <T,>(prev: T, v: Up<T>): T => (typeof v === "function" ? (v as (p: T) => T)(prev) : v)

type Ui = {
  /** the settings window: null closed, or its tab; mirrored in the URL as /settings/<tab> */
  cfg: string | null
  /** command palette (cmdk) */
  cmdOpen: boolean
  setCfg: (v: Up<string | null>) => void
  setCmdOpen: (v: Up<boolean>) => void
}

export const useUi = create<Ui>((set) => ({
  cfg: null,
  cmdOpen: false,
  setCfg: (v) => set((s) => ({ cfg: next(s.cfg, v) })),
  setCmdOpen: (v) => set((s) => ({ cmdOpen: next(s.cmdOpen, v) })),
}))

// In a component: const cfg = useUi((s) => s.cfg)   (select one field: re-render only when it changes)
