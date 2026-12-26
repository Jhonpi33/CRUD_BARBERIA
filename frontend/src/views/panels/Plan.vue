<script setup>
/** Mi plan: estado, cómo pagar y pagos registrados. */
import { computed, onMounted } from 'vue'
import { useAuthStore } from '../../stores/auth'
import { useSubscriptionStore } from '../../stores/subscription'
import { waMessageLink } from '../../utils/whatsapp'
import { longDate, moneyLabel, shortDate } from '../../utils/datetime'
import { PAYMENT_METHOD_LABEL, PLAN_STATUS, daysLabel, monthsLabel } from '../../utils/billing'
import Icon from '../../components/Icon.vue'

const auth = useAuthStore()
const store = useSubscriptionStore()

onMounted(store.fetchSubscription)

const plan = computed(() => store.subscription)
const status = computed(() => PLAN_STATUS[plan.value?.status])

const headline = computed(() => {
  const p = plan.value
  if (!p) return ''
  if (p.status === 'trial') return `Te quedan ${daysLabel(p.daysLeft)} de prueba gratis`
  if (p.status === 'active') return `Tu plan está activo hasta el ${longDate(p.paidUntil)}`
  return `Tu plan venció el ${longDate(p.accessUntil)}`
})

const detail = computed(() => {
  const p = plan.value
  if (!p) return ''
  if (p.status === 'trial') return 'Si pagas antes de que termine, no pierdes los días que te quedan.'
  if (p.status === 'active') return 'Puedes renovar cuando quieras: el nuevo mes se suma al final.'
  if (!p.pausesBookings) return 'Tus citas, clientes y caja siguen guardados.'
  return p.status === 'grace'
    ? `Tu enlace sigue recibiendo reservas durante ${daysLabel(p.graceDays)} después del vencimiento.`
    : 'Tu enlace no recibe reservas nuevas. Tus citas, clientes y caja siguen guardados.'
})

const receiptLink = computed(() =>
  waMessageLink(
    plan.value?.supportWhatsapp,
    `Hola, soy ${auth.user?.name} (${auth.user?.email}). Te envío el comprobante de pago de mi plan de Elysia.`
  )
)
</script>

<template>
  <div class="panel-view plan">
    <h1 class="panel-view__title">Mi plan</h1>

    <p v-if="store.error" class="form__error" role="alert">{{ store.error }}</p>
    <p v-else-if="!plan" class="plan__loading" role="status">Cargando tu plan…</p>

    <template v-else>
      <section class="card plan__status">
        <span class="badge" :class="status.badge">{{ status.label }}</span>
        <h2 class="plan__headline">{{ headline }}</h2>
        <p class="plan__detail">{{ detail }}</p>
      </section>

      <section class="card plan__pay" aria-labelledby="pay-title">
        <h2 id="pay-title" class="plan__section-title">Cómo pagar</h2>
        <p class="plan__price">{{ moneyLabel(plan.monthlyPrice) }} <span>COP al mes</span></p>
        <a
          v-if="plan.paymentLink"
          class="btn btn--primary plan__link"
          :href="plan.paymentLink"
          target="_blank"
          rel="noopener"
        >
          <Icon name="external" :size="16" /> Pagar en línea
        </a>
        <template v-if="plan.paymentLink || plan.paymentInfo">
          <p v-if="plan.paymentInfo" class="plan__info">{{ plan.paymentInfo }}</p>
          <p class="plan__detail">
            Envía el comprobante y activaremos tu mes cuando lo revisemos.
          </p>
        </template>
        <p v-else class="plan__detail">El equipo de Elysia te compartirá los datos para pagar.</p>
        <a v-if="receiptLink"
          class="btn"
          :class="plan.paymentLink ? 'btn--secondary' : 'btn--primary'"
          :href="receiptLink" target="_blank" rel="noopener">
          <Icon name="message" :size="16" /> Enviar comprobante por WhatsApp
        </a>
      </section>

      <section v-if="plan.payments.length" class="card" aria-labelledby="history-title">
        <h2 id="history-title" class="plan__section-title">Pagos registrados</h2>
        <ul class="plan__payments">
          <li v-for="p in plan.payments" :key="p.coversUntil">
            <div>
              <strong>{{ moneyLabel(p.amount) }}</strong>
              <span>{{ PAYMENT_METHOD_LABEL[p.method] }}, {{ shortDate(p.paidAt) }}</span>
            </div>
            <span>{{ monthsLabel(p.months) }}, hasta el {{ shortDate(p.coversUntil) }}</span>
          </li>
        </ul>
      </section>
    </template>
  </div>
</template>

<style scoped>
.plan {
  max-width: 680px;
}

.plan .card {
  margin-top: var(--space-4);
}

.plan__loading,
.plan__detail {
  color: var(--text-muted);
  font-size: var(--font-size-sm);
}

.plan__link {
  margin: var(--space-3) 0;
}

.plan__headline {
  font-size: var(--font-size-lg);
  margin: var(--space-3) 0 var(--space-2);
}

.plan__section-title {
  font-size: var(--font-size-md);
}

.plan__price {
  font-family: var(--font-display);
  font-size: var(--font-size-xl);
  font-weight: 700;
  margin: var(--space-2) 0;
}

.plan__price span {
  font-family: var(--font-body);
  font-size: var(--font-size-sm);
  font-weight: 500;
  color: var(--text-muted);
}

.plan__info {
  background: var(--surface-2);
  border-radius: var(--radius-sm);
  padding: var(--space-3) var(--space-4);
  margin-bottom: var(--space-3);
  font-weight: 600;
  white-space: pre-line;
  overflow-wrap: anywhere;
}

.plan__pay .btn {
  margin-top: var(--space-4);
}

.plan__payments {
  list-style: none;
  padding: 0;
  margin: var(--space-2) 0 0;
}

.plan__payments li {
  display: flex;
  justify-content: space-between;
  gap: var(--space-2) var(--space-4);
  flex-wrap: wrap;
  padding: var(--space-3) 0;
  border-top: 1px solid var(--border-soft);
  font-size: var(--font-size-sm);
  color: var(--text-muted);
}

.plan__payments li:first-child {
  border-top: 0;
}

.plan__payments div {
  display: flex;
  gap: var(--space-3);
}

.plan__payments strong {
  color: var(--text);
}
</style>
