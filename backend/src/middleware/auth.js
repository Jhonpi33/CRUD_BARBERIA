import jwt from 'jsonwebtoken'
import { User } from '../models/User.js'

/**
 * Verifica el Bearer token, carga el usuario desde la BD y lo adjunta a req.user.
 * Siempre filtra por el _id del token: el cliente nunca dicta qué usuario consultar.
 *
 * Deja pasar cuentas bloqueadas: úsalo solo en lo que necesitan para ver su
 * sesión, pagar y atender las citas que ya tenían. Para lo demás, requireAuth.
 */
export async function requireSession(req, res, next) {
  try {
    const header = req.headers.authorization || ''
    const [scheme, token] = header.split(' ')

    if (scheme !== 'Bearer' || !token) {
      return res.status(401).json({ message: 'No autorizado: falta el token' })
    }

    let payload
    try {
      payload = jwt.verify(token, process.env.JWT_SECRET)
    } catch {
      return res.status(401).json({ message: 'No autorizado: sesión inválida o expirada' })
    }

    const user = await User.findById(payload.sub)
    if (!user) {
      return res.status(401).json({ message: 'No autorizado: la cuenta ya no existe' })
    }

    req.user = user
    next()
  } catch (err) {
    next(err)
  }
}

/** Exige una sesión válida de una cuenta que no esté bloqueada por falta de pago. */
export function requireAuth(req, res, next) {
  return requireSession(req, res, (err) => {
    if (err) return next(err)
    if (req.user.suspendedAt) {
      return res.status(403).json({
        message: 'Tu cuenta está bloqueada por falta de pago. Entra a Mi plan para activarla.',
        code: 'ACCOUNT_SUSPENDED',
      })
    }
    next()
  })
}

/**
 * Restringe rutas a roles específicos. Usarse después de requireAuth.
 * Uso: requireRole('admin')
 */
export function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user || !roles.includes(req.user.role)) {
      return res.status(403).json({ message: 'No tienes permiso para realizar esta acción' })
    }
    next()
  }
}
