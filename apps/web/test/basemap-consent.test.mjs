import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createBasemapConsent } from '../src/pages/Projects/basemap-consent.ts'

function session() {
  const items = new Map()
  return () => ({
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => items.set(key, value),
    removeItem: (key) => items.delete(key),
  })
}

test('remembers consent for the same session and provider until hidden', () => {
  const getStorage = session()
  const consent = createBasemapConsent('provider', getStorage)
  assert.equal(consent.getSnapshot(), false)
  const observed = []
  const unsubscribe = consent.subscribe(() => observed.push(consent.getSnapshot()))
  consent.setEnabled(true)
  assert.equal(createBasemapConsent('provider', getStorage).getSnapshot(), true)
  assert.equal(createBasemapConsent('different', getStorage).getSnapshot(), false)
  assert.equal(createBasemapConsent('provider', session()).getSnapshot(), false)

  consent.setEnabled(false)
  unsubscribe()
  assert.equal(createBasemapConsent('provider', getStorage).getSnapshot(), false)
  consent.setEnabled(true)
  assert.deepEqual(observed, [true, false])
})

test('keeps an in-memory choice when session storage is blocked', () => {
  const consent = createBasemapConsent('provider', () => {
    throw new Error('Session storage is blocked')
  })
  assert.equal(consent.getSnapshot(), false)
  consent.setEnabled(true)
  assert.equal(consent.getSnapshot(), true)
  consent.setEnabled(false)
  assert.equal(consent.getSnapshot(), false)
})
