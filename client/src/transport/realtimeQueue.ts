/**
 * Батчинг и приоритизация realtime-событий (WebSocket → стор/кэш).
 *
 * Зачем: каждое WS-событие приходит отдельной задачей и само по себе дергает
 * setState / setQueryData / invalidateQueries. Под нагрузкой (статусы,
 * квитанции, typing, presence) это десятки React-рендеров в секунду.
 *
 * Здесь события копятся в три очереди и разбираются не чаще одного раза за
 * кадр:
 *   critical (message / chat_open / read)        → requestAnimationFrame;
 *   normal   (receipts / typing)                  → requestIdleCallback;
 *   low      (presence / module_status / прочее)  → requestIdleCallback.
 *
 * Если в кадре есть и critical, и фоновые события, critical уходит первым,
 * фон разбирается в idle. Одинаковые по смыслу события схлопываются до
 * последнего, `message` не схлопывается никогда и сохраняет порядок прихода
 * (порядок сообщений в чате не переставляется).
 */

export type RealtimeEvent = { type?: string; [key: string]: any };

/** Приоритет входящего события. normal и low разбираются в idle, normal раньше. */
export type EventPriority = 'critical' | 'normal' | 'low';

/** Приоритет исходящего сообщения в сокет. */
export type OutgoingPriority = EventPriority;

/* --------------------------------------------------------------- фильтры -- */

/** Подмножество фильтра @tanstack/react-query, нужное для дедупликации. */
export interface QueryFilterLike {
  queryKey: readonly unknown[];
  type?: string;
  exact?: boolean;
  [key: string]: unknown;
}

/** Контекст одного прохода dispatch: invalidate копит фильтры до конца прохода. */
export interface RealtimeDispatchContext {
  /** Дедуплицированный invalidateQueries: одинаковый фильтр за проход вызовется один раз. */
  invalidate(filter: QueryFilterLike): void;
}

function filterKey(filter: QueryFilterLike): string {
  // Берём только то, что влияет на выбор запросов: predicate-функции не сравниваем.
  try {
    return JSON.stringify([filter.queryKey, filter.type ?? null, filter.exact ?? null]);
  } catch {
    return String(filter.queryKey);
  }
}

interface OpenContext {
  ctx: RealtimeDispatchContext;
  close(): void;
}

/** Контекст на один flush: invalidate после close() уходит в sink сразу. */
function openContext(sink?: (filter: QueryFilterLike) => void): OpenContext {
  const pending = new Map<string, QueryFilterLike>();
  let open = true;
  const emit = (filter: QueryFilterLike) => {
    if (!sink) return;
    try {
      sink(filter);
    } catch {
      /* подписчик не должен ломать разбор батча */
    }
  };
  return {
    ctx: {
      invalidate(filter) {
        if (!filter || !Array.isArray(filter.queryKey)) return;
        if (!open) {
          emit(filter);
          return;
        }
        // Один и тот же запрос за проход инвалидируется один раз (последний фильтр).
        pending.set(filterKey(filter), filter);
      },
    },
    close() {
      open = false;
      for (const filter of pending.values()) emit(filter);
      pending.clear();
    },
  };
}

/* ------------------------------------------------------------- политика -- */

/**
 * Приоритет события по типу (IDEA 9):
 * message/chat_open/read > receipts/typing > presence/module_status/other.
 * Звонки поднимаем в critical: приглашение на звонок не должно ждать idle.
 */
export function priorityOfType(type: string): EventPriority {
  switch (type) {
    case 'message':
    case 'chat_open':
    case 'message_read':
    case 'read':
    case 'call_incoming':
    case 'call_answered':
    case 'call_replaced':
    case 'call_ended':
      return 'critical';
    case 'message_delivered':
    case 'receipt':
    case 'typing':
      return 'normal';
    default:
      return 'low';
  }
}

/**
 * Ключ схлопывания: события с одинаковым ключом в одном батче заменяются
 * последним. null — событие уникально и никогда не схлопывается.
 */
