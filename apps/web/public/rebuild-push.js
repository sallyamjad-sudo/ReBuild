/* global self, clients */
self.addEventListener('push', event => {
  event.waitUntil(self.registration.showNotification('ReBuild', {
    body: 'You have a new update in ReBuild.', tag: 'rebuild-update',
  }))
})
self.addEventListener('notificationclick', event => {
  event.notification.close()
  event.waitUntil(clients.openWindow('/projects?notifications=1'))
})
