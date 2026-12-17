/**
 * Инкрементальный локальный индекс поиска по расшифрованным сообщениям.
 *
 * Зачем: поиск по всем чатам раньше заново расшифровывал до 60 чатов и
 * пересортировывал выдачу после каждого. Теперь текст уже расшифрованных
 * сообщений складывается в индекс при сохранении ленты (`saveMessages`), а
 * поиск идёт локальным запросом: без сети и без повторной криптографии.
 *
 * Приватность: индекс хранит ОТКРЫТЫЙ текст (в нижнем регистре) на диске.
 * Это тот же класс данных, что уже лежит рядом в кэше сообщений: payload
 * расшифрованной ленты хранится открытым JSON. Отдельного шифрования индексу
 * не нужно, но индекс обязан чиститься тем же `clearCaches()` при выходе.
 *
 * Хранилище: на native — таблица `message_search` в SQLite (FTS5-зеркало,
 * если он скомпилирован), на web — object store в IndexedDB. Запись пачек
 * склеена (debounce 300 мс) и сериализована: поздняя версия сообщения никогда
 * не обгоняет раннюю. Потеря при убийстве приложения ограничена окном
 * debounce: индекс полностью перестраивается из сохранённых лент.
 */
import { AppState, Platform } from 'react-native';
import {
  searchIndexChats,
  searchIndexClear,
  searchIndexQueryRows,
  searchIndexStats,
  searchIndexUpsertRows,
} from '../storage/messages';

export interface IndexedSearchHit {
  chatId: string;
  msgId: string;
  createdAt: string;
  text: string;
}

/** Тип сообщения для фильтров поиска (нормализуется из kind/mime). */
export type SearchMessageKind = 'text' | 'photo' | 'video' | 'file' | 'voice' | 'gif' | 'sticker';

/**
 * Фильтры поиска поверх текстового запроса. Все поля необязательны и
 * комбинируются через AND.
 */
export interface MessageSearchFilters {
  /** Ограничить одним чатом (в дополнение к списку chatIds). */
  chatId?: string;
  /** @username автора; регистр и ведущая @ не важны. */
  from?: string;
  /** Тип сообщения. */
  kind?: SearchMessageKind;
  /** ISO-дата: только сообщения не старше. */
  dateFrom?: string;
}

const INDEX_DEBOUNCE_MS = 300;
/** Одна строка индекса не больше 2 КБ: файл/пересылка не должны раздувать БД. */
const MAX_INDEXED_TEXT = 2_000;
/** Больше 8 токенов почти никогда не уточняют запрос, зато бьют по индексу. */
const MAX_QUERY_TOKENS = 8;

interface PendingRow {
  chatId: string;
  msgId: string;
  createdAt: string;
  text: string;
  /** Нижний регистр автора: фильтр «от». */
  sender: string;
  /** Нормализованный тип: фильтр «тип». */
  kind: string;
}

const pending = new Map<string, Map<string, PendingRow>>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();
let writeChain: Promise<void> = Promise.resolve();
let indexedChats: Set<string> | null = null;
let backgroundBound = false;

function searchableText(item: unknown): string {
  const record = (item ?? {}) as Record<string, unknown>;
  const parts: string[] = [];
  const push = (value: unknown): void => {
    if (typeof value === 'string' && value) parts.push(value);
  };
  push(record.text);
  push(record.caption);
  const file = record.file;
  if (file && typeof file === 'object') push((file as Record<string, unknown>).name);
  if (Array.isArray(record.files)) {
    for (const entry of record.files) {
      if (entry && typeof entry === 'object') push((entry as Record<string, unknown>).name);
    }
  }
  const transcript = record.transcript;
  if (transcript && typeof transcript === 'object') push((transcript as Record<string, unknown>).text);
  return parts.join('\n').slice(0, MAX_INDEXED_TEXT).toLowerCase();
}

function messageIdOf(item: unknown): string {
  const record = (item ?? {}) as Record<string, unknown>;
  return String(record.id ?? record.msgUuid ?? record.msg_uuid ?? record.clientId ?? '');
}

function createdAtOf(item: unknown): string {
  const record = (item ?? {}) as Record<string, unknown>;
  return String(record.createdAt ?? record.created_at ?? record.timestamp ?? '');
}

function senderOf(item: unknown): string {
  const record = (item ?? {}) as Record<string, unknown>;
  return String(record.senderUsername ?? '').trim().toLowerCase();
}

/**
 * Нормализовать тип сообщения для фильтра. Один и тот же порядок проверок
 * используется и при индексации, и при точной проверке уже сопоставленной
 * ленты, поэтому фото/голос/gif различаются по mime, а не по общему kind
 * ('media' у всех вложений).
 */
export function normalizeSearchKind(item: unknown): SearchMessageKind {
  const record = (item ?? {}) as Record<string, unknown>;
  const kind = String(record.kind ?? '').toLowerCase();
  const file = record.file && typeof record.file === 'object' ? (record.file as Record<string, unknown>) : null;
  const mime = String(file?.mime ?? '').toLowerCase();
  if (kind === 'sticker' || mime.includes('sticker')) return 'sticker';
  if (mime === 'image/gif' || file?.gif === true) return 'gif';
  if (mime.startsWith('image/')) return 'photo';
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('audio/')) return 'voice';
  if (kind === 'text' || kind === 'poll' || kind === 'koin_check') return 'text';
  if (file) return 'file';
  return kind === 'media' ? 'file' : 'text';
}

