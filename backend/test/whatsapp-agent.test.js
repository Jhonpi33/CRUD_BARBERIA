/*
  Canal de WhatsApp del agente: webhook firmado, cola y respuestas.
  El modelo y el envío a Meta se simulan; MongoDB es real.
*/
import './env.js'
import { test, describe, before, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import mongoose from 'mongoose'
import app from '../src/app.js'
import { WhatsAppInbound } from '../src/models/WhatsAppInbound.js'
import {
  missingAgentConfig,
  processWhatsAppInbound,
  setWhatsAppAgentDeps,
} from '../src/services/whatsappAgent.js'

const ENV = {
  WHATSAPP_ACCESS_TOKEN: 'token',
  WHATSAPP_PHONE_NUMBER_ID: '111',
  WHATSAPP_GRAPH_API_VERSION: 'v24.0',
  WHATSAPP_APP_SECRET: 'app-secret',
  WHATSAPP_VERIFY_TOKEN: 'verificame',
  WHATSAPP_AGENT_SLUG: 'barbero-wa',
  GEMINI_API_KEY: 'gemini',
  CLIENT_URL: 'https://elysia.test',
}
const previousEnv = Object.fromEntries(Object.keys(ENV).map((k) => [k, process.env[k]]))
let server
let url
let sent
let thought

function payload(messages, { phoneNumberId = '111', contacts } = {}) {
  return {
    object: 'whatsapp_business_account',
    entry: [{ id: '1', changes: [{ field: 'messages', value: {
      metadata: { phone_number_id: phoneNumberId },
      contacts: contacts || [{ profile: { name: 'Camila' }, wa_id: '573001112233' }],
      messages,
    } }] }],
  }
}

let counter = 0
function textMessage(body, extra = {}) {
  counter += 1
  return {
    from: '573001112233', id: `wamid.${counter}`,
    timestamp: String(Math.floor(Date.now() / 1000)),
    type: 'text', text: { body }, ...extra,
  }
}

function post(data, { secret = ENV.WHATSAPP_APP_SECRET } = {}) {
  const body = JSON.stringify(data)
  return fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Hub-Signature-256': `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`,
    },
    body,
  })
}

