<script setup>
/**
 * Primeros pasos del barbero. Sin un servicio activo y un horario, su enlace
 * no puede recibir reservas: esta lista lo dice y lleva a cada pantalla.
 * Desaparece cuando todo está listo.
 */
import { computed, onMounted } from 'vue'
import { useAuthStore } from '../stores/auth'
import { useServicesStore } from '../stores/services'
import { useScheduleStore } from '../stores/schedule'
import Icon from './Icon.vue'

const auth = useAuthStore()
const services = useServicesStore()
const schedule = useScheduleStore()

onMounted(() => {
  services.fetchServices()
  schedule.fetchSchedule()
})

const ready = computed(() => services.loaded && schedule.loaded)

const steps = computed(() => [
  {
    key: 'profile',
    label: 'Completa tu perfil',
    done: Boolean(auth.profile?.completedAt),
    to: { name: 'barber-onboarding' },
  },
  {
    key: 'services',
    label: 'Crea tu primer servicio con precio',
    done: services.activeServices.length > 0,
    to: { name: 'barber-services' },
  },
  {
    key: 'schedule',
    label: 'Define los días y horas en que atiendes',
    // Se mira lo guardado, no el formulario que se está editando.
    done: Object.values(schedule.schedule?.days || {}).some(
      (day) => day.isWorkingDay && day.blocks?.length > 0
    ),
    to: { name: 'barber-schedule' },
  },
])

const doneCount = computed(() => steps.value.filter((step) => step.done).length)
const visible = computed(() => ready.value && doneCount.value < steps.value.length)
</script>

<template>
  <section v-if="visible" class="setup" aria-labelledby="setup-title">
    <h2 id="setup-title" class="setup__title">Prepara tu enlace para recibir reservas</h2>
    <p class="setup__lead">Llevas {{ doneCount }} de {{ steps.length }} pasos.</p>
    <ol class="setup__list">
      <li v-for="step in steps" :key="step.key" class="setup__step" :class="{ 'is-done': step.done }">
        <Icon :name="step.done ? 'check-circle' : 'circle'" :size="20" />
        <span v-if="step.done">{{ step.label }}: listo</span>
        <RouterLink v-else :to="step.to">{{ step.label }}</RouterLink>
      </li>
    </ol>
  </section>
</template>

<style scoped>
.setup {
  background: var(--surface);
  border: 1px solid var(--accent-border);
  border-radius: var(--radius-lg);
  padding: var(--space-5);
  margin-bottom: var(--space-5);
}

.setup__title {
  font-size: var(--font-size-md);
  margin-bottom: var(--space-1);
}

.setup__lead {
  color: var(--text-muted);
  font-size: var(--font-size-sm);
}

.setup__list {
  list-style: none;
  padding: 0;
  margin: var(--space-4) 0 0;
  display: grid;
  gap: var(--space-3);
}

.setup__step {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  font-size: var(--font-size-base);
  color: var(--text-faint);
}

.setup__step a {
  color: var(--accent);
  font-weight: 600;
}

.setup__step.is-done {
  color: var(--text-muted);
}

.setup__step.is-done .icon {
  color: var(--success);
}
</style>