export function mergeKeyOf(event: RealtimeEvent): string | null {
  const type = event?.type;
  switch (type) {
    // Порядок сообщений в чате священен: не схлопываем даже дубликаты.
    case 'message':
      return null;
    case 'message_read':
      return `read:${event.chatId ?? ''}`;
    case 'message_delivered':
      // messageId есть не во всех формах: seq различает их не хуже.
      return `delivered:${event.chatId ?? ''}:${event.messageId ?? event.seq ?? ''}`;
    case 'typing':
      return `typing:${event.chatId ?? ''}:${event.username ?? ''}`;
    case 'presence':
    case 'user_online': {
      const who = event.userId ?? event.user?.userId ?? event.username ?? '';
      return `presence:${who}`;
    }
    case 'module_status': {
      const id = event.module?.id ?? event.moduleId ?? event.module?.publicId ?? 'global';
      return `module:${id}`;
    }
    case 'message_view':
    case 'message_views':
    case 'views':
      return `views:${event.chatId ?? ''}:${event.messageId ?? event.id ?? ''}`;
    case 'message_reaction':
      return `reaction:${event.chatId ?? ''}:${event.messageId ?? ''}`;
    case 'comment_added':
    case 'comment_deleted':
    case 'comment_reaction':
      // Все три ведут к одной инвалидации обсуждения поста.
      return `comment:${event.chatId ?? ''}:${event.messageId ?? ''}`;
    case 'message_edited':
      return `edited:${event.chatId ?? ''}:${event.messageId ?? ''}`;
    case 'message_played':
      return `played:${event.chatId ?? ''}:${event.messageId ?? ''}`;
    case 'message_transcript':
      return `transcript:${event.chatId ?? ''}:${event.messageId ?? ''}`;
    case 'message_poll':
      return `poll:${event.chatId ?? ''}`;
    case 'message_unhidden':
      return `unhidden:${event.chatId ?? ''}`;
    case 'topics_updated':
      return `topics:${event.chatId ?? ''}`;
    case 'chat_added':
    case 'chat_key_added':
      // С объектом чата важен каждый; без него это одна и та же инвалидация ['chats'].
      return event.chat ? null : 'chat_added';
    case 'chat_updated':
      return event.chat ? null : `chat_updated:${event.chatId ?? ''}`;
    default:
      return null;
  }
}

/** Слияние двух схлопнутых событий. По умолчанию побеждает последнее. */
export function mergeEvents(prev: RealtimeEvent, next: RealtimeEvent): RealtimeEvent {
  // message_read монотонен по seq: применяем максимум, даже если пришёл не последним.
  if (prev?.type === 'message_read' && next?.type === 'message_read' && prev.chatId === next.chatId) {
    const a = Number(prev.seq);
    const b = Number(next.seq);
    if (Number.isFinite(a) && Number.isFinite(b) && a > b) return prev;
  }
  return next;
}

/* ---------------------------------------------------------------- очередь -- */

interface BatchEntry {
  event: RealtimeEvent;
  mergeKey: string | null;
}

/**
 * Очередь одного приоритета со схлопыванием.
 * Схлопнутое событие встаёт в позицию последнего прихода: монотонные статусы
 * (delivered/read/presence) применяются после сообщений, которые они описывают.
 */
class EventBatch {
  private entries: Array<BatchEntry | null> = [];
  private index = new Map<string, number>();
  private count = 0;

  constructor(
    private readonly keyOf: (event: RealtimeEvent) => string | null,
    private readonly merge: (prev: RealtimeEvent, next: RealtimeEvent) => RealtimeEvent,
  ) {}

  get size(): number {
    return this.count;
  }

  push(event: RealtimeEvent): void {
    const key = this.keyOf(event);
    if (key !== null) {
      const at = this.index.get(key);
      if (at !== undefined) {
        const prev = this.entries[at];
        if (prev) {
          this.entries[at] = null;
          this.count -= 1;
          this.entries.push({ event: this.merge(prev.event, event), mergeKey: key });
          this.index.set(key, this.entries.length - 1);
          this.count += 1;
          return;
        }
      }
    }
    this.entries.push({ event, mergeKey: key });
    if (key !== null) this.index.set(key, this.entries.length - 1);
    this.count += 1;
  }

  drain(): RealtimeEvent[] {
    const out: RealtimeEvent[] = [];
    for (const entry of this.entries) if (entry) out.push(entry.event);
    this.entries = [];
    this.index.clear();
    this.count = 0;
    return out;
  }

  clear(): void {
    this.entries = [];
    this.index.clear();
    this.count = 0;
  }
}

/* --------------------------------------------------------------- планировщик -- */

