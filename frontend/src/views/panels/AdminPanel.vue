<script setup>
import { computed, onMounted, ref } from 'vue'
import api from '../../services/api'
import Icon from '../../components/Icon.vue'
import { friendlyAuthError } from '../../stores/auth'
import { useToastsStore } from '../../stores/toasts'
import { moneyLabel, shortDate } from '../../utils/datetime'
import { PAYMENT_METHOD_LABEL, PLAN_STATUS, SUSPENDED_STATUS, monthsLabel } from '../../utils/billing'

const PAYING_ROLES = ['barber', 'barbershop_owner']
const MONTHLY_PRICE = 30000

const toast = useToastsStore()

const users = ref([])
const total = ref(0)
const search = ref('')
const loading = ref(false)
const error = ref('')

const overview = ref(null)

// Deja a la vista solo las cuentas vencidas, para decidir a cuáles bloquear.
const onlyDue = ref(false)
const visibleUsers = computed(() =>
  onlyDue.value
    ? users.value.filter((u) => ['grace', 'expired'].includes(u.subscription?.status))
    : users.value
)

// Pago que se está registrando (un formulario a la vez).
const payment = ref(null)
const saving = ref(false)
const paymentError = ref('')
// Cuenta cuyo último pago se va a anular (pide confirmación).
const voiding = ref(null)
// Cuenta que se va a bloquear (pide confirmación).
const blocking = ref(null)

function roleLabel(role) {
  return {
    barber: 'Barbero',
    barbershop_owner: 'Dueño de barbería',
    barber_employee: 'Empleado',
    admin: 'Administrador',
    client: 'Cliente',
  }[role] || 'Sin perfil'
}

function formatDate(value) {
  if (!value) return '—'
  return new Intl.DateTimeFormat('es-CO', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'America/Bogota',
  }).format(new Date(value))
}

async function loadUsers() {
  loading.value = true
  error.value = ''
  try {
    const [list, billing] = await Promise.all([
      api.get('/admin/users', {
        params: { limit: 100, ...(search.value ? { search: search.value } : {}) },
      }),
      api.get('/admin/billing'),
    ])
    users.value = list.data.users
    total.value = list.data.total
    overview.value = billing.data.overview
  } catch (err) {
    error.value = err?.response?.data?.message || 'No pudimos cargar las cuentas. Intenta de nuevo.'
  } finally {
    loading.value = false
  }
}

function openPayment(user) {
  voiding.value = null
  blocking.value = null
  paymentError.value = ''
  payment.value = {
    userId: user.id,
    // Misma clave en cada reintento: el servidor no registra dos veces el pago.
    requestId: crypto.randomUUID(),
    months: 1,
    amount: MONTHLY_PRICE,
    method: 'nequi',
    reference: '',
  }
}

function askVoid(user) {
  payment.value = null
  blocking.value = null
  paymentError.value = ''
  voiding.value = user.id
}

function askBlock(user) {
  payment.value = null
  voiding.value = null
  paymentError.value = ''
  blocking.value = user.id
}

/** Bloquea o reactiva la cuenta sin tocar su plan ni sus datos. */
async function setSuspended(user, suspended) {
  if (saving.value) return
  saving.value = true
  paymentError.value = ''
  try {
    const { data } = await api.patch(`/admin/users/${user.id}/suspension`, { suspended })
    user.suspendedAt = data.suspendedAt
    blocking.value = null
    toast.success(suspended ? 'Cuenta bloqueada' : 'Cuenta activada', user.name)
  } catch (err) {
    if (suspended) paymentError.value = friendlyAuthError(err)
    else toast.error('No se pudo activar la cuenta', friendlyAuthError(err))
  } finally {
    saving.value = false
  }
}

/** Ejecuta un cambio del plan y actualiza la cuenta y los totales. */
async function changePlan(user, request, done) {
  if (saving.value) return
  saving.value = true
  paymentError.value = ''
  try {
    const { data } = await request()
    user.subscription = data.subscription
    if ('suspendedAt' in data) user.suspendedAt = data.suspendedAt
    payment.value = null
    voiding.value = null
    toast.success(done, `${user.name}: plan hasta el ${shortDate(data.subscription.accessUntil)}.`)
  } catch (err) {
    paymentError.value = friendlyAuthError(err)
    return
  } finally {
    saving.value = false
  }
  // El cambio ya quedó guardado: si esto falla, los totales se ven al actualizar.
  api.get('/admin/billing').then(({ data }) => { overview.value = data.overview }).catch(() => {})
}

