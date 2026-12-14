/** Окно мини-приложения (Android/iOS): WebView, навигация ограничена адресом приложения. Протокол — см. MiniFrame.tsx.
 *
 * Надёжность: watchdog 8 секунд после загрузки (onLoadEnd) без ответа SDK 'ready'
 * -> onLoadError; onError/onHttpError(>=400) до первого успешного init -> onLoadError;
 * вызовы onCall ограничены таймаутом 15 секунд. canGoBack отслеживается через
 * onNavigationStateChange и отдаётся хосту через controls.goBack()/onNavState —
 * так Android hardware back сначала уходит в историю приложения (см. MiniAppHost).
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
 *    доходит до нашего гейта: грузится только адрес приложения, чужой top-frame http(s)
 *    блокируется и уходит хосту на подтверждение «Открыть в браузере?» (onExternalLink).
 */
import React from 'react';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';
import type { MiniFrameProps, MiniRpcResult } from './MiniFrame';

const READY_WATCHDOG_MS = 8000;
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

/** Адрес принадлежит origin приложения (точный origin или origin + путь/запрос/фрагмент). */
function isAppUrl(u: string, origin: string): boolean {
  return u === origin || u.startsWith(`${origin}/`) || u.startsWith(`${origin}?`) || u.startsWith(`${origin}#`);
}
/** Внешняя веб-ссылка: только http/https (прочие схемы гейт блокирует молча). */
function isExternalHttp(u: string): boolean {
  return u.startsWith('http://') || u.startsWith('https://');
}

export function MiniFrame({ url, origin, getInit, onCall, theme, onClose, onReady, onLoadError, onBackAttempt, onNavState, controlsRef, onExternalLink, onFileDownload }: MiniFrameProps) {
  const ref = React.useRef<WebView | null>(null);
  const live = React.useRef({ onReady, onLoadError, onBackAttempt, onNavState, controlsRef, onExternalLink, onFileDownload });
  live.current = { onReady, onLoadError, onBackAttempt, onNavState, controlsRef, onExternalLink, onFileDownload };
  // Один и тот же переход может прийти и через onShouldStartLoadWithRequest, и через
  // onOpenWindow (iOS _blank): второй дубль в пределах секунды хосту не отправляем.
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

  const clearWatchdog = React.useCallback(() => {
    if (watchdog.current) {
      clearTimeout(watchdog.current);
      watchdog.current = null;
    }
  }, []);

  const fail = React.useCallback((reason: string) => {
    clearWatchdog();
    // После успешного init приложение считается загруженным: поздние
    // onHttpError вложенных ресурсов оверлей не поднимают.
    if (failed.current || readyOk.current) return;
    failed.current = true;
    live.current.onLoadError?.(reason);
  }, [clearWatchdog]);

  /** Watchdog «ready»: 8с с монтирования, перезапуск по onLoadEnd (8с ПОСЛЕ загрузки). */
  const armWatchdog = React.useCallback(() => {
    clearWatchdog();
    if (failed.current || readyOk.current) return;
    watchdog.current = setTimeout(() => fail('timeout'), READY_WATCHDOG_MS);
  }, [clearWatchdog, fail]);

  React.useEffect(() => {
    failed.current = false;
    readyOk.current = false;
    canGoBack.current = false;
    armWatchdog();
    return clearWatchdog;
  }, [url, armWatchdog, clearWatchdog]);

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
    let d: { kinto?: number; type?: string; id?: unknown; method?: unknown; params?: unknown; fromHost?: unknown } | null = null;
    try {
      d = JSON.parse(e.nativeEvent.data);
    } catch {
      return;
    }
    if (!d || d.kinto !== 1) return;
    // Защита от чужой страницы: сообщения принимаются, только пока WebView на адресе приложения.
    if (!e.nativeEvent.url || !e.nativeEvent.url.startsWith(origin)) return;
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
        live.current.onNavState?.(s.canGoBack);
      }}
      onLoadEnd={armWatchdog}
      onError={() => fail('load')}
      onHttpError={(e) => {
        const status = e.nativeEvent.statusCode;
        if (status >= 400) fail(`http_${status}`);
      }}
      onShouldStartLoadWithRequest={(req) => {
        if (req.url === 'about:blank' || isAppUrl(req.url, origin)) return true;
        // Чужой top-frame http(s): не грузим, хост спросит «Открыть в браузере?».
        // Чужие подкадры и не-http схемы блокируем молча.
        if (req.isTopFrame && isExternalHttp(req.url)) notifyExternal(req.url);
        return false;
      }}
      // window.open / target=_blank: на iOS событие приходит сюда, на Android при
      // setSupportMultipleWindows={false} _blank уходит в главный кадр (гейт выше).
      onOpenWindow={(e) => {
        const target = e.nativeEvent.targetUrl;
        if (!target) return;
        if (isAppUrl(target, origin)) {
          ref.current?.injectJavaScript(`window.location.href=${JSON.stringify(target)};true;`);
        } else if (isExternalHttp(target)) {
          notifyExternal(target);
        }
      }}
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
      style={{ flex: 1, backgroundColor: '#000' }}
    />
  );
}
