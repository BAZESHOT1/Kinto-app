/** Окно мини-приложения (Android/iOS): WebView, навигация ограничена адресом приложения. Протокол — см. MiniFrame.tsx. */
import React from 'react';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';
import type { MiniFrameProps } from './MiniFrame';

export function MiniFrame({ url, origin, getInit, onCall, theme, onClose }: MiniFrameProps) {
  const ref = React.useRef<WebView | null>(null);

  const send = (msg: Record<string, unknown>) => {
    const data = JSON.stringify({ kinto: 1, ...msg });
    ref.current?.injectJavaScript(`window.dispatchEvent(new MessageEvent('message',{data:${JSON.stringify(data)}}));true;`);
  };

  const onMessage = async (e: WebViewMessageEvent) => {
    let d: { kinto?: number; type?: string; id?: unknown; method?: unknown; params?: unknown } | null = null;
    try {
      d = JSON.parse(e.nativeEvent.data);
    } catch {
      return;
    }
    if (!d || d.kinto !== 1) return;
    // Защита от чужой страницы: сообщения принимаются, только пока WebView на адресе приложения.
    if (!e.nativeEvent.url || !e.nativeEvent.url.startsWith(origin)) return;
    if (d.type === 'close') onClose();
    else if (d.type === 'ready') {
      try {
        send({ type: 'init', ...(await getInit()), theme });
      } catch {
        send({ type: 'init', error: 'launch_failed' });
      }
    } else if (d.type === 'call' && typeof d.method === 'string') {
      const params = d.params && typeof d.params === 'object' ? (d.params as Record<string, unknown>) : {};
      send({ type: 'result', id: d.id, ...(await onCall(d.method, params)) });
    }
  };

  return (
    <WebView
      ref={ref}
      source={{ uri: url }}
      originWhitelist={[`${origin}*`]}
      onMessage={onMessage}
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
