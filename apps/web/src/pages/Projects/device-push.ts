import { api, type Session } from './api'

export async function deviceSubscription() {
  if (!('serviceWorker' in navigator)) return null
  const registration = await navigator.serviceWorker.getRegistration('/')
  return registration?.pushManager ? registration.pushManager.getSubscription() : null
}

export async function disconnectDevicePush(session?: Session) {
  try {
    const current = await deviceSubscription()
    if (!current) return
    if (session) {
      void api('/notifications/push/subscriptions', session, {
        method: 'DELETE', body: JSON.stringify({ endpoint: current.endpoint }),
      }).catch(() => undefined)
    }
    await current.unsubscribe()
  } catch {
    // Server-side delivery discards subscriptions rejected by the push provider.
  }
}
