/**
 * Мост между приложением и подключённым модулем.
 *
 * Когда интернет недоступен, messaging.ts кладёт шифротекст в модуль
 * (USB/BLE → mesh). Входящие mesh-конверты ModuleProvider отдаёт сюда,
 * а RealtimeBridge обрабатывает их так же, как WebSocket-события.
 */
import type { Envelope } from '../data/api';
import { kmeshV1Enqueue, kmeshV1List, kmeshV1Remove } from '../data/db';

type MeshSender = (chatId: string, envelope: unknown) => Promise<void>;
type MeshV1Sender = (chatId: string, text: string, clientId?: string) => Promise<boolean>;
type MeshListener = (envelope: Envelope) => void;

let sender: MeshSender | null = null;
let v1Sender: MeshV1Sender | null = null;
const listeners = new Set<MeshListener>();
/** Текст, отправленный во время переподключения: уйдёт, как только модуль будет готов. */
const pendingV1: Array<{ chatId: string; text: string; clientId?: string; attempts: number; paused?: boolean; queuedAt?: number; persistId?: string }> = [];

/* Durable-бэкап очереди текстов в kmesh_v1_outbox (db.ts): RAM-очередь выше остаётся
 * основной, а запись в БД страхует от убийства приложения, пока модуль не подключён.
 * Отличительные признаки наших записей: state='LOCAL_MESH_ONLY', пустой ciphertextB64,
 * sender/peer=0, chatRef=65535, msgUuid — случайный hex (persistId). */
function makePersistId(): string {
  try {
    const cryptoObj = (globalThis as { crypto?: { getRandomValues?: (a: Uint8Array) => Uint8Array } }).crypto;
    if (cryptoObj?.getRandomValues) {
      return [...cryptoObj.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
    }
  } catch {
    /* fallback ниже */
  }
  let s = '';
  for (let i = 0; i < 32; i += 1) s += '0123456789abcdef'[Math.floor(Math.random() * 16)];
  return s;
}

async function persistMeshTextBackup(entry: { chatId: string; text: string; clientId?: string; queuedAt?: number; persistId?: string }): Promise<void> {
  if (!entry.persistId) return;
  await kmeshV1Enqueue({
    msgUuid: entry.persistId,
    chatId: entry.chatId,
    chatRef: 65535,
    peerNodeId: 0,
    senderNodeId: 0,
    text: entry.text,
    createdAt: new Date(entry.queuedAt ?? Date.now()).toISOString(),
    ciphertextB64: '',
    nonce: '',
    state: 'LOCAL_MESH_ONLY',
    attempts: 0,
    permanentSignature: '',
    ...(entry.clientId ? { clientId: entry.clientId } : {}),
  });
}

function removePersistedMeshText(persistId?: string): void {
  if (!persistId) return;
  void kmeshV1Remove(persistId).catch(() => undefined);
}

/** Восстановить RAM-очередь из durable-бэкапа (старт приложения / новое подключение модуля). */
export async function rehydratePendingV1FromPersisted(): Promise<number> {
  const rows = await kmeshV1List().catch(() => []);
  const backups = rows
    .filter(
      (r) =>
        r.state === 'LOCAL_MESH_ONLY' &&
        !r.ciphertextB64 &&
        r.senderNodeId === 0 &&
        r.peerNodeId === 0 &&
        Boolean(r.text) &&
        !r.text.startsWith('\u0001'),
    )
    .sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0));
  let added = 0;
  for (const row of backups) {
    if (pendingV1.some((e) => e.persistId === row.msgUuid || (row.clientId !== undefined && e.clientId === row.clientId))) continue;
    pendingV1.push({
      chatId: row.chatId,
      text: row.text,
      clientId: row.clientId,
      attempts: 0,
      queuedAt: Date.parse(row.createdAt) || Date.now(),
      persistId: row.msgUuid,
    });
    added += 1;
  }
  if (added) {
    emitQueue();
    if (v1Sender) {
      ensureFlushTimer();
      void flushV1Queue();
    }
  }
  return added;
}
/** После стольких неудач перестаём долбить модуль: сообщение остаётся в outbox. */
const MAX_V1_ATTEMPTS = 6;
const giveUpListeners = new Set<(item: { chatId: string; text: string; clientId?: string }) => void>();

