/*
  Canal de WhatsApp del agente de IA: recibe, piensa y responde.

  El negocio lo fija WHATSAPP_AGENT_SLUG y el teléfono sale solo del remitente
  que entrega Meta (con la firma ya comprobada), nunca del texto del mensaje.
*/
import { WhatsAppInbound } from '../models/WhatsAppInbound.js'
import { isWhatsAppConfigured } from './whatsappCloud.js'
import { runAgent, BookingError } from './agent/gemini.js'

const MAX_ATTEMPTS = 3
const STALE_CLAIM_MS = 2 * 60 * 1000
/** Pasadas 24 h WhatsApp ya no deja responder con texto libre. */
const REPLY_WINDOW_MS = 23 * 60 * 60 * 1000
const HISTORY_WINDOW_MS = 24 * 60 * 60 * 1000
const HISTORY_TURNS = 5
/** Tope por persona: evita que alguien dispare el gasto de IA y de WhatsApp. */
const MAX_PER_HOUR = 40
const MAX_CONVERSATIONS = 5

const TEXT_ONLY_REPLY = 'Por ahora solo puedo leer mensajes de texto. ¿Me lo escribes, por favor?'

const defaults = { send: sendText, think: runAgent }
let deps = { ...defaults }
const activeSenders = new Set()

/** Permite simular el envío y el modelo en los tests. */
export function setWhatsAppAgentDeps(next) {
  deps = { ...defaults, ...next }
}

/** Variables que faltan para que el agente pueda atender. */
export function missingAgentConfig(env = process.env) {
  const missing = [
    'WHATSAPP_APP_SECRET',
    'WHATSAPP_VERIFY_TOKEN',
    'WHATSAPP_AGENT_SLUG',
    'GEMINI_API_KEY',
  ].filter((key) => !env[key])
  if (!isWhatsAppConfigured(env)) {
    missing.unshift('WHATSAPP_ACCESS_TOKEN, WHATSAPP_PHONE_NUMBER_ID y WHATSAPP_GRAPH_API_VERSION')
  }
  return missing
}

export function isWhatsAppAgentConfigured(env = process.env) {
  return missingAgentConfig(env).length === 0
}

/** Saca los mensajes de un aviso de Meta; ignora estados de entrega y otros números. */
export function parseInbound(payload, env = process.env) {
  const found = []
  for (const entry of payload?.entry || []) {
    for (const change of entry?.changes || []) {
      const value = change?.value
      if (change?.field !== 'messages') continue
      if (String(value?.metadata?.phone_number_id) !== env.WHATSAPP_PHONE_NUMBER_ID) continue

      for (const message of value.messages || []) {
        const sender = message?.from || message?.from_user_id
        // Las reacciones y los avisos del sistema no esperan respuesta.
        if (!sender || !message.id || ['reaction', 'system'].includes(message.type)) continue

        const contact = (value.contacts || []).find(
          (c) => c?.wa_id === message.from || c?.user_id === message.from_user_id
        )
        const seconds = Number(message.timestamp)
        found.push({
          messageId: String(message.id),
          sender: String(sender),
          phone: String(message.from || '').replace(/\D/g, ''),
          name: String(contact?.profile?.name || '').trim().slice(0, 120),
          slug: env.WHATSAPP_AGENT_SLUG,
          text: message.type === 'text' ? String(message.text?.body || '').trim().slice(0, 1000) : '',
          sentAt: seconds > 0 ? new Date(seconds * 1000) : new Date(),
        })
      }
    }
  }
  return found
}

/** Guarda los mensajes nuevos. Lanza si la BD falla, para que Meta reintente. */
export async function storeInbound(payload) {
  const messages = parseInbound(payload)
  for (const message of messages) {
    try {
      await WhatsAppInbound.updateOne(
        { messageId: message.messageId },
        { $setOnInsert: message },
        { upsert: true }
      )
    } catch (err) {
      // Dos entregas simultáneas del mismo mensaje: ya quedó guardado.
      if (err?.code !== 11000) throw err
    }
  }
  return messages.length
}

function pendingFilter(now) {
  return {
    $or: [
      { status: 'received' },
      { status: 'processing', claimedAt: { $lte: new Date(now.getTime() - STALE_CLAIM_MS) } },
    ],
  }
}

/**
 * Atiende lo pendiente. Las personas se atienden en paralelo, pero los
 * mensajes de una misma persona van en orden. Pensado para una sola instancia.
 */
export async function processWhatsAppInbound({ now = new Date() } = {}) {
  if (!isWhatsAppAgentConfigured()) return
  const senders = await WhatsAppInbound.distinct('sender', pendingFilter(now))
  const free = senders
    .filter((sender) => !activeSenders.has(sender))
    .slice(0, Math.max(0, MAX_CONVERSATIONS - activeSenders.size))
  if (free.length === 0) return

  for (const sender of free) activeSenders.add(sender)
  await Promise.all(
    free.map(async (sender) => {
      try {
        while (await attendNext(sender)) { /* sigue con el siguiente mensaje */ }
      } finally {
        activeSenders.delete(sender)
      }
    })
  )
  // Alguien pudo escribir, o quedar en espera, mientras se atendía a los demás.
  await processWhatsAppInbound()
}

