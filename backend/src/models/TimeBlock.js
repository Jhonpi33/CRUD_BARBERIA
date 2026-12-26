import mongoose from 'mongoose'

/**
 * Tiempo que el dueño saca de su agenda: unas horas de un día o uno o varios
 * días completos (vacaciones, una cita médica, un festivo).
 *
 * Las fechas y horas son "wall-clock" en la zona del horario del dueño, igual
 * que las citas. Sin `start`/`end` el bloqueo cubre los días completos.
 */
const timeBlockSchema = new mongoose.Schema(
  {
    owner: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      immutable: true,
    },
    fromDate: { type: String, required: true, maxlength: 10 },
    toDate: { type: String, required: true, maxlength: 10 },
    start: { type: String, default: null, maxlength: 5 },
    end: { type: String, default: null, maxlength: 5 },
    // Nota privada del dueño: nunca sale en la reserva pública.
    reason: { type: String, trim: true, maxlength: 120, default: '' },
  },
  {
    timestamps: true,
    toJSON: { transform: (_doc, ret) => { delete ret.__v; return ret } },
  }
)

timeBlockSchema.index({ owner: 1, toDate: 1 })

export const TimeBlock = mongoose.model('TimeBlock', timeBlockSchema)
