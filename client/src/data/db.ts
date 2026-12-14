/**
 * Локальная БД клиента: очередь отправки (outbox) и служебные KV.
 * Нативные платформы — expo-sqlite (реальная SQLite-база),
 * веб-сборка — localStorage с тем же контрактом.
 */
import { Platform } from 'react-native';
import { fromB64, toB64 } from '../crypto/core';

export interface OutboxItem {
  id: string;
  chatId: string;
  objectId: string;
  nonce: string;
  header: string;
  kind: string;
  createdAt: string;
  clientId: string;
  envelopeB64: string;
  state: 'pending' | 'failed';
  attempts: number;
  /** Следующая авто-попытка (epoch ms); 0/нет — можно сейчас. Только для state='pending'. */
  nextAttemptAt?: number;
  /** Последняя ошибка авто-отправки (для диагностики карантина). */
  lastError?: string;
}

let sqliteDb: { execAsync(sql: string): Promise<void>; runAsync(sql: string, ...args: any[]): Promise<unknown>; getAllAsync<T>(sql: string, ...args: any[]): Promise<T[]> } | null = null;

async function native(): Promise<NonNullable<typeof sqliteDb> | null> {
  if (sqliteDb) return sqliteDb;
  try {
    const SQLite = await import('expo-sqlite');
    const db = SQLite.openDatabaseSync('kinto.db');
    if (typeof db.execAsync === 'function') {
      // Переход с прежнего имени таблицы (v3 -> KMesh_v1) без потери данных.
      try {
        await db.execAsync('ALTER TABLE mesh_v3_outbox RENAME TO kmesh_v1_outbox');
      } catch {
        /* таблицы ещё нет или она уже переименована */
      }
      await db.execAsync(
        `CREATE TABLE IF NOT EXISTS outbox (
           id TEXT PRIMARY KEY,
           chat_id TEXT NOT NULL,
           object_id TEXT NOT NULL,
           nonce TEXT NOT NULL,
           header TEXT NOT NULL,
           kind TEXT NOT NULL,
           created_at TEXT NOT NULL,
           envelope_b64 TEXT NOT NULL DEFAULT '',
           state TEXT NOT NULL DEFAULT 'pending',
           attempts INTEGER NOT NULL DEFAULT 0
         );
         CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT);
         CREATE TABLE IF NOT EXISTS kmesh_v1_outbox (
           msg_uuid TEXT PRIMARY KEY,
           chat_id TEXT NOT NULL,
           chat_ref INTEGER NOT NULL DEFAULT 65535,
           peer_node_id INTEGER NOT NULL DEFAULT 0,
           sender_node_id INTEGER NOT NULL DEFAULT 0,
           text TEXT NOT NULL,
           created_at TEXT NOT NULL,
           ciphertext_b64 TEXT NOT NULL DEFAULT '',
           nonce TEXT NOT NULL DEFAULT '',
           state TEXT NOT NULL DEFAULT 'LOCAL_MESH_ONLY',
           attempts INTEGER NOT NULL DEFAULT 0,
           server_seq INTEGER,
           permanent_signature TEXT NOT NULL DEFAULT ''
         );
         CREATE TABLE IF NOT EXISTS pending_ble_claims (
           ble_name TEXT PRIMARY KEY,
           module_mac TEXT NOT NULL DEFAULT '',
           mod6 TEXT NOT NULL DEFAULT '',
           claim_token TEXT NOT NULL,
           created_at TEXT NOT NULL
         );
         CREATE TABLE IF NOT EXISTS my_modules (
           module_mac TEXT PRIMARY KEY,
           mod6 TEXT NOT NULL,
           custom_name TEXT NOT NULL DEFAULT '',
           ble_name TEXT NOT NULL DEFAULT '',
           updated_at TEXT NOT NULL
         );`,
      );
      // Открытые поля сообщения (текст, вложение): без них после перезапуска без интернета нечего переотправить.
      try {
        await db.execAsync("ALTER TABLE outbox ADD COLUMN extra TEXT NOT NULL DEFAULT ''");
      } catch {
        /* колонка уже есть */
      }
      // clientId сообщения в ленте: по нему статусы доставки kMesh находят свой пузырь.
      try {
        await db.execAsync("ALTER TABLE kmesh_v1_outbox ADD COLUMN client_id TEXT NOT NULL DEFAULT ''");
      } catch {
        /* колонка уже есть */
      }
      // Backoff/quarantine очереди (send-reliability): когда пробовать снова и почему упало в прошлый раз.
      try {
        await db.execAsync('ALTER TABLE outbox ADD COLUMN next_attempt_at INTEGER NOT NULL DEFAULT 0');
      } catch {
        /* колонка уже есть */
      }
      try {
        await db.execAsync("ALTER TABLE outbox ADD COLUMN last_error TEXT NOT NULL DEFAULT ''");
      } catch {
        /* колонка уже есть */
      }
      sqliteDb = db as unknown as NonNullable<typeof sqliteDb>;
      return sqliteDb;
    }
    return null;
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ outbox */

export async function enqueueOutbox(item: Omit<OutboxItem, 'state' | 'attempts'>): Promise<void> {
  if (Platform.OS === 'web') {
    // Порядок как на native (created_at ASC): новые в конец, а не unshift. Дубль id заменяем на месте.
    const list = (await listOutbox()).filter((i) => i.id !== item.id);
    list.push({ ...item, nextAttemptAt: 0, lastError: '', state: 'pending', attempts: 0 });
    try {
      localStorage.setItem('sg:outbox', JSON.stringify(list.slice(-200)));
    } catch (e) {
      // Квоту не глотаем молча: вызывающий слой покажет ошибку, а не потеряет сообщение «успешно».
      console.warn('[db] outbox enqueue failed (localStorage quota?)', e);
      throw e;
    }
    return;
  }
  const db = await native();
  if (!db) return;
  const { id, chatId, objectId, nonce, header, kind, createdAt, clientId: _clientId, envelopeB64, ...extra } = item;
  await db.runAsync(
    `INSERT OR REPLACE INTO outbox (id, chat_id, object_id, nonce, header, kind, created_at, envelope_b64, state, attempts, extra)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    id, chatId, objectId, nonce, header, kind, createdAt, envelopeB64, 'pending', 0, JSON.stringify(extra),
  );
}

function parseExtra(raw?: string): object {
  try {
    return raw ? (JSON.parse(raw) as object) : {};
  } catch {
    return {};
  }
}

export async function listOutbox(): Promise<OutboxItem[]> {
  if (Platform.OS === 'web') {
    try {
      return JSON.parse(localStorage.getItem('sg:outbox') ?? '[]') as OutboxItem[];
    } catch {
      return [];
    }
  }
  const db = await native();
  if (!db) return [];
  const rows = await db.getAllAsync<{
    id: string; chat_id: string; object_id: string; nonce: string; header: string; kind: string; created_at: string; envelope_b64: string; state: string; attempts: number; extra?: string; next_attempt_at?: number; last_error?: string;
  }>('SELECT * FROM outbox ORDER BY created_at ASC LIMIT 200');
  return rows.map((r) => {
    const extra = parseExtra(r.extra) as Partial<OutboxItem>;
    return {
      ...extra,
      id: r.id,
      chatId: r.chat_id,
      objectId: r.object_id,
      nonce: r.nonce,
      header: r.header,
      kind: r.kind,
      createdAt: r.created_at,
      clientId: r.id,
      envelopeB64: r.envelope_b64 ?? '',
      state: r.state as OutboxItem['state'],
      attempts: r.attempts ?? 0,
      nextAttemptAt: Number(r.next_attempt_at ?? extra.nextAttemptAt ?? 0) || 0,
      ...(r.last_error || extra.lastError ? { lastError: r.last_error || extra.lastError } : {}),
    };
  });
}

export async function updateOutboxState(
  id: string,
  state: OutboxItem['state'],
  attempts: number,
  opts?: { nextAttemptAt?: number; lastError?: string },
): Promise<void> {
  if (Platform.OS === 'web') {
    // Как на native: обновляем строку на месте. Раньше web удалял её — failed-сообщение пропадало из UI.
    const list = (await listOutbox()).map((i) =>
      i.id === id
        ? {
            ...i,
            state,
            attempts,
            ...(opts?.nextAttemptAt !== undefined ? { nextAttemptAt: opts.nextAttemptAt } : {}),
            ...(opts?.lastError !== undefined ? { lastError: opts.lastError } : {}),
          }
        : i,
    );
    try {
      localStorage.setItem('sg:outbox', JSON.stringify(list));
    } catch (e) {
      console.warn('[db] outbox state update failed (localStorage quota?)', e);
      throw e;
    }
    return;
  }
  const db = await native();
  if (!db) return;
  if (opts?.nextAttemptAt !== undefined || opts?.lastError !== undefined) {
    await db.runAsync(
      'UPDATE outbox SET state = ?, attempts = ?, next_attempt_at = ?, last_error = ? WHERE id = ?',
      state, attempts, opts.nextAttemptAt ?? 0, opts.lastError ?? '', id,
    );
    return;
  }
  await db.runAsync('UPDATE outbox SET state = ?, attempts = ? WHERE id = ?', state, attempts, id);
}

export async function removeOutbox(id: string): Promise<void> {
  if (Platform.OS === 'web') {
    const list = (await listOutbox()).filter((i) => i.id !== id);
    try {
      localStorage.setItem('sg:outbox', JSON.stringify(list));
    } catch (e) {
      console.warn('[db] outbox remove failed (localStorage quota?)', e);
      throw e;
    }
    return;
  }
  const db = await native();
  if (!db) return;
  await db.runAsync('DELETE FROM outbox WHERE id = ?', id);
}

/* --------------------------------------------------------------------- KV */

export async function dbGet(key: string): Promise<string | null> {
  if (Platform.OS === 'web') {
    try {
      return localStorage.getItem(`sg:kv:${key}`);
    } catch {
      return null;
    }
  }
  const db = await native();
  if (!db) return null;
  const rows = await db.getAllAsync<{ value: string }>('SELECT value FROM kv WHERE key = ?', key);
  return rows.length ? rows[0].value : null;
}

export async function dbSet(key: string, value: string): Promise<void> {
  if (Platform.OS === 'web') {
    try {
      localStorage.setItem(`sg:kv:${key}`, value);
    } catch {
      /* quota */
    }
    return;
  }
  const db = await native();
  if (!db) return;
  await db.runAsync('INSERT OR REPLACE INTO kv (key, value) VALUES (?,?)', key, value);
}

/* ------------------------------------------------------- KMesh_v1 outbox -- */

export type KMeshV1SyncState = 'LOCAL_MESH_ONLY' | 'SYNC_PENDING' | 'SYNCED_PERMANENT' | 'FAILED';

export interface KMeshV1OutboxItem {
  msgUuid: string;
  chatId: string;
  chatRef: number;
  peerNodeId: number;
  senderNodeId: number;
  text: string;
  createdAt: string;
  ciphertextB64: string;
  nonce: string;
  state: KMeshV1SyncState;
  attempts: number;
  serverSeq?: number;
  permanentSignature: string;
  /** clientId оптимистичного сообщения — для склейки с историей Hub. */
  clientId?: string;
}

const KMESH_V1_KV = 'sg:kmeshV1Outbox';

async function readKMeshV1Web(): Promise<KMeshV1OutboxItem[]> {
  try {
    return JSON.parse(localStorage.getItem(KMESH_V1_KV) ?? '[]') as KMeshV1OutboxItem[];
  } catch {
    return [];
  }
}

async function writeKMeshV1Web(items: KMeshV1OutboxItem[]): Promise<void> {
  try {
    localStorage.setItem(KMESH_V1_KV, JSON.stringify(items.slice(0, 200)));
  } catch {
    /* quota */
  }
}

export async function kmeshV1Enqueue(item: KMeshV1OutboxItem): Promise<void> {
  if (Platform.OS === 'web') {
    const list = (await readKMeshV1Web()).filter((i) => i.msgUuid !== item.msgUuid);
    list.unshift(item);
    await writeKMeshV1Web(list);
    return;
  }
  const db = await native();
  if (!db) return;
  await db.runAsync(
    `INSERT OR REPLACE INTO kmesh_v1_outbox
       (msg_uuid, chat_id, chat_ref, peer_node_id, sender_node_id, text, created_at,
        ciphertext_b64, nonce, state, attempts, server_seq, permanent_signature, client_id)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    item.msgUuid, item.chatId, item.chatRef, item.peerNodeId, item.senderNodeId, item.text,
    item.createdAt, item.ciphertextB64, item.nonce, item.state, item.attempts,
    item.serverSeq ?? null, item.permanentSignature, item.clientId ?? '',
  );
}

type KMeshV1Row = {
  msg_uuid: string; chat_id: string; chat_ref: number; peer_node_id: number;
  sender_node_id: number; text: string; created_at: string; ciphertext_b64: string;
  nonce: string; state: string; attempts: number; server_seq: number | null;
  permanent_signature: string; client_id?: string;
};

/** Одна запись outbox по msg_uuid (в любом состоянии): для статусов доставки. */
export async function kmeshV1Get(msgUuid: string): Promise<KMeshV1OutboxItem | null> {
  if (Platform.OS === 'web') return (await readKMeshV1Web()).find((i) => i.msgUuid === msgUuid) ?? null;
  const db = await native();
  if (!db) return null;
  const rows = await db.getAllAsync<KMeshV1Row>('SELECT * FROM kmesh_v1_outbox WHERE msg_uuid = ? LIMIT 1', msgUuid);
  return rows.length ? rowToKMeshV1(rows[0]) : null;
}

export async function kmeshV1List(): Promise<KMeshV1OutboxItem[]> {
  if (Platform.OS === 'web') return readKMeshV1Web();
  const db = await native();
  if (!db) return [];
  // Свежие записи первыми: при большом хвосте старых неотправленных новые не должны выпадать за лимит.
  const rows = await db.getAllAsync<KMeshV1Row>(
    'SELECT * FROM (SELECT * FROM kmesh_v1_outbox WHERE state <> ? ORDER BY created_at DESC LIMIT 300) ORDER BY created_at ASC',
    'SYNCED_PERMANENT');
  return rows.map(rowToKMeshV1);
}

function rowToKMeshV1(r: KMeshV1Row): KMeshV1OutboxItem {
  return ({
    msgUuid: r.msg_uuid,
    chatId: r.chat_id,
    chatRef: r.chat_ref,
    peerNodeId: r.peer_node_id,
    senderNodeId: r.sender_node_id,
    text: r.text,
    createdAt: r.created_at,
    ciphertextB64: r.ciphertext_b64,
    nonce: r.nonce,
    state: r.state as KMeshV1SyncState,
    attempts: r.attempts ?? 0,
    serverSeq: r.server_seq ?? undefined,
    permanentSignature: r.permanent_signature ?? '',
    ...(r.client_id ? { clientId: r.client_id } : {}),
  });
}

export async function kmeshV1Update(item: KMeshV1OutboxItem): Promise<void> {
  await kmeshV1Enqueue(item);
}

export async function kmeshV1Remove(msgUuid: string): Promise<void> {
  if (Platform.OS === 'web') {
    await writeKMeshV1Web((await readKMeshV1Web()).filter((i) => i.msgUuid !== msgUuid));
    return;
  }
  const db = await native();
  if (!db) return;
  await db.runAsync('DELETE FROM kmesh_v1_outbox WHERE msg_uuid = ?', msgUuid);
}

export interface PendingBleClaim {
  bleName: string;
  moduleMac: string;
  mod6: string;
  claimToken: string;
  createdAt: string;
}

const PENDING_BLE_KEY = 'sg:pending_ble_claims';

async function readPendingWeb(): Promise<PendingBleClaim[]> {
  try {
    return JSON.parse(localStorage.getItem(PENDING_BLE_KEY) ?? '[]') as PendingBleClaim[];
  } catch {
    return [];
  }
}

export async function addPendingBleClaim(claim: PendingBleClaim): Promise<void> {
  if (Platform.OS === 'web') {
    const list = (await readPendingWeb()).filter((c) => c.bleName !== claim.bleName);
    list.unshift(claim);
    localStorage.setItem(PENDING_BLE_KEY, JSON.stringify(list));
    return;
  }
  const db = await native();
  if (!db) return;
  await db.runAsync(
    `INSERT INTO pending_ble_claims (ble_name, module_mac, mod6, claim_token, created_at)
     VALUES (?,?,?,?,?)
     ON CONFLICT (ble_name) DO UPDATE SET
       module_mac = excluded.module_mac,
       mod6 = excluded.mod6,
       claim_token = excluded.claim_token,
       created_at = excluded.created_at`,
    claim.bleName,
    claim.moduleMac,
    claim.mod6,
    claim.claimToken,
    claim.createdAt,
  );
}

export async function listPendingBleClaims(): Promise<PendingBleClaim[]> {
  if (Platform.OS === 'web') return readPendingWeb();
  const db = await native();
  if (!db) return [];
  const rows = await db.getAllAsync<{
    ble_name: string; module_mac: string; mod6: string; claim_token: string; created_at: string;
  }>('SELECT ble_name, module_mac, mod6, claim_token, created_at FROM pending_ble_claims ORDER BY created_at DESC');
  return rows.map((r) => ({
    bleName: r.ble_name,
    moduleMac: r.module_mac,
    mod6: r.mod6,
    claimToken: r.claim_token,
    createdAt: r.created_at,
  }));
}

export async function removePendingBleClaim(bleName: string): Promise<void> {
  if (Platform.OS === 'web') {
    localStorage.setItem(
      PENDING_BLE_KEY,
      JSON.stringify((await readPendingWeb()).filter((c) => c.bleName !== bleName)),
    );
    return;
  }
  const db = await native();
  if (!db) return;
  await db.runAsync('DELETE FROM pending_ble_claims WHERE ble_name = ?', bleName);
}

export interface MyModuleRecord {
  moduleMac: string;
  mod6: string;
  customName: string;
  bleName: string;
  updatedAt: string;
}

const MY_MODULES_KEY = 'sg:my_modules';

export async function saveMyModules(modules: MyModuleRecord[]): Promise<void> {
  if (Platform.OS === 'web') {
    localStorage.setItem(MY_MODULES_KEY, JSON.stringify(modules));
    return;
  }
  const db = await native();
  if (!db) return;
  for (const m of modules) {
    await db.runAsync(
      `INSERT INTO my_modules (module_mac, mod6, custom_name, ble_name, updated_at)
       VALUES (?,?,?,?,?)
       ON CONFLICT (module_mac) DO UPDATE SET
         mod6 = excluded.mod6,
         custom_name = excluded.custom_name,
         ble_name = excluded.ble_name,
         updated_at = excluded.updated_at`,
      m.moduleMac,
      m.mod6,
      m.customName,
      m.bleName,
      m.updatedAt,
    );
  }
}

export async function listMyModules(): Promise<MyModuleRecord[]> {
  if (Platform.OS === 'web') {
    try {
      return JSON.parse(localStorage.getItem(MY_MODULES_KEY) ?? '[]') as MyModuleRecord[];
    } catch {
      return [];
    }
  }
  const db = await native();
  if (!db) return [];
  const rows = await db.getAllAsync<{
    module_mac: string; mod6: string; custom_name: string; ble_name: string; updated_at: string;
  }>('SELECT module_mac, mod6, custom_name, ble_name, updated_at FROM my_modules ORDER BY updated_at DESC');
  return rows.map((r) => ({
    moduleMac: r.module_mac,
    mod6: r.mod6,
    customName: r.custom_name,
    bleName: r.ble_name,
    updatedAt: r.updated_at,
  }));
}

/* ------------------------------------------- сохранённые байты медиа ----- */
/**
 * Байты выбранных файлов пишутся ДО загрузки на узлы, ключ — clientId сообщения.
 * Если приложение убьют во время compress/upload, после перезапуска по clientId
 * можно повторить отправку с теми же байтами (retryOutboxItem в messaging.ts),
 * а не просить «прикрепить заново». Успешная/поставленная в outbox отправка
 * байты чистит (clearPersistedBytes).
 *
 * Платформы: native — файлы в documentDirectory/sg-outbox-bytes (не cache:
 * ОС может чистить кэш), метаданные — в kv-индексе; web — IndexedDB (сырой
 * API, без новых зависимостей), фолбэк при недоступности IDB (приватный режим)
 * — localStorage, но только для маленьких файлов (квота ~5 МБ).
 * Лимиты: суммарно 200 МБ, группы старше 7 дней вычищаются при prune.
 */
export interface PersistedBytesMetaInput {
  index?: number;
  name: string;
  mime: string;
  duration?: number;
  gif?: boolean;
  peaks?: number[];
  chatId: string;
  text?: string;
  replyTo?: string;
  asChannel?: boolean;
}

export interface LoadedPersistedBytes {
  files: Array<{ bytes: Uint8Array; name: string; mime: string; duration?: number; gif?: boolean; peaks?: number[] }>;
  chatId: string;
  text?: string;
  replyTo?: string;
  asChannel?: boolean;
}

interface PersistedEntry {
  key: string;
  clientId: string;
  index: number;
  name: string;
  mime: string;
  size: number;
  createdAt: string;
  duration?: number;
  gif?: boolean;
  peaks?: number[];
  chatId: string;
  text?: string;
  replyTo?: string;
  asChannel?: boolean;
}

const PERSISTED_INDEX_KV = 'sg:persistedBytesIndex';
const PERSISTED_LS_PREFIX = 'sg:persisted:';
const PERSISTED_MAX_TOTAL_BYTES = 200 * 1024 * 1024;
const PERSISTED_MAX_AGE_MS = 7 * 24 * 3600 * 1000;
/** localStorage-фолбэк только для мелких файлов: голосовое ~7 МБ туда не лезет. */
const PERSISTED_LS_MAX_BYTES = 1_500_000;

function persistedEntry(clientId: string, meta: PersistedBytesMetaInput, size: number): PersistedEntry {
  const index = meta.index ?? 0;
  return {
    key: `${clientId}:${index}`,
    clientId,
    index,
    name: meta.name,
    mime: meta.mime,
    size,
    createdAt: new Date().toISOString(),
    chatId: meta.chatId,
    ...(meta.duration !== undefined ? { duration: meta.duration } : {}),
    ...(meta.gif ? { gif: true } : {}),
    ...(meta.peaks?.length ? { peaks: meta.peaks } : {}),
    ...(meta.text ? { text: meta.text } : {}),
    ...(meta.replyTo ? { replyTo: meta.replyTo } : {}),
    ...(meta.asChannel ? { asChannel: true } : {}),
  };
}

function sortPersisted<T extends PersistedEntry>(entries: T[]): T[] {
  return [...entries].sort((a, b) => a.index - b.index || (a.createdAt < b.createdAt ? -1 : 1));
}

/* native: файлы + kv-индекс */

type NativeFs = {
  documentDirectory?: string;
  cacheDirectory?: string;
  EncodingType?: { Base64?: string };
  makeDirectoryAsync?: (uri: string, opts?: { intermediates?: boolean }) => Promise<void>;
  writeAsStringAsync: (uri: string, data: string, opts?: { encoding?: string }) => Promise<void>;
  readAsStringAsync: (uri: string, opts?: { encoding?: string }) => Promise<string>;
  deleteAsync: (uri: string, opts?: { idempotent?: boolean }) => Promise<void>;
};

async function nativeFs(): Promise<NativeFs | null> {
  try {
    return (await import('expo-file-system')) as unknown as NativeFs;
  } catch {
    return null;
  }
}

function sanitizeFilePart(s: string): string {
  return s.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80) || 'x';
}

async function persistedNativeDir(fs: NativeFs): Promise<string | null> {
  const base = fs.documentDirectory ?? fs.cacheDirectory;
  if (!base) return null;
  return `${base}sg-outbox-bytes/`;
}

async function readPersistedIndexNative(): Promise<PersistedEntry[]> {
  try {
    const raw = await dbGet(PERSISTED_INDEX_KV);
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(parsed) ? (parsed as PersistedEntry[]) : [];
  } catch {
    return [];
  }
}

async function writePersistedIndexNative(entries: PersistedEntry[]): Promise<void> {
  await dbSet(PERSISTED_INDEX_KV, JSON.stringify(entries));
}

async function persistBytesNative(entry: PersistedEntry, bytes: Uint8Array): Promise<boolean> {
  const fs = await nativeFs();
  if (!fs) return false;
  const dir = await persistedNativeDir(fs);
  if (!dir) return false;
  const encoding = fs.EncodingType?.Base64 ?? 'base64';
  try {
    await fs.makeDirectoryAsync?.(dir, { intermediates: true }).catch(() => undefined);
    const path = `${dir}${sanitizeFilePart(entry.clientId)}-${entry.index}.bin`;
    await fs.writeAsStringAsync(path, toB64(bytes), { encoding });
  } catch (e) {
    console.warn('[db] persistBytes native write failed', e);
    return false;
  }
  const index = (await readPersistedIndexNative()).filter((i) => i.key !== entry.key);
  index.push(entry);
  await writePersistedIndexNative(index);
  return true;
}

async function loadPersistedNative(clientId: string): Promise<LoadedPersistedBytes | null> {
  const entries = sortPersisted((await readPersistedIndexNative()).filter((e) => e.clientId === clientId));
  if (!entries.length) return null;
  const fs = await nativeFs();
  const dir = fs ? await persistedNativeDir(fs) : null;
  if (!fs || !dir) return null;
  const encoding = fs.EncodingType?.Base64 ?? 'base64';
  const files: LoadedPersistedBytes['files'] = [];
  for (const e of entries) {
    try {
      const path = `${dir}${sanitizeFilePart(e.clientId)}-${e.index}.bin`;
      const bytes = fromB64(await fs.readAsStringAsync(path, { encoding }));
      files.push({ bytes, name: e.name, mime: e.mime, ...(e.duration !== undefined ? { duration: e.duration } : {}), ...(e.gif ? { gif: true } : {}), ...(e.peaks?.length ? { peaks: e.peaks } : {}) });
    } catch {
      // Файл пропал (ОС почистила/частичная запись): частичное сообщение не шлём.
      return null;
    }
  }
  const first = entries[0];
  return {
    files,
    chatId: first.chatId,
    ...(first.text ? { text: first.text } : {}),
    ...(first.replyTo ? { replyTo: first.replyTo } : {}),
    ...(first.asChannel ? { asChannel: true } : {}),
  };
}

async function deletePersistedNative(clientId: string): Promise<void> {
  const index = await readPersistedIndexNative();
  const mine = index.filter((e) => e.clientId === clientId);
  if (!mine.length) return;
  const fs = await nativeFs();
  const dir = fs ? await persistedNativeDir(fs) : null;
  if (fs && dir) {
    for (const e of mine) {
      await fs.deleteAsync(`${dir}${sanitizeFilePart(e.clientId)}-${e.index}.bin`, { idempotent: true }).catch(() => undefined);
    }
  }
  await writePersistedIndexNative(index.filter((e) => e.clientId !== clientId));
}

/* web: IndexedDB (без зависимостей) + localStorage-фолбэк */

const IDB_NAME = 'sg-outbox-bytes';
const IDB_STORE = 'bytes';

function idbOpen(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    try {
      if (typeof indexedDB === 'undefined') return resolve(null);
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(IDB_STORE)) req.result.createObjectStore(IDB_STORE, { keyPath: 'key' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

type IdbRecord = PersistedEntry & { bytes: ArrayBuffer };

async function idbAll(): Promise<IdbRecord[]> {
  const db = await idbOpen();
  if (!db) return [];
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).getAll();
      req.onsuccess = () => resolve((req.result as IdbRecord[] | undefined) ?? []);
      req.onerror = () => resolve([]);
    } catch {
      resolve([]);
    }
  });
}

