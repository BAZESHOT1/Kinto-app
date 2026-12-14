/**
 * Окно мини-приложения (веб и Windows/Electron): iframe в песочнице.
 * Протокол v2 (postMessage, поле kinto: 1):
 *   приложение -> Kinto:  {type:'ready'} | {type:'call', id, method, params} | {type:'close'}
 *                       | {type:'back-attempt', fromHost?}
 *   Kinto -> приложение:  {type:'init', ticket, declared, granted, denied, theme} | {type:'result', id, ok, data|error}
 *                       | {type:'back'}
 * Сообщения принимаются только от окна нашего iframe и только с адреса приложения; сессия Kinto приложению недоступна.
 *
 * Надёжность: watchdog 8 секунд после загрузки iframe без ответа SDK 'ready'
 * (или ошибка загрузки / неудачный launch) -> onLoadError; вызовы onCall
 * ограничены таймаутом 15 секунд, чтобы зависший хост-обработчик не вешал приложение.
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
  /** Загрузка не удалась: 'load' | 'launch_failed' | 'timeout' (watchdog). */
  onLoadError?: (reason: string) => void;
  /** Приложение просит «назад» (SDK back()); fromHost — приложение не поглотило переданный ему 'back'. */
  onBackAttempt?: (fromHost: boolean) => void;
  /** Native: WebView может идти назад. Web всегда false/не вызывается (история iframe невидима). */
  onNavState?: (canGoBack: boolean) => void;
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
}

const READY_WATCHDOG_MS = 8000;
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

export function MiniFrame({ url, origin, getInit, onCall, theme, onClose, onReady, onLoadError, onBackAttempt, onNavState, controlsRef }: MiniFrameProps) {
  const ref = React.useRef<HTMLIFrameElement | null>(null);
  // Актуальные колбэки без перезапуска слушателя/watchdog при смене их идентичности.
  const live = React.useRef({ onReady, onLoadError, onBackAttempt, onNavState, controlsRef });
  live.current = { onReady, onLoadError, onBackAttempt, onNavState, controlsRef };
  const watchdog = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const failed = React.useRef(false);
  const readyOk = React.useRef(false);

  const clearWatchdog = React.useCallback(() => {
    if (watchdog.current) {
      clearTimeout(watchdog.current);
      watchdog.current = null;
    }
  }, []);

  const fail = React.useCallback((reason: string) => {
    clearWatchdog();
    // После успешного init приложение считается загруженным: поздние
    // error-события iframe (вложенные ресурсы и т.п.) оверлей не поднимают.
    if (failed.current || readyOk.current) return;
    failed.current = true;
    live.current.onLoadError?.(reason);
  }, [clearWatchdog]);

  /** Watchdog «ready»: 8с с монтирования, перезапуск по onLoad iframe (8с ПОСЛЕ загрузки). */
  const armWatchdog = React.useCallback(() => {
    clearWatchdog();
    if (failed.current) return;
    watchdog.current = setTimeout(() => fail('timeout'), READY_WATCHDOG_MS);
  }, [clearWatchdog, fail]);

  React.useEffect(() => {
    failed.current = false;
    readyOk.current = false;
    armWatchdog();
    return clearWatchdog;
  }, [url, armWatchdog, clearWatchdog]);

  React.useEffect(() => {
    const c = live.current.controlsRef;
    if (!c) return undefined;
    c.current = {
      goBack: () => {
        ref.current?.contentWindow?.postMessage({ kinto: 1, type: 'back' }, origin);
        return true;
      },
    };
    return () => { c.current = null; };
  }, [origin]);

  React.useEffect(() => {
    const send = (msg: Record<string, unknown>) => ref.current?.contentWindow?.postMessage({ kinto: 1, ...msg }, origin);
    const onMessage = async (e: MessageEvent) => {
      if (e.source !== ref.current?.contentWindow || e.origin !== origin) return;
      const d = e.data as { kinto?: number; type?: string; id?: unknown; method?: unknown; params?: unknown; fromHost?: unknown } | null;
      if (!d || d.kinto !== 1) return;
      if (d.type === 'close') onClose();
      else if (d.type === 'back-attempt') live.current.onBackAttempt?.(Boolean(d.fromHost));
      else if (d.type === 'ready') {
        try {
          send({ type: 'init', ...(await getInit()), theme });
          clearWatchdog();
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
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [origin, getInit, onCall, theme, onClose, clearWatchdog, fail]);

  return React.createElement('iframe', {
    ref,
    src: url,
    title: 'Mini',
    // Без allow-top-navigation и allow-popups-to-escape-sandbox: приложение не может увести пользователя со страницы.
    // allow-downloads: загрузки страницой (blob/data/URL, <a download>) браузер обрабатывает сам.
    sandbox: 'allow-scripts allow-forms allow-same-origin allow-popups allow-downloads',
    referrerPolicy: 'no-referrer',
    // Возможности устройства делегированы iframe всегда (как в Telegram WebApps): фактический
    // доступ решает промпт браузера/OS для origin приложения. Право scopes camera/geolocation —
    // только строка согласия в Kinto (намерение приложения), она не перехватывает getUserMedia/
    // geolocation.watchPosition напрямую со страницы; bridge-доступ по-прежнему проверяется хостом.
    allow: 'camera; microphone; geolocation; clipboard-write',
    onLoad: armWatchdog,
    onError: () => fail('load'),
    style: { border: 0, width: '100%', height: '100%', background: '#000' },
  });
}
