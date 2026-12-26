import mongoose from 'mongoose'
import { PAYMENT_METHODS } from '../utils/billing.js'

const paymentSchema = new mongoose.Schema(
  {
    // La genera el panel del administrador: evita registrar dos veces un pago.
    requestId: { type: String, required: true, maxlength: 64 },
    amount: { type: Number, required: true, min: 0 },
    months: { type: Number, required: true, min: 1, max: 12 },
    method: { type: String, enum: PAYMENT_METHODS, required: true },
    reference: { type: String, trim: true, maxlength: 80, default: '' },
    paidAt: { type: Date, required: true },
    coversFrom: { type: Date, required: true },
    coversUntil: { type: Date, required: true },
    recordedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { _id: false }
)

/**
 * Plan de Elysia de un barbero o barbería. Un documento por propietario.
 *
 * El estado (prueba, activo, vencido) NO se guarda: se calcula con las fechas
 * en `utils/billing.js`, así nunca queda desactualizado.
 *
 * `optimisticConcurrency` hace que dos pagos guardados a la vez no se pisen.
 */
const subscriptionSchema = new mongoose.Schema(
  {
    owner: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      unique: true,
      immutable: true,
    },
    trialEndsAt: { type: Date, required: true },
    paidUntil: { type: Date, default: null },
    payments: { type: [paymentSchema], default: () => [] },
  },
  { timestamps: true, optimisticConcurrency: true }
)

export const Subscription = mongoose.model('Subscription', subscriptionSchema)
