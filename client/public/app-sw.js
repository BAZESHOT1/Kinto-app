/* eslint-disable no-undef, no-restricted-globals */
/**
 * Kinto — единый service worker (scope '/'): offline app-shell + web push.
 *
 * До этого app-shell не кэшировался, а push жил в отдельном
 * /firebase-messaging-sw.js с тем же scope '/'. Два SW с одним scope
 * одновременно существовать не могут (активен последний зарегистрированный),
 * поэтому push-обработчик Firebase (compat) встроен сюда же — один SW,
 * один scope, без осиротевших push-подписок. Старый файл
 * /firebase-messaging-sw.js остаётся в dist только на переходный период:
 * новый клиент его больше не регистрирует, активный старый воркер будет
 * доставлять push, пока не активируется этот (обновление по тосту в
 * src/web/appSw.ts или закрытие всех вкладок).
 *
 * ВНИМАНИЕ CACHE_VERSION: поднимается вручную при любом изменении
 * стратегий ниже или precache-списка. Клиентская регистрация добавляет
 * ?v=<версия приложения> к URL скрипта, но имя кэша внутри SW от этого
 * не зависит. При активации чужие 'klinto-shell-*' кэши удаляются.
 */
/* v2: навигация при не-200 от сети падает в кэшированную оболочку вместо
 * страницы ошибки (переоткрытие PWA в деплой-окне одного из серверов). */
/* v3: /father-app/ и /kinto-mini.js исключены из перехвата (см. fetch ниже):
 * документ father-app при навигации попадал в кэш под ключом '/index.html'
 * (navigationNetworkFirst канонизирует любой 200-навигацию в оболочку) и
 * отравлял офлайн-старт клиента; SDK при этом замораживался cache-first. */
/* v4: тот же байпас для /wallet-app (зеркало father-app): иначе навигация
 * iframe wallet-app на origin клиента писалась в кэш оболочки '/index.html'. */
/* v5: деплой 1.32.35 (База знаний /kb, папки, стекло): старая оболочка из
 * precache удерживала клиент на прежнем бандле после обновления серверов. */
/* v6: пересборка из чистого чекаута после битого бандла 1.32.37
 * (в сборку попало незакоммиченное WIP другой сессии): сбрасываем прекэш. */
/* v7: /admin (отдельный админ-SPA) исключён из перехвата: его HTML нельзя
 * канонизировать в кэш оболочки '/index.html', иначе офлайн/не-200 старт
 * отдаст админку вместо клиента (как было с father-app/wallet-app). */
/* v8: /parser-app (mini app парсер-бота) исключён из перехвата по той же
 * причине: его навигация не должна перезаписывать кэш оболочки клиента. */
const CACHE_VERSION = 33;
const CACHE_NAME = 'klinto-shell-v' + CACHE_VERSION;

/** Минимальная оболочка для офлайн-старта (без API и пользовательских данных). */
const PRECACHE_URLS = [
  '/index.html',
  '/manifest.json',
  '/icon-192.png',
  '/icon-512.png',
  '/icon-maskable-512.png',
  '/icon.svg',
  '/favicon.ico',
  '/apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      // allSettled-подход: недоступность одной иконки не должна валить
      // установку всего SW (иначе не будет ни кэша, ни push).
      await Promise.all(
        PRECACHE_URLS.map(async (url) => {
          try {
            await cache.add(url);
          } catch {
            /* precache элемента не удался — докачается runtime-кэшем */
          }
        }),
      );
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((key) => key.startsWith('klinto-shell-') && key !== CACHE_NAME)
          .map((key) => caches.delete(key)),
      );
      await self.clients.claim();
    })(),
  );
});

/** Клиент (src/web/appSw.ts) шлёт это после тапа по тосту «обновление». */
self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

const STATIC_EXTENSIONS = /\.(?:png|jpe?g|webp|gif|svg|ico|css|js|woff2?|ttf|otf)$/i;

function isStaticAsset(pathname) {
  if (pathname === '/manifest.json') return true;
  // Служебные скрипты SW никогда не кладём в runtime-кэш как статику.
  if (pathname === '/app-sw.js' || pathname === '/firebase-messaging-sw.js') return false;
  return pathname.startsWith('/_expo/') || STATIC_EXTENSIONS.test(pathname);
}

async function cacheFirst(request) {
  const cache = await caches.open(CACHE_NAME);
  const cached = (await cache.match(request)) || (await cache.match(request, { ignoreSearch: true }));
  if (cached) return cached;
  const response = await fetch(request);
  if (response && response.status === 200) {
    try {
      await cache.put(request, response.clone());
    } catch {
      /* Vary:* и т.п. — отдаём сеть без кэша */
    }
  }
  return response;
}

