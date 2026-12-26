/*
  Citas anotadas por el dueño y bloqueos de tiempo.

  Requiere MongoDB local. Ejecutar con: npm test
*/
import './env.js' // DEBE ir primero: fija NODE_ENV antes de cargar la app
import { futureWeekday } from './env.js'

import { test, describe, before, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import mongoose from 'mongoose'

import app from '../src/app.js'
import { Appointment } from '../src/models/Appointment.js'
import { Client } from '../src/models/Client.js'
import { Notification } from '../src/models/Notification.js'
import { Profile } from '../src/models/Profile.js'
import { TimeBlock } from '../src/models/TimeBlock.js'
import { busyRangesFromTimeBlocks } from '../src/utils/booking.js'

const MON = futureWeekday(1)
const TUE = nextDay(MON)

let server
let base
let owner
let stranger

function nextDay(date) {
  return new Date(Date.parse(date) + 24 * 60 * 60 * 1000).toISOString().slice(0, 10)
}

async function req(method, path, { token, body } = {}) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })
  const text = await res.text()
  return { status: res.status, data: text ? JSON.parse(text) : null }
}

/** Barbero publicado que atiende solo los lunes de 08:00 a 12:00. */
async function createOwner(slug) {
  const r = await req('POST', '/api/auth/register', {
    body: { name: 'Dueño', email: `${slug}@test.com`, password: 'secreto123' },
  })
  const token = r.data.token
  await req('PATCH', '/api/auth/role', { token, body: { role: 'barber' } })
  await req('PUT', '/api/profile/me', {
    token,
    body: {
      professionalName: 'Dueño',
      phone: '3001112233',
      location: 'San Gil',
      description: 'Barbero de pruebas',
    },
  })
  const done = await req('PATCH', '/api/profile/me/complete', { token, body: { yearsOfExperience: 3 } })
  assert.equal(done.status, 200)
  await Profile.updateOne({ owner: r.data.user._id }, { $set: { slug } })
  const service = await req('POST', '/api/services', {
    token,
    body: { name: 'Corte', price: 15000, durationMinutes: 30 },
  })
  const off = { isWorkingDay: false, blocks: [], breaks: [] }
  const days = Object.fromEntries(['tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((d) => [d, off]))
  days.mon = { isWorkingDay: true, blocks: [{ start: '08:00', end: '12:00' }], breaks: [] }
  await req('PUT', '/api/schedule/me', { token, body: { timezone: 'America/Bogota', days } })
  return { token, slug, id: r.data.user._id, serviceId: service.data.service._id }
}

function book(fields = {}, token = owner.token) {
  return req('POST', '/api/appointments', {
    token,
    body: {
      serviceId: owner.serviceId,
      date: MON,
      start: '09:00',
      name: 'Pedro Ruiz',
      phone: '3105556677',
      ...fields,
    },
  })
}

function block(fields = {}, token = owner.token) {
  return req('POST', '/api/time-blocks', { token, body: { fromDate: MON, toDate: MON, ...fields } })
}

async function publicSlots(date = MON) {
  const r = await req(
    'GET',
    `/api/public/booking/${owner.slug}/availability?serviceId=${owner.serviceId}&date=${date}`
  )
  assert.equal(r.status, 200)
  return r.data.slots.map((s) => s.start)
}

async function ownerSlots(date, anyTime = false) {
  const r = await req(
    'GET',
    `/api/appointments/slots?serviceId=${owner.serviceId}&date=${date}&anyTime=${anyTime}`,
    { token: owner.token }
  )
  assert.equal(r.status, 200)
  return r.data.slots.map((s) => s.start)
}

before(async () => {
  await mongoose.connect(process.env.MONGODB_URI)
  await mongoose.connection.dropDatabase()
  await new Promise((resolve) => {
    server = app.listen(0, resolve)
  })
  base = `http://127.0.0.1:${server.address().port}`
  await Promise.all([Appointment.init(), Client.init()])
  owner = await createOwner('dueno-uno')
  stranger = await createOwner('dueno-dos')
})

after(async () => {
  await new Promise((resolve) => server.close(resolve))
  await mongoose.disconnect()
})

beforeEach(async () => {
  await Promise.all([
    Appointment.deleteMany({}),
    Client.deleteMany({}),
    Notification.deleteMany({}),
    TimeBlock.deleteMany({}),
  ])
})

describe('Cita anotada por el dueño (POST /api/appointments)', () => {
  test('nace confirmada, ocupa el hueco público y no se avisa a sí mismo', async () => {
    const r = await book()
    assert.equal(r.status, 201, JSON.stringify(r.data))
    assert.equal(r.data.appointment.status, 'confirmed')
    assert.equal(r.data.appointment.source, 'owner')
    assert.equal(r.data.appointment.localEnd, '09:30')
    assert.equal(r.data.appointment.locationSnapshot, 'San Gil')
    assert.ok(!(await publicSlots()).includes('09:00'))
    assert.equal(await Notification.countDocuments({}), 0)
  })

  test('reutiliza al cliente aunque su teléfono lleve +57', async () => {
    await book()
    const r = await book({ start: '10:00', phone: '+57 310 555 6677' })
    assert.equal(r.status, 201)
    assert.equal(await Client.countDocuments({ owner: owner.id }), 1)
  })

  test('dos citas simultáneas al mismo hueco: solo entra una', async () => {
    const results = await Promise.all([book(), book({ phone: '3209998877' })])
    assert.deepEqual(results.map((r) => r.status).sort(), [201, 409])
  })

  test('fuera del horario solo con anyTime, y nunca sobre otra cita', async () => {
    assert.equal((await book({ date: TUE, start: '19:00' })).status, 409)
    const late = await book({ date: TUE, start: '19:00', anyTime: true })
    assert.equal(late.status, 201, JSON.stringify(late.data))
    assert.equal((await book({ date: TUE, start: '19:15', anyTime: true })).status, 409)

    assert.deepEqual(await ownerSlots(TUE), [])
    const open = await ownerSlots(TUE, true)
    assert.ok(open.includes('20:00'))
    assert.ok(!open.includes('19:00'))
  })

  test('rechaza datos inválidos, fechas pasadas y servicios ajenos', async () => {
    assert.equal((await book({ name: ' ' })).status, 422)
    assert.equal((await book({ phone: '12' })).status, 422)
    assert.equal((await book({ date: '2020-01-06' })).status, 422)
    assert.equal((await book({ serviceId: { $ne: null } })).status, 400)
    assert.equal((await book({}, stranger.token)).status, 404)
    assert.equal((await book({}, null)).status, 401)
  })
})

describe('Bloqueos de tiempo (/api/time-blocks)', () => {
  test('bloquear unas horas las quita de la reserva pública, y quitarlo las devuelve', async () => {
    const r = await block({ start: '09:00', end: '10:00', reason: 'Médico' })
    assert.equal(r.status, 201, JSON.stringify(r.data))
    assert.equal(r.data.affectedAppointments, 0)

    const slots = await publicSlots()
    // Termina justo al empezar el bloqueo, o empieza justo al terminar: cabe.
    assert.ok(slots.includes('08:30') && slots.includes('10:00'))
    assert.ok(!slots.includes('08:45') && !slots.includes('09:45'))

    const taken = await req('POST', `/api/public/booking/${owner.slug}`, {
      body: { serviceId: owner.serviceId, date: MON, start: '09:15', name: 'Ana', phone: '3001234567' },
    })
    assert.equal(taken.status, 409)

    const removed = await req('DELETE', `/api/time-blocks/${r.data.timeBlock._id}`, { token: owner.token })
    assert.equal(removed.status, 204)
    assert.ok((await publicSlots()).includes('09:15'))
  })

  test('varios días completos cierran la agenda, salvo que el dueño lo decida', async () => {
    assert.equal((await block({ toDate: TUE, reason: 'Vacaciones' })).status, 201)
    assert.deepEqual(await publicSlots(), [])
    assert.equal((await book()).status, 409)
    assert.equal((await book({ anyTime: true })).status, 201)
  })

  test('informa de las citas que ya estaban y no las cancela', async () => {
    await book()
    const r = await block({ start: '09:15', end: '11:00' })
    assert.equal(r.data.affectedAppointments, 1)
    assert.equal(await Appointment.countDocuments({ status: 'confirmed' }), 1)
    const outside = await block({ start: '10:00', end: '11:00' })
    assert.equal(outside.data.affectedAppointments, 0)
  })

  test('la lista devuelve solo los propios que tocan el rango', async () => {
    await block({ toDate: TUE })
    await block({}, stranger.token)
    const list = (date) =>
      req('GET', `/api/time-blocks?from=${date}&to=${date}`, { token: owner.token })
    assert.equal((await list(TUE)).data.timeBlocks.length, 1)
    assert.equal((await list(nextDay(TUE))).data.timeBlocks.length, 0)
  })

  test('nadie quita ni afecta la agenda de otro', async () => {
    const r = await block({}, stranger.token)
    const id = r.data.timeBlock._id
    assert.equal((await req('DELETE', `/api/time-blocks/${id}`, { token: owner.token })).status, 404)
    assert.ok((await publicSlots()).length > 0)
    assert.equal((await req('GET', `/api/time-blocks?from=${MON}&to=${MON}`)).status, 401)
  })

  test('rechaza rangos sin sentido', async () => {
    const bad = [
      { fromDate: TUE, toDate: MON },
      { fromDate: '2020-01-01', toDate: '2020-01-02' },
      { start: '10:00', end: '09:00' },
      { start: '10:00' },
      { toDate: TUE, start: '09:00', end: '10:00' },
      { toDate: '2099-01-01' },
      { fromDate: { $gt: '' } },
      { reason: 'x'.repeat(121) },
    ]
    for (const fields of bad) {
      const r = await block(fields)
      assert.equal(r.status, 422, JSON.stringify(fields))
    }
  })
})

test('busyRangesFromTimeBlocks: horas exactas o el día entero, solo en sus fechas', () => {
  const blocks = [
    { fromDate: '2027-01-04', toDate: '2027-01-04', start: '12:00', end: '13:30' },
    { fromDate: '2027-01-05', toDate: '2027-01-08', start: null, end: null },
  ]
  assert.deepEqual(busyRangesFromTimeBlocks(blocks, '2027-01-04'), [{ startMinutes: 720, endMinutes: 810 }])
  assert.deepEqual(busyRangesFromTimeBlocks(blocks, '2027-01-08'), [{ startMinutes: 0, endMinutes: 1440 }])
  assert.deepEqual(busyRangesFromTimeBlocks(blocks, '2027-01-09'), [])
})
