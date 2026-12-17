/**
 * Быстрый кэш сообщений (iOS/Android): op-sqlite + WAL + in-memory слой.
 *
 * При старте топ-5 чатов прогреваются последними 40 сообщениями, поэтому
 * открытие переписки не показывает пустой экран и скелетоны.
 *
 * Запись ленты асинхронная и склеенная: страница до 200 сообщений больше не
 * выполняет 200 синхронных INSERT'ов на JS-потоке сразу после загрузки.
 * На чат держится последняя версия ленты (debounce 150 мс), записи одного чата
 * идут строго по очереди, пачками по 40 строк через async executeBatch.
 * Чтение остаётся синхронным: оно нужно первому кадру при открытии чата.
 * При уходе приложения в фон очередь сбрасывается на диск; при убийстве
 * процесса теряется максимум последнее окно debounce (WAL при этом не рушится).
 */
import { AppState } from 'react-native';
import { open, type SQLBatchTuple } from '@op-engineering/op-sqlite';

interface Row {
  payload: string;
}

export interface MessageSearchRow {
  chatId: string;
  msgId: string;
  createdAt: string;
  text: string;
  /** Нижний регистр username автора ('' у строк, проиндексированных до метаданных). */
  sender?: string;
  /** Нормализованный тип: text|photo|video|file|voice|gif|sticker. */
  kind?: string;
}

/** Дополнительные фильтры локального поиска по индексу. */
export interface MessageSearchQueryFilter {
  /** Нижний регистр username автора. */
  from?: string;
  /** Нормализованный тип сообщения. */
  kind?: string;
  /** ISO-дата: только строки не старше. */
  dateFrom?: string;
}

let db: ReturnType<typeof open> | null = null;
const memory = new Map<string, unknown[]>();

let initialized = false;

/** Окно склейки записей: повторное сохранение чата внутри окна заменяет предыдущее. */
const WRITE_DEBOUNCE_MS = 150;
/** Размер пачки INSERT'ов: короткая транзакция не держит JS-поток и очередь SQLite. */
const WRITE_CHUNK = 40;
/** Сколько строк поискового индекса держим на чат (хвост по времени). */
const MAX_SEARCH_ROWS_PER_CHAT = 1000;

const pendingSaves = new Map<string, unknown[]>();
const saveTimers = new Map<string, ReturnType<typeof setTimeout>>();
/** Цепочка записей на чат: вторая пачка никогда не обгоняет первую. */
const writeChains = new Map<string, Promise<void>>();
/** FTS5 реально скомпилирован в этой сборке SQLite. */
let searchFts = false;
let appStateBound = false;