/** Подписка на отказ от повторной отправки (UI снимает «Подготовка KMesh…»). */
export function onMeshTextGaveUp(
  listener: (item: { chatId: string; text: string; clientId?: string }) => void,
): () => void {
  giveUpListeners.add(listener);
  return () => giveUpListeners.delete(listener);
}

function giveUp(item: { chatId: string; text: string; clientId?: string }): void {
  console.warn('[kmesh]', 'text send gave up, kept in outbox', item.chatId);
  for (const listener of giveUpListeners) {
    try {
      listener(item);
    } catch {
      /* ignore */
    }
  }
}
/** Очередь отправки в модуль: кто сейчас отправляется и какие места у остальных. */
type QueueSnapshot = Array<{ chatId: string; clientId?: string; position: number }>;
const queueListeners = new Set<(items: QueueSnapshot) => void>();
let activeClientId: string | undefined;

export function onMeshQueue(listener: (items: QueueSnapshot) => void): () => void {
  queueListeners.add(listener);
  return () => queueListeners.delete(listener);
}

function emitQueue(): void {
  // position 0 — отправляется сейчас; 1, 2… — место в очереди.
  let pos = 0;
  const items: QueueSnapshot = [];
  for (const entry of pendingV1) {
    if (entry.paused) continue;
    const isActive = entry.clientId !== undefined && entry.clientId === activeClientId;
    items.push({ chatId: entry.chatId, clientId: entry.clientId, position: isActive ? 0 : ++pos });
  }
  for (const listener of queueListeners) {
    try {
      listener(items);
    } catch {
      /* ignore */
    }
  }
}

/** Одна отправка в модуль не дольше 45 с: внутри уже есть 25 с на BLE-запись и ~5 с на ключ чата. */
const V1_TEXT_ATTEMPT_LIMIT_MS = 45_000;

let flushingV1 = false;
let flushTimer: ReturnType<typeof setInterval> | null = null;

/**
 * Живые попытки: пока промис не завершился, тот же элемент второй раз не отправляем.
 * На iOS запись идёт с подтверждением и медленнее, поэтому гонка 45 с срабатывает
 * раньше, чем попытка реально закончилась; повтор поверх незавершённой плодил
 * дубли в эфире и оставлял пузырь в «Отправляется в kMesh…» навсегда.
 */
const liveAttempts = new Set<(typeof pendingV1)[number]>();

/** Постоянная ошибка отправителя (например, голосовое не влезает в сегменты): повторять тем же путём бессмысленно. */
const isPermanentFailure = (error: unknown): boolean =>
  Boolean(error && typeof error === 'object' && (error as { permanent?: unknown }).permanent === true);

type AttemptOutcome = { kind: 'done'; ok: boolean; error?: unknown } | { kind: 'timeout' };

/** Поздний результат попытки, чья гонка уже истекла: снимаем элемент или считаем попытку. */
function finishLateAttempt(item: (typeof pendingV1)[number], ok: boolean, error?: unknown): void {
  liveAttempts.delete(item);
  item.paused = false;
  const index = pendingV1.indexOf(item);
  if (ok || isPermanentFailure(error)) {
    if (index >= 0) {
      pendingV1.splice(index, 1);
      removePersistedMeshText(item.persistId);
    }
  } else if (index >= 0) {
    item.attempts += 1;
    if (item.attempts >= MAX_V1_ATTEMPTS) {
      item.paused = true;
      giveUp(item);
    }
  }
  emitQueue();
  void flushV1Queue();
}

