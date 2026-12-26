import { Router } from 'express'
import { body } from 'express-validator'

import { validate } from '../middleware/validate.js'
import { requireAuth, requireRole } from '../middleware/auth.js'
import {
  listTimeBlocks,
  createTimeBlock,
  deleteTimeBlock,
} from '../controllers/timeBlock.controller.js'

const router = Router()

router.use(requireAuth, requireRole('barber', 'barbershop_owner'))

/** GET /api/time-blocks?from=YYYY-MM-DD&to=YYYY-MM-DD */
router.get('/', listTimeBlocks)

/** POST /api/time-blocks — fechas y horas se validan juntas en el controlador. */
router.post(
  '/',
  validate([
    body('reason')
      .optional()
      .isString()
      .trim()
      .isLength({ max: 120 })
      .withMessage('El motivo admite máximo 120 caracteres'),
  ]),
  createTimeBlock
)

/** DELETE /api/time-blocks/:id */
router.delete('/:id', deleteTimeBlock)

export default router
