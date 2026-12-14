/**
 * Web PWA: единый service worker оболочки (public/app-sw.js, scope '/').
 *
 * Этот же SW обслуживает web push: src/push/push.web.ts берёт регистрацию
 * отсюда (getAppServiceWorkerRegistration) и передаёт её в FCM getToken,
 * вместо бывшего отдельного /firebase-messaging-sw.js с тем же scope.
 *
 * Регистрация никогда не бросает: нет window/`serviceWorker` (native, SSR)
 * или ошибка сети — возвращаем null, приложение работает как раньше.
 */
import { APP_VERSION } from '../version';
import { useStore } from '../state/useStore';

export const APP_SW_URL = '/app-sw.js';

let registrationPromise: Promise<ServiceWorkerRegistration | null> | null = null;
let updateHandlingAttached = false;
let updatePromptedFor: ServiceWorker | null = null;
let reloadingForUpdate = false;
/**
 * Был ли контроллер при первой регистрации в этой вкладке. Отличает первое
 * появление SW (перезагрузка не нужна и вредна) от обновления поверх
 * работающей оболочки (после SKIP_WAITING — перезагрузка по controllerchange).
 */
let hadControllerOnFirstRegister = false;
/**
 * Было ли взаимодействие пользователя с этой загрузкой страницы. Waiting-воркер,
 * найденный ДО первого тапа/клавиши (типично: ожидание уже было на момент
 * повторного открытия PWA), активируем сразу — перезагрузка по controllerchange
 * происходит до того, как пользователь начал что-либо делать, и эквивалентна
 * следующему холодному открытию. Обновление, найденное уже во время работы,
 * по-прежнему только по тосту: посреди сессии страница не перезагружается.
 */
let userHasInteracted = false;

function isSwSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof navigator !== 'undefined' &&
    'serviceWorker' in navigator &&
    window.isSecureContext
  );
}

function promptUpdate(worker: ServiceWorker): void {
  if (updatePromptedFor === worker) return;
  updatePromptedFor = worker;
  // Ещё не было ни одного тапа/клавиши в этой загрузке — активируем ожидание
  // сразу (см. userHasInteracted): пользователь ещё не начал работу, которую
  // перезагрузка по controllerchange могла бы оборвать.
  if (!userHasInteracted) {
    try {
      worker.postMessage({ type: 'SKIP_WAITING' });
    } catch {
      /* воркер уже ушёл — следующая загрузка подхватит обновление сама */
    }
    return;
  }
  try {
    useStore.getState().pushToast({
      kind: 'info',
      message: 'Доступно обновление — перезагрузить',
      actionLabel: 'Перезагрузить',
      // durationMs 0 — тост не гаснет сам (см. ToastHost): ждёт тапа или свайпа.
      durationMs: 0,
      action: () => {
        try {
          worker.postMessage({ type: 'SKIP_WAITING' });
        } catch {
          /* воркер уже ушёл — следующая загрузка подхватит обновление сама */
        }
      },
    });
  } catch {
    /* toast-система недоступна на этапе загрузки — обновление применится
       при следующем визите (waiting-воркер подхватится там же) */
  }
}

function trackInstallingWorker(worker: ServiceWorker): void {
  if (worker.state === 'installed' && navigator.serviceWorker.controller) {
    promptUpdate(worker);
    return;
  }
  worker.addEventListener('statechange', () => {
    if (worker.state === 'installed' && navigator.serviceWorker.controller) {
      promptUpdate(worker);
    }
  });
}

function attachUpdateHandling(registration: ServiceWorkerRegistration): void {
  if (updateHandlingAttached) return;
  updateHandlingAttached = true;

  // Первый тап/клавиша этой загрузки: дальше обновления — только по тосту.
  const markInteracted = () => {
    userHasInteracted = true;
  };
  window.addEventListener('pointerdown', markInteracted, { once: true });
  window.addEventListener('keydown', markInteracted, { once: true });

  // Уже ждущий воркер от прошлого визита + есть активный контроллер → обновление.
  if (registration.waiting && navigator.serviceWorker.controller) {
    promptUpdate(registration.waiting);
  }
  // Воркер, уже устанавливающийся в момент подписки, мог пропустить момент.
  if (registration.installing) {
    trackInstallingWorker(registration.installing);
  }
  registration.addEventListener('updatefound', () => {
    if (registration.installing) trackInstallingWorker(registration.installing);
  });

  navigator.serviceWorker.addEventListener('controllerchange', () => {
    // Первая установка (контроллера не было) claim() перезагрузку не триггерит:
    // текущая страница просто начинает обслуживаться новым SW дальше.
    if (!hadControllerOnFirstRegister || reloadingForUpdate) return;
    reloadingForUpdate = true;
    try {
      window.location.reload();
    } catch {
      /* ignore */
    }
  });

  // Периодическая проверка обновления при возврате приложения в фокус
  // (не чаще раза в минуту); браузерная своя проверка — раз в сутки/на навигации.
  let lastCheckAt = 0;
  const checkForUpdate = () => {
    const now = Date.now();
    if (now - lastCheckAt < 60_000) return;
    lastCheckAt = now;
    registration.update().catch(() => undefined);
  };
  window.addEventListener('focus', checkForUpdate);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') checkForUpdate();
  });
}

/**
 * Немедленно (без ожидания load) возвращает регистрацию /app-sw.js scope '/'.
 * Общий путь для push (нужна регистрация под getToken при старте сессии) и
 * для отложенной регистрации оболочки — браузер дедуплицирует по scope,
 * здесь дедуплицируем ещё и промисом на вкладку.
 */
export function getAppServiceWorkerRegistration(): Promise<ServiceWorkerRegistration | null> {
  if (registrationPromise) return registrationPromise;
  if (!isSwSupported()) return Promise.resolve(null);

  hadControllerOnFirstRegister = Boolean(navigator.serviceWorker.controller);

  const promise = (async (): Promise<ServiceWorkerRegistration | null> => {
    try {
      // ?v= заставляет браузер перепроверить скрипт при каждой версии клиента;
      // имя кэша внутри SW при этом — ручная константа CACHE_VERSION в app-sw.js.
      const scriptUrl = `${APP_SW_URL}?v=${encodeURIComponent(APP_VERSION)}`;
      const registration = await navigator.serviceWorker.register(scriptUrl, { scope: '/' });
      attachUpdateHandling(registration);
      return registration;
    } catch {
      return null;
    }
  })();

  registrationPromise = promise;
  // Неудачу не кэшируем: следующий вызов (новая сессия/фокус) попробует снова.
  void promise.then((registration) => {
    if (!registration && registrationPromise === promise) registrationPromise = null;
  });
  return promise;
}

/**
 * Регистрация оболочки после полной загрузки страницы (window load), чтобы
 * не конкурировать за сеть с первым рендером. Вызывается из _layout на web.
 */
export function registerAppServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (!isSwSupported()) return Promise.resolve(null);
  if (typeof document !== 'undefined' && document.readyState === 'complete') {
    return getAppServiceWorkerRegistration();
  }
  return new Promise((resolve) => {
    const onLoad = () => {
      window.removeEventListener('load', onLoad);
      resolve(getAppServiceWorkerRegistration());
    };
    window.addEventListener('load', onLoad);
  });
}
