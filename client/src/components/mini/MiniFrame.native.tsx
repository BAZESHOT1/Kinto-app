/** Окно мини-приложения (Android/iOS): WebView, навигация ограничена адресом приложения. Протокол — см. MiniFrame.tsx.
 *
 * Надёжность: watchdog 8 секунд после загрузки (onLoadEnd) без ответа SDK 'ready'
 * -> onLoadError; onError/onHttpError(>=400) до первого успешного init -> onLoadError;
 * вызовы onCall ограничены таймаутом 15 секунд. canGoBack отслеживается через
 * onNavigationStateChange и отдаётся хосту через controls.goBack()/onNavState —
 * так Android hardware back сначала уходит в историю приложения (см. MiniAppHost).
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

export function MiniFrame({ url, origin, getInit, onCall, theme, onClose, onReady, onLoadError, onBackAttempt, onNavState, controlsRef }: MiniFrameProps) {
  const ref = React.useRef<WebView | null>(null);
  const live = React.useRef({ onReady, onLoadError, onBackAttempt, onNavState, controlsRef });
  live.current = { onReady, onLoadError, onBackAttempt, onNavState, controlsRef };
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
      originWhitelist={[`${origin}*`]}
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
      onShouldStartLoadWithRequest={(req) => req.url.startsWith(origin) || req.url === 'about:blank'}
      javaScriptEnabled
      domStorageEnabled
      thirdPartyCookiesEnabled={false}
      sharedCookiesEnabled={false}
      setSupportMultipleWindows={false}
      allowsInlineMediaPlayback
      style={{ flex: 1, backgroundColor: '#000' }}
    />
  );
}
