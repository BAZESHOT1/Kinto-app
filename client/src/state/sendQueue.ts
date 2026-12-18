/**
 * Очередь отправки текста (IDEA 3).
 *
 * Зачем: сетевой путь одной отправки (getChat → ключ → раскладка конверта по
 * узлам → POST в Hub) занимает секунды, и раньше пузырь и его статус были
 * привязаны к жизни мутации в конкретном экране. Теперь:
 *
 *  - пузырь вставляется в кэш ленты СИНХРОННО ещё до сети;
 *  - намерение (текст, clientId, replyTo, схема) пишется в syncKv (MMKV/
 *    localStorage) синхронно — переживает уход из чата и убийство приложения;
 *  - фон досылает очередь с backoff; статус пузыря ведёт очередь:
 *    sending (часики) → sent (галочка) / failed (крестик + «Повторить»);
 *  - при ошибке транспорта sendMessage сам кладёт шифротекст в существующий
 *    outbox (SQLite/localStorage) и очередь отдаёт доставку ему — двойной
 *    отправки нет, Hub дедуплицирует по clientId;
 *  - эхо по WS/рефетч ленты снимает намерение по clientId (дедуп).
 */
import { useEffect } from 'react';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { sendMessage, type ViewMessage } from '../data/messaging';
import { canSendViaMesh } from '../modules/meshLink';
import { listOutbox } from '../data/db';
import { getCachedMessages, saveMessages } from '../data/cache';
import { syncKv } from '../storage/kv';
import { useStore } from './useStore';

const STORAGE_KEY = 'sg:send-queue-v1';
/** Больше 100 неотправленных текстов не держим: это аварийный, а не рабочий объём. */
const MAX_ITEMS = 100;
/** После стольких неудач автоповторы прекращаются: пузырь failed, дальше только кнопка. */
const MAX_AUTO_ATTEMPTS = 3;
/** 5 c → 15 c → 60 c между автопопытками. */
const BACKOFF_MS = [5_000, 15_000, 60_000];
/** Период фонового прохода, пока очередь не пуста и есть интернет. */
const PUMP_INTERVAL_MS = 20_000;

export interface QueuedSend {
  clientId: string;
  chatId: string;
  text: string;
  replyTo?: string;
  asChannel?: boolean;
  scheme?: 'server' | 'e2e';
  senderUsername: string;
  createdAt: string;
  attempts: number;
  /** Ручные повторы за всю жизнь намерения: счётчик в пузыре только растёт. */
  retries: number;
  /** epoch ms следующей авто-попытки; Number.MAX_SAFE_INTEGER — только вручную. */
  nextAttemptAt: number;
  lastError?: string;
}

/* ------------------------------------------------------- статус отправки -- */

/**
 * Этап одного своего сообщения на пути kMesh. Двигается только вперёд:
 *
 *   queued ──▶ sending ──▶ hub ──▶ delivered ──▶ read
 *      ▲          │          │          │
 *      └──────────┴──────────┴──────────┴──▶ failed (не сбрасывает этап)
 *
 *  - queued    стоит в очереди телефона/модуля, в эфир ещё не ушло;
 *  - sending   передаётся по kMesh: сегменты реально пишутся в радио;
 *  - hub       шлюз принял конверт / Hub сохранил, ждём подтверждения;
 *  - delivered Hub (или пир) подтвердил сохранение — одна галочка;
 *  - read      получатель открыл чат — две галочки;
 *  - failed    попытка не удалась; этап сохраняется, повтор показывается тихо.
 */
export type SendStage = 'queued' | 'sending' | 'hub' | 'delivered' | 'read';

const STAGE_ORDER: SendStage[] = ['queued', 'sending', 'hub', 'delivered', 'read'];
const STAGE_RANK: Record<SendStage, number> = { queued: 0, sending: 1, hub: 2, delivered: 3, read: 4 };
const STAGE_CAPTION: Record<SendStage, string | null> = {
  queued: 'в очереди',
  sending: 'передаётся',
  hub: 'ждём подтверждения Hub',
  delivered: null,
  read: null,
};

