/*
  Servicio de reservas: la ÚNICA puerta para consultar disponibilidad y crear
  citas.

  Lo usan tres consumidores:
  1) La reserva pública (`/api/public/booking/:slug`) que ve el navegador.
  2) El agente de IA (WhatsApp / modo prueba), que agenda conversando.
  3) El dueño, cuando anota una cita a mano desde su agenda.

  Tener la lógica en un solo lugar garantiza que el bot respete exactamente
  las mismas reglas que la web: horario del dueño, descansos, margen de
  cambio de turno, huecos en el pasado y concurrencia atómica.

  La autorización sigue siendo la misma: el dueño SIEMPRE se deduce del slug
  del perfil o del token de sesión, nunca de un id que mande el cliente.
*/
import mongoose from 'mongoose'

import { Profile } from '../models/Profile.js'
import { Service } from '../models/Service.js'
import { Schedule } from '../models/Schedule.js'
import { Appointment } from '../models/Appointment.js'
import { TimeBlock } from '../models/TimeBlock.js'
import { Client, normalizePhone, phoneVariants } from '../models/Client.js'
import { Notification } from '../models/Notification.js'
import { User } from '../models/User.js'

import {
  computeAvailability,
  AvailabilityError,
  isValidDate,
  dayKeyFromDate,
} from '../utils/availability.js'
import {
  STEP_MINUTES,
  occupiedSlotKeys,
  busyRangesFromAppointments,
  busyRangesFromTimeBlocks,
  expandBusyRanges,
  filterBusySlots,
  isSlotInPast,
  filterPastSlots,
  DEFAULT_BUFFER_MINUTES,
} from '../utils/booking.js'
import { wallClockToUtc, utcToWallClock } from '../utils/timezone.js'
import { sendBookingEmail } from '../utils/mailer.js'
import { canReceiveBookings } from './subscriptionService.js'
import { getWhatsAppCapabilities, queueBookingWhatsApp } from './whatsappCloud.js'

/**
 * Error de negocio del servicio. El controlador lo traduce a HTTP; el agente
 * lo convierte en una frase para el cliente.
 */
export class BookingError extends Error {
  constructor(status, message, { code = null, errors = null } = {}) {
    super(message)
    this.name = 'BookingError'
    this.status = status
    this.code = code
    this.errors = errors
  }
}

/** Carga el perfil público (solo si el onboarding está completado). */
export async function loadBookableProfile(slug) {
  if (typeof slug !== 'string' || !/^[a-z0-9-]{1,80}$/.test(slug)) return null
  return Profile.findOne({ slug, completedAt: { $ne: null } })
}

/**
 * Perfil que hoy puede recibir reservas.
 * Lanza 404 si no está publicado y 403 si el plan del dueño está vencido.
 */
async function requireBookableProfile(slug) {
  const profile = await loadBookableProfile(slug)
  if (!profile) {
    throw new BookingError(404, 'Este perfil no acepta reservas en línea', {
      code: 'PROFILE_NOT_BOOKABLE',
    })
  }
  if (!(await canReceiveBookings(profile.owner))) {
    throw new BookingError(
      403,
      'Este barbero no está recibiendo reservas en línea por ahora. Comunícate directamente con el negocio.',
      { code: 'BOOKINGS_PAUSED' }
    )
  }
  return profile
}

/** Datos públicos mínimos del perfil para la página de reserva. */
export function publicProfileData(profile) {
  return {
    name: profile.professionalName || profile.businessName,
    type: profile.type,
    photoUrl: profile.photoUrl || profile.logoUrl || null,
    location: profile.location || null,
    phone: profile.phone || null,
    timezone: null, // se completa con el schedule en el endpoint de disponibilidad
    whatsappUpdatesAvailable: getWhatsAppCapabilities().clientUpdates,
  }
}

/**
 * Perfil + servicios activos para reservar.
 * Lanza 404 si el perfil no acepta reservas.
 */
export async function getBookingInfo(slug) {
  const profile = await requireBookableProfile(slug)

  const services = await Service.find({ owner: profile.owner, isActive: true })
    .sort({ durationMinutes: 1, name: 1 })
    .select('name description price durationMinutes bufferMinutes')

  return { profile, services }
}