async function flushV1Queue(): Promise<void> {
  if (!v1Sender || flushingV1) return;
  flushingV1 = true;
  try {
    // Один проход — одна попытка на элемент: провалившийся уходит в конец очереди,
    // чтобы текст за тяжёлым голосовым не ждал его шесть повторов по полторы минуты.
    const tried = new Set<(typeof pendingV1)[number]>();
    while (pendingV1.length) {
      // Транспорт лёг посреди очереди: пауза без сжигания попыток, продолжим при новом модуле.
      if (!v1Sender) break;
      const item = pendingV1.find((entry) => !entry.paused && !tried.has(entry) && !liveAttempts.has(entry));
      if (!item) break;
      console.log('[kmesh]', 'queue pick', { waitMs: Date.now() - (item.queuedAt ?? Date.now()), left: pendingV1.length, attempt: item.attempts });
      activeClientId = item.clientId;
      emitQueue();
      const failTransient = (): boolean => {
        // true — элемент исчерпал попытки (paused ждёт переподключения); false — ещё вернёмся в следующих проходах.
        item.attempts += 1;
        if (item.attempts >= MAX_V1_ATTEMPTS) {
          item.paused = true;
          giveUp(item);
          return true;
        }
        tried.add(item);
        pendingV1.splice(pendingV1.indexOf(item), 1);
        pendingV1.push(item);
        emitQueue();
        return false;
      };
      liveAttempts.add(item);
      const attempt = v1Sender(item.chatId, item.text, item.clientId);
      const outcome = await Promise.race<AttemptOutcome>([
        attempt.then(
          (ok): AttemptOutcome => ({ kind: 'done', ok }),
          (error): AttemptOutcome => ({ kind: 'done', ok: false, error }),
        ),
        // Длинный текст идёт частями несколько минут.
        new Promise<AttemptOutcome>((resolve) =>
          setTimeout(() => resolve({ kind: 'timeout' }), item.text.length > 500 ? 15 * 60_000 : V1_TEXT_ATTEMPT_LIMIT_MS),
        ),
      ]);
      if (outcome.kind === 'timeout') {
        // Гонка истекла, а запись ещё идёт: не запускаем вторую. Элемент временно
        // в паузе; результат разберём, когда попытка завершится.
        item.paused = true;
        emitQueue();
        void attempt.then(
          (ok) => finishLateAttempt(item, ok),
          (error) => finishLateAttempt(item, false, error),
        );
        continue;
      }
      liveAttempts.delete(item);
      if (!outcome.ok) {
        if (isPermanentFailure(outcome.error)) {
          // Ядовитый элемент (не влезает в сегменты и шлюза нет): снимаем с mesh-очереди сейчас,
          // пузырь уже получил честный статус событием failed из meshPeer, outbox элемент хранит.
          // Очередь НЕ ставим на паузу: тексты позади идут дальше.
          pendingV1.splice(pendingV1.indexOf(item), 1);
          removePersistedMeshText(item.persistId);
          activeClientId = undefined;
          emitQueue();
          continue;
        }
        if (!v1Sender) break;
        failTransient();
        continue;
      }
      pendingV1.splice(pendingV1.indexOf(item), 1);
      removePersistedMeshText(item.persistId);
      activeClientId = undefined;
      emitQueue();
      // Доставлено по mesh — запомним для досылки в Hub, как только появится интернет.
      // Hub сохранил сообщение сам (kMesh App Protocol), досылка по HTTP не нужна.
      console.log('[kmesh]', 'queued text sent', item.chatId);
    }
  } finally {
    flushingV1 = false;
    activeClientId = undefined;
    emitQueue();
  }
}

function ensureFlushTimer(): void {
  if (flushTimer) return;
  flushTimer = setInterval(() => {
    if (!v1Sender || !pendingV1.length) return;
    void flushV1Queue();
  }, 4000);
}

/** Возможности mesh на текущем подключении (для политики трафика). */
let capabilities = { connected: false, gateway: false, queue: 0, neighbors: 0, rssi: 0 };

export function setMeshCapabilities(next: Partial<typeof capabilities>): void {
  capabilities = { ...capabilities, ...next };
}

export function getMeshCapabilities(): typeof capabilities {
  return capabilities;
}

/**
 * Текущий RSSI прямого канала (dBm). 0 — неизвестен.
 * ModuleProvider передаёт его в setMeshCapabilities({ rssi }) из INFO-кадров;
 * до этого meshHttp оценивает сигнал по последнему скану nearbyModules.
 */
export function getMeshRssi(): number {
  return capabilities.connected ? Number(capabilities.rssi ?? 0) : 0;
}

/** Перегружена ли сеть модулей: медиа в таком состоянии не отправляем. */
export function isMeshCongested(queueThreshold = 150): boolean {
  return capabilities.connected && capabilities.queue > queueThreshold;
}

/** Установить/снять активный транспорт модуля (вызывает ModuleProvider). */
export function setMeshSender(next: MeshSender | null): void {
  sender = next;
}

