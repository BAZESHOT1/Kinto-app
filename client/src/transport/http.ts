/**
 * Реальный транспорт работы с Hub: WebSocket для конвертов +
 * периодический репорт доставки в сеть.
 */
import * as api from '../data/api';
import { wsUrl } from '../data/api';
import type { Envelope } from '../data/api';
import { useStore } from '../state/useStore';
import { noteWsEvent } from '../perf/metrics';
import {
  RealtimeBatcher,
  RealtimeSender,
  priorityOfType,
  type OutgoingPriority,
  type RealtimeEvent,
} from './realtimeQueue';

export interface HttpTransportHandlers {
  onEnvelope: (e: Envelope) => void;
  onDelivered: (chatId: string, messageId: string) => void;
  onRead: (chatId: string, seq: number) => void;
  onChatChanged: () => void;
  onChatKey: (chatId: string) => void;
  /** Входящий аудиозвонок (личный или групповой). */
  onCallIncoming?: (event: Record<string, unknown>) => void;
}

export class HttpTransport {
  private ws: WebSocket | null = null;
  private handlers: HttpTransportHandlers;
  private retryTimer: any = null;
  /** Батчинг входящих: один разбор на кадр вместо разбора на каждое событие. */
  private batcher: RealtimeBatcher;
  /** Исходящие с приоритетом: ack/subscribe/read не тонут под presence-шумом. */
  private readonly sender: RealtimeSender<RealtimeEvent>;

  constructor(handlers: HttpTransportHandlers) {
    this.handlers = handlers;
    this.batcher = new RealtimeBatcher({
      dispatch: (event) => this.dispatch(event),
    });
    this.sender = new RealtimeSender<RealtimeEvent>({
      send: (event) => this.write(event),
    });
  }

  /** Разбор одного события: единственное место, где handlers дергаются из WS. */
  private dispatch(event: RealtimeEvent): void {
    if (event.type === 'message') this.handlers.onEnvelope(event.message as Envelope);
    else if (event.type === 'message_delivered') this.handlers.onDelivered(event.chatId, event.messageId);
    else if (event.type === 'message_read') this.handlers.onRead(event.chatId, event.seq);
    else if (event.type === 'chat_added' || event.type === 'chat_key_added') this.handlers.onChatChanged();
    else if (event.type === 'call_incoming') this.handlers.onCallIncoming?.(event);
  }

  /**
   * Отправить событие в сокет с приоритетом. Если сокет занят/закрыт, событие
   * остаётся в очереди и уйдёт при следующем flush (onopen).
   */
  send(event: RealtimeEvent, priority: OutgoingPriority = priorityOfType(String(event?.type ?? ''))): boolean {
    const accepted = this.sender.enqueue(event, priority);
    this.sender.flush();
    return accepted;
  }

  private write(event: RealtimeEvent): boolean {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    try {
      ws.send(JSON.stringify(event));
      return true;
    } catch {
      return false;
    }
  }

  start(initialToken: string | null): void {
    const store = useStore.getState();
    if (!initialToken) {
      store.setTransportOnline(false);
      return;
    }
    // stop() мог закрыть батчер: новый цикл жизни начинается с чистого.
    this.batcher = new RealtimeBatcher({ dispatch: (event) => this.dispatch(event) });
    this.connect(initialToken);
  }

  private connect(token: string): void {
    try {
      const ws = new WebSocket(wsUrl(token));
      this.ws = ws;

      ws.onopen = () => {
        useStore.getState().setTransportOnline(true);
        // Накопленные за время обрыва исходящие: сначала critical, затем остальное.
        this.sender.flush();
      };
      ws.onerror = () => {
        useStore.getState().setTransportOnline(false);
      };
      ws.onclose = () => {
        useStore.getState().setTransportOnline(false);
        this.ws = null;
        if (this.retryTimer) clearTimeout(this.retryTimer);
        this.retryTimer = setTimeout(() => this.reconnect(), 4000);
      };
      ws.onmessage = (raw) => {
        noteWsEvent();
        try {
          // Разбор отложен до кадра: statuses/typing/presence схлопнутся в один проход.
          this.batcher.push(JSON.parse(String(raw.data)));
        } catch {
          /* некорректное сообщение */
        }
      };
    } catch {
      useStore.getState().setTransportOnline(false);
    }
  }

  private reconnect(): void {
    void (async () => {
      const token = (await api.ensureAccessToken()) || api.getSession()?.accessToken;
      if (!token) return;
      this.connect(token);
    })();
  }

  stop(): void {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.batcher.dispose();
    this.sender.clear();
    this.ws?.close();
    this.ws = null;
    useStore.getState().setTransportOnline(false);
  }
}
