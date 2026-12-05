/* HAROWEY - avisos: solo muestra "Tenés un mensaje nuevo", sin contenido */
self.addEventListener('install', function () { self.skipWaiting(); });
self.addEventListener('activate', function (e) { e.waitUntil(self.clients.claim()); });
self.addEventListener('push', function (e) {
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (list) {
    for (var i = 0; i < list.length; i++) if (list[i].visibilityState === 'visible') return;
    return self.registration.showNotification('HAROWEY', { body: 'Tenés un mensaje nuevo', tag: 'harowey-msg', icon: '/favicon.png' });
  }));
});
self.addEventListener('notificationclick', function (e) {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (list) {
    if (list.length) return list[0].focus();
    return self.clients.openWindow('/chat/');
  }));
});