export function initMessageStore(): void {
  if (initialized) return;
  initialized = true;
  try {
    db = open({ name: 'klinto_messages.sqlite' });
    db.executeSync('PRAGMA journal_mode = WAL;');
    db.executeSync('PRAGMA synchronous = NORMAL;');
    db.executeSync(
      `CREATE TABLE IF NOT EXISTS messages_cache (
         chat_id TEXT NOT NULL,
         msg_id TEXT NOT NULL,
         created_at TEXT NOT NULL,
         payload TEXT NOT NULL,
         PRIMARY KEY (chat_id, msg_id)
       );`,
    );
    db.executeSync(
      `CREATE INDEX IF NOT EXISTS messages_cache_chat_time
         ON messages_cache (chat_id, created_at DESC, msg_id);`,
    );
    // Поисковый индекс: открытый текст расшифрованных сообщений. Это тот же
    // класс данных, что и payload в messages_cache (там уже лежит открытый JSON),
    // поэтому отдельного шифрования индексу не нужно.
    db.executeSync(
      `CREATE TABLE IF NOT EXISTS message_search (
         chat_id TEXT NOT NULL,
         msg_id TEXT NOT NULL,
         created_at TEXT NOT NULL DEFAULT '',
         text TEXT NOT NULL,
         sender TEXT NOT NULL DEFAULT '',
         kind TEXT NOT NULL DEFAULT '',
         PRIMARY KEY (chat_id, msg_id)
       );`,
    );
    db.executeSync(
      `CREATE INDEX IF NOT EXISTS message_search_chat_time
         ON message_search (chat_id, created_at DESC, msg_id);`,
    );
    // Метаданные для фильтров поиска (от, тип). Старые установки получают
    // пустые значения: точный фильтр применяется после сопоставления с лентой.
    for (const column of ['sender', 'kind']) {
      try {
        db.executeSync(`ALTER TABLE message_search ADD COLUMN ${column} TEXT NOT NULL DEFAULT ''`);
      } catch {
        /* колонка уже есть */
      }
    }
    try {
      // Проверяем фактическую сборку, а не надеемся: в части op-sqlite FTS5 нет.
      const options = db.executeSync('PRAGMA compile_options');
      const flags = ((options.rows ?? []) as unknown as Array<Record<string, unknown>>)
        .map((row) => String(row.compile_options ?? Object.values(row)[0] ?? ''))
        .join(' ');
      if (/ENABLE_FTS5/i.test(flags)) {
        db.executeSync(`CREATE VIRTUAL TABLE IF NOT EXISTS message_search_fts USING fts5(text, tokenize = 'unicode61')`);
        searchFts = true;
        // FTS-зеркало могло отстать (первый запуск после обновления, prune прошлой
        // сессии): выравниваем по обычной таблице один раз при старте.
        try {
          const plain = db.executeSync('SELECT COUNT(*) AS n FROM message_search');
          const mirrored = db.executeSync('SELECT COUNT(*) AS n FROM message_search_fts');
          const count = (result: typeof plain): number =>
            Number(((result.rows ?? []) as unknown as Array<Record<string, unknown>>)[0]?.n ?? 0);
          if (count(plain) !== count(mirrored)) {
            db.executeSync('DELETE FROM message_search_fts WHERE rowid NOT IN (SELECT rowid FROM message_search)');
            db.executeSync(
              `INSERT INTO message_search_fts(rowid, text)
               SELECT rowid, text FROM message_search WHERE rowid NOT IN (SELECT rowid FROM message_search_fts)`,
            );
          }
        } catch {
          /* обслуживание индекса не критично */
        }
      }
    } catch {
      searchFts = false;
    }
  } catch {
    /* БД недоступна — работаем через память */
    db = null;
  }
  bindAppStateFlush();
}

/** В фоне не держим недописанную ленту в памяти: успеть дописать до заморозки JS. */
function bindAppStateFlush(): void {
  if (appStateBound) return;
  appStateBound = true;
  try {
    AppState.addEventListener('change', (state) => {
      if (state === 'active') return;
      void flushPendingMessageWrites();
    });
  } catch {
    /* не RN-окружение (тесты) */
  }
}

function messageId(item: unknown): string {
  const record = item as Record<string, unknown>;
  return String(record.id ?? record.msgUuid ?? record.msg_uuid ?? '');
}

function createdAt(item: unknown): string {
  const record = item as Record<string, unknown>;
  return String(record.createdAt ?? record.created_at ?? record.timestamp ?? '');
}

export function getCachedMessagesSync(chatId: string): unknown[] | null {
  const cached = memory.get(chatId);
  if (cached) return cached;
  try {
    initMessageStore();
    const database = db;
    if (!database) return null;
    const result = database.executeSync(
      `SELECT payload FROM messages_cache WHERE chat_id = ? ORDER BY created_at ASC LIMIT 200`,
      [chatId],
    );
    const rows = (result.rows ?? []) as unknown as Row[];
    if (!rows.length) return null;
    const parsed = rows.map((row) => {
      try {
        return JSON.parse(row.payload) as unknown;
      } catch {
        return null;
      }
    }).filter((item): item is unknown => item !== null);
    memory.set(chatId, parsed);
    return parsed;
  } catch {
    return null;
  }
}

/**
 * Записать ленту чата: память обновляется сразу, диск — асинхронно.
 * Повторный вызов для того же чата в течение 150 мс заменяет предыдущий
 * (в памяти и на диске всегда самая свежая версия ленты).
 */
