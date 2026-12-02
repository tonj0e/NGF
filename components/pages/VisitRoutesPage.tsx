'use client'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Session } from '@/types'
import { Phone, MapPin, GripVertical, ChevronUp, ChevronDown, Route as RouteIcon, Wand2, X, Navigation, Crosshair } from 'lucide-react'
import RouteMap from '@/components/routes/RouteMap'
import { fetchRoads } from '@/lib/clientRoads'
import { ALT_PHONE_LABELS } from '@/lib/phone'
import { deviceWarning, gapText, type Gap } from '@/lib/trackingTrail'

type Stop = {
  leadId: string; customerName: string; phone: string; altPhone: string; altPhoneLabel: string; place: string; address: string; landmark: string; houseName: string; status: string; submittedDate: string
  guarantorName: string; branchId: string; branchName: string; agentId: string; kind: 'lead' | 'waypoint'; forCustomer: string
  visitLat: number | null; visitLng: number | null; visitPlace: string; visitDate: string; visitWindow: string; visitNote: string
  callOutcome: string; visitStatus: string; seq: number | null; pin: string; legKm: number | null; legMin: number | null
  done: boolean; hasLocation: boolean; guarantorPin: { lat: number; lng: number } | null
}
type Plan = { startLat: number | null; startLng: number | null; startSource: string; totalKm: number | null; totalMin: number | null; source: string; manual: boolean }
type AgentRoute = { agentId: string; name: string; phone: string; branchId: string; plan: Plan | null; stops: Stop[] }
type Board = {
  date: string; branchId: string; branches: { branchId: string; name: string }[]
  config: { enabled: boolean; windows: boolean; googleReady: boolean }; maxStops: number; windows: string[]
  toPlan: Stop[]; routes: AgentRoute[]
}

const card = 'rounded-[1.75rem] border border-white/70 bg-white shadow-panel p-4 sm:p-5'
const input = 'w-full rounded-2xl border border-line bg-white px-4 py-3 text-sm outline-none focus:border-ink'
const btn = 'rounded-2xl px-4 py-2.5 text-sm font-semibold transition disabled:opacity-40'

