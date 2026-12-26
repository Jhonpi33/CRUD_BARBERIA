/*
  Plan de Elysia: prueba gratis, pagos registrados a mano por el administrador
  y, si está activado, pausa de reservas para cuentas vencidas.
*/
import { Subscription } from '../models/Subscription.js'
import { User } from '../models/User.js'
import {
  MONTHLY_PRICE_COP,
  TRIAL_DAYS,
  GRACE_DAYS,
  accessUntil,
  addDays,
  addMonths,
  billingEnforced,
  billingPaymentLink,
  daysLeft,
  subscriptionStatus,
} from '../utils/billing.js'

export class SubscriptionError extends Error {
  constructor(status, message, code) {
    super(message)
    this.name = 'SubscriptionError'
    this.status = status
    this.code = code
  }
}

/**
 * Devuelve el plan del dueño; si no tiene, empieza su prueba ahora.
 * Las cuentas anteriores a esta función también reciben la prueba completa.
 */
export async function ensureSubscription(ownerId, now = new Date()) {
  try {
    return await Subscription.findOneAndUpdate(
      { owner: ownerId },
      { $setOnInsert: { trialEndsAt: addDays(now, TRIAL_DAYS) } },
      { returnDocument: 'after', upsert: true, setDefaultsOnInsert: true }
    )
  } catch (err) {
    // Dos peticiones simultáneas: la otra ya lo creó.
    if (err?.code === 11000) return Subscription.findOne({ owner: ownerId })
    throw err
  }
}

/** Resumen del estado, sin el detalle de los pagos. */
export function subscriptionSummary(subscription, now = new Date()) {
  return {
    status: subscriptionStatus(subscription, now),
    daysLeft: daysLeft(subscription, now),
    accessUntil: accessUntil(subscription),
    trialEndsAt: subscription.trialEndsAt,
    paidUntil: subscription.paidUntil,
  }
}

/** Lo que ve el barbero en "Mi plan". */
export function ownerSubscriptionView(subscription, now = new Date()) {
  return {
    ...subscriptionSummary(subscription, now),
    monthlyPrice: MONTHLY_PRICE_COP,
    graceDays: GRACE_DAYS,
    pausesBookings: billingEnforced(),
    paymentLink: billingPaymentLink(),
    paymentInfo: process.env.BILLING_PAYMENT_INFO || '',
    supportWhatsapp: process.env.BILLING_WHATSAPP || '',
    payments: [...subscription.payments].reverse().map((p) => ({
      amount: p.amount,
      months: p.months,
      method: p.method,
      reference: p.reference,
      paidAt: p.paidAt,
      coversUntil: p.coversUntil,
    })),
  }
}

/** Lo que ve el administrador en cada cuenta (null si aún no empezó la prueba). */
export function adminSubscriptionView(subscription, now = new Date()) {
  if (!subscription) return null
  const last = subscription.payments?.at(-1)
  return {
    ...subscriptionSummary(subscription, now),
    lastPayment: last
      ? {
          requestId: last.requestId,
          amount: last.amount,
          months: last.months,
          method: last.method,
          paidAt: last.paidAt,
        }
      : null,
  }
}

async function saveSubscription(subscription) {
  try {
    await subscription.save()
    return subscription
  } catch (err) {
    if (err?.name === 'VersionError') {
      throw new SubscriptionError(
        409,
        'El plan cambió mientras guardabas. Actualiza e inténtalo de nuevo.',
        'SUBSCRIPTION_CHANGED'
      )
    }
    throw err
  }
}

/**
 * Registra un pago ya recibido y extiende el plan.
 * Quien paga antes de vencer no pierde los días que le quedaban.
 */
export async function recordPayment(
  { ownerId, adminId, requestId, amount, months, method, reference = '' },
  now = new Date()
) {
  const subscription = await ensureSubscription(ownerId, now)
  if (subscription.payments.some((p) => p.requestId === requestId)) return subscription

  const coversFrom = new Date(Math.max(now.getTime(), accessUntil(subscription).getTime()))
  const coversUntil = addMonths(coversFrom, months)
  subscription.payments.push({
    requestId,
    amount,
    months,
    method,
    reference,
    paidAt: now,
    coversFrom,
    coversUntil,
    recordedBy: adminId,
  })
  subscription.paidUntil = coversUntil
  return saveSubscription(subscription)
}

/** Anula el último pago (por si se registró en la cuenta o con el valor equivocado). */
export async function voidLastPayment({ ownerId, requestId }) {
  const subscription = await Subscription.findOne({ owner: ownerId })
  const last = subscription?.payments.at(-1)
  if (!last || last.requestId !== requestId) {
    throw new SubscriptionError(409, 'Solo se puede anular el último pago registrado.', 'NOT_LAST_PAYMENT')
  }
  subscription.payments.pop()
  subscription.paidUntil = subscription.payments.at(-1)?.coversUntil ?? null
  return saveSubscription(subscription)
}

/**
 * Bloquea o reactiva una cuenta a mano. No borra nada ni cancela citas: el
 * dueño solo conserva Mi plan y la lista de las citas que ya tenía.
 */
export async function setSuspended(ownerId, suspended, now = new Date()) {
  const suspendedAt = suspended ? now : null
  await User.updateOne({ _id: ownerId }, { $set: { suspendedAt } })
  return suspendedAt
}

/**
 * ¿Puede recibir reservas nuevas? Una cuenta sin plan registrado no se pausa
 * sola: su prueba empieza cuando el dueño entra al panel.
 */
export async function canReceiveBookings(ownerId, now = new Date()) {
  if (await User.exists({ _id: ownerId, suspendedAt: { $ne: null } })) return false
  if (!billingEnforced()) return true
  const subscription = await Subscription.findOne({ owner: ownerId })
    .select('trialEndsAt paidUntil')
    .lean()
  return !subscription || subscriptionStatus(subscription, now) !== 'expired'
}

/** Totales para el panel del administrador. */
export async function billingOverview(now = new Date()) {
  const subscriptions = await Subscription.find()
    .select('trialEndsAt paidUntil payments.amount payments.paidAt')
    .lean()
  // Mes calendario de Colombia (UTC-5 todo el año).
  const local = new Date(now.getTime() - 5 * 60 * 60 * 1000)
  const monthStart = new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), 1, 5))

  const overview = { active: 0, trial: 0, grace: 0, expired: 0, collectedThisMonth: 0 }
  for (const subscription of subscriptions) {
    overview[subscriptionStatus(subscription, now)] += 1
    for (const payment of subscription.payments || []) {
      if (payment.paidAt >= monthStart) overview.collectedThisMonth += payment.amount
    }
  }
  return overview
}
