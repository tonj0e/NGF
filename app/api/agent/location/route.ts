import { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { getBranchAccess, canSeeBranch } from '@/lib/branchAccess'
import { apiHandler, requireRole, ok, err } from '@/lib/api'
import { requireFeature } from '@/lib/access'
import { readTable, getSupabase, formatDateYmd } from '@/lib/supabase-db'
import { cleanPoints, cleanDeviceStatus, istDayStart } from '@/lib/trackingTrail'
import { reportError } from '@/lib/monitor'

// In-memory connections for SSE (in production, use Redis or similar)
const connections = new Map<string, Set<ReadableStreamDefaultController>>()

function addConnection(agentId: string, controller: ReadableStreamDefaultController) {
  if (!connections.has(agentId)) {
    connections.set(agentId, new Set())
  }
  connections.get(agentId)!.add(controller)
}

function removeConnection(agentId: string, controller: ReadableStreamDefaultController) {
  connections.get(agentId)?.delete(controller)
}

function broadcastToAgent(agentId: string, data: any) {
  const conns = connections.get(agentId)
  if (!conns) return
  const message = `data: ${JSON.stringify(data)}\n\n`
  conns.forEach(controller => {
    try {
      controller.enqueue(new TextEncoder().encode(message))
    } catch {
      conns.delete(controller)
    }
  })
}

// POST - Agent sends their current location (called every 10s per tracking agent, lib/agentTracker.ts and the Android app).
// Kept to two database round trips: one read (agent + today's attendance together) and one write step (run in parallel).
// Android app v1.7 also sends: `points` (positions saved on the phone while it had no signal), `battery`, `powerSave`,
// `appVersion` and `gap` (why the last gap happened, lib/trackingTrail.ts). `statusOnly: true` sends only the battery /
// battery saver (no position), e.g. the moment battery saver is switched on. Older apps send only the position: still fine.
export const POST = apiHandler(async (req: NextRequest) => {
  const session = await requireRole(req, ['NGF AGENT'])

  const body = await req.json().catch(() => ({}))
  const now = Date.now()
  const statusOnly = body.statusOnly === true
  const latitude = Number(body.latitude)
  const longitude = Number(body.longitude)
  const accuracy = Number(body.accuracy || 0)
  const speed = Number(body.speed || 0)
  const heading = Number(body.heading || 0)
  const timestamp = body.timestamp ? new Date(body.timestamp).getTime() : now

  if (!statusOnly) {
    if (isNaN(latitude) || isNaN(longitude)) {
      return err('Valid latitude and longitude are required')
    }
    if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) {
      return err('Invalid coordinates')
    }
  }
  const device = cleanDeviceStatus(body, now)
  // the live position goes into the day's trail too (unless its time is nonsense); the saved ones are marked as buffered
  const live = statusOnly ? [] : cleanPoints([{ latitude, longitude, accuracy, speed, timestamp }], now)
  const saved = cleanPoints(body.points, now)

  // The agent (by user id) with today's attendance row embedded (unique agent_id + date), in one query.
  // The date stays the same UTC date that mark-attendance, ?me=1 and punch-out use (app/api/agent/attendance/route.ts);
  // switching only this route to IST would make the phone loop between a 409 here and "still marked in" there.
  const sb = getSupabase()
  const { data: found, error: findErr } = await sb.from('agents')
    .select('agent_id, name, phone, agent_type, agent_attendance(punched_out_at)')
    .eq('user_id', session.userId)
    .eq('agent_attendance.date', formatDateYmd(new Date()))
    .order('agent_id', { ascending: true })
    .limit(1)
  if (findErr) throw new Error(`Failed to read Agents: ${findErr.message}`)
  const row = found?.[0]
  if (!row) return err('Agent not found')
  const agent = { 'Agent ID': row.agent_id, 'Name': row.name, 'Phone': row.phone, 'Agent Type': row.agent_type }

  // Tracking runs from marking attendance until punch-out
  const today = (row.agent_attendance as { punched_out_at: string | null }[] | null)?.[0]
  if (!today) return err('Mark attendance to start tracking', 409)
  if (today.punched_out_at) return err('You have punched out for today', 409)

  // Save the location with a direct update. It does not clear the shared readTable('Agents') cache: nothing reads live
  // location from that cache (GET below and lib/routes.ts read the agents table directly), so other pages keep their cached copy.
  const update: Record<string, unknown> = { updated_at: new Date(now).toISOString() }
  if (!statusOnly) Object.assign(update, {
    latitude: String(latitude),
    longitude: String(longitude),
    location_accuracy: String(accuracy),
    location_updated_at: new Date(timestamp).toISOString(),
    is_tracking: 'true',
  })
  else if (saved.length) {
    // signal is back and the phone sent only its saved positions: the newest of them is where the agent was last seen
    const last = saved[saved.length - 1]
    Object.assign(update, { latitude: String(last.lat), longitude: String(last.lng), location_accuracy: String(last.acc ?? 0), location_updated_at: new Date(last.at).toISOString(), is_tracking: 'true' })
  }
  if (device.battery != null || device.powerSave != null) Object.assign(update, { device_battery: device.battery, device_power_save: device.powerSave, device_status_at: new Date(now).toISOString() })
  if (device.appVersion) update.app_version = device.appVersion
  if (device.gap) Object.assign(update, { last_gap_reason: device.gap.reason, last_gap_from: new Date(device.gap.from).toISOString(), last_gap_to: new Date(device.gap.to).toISOString() })
  const trail = [...saved.map(p => ({ ...p, buffered: true })), ...live.map(p => ({ ...p, buffered: false }))]
  const [{ error: upErr }, trailRes] = await Promise.all([
    sb.from('agents').update(update).eq('agent_id', agent['Agent ID']),
    trail.length
      ? sb.from('agent_location_points').insert(trail.map(p => ({
          agent_id: agent['Agent ID'], recorded_at: new Date(p.at).toISOString(), latitude: p.lat, longitude: p.lng,
          accuracy: p.acc, speed: p.speed, buffered: p.buffered,
        })))
      : Promise.resolve({ error: null }),
  ])
  if (upErr) throw new Error(`Failed to update Agents: ${upErr.message}`)
  // the trail is extra: a failure there never refuses the live position (the phone would keep resending it)
  if (trailRes.error) reportError('agent location trail insert failed', trailRes.error)
  if (statusOnly) return ok({ success: true, message: 'Status updated', saved: saved.length })

  // Broadcast to admin SSE connections
  broadcastToAgent(agent['Agent ID'], {
    type: 'location_update',
    agentId: agent['Agent ID'],
    latitude,
    longitude,
    accuracy,
    speed,
    heading,
    timestamp,
    name: agent['Name'],
    phone: agent['Phone'],
    agentType: agent['Agent Type'],
  })

  return ok({ success: true, message: 'Location updated', saved: saved.length })
})

