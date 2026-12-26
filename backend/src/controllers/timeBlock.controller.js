import mongoose from 'mongoose'

import { Appointment } from '../models/Appointment.js'
import { Schedule } from '../models/Schedule.js'
import { TimeBlock } from '../models/TimeBlock.js'
import { BLOCKING_STATUSES } from '../utils/appointmentStatus.js'
import { isValidDate } from '../utils/availability.js'
import { calendarDateOf } from '../utils/booking.js'
import { timeToMinutes } from '../utils/scheduleValidation.js'

const MAX_DAYS = 366
const DAY_MS = 24 * 60 * 60 * 1000

/** Revisa el bloqueo pedido. Devuelve el mensaje de error, o null si es válido. */
function validateBlock({ fromDate, toDate, start, end }, today) {
  if (!isValidDate(fromDate) || !isValidDate(toDate)) return 'Elige fechas válidas'
  if (toDate < fromDate) return 'La fecha final no puede ser anterior a la inicial'
  if (toDate < today) return 'No puedes bloquear días que ya pasaron'
  if ((Date.parse(toDate) - Date.parse(fromDate)) / DAY_MS >= MAX_DAYS) {
    return 'El bloqueo no puede durar más de un año'
  }

  if (!start && !end) return null
  if (fromDate !== toDate) return 'Para bloquear solo unas horas elige un único día'
  const startMinutes = timeToMinutes(start)
  const endMinutes = timeToMinutes(end)
  if (startMinutes === null || endMinutes === null) return 'Elige la hora de inicio y la hora final'
  if (endMinutes <= startMinutes) return 'La hora final debe ser posterior a la inicial'
  return null
}

/** GET /api/time-blocks?from=YYYY-MM-DD&to=YYYY-MM-DD — bloqueos propios que tocan el rango. */
export async function listTimeBlocks(req, res, next) {
  try {
    const { from, to } = req.query
    if (!isValidDate(from) || !isValidDate(to)) {
      return res.status(422).json({ message: 'Usa fechas en formato YYYY-MM-DD' })
    }
    const timeBlocks = await TimeBlock.find({
      owner: req.user._id,
      fromDate: { $lte: to },
      toDate: { $gte: from },
    }).sort({ fromDate: 1, start: 1 })
    res.json({ timeBlocks })
  } catch (err) {
    next(err)
  }
}

/**
 * POST /api/time-blocks — { fromDate, toDate, start?, end?, reason? }
 *
 * Las citas que ya estaban en ese tiempo NO se cancelan: se devuelve cuántas
 * son para que el dueño decida qué hacer con cada una.
 */
export async function createTimeBlock(req, res, next) {
  try {
    const { fromDate, toDate, reason } = req.body
    const start = req.body.start || null
    const end = req.body.end || null

    const schedule = await Schedule.findOne({ owner: req.user._id }).select('timezone')
    const today = calendarDateOf(Date.now(), schedule?.timezone || 'America/Bogota')
    const problem = validateBlock({ fromDate, toDate, start, end }, today)
    if (problem) return res.status(422).json({ message: problem })

    const timeBlock = await TimeBlock.create({
      owner: req.user._id,
      fromDate,
      toDate,
      start,
      end,
      reason,
    })

    const affectedAppointments = await Appointment.countDocuments({
      owner: req.user._id,
      date: { $gte: fromDate, $lte: toDate },
      status: { $in: BLOCKING_STATUSES },
      endUtc: { $gt: new Date() },
      ...(start
        ? { startMinutes: { $lt: timeToMinutes(end) }, endMinutes: { $gt: timeToMinutes(start) } }
        : {}),
    })

    res.status(201).json({ timeBlock, affectedAppointments })
  } catch (err) {
    next(err)
  }
}

/** DELETE /api/time-blocks/:id — libera el tiempo bloqueado. */
export async function deleteTimeBlock(req, res, next) {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ message: 'Identificador de bloqueo inválido' })
    }
    const timeBlock = await TimeBlock.findOneAndDelete({
      _id: req.params.id,
      owner: req.user._id,
    })
    if (!timeBlock) return res.status(404).json({ message: 'Bloqueo no encontrado' })
    res.status(204).end()
  } catch (err) {
    next(err)
  }
}
