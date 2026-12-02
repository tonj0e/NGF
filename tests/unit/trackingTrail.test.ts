import assert from 'node:assert/strict'
import { cleanPoints, cleanDeviceStatus, gapText, deviceWarning, MAX_POINTS, istDayStart } from '../../lib/trackingTrail.ts'

const now = Date.parse('2026-12-02T06:40:00Z')
const p = (min: number, extra: Record<string, unknown> = {}) => ({ latitude: 9.7, longitude: 76.3, accuracy: 5, speed: 2, timestamp: now - min * 60_000, ...extra })

// Buffered points: valid ones kept, sorted oldest first, duplicates (same time) dropped
const pts = cleanPoints([p(2), p(5), p(5), p(1)], now)
assert.deepEqual(pts.map(x => x.at), [now - 5 * 60_000, now - 2 * 60_000, now - 60_000])
assert.equal(pts[0].lat, 9.7)
assert.equal(pts[0].acc, 5)

// Anything that is not a list, or a bad point, is ignored (never refuses the live position)
assert.deepEqual(cleanPoints(undefined, now), [])
assert.deepEqual(cleanPoints('x', now), [])
assert.deepEqual(cleanPoints([null, 5, { latitude: 'a', longitude: 1, timestamp: now }], now), [])
assert.deepEqual(cleanPoints([p(1, { latitude: 95 })], now), [])
assert.deepEqual(cleanPoints([p(1, { longitude: -181 })], now), [])
assert.deepEqual(cleanPoints([p(1, { latitude: 0, longitude: 0 })], now), [])           // 0,0 = no fix
// too old (more than 24 h) or in the future (more than 2 min ahead of the server) is dropped
assert.deepEqual(cleanPoints([p(25 * 60)], now), [])
assert.deepEqual(cleanPoints([p(-3)], now), [])
assert.equal(cleanPoints([p(-1)], now).length, 1)
// at most MAX_POINTS, keeping the newest
const many = Array.from({ length: MAX_POINTS + 50 }, (_, i) => p(i * 0.1))
const kept = cleanPoints(many, now)
assert.equal(kept.length, MAX_POINTS)
assert.equal(kept[kept.length - 1].at, now)
// negative / silly accuracy and speed become null
assert.equal(cleanPoints([p(1, { accuracy: -4, speed: 'fast' })], now)[0].acc, null)
assert.equal(cleanPoints([p(1, { accuracy: -4, speed: 'fast' })], now)[0].speed, null)

// Device status from the phone: battery %, battery saver, the reason for the last gap
assert.deepEqual(cleanDeviceStatus({}, now), { battery: null, powerSave: null, gap: null, appVersion: null })
assert.deepEqual(cleanDeviceStatus({ battery: 32.4, powerSave: true, appVersion: '1.7' }, now), { battery: 32, powerSave: true, gap: null, appVersion: '1.7' })
assert.equal(cleanDeviceStatus({ battery: 140 }, now).battery, null)
assert.equal(cleanDeviceStatus({ battery: -1 }, now).battery, null)
assert.equal(cleanDeviceStatus({ powerSave: 'yes' }, now).powerSave, null)
assert.equal(cleanDeviceStatus({ appVersion: 'x'.repeat(40) }, now).appVersion, null)
const g = cleanDeviceStatus({ gap: { reason: 'network', from: now - 8 * 60_000, to: now - 60_000 } }, now).gap
assert.deepEqual(g, { reason: 'network', from: now - 8 * 60_000, to: now - 60_000 })
assert.equal(cleanDeviceStatus({ gap: { reason: 'hack', from: now - 60_000, to: now } }, now).gap, null)
assert.equal(cleanDeviceStatus({ gap: { reason: 'network', from: now, to: now - 60_000 } }, now).gap, null)   // ends before it starts
assert.equal(cleanDeviceStatus({ gap: { reason: 'network', from: now - 30_000, to: now } }, now).gap, null)   // under a minute is not a gap
assert.equal(cleanDeviceStatus({ gap: { reason: 'battery_saver', from: now - 26 * 3600_000, to: now } }, now).gap, null) // older than a day

// Staff text for a gap
const ist = (ms: number) => new Date(ms).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' })
const t1 = Date.parse('2026-12-02T06:35:55Z'), t2 = Date.parse('2026-12-02T06:43:44Z')
assert.equal(gapText({ reason: 'network', from: t1, to: t2 }), `No network on the agent's phone ${ist(t1)} – ${ist(t2)} (8 min). Path filled in when the signal came back.`)
assert.match(gapText({ reason: 'battery_saver', from: t1, to: t2 })!, /^Battery saver stopped the location/)
assert.match(gapText({ reason: 'phone_paused', from: t1, to: t2 })!, /^The phone paused the app/)
assert.equal(gapText(null), null)

// Warning next to the agent's name
assert.equal(deviceWarning({ battery: 32, powerSave: true }), 'Battery saver on · 32%')
assert.equal(deviceWarning({ battery: 12, powerSave: false }), 'Battery low · 12%')
assert.equal(deviceWarning({ battery: 60, powerSave: false }), null)
assert.equal(deviceWarning({ battery: null, powerSave: true }), 'Battery saver on')
assert.equal(deviceWarning({ battery: null, powerSave: null }), null)

// Start of today in India (the trail of "today")
assert.equal(new Date(istDayStart(Date.parse('2026-12-02T06:40:00Z'))).toISOString(), '2026-12-01T18:30:00.000Z')
assert.equal(new Date(istDayStart(Date.parse('2026-12-01T19:00:00Z'))).toISOString(), '2026-12-01T18:30:00.000Z')
assert.equal(new Date(istDayStart(Date.parse('2026-12-01T18:00:00Z'))).toISOString(), '2026-11-30T18:30:00.000Z')

console.log('ok')