/** Бинарный KMesh_v1: приоритетнее legacy-конвертов. */
export function setMeshV1Sender(next: MeshV1Sender | null): void {
  v1Sender = next;
  if (next) {
    // Новое подключение модуля: приостановленные тексты пробуем заново.
    for (const item of pendingV1) {
      item.paused = false;
      item.attempts = 0;
    }
    ensureFlushTimer();
    void flushV1Queue();
    // Плюс тексты, пережившие перезапуск приложения в durable-бэкапе.
    void rehydratePendingV1FromPersisted()
      .then(() => flushV1Queue())
      .catch(() => undefined);
  }
}

export function canSendViaMesh(): boolean {
  return sender !== null || v1Sender !== null || pendingV1.length > 0;
}

/**
 * Забрать тексты, которые ещё не ушли в модуль (модуль отключён или не принял), а также
 * тексты, доставленные по mesh, но ещё не сохранённые в Hub. Вызывается при появлении
 * интернета: такие сообщения надёжнее отправить по HTTP, чем ждать модуль.
 */
export function takeUnsentMeshTexts(): Array<{ chatId: string; text: string; clientId?: string }> {
  // Голосовые досылаются из общей очереди сообщений: текстом их отправлять нельзя.
  const taken = pendingV1.splice(0, pendingV1.length);
  // Забранные тексты дальше ведёт вызывающий (HTTP при онлайн; при неудаче — queueMeshTextForServer, он же перепишет бэкап).
  for (const e of taken) removePersistedMeshText(e.persistId);
  const unsent = taken.filter((e) => !e.text.startsWith('\u0001')).map(({ chatId, text, clientId }) => ({ chatId, text, clientId }));
  const delivered = takeMeshTextsForServer();
  return [...unsent, ...delivered];
}

/* ------------------------------------------------- учёт mesh-сообщений для Hub ---- */

/**
 * Тексты, реально доставленные по mesh, но ещё не зарегистрированные в Hub.
 * При появлении интернета уходят HTTP-путём (Hub дедуплицирует по clientId),
 * поэтому история не теряется и второе устройство получателя их увидит.
 */
const SERVER_SYNC_KEY = 'sg:mesh-server-sync';
type ServerSyncText = { chatId: string; text: string; clientId?: string; persistId?: string };
let serverSync: ServerSyncText[] = readServerSync();

function readServerSync(): ServerSyncText[] {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(SERVER_SYNC_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(parsed) ? (parsed.filter((i) => i && typeof i.chatId === 'string' && typeof i.text === 'string') as ServerSyncText[]) : [];
  } catch {
    return [];
  }
}

function writeServerSync(items: ServerSyncText[]): void {
  serverSync = items.slice(0, 200);
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(SERVER_SYNC_KEY, JSON.stringify(serverSync));
  } catch {
    /* переполнение квоты — не критично */
  }
}

/** Сообщение ушло по mesh: запомним, чтобы дослать в Hub при появлении интернета. */
export function queueMeshTextForServer(item: ServerSyncText): void {
  if (!item.chatId || !item.text) return;
  const key = item.clientId || `${item.chatId}:${item.text}`;
  const items = serverSync.filter((i) => (i.clientId || `${i.chatId}:${i.text}`) !== key);
  const entry: ServerSyncText = { chatId: item.chatId, text: item.text, clientId: item.clientId, persistId: item.persistId ?? makePersistId() };
  items.push(entry);
  writeServerSync(items);
  // Durable-бэкап в БД: на native localStorage выше нет, список на нём раньше терялся при убийстве приложения.
  void persistMeshTextBackup(entry).catch((e) => console.warn('[kmesh]', 'server-sync persist failed', e));
}

/** Забрать (и очистить) очередь досылки mesh-сообщений в Hub. */
export function takeMeshTextsForServer(): ServerSyncText[] {
  const items = serverSync;
  writeServerSync([]);
  for (const item of items) removePersistedMeshText(item.persistId);
  return items;
}

