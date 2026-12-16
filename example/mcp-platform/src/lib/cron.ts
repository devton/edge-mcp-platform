/**
 * nextAt(expr, tz, from): the next minute after `from` that matches a 5-field cron ("m h dom mon dow") in time zone
 * `tz`, or null within a year. Supports *, lists, ranges and steps (star/15, 1-5, 1,3). dow 0 or 7 = Sunday. Like
 * cron, when both dom and dow are restricted a day matches either. No dependencies; pure and testable.
 */
type Field = Set<number>

function field(src: string, min: number, max: number): Field | null {
  const out = new Set<number>()
  for (const part of src.split(",")) {
    const m = /^(\*|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/.exec(part)
    if (!m) return null
    const step = m[4] ? Number(m[4]) : 1
    const lo = m[1] === "*" ? min : Number(m[2])
    const hi = m[1] === "*" ? max : m[3] ? Number(m[3]) : m[4] ? max : lo
    if (step < 1 || lo < min || hi > max || lo > hi) return null
    for (let v = lo; v <= hi; v += step) out.add(v)
  }
  return out
}

export type Cron = { min: Field; hour: Field; dom: Field; mon: Field; dow: Field; domAny: boolean; dowAny: boolean }

export function parseCron(expr: string): Cron | null {
  const f = expr.trim().split(/\s+/)
  if (f.length !== 5) return null
  const [min, hour, dom, mon, dow] = [field(f[0], 0, 59), field(f[1], 0, 23), field(f[2], 1, 31), field(f[3], 1, 12), field(f[4], 0, 7)]
  if (!min || !hour || !dom || !mon || !dow) return null
  if (dow.has(7)) dow.add(0)
  return { min, hour, dom, mon, dow, domAny: f[2] === "*", dowAny: f[4] === "*" }
}

const fmts = new Map<string, Intl.DateTimeFormat>()
function partsIn(tz: string, d: Date) {
  let f = fmts.get(tz)
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", weekday: "short" })
    fmts.set(tz, f)
  }
  const p: Record<string, string> = {}
  for (const x of f.formatToParts(d)) p[x.type] = x.value
  const dow = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(p.weekday)
  return { mon: Number(p.month), dom: Number(p.day), hour: Number(p.hour), min: Number(p.minute), dow }
}

export function nextAt(expr: string, tz: string, from: Date): Date | null {
  const c = parseCron(expr)
  if (!c) return null
  try {
    partsIn(tz, from)
  } catch {
    return null
  }
  let t = Math.floor(from.getTime() / 60_000) * 60_000 + 60_000
  const end = from.getTime() + 366 * 86_400_000
  while (t <= end) {
    const p = partsIn(tz, new Date(t))
    const dayOk = c.domAny && c.dowAny ? true : c.domAny ? c.dow.has(p.dow) : c.dowAny ? c.dom.has(p.dom) : c.dom.has(p.dom) || c.dow.has(p.dow)
    if (!c.mon.has(p.mon) || !dayOk) {
      t += ((23 - p.hour) * 60 + (60 - p.min)) * 60_000 // jump to the next local midnight
      continue
    }
    if (!c.hour.has(p.hour)) {
      t += (60 - p.min) * 60_000
      continue
    }
    if (!c.min.has(p.min)) {
      t += 60_000
      continue
    }
    return new Date(t)
  }
  return null
}