async function api(session: Session, path: string, body?: unknown) {
  const res = await fetch(path, {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: `Bearer ${session.token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  })
  const json = await res.json().catch(() => ({ success: false, error: 'Unexpected server response' }))
  if (!json.success) throw new Error(json.error || 'Something went wrong')
  return json.data
}

const hm = (min: number | null) => (min == null ? '' : min >= 60 ? `${Math.floor(min / 60)}h ${min % 60}m` : `${min} min`)
const today = () => new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10)
const shift = (d: string, n: number) => { const t = new Date(`${d}T00:00:00Z`); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10) }

function mapsRouteUrl(r: AgentRoute) {
  const pts = r.stops.filter(s => s.hasLocation).map(s => `${s.visitLat},${s.visitLng}`)
  if (!pts.length) return ''
  const origin = r.plan?.startLat != null ? `${r.plan.startLat},${r.plan.startLng}` : pts[0]
  const rest = r.plan?.startLat != null ? pts : pts.slice(1)
  const dest = rest[rest.length - 1]
  const way = rest.slice(0, -1).join('|')
  return `https://www.google.com/maps/dir/?api=1&origin=${origin}&destination=${dest}${way ? `&waypoints=${encodeURIComponent(way)}` : ''}&travelmode=driving`
}

export default function VisitRoutesPage({ session }: { session: Session }) {
  const [date, setDate] = useState(today())
  const [branchId, setBranchId] = useState('')
  const [board, setBoard] = useState<Board | null>(null)
  const [tab, setTab] = useState<'plan' | 'routes'>('plan')
  const [planView, setPlanView] = useState<'plan' | 'noanswer'>('plan')   // inside To plan: left = still to plan, right = did not answer
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [toast, setToast] = useState('')
  const [busy, setBusy] = useState('')

  const flash = (m: string) => { setToast(m); setTimeout(() => setToast(''), 3500) }

  const load = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true)
    try {
      setBoard(await api(session, `/api/routes?view=board&date=${date}${branchId ? `&branchId=${branchId}` : ''}`))
      setError('')
    } catch (e) { setError(e instanceof Error ? e.message : 'Failed to load') }
    setLoading(false)
  }, [session, date, branchId])

  useEffect(() => { load() }, [load])

  async function act(label: string, body: Record<string, unknown>, okMsg: string): Promise<boolean> {
    setBusy(label)
    let done = false
    try { await api(session, '/api/routes', body); flash(okMsg); await load(true); done = true }
    catch (e) { flash(e instanceof Error ? e.message : 'Failed') }
    setBusy('')
    return done
  }

  if (error && !board) return <div className={card}><p className="text-sm text-red-600">{error}</p></div>

  const needCallAll = board?.toPlan.filter(s => !s.hasLocation || !s.visitDate) || []
  const needCall = needCallAll.filter(s => s.callOutcome !== 'Not answered')          // still to call
  const notAnswered = needCallAll.filter(s => s.callOutcome === 'Not answered')       // called, did not pick up
  const ready = board?.toPlan.filter(s => s.hasLocation && s.visitDate) || []

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex gap-2">
          {([['plan', `To plan${needCall.length + notAnswered.length + ready.length ? ` (${needCall.length + notAnswered.length + ready.length})` : ''}`], ['routes', 'Agent routes']] as const).map(([k, label]) => (
            <button key={k} onClick={() => setTab(k)} className={`${btn} !py-2 ${tab === k ? 'bg-ink text-white' : 'border border-line bg-white text-soft'}`}>{label}</button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1" title="Visit day">
            <button className="min-h-10 min-w-10 rounded-xl border border-line bg-white px-2.5 py-1.5 text-sm sm:min-h-0 sm:min-w-0" onClick={() => setDate(shift(date, -1))}>‹</button>
            <input type="date" value={date} onChange={e => e.target.value && setDate(e.target.value)} className="rounded-xl border border-line bg-white px-2.5 py-1.5 text-sm font-medium text-ink" />
            <button className="min-h-10 min-w-10 rounded-xl border border-line bg-white px-2.5 py-1.5 text-sm sm:min-h-0 sm:min-w-0" onClick={() => setDate(shift(date, 1))}>›</button>
          </div>
          {board && board.branches.length > 1 && (
            <select value={branchId} onChange={e => setBranchId(e.target.value)} className="rounded-xl border border-line bg-white px-2.5 py-1.5 text-sm font-medium text-ink">
              <option value="">All branches</option>
              {board.branches.map(b => <option key={b.branchId} value={b.branchId}>{b.name}</option>)}
            </select>
          )}
        </div>
      </div>
      {board && !board.config.googleReady && (
        <p className="rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-800">Google road distances are not set up yet, so distances are straight-line estimates (about 1.4x). Add the Google key to get real road distances.</p>
      )}

      {loading && <p className="p-8 text-center text-sm text-soft">Loading…</p>}

      {board && tab === 'plan' && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-2 rounded-2xl bg-white p-1.5 shadow-panel">
            {([['plan', 'To plan', needCall.length + ready.length, 'bg-amber-100 text-amber-700'], ['noanswer', 'Not answered', notAnswered.length, 'bg-red-100 text-red-700']] as const).map(([key, title, n, pill]) => (
              <button key={key} onClick={() => setPlanView(key)}
                className={`flex flex-wrap items-center justify-center gap-x-2 gap-y-1 rounded-xl px-2 py-2.5 text-[13px] font-semibold transition sm:text-sm ${planView === key ? 'bg-ink text-white' : 'text-soft'}`}>
                {title}
                <span className={`rounded-full px-2 py-0.5 text-xs font-bold ${planView === key ? 'bg-white/20 text-white' : pill}`}>{n}</span>
              </button>
            ))}
          </div>
          {planView === 'plan' && (
            <>
              {!loading && !needCall.length && !ready.length && <p className="p-8 text-center text-sm text-soft">No leads waiting for a visit plan.</p>}
          {needCall.map(s => <PlanCard key={s.leadId} s={s} board={board} date={date} busy={busy} onSave={(b) => act(`visit${s.leadId}`, { action: 'setVisit', leadId: s.leadId, ...b }, 'Visit saved')} onReturn={(reason) => act(`ret${s.leadId}`, { action: 'returnLead', leadId: s.leadId, reason }, 'Returned to the guarantor')} onAssign={(agentId) => act(`assign${s.leadId}`, { action: 'assign', leadId: s.leadId, agentId, date: s.visitDate || date }, 'Added to the agent\'s route')} />)}
              {ready.length > 0 && <p className="pt-2 text-xs font-semibold uppercase tracking-wider text-soft">Location fixed, choose an agent ({ready.length})</p>}
          {ready.map(s => <PlanCard key={s.leadId} s={s} board={board} date={date} busy={busy} onSave={(b) => act(`visit${s.leadId}`, { action: 'setVisit', leadId: s.leadId, ...b }, 'Visit saved')} onReturn={(reason) => act(`ret${s.leadId}`, { action: 'returnLead', leadId: s.leadId, reason }, 'Returned to the guarantor')} onAssign={(agentId) => act(`assign${s.leadId}`, { action: 'assign', leadId: s.leadId, agentId, date: s.visitDate || date }, 'Added to the agent\'s route')} />)}
            </>
          )}
          {planView === 'noanswer' && (
            <>
              {!loading && !notAnswered.length && <p className="p-8 text-center text-sm text-soft">No customers waiting for a call back. Press Not answered on a customer in To plan when they do not pick up.</p>}
          {notAnswered.map(s => <PlanCard key={s.leadId} s={s} board={board} date={date} busy={busy} onSave={(b) => act(`visit${s.leadId}`, { action: 'setVisit', leadId: s.leadId, ...b }, 'Visit saved')} onReturn={(reason) => act(`ret${s.leadId}`, { action: 'returnLead', leadId: s.leadId, reason }, 'Returned to the guarantor')} onAssign={(agentId) => act(`assign${s.leadId}`, { action: 'assign', leadId: s.leadId, agentId, date: s.visitDate || date }, 'Added to the agent\'s route')} />)}
            </>
          )}
        </div>
      )}

      {board && tab === 'routes' && (
        <div className="space-y-4">
          {board.routes.length === 0 && <p className="p-8 text-center text-sm text-soft">No agents in this branch.</p>}
          {board.routes.map((r, i) => <RouteCard key={r.agentId + date} r={r} board={board} date={date} busy={busy} session={session} act={act} startOpen={i === board.routes.findIndex(x => x.stops.length > 0)} />)}
        </div>
      )}

      {toast && <div className="fixed bottom-6 left-1/2 z-50 -translate-x-1/2 rounded-2xl bg-ink px-5 py-3 text-sm font-medium text-white shadow-lg">{toast}</div>}
    </div>
  )
}

// ─── A lead waiting for the phone call / location ────────────────────────────

