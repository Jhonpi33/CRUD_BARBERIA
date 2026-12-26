import mongoose from 'mongoose'
import { User } from '../models/User.js'
import {
  SubscriptionError,
  adminSubscriptionView,
  billingOverview,
  ensureSubscription,
  ownerSubscriptionView,
  recordPayment,
  setSuspended,
  voidLastPayment,
} from '../services/subscriptionService.js'

const PAYING_ROLES = ['barber', 'barbershop_owner']

/** GET /api/subscription/me — plan del usuario autenticado. */
export async function mySubscription(req, res, next) {
  try {
    const subscription = await ensureSubscription(req.user._id)
    res.json({
      subscription: {
        ...ownerSubscriptionView(subscription),
        suspended: Boolean(req.user.suspendedAt),
      },
    })
  } catch (err) {
    next(err)
  }
}

/** GET /api/admin/billing — cuántas cuentas pagan y cuánto entró este mes. */
export async function adminBillingOverview(_req, res, next) {
  try {
    res.json({ overview: await billingOverview() })
  } catch (err) {
    next(err)
  }
}

/** Cuenta que puede tener plan, o null si el id no corresponde a una. */
async function payingUser(id) {
  if (!mongoose.Types.ObjectId.isValid(id)) return null
  return User.findOne({ _id: id, role: { $in: PAYING_ROLES } }).select('_id')
}

/** POST /api/admin/users/:id/payments — registra un pago ya recibido. */
export async function adminRecordPayment(req, res, next) {
  try {
    const owner = await payingUser(req.params.id)
    if (!owner) return res.status(404).json({ message: 'Esa cuenta no tiene un plan' })

    const { requestId, amount, months, method, reference } = req.body
    const subscription = await recordPayment({
      ownerId: owner._id,
      adminId: req.user._id,
      requestId,
      amount,
      months,
      method,
      reference,
    })
    // Pagar reactiva la cuenta: el administrador no tiene que hacerlo aparte.
    const suspendedAt = await setSuspended(owner._id, false)
    res.status(201).json({ subscription: adminSubscriptionView(subscription), suspendedAt })
  } catch (err) {
    respondError(err, res, next)
  }
}

/** PATCH /api/admin/users/:id/suspension — { suspended } bloquea o reactiva la cuenta. */
export async function adminSetSuspension(req, res, next) {
  try {
    const owner = await payingUser(req.params.id)
    if (!owner) return res.status(404).json({ message: 'Esa cuenta no tiene un plan' })
    res.json({ suspendedAt: await setSuspended(owner._id, req.body.suspended) })
  } catch (err) {
    next(err)
  }
}

/** DELETE /api/admin/users/:id/payments/:requestId — anula el último pago. */
export async function adminVoidPayment(req, res, next) {
  try {
    const owner = await payingUser(req.params.id)
    if (!owner) return res.status(404).json({ message: 'Esa cuenta no tiene un plan' })

    const subscription = await voidLastPayment({
      ownerId: owner._id,
      requestId: req.params.requestId,
    })
    res.json({ subscription: adminSubscriptionView(subscription) })
  } catch (err) {
    respondError(err, res, next)
  }
}

function respondError(err, res, next) {
  if (err instanceof SubscriptionError) {
    return res.status(err.status).json({ message: err.message, code: err.code })
  }
  return next(err)
}
