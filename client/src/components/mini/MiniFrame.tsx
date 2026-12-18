/**
 * Окно мини-приложения (веб и Windows/Electron): iframe в песочнице.
 * Протокол v2 (postMessage, поле kinto: 1):
 *   приложение -> Kinto:  {type:'ready'} | {type:'call', id, method, params} | {type:'close'}
 *                       | {type:'back-attempt', fromHost?}
 *   Kinto -> приложение:  {type:'init', ticket, declared, granted, denied, theme} | {type:'result', id, ok, data|error}
 *                       | {type:'back'}
 * Сообщения принимаются только от окна нашего iframe и только с адреса приложения; сессия Kinto приложению недоступна.
 *
 * Надёжность: SDK Kinto НЕ обязателен. Если iframe загрузился, а handshake 'ready'
 * не пришёл (watchdog 8с после загрузки; до первой загрузки grace 20с, потолок 30с),
 * страница считается обычным сайтом: onPlainSite, сплэш убирается, watchdog снимается,
 * страница остаётся интерактивной; поздний ready всё равно обрабатывается (мост жив).
 * onLoadError показывается только при настоящем сбое: ошибка загрузки кадра или
 * timeout ДО onLoad (на вебе это часто запрет встраивания X-Frame-Options/CSP
 * frame-ancestors — хост покажет дружелюбный экран «Открыть в новой вкладке»).
 * Запрет встраивания ПОСЛЕ onLoad на вебе не детектируется: Chromium прислал
 * load и для XFO/frame-ancestors error-страницы, и для обычного чужого сайта,
 * а contentDocument=null / location → SecurityError у обоих одинаково
 * (проверено headless Chromium). Поэтому браузерный режим считает такую
 * страницу загруженной, а хост поверх кадра показывает подсказку-выход.
 * CSP родителя при этом не наследуется: src - настоящая навигация, и чужой
 * документ исполняет свои скрипты под своей CSP (наследование действует только
 * для srcdoc/about:blank/blob/data - именно поэтому здесь НЕ используется srcdoc).
 * Вызовы onCall ограничены таймаутом 15 секунд, чтобы зависший хост-обработчик
 * не вешал приложение.
 * Веб не видит историю iframe (sandbox), поэтому controls.goBack() только шлёт
 * приложению {type:'back'} и возвращает true («поручено приложению»); если
 * приложение не поглотило 'back', SDK отвечает back-attempt с fromHost — тогда onBackAttempt(true).
 *
 * Устройство/ссылки/загрузки на вебе: iframe allow делегирует camera/microphone/geolocation
 * всегда (промпт браузера — настоящий гейт, scopes — только намерение из согласия);
 * загрузки разрешены sandbox allow-downloads и их ведёт браузер; клики по ссылкам внутри
 * cross-origin iframe перехватить нельзя — санкционный выход наружу — SDK Kinto.openLink
 * (bridge-вызов 'openLink', подтверждение показывает хост).
 */
import React from 'react';

export interface MiniInit {
  /**
   * null — офлайн-запуск: Hub-выпуск тикета не было (например, сеть недоступна, а страница
   * поднялась из HTTP-кэша кадра). Хост инжектит это через getInit, кадр пробрасывает как есть.
   */
  ticket: string | null;
  /**
   * true — запуск без сети: ticket=null, granted/denied — последний известный снапшот хоста.
   * Вызовы моста при этом хост fast-fail'ит с error 'offline' (см. MiniAppHost).
   */
  offline?: boolean;
  declared: string[];
  granted: string[];
  denied: string[];
  /** Параметр запуска из диплинка бота (?startapp=), если задан. */
  startParam?: string;
}
export type MiniRpcResult = { ok: true; data: unknown } | { ok: false; error: string; scope?: string };

/** Императивное управление кадром из хоста (назад). */
export interface MiniFrameControls {
  /** true — назад поглощено (native: WebView пошёл назад; web: поручено приложению через {type:'back'}). */
  goBack: () => boolean;
}

