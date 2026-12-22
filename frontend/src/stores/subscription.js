/*
  Store del plan de Elysia (prueba gratis y pagos del barbero a la plataforma).
  El estado lo calcula el backend; aquí solo se guarda para pintarlo.
*/
import { ref } from 'vue'
import { defineStore } from 'pinia'
import api from '../services/api'
import { friendlyAuthError } from './auth'

export const useSubscriptionStore = defineStore('subscription', () => {
  const subscription = ref(null)
  const loading = ref(false)
  const error = ref('')

  /** GET /api/subscription/me */
  async function fetchSubscription() {
    loading.value = true
    error.value = ''
    try {
      const { data } = await api.get('/subscription/me')
      subscription.value = data.subscription
    } catch (err) {
      error.value = friendlyAuthError(err)
    } finally {
      loading.value = false
    }
  }

  return { subscription, loading, error, fetchSubscription }
})