/** Минимум полей пузыря, нужный статусу (ViewMessage подходит структурно). */
export interface SendStatusItem {
  id: string;
  clientId?: string;
  mine?: boolean;
  pending?: boolean;
  failed?: boolean;
  delivered?: boolean;
  read?: boolean;
  kmeshLabel?: string;
  kmeshSent?: number;
  kmeshTotal?: number;
  /** Очередь уже начала реальную отправку (нейтральный этап «sending» без kMesh-подписи). */
  sendStarted?: boolean;
  /** Число повторов, которое sendQueue пишет в оптимистичный пузырь. */
  sendRetries?: number;
}

export interface SendStatusView {
  stage: SendStage;
  /** Подпись kMesh для строки меты; null у delivered/read. */
  caption: string | null;
  /** Монотонная заливка пузыря 0..1. */
  progress: number;
  /** Всего повторов отправки (ручных и авто): «повтор N». */
  retries: number;
  failed: boolean;
}

/**
 * Свободные подписи транспорта → этап. Сюда приходят строки из
 * messaging (постановка в очередь), ModuleProvider (очередь модуля,
 * сегменты onSendProgress, статусы KMesh v1) и peer-событий.
 */
function statusFromLabel(label: string | undefined): { stage: SendStage; progress: number; caption: string } {
  const text = label ?? '';
  if (!text) return { stage: 'queued', progress: 0.06, caption: 'в очереди' };
  const queue = /^Очередь: (\d+)/.exec(text);
  if (queue) return { stage: 'queued', progress: 0.08, caption: `в очереди · ${queue[1]}` };
  if (/Нет ключа/.test(text)) return { stage: 'queued', progress: 0.08, caption: 'ждёт ключ чата' };
  if (/сохранено, отправится позже/.test(text)) return { stage: 'queued', progress: 0.08, caption: 'отправится позже' };
  // Шлюз/Hub: конверт уже ушёл из эфира дальше.
  if (/Шлюз принял/.test(text)) return { stage: 'hub', progress: 0.82, caption: 'на шлюзе · ждём Hub' };
  if (/Сохранено в Hub/.test(text)) return { stage: 'hub', progress: 0.92, caption: 'сохранено в Hub' };
  if (/В очереди модуля/.test(text)) return { stage: 'queued', progress: 0.16, caption: 'в очереди модуля' };
  if (/В очереди kMesh/.test(text)) return { stage: 'queued', progress: 0.1, caption: 'в очереди' };
  if (/Передано в mesh · ждём подтверждения/.test(text)) return { stage: 'sending', progress: 0.72, caption: 'идёт по сети' };
  if (/Передано в mesh/.test(text)) return { stage: 'sending', progress: 0.62, caption: 'идёт по сети' };
  if (/Передано в модуль/.test(text)) return { stage: 'sending', progress: 0.5, caption: 'в модуле' };
  if (/Отправляется в kMesh/.test(text)) return { stage: 'sending', progress: 0.34, caption: 'передаётся' };
  if (/Отправка в модуль|Подготовка|ключ чата/.test(text)) return { stage: 'sending', progress: 0.3, caption: 'передаётся' };
  return { stage: 'sending', progress: 0.25, caption: 'передаётся' };
}

/**
 * Достигнутый этап по clientId. Статусы приходят из нескольких источников
 * (очередь, onSendProgress, onStatus, peer-события, WS-эхо) и в произвольном
 * порядке: поздний «Очередь: 2» не должен откатывать пузырь с «Шлюз принял».
 */
const stageMemory = new Map<string, { rank: number; progress: number }>();
const STAGE_MEMORY_MAX = 400;

function rememberStage(key: string, rank: number, progress: number): { rank: number; progress: number } {
  const prev = stageMemory.get(key);
  const next = {
    rank: Math.max(prev?.rank ?? 0, rank),
    progress: Math.max(prev?.progress ?? 0, progress),
  };
  if (prev) stageMemory.delete(key);
  stageMemory.set(key, next);
  if (stageMemory.size > STAGE_MEMORY_MAX) {
    const oldest = stageMemory.keys().next().value;
    if (oldest !== undefined) stageMemory.delete(oldest);
  }
  return next;
}