export interface MiniFrameProps {
  url: string;
  origin: string;
  /** Новый билет и состояние прав (вызывается по каждому «ready» приложения). */
  getInit: () => Promise<MiniInit>;
  /** Вызов API через мост: проверка прав и данные выполняются в Kinto. */
  onCall: (method: string, params: Record<string, unknown>) => Promise<MiniRpcResult>;
  theme: 'dark' | 'light';
  onClose: () => void;
  /** SDK ответил и init успешно отправлен (кадр готов). */
  onReady?: () => void;
  /**
   * Страница загрузилась, но Kinto SDK не ответил за watchdog: это обычный сайт.
   * Хост убирает сплэш и показывает страницу как есть; поздний ready всё равно
   * обрабатывается (SDK мог загрузиться позже).
   */
  onPlainSite?: () => void;
  /** Загрузка не удалась: 'load' | 'blocked' | 'launch_failed' | 'timeout' (watchdog). */
  onLoadError?: (reason: string) => void;
  /** Прогресс загрузки страницы 0..1 (native onLoadProgress; на вебе события нет). */
  onLoadProgress?: (progress: number) => void;
  /** Приложение просит «назад» (SDK back()); fromHost — приложение не поглотило переданный ему 'back'. */
  onBackAttempt?: (fromHost: boolean) => void;
  /** Native: WebView может идти назад. Web всегда false/не вызывается (история iframe невидима). */
  onNavState?: (canGoBack: boolean) => void;
  /** Native: сменился адрес главного кадра (для адресной строки встроенного браузера). Web не вызывается. */
  onUrlChange?: (url: string) => void;
  /**
   * Внешняя ссылка из приложения (SDK openLink / native top-frame навигация в чужой origin):
   * хост показывает подтверждение «Открыть в браузере?» и открывает Linking-ом.
   * Web-кадр этот колбэк не вызывает (клик внутри cross-origin iframe перехватить нельзя;
   * target=_blank открывает браузер сам — см. allow-popups) — санкционный путь на вебе — SDK openLink.
   */
  onExternalLink?: (url: string) => void;
  /**
   * Native (iOS onFileDownload): страница отдала файл на скачивание — хост скачивает его в кэш.
   * Web обрабатывает загрузки сам (sandbox allow-downloads), Android — внутренний
   * DownloadManager WebView (JS-события скачивания в установленной версии нет).
   */
  onFileDownload?: (url: string) => void;
  /** Хост пишет сюда controls.goBack после монтирования кадра. */
  controlsRef?: React.MutableRefObject<MiniFrameControls | null>;
  /**
   * Режим встроенного браузера (обычная ссылка, не MiniApp): страница сразу считается
   * обычным сайтом после загрузки (без probe/watchdog готовности и без моста), а на
   * нативе разрешена свободная http(s)-навигация внутри кадра. Согласие и Hub-запуск
   * сюда не входят.
   */
  browserMode?: boolean;
}

const READY_WATCHDOG_MS = 8000;
/** Стартовый grace: холодный iframe (TLS, парсинг, большой бандл) может грузиться дольше 8с. */
const INITIAL_WATCHDOG_MS = 20000;
/** Потолок ожидания: медленная загрузка не продлевает watchdog бесконечно. */
const MAX_LOAD_MS = 30000;
const CALL_TIMEOUT_MS = 15000;