/** Espera a que no quede nada por atender. */
async function settle() {
  for (let i = 0; i < 100; i += 1) {
    await processWhatsAppInbound()
    if (!(await WhatsAppInbound.exists({ status: { $in: ['received', 'processing'] } }))) return
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  assert.fail('quedaron mensajes sin atender')
}

before(async () => {
  Object.assign(process.env, ENV)
  await mongoose.connect(process.env.MONGODB_URI)
  await mongoose.connection.dropDatabase()
  await WhatsAppInbound.init()
  await new Promise((resolve) => { server = app.listen(0, resolve) })
  url = `http://127.0.0.1:${server.address().port}/api/whatsapp/webhook`
})

beforeEach(async () => {
  await WhatsAppInbound.deleteMany({})
  sent = []
  thought = []
  setWhatsAppAgentDeps({
    send: async (job) => { sent.push(job) },
    think: async (turn) => { thought.push(turn); return { reply: `Respuesta a ${turn.message}` } },
  })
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

describe('Webhook de WhatsApp', () => {
  test('Meta verifica la dirección solo con el token correcto', async () => {
    const query = (token) => `${url}?hub.mode=subscribe&hub.verify_token=${token}&hub.challenge=12345`
    const ok = await fetch(query('verificame'))
    assert.equal(ok.status, 200)
    assert.equal(await ok.text(), '12345')
    assert.equal((await fetch(query('otro'))).status, 403)
  })

  test('rechaza mensajes sin firma válida', async () => {
    assert.equal((await post(payload([textMessage('hola')]), { secret: 'falso' })).status, 401)
    assert.equal(await WhatsAppInbound.countDocuments(), 0)
  })

  test('está apagado si falta configuración', async () => {
    delete process.env.GEMINI_API_KEY
    try {
      assert.deepEqual(missingAgentConfig(), ['GEMINI_API_KEY'])
      assert.equal((await post(payload([textMessage('hola')]))).status, 503)
    } finally {
      process.env.GEMINI_API_KEY = ENV.GEMINI_API_KEY
    }
  })
})

describe('Conversación por WhatsApp', () => {
  test('responde usando el teléfono del remitente y el negocio configurado', async () => {
    assert.equal((await post(payload([textMessage('quiero un corte')]))).status, 200)
    await settle()
    assert.deepEqual(sent, [
      { sender: '573001112233', phone: '573001112233', text: 'Respuesta a quiero un corte' },
    ])
    assert.deepEqual(thought[0].context, { slug: 'barbero-wa', phone: '573001112233', name: 'Camila' })
  })

  test('una entrega repetida de Meta se responde una sola vez', async () => {
    const data = payload([textMessage('hola')])
    await Promise.all([post(data), post(data)])
    await settle()
    await post(data)
    await settle()
    assert.equal(sent.length, 1)
  })

  test('mantiene el orden y recuerda lo hablado, separado por persona', async () => {
    await post(payload([textMessage('uno'), textMessage('dos'), textMessage('ajeno', { from: '573009998877' })]))
    await settle()
    const second = thought.find((t) => t.message === 'dos')
    assert.deepEqual(second.history, [
      { role: 'user', text: 'uno' },
      { role: 'model', text: 'Respuesta a uno' },
    ])
    assert.deepEqual(thought.find((t) => t.message === 'ajeno').history, [])
  })

  test('ignora otros números, reacciones y mensajes viejos', async () => {
    await post(payload([textMessage('hola')], { phoneNumberId: '222' }))
    await post(payload([textMessage('', { type: 'reaction' })]))
    await post(payload([textMessage('viejo', { timestamp: String(Math.floor(Date.now() / 1000) - 90000) })]))
    await settle()
    assert.equal(sent.length, 0)
  })

  test('pide texto cuando llega un audio', async () => {
    await post(payload([textMessage('', { type: 'audio' })]))
    await settle()
    assert.match(sent[0].text, /mensajes de texto/)
    assert.equal(thought.length, 0)
  })

  test('atiende a quien oculta su número', async () => {
    await post(payload(
      [textMessage('hola', { from: undefined, from_user_id: 'CO.abc' })],
      { contacts: [{ profile: { name: 'Ana' }, user_id: 'CO.abc' }] }
    ))
    await settle()
    assert.equal(sent[0].sender, 'CO.abc')
    assert.equal(sent[0].phone, '')
    assert.equal(thought[0].context.name, 'Ana')
  })

  test('si la IA falla, ofrece el enlace de reservas', async () => {
    setWhatsAppAgentDeps({
      send: async (job) => { sent.push(job) },
      think: async () => { throw new Error('caída') },
    })
    await post(payload([textMessage('hola')]))
    await settle()
    assert.match(sent[0].text, /https:\/\/elysia\.test\/u\/barbero-wa\/reservar/)
  })

  test('si falla el envío, reintenta la misma respuesta sin volver a pensar', async () => {
    let failures = 1
    setWhatsAppAgentDeps({
      send: async (job) => {
        if (failures-- > 0) throw Object.assign(new Error('x'), { code: 'HTTP_503' })
        sent.push(job)
      },
      think: async (turn) => { thought.push(turn); return { reply: 'Listo' } },
    })
    await WhatsAppInbound.create({
      messageId: 'reintento', sender: '573001112233', phone: '573001112233',
      slug: 'barbero-wa', text: 'hola', sentAt: new Date(),
    })
    await processWhatsAppInbound()
    assert.equal(sent.length, 0)
    await WhatsAppInbound.updateOne({ messageId: 'reintento' }, { $set: { claimedAt: new Date(0) } })
    await processWhatsAppInbound()
    assert.equal(sent.length, 1)
    assert.equal(thought.length, 1)
  })

  test('limita los mensajes por hora de una misma persona', async () => {
    await post(payload(Array.from({ length: 43 }, (_, i) => textMessage(`m${i}`))))
    await settle()
    assert.equal(sent.length <= 40, true)
    assert.ok(await WhatsAppInbound.exists({ status: 'skipped', lastErrorCode: 'RATE_LIMIT' }))
  })
})
