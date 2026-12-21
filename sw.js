/* 폰 알림 받기 (선톡 · 설정에 따라 답장/편지) — 화면 캐시는 하지 않음 */
self.addEventListener('install', function () { self.skipWaiting(); });
self.addEventListener('activate', function (e) { e.waitUntil(self.clients.claim()); });

self.addEventListener('push', function (e) {
  var d = {};
  try { d = e.data ? e.data.json() : {}; } catch (er) { d = { body: e.data && e.data.text() }; }
  e.waitUntil(self.registration.showNotification(d.title || '새 메시지', {
    body: d.body || '',
    icon: 'icon-192.png',
    badge: 'icon-192.png',
    tag: d.tag || 'msg',
    renotify: true,
    data: { url: self.registration.scope + (d.url || '') }
  }));
});

self.addEventListener('notificationclick', function (e) {
  e.notification.close();
  var url = (e.notification.data && e.notification.data.url) || self.registration.scope;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (list) {
    var sns = url.indexOf('sns.html') > 0;
    for (var i = 0; i < list.length; i++) { if (list[i].url.indexOf(self.registration.scope) === 0 && (list[i].url.indexOf('sns.html') > 0) === sns && 'focus' in list[i]) return list[i].focus(); }
    return self.clients.openWindow(url);
  }));
});
