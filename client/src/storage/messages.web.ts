/**
 * Быстрый кэш сообщений (Web): IndexedDB + in-memory слой активных чатов.
 * Чтение для первого кадра синхронное, запись — в фоне.
 *
 * Запись склеивается по чату (debounce 150 мс, побеждает последняя версия ленты),
 * чтобы прокрутка/рефетч не открывали по транзакции на каждую страницу.
 * При скрытии вкладки (visibilitychange / pagehide) очередь дописывается.
 */
interface StoredRow {
  chat_id: string;
  msg_id: string;
  created_at: string;
  payload: string;
}

export interface MessageSearchRow {
  chatId: string;
  msgId: string;
  createdAt: string;
  text: string;
  /** Нижний регистр username автора ('' у старых строк). */
  sender?: string;
  /** Нормализованный тип: text|photo|video|file|voice|gif|sticker. */
  kind?: string;
}

/** Дополнительные фильтры локального поиска по индексу. */
export interface MessageSearchQueryFilter {
  from?: string;
  kind?: string;
  dateFrom?: string;
}

interface SearchStoredRow {
  chat_id: string;
  msg_id: string;
  created_at: string;
  text: string;
  sender?: string;
  kind?: string;
}

const DB_NAME = 'klinto-messages';
const STORE = 'messages_cache';
const SEARCH_STORE = 'message_search';
const DB_VERSION = 2;
const WRITE_DEBOUNCE_MS = 150;

const memory = new Map<string, unknown[]>();
let dbPromise: Promise<IDBDatabase | null> | null = null;

function openDb(): Promise<IDBDatabase | null> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    try {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE)) {
          const store = db.createObjectStore(STORE, { keyPath: ['chat_id', 'msg_id'] });
          store.createIndex('chat_time', ['chat_id', 'created_at']);
        }
        if (!db.objectStoreNames.contains(SEARCH_STORE)) {
          db.createObjectStore(SEARCH_STORE, { keyPath: ['chat_id', 'msg_id'] });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
      // Другая вкладка держит старую версию БД: не подвешиваем запись навсегда.
      request.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

function messageId(item: unknown): string {
  const record = item as Record<string, unknown>;
  return String(record.id ?? record.msgUuid ?? record.msg_uuid ?? '');
}

function createdAt(item: unknown): string {
  const record = item as Record<string, unknown>;
  return String(record.createdAt ?? record.created_at ?? record.timestamp ?? '');
}

export function initMessageStore(): void {
  void openDb();
}

export function getCachedMessagesSync(chatId: string): unknown[] | null {
  return memory.get(chatId) ?? null;
}

const pendingWrites = new Map<string, unknown[]>();
const writeTimers = new Map<string, ReturnType<typeof setTimeout>>();
/** Общая цепочка записей: порядок между чатами сохраняется, внутри чата — тем более. */
let writeChain: Promise<void> = Promise.resolve();
let visibilityBound = false;

function bindVisibilityFlush(): void {
  if (visibilityBound) return;
  visibilityBound = true;
  try {
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') void flushPendingMessageWrites();
      });
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('pagehide', () => void flushPendingMessageWrites());
    }
  } catch {
    /* не браузерное окружение */
  }
}

export function saveMessagesToStore(chatId: string, messages: unknown[]): void {
  if (!chatId || !messages.length) return;
  const limited = messages.slice(-200);
  memory.set(chatId, limited);
  pendingWrites.set(chatId, limited);
  const previous = writeTimers.get(chatId);
  if (previous) clearTimeout(previous);
  writeTimers.set(
    chatId,
    setTimeout(() => {
      writeTimers.delete(chatId);
      void flushChatWrites(chatId);
    }, WRITE_DEBOUNCE_MS),
  );
  bindVisibilityFlush();
}