/** Lanza el error de negocio si la fecha no es un día real. */
function assertDate(date) {
  if (isValidDate(date)) return
  throw new BookingError(422, 'Fecha inválida', {
    code: 'INVALID_DATE',
    errors: [{ path: 'date', message: 'Usa una fecha real en formato YYYY-MM-DD' }],
  })
}

/** El servicio debe pertenecer al dueño y estar ACTIVO. */
async function requireActiveService(ownerId, serviceId) {
  if (typeof serviceId !== 'string' || !mongoose.Types.ObjectId.isValid(serviceId)) {
    throw new BookingError(400, 'Identificador de servicio inválido', {
      code: 'INVALID_SERVICE_ID',
    })
  }
  const service = await Service.findOne({ _id: serviceId, owner: ownerId, isActive: true })
  if (!service) {
    throw new BookingError(404, 'Este servicio no está disponible', {
      code: 'SERVICE_NOT_AVAILABLE',
    })
  }
  return service
}

/** Día sin límites de horario, para cuando el dueño decide atender fuera de él. */
const ANY_TIME_DAY = {
  isWorkingDay: true,
  blocks: [{ start: '00:00', end: '23:59' }],
  breaks: [],
}

/**
 * Huecos de un día según el horario (`offered`) y los que siguen libres tras
 * descontar citas y bloqueos (`free`). No descuenta los que ya pasaron.
 *
 * `anyTime` ignora el horario y los bloqueos del dueño, nunca sus citas.
 */
async function daySlots({ ownerId, service, date, anyTime = false }) {
  const [schedule, appointments, timeBlocks] = await Promise.all([
    Schedule.findOne({ owner: ownerId }),
    // Citas que ya ocupan espacio (pending/confirmed) en esa fecha.
    Appointment.find({
      owner: ownerId,
      date,
      status: { $in: ['pending', 'confirmed'] },
    }).select('startMinutes endMinutes'),
    anyTime
      ? []
      : TimeBlock.find({ owner: ownerId, fromDate: { $lte: date }, toDate: { $gte: date } }).lean(),
  ])
  const timezone = schedule?.timezone || 'America/Bogota'
  const bufferMinutes = service.bufferMinutes ?? DEFAULT_BUFFER_MINUTES

  const offered = computeAvailability({
    date,
    timezone,
    day: anyTime ? ANY_TIME_DAY : schedule?.days?.[dayKeyFromDate(date)],
    durationMinutes: service.durationMinutes,
    stepMinutes: STEP_MINUTES,
  })
  // El margen de cambio de turno rodea cada cita existente: dentro de ese
  // aire no se ofrece ningún inicio.
  const free = filterBusySlots(offered, [
    ...expandBusyRanges(busyRangesFromAppointments(appointments), bufferMinutes),
    ...busyRangesFromTimeBlocks(timeBlocks, date),
  ])
  return { timezone, bufferMinutes, offered, free }
}

/**
 * Disponibilidad real de un día para un servicio.
 * Devuelve también `profile` y `service` para que el agente pueda responder
 * con nombre de negocio, precio y duración.
 */
export async function getAvailability({ slug, serviceId, date }) {
  const profile = await requireBookableProfile(slug)
  assertDate(date)
  const service = await requireActiveService(profile.owner, serviceId)
  const { timezone, bufferMinutes, free } = await daySlots({
    ownerId: profile.owner,
    service,
    date,
  })

  // Quita los huecos de HOY que ya quedaron en el pasado.
  const reservable = filterPastSlots(free, date, timezone)

  return {
    profile,
    service,
    payload: {
      date,
      timezone,
      durationMinutes: service.durationMinutes,
      bufferMinutes,
      stepMinutes: STEP_MINUTES,
      slots: reservable.map((s) => ({ start: s.start, end: s.end })),
    },
  }
}

/**
 * El dueño puede anotar a quien acaba de llegar: el hueco que empezó hace
 * menos de un intervalo todavía cuenta.
 */
function ownerNow() {
  return new Date(Date.now() - STEP_MINUTES * 60_000)
}

