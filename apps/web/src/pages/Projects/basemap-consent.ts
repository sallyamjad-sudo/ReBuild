const storageKey = 'rebuild.basemapConsent'

export function createBasemapConsent(
  provider: string,
  getStorage = () => window.sessionStorage,
) {
  const listeners = new Set<() => void>()
  let enabled = false
  try {
    enabled = getStorage().getItem(storageKey) === provider
  } catch {
    // Keep consent in memory when session storage is unavailable.
  }

  return {
    getSnapshot: () => enabled,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    setEnabled(value: boolean) {
      if (enabled === value) return
      enabled = value
      try {
        if (value) getStorage().setItem(storageKey, provider)
        else getStorage().removeItem(storageKey)
      } catch {
        // The in-memory choice still applies to mounted maps.
      }
      listeners.forEach((listener) => listener())
    },
  }
}