function savePayment(user) {
  const { userId, ...body } = payment.value
  return changePlan(user, () => api.post(`/admin/users/${userId}/payments`, body), 'Pago registrado')
}

function voidPayment(user) {
  const { requestId } = user.subscription.lastPayment
  return changePlan(user, () => api.delete(`/admin/users/${user.id}/payments/${requestId}`), 'Pago anulado')
}

onMounted(loadUsers)
</script>

<template>
  <div class="panel-view admin-view">
    <header class="admin-view__header">
      <div>
        <p class="admin-view__eyebrow">Administración</p>
        <h1 class="panel-view__title">Cuentas registradas</h1>
        <p class="panel-view__lead">Revisa quién se registró, en qué va su plan y registra sus pagos.</p>
      </div>
      <button class="btn btn--secondary" type="button" :disabled="loading" @click="loadUsers">
        <Icon name="refresh" :size="16" /> {{ loading ? 'Actualizando…' : 'Actualizar' }}
      </button>
    </header>

    <section v-if="overview" class="admin-view__summary" aria-label="Resumen de planes">
      <article class="admin-view__metric">
        <span class="admin-view__metric-label">Recibido este mes</span>
        <strong>{{ moneyLabel(overview.collectedThisMonth) }}</strong>
      </article>
      <article class="admin-view__metric">
        <span class="admin-view__metric-label">Pagando</span>
        <strong>{{ overview.active }}</strong>
      </article>
      <article class="admin-view__metric">
        <span class="admin-view__metric-label">En prueba</span>
        <strong>{{ overview.trial }}</strong>
      </article>
      <article class="admin-view__metric">
        <span class="admin-view__metric-label">Por cobrar</span>
        <strong>{{ overview.grace + overview.expired }}</strong>
      </article>
    </section>

    <form class="admin-view__search" role="search" @submit.prevent="loadUsers">
      <label class="admin-view__search-label" for="admin-user-search">Buscar por nombre o correo</label>
      <div class="admin-view__search-row">
        <input
          id="admin-user-search"
          v-model.trim="search"
          class="form__input"
          type="search"
          maxlength="80"
          placeholder="Ej. barbero@correo.com"
        />
        <button class="btn btn--primary" type="submit" :disabled="loading">Buscar</button>
      </div>
      <label class="admin-view__filter">
        <input v-model="onlyDue" type="checkbox" /> Ver solo las vencidas, por cobrar
      </label>
    </form>

    <p v-if="error" class="form__error" role="alert">{{ error }}</p>
    <p v-else-if="loading && users.length === 0" class="admin-view__empty" role="status">Cargando cuentas…</p>
    <p v-else-if="!loading && users.length === 0" class="admin-view__empty">No encontramos cuentas con esa búsqueda.</p>

    <div v-else class="admin-view__list" aria-live="polite">
      <p class="admin-view__count">
        {{ total > users.length ? `Mostrando ${users.length} de ${total} cuentas` : `${total} ${total === 1 ? 'cuenta' : 'cuentas'}` }}
      </p>
      <p v-if="!visibleUsers.length" class="admin-view__empty">No hay cuentas vencidas.</p>
      <article v-for="user in visibleUsers" :key="user.id" class="admin-user">
        <div class="admin-user__identity">
          <span class="admin-user__avatar" aria-hidden="true"><Icon name="user" :size="18" /></span>
          <div class="admin-user__text">
            <h2>{{ user.name }}</h2>
            <a :href="`mailto:${user.email}`">{{ user.email }}</a>
          </div>
        </div>
        <div class="admin-user__details">
          <span class="admin-user__role">{{ roleLabel(user.role) }}</span>
          <span class="admin-user__verification" :class="{ 'admin-user__verification--pending': !user.emailVerified }">
            {{ user.emailVerified ? 'Correo verificado' : 'Verificación pendiente' }}
          </span>
          <time :datetime="user.createdAt">Registro: {{ formatDate(user.createdAt) }}</time>
        </div>

        <div v-if="PAYING_ROLES.includes(user.role)" class="admin-plan">
          <span v-if="user.suspendedAt" class="badge" :class="SUSPENDED_STATUS.badge">
            {{ SUSPENDED_STATUS.label }}
          </span>
          <template v-if="user.subscription">
            <span class="badge" :class="PLAN_STATUS[user.subscription.status].badge">
              {{ PLAN_STATUS[user.subscription.status].label }}
            </span>
            <span class="admin-plan__until">Hasta el {{ shortDate(user.subscription.accessUntil) }}</span>
          </template>
          <span v-else class="admin-plan__until">Aún no publica su perfil o no ha vuelto a entrar</span>
          <span class="admin-plan__actions">
            <button
              v-if="user.subscription?.lastPayment"
              class="btn btn--ghost btn--sm"
              type="button"
              :disabled="saving"
              @click="askVoid(user)"
            >
              Anular último pago
            </button>
            <button
              v-if="user.suspendedAt"
              class="btn btn--ghost btn--sm"
              type="button"
              :disabled="saving"
              @click="setSuspended(user, false)"
            >
              Activar sin pago
            </button>
            <button v-else class="btn btn--ghost btn--sm" type="button" :disabled="saving" @click="askBlock(user)">
              Bloquear
            </button>
            <button class="btn btn--secondary btn--sm" type="button" :disabled="saving" @click="openPayment(user)">
              Registrar pago
            </button>
          </span>
        </div>

        <div v-if="voiding === user.id" class="admin-payment">
          <p>
            ¿Anular el pago de {{ moneyLabel(user.subscription.lastPayment.amount) }} por
            {{ monthsLabel(user.subscription.lastPayment.months) }}? El plan vuelve a su fecha anterior.
          </p>
          <p v-if="paymentError" class="form__error" role="alert">{{ paymentError }}</p>
          <div class="admin-payment__actions">
            <button class="btn btn--ghost btn--sm" type="button" :disabled="saving" @click="voiding = null">Conservar pago</button>
            <button class="btn btn--danger btn--sm" type="button" :disabled="saving" @click="voidPayment(user)">Anular pago</button>
          </div>
        </div>

        <div v-if="blocking === user.id" class="admin-payment">
          <p>
            ¿Bloquear a {{ user.name }}? Solo podrá ver Mi plan y las citas que ya tenía, y su enlace dejará de
            recibir reservas. No se borra nada. Al registrar un pago se activa sola.
          </p>
          <p v-if="paymentError" class="form__error" role="alert">{{ paymentError }}</p>
          <div class="admin-payment__actions">
            <button class="btn btn--ghost btn--sm" type="button" :disabled="saving" @click="blocking = null">Cancelar</button>
            <button class="btn btn--danger btn--sm" type="button" :disabled="saving" @click="setSuspended(user, true)">Bloquear cuenta</button>
          </div>
        </div>

        <form v-if="payment?.userId === user.id" class="admin-payment" @submit.prevent="savePayment(user)">
          <div class="admin-payment__fields">
            <label class="form__field">
              <span class="form__label">Meses</span>
              <input v-model.number="payment.months" class="form__input" type="number" min="1" max="12" required />
            </label>
            <label class="form__field">
              <span class="form__label">Valor recibido (COP)</span>
              <input v-model.number="payment.amount" class="form__input" type="number" min="0" max="10000000" step="1" required />
            </label>
            <label class="form__field">
              <span class="form__label">Medio de pago</span>
              <select v-model="payment.method" class="form__input">
                <option v-for="(label, value) in PAYMENT_METHOD_LABEL" :key="value" :value="value">{{ label }}</option>
              </select>
            </label>
            <label class="form__field">
              <span class="form__label">Referencia (opcional)</span>
              <input v-model.trim="payment.reference" class="form__input" type="text" maxlength="80" />
            </label>
          </div>
          <p v-if="paymentError" class="form__error" role="alert">{{ paymentError }}</p>
          <div class="admin-payment__actions">
            <button class="btn btn--ghost btn--sm" type="button" :disabled="saving" @click="payment = null">Cancelar</button>
            <button class="btn btn--primary btn--sm" type="submit" :disabled="saving">
              {{ saving ? 'Guardando…' : 'Guardar pago' }}
            </button>
          </div>
        </form>
      </article>
    </div>

    <p class="admin-view__privacy">Por seguridad, esta vista no muestra contraseñas ni datos de autenticación.</p>
  </div>
