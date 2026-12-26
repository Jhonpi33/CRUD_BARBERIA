<script setup>
/*
  Diálogo para sacar tiempo de la agenda: unas horas de un día o varios días
  completos. Las citas que ya existían no se cancelan.
*/
import { ref, watch } from 'vue'
import { useAppointmentsStore } from '../stores/appointments'
import { toISODate } from '../utils/datetime'
import Button from './Button.vue'
import Modal from './Modal.vue'

const props = defineProps({
  open: { type: Boolean, default: false },
  date: { type: String, required: true },
})
const emit = defineEmits(['close', 'created'])

const store = useAppointmentsStore()
const form = ref({ kind: 'hours', fromDate: '', toDate: '', start: '', end: '', reason: '' })
const error = ref('')

watch(
  () => props.open,
  (open) => {
    if (!open) return
    const today = toISODate()
    const date = props.date < today ? today : props.date
    form.value = { kind: 'hours', fromDate: date, toDate: date, start: '', end: '', reason: '' }
    error.value = ''
  },
  { immediate: true }
)

async function submit() {
  error.value = ''
  const { kind, fromDate, toDate, start, end, reason } = form.value
  try {
    const result = await store.createTimeBlock(
      kind === 'hours'
        ? { fromDate, toDate: fromDate, start, end, reason }
        : { fromDate, toDate, reason }
    )
    emit('created', result)
  } catch {
    error.value = store.error
  }
}
</script>

<template>
  <Modal :open="open" title="Bloquear tiempo" icon="lock" @close="emit('close')">
    <form id="time-block-form" class="block-form" @submit.prevent="submit">
      <p>Nadie podrá reservar en ese tiempo desde tu enlace.</p>

      <div class="block-form__kinds" role="radiogroup" aria-label="Qué quieres bloquear">
        <label><input v-model="form.kind" type="radio" value="hours" /> Unas horas</label>
        <label><input v-model="form.kind" type="radio" value="days" /> Días completos</label>
      </div>

      <div class="block-form__row">
        <label class="form__field">
          <span class="form__label">{{ form.kind === 'hours' ? 'Fecha' : 'Desde' }}</span>
          <input v-model="form.fromDate" class="form__input" type="date" :min="toISODate()" required />
        </label>
        <label v-if="form.kind === 'days'" class="form__field">
          <span class="form__label">Hasta (incluido)</span>
          <input v-model="form.toDate" class="form__input" type="date" :min="form.fromDate" required />
        </label>
      </div>

      <div v-if="form.kind === 'hours'" class="block-form__row">
        <label class="form__field">
          <span class="form__label">De</span>
          <input v-model="form.start" class="form__input" type="time" required />
        </label>
        <label class="form__field">
          <span class="form__label">A</span>
          <input v-model="form.end" class="form__input" type="time" required />
        </label>
      </div>

      <label class="form__field">
        <span class="form__label">Motivo (opcional, solo lo ves tú)</span>
        <input v-model="form.reason" class="form__input" type="text" maxlength="120" autocomplete="off" />
      </label>

      <p v-if="error" class="form__error" role="alert">{{ error }}</p>
    </form>

    <template #footer>
      <Button variant="secondary" @click="emit('close')">Cerrar</Button>
      <Button type="submit" form="time-block-form" :loading="store.saving">Bloquear</Button>
    </template>
  </Modal>
</template>

<style scoped>
.block-form {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.block-form__kinds {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-4);
  color: var(--text);
}

.block-form__kinds label {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  cursor: pointer;
}

.block-form__row {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-3);
}

.block-form__row .form__field {
  flex: 1 1 150px;
  min-width: 0;
}
</style>
