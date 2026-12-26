<script setup>
/**
 * Aviso del plan en el panel. Solo aparece cuando hay algo que hacer: los
 * últimos días de prueba, la renovación cercana o un plan vencido.
 */
import { computed } from 'vue'
import { useSubscriptionStore } from '../stores/subscription'
import { daysLabel } from '../utils/billing'

defineProps({ to: { type: String, required: true } })

const store = useSubscriptionStore()

const notice = computed(() => {
  const plan = store.subscription
  if (!plan) return null
  if (plan.status === 'trial' && plan.daysLeft <= 7) {
    return { type: 'info', text: `Te quedan ${daysLabel(plan.daysLeft)} de prueba gratis.` }
  }
  if (plan.status === 'active' && plan.daysLeft <= 5) {
    return { type: 'info', text: `Tu plan vence en ${daysLabel(plan.daysLeft)}.` }
  }
  if (plan.status === 'grace') {
    return {
      type: 'warning',
      text: plan.pausesBookings
        ? 'Tu plan venció. Renuévalo para que tus clientes puedan seguir reservando.'
        : 'Tu plan venció. Renuévalo para seguir usando Elysia.',
    }
  }
  if (plan.status === 'expired') {
    return {
      type: 'danger',
      text: plan.pausesBookings
        ? 'Tu plan está vencido y tu enlace no recibe reservas nuevas.'
        : 'Tu plan está vencido. Renuévalo para seguir usando Elysia.',
    }
  }
  return null
})
</script>

<template>
  <div v-if="notice" class="alert plan-banner" :class="`alert--${notice.type}`" role="status">
    <span class="plan-banner__text">{{ notice.text }}</span>
    <RouterLink class="plan-banner__link" :to="to">Ver mi plan</RouterLink>
  </div>
</template>

<style scoped>
.plan-banner {
  align-items: center;
  margin-bottom: var(--space-4);
}

.plan-banner__text {
  flex: 1;
}

.plan-banner__link {
  flex: none;
  font-weight: 600;
  color: var(--accent);
}
</style>