// GET - Admin/Staff fetch all agent locations (initial load)
export const GET = apiHandler(async (req: NextRequest) => {
  const session = await requireFeature(req, ['agentTracking', 'verificationPlanning'])

  const url = new URL(req.url)
  // ?trail=<agentId>: that agent's positions since midnight (India time), oldest first, for drawing the day's path
  const trailOf = url.searchParams.get('trail')
  if (trailOf) {
    const [access, agentRes] = await Promise.all([
      getBranchAccess(session),
      getSupabase().from('agents').select('branch_id').eq('agent_id', trailOf).limit(1),
    ])
    const a = agentRes.data?.[0]
    if (!a) return err('Agent not found', 404)
    if (!canSeeBranch(access, String(a.branch_id || ''))) return err('This agent belongs to another branch', 403)
    const { data, error } = await getSupabase().from('agent_location_points')
      .select('recorded_at, latitude, longitude, buffered')
      .eq('agent_id', trailOf)
      .gte('recorded_at', new Date(istDayStart(Date.now())).toISOString())
      .order('recorded_at', { ascending: true })
      .limit(6000)
    if (error) throw new Error(`Failed to read the trail: ${error.message}`)
    // compact: [time ms, lat, lng, saved-offline 0/1]
    return ok({ points: (data || []).map(p => [Date.parse(p.recorded_at), Number(p.latitude), Number(p.longitude), p.buffered ? 1 : 0]) })
  }
  const activeOnly = url.searchParams.get('activeOnly') !== 'false'
  const maxAgeMinutes = Number(url.searchParams.get('maxAge') || '5')

  // Active agents only, only the columns shown, with each agent's username embedded (never the whole Users table / password hashes).
  // Runs in parallel with the branch lookup: one database round trip instead of two sequential full-table reads.
  const [access, agentsRes] = await Promise.all([
    getBranchAccess(session),   // Admin: every branch; Staff: only the branches where they hold a role
    getSupabase().from('agents')
      .select('agent_id, user_id, name, phone, agent_type, status, branch_id, latitude, longitude, location_accuracy, location_updated_at, is_tracking, device_battery, device_power_save, device_status_at, app_version, last_gap_reason, last_gap_from, last_gap_to, users(username)')
      .eq('status', 'Active')
      .order('agent_id', { ascending: true }),
  ])
  if (agentsRes.error) throw new Error(`Failed to read Agents: ${agentsRes.error.message}`)
  type AgentLoc = {
    agent_id: string; user_id: string; name: string; phone: string | null; agent_type: string | null; branch_id: string | null
    latitude: number | string | null; longitude: number | string | null; location_accuracy: number | string | null
    location_updated_at: string | null; is_tracking: boolean | string | null
    device_battery: number | null; device_power_save: boolean | null; device_status_at: string | null; app_version: string | null
    last_gap_reason: string | null; last_gap_from: string | null; last_gap_to: string | null
    users: { username?: string } | { username?: string }[] | null
  }
  const agents = (agentsRes.data || []) as unknown as AgentLoc[]

  const now = Date.now()
  const maxAgeMs = maxAgeMinutes * 60 * 1000

  const locations = agents
    .filter(a => canSeeBranch(access, String(a.branch_id || '')))
    .map(a => {
      const user = Array.isArray(a.users) ? a.users[0] : a.users
      const lat = a.latitude ? Number(a.latitude) : null
      const lng = a.longitude ? Number(a.longitude) : null
      const accuracy = a.location_accuracy ? Number(a.location_accuracy) : null
      const locationUpdatedAt = a.location_updated_at ? new Date(a.location_updated_at).getTime() : null
      const isTracking = String(a.is_tracking).toLowerCase() === 'true' // the column is a boolean, so compare as text
      const ageMs = locationUpdatedAt ? now - locationUpdatedAt : null
      const isRecent = locationUpdatedAt && ageMs !== null && ageMs <= maxAgeMs

      return {
        agentId: a.agent_id,
        name: a.name,
        phone: a.phone || '',
        agentType: a.agent_type || '',
        userId: a.user_id,
        username: user?.username || '',
        latitude: lat,
        longitude: lng,
        accuracy,
        locationUpdatedAt: a.location_updated_at || null,
        isTracking,
        isOnline: isRecent && isTracking,
        ageMinutes: ageMs !== null ? Math.round(ageMs / 60000) : null,
        speed: null,
        heading: null,
        // Android app v1.7: the phone's battery and battery saver (as last reported) and the last gap in tracking
        battery: a.device_battery ?? null,
        powerSave: a.device_power_save ?? null,
        deviceStatusAt: a.device_status_at || null,
        appVersion: a.app_version || null,
        lastGap: a.last_gap_reason && a.last_gap_from && a.last_gap_to
          ? { reason: a.last_gap_reason, from: Date.parse(a.last_gap_from), to: Date.parse(a.last_gap_to) } : null,
      }
    })
    .filter(loc => !activeOnly || loc.isOnline)

  return ok({ locations })
})