</template>

<style scoped>
.admin-view { max-width: 1040px; }
.admin-view__header { display: flex; align-items: flex-start; justify-content: space-between; gap: var(--space-4); margin-bottom: var(--space-5); }
.admin-view__eyebrow { color: var(--accent); font-size: var(--font-size-xs); letter-spacing: .12em; text-transform: uppercase; margin-bottom: var(--space-2); }
.admin-view__header .panel-view__title { margin-bottom: var(--space-2); }
.admin-view__header .btn { display: inline-flex; align-items: center; gap: var(--space-2); flex-shrink: 0; }
.admin-view__summary { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: var(--space-3); margin-bottom: var(--space-5); }
.admin-view__metric { display: grid; gap: var(--space-2); padding: var(--space-4); background: var(--surface); border: 1px solid var(--border-soft); border-radius: var(--radius-md); }
.admin-view__metric-label { color: var(--text-muted); font-size: var(--font-size-xs); }
.admin-view__metric strong { font-size: var(--font-size-lg); }
.admin-view__search { margin-bottom: var(--space-4); }
.admin-view__search-label { display: block; margin-bottom: var(--space-2); font-size: var(--font-size-sm); font-weight: 600; }
.admin-view__search-row { display: flex; gap: var(--space-2); }
.admin-view__search-row .form__input { flex: 1; min-width: 0; }
.admin-view__filter { display: inline-flex; align-items: center; gap: var(--space-2); margin-top: var(--space-3); font-size: var(--font-size-sm); cursor: pointer; }
.admin-view__empty { padding: var(--space-6); text-align: center; color: var(--text-muted); background: var(--surface); border: 1px dashed var(--border); border-radius: var(--radius-md); }
.admin-view__list { display: grid; gap: var(--space-3); }
.admin-user { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--space-4); padding: var(--space-4); background: var(--surface); border: 1px solid var(--border-soft); border-radius: var(--radius-md); }
.admin-user__identity { display: flex; align-items: center; gap: var(--space-3); min-width: 0; }
.admin-user__avatar { display: grid; place-items: center; width: 40px; height: 40px; flex: 0 0 auto; border-radius: 50%; color: var(--accent); background: var(--surface-2); }
.admin-user__text { min-width: 0; }
.admin-user__text h2 { font-size: var(--font-size-sm); margin-bottom: 4px; }
.admin-user__text a { color: var(--text-muted); font-size: var(--font-size-xs); overflow-wrap: anywhere; }
.admin-user__details { display: flex; align-items: flex-end; flex-direction: column; gap: 5px; flex: 0 0 auto; font-size: var(--font-size-xs); color: var(--text-muted); }
.admin-user__role { color: var(--text); font-weight: 600; }
.admin-user__verification { color: var(--success, #15803d); }
.admin-user__verification--pending { color: var(--warning, #b45309); }
.admin-view__privacy { margin-top: var(--space-4); color: var(--text-muted); font-size: var(--font-size-xs); }
.admin-view__count { color: var(--text-muted); font-size: var(--font-size-xs); }
.admin-plan, .admin-payment { flex-basis: 100%; border-top: 1px solid var(--border-soft); padding-top: var(--space-3); font-size: var(--font-size-sm); }
.admin-plan { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2) var(--space-3); }
.admin-plan__until { color: var(--text-muted); }
.admin-plan__actions { display: flex; flex-wrap: wrap; gap: var(--space-2); margin-left: auto; }
.admin-payment { display: grid; gap: var(--space-3); }
.admin-payment__fields { display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: var(--space-3); }
.admin-payment__actions { display: flex; justify-content: flex-end; gap: var(--space-2); }
@media (max-width: 640px) {
  .admin-view__header { flex-direction: column; }
  .admin-view__summary { grid-template-columns: 1fr 1fr; }
  .admin-user { align-items: flex-start; flex-direction: column; }
  .admin-plan, .admin-payment { flex-basis: auto; width: 100%; }
  .admin-plan__actions { margin-left: 0; }
  .admin-user__details { align-items: flex-start; padding-left: 52px; }
}
</style>
