import { Router } from 'express'
import { requireSession, requireRole } from '../middleware/auth.js'
import { mySubscription } from '../controllers/subscription.controller.js'

const router = Router()

/** GET /api/subscription/me — plan de Elysia del barbero o la barbería. */
router.get('/me', requireSession, requireRole('barber', 'barbershop_owner'), mySubscription)

export default router