/** Atiende el mensaje más antiguo de una persona. Devuelve false si debe parar. */
async function attendNext(sender) {
  const now = new Date()
  const message = await WhatsAppInbound.findOneAndUpdate(
    { sender, ...pendingFilter(now) },
    { $set: { status: 'processing', claimedAt: now }, $inc: { attempts: 1 } },
    { returnDocument: 'after', sort: { sentAt: 1, _id: 1 } }
  )
  if (!message) return false

  const finish = (fields) =>
    WhatsAppInbound.updateOne({ _id: message._id }, { $set: { claimedAt: null, ...fields } })

  if (now - message.sentAt > REPLY_WINDOW_MS) {
    await finish({ status: 'skipped', lastErrorCode: 'TOO_OLD' })
    return true
  }
  const lastHour = await WhatsAppInbound.countDocuments({
    sender,
    sentAt: { $gt: new Date(message.sentAt.getTime() - 60 * 60 * 1000), $lte: message.sentAt },
  })
  if (lastHour > MAX_PER_HOUR) {
    await finish({ status: 'skipped', lastErrorCode: 'RATE_LIMIT' })
    return true
  }

  try {
    // Si solo había fallado el envío, se reenvía lo mismo sin volver a pensar
    // (y sin arriesgarse a agendar dos veces).
    if (!message.reply) {
      message.reply = (await composeReply(message)).slice(0, 4096)
      await WhatsAppInbound.updateOne({ _id: message._id }, { $set: { reply: message.reply } })
    }
    await deps.send({ sender, phone: message.phone, text: message.reply })
    await finish({ status: 'answered', lastErrorCode: '' })
    return true
  } catch (err) {
    const code = String(err?.code || 'ERROR').slice(0, 40)
    const permanent = /^HTTP_4(?!29$)\d\d$/.test(code) || message.attempts >= MAX_ATTEMPTS
    console.error('[agente] no se pudo responder un mensaje de WhatsApp:', code)
    // Si es pasajero se deja reclamado: vence a los 2 minutos y se reintenta.
    if (permanent) await finish({ status: 'failed', lastErrorCode: code })
    else await WhatsAppInbound.updateOne({ _id: message._id }, { $set: { lastErrorCode: code } })
    return permanent
  }
}

async function composeReply(message) {
  if (!message.text) return TEXT_ONLY_REPLY

  const previous = await WhatsAppInbound.find({
    sender: message.sender,
    slug: message.slug,
    status: 'answered',
    text: { $ne: '' },
    sentAt: { $gt: new Date(message.sentAt.getTime() - HISTORY_WINDOW_MS), $lte: message.sentAt },
  })
    .sort({ sentAt: -1, _id: -1 })
    .limit(HISTORY_TURNS)
    .lean()

  try {
    const { reply } = await deps.think({
      message: message.text,
      context: { slug: message.slug, phone: message.phone, name: message.name },
      history: previous.reverse().flatMap((m) => [
        { role: 'user', text: m.text },
        { role: 'model', text: m.reply },
      ]),
    })
    return reply
  } catch (err) {
    // Con el plan vencido el enlace de reservas también está en pausa: no sirve ofrecerlo.
    if (err instanceof BookingError && err.code === 'BOOKINGS_PAUSED') return err.message
    console.error('[agente] el asistente no pudo contestar:', err?.code || err?.name || 'error')
    return unavailableReply(message.slug)
  }
}

/** Si la IA falla, la persona igual recibe una forma de reservar. */
function unavailableReply(slug) {
  const base = process.env.CLIENT_URL || ''
  const link = base.startsWith('https://')
    ? ` Puedes reservar aquí: ${base.replace(/\/+$/, '')}/u/${slug}/reservar`
    : ' Escríbeme de nuevo en unos minutos.'
  return `Perdona, en este momento no puedo atenderte por aquí.${link}`
}

async function sendText({ sender, phone, text }) {
  const response = await fetch(
    `https://graph.facebook.com/${process.env.WHATSAPP_GRAPH_API_VERSION}/${process.env.WHATSAPP_PHONE_NUMBER_ID}/messages`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${process.env.WHATSAPP_ACCESS_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        // Quien oculta su número se identifica con `recipient` en vez de `to`.
        ...(phone ? { to: phone } : { recipient: sender }),
        type: 'text',
        text: { body: text },
      }),
      signal: AbortSignal.timeout(12000),
    }
  )
  if (!response.ok) {
    const error = new Error('WhatsApp Cloud API rechazó la respuesta')
    error.code = `HTTP_${response.status}`
    throw error
  }
}