export function saveMessagesToStore(chatId: string, messages: unknown[]): void {
  if (!chatId || !messages.length) return;
  const limited = messages.slice(-200);
  memory.set(chatId, limited);
  pendingSaves.set(chatId, limited);
  const previous = saveTimers.get(chatId);
  if (previous) clearTimeout(previous);
  saveTimers.set(
    chatId,
    setTimeout(() => {
      saveTimers.delete(chatId);
      void flushChatWrites(chatId);
    }, WRITE_DEBOUNCE_MS),
  );
}

function flushChatWrites(chatId: string): Promise<void> {
  const timer = saveTimers.get(chatId);
  if (timer) {
    clearTimeout(timer);
    saveTimers.delete(chatId);
  }
  const data = pendingSaves.get(chatId);
  if (!data) return writeChains.get(chatId) ?? Promise.resolve();
  pendingSaves.delete(chatId);
  const previous = writeChains.get(chatId) ?? Promise.resolve();
  const next = previous
    .catch(() => undefined)
    .then(() => writeChat(chatId, data))
    .catch(() => undefined);
  writeChains.set(chatId, next);
  void next.finally(() => {
    if (writeChains.get(chatId) === next) writeChains.delete(chatId);
  });
  return next;
}

/** Дописывает все отложенные ленты (фон приложения, выход, тесты). */
export async function flushPendingMessageWrites(): Promise<void> {
  await Promise.all([...pendingSaves.keys()].map((chatId) => flushChatWrites(chatId)));
  await Promise.all([...writeChains.values()]);
}

/**
 * Удалить ленту чата из памяти и с диска. Нужно под давлением памяти
 * (архивные чаты) и при очистке кэша: сами сообщения остаются на сервере
 * и в поисковом индексе не обязаны жить.
 */
export async function clearCachedMessages(chatId: string): Promise<void> {
  if (!chatId) return;
  memory.delete(chatId);
  pendingSaves.delete(chatId);
  const timer = saveTimers.get(chatId);
  if (timer) {
    clearTimeout(timer);
    saveTimers.delete(chatId);
  }
  try {
    await writeChains.get(chatId);
  } catch {
    /* предыдущая запись не удалась — удаление ниже всё равно выполнится */
  }
  const database = db;
  if (!database) return;
  try {
    await database.execute('DELETE FROM messages_cache WHERE chat_id = ?', [chatId]);
  } catch {
    /* БД недоступна — после перезапуска лента перезагрузится с сервера */
  }
}

async function writeChat(chatId: string, messages: unknown[]): Promise<void> {
  const database = db;
  if (!database) return;
  const rows: Array<{ id: string; at: string; payload: string }> = [];
  for (const item of messages) {
    const id = messageId(item);
    if (!id) continue;
    try {
      rows.push({ id, at: createdAt(item), payload: JSON.stringify(item) });
    } catch {
      /* circular — пропускаем одно сообщение, лента не должна пропасть целиком */
    }
  }
  if (!rows.length) {
    await database.execute('DELETE FROM messages_cache WHERE chat_id = ?', [chatId]);
    return;
  }
  for (let i = 0; i < rows.length; i += WRITE_CHUNK) {
    const chunk = rows.slice(i, i + WRITE_CHUNK);
    const commands: SQLBatchTuple[] = [];
    // DELETE только в первой пачке: чат не должен на миг остаться пустым,
    // если приложение убьют между пачками (старые строки переживут сбой).
    if (i === 0) commands.push(['DELETE FROM messages_cache WHERE chat_id = ?', [chatId]]);
    for (const row of chunk) {
      commands.push([
        `INSERT OR REPLACE INTO messages_cache (chat_id, msg_id, created_at, payload)
         VALUES (?,?,?,?)`,
        [chatId, row.id, row.at, row.payload],
      ]);
    }
    await database.executeBatch(commands);
  }
}

export async function prefetchTopChats(chatIds: string[]): Promise<void> {
  for (const chatId of chatIds.slice(0, 5)) {
    if (!chatId || memory.has(chatId)) continue;
    getCachedMessagesSync(chatId);
  }
}