/** Забыть память этапа: только когда пузырь удалён насовсем. */
export function forgetSendStatus(clientId: string): void {
  stageMemory.delete(clientId);
}

/**
 * Единый монотонный статус пузыря из всех известных полей. Чистый по
 * результату (память этапа только повышается) и безопасен при ре-рендере.
 */
export function deriveSendStatus(item: SendStatusItem): SendStatusView {
  const key = item.clientId ?? item.id;
  const retries = Math.max(0, Number(item.sendRetries ?? 0));
  let mapped = statusFromLabel(item.kmeshLabel);
  // Отправка уже началась, но это не kMesh (HTTP/Hub): тот же этап «sending»
  // (стрелка передачи), без kMesh-подписи и заливки.
  if (item.sendStarted && !item.kmeshLabel && !item.delivered && !item.read) {
    mapped = { stage: 'sending', progress: Math.max(mapped.progress, 0.3), caption: '' };
  }
  if (item.delivered) mapped = { stage: 'delivered', progress: 1, caption: '' };
  if (item.read) mapped = { stage: 'read', progress: 1, caption: '' };
  // Активность по сегментам (onSendProgress отдаёт байты ТЕКУЩЕГО кадра, не всего
  // сообщения): не притворяемся процентами готовности — только чуть двигаем
  // заливку внутри этапа передачи, чтобы пузырь отзывался на реальную запись в радио.
  const total = Number(item.kmeshTotal ?? 0);
  const sent = Number(item.kmeshSent ?? 0);
  if (mapped.stage === 'sending' && !item.delivered && !item.read && total > 0 && sent > 0) {
    const share = Math.min(1, sent / total);
    mapped = {
      stage: 'sending',
      progress: Math.max(mapped.progress, 0.32 + share * 0.18),
      caption: 'передаётся',
    };
  }
  const remembered = rememberStage(key, STAGE_RANK[mapped.stage], mapped.progress);
  const stage = STAGE_ORDER[remembered.rank] ?? mapped.stage;
  // Поздний FAILED после подтверждённого этапа не перечёркивает галочку.
  const failed =
    Boolean(item.failed) && !item.delivered && !item.read && remembered.rank < STAGE_RANK.delivered;
  // Подпись отставшего события не должна мигать поверх достигнутого этапа:
  // этап или заливка меньше уже показанных — значит событие устарело.
  const regressed = STAGE_RANK[mapped.stage] < remembered.rank || mapped.progress < remembered.progress - 0.001;
  return {
    stage,
    progress: remembered.progress,
    caption:
      failed || stage === 'delivered' || stage === 'read'
        ? null
        : regressed
          ? STAGE_CAPTION[stage]
          : mapped.caption,
    retries,
    failed,
  };
}

interface EnqueueInput {
  clientId: string;
  chatId: string;
  text: string;
  myUsername: string;
  replyTo?: string;
  asChannel?: boolean;
  scheme?: 'server' | 'e2e';
  createdAt?: string;
}

/* --------------------------------------------------------------- storage -- */

let items: QueuedSend[] | null = null;
const listeners = new Set<() => void>();
/** Ошибки последней попытки в памяти: mutation rethrow'ит оригинал (code/details slowmode). */
const lastErrors = new Map<string, unknown>();

function isValid(v: unknown): v is QueuedSend {
  const q = v as QueuedSend | null;
  return Boolean(
    q &&
      typeof q.clientId === 'string' &&
      q.clientId &&
      typeof q.chatId === 'string' &&
      q.chatId &&
      typeof q.text === 'string' &&
      typeof q.createdAt === 'string',
  );
}

function load(): QueuedSend[] {
  if (items) return items;
  try {
    const raw = syncKv.getJSON<unknown[]>(STORAGE_KEY);
    // retries появился позже: старые записи в хранилище не имеют поля.
    items = Array.isArray(raw)
      ? raw.filter(isValid).slice(-MAX_ITEMS).map((q) => ({ ...q, retries: Number(q.retries) || 0 }))
      : [];
  } catch {
    items = [];
  }
  return items;
}