// Add a subroute (an extra place to pass through, e.g. where the customer works). No verification, only kilometres.
function WaypointForm({ forId, customers, busy, onSave, onCancel }: { forId: string; customers: { id: string; label: string }[]; busy: boolean; onSave: (b: Record<string, unknown>) => Promise<void> | void; onCancel: () => void }) {
  const [forLead, setForLead] = useState(forId)
  const [name, setName] = useState(forId ? 'Workplace' : '')
  const [link, setLink] = useState('')
  const [note, setNote] = useState('')
  const [phone, setPhone] = useState('')
  const lab = 'text-xs font-semibold uppercase tracking-wider text-soft'
  return (
    <div className="mt-3 space-y-3 rounded-2xl border border-violet-200 bg-violet-50/50 p-3">
      <p className="text-sm font-semibold text-violet-800">Add subroute</p>
      <p className="text-xs text-soft">An extra place on the route (for example where the customer works). The agent only marks it done, there is no verification. It is counted in the kilometres. It is added at the end of the list; drag it where it belongs, then Save order.</p>
      <label className={`${lab} block`}>Which customer is this for?
        <select value={forLead} onChange={e => setForLead(e.target.value)} className={`${input} mt-1`}>
          <option value="">No customer (just a place to pass through)</option>
          {customers.map(c => <option key={c.id} value={c.id}>{c.label}</option>)}
        </select>
      </label>
      <label className={`${lab} block`}>Location (Google Maps link or lat,lng)<input value={link} onChange={e => setLink(e.target.value)} placeholder="Paste the link" data-no-upper className={`${input} mt-1`} /></label>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className={lab}>Name<input value={name} onChange={e => setName(e.target.value)} placeholder="Petrol pump" className={`${input} mt-1`} /></label>
        <label className={lab}>Phone number (optional)<input value={phone} onChange={e => setPhone(e.target.value)} type="tel" inputMode="tel" placeholder="Person to call there" data-no-upper className={`${input} mt-1`} /></label>
      </div>
      <label className={`${lab} block`}>Note for the agent (optional)<input value={note} onChange={e => setNote(e.target.value)} placeholder="Free after 5 pm" className={`${input} mt-1`} /></label>
      <div className="flex gap-2">
        <button disabled={busy || !link.trim()} onClick={() => onSave({ mapsLink: link, name, note, phone, forLeadId: forLead || undefined })} className={`${btn} flex-1 bg-violet-600 text-white`}>{busy ? 'Saving…' : 'Add subroute'}</button>
        <button onClick={onCancel} className={`${btn} border border-line bg-white`}>Cancel</button>
      </div>
    </div>
  )
}

// Edit a planned stop in place: phone numbers, location and the other details the agent needs
function StopEditor({ s, busy, onSave }: { s: Stop; busy: string; onSave: (b: Record<string, unknown>) => Promise<void> | void }) {
  const [name, setName] = useState(s.customerName)
  const [phone, setPhone] = useState(s.phone)
  const [altLabel, setAltLabel] = useState(s.altPhoneLabel || 'Husband')
  const [altPhone, setAltPhone] = useState(s.altPhone)
  const [link, setLink] = useState('')
  const [place, setPlace] = useState(s.visitPlace || s.place)
  const [house, setHouse] = useState(s.houseName)
  const [address, setAddress] = useState(s.address)
  const [landmark, setLandmark] = useState(s.landmark)
  const [note, setNote] = useState(s.visitNote)
  const lab = 'text-xs font-semibold uppercase tracking-wider text-soft'
  return (
    <div className="mt-3 space-y-3 border-t border-black/5 pt-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <label className={lab}>Customer name<input value={name} onChange={e => setName(e.target.value)} className={`${input} mt-1`} /></label>
        <label className={lab}>Phone number<input value={phone} onChange={e => setPhone(e.target.value)} inputMode="tel" data-no-upper className={`${input} mt-1`} /></label>
        <label className={lab}>Another contact: whose number
          <select value={altLabel} onChange={e => setAltLabel(e.target.value)} className={`${input} mt-1`}>{ALT_PHONE_LABELS.map(o => <option key={o} value={o}>{o}</option>)}</select>
        </label>
        <label className={lab}>Their phone number<input value={altPhone} onChange={e => setAltPhone(e.target.value)} inputMode="tel" placeholder="10-digit mobile (empty to remove)" data-no-upper className={`${input} mt-1`} /></label>
      </div>
      <label className={`${lab} block`}>New location (Google Maps link or lat,lng). Leave empty to keep the current one
        <input value={link} onChange={e => setLink(e.target.value)} placeholder="Paste the link the customer sends" data-no-upper className={`${input} mt-1`} />
      </label>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className={lab}>Place name<input value={place} onChange={e => setPlace(e.target.value)} className={`${input} mt-1`} /></label>
        <label className={lab}>House name<input value={house} onChange={e => setHouse(e.target.value)} className={`${input} mt-1`} /></label>
        <label className={lab}>Address<input value={address} onChange={e => setAddress(e.target.value)} className={`${input} mt-1`} /></label>
        <label className={lab}>Landmark<input value={landmark} onChange={e => setLandmark(e.target.value)} className={`${input} mt-1`} /></label>
      </div>
      <label className={`${lab} block`}>Note for the agent<input value={note} onChange={e => setNote(e.target.value)} className={`${input} mt-1`} /></label>
      <button disabled={busy === `visit${s.leadId}`} onClick={() => onSave({ customerName: name, phone, altPhone, altPhoneLabel: altPhone ? altLabel : '', mapsLink: link, place, houseName: house, address, landmark, note })} className={`${btn} w-full bg-gold text-[#1a1400]`}>
        {busy === `visit${s.leadId}` ? 'Saving…' : 'Save details'}
      </button>
    </div>
  )
}

