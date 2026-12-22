import mongoose from 'mongoose'

/**
 * Mensaje que un cliente le escribió al número de WhatsApp del negocio.
 *
 * Cumple tres funciones a la vez:
 * - cola: se guarda antes de responderle 200 a Meta, así un reinicio no lo pierde;
 * - deduplicación: Meta reintenta entregas, y `messageId` es único;
 * - memoria: los mensajes ya respondidos son el historial de la conversación.
 */
const inboundSchema = new mongoose.Schema(
  {
    messageId: { type: String, required: true, unique: true, maxlength: 300 },
    // Teléfono del remitente o, si WhatsApp lo oculta, su identificador (BSUID).
    sender: { type: String, required: true, maxlength: 200 },
    // Solo dígitos. Vacío cuando WhatsApp no comparte el número.
    phone: { type: String, default: '', maxlength: 20 },
    name: { type: String, default: '', maxlength: 120 },
    slug: { type: String, required: true, maxlength: 80 },
    // Vacío si no era texto (audio, foto, etc.).
    text: { type: String, default: '', maxlength: 1000 },
    reply: { type: String, default: '', maxlength: 4096 },
    sentAt: { type: Date, required: true },
    status: {
      type: String,
      enum: ['received', 'processing', 'answered', 'skipped', 'failed'],
      default: 'received',
    },
    attempts: { type: Number, default: 0, min: 0 },
    claimedAt: { type: Date, default: null },
    lastErrorCode: { type: String, default: '', maxlength: 40 },
  },
  { timestamps: true }
)

inboundSchema.index({ status: 1, sentAt: 1 })
inboundSchema.index({ sender: 1, slug: 1, sentAt: 1 })
// Las conversaciones se borran solas a los 30 días.
inboundSchema.index({ createdAt: 1 }, { expireAfterSeconds: 30 * 24 * 60 * 60 })

export const WhatsAppInbound = mongoose.model('WhatsAppInbound', inboundSchema)