function persist(): void {
  const list = items ?? [];
  try {
    syncKv.setJSON(STORAGE_KEY, list);
  } catch {
    /* диск недоступен: очередь проживёт до перезапуска */
  }
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      /* подписчик не должен ломать запись */
    }
  }
}

export function subscribeQueuedSends(listener: () => void): () => void {
  load();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function listQueuedSends(chatId?: string): QueuedSend[] {
  const list = load();
  return chatId ? list.filter((q) => q.chatId === chatId) : list.slice();
}

function findQueued(clientId: string): QueuedSend | undefined {
  return load().find((q) => q.clientId === clientId);
}

function patchQueued(clientId: string, patch: Partial<QueuedSend>): void {
  const q = findQueued(clientId);
  if (!q) return;
  Object.assign(q, patch);
  persist();
}

/** Поставить текст в очередь. Идемпотентно по clientId; запись синхронная. */
export function enqueueQueuedSend(input: EnqueueInput): QueuedSend {
  const list = load();
  const existing = list.find((q) => q.clientId === input.clientId);
  if (existing) return existing;
  const item: QueuedSend = {
    clientId: input.clientId,
    chatId: input.chatId,
    text: input.text,
    replyTo: input.replyTo,
    asChannel: input.asChannel,
    scheme: input.scheme,
    senderUsername: input.myUsername,
    createdAt: input.createdAt ?? new Date().toISOString(),
    attempts: 0,
    retries: 0,
    nextAttemptAt: 0,
  };
  list.push(item);
  if (list.length > MAX_ITEMS) list.splice(0, list.length - MAX_ITEMS);
  persist();
  return item;
}

export function removeQueuedSend(clientId: string): void {
  const list = load();
  const index = list.findIndex((q) => q.clientId === clientId);
  if (index < 0) return;
  list.splice(index, 1);
  lastErrors.delete(clientId);
  persist();
}

/** Ручной повтор: сброс карантина/backoff; этап в пузыре не откатывается, счётчик повторов растёт. */
export function retryQueuedSend(clientId: string): boolean {
  const q = findQueued(clientId);
  if (!q) return false;
  lastErrors.delete(clientId);
  // attempts сгоревшей попытки переносим в общий счётчик: «повтор N» только растёт.
  const retries = q.retries + Math.max(1, q.attempts);
  patchQueued(clientId, { attempts: 0, retries, nextAttemptAt: 0, lastError: undefined });
  patchQueuedOptimistic(q, { pending: true, failed: false, sendRetries: retries });
  return true;
}

/** Ошибка последней попытки (оригинальный объект, если он ещё в памяти). */
export function takeQueuedSendError(clientId: string): unknown {
  const stored = lastErrors.get(clientId);
  if (stored !== undefined) {
    lastErrors.delete(clientId);
    return stored;
  }
  const q = findQueued(clientId);
  return q?.lastError ? new Error(q.lastError) : null;
}

/* ---------------------------------------------------- кэш ленты (пузыри) -- */

let boundQc: QueryClient | null = null;

export function bindSendQueueQueryClient(qc: QueryClient): void {
  boundQc = qc;
}

function messagesKey(chatId: string): ['messages', string] {
  return ['messages', chatId];
}

function byCreatedAt(a: { createdAt: string }, b: { createdAt: string }): number {
  return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
}

function optimisticOf(q: QueuedSend): ViewMessage {
  return {
    id: q.clientId,
    clientId: q.clientId,
    seq: Number.MAX_SAFE_INTEGER,
    senderUsername: q.senderUsername,
    mine: true,
    createdAt: q.createdAt,
    kind: 'text',
    text: q.text,
    replyTo: q.replyTo ?? null,
    scheme: q.scheme ?? 'server',
    reactions: [],
    delivered: false,
    failed: false,
    pending: true,
    asChannel: q.asChannel,
    // Не в контракте ViewMessage: пузырь читает структурно (как kmeshLabel).
    sendRetries: q.retries,
  } as ViewMessage;
}

/** Уже есть подтверждённая сервером копия (эхо/рефетч) — отправлять нечего. */
function confirmedInCache(chatId: string, clientId: string): boolean {
  if (!boundQc) return false;
  const list = boundQc.getQueryData<ViewMessage[]>(messagesKey(chatId));
  if (!Array.isArray(list)) return false;
  return list.some(
    (m) =>
      m &&
      (m.clientId === clientId || m.id === clientId) &&
      Number(m.seq) > 0 &&
      m.seq !== Number.MAX_SAFE_INTEGER &&
      !String(m.id).startsWith('loc-'),
  );
}

/** Вставить оптимистичный пузырь в ленту (создаёт запись кэша, если её ещё нет:
 *  холодный чат мог не успеть получить initialData). Последующий рефетч
 *  вернёт серверную страницу, а mergeQueuedSends вернёт пузырь на место. */
export function insertQueuedOptimistic(qc: QueryClient, q: QueuedSend): void {
  boundQc = qc;
  qc.setQueryData<ViewMessage[]>(messagesKey(q.chatId), (prev) => {
    const list = Array.isArray(prev) ? prev : [];
    if (list.some((m) => (m.clientId ?? m.id) === q.clientId)) return prev;
    return [...list, optimisticOf(q)].sort(byCreatedAt);
  });
}

/**
 * Дополнить серверную страницу ленты ещё не отправленными намерениями
 * (иначе рефетч, пришедший во время отправки, выкинул бы пузырь из ленты).
 */
export function mergeQueuedSends(chatId: string, messages: ViewMessage[]): ViewMessage[] {
  const queued = listQueuedSends(chatId);
  if (!queued.length) return messages;
  const seen = new Set<string>();
  for (const m of messages) {
    if (m.clientId) seen.add(m.clientId);
    if (m.id) seen.add(m.id);
  }
  const extra = queued.filter((q) => !seen.has(q.clientId)).map(optimisticOf);
  if (!extra.length) return messages;
  return [...messages, ...extra].sort(byCreatedAt);
}

function patchQueuedOptimistic(q: QueuedSend, patch: Partial<ViewMessage> & { sendRetries?: number; sendStarted?: boolean }): void {
  if (!boundQc) return;
  boundQc.setQueryData<ViewMessage[]>(messagesKey(q.chatId), (prev) => {
    if (!Array.isArray(prev)) return prev;
    let changed = false;
    const next = prev.map((m) => {
      if ((m.clientId ?? m.id) !== q.clientId) return m;
      changed = true;
      return { ...m, ...patch };
    });
    return changed ? next : prev;
  });
}

/** Заменить локальный пузырь серверным (и обновить дисковый кэш ленты). */
function applySentToCache(q: QueuedSend, saved: ViewMessage): void {
  const replace = (list: ViewMessage[]): ViewMessage[] => {
    const next = list.filter(
      (m) => (m.clientId ?? m.id) !== q.clientId && m.id !== q.clientId && m.id !== saved.id,
    );
    next.push(saved);
    return next.sort(byCreatedAt);
  };
  if (boundQc) {
    boundQc.setQueryData<ViewMessage[]>(messagesKey(q.chatId), (prev) =>
      Array.isArray(prev) ? replace(prev) : prev,
    );
  }
  try {
    const cached = getCachedMessages(q.chatId) as ViewMessage[] | null;
    if (Array.isArray(cached) && cached.length) saveMessages(q.chatId, replace(cached));
  } catch {
    /* дисковый кэш не критичен */
  }
}

/**
 * Показать сохранённые намерения чата в ленте (после перезапуска/входа в чат).
 * Подтверждённые сервером записи снимаются с очереди.
 */
export function hydrateQueuedSends(qc: QueryClient, chatId: string, myUsername?: string): void {
  boundQc = qc;
  for (const q of listQueuedSends(chatId)) {
    if (myUsername && q.senderUsername && q.senderUsername !== myUsername) continue;
    if (confirmedInCache(chatId, q.clientId)) {
      removeQueuedSend(q.clientId);
      continue;
    }
    insertQueuedOptimistic(qc, q);
  }
}

/** Снять с очереди намерения, чьи сообщения уже пришли сервером (страница истории). */
export function pruneQueuedSends(chatId: string, messages: ViewMessage[]): void {
  const confirmed = new Set(
    messages
      .filter((m) => m && Number(m.seq) > 0 && m.seq !== Number.MAX_SAFE_INTEGER && !String(m.id).startsWith('loc-'))
      .map((m) => m.clientId)
      .filter((v): v is string => Boolean(v)),
  );
  if (!confirmed.size) return;
  for (const q of listQueuedSends(chatId)) {
    if (confirmed.has(q.clientId)) removeQueuedSend(q.clientId);
  }
}

/* ------------------------------------------------------------------ flush -- */

let flushing: Promise<void> | null = null;
let rerunRequested = false;

function errorText(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return String(error);
}

async function isInOutbox(clientId: string): Promise<boolean> {
  try {
    const list = await listOutbox();
    return list.some((i) => i.clientId === clientId || i.id === clientId);
  } catch {
    return false;
  }
}

function hasDueNow(): boolean {
  const now = Date.now();
  const myUsername = useStore.getState().me?.username ?? '';
  return load().some(
    (q) => (!q.senderUsername || q.senderUsername === myUsername) && q.nextAttemptAt <= now,
  );
}

/**
 * Неудача попытки: backoff/карантин в очереди и тихий счётчик повторов в
 * пузыре. Этап не откатывается (монотонный deriveSendStatus), поэтому пузырь
 * не прыгает «отправлено → в очереди».
 */
function patchAttemptFailed(q: QueuedSend, attempts: number, final: boolean, error: string): void {
  const wait = BACKOFF_MS[Math.min(attempts - 1, BACKOFF_MS.length - 1)] ?? BACKOFF_MS[0]!;
  patchQueued(q.clientId, {
    attempts,
    nextAttemptAt: final ? Number.MAX_SAFE_INTEGER : Date.now() + wait,
    lastError: error,
  });
  patchQueuedOptimistic(q, { pending: !final, failed: final, sendRetries: q.retries + attempts });
}

async function drainOnce(): Promise<void> {
  const myUsername = useStore.getState().me?.username ?? '';
  if (!myUsername) return;
  const now = Date.now();
  const due = load()
    .filter((q) => (!q.senderUsername || q.senderUsername === myUsername) && q.nextAttemptAt <= now)
    .sort(byCreatedAt);
  for (const snapshot of due) {
    const q = findQueued(snapshot.clientId);
    if (!q) continue;
    if (confirmedInCache(q.chatId, q.clientId)) {
      removeQueuedSend(q.clientId);
      continue;
    }
    // Конверт уже в outbox (убийство приложения после постановки): доставкой владеет он.
    if (await isInOutbox(q.clientId)) {
      removeQueuedSend(q.clientId);
      continue;
    }
    try {
      // Сразу показываем начало отправки: раньше пузырь висел «в очереди» всю
      // реальную передачу и перескакивал в «доставлено» одним прыжком.
      // kmeshLabel ставим ТОЛЬКО когда попытка действительно идёт через kMesh
      // (нет интернета, но есть модуль/шлюз): этот label включает kMesh-подпись
      // и заливку в пузыре. На обычной HTTP-отправке (и на web, где kMesh нет)
      // он врал «kMesh · передаётся» каждой отправке; undefined снимает старый.
      const meshAttempt = !useStore.getState().transportOnline && canSendViaMesh();
      patchQueuedOptimistic(q, {
        pending: true,
        failed: false,
        kmeshLabel: meshAttempt ? 'Отправка…' : undefined,
        // Нейтральный признак начатой отправки: стрелка передачи без «kMesh ·».
        sendStarted: !meshAttempt,
        ...(meshAttempt ? {} : { kmeshSent: 0, kmeshTotal: 0 }),
      });
      const sentAt = Date.now();
      const vm = await sendMessage(q.chatId, { text: q.text }, 'text', myUsername, {
        clientId: q.clientId,
        replyTo: q.replyTo,
        asChannel: q.asChannel,
        scheme: q.scheme,
      });
      console.log('[msg]', 'queued send done', {
        chatId: q.chatId,
        ms: Date.now() - sentAt,
        delivered: vm.delivered,
      });
      patchQueuedOptimistic(q, { ...vm, clientId: q.clientId });
      if (vm.delivered && !String(vm.id).startsWith('loc-')) {
        applySentToCache(q, { ...vm, clientId: vm.clientId ?? q.clientId });
        removeQueuedSend(q.clientId);
        continue;
      }
      // Pending: либо конверт уже в outbox (HTTP не прошёл), либо ушёл в kMesh.
      // Оба пути durable — доставкой занимаются они, намерение больше не нужно.
      const durable = Boolean(vm.kmeshLabel) || Boolean(vm.unsynced) || (await isInOutbox(q.clientId));
      if (durable) {
        removeQueuedSend(q.clientId);
        continue;
      }
      // Не durable (нет ключей устройства / локальный фолбэк): оставляем намерение
      // и повторяем позже, иначе текст завис бы «часиками» навсегда.
      const attempts = q.attempts + 1;
      patchAttemptFailed(q, attempts, attempts >= MAX_AUTO_ATTEMPTS, 'Сообщение ещё не ушло — повторим');
    } catch (error) {
      lastErrors.set(q.clientId, error);
      const attempts = q.attempts + 1;
      patchAttemptFailed(q, attempts, attempts >= MAX_AUTO_ATTEMPTS, errorText(error));
    }
  }
}

/**
 * Фоновый слив очереди (single-flight). Новый вызов во время прохода
 * гарантирует ещё один проход — только что поставленное не ждёт 20 c таймера.
 */
export function flushSendQueue(): Promise<void> {
  if (flushing) {
    rerunRequested = true;
    return flushing;
  }
  flushing = (async () => {
    let rounds = 0;
    do {
      rerunRequested = false;
      await drainOnce();
      rounds += 1;
    } while ((rerunRequested || hasDueNow()) && rounds < 4);
  })().finally(() => {
    flushing = null;
  });
  return flushing;
}

/* ------------------------------------------------------------------- pump -- */

let pumpUsers = 0;
let pumpTimer: ReturnType<typeof setInterval> | null = null;
let pumpUnsub: (() => void) | null = null;

/**
 * Есть ли хоть какой-то путь отправки: интернет ИЛИ mesh-модуль.
 * Раньше насос ждал только transportOnline, и без интернета очередь после
 * первой неудачи не повторялась вовсе (только ручная кнопка) — сообщение
 * висело «часиками» минутами, хотя kMesh был на связи.
 */
function canAttemptSend(): boolean {
  return useStore.getState().transportOnline || canSendViaMesh();
}

/** Запустить фоновый насос (refcount): интервал + немедленный слив при появлении сети. */
export function startSendQueuePump(): () => void {
  pumpUsers += 1;
  if (!pumpTimer) {
    pumpTimer = setInterval(() => {
      if (canAttemptSend()) void flushSendQueue();
    }, PUMP_INTERVAL_MS);
    pumpUnsub = useStore.subscribe((state, prev) => {
      const wasReady = prev.transportOnline || prev.meshGateway || prev.transportModule !== null;
      const isReady = state.transportOnline || state.meshGateway || state.transportModule !== null;
      if (isReady && !wasReady && hasDueNow()) void flushSendQueue();
    });
    if (canAttemptSend()) void flushSendQueue();
  }
  let stopped = false;
  return () => {
    if (stopped) return;
    stopped = true;
    pumpUsers -= 1;
    if (pumpUsers > 0) return;
    if (pumpTimer) clearInterval(pumpTimer);
    pumpTimer = null;
    pumpUnsub?.();
    pumpUnsub = null;
  };
}

/** Хук для экранов (чат/список чатов): привязывает кэш и держит насос живым. */
export function useSendQueuePump(): void {
  const qc = useQueryClient();
  const username = useStore((s) => s.me?.username ?? '');
  useEffect(() => {
    bindSendQueueQueryClient(qc);
    return startSendQueuePump();
  }, [qc]);
  // Сессия догрузилась после монтирования: очередь можно сливать от её имени.
  useEffect(() => {
    if (username) void flushSendQueue();
  }, [username]);
}