function PlanCard({ s, board, date, busy, onSave, onAssign, onReturn }: {
  s: Stop; board: Board; date: string; busy: string
  onSave: (b: Record<string, unknown>) => void; onAssign: (agentId: string) => void; onReturn: (reason: string) => void
}) {
  const [returning, setReturning] = useState(false)   // the reason box for sending the customer back to the guarantor
  const [reason, setReason] = useState('')
  const [open, setOpen] = useState(false)
  const [link, setLink] = useState('')
  const [place, setPlace] = useState(s.visitPlace || s.place)
  const [vDate, setVDate] = useState(s.visitDate || date)
  const [win, setWin] = useState(s.visitWindow)
  const [note, setNote] = useState(s.visitNote)
  const [outcome, setOutcome] = useState(s.callOutcome)
  const [altPhone, setAltPhone] = useState(s.altPhone)
  const [altLabel, setAltLabel] = useState(s.altPhoneLabel || 'Husband')
  const [agent, setAgent] = useState('')
  const wa = s.phone ? `https://wa.me/91${s.phone.replace(/\D/g, '').slice(-10)}` : ''

  return (
    <div className={card}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="font-semibold">{s.customerName}</p>
          <p className="mt-0.5 text-xs text-soft">
            {s.guarantorName && <>Guarantor {s.guarantorName} · </>}{s.branchName && <span className="font-semibold text-sky-700">{s.branchName}</span>}
          </p>
          <p className="mt-0.5 text-xs text-soft">{[s.place, s.landmark].filter(Boolean).join(' · ')}</p>
        </div>
        <div className="flex shrink-0 gap-2">
          {s.phone && <a href={`tel:${s.phone}`} className="inline-flex items-center gap-1 rounded-2xl bg-green-600 px-3 py-2 text-sm font-semibold text-white"><Phone className="h-4 w-4" />Call</a>}
          {s.altPhone && <a href={`tel:${s.altPhone}`} className="inline-flex items-center gap-1 rounded-2xl border border-green-200 px-3 py-2 text-sm font-semibold text-green-700"><Phone className="h-4 w-4" />{s.altPhoneLabel || 'Other'}</a>}
          {wa && <a href={wa} target="_blank" rel="noreferrer" className="rounded-2xl border border-green-200 px-3 py-2 text-sm font-semibold text-green-700">WhatsApp</a>}
        </div>
      </div>

      {s.hasLocation && (
        <p className="mt-2 flex flex-wrap items-center gap-2 text-xs">
          <span className="inline-flex items-center gap-1 rounded-lg bg-green-100 px-2 py-0.5 font-semibold text-green-700"><MapPin className="h-3 w-3" />{s.visitPlace || 'Location fixed'}</span>
          {s.visitDate && <span className="text-soft">{s.visitDate}</span>}
          {s.visitWindow && <span className="rounded-lg bg-violet-100 px-2 py-0.5 font-semibold text-violet-700">{s.visitWindow}</span>}
          <a href={`https://www.google.com/maps?q=${s.visitLat},${s.visitLng}`} target="_blank" rel="noreferrer" className="font-semibold text-blue-700 underline">Open map</a>
        </p>
      )}

      {s.hasLocation && s.visitDate && (
        <div className="mt-3 flex gap-2">
          <select value={agent} onChange={e => setAgent(e.target.value)} className={`${input} flex-1`}>
            <option value="">Choose agent…</option>
            {board.routes.map(r => <option key={r.agentId} value={r.agentId}>{r.name} ({r.stops.length} stops on {s.visitDate})</option>)}
          </select>
          <button disabled={!agent || busy === `assign${s.leadId}`} onClick={() => onAssign(agent)} className={`${btn} bg-ink text-white`}>Assign</button>
        </div>
      )}

      <div className="mt-3 flex flex-wrap items-center gap-3">
        <button onClick={() => setOpen(!open)} className="text-sm font-semibold text-blue-700">{open ? 'Close' : s.hasLocation ? 'Change visit details' : 'Fix location and day'}</button>
        {/* a customer who did not pick up moves to the Not answered list; the same card stays there to call back and fix the location */}
        {!s.hasLocation && s.callOutcome !== 'Not answered' && (
          <button disabled={busy === `visit${s.leadId}`} onClick={() => onSave({ callOutcome: 'Not answered' })} className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-1.5 text-sm font-semibold text-amber-800 disabled:opacity-60">Not answered</button>
        )}
        {!s.hasLocation && s.callOutcome === 'Not answered' && (
          <button disabled={busy === `visit${s.leadId}`} onClick={() => { setOutcome(''); onSave({ callOutcome: '' }) }} className="rounded-xl border border-line bg-white px-3 py-1.5 text-sm font-semibold text-soft disabled:opacity-60">Back to call list</button>
        )}
        {/* the customer does not want or cannot take the loan now (for example no cheque yet): send them back to the guarantor with a reason */}
        <button onClick={() => setReturning(!returning)} className="rounded-xl border border-red-200 bg-red-50 px-3 py-1.5 text-sm font-semibold text-red-700">Return</button>
      </div>
      {returning && (
        <div className="mt-3 space-y-2 rounded-2xl border border-red-100 bg-red-50/50 p-3">
          <label className="block text-xs font-semibold uppercase tracking-wider text-soft">Reason for returning (the guarantor will see this)
            <textarea value={reason} onChange={e => setReason(e.target.value)} rows={3} maxLength={500} placeholder="For example: no cheque yet, will collect it from the bank and call back" className={`${input} mt-1`} />
          </label>
          <div className="flex gap-2">
            <button disabled={reason.trim().length < 3 || busy === `ret${s.leadId}`} onClick={() => onReturn(reason.trim())} className={`${btn} flex-1 bg-red-600 text-white`}>{busy === `ret${s.leadId}` ? 'Returning…' : 'Return to guarantor'}</button>
            <button onClick={() => { setReturning(false); setReason('') }} className={`${btn} border border-line bg-white`}>Cancel</button>
          </div>
        </div>
      )}

      {open && (
        <div className="mt-3 space-y-3 border-t border-black/5 pt-3">
          <div>
            <span className="mb-1 block text-xs font-semibold uppercase tracking-wider text-soft">Customer location (Google Maps link or lat,lng)</span>
            <input value={link} onChange={e => setLink(e.target.value)} placeholder="Paste the link the customer sends" data-no-upper className={input} />
            {s.guarantorPin && !link && (
              <button type="button" className="mt-1 text-xs font-semibold text-blue-700 underline" onClick={() => setLink(`${s.guarantorPin!.lat},${s.guarantorPin!.lng}`)}>Use the pin the guarantor gave</button>
            )}
          </div>
          <div className="grid grid-cols-2 gap-3">
            <label className="text-xs font-semibold uppercase tracking-wider text-soft">Place name
              <input value={place} onChange={e => setPlace(e.target.value)} className={`${input} mt-1`} />
            </label>
            <label className="text-xs font-semibold uppercase tracking-wider text-soft">Visit date
              <input type="date" value={vDate} onChange={e => setVDate(e.target.value)} className={`${input} mt-1`} />
            </label>
            {board.config.windows && (
              <label className="text-xs font-semibold uppercase tracking-wider text-soft">Time window
                <select value={win} onChange={e => setWin(e.target.value)} className={`${input} mt-1`}>
                  <option value="">Any time</option>
                  {board.windows.map(w => <option key={w} value={w}>{w}</option>)}
                </select>
              </label>
            )}
            <label className="text-xs font-semibold uppercase tracking-wider text-soft">Call result
              <select value={outcome} onChange={e => setOutcome(e.target.value)} className={`${input} mt-1`}>
                <option value="">Not called</option>
                {['Reached', 'Not reachable', 'Call back later', 'Not answered'].map(o => <option key={o}>{o}</option>)}
              </select>
            </label>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <label className="text-xs font-semibold uppercase tracking-wider text-soft">Another contact: whose number
              <select value={altLabel} onChange={e => setAltLabel(e.target.value)} className={`${input} mt-1`}>
                {ALT_PHONE_LABELS.map(o => <option key={o} value={o}>{o}</option>)}
              </select>
            </label>
            <label className="text-xs font-semibold uppercase tracking-wider text-soft">Their phone number
              <input value={altPhone} onChange={e => setAltPhone(e.target.value)} inputMode="tel" placeholder="10-digit mobile" data-no-upper className={`${input} mt-1`} />
            </label>
          </div>
          <label className="block text-xs font-semibold uppercase tracking-wider text-soft">Note for the agent
            <input value={note} onChange={e => setNote(e.target.value)} placeholder="House behind the temple, call at the junction" className={`${input} mt-1`} />
          </label>
          <button disabled={busy === `visit${s.leadId}`} onClick={() => onSave({ mapsLink: link, place, date: vDate, window: win, note, callOutcome: outcome, altPhone, altPhoneLabel: altPhone ? altLabel : '' })} className={`${btn} w-full bg-gold text-[#1a1400]`}>
            {busy === `visit${s.leadId}` ? 'Saving…' : 'Save visit details'}
          </button>
        </div>
      )}
    </div>
  )
}

