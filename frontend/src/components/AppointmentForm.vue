<script setup>
/*
  Diálogo para que el barbero anote una cita que le pidieron por teléfono o en
  el local. Las horas libres las calcula el backend (horario, citas y bloqueos).
*/
import { ref, computed, watch } from 'vue'
import { useAppointmentsStore } from '../stores/appointments'
import { useServicesStore } from '../stores/services'
import { useClientsStore } from '../stores/clients'
import { durationLabel, moneyLabel, toISODate } from '../utils/datetime'
import Button from './Button.vue'
import Modal from './Modal.vue'

const props = defineProps({
  open: { type: Boolean, default: false },
  date: { type: String, required: true },
  /** Cliente ya conocido ({ name, phone }), si se viene desde su ficha. */
  client: { type: Object, default: null },
})
const emit = defineEmits(['close', 'created'])

const appointments = useAppointmentsStore()
const services = useServicesStore()
const clients = useClientsStore()

const form = ref({ serviceId: '', date: '', start: '', name: '', phone: '', anyTime: false })
const slots = ref([])
const loadingSlots = ref(false)
const error = ref('')

watch(
  () => props.open,
  async (open) => {
    if (!open) return
    const today = toISODate()
    form.value = {
      serviceId: '',
      date: props.date < today ? today : props.date,
      start: '',
      name: props.client?.name || '',
      phone: props.client?.phone || '',
      anyTime: false,
    }
    error.value = ''
    slots.value = []
    clients.fetchClients()
    await services.fetchServices()
    if (services.activeServices.length === 1) {
      form.value.serviceId = services.activeServices[0]._id
    }
  },
  { immediate: true }
)

let lastRequest = 0
async function loadSlots() {
  const { serviceId, date, anyTime } = form.value
  form.value.start = ''
  slots.value = []
  const request = ++lastRequest
  if (!serviceId || !date) {
    loadingSlots.value = false
    return
  }
  loadingSlots.value = true
  try {
    const found = await appointments.fetchSlots({ serviceId, date, anyTime })
    if (request === lastRequest) slots.value = found
  } catch {
    if (request === lastRequest) error.value = appointments.error
  } finally {
    if (request === lastRequest) loadingSlots.value = false
  }
}

watch(
  () => [form.value.serviceId, form.value.date, form.value.anyTime],
  () => {
    error.value = ''
    loadSlots()
  }
)

/** Clientes guardados que coinciden con lo que se va escribiendo. */
const suggestions = computed(() => {
  const name = form.value.name.trim().toLowerCase()
  if (name.length < 2) return []
  return clients.list
    .filter((c) => c.name.toLowerCase().includes(name) && c.phone !== form.value.phone)
    .slice(0, 4)
})

function pickClient(client) {
  form.value.name = client.name
  form.value.phone = client.phone
}

async function submit() {
  error.value = ''
  if (!form.value.start) {
    error.value = 'Elige una hora'
    return
  }
  try {
    const appointment = await appointments.createAppointment(form.value)
    clients.fetchClients(true)
    emit('created', appointment)
  } catch (err) {
    const message = appointments.error
    // Alguien tomó el hueco mientras se llenaba el formulario.
    if (err?.response?.status === 409) await loadSlots()
    error.value = message
  }
}
</script>

<template>
  <Modal :open="open" title="Anotar cita" icon="calendar" @close="emit('close')">
    <p v-if="services.loaded && !services.activeServices.length">
      Primero crea un servicio activo en tu panel. Sin él no se puede calcular la hora de la cita.
    </p>
    <form v-else id="appointment-form" class="booking-form" @submit.prevent="submit">
      <label class="form__field">
        <span class="form__label">Servicio</span>
        <select v-model="form.serviceId" class="form__input" required>
          <option value="" disabled>Elige un servicio</option>
          <option v-for="s in services.activeServices" :key="s._id" :value="s._id">
            {{ s.name }} · {{ durationLabel(s.durationMinutes) }} · {{ moneyLabel(s.price) }}
          </option>
        </select>
      </label>

      <label class="form__field">
        <span class="form__label">Fecha</span>
        <input v-model="form.date" class="form__input" type="date" :min="toISODate()" required />
      </label>

      <fieldset class="booking-form__times">
        <legend class="form__label">Hora</legend>
        <p v-if="!form.serviceId || !form.date" class="form__hint">Elige el servicio y la fecha.</p>
        <p v-else-if="loadingSlots" class="form__hint">Buscando horas libres…</p>
        <p v-else-if="!slots.length" class="form__hint">
          No hay horas libres ese día{{ form.anyTime ? '.' : ' dentro de tu horario.' }}
        </p>
        <div v-else class="booking-form__slots">
          <button
            v-for="s in slots"
            :key="s.start"
            class="slot"
            :class="{ 'slot--on': form.start === s.start }"
            type="button"
            :aria-pressed="form.start === s.start"
            @click="form.start = s.start"
          >
            {{ s.start }}
          </button>
        </div>
        <label class="booking-form__check">
          <input v-model="form.anyTime" type="checkbox" />
          Mostrar también horas bloqueadas o fuera de mi horario
        </label>
      </fieldset>

      <label class="form__field">
        <span class="form__label">Nombre del cliente</span>
        <input
          v-model="form.name"
          class="form__input"
          type="text"
          minlength="2"
          maxlength="120"
          autocomplete="off"
          required
        />
      </label>
      <div v-if="suggestions.length" class="booking-form__suggestions">
        <button
          v-for="c in suggestions"
          :key="c._id"
          class="slot"
          type="button"
          @click="pickClient(c)"
        >
          {{ c.name }} · {{ c.phone }}
        </button>
      </div>

      <label class="form__field">
        <span class="form__label">Teléfono</span>
        <input
          v-model="form.phone"
          class="form__input"
          type="tel"
          maxlength="40"
          autocomplete="off"
          required
        />
      </label>

      <p v-if="error" class="form__error" role="alert">{{ error }}</p>
    </form>

    <template #footer>
      <Button variant="secondary" @click="emit('close')">Cerrar</Button>
      <Button
        v-if="services.activeServices.length"
        type="submit"
        form="appointment-form"
        :loading="appointments.saving"
      >
        Guardar cita
      </Button>
    </template>
  </Modal>
</template>

<style scoped>
.booking-form {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.booking-form__times {
  border: none;
  margin: 0;
  padding: 0;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.booking-form__slots {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(72px, 1fr));
  gap: var(--space-2);
  max-height: 190px;
  overflow-y: auto;
  padding: 2px;
}

.booking-form__suggestions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
}

.booking-form__check {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  color: var(--text);
  cursor: pointer;
}

.slot {
  font: inherit;
  min-height: 40px;
  padding: 6px 10px;
  color: var(--text);
  background: var(--surface-2);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  font-variant-numeric: tabular-nums;
  cursor: pointer;
}

.slot:hover,
.slot:focus-visible {
  border-color: var(--accent);
}

.slot--on {
  color: var(--accent);
  border-color: var(--accent);
  background: var(--accent-soft);
  font-weight: 700;
}
</style>
