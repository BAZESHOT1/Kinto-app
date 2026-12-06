/**
 * Окно мини-приложения (веб и Windows/Electron): iframe в песочнице.
 * Протокол v2 (postMessage, поле kinto: 1):
 *   приложение -> Kinto:  {type:'ready'} | {type:'call', id, method, params} | {type:'close'}
 *   Kinto -> приложение:  {type:'init', ticket, declared, granted, denied, theme} | {type:'result', id, ok, data|error}
 * Сообщения принимаются только от окна нашего iframe и только с адреса приложения; сессия Kinto приложению недоступна.
 */
import React from 'react';

export interface MiniInit {
  ticket: string;
  declared: string[];
  granted: string[];
  denied: string[];
}
export type MiniRpcResult = { ok: true; data: unknown } | { ok: false; error: string; scope?: string };

export interface MiniFrameProps {
  url: string;
  origin: string;
  /** Новый билет и состояние прав (вызывается по каждому «ready» приложения). */
  getInit: () => Promise<MiniInit>;
  /** Вызов API через мост: проверка прав и данные выполняются в Kinto. */
  onCall: (method: string, params: Record<string, unknown>) => Promise<MiniRpcResult>;
  theme: 'dark' | 'light';
  onClose: () => void;
}

export function MiniFrame({ url, origin, getInit, onCall, theme, onClose }: MiniFrameProps) {
  const ref = React.useRef<HTMLIFrameElement | null>(null);

  React.useEffect(() => {
    const send = (msg: Record<string, unknown>) => ref.current?.contentWindow?.postMessage({ kinto: 1, ...msg }, origin);
    const onMessage = async (e: MessageEvent) => {
      if (e.source !== ref.current?.contentWindow || e.origin !== origin) return;
      const d = e.data as { kinto?: number; type?: string; id?: unknown; method?: unknown; params?: unknown } | null;
      if (!d || d.kinto !== 1) return;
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
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [origin, getInit, onCall, theme, onClose]);

  return React.createElement('iframe', {
    ref,
    src: url,
    title: 'Mini',
    // Без allow-top-navigation и allow-popups-to-escape-sandbox: приложение не может увести пользователя со страницы.
    sandbox: 'allow-scripts allow-forms allow-same-origin allow-popups',
    referrerPolicy: 'no-referrer',
    allow: 'clipboard-write',
    style: { border: 0, width: '100%', height: '100%', background: '#000' },
  });
}