export interface RealtimeScheduler {
  frame(cb: () => void): unknown;
  cancelFrame(handle: unknown): void;
  idle(cb: () => void): unknown;
  cancelIdle(handle: unknown): void;
}

/** Бюджет кадра: 60 Гц. В RN/браузере используем настоящий rAF. */
const FRAME_MS = 16;
/** Предел ожидания фонового разбора, чтобы idle не голодал под нагрузкой. */
const IDLE_TIMEOUT_MS = 1000;

const globals = globalThis as unknown as {
  requestAnimationFrame?: (cb: (ts: number) => void) => number;
  cancelAnimationFrame?: (handle: number) => void;
  requestIdleCallback?: (cb: (deadline: { didTimeout: boolean; timeRemaining(): number }) => void, opts?: { timeout: number }) => number;
  cancelIdleCallback?: (handle: number) => void;
};

interface ScheduledHandle {
  kind: 'raf' | 'idle' | 'timeout';
  id: number;
}

/** rAF в скрытой вкладке не тикает: иначе critical-события ждали бы возврата на экран. */
function pageHidden(): boolean {
  try {
    return typeof document !== 'undefined' && document.visibilityState === 'hidden';
  } catch {
    return false;
  }
}

function createScheduler(): RealtimeScheduler {
  const hasFrame = typeof globals.requestAnimationFrame === 'function';
  const hasIdle = typeof globals.requestIdleCallback === 'function';
  return {
    frame(cb) {
      // Скрытая вкладка/фон: таймаут вместо замороженного rAF.
      if (hasFrame && !pageHidden()) {
        return { kind: 'raf', id: globals.requestAnimationFrame!(() => cb()) } satisfies ScheduledHandle;
      }
      return { kind: 'timeout', id: setTimeout(cb, FRAME_MS) as unknown as number } satisfies ScheduledHandle;
    },
    cancelFrame(handle) {
      const h = handle as ScheduledHandle | null;
      if (!h) return;
      if (h.kind === 'raf') globals.cancelAnimationFrame?.(h.id);
      else clearTimeout(h.id as never);
    },
    idle(cb) {
      if (hasIdle) {
        return { kind: 'idle', id: globals.requestIdleCallback!(() => cb(), { timeout: IDLE_TIMEOUT_MS }) } satisfies ScheduledHandle;
      }
      return { kind: 'timeout', id: setTimeout(cb, 0) as unknown as number } satisfies ScheduledHandle;
    },
    cancelIdle(handle) {
      const h = handle as ScheduledHandle | null;
      if (!h) return;
      if (h.kind === 'idle') globals.cancelIdleCallback?.(h.id);
      else clearTimeout(h.id as never);
    },
  };
}

/* ---------------------------------------------------------------- батчер -- */

export interface RealtimeBatcherOptions {
  /** Разбор одного события. Ошибки/рейекты ловятся, батч не прерывается. */
  dispatch: (event: RealtimeEvent, ctx: RealtimeDispatchContext) => void | Promise<void>;
  /** Куда уходят дедуплицированные invalidate-фильтры (обычно qc.invalidateQueries). */
  invalidate?: (filter: QueryFilterLike) => void;
  /** Ошибка разбора одного события (по умолчанию молча игнорируется, как раньше). */
  onError?: (error: unknown, event: RealtimeEvent) => void;
  /** Кастомная классификация (например, поднять call-события или понизить шум). */
  classify?: (event: RealtimeEvent) => EventPriority;
  /** Кастомный ключ схлопывания. */
  mergeKey?: (event: RealtimeEvent) => string | null;
  /** Кастомное слияние схлопнутых событий. */
  merge?: (prev: RealtimeEvent, next: RealtimeEvent) => RealtimeEvent;
  /** Подмена планировщика (тесты). */
  scheduler?: RealtimeScheduler;
}

/**
 * Батчер входящих событий. Один flush на кадр для critical и один на idle для
 * фона; внутри flush порядок событий сохраняется.
 */
export class RealtimeBatcher {
  private readonly dispatch: RealtimeBatcherOptions['dispatch'];
  private readonly invalidate?: RealtimeBatcherOptions['invalidate'];
  private readonly onError?: RealtimeBatcherOptions['onError'];
  private readonly classify: (event: RealtimeEvent) => EventPriority;
  private readonly scheduler: RealtimeScheduler;

