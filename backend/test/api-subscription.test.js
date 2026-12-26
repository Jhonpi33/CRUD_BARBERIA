/*
  Plan de Elysia: prueba gratis, pagos registrados por el administrador y
  pausa opcional de reservas. Requiere MongoDB local. Ejecutar con: npm test
*/
import './env.js' // DEBE ir primero: fija NODE_ENV antes de cargar la app

import { test, describe, before, after, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import mongoose from 'mongoose'

import app from '../src/app.js'
import { User } from '../src/models/User.js'
import { Client } from '../src/models/Client.js'
import { Subscription } from '../src/models/Subscription.js'
import { recordPayment } from '../src/services/subscriptionService.js'
import { addDays, addMonths, billingPaymentLink, daysLeft, subscriptionStatus } from '../src/utils/billing.js'
import { futureWeekday } from './env.js'

let server
let base

async function req(method, path, { token, body } = {}) {
  const headers = { 'Content-Type': 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`
  const res = await fetch(`${base}${path}`, {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
  return { status: res.status, data: await res.json().catch(() => null) }
}

async function register(name) {
  const r = await req('POST', '/api/auth/register', {
    body: { name, email: `${name}${crypto.randomUUID()}@test.com`, password: 'secreto123' },
  })
  assert.equal(r.status, 201, JSON.stringify(r.data))
  return { token: r.data.token, id: r.data.user._id }
}

async function createBarber({ publish = true } = {}) {
  const user = await register('barbero')
  await req('PATCH', '/api/auth/role', { token: user.token, body: { role: 'barber' } })
  if (!publish) return user
  await req('PUT', '/api/profile/me', {
    token: user.token,
    body: { professionalName: 'Barbero Plan', phone: '3001234567', location: 'San Gil', description: 'Cortes' },
  })
  const done = await req('PATCH', '/api/profile/me/complete', { token: user.token })
  assert.equal(done.status, 200, JSON.stringify(done.data))
  return { ...user, slug: done.data.profile.slug }
}

async function createAdmin() {
  const user = await register('admin')
  await User.updateOne({ _id: user.id }, { role: 'admin' })
  return user
}

function payment(extra = {}) {
  return { requestId: crypto.randomUUID(), amount: 30000, months: 1, method: 'nequi', ...extra }
}

before(async () => {
  await mongoose.connect(process.env.MONGODB_URI)
  await mongoose.connection.dropDatabase()
  await Promise.all([User.init(), Client.init(), Subscription.init()])
  server = app.listen(0)
  await new Promise((resolve) => server.once('listening', resolve))
  base = `http://127.0.0.1:${server.address().port}`
})

after(async () => {
  await new Promise((resolve) => server.close(resolve))
  await mongoose.disconnect()
})

afterEach(() => {
  delete process.env.BILLING_ENFORCED
})

describe('Reglas de fechas', () => {
  const now = new Date('2027-01-10T15:00:00Z')

  test('los meses no se desbordan a fin de mes', () => {
    assert.equal(addMonths(new Date('2027-01-31T12:00:00Z'), 1).toISOString(), '2027-02-28T12:00:00.000Z')
    assert.equal(addMonths(new Date('2027-12-15T12:00:00Z'), 2).toISOString(), '2028-02-15T12:00:00.000Z')
  })

  test('el enlace de pago solo se muestra si es HTTPS', () => {
    const link = (BILLING_PAYMENT_LINK) => billingPaymentLink({ BILLING_PAYMENT_LINK })
    assert.equal(link('https://checkout.wompi.co/l/3Z0Cfi'), 'https://checkout.wompi.co/l/3Z0Cfi')
    for (const bad of [undefined, '', 'checkout.wompi.co/l/3Z0Cfi', 'http://checkout.wompi.co/l/1', 'javascript:alert(1)']) {
      assert.equal(link(bad), '')
    }
  })

  test('el estado pasa de prueba a margen y luego a vencido', () => {
    const at = (days) => subscriptionStatus({ trialEndsAt: addDays(now, days), paidUntil: null }, now)
    assert.equal(at(1), 'trial')
    assert.equal(at(-1), 'grace')
    assert.equal(at(-4), 'expired')
    assert.equal(
      subscriptionStatus({ trialEndsAt: addDays(now, -40), paidUntil: addDays(now, 5) }, now),
      'active'
    )
    assert.equal(daysLeft({ trialEndsAt: addDays(now, -4), paidUntil: null }, now), 0)
  })
})

describe('Prueba gratis', () => {
  test('empieza al publicar el perfil y no se reinicia al volver a guardarlo', async () => {
    const barber = await createBarber()
    const first = await Subscription.findOne({ owner: barber.id })
    assert.equal(daysLeft(first), 14)

    await Subscription.updateOne({ owner: barber.id }, { trialEndsAt: addDays(new Date(), 2) })
    await req('PATCH', '/api/profile/me/complete', { token: barber.token })
    const me = await req('GET', '/api/subscription/me', { token: barber.token })
    assert.equal(me.status, 200)
    assert.equal(me.data.subscription.status, 'trial')
    assert.equal(me.data.subscription.daysLeft, 2)
  })

  test('registrarse sin publicar el perfil todavía no gasta la prueba', async () => {
    const barber = await createBarber({ publish: false })
    assert.equal(await Subscription.countDocuments({ owner: barber.id }), 0)
  })
})

describe('Pagos', () => {
  test('pagar durante la prueba conserva los días restantes', async () => {
    const [admin, barber] = [await createAdmin(), await createBarber()]
    const { trialEndsAt } = await Subscription.findOne({ owner: barber.id })
    const r = await req('POST', `/api/admin/users/${barber.id}/payments`, {
      token: admin.token,
      body: payment({ months: 2, amount: 60000 }),
    })
    assert.equal(r.status, 201, JSON.stringify(r.data))
    assert.equal(r.data.subscription.status, 'active')
    assert.equal(r.data.subscription.paidUntil, addMonths(trialEndsAt, 2).toISOString())
  })

  test('repetir la misma solicitud no cobra dos veces', async () => {
    const [admin, barber] = [await createAdmin(), await createBarber()]
    const body = payment()
    await req('POST', `/api/admin/users/${barber.id}/payments`, { token: admin.token, body })
    await req('POST', `/api/admin/users/${barber.id}/payments`, { token: admin.token, body })
    assert.equal((await Subscription.findOne({ owner: barber.id })).payments.length, 1)
  })

  test('una cuenta vencida paga desde hoy, no desde que venció', async () => {
    const [admin, barber] = [await createAdmin(), await createBarber()]
    await Subscription.updateOne({ owner: barber.id }, { trialEndsAt: addDays(new Date(), -60) })
    const now = new Date()
    const saved = await recordPayment({ ownerId: barber.id, adminId: admin.id, ...payment() }, now)
    assert.equal(saved.paidUntil.getTime(), addMonths(now, 1).getTime())
  })

  test('anular el último pago devuelve la fecha anterior', async () => {
    const [admin, barber] = [await createAdmin(), await createBarber()]
    const [one, two] = [payment(), payment()]
    const url = `/api/admin/users/${barber.id}/payments`
    const first = await req('POST', url, { token: admin.token, body: one })
    await req('POST', url, { token: admin.token, body: two })

    assert.equal((await req('DELETE', `${url}/${one.requestId}`, { token: admin.token })).status, 409)
    const undone = await req('DELETE', `${url}/${two.requestId}`, { token: admin.token })
    assert.equal(undone.status, 200)
    assert.equal(undone.data.subscription.paidUntil, first.data.subscription.paidUntil)
  })

  test('solo el administrador registra pagos y ve los totales', async () => {
    const barber = await createBarber()
    const url = `/api/admin/users/${barber.id}/payments`
    assert.equal((await req('POST', url, { token: barber.token, body: payment() })).status, 403)
    assert.equal((await req('POST', url, { body: payment() })).status, 401)
    assert.equal((await req('GET', '/api/admin/billing', { token: barber.token })).status, 403)
  })

  test('rechaza datos inválidos y cuentas sin plan', async () => {
    const [admin, barber] = [await createAdmin(), await createBarber()]
    const url = `/api/admin/users/${barber.id}/payments`
    for (const bad of [{ months: 0 }, { amount: -1 }, { method: 'bitcoin' }, { requestId: 'x' }]) {
      const r = await req('POST', url, { token: admin.token, body: payment(bad) })
      assert.ok([400, 422].includes(r.status), JSON.stringify(bad))
    }
    const self = await req('POST', `/api/admin/users/${admin.id}/payments`, {
      token: admin.token,
      body: payment(),
    })
    assert.equal(self.status, 404)
  })

  test('el resumen y la lista muestran el estado de cada cuenta', async () => {
    await Subscription.deleteMany({})
    const [admin, barber] = [await createAdmin(), await createBarber()]
    await createBarber()
    await req('POST', `/api/admin/users/${barber.id}/payments`, { token: admin.token, body: payment() })

    const { data } = await req('GET', '/api/admin/billing', { token: admin.token })
    assert.deepEqual(data.overview, { active: 1, trial: 1, grace: 0, expired: 0, collectedThisMonth: 30000 })

    const list = await req('GET', '/api/admin/users?limit=100', { token: admin.token })
    const row = list.data.users.find((u) => u.id === barber.id)
    assert.equal(row.subscription.status, 'active')
    assert.equal(row.subscription.lastPayment.amount, 30000)
    assert.equal(list.data.users.find((u) => u.id === admin.id).subscription, null)
  })
})

describe('Pausa de reservas', () => {
  test('solo afecta a cuentas vencidas y solo si está activada', async () => {
    const barber = await createBarber()
    const url = `/api/public/booking/${barber.slug}`
    await Subscription.updateOne({ owner: barber.id }, { trialEndsAt: addDays(new Date(), -10) })
    assert.equal((await req('GET', url)).status, 200)

    process.env.BILLING_ENFORCED = 'true'
    const paused = await req('GET', url)
    assert.equal(paused.status, 403)
    assert.equal(paused.data.code, 'BOOKINGS_PAUSED')
    // El dueño sigue entrando a su agenda.
    assert.equal((await req('GET', '/api/appointments', { token: barber.token })).status, 200)

    await Subscription.updateOne({ owner: barber.id }, { trialEndsAt: addDays(new Date(), -1) })
    assert.equal((await req('GET', url)).status, 200)
    await Subscription.deleteOne({ owner: barber.id })
    assert.equal((await req('GET', url)).status, 200)
  })
})

describe('Bloqueo por falta de pago', () => {
  const suspend = (admin, id, suspended) =>
    req('PATCH', `/api/admin/users/${id}/suspension`, { token: admin.token, body: { suspended } })

  test('cierra el panel y las reservas, conserva los datos y se reactiva al pagar', async () => {
    const [admin, barber] = [await createAdmin(), await createBarber()]
    const get = (path) => req('GET', path, { token: barber.token })
    const publicUrl = `/api/public/booking/${barber.slug}`
    await req('POST', '/api/services', {
      token: barber.token,
      body: { name: 'Corte', price: 20000, durationMinutes: 30 },
    })

    const blocked = await suspend(admin, barber.id, true)
    assert.equal(blocked.status, 200)
    assert.ok(blocked.data.suspendedAt)

    for (const path of ['/api/services', '/api/clients', '/api/cash/current', '/api/time-blocks', '/api/appointments/slots']) {
      const r = await get(path)
      assert.equal(r.status, 403, path)
      assert.equal(r.data.code, 'ACCOUNT_SUSPENDED', path)
    }
    assert.equal((await req('PUT', '/api/profile/me', { token: barber.token, body: {} })).status, 403)
    assert.equal((await req('POST', '/api/appointments', { token: barber.token, body: {} })).status, 403)
    // Conserva su sesión, su plan y las citas que ya tenía.
    assert.ok((await get('/api/auth/me')).data.user.suspendedAt)
    assert.equal((await get('/api/profile/me')).status, 200)
    assert.equal((await get('/api/subscription/me')).data.subscription.suspended, true)
    assert.equal((await get('/api/appointments')).status, 200)
    // Se pausa aunque BILLING_ENFORCED esté apagado y el plan siga vigente.
    assert.equal((await req('GET', publicUrl)).data.code, 'BOOKINGS_PAUSED')

    const paid = await req('POST', `/api/admin/users/${barber.id}/payments`, {
      token: admin.token,
      body: payment(),
    })
    assert.equal(paid.data.suspendedAt, null)
    assert.equal((await get('/api/services')).data.services.length, 1)
    assert.equal((await req('GET', publicUrl)).status, 200)
  })

  test('el administrador puede reactivar sin pago', async () => {
    const [admin, barber] = [await createAdmin(), await createBarber()]
    await suspend(admin, barber.id, true)
    assert.equal((await suspend(admin, barber.id, false)).data.suspendedAt, null)
    assert.equal((await req('GET', '/api/services', { token: barber.token })).status, 200)
  })

  test('solo un administrador bloquea, y nunca a otro administrador', async () => {
    const [admin, barber, other] = [await createAdmin(), await createBarber(), await createBarber()]
    assert.equal((await suspend(barber, other.id, true)).status, 403)
    assert.equal((await suspend({}, other.id, true)).status, 401)
    assert.equal((await suspend(admin, admin.id, true)).status, 404)
    assert.equal((await suspend(admin, other.id, 'false')).status, 422)
    assert.equal((await suspend(admin, 'x', true)).status, 404)
  })
})

describe('Clientes con y sin indicativo', () => {
  test('"+57 300…" y "300…" quedan en la misma ficha', async () => {
    const barber = await createBarber()
    const service = await req('POST', '/api/services', {
      token: barber.token,
      body: { name: 'Corte', price: 20000, durationMinutes: 30 },
    })
    await req('PUT', '/api/schedule/me', {
      token: barber.token,
      body: { days: { mon: { isWorkingDay: true, blocks: [{ start: '09:00', end: '18:00' }], breaks: [] } } },
    })
    for (const [start, phone] of [['09:00', '3001112233'], ['11:00', '+57 300 111 2233']]) {
      const r = await req('POST', `/api/public/booking/${barber.slug}`, {
        body: { serviceId: service.data.service._id, date: futureWeekday(1), start, name: 'Camila', phone },
      })
      assert.equal(r.status, 201, JSON.stringify(r.data))
    }
    assert.equal(await Client.countDocuments({ owner: barber.id }), 1)
  })
})