/** @ убираем: пользователь может написать «from:@alice». */
function normalizeFrom(from: string | undefined): string {
  return String(from ?? '').trim().replace(/^@+/, '').toLowerCase();
}

/**
 * Точная проверка сообщения из ленты под фильтры. Используется и хранилищем
 * (необязательная предфильтрация), и data-слоем после сопоставления строк
 * индекса с расшифрованной лентой: так фильтры корректны и для старого
 * индекса без метаданных.
 */
export function matchesSearchFilters(
  item: unknown,
  chatId: string,
  filters?: MessageSearchFilters | null,
): boolean {
  if (!filters) return true;
  if (filters.chatId && filters.chatId !== chatId) return false;
  const from = normalizeFrom(filters.from);
  if (from && senderOf(item) !== from) return false;
  if (filters.kind && normalizeSearchKind(item) !== filters.kind) return false;
  if (filters.dateFrom) {
    const at = Date.parse(createdAtOf(item));
    const min = Date.parse(filters.dateFrom);
    // Некорректную дату не считаем поводом спрятать сообщение.
    if (Number.isFinite(at) && Number.isFinite(min) && at < min) return false;
  }
  return true;
}

/** Токены запроса: нижний регистр, без пустых, не больше восьми. */
export function searchQueryTokens(query: string): string[] {
  return query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, MAX_QUERY_TOKENS);
}

/**
 * Скормить расшифрованную ленту чата индексу. Синхронно и дёшево: только
 * извлечение текста; запись на диск уходит в склеенную фоновую пачку.
 */
export function indexMessages(chatId: string, messages: unknown[]): void {
  if (!chatId || !Array.isArray(messages) || !messages.length) return;
  let bucket = pending.get(chatId);
  if (!bucket) {
    bucket = new Map();
    pending.set(chatId, bucket);
  }
  for (const item of messages) {
    const msgId = messageIdOf(item);
    if (!msgId) continue;
    const text = searchableText(item);
    if (!text) {
      bucket.delete(msgId);
      continue;
    }
    bucket.set(msgId, {
      chatId,
      msgId,
      createdAt: createdAtOf(item),
      text,
      sender: senderOf(item),
      kind: normalizeSearchKind(item),
    });
  }
  if (!bucket.size) {
    pending.delete(chatId);
    return;
  }
  const previous = timers.get(chatId);
  if (previous) clearTimeout(previous);
  timers.set(
    chatId,
    setTimeout(() => {
      timers.delete(chatId);
      void flushChat(chatId);
    }, INDEX_DEBOUNCE_MS),
  );
  bindBackgroundFlush();
}

function flushChat(chatId: string): Promise<void> {
  const timer = timers.get(chatId);
  if (timer) {
    clearTimeout(timer);
    timers.delete(chatId);
  }
  const bucket = pending.get(chatId);
  if (!bucket) return writeChain;
  pending.delete(chatId);
  const rows = [...bucket.values()];
  writeChain = writeChain
    .catch(() => undefined)
    .then(() => searchIndexUpsertRows(rows))
    .then(() => {
      if (indexedChats) indexedChats.add(chatId);
    })
    .catch(() => undefined);
  return writeChain;
}

/** Дописать всё отложенное (поиск, уход в фон, выход из аккаунта). */
export async function flushSearchIndex(): Promise<void> {
  await Promise.all([...pending.keys()].map((chatId) => flushChat(chatId)));
  await writeChain;
}

function bindBackgroundFlush(): void {
  if (backgroundBound) return;
  backgroundBound = true;
  try {
    if (Platform.OS === 'web') {
      if (typeof document !== 'undefined') {
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState === 'hidden') void flushSearchIndex();
        });
      }
      return;
    }
    AppState.addEventListener('change', (state) => {
      if (state !== 'active') void flushSearchIndex();
    });
  } catch {
    /* не RN-окружение */
  }
}

async function knownChats(): Promise<Set<string>> {
  if (!indexedChats) indexedChats = new Set(await searchIndexChats().catch(() => []));
  return indexedChats;
}

/** Есть ли по чату хоть одна строка индекса (после сброса отложенной записи). */
export async function searchIndexHasChat(chatId: string): Promise<boolean> {
  if (!chatId) return false;
  if (!indexedChats?.has(chatId)) await flushSearchIndex();
  return (await knownChats()).has(chatId);
}

/** Локальный поиск по индексу: только выбранные чаты, без сети и расшифровки. */
export async function searchIndexedMessages(
  chatIds: string[],
  query: string,
  limit = 50,
  filters?: MessageSearchFilters,
): Promise<IndexedSearchHit[]> {
  const tokens = searchQueryTokens(query);
  const ids = filters?.chatId ? chatIds.filter((id) => id === filters.chatId) : chatIds;
  if (!tokens.length || !ids.length) return [];
  await flushSearchIndex();
  return searchIndexQueryRows(tokens, ids, limit, {
    from: normalizeFrom(filters?.from),
    kind: filters?.kind,
    dateFrom: filters?.dateFrom,
  }).catch(() => []);
}

/** Полная очистка индекса (выход из аккаунта) или одного чата. */
export async function clearMessageSearchIndex(chatId?: string): Promise<void> {
  await flushSearchIndex();
  await searchIndexClear(chatId).catch(() => undefined);
  if (chatId) indexedChats?.delete(chatId);
  else indexedChats = new Set();
}

/** Диагностика: поддерживается ли FTS5 и сколько строк в индексе. */
export function messageSearchIndexStats(): Promise<{ fts: boolean; rows: number }> {
  return searchIndexStats().catch(() => ({ fts: false, rows: 0 }));
}