function flushChatWrites(chatId: string): Promise<void> {
  const timer = writeTimers.get(chatId);
  if (timer) {
    clearTimeout(timer);
    writeTimers.delete(chatId);
  }
  const data = pendingWrites.get(chatId);
  if (!data) return writeChain;
  pendingWrites.delete(chatId);
  writeChain = writeChain
    .catch(() => undefined)
    .then(async () => {
      const db = await openDb();
      if (!db) return;
      try {
        const tx = db.transaction(STORE, 'readwrite');
        const store = tx.objectStore(STORE);
        for (const item of data) {
          const id = messageId(item);
          if (!id) continue;
          store.put({
            chat_id: chatId,
            msg_id: id,
            created_at: createdAt(item),
            payload: JSON.stringify(item),
          } satisfies StoredRow);
        }
      } catch {
        /* quota */
      }
    })
    .catch(() => undefined);
  return writeChain;
}

/** Дописать все отложенные ленты (скрытие вкладки, выход, тесты). */
export async function flushPendingMessageWrites(): Promise<void> {
  await Promise.all([...pendingWrites.keys()].map((chatId) => flushChatWrites(chatId)));
  await writeChain;
}

/**
 * Удалить ленту чата из памяти и IndexedDB (давление памяти, архивы).
 * Сообщения остаются на сервере: при следующем открытии чат перезагрузится.
 */
export async function clearCachedMessages(chatId: string): Promise<void> {
  if (!chatId) return;
  memory.delete(chatId);
  pendingWrites.delete(chatId);
  const timer = writeTimers.get(chatId);
  if (timer) {
    clearTimeout(timer);
    writeTimers.delete(chatId);
  }
  await writeChain.catch(() => undefined);
  const db = await openDb();
  if (!db) return;
  try {
    const keys = await new Promise<IDBValidKey[]>((resolve) => {
      const request = db.transaction(STORE, 'readonly').objectStore(STORE).getAllKeys();
      request.onsuccess = () => resolve(request.result ?? []);
      request.onerror = () => resolve([]);
    });
    const mine = keys.filter((key) => Array.isArray(key) && key[0] === chatId);
    if (!mine.length) return;
    const tx = db.transaction(STORE, 'readwrite');
    const store = tx.objectStore(STORE);
    for (const key of mine) store.delete(key);
  } catch {
    /* quota / закрытая БД: лента просто останется на диске */
  }
}

export async function prefetchTopChats(chatIds: string[]): Promise<void> {
  const db = await openDb();
  if (!db) return;
  for (const chatId of chatIds.slice(0, 5)) {
    if (memory.has(chatId)) continue;
    const rows = await new Promise<StoredRow[]>((resolve) => {
      try {
        const tx = db.transaction(STORE, 'readonly');
        const index = tx.objectStore(STORE).index('chat_time');
        const range = IDBKeyRange.bound([chatId, ''], [chatId, '\uffff']);
        const request = index.openCursor(range, 'prev');
        const out: StoredRow[] = [];
        request.onsuccess = () => {
          const cursor = request.result;
          if (!cursor || out.length >= 40) {
            resolve(out.reverse());
            return;
          }
          out.push(cursor.value as StoredRow);
          cursor.continue();
        };
        request.onerror = () => resolve(out.reverse());
      } catch {
        resolve([]);
      }
    });
    memory.set(
      chatId,
      rows.map((row) => {
        try {
          return JSON.parse(row.payload) as unknown;
        } catch {
          return null;
        }
      }).filter((item): item is unknown => item !== null),
    );
  }
}

export async function loadOlderMessages(chatId: string, before: string, limit = 50): Promise<unknown[]> {
  const db = await openDb();
  if (!db) return [];
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE, 'readonly');
      const index = tx.objectStore(STORE).index('chat_time');
      const range = IDBKeyRange.bound([chatId, ''], [chatId, before], false, true);
      const request = index.openCursor(range, 'prev');
      const out: StoredRow[] = [];
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor || out.length >= limit) {
          resolve(out.reverse().map((row) => JSON.parse(row.payload) as unknown));
          return;
        }
        out.push(cursor.value as StoredRow);
        cursor.continue();
      };
      request.onerror = () => resolve([]);
    } catch {
      resolve([]);
    }
  });
}

/* -------------------------------------------------- поисковый индекс (IndexedDB) --
 * На web FTS5 нет: храним строки индекса в отдельном object store и фильтруем
 * подстроки в JS. Тот же класс данных, что и payload в messages_cache.
 */

