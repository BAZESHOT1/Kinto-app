/** Окно мини-приложения (Android/iOS): WebView, навигация ограничена адресом приложения. Протокол — см. MiniFrame.tsx.
 *
 * Надёжность: watchdog 12 секунд после загрузки (onLoadEnd) без ответа SDK 'ready'
 * -> onLoadError; до первого onLoadEnd действует стартовый grace-период 20 секунд
 * (холодный WebView на слабом устройстве может грузиться дольше обычного watchdog'а —
 * иначе он срабатывал до загрузки страницы). Если onLoadProgress растёт, grace
 * продлевается, но не дольше 30 секунд от монтирования. Если страница загрузилась,
 * а 'ready' не дошёл, хост дважды (2.5с и 5с) инжектит повторный Kinto.ready() —
 * публичный метод SDK заново шлёт ready тем же мостом. onError/onHttpError(>=400,
 * только главный кадр)/onRenderProcessGone/onContentProcessDidTerminate до первого
 * успешного init -> onLoadError; вызовы onCall ограничены таймаутом 15 секунд.
 * Обычный сайт без Kinto SDK (window.Kinto нет после загрузки) не считается ошибкой:
 * после двух зондов (или по watchdog после onLoadEnd, если зонды не ответили) сплэш
 * убирается, watchdog снимается, страница работает как сайт; поздний ready всё равно
 * обрабатывается. Ошибкой остаются только настоящие сбои: onError/onHttpError(>=400,
 * главный кадр)/onRenderProcessGone/onContentProcessDidTerminate/неудачный launch.
 * canGoBack отслеживается через onNavigationStateChange и отдаётся хосту через
 * controls.goBack()/onNavState — так Android hardware back сначала уходит в историю
 * приложения (см. MiniAppHost).
 *
 * Устройство/ссылки/загрузки (react-native-webview 13.12.5 — проверено по типам и нативному коду):
 *  - JS-пропов onPermissionRequest/onDownloadStart в этой версии НЕТ. Android: камера/микрофон —
 *    внутренний WebChromeClient сам спрашивает OS-permissions (CAMERA/RECORD_AUDIO), геопозиция —
 *    onGeolocationPermissionsShowPrompt + ACCESS_FINE_LOCATION (нужен geolocationEnabled=true);
 *    загрузки ведёт внутренний DownloadManager в публичный Downloads. iOS: медиа — системный
 *    промпт WKWebView (mediaCapturePermissionGrantType), геопозиция — системный промпт,
 *    загрузки с Content-Disposition/non-renderable MIME — проп onFileDownload (только iOS).
 *    Модель как на вебе: контейнер разрешает возможности, гейт — промпт браузера/OS;
 *    scopes camera/geolocation в Kinto — строка согласия о намерении, страница обходит ими мост.
 *  - Внешние http(s)-ссылки: originWhitelist расширен до http(s)://* НАМЕРЕННО. Со старым
 *    whitelist=[origin*] библиотека сама открывала несовпавшие URL через Linking БЕЗ
 *    подтверждения и наш onShouldStartLoadWithRequest их не видел. Теперь каждая навигация
 *    доходит до нашего гейта: грузится адрес приложения и его сайта (origin + поддомены,
 *    см. isSameSiteUrl), чужой top-frame http(s) блокируется и уходит хосту на
 *    подтверждение «Открыть в браузере?» (onExternalLink).
 *  - onOpenWindow ставить НЕЛЬЗЯ (регрессия 1.32.12, ломала ВСЕ приложения на iOS):
 *    в apple/RNCWebViewImpl.m decidePolicyForNavigationAction при заданном onOpenWindow
 *    ОТМЕНЯЕТ каждую навигацию с targetFrame==nil — а это начальная загрузка source и
 *    любая программная навигация (window.location) — и зовёт onOpenWindow. Наш обработчик
 *    для app-адреса писал location.href, который снова попадал под отмену: петля, пустая
 *    страница, watchdog-ошибка. Без пропa window.open/_blank на iOS библиотека сама грузит
 *    цель в этот же WebView (createWebViewWithConfiguration -> loadRequest) — гейт ниже
 *    решает по тому же правилу (app-origin проходит, внешний http(s) блокируется);
 *    санкционный путь наружу — SDK openLink с подтверждением хоста. На Android при
 *    setSupportMultipleWindows={false} _blank и так уходит в главный кадр (гейт видит).
 */
