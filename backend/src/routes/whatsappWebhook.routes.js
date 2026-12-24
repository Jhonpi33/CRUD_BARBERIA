/*
  Webhook de WhatsApp Cloud API (Meta): por aquí entran los mensajes.

  Es público porque lo llama Meta, así que cada POST debe traer la firma
  HMAC-SHA256 del cuerpo exacto, hecha con el App Secret. Por eso se monta
  antes de express.json(): la firma se calcula sobre los bytes originales.
*/
import { createHmac, timingSafeEqual } from 'node:crypto'
import express, { Router } from 'express'
import {
  isWhatsAppAgentConfigured,
  processWhatsAppInbound,
  storeInbound,
} from '../services/whatsappAgent.js'

const router = Router()

function safeEqual(a, b) {
  const left = Buffer.from(String(a))
  const right = Buffer.from(String(b))
  return left.length === right.length && timingSafeEqual(left, right)
}

router.use((_req, res, next) => {
  if (!isWhatsAppAgentConfigured()) {
    return res.status(503).json({ message: 'El agente de WhatsApp no está configurado.' })
  }
  next()
})

/** Meta comprueba una vez que la dirección es nuestra. */
router.get('/', (req, res) => {
  const valid =
    req.query['hub.mode'] === 'subscribe' &&
    safeEqual(req.query['hub.verify_token'] || '', process.env.WHATSAPP_VERIFY_TOKEN)
  if (!valid) return res.sendStatus(403)
  res.type('text/plain').send(String(req.query['hub.challenge'] || ''))
})

router.post('/', express.raw({ type: 'application/json', limit: '3mb' }), async (req, res, next) => {
  try {
    if (!Buffer.isBuffer(req.body)) return res.sendStatus(400)
    const expected = `sha256=${createHmac('sha256', process.env.WHATSAPP_APP_SECRET)
      .update(req.body)
      .digest('hex')}`
    if (!safeEqual(req.get('x-hub-signature-256') || '', expected)) return res.sendStatus(401)

    let payload
    try {
      payload = JSON.parse(req.body.toString('utf8'))
    } catch {
      return res.sendStatus(400)
    }

    const stored = await storeInbound(payload)
    res.sendStatus(200)

    if (stored > 0) {
      processWhatsAppInbound().catch((err) => {
        console.error('[agente] error atendiendo mensajes:', err.code || 'error')
      })
    }
  } catch (err) {
    next(err)
  }
})

export default router
