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
    bucket.set(msgId, { chatId, msgId, createdAt: createdAtOf(item), text });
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
): Promise<IndexedSearchHit[]> {
  const tokens = searchQueryTokens(query);
  if (!tokens.length || !chatIds.length) return [];
  await flushSearchIndex();
  return searchIndexQueryRows(tokens, chatIds, limit).catch(() => []);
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
