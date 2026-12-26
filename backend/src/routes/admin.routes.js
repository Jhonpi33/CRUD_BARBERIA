import { Router } from 'express'
import { body, param, query } from 'express-validator'

import { validate } from '../middleware/validate.js'
import { requireAuth, requireRole } from '../middleware/auth.js'
import { User, ROLES } from '../models/User.js'
import { Subscription } from '../models/Subscription.js'
import { PAYMENT_METHODS } from '../utils/billing.js'
import { adminSubscriptionView } from '../services/subscriptionService.js'
import {
  adminBillingOverview,
  adminRecordPayment,
  adminSetSuspension,
  adminVoidPayment,
} from '../controllers/subscription.controller.js'

const router = Router()

/** Lista cuentas para la revisión del piloto. Solo visible para administradores. */
router.get(
  '/users',
  requireAuth,
  requireRole('admin'),
  validate([
    query('limit').optional().isInt({ min: 1, max: 100 }).toInt(),
    query('search').optional().trim().isLength({ max: 80 }),
  ]),
  async (req, res, next) => {
    try {
      const limit = Number(req.query.limit) || 50
      const search = String(req.query.search || '').trim()
      const filter = search
        ? {
            $or: [
              { name: { $regex: escapeRegex(search), $options: 'i' } },
              { email: { $regex: escapeRegex(search), $options: 'i' } },
            ],
          }
        : {}

      const [users, total] = await Promise.all([
        User.find(filter)
          .select('name email role emailVerifiedAt suspendedAt createdAt')
          .sort({ createdAt: -1, _id: -1 })
          .limit(limit)
          .lean(),
        User.countDocuments(filter),
      ])

      const subscriptions = await Subscription.find({
        owner: { $in: users.map((user) => user._id) },
      }).lean()
      const byOwner = new Map(subscriptions.map((s) => [String(s.owner), s]))

      res.json({
        users: users.map((user) => ({
          id: String(user._id),
          name: user.name,
          email: user.email,
          role: user.role,
          emailVerified: user.emailVerifiedAt !== null,
          suspendedAt: user.suspendedAt ?? null,
          createdAt: user.createdAt,
          subscription: adminSubscriptionView(byOwner.get(String(user._id))),
        })),
        total,
        limit,
      })
    } catch (err) {
      next(err)
    }
  }
)

/**
 * Asignación CONTROLADA de roles (admin y barber_employee).
 * Requiere un usuario con rol admin autenticado; el frontend normal no llama aquí.
 */
router.patch(
  '/users/:id/role',
  requireAuth,
  requireRole('admin'),
  validate([
    body('role')
      .isString()
      .withMessage('El rol es obligatorio')
      .isIn(ROLES)
      .withMessage(`Rol inválido. Valores permitidos: ${ROLES.join(', ')}`),
  ]),
  async (req, res, next) => {
    try {
      const user = await User.findByIdAndUpdate(
        req.params.id,
        { role: req.body.role, roleAssignedAt: new Date() },
        { returnDocument: 'after', runValidators: true }
      )

      if (!user) {
        return res.status(404).json({ message: 'Usuario no encontrado' })
      }

      res.json({ user: user.toJSON() })
    } catch (err) {
      next(err)
    }
  }
)

router.get('/billing', requireAuth, requireRole('admin'), adminBillingOverview)

/** Registra un pago que el administrador ya recibió (Nequi, efectivo, etc.). */
router.post(
  '/users/:id/payments',
  requireAuth,
  requireRole('admin'),
  validate([
    body('requestId').isUUID().withMessage('Identificador de pago inválido'),
    body('amount')
      .isInt({ min: 0, max: 10000000 })
      .withMessage('El valor debe ser un número entero en pesos')
      .toInt(),
    body('months')
      .isInt({ min: 1, max: 12 })
      .withMessage('Los meses deben estar entre 1 y 12')
      .toInt(),
    body('method').isIn(PAYMENT_METHODS).withMessage('Medio de pago inválido'),
    body('reference')
      .optional()
      .isString()
      .trim()
      .isLength({ max: 80 })
      .withMessage('La referencia admite hasta 80 caracteres'),
  ]),
  adminRecordPayment
)

/** Bloquea o reactiva a mano una cuenta que no ha pagado. */
router.patch(
  '/users/:id/suspension',
  requireAuth,
  requireRole('admin'),
  validate([
    body('suspended')
      .isBoolean({ strict: true })
      .withMessage('Indica si la cuenta queda bloqueada'),
  ]),
  adminSetSuspension
)

router.delete(
  '/users/:id/payments/:requestId',
  requireAuth,
  requireRole('admin'),
  validate([param('requestId').isUUID().withMessage('Identificador de pago inválido')]),
  adminVoidPayment
)

export default router

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