import React from 'react';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';
import type { MiniFrameProps, MiniRpcResult } from './MiniFrame';

/** 12с после загрузки: хватает на повторный handshake (2.5с + 2.5с) и init по сети. */
const READY_WATCHDOG_MS = 12000;
/** Grace до первого onLoadEnd: холодный старт WebView на слабом Android-устройстве
 *  (спавн рендерера + TLS + парсинг) может превышать обычные 8 секунд watchdog'а. */
const INITIAL_WATCHDOG_MS = 20000;
/** Потолок ожидания: прогресс загрузки продлевает grace, но не бесконечно. */
const MAX_LOAD_MS = 30000;
const CALL_TIMEOUT_MS = 15000;

/** Гонка с таймаутом: зависший onCall не должен вешать мини-приложение навсегда. */
async function callWithTimeout(p: Promise<MiniRpcResult>): Promise<MiniRpcResult> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<MiniRpcResult>((resolve) => {
    timer = setTimeout(() => resolve({ ok: false, error: 'timeout' }), CALL_TIMEOUT_MS);
  });
  p.catch(() => undefined);
  try {
    return await Promise.race([p, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Origin без хвостового слэша: запись в БД могла хранить 'https://host/'. */
function normalizedOrigin(origin: string): string {
  try { return new URL(origin).origin; } catch { return origin.replace(/\/+$/, ''); }
}
/** Адрес принадлежит origin приложения (точный origin или origin + путь/запрос/фрагмент). */
function isAppUrl(u: string, origin: string): boolean {
  const base = normalizedOrigin(origin);
  return u === base || u.startsWith(`${base}/`) || u.startsWith(`${base}?`) || u.startsWith(`${base}#`);
}
/** Внешняя веб-ссылка: только http/https (прочие схемы гейт блокирует молча). */
function isExternalHttp(u: string): boolean {
  return u.startsWith('http://') || u.startsWith('https://');
}
/**
 * Тот же сайт, что и у приложения: точный origin или его поддомен/родительский домен
 * (www.google.com <-> google.com, accounts.google.com). Обычный сайт внутри мини
 * обязан свободно ходить по своим страницам и поддоменам (редирект на www, вход,
 * справка) без подтверждения «Открыть в браузере?» на каждый клик. Сравнение по
 * суффиксу hostname, а не по eTLD+1: чужой сайт на соседнем поддомене (a.github.io
 * vs b.github.io) не проходит, а публичные суффиксы без списка PSL не разбираем.
 */
function isSameSiteUrl(u: string, origin: string): boolean {
  if (isAppUrl(u, origin)) return true;
  let targetHost = '';
  let originHost = '';
  try {
    targetHost = new URL(u).hostname.toLowerCase();
    originHost = new URL(origin).hostname.toLowerCase();
  } catch {
    return false;
  }
  if (!targetHost || !originHost) return false;
  const stripWww = (h: string) => h.replace(/^www\./, '');
  const a = stripWww(targetHost);
  const b = stripWww(originHost);
  return a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`);
}

export function MiniFrame({ url, origin, getInit, onCall, theme, onClose, onReady, onPlainSite, onLoadError, onLoadProgress, onBackAttempt, onNavState, onUrlChange, controlsRef, onExternalLink, onFileDownload, browserMode = false }: MiniFrameProps) {
  const ref = React.useRef<WebView | null>(null);
  const live = React.useRef({ onReady, onPlainSite, onLoadError, onLoadProgress, onBackAttempt, onNavState, onUrlChange, controlsRef, onExternalLink, onFileDownload });
  live.current = { onReady, onPlainSite, onLoadError, onLoadProgress, onBackAttempt, onNavState, onUrlChange, controlsRef, onExternalLink, onFileDownload };
  // Один и тот же переход может прийти дублем (гейт + повторная навигация):
  // второй дубль в пределах секунды хосту не отправляем.
  const lastExternal = React.useRef<{ url: string; at: number }>({ url: '', at: 0 });
  const notifyExternal = React.useCallback((u: string) => {
    const now = Date.now();
    if (lastExternal.current.url === u && now - lastExternal.current.at < 1500) return;
    lastExternal.current = { url: u, at: now };
    live.current.onExternalLink?.(u);
  }, []);
  const watchdog = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const failed = React.useRef(false);
  const readyOk = React.useRef(false);
  const canGoBack = React.useRef(false);
  /** Текущий адрес главного кадра (onNavigationStateChange): в браузерном режиме по нему
   *  отличаем настоящую ошибку страницы от ошибки подресурса/подкадра. */
  const mainUrl = React.useRef('');
  const startedAt = React.useRef(Date.now());
  const lastProgress = React.useRef(0);
  /** 'ready' от страницы уже приходил (даже если init ещё в пути). */
  const readySeen = React.useRef(false);
  /** Страница реально догрузилась (onLoadEnd) — для диагностики timeout. */
  const loadEnded = React.useRef(false);
  const probeTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const probeCount = React.useRef(0);
  /** Зондов без window.Kinto: после двух страница считается обычным сайтом без SDK. */
  const sdkMissing = React.useRef(0);
  /** Обычный сайт без Kinto SDK: watchdog снят, сплэш убран, страница просто работает. */
  const plainSite = React.useRef(false);

  const clearWatchdog = React.useCallback(() => {
    if (watchdog.current) {
      clearTimeout(watchdog.current);
      watchdog.current = null;
    }
  }, []);

  const clearProbe = React.useCallback(() => {
    if (probeTimer.current) {
      clearTimeout(probeTimer.current);
      probeTimer.current = null;
    }
  }, []);

  /**
   * Повторный handshake, если страница загрузилась, а её 'ready' до нас не дошёл
   * (потерялось событие моста/гонка с монтированием WebView). Kinto.ready() —
   * публичный метод SDK: каждый вызов заново шлёт {type:'ready'} тем же мостом.
   * Не больше двух проб с шагом 2.5с: укладываемся в watchdog и не спамим
   * launch-эндпоинт повторными ready, если первый уже обрабатывается (readySeen).
   */
  const scheduleProbe = React.useCallback(function schedule(): void {
    if (probeTimer.current || readySeen.current || failed.current || plainSite.current || probeCount.current >= 2) return;
    probeTimer.current = setTimeout(() => {
      probeTimer.current = null;
      if (readySeen.current || failed.current || plainSite.current) return;
      probeCount.current += 1;
      // Если SDK есть — повторяем ready (потерянное событие моста). Если нет —
      // сообщаем хосту: обычный сайт без интеграции не должен ждать ready.
      ref.current?.injectJavaScript(
        '(function(){try{if(window.Kinto&&typeof window.Kinto.ready==="function"){window.Kinto.ready().catch(function(){});return;}if(window.ReactNativeWebView&&typeof window.ReactNativeWebView.postMessage==="function"){window.ReactNativeWebView.postMessage(JSON.stringify({kinto:1,type:"probe",hasSdk:false}));}}catch(e){}})();true;',
      );
      schedule();
    }, 2500);
  }, []);

  /**
   * Страница загрузилась, но Kinto SDK не ответил: обычный сайт. Kinto API
   * необязателен, поэтому это НЕ ошибка: сплэш убирается, watchdog снимается,
   * страница остаётся интерактивной. failed/readyOk не трогаем, слушатель
   * сообщений жив: поздний ready всё равно получит init.
   */
  const declarePlain = React.useCallback(() => {
    if (plainSite.current || readySeen.current || failed.current || readyOk.current) return;
    plainSite.current = true;
    clearProbe();
    clearWatchdog();
    live.current.onPlainSite?.();
  }, [clearProbe, clearWatchdog]);

  const fail = React.useCallback((reason: string) => {
    // onLoadEnd был, а SDK не ответил до watchdog: обычный сайт, не сбой.
    if (reason === 'timeout' && loadEnded.current && !failed.current && !readyOk.current) {
      declarePlain();
      return;
    }
    clearWatchdog();
    clearProbe();
    // После успешного init приложение считается загруженным: поздние
    // onHttpError вложенных ресурсов оверлей не поднимают.
    if (failed.current || readyOk.current) return;
    failed.current = true;
    // Маркер для adb logcat (ReactNativeJS): по нему видно, был ли кадр вообще
    // загружен и дошёл ли ready, когда сработал watchdog.
    if (reason === 'timeout') {
      console.warn(`[mini] ready timeout loaded=${loadEnded.current} progress=${lastProgress.current} readySeen=${readySeen.current}`);
    }
    live.current.onLoadError?.(reason);
  }, [clearWatchdog, clearProbe, declarePlain]);

  /**
   * Watchdog «ready»: при монтировании — стартовый grace (INITIAL_WATCHDOG_MS),
   * перезапуск по onLoadEnd (READY_WATCHDOG_MS ПОСЛЕ загрузки) и по росту
   * onLoadProgress (страница жива, просто медленная). Общий потолок MAX_LOAD_MS
   * от монтирования: медленная GrinStore-подобная страница получает до 30с,
   * а реально оборванная сеть падает быстро по onError.
   */
  const armWatchdog = React.useCallback((ms: number = READY_WATCHDOG_MS) => {
    clearWatchdog();
    // Обычный сайт без SDK уже признан загруженным: поздние onLoadEnd
    // (навигация внутри SPA) не должны снова включать ожидание ready.
    if (failed.current || readyOk.current || plainSite.current) return;
    const remaining = MAX_LOAD_MS - (Date.now() - startedAt.current);
    if (remaining <= 0) {
      fail('timeout');
      return;
    }
    watchdog.current = setTimeout(() => fail('timeout'), Math.min(ms, remaining));
  }, [clearWatchdog, fail]);

  React.useEffect(() => {
    failed.current = false;
    readyOk.current = false;
    readySeen.current = false;
    loadEnded.current = false;
    canGoBack.current = false;
    mainUrl.current = '';
    probeCount.current = 0;
    sdkMissing.current = 0;
    plainSite.current = false;
    startedAt.current = Date.now();
    lastProgress.current = 0;
    armWatchdog(INITIAL_WATCHDOG_MS);
    return () => { clearWatchdog(); clearProbe(); };
  }, [url, armWatchdog, clearWatchdog, clearProbe]);

  React.useEffect(() => {
    const c = live.current.controlsRef;
    if (!c) return undefined;
    c.current = {
      goBack: () => {
        if (!canGoBack.current) return false;
        ref.current?.goBack();
        return true;
      },
    };
    return () => { c.current = null; };
  }, []);

  const send = (msg: Record<string, unknown>) => {
    const data = JSON.stringify({ kinto: 1, ...msg });
    ref.current?.injectJavaScript(`window.dispatchEvent(new MessageEvent('message',{data:${JSON.stringify(data)}}));true;`);
  };

  const onMessage = async (e: WebViewMessageEvent) => {
    let d: { kinto?: number; type?: string; id?: unknown; method?: unknown; params?: unknown; fromHost?: unknown; hasSdk?: unknown } | null = null;
    try {
      d = JSON.parse(e.nativeEvent.data);
    } catch {
      return;
    }
    if (!d || d.kinto !== 1) return;
    // Встроенный браузер не является MiniApp: моста нет, чужие ready/call игнорируются.
    if (browserMode) return;
    // Защита от чужой страницы: сообщения принимаются, только пока WebView на адресе приложения.
    // Сравниваем origin как URL, а не префикс строки: 'https://hub.kintoapp.xyz.evil.tld'
    // тоже начинается с origin. Пустой url (Android getUrl() бывает null в ранних
    // колбэках, iOS отдаёт '' при nil _webView.URL) не отбрасываем: навигация и так
    // ограничена onShouldStartLoadWithRequest ниже, а потеря 'ready' из-за этого
    // оставляла приложение навсегда на сплэше до watchdog.
    const messageUrl = e.nativeEvent.url;
    if (messageUrl) {
      let messageOrigin = '';
      let expectedOrigin = origin;
      try {
        messageOrigin = new URL(messageUrl).origin;
        expectedOrigin = new URL(origin).origin;
      } catch { return; }
      if (messageOrigin !== expectedOrigin) {
        console.warn(`[mini] message dropped: origin ${messageOrigin} != ${expectedOrigin}`);
        return;
      }
    }
    if (d.type === 'close') onClose();
    else if (d.type === 'back-attempt') live.current.onBackAttempt?.(Boolean(d.fromHost));
    else if (d.type === 'probe' && d.hasSdk === false) {
      // Два зонда (2.5с и 5с после загрузки) без window.Kinto: это обычный сайт,
      // добавленный как мини-приложение без интеграции. ready не придёт никогда:
      // снимаем watchdog и убираем сплэш, иначе честно загруженная страница
      // закрывалась бы ошибкой «не ответило вовремя» через 12–30с.
      sdkMissing.current += 1;
      if (sdkMissing.current >= 2) declarePlain();
    } else if (d.type === 'ready') {
      // Страница доказала, что жива: watchdog готовности больше не нужен.
      // Ожидание launch-тикета ограничено таймаутами api.req, а не 8с кадра.
      readySeen.current = true;
      clearProbe();
      clearWatchdog();
      try {
        send({ type: 'init', ...(await getInit()), theme });
        readyOk.current = true;
        live.current.onReady?.();
      } catch {
        send({ type: 'init', error: 'launch_failed' });
        fail('launch_failed');
      }
    } else if (d.type === 'call' && typeof d.method === 'string') {
      const params = d.params && typeof d.params === 'object' ? (d.params as Record<string, unknown>) : {};
      let result: MiniRpcResult;
      try {
        result = await callWithTimeout(onCall(d.method, params));
      } catch {
        result = { ok: false, error: 'internal_error' };
      }
      send({ type: 'result', id: d.id, ...result });
    }
  };

  return (
    <WebView
      ref={ref}
      source={{ uri: url }}
      // Намеренно широкий: иначе библиотека сама открывает несовпавшие URL через Linking
      // без подтверждения (см. заголовок файла). Реальный гейт — обработчик ниже.
      originWhitelist={['http://*', 'https://*']}
      onMessage={onMessage}
      onNavigationStateChange={(s) => {
        canGoBack.current = s.canGoBack;
        if (s.url) mainUrl.current = s.url;
        live.current.onNavState?.(s.canGoBack);
        if (s.url) live.current.onUrlChange?.(s.url);
      }}
      onLoadStart={(e) => {
        lastProgress.current = 0;
        // Адрес новой навигации: по нему onError/onHttpError отличают главный
        // кадр от подресурса (в браузерном режиме origin произвольный).
        if (e.nativeEvent.url) mainUrl.current = e.nativeEvent.url;
      }}
      onLoadEnd={() => {
        loadEnded.current = true;
        // Браузер: страница сразу обычный сайт — без probe и ожидания SDK.
        if (browserMode) {
          declarePlain();
          return;
        }
        armWatchdog();
        // Страница загрузилась — если ready потерялся, повторный Kinto.ready()
        // отправит его ещё раз (см. scheduleProbe).
        scheduleProbe();
      }}
      // Прогресс доказывает, что загрузка жива (медленный TLS, тяжёлая страница):
      // продлеваем grace до потолка MAX_LOAD_MS вместо жёстких 8с.
      onLoadProgress={(e) => {
        const p = e.nativeEvent.progress;
        live.current.onLoadProgress?.(p);
        if (readyOk.current || failed.current) return;
        if (p > lastProgress.current + 0.01) {
          lastProgress.current = p;
          armWatchdog();
        }
      }}
      onError={(e) => {
        // Ошибка не главного документа (заблокированная внешняя навигация,
        // подресурс) приложение не закрывает: важен только адрес приложения.
        // В браузерном режиме адрес любой, поэтому сверяем с текущим адресом
        // главного кадра: сбой картинки/рекламы на чужом CDN не должен
        // накрывать рабочую страницу ошибкой.
        const u = e.nativeEvent.url;
        if (browserMode) {
          if (u && mainUrl.current && u !== mainUrl.current) return;
        } else if (u && !isAppUrl(u, origin)) return;
        fail('load');
      }}
      // Рендерер убит системой (нехватка памяти): страница мертва, но без этого
      // обработчика кадр молча ждал бы watchdog; fail сразу показывает «Повторить»
      // (retry перемонтирует WebView с новым рендерером).
      onRenderProcessGone={() => fail('render_gone')}
      // iOS: тот же смысл для WKWebView (процесс контента завершился).
      onContentProcessDidTerminate={() => fail('render_gone')}
      // onHttpError библиотека шлёт только для главного кадра (Android:
      // request.isForMainFrame() в RNCWebViewClient; iOS: navigationResponse.forMainFrame),
      // ошибки картинок/скриптов сюда не попадают и приложение не роняют.
      onHttpError={(e) => {
        const status = e.nativeEvent.statusCode;
        const u = e.nativeEvent.url;
        if (browserMode) {
          if (u && mainUrl.current && u !== mainUrl.current) return;
        } else if (u && !isAppUrl(u, origin)) return;
        if (status >= 400) fail(`http_${status}`);
      }}
      onShouldStartLoadWithRequest={(req) => {
        // Встроенный браузер: это обычный просмотр ссылок, любые http(s)
        // навигации главного кадра разрешены (гейта «чужой домен» здесь нет).
        if (browserMode) return req.url === 'about:blank' || isExternalHttp(req.url);
        // Начальная загрузка и навигация внутри сайта (origin + его поддомены) проходят;
        // гость из чужого домена спрашивается ниже.
        if (req.url === 'about:blank' || isSameSiteUrl(req.url, origin)) return true;
        // Чужой http(s) от пользователя: не грузим, хост спросит «Открыть в браузере?».
        // Чужие подкадры (автонавигации) и не-http схемы блокируем молча.
        // isTopFrame на iOS библиотека считает как [URL isEqual mainDocumentURL]
        // (RNCWebViewImpl.m) — для обычной ссылки на другую страницу это false,
        // поэтому клик главного кадра дополнительно ловим по navigationType;
        // Android всегда шлёт isTopFrame=true (события только главного кадра).
        if ((req.isTopFrame || req.navigationType === 'click') && isExternalHttp(req.url)) notifyExternal(req.url);
        return false;
      }}
      // БЕЗ onOpenWindow — см. заголовок файла: на iOS этот проп отменяет начальную
      // и программные навигации (targetFrame==nil) и ломает загрузку приложения.
      // window.open/_blank без него: iOS грузит цель в этот же WebView (её решает
      // гейт выше), Android при setSupportMultipleWindows={false} — в главный кадр.
      // iOS: навигация с Content-Disposition: attachment или non-renderable MIME.
      // Android скачивания ведёт внутренний DownloadManager (JS-события нет) — хост не зовём.
      onFileDownload={(e) => {
        const u = e.nativeEvent.downloadUrl;
        if (u) live.current.onFileDownload?.(u);
      }}
      javaScriptEnabled
      domStorageEnabled
      thirdPartyCookiesEnabled={false}
      sharedCookiesEnabled={false}
      setSupportMultipleWindows={false}
      allowsInlineMediaPlayback
      // Android: без этого WebSettings.setGeolocationEnabled(false) — watchPosition не работает.
      // iOS геопозицию/камеру не отдаёт пропом — только системные промпты WKWebView.
      geolocationEnabled
      // iOS 15+: каждый медиа-запрос — системный промпт пользователю (значение по умолчанию,
      // записано явно: модель «контейнер разрешает, гейтит промпт», scopes — намерение).
      mediaCapturePermissionGrantType="prompt"
      // GPU: на Android принудительно держим WebView на аппаратном слое (LayerType.HARDWARE):
      // страница и видео композитятся GPU, а не программным слоем. iOS WKWebView
      // GPU-композитится по умолчанию, веб-iframe рисует браузерный композитор.
      // NPU странице недоступен (WebNN в WKWebView не проброшен, в Android WebView
      // экспериментален); WebGPU работает через navigator.gpu, если его даёт версия
      // WebView/браузера — мы его не блокируем и ничего для него не полифилим.
      androidLayerType="hardware"
      style={{ flex: 1, backgroundColor: '#000' }}
    />
  );
}