export async function loadOlderMessages(chatId: string, before: string, limit = 50): Promise<unknown[]> {
  try {
    initMessageStore();
    const database = db;
    if (!database) return [];
    const result = database.executeSync(
      `SELECT payload FROM messages_cache
        WHERE chat_id = ? AND created_at < ?
        ORDER BY created_at DESC LIMIT ?`,
      [chatId, before, limit],
    );
    return ((result.rows ?? []) as unknown as Row[])
      .map((row) => {
        try {
          return JSON.parse(row.payload) as unknown;
        } catch {
          return null;
        }
      })
      .filter((item): item is unknown => item !== null)
      .reverse();
  } catch {
    return [];
  }
}

/* -------------------------------------------------- поисковый индекс (SQLite) --
 * Хранение инкрементального индекса поиска: message_search всегда, FTS5-зеркало
 * только если он скомпилирован. Запросы: FTS5 (быстро) с пост-проверкой
 * подстроки, иначе LIKE по обычной таблице.
 */

function escapeLike(token: string): string {
  return token.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

export async function searchIndexUpsertRows(rows: MessageSearchRow[]): Promise<void> {
  if (!rows.length) return;
  initMessageStore();
  const database = db;
  if (!database) return;
  for (let i = 0; i < rows.length; i += WRITE_CHUNK) {
    const chunk = rows.slice(i, i + WRITE_CHUNK);
    const commands: SQLBatchTuple[] = [];
    for (const row of chunk) {
      commands.push([
        `INSERT INTO message_search (chat_id, msg_id, created_at, text, sender, kind) VALUES (?,?,?,?,?,?)
         ON CONFLICT(chat_id, msg_id) DO UPDATE SET created_at = excluded.created_at, text = excluded.text,
           sender = excluded.sender, kind = excluded.kind`,
        [row.chatId, row.msgId, row.createdAt, row.text, row.sender ?? '', row.kind ?? ''],
      ]);
      if (searchFts) {
        commands.push([
          `DELETE FROM message_search_fts
            WHERE rowid = (SELECT rowid FROM message_search WHERE chat_id = ? AND msg_id = ?)`,
          [row.chatId, row.msgId],
        ]);
        commands.push([
          `INSERT INTO message_search_fts(rowid, text)
           SELECT rowid, text FROM message_search WHERE chat_id = ? AND msg_id = ?`,
          [row.chatId, row.msgId],
        ]);
      }
    }
    await database.executeBatch(commands);
  }
  const chats = [...new Set(rows.map((row) => row.chatId))];
  for (const chatId of chats) {
    await database.execute(
      `DELETE FROM message_search
        WHERE chat_id = ? AND rowid NOT IN (
          SELECT rowid FROM message_search WHERE chat_id = ?
          ORDER BY created_at DESC, msg_id DESC LIMIT ?
        )`,
      [chatId, chatId, MAX_SEARCH_ROWS_PER_CHAT],
    );
  }
}

export async function searchIndexQueryRows(
  tokens: string[],
  chatIds: string[],
  limit: number,
  filter: MessageSearchQueryFilter = {},
): Promise<MessageSearchRow[]> {
  if (!tokens.length || !chatIds.length) return [];
  initMessageStore();
  const database = db;
  if (!database) return [];
  const max = Math.max(1, Math.floor(limit));
  const placeholders = chatIds.map(() => '?').join(',');
  const mapRows = (rows: Array<Record<string, unknown>>): MessageSearchRow[] =>
    rows
      .map((row) => ({
        chatId: String(row.chatId ?? ''),
        msgId: String(row.msgId ?? ''),
        createdAt: String(row.createdAt ?? ''),
        text: String(row.text ?? ''),
        sender: String(row.sender ?? ''),
        kind: String(row.kind ?? ''),
      }))
      .filter((row) => row.chatId && row.msgId);

  // Метаданные строки. Пустые sender/kind (старый индекс) не отсекаем:
  // точный фильтр применяется после сопоставления с лентой сообщений.
  const metaParams: string[] = [];
  let meta = '';
  if (filter.from) {
    meta += ` AND (m.sender = ? OR m.sender = '')`;
    metaParams.push(filter.from);
  }
  if (filter.kind) {
    meta += ` AND (m.kind = ? OR m.kind = '')`;
    metaParams.push(filter.kind);
  }
  if (filter.dateFrom) {
    // Пустая дата у старых строк не должна отсекаться: точную проверку
    // сделает вызывающий по ленте.
    meta += ` AND (m.created_at >= ? OR m.created_at = '')`;
    metaParams.push(filter.dateFrom);
  }

  if (searchFts) {
    try {
      const match = tokens
        .map((token) => token.replace(/[^\p{L}\p{N}_]/gu, ''))
        .filter(Boolean)
        .map((token) => `${token}*`)
        .join(' AND ');
      if (match) {
        const result = await database.execute(
          `SELECT m.chat_id AS chatId, m.msg_id AS msgId, m.created_at AS createdAt, m.text AS text,
                  m.sender AS sender, m.kind AS kind
             FROM message_search_fts f JOIN message_search m ON m.rowid = f.rowid
            WHERE message_search_fts MATCH ? AND m.chat_id IN (${placeholders})${meta}
            ORDER BY m.created_at DESC LIMIT ?`,
          [match, ...chatIds, ...metaParams, max],
        );
        const rows = mapRows((result.rows ?? []) as unknown as Array<Record<string, unknown>>);
        // FTS матчит префиксы токенов, а поиск в UI исторически подстрочный:
        // отбираем точные подстроки, а недостающее добираем LIKE-сканом ниже.
        const strict = rows.filter((row) => tokens.every((token) => row.text.includes(token)));
        if (strict.length >= max) return strict.slice(0, max);
        // FTS матчит префиксы токенов, а поиск в UI подстрочный: если быстрых
        // совпадений меньше лимита, полный LIKE-скан даст остальные.
      }
    } catch {
      /* FTS-запрос не удался — обычный LIKE ниже */
    }
  }

  const like = tokens.map(() => `m.text LIKE ? ESCAPE '\\'`).join(' AND ');
  const result = await database.execute(
    `SELECT m.chat_id AS chatId, m.msg_id AS msgId, m.created_at AS createdAt, m.text,
            m.sender AS sender, m.kind AS kind
       FROM message_search m
      WHERE m.chat_id IN (${placeholders}) AND ${like}${meta}
      ORDER BY m.created_at DESC LIMIT ?`,
    [...chatIds, ...tokens.map((token) => `%${escapeLike(token)}%`), ...metaParams, max],
  );
  return mapRows((result.rows ?? []) as unknown as Array<Record<string, unknown>>);
}

export async function searchIndexChats(): Promise<string[]> {
  initMessageStore();
  const database = db;
  if (!database) return [];
  const result = await database.execute('SELECT DISTINCT chat_id FROM message_search');
  return ((result.rows ?? []) as unknown as Array<Record<string, unknown>>)
    .map((row) => String(row.chat_id ?? ''))
    .filter(Boolean);
}

export async function searchIndexClear(chatId?: string): Promise<void> {
  initMessageStore();
  const database = db;
  if (!database) return;
  if (chatId) {
    await database.execute('DELETE FROM message_search WHERE chat_id = ?', [chatId]);
    if (searchFts) {
      await database.execute(
        'DELETE FROM message_search_fts WHERE rowid NOT IN (SELECT rowid FROM message_search)',
      );
    }
  } else {
    await database.execute('DELETE FROM message_search');
    if (searchFts) await database.execute('DELETE FROM message_search_fts');
  }
}

export async function searchIndexStats(): Promise<{ fts: boolean; rows: number }> {
  initMessageStore();
  const database = db;
  if (!database) return { fts: false, rows: 0 };
  const result = await database.execute('SELECT COUNT(*) AS n FROM message_search');
  const row = ((result.rows ?? []) as unknown as Array<Record<string, unknown>>)[0];
  return { fts: searchFts, rows: Number(row?.n ?? 0) };
}