export async function searchIndexUpsertRows(rows: MessageSearchRow[]): Promise<void> {
  if (!rows.length) return;
  const db = await openDb();
  if (!db) return;
  try {
    const tx = db.transaction(SEARCH_STORE, 'readwrite');
    const store = tx.objectStore(SEARCH_STORE);
    for (const row of rows) {
      store.put({
        chat_id: row.chatId,
        msg_id: row.msgId,
        created_at: row.createdAt,
        text: row.text,
        sender: row.sender ?? '',
        kind: row.kind ?? '',
      } satisfies SearchStoredRow);
    }
  } catch {
    /* quota */
  }
}

export async function searchIndexQueryRows(
  tokens: string[],
  chatIds: string[],
  limit: number,
  filter: MessageSearchQueryFilter = {},
): Promise<MessageSearchRow[]> {
  if (!tokens.length || !chatIds.length) return [];
  const db = await openDb();
  if (!db) return [];
  const wanted = new Set(chatIds);
  const max = Math.max(1, Math.floor(limit));
  const rows = await new Promise<SearchStoredRow[]>((resolve) => {
    try {
      const tx = db.transaction(SEARCH_STORE, 'readonly');
      const request = tx.objectStore(SEARCH_STORE).getAll();
      request.onsuccess = () => resolve((request.result ?? []) as SearchStoredRow[]);
      request.onerror = () => resolve([]);
    } catch {
      resolve([]);
    }
  });
  return rows
    .filter(
      (row) =>
        wanted.has(row.chat_id) &&
        tokens.every((token) => row.text.includes(token)) &&
        // Пустые метаданные старого индекса пропускаем: точный фильтр
        // применит вызывающий после сопоставления с лентой.
        (!filter.from || !row.sender || row.sender === filter.from) &&
        (!filter.kind || !row.kind || row.kind === filter.kind) &&
        (!filter.dateFrom || !row.created_at || row.created_at >= filter.dateFrom),
    )
    .sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0))
    .slice(0, max)
    .map((row) => ({
      chatId: row.chat_id,
      msgId: row.msg_id,
      createdAt: row.created_at,
      text: row.text,
      sender: row.sender ?? '',
      kind: row.kind ?? '',
    }));
}

export async function searchIndexChats(): Promise<string[]> {
  const db = await openDb();
  if (!db) return [];
  const rows = await new Promise<SearchStoredRow[]>((resolve) => {
    try {
      const request = db.transaction(SEARCH_STORE, 'readonly').objectStore(SEARCH_STORE).getAll();
      request.onsuccess = () => resolve((request.result ?? []) as SearchStoredRow[]);
      request.onerror = () => resolve([]);
    } catch {
      resolve([]);
    }
  });
  return [...new Set(rows.map((row) => row.chat_id))];
}

export async function searchIndexClear(chatId?: string): Promise<void> {
  const db = await openDb();
  if (!db) return;
  try {
    if (!chatId) {
      db.transaction(SEARCH_STORE, 'readwrite').objectStore(SEARCH_STORE).clear();
      return;
    }
    const keys = await new Promise<IDBValidKey[]>((resolve) => {
      try {
        const request = db.transaction(SEARCH_STORE, 'readonly').objectStore(SEARCH_STORE).getAllKeys();
        request.onsuccess = () => resolve(request.result ?? []);
        request.onerror = () => resolve([]);
      } catch {
        resolve([]);
      }
    });
    const mine = keys.filter((key) => Array.isArray(key) && key[0] === chatId);
    if (!mine.length) return;
    const tx = db.transaction(SEARCH_STORE, 'readwrite');
    const store = tx.objectStore(SEARCH_STORE);
    for (const key of mine) store.delete(key);
  } catch {
    /* ignore */
  }
}

export async function searchIndexStats(): Promise<{ fts: boolean; rows: number }> {
  const db = await openDb();
  if (!db) return { fts: false, rows: 0 };
  const count = await new Promise<number>((resolve) => {
    try {
      const request = db.transaction(SEARCH_STORE, 'readonly').objectStore(SEARCH_STORE).count();
      request.onsuccess = () => resolve(Number(request.result) || 0);
      request.onerror = () => resolve(0);
    } catch {
      resolve(0);
    }
  });
  return { fts: false, rows: count };
}
