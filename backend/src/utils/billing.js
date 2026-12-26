/*
  Reglas del plan de Elysia (lo que el barbero le paga a la plataforma).
  Funciones puras: no tocan la base de datos ni leen la petición.

  No confundir con la Caja, que registra lo que el cliente le paga al barbero.
*/

/** Precio mensual publicado en /precios. */
export const MONTHLY_PRICE_COP = 30000

/** Días de prueba gratis desde que se publica el perfil. */
export const TRIAL_DAYS = 14

/** Días de margen después del vencimiento antes de pausar las reservas. */
export const GRACE_DAYS = 3

export const PAYMENT_METHODS = ['nequi', 'daviplata', 'bancolombia', 'efectivo', 'wompi', 'otro']

const DAY_MS = 24 * 60 * 60 * 1000

export function addDays(date, days) {
  return new Date(date.getTime() + days * DAY_MS)
}

/** Suma meses sin desbordar: 31 de enero + 1 mes = último día de febrero. */
export function addMonths(date, months) {
  const result = new Date(date.getTime())
  const day = result.getUTCDate()
  result.setUTCDate(1)
  result.setUTCMonth(result.getUTCMonth() + months)
  const lastDay = new Date(
    Date.UTC(result.getUTCFullYear(), result.getUTCMonth() + 1, 0)
  ).getUTCDate()
  result.setUTCDate(Math.min(day, lastDay))
  return result
}

function time(value) {
  return value ? new Date(value).getTime() : 0
}

/** Último instante cubierto por la prueba o por un pago. */
export function accessUntil(subscription) {
  return new Date(Math.max(time(subscription.trialEndsAt), time(subscription.paidUntil)))
}

/**
 * Estado del plan:
 * - active:  hay un pago vigente.
 * - trial:   sigue en la prueba gratis.
 * - grace:   venció hace menos de GRACE_DAYS.
 * - expired: venció y ya pasó el margen.
 */
export function subscriptionStatus(subscription, now = new Date()) {
  const at = now.getTime()
  if (time(subscription.paidUntil) > at) return 'active'
  if (time(subscription.trialEndsAt) > at) return 'trial'
  if (addDays(accessUntil(subscription), GRACE_DAYS).getTime() > at) return 'grace'
  return 'expired'
}

/** Días que faltan para el vencimiento (0 si ya venció). */
export function daysLeft(subscription, now = new Date()) {
  return Math.max(0, Math.ceil((accessUntil(subscription).getTime() - now.getTime()) / DAY_MS))
}

/**
 * Pausar las reservas de cuentas vencidas es opcional. Apagado, el plan solo
 * informa: así se puede desplegar sin afectar a quien ya usa Elysia.
 */
export function billingEnforced(env = process.env) {
  return env.BILLING_ENFORCED === 'true'
}

/**
 * Enlace de pago en línea (por ejemplo, uno de Wompi). Solo HTTPS: si está mal
 * escrito no se muestra, en vez de mandar al barbero a un sitio equivocado.
 */
export function billingPaymentLink(env = process.env) {
  try {
    const url = new URL(env.BILLING_PAYMENT_LINK || '')
    return url.protocol === 'https:' ? url.href : ''
  } catch {
    return ''
  }
}
