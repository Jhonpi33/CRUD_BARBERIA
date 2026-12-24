/*
  Recorrido completo de venta con todas las partes juntas: el barbero se
  registra y publica su perfil, un cliente reserva por WhatsApp, el
  administrador registra el pago y, al vencerse el plan, se pausan las reservas.

  Solo se simulan las respuestas de Gemini y el envío a Meta. Requiere MongoDB.
*/
import './env.js' // DEBE ir primero: fija NODE_ENV antes de cargar la app

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { createHmac, randomUUID } from 'node:crypto'
import mongoose from 'mongoose'

import app from '../src/app.js'
import { User } from '../src/models/User.js'
import { Subscription } from '../src/models/Subscription.js'
import { WhatsAppInbound } from '../src/models/WhatsAppInbound.js'
import { runAgent } from '../src/services/agent/gemini.js'
import { processWhatsAppInbound, setWhatsAppAgentDeps } from '../src/services/whatsappAgent.js'
import { addDays } from '../src/utils/billing.js'
import { futureWeekday } from './env.js'

const ENV = {
  WHATSAPP_ACCESS_TOKEN: 'token',
  WHATSAPP_PHONE_NUMBER_ID: '111',
  WHATSAPP_GRAPH_API_VERSION: 'v24.0',
  WHATSAPP_APP_SECRET: 'app-secret',
  WHATSAPP_VERIFY_TOKEN: 'verificame',
  WHATSAPP_AGENT_SLUG: '',
  GEMINI_API_KEY: 'gemini',
  BILLING_ENFORCED: 'true',
}
const previousEnv = Object.fromEntries(Object.keys(ENV).map((key) => [key, process.env[key]]))

let server
let base
const sent = []

async function req(method, path, { token, body, headers } = {}) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
  })
  const text = await res.text()
  let data = null
  try {
    data = JSON.parse(text)
  } catch {
    /* respuesta sin JSON */
  }
  return { status: res.status, data }
}

async function register(name) {
  const { status, data } = await req('POST', '/api/auth/register', {
    body: { name, email: `${name}${randomUUID()}@test.com`, password: 'secreto123' },
  })
  assert.equal(status, 201, JSON.stringify(data))
  return { token: data.token, id: data.user._id }
}

/** Mensaje entrante firmado como lo firma Meta. Devuelve la respuesta enviada. */
async function whatsapp(text) {
  const body = JSON.stringify({
    entry: [{ changes: [{ field: 'messages', value: {
      metadata: { phone_number_id: '111' },
      contacts: [{ profile: { name: 'Camila' }, wa_id: '573001112233' }],
      messages: [{
        from: '573001112233',
        id: `wamid.${randomUUID()}`,
        timestamp: String(Math.floor(Date.now() / 1000)),
        type: 'text',
        text: { body: text },
      }],
    } }] }],
  })
  const signature = createHmac('sha256', ENV.WHATSAPP_APP_SECRET).update(body).digest('hex')
  const before = sent.length
  const { status } = await req('POST', '/api/whatsapp/webhook', {
    body,
    headers: { 'X-Hub-Signature-256': `sha256=${signature}` },
  })
  assert.equal(status, 200)
  for (let i = 0; i < 200 && sent.length === before; i += 1) {
    await processWhatsAppInbound()
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  assert.equal(sent.length, before + 1, 'WhatsApp no recibió respuesta')
  return sent.at(-1).text
}

before(async () => {
  Object.assign(process.env, ENV)
  await mongoose.connect(process.env.MONGODB_URI)
  await mongoose.connection.dropDatabase()
  await Promise.all([User.init(), Subscription.init(), WhatsAppInbound.init()])
  server = app.listen(0)
  await new Promise((resolve) => server.once('listening', resolve))
  base = `http://127.0.0.1:${server.address().port}`
})

after(async () => {
  setWhatsAppAgentDeps()
  await new Promise((resolve) => server.close(resolve))
  await mongoose.disconnect()
  for (const [key, value] of Object.entries(previousEnv)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
})

test('de la cuenta nueva al pago, con una reserva por WhatsApp', async () => {
  // 1. El barbero se activa.
  const barber = await register('barbero')
  const { token } = barber
  await req('PATCH', '/api/auth/role', { token, body: { role: 'barber' } })
  await req('PUT', '/api/profile/me', {
    token,
    body: { professionalName: 'Barbero Venta', phone: '3009998877', location: 'San Gil', description: 'Cortes' },
  })
  const published = await req('PATCH', '/api/profile/me/complete', { token })
  assert.equal(published.status, 200, JSON.stringify(published.data))
  process.env.WHATSAPP_AGENT_SLUG = published.data.profile.slug

  const created = await req('POST', '/api/services', {
    token,
    body: { name: 'Corte', price: 25000, durationMinutes: 30 },
  })
  const serviceId = created.data.service._id
  await req('PUT', '/api/schedule/me', {
    token,
    body: { days: { mon: { isWorkingDay: true, blocks: [{ start: '09:00', end: '18:00' }], breaks: [] } } },
  })
  const trial = await req('GET', '/api/subscription/me', { token })
  assert.equal(trial.data.subscription.status, 'trial')

  // 2. Una clienta reserva escribiendo por WhatsApp.
  const date = futureWeekday(1)
  const call = (name, args) => ({
    candidates: [{ content: { parts: [{ functionCall: { name, args } }] } }],
  })
  const modelTurns = [
    call('check_availability', { serviceId, date }),
    call('book_appointment', { serviceId, date, start: '10:00' }),
    { candidates: [{ content: { parts: [{ text: 'Listo, Camila.' }] } }] },
  ]
  setWhatsAppAgentDeps({
    send: async (job) => { sent.push(job) },
    think: (turn) => runAgent({ ...turn, transport: async () => modelTurns.shift() }),
  })
  assert.equal(await whatsapp('Sí, el lunes a las 10'), 'Listo, Camila.')

  const agenda = await req('GET', `/api/appointments?from=${date}&to=${date}`, { token })
  assert.equal(agenda.data.appointments.length, 1)
  const [appointment] = agenda.data.appointments
  assert.equal(appointment.source, 'agent')
  assert.equal(appointment.localStart, '10:00')
  assert.equal(appointment.clientSnapshot.name, 'Camila')

  // 3. El administrador registra el pago del barbero.
  const admin = await register('admin')
  await User.updateOne({ _id: admin.id }, { role: 'admin' })
  const paid = await req('POST', `/api/admin/users/${barber.id}/payments`, {
    token: admin.token,
    body: { requestId: randomUUID(), amount: 30000, months: 1, method: 'nequi' },
  })
  assert.equal(paid.data.subscription.status, 'active')

  // 4. Al vencerse, WhatsApp avisa sin ofrecer un enlace que tampoco funciona.
  await Subscription.updateOne(
    { owner: barber.id },
    { trialEndsAt: addDays(new Date(), -40), paidUntil: addDays(new Date(), -10) }
  )
  const paused = await whatsapp('Quiero otra cita')
  assert.match(paused, /no está recibiendo reservas/)
  assert.doesNotMatch(paused, /\/reservar/)
})
