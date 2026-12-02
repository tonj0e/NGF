// Live tracking extras (Android app v1.7, 2026-12-02): positions the phone saved while it had no signal, the phone's battery
// and battery saver, and why the last gap in tracking happened. Pure rules only (no database), unit tested in
// tests/unit/trackingTrail.test.ts. Used by app/api/agent/location/route.ts and the staff Routes page.

export type TrailPoint = { at: number; lat: number; lng: number; acc: number | null; speed: number | null }
export type GapReason = 'network' | 'battery_saver' | 'phone_paused'
export type Gap = { reason: GapReason; from: number; to: number }
export type DeviceStatus = { battery: number | null; powerSave: boolean | null; gap: Gap | null; appVersion: string | null }

/** The most saved positions one request may carry (about 2 hours at one every 10 s). */
export const MAX_POINTS = 720
const DAY_MS = 24 * 3600_000
const FUTURE_MS = 2 * 60_000      // a phone clock a little ahead is fine, more is not
const GAP_MIN_MS = 60_000         // a shorter pause is not shown as a gap
const REASONS: GapReason[] = ['network', 'battery_saver', 'phone_paused']

const num = (v: unknown): number | null => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  if (typeof v === 'string' && v.trim() !== '') { const n = Number(v); return Number.isFinite(n) ? n : null }
  return null
}

/** Positions the phone saved while offline: only valid ones from the last 24 h, oldest first, one per moment, at most MAX_POINTS (newest kept). */
export function cleanPoints(raw: unknown, now: number): TrailPoint[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<number>()
  const out: TrailPoint[] = []
  for (const r of raw) {
    if (!r || typeof r !== 'object') continue
    const o = r as Record<string, unknown>
    const lat = num(o.latitude), lng = num(o.longitude), at = num(o.timestamp)
    if (lat == null || lng == null || at == null) continue
    if (lat < -90 || lat > 90 || lng < -180 || lng > 180 || (lat === 0 && lng === 0)) continue
    if (at < now - DAY_MS || at > now + FUTURE_MS) continue
    const t = Math.round(at)
    if (seen.has(t)) continue
    seen.add(t)
    const acc = num(o.accuracy), speed = num(o.speed)
    out.push({ at: t, lat, lng, acc: acc != null && acc >= 0 ? acc : null, speed: speed != null && speed >= 0 ? speed : null })
  }
  out.sort((a, b) => a.at - b.at)
  return out.length > MAX_POINTS ? out.slice(out.length - MAX_POINTS) : out
}

/** The phone's battery %, battery saver and last gap, as sent with a position. Anything invalid becomes null. */
export function cleanDeviceStatus(body: Record<string, unknown>, now: number): DeviceStatus {
  const b = num(body.battery)
  const battery = b != null && b >= 0 && b <= 100 ? Math.round(b) : null
  const powerSave = typeof body.powerSave === 'boolean' ? body.powerSave : null
  const v = typeof body.appVersion === 'string' && /^[\w.\- ]{1,20}$/.test(body.appVersion) ? body.appVersion : null
  let gap: Gap | null = null
  const g = body.gap as Record<string, unknown> | undefined
  if (g && typeof g === 'object' && REASONS.includes(g.reason as GapReason)) {
    const from = num(g.from), to = num(g.to)
    if (from != null && to != null && to - from >= GAP_MIN_MS && from >= now - DAY_MS && to <= now + FUTURE_MS) gap = { reason: g.reason as GapReason, from, to }
  }
  return { battery, powerSave, gap, appVersion: v }
}

const time = (ms: number) => new Date(ms).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' })

/** What the staff Routes page says about the last gap in an agent's tracking. */
export function gapText(g: Gap | null): string | null {
  if (!g) return null
  const span = `${time(g.from)} – ${time(g.to)} (${Math.max(1, Math.round((g.to - g.from) / 60_000))} min)`
  if (g.reason === 'network') return `No network on the agent's phone ${span}. Path filled in when the signal came back.`
  if (g.reason === 'battery_saver') return `Battery saver stopped the location ${span}.`
  return `The phone paused the app ${span} (screen locked or the app was closed).`
}

/** A short warning next to the agent's name: battery saver on, or a low battery. */
export function deviceWarning(d: { battery: number | null; powerSave: boolean | null }): string | null {
  if (d.powerSave) return d.battery != null ? `Battery saver on · ${d.battery}%` : 'Battery saver on'
  if (d.battery != null && d.battery <= 15) return `Battery low · ${d.battery}%`
  return null
}

/** Midnight in India (UTC+5:30) of the day `ms` falls in, as epoch ms: the start of "today's" trail. */
export function istDayStart(ms: number): number {
  const off = 330 * 60_000
  return Math.floor((ms + off) / DAY_MS) * DAY_MS - off
}