async function idbPut(entry: PersistedEntry, bytes: Uint8Array): Promise<boolean> {
  const db = await idbOpen();
  if (!db) return false;
  const copy = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put({ ...entry, bytes: copy });
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
      tx.onabort = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

async function idbDelete(keys: string[]): Promise<void> {
  if (!keys.length) return;
  const db = await idbOpen();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      const store = tx.objectStore(IDB_STORE);
      for (const k of keys) store.delete(k);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

interface LsPersistedRecord extends PersistedEntry { data: string }

function lsPersistedRecords(): LsPersistedRecord[] {
  if (typeof localStorage === 'undefined') return [];
  const out: LsPersistedRecord[] = [];
  try {
    for (let i = 0; i < localStorage.length; i += 1) {
      const k = localStorage.key(i);
      if (!k?.startsWith(PERSISTED_LS_PREFIX)) continue;
      try {
        const parsed = JSON.parse(localStorage.getItem(k) ?? '') as LsPersistedRecord;
        if (parsed && typeof parsed.data === 'string' && typeof parsed.clientId === 'string') out.push(parsed);
      } catch {
        /* битая запись — пропускаем */
      }
    }
  } catch {
    return out;
  }
  return out;
}

async function listPersistedEntries(): Promise<PersistedEntry[]> {
  if (Platform.OS === 'web') {
    const fromIdb = (await idbAll()).map(({ bytes: _bytes, ...meta }) => meta);
    const fromLs = lsPersistedRecords().map(({ data: _data, ...meta }) => meta);
    return [...fromIdb, ...fromLs];
  }
  return readPersistedIndexNative();
}

async function deletePersistedWeb(clientId: string): Promise<void> {
  const records = await idbAll();
  await idbDelete(records.filter((r) => r.clientId === clientId).map((r) => r.key));
  if (typeof localStorage !== 'undefined') {
    try {
      for (const r of lsPersistedRecords().filter((x) => x.clientId === clientId)) {
        localStorage.removeItem(`${PERSISTED_LS_PREFIX}${r.key}`);
      }
    } catch {
      /* ignore */
    }
  }
}

/** Сохранить байты файла до загрузки. Ошибка персиста не блокирует отправку (лог + продолжаем без страховки). */
export async function persistBytes(clientId: string, bytes: Uint8Array, meta: PersistedBytesMetaInput): Promise<void> {
  if (!clientId || !bytes.length) return;
  if (bytes.length > PERSISTED_MAX_TOTAL_BYTES) {
    console.warn('[db] persistBytes skipped: file larger than total cap', meta.name, bytes.length);
    return;
  }
  const entry = persistedEntry(clientId, meta, bytes.length);
  try {
    if (Platform.OS === 'web') {
      const ok = await idbPut(entry, bytes);
      if (!ok) {
        // IDB недоступна (приватный режим и т.п.): localStorage только для мелких файлов.
        if (bytes.length > PERSISTED_LS_MAX_BYTES || typeof localStorage === 'undefined') {
          console.warn('[db] persistBytes: IndexedDB unavailable and file too large for localStorage fallback', meta.name, bytes.length);
          return;
        }
        try {
          localStorage.setItem(`${PERSISTED_LS_PREFIX}${entry.key}`, JSON.stringify({ ...entry, data: toB64(bytes) }));
        } catch (e) {
          console.warn('[db] persistBytes localStorage fallback failed', e);
          return;
        }
      }
    } else if (!(await persistBytesNative(entry, bytes))) {
      return;
    }
  } catch (e) {
    console.warn('[db] persistBytes failed', e);
    return;
  }
  await prunePersistedBytes().catch(() => undefined);
}

/** Все сохранённые файлы сообщения (по index) или null, если байтов нет/они неполны. */
export async function loadPersistedBytes(clientId: string): Promise<LoadedPersistedBytes | null> {
  if (!clientId) return null;
  if (Platform.OS === 'web') {
    const fromIdb = sortPersisted((await idbAll()).filter((r) => r.clientId === clientId));
    const fromLs = sortPersisted(lsPersistedRecords().filter((r) => r.clientId === clientId));
    if (!fromIdb.length && !fromLs.length) return null;
    const first = (fromIdb[0] ?? fromLs[0])!;
    const toFile = (r: PersistedEntry, bytes: Uint8Array) => ({
      bytes,
      name: r.name,
      mime: r.mime,
      ...(r.duration !== undefined ? { duration: r.duration } : {}),
      ...(r.gif ? { gif: true } : {}),
      ...(r.peaks?.length ? { peaks: r.peaks } : {}),
    });
    return {
      files: fromIdb.length
        ? fromIdb.map((r) => toFile(r, new Uint8Array(r.bytes)))
        : fromLs.map((r) => toFile(r, fromB64(r.data))),
      chatId: first.chatId,
      ...(first.text ? { text: first.text } : {}),
      ...(first.replyTo ? { replyTo: first.replyTo } : {}),
      ...(first.asChannel ? { asChannel: true } : {}),
    };
  }
  return loadPersistedNative(clientId);
}

export async function hasPersistedBytes(clientId: string): Promise<boolean> {
  if (!clientId) return false;
  return (await listPersistedEntries().catch(() => [])).some((e) => e.clientId === clientId);
}

/** Удалить сохранённые байты сообщения (успешная отправка или отмена пользователем). */
export async function clearPersistedBytes(clientId: string): Promise<void> {
  if (!clientId) return;
  if (Platform.OS === 'web') await deletePersistedWeb(clientId);
  else await deletePersistedNative(clientId);
}

/**
 * Очистка по объёму/возрасту: сначала группы старше 7 дней, затем старейшие группы,
 * пока суммарный размер не влезет в 200 МБ. Вызывается после каждого persistBytes.
 */
export async function prunePersistedBytes(): Promise<void> {
  const entries = await listPersistedEntries().catch(() => []);
  if (!entries.length) return;
  const groups = new Map<string, { clientId: string; createdAt: number; size: number }>();
  for (const e of entries) {
    const g = groups.get(e.clientId) ?? { clientId: e.clientId, createdAt: Date.parse(e.createdAt) || 0, size: 0 };
    g.size += e.size;
    g.createdAt = Math.min(g.createdAt || Date.parse(e.createdAt) || 0, Date.parse(e.createdAt) || 0);
    groups.set(e.clientId, g);
  }
  const ordered = [...groups.values()].sort((a, b) => a.createdAt - b.createdAt);
  let total = ordered.reduce((sum, g) => sum + g.size, 0);
  const now = Date.now();
  for (const g of ordered) {
    if (total <= PERSISTED_MAX_TOTAL_BYTES && now - g.createdAt <= PERSISTED_MAX_AGE_MS) break;
    await clearPersistedBytes(g.clientId).catch(() => undefined);
    total -= g.size;
  }
}

/* ------------------------------------------- размеры для экрана «Хранилище» ---- */

/**
 * Объёмы черновиков с вложениями (persisted bytes: native — файлы sg-outbox-bytes,
 * web — IndexedDB/localStorage) и очереди отправки (outbox). Только чтение:
 * размеры — по метаданным индекса (native/web) и JSON-длине записей outbox.
 */
export interface DraftsOutboxStats {
  /** Суммарный размер файлов черновиков (байты). */
  persistedBytes: number;
  /** Число групп-черновиков (clientId). */
  persistedGroups: number;
  outboxCount: number;
  /** Оценка размера записей outbox по JSON (символы ≈ байты). */
  outboxBytes: number;
}

export async function getDraftsAndOutboxStats(): Promise<DraftsOutboxStats> {
  const entries = await listPersistedEntries();
  const groups = new Set<string>();
  let persistedBytes = 0;
  for (const e of entries) {
    groups.add(e.clientId);
    persistedBytes += e.size || 0;
  }
  const outbox = await listOutbox();
  let outboxBytes = 0;
  for (const item of outbox) {
    try {
      outboxBytes += JSON.stringify(item).length;
    } catch {
      /* ignore */
    }
  }
  return { persistedBytes, persistedGroups: groups.size, outboxCount: outbox.length, outboxBytes };
}

/**
 * Размер служебной KV-таблицы (`sg:kv:*` на web / таблица kv в SQLite на native):
 * сумма длин ключей и значений. Это НЕ syncKv (MMKV/localStorage klinto:sync:) —
 * тот слой экран «Хранилище» суммирует отдельно через syncKv.keys().
 */
export async function getDbKvStats(): Promise<{ bytes: number; keys: number }> {
  if (Platform.OS === 'web') {
    let bytes = 0;
    let keys = 0;
    try {
      for (let i = 0; i < localStorage.length; i += 1) {
        const key = localStorage.key(i);
        if (!key?.startsWith('sg:kv:')) continue;
        keys += 1;
        bytes += key.length + (localStorage.getItem(key) ?? '').length;
      }
    } catch {
      /* приватный режим */
    }
    return { bytes, keys };
  }
  const db = await native();
  if (!db) return { bytes: 0, keys: 0 };
  const rows = await db.getAllAsync<{ n: number; b: number }>(
    'SELECT COUNT(*) AS n, COALESCE(SUM(LENGTH(key) + LENGTH(value)), 0) AS b FROM kv',
  );
  const row = rows[0];
  return { bytes: Number(row?.b ?? 0), keys: Number(row?.n ?? 0) };
}