/** Гонка с таймаутом: зависший onCall не должен вешать мини-приложение навсегда. */
async function callWithTimeout(p: Promise<MiniRpcResult>): Promise<MiniRpcResult> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<MiniRpcResult>((resolve) => {
    timer = setTimeout(() => resolve({ ok: false, error: 'timeout' }), CALL_TIMEOUT_MS);
  });
  // Проигравшая гонку ветка не должна давать unhandled rejection.
  p.catch(() => undefined);
  try {
    return await Promise.race([p, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function MiniFrame({ url, origin, getInit, onCall, theme, onClose, onReady, onPlainSite, onLoadError, onBackAttempt, onNavState, controlsRef, browserMode = false }: MiniFrameProps) {
  const ref = React.useRef<HTMLIFrameElement | null>(null);
  // Актуальные колбэки без перезапуска слушателя/watchdog при смене их идентичности.
  const live = React.useRef({ onReady, onPlainSite, onLoadError, onBackAttempt, onNavState, controlsRef });
  live.current = { onReady, onPlainSite, onLoadError, onBackAttempt, onNavState, controlsRef };
  const watchdog = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const failed = React.useRef(false);
  const readyOk = React.useRef(false);
  const startedAt = React.useRef(Date.now());
  /** iframe уже прислал load: страница (или её error-документ) отрисована. */
  const loaded = React.useRef(false);
  /** 'ready' от SDK уже приходил. */
  const readySeen = React.useRef(false);
  /** SDK ответил на probe после init (страница точно использует Kinto SDK). */
  const sdkSeen = React.useRef(false);
  /** Обычный сайт без Kinto SDK: watchdog снят, сплэш убран, страница просто работает. */
  const plainSite = React.useRef(false);
  /** init сейчас в пути: повторный ready (например, ответ на probe) не должен запрашивать второй билет. */
  const initInFlight = React.useRef(false);
  const probeTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const probeCount = React.useRef(0);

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

  const post = React.useCallback((msg: Record<string, unknown>) => {
    // targetOrigin - строго origin: запись в БД могла хранить 'https://host/'
    // с хвостовым слэшем, а postMessage с таким targetOrigin бросает SyntaxError
    // (и тогда init/result не уходят вовсе).
    let target = origin;
    try { target = new URL(origin).origin; } catch { /* кривой origin - как есть */ }
    ref.current?.contentWindow?.postMessage({ kinto: 1, ...msg }, target);
  }, [origin]);

  /**
   * Probe «жив ли SDK»: ready мог уйти ДО того, как хост повесил message-listener
   * (iframe стартует в том же коммите, эффект подписки - после). Новый SDK на
   * {type:'probe'} повторяет ready (или отвечает sdk, если init уже был). Старый
   * SDK молчит: для него поведение не меняется, watchdog остаётся.
   */
  const scheduleProbe = React.useCallback(function schedule(): void {
    if (probeTimer.current || readySeen.current || sdkSeen.current || failed.current || plainSite.current || probeCount.current >= 2) return;
    probeTimer.current = setTimeout(() => {
      probeTimer.current = null;
      if (readySeen.current || sdkSeen.current || failed.current || plainSite.current) return;
      probeCount.current += 1;
      post({ type: 'probe' });
      schedule();
    }, 2500);
  }, [post]);

  /**
   * Страница загрузилась, но Kinto SDK не ответил: обычный сайт. Kinto API для
   * мини-приложения необязателен, поэтому это НЕ ошибка: снимаем watchdog и
   * сплэш, страница остаётся интерактивной. failed/readyOk не трогаем, а
   * слушатель сообщений продолжает работать: если SDK появится позже и пришлёт
   * 'ready', init уйдёт как обычно (late ready).
   */
  const declarePlain = React.useCallback(() => {
    if (plainSite.current || readySeen.current || failed.current || readyOk.current) return;
    plainSite.current = true;
    clearWatchdog();
    clearProbe();
    live.current.onPlainSite?.();
  }, [clearWatchdog, clearProbe]);

  const fail = React.useCallback((reason: string) => {
    // Страница отрисовалась, а SDK не ответил до watchdog: это обычный сайт,
    // а не сбой. Ошибку не показываем (см. declarePlain).
    if (reason === 'timeout' && loaded.current && !failed.current && !readyOk.current) {
      declarePlain();
      return;
    }
    clearWatchdog();
    clearProbe();
    // После успешного init приложение считается загруженным: поздние
    // error-события iframe (вложенные ресурсы и т.п.) оверлей не поднимают.
    if (failed.current || readyOk.current) return;
    failed.current = true;
    // Веб: timeout ДО onLoad чаще всего означает запрет встраивания
    // (X-Frame-Options / CSP frame-ancestors): браузер не прислал load.
    // Хост покажет дружелюбный экран «Открыть в новой вкладке», а не ошибку.
    live.current.onLoadError?.(reason === 'timeout' && !loaded.current ? 'blocked' : reason);
  }, [clearWatchdog, clearProbe, declarePlain]);

  /**
   * Watchdog «ready»: при монтировании — стартовый grace, по onLoad iframe — 8с
   * ПОСЛЕ загрузки. Общий потолок MAX_LOAD_MS от монтирования: медленная страница
   * получает больше времени, но не бесконечно. На вебе onLoadProgress нет,
   * поэтому адаптивное продление по прогрессу доступно только native-кадру.
   */
  const armWatchdog = React.useCallback((ms: number = READY_WATCHDOG_MS) => {
    clearWatchdog();
    // Обычный сайт без SDK уже признан загруженным: поздние onLoad
    // (навигация внутри сайта) не должны снова включать ожидание ready.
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
    loaded.current = false;
    readySeen.current = false;
    sdkSeen.current = false;
    plainSite.current = false;
    initInFlight.current = false;
    probeCount.current = 0;
    clearProbe();
    startedAt.current = Date.now();
    armWatchdog(INITIAL_WATCHDOG_MS);
    return () => {
      clearWatchdog();
      clearProbe();
    };
  }, [url, armWatchdog, clearWatchdog, clearProbe]);

  React.useEffect(() => {
    const c = live.current.controlsRef;
    if (!c) return undefined;
    c.current = {
      goBack: () => {
        let target = origin;
        try { target = new URL(origin).origin; } catch { /* кривой origin - как есть */ }
        ref.current?.contentWindow?.postMessage({ kinto: 1, type: 'back' }, target);
        return true;
      },
    };
    return () => { c.current = null; };
  }, [origin]);

  React.useEffect(() => {
    const onMessage = async (e: MessageEvent) => {
      // origin нормализуем как URL: запись mini_apps.origin в БД может хранить
      // 'https://host/' с хвостовым слэшем, а e.origin браузера всегда 'https://host'.
      let expectedOrigin = origin;
      try { expectedOrigin = new URL(origin).origin; } catch { /* кривой origin — сравниваем как есть */ }
      if (e.source !== ref.current?.contentWindow || e.origin !== expectedOrigin) return;
      const d = e.data as { kinto?: number; type?: string; id?: unknown; method?: unknown; params?: unknown; fromHost?: unknown } | null;
      if (!d || d.kinto !== 1) return;
      // Встроенный браузер не является MiniApp: моста нет, чужие ready/call игнорируются.
      if (browserMode) return;
      if (d.type === 'close') onClose();
      else if (d.type === 'back-attempt') live.current.onBackAttempt?.(Boolean(d.fromHost));
      else if (d.type === 'sdk') {
        // Ответ на probe после init: SDK точно есть и уже инициализирован.
        sdkSeen.current = true;
        clearProbe();
      } else if (d.type === 'ready') {
        // Страница доказала, что жива: watchdog готовности больше не нужен.
        // Ожидание launch-тикета ограничено таймаутами api.req, а не 8с кадра.
        readySeen.current = true;
        clearProbe();
        clearWatchdog();
        // Повторный ready (ответ на probe / приложение позвало ready дважды)
        // не должен выпускать второй launch-билет: init уже в пути.
        if (initInFlight.current) return;
        initInFlight.current = true;
        try {
          post({ type: 'init', ...(await getInit()), theme });
          readyOk.current = true;
          live.current.onReady?.();
        } catch {
          post({ type: 'init', error: 'launch_failed' });
          fail('launch_failed');
        } finally {
          initInFlight.current = false;
        }
      } else if (d.type === 'call' && typeof d.method === 'string') {
        const params = d.params && typeof d.params === 'object' ? (d.params as Record<string, unknown>) : {};
        let result: MiniRpcResult;
        try {
          result = await callWithTimeout(onCall(d.method, params));
        } catch {
          result = { ok: false, error: 'internal_error' };
        }
        post({ type: 'result', id: d.id, ...result });
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [origin, getInit, onCall, theme, onClose, clearWatchdog, clearProbe, post, fail, browserMode]);

  return React.createElement('iframe', {
    ref,
    src: url,
    // Заголовок читается скринридером и виден в списке фреймов DevTools: в
    // браузерном режиме это домен сайта, а не общее «Mini».
    title: browserMode ? (() => { try { return new URL(url).host; } catch { return 'Сайт'; } })() : 'Mini',
    // MiniApp: без allow-top-navigation и allow-popups-to-escape-sandbox — приложение не может увести пользователя со страницы.
    // Browser mode: обычный сайт, поэтому popup'ы выходят из песочницы и alert/confirm работают; top-navigation по-прежнему запрещена.
    // allow-downloads: загрузки страницей (blob/data/URL, <a download>) браузер обрабатывает сам.
    sandbox: browserMode
      ? 'allow-scripts allow-forms allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads'
      : 'allow-scripts allow-forms allow-same-origin allow-popups allow-downloads',
    referrerPolicy: 'no-referrer',
    // Возможности устройства делегированы iframe всегда (как в Telegram WebApps): фактический
    // доступ решает промпт браузера/OS для origin приложения. Право scopes camera/geolocation —
    // только строка согласия в Kinto (намерение приложения), она не перехватывает getUserMedia/
    // geolocation.watchPosition напрямую со страницы; bridge-доступ по-прежнему проверяется хостом.
    allow: 'camera; microphone; geolocation; clipboard-write',
    onLoad: () => {
      loaded.current = true;
      // Браузер: страница сразу обычный сайт — без probe и ожидания SDK.
      if (browserMode) {
        declarePlain();
        return;
      }
      armWatchdog();
      scheduleProbe();
    },
    onError: () => fail('load'),
    style: { border: 0, width: '100%', height: '100%', background: '#000' },
  });
}