  private readonly critical: EventBatch;
  private readonly normal: EventBatch;
  private readonly low: EventBatch;

  private frameHandle: unknown = null;
  private idleHandle: unknown = null;
  private flushingCritical = false;
  private flushingBackground = false;
  private disposed = false;

  constructor(options: RealtimeBatcherOptions) {
    this.dispatch = options.dispatch;
    this.invalidate = options.invalidate;
    this.onError = options.onError;
    this.classify = options.classify ?? ((event) => priorityOfType(String(event?.type ?? '')));
    this.scheduler = options.scheduler ?? createScheduler();
    const keyOf = options.mergeKey ?? mergeKeyOf;
    const merge = options.merge ?? mergeEvents;
    this.critical = new EventBatch(keyOf, merge);
    this.normal = new EventBatch(keyOf, merge);
    this.low = new EventBatch(keyOf, merge);
  }

  /** Сколько событий ждёт разбора (для диагностики/backpressure). */
  pending(): { critical: number; normal: number; low: number } {
    return { critical: this.critical.size, normal: this.normal.size, low: this.low.size };
  }

  /**
   * Принять событие. immediate=true сразу разбирает critical (звонок, открытый чат),
   * не дожидаясь кадра.
   */
  push(event: RealtimeEvent, immediate = false): void {
    if (this.disposed || !event || typeof event !== 'object') return;
    const priority = this.classify(event);
    if (priority === 'critical') {
      this.critical.push(event);
      this.scheduleFrame();
    } else if (priority === 'normal') {
      this.normal.push(event);
      this.scheduleIdle();
    } else {
      this.low.push(event);
      this.scheduleIdle();
    }
    if (immediate) this.flushNow();
  }

  /** Разобрать critical немедленно; фон останется на idle. */
  flushNow(): void {
    this.flushCritical();
    this.scheduleIdleIfNeeded();
  }

  /** Разобрать всё немедленно (реконнект, уход приложения в фон, тесты). */
  flushAll(): void {
    this.flushCritical();
    this.flushBackground();
  }

  dispose(): void {
    this.disposed = true;
    if (this.frameHandle !== null) {
      this.scheduler.cancelFrame(this.frameHandle);
      this.frameHandle = null;
    }
    if (this.idleHandle !== null) {
      this.scheduler.cancelIdle(this.idleHandle);
      this.idleHandle = null;
    }
    this.critical.clear();
    this.normal.clear();
    this.low.clear();
  }

  /* ------------------------------------------------------------ private -- */

  private scheduleFrame(): void {
    if (this.disposed || this.frameHandle !== null) return;
    this.frameHandle = this.scheduler.frame(() => {
      this.frameHandle = null;
      if (this.disposed) return;
      this.flushCritical();
      // Фон после critical: тот же кадр уже не трогаем, уходим в idle.
      this.scheduleIdleIfNeeded();
    });
  }

  private scheduleIdle(): void {
    if (this.disposed || this.idleHandle !== null) return;
    this.idleHandle = this.scheduler.idle(() => {
      this.idleHandle = null;
      if (this.disposed) return;
      // Critical идёт первым: его кадр сам запланирует idle после разбора.
      if (this.critical.size) return;
      this.flushBackground();
    });
  }

  private scheduleIdleIfNeeded(): void {
    if (this.normal.size || this.low.size) this.scheduleIdle();
  }

  private flushCritical(): void {
    if (this.flushingCritical) return;
    if (this.frameHandle !== null) {
      this.scheduler.cancelFrame(this.frameHandle);
      this.frameHandle = null;
    }
    if (!this.critical.size) return;
    const events = this.critical.drain();
    const context = openContext(this.invalidate);
    this.flushingCritical = true;
    try {
      for (const event of events) this.dispatchSafely(event, context.ctx);
    } finally {
      context.close();
      this.flushingCritical = false;
      // Если flush пришёл изнутри dispatch (flushAll/flushNow), фон не должен застрять.
      this.scheduleIdleIfNeeded();
    }
  }

  private flushBackground(): void {
    if (this.flushingBackground || this.flushingCritical) return;
    if (this.idleHandle !== null) {
      this.scheduler.cancelIdle(this.idleHandle);
      this.idleHandle = null;
    }
    if (!this.normal.size && !this.low.size) return;
    // normal раньше low: квитанции/typing важнее presence и статусов модулей.
    const events = [...this.normal.drain(), ...this.low.drain()];
    const context = openContext(this.invalidate);
    this.flushingBackground = true;
    try {
      for (const event of events) this.dispatchSafely(event, context.ctx);
    } finally {
      context.close();
      this.flushingBackground = false;
    }
  }