/** Huecos que el dueño puede usar para anotar una cita a mano. */
export async function getOwnerSlots({ ownerId, serviceId, date, anyTime = false }) {
  assertDate(date)
  const service = await requireActiveService(ownerId, serviceId)
  const { timezone, free } = await daySlots({ ownerId, service, date, anyTime })
  return filterPastSlots(free, date, timezone, ownerNow()).map((s) => ({
    start: s.start,
    end: s.end,
  }))
}

/**
 * Crea una cita.
 *
 * El hueco se VUELVE a calcular aquí (nunca se confía en quien llama). Si
 * otra persona lo tomó entre la consulta y el envío, se lanza 409.
 *
 * `source` distingue el origen ('agent' para el bot). Las notificaciones y el
 * correo al dueño son best-effort: si fallan, la cita sigue siendo válida.
 */
export async function createBooking({
  slug,
  serviceId,
  date,
  start,
  name,
  phone,
  whatsappOptIn = false,
  source = 'public',
}) {
  const profile = await requireBookableProfile(slug)
  const { appointment, service } = await insertAppointment({
    ownerId: profile.owner,
    location: profile.location,
    serviceId,
    date,
    start,
    name,
    phone,
    whatsappOptIn,
    source,
  })

  await notifyOwnerOfBooking({
    appointment,
    service,
    clientName: appointment.clientSnapshot.name,
  })
  await queueBookingWhatsApp(appointment)

  return { appointment, service }
}

/**
 * Cita que anota el propio dueño (le llamaron o llegaron al local). Nace
 * confirmada y sin avisos automáticos: él ya habló con el cliente.
 */
export async function createOwnerBooking({ ownerId, serviceId, date, start, name, phone, anyTime = false }) {
  const profile = await Profile.findOne({ owner: ownerId }).select('location')
  const { appointment } = await insertAppointment({
    ownerId,
    location: profile?.location,
    serviceId,
    date,
    start,
    name,
    phone,
    anyTime,
    source: 'owner',
    status: 'confirmed',
    by: ownerId,
    now: ownerNow(),
  })
  return appointment
}