// SSE endpoint for real-time updates
export const PATCH = apiHandler(async (req: NextRequest) => {
  const session = await requireFeature(req, ['agentTracking', 'verificationPlanning'])
  const access = await getBranchAccess(session)

  const url = new URL(req.url)
  const agentId = url.searchParams.get('agentId') // optional: specific agent
  // Staff may only listen to agents of their own branches
  const allAgents = await readTable('Agents', { forceFresh: true })
  const visible = new Set(allAgents.filter(a => canSeeBranch(access, String(a['Branch ID'] || ''))).map(a => a['Agent ID']))
  if (agentId && !access.admin && !visible.has(agentId)) return err('This agent belongs to another branch', 403)
  const eventStream = new ReadableStream({
    start(controller) {
      // Send initial connection message
      controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ type: 'connected' })}\n\n`))

      const agentIds = agentId ? [agentId] : Array.from(connections.keys()).filter(id => visible.has(id))
      agentIds.forEach(id => addConnection(id, controller))

      // Heartbeat every 30s
      const heartbeat = setInterval(() => {
        controller.enqueue(new TextEncoder().encode(': heartbeat\n\n'))
      }, 30000)

      req.signal.addEventListener('abort', () => {
        clearInterval(heartbeat)
        agentIds.forEach(id => removeConnection(id, controller))
      })
    },
  })

  return new NextResponse(eventStream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
    },
  })
})