  private dispatchSafely(event: RealtimeEvent, ctx: RealtimeDispatchContext): void {
    try {
      const result = this.dispatch(event, ctx);
      if (result && typeof (result as Promise<void>).then === 'function') {
        (result as Promise<void>).catch((error) => this.reportError(error, event));
      }
    } catch (error) {
      this.reportError(error, event);
    }
  }

  private reportError(error: unknown, event: RealtimeEvent): void {
    if (!this.onError) return;
    try {
      this.onError(error, event);
    } catch {
      /* обработчик ошибки не должен ломать батч */
    }
  }
}

/* ------------------------------------------------- исходящая приоритет-очередь -- */

const PRIORITY_ORDER: readonly OutgoingPriority[] = ['critical', 'normal', 'low'];

export interface PriorityQueueOptions {
  /** Предел очереди. При переполнении выкидывается самый старый low, затем normal. */
  capacity?: number;
}

/**
 * Маленькая приоритетная очередь для исходящих WS-сообщений (ack/subscribe/read).
 * Внутри приоритета — строгий FIFO; critical не выкидывается никогда.
 */
export class PriorityQueue<T> {
  private readonly buckets: Record<OutgoingPriority, T[]> = { critical: [], normal: [], low: [] };
  private readonly capacity: number;
  private total = 0;

  constructor(options: PriorityQueueOptions = {}) {
    this.capacity = Math.max(1, options.capacity ?? 1000);
  }

  get size(): number {
    return this.total;
  }

  /** true — принято; false — очередь забита critical-элементами. */
  push(item: T, priority: OutgoingPriority = 'normal'): boolean {
    if (this.total >= this.capacity) {
      const victim: OutgoingPriority | null = this.buckets.low.length
        ? 'low'
        : this.buckets.normal.length
          ? 'normal'
          : null;
      if (!victim) return false;
      this.buckets[victim].shift();
      this.total -= 1;
    }
    this.buckets[priority].push(item);
    this.total += 1;
    return true;
  }

  peek(): T | undefined {
    for (const priority of PRIORITY_ORDER) {
      const bucket = this.buckets[priority];
      if (bucket.length) return bucket[0];
    }
    return undefined;
  }

  shift(): T | undefined {
    for (const priority of PRIORITY_ORDER) {
      const bucket = this.buckets[priority];
      if (bucket.length) {
        this.total -= 1;
        return bucket.shift();
      }
    }
    return undefined;
  }

  clear(): void {
    for (const priority of PRIORITY_ORDER) this.buckets[priority] = [];
    this.total = 0;
  }
}

export interface RealtimeSenderOptions<T> {
  /** true — отправлено; false — сокет занят/закрыт, элемент остаётся в очереди. */
  send: (item: T) => boolean;
  capacity?: number;
}

/**
 * Отправка с приоритетом и без потерь при закрытом сокете: неудачная отправка
 * оставляет элемент на месте, следующий flush (onopen) попробует снова.
 */
export class RealtimeSender<T = RealtimeEvent> {
  private readonly queue: PriorityQueue<T>;
  private readonly send: (item: T) => boolean;
  private flushing = false;

  constructor(options: RealtimeSenderOptions<T>) {
    this.send = options.send;
    this.queue = new PriorityQueue<T>({ capacity: options.capacity });
  }

  get size(): number {
    return this.queue.size;
  }

  enqueue(item: T, priority: OutgoingPriority = 'normal'): boolean {
    return this.queue.push(item, priority);
  }

  /** Отправить всё, что сокет принимает; вернуть число отправленных. */
  flush(): number {
    if (this.flushing) return 0;
    this.flushing = true;
    let sent = 0;
    try {
      for (;;) {
        const head = this.queue.peek();
        if (head === undefined) break;
        let ok = false;
        try {
          ok = this.send(head);
        } catch {
          ok = false;
        }
        if (!ok) break;
        this.queue.shift();
        sent += 1;
      }
    } finally {
      this.flushing = false;
    }
    return sent;
  }

  clear(): void {
    this.queue.clear();
  }
}