async function navigationNetworkFirst(request, pathname) {
  const cache = await caches.open(CACHE_NAME);
  try {
    const response = await fetch(request);
    if (response && response.status === 200) {
      try {
        // SPA-роуты nginx отдаёт index.html — канонизируем оболочку под
        // '/index.html', чтобы офлайн-fallback не зависел от адреса.
        // Отдельный документ geomap.html кэшируем под своим URL.
        if (pathname === '/geomap.html') {
          await cache.put('/geomap.html', response.clone());
        } else {
          await cache.put('/index.html', response.clone());
        }
      } catch {
        /* не удалось сохранить оболочку — сеть уже ответила */
      }
      return response;
    }
    // Не-200 от сети (деплой-окно, один из серверов ещё не обновился, 503 от
    // прокси): отдаём кэшированную оболочку целиком, а не страницу ошибки
    // сети — связка «старый index + его хэшированные бандлы из runtime-кэша»
    // самосогласована и приложение открывается, как при офлайне. Кэша нет —
    // возвращаем исходный ответ сети как раньше.
    const cachedOnError =
      (await cache.match(request, { ignoreSearch: true })) || (await cache.match('/index.html'));
    return cachedOnError || response;
  } catch {
    const cached =
      (await cache.match(request, { ignoreSearch: true })) || (await cache.match('/index.html'));
    if (cached) return cached;
    // Первый визит офлайн: оболочку взять неоткуда — короткая заглушка.
    return new Response(
      '<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Kinto</title></head><body style="margin:0;background:#0A0E14;color:#E8F0FA;font-family:system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;text-align:center;padding:24px"><p>Нет соединения.<br>Откройте Kinto снова, когда сеть появится.</p></body></html>',
      { headers: { 'Content-Type': 'text/html; charset=utf-8' } },
    );
  }
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  // Только GET same-origin; всё остальное (POST API, кросс-ориджин тайлы карт,
  // внешние медиа) браузер делает сам, SW не вмешивается.
  if (request.method !== 'GET') return;
  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }
  if (url.origin !== self.location.origin) return;
  // Range/медиа (аудио/видео звонков и вложений) не кэшируем и не ломаем стриминг.
  if (request.headers.has('range')) return;
  if (request.destination === 'audio' || request.destination === 'video') return;

  const pathname = url.pathname;

  // API/WS — никогда не кэшируем: только сеть (или офлайн-ошибка приложения).
  if (
    pathname === '/api' ||
    pathname.startsWith('/api/') ||
    pathname === '/v1' ||
    pathname.startsWith('/v1/') ||
    pathname === '/ws' ||
    pathname.startsWith('/ws/')
  ) {
    return;
  }

  // Father/wallet mini-apps — чужие документы со своим жизненным циклом (iframe в MiniFrame,
  // origin hub.*): SW их не ведёт. Иначе navigationNetworkFirst запишет их HTML
  // в кэш оболочки '/index.html' и офлайн/не-200 старт отдаст пользователю mini-app
  // вместо клиента; а fallback к оболочке для самих /father-app/ и /wallet-app/ не нужен.
  // SDK (/kinto-mini.js) мини-приложения грузят сами — cache-first навсегда морозил бы
  // его версию, поэтому тоже мимо SW (HTTP-кэш/серверные заголовки — как раньше).
  if (
    pathname === '/father-app' || pathname.startsWith('/father-app/') ||
    pathname === '/wallet-app' || pathname.startsWith('/wallet-app/') ||
    pathname === '/parser-app' || pathname.startsWith('/parser-app/') ||
    // Админ-SPA: отдельный документ и свои хэшированные ассеты. Без байпаса
    // навигация /admin перезаписала бы кэш оболочки клиента.
    pathname === '/admin' || pathname.startsWith('/admin/') ||
    pathname === '/kinto-mini.js'
  ) {
    return;
  }

  if (request.mode === 'navigate') {
    event.respondWith(navigationNetworkFirst(request, pathname));
    return;
  }

  if (isStaticAsset(pathname)) {
    event.respondWith(cacheFirst(request));
    return;
  }
  // Прочие same-origin GET (/node/…) — bypass: SW не перехватывает.
});

/* ------------------------------------------------------------------ push --
 * Firebase compat внутри app-shell SW. Конфиг продублирован из
 * src/push/push.web.ts (FIREBASE_CONFIG) и бывшего firebase-messaging-sw.js —
 * менять все места одновременно. Версии compat-скриптов те же, что были
 * в отдельном push-SW. Весь блок в try/catch: недоступность CDN gstatic
 * в момент установки не должна ломать install/fetch-обработчики выше.
 */
try {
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
} catch {
  /* Firebase недоступен в этой версии SW — push-подписка не заведётся,
     но app-shell кэш продолжит работать; клиент предупредит в консоль. */
}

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