/** Valida, vuelve a calcular el hueco en el servidor y guarda la cita. */
async function insertAppointment({
  ownerId,
  location,
  serviceId,
  date,
  start,
  name,
  phone,
  whatsappOptIn = false,
  anyTime = false,
  source,
  status = 'pending',
  by = null,
  now = new Date(),
}) {
  // --- Validaciones de entrada ---
  assertDate(date)
  if (typeof start !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(start)) {
    throw new BookingError(422, 'Hora inválida', {
      code: 'INVALID_TIME',
      errors: [{ path: 'start', message: 'Usa una hora en formato HH:MM' }],
    })
  }
  const cleanName = typeof name === 'string' ? name.trim() : ''
  if (cleanName.length < 2 || cleanName.length > 120) {
    throw new BookingError(422, 'El nombre es obligatorio', {
      code: 'INVALID_NAME',
      errors: [{ path: 'name', message: 'El nombre debe tener entre 2 y 120 caracteres' }],
    })
  }
  const cleanPhone = typeof phone === 'string' ? phone.trim() : ''
  const phoneDigits = normalizePhone(cleanPhone)
  if (phoneDigits.length < 7 || phoneDigits.length > 15) {
    throw new BookingError(422, 'El teléfono es obligatorio', {
      code: 'INVALID_PHONE',
      errors: [{ path: 'phone', message: 'El teléfono debe tener entre 7 y 15 dígitos' }],
    })
  }

  const service = await requireActiveService(ownerId, serviceId)

  // --- Recalcular la disponibilidad COMPLETA en el servidor ---
  const { timezone, bufferMinutes, offered, free } = await daySlots({
    ownerId,
    service,
    date,
    anyTime,
  })
  const requested = offered.find((s) => s.start === start)

  if (!requested) {
    throw new BookingError(409, 'Ese horario ya no está disponible. Elige otro.', {
      code: 'SLOT_UNAVAILABLE',
    })
  }

  // --- El hueco no puede haber quedado en el pasado ---
  if (isSlotInPast({ date, start, timezone, now })) {
    throw new BookingError(422, 'Ese horario ya pasó. Elige una fecha y hora futuras.', {
      code: 'SLOT_IN_PAST',
    })
  }

  // --- Citas existentes (con su margen) y bloqueos del dueño ---
  if (!free.includes(requested)) {
    throw new BookingError(409, 'Ese horario ya está ocupado. Elige otro.', {
      code: 'SLOT_UNAVAILABLE',
    })
  }

  // --- Cliente (deduplicado por teléfono dentro del dueño) ---
  // "+57 300…" y "300…" son la misma persona.
  let client = await Client.findOne({
    owner: ownerId,
    phoneNormalized: { $in: phoneVariants(phoneDigits) },
  }).sort({ _id: 1 })
  if (!client) {
    client = await Client.create({
      owner: ownerId,
      name: cleanName,
      phone: cleanPhone,
      phoneNormalized: phoneDigits,
    })
  } else if (client.name !== cleanName) {
    client.name = cleanName
    await client.save()
  }

  // --- Instantes UTC (la zona del dueño, no la del servidor) ---
  const startUtc = wallClockToUtc(date, requested.start, timezone)
  const endUtc = wallClockToUtc(date, requested.end, timezone)

  // --- Claves de slot que bloquea esta cita (incluye el margen) ---
  const occupied = occupiedSlotKeys(
    date,
    requested.startMinutes,
    service.durationMinutes + bufferMinutes,
    STEP_MINUTES
  )

  // --- INSERT: el índice único parcial es el guardián de la concurrencia ---
  let appointment
  try {
    appointment = await Appointment.create({
      owner: ownerId,
      client: client._id,
      service: service._id,
      serviceSnapshot: {
        name: service.name,
        price: service.price,
        durationMinutes: service.durationMinutes,
      },
      clientSnapshot: {
        name: cleanName,
        phone: cleanPhone,
        whatsappOptIn: whatsappOptIn === true,
      },
      locationSnapshot: location || '',
      date,
      timezone,
      localStart: requested.start,
      localEnd: requested.end,
      startMinutes: requested.startMinutes,
      endMinutes: requested.endMinutes,
      startUtc,
      endUtc,
      occupiedSlots: occupied,
      status,
      source,
      statusHistory: [{ status, at: new Date(), by }],
    })
  } catch (err) {
    if (err?.code === 11000) {
      throw new BookingError(
        409,
        'Ese horario acaba de ser reservado por otra persona. Elige otro.',
        { code: 'SLOT_TAKEN' }
      )
    }
    throw err
  }

  return { appointment, service }
}

/**
 * Avisos al dueño: notificación interna + correo. Ambos best-effort, con su
 * propio try/catch: un fallo aquí nunca invalida la cita ya creada.
 */
async function notifyOwnerOfBooking({ appointment, service, clientName }) {
  try {
    const w = utcToWallClock(appointment.startUtc.getTime(), appointment.timezone)
    const fecha = `${w.year}-${String(w.month).padStart(2, '0')}-${String(w.day).padStart(2, '0')}`
    const hora = `${String(w.hour).padStart(2, '0')}:${String(w.minute).padStart(2, '0')}`

    await Notification.create({
      owner: appointment.owner,
      type: 'booking_created',
      appointment: appointment._id,
      title: 'Nueva reserva',
      message: `${clientName} reservó "${service.name}" para el ${fecha} a las ${hora} (${appointment.timezone}).`,
      dedupeKey: `booking_created:${appointment._id}`,
    })
  } catch (err) {
    // 11000 = clave duplicada: la notificación ya existe; no es un error.
    if (err?.code !== 11000) {
      console.error('[notificaciones] no se pudo crear la notificación de reserva:', err)
    }
  }

  try {
    const ownerUser = await User.findById(appointment.owner).select('email name')
    const mailResult = await sendBookingEmail({
      ownerEmail: ownerUser?.email,
      ownerName: ownerUser?.name,
      clientName,
      service: {
        name: service.name,
        price: service.price,
        durationMinutes: service.durationMinutes,
      },
      startUtc: appointment.startUtc,
      timezone: appointment.timezone,
    })

    if (mailResult.error) {
      console.error('[mailer] no se pudo enviar el correo de reserva:', mailResult.error)
    }
  } catch (err) {
    console.error('[mailer] error inesperado enviando el correo de reserva:', err)
  }
}
