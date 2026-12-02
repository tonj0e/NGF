'use client'
import { useEffect, useState } from 'react'
import { ShieldCheck, BatteryWarning, Check, X } from 'lucide-react'
import { nativeTracker, type NativeStatus } from '@/lib/agentTracker'

// Android app v1.7 (2026-12-02). Only inside the NGF Android app, and only an app new enough to report these checks.
// 1. "Setup for tracking": after installing (or reinstalling) the app, every permission tracking needs, one line each with a
//    red / green mark and a button to the right phone screen. The app cannot be used until every line is green.
// 2. Battery saver: while the agent is on duty (tracking), a red screen until battery saver is switched off.
// Android never lets an app grant these itself; the agent taps "Allow" on each, the checklist makes sure none is skipped.

type Item = { key: string; label: string; help: string; ok: boolean; action: string; run: () => void }

export default function TrackingSetup({ onDuty }: { onDuty: boolean }) {
  const [st, setSt] = useState<NativeStatus | null>(null)

  // read the phone's state now, every 3 s, and whenever the agent comes back from a settings screen
  useEffect(() => {
    const n = nativeTracker()
    if (!n) return
    let dead = false
    const read = () => { n.status().then(s => { if (!dead) setSt(s) }).catch(() => {}) }
    read()
    const t = setInterval(read, 3000)
    const back = () => { if (!document.hidden) read() }
    document.addEventListener('visibilitychange', back)
    return () => { dead = true; clearInterval(t); document.removeEventListener('visibilitychange', back) }
  }, [])

  const n = nativeTracker()
  if (!n || !st || st.powerSave === undefined) return null      // not the app, or an app older than v1.7

  const refresh = () => n.status().then(setSt).catch(() => {})
  const items: Item[] = [
    { key: 'on', label: 'Phone location is on', help: 'Turn on Location in the quick settings.', ok: st.locationOn !== false, action: 'Turn on', run: () => { n.openLocationSettings?.() } },
    { key: 'loc', label: 'Location allowed', help: 'Allow the NGF app to use location.', ok: st.location, action: 'Allow', run: () => { n.requestPermissions().then(setSt).catch(() => n.openAppSettings()) } },
    { key: 'bg', label: 'Location "Allow all the time"', help: 'Permissions > Location > Allow all the time.', ok: st.location && st.background, action: 'Open', run: () => { n.requestPermissions().then(s => { setSt(s); if (!s.background) n.openAppSettings() }).catch(() => n.openAppSettings()) } },
    { key: 'precise', label: 'Precise location on', help: 'Permissions > Location > Use precise location: ON.', ok: st.precise !== false, action: 'Open', run: () => { n.openAppSettings() } },
    { key: 'battery', label: 'Battery: Unrestricted', help: 'Let NGF run in the background (no battery optimisation).', ok: st.batteryUnrestricted, action: 'Allow', run: () => { n.openBatterySettings() } },
    { key: 'notif', label: 'Notifications allowed', help: 'Needed for "submit your saved verification" alerts.', ok: st.notifications, action: 'Allow', run: () => { n.requestPermissions().then(s => { setSt(s); if (!s.notifications) n.openAppSettings() }).catch(() => n.openAppSettings()) } },
  ]
  if (st.autostartBrand) items.push({
    key: 'auto', label: 'Auto-start allowed', help: 'Find NGF in the list and switch Auto-start ON, then come back and tap "Done".', ok: !!st.autostartDone,
    action: 'Open', run: () => { n.openAutostartSettings?.() },
  })
  const missing = items.filter(i => !i.ok)

  if (missing.length) return (
    <div className="fixed inset-0 z-[70] overflow-y-auto bg-black/60 p-4">
      <div className="mx-auto mt-6 w-full max-w-md rounded-[1.75rem] bg-white p-5 shadow-panel">
        <div className="flex items-center gap-3">
          <span className="grid h-10 w-10 place-items-center rounded-2xl bg-blue-50 text-blue-700"><ShieldCheck className="h-5 w-5" /></span>
          <div>
            <p className="text-base font-semibold">Setup for tracking</p>
            <p className="text-xs text-soft">Make every line green to use the app. The office needs this to see your route live.</p>
          </div>
        </div>
        <ul className="mt-4 space-y-2">
          {items.map(i => (
            <li key={i.key} className={`flex items-center gap-3 rounded-2xl px-3 py-2.5 ring-1 ${i.ok ? 'bg-emerald-50 ring-emerald-200' : 'bg-red-50 ring-red-200'}`}>
              <span className={`grid h-6 w-6 shrink-0 place-items-center rounded-full text-white ${i.ok ? 'bg-emerald-500' : 'bg-red-500'}`}>{i.ok ? <Check className="h-4 w-4" /> : <X className="h-4 w-4" />}</span>
              <div className="min-w-0 flex-1">
                <p className={`text-sm font-semibold ${i.ok ? 'text-emerald-800' : 'text-red-800'}`}>{i.label}</p>
                {!i.ok && <p className="text-xs text-red-700">{i.help}</p>}
              </div>
              {!i.ok && <button onClick={i.run} className="shrink-0 rounded-xl bg-ink px-3 py-1.5 text-xs font-semibold text-white">{i.action}</button>}
              {!i.ok && i.key === 'auto' && <button onClick={() => n.setAutostartDone?.({ done: true }).then(setSt).catch(() => {})} className="shrink-0 rounded-xl border border-line px-3 py-1.5 text-xs font-semibold">Done</button>}
            </li>
          ))}
        </ul>
        <button onClick={refresh} className="mt-4 w-full rounded-2xl border border-line px-4 py-3 text-sm font-semibold">Check again</button>
      </div>
    </div>
  )

  if (onDuty && st.powerSave) return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-red-700/95 p-6 text-center text-white">
      <div className="max-w-sm">
        <BatteryWarning className="mx-auto h-14 w-14" />
        <p className="mt-4 text-2xl font-bold">Battery saver is ON</p>
        <p className="mt-2 text-sm text-white/90">Your location stops or comes late while battery saver is on, and the office cannot follow your route. Turn it off. If the battery is low, use a charger or power bank.</p>
        {typeof st.battery === 'number' && st.battery >= 0 && <p className="mt-2 text-sm font-semibold">Battery {st.battery}%</p>}
        <button onClick={() => { n.openBatterySaverSettings?.() }} className="mt-6 w-full rounded-2xl bg-white px-4 py-3 text-base font-bold text-red-700">Turn off battery saver</button>
        <button onClick={refresh} className="mt-3 w-full rounded-2xl border border-white/60 px-4 py-3 text-sm font-semibold">I turned it off</button>
      </div>
    </div>
  )
  return null
}