// ─── One agent's day, with drag-to-reorder ───────────────────────────────────

function RouteCard({ r, board, date, busy, session, act, startOpen }: {
  r: AgentRoute; board: Board; date: string; busy: string; session: Session; startOpen: boolean
  act: (label: string, body: Record<string, unknown>, okMsg: string) => Promise<boolean>
}) {
  const [order, setOrder] = useState<string[]>(r.stops.map(s => s.leadId))
  const [dragging, setDragging] = useState('')
  const [editing, setEditing] = useState('')
  const [wpFor, setWpFor] = useState<string | null>(null)   // adding a waypoint: '' = general, a lead id = the second place of that customer
  const rows = useRef<Record<string, HTMLDivElement | null>>({})
  const startOrder = useRef('')
  const [open, setOpen] = useState(startOpen)
  const [seen, setSeen] = useState(startOpen) // once opened, the body (and its map) stays in the page, hidden, so reopening costs no new map load
  const [roads, setRoads] = useState<(string | null)[] | null>(null)
  // "Track agent": while on, the agent's live position is fetched every 10 s and shown on this map
  const trackKey = `ngf-track-${r.agentId}`
  const [tracking, setTrackingRaw] = useState(() => { try { return typeof window !== 'undefined' && sessionStorage.getItem(trackKey) === '1' } catch { return false } }) // stays on when you come back from another page
  const setTracking = (v: boolean) => { setTrackingRaw(v); try { v ? sessionStorage.setItem(trackKey, '1') : sessionStorage.removeItem(trackKey) } catch {} }
  const [trackTick, setTrackTick] = useState(() => (tracking ? 1 : 0))
  const [liveLoc, setLiveLoc] = useState<{ lat: number; lng: number; at: string | null; online: boolean; ageMin: number | null; battery: number | null; powerSave: boolean | null; lastGap: Gap | null } | null>(null)
  // the agent's path today (every position, also the ones the phone saved without signal), drawn on the map while tracking
  const [trail, setTrail] = useState<{ lat: number; lng: number; saved: boolean }[] | null>(null)
  const [liveState, setLiveState] = useState<'idle' | 'loading' | 'none' | 'error'>('idle')
  useEffect(() => {
    if (!tracking || !open) return
    let dead = false
    let busyNow = false
    const load = async () => {
      if (busyNow || document.hidden) return
      busyNow = true
      try {
        const res = await fetch('/api/agent/location?activeOnly=false', { headers: { Authorization: `Bearer ${session.token}` } })
        const json = await res.json()
        if (dead) return
        const me = json.success ? (json.data.locations || []).find((l: { agentId: string }) => l.agentId === r.agentId) : null
        if (!json.success) setLiveState('error')
        else if (!me || me.latitude == null || me.longitude == null) { setLiveLoc(null); setLiveState('none') }
        else { setLiveLoc({ lat: me.latitude, lng: me.longitude, at: me.locationUpdatedAt, online: !!me.isOnline, ageMin: me.ageMinutes, battery: me.battery ?? null, powerSave: me.powerSave ?? null, lastGap: me.lastGap ?? null }); setLiveState('idle') }
      } catch { if (!dead) setLiveState('error') } finally { busyNow = false }
    }
    setLiveState('loading')
    load()
    const t = setInterval(load, 10000)
    return () => { dead = true; clearInterval(t) }
  }, [tracking, open, r.agentId, session.token])
  useEffect(() => {
    if (!tracking || !open) return
    let dead = false
    const load = async () => {
      if (document.hidden) return
      try {
        const res = await fetch(`/api/agent/location?trail=${encodeURIComponent(r.agentId)}`, { headers: { Authorization: `Bearer ${session.token}` } })
        const json = await res.json()
        if (!dead && json.success) setTrail((json.data.points as [number, number, number, number][]).map(p => ({ lat: p[1], lng: p[2], saved: p[3] === 1 })))
      } catch { /* keep the last trail */ }
    }
    load()
    const t = setInterval(load, 30000)
    return () => { dead = true; clearInterval(t) }
  }, [tracking, open, r.agentId, session.token])
  const liveProp = useMemo(() => tracking && liveLoc ? { lat: liveLoc.lat, lng: liveLoc.lng, label: r.name.split(' ')[0] } : null, [tracking, liveLoc?.lat, liveLoc?.lng, r.name]) // eslint-disable-line react-hooks/exhaustive-deps
  const savedIds = r.stops.map(s => s.leadId)
  const dirty = order.length === savedIds.length && order.join() !== savedIds.join()
  const dirtyRef = useRef(false)
  dirtyRef.current = dirty
  // fresh data from the server: start from it, but keep the unsaved arrangement of the stops that are still there
  useEffect(() => {
    setOrder(prev => {
      if (!dirtyRef.current) return savedIds
      const keep = prev.filter(id => savedIds.includes(id))
      return [...keep, ...savedIds.filter(id => !keep.includes(id))]
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [r.stops])
  const byId = new Map(r.stops.map(s => [s.leadId, s]))
  const list = order.map(id => byId.get(id)).filter((s): s is Stop => !!s)
  const url = mapsRouteUrl(r)

  // the map follows the order on screen at once (also while dragging); road shapes are fetched a moment after the order settles
  // new arrays only when something the map shows really changed, so a position update or refresh does not redraw the map or reset its zoom
  const sig = JSON.stringify([r.plan?.startLat, r.plan?.startLng, list.map(s => [s.leadId, s.hasLocation, s.visitLat, s.visitLng, s.visitPlace, s.place, s.customerName, s.done, s.visitStatus, s.kind, s.legKm])])
  const { mapStops, startPt, nextStop } = useMemo(() => {
    const ms = list.flatMap((s, i) => s.hasLocation && s.visitLat != null && s.visitLng != null
      ? [{ id: s.leadId, n: i + 1, label: s.visitPlace || s.place || s.customerName, lat: s.visitLat, lng: s.visitLng, done: s.done, absent: s.visitStatus === 'Absent', waypoint: s.kind === 'waypoint', legKm: s.legKm }]
      : [])
    const sp = r.plan?.startLat != null && r.plan?.startLng != null ? { lat: r.plan.startLat, lng: r.plan.startLng } : null
    return { mapStops: ms, startPt: sp, nextStop: ms.find(x => !x.done) }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sig])
  const roadPts = [...(startPt ? [startPt] : []), ...mapStops.map(s => ({ lat: s.lat, lng: s.lng }))]
  const roadKey = roadPts.map(p => `${p.lat.toFixed(4)},${p.lng.toFixed(4)}`).join('|')
  useEffect(() => {
    if (!open) return
    let dead = false
    setRoads(null)
    if (roadPts.length < 2 || roadPts.length > 26 || dragging) return
    const t = setTimeout(() => {
      fetchRoads(session.token, roadPts).then(legs => { if (!dead && legs) setRoads(legs) }).catch(() => {})
    }, 600)
    return () => { dead = true; clearTimeout(t) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, roadKey, dragging, session.token])

  // arranging only changes the screen (and the map); the agent gets the order when Save order is pressed
  function saveOrder() {
    act(`reorder${r.agentId}`, { action: 'reorder', agentId: r.agentId, date, order }, 'Order saved, agent notified')
  }
  function move(i: number, d: number) {
    const j = i + d
    if (j < 0 || j >= order.length || byId.get(order[i])?.done || byId.get(order[j])?.done) return
    const next = order.slice(); [next[i], next[j]] = [next[j], next[i]]
    setOrder(next)
  }
  function onDown(e: React.PointerEvent, id: string) {
    if (byId.get(id)?.done) return
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
    setDragging(id); startOrder.current = order.join()
  }
  function onMove(e: React.PointerEvent) {
    if (!dragging) return
    const cur = order.indexOf(dragging)
    let target = cur
    order.forEach((id, i) => {
      const el = rows.current[id]; if (!el || id === dragging) return
      const b = el.getBoundingClientRect(), mid = b.top + b.height / 2
      if (i < cur && e.clientY < mid) target = Math.min(target, i)
      if (i > cur && e.clientY > mid) target = Math.max(target, i)
    })
    if (target !== cur && !byId.get(order[target])?.done) {
      const next = order.slice(); next.splice(cur, 1); next.splice(target, 0, dragging); setOrder(next)
    }
  }
  function onUp() {
    if (!dragging) return
    setDragging('')
  }

  return (
    <div className={card}>
      <button type="button" onClick={() => { setOpen(o => !o); setSeen(true) }} aria-expanded={open} className="flex w-full items-center justify-between gap-3 text-left">
        <div className="min-w-0">
          <p className="font-semibold">{r.name}</p>
          <p className="text-xs text-soft">
            {r.stops.filter(x => x.kind !== 'waypoint').length} {r.stops.filter(x => x.kind !== 'waypoint').length === 1 ? 'stop' : 'stops'}
            {r.stops.some(x => x.kind === 'waypoint') && <> + {r.stops.filter(x => x.kind === 'waypoint').length} subroute{r.stops.filter(x => x.kind === 'waypoint').length === 1 ? '' : 's'}</>}
            {r.plan?.totalKm != null && r.stops.length > 0 && <> · {r.plan.totalKm} km · {hm(r.plan.totalMin)}</>}
            {r.plan?.manual && <> · <span className="font-semibold text-violet-700">Hand-ordered</span></>}
            {dirty && <> · <span className="font-semibold text-amber-600">Not saved yet</span></>}
          </p>
        </div>
        <ChevronDown className={`h-5 w-5 shrink-0 text-soft transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>

      {seen && (<div className={open ? '' : 'hidden'}>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-soft">
          {r.plan?.startSource ? <>Starts from: {r.plan.startSource}</> : 'Start point unknown until the agent marks attendance'}
          {r.plan?.source && <> · {r.plan.source}</>}
        </p>
        <div className="flex flex-wrap gap-2">
          <button onClick={() => { if (tracking) { setTracking(false); setLiveLoc(null) } else { setTracking(true); setTrackTick(n => n + 1) } }}
            className={`${btn} inline-flex items-center gap-1 ${tracking ? 'bg-blue-600 text-white' : 'border border-blue-300 bg-blue-50 text-blue-700'}`}>
            <Crosshair className="h-4 w-4" />{tracking ? 'Stop tracking' : 'Track agent'}
          </button>
          <button disabled={!r.stops.length || busy === `opt${r.agentId}`} onClick={() => act(`opt${r.agentId}`, { action: 'optimize', agentId: r.agentId, date }, 'Best order applied')} className={`${btn} inline-flex items-center gap-1 bg-ink text-white`}>
            <Wand2 className="h-4 w-4" />{busy === `opt${r.agentId}` ? 'Working…' : 'Best order'}
          </button>
          <button onClick={() => setWpFor(wpFor === null ? '' : null)} className={`${btn} border border-violet-300 bg-violet-50 text-violet-700`}>Add subroute</button>
          {dirty && <button onClick={() => setOrder(savedIds)} className={`${btn} border border-line bg-white text-soft`}>Undo</button>}
          {dirty && <button disabled={busy === `reorder${r.agentId}`} onClick={saveOrder} className={`${btn} bg-gold text-ink shadow-md`}>{busy === `reorder${r.agentId}` ? 'Saving…' : 'Save order'}</button>}
          {url && <a href={url} target="_blank" rel="noreferrer" className={`${btn} inline-flex items-center gap-1 border border-line bg-white`}><RouteIcon className="h-4 w-4" />Google Maps</a>}
        </div>
      </div>

      {tracking && (
        <p className="mt-2 flex flex-wrap items-center gap-2 text-xs">
          {liveState === 'loading' && !liveLoc && <span className="text-soft">Finding {r.name}…</span>}
          {liveState === 'error' && <span className="font-semibold text-red-600">Could not load the location. Trying again…</span>}
          {liveState === 'none' && <span className="font-semibold text-amber-700">No location yet for {r.name}. The agent has not marked attendance or shared a position.</span>}
          {liveLoc && (liveLoc.online
            ? <span className="inline-flex items-center gap-1 font-semibold text-green-700"><span className="h-2 w-2 animate-pulse rounded-full bg-green-500" />Live · {r.name} · updated {liveLoc.ageMin != null && liveLoc.ageMin > 0 ? `${liveLoc.ageMin} min ago` : 'just now'}</span>
            : <span className="font-semibold text-amber-700">{r.name} is offline. Last seen {liveLoc.ageMin != null ? (liveLoc.ageMin >= 60 ? `${Math.floor(liveLoc.ageMin / 60)}h ${liveLoc.ageMin % 60}m` : `${liveLoc.ageMin} min`) : 'a while'} ago at this spot.{liveLoc.powerSave ? ' Battery saver was on at the last report.' : ''}</span>)}
          {liveLoc && deviceWarning(liveLoc) && <span className="rounded-full bg-red-100 px-2 py-0.5 font-semibold text-red-700">⚠ {deviceWarning(liveLoc)}</span>}
          {liveLoc?.lastGap && gapText(liveLoc.lastGap) && <span className="w-full text-soft">Last gap: {gapText(liveLoc.lastGap)}</span>}
        </p>
      )}

      {wpFor !== null && (
        <WaypointForm key={wpFor} forId={wpFor} busy={busy === `wp${r.agentId}`}
          customers={list.flatMap((x, idx) => x.kind === 'waypoint' ? [] : [{ id: x.leadId, label: `${idx + 1}. ${x.customerName}` }])}
          onCancel={() => setWpFor(null)}
          onSave={b => act(`wp${r.agentId}`, { action: 'addWaypoint', agentId: r.agentId, date, ...b }, 'Subroute added at the end of the list. Drag it where it belongs.').then(ok => { if (ok) setWpFor(null) })} />
      )}

      {r.stops.length === 0 && <p className="mt-3 text-sm text-soft">No visits planned for this day.</p>}

      <div className="mt-3 grid gap-4 lg:h-[calc(100vh-12rem)] lg:min-h-[460px] lg:grid-cols-2">
      <div className="space-y-2 lg:min-h-0 lg:overflow-y-auto lg:pr-1" onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}>
        {list.map((s, i) => (
          <div key={s.leadId} ref={el => { rows.current[s.leadId] = el }}
            className={`rounded-2xl border p-3 ${dragging === s.leadId ? 'border-gold bg-amber-50 shadow-lg' : s.done ? 'border-green-200 bg-green-50' : 'border-line bg-white'}`}>
            <div className="flex items-start gap-2">
              <button type="button" aria-label="Drag to reorder" disabled={s.done}
                onPointerDown={e => onDown(e, s.leadId)} style={{ touchAction: 'none' }}
                className="mt-0.5 shrink-0 cursor-grab rounded-lg p-1 text-gray-400 disabled:opacity-30"><GripVertical className="h-5 w-5" /></button>
              <span className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-bold text-white ${s.kind === 'waypoint' && !s.done ? 'bg-violet-600' : 'bg-ink'}`}>{i + 1}</span>
              <div className="min-w-0 flex-1">
                {s.kind === 'waypoint' && <p className="text-[10px] font-bold uppercase tracking-wider text-violet-700">Subroute{s.forCustomer ? ` · for ${s.forCustomer}` : ''}</p>}
                <p className="text-sm font-semibold">{s.customerName} {s.done && <span className="ml-1 rounded-full bg-green-100 px-2 py-0.5 text-[10px] font-bold text-green-700">{s.visitStatus === 'Absent' ? 'ABSENT' : s.status === 'Partially Verified' ? 'PARTIAL' : 'DONE'}</span>}</p>
                <p className="text-xs text-soft">{s.visitPlace || s.place}{s.visitWindow && <> · <span className="font-semibold text-violet-700">{s.visitWindow}</span></>}</p>
                {s.legKm != null && <p className="text-xs text-soft">{i === 0 ? 'From start' : 'From previous'}: {s.legKm} km · {hm(s.legMin)}</p>}
                {s.visitStatus && !s.done && <p className="text-xs font-semibold text-blue-700">{s.visitStatus}</p>}
                {s.visitNote && <p className="mt-0.5 text-xs italic text-soft">{s.visitNote}</p>}
              </div>
              <div className="flex shrink-0 flex-col">
                <button type="button" aria-label="Move up" disabled={s.done || i === 0} onClick={() => move(i, -1)} className="rounded p-0.5 text-soft disabled:opacity-25"><ChevronUp className="h-5 w-5" /></button>
                <button type="button" aria-label="Move down" disabled={s.done || i === list.length - 1} onClick={() => move(i, 1)} className="rounded p-0.5 text-soft disabled:opacity-25"><ChevronDown className="h-5 w-5" /></button>
              </div>
            </div>
            {s.done && s.visitStatus === 'Absent' && (
              <div className="mt-2 flex flex-wrap items-center gap-2 pl-9 text-xs max-sm:*:min-h-10">
                <button disabled={busy === `reopen${s.leadId}`} onClick={() => act(`reopen${s.leadId}`, { action: 'reopen', leadId: s.leadId }, 'Back on the route as to visit')} className="rounded-lg bg-ink px-2.5 py-1 font-semibold text-white disabled:opacity-40">Redo this visit</button>
                <select defaultValue="" onChange={e => { const v = e.target.value; e.target.value = ''; if (v) act(`mv${s.leadId}`, { action: 'assign', leadId: s.leadId, agentId: v, date }, 'Given to the agent') }} className="rounded-lg border border-line bg-white px-2 py-1 font-semibold text-soft">
                  <option value="">Give to agent…</option>
                  {board.routes.map(x => <option key={x.agentId} value={x.agentId}>{x.name}{x.agentId === r.agentId ? ' (same agent)' : ''}</option>)}
                </select>
                <button onClick={() => act(`un${s.leadId}`, { action: 'unplan', leadId: s.leadId }, 'Removed from the route, plan it again from the list')} className="ml-auto inline-flex items-center gap-1 font-semibold text-red-600"><X className="h-3 w-3" />Plan again later</button>
              </div>
            )}
            {s.kind === 'waypoint' && (
              <div className="mt-2 flex flex-wrap items-center gap-2 pl-9 text-xs max-sm:*:min-h-10">
                <a href={`https://www.google.com/maps?q=${s.visitLat},${s.visitLng}`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-semibold text-blue-700"><Navigation className="h-3 w-3" />Map</a>
                {s.phone && <a href={`tel:${s.phone}`} className="inline-flex items-center gap-1 font-semibold text-green-700"><Phone className="h-3 w-3" />{s.phone}</a>}
                <button onClick={() => act(`wpx${s.leadId}`, { action: 'removeWaypoint', waypointId: s.leadId }, 'Subroute removed')} className="ml-auto inline-flex items-center gap-1 font-semibold text-red-600"><X className="h-3 w-3" />Remove</button>
              </div>
            )}
            {s.kind !== 'waypoint' && !s.done && (
              <div className="mt-2 flex flex-wrap items-center gap-2 pl-9 text-xs max-sm:*:min-h-10">
                <button onClick={() => act(`pin${s.leadId}`, { action: 'pin', leadId: s.leadId, pin: s.pin === 'first' ? '' : 'first' }, s.pin === 'first' ? 'Unpinned' : 'Pinned first')} className={`rounded-lg border px-2 py-1 font-semibold ${s.pin === 'first' ? 'border-violet-300 bg-violet-100 text-violet-700' : 'border-line text-soft'}`}>Must be first</button>
                <button onClick={() => act(`pin${s.leadId}`, { action: 'pin', leadId: s.leadId, pin: s.pin === 'last' ? '' : 'last' }, s.pin === 'last' ? 'Unpinned' : 'Pinned last')} className={`rounded-lg border px-2 py-1 font-semibold ${s.pin === 'last' ? 'border-violet-300 bg-violet-100 text-violet-700' : 'border-line text-soft'}`}>Must be last</button>
                <select defaultValue="" onChange={e => { const v = e.target.value; e.target.value = ''; if (v) act(`mv${s.leadId}`, { action: 'assign', leadId: s.leadId, agentId: v, date }, 'Moved') }} className="rounded-lg border border-line bg-white px-2 py-1 font-semibold text-soft">
                  <option value="">Move to agent…</option>
                  {board.routes.filter(x => x.agentId !== r.agentId).map(x => <option key={x.agentId} value={x.agentId}>{x.name}</option>)}
                </select>
                <a href={`https://www.google.com/maps?q=${s.visitLat},${s.visitLng}`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-semibold text-blue-700"><Navigation className="h-3 w-3" />Map</a>
                <button onClick={() => setWpFor(wpFor === s.leadId ? null : s.leadId)} className="font-semibold text-violet-700">Add subroute</button>
                <button onClick={() => setEditing(editing === s.leadId ? '' : s.leadId)} className="font-semibold text-blue-700">{editing === s.leadId ? 'Close edit' : 'Edit details'}</button>
                <button onClick={() => act(`un${s.leadId}`, { action: 'unplan', leadId: s.leadId }, 'Removed from the route')} className="ml-auto inline-flex items-center gap-1 font-semibold text-red-600"><X className="h-3 w-3" />Remove</button>
              </div>
            )}
            {editing === s.leadId && !s.done && s.kind !== 'waypoint' && (
              <StopEditor s={s} busy={busy} onSave={b => act(`visit${s.leadId}`, { action: 'setVisit', leadId: s.leadId, ...b }, 'Details saved').then(ok => { if (ok) setEditing('') })} />
            )}
          </div>
        ))}
      </div>
      {mapStops.length > 0 && (
        <div className="overflow-hidden rounded-2xl border border-line lg:h-full">
          <RouteMap bare heightClass="h-[480px] lg:h-[calc(100vh-12rem-2.5rem)] lg:min-h-[420px]" start={startPt} startLabel="START" stops={mapStops} nextId={nextStop?.id} roads={roads} live={liveProp} centerOnLive={trackTick} trail={tracking ? trail : null} />
        </div>
      )}
      </div>
      </div>)}
    </div>
  )
}
