/** Textos del plan de Elysia que comparten el panel del barbero y el del administrador. */

export const PLAN_STATUS = {
  active: { label: 'Activo', badge: 'badge-success' },
  trial: { label: 'Prueba gratis', badge: 'badge-info' },
  grace: { label: 'Por renovar', badge: 'badge-warning' },
  expired: { label: 'Vencido', badge: 'badge-danger' },
}

/** Cuenta que el administrador bloqueó: se muestra en lugar del estado del plan. */
export const SUSPENDED_STATUS = { label: 'Bloqueada', badge: 'badge-danger' }

export const PAYMENT_METHOD_LABEL = {
  nequi: 'Nequi',
  daviplata: 'Daviplata',
  bancolombia: 'Bancolombia',
  efectivo: 'Efectivo',
  wompi: 'Wompi',
  otro: 'Otro',
}

export function daysLabel(days) {
  return days === 1 ? '1 día' : `${days} días`
}

export function monthsLabel(months) {
  return months === 1 ? '1 mes' : `${months} meses`
}
