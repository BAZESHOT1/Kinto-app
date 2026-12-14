/* eslint-disable no-undef */
/**
 * Firebase Cloud Messaging service worker (web push).
 * Лежит в public/ и копируется в dist без сборки.
 */
importScripts('https://www.gstatic.com/firebasejs/11.0.2/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/11.0.2/firebase-messaging-compat.js');

firebase.initializeApp({
  apiKey: 'AIzaSyBW8RI2Hp2jezNlprSm-IeawWBRphEFjJY',
  authDomain: 'vdoh-crm.firebaseapp.com',
  projectId: 'vdoh-crm',
  storageBucket: 'vdoh-crm.firebasestorage.app',
  messagingSenderId: '1014607310889',
  appId: '1:1014607310889:web:c184cfeb2c861d0d5d6c38',
  measurementId: 'G-CDLNJE1B6Z',
});

const messaging = firebase.messaging();
const recentNotifications = new Map();

messaging.onBackgroundMessage((payload) => {
  const notification = payload.notification || {};
  const data = payload.data || {};
  // Секретный (e2e) чат / серверное скрытие: generic-превью в любом случае.
  const secret = data.hideContent === '1' || data.encryption === 'e2e';
  const title = secret ? 'Kinto' : notification.title || data.title || 'Kinto';
  const body = secret ? 'Новое сообщение' : notification.body || data.body || '';

  // Стабильный tag сворачивает дубли в одну системную нотификацию даже если
  // сообщение пришло и через SW, и через открытую вкладку.
  const messageId = data.messageId || data.message_id;
  const tag = String(messageId || data.chatId || data.chat_id || 'kinto');
  const now = Date.now();
  for (const [key, at] of recentNotifications) if (now - at > 10_000) recentNotifications.delete(key);
  if (messageId && recentNotifications.has(String(messageId))) return;
  if (messageId) recentNotifications.set(String(messageId), now);
  return self.registration.showNotification(title, {
    body: body,
    data: data,
    icon: '/icon-192.png',
    badge: '/icon-192.png',
    tag,
    renotify: false,
    // Вибрация — только если сервер прислал флаг vibration='1' (поддерживается не везде).
    ...(data.vibration === '1' ? { vibrate: [200, 100, 200] } : {}),
  });
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();

  const data = event.notification.data || {};
  const chatId = data.chatId || data.chat_id;
  let url = chatId ? '/chat/' + encodeURIComponent(chatId) : '/chats';
  if (data.kind === 'call' && data.callId) {
    url = '/chat/' + (chatId ? encodeURIComponent(chatId) : 'x') + '/call?callId=' + encodeURIComponent(data.callId) + '&type=' + encodeURIComponent(data.callKind || '') + '&title=' + encodeURIComponent(data.fromName || '');
  }

  event.waitUntil(
    (async () => {
      const clientList = await self.clients.matchAll({
        type: 'window',
        includeUncontrolled: true,
      });

      for (const client of clientList) {
        if ('focus' in client) {
          try {
            if ('navigate' in client) await client.navigate(url);
          } catch {
            /* навигация недоступна — просто фокусируем вкладку */
          }
          return client.focus();
        }
      }

      return self.clients.openWindow(url);
    })(),
  );
});