/** Отправка текста только через KMesh_v1 (без legacy-конверта). */
export async function sendTextViaMesh(
  chatId: string,
  text: string,
  clientId?: string,
): Promise<boolean> {
  if (!text) return false;
  if (clientId && pendingV1.some((entry) => entry.clientId === clientId)) return true;
  // Все тексты идут через одну очередь строго по порядку: параллельные записи в BLE мешали друг
  // другу, а пользователь не видел, что сообщение ждёт. Модуль не подключён — ждём подключения.
  const entry = { chatId, text, clientId, attempts: 0, queuedAt: Date.now(), persistId: makePersistId() };
  pendingV1.push(entry);
  emitQueue();
  // Durable-бэкап ДО возврата «успеха»: убийство приложения с очередью в RAM больше не теряет текст.
  // RAM-очередь остаётся основной; запись в БД лишь страхует перезапуск (rehydratePendingV1FromPersisted).
  await persistMeshTextBackup(entry).catch((e) => console.warn('[kmesh]', 'text persist failed', e));
  if (!v1Sender) {
    console.log('[kmesh]', 'text queued until module connects', chatId);
    return true;
  }
  ensureFlushTimer();
  void flushV1Queue();
  return true;
}

/** Прежняя прямая отправка (не используется): оставлена для совместимости. */
async function sendTextDirect(chatId: string, text: string, clientId?: string): Promise<boolean> {
  if (!v1Sender) return false;
  try {
    const attempt = v1Sender(chatId, text, clientId);
    const ok = await Promise.race([
      attempt,
      new Promise<'slow'>((resolve) => setTimeout(() => resolve('slow'), 4000)),
    ]);
    if (ok === 'slow') {
      // Модуль отвечает медленно: не держим ленту, результат дождёмся в фоне.
      void attempt
        .then((done) => {
          if (!done) pendingV1.push({ chatId, text, clientId, attempts: 1 });
        })
        .catch(() => pendingV1.push({ chatId, text, clientId, attempts: 1 }));
      return true;
    }
    if (!ok) {
      pendingV1.push({ chatId, text, clientId, attempts: 1 });
      return true;
    }
    return true;
  } catch (error) {
    console.warn('[kmesh]', 'sendTextViaMesh failed', String(error));
    pendingV1.push({ chatId, text, clientId, attempts: 0 });
    return true;
  }
}

/** Отменить ещё не отправленный текст (пользователь удалил сообщение из очереди). */
export function cancelMeshText(item: { clientId?: string; chatId?: string; text?: string }): void {
  for (let i = pendingV1.length - 1; i >= 0; i -= 1) {
    const entry = pendingV1[i];
    const same =
      (item.clientId && entry.clientId === item.clientId) ||
      (!item.clientId && item.chatId && entry.chatId === item.chatId && entry.text === item.text);
    if (!same) continue;
    pendingV1.splice(i, 1);
    removePersistedMeshText(entry.persistId);
    if (entry.clientId && entry.clientId === activeClientId) activeClientId = undefined;
  }
  emitQueue();
}

/** Отправить конверт через модуль. false — модуль не подключён или ошибка. */
export async function sendViaMesh(chatId: string, envelope: unknown): Promise<boolean> {
  const item = (envelope ?? {}) as { text?: unknown; kind?: unknown; clientId?: unknown };
  const text = typeof item.text === 'string' ? item.text : '';
  const clientId = typeof item.clientId === 'string' ? item.clientId : undefined;
  if (text) {
    // Тексты всегда идут бинарным KMesh_v1; при отсутствии модуля — в очередь.
    return sendTextViaMesh(chatId, text, clientId);
  }
  if (!sender) return false;
  try {
    await sender(chatId, envelope);
    return true;
  } catch {
    return false;
  }
}

/**
 * ModuleProvider вызывает при входящем mesh DATA_DOWN.
 *
 * Внутри одного mesh-конверта едут разные формы: сообщение (chatId +
 * envelopeB64) и служебный KMT-ответ (kind:'http_resp' без chatId).
 * Раньше guard требовал chatId и молча выбрасывал все http_resp, поэтому
 * API-туннель никогда не завершался. Слушатели сами проверяют свою форму.
 */
export function emitMeshEnvelope(envelope: Envelope): void {
  if (!envelope || typeof envelope !== 'object') return;
  for (const listener of listeners) {
    try {
      listener(envelope);
    } catch {
      /* один слушатель не должен ломать остальные */
    }
  }
}

export function onMeshEnvelope(listener: MeshListener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/* Старт приложения: тексты, не ушедшие в модуль до убийства процесса, возвращаем в очередь. */
void rehydratePendingV1FromPersisted().catch(() => undefined);